import { hostname, userInfo } from "node:os";
import { basename, isAbsolute } from "node:path";

// Keep real paths in the execution plan. Only sanitize copies that leave the
// runner as diagnostics, inventories or test artifacts.
const names = new Set([
  hostname(), hostname().split(".")[0], process.env.HOSTNAME, process.env.HOST,
  process.env.USER, process.env.LOGNAME, process.env.USERNAME,
]);
try {
  names.add(userInfo().username);
} catch {
  // Minimal CI containers may have no account entry for the process UID.
}
const identities = [...names].filter((s): s is string => Boolean(s))
  .sort((a, b) => b.length - a.length)
  .map(s => s.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&"));
const identity = new RegExp("(?<![\\p{L}\\p{N}_])(?:" + identities.join("|") + ")(?![\\p{L}\\p{N}_])", "giu");

// Consume paths with spaces as one unit. Preserve scheme URLs, relative paths
// and Apple tokens such as @rpath and @executable_path.
export function diagnostic(text: string): string {
  const clean = text.replace(/(^|[\s"'\x60=,:(\[<])(?:file:\/\/)?(?:\/(?![\/\s])|[A-Za-z]:[\\/])[^\r\n"'\x60<>]*/gm, "$1[path]");
  return identities.length ? clean.replace(identity, "[local]") : clean;
}

export function forDisplay<T>(data: T): T {
  return JSON.parse(JSON.stringify(data, (_, value) => {
    if (typeof value !== "string") return value;
    if (isAbsolute(value) && !value.includes("\n")) return diagnostic(basename(value) || "[path]");
    return diagnostic(value);
  }));
}
