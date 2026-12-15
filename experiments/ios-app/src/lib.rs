use std::ffi::{CStr, CString, c_char};
use std::ptr;
use std::thread;

// The fixture waits for a short, deterministic task before showing the window.
// This exercises file I/O and a real Rust worker on the iOS target.
fn read_title(path: String) -> Option<CString> {
    thread::Builder::new()
        .spawn(move || {
            let contents = std::fs::read_to_string(path).ok()?;
            let title = contents.trim();
            if title.is_empty() {
                return None;
            }
            CString::new(title).ok()
        })
        .ok()?
        .join()
        .ok()?
}

/// Returns a title owned by the caller, or null on failure.
///
/// # Safety
/// A non-null path must point to a readable, NUL-terminated C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn load_route(path: *const c_char) -> *mut c_char {
    if path.is_null() {
        return ptr::null_mut();
    }
    // SAFETY: The caller supplies a valid C string. Copy it before spawning.
    let path = unsafe { CStr::from_ptr(path) };
    path.to_str()
        .ok()
        .and_then(|s| read_title(s.to_owned()))
        .map_or(ptr::null_mut(), CString::into_raw)
}

/// Releases a title returned by load_route.
///
/// # Safety
/// Pass null or the original, unmodified pointer exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release_route(title: *mut c_char) {
    if !title.is_null() {
        // SAFETY: The caller gives back the allocation from CString::into_raw.
        drop(unsafe { CString::from_raw(title) });
    }
}

// UIKit owns the views. Each app delegate holds its own four-bit selection.
#[unsafe(no_mangle)]
pub extern "C" fn select_item(mask: u32, row: u32) -> u32 {
    match row {
        0..=3 => (mask ^ (1 << row)) & 15,
        _ => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn packing_status(mask: u32) -> *const c_char {
    match (mask & 15).count_ones() {
        0 => c"0 of 4 packed",
        1 => c"1 of 4 packed",
        2 => c"2 of 4 packed",
        3 => c"3 of 4 packed",
        _ => c"Ready to go",
    }
    .as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn item_title(index: u32) -> *const c_char {
    match index {
        0 => c"Trail map",
        1 => c"Water bottle",
        2 => c"Rain jacket",
        3 => c"Sun hat",
        _ => c"",
    }
    .as_ptr()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_reads_the_route_and_handles_missing_resources() {
        // SAFETY: Both arguments are static C strings. Return the one
        // successful allocation after checking its contents.
        unsafe {
            let title = load_route(c"assets/route.txt".as_ptr());
            assert!(!title.is_null());
            assert_eq!(CStr::from_ptr(title), c"North Ridge");
            release_route(title);
            assert!(load_route(c"assets/missing.txt".as_ptr()).is_null());
            assert!(load_route(ptr::null()).is_null());
            release_route(ptr::null_mut());
        }
    }

    #[test]
    fn every_row_can_be_toggled_independently_and_reset() {
        for mask in 0..16 {
            for row in 0..4 {
                let updated = select_item(mask, row);
                assert_eq!(updated ^ mask, 1 << row);
                assert_eq!(select_item(updated, row), mask);
            }
            assert_eq!(select_item(mask, 4), 0);
        }
        assert_eq!(select_item(0, u32::MAX), 0);
    }

    #[test]
    fn progress_uses_the_current_selection() {
        for (mask, expected) in [
            (0, c"0 of 4 packed"),
            (10, c"2 of 4 packed"),
            (15, c"Ready to go"),
        ] {
            // SAFETY: packing_status always returns a static C string.
            assert_eq!(
                unsafe { std::ffi::CStr::from_ptr(packing_status(mask)) },
                expected
            );
        }
    }
}
