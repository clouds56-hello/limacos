use anyhow::{Result, bail, ensure};
use std::{collections::HashSet, ffi::OsString, path::PathBuf};

use crate::package::Arch;

pub const HELP: &str = "\
Launch a staged application on Linux

  ./mac [run] [--arch auto|native|arm64|x86_64] [--vm] [--prefix directory] [-- arguments...]
  ./mac [run] --input directory [--collect file ... --artifacts directory] [-- arguments...]
  ./mac --verify [--arch arm64|x86_64]
  ./mac deps <Mach-O file> [--arch arm64|x86_64] [--root directory] [--system directory]

The default CPU is native when present. --vm selects the ARM64 Linux guest.
File transfer applies to guest CLI programs. It includes hidden input files.
The guest gets a fresh copy of the input directory and cannot update it.
Only run trusted applications. Use -- before arguments for the application.";

#[derive(Default, Debug)]
pub struct Options {
    pub arch: Option<Arch>,
    pub vm: bool,
    pub verify: bool,
    pub help: bool,
    pub prefix: Option<PathBuf>,
    pub input: Option<PathBuf>,
    pub collect: Vec<String>,
    pub artifacts: Option<PathBuf>,
    // A one-off developer invocation uses the original host file. Persistent
    // packages always carry their own application and reject this option.
    pub source: Option<PathBuf>,
    pub trailing: Vec<OsString>,
}

fn name(value: OsString) -> Result<String> {
    value
        .into_string()
        .map_err(|_| anyhow::anyhow!("Expected a UTF-8 option"))
}

impl Options {
    pub fn parse(args: impl IntoIterator<Item = OsString>) -> Result<Self> {
        let mut out = Self::default();
        let mut seen = HashSet::new();
        let mut rest = args.into_iter().peekable();
        if rest.peek().is_some_and(|s| s == "run") {
            rest.next();
        }
        while let Some(arg) = rest.next() {
            if arg == "--" {
                out.trailing.extend(rest);
                break;
            }
            let flag = name(arg)?;
            ensure!(
                flag == "--collect" || seen.insert(flag.clone()),
                "Duplicate launcher option"
            );
            let mut value = || {
                rest.next()
                    .filter(|s| !s.is_empty() && s != "--")
                    .ok_or_else(|| anyhow::anyhow!("Missing launcher option value"))
            };
            match flag.as_str() {
                "--help" | "-h" => out.help = true,
                "--verify" => out.verify = true,
                "--vm" => out.vm = true,
                "--prefix" => out.prefix = Some(value()?.into()),
                "--input" => out.input = Some(value()?.into()),
                "--collect" => out.collect.push(name(value()?)?),
                "--artifacts" => out.artifacts = Some(value()?.into()),
                "--source" => out.source = Some(value()?.into()),
                "--arch" => {
                    out.arch = match name(value()?)?.as_str() {
                        "arm64" => Some(Arch::Arm64),
                        "x86_64" => Some(Arch::Intel),
                        "native" => Some(Arch::host()?),
                        "auto" => None,
                        _ => bail!("Request one CPU with --arch arm64, x86_64, native or auto"),
                    }
                }
                _ => bail!("Unknown launcher option. Use -- before application arguments"),
            }
        }
        if out.vm {
            ensure!(
                out.arch.is_none_or(|arch| arch == Arch::Arm64),
                "--vm requires ARM64"
            );
            out.arch = Some(Arch::Arm64);
        }
        ensure!(
            out.artifacts.is_some() != out.collect.is_empty(),
            "Use --collect with --artifacts"
        );
        ensure!(
            !out.verify
                || (out.trailing.is_empty()
                    && out.prefix.is_none()
                    && out.source.is_none()
                    && !out.transfers()),
            "--verify accepts only an architecture selection"
        );
        Ok(out)
    }

    pub fn transfers(&self) -> bool {
        self.input.is_some() || !self.collect.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(a: &[&str]) -> Result<Options> {
        Options::parse(a.iter().map(OsString::from))
    }

    #[test]
    fn literal_args_and_cpu_constraints() {
        let o = options(&["run", "--vm", "--", "--arch", "both", "", "a b", "$(test)"]).unwrap();
        assert_eq!(o.arch, Some(Arch::Arm64));
        assert_eq!(o.trailing, ["--arch", "both", "", "a b", "$(test)"]);
        for a in [
            &["--arch", "x86_64", "--vm"][..],
            &["--arch", "both"],
            &["--arch"],
            &["--vm", "--vm"],
            &["--collect", "a"],
            &["--artifacts", "out"],
            &["--verify", "--", "x"],
            &["--verify", "--source", "file"],
            &["--input", ""],
            &["--version"],
        ] {
            assert!(options(a).is_err());
        }
    }
}
