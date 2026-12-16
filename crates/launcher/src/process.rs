use anyhow::{Context, Result, bail};
use std::{
    env,
    fs::{File, Permissions},
    io::{Read, Seek, SeekFrom},
    os::unix::{fs::PermissionsExt, process::ExitStatusExt},
    process::{Command, ExitStatus, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

// tempfile's directory defaults depend on the caller's umask. VM inputs,
// collected artifacts and the prefix socket must be private even under 022.
pub fn private_dir(prefix: &str) -> tempfile::Builder<'_, 'static> {
    let mut builder = tempfile::Builder::new();
    builder
        .prefix(prefix)
        .permissions(Permissions::from_mode(0o700));
    builder
}

pub fn inherit(command: &mut Command, keys: &[&str]) {
    for key in keys {
        if let Some(value) = env::var_os(key) {
            command.env(key, value);
        }
    }
}

pub fn code(status: ExitStatus) -> i32 {
    status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(1))
}

// Keep helper output off the application's streams. A file also avoids
// waiting for EOF on pipes retained by a detached Darling server.
pub fn capture(
    command: &mut Command,
    seconds: u64,
    max_bytes: u64,
) -> Result<(ExitStatus, Vec<u8>)> {
    let mut out = tempfile::tempfile_in(
        command
            .get_current_dir()
            .unwrap_or_else(|| std::path::Path::new(".")),
    )?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(out.try_clone()?)
        .stderr(out.try_clone()?)
        .spawn()
        .context("Could not start runtime helper")?;
    // No global signal handler or socket pair. A restricted launcher can
    // still reap the VM and enforce the deadline through waitpid.
    let deadline = Instant::now() + Duration::from_secs(seconds);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            let _ = child.kill();
            child.wait()?;
            bail!("Runtime helper timed out");
        }
        sleep(remaining.min(Duration::from_millis(25)));
    };
    let bytes = read_limited(&mut out, max_bytes)?;
    Ok((status, bytes))
}

pub fn read_limited(file: &mut File, limit: u64) -> Result<Vec<u8>> {
    file.seek(SeekFrom::Start(0))?;
    let mut buf = Vec::new();
    file.take(limit + 1).read_to_end(&mut buf)?;
    if buf.len() as u64 > limit {
        bail!("Runtime output limit exceeded");
    }
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_output_is_bounded_and_timeouts_reap_the_child() -> Result<()> {
        let (status, bytes) = capture(Command::new("printf").arg("test"), 2, 4)?;
        assert!(status.success());
        assert_eq!(bytes, b"test");
        assert!(capture(Command::new("printf").arg("test"), 2, 3).is_err());
        let error = capture(Command::new("sleep").arg("5"), 0, 0).unwrap_err();
        assert!(error.to_string().contains("timed out"));
        Ok(())
    }
}
