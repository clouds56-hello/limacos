use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=src/view.m");
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "macos" {
        return;
    }
    let cpu = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => panic!("Expected an ARM64 or Intel macOS target"),
    };
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("view.o");
    let status = Command::new("clang")
        .args([
            "-target",
            &format!("{cpu}-apple-macos11.0"),
            "-nostdinc",
            "-O2",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-c",
            "src/view.m",
            "-o",
        ])
        .arg(&output)
        .status()
        .expect("Clang is required for the AppKit view");
    assert!(status.success());
    println!("cargo:rustc-link-arg={}", output.display());
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=dylib=objc.A");
}
