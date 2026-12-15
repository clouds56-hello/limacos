use super::*;
use object::macho::*;
use std::{fs, os::unix::fs::symlink, path::Path};
use tempfile::TempDir;

// Minimal load-command fixtures let us exercise malformed headers, duplicate
// install names and paths no linker on the test host would normally emit.
const ARM: u32 = CPU_TYPE_ARM64;
const X86: u32 = CPU_TYPE_X86_64;

fn put(bytes: &mut [u8], at: usize, word: u32) {
    bytes[at..at + 4].copy_from_slice(&word.to_le_bytes());
}

fn thin(cpu: u32, kind: u32, commands: &[(u32, &str)]) -> Vec<u8> {
    let mut data = vec![0; 32];
    put(&mut data, 0, MH_MAGIC_64);
    put(&mut data, 4, cpu);
    put(&mut data, 12, kind);
    put(&mut data, 16, commands.len() as u32);
    for &(cmd, text) in commands {
        let offset = if cmd == LC_RPATH { 12 } else { 24 };
        let size = (offset + text.len() + 1).next_multiple_of(8);
        let mut record = vec![0; size];
        put(&mut record, 0, cmd);
        put(&mut record, 4, size as u32);
        put(&mut record, 8, offset as u32);
        record[offset..offset + text.len()].copy_from_slice(text.as_bytes());
        data.extend(record);
    }
    let size = data.len() as u32 - 32;
    put(&mut data, 20, size);
    data
}

fn universal(wide: bool, intel: &[u8], arm: &[u8]) -> Vec<u8> {
    let magic = if wide { FAT_MAGIC_64 } else { FAT_MAGIC };
    let width = if wide { 32 } else { 20 };
    let mut data = vec![0; 8 + width * 2];
    data[0..4].copy_from_slice(&magic.to_be_bytes());
    data[4..8].copy_from_slice(&2u32.to_be_bytes());
    for (at, cpu, body) in [(8, X86, intel), (8 + width, ARM, arm)] {
        let offset = data.len();
        data[at..at + 4].copy_from_slice(&cpu.to_be_bytes());
        if wide {
            data[at + 8..at + 16].copy_from_slice(&(offset as u64).to_be_bytes());
            data[at + 16..at + 24].copy_from_slice(&(body.len() as u64).to_be_bytes());
        } else {
            data[at + 8..at + 12].copy_from_slice(&(offset as u32).to_be_bytes());
            data[at + 12..at + 16].copy_from_slice(&(body.len() as u32).to_be_bytes());
        }
        data.extend(body);
    }
    data
}

fn write(root: &Path, path: &str, data: impl AsRef<[u8]>) {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, data).unwrap();
}

const ENTRY: &str = "Contents/MacOS/Mini";

fn bundle(commands: &[(u32, &str)]) -> (TempDir, Request) {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path().join("Mini.app");
    write(&app, ENTRY, thin(ARM, MH_EXECUTE, commands));
    let request = Request {
        arch: Arch::Arm64,
        app: Root::new(&app).unwrap(),
        executable: Location::app(ENTRY.into()),
        system: None,
        frameworks: None,
        planned: HashSet::new(),
    };
    (dir, request)
}

#[test]
fn loader_relative_run_paths_stay_with_their_owner() {
    let (_dir, request) = bundle(&[
        (LC_RPATH, "@loader_path/../Frameworks"),
        (LC_LOAD_DYLIB, "@rpath/Outer.framework/Outer"),
        (LC_LOAD_DYLIB, "@rpath/Sibling.dylib"),
    ]);
    let root = &request.app.path;
    let outer = "Contents/Frameworks/Outer.framework/Versions/A/Outer";
    write(
        root,
        outer,
        thin(
            ARM,
            MH_DYLIB,
            &[
                (LC_RPATH, "@loader_path/Frameworks"),
                (LC_REEXPORT_DYLIB, "@rpath/Inner.dylib"),
                (LC_LOAD_DYLIB, "@executable_path/Helper.dylib"),
            ],
        ),
    );
    let folder = root.join("Contents/Frameworks/Outer.framework");
    symlink("A", folder.join("Versions/Current")).unwrap();
    symlink("Versions/Current/Outer", folder.join("Outer")).unwrap();
    write(
        &folder,
        "Versions/A/Frameworks/Inner.dylib",
        thin(
            ARM,
            MH_DYLIB,
            &[
                (LC_LOAD_UPWARD_DYLIB, "@loader_path/../Outer"),
                (LC_LOAD_DYLIB, "@rpath/Shared.dylib"),
            ],
        ),
    );
    for name in [
        "Frameworks/Shared.dylib",
        "Frameworks/Inner.dylib",
        "MacOS/Helper.dylib",
        "Frameworks/Outer.framework/Versions/A/Frameworks/Sibling.dylib",
    ] {
        write(root, &format!("Contents/{name}"), thin(ARM, MH_DYLIB, &[]));
    }
    let r = request.resolve().unwrap();
    assert_eq!(r.images.len(), 5);
    assert_eq!(r.summary.required_failures, 1);
    assert_eq!(r.images[0].dependencies[1].status, Status::Missing);
    assert_eq!(r.images[1].path.label(), format!("app/{outer}"));
    let inner = &r.images[1].dependencies[0];
    assert_eq!(inner.kind, Kind::Reexport);
    assert!(
        inner
            .target
            .as_ref()
            .unwrap()
            .path
            .ends_with("Versions/A/Frameworks/Inner.dylib")
    );
    let back = &r.images[2].dependencies[0];
    assert_eq!(back.kind, Kind::Upward);
    assert_eq!(back.target.as_ref(), Some(&r.images[1].path));
    let shared = &r.images[2].dependencies[1];
    assert_eq!(shared.attempts.len(), 2);
    assert_eq!(
        shared.attempts[0].declared_by.as_ref(),
        Some(&r.images[1].path.label())
    );
    assert_eq!(shared.attempts[1].declared_by.as_ref(), Some(&r.entry));
    assert_eq!(
        shared.target.as_ref().map(Location::label).as_deref(),
        Some("app/Contents/Frameworks/Shared.dylib")
    );
}

#[test]
fn run_path_order_wrong_cpu_fallback_and_install_name_reuse() {
    let (_dir, request) = bundle(&[
        (LC_RPATH, "@executable_path/one"),
        (LC_RPATH, "@executable_path/two"),
        (LC_LOAD_DYLIB, "@rpath/Test"),
        (LC_LOAD_DYLIB, "@loader_path/Next"),
    ]);
    let bin = request.app.path.join("Contents/MacOS");
    write(&bin, "one/Test", thin(X86, MH_DYLIB, &[]));
    write(
        &bin,
        "two/Test",
        thin(ARM, MH_DYLIB, &[(LC_ID_DYLIB, "@rpath/Test")]),
    );
    write(
        &bin,
        "Next",
        thin(
            ARM,
            MH_DYLIB,
            &[(LC_RPATH, "@loader_path"), (LC_LOAD_DYLIB, "@rpath/Test")],
        ),
    );
    write(&bin, "Test", thin(ARM, MH_DYLIB, &[]));
    let r = request.resolve().unwrap();
    let first = &r.images[0].dependencies[0];
    assert_eq!(first.attempts[0].status, Status::WrongArch);
    assert!(first.target.as_ref().unwrap().path.ends_with("two/Test"));
    assert_eq!(r.images.len(), 3);
    let second = &r.images[2].dependencies[0];
    assert!(second.attempts.is_empty());
    assert_eq!(second.target, first.target);
    assert!(r.images[1].dependencies.is_empty());
}

#[test]
fn missing_weak_lazy_and_unchecked_imports_are_distinct() {
    let (_dir, request) = bundle(&[
        (LC_LOAD_DYLIB, "@rpath/NoPaths"),
        (LC_LOAD_WEAK_DYLIB, "@executable_path/Optional"),
        (LC_LAZY_LOAD_DYLIB, "@loader_path/Delayed"),
        (LC_LOAD_DYLIB, "/usr/lib/libSystem.B.dylib"),
        (LC_LOAD_DYLIB, "working-directory.dylib"),
        (LC_LOAD_DYLIB, "@loader_path/Wrong"),
        (LC_LOAD_DYLIB, "@loader_path/Bad"),
    ]);
    write(
        &request.app.path,
        "Contents/MacOS/Wrong",
        thin(X86, MH_DYLIB, &[]),
    );
    write(
        &request.app.path,
        "Contents/MacOS/Bad",
        thin(ARM, MH_EXECUTE, &[]),
    );
    let r = request.resolve().unwrap();
    assert_eq!(r.summary.optional_failures, 2);
    assert_eq!(r.summary.required_failures, 3);
    assert_eq!(r.summary.unchecked, 2);
    assert!(r.images[0].dependencies[0].attempts.is_empty());
    assert_eq!(r.images[0].dependencies[5].status, Status::WrongArch);
    assert_eq!(r.images[0].dependencies[6].status, Status::Invalid);
}

#[test]
fn optional_subtree_becomes_required_when_a_second_importer_needs_it() {
    let (_dir, request) = bundle(&[(LC_LOAD_WEAK_DYLIB, "@loader_path/Optional")]);
    let root = &request.app.path;
    write(
        root,
        "Contents/MacOS/Optional",
        thin(ARM, MH_DYLIB, &[(LC_LOAD_DYLIB, "@loader_path/Missing")]),
    );
    let report = request.resolve().unwrap();
    assert_eq!(report.summary.optional_failures, 1);
    assert_eq!(report.summary.required_failures, 0);
    assert!(!report.images[1].dependencies[0].required);

    write(
        root,
        ENTRY,
        thin(
            ARM,
            MH_EXECUTE,
            &[
                (LC_LOAD_WEAK_DYLIB, "@loader_path/Optional"),
                (LC_LOAD_DYLIB, "@loader_path/Another"),
            ],
        ),
    );
    write(
        root,
        "Contents/MacOS/Another",
        thin(
            ARM,
            MH_DYLIB,
            &[(LC_REEXPORT_DYLIB, "@loader_path/Optional")],
        ),
    );
    let report = request.resolve().unwrap();
    assert_eq!(report.summary.optional_failures, 0);
    assert_eq!(report.summary.required_failures, 1);
    assert!(report.images[1].dependencies[0].required);
}

#[test]
fn guest_absolute_links_and_override_precedence() {
    let (dir, mut request) = bundle(&[
        (
            LC_LOAD_DYLIB,
            "/System/Library/Frameworks/Test.framework/Versions/A/Test",
        ),
        (LC_LOAD_DYLIB, "/usr/lib/libTest.dylib"),
        (LC_LOAD_DYLIB, "@rpath/Test.framework/Versions/B/Test"),
        (LC_LOAD_DYLIB, "@rpath/Test.framework/Versions/A/Helper"),
    ]);
    let sys = dir.path().join("guest");
    let compat = dir.path().join("compat");
    let name = "Test.framework/Versions/A/Test";
    write(
        &sys,
        &format!("System/Library/Frameworks/{name}"),
        thin(ARM, MH_DYLIB, &[]),
    );
    write(
        &sys,
        "usr/lib/libActual.dylib",
        thin(ARM, MH_DYLIB, &[(LC_LOAD_DYLIB, "@rpath/Leaf")]),
    );
    symlink(
        "/usr/lib/libActual.dylib",
        sys.join("usr/lib/libTest.dylib"),
    )
    .unwrap();
    request.system = Some(Root::new(&sys).unwrap());
    request.planned.insert(name.into());
    let r = request.resolve().unwrap();
    assert_eq!(r.summary.planned_overrides.len(), 1);
    assert_eq!(r.summary.required_failures, 2);
    assert_eq!(r.images[0].dependencies[0].status, Status::Planned);
    assert_eq!(
        r.images[0].dependencies[1]
            .target
            .as_ref()
            .map(Location::label)
            .as_deref(),
        Some("system/usr/lib/libActual.dylib")
    );
    request.planned.clear();
    write(
        &compat,
        name,
        thin(ARM, MH_DYLIB, &[(LC_LOAD_DYLIB, "@loader_path/Helper")]),
    );
    write(
        &compat,
        "Test.framework/Versions/A/Helper",
        thin(ARM, MH_DYLIB, &[]),
    );
    request.frameworks = Some(Root::new(&compat).unwrap());
    let r = request.resolve().unwrap();
    assert_eq!(r.images.len(), 3);
    assert_eq!(r.summary.overrides.len(), 2);
    assert_eq!(r.summary.required_failures, 2);
    write(&compat, name, thin(X86, MH_DYLIB, &[]));
    let r = request.resolve().unwrap();
    let dep = &r.images[0].dependencies[0];
    assert_eq!(dep.attempts[0].status, Status::WrongArch);
    assert_eq!(dep.target.as_ref().unwrap().source, Source::System);
}

#[test]
fn relocated_wrapper_only_reexports_the_copy_with_its_exact_private_id() {
    let (dir, mut request) = bundle(&[(LC_LOAD_DYLIB, "@rpath/Test.framework/Test")]);
    let compat = dir.path().join("compat");
    let guest_id = "/usr/local/lib/.private/Test.dylib";
    write(
        &compat,
        "Test.framework/Test",
        thin(ARM, MH_DYLIB, &[(LC_REEXPORT_DYLIB, guest_id)]),
    );
    request.frameworks = Some(Root::new(&compat).unwrap());
    request.system = Some(Root::new(dir.path()).unwrap());
    write(
        &compat,
        "Test.dylib",
        thin(ARM, MH_DYLIB, &[(LC_ID_DYLIB, "@rpath/Test.dylib")]),
    );
    let r = request.resolve().unwrap();
    assert_eq!(r.images.len(), 2);
    assert_eq!(r.summary.required_failures, 1);
    assert_eq!(r.images[1].dependencies[0].status, Status::Invalid);
    write(
        &compat,
        "Test.dylib",
        thin(ARM, MH_DYLIB, &[(LC_ID_DYLIB, guest_id)]),
    );
    let r = request.resolve().unwrap();
    assert_eq!(r.summary.required_failures, 0);
    assert_eq!(
        r.images[1].dependencies[0]
            .target
            .as_ref()
            .map(Location::label)
            .as_deref(),
        Some("override/Test.dylib")
    );
}

#[test]
fn never_follow_host_escapes_or_disclose_absolute_paths() {
    let (dir, request) = bundle(&[
        (LC_LOAD_DYLIB, "@loader_path/../link"),
        (LC_LOAD_DYLIB, "@loader_path/../../../outside"),
        (LC_LOAD_DYLIB, "/private/build cache/metadata/secret.dylib"),
        (LC_RPATH, "/private/build cache/staging"),
    ]);
    write(dir.path(), "outside", thin(ARM, MH_DYLIB, &[]));
    symlink(
        dir.path().join("outside"),
        request.app.path.join("Contents/link"),
    )
    .unwrap();
    let r = request.resolve().unwrap();
    for dep in &r.images[0].dependencies[..2] {
        assert_eq!(dep.status, Status::OutsideRoot);
    }
    let json = serde_json::to_string(&r).unwrap();
    assert!(!json.contains(dir.path().to_str().unwrap()));
    assert!(!json.contains("build cache"));
    assert!(json.contains("secret.dylib"));
    assert_eq!(r.images.len(), 1);
}

#[test]
fn both_fat_widths_use_only_the_requested_slice() {
    let (_dir, mut request) = bundle(&[]);
    let arm = thin(ARM, MH_EXECUTE, &[(LC_LOAD_DYLIB, "@loader_path/arm")]);
    let intel = thin(X86, MH_EXECUTE, &[(LC_LOAD_DYLIB, "@loader_path/intel")]);
    for wide in [false, true] {
        write(&request.app.path, ENTRY, universal(wide, &intel, &arm));
        for (arch, name) in [(Arch::Arm64, "arm"), (Arch::Intel, "intel")] {
            request.arch = arch;
            let r = request.resolve().unwrap();
            assert_eq!(
                r.images[0].dependencies[0].name,
                format!("@loader_path/{name}")
            );
        }
    }
}

#[test]
fn generic_arm64_precedes_a_specialized_slice_of_the_same_cpu() {
    let (_dir, request) = bundle(&[]);
    let arm = thin(ARM, MH_EXECUTE, &[(LC_LOAD_DYLIB, "@loader_path/generic")]);
    let mut specialized = thin(
        ARM,
        MH_EXECUTE,
        &[(LC_LOAD_DYLIB, "@loader_path/specialized")],
    );
    put(&mut specialized, 8, CPU_SUBTYPE_ARM64E);
    let mut file = universal(false, &specialized, &arm);
    file[8..12].copy_from_slice(&ARM.to_be_bytes());
    file[12..16].copy_from_slice(&CPU_SUBTYPE_ARM64E.to_be_bytes());
    write(&request.app.path, ENTRY, file);
    let report = request.resolve().unwrap();
    assert_eq!(
        report.images[0].dependencies[0].name,
        "@loader_path/generic"
    );
}

#[test]
fn malformed_commands_and_slices_do_not_read_into_another_image() {
    let (_dir, request) = bundle(&[]);
    let image = thin(ARM, MH_EXECUTE, &[(LC_LOAD_DYLIB, "@rpath/Bad")]);
    let mut bad_fat = universal(false, &image, &image);
    bad_fat[40..44].copy_from_slice(&32u32.to_be_bytes());
    let mut no_nul = image.clone();
    no_nul[56..].fill(0x41);
    for data in [
        bad_fat,
        no_nul,
        image[0..31].to_vec(),
        universal(true, &image, &[]),
    ] {
        write(&request.app.path, ENTRY, data);
        assert_eq!(request.resolve().unwrap().entry_status, Status::Invalid);
    }
    for (offset, value) in [
        (16, 0),
        (16, u32::MAX),
        (20, u32::MAX),
        (36, 0),
        (40, 8),
        (40, 1000),
    ] {
        let mut data = image.clone();
        put(&mut data, offset, value);
        write(&request.app.path, ENTRY, data);
        assert_eq!(request.resolve().unwrap().entry_status, Status::Invalid);
    }
}
