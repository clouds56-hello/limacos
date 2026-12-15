// One UTF-8 name per line in the guest's 256-byte manifest reader.
// Reject ambiguous names and file/directory conflicts before booting.
export function checkCollectedNames(names: string[]) {
  if (names.length > 32) throw new Error("A guest can return up to 32 named files");
  const seen = new Set<string>();
  for (const name of names) {
    if (Buffer.byteLength(name) > 254 || /[\x00-\x1f\x7f\\]/.test(name) || /^[a-z]:/i.test(name) ||
        name.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error("--collect requires a relative file name of up to 254 UTF-8 bytes");
    }
    if (seen.has(name) || [...seen].some(other => name.startsWith(other + "/") || other.startsWith(name + "/"))) {
      throw new Error("Conflicting --collect paths");
    }
    seen.add(name);
  }
}
