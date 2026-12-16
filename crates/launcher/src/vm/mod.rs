//! QEMU owns no host filesystem mount, network device or desktop connection.
//! Interactive apps talk to the viewer via its private pair of pipes. CLI
//! collection uses a write-only virtio port backed by a private scratch file.
mod archive;
mod protocol;

use crate::{
    args::Options,
    package,
    process::{capture, inherit, private_dir, read_limited},
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Guest {
    pub viewer: Option<String>,
    pub metal: bool,
}

fn emulator(home: &Path) -> Result<(PathBuf, Option<PathBuf>)> {
    let name = "qemu-system-aarch64";
    let configured = env::var_os("QEMU_SYSTEM_AARCH64").map(PathBuf::from);
    let command = configured.as_deref().unwrap_or_else(|| Path::new(name));
    let executable = |p: &Path| {
        fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    };
    let path = env::var_os("PATH").unwrap_or_default();
    let resolved = if command.components().count() > 1 {
        executable(command).then(|| command.to_path_buf())
    } else {
        env::split_paths(&path)
            .map(|p| p.join(command))
            .find(|p| executable(p))
    };
    let private = home.join("tools/qemu");
    let local = private.join("bin").join(name);
    let target = resolved
        .or_else(|| (configured.is_none() && executable(&local)).then(|| local.clone()))
        .context("Install qemu-system-aarch64 or set QEMU_SYSTEM_AARCH64")?;
    let file = std::path::absolute(target)?;
    let library = (file == local).then(|| private.join("lib"));
    Ok((file, library))
}

fn command(program: &Path, work: &Path) -> Command {
    let mut child = Command::new(program);
    child
        .current_dir(work)
        .env_clear()
        .env("HOME", work)
        .env("TMPDIR", work)
        .env("TZ", "UTC")
        .env("LC_ALL", "C")
        .stdin(Stdio::null());
    inherit(&mut child, &["PATH"]);
    child
}

// A CLI run appends input to a private copy of the initramfs. Never put
// that copy in the system temp directory, which is often backed by RAM.
fn scratch(base: &Path) -> Result<tempfile::TempDir> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(base)
        .context(
            "Cannot create work directory. Set MAC_RUNNER_WORKDIR to a writable directory on disk",
        )?;
    let tmp = private_dir(".guest-")
        .tempdir_in(base)
        .context("Cannot create guest workspace. Check MAC_RUNNER_WORKDIR")?;
    let kind = rustix::fs::statfs(tmp.path())?.f_type as u32;
    ensure!(
        !matches!(kind, 0x0102_1994 | 0x8584_58f6),
        "Set MAC_RUNNER_WORKDIR to a directory on disk. Work storage is RAM-backed"
    );
    Ok(tmp)
}

fn work_directory(home: &Path) -> Result<PathBuf> {
    if let Some(path) = env::var_os("MAC_RUNNER_WORKDIR") {
        ensure!(!path.is_empty(), "MAC_RUNNER_WORKDIR cannot be empty");
        return Ok(std::path::absolute(path)?);
    }
    // A moved, self-contained VM can live on a read-only filesystem
    // without a managed installation beside it.
    if !home.is_dir() && env::var_os("MAC_RUNNER_HOME").is_none() {
        let cache = env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".cache")));
        if let Some(path) = cache {
            return Ok(std::path::absolute(path.join("mac-runner"))?);
        }
    }
    Ok(home.to_owned())
}

fn display(
    program: &Path,
    work: &Path,
    title: &str,
    qemu: &Path,
    libs: Option<PathBuf>,
) -> Result<Command> {
    let mut child = command(program, work);
    child
        .env("LC_ALL", "C.UTF-8")
        .arg(title)
        .arg(qemu)
        .stdout(Stdio::null());
    inherit(
        &mut child,
        &[
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XDG_RUNTIME_DIR",
            "XAUTHORITY",
            "QT_QPA_PLATFORM",
        ],
    );
    if env::var_os("DISPLAY").is_some()
        && env::var_os("XAUTHORITY").is_none()
        && let Some(home) = env::var_os("HOME")
    {
        child.env("XAUTHORITY", PathBuf::from(home).join(".Xauthority"));
    }
    if let Some(lib) = libs {
        child.env("MAC_RUNNER_QEMU_LIBS", lib);
    }
    Ok(child)
}

impl Guest {
    pub fn execute(&self, root: &Path, dir: &Path, opts: &Options) -> Result<i32> {
        ensure!(
            opts.prefix.is_none() && opts.source.is_none(),
            "The ARM64 VM uses its own application and prefix"
        );
        let live = self.viewer.is_some();
        ensure!(!live || !self.metal, "Unexpected Metal window");
        ensure!(
            !(live || self.metal) || (opts.trailing.is_empty() && !opts.transfers()),
            "Arguments and file transfers are for CLI applications"
        );
        archive::validate_names(&opts.collect)?;
        let home = package::runner_home(root)?;
        let (qemu, libs) = emulator(&home)?;
        let tmp = scratch(&work_directory(&home)?)?;
        let work = tmp.path();
        let kernel = dir.join("kernel");
        let image = dir.join("boot.img");
        let mut cmd = if let Some(title) = &self.viewer {
            ensure!(
                !title.is_empty() && !title.chars().any(char::is_control),
                "Invalid window title"
            );
            eprintln!(
                "Opening a temporary ARM64 window. Closing the viewer discards this VM and its files."
            );
            display(&dir.join("viewer"), work, title, &qemu, libs)?
        } else {
            let mut cmd = command(&qemu, work);
            if let Some(lib) = libs {
                cmd.env("LD_LIBRARY_PATH", lib);
            }
            cmd
        };
        let boot = if live {
            image
        } else {
            let mut source = File::open(image)?;
            let dest = work.join("boot.img");
            let mut output = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&dest)?;
            io::copy(&mut source, &mut output).context(
                "Cannot copy guest image. Check disk capacity or set MAC_RUNNER_WORKDIR",
            )?;
            archive::append(output, opts, self.metal)?;
            dest
        };
        cmd.args([
            "-M",
            "virt",
            "-accel",
            "tcg,thread=multi",
            "-cpu",
            "max",
            "-m",
            if live { "8192" } else { "5120" },
            "-smp",
            "4",
            "-nodefaults",
            "-display",
            "none",
            "-no-reboot",
            "-serial",
            if live { "file:boot.log" } else { "stdio" },
            "-nic",
            "none",
            "-kernel",
        ])
        .arg(kernel)
        .arg("-initrd")
        .arg(boot)
        .args([
            "-append",
            "rdinit=/entry console=ttyAMA0 panic=1 rootfstype=ramfs loglevel=4",
        ]);
        let console = if live {
            cmd.args([
                "-device",
                "virtio-serial-pci",
                "-chardev",
                "stdio,id=display,signal=off",
                "-device",
                "virtserialport,chardev=display,name=display,nr=1",
            ]);
            let status = cmd.status().context("Cannot start the native viewer")?;
            if status.code() == Some(130) {
                return Ok(130);
            }
            ensure!(status.success(), "The ARM64 display stopped");
            read_limited(&mut File::open(work.join("boot.log"))?, 1024 * 1024)?
        } else {
            if !opts.collect.is_empty() {
                cmd.args([
                    "-device",
                    "virtio-serial-pci",
                    "-chardev",
                    "file,id=collected,path=files.bin",
                    "-device",
                    "virtserialport,chardev=collected,name=collected,nr=1",
                ]);
            }
            let (status, console) = capture(&mut cmd, 600, 16 * 1024 * 1024)?;
            ensure!(status.success(), "QEMU could not run the guest");
            console
        };
        let result = protocol::decode(&console, opts.collect.len())?;
        if live {
            ensure!(result.status == 0, "Guest desktop session failed");
            return protocol::exit(&result.stdout);
        }
        io::stdout().write_all(&result.stdout)?;
        io::stderr().write_all(&result.stderr)?;
        if result.status == 0
            && let Some(dest) = &opts.artifacts
        {
            archive::save(
                dest,
                &opts.collect,
                &result.lengths,
                File::open(work.join("files.bin"))?,
            )?;
        }
        Ok(result.status)
    }
}
