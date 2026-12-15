//! Static inspection only. The runtime's dyld still owns all actual loading.
mod cli;
mod macho;
mod paths;
#[cfg(test)]
mod tests;

use crate::package::Arch;
use anyhow::{Result, ensure};
pub use cli::run;
use macho::{Commands, Kind};
use paths::{Location, Root, Source, display, framework};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap, HashSet, VecDeque},
    rc::Rc,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Status {
    Resolved,
    Planned,
    Missing,
    WrongArch,
    Invalid,
    OutsideRoot,
    Unchecked,
}

struct Request {
    arch: Arch,
    app: Root,
    executable: Location,
    system: Option<Root>,
    frameworks: Option<Root>,
    planned: HashSet<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    arch: &'static str,
    system_checked: bool,
    entry: String,
    entry_status: Status,
    summary: Summary,
    images: Vec<Image>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    resolved: usize,
    required_failures: usize,
    optional_failures: usize,
    unchecked: usize,
    overrides: BTreeSet<String>,
    planned_overrides: BTreeSet<String>,
}

#[derive(Serialize)]
struct Image {
    path: Location,
    rpaths: Vec<String>,
    dependencies: Vec<Dependency>,
}

#[derive(Serialize)]
struct Dependency {
    kind: Kind,
    required: bool,
    name: String,
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<Location>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    attempts: Vec<Attempt>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    path: String,
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    declared_by: Option<String>,
}

impl Summary {
    fn record(&mut self, dep: &Dependency) {
        match dep.status {
            Status::Resolved => {
                self.resolved += 1;
                if let Some(target) = &dep.target
                    && target.source == Source::Override
                {
                    self.overrides.insert(target.label());
                }
            }
            Status::Planned => {
                if let Some(target) = &dep.target {
                    self.planned_overrides.insert(target.label());
                }
            }
            Status::Unchecked | Status::OutsideRoot => self.unchecked += 1,
            _ if !dep.required => self.optional_failures += 1,
            _ => self.required_failures += 1,
        }
    }
}

impl Report {
    // A strong import of an optional plugin should not block the app unless
    // another, required chain also reaches that plugin. Check after discovery
    // so the result is independent of which importer came first.
    fn summarize(&mut self) {
        let images: HashMap<_, _> = self
            .images
            .iter()
            .map(|image| (&image.path, image))
            .collect();
        let mut stack = vec![&self.images[0].path];
        let mut required = HashSet::new();
        while let Some(path) = stack.pop() {
            if let Some(image) = images.get(path)
                && required.insert(path.clone())
            {
                stack.extend(
                    image
                        .dependencies
                        .iter()
                        .filter(|dep| dep.required)
                        .filter_map(|dep| dep.target.as_ref()),
                );
            }
        }
        for image in &mut self.images {
            let linked = required.contains(&image.path);
            for dep in &mut image.dependencies {
                dep.required &= linked;
                self.summary.record(dep);
            }
        }
    }
}

struct RunPath {
    directory: Option<Location>,
    owner: String,
}

struct Pending {
    location: Location,
    commands: Commands,
    inherited: Vec<Rc<RunPath>>,
}

enum Input<'a> {
    Entry,
    Library,
    PrivateCopy(&'a str),
}

#[derive(Default)]
struct Graph {
    loaded: HashMap<Location, Option<String>>,
    ids: HashMap<String, Location>,
    pending: VecDeque<Pending>,
    attempts: usize,
    paths: usize,
}

impl Request {
    fn resolve(&self) -> Result<Report> {
        let mut report = Report {
            arch: self.arch.name(),
            system_checked: self.system.is_some(),
            entry: self.executable.label(),
            entry_status: Status::Resolved,
            summary: Summary::default(),
            images: Vec::new(),
        };
        let mut graph = Graph::default();
        if let Err(status) = graph.load(self, &self.executable, &[], Input::Entry) {
            ensure!(
                status != Status::Unchecked,
                "Cannot inspect the entry file. Check read access, Linux openat2 and procfs"
            );
            report.entry_status = status;
            report.summary.required_failures = 1;
            return Ok(report);
        }
        while let Some(Pending {
            location,
            commands,
            inherited,
        }) = graph.pending.pop_front()
        {
            let path = location.label();
            let mut image = Image {
                path: location.clone(),
                rpaths: commands.rpaths.iter().map(|p| display(p)).collect(),
                dependencies: Vec::new(),
            };
            // Each LC_RPATH belongs to the image that declared it. Prepend this
            // loader's entries in command order. Siblings never share a stack.
            let stack: Vec<_> = commands
                .rpaths
                .iter()
                .map(|p| {
                    Rc::new(RunPath {
                        directory: Location::expand(p, &self.executable, &location),
                        owner: path.clone(),
                    })
                })
                .chain(inherited)
                .collect();
            ensure!(stack.len() <= 512, "Too many inherited run paths");
            for (kind, name) in commands.imports {
                let dependency = graph.resolve(self, &location, &stack, kind, &name)?;
                image.dependencies.push(dependency);
            }
            report.images.push(image);
        }
        report.summarize();
        Ok(report)
    }
}

impl Graph {
    fn load(
        &mut self,
        request: &Request,
        candidate: &Location,
        stack: &[Rc<RunPath>],
        input: Input<'_>,
    ) -> Result<Location, Status> {
        let root = match candidate.source {
            Source::App => &request.app,
            Source::Override => request.frameworks.as_ref().ok_or(Status::Unchecked)?,
            Source::System => request.system.as_ref().ok_or(Status::Unchecked)?,
        };
        let (location, file) = root.open(candidate)?;
        let check_id = |id: Option<&str>| {
            if let Input::PrivateCopy(expected) = input
                && id != Some(expected)
            {
                return Err(Status::Invalid);
            }
            Ok(())
        };
        if let Some(id) = self.loaded.get(&location) {
            check_id(id.as_deref())?;
        } else {
            let commands = macho::read(file, request.arch, !matches!(input, Input::Entry))?;
            check_id(commands.id.as_deref())?;
            self.loaded.insert(location.clone(), commands.id.clone());
            if let Some(id) = commands
                .id
                .as_deref()
                .filter(|id| id.starts_with("@rpath/"))
            {
                self.ids
                    .entry(id.to_owned())
                    .or_insert_with(|| location.clone());
            }
            // Check Darling files for the selected slice, but stop at the
            // boundary of the installed OS. Follow app and override imports.
            if location.source != Source::System {
                self.paths += commands.imports.len() + commands.rpaths.len();
                self.pending.push_back(Pending {
                    location: location.clone(),
                    commands,
                    inherited: stack.to_vec(),
                });
            }
        }
        Ok(location)
    }

    fn resolve(
        &mut self,
        request: &Request,
        loader: &Location,
        stack: &[Rc<RunPath>],
        kind: Kind,
        name: &str,
    ) -> Result<Dependency> {
        let mut edge = Dependency {
            kind,
            required: !kind.optional(),
            name: display(name),
            status: Status::Missing,
            target: None,
            attempts: Vec::new(),
        };
        // A previously loaded @rpath install name can satisfy another
        // importer even when that importer has no run paths of its own.
        if let Some(loaded) = self.ids.get(name) {
            edge.status = Status::Resolved;
            edge.target = Some(loaded.clone());
            return Ok(edge);
        }
        let mut candidates = Vec::new();
        if let Some(tail) = framework(name) {
            let replacement = Location {
                source: Source::Override,
                path: tail.into(),
            };
            if request.planned.contains(tail) {
                edge.status = Status::Planned;
                edge.target = Some(replacement);
                return Ok(edge);
            }
            if request.frameworks.is_some() {
                candidates.push((Some(replacement), None, Input::Library));
            }
        } else if loader.source == Source::Override
            && kind == Kind::Reexport
            && name.starts_with('/')
            && name.ends_with(".dylib")
            && let Some((_, leaf)) = name.rsplit_once('/')
        {
            // Staging relocates a wrapper and its thin re-export together.
            // The private guest path only exists after prefix setup. Verify
            // the exact LC_ID_DYLIB before using a sibling with that basename.
            let copy = Location {
                source: Source::Override,
                path: leaf.into(),
            };
            candidates.push((Some(copy), None, Input::PrivateCopy(name)));
        }
        let suffix = name.strip_prefix("@rpath/");
        if suffix.is_none() {
            candidates.push((
                Location::expand(name, &request.executable, loader),
                None,
                Input::Library,
            ));
        }
        // Build paths lazily. Imports can share hundreds of inherited run
        // paths, yet normally succeed in the first one or two directories.
        let search = suffix.into_iter().flat_map(|suffix| {
            stack.iter().map(move |entry| {
                let path = entry.directory.as_ref().map(|root| root.join(suffix));
                (path, Some(entry.owner.clone()), Input::Library)
            })
        });
        for (candidate, declared_by, input) in candidates.into_iter().chain(search) {
            self.attempts += 1;
            ensure!(self.attempts <= 16384, "Too many dependency lookups");
            let result = match &candidate {
                Some(path) => self.load(request, path, stack, input),
                None => Err(Status::Unchecked),
            };
            ensure!(
                self.loaded.len() <= 512 && self.paths <= 8192,
                "Dependency graph too large"
            );
            let status = match result {
                Ok(found) => {
                    edge.target = Some(found);
                    Status::Resolved
                }
                Err(status) => status,
            };
            edge.attempts.push(Attempt {
                path: candidate.map_or_else(|| edge.name.clone(), |p| p.label()),
                declared_by,
                status,
            });
            if status == Status::Resolved {
                edge.status = status;
                break;
            }
            // A dynamic or out-of-scope candidate may still succeed at launch.
            // Otherwise prefer a concrete problem over a plain missing file.
            if matches!(status, Status::OutsideRoot | Status::Unchecked)
                || (edge.status == Status::Missing && status != Status::Missing)
            {
                edge.status = status;
            }
        }
        Ok(edge)
    }
}
