#[cfg(any(test, target_os = "macos"))]
mod palette;

#[cfg(target_os = "macos")]
mod app {
    use super::palette::{Palette, advanced, parse};
    use std::{
        cell::Cell,
        ffi::{CStr, CString, OsStr, c_char},
        fs,
        os::unix::ffi::OsStrExt,
        sync::OnceLock,
    };

    // All drawing and input callbacks run on the AppKit main thread.
    static BOOK: OnceLock<Vec<Palette>> = OnceLock::new();
    thread_local!(static PAGE: Cell<usize> = const { Cell::new(0) });

    unsafe extern "C" {
        fn run_window() -> i32;
        fn rectangle(x: f64, y: f64, width: f64, height: f64, radius: f64, rgb: u32);
        fn text(value: *const c_char, x: f64, y: f64, size: f64, bold: i32, rgb: u32);
    }

    pub fn run() -> i32 {
        // SAFETY: once from the main thread. AppKit owns the event loop until Quit.
        unsafe { run_window() }
    }

    #[unsafe(no_mangle)]
    extern "C" fn open_book(path: *const c_char) -> i32 {
        if !path.is_null() {
            // SAFETY: the Objective-C bridge retains the resource path for this call.
            let path = OsStr::from_bytes(unsafe { CStr::from_ptr(path) }.to_bytes());
            if let Some(book) = fs::read_to_string(path).ok().and_then(|s| parse(&s)) {
                return BOOK.set(book).is_ok() as i32;
            }
        }
        eprintln!("Missing or invalid palettes.txt in the app resources");
        0
    }

    #[unsafe(no_mangle)]
    extern "C" fn change_page(step: i32) {
        let length = BOOK.get().unwrap().len();
        PAGE.set(advanced(PAGE.get(), step, length));
    }

    fn label(s: &str, x: f64, y: f64, size: f64, bold: bool, color: u32) {
        let value = CString::new(s).unwrap();
        // SAFETY: the string is copied during this synchronous draw.
        unsafe { text(value.as_ptr(), x, y, size, i32::from(bold), color) }
    }

    #[unsafe(no_mangle)]
    extern "C" fn draw_page() {
        let book = BOOK.get().unwrap();
        let index = PAGE.get();
        let page = &book[index];
        const INK: u32 = 0x1d292c;
        const GRAY: u32 = 0x596569;
        // SAFETY: called from drawRect: with a valid AppKit drawing context.
        unsafe {
            rectangle(0., 0., 540., 340., 0., 0xf8f8f6);
            rectangle(24., 24., 10., 10., 5., page.colors[1]);
            rectangle(24., 267., 492., 1., 0., 0xd7dddc);
        }
        label("COLOR NOTES", 42., 21., 12., true, GRAY);
        let counter = format!("{:02}   /   {:02}", index + 1, book.len());
        label(&counter, 463., 21., 12., true, GRAY);
        label(&page.title, 23., 43., 28., true, INK);
        for (i, color) in page.colors.iter().copied().enumerate() {
            let x = 24. + 100. * i as f64;
            // SAFETY: five swatches within the view.
            unsafe { rectangle(x, 96., 92., 122., 9., color) }
            label(&format!("#{color:06X}"), x + 15., 229., 13., true, INK);
        }
        let cpu = if cfg!(target_arch = "aarch64") {
            "ARM64"
        } else {
            "Intel"
        };
        label(&format!("macOS   /   {cpu}"), 25., 296., 13., false, GRAY);
    }
}

#[cfg(target_os = "macos")]
fn main() {
    std::process::exit(app::run());
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("Build the macOS app with its palettes.txt resource.");
    std::process::exit(2);
}
