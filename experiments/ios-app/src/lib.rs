#![cfg_attr(target_os = "ios", no_std)]

use core::ffi::c_char;

#[cfg(target_os = "ios")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    unsafe extern "C" {
        fn abort() -> !;
    }
    // SAFETY: libSystem terminates the current process without unwinding.
    unsafe { abort() }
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
