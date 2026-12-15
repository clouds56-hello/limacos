//! Apple arm64 puts anonymous arguments on the stack and va_list is a pointer.
//! Linux AAPCS64 tracks stack and register save areas in a struct. Starting
//! with both offsets at zero makes glibc read only the guest stack. These
//! adapters cover the scalar and pointer arguments in the pinned workloads.
use crate::files;
use std::ffi::{c_char, c_void};
use std::ptr;

pub fn import(name: &str) -> Option<usize> {
    let address = match name {
        "open" => open as *const (),
        "printf" => printf as *const (),
        "vsnprintf" => vsnprintf as *const (),
        "snprintf" => snprintf as *const (),
        _ => return None,
    };
    Some(address as usize)
}

#[repr(C)]
struct VaList {
    stack: *mut c_void,
    gr_top: *mut c_void,
    vr_top: *mut c_void,
    gr_offs: i32,
    vr_offs: i32,
}

impl VaList {
    fn new(stack: *mut c_void) -> Self {
        Self {
            stack,
            gr_top: ptr::null_mut(),
            vr_top: ptr::null_mut(),
            gr_offs: 0,
            vr_offs: 0,
        }
    }
}

unsafe extern "C" {
    #[link_name = "vsnprintf"]
    fn linux_vsnprintf(dst: *mut c_char, len: usize, format: *const c_char, list: VaList) -> i32;
    #[link_name = "vprintf"]
    fn linux_vprintf(format: *const c_char, list: VaList) -> i32;
}

unsafe extern "C" fn vsnprintf(
    dst: *mut c_char,
    len: usize,
    fmt: *const c_char,
    args: *mut c_void,
) -> i32 {
    unsafe { linux_vsnprintf(dst, len, fmt, VaList::new(args)) }
}

unsafe extern "C" fn vprintf(fmt: *const c_char, args: *mut c_void) -> i32 {
    unsafe { linux_vprintf(fmt, VaList::new(args)) }
}

// Capture SP before any prologue. These are tail calls so LR and the stack
// location of the caller's unnamed arguments are preserved.
#[unsafe(naked)]
unsafe extern "C" fn printf() {
    std::arch::naked_asm!("mov x1, sp", "b {target}", target = sym vprintf);
}
#[unsafe(naked)]
unsafe extern "C" fn snprintf() {
    std::arch::naked_asm!("mov x3, sp", "b {target}", target = sym vsnprintf);
}
#[unsafe(naked)]
unsafe extern "C" fn open() {
    std::arch::naked_asm!(
        "mov w2, wzr",
        "tbz w1, #9, 2f", // Darwin O_CREAT = 0x200, only then is mode present.
        "ldr w2, [sp]",
        "2: b {target}",
        target = sym files::open,
    );
}
