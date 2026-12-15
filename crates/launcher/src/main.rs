//! Entry point for a staged application. No toolchain lookup, project parsing,
//! dependency installation or code generation occurs during launch.
mod args;
mod darling;
mod deps;
mod package;
mod process;
mod vm;

use anyhow::{Context, Result, ensure};
use args::Options;
use package::{Arch, Route};
use std::{
    env,
    fs::File,
    path::Path,
    process::{Command, ExitCode},
};

fn probe(dir: &Path, arch: Arch, window: bool, options: &Options) -> Result<i32> {
    ensure!(
        options.prefix.is_none() && options.source.is_none(),
        "The probe needs no Darling prefix or source"
    );
    let file = dir.join("macho-probe");
    let mut cmd = if arch == Arch::host()? {
        Command::new(file)
    } else {
        let (qemu, key, sysroot) = match arch {
            Arch::Arm64 => ("qemu-aarch64", "AARCH64_SYSROOT", "/usr/aarch64-linux-gnu"),
            Arch::Intel => ("qemu-x86_64", "X86_64_SYSROOT", "/usr/x86_64-linux-gnu"),
        };
        let mut cmd = Command::new(qemu);
        cmd.arg("-L")
            .arg(env::var_os(key).unwrap_or_else(|| sysroot.into()))
            .arg(file);
        cmd
    };
    if window {
        ensure!(
            options.trailing.is_empty(),
            "The counter takes no arguments"
        );
        cmd.arg("--window");
    } else {
        ensure!(
            !options.trailing.first().is_some_and(|v| v == "--window"),
            "Use the counter to open a window"
        );
        cmd.stdin(File::open(dir.join("program"))?)
            .args(&options.trailing);
    }
    Ok(process::code(cmd.status().context(
        "Cannot run the staged probe. Check the selected translator",
    )?))
}

fn run() -> Result<i32> {
    if env::args_os().nth(1).is_some_and(|arg| arg == "deps") {
        return deps::run(env::args_os().skip(2));
    }
    let options = Options::parse(env::args_os().skip(1))?;
    if options.help {
        println!("{}", args::HELP);
        return Ok(0);
    }
    let executable = env::current_exe()?;
    let root = executable.parent().context("Missing launcher directory")?;
    let manifest = package::load(root)?;
    for arch in manifest.select(&options)? {
        let build = &manifest.builds[&arch];
        let vm = matches!(build.launch, Route::Vm(_));
        ensure!(!options.vm || vm, "The selected build has no ARM64 VM");
        ensure!(
            vm || !options.transfers(),
            "File transfer requires an ARM64 CLI run in the VM"
        );
        let dir = build.verify(root, arch)?;
        if let Route::Darling(app) = &build.launch {
            app.validate(root, &dir, arch, &options)?;
        }
        if options.verify {
            println!("Verified {} payload", arch.name());
            continue;
        }
        return match &build.launch {
            Route::Probe { window } => probe(&dir, arch, *window, &options),
            Route::Darling(app) => app.execute(root, &dir, arch, &options),
            Route::Vm(guest) => guest.execute(root, &dir, &options),
        };
    }
    Ok(0)
}

fn main() -> ExitCode {
    match run() {
        Ok(status) => ExitCode::from(status as u8),
        Err(error) => {
            eprintln!("mac: {error:#}");
            ExitCode::from(2)
        }
    }
}
