// Edit only existing strings in thin, little-endian Mach-O load commands.
// Validate all bounds and replacements before modifying a private copy. This
// preserves segment offsets and chained fixups. Signed copies need re-signing.
export function rewriteInstallNames(
  file: Buffer, kind: "dylib" | "executable",
  replace: (name: string, identity: boolean) => string | undefined,
  replaceRunPath?: (path: string) => string,
) {
  const invalid = () => new Error("Invalid Mach-O install name or load commands");
  if (file.length < 32 || file.readUInt32LE(0) !== 0xfeedfacf ||
      file.readUInt32LE(12) !== (kind === "dylib" ? 6 : 2)) throw invalid();
  const count = file.readUInt32LE(16);
  const limit = 32 + file.readUInt32LE(20);
  if (limit > file.length) throw invalid();
  const edits: { start: number; end: number; name: string }[] = [];
  let position = 32, identities = 0;
  for (let i = 0; i < count; i++) {
    if (position + 8 > limit) throw invalid();
    const size = file.readUInt32LE(position + 4);
    const end = position + size;
    if (size < 8 || size % 8 || end > limit) throw invalid();
    const cmd = file.readUInt32LE(position);
    // LC_LOAD_DYLIB, LC_ID_DYLIB, weak, re-exported, lazy and upward imports.
    const runPath = cmd === 0x8000001c ? replaceRunPath : undefined;
    if (runPath || [12, 13, 0x80000018, 0x8000001f, 0x20, 0x80000023].includes(cmd)) {
      const header = runPath ? 12 : 24;
      if (size < header) throw invalid();
      const start = position + file.readUInt32LE(position + 8);
      if (start < position + header || start >= end) throw invalid();
      const bytes = file.subarray(start, end);
      const nul = bytes.indexOf(0);
      if (nul <= 0) throw invalid();
      if (cmd === 13) identities++;
      const old = bytes.toString("utf8", 0, nul);
      const name = runPath ? runPath(old) : replace(old, cmd === 13);
      if (name !== undefined) {
        if (!name || name.includes("\0") || Buffer.byteLength(name) >= bytes.length) throw invalid();
        edits.push({ start, end, name });
      }
    }
    position = end;
  }
  if (position !== limit || identities !== (kind === "dylib" ? 1 : 0)) throw invalid();
  for (const { start, end, name } of edits) {
    file.fill(0, start, end);
    file.write(name, start);
  }
}
