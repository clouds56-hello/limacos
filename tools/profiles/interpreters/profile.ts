import { lstatSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import type { CommandProfile, Setup } from "../types";
import { verifyInterpreter } from "./checks";
import { copyLicense, installInterpreter, interpreterPath } from "./install";
import { pythonLibraries } from "./python";
import { interpreters, releases, type Interpreter } from "./releases";

function setup(name: string, commands: readonly Interpreter[]): Setup {
  return {
    name,
    install: (archs, from) => commands.flatMap(command => archs.map(arch => installInterpreter(command, arch, from))),
  };
}

export const interpreterGroup = setup("interpreters", interpreters);

export const interpreterProfiles = interpreters.map<CommandProfile>(name => ({
  kind: "interpreter",
  name,
  setup: setup(name, [name]),
  path: arch => interpreterPath(name, arch),
  matches: (target, arch) => {
    if (target.sha256 !== releases[name][arch].executable) return false;
    // Upstream binaries are unmodified. A user's own copy may have a different
    // layout, so apply the private libraries only to the managed installation.
    if (!target.file) return true;
    const installed = interpreterPath(name, arch);
    return Boolean(lstatSync(installed, { throwIfNoEntry: false })?.isFile() && realpathSync(installed) === target.file);
  },
  resources: {
    note: name === "python" ? "CPython " + releases.python.version + " with a private standard library and native extensions"
      : "Node.js " + releases.node.version + " with built-in modules",
    libraries: (file, arch) => name === "python" ? pythonLibraries(dirname(file), arch) : undefined,
    copyLicenses: (file, dest) => copyLicense(name, file, dest),
  },
  verify: ({ arch }, run, report, artifacts) => verifyInterpreter(name, arch, run, report, artifacts),
}));
