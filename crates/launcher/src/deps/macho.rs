//! Read only the selected header and load commands. Never map executable
//! segments or read the (potentially very large) signing and symbol tables.
use super::{Arch, Status};
use object::{
    BigEndian, LittleEndian as LE,
    macho::*,
    read::{
        ReadCache,
        macho::{FatArch, MachHeader},
    },
};
use serde::Serialize;
use std::{fs::File, mem::size_of};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Load,
    Weak,
    Reexport,
    Upward,
    Lazy,
}

impl Kind {
    pub fn optional(self) -> bool {
        matches!(self, Self::Weak | Self::Lazy)
    }
}

#[derive(Default)]
pub(super) struct Commands {
    pub id: Option<String>,
    pub rpaths: Vec<String>,
    pub imports: Vec<(Kind, String)>,
}

fn slice(arches: &[impl FatArch], cpu: u32, len: u64) -> Result<(u64, u64), Status> {
    let table_end = (size_of::<FatHeader>() + size_of_val(arches)) as u64;
    // The CLI asks for the baseline CPU. Universal files can put a
    // specialized arm64e or x86_64h slice ahead of the ordinary one.
    let generic = if cpu == CPU_TYPE_ARM64 {
        CPU_SUBTYPE_ARM64_ALL
    } else {
        CPU_SUBTYPE_X86_64_ALL
    };
    let (start, size) = arches
        .iter()
        .filter(|a| a.cputype() == cpu)
        .min_by_key(|a| a.cpusubtype() & !CPU_SUBTYPE_MASK != generic)
        .ok_or(Status::WrongArch)?
        .file_range();
    if start < table_end || start > len || size > len - start {
        return Err(Status::Invalid);
    }
    Ok((start, size))
}

pub(super) fn read(file: File, arch: Arch, dependency: bool) -> Result<Commands, Status> {
    let cpu = match arch {
        Arch::Arm64 => CPU_TYPE_ARM64,
        Arch::Intel => CPU_TYPE_X86_64,
    };
    let len = file.metadata().map_err(|_| Status::Invalid)?.len();
    let data = ReadCache::new(file);
    let fat = FatHeader::parse(&data)?;
    let magic = fat.magic.get(BigEndian);
    if matches!(magic, FAT_MAGIC | FAT_MAGIC_64)
        && !(1..=64).contains(&fat.nfat_arch.get(BigEndian))
    {
        return Err(Status::Invalid);
    }
    let (offset, size) = match magic {
        FAT_MAGIC => slice(FatHeader::parse_arch32(&data)?, cpu, len)?,
        FAT_MAGIC_64 => slice(FatHeader::parse_arch64(&data)?, cpu, len)?,
        MH_CIGAM_64 => (0, len),
        MH_CIGAM | MH_MAGIC => return Err(Status::WrongArch),
        _ => return Err(Status::Invalid),
    };
    let image = data.range(offset, size);
    let header = MachHeader64::<LE>::parse(image, 0)?;
    header.endian()?;
    if header.cputype(LE) != cpu {
        return Err(if offset == 0 {
            Status::WrongArch
        } else {
            Status::Invalid
        });
    }
    if (dependency && header.filetype(LE) != MH_DYLIB)
        || header.sizeofcmds(LE) > 4 * 1024 * 1024
        || header.ncmds(LE) > 8192
    {
        return Err(Status::Invalid);
    }

    let mut commands = header.load_commands(LE, image, 0)?;
    let mut remaining = header.sizeofcmds(LE);
    let mut out = Commands::default();
    while let Some(cmd) = commands.next()? {
        if cmd.cmdsize() % 8 != 0 {
            return Err(Status::Invalid);
        }
        remaining = remaining
            .checked_sub(cmd.cmdsize())
            .ok_or(Status::Invalid)?;
        let string = |s: LcStr<LE>, min: usize| {
            if (s.offset.get(LE) as usize) < min {
                return Err(Status::Invalid);
            }
            let bytes = cmd.string(LE, s)?;
            let value = std::str::from_utf8(bytes).map_err(|_| Status::Invalid)?;
            if value.is_empty() || value.len() > 4096 || value.chars().any(char::is_control) {
                return Err(Status::Invalid);
            }
            Ok(value.to_owned())
        };
        let kind = match cmd.cmd() {
            LC_RPATH => {
                if out.rpaths.len() == 128 {
                    return Err(Status::Invalid);
                }
                let path = cmd.data::<RpathCommand<LE>>()?.path;
                out.rpaths
                    .push(string(path, size_of::<RpathCommand<LE>>())?);
                continue;
            }
            LC_ID_DYLIB if out.id.is_none() => None,
            LC_ID_DYLIB => return Err(Status::Invalid),
            LC_LOAD_DYLIB => Some(Kind::Load),
            LC_LOAD_WEAK_DYLIB => Some(Kind::Weak),
            LC_REEXPORT_DYLIB => Some(Kind::Reexport),
            LC_LOAD_UPWARD_DYLIB => Some(Kind::Upward),
            LC_LAZY_LOAD_DYLIB => Some(Kind::Lazy),
            _ => continue,
        };
        let name = cmd.data::<DylibCommand<LE>>()?.dylib.name;
        let name = string(name, size_of::<DylibCommand<LE>>())?;
        if let Some(kind) = kind {
            out.imports.push((kind, name));
        } else {
            out.id = Some(name);
        }
    }
    if remaining != 0 {
        return Err(Status::Invalid);
    }
    Ok(out)
}

impl From<object::Error> for Status {
    fn from(_: object::Error) -> Self {
        Self::Invalid
    }
}
