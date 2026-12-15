//! Mach-O layouts seen in the pinned Intel and Apple Silicon samples only.
use crate::{ARCH, CPU, libsystem};
use anyhow::{Context, Result, ensure};
use object::read::macho::{MachHeader, MachOFile64, Segment};
use object::{LittleEndian, Object, ObjectSegment, ObjectSymbol, SymbolIndex, macho};
use std::ffi::{CString, c_char};
use std::ops::Range;

type MachFile<'a> = MachOFile64<'a, LittleEndian>;

enum Entry {
    Main(usize),
    UnixThread(usize),
}

struct Layout {
    entry: Entry,
    pointers: Vec<(Range<usize>, usize)>,
    indirect: usize,
    constructors: Range<usize>,
    tls: Option<u64>,
    descriptors: Range<usize>,
}

impl Layout {
    fn read(file: &MachFile, base: u64) -> Result<Self> {
        let mut commands = file
            .raw_header()
            .load_commands(LittleEndian, file.data(), 0)?;
        let mut entry = None;
        let mut indirect = None;
        let mut pointers = Vec::new();
        let mut constructors = 0..0;
        let mut tls = None;
        let mut descriptors = 0..0;
        while let Some(cmd) = commands.next()? {
            if let Some(main) = cmd.entry_point()? {
                entry = Some(Entry::Main(main.entryoff.get(LittleEndian) as usize));
            } else if cmd.cmd() == macho::LC_UNIXTHREAD {
                // x86_THREAD_STATE64 has 16 general-purpose registers before RIP.
                let state = cmd.raw_data();
                ensure!(state.len() == 184 && state[8..12] == 4u32.to_le_bytes());
                let rip = u64::from_le_bytes(state[144..152].try_into()?);
                entry = Some(Entry::UnixThread(
                    rip.checked_sub(base).context("entry before image")? as usize,
                ));
            } else if let Some((seg, raw)) = cmd.segment_64()? {
                for section in seg.sections(LittleEndian, raw)? {
                    let addr = section.addr.get(LittleEndian);
                    let start = (addr - base) as usize;
                    let range = start..start + section.size.get(LittleEndian) as usize;
                    match section.flags.get(LittleEndian) & macho::SECTION_TYPE {
                        macho::S_LAZY_SYMBOL_POINTERS | macho::S_NON_LAZY_SYMBOL_POINTERS => {
                            pointers.push((range, section.reserved1.get(LittleEndian) as usize))
                        }
                        macho::S_MOD_INIT_FUNC_POINTERS => constructors = range,
                        macho::S_THREAD_LOCAL_REGULAR => tls = Some(addr),
                        macho::S_THREAD_LOCAL_VARIABLES => descriptors = range,
                        _ => {}
                    }
                }
            } else if let Some(table) = cmd.dysymtab()? {
                indirect = Some(table.indirectsymoff.get(LittleEndian) as usize);
            }
        }
        Ok(Self {
            entry: entry.context("missing entry")?,
            indirect: indirect.context("missing indirect table")?,
            pointers,
            constructors,
            tls,
            descriptors,
        })
    }

    fn bind(&self, file: &MachFile, image: &mut [u8], text_size: usize) -> Result<usize> {
        // The executable defines its own C++ weak symbols. At the preferred
        // address their existing pointers are correct. Resolve imports eagerly.
        let mut slots = 0;
        for (range, first) in &self.pointers {
            ensure!(range.start >= text_size && range.len() % 8 == 0);
            for (i, slot) in image[range.clone()]
                .as_chunks_mut::<8>()
                .0
                .iter_mut()
                .enumerate()
            {
                let pos = self.indirect + (first + i) * 4;
                let index = u32::from_le_bytes(file.data()[pos..pos + 4].try_into()?);
                if index & (macho::INDIRECT_SYMBOL_LOCAL | macho::INDIRECT_SYMBOL_ABS) != 0 {
                    continue;
                }
                let symbol = file.symbol_by_index(SymbolIndex(index as usize))?;
                if symbol.is_undefined() {
                    slot.copy_from_slice(&libsystem::resolve(symbol.name()?)?.to_le_bytes());
                    slots += 1;
                }
            }
        }
        // Both AAPT2 thread-local descriptors share the only thread's data.
        for desc in image[self.descriptors.clone()].as_chunks_mut::<24>().0 {
            desc[..8].copy_from_slice(&libsystem::tlv_function().to_le_bytes());
            desc[8..16].copy_from_slice(&self.tls.context("missing TLS")?.to_le_bytes());
        }
        Ok(slots)
    }
}

/// # Safety
/// Only call on the reviewed slices selected by fixture() or the embedded
/// counter. Bounds, entry conventions and import signatures depend on these images.
pub unsafe fn run(bytes: &[u8], args: &[CString], trace: bool) -> Result<()> {
    let file = MachFile::parse(bytes)?;
    ensure!(file.architecture() == CPU, "wrong CPU for {} host", ARCH);
    let mut segments = file.segments();
    let text = segments
        .find(|s| s.name() == Ok(Some("__TEXT")))
        .context("missing __TEXT")?;
    let read_only = file
        .segments()
        .find(|s| s.name() == Ok(Some("__DATA_CONST")));
    let data = segments
        .find(|s| s.name() == Ok(Some("__DATA")))
        .context("missing __DATA")?;
    let base = text.address();
    let text_size = text.size() as usize;
    let mut data_start = text_size;
    if let Some(segment) = &read_only {
        ensure!(segment.address() == base + text.size());
        data_start += segment.size() as usize;
    }
    ensure!(data.address() == base + data_start as u64 && text.file_range().0 == 0);
    let layout = Layout::read(&file, base)?;
    let len = data_start + data.size() as usize;
    // No slide or rebasing. Never overwrite an existing Linux mapping.
    let ptr = unsafe {
        libc::mmap(
            base as *mut _,
            len,
            libc::PROT_READ | libc::PROT_WRITE,
            libc::MAP_PRIVATE | libc::MAP_ANONYMOUS | libc::MAP_FIXED_NOREPLACE,
            -1,
            0,
        )
    };
    if ptr == libc::MAP_FAILED {
        return Err(std::io::Error::last_os_error()).context("map guest image");
    }
    ensure!(
        ptr as u64 == base,
        "could not reserve the preferred Mach-O address"
    );
    // The mapping belongs to this process until exit, including C++ destructors.
    let image = unsafe { std::slice::from_raw_parts_mut(ptr.cast::<u8>(), len) };
    image[..text_size].copy_from_slice(text.data()?);
    if let Some(segment) = &read_only {
        let initialized = segment.data()?;
        image[text_size..text_size + initialized.len()].copy_from_slice(initialized);
    }
    let initialized = data.data()?;
    image[data_start..data_start + initialized.len()].copy_from_slice(initialized);
    let slots = layout.bind(&file, image, text_size)?;
    ensure!(
        &image[..text_size] == text.data()?,
        "guest instructions changed"
    );
    let constructors = image[layout.constructors]
        .as_chunks::<8>()
        .0
        .iter()
        .copied()
        .map(usize::from_le_bytes)
        .collect::<Vec<_>>();
    // The arm64 build keeps GOT entries and initializers in __DATA_CONST.
    // Finish binding before sealing those pages and enabling executable text.
    if data_start > text_size
        && unsafe {
            libc::mprotect(
                ptr.byte_add(text_size),
                data_start - text_size,
                libc::PROT_READ,
            )
        } != 0
    {
        return Err(std::io::Error::last_os_error()).context("protect constant data");
    }
    if unsafe { libc::mprotect(ptr, text_size, libc::PROT_READ | libc::PROT_EXEC) } != 0 {
        return Err(std::io::Error::last_os_error()).context("protect guest text");
    }
    let mut argv: Vec<_> = args.iter().map(|s| s.as_ptr()).collect();
    argv.push(std::ptr::null());
    if trace {
        eprintln!(
            "{}, {text_size} text bytes intact, {slots} import slots, {} initializers",
            ARCH,
            constructors.len()
        );
    }
    for addr in constructors {
        ensure!((base as usize..base as usize + text_size).contains(&addr));
        // In the pinned AAPT2 build these are no-argument C++ initializers.
        let init: unsafe extern "C" fn() = unsafe { std::mem::transmute(addr) };
        unsafe { init() };
    }
    match layout.entry {
        Entry::Main(off) => {
            ensure!(off < text_size);
            if trace {
                eprintln!("LC_MAIN at {off:#x}");
            }
            // Only AAPT2 takes arguments. The other two LC_MAIN images define main(void).
            let entry = unsafe { ptr.byte_add(off) };
            let status = if args.len() == 1 {
                let main: unsafe extern "C" fn() -> i32 = unsafe { std::mem::transmute(entry) };
                unsafe { main() }
            } else {
                let main: unsafe extern "C" fn(i32, *const *const c_char) -> i32 =
                    unsafe { std::mem::transmute(entry) };
                unsafe { main(args.len() as i32, argv.as_ptr()) }
            };
            std::process::exit(status)
        }
        #[cfg(target_arch = "aarch64")]
        Entry::UnixThread(off) => anyhow::bail!("unsupported Intel startup convention at {off:#x}"),
        #[cfg(target_arch = "x86_64")]
        Entry::UnixThread(off) => {
            ensure!(off < text_size);
            if trace {
                eprintln!("LC_UNIXTHREAD at {off:#x}");
            }
            // The GCC startup routine expects argc, argv, envp and apple on
            // the stack, aligns it, calls main and finally calls C exit.
            unsafe {
                std::arch::asm!(
                    "push 0","push 0","push 0","push {arg}","push 1","jmp {start}",
                    arg=in(reg) args[0].as_ptr(),start=in(reg) ptr.byte_add(off),options(noreturn),
                )
            }
        }
    }
}
