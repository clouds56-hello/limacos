import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type CliProgram = { executable: Buffer; libraries?: Record<string, Buffer> };

// Use the same @loader_path layout on disk and in the VM. Only a verified
// profile can supply libraries, never the contents of an arbitrary sibling dir.
export function writeCli(directory: string, name: string, program: CliProgram) {
  writeFileSync(join(directory, name), program.executable, { mode: 0o755, flag: "wx" });
  if (!program.libraries) return;
  const lib = join(directory, "lib");
  mkdirSync(lib);
  for (const [file, bytes] of Object.entries(program.libraries)) {
    if (!/^[A-Za-z0-9_.-]+\.dylib$/.test(file)) throw new Error("Invalid CLI library name");
    writeFileSync(join(lib, file), bytes, { mode: 0o644, flag: "wx" });
  }
}
