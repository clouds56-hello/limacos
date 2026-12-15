//! Selected Darwin 64-bit file layouts and options used by AAPT2.
use std::ffi::{c_char, c_void};

#[repr(C)]
pub struct Stat {
    dev: i32,
    mode: u16,
    nlink: u16,
    ino: u64,
    uid: u32,
    gid: u32,
    rdev: i32,
    atime: [i64; 2],
    mtime: [i64; 2],
    ctime: [i64; 2],
    birth: [i64; 2],
    size: i64,
    blocks: i64,
    blksize: i32,
    flags: u32,
    gen_id: u32,
    spare: i32,
    extra: [i64; 2],
}

const _: () = assert!(std::mem::size_of::<Stat>() == 144);
unsafe fn translate(out: *mut Stat, read: impl FnOnce(*mut libc::stat) -> i32) -> i32 {
    let mut data = std::mem::MaybeUninit::<libc::stat>::uninit();
    let rc = read(data.as_mut_ptr());
    if rc == 0 {
        let s = unsafe { data.assume_init() };
        unsafe {
            out.write(Stat {
                dev: s.st_dev as _,
                mode: s.st_mode as _,
                nlink: s.st_nlink as _,
                ino: s.st_ino,
                uid: s.st_uid,
                gid: s.st_gid,
                rdev: s.st_rdev as _,
                atime: [s.st_atime, s.st_atime_nsec],
                mtime: [s.st_mtime, s.st_mtime_nsec],
                ctime: [s.st_ctime, s.st_ctime_nsec],
                birth: [0; 2],
                size: s.st_size,
                blocks: s.st_blocks,
                blksize: s.st_blksize as _,
                flags: 0,
                gen_id: 0,
                spare: 0,
                extra: [0; 2],
            })
        };
    }
    rc
}
pub unsafe extern "C" fn stat(path: *const c_char, out: *mut Stat) -> i32 {
    unsafe { translate(out, |buf| libc::stat(path, buf)) }
}
pub unsafe extern "C" fn fstat(fd: i32, out: *mut Stat) -> i32 {
    unsafe { translate(out, |buf| libc::fstat(fd, buf)) }
}

fn open_flags(mut flags: i32) -> Option<i32> {
    let mut result = flags & 3;
    if result == 3 {
        return None;
    }
    flags &= !3;
    for (key, value) in [
        (4, libc::O_NONBLOCK),
        (8, libc::O_APPEND),
        (0x100, libc::O_NOFOLLOW),
        (0x200, libc::O_CREAT),
        (0x400, libc::O_TRUNC),
        (0x800, libc::O_EXCL),
        (0x100000, libc::O_DIRECTORY),
        (0x1000000, libc::O_CLOEXEC),
    ] {
        if flags & key != 0 {
            flags &= !key;
            result |= value;
        }
    }
    (flags == 0).then_some(result)
}

pub unsafe extern "C" fn open(path: *const c_char, flags: i32, mode: u32) -> i32 {
    let Some(result) = open_flags(flags) else {
        eprintln!("unknown open flags {flags:#x}");
        unsafe {
            *libc::__errno_location() = libc::EINVAL;
        }
        return -1;
    };
    if result & libc::O_CREAT != 0 {
        unsafe { libc::open(path, result, mode) }
    } else {
        unsafe { libc::open(path, result) }
    }
}

pub unsafe extern "C" fn mmap(
    addr: *mut c_void,
    len: usize,
    prot: i32,
    flags: i32,
    fd: i32,
    off: i64,
) -> *mut c_void {
    if !matches!(flags, libc::MAP_SHARED | libc::MAP_PRIVATE)
        || prot & !(libc::PROT_READ | libc::PROT_WRITE) != 0
    {
        eprintln!("unknown mmap flags {flags:#x}, prot {prot:#x}");
        unsafe {
            *libc::__errno_location() = libc::EINVAL;
        }
        return libc::MAP_FAILED;
    }
    unsafe { libc::mmap(addr, len, prot, flags, fd, off) }
}
#[repr(C)]
pub struct DirEntry {
    ino: u64,
    offset: u64,
    reclen: u16,
    namelen: u16,
    kind: u8,
    name: [u8; 1024],
}
pub struct Directory {
    host: *mut libc::DIR,
    item: DirEntry,
}
pub unsafe extern "C" fn opendir(path: *const c_char) -> *mut Directory {
    let host = unsafe { libc::opendir(path) };
    if host.is_null() {
        return std::ptr::null_mut();
    }
    Box::into_raw(Box::new(Directory {
        host,
        item: unsafe { std::mem::zeroed() },
    }))
}
pub unsafe extern "C" fn readdir(dir: *mut Directory) -> *mut DirEntry {
    let dir = unsafe { &mut *dir };
    let record = unsafe { libc::readdir(dir.host) };
    if record.is_null() {
        return std::ptr::null_mut();
    }
    let ent = unsafe { &*record };
    let name = unsafe { std::ffi::CStr::from_ptr(ent.d_name.as_ptr()) }.to_bytes_with_nul();
    let item = &mut dir.item;
    item.ino = ent.d_ino;
    item.offset = ent.d_off as u64;
    item.reclen = (std::mem::offset_of!(DirEntry, name) + name.len()).next_multiple_of(4) as u16;
    item.namelen = (name.len() - 1) as u16;
    item.kind = ent.d_type;
    item.name[..name.len()].copy_from_slice(name);
    item
}
pub unsafe extern "C" fn closedir(dir: *mut Directory) -> i32 {
    let dir = unsafe { Box::from_raw(dir) };
    unsafe { libc::closedir(dir.host) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn darwin_offsets() {
        assert_eq!(std::mem::offset_of!(Stat, ino), 8);
        assert_eq!(std::mem::offset_of!(Stat, size), 96);
        assert_eq!(std::mem::offset_of!(DirEntry, name), 21);
        assert_eq!(std::mem::size_of::<DirEntry>(), 1048);
    }

    #[test]
    fn translate_open_options() {
        assert_eq!(open_flags(0), Some(libc::O_RDONLY));
        assert_eq!(
            open_flags(1 | 0x200 | 0x400 | 0x1000000),
            Some(libc::O_WRONLY | libc::O_CREAT | libc::O_TRUNC | libc::O_CLOEXEC)
        );
        assert_eq!(open_flags(3), None);
        assert_eq!(open_flags(0x20000000), None);
    }
}
