//! The host ABI subset used by hello.c and the AAPT2 test cases.
use crate::files;
use anyhow::{Result, ensure};
use std::ffi::CString;
use std::ptr;
use std::sync::{LazyLock, Mutex, OnceLock};

fn host(name: &str) -> Result<usize> {
    let name = CString::new(name)?;
    // Only called for the explicitly selected glibc symbols below.
    let address = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    ensure!(!address.is_null(), "missing glibc symbol {name:?}");
    Ok(address as usize)
}

pub fn resolve(symbol: &str) -> Result<usize> {
    let name = symbol.strip_prefix('_').unwrap_or(symbol);
    #[cfg(feature = "window")]
    if let Some(address) = crate::window::import(name) {
        return Ok(address);
    }
    #[cfg(target_arch = "aarch64")]
    if let Some(address) = crate::arm64::import(name) {
        return Ok(address);
    }
    let shim = match name {
        "stat$INODE64" | "stat" => files::stat as *const (),
        "fstat$INODE64" | "fstat" => files::fstat as *const (),
        "opendir$INODE64" | "opendir" => files::opendir as *const (),
        "readdir$INODE64" | "readdir" => files::readdir as *const (),
        "closedir" => files::closedir as *const (),
        "open" => files::open as *const (),
        "mmap" => files::mmap as *const (),
        "clock_gettime" => clock as *const (),
        "sysconf" => sysconf as *const (),
        "pthread_cond_broadcast" => broadcast as *const (),
        "pthread_mutex_init" => init as *const (),
        "pthread_mach_thread_np" => thread_id as *const (),
        "pthread_mutex_lock" => lock as *const (),
        "pthread_mutex_unlock" => unlock as *const (),
        "pthread_mutex_destroy" => destroy as *const (),
        "__maskrune" => maskrune as *const (),
        "__stack_chk_guard" => {
            static GUARD: OnceLock<usize> = OnceLock::new();
            let random = unsafe { libc::getauxval(libc::AT_RANDOM) } as *const usize;
            ensure!(!random.is_null(), "AT_RANDOM unavailable");
            return Ok(
                ptr::from_ref(GUARD.get_or_init(|| unsafe { random.read_unaligned() })) as usize,
            );
        }
        "_DefaultRuneLocale" => return Ok(RUNES.as_ptr() as usize),
        "__stdinp" => return host("stdin"),
        "__stdoutp" => return host("stdout"),
        "__stderrp" => return host("stderr"),
        "__error" => return host("__errno_location"),
        "__toupper" => return host("toupper"),
        "__tolower" => return host("tolower"),
        "__bzero" | "bzero" => return host("bzero"),
        "fopen$DARWIN_EXTSN" => return host("fopen"),
        // The C locale suffices for these fixtures. glibc ignores the extra
        // trailing Darwin locale argument for both calling conventions.
        "wcrtomb_l" => return host("wcrtomb"),
        "mbtowc_l" => return host("mbtowc"),
        "abort" | "__cxa_atexit" | "__memcpy_chk" | "__stack_chk_fail" | "arc4random_buf"
        | "close" | "exit" | "fclose" | "fflush" | "fileno" | "free" | "fseeko" | "ftruncate"
        | "fwrite" | "getenv" | "getpid" | "localtime" | "localtime_r" | "malloc" | "memchr"
        | "memcmp" | "memcpy" | "memmove" | "memset" | "mkdir" | "munmap" | "printf"
        | "snprintf" | "pthread_self" | "puts" | "read" | "realloc" | "strcmp" | "strdup"
        | "strlen" | "strncpy" | "strtof" | "time" | "vsnprintf" | "write" => return host(name),
        // Other functions in AAPT2's static import list are outside this profile.
        _ => unavailable as *const (),
    };
    Ok(shim as usize)
}

unsafe extern "C" fn unavailable() -> ! {
    eprintln!("unsupported macOS import reached");
    unsafe { libc::_exit(126) }
}

// Mach-O thread-local descriptors store the resolver, key and offset. This
// single-thread profile stores the data base in the key. Darwin's resolver
// ABI preserves every general register except the result in RAX or X0.
#[unsafe(naked)]
unsafe extern "C" fn tlv() {
    #[cfg(target_arch = "x86_64")]
    std::arch::naked_asm!("mov rax, [rdi+8]", "add rax, [rdi+16]", "ret");
    #[cfg(target_arch = "aarch64")]
    std::arch::naked_asm!(
        "stp x1, x2, [sp, #-16]!",
        "ldp x1, x2, [x0, #8]",
        "add x0, x1, x2",
        "ldp x1, x2, [sp], #16",
        "ret"
    );
}
pub fn tlv_function() -> usize {
    tlv as *const () as usize
}

unsafe extern "C" fn clock(id: i32, result: *mut libc::timespec) -> i32 {
    let host = match id {
        0 => libc::CLOCK_REALTIME,
        6 => libc::CLOCK_BOOTTIME,
        4 | 8 => libc::CLOCK_MONOTONIC_RAW,
        _ => {
            return unsafe {
                *libc::__errno_location() = libc::EINVAL;
                -1
            };
        }
    };
    unsafe { libc::clock_gettime(host, result) }
}

unsafe extern "C" fn sysconf(key: i32) -> i64 {
    let host_key = match key {
        29 => libc::_SC_PAGESIZE,
        57 => libc::_SC_NPROCESSORS_CONF,
        58 => libc::_SC_NPROCESSORS_ONLN,
        _ => {
            return unsafe {
                *libc::__errno_location() = libc::EINVAL;
                -1
            };
        }
    };
    unsafe { libc::sysconf(host_key) }
}

// Darwin and glibc use incompatible pthread_mutex_t layouts. The heap keeps
// each native lock at a stable address while the map grows. The pinned app
// cannot create a second thread, so destroy cannot race a lookup.
type Mutexes = std::collections::HashMap<usize, Box<libc::pthread_mutex_t>>;
static MUTEXES: LazyLock<Mutex<Mutexes>> = LazyLock::new(Default::default);
fn mutex(id: usize) -> *mut libc::pthread_mutex_t {
    let mut all = MUTEXES.lock().unwrap();
    ptr::from_mut(
        all.entry(id)
            .or_insert_with(|| Box::new(libc::PTHREAD_MUTEX_INITIALIZER))
            .as_mut(),
    )
}
unsafe extern "C" fn lock(id: usize) -> i32 {
    unsafe { libc::pthread_mutex_lock(mutex(id)) }
}
unsafe extern "C" fn unlock(id: usize) -> i32 {
    unsafe { libc::pthread_mutex_unlock(mutex(id)) }
}
unsafe extern "C" fn init(id: usize, attrs: usize) -> i32 {
    if attrs != 0 {
        return libc::EINVAL;
    }
    MUTEXES
        .lock()
        .unwrap()
        .insert(id, Box::new(libc::PTHREAD_MUTEX_INITIALIZER));
    0
}
unsafe extern "C" fn destroy(id: usize) -> i32 {
    let result = unsafe { libc::pthread_mutex_destroy(mutex(id)) };
    if result == 0 {
        MUTEXES.lock().unwrap().remove(&id);
    }
    result
}
// The application only compares identifiers. It never sends Mach messages.
unsafe extern "C" fn thread_id(thread: usize) -> u32 {
    if thread == unsafe { libc::pthread_self() } as usize {
        unsafe { libc::gettid() as u32 }
    } else {
        0
    }
}
// No other thread can be waiting on this condition.
unsafe extern "C" fn broadcast(_: usize) -> i32 {
    0
}

// The part of Darwin's _RuneLocale read by the inlined C character tests.
// The first 60 bytes precede the 256-element type and case conversion tables.
const HEADER: usize = 15;
static RUNES: LazyLock<[u32; HEADER + 3 * 256]> = LazyLock::new(|| {
    let mut table = [0; HEADER + 3 * 256];
    for c in 0u8..=255 {
        let i = c as usize + HEADER;
        let mut flags = 0;
        for (condition, bit) in [
            (c.is_ascii_alphabetic(), 0x100),
            (c.is_ascii_control(), 0x200),
            (c.is_ascii_digit(), 0x400),
            (c.is_ascii_graphic(), 0x800),
            (c.is_ascii_lowercase(), 0x1000),
            (c.is_ascii_punctuation(), 0x2000),
            (c.is_ascii_whitespace() || c == 11, 0x4000),
            (c.is_ascii_uppercase(), 0x8000),
            (c.is_ascii_hexdigit(), 0x10000),
            (matches!(c, b' ' | b'\t'), 0x20000),
            (c.is_ascii_graphic() || c == b' ', 0x40000),
        ] {
            if condition {
                flags |= bit;
            }
        }
        table[i] = flags | (c as char).to_digit(16).unwrap_or(0);
        table[i + 256] = c.to_ascii_lowercase() as u32;
        table[i + 512] = c.to_ascii_uppercase() as u32;
    }
    table
});
unsafe extern "C" fn maskrune(ch: i32, mask: u32) -> u32 {
    if (0..256).contains(&ch) {
        RUNES[ch as usize + HEADER] & mask
    } else {
        0
    }
}
