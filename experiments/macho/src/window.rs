//! The small Objective-C interface used by window/counter.m. Only widget
//! descriptions and button IDs cross the pipe. Pointers stay inside this process.
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CStr, c_char, c_schar, c_ulong};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

type Id = usize;
type Sel = *const c_char;
type Action = unsafe extern "C" fn(Id, Sel, Id);

#[repr(C)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Default)]
struct Controller {
    registered: bool,
    methods: HashMap<Sel, Action>,
    buttons: HashMap<Id, Sel>,
    next_id: Id,
}

thread_local! {
    static TARGET: RefCell<Controller> = RefCell::default();
    static UI: RefCell<Renderer> = RefCell::new(Renderer::start());
}

struct Renderer {
    child: Child,
    requests: BufWriter<ChildStdin>,
    events: BufReader<ChildStdout>,
    stopping: bool,
}

impl Renderer {
    fn start() -> Self {
        // A prepared runtime carries its host renderer next to this ELF.
        // A source checkout uses the helper emitted by Cargo's build script.
        let sibling = std::env::current_exe()
            .expect("runner path")
            .with_file_name("qt-window");
        let renderer = if sibling.is_file() {
            sibling
        } else {
            sibling.with_file_name(env!("QT_HELPER_RELATIVE"))
        };
        let mut child = Command::new(renderer)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("launch native Qt helper");
        Self {
            requests: BufWriter::new(child.stdin.take().unwrap()),
            events: BufReader::new(child.stdout.take().unwrap()),
            child,
            stopping: false,
        }
    }

    // A batch ends after setup or after a callback. Qt waits for this marker
    // before resuming its event loop, so the next click sees the updated view.
    fn next_event(&mut self) -> Option<Id> {
        writeln!(
            self.requests,
            "{}",
            if self.stopping { "quit" } else { "ready" }
        )
        .unwrap();
        self.requests.flush().unwrap();
        let mut line = String::new();
        if self.events.read_line(&mut line).unwrap() == 0 {
            assert!(self.child.wait().unwrap().success(), "native window failed");
            return None;
        }
        Some(line.trim().parse().expect("expected a button ID"))
    }
}

macro_rules! emit {
    ($($arg:tt)*) => {
        UI.with_borrow_mut(|ui| writeln!(ui.requests, $($arg)*).unwrap())
    };
}

// All pointers here come from the embedded image. Strings are either static
// or consumed synchronously by a setter before the guest reuses its buffer.
fn text(ptr: *const c_char) -> String {
    let value = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap();
    assert!(!value.contains(['\t', '\n', '\r']));
    value.into()
}

const CONTROLLER: Id = 1;
const WINDOW: Id = 2;
fn widget() -> Id {
    TARGET.with_borrow_mut(|state| {
        state.next_id += 1;
        WINDOW + state.next_id
    })
}

extern "C" fn get_class(name: *const c_char) -> Id {
    assert!(matches!(
        text(name).as_str(),
        "NSObject"
            | "NSApplication"
            | "NSWindow"
            | "NSString"
            | "NSTextField"
            | "NSFont"
            | "NSButton"
    ));
    name as Id
}
extern "C" fn allocate_class(_: Id, name: *const c_char, _: c_ulong) -> Id {
    assert_eq!(text(name), "Counter");
    CONTROLLER
}
extern "C" fn add_method(class: Id, sel: Sel, action: Action, types: *const c_char) -> c_schar {
    assert_eq!(class, CONTROLLER);
    assert_eq!(text(types), "v@:@");
    TARGET.with_borrow_mut(|state| {
        assert!(!state.registered);
        state.methods.insert(sel, action).is_none() as c_schar
    })
}
extern "C" fn register_class(class: Id) {
    assert_eq!(class, CONTROLLER);
    TARGET.with_borrow_mut(|state| state.registered = true);
}

extern "C" fn identity(this: Id, _: Sel) -> Id {
    this
}
extern "C" fn passthrough(_: Id, _: Sel, string: Id) -> Id {
    string
}
extern "C" fn window(_: Id, _: Sel, r: Rect, _: u64, _: u64, _: i8) -> Id {
    emit!("window\t{}\t{}", r.width, r.height);
    WINDOW
}
extern "C" fn title(_: Id, _: Sel, value: *const c_char) {
    emit!("title\t{}", text(value));
}
extern "C" fn frame(id: Id, _: Sel, r: Rect) {
    emit!("frame\t{id}\t{}\t{}\t{}\t{}", r.x, r.y, r.width, r.height);
}
extern "C" fn add(parent: Id, _: Sel, child: Id) {
    assert_eq!(parent, WINDOW);
    emit!("attach\t{child}");
}
extern "C" fn show(_: Id, _: Sel, _: Id) {
    emit!("show");
}
extern "C" fn label(_: Id, _: Sel, value: *const c_char) -> Id {
    let id = widget();
    emit!("label\t{id}\t{}", text(value));
    id
}
extern "C" fn set_value(id: Id, _: Sel, value: *const c_char) {
    emit!("text\t{id}\t{}", text(value));
}
extern "C" fn align(id: Id, _: Sel, alignment: i64) {
    assert_eq!(alignment, 2);
    emit!("center\t{id}");
}
extern "C" fn font(_: Id, _: Sel, size: f64) -> Id {
    size as Id
}
extern "C" fn set_font(id: Id, _: Sel, font: Id) {
    emit!("font\t{id}\t{font}");
}
extern "C" fn button(_: Id, _: Sel, title: *const c_char, target: Id, sel: Sel) -> Id {
    let id = widget();
    assert_eq!(target, CONTROLLER);
    TARGET.with_borrow_mut(|state| {
        assert!(state.registered && state.methods.contains_key(&sel));
        state.buttons.insert(id, sel);
    });
    emit!(
        "button\t{id}\t{}\t{}",
        (text(sel) == "finish:") as u8,
        text(title)
    );
    id
}
extern "C" fn terminate(_: Id, _: Sel, _: Id) {
    UI.with_borrow_mut(|ui| ui.stopping = true);
}
extern "C" fn run(_: Id, _: Sel) {
    while let Some(id) = UI.with_borrow_mut(Renderer::next_event) {
        let (action, sel) = TARGET.with_borrow(|state| {
            let sel = state.buttons[&id];
            (state.methods[&sel], sel)
        });
        // Only callbacks registered by the embedded counter are callable.
        unsafe { action(CONTROLLER, sel, id) };
    }
}

pub fn import(name: &str) -> Option<usize> {
    let address = match name {
        "objc_getClass" => get_class as *const (),
        "objc_allocateClassPair" => allocate_class as *const (),
        "class_addMethod" => add_method as *const (),
        "objc_registerClassPair" => register_class as *const (),
        "objc_msgSend" => send as *const (),
        _ => return None,
    };
    Some(address as usize)
}

extern "C" fn lookup(_: Id, selector: Sel) -> *const () {
    match text(selector).as_str() {
        "sharedApplication" | "new" | "alloc" | "contentView" => identity as *const (),
        "stringWithUTF8String:" => passthrough as *const (),
        "initWithContentRect:styleMask:backing:defer:" => window as *const (),
        "setTitle:" => title as *const (),
        "makeKeyAndOrderFront:" => show as *const (),
        "addSubview:" => add as *const (),
        "setFrame:" => frame as *const (),
        "labelWithString:" => label as *const (),
        "setStringValue:" => set_value as *const (),
        "setFont:" => set_font as *const (),
        "setAlignment:" => align as *const (),
        "systemFontOfSize:" => font as *const (),
        "buttonWithTitle:target:action:" => button as *const (),
        "run" => run as *const (),
        "terminate:" => terminate as *const (),
        other => panic!("unexpected selector {other}"),
    }
}

// Save the argument registers used by the counter, perform lookup, then
// tail-call a typed adapter. Rect is passed on the stack on x86_64 and is
// a homogeneous floating-point aggregate (D0-D3) on arm64.
#[unsafe(naked)]
unsafe extern "C" fn send() {
    #[cfg(target_arch = "x86_64")]
    std::arch::naked_asm!(
        "push rdi","push rsi","push rdx","push rcx","push r8","push r9",
        "sub rsp, 8","movsd [rsp], xmm0",
        "call {lookup}",
        "movsd xmm0, [rsp]","add rsp, 8",
        "pop r9","pop r8","pop rcx","pop rdx","pop rsi","pop rdi",
        "jmp rax",
        lookup=sym lookup,
    );
    #[cfg(target_arch = "aarch64")]
    std::arch::naked_asm!(
        "stp x0, x1, [sp, #-80]!",
        "stp x2, x3, [sp, #16]",
        "stp x4, x30, [sp, #32]",
        "stp d0, d1, [sp, #48]",
        "stp d2, d3, [sp, #64]",
        "bl {lookup}",
        "mov x16, x0",
        "ldp d2, d3, [sp, #64]",
        "ldp d0, d1, [sp, #48]",
        "ldp x4, x30, [sp, #32]",
        "ldp x2, x3, [sp, #16]",
        "ldp x0, x1, [sp], #80",
        "br x16",
        lookup=sym lookup,
    );
}
