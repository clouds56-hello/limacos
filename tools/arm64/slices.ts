import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const arm64 = 0x0100000c;

// Only the pinned Darling tree is eligible. Retain a complete, unmodified
// generic ARM64 slice when both the fat table and its Mach-O header agree.
// Leave other formats (including archives and arm64e-only files) intact.
export function runtimeSlice(file: Buffer): Buffer | undefined {
  if (file.length < 8 || file.readUInt32BE(0) !== 0xcafebabe) return;
  const count = file.readUInt32BE(4);
  const header = 8 + 20 * count;
  if (count < 2 || count > 16 || header > file.length) return;
  let selected: Buffer | undefined;
  let end = header;
  for (let entry = 8; entry < header; entry += 20) {
    const offset = file.readUInt32BE(entry + 8);
    const size = file.readUInt32BE(entry + 12);
    const align = file.readUInt32BE(entry + 16);
    if (offset < end || !size || offset + size > file.length || align > 31 || offset % (2 ** align)) return;
    end = offset + size;
    if (file.readUInt32BE(entry) !== arm64 || file.readUInt32BE(entry + 4) !== 0) continue;
    if (selected || size < 32 || file.readUInt32LE(offset) !== 0xfeedfacf ||
        file.readUInt32LE(offset + 4) !== arm64 || file.readUInt32LE(offset + 8) !== 0) return;
    selected = file.subarray(offset, end);
  }
  return selected;
}

// GNU find has already pruned the tree. Split its NUL-delimited path list
// into the original entries and a second archive of private ARM64 copies.
// Keep directories and symbolic links in the original archive.
export function stageRuntimeSlices(source: string, scratch: string, paths: Buffer) {
  const list = paths.toString();
  if (!list.endsWith("\0") || !paths.equals(Buffer.from(list))) throw new Error("Expected UTF-8 runtime paths");
  const originals: string[] = [], copies: string[] = [];
  for (const name of list.slice(0, -1).split("\0")) {
    if (name.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid runtime path");
    const file = join(source, name);
    const stat = lstatSync(file);
    const slice = stat.isFile() && stat.size >= 4096 ? runtimeSlice(readFileSync(file)) : undefined;
    if (!slice) {
      originals.push(name);
      continue;
    }
    const output = join(scratch, name);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, slice, { flag: "wx" });
    chmodSync(output, stat.mode & 0o777);
    copies.push(name);
  }
  const names = (values: string[]) => Buffer.from(values.length ? values.join("\0") + "\0" : "");
  return { originals: names(originals), copies: names(copies) };
}
