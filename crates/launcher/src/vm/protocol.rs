//! Only complete, ordered guest records may supply a status or output file.
//! Everything else on the serial console is boot noise.
use anyhow::{Context, Result, bail, ensure};

#[derive(Debug)]
pub struct Reply {
    pub status: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub lengths: Vec<u32>,
}

fn data<'a>(
    frames: &mut impl Iterator<Item = &'a str>,
    kind: &str,
    index: usize,
) -> Result<Vec<u8>> {
    let mut parts = frames.next().context("Missing guest frame")?.split(' ');
    ensure!(
        parts.next() == Some(kind) && parts.next() == Some(&index.to_string()),
        "Out-of-order guest frame"
    );
    let len = parts.next().context("Missing guest frame length")?;
    let text = parts.next().context("Missing guest data")?;
    ensure!(
        parts.next().is_none()
            && text.len() <= 2 * 65536
            && text.len() % 2 == 0
            && len == (text.len() / 2).to_string()
            && text
                .bytes()
                .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v)),
        "Invalid guest data"
    );
    Ok(hex::decode(text)?)
}

pub fn decode(console: &[u8], count: usize) -> Result<Reply> {
    let log = String::from_utf8_lossy(console);
    let records = log.lines().filter_map(|s| s.strip_prefix("MR1 "));
    for line in records.clone() {
        match line {
            "TIMEOUT" => bail!("Darling command timed out inside the ARM64 VM"),
            "OUTPUT ERROR" => {
                bail!("Expected regular guest output files of at most 64 MiB in total")
            }
            _ if line.starts_with("ERROR ") => bail!("Guest startup failed"),
            _ if line.starts_with("DESKTOP ") => bail!("ARM64 desktop session failed"),
            _ => {}
        }
    }
    let mut frames = records.peekable();
    let machine = data(&mut frames, "MACHINE", 0)?;
    ensure!(
        String::from_utf8_lossy(&machine).trim().lines().last() == Some("arm64"),
        "Darling did not report arm64"
    );
    let mut fields = frames.next().context("No guest result")?.split(' ');
    ensure!(
        fields.next() == Some("CASE") && fields.next() == Some("0"),
        "Invalid guest case"
    );
    let code = fields.next().context("Missing guest status")?;
    let status = exit(code.as_bytes())?;
    ensure!(
        fields
            .next()
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|v| v.is_ascii_digit()))
            && fields.next().is_none(),
        "Invalid guest output count"
    );
    let stdout = data(&mut frames, "STDOUT", 0)?;
    let stderr = data(&mut frames, "STDERR", 0)?;
    let mut lengths = Vec::new();
    if count > 0 && status != 0 {
        ensure!(
            frames.next() == Some("SKIP FILES"),
            "Expected skipped files for failed command"
        );
    } else {
        for index in 0..count {
            let size = frames
                .next()
                .and_then(|line| line.strip_prefix(&format!("BYTES {index} ")))
                .context("Missing or out-of-order guest file")?;
            let length = size.parse::<u32>().context("Invalid guest file length")?;
            ensure!(size == length.to_string(), "Invalid guest file length");
            lengths.push(length);
        }
    }
    ensure!(
        frames.next() == Some("END 0") && frames.next().is_none(),
        "Incomplete or unexpected guest records"
    );
    Ok(Reply {
        status,
        stdout,
        stderr,
        lengths,
    })
}

pub fn exit(bytes: &[u8]) -> Result<i32> {
    ensure!(
        !bytes.is_empty() && bytes.len() <= 3 && bytes.iter().all(u8::is_ascii_digit),
        "Malformed guest status"
    );
    let n = std::str::from_utf8(bytes)?
        .parse::<u8>()
        .context("Invalid guest status")?;
    Ok(n.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    const START: &str = "Linux boot\r\nMR1 MACHINE 0 6 61726d36340a\r\nMR1 CASE 0 0 0\nMR1 STDOUT 0 2 00ff\nMR1 STDERR 0 0 \n";
    #[test]
    fn one_complete_reply_only() {
        let data = format!("{START}MR1 BYTES 0 0\nMR1 END 0\r\n");
        let r = decode(data.as_bytes(), 1).unwrap();
        assert_eq!(r.stdout, [0, 255]);
        assert_eq!(r.lengths, [0]);
        for bad in [
            data.repeat(2),
            data.replace("00ff", "00fg"),
            data.replace("00ff", "ff"),
            data.replace("END 0", "END 1"),
            data.replace("CASE 0", "CASE 2"),
            data.replace("BYTES 0", "BYTES 3"),
            data.replace("BYTES 0 0", "BYTES 0 +1"),
            data.replace("BYTES 0 0", "BYTES 0 01"),
            data.replace("BYTES 0 0", "BYTES 0 0 extra"),
            data.replace("BYTES 0 0", "BYTES 0 4294967296"),
            data.replace("61726d", "62726d"),
            data.replace("CASE 0 0", "CASE 0 256"),
            data.replace("MR1 END 0", "MR1 TIMEOUT"),
            data.replace("BYTES 0 0", "SKIP FILES"),
        ] {
            assert!(decode(bad.as_bytes(), 1).is_err());
        }
        assert!(decode(data.as_bytes(), 0).is_err());
        assert!(decode(START.as_bytes(), 0).is_err());
    }
    #[test]
    fn failed_commands_return_status_and_no_files() {
        let log = format!(
            "{}MR1 SKIP FILES\nMR1 END 0\n",
            START.replace("CASE 0 0", "CASE 0 23")
        );
        let r = decode(log.as_bytes(), 2).unwrap();
        assert_eq!(r.status, 23);
        assert!(r.lengths.is_empty());
        assert!(decode(log.as_bytes(), 0).is_err());
    }
}
