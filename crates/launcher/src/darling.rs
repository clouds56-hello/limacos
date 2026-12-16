//! Manage one native Darling session. The external launcher mode deliberately
//! leaves prefix initialization, environment and server lifetime to its owner.
mod chromium;

use crate::{
    args::Options,
    package::{self, Arch, check_hash, component, relative},
    process::{capture, code, inherit, private_dir},
};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use std::{
    env,
    ffi::OsString,
    fs::{self, File},
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, symlink},
        io::AsRawFd,
    },
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempDir;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Native {
    state: String,
    file: Option<String>,
    sha256: String,
    managed: Option<Managed>,
    adapter: Option<Adapter>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Managed {
    build: String,
    launcher: String,
    server: String,
    loader: String,
    dyld: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Adapter {
    Tauri { directory: String, library: String },
    Uikit { directory: String },
    Flutter { directory: String, library: String },
    Chromium {
        app: chromium::App,
        directory: String,
        defaults: Vec<String>,
    },
    Metal,
}

fn mkdir(path: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    Ok(())
}

// Keep a lock on the actual directory, even if a short socket alias is used.
struct Prefix {
    lock: File,
    _temp: Option<TempDir>,
    alias: PathBuf,
    home: PathBuf,
}

impl Drop for Prefix {
    fn drop(&mut self) {
        // Release explicitly. A concurrent fork could otherwise hold a copy
        // of the open file description until the child's exec.
        // SAFETY: this descriptor is owned by the live lock file.
        unsafe { libc::flock(self.lock.as_raw_fd(), libc::LOCK_UN) };
    }
}

impl Prefix {
    fn acquire(path: &Path) -> Result<Self> {
        mkdir(path)?;
        let lock = File::open(path)?;
        // SAFETY: lock owns this descriptor until the Prefix is dropped.
        let locked = unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        ensure!(
            locked == 0,
            "Cannot lock Darling prefix. It may already be in use"
        );
        let short = |p: &Path| p.join(".darlingserver.sock").as_os_str().as_bytes().len() <= 107;
        let (alias, temp) = if short(path) {
            (path.to_path_buf(), None)
        } else {
            let temp = private_dir("mac-").tempdir()?;
            let alias = temp.path().join("p");
            ensure!(
                short(&alias),
                "Choose a shorter TMPDIR for the Darling server socket"
            );
            symlink(path, &alias)?;
            (alias, Some(temp))
        };
        let mut name = path.as_os_str().to_owned();
        name.push(".home");
        let home = PathBuf::from(name);
        mkdir(&home)?;
        Ok(Self {
            lock,
            _temp: temp,
            alias,
            home,
        })
    }

    fn command(&self, darling: &Path) -> Result<Command> {
        let mut command = Command::new(darling);
        let path = env::var_os("PATH").unwrap_or_default();
        let paths =
            std::iter::once(darling.parent().unwrap().to_path_buf()).chain(env::split_paths(&path));
        command
            .env_clear()
            .env("HOME", &self.home)
            .env("XDG_RUNTIME_DIR", &self.home)
            .env("DPREFIX", &self.alias)
            .env("DARLING_NONROOT", "1")
            .env(
                "PATH",
                env::join_paths(paths).context("Invalid Darling executable search path")?,
            );
        inherit(
            &mut command,
            &[
                "LANG",
                "LC_ALL",
                "TZ",
                "TERM",
                "DISPLAY",
                "XAUTHORITY",
                "DBUS_SESSION_BUS_ADDRESS",
                "LIBGL_ALWAYS_SOFTWARE",
            ],
        );
        if env::var_os("DISPLAY").is_some()
            && env::var_os("XAUTHORITY").is_none()
            && let Some(home) = env::var_os("HOME")
        {
            let auth = PathBuf::from(home).join(".Xauthority");
            if auth.is_file() {
                command.env("XAUTHORITY", auth);
            }
        }
        Ok(command)
    }
}

// Private wrappers have linked identities which include this folder's name.
// Create it exclusively inside the locked prefix and remove only our copy.
struct Libraries(PathBuf);
impl Drop for Libraries {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy_tree(source: &Path, destination: &Path) -> Result<()> {
    for item in fs::read_dir(source)? {
        let item = item?;
        let target = destination.join(item.file_name());
        let kind = item.file_type()?;
        if kind.is_dir() {
            fs::create_dir(&target)?;
            copy_tree(&item.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(item.path(), target)?;
        } else if kind.is_symlink() {
            let link = fs::read_link(item.path())?;
            ensure!(
                link.components()
                    .all(|c| matches!(c, std::path::Component::Normal(_))),
                "Unexpected compatibility link"
            );
            symlink(link, target)?;
        } else {
            bail!("Invalid compatibility directory");
        }
    }
    Ok(())
}

impl Libraries {
    fn install(dir: &Path, prefix: &Path, name: &str) -> Result<Self> {
        let mut dest = prefix.canonicalize()?;
        for part in ["usr", "local", "lib"] {
            dest.push(part);
            if !dest.try_exists()? {
                fs::create_dir(&dest)?;
            }
            ensure!(
                fs::symlink_metadata(&dest)?.is_dir(),
                "Unsafe compatibility library directory"
            );
        }
        dest.push(component(name)?);
        fs::create_dir(&dest).context("Cannot reserve private compatibility directory")?;
        let guard = Self(dest);
        let source = dir.join("compat");
        ensure!(
            fs::symlink_metadata(&source)?.is_dir(),
            "Missing compatibility libraries"
        );
        copy_tree(&source, &guard.0)?;
        Ok(guard)
    }
}

impl Managed {
    fn base(&self, root: &Path, arch: Arch) -> Result<PathBuf> {
        Ok(package::runner_home(root)?
            .join("darling")
            .join(component(&self.build)?)
            .join(arch.name()))
    }
    fn verify(&self, root: &Path, arch: Arch) -> Result<()> {
        let base = self.base(root, arch)?;
        for (file, digest) in [
            ("bin/darling", &self.launcher),
            ("bin/darlingserver", &self.server),
            ("libexec/darling/bin/mldr", &self.loader),
        ] {
            let path = base.join(file);
            package::elf(&path, arch)
                .context("Missing or invalid Darling installation. Check MAC_RUNNER_HOME")?;
            check_hash(&path, digest)?;
        }
        check_hash(&base.join("libexec/darling/usr/lib/dyld"), &self.dyld)
    }
}

impl Native {
    fn program(&self, dir: &Path, opts: &Options) -> Result<PathBuf> {
        match (&self.file, &opts.source) {
            (Some(file), None) => {
                let path = dir.join(relative(file)?);
                ensure!(
                    path.canonicalize()?.starts_with(dir),
                    "Program is outside the package"
                );
                Ok(path)
            }
            (None, Some(file)) => Ok(file.canonicalize()?),
            _ => bail!("Unexpected program source"),
        }
    }

    pub fn validate(&self, root: &Path, dir: &Path, arch: Arch, opts: &Options) -> Result<()> {
        component(&self.state)?;
        check_hash(&self.program(dir, opts)?, &self.sha256)?;
        if let Some(managed) = &self.managed {
            managed.verify(root, arch)?;
        } else {
            ensure!(
                self.adapter.is_none(),
                "Compatibility requires managed Darling"
            );
        }
        Ok(())
    }

    fn prefix(&self, root: &Path, arch: Arch, opts: &Options) -> Result<PathBuf> {
        if let Some(prefix) = &opts.prefix {
            return Ok(std::path::absolute(prefix)?);
        }
        let base = if let Some(managed) = &self.managed {
            package::runner_home(root)?
                .join("prefixes")
                .join(&managed.build)
        } else {
            let state = env::var_os("XDG_STATE_HOME")
                .map(PathBuf::from)
                .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".local/state")))
                .context("Set a prefix or XDG_STATE_HOME")?;
            state.join("mac-runner/prefixes")
        };
        Ok(base.join(&self.state).join(arch.name()))
    }

    pub fn execute(&self, root: &Path, dir: &Path, arch: Arch, opts: &Options) -> Result<i32> {
        let file = self.program(dir, opts)?;
        let path = self.prefix(root, arch, opts)?;
        let Some(managed) = &self.managed else {
            mkdir(&path)?;
            let bin = env::var_os("DARLING_BIN").unwrap_or_else(|| "darling".into());
            let result = Command::new(bin)
                .env("DPREFIX", path)
                .arg("exec")
                .arg(file)
                .args(&opts.trailing)
                .status()
                .context("Cannot start the external Darling launcher")?;
            return Ok(code(result));
        };
        // SAFETY: geteuid takes no arguments and has no preconditions.
        ensure!(
            unsafe { libc::geteuid() } != 0,
            "Run managed Darling as an ordinary user"
        );
        let darling = managed.base(root, arch)?.join("bin/darling");
        let prefix = Prefix::acquire(&path)?;
        let (_, help) = capture(
            prefix
                .command(&darling)?
                .current_dir(&prefix.home)
                .arg("--help"),
            120,
            1024 * 1024,
        )?;
        ensure!(
            String::from_utf8_lossy(&help).contains("exec <"),
            "Darling could not initialize the prefix"
        );
        let result = self.run_app(&prefix, &darling, dir, &file, opts);
        let stopped = capture(
            prefix
                .command(&darling)?
                .current_dir(&prefix.home)
                .arg("shutdown"),
            20,
            1024 * 1024,
        );
        let result = result?;
        ensure!(stopped?.0.success(), "Darling shutdown failed");
        Ok(result)
    }

    fn run_app(
        &self,
        prefix: &Prefix,
        darling: &Path,
        dir: &Path,
        file: &Path,
        opts: &Options,
    ) -> Result<i32> {
        let mut command = prefix.command(darling)?;
        command.arg("exec");
        let mut libraries = None;
        let mut settings = Vec::new();
        let mut arguments = None;
        if let Some(adapter) = &self.adapter {
            let folder = match adapter {
                Adapter::Metal => None,
                Adapter::Tauri { directory, .. }
                | Adapter::Chromium { directory, .. }
                | Adapter::Uikit { directory }
                | Adapter::Flutter { directory, .. } => Some(directory),
            };
            if let Some(folder) = folder {
                libraries = Some(Libraries::install(dir, &prefix.alias, folder)?);
                let guest = format!("/usr/local/lib/{folder}");
                match adapter {
                    Adapter::Tauri { library, .. } => {
                        command.env(
                            "DYLD_INSERT_LIBRARIES",
                            format!("{guest}/{}", component(library)?),
                        );
                    }
                    Adapter::Uikit { .. } => settings.push(format!("DYLD_FRAMEWORK_PATH={guest}")),
                    Adapter::Flutter { library, .. } => {
                        settings.push(format!("DYLD_FRAMEWORK_PATH={guest}"));
                        settings.push(format!(
                            "DYLD_INSERT_LIBRARIES={guest}/{}",
                            component(library)?
                        ));
                    }
                    Adapter::Chromium { app, defaults, .. } => {
                        settings.push(format!("DYLD_FRAMEWORK_PATH={guest}"));
                        settings.push(format!("DYLD_INSERT_LIBRARIES={guest}/Desktop.dylib"));
                        arguments = Some(app.arguments(file, defaults, &mut settings, &opts.trailing)?);
                    }
                    Adapter::Metal => unreachable!(),
                }
            }
            if matches!(adapter, Adapter::Flutter { .. } | Adapter::Metal) {
                let graphics = dir.join("graphics");
                let path = graphics
                    .to_str()
                    .context("Expected UTF-8 graphics directory")?;
                ensure!(
                    !path.contains([':', ';', '$']),
                    "Unsupported loader path character"
                );
                settings.push(format!("LD_LIBRARY_PATH={path}"));
                settings.push(format!("VK_DRIVER_FILES={path}/lvp_icd.json"));
                if matches!(adapter, Adapter::Flutter { .. }) {
                    settings.extend(["GALLIVM_PERF=nopt".into(), "LP_NUM_THREADS=2".into()]);
                } else {
                    ensure!(
                        opts.trailing.is_empty(),
                        "The Metal test takes no arguments"
                    );
                }
            }
        }
        if settings.is_empty() {
            command.arg(file);
        } else {
            let mut program = OsString::from("/Volumes/SystemRoot");
            program.push(file);
            command
                .arg(prefix.alias.join("usr/bin/env"))
                .args(settings)
                .arg(program);
        }
        let status = command
            .args(arguments.as_deref().unwrap_or(&opts.trailing))
            .status()
            .context("Cannot start the Darling app")?;
        drop(libraries);
        Ok(code(status))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locking_alias_and_release() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("测试".repeat(20));
        let first = Prefix::acquire(&path)?;
        assert_ne!(first.alias, path);
        assert_eq!(fs::canonicalize(&first.alias)?, path);
        assert!(Prefix::acquire(&path).is_err());
        assert!(Prefix::acquire(&first.alias).is_err());
        fs::write(first.alias.join("setting"), "saved")?;
        let link = first.alias.clone();
        drop(first);
        assert!(!link.exists());
        let next = Prefix::acquire(&path)?;
        assert_eq!(fs::read(next.alias.join("setting"))?, b"saved");
        Ok(())
    }

    #[test]
    fn managed_environment_is_private() -> Result<()> {
        let root = tempfile::tempdir()?;
        let prefix = Prefix::acquire(&root.path().join("prefix"))?;
        let command = prefix.command(&root.path().join("bin/darling"))?;
        let mut vars = std::collections::HashMap::new();
        for (key, value) in command.get_envs() {
            vars.insert(key.to_string_lossy(), value.unwrap().to_owned());
        }
        assert_eq!(vars["DARLING_NONROOT"], "1");
        assert_eq!(vars["HOME"], root.path().join("prefix.home"));
        assert_eq!(vars["XDG_RUNTIME_DIR"], vars["HOME"]);
        assert_eq!(vars["DPREFIX"], prefix.alias);
        assert!(!vars.contains_key("DYLD_INSERT_LIBRARIES"));
        assert!(!vars.contains_key("SSH_AUTH_SOCK"));
        Ok(())
    }

    #[test]
    fn libraries_do_not_replace_files_or_follow_directory_links() -> Result<()> {
        let t = tempfile::tempdir()?;
        fs::create_dir(t.path().join("compat"))?;
        let prefix = t.path().join("prefix");
        fs::create_dir(&prefix)?;
        let guard = Libraries::install(t.path(), &prefix, ".sample")?;
        assert!(Libraries::install(t.path(), &prefix, ".sample").is_err());
        drop(guard);
        assert!(!prefix.join("usr/local/lib/.sample").exists());
        fs::remove_dir(prefix.join("usr/local/lib"))?;
        symlink(t.path(), prefix.join("usr/local/lib"))?;
        assert!(Libraries::install(t.path(), &prefix, ".sample").is_err());
        Ok(())
    }
}
