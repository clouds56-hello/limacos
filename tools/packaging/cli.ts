import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type CliProgram = { executable: Buffer; libraries?: Record<string, Buffer> };

// Use the same private library layout on disk and in the VM. Only a verified
// profile can supply libraries, never the contents of an arbitrary sibling dir.
export function writeCli(directory: string, name: string, program: CliProgram) {
  const libraries = Object.entries(program.libraries ?? {});
  for (const [file] of libraries) {
    if (!/^[A-Za-z0-9_.-]+\.dylib$/.test(file) && !/^python\d+\.zip$/.test(file) &&
        !/^python\d+\.\d+\/lib-dynload\/[A-Za-z0-9_.-]+\.so$/.test(file)) {
      throw new Error("Invalid CLI library name");
    }
  }
  writeFileSync(join(directory, name), program.executable, { mode: 0o755, flag: "wx" });
  if (!libraries.length) return;
  const lib = join(directory, "lib");
  mkdirSync(lib);
  for (const [file, bytes] of libraries) {
    const path = join(lib, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { mode: 0o644, flag: "wx" });
  }
}
