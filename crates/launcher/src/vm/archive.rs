//! Append this invocation's small newc archive to a private boot image.
//! Files inside the guest are regular, unprivileged copies. The input
//! directory is never mounted or opened by QEMU.
use crate::{args::Options, process::private_dir};
use anyhow::{Context, Result, ensure};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, OpenOptionsExt},
        io::AsRawFd,
    },
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: u32 = 4096;
const USER: u32 = 1000;

struct Archive<W> {
    out: W,
    inode: u32,
    available: u64,
    entries: u32,
}

impl<W: Write> Archive<W> {
    fn new(out: W) -> Self {
        Self {
            out,
            inode: 1,
            available: MAX_BYTES,
            entries: 0,
        }
    }

    fn padding(&mut self, bytes: usize) -> Result<()> {
        self.out.write_all(&[0u8; 3][..(4 - bytes % 4) % 4])?;
        Ok(())
    }

    fn entry(&mut self, name: &str, mode: u32, data: &[u8]) -> Result<()> {
        ensure!(name.len() < 4096, "Input path is too long for the guest");
        self.out.write_all(b"070701")?;
        let size = name.len() + 1;
        for field in [
            self.inode,
            mode,
            USER,
            USER,
            1,
            0,
            data.len() as u32,
            0,
            0,
            0,
            0,
            size as u32,
            0,
        ] {
            write!(self.out, "{field:08x}")?;
        }
        self.out.write_all(name.as_bytes())?;
        self.out.write_all(&[0])?;
        self.padding(110 + size)?;
        self.out.write_all(data)?;
        self.padding(data.len())?;
        self.inode += 1;
        Ok(())
    }

    // Anchor every child lookup to its open parent. Do not follow links,
    // block on a FIFO or permit a growing file to bypass the byte limit.
    fn directory(&mut self, path: &Path, prefix: &str, depth: u8) -> Result<()> {
        ensure!(depth <= 32, "Guest input exceeds 32 directory levels");
        // A trailing slash or "/." would make the kernel follow a final
        // directory link before O_NOFOLLOW can check it.
        let normalized: PathBuf = path.components().collect();
        let dir = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(normalized)
            .context("--input needs a real directory")?;
        let parent = format!("/proc/self/fd/{}", dir.as_raw_fd());
        for child in fs::read_dir(parent)? {
            self.entries += 1;
            ensure!(
                self.entries <= MAX_ENTRIES,
                "Guest input exceeds 4096 entries"
            );
            let child = child?;
            let name = child
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!("Expected UTF-8 input names"))?;
            let dest = format!("{prefix}/{name}");
            let kind = child.file_type()?;
            if kind.is_dir() {
                self.entry(&dest, 0o040700, &[])?;
                self.directory(&child.path(), &dest, depth + 1)?;
            } else {
                ensure!(
                    kind.is_file(),
                    "Only regular input files and directories are allowed"
                );
                let file = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                    .open(child.path())?;
                let st = file.metadata()?;
                ensure!(st.is_file(), "Guest input changed during copy");
                ensure!(st.len() <= self.available, "Guest input exceeds 64 MiB");
                self.available -= st.len();
                let mut data = Vec::with_capacity(st.len() as usize);
                file.take(st.len() + 1).read_to_end(&mut data)?;
                ensure!(
                    data.len() as u64 == st.len(),
                    "Guest input changed during copy"
                );
                self.entry(&dest, 0o100600, &data)?;
            }
        }
        Ok(())
    }
}

fn vector(args: &[OsString], timeout: u32) -> Result<Vec<u8>> {
    ensure!(args.len() <= 128, "Too many guest arguments");
    let mut result = Vec::from(timeout.to_le_bytes());
    for arg in args {
        let bytes = arg.as_bytes();
        ensure!(
            !bytes.contains(&0) && result.len() + bytes.len() < 65536,
            "Guest arguments exceed 64 KiB"
        );
        result.extend(bytes);
        result.push(0);
    }
    Ok(result)
}

pub fn validate_names(names: &[String]) -> Result<()> {
    ensure!(names.len() <= 32, "A guest can return up to 32 named files");
    for (i, name) in names.iter().enumerate() {
        let bytes = name.as_bytes();
        let drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
        ensure!(
            !drive
                && bytes.len() <= 254
                && !bytes.iter().any(|&c| c.is_ascii_control() || c == b'\\')
                && name
                    .split('/')
                    .all(|s| !s.is_empty() && s != "." && s != ".."),
            "--collect requires a relative file name of up to 254 UTF-8 bytes"
        );
        let path = Path::new(name);
        ensure!(
            names[..i]
                .iter()
                .all(|old| !path.starts_with(old) && !Path::new(old).starts_with(path)),
            "Conflicting --collect paths"
        );
    }
    Ok(())
}

pub fn append(mut file: File, opts: &Options, metal: bool) -> Result<()> {
    let len = file.metadata()?.len() as usize;
    let mut archive = Archive::new(std::io::BufWriter::new(&mut file));
    archive.padding(len)?;
    archive.entry("input/work", 0o040700, &[])?;
    if let Some(input) = &opts.input {
        archive.directory(input, "input/work", 0)?;
    }
    let timeout = if metal { 240_000 } else { 60_000 };
    archive.entry("input/case-0", 0o100600, &vector(&opts.trailing, timeout)?)?;
    let mut manifest = String::new();
    for name in &opts.collect {
        manifest.push_str(name);
        manifest.push('\n');
    }
    archive.entry("input/outputs", 0o100600, manifest.as_bytes())?;
    if !opts.collect.is_empty() {
        archive.entry("input/transfer", 0o100600, &[])?;
    }
    archive.entry("TRAILER!!!", 0, &[])?;
    archive.out.flush()?;
    Ok(())
}

// Stream the declared lengths in order. Truncated or extra bytes discard
// the entire result directory, even if earlier files were already complete.
pub fn save(folder: &Path, names: &[String], lengths: &[u32], mut input: impl Read) -> Result<()> {
    validate_names(names)?;
    ensure!(
        lengths.len() == names.len()
            && !lengths.is_empty()
            && lengths.iter().copied().map(u64::from).sum::<u64>() <= MAX_BYTES,
        "Invalid guest file list"
    );
    fs::create_dir_all(folder)?;
    let dest = private_dir("run-").tempdir_in(folder)?;
    for (name, &length) in names.iter().zip(lengths) {
        let file = dest.path().join(name);
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(file.parent().unwrap())?;
        let mut output = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(file)?;
        let size = u64::from(length);
        ensure!(
            std::io::copy(&mut input.by_ref().take(size), &mut output)? == size,
            "Incomplete guest file transfer"
        );
    }
    ensure!(
        input.read(&mut [0])? == 0,
        "Extra data in guest file transfer"
    );
    let path = dest.keep();
    eprintln!(
        "Saved {} guest file{} in {}",
        names.len(),
        if names.len() == 1 { "" } else { "s" },
        path.file_name().unwrap().to_string_lossy()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn vector_preserves_all_arguments() {
        assert_eq!(
            vector(&["".into(), "a b".into(), "x".into()], 60000).unwrap(),
            b"\x60\xea\0\0\0a b\0x\0"
        );
        assert!(vector(&vec!["".into(); 129], 1).is_err());
        assert!(vector(&["a".repeat(65532).into()], 1).is_err());
    }

    #[test]
    fn output_paths_are_unique_and_bounded() {
        assert!(validate_names(&["a/b".into(), "ab".into(), "片".into()]).is_ok());
        for name in [
            "",
            "a//b",
            "a/",
            "../x",
            "a/../b",
            "/absolute",
            "a\\b",
            "x:y",
            "a\nb",
            "a/./b",
        ] {
            assert!(validate_names(&[name.into()]).is_err());
        }
        assert!(validate_names(&["a".into(), "a/b".into()]).is_err());
        assert!(validate_names(&["a/b".into(), "a".into()]).is_err());
        assert!(validate_names(&["a".into(), "a".into()]).is_err());
        assert!(validate_names(&["片".repeat(85)]).is_err());
    }

    #[test]
    fn snapshots_reject_links_large_files_and_excess_depth() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        fs::create_dir(root.join("folder"))?;
        fs::write(root.join("folder/.file"), b"data")?;
        let mut out = vec![];
        Archive::new(&mut out).directory(root, "input/work", 0)?;
        assert_eq!(out.len() % 4, 0);
        assert!(out.windows(23).any(|w| w == b"input/work/folder/.file"));
        symlink("folder", root.join("link"))?;
        assert!(Archive::new(Vec::new()).directory(root, "work", 0).is_err());
        for path in ["link", "link/", "link/.", "folder/.file"] {
            assert!(
                Archive::new(Vec::new())
                    .directory(&root.join(path), "work", 0)
                    .is_err()
            );
        }
        fs::remove_file(root.join("link"))?;
        let pipe = root.join("fifo");
        assert!(
            std::process::Command::new("mkfifo")
                .arg(&pipe)
                .status()?
                .success()
        );
        assert!(Archive::new(Vec::new()).directory(root, "work", 0).is_err());
        fs::remove_file(pipe)?;
        File::create(root.join("huge"))?.set_len(MAX_BYTES + 1)?;
        assert!(Archive::new(Vec::new()).directory(root, "work", 0).is_err());
        fs::remove_file(root.join("huge"))?;
        fs::create_dir_all(root.join("d/".repeat(33)))?;
        assert!(Archive::new(Vec::new()).directory(root, "work", 0).is_err());
        Ok(())
    }

    #[test]
    fn private_outputs_are_bounded_and_preserve_bytes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let target = temp.path().join("artifacts");
        let names = [
            "out/二.bin".to_owned(),
            "empty".to_owned(),
            "tail".to_owned(),
        ];
        let data = [[0, 255, 10].repeat(65537), vec![], vec![42, 0, 13]];
        let lengths = data.each_ref().map(|bytes| bytes.len() as u32);
        let raw = data.concat();
        assert!(save(&target, &names, &lengths[..1], &raw[..]).is_err());
        assert!(save(&target, &names, &[MAX_BYTES as u32, 0, 1], &raw[..]).is_err());
        assert!(save(&target, &["../escape".to_owned()], &[0], &raw[..]).is_err());
        assert!(!target.exists());
        assert!(save(&target, &names, &lengths, &raw[..raw.len() - 1]).is_err());
        assert!(save(&target, &names, &[0, 0, 0], &raw[..]).is_err());
        assert_eq!(fs::read_dir(&target)?.count(), 0);
        for _ in 0..2 {
            save(&target, &names, &lengths, &raw[..])?;
        }
        let dirs: Vec<_> = fs::read_dir(target)?.collect::<std::io::Result<_>>()?;
        assert_eq!(dirs.len(), 2);
        for dir in dirs {
            assert!(dir.file_name().as_bytes().starts_with(b"run-"));
            assert_eq!(dir.metadata()?.permissions().mode() & 0o777, 0o700);
            for (name, bytes) in names.iter().zip(&data) {
                let file = dir.path().join(name);
                assert_eq!(fs::metadata(&file)?.permissions().mode() & 0o777, 0o600);
                assert_eq!(&fs::read(file)?, bytes);
            }
        }
        Ok(())
    }
}
