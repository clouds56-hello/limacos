//! Interactive display supervisor inside the unprivileged ARM64 guest.
//! The surrounding dbus-run-session supplies the bus. The viewer transports
//! frames and input through its own port, leaving stdout for the exit code.

use std::{
  env,
  io::{self, Error},
  os::unix::process::ExitStatusExt,
  process::{Child, Command, ExitCode, ExitStatus, Stdio},
  thread::sleep,
  time::{Duration, Instant},
};

struct Process(Child);

impl Drop for Process {
  fn drop(&mut self) {
    let _ = self.0.kill();
    let _ = self.0.wait();
  }
}

fn status(code: ExitStatus) -> i32 {
  code
    .code()
    .unwrap_or_else(|| 128 + code.signal().unwrap_or(1))
}

// xdotool takes an extended regular expression, even for an exact title.
fn pattern(title: &str) -> io::Result<String> {
  if title.is_empty() || title.len() > 1024 || title.chars().any(char::is_control) {
    return Err(Error::other("invalid window title"));
  }
  let mut result = String::from("^");
  for c in title.replace("{arch}", "arm64").chars() {
    if r"\^$.[]|()?*+{}".contains(c) {
      result.push('\\');
    }
    result.push(c);
  }
  result.push('$');
  Ok(result)
}

fn find_window(app: &mut Child, title: &str) -> io::Result<String> {
  let name = pattern(title)?;
  let deadline = Instant::now() + Duration::from_secs(360);
  while Instant::now() < deadline {
    if app.try_wait()?.is_some() {
      return Err(Error::other("app exited before opening its window"));
    }
    let result = Command::new("xdotool")
      .args(["search", "--onlyvisible", "--limit", "1", "--name", &name])
      .output()?;
    if result.status.success() {
      let id = String::from_utf8_lossy(&result.stdout);
      let id = id.trim();
      if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(id.to_owned());
      }
    }
    sleep(Duration::from_millis(200));
  }
  Err(Error::other("timed out waiting for a visible window"))
}

fn serve(title: &str, args: &[String], grace: Duration) -> io::Result<i32> {
  let mut app = Process(
    Command::new("darling")
      .arg("exec")
      .args(args)
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .spawn()?,
  );
  let id = find_window(&mut app.0, title)?;
  if !Command::new("xdotool")
    .args(["windowfocus", &id])
    .stdout(Stdio::null())
    .status()?
    .success()
  {
    return Err(Error::other("could not focus app window"));
  }
  let mut display = Process(
    Command::new("mac-runner-display")
      .arg(id)
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .spawn()?,
  );
  let mut deadline = None;
  loop {
    if let Some(code) = app.0.try_wait()? {
      return Ok(status(code));
    }
    if let Some(end) = deadline {
      if Instant::now() >= end {
        return Err(Error::other("app stayed open after its main window closed"));
      }
    } else if let Some(code) = display.0.try_wait()? {
      if !code.success() {
        return Err(Error::other("display channel stopped"));
      }
      // Start the deadline when the display client reports the window
      // closed. An interactive session can otherwise run indefinitely.
      deadline = Some(Instant::now() + grace);
    }
    sleep(Duration::from_millis(100));
  }
}

fn launch(args: &[String]) -> io::Result<(&str, &[String], Duration)> {
  let invalid = || Error::other("invalid guest session");
  let [mode, title, command @ ..] = args else {
    return Err(invalid());
  };
  // The translated browser took 384 seconds to exit after its last
  // window closed. Keep the usual three-minute limit for other apps.
  let (command, seconds) = match command {
    [flag, rest @ ..] if flag == "--chromium" => (rest, 480),
    _ => (command, 180),
  };
  if mode != "live" || command.len() < 3 || command[0] != "darling" || command[1] != "exec" {
    return Err(invalid());
  }
  Ok((title, &command[2..], Duration::from_secs(seconds)))
}

fn session() -> io::Result<i32> {
  let args = env::args().skip(1).collect::<Vec<_>>();
  let (title, command, grace) = launch(&args)?;
  if env::var_os("DISPLAY").is_none() || env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
    return Err(Error::other("invalid guest session"));
  }
  let result = serve(title, command, grace);
  let stopped = Command::new("darling")
    .arg("shutdown")
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .status();
  let code = result?;
  if !stopped?.success() {
    return Err(Error::other("Darling shutdown failed"));
  }
  Ok(code)
}

fn main() -> ExitCode {
  match session() {
    Ok(code) => {
      print!("{code}");
      ExitCode::SUCCESS
    }
    Err(error) => {
      eprintln!("Guest session failed. {error}");
      ExitCode::FAILURE
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn browser_grace_is_a_session_option_only() {
    let mut args = ["live", "New Tab", "darling", "exec", "app", "--chromium"]
      .map(String::from)
      .to_vec();
    let (title, command, grace) = launch(&args).unwrap();
    assert_eq!(title, "New Tab");
    assert_eq!(command, ["app", "--chromium"]);
    assert_eq!(grace.as_secs(), 180);

    args.insert(2, "--chromium".into());
    let (_, command, grace) = launch(&args).unwrap();
    assert_eq!(command, ["app", "--chromium"]);
    assert_eq!(grace.as_secs(), 480);
    for end in 0..6 {
      assert!(launch(&args[..end]).is_err());
    }
    args[2] = "--other".into();
    assert!(launch(&args).is_err());
    args[2] = "--chromium".into();
    args[4] = "shell".into();
    assert!(launch(&args).is_err());
  }

  #[test]
  fn title_is_literal_and_cpu_specific() {
    assert_eq!(
      pattern("A.{arch} (1) + [x]?").unwrap(),
      r"^A\.arm64 \(1\) \+ \[x\]\?$"
    );
    for name in ["", "\n", "one\rtwo"] {
      assert!(pattern(name).is_err());
    }
  }

  #[test]
  fn app_status_survives_the_session_boundary() {
    assert_eq!(status(ExitStatus::from_raw(17 << 8)), 17);
    assert_eq!(status(ExitStatus::from_raw(9)), 137);
  }
}
