import type { Bottle } from "./homebrew";

// Shared by FFmpeg and bat.
export const openssl3: Bottle = {
  formula: "openssl@3", version: "3.6.3", rebuild: 1,
  arm64: "79774ba3c854f0a9f94d939c628414c9b3dd2ff5eeb1dc61743199c979dd3490",
  x86_64: "f641a0a3028a7ba2ab247767a6961226ba8c1777dac6e986e6fc62ec09e4a62a",
  libraries: [["libcrypto.3.dylib"], ["libssl.3.dylib"]],
  licenses: ["LICENSE.txt"],
};
