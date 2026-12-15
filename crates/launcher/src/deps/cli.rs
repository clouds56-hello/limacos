use super::{Arch, Location, Request, Root, framework};
use anyhow::{Context, Result, bail, ensure};
use std::{collections::HashSet, ffi::OsString, io, path::PathBuf};

const HELP: &str = "\
Read a Mach-O dependency graph as JSON without starting the program

  ./mac deps <executable> [--arch native|arm64|x86_64] [--root directory]
             [--system directory] [--framework-path directory]

--root bounds app lookups and defaults to the executable's directory.
--system is a Darling guest filesystem. Absolute imports are unchecked without it.
--framework-path checks a private override directory before regular lookups.
Exit codes are 0 for no required failures, 1 for unresolved required imports,
and 2 for invalid arguments or analysis errors.";

pub fn run(args: impl Iterator<Item = OsString>) -> Result<i32> {
    let mut args = args.peekable();
    if args.peek().is_some_and(|a| a == "--help" || a == "-h") {
        println!("{HELP}");
        return Ok(0);
    }
    let file = PathBuf::from(args.next().context("Expected a Mach-O file")?)
        .canonicalize()
        .context("Cannot locate the Mach-O input")?;
    let mut arch = Arch::host()?;
    let mut root = file.parent().context("Expected a Mach-O file")?.to_owned();
    let mut system = None;
    let mut frameworks = None;
    let mut planned = HashSet::new();
    let mut seen = HashSet::new();
    while let Some(flag) = args.next() {
        let flag = flag.to_str().context("Invalid dependency option")?;
        ensure!(
            flag == "--plan-framework" || seen.insert(flag.to_owned()),
            "Duplicate dependency option"
        );
        let value = args
            .next()
            .filter(|v| !v.is_empty())
            .context("Missing dependency option value")?;
        match flag {
            "--root" => root = value.into(),
            "--system" => system = Some(Root::new(value.as_ref())?),
            "--framework-path" => frameworks = Some(Root::new(value.as_ref())?),
            // The developer tools supply the exact wrapper paths that a
            // selected compatibility profile will later build during staging.
            "--plan-framework" => {
                let tail = value.to_str().context("Expected a framework name")?;
                ensure!(framework(tail) == Some(tail), "Invalid planned framework");
                planned.insert(tail.to_owned());
            }
            "--arch" => {
                arch = match value.to_str() {
                    Some("arm64") => Arch::Arm64,
                    Some("x86_64") => Arch::Intel,
                    Some("native") => Arch::host()?,
                    _ => bail!("Expected --arch arm64, x86_64 or native"),
                }
            }
            _ => bail!("Unknown dependency option"),
        }
    }
    ensure!(
        planned.is_empty() || frameworks.is_none(),
        "Select either planned or existing frameworks"
    );
    let app = Root::new(&root)?;
    let executable = Location::app(
        file.strip_prefix(&app.path)
            .context("Executable outside the app root")?
            .to_owned(),
    );
    let report = Request {
        arch,
        app,
        executable,
        system,
        frameworks,
        planned,
    }
    .resolve()?;
    let failed = report.summary.required_failures != 0;
    serde_json::to_writer(io::stdout().lock(), &report)?;
    println!();
    Ok(i32::from(failed))
}
