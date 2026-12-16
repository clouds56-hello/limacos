//! Exercise the installed CLI in a different working directory. A tiny
//! external provider stands in for Darling, so no downloads or Mac are needed.
use anyhow::Result;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Output},
};
use tempfile::TempDir;

fn cpu() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => unreachable!(),
    }
}

fn hash(file: &Path) -> Result<String> {
    Ok(hex::encode(Sha256::digest(fs::read(file)?)))
}

struct Fixture(TempDir);

impl Fixture {
    fn create() -> Result<Self> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let stage = root.join("staged");
        let app = stage.join(cpu()).join("app");
        fs::create_dir_all(&app)?;
        fs::copy(env!("CARGO_BIN_EXE_mac"), stage.join("mac"))?;
        let provider = root.join("provider");
        fs::write(
            &provider,
            r#"#!/bin/sh
[ "$1" = exec ] && [ -d "$DPREFIX" ] && [ -f "$2" ] || exit 1
shift 2
printf '%s\n' "$@"
printf 'stderr\n' >&2
exit 37
"#,
        )?;
        fs::set_permissions(provider, fs::Permissions::from_mode(0o700))?;
        let file = app.join("example");
        fs::write(&file, b"fixture")?;
        let sha = hash(&file)?;
        let data = json!({
            "format": 1,
            "host": cpu(),
            "launcher": hash(&stage.join("mac"))?,
            "builds": {
                (cpu()): {
                    "launch": { "kind": "darling", "state": "example", "file": "app/example", "sha256": sha },
                    "files": { "app": "directory", "app/example": sha }
                }
            }
        });
        fs::write(stage.join("launch.json"), serde_json::to_vec(&data)?)?;
        fs::rename(stage, root.join("moved app"))?;
        // This manifest and this directory must never control the launcher.
        fs::write(root.join("launch.json"), b"{}")?;
        fs::create_dir(root.join("empty-path"))?;
        Ok(Self(temp))
    }

    fn package(&self) -> &Path {
        self.0.path()
    }

    fn run(&self, args: &[&str]) -> Result<Output> {
        let cwd = self.package();
        Ok(Command::new(cwd.join("moved app/mac"))
            .current_dir(cwd)
            .env_clear()
            .env("HOME", cwd)
            .env("PATH", cwd.join("empty-path"))
            .env("DARLING_BIN", cwd.join("provider"))
            .args(args)
            .output()?)
    }
}

#[test]
fn relocatable_literal_argv_and_exit_status() -> Result<()> {
    let f = Fixture::create()?;
    assert!(f.run(&["--verify"])?.status.success());
    assert!(!f.package().join(".local").exists());
    let output = f.run(&[
        "run",
        "--arch",
        "native",
        "--prefix",
        "test prefix",
        "--",
        "a b",
        "",
        "$(exit 88)",
        "--vm",
    ])?;
    assert_eq!(output.status.code(), Some(37));
    assert_eq!(output.stdout, b"a b\n\n$(exit 88)\n--vm\n");
    assert_eq!(output.stderr, b"stderr\n");
    assert!(f.package().join("test prefix").is_dir());
    Ok(())
}

#[test]
fn rejects_the_wrong_route_unexpected_files_and_substitution() -> Result<()> {
    let f = Fixture::create()?;
    for args in [
        &["--vm"][..],
        &["--arch", "both"],
        &["--input", "other"],
        &["--source", "provider"],
        &["--verify", "--prefix", "other"],
    ] {
        assert_eq!(f.run(args)?.status.code(), Some(2));
    }
    let dir = f.package().join("moved app").join(cpu());
    let extra = dir.join("extra");
    fs::write(&extra, "unexpected")?;
    assert_eq!(f.run(&["--verify"])?.status.code(), Some(2));
    fs::remove_file(extra)?;
    fs::write(dir.join("app/example"), "modified")?;
    let output = f.run(&[])?;
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    assert!(!String::from_utf8_lossy(&output.stderr).contains(f.package().to_str().unwrap()));
    Ok(())
}

#[test]
fn manifest_is_strict_and_binds_the_launcher() -> Result<()> {
    let f = Fixture::create()?;
    let path = f.package().join("moved app/launch.json");
    let original: Value = serde_json::from_slice(&fs::read(&path)?)?;
    for (key, value) in [
        ("format", json!(2)),
        ("launcher", json!("0".repeat(64))),
        ("builds", json!({})),
        ("command", json!("unknown")),
    ] {
        let mut edited = original.clone();
        edited[key] = value;
        fs::write(&path, serde_json::to_vec(&edited)?)?;
        assert_eq!(f.run(&["--verify"])?.status.code(), Some(2));
    }
    Ok(())
}

#[cfg(target_arch = "x86_64")]
#[test]
fn vm_uses_disk_even_when_system_temp_is_unavailable() -> Result<()> {
    let temp = tempfile::tempdir_in(std::env::current_dir()?)?;
    let root = temp.path();
    let stage = root.join("staged");
    let arch = stage.join("arm64");
    fs::create_dir_all(&arch)?;
    let mac = stage.join("mac");
    fs::copy(env!("CARGO_BIN_EXE_mac"), &mac)?;
    let kernel = arch.join("kernel");
    let image = arch.join("boot.img");
    fs::write(&kernel, b"kernel")?;
    fs::write(&image, b"original")?;
    let manifest = json!({
        "format": 1, "host": cpu(), "launcher": hash(&mac)?,
        "builds": {"arm64": {
            "launch": {"kind":"vm", "metal":false},
            "files": {"kernel":hash(&kernel)?, "boot.img":hash(&image)?}
        }}
    });
    fs::write(stage.join("launch.json"), serde_json::to_vec(&manifest)?)?;
    let emulator = root.join("emulator");
    fs::write(
        &emulator,
        r#"#!/bin/sh
test "$TMPDIR" = "$PWD" && test -f boot.img || exit 4
case "$PWD" in
  */home/.guest-*|*/override/.guest-*) ;;
  *) exit 5 ;;
esac
printf 'MR1 MACHINE 0 6 61726d36340a\nMR1 CASE 0 0 0\nMR1 STDOUT 0 0 \nMR1 STDERR 0 0 \nMR1 END 0\n'
"#,
    )?;
    fs::set_permissions(&emulator, fs::Permissions::from_mode(0o700))?;
    for base in ["home", "override"] {
        let mut cmd = Command::new(&mac);
        cmd.env_clear()
            .current_dir(root)
            .env("TMPDIR", &kernel)
            .env("MAC_RUNNER_HOME", root.join("home"))
            .env("QEMU_SYSTEM_AARCH64", &emulator);
        if base == "override" {
            cmd.env("MAC_RUNNER_WORKDIR", base);
        }
        assert!(cmd.output()?.status.success());
        assert_eq!(fs::read(&image)?, b"original");
        assert_eq!(fs::read_dir(root.join(base))?.count(), 0);
    }
    // On hosts with an in-memory temp directory, exercise the rejection
    // path with the eight-byte fixture. The emulator must never start.
    if let Ok(ram) = tempfile::tempdir()
        && matches!(
            rustix::fs::statfs(ram.path())?.f_type as u32,
            0x0102_1994 | 0x8584_58f6
        )
    {
        let result = Command::new(&mac)
            .env_clear()
            .current_dir(root)
            .env("MAC_RUNNER_WORKDIR", ram.path())
            .env("QEMU_SYSTEM_AARCH64", &emulator)
            .output()?;
        assert_eq!(result.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&result.stderr).contains("RAM-backed"));
        assert_eq!(fs::read_dir(ram.path())?.count(), 0);
        assert_eq!(fs::read(&image)?, b"original");
    }
    Ok(())
}
