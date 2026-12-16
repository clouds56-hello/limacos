import type { Arch } from "../../core/platform";
import type { Asset } from "../../setup/download";

export const interpreters = ["python", "node"] as const;
export type Interpreter = typeof interpreters[number];

const pythonBuild = "20261215";

export const releases = {
  python: {
    version: "3.14.11",
    license: "b0e25a78cffb43f4d92de8b61ccfa1f1f98ecbc22330b54b5251e7b6ba010231",
    x86_64: {
      archive: "9e108fdb39f20ebcd1e618c3ece8d34e9b98731429e5f81729c867e94604b191",
      executable: "6784901f1be59b7728fad629dc91165ab878c82812724337a88f047f060f759c",
      libraries: "2096869ce17891b594a9018e9f1be934bc9c7d3a0de467629064794f60216fcd",
    },
    arm64: {
      archive: "31560ea435133f1f81691492e56a84471e618ce242a835eb87e24c79c57c993c",
      executable: "40b03287d97a4b4d01f9ea97bb0030edd6b077f86896014cede93ddf20a88bb4",
      libraries: "7cb9690b30285e9f41484ceb0ec206a269841afebad9a5d413b55483dec83049",
    },
  },
  node: {
    version: "24.24.0",
    license: "0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b",
    x86_64: {
      archive: "9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862",
      executable: "2e7ddcf69ddc3c213d7bf1e9d01cfa979e8b2d55473968f74c3f2f8d7de987b1",
    },
    arm64: {
      archive: "b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960",
      executable: "83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37",
    },
  },
};

export function interpreterAsset(command: Interpreter, arch: Arch): Asset {
  const release = releases[command];
  const sha256 = release[arch].archive;
  if (command === "node") {
    const cpu = arch === "x86_64" ? "x64" : arch;
    const name = "node-v" + release.version + "-darwin-" + cpu + ".tar.xz";
    return { name, sha256, url: "https://nodejs.org/dist/v" + release.version + "/" + name };
  }
  const cpu = arch === "arm64" ? "aarch64" : arch;
  const name = "cpython-" + release.version + "+" + pythonBuild + "-" + cpu + "-apple-darwin-install_only_stripped.tar.gz";
  const base = "https://github.com/astral-sh/python-build-standalone/releases/download/";
  return { name, sha256, url: base + pythonBuild + "/" + encodeURIComponent(name) };
}

// Import these explicitly in the smoke tests. _tkinter needs a separate Tcl/Tk runtime.
export const pythonExtensions = [
  "_bisect", "_blake2", "_bz2", "_codecs_cn", "_codecs_hk", "_codecs_iso2022", "_codecs_jp",
  "_codecs_kr", "_codecs_tw", "_csv", "_ctypes", "_curses", "_curses_panel", "_dbm", "_decimal",
  "_elementtree", "_heapq", "_hmac", "_interpchannels", "_interpqueues", "_interpreters", "_json",
  "_lsprof", "_lzma", "_md5", "_multibytecodec", "_multiprocessing", "_pickle", "_posixshmem",
  "_posixsubprocess", "_queue", "_random", "_remote_debugging", "_scproxy", "_sha1", "_sha2",
  "_sha3", "_socket", "_sqlite3", "_statistics", "_struct", "_uuid", "_xxtestfuzz", "_zoneinfo",
  "_zstd", "array", "binascii", "cmath", "fcntl", "grp", "math", "mmap", "pyexpat", "readline",
  "resource", "select", "syslog", "termios", "unicodedata", "xxsubtype", "zlib",
];
