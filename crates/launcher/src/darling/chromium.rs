//! Argument handling for the pinned macOS browser and editor.
use anyhow::{Context, Result};
use serde::Deserialize;
use std::{ffi::OsString, fmt::Write, os::unix::ffi::OsStrExt, path::Path};

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum App {
  Chromium,
  Vscode,
}

fn file_url(path: &Path) -> String {
  let mut url = String::from("file:///Volumes/SystemRoot");
  for &byte in path.as_os_str().as_bytes() {
    if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
      url.push(byte as char);
    } else {
      write!(&mut url, "%{byte:02X}").unwrap();
    }
  }
  url
}

impl App {
  pub(super) fn arguments(
    self,
    executable: &Path,
    defaults: &[String],
    settings: &mut Vec<String>,
    args: &[OsString],
  ) -> Result<Vec<OsString>> {
    let code = self == Self::Vscode;
    // VS Code's own bin/code invokes Electron in Node mode for CLI queries.
    // Run its bundled script without a shell, host Node, or Bun.
    if code {
      settings.push("VSCODE_CLI=1".to_owned());
      if args.iter().take_while(|a| *a != "--").any(|a| {
        matches!(
          a.to_str(),
          Some("--version" | "-v" | "--help" | "-h" | "--list-extensions")
        )
      }) {
        let contents = executable
          .parent()
          .and_then(Path::parent)
          .context("Missing Code bundle")?;
        let mut script = OsString::from("/Volumes/SystemRoot");
        script.push(contents.join("Resources/app/out/cli.js"));
        settings.push("ELECTRON_RUN_AS_NODE=1".to_owned());
        let mut result = vec![script];
        result.extend_from_slice(args);
        return Ok(result);
      }
    }
    let mut result: Vec<_> = defaults.iter().map(OsString::from).collect();
    // A single host path should open from the caller's working directory.
    // Electron handles file URLs itself instead of delegating to AppKit.
    if let [value] = args
      && !value.as_bytes().starts_with(b"-")
      && let Ok(path) = Path::new(value).canonicalize()
      && (path.is_file() || (code && path.is_dir()))
    {
      let mut arg = OsString::new();
      if code {
        arg.push(if path.is_dir() {
          "--folder-uri="
        } else {
          "--file-uri="
        });
      }
      arg.push(file_url(&path));
      result.push(arg);
    } else {
      result.extend_from_slice(args);
    }
    Ok(result)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn queries_use_bundled_cli_only_for_code() -> Result<()> {
    let exe = Path::new("/Code.app/Contents/MacOS/Code");
    let mut settings = Vec::new();
    let defaults = ["--disable-gpu".to_owned()];
    let args = ["--list-extensions".into(), "--show-versions".into()];
    let query = App::Vscode.arguments(exe, &defaults, &mut settings, &args)?;
    assert_eq!(
      query[0],
      "/Volumes/SystemRoot/Code.app/Contents/Resources/app/out/cli.js"
    );
    assert_eq!(query[1..], args);
    assert!(settings.iter().any(|s| s == "ELECTRON_RUN_AS_NODE=1"));
    settings.clear();
    let browser = App::Chromium.arguments(exe, &defaults, &mut settings, &["--version".into()])?;
    assert_eq!(browser, ["--disable-gpu", "--version"]);
    assert!(settings.is_empty());
    let explicit = [OsString::from("--"), OsString::from("--version")];
    assert_eq!(
      App::Vscode.arguments(exe, &[], &mut settings, &explicit)?,
      explicit
    );
    assert_eq!(settings, ["VSCODE_CLI=1"]);
    Ok(())
  }

  #[test]
  fn encodes_existing_files_and_preserves_options() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("hello 你好#100%.txt");
    std::fs::write(&file, b"")?;
    let args = [file.clone().into_os_string()];
    let mut settings = Vec::new();
    let editor = App::Vscode.arguments(&file, &[], &mut settings, &args)?;
    let url = file_url(&file.canonicalize()?);
    assert!(url.ends_with("/hello%20%E4%BD%A0%E5%A5%BD%23100%25.txt"));
    assert_eq!(editor, [OsString::from(format!("--file-uri={url}"))]);
    let page = App::Chromium.arguments(&file, &[], &mut settings, &args)?;
    assert_eq!(page, [OsString::from(url)]);
    let flags = ["--app=data:text/html,%3Ctitle%3ETest".into()];
    assert_eq!(
      App::Chromium.arguments(&file, &[], &mut settings, &flags)?,
      flags
    );
    Ok(())
  }

  #[test]
  fn only_code_opens_a_single_directory_as_a_workspace() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let folder = dir.path().join("Project #42%");
    std::fs::create_dir(&folder)?;
    let mut settings = Vec::new();
    let args = [folder.clone().into_os_string()];
    let url = file_url(&folder.canonicalize()?);
    assert!(url.ends_with("/Project%20%2342%25"));
    assert_eq!(
      App::Vscode.arguments(&folder, &[], &mut settings, &args)?,
      [OsString::from(format!("--folder-uri={url}"))]
    );
    assert_eq!(
      App::Chromium.arguments(&folder, &[], &mut settings, &args)?,
      args
    );
    Ok(())
  }
}
