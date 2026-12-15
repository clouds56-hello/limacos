//! Paths in an image have one of three namespaces. Never append a guest
//! absolute path to a host path or search the host's working directory.
use super::Status;
use anyhow::{Context, Result, ensure};
use rustix::{
    fs::{Mode, OFlags, ResolveFlags, openat2},
    io::Errno,
};
use std::{
    env,
    fs::{self, File},
    os::fd::AsRawFd,
    path::{Path, PathBuf},
    sync::LazyLock,
};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(super) enum Source {
    App,
    System,
    Override,
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(super) struct Location {
    pub source: Source,
    pub path: PathBuf,
}

impl serde::Serialize for Location {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.label())
    }
}

impl Location {
    pub fn app(path: PathBuf) -> Self {
        Self {
            source: Source::App,
            path,
        }
    }

    pub fn expand(value: &str, executable: &Self, loader: &Self) -> Option<Self> {
        if value.starts_with('/') {
            return Some(Self {
                source: Source::System,
                path: value.trim_start_matches('/').into(),
            });
        }
        let (token, suffix) = value.split_once('/').unwrap_or((value, ""));
        let base = match token {
            "@loader_path" => loader,
            "@executable_path" => executable,
            _ => return None, // A working directory or another runtime policy is needed.
        };
        Some(Self {
            source: base.source,
            path: base.path.parent()?.join(suffix.trim_start_matches('/')),
        })
    }

    pub fn join(&self, suffix: &str) -> Self {
        Self {
            source: self.source,
            path: self.path.join(suffix.trim_start_matches('/')),
        }
    }

    pub fn label(&self) -> String {
        let path = self.path.to_string_lossy();
        match self.source {
            Source::App => format!("app/{}", display(&path)),
            Source::Override => format!("override/{}", display(&path)),
            Source::System => display(&format!("/{path}")),
        }
    }
}

pub(super) struct Root {
    directory: File,
    pub path: PathBuf,
}

impl Root {
    pub fn new(path: &Path) -> Result<Self> {
        let path = path
            .canonicalize()
            .context("Cannot locate dependency root")?;
        ensure!(path.is_dir(), "Expected a dependency directory");
        let directory = File::open(&path).context("Cannot open dependency root")?;
        Ok(Self { directory, path })
    }

    // BENEATH rejects escapes through '..' or symlinks. IN_ROOT additionally
    // interprets absolute symlinks in Darling relative to its own guest tree.
    pub fn open(&self, loc: &Location) -> Result<(Location, File), Status> {
        let policy = if loc.source == Source::System {
            ResolveFlags::IN_ROOT
        } else {
            ResolveFlags::BENEATH
        };
        let fd = openat2(
            &self.directory,
            &loc.path,
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOCTTY,
            Mode::empty(),
            policy | ResolveFlags::NO_MAGICLINKS,
        )
        .map_err(|err| match err {
            Errno::NOENT | Errno::NOTDIR => Status::Missing,
            Errno::XDEV | Errno::LOOP => Status::OutsideRoot,
            _ => Status::Unchecked,
        })?;
        let file = File::from(fd);
        if !file.metadata().is_ok_and(|m| m.is_file()) {
            return Err(Status::Invalid);
        }
        // Use the file actually opened, so Versions/Current and a framework
        // public link identify the same loader even if the path changes.
        let resolved = fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
            .map_err(|_| Status::Unchecked)?;
        let path = resolved
            .strip_prefix(&self.path)
            .map_err(|_| Status::OutsideRoot)?;
        if path
            .to_str()
            .is_none_or(|s| s.chars().any(char::is_control))
        {
            return Err(Status::Invalid);
        }
        Ok((
            Location {
                source: loc.source,
                path: path.to_owned(),
            },
            file,
        ))
    }
}

// Only match the executable of a framework. A library in Resources, a
// similarly named framework or a different version cannot stand in for it.
pub(super) fn framework(name: &str) -> Option<&str> {
    let (head, leaf) = name.rsplit_once('/')?;
    if leaf.is_empty() || matches!(leaf, "." | "..") {
        return None;
    }
    let parent = if let Some((prefix, version)) = head.rsplit_once('/')
        && let Some(framework) = prefix.strip_suffix("/Versions")
    {
        if version.is_empty() || matches!(version, "." | "..") {
            return None;
        }
        framework
    } else {
        head
    };
    let folder = parent.rsplit('/').next()?;
    if folder.strip_suffix(".framework")? != leaf {
        return None;
    }
    Some(&name[parent.len() - folder.len()..])
}

// Native JSON is usable without the developer tools' diagnostic filter.
pub(super) fn display(name: &str) -> String {
    static IDENTITIES: LazyLock<Vec<String>> = LazyLock::new(|| {
        let mut values: Vec<_> = ["USER", "LOGNAME", "USERNAME", "HOSTNAME", "HOST"]
            .iter()
            .filter_map(|key| env::var(key).ok())
            .collect();
        if let Ok(host) = fs::read_to_string("/proc/sys/kernel/hostname") {
            values.push(host.trim().to_owned());
            if let Some((short, _)) = host.split_once('.') {
                values.push(short.to_owned());
            }
        }
        values.retain(|s| !s.is_empty());
        values.sort_by_key(|s| std::cmp::Reverse(s.len()));
        values.dedup();
        values
    });
    let mut text = if let Some(path) = name.strip_prefix('/') {
        if [
            "System/Library/",
            "Library/Frameworks/",
            "usr/lib/",
            "usr/local/lib/",
        ]
        .iter()
        .any(|prefix| path.starts_with(prefix))
            && !path.split('/').any(|c| c == "..")
        {
            format!("system/{path}")
        } else {
            format!(
                "system/[path]/{}",
                path.rsplit('/').next().unwrap_or_default()
            )
        }
    } else {
        name.to_owned()
    };
    if text.contains(" /") || text.contains("://") || text.contains('\\') || text.contains("=/") {
        return "[path]".into();
    }
    for value in IDENTITIES.iter() {
        if text.contains(value) {
            text = text.replace(value, "[local]");
        }
    }
    text
}
