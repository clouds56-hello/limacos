//! One Linux process per reviewed macOS program, with a matching CPU ABI.
#[cfg(not(all(
    target_os = "linux",
    target_env = "gnu",
    any(target_arch = "x86_64", target_arch = "aarch64")
)))]
compile_error!("This experiment requires x86_64 or arm64 Linux with glibc");

#[cfg(target_arch = "aarch64")]
mod arm64;
mod files;
mod libsystem;
mod loader;
#[cfg(feature = "window")]
mod window;

use anyhow::{Context, Result, bail, ensure};
use object::Architecture;
use object::read::macho::{FatArch, FatHeader};
use sha2::{Digest, Sha256};
use std::ffi::CString;
use std::io::{IsTerminal, Read};
use std::os::unix::ffi::OsStrExt;

#[cfg(target_arch = "x86_64")]
pub const CPU: Architecture = Architecture::X86_64;
#[cfg(target_arch = "x86_64")]
pub const ARCH: &str = "x86_64";
#[cfg(target_arch = "aarch64")]
pub const CPU: Architecture = Architecture::Aarch64;
#[cfg(target_arch = "aarch64")]
pub const ARCH: &str = "arm64";

fn pinned_name(digest: &str) -> Option<&'static str> {
    include_str!("../fixtures.sha256").lines().find_map(|line| {
        let (hash, name) = line.split_once("  ")?;
        (hash == digest).then_some(name)
    })
}

fn fixture(bytes: &[u8]) -> Result<(&[u8], &'static str)> {
    let digest = format!("{:x}", Sha256::digest(bytes));
    let Some(name) = pinned_name(&digest) else {
        bail!("unknown SHA-256 {digest}, refusing to run unreviewed input")
    };
    let thin = format!("aapt2-{ARCH}");
    match name {
        "hello-clang" | "hello-gcc" if CPU == Architecture::X86_64 => Ok((bytes, "hello")),
        "hello-clang" | "hello-gcc" => bail!("the Intel hello fixtures require an x86_64 runner"),
        "aapt2-arm64" | "aapt2-x86_64" => {
            ensure!(name == thin, "{name} cannot run in the {ARCH} runner");
            Ok((bytes, "aapt2"))
        }
        "hello-universal" | "aapt2-macos" => {
            let arch = FatHeader::parse_arch32(bytes)?
                .iter()
                .find(|a| a.architecture() == CPU)
                .with_context(|| format!("missing {ARCH} slice"))?;
            let slice = arch.data(bytes)?;
            let (expected, program) = if name == "aapt2-macos" {
                (thin.as_str(), "aapt2")
            } else {
                ("hello-gcc", "hello")
            };
            ensure!(
                pinned_name(&format!("{:x}", Sha256::digest(slice))) == Some(expected),
                "unexpected slice"
            );
            Ok((slice, program))
        }
        _ => bail!("unsupported fixture {name}"),
    }
}

fn main() -> Result<()> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--window")) {
        #[cfg(not(feature = "window"))]
        bail!("build with --features window for the counter example");
        #[cfg(feature = "window")]
        {
            ensure!(
                std::env::args_os().len() == 2,
                "--window takes no arguments"
            );
            let image = include_bytes!(concat!(env!("OUT_DIR"), "/Counter"));
            // SAFETY: only the image generated from window/counter.m is embedded.
            return unsafe {
                loader::run(
                    image,
                    &[CString::new("Counter")?],
                    std::env::var_os("MACHO_TRACE").is_some(),
                )
            };
        }
    }
    ensure!(
        !std::io::stdin().is_terminal(),
        "pipe a reviewed Mach-O fixture to stdin"
    );
    let mut input = Vec::new();
    const LIMIT: u64 = 12 * 1024 * 1024;
    std::io::stdin().take(LIMIT + 1).read_to_end(&mut input)?;
    ensure!(input.len() as u64 <= LIMIT, "input exceeds 12 MiB");
    let (bytes, name) = fixture(&input)?;
    let mut args = vec![CString::new(name)?];
    for arg in std::env::args_os().skip(1) {
        args.push(CString::new(arg.as_bytes())?);
    }
    if name == "aapt2" {
        ensure!(
            matches!(
                args.get(1).map(|a| a.as_bytes()),
                Some(b"version" | b"--help" | b"compile")
            ),
            "the AAPT2 experiment covers version, --help and compile"
        );
    } else {
        ensure!(args.len() == 1, "the hello fixtures take no arguments");
    }
    // SAFETY: use the exact bytes verified above and keep their storage alive.
    // The guest and its exit handlers run in this short-lived host process.
    unsafe { loader::run(bytes, &args, std::env::var_os("MACHO_TRACE").is_some()) }
}
