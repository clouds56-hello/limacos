//! A launcher reads its sibling manifest, never the current working directory's.
//! Checksums bind the prepared payload to the plan. As with the developer
//! package, callers must trust the initial directory and the manifest.
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env,
    fs::{self, File},
    io::{self, Read},
    os::unix::fs::PermissionsExt,
    path::{Component, Path, PathBuf},
};

use crate::{args::Options, darling::Native, vm::Guest};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialOrd, PartialEq)]
pub enum Arch {
    #[serde(rename = "arm64")]
    Arm64,
    #[serde(rename = "x86_64")]
    Intel,
}

impl Arch {
    pub fn host() -> Result<Self> {
        match (env::consts::OS, env::consts::ARCH) {
            ("linux", "x86_64") => Ok(Self::Intel),
            ("linux", "aarch64") => Ok(Self::Arm64),
            _ => bail!("A Linux x86_64 or arm64 host is required"),
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Arm64 => "arm64",
            Self::Intel => "x86_64",
        }
    }

    fn machine(self) -> u16 {
        match self {
            Self::Arm64 => 183,
            Self::Intel => 62,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub format: u32,
    pub host: Arch,
    pub launcher: String,
    pub builds: BTreeMap<Arch, Build>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Build {
    pub launch: Route,
    pub files: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Route {
    Probe { window: bool },
    Darling(Box<Native>),
    Vm(Guest),
}

pub fn component(name: &str) -> Result<&str> {
    ensure!(
        !name.is_empty()
            && name != "."
            && name != ".."
            && !name.contains('/')
            && !name.chars().any(char::is_control),
        "Invalid package name"
    );
    Ok(name)
}

pub fn relative(name: &str) -> Result<&Path> {
    for part in name.split('/') {
        component(part)?;
    }
    Ok(Path::new(name))
}

pub fn elf(file: &Path, arch: Arch) -> Result<()> {
    let st = fs::symlink_metadata(file).context("Missing Linux executable")?;
    ensure!(
        st.is_file()
            && st.permissions().mode() & 0o6000 == 0
            && st.permissions().mode() & 0o111 != 0,
        "Invalid Linux executable permissions"
    );
    let mut header = [0u8; 64];
    File::open(file)?
        .read_exact(&mut header)
        .context("Incomplete ELF header")?;
    ensure!(
        header[..6] == *b"\x7fELF\x02\x01"
            && u16::from_le_bytes([header[18], header[19]]) == arch.machine(),
        "Incorrect Linux executable CPU"
    );
    Ok(())
}

pub fn check_hash(path: &Path, expected: &str) -> Result<()> {
    let file = File::open(path).context("Missing required file")?;
    let mut input = io::BufReader::with_capacity(1024 * 1024, file);
    let mut digest = Sha256::new();
    io::copy(&mut input, &mut digest)?;
    ensure!(
        hex::encode(digest.finalize()) == expected,
        "File checksum mismatch"
    );
    Ok(())
}

fn contained_link(root: &Path, file: &Path, name: &str) -> Result<()> {
    let link = fs::read_link(file)?;
    ensure!(
        link.is_relative() && link.as_os_str() == name && !name.is_empty(),
        "Changed package link"
    );
    let mut depth = file.strip_prefix(root)?.components().count() - 1;
    for part in link.components() {
        match part {
            Component::Normal(_) => depth += 1,
            Component::ParentDir if depth > 0 => depth -= 1,
            Component::CurDir => (),
            _ => bail!("Package link escapes its directory"),
        }
    }
    ensure!(
        file.canonicalize()?.starts_with(root),
        "Package link escapes its directory"
    );
    Ok(())
}

fn check_tree(root: &Path, dir: &Path, inventory: &BTreeMap<String, String>) -> Result<usize> {
    ensure!(
        fs::symlink_metadata(dir)?.is_dir(),
        "Expected a real payload directory"
    );
    let mut count = 0;
    for child in fs::read_dir(dir)? {
        let child = child?;
        let file = child.path();
        let rel = file
            .strip_prefix(root)?
            .to_str()
            .context("Invalid UTF-8 in package")?;
        let pin = inventory
            .get(rel)
            .context("Unexpected file in staged application")?;
        let meta = child.metadata()?;
        ensure!(
            meta.permissions().mode() & 0o6000 == 0,
            "Privileged file mode in staged application"
        );
        let kind = meta.file_type();
        match pin.as_str() {
            "directory" if kind.is_dir() => count += check_tree(root, &file, inventory)?,
            link if kind.is_symlink() && link.starts_with("link:") => {
                contained_link(root, &file, &link[5..])?
            }
            hash if kind.is_file() && hash.len() == 64 => check_hash(&file, hash)?,
            _ => bail!("Staged file type changed"),
        }
        count += 1;
    }
    Ok(count)
}

pub fn load(root: &Path) -> Result<Manifest> {
    let path = root.join("launch.json");
    let meta = fs::symlink_metadata(&path).context("Place mac beside its staged launch.json")?;
    ensure!(
        meta.is_file() && meta.len() <= 16 * 1024 * 1024,
        "Invalid launch manifest"
    );
    let data = fs::read(path)?;
    let m: Manifest =
        serde_json::from_slice(&data).map_err(|_| anyhow::anyhow!("Invalid launch manifest"))?;
    ensure!(
        m.format == 1 && m.host == Arch::host()? && !m.builds.is_empty(),
        "Incompatible launch manifest"
    );
    check_hash(&env::current_exe()?, &m.launcher)?;
    Ok(m)
}

impl Manifest {
    pub fn select(&self, options: &Options) -> Result<Vec<Arch>> {
        if let Some(arch) = options.arch {
            ensure!(
                self.builds.contains_key(&arch),
                "Requested CPU was not staged"
            );
            return Ok(vec![arch]);
        }
        if options.verify {
            return Ok(self.builds.keys().copied().collect());
        }
        if self.builds.contains_key(&self.host) {
            return Ok(vec![self.host]);
        }
        Ok(vec![*self.builds.keys().next().context("Empty package")?])
    }
}

impl Build {
    pub fn verify(&self, root: &Path, arch: Arch) -> Result<PathBuf> {
        let dir = root.join(arch.name());
        ensure!(
            check_tree(&dir, &dir, &self.files)? == self.files.len(),
            "Missing staged file"
        );
        let host = Arch::host()?;
        match &self.launch {
            Route::Probe { window } => {
                elf(&dir.join("macho-probe"), arch)?;
                if *window {
                    elf(&dir.join("qt-window"), host)?;
                } else {
                    ensure!(dir.join("program").is_file(), "Missing Mach-O program");
                }
            }
            Route::Darling(_) => ensure!(host == arch, "Direct Darling needs the host CPU"),
            Route::Vm(guest) => {
                ensure!(
                    host == Arch::Intel && arch == Arch::Arm64,
                    "Expected ARM64 on Intel Linux"
                );
                ensure!(
                    dir.join("kernel").is_file() && dir.join("boot.img").is_file(),
                    "Missing guest image"
                );
                if guest.viewer.is_some() {
                    elf(&dir.join("viewer"), host)?;
                }
            }
        }
        Ok(dir)
    }
}

pub fn runner_home(root: &Path) -> Result<PathBuf> {
    if let Some(path) = env::var_os("MAC_RUNNER_HOME") {
        ensure!(!path.is_empty(), "MAC_RUNNER_HOME cannot be empty");
        return Ok(std::path::absolute(path)?);
    }
    for parent in root.ancestors() {
        let home = parent.join(".mac-runner");
        if home.is_dir() {
            return Ok(home);
        }
    }
    Ok(root.join(".mac-runner"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn files_directories_links_and_escapes() -> Result<()> {
        let t = tempfile::tempdir()?;
        let root = t.path().join("package");
        fs::create_dir_all(root.join("app"))?;
        fs::write(root.join("app/bin"), b"a")?;
        symlink("app/bin", root.join("link"))?;
        let mut tree = BTreeMap::from([
            ("app".into(), "directory".into()),
            ("link".into(), "link:app/bin".into()),
            ("app/bin".into(), hex::encode(Sha256::digest(b"a"))),
        ]);
        assert_eq!(check_tree(&root, &root, &tree)?, 3);
        fs::set_permissions(root.join("app/bin"), fs::Permissions::from_mode(0o4755))?;
        assert!(check_tree(&root, &root, &tree).is_err());
        fs::set_permissions(root.join("app/bin"), fs::Permissions::from_mode(0o755))?;
        fs::write(root.join("app/bin"), b"b")?;
        assert!(check_tree(&root, &root, &tree).is_err());
        fs::write(root.join("app/bin"), b"a")?;
        fs::write(root.join("extra"), b"")?;
        assert!(check_tree(&root, &root, &tree).is_err());
        fs::remove_file(root.join("extra"))?;
        fs::write(t.path().join("outside"), b"a")?;
        fs::remove_file(root.join("link"))?;
        symlink("../outside", root.join("link"))?;
        tree.insert("link".into(), "link:../outside".into());
        assert!(check_tree(&root, &root, &tree).is_err());
        for invalid in ["", "..", "a/../x", "a//b", "/rooted", "a/.", "a\n"] {
            assert!(relative(invalid).is_err());
        }
        Ok(())
    }
}
