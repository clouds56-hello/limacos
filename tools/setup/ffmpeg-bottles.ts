import type { Bottle } from "./homebrew";

// Homebrew's 9.0.1_1 OCI index lists both Sonoma bottles and the versions
// of their dependencies. Only include libraries reached by ffmpeg or ffprobe.
// https://github.com/Homebrew/homebrew-core/blob/50392d0688b8cf32cf8fb1c528f37ab65dbe1172/Formula/f/ffmpeg.rb
export const ffmpegBottles: Bottle[] = [
  {
    formula: "ffmpeg", version: "9.0.1_1",
    arm64: "07fd75576a93eff2661ae808024348995c817868db3f1397a114e4463305e05e",
    x86_64: "e867ed8c4d2e211b826ddb30cb6e5ccdff8d1dfa977ffc641abe152a31fbd4a1",
    libraries: [
      ["libavcodec.63.dylib", "libavcodec.63.1.101.dylib"],
      ["libavdevice.63.dylib", "libavdevice.63.1.101.dylib"],
      ["libavfilter.12.dylib", "libavfilter.12.1.101.dylib"],
      ["libavformat.63.dylib", "libavformat.63.1.101.dylib"],
      ["libavutil.61.dylib", "libavutil.61.1.101.dylib"],
      ["libswresample.7.dylib", "libswresample.7.1.101.dylib"],
      ["libswscale.10.dylib", "libswscale.10.1.101.dylib"],
    ],
    licenses: ["COPYING.GPLv2", "COPYING.GPLv3", "COPYING.LGPLv2.1", "COPYING.LGPLv3", "LICENSE.md"],
  },
  {
    formula: "dav1d", version: "1.5.4",
    arm64: "0ac81e374a2bf69706ddef7f8ea18ca7188eb51eb31689a4198a6d257a69af2c",
    x86_64: "c6bf6ecc82c9ede74528fbf82ddf4b9c83bf6eb7c74dcf5e5a56a25b4cb918d5",
    libraries: [["libdav1d.7.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "lame", version: "4.0",
    arm64: "b0cfa1500aff96430c865fa5e3e8b5494bb9ff70dd4f4fe8f9e7684da626649a",
    x86_64: "62e5e6acdb340cfdae39e4a4ad49e8b2efcd46bfe91897b670a2c0d5a0693c19",
    libraries: [["libmp3lame.0.dylib"]],
    licenses: ["COPYING", "LICENSE"],
  },
  {
    formula: "libvmaf", version: "3.2.0",
    arm64: "8fecc50c13e0b33b1e55a321d655d2a5dde3f4f941745de142cba758c41503f9",
    x86_64: "75b35c1c681e653f7046a485a4e29d214912dfa7d68d3d7668ec1c1943738214",
    libraries: [["libvmaf.3.dylib"]],
    licenses: ["LICENSE"],
  },
  {
    formula: "libvpx", version: "1.16.0",
    arm64: "dbc1b002c52c40ae7d892801b81be82cc1666cd7952273037efc8027a5126eba",
    x86_64: "198eadc026da61065d4f3c626c89bdc770c9109311e0b59db4f5ab0487345dea",
    libraries: [["libvpx.12.dylib"]],
    licenses: ["LICENSE"],
  },
  {
    formula: "mpg123", version: "1.33.7",
    arm64: "3d42cc9e1a044fe3c566e909bd122bb6a5b01f2696c110e915b2aee52a0c3142",
    x86_64: "88dbf616a98aea2f4229012c97dad6e243688bac7c76e63b410187cbb038cd08",
    libraries: [["libmpg123.0.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "openssl@3", version: "3.6.3", rebuild: 1,
    arm64: "79774ba3c854f0a9f94d939c628414c9b3dd2ff5eeb1dc61743199c979dd3490",
    x86_64: "f641a0a3028a7ba2ab247767a6961226ba8c1777dac6e986e6fc62ec09e4a62a",
    libraries: [["libcrypto.3.dylib"], ["libssl.3.dylib"]],
    licenses: ["LICENSE.txt"],
  },
  {
    formula: "opus", version: "1.6.1",
    arm64: "9b159efdfe3b5a31e5f4db9bac8cf40054ac301c508215f7db13cfc6ca661a66",
    x86_64: "0849d017c155c55ea1fb01b6156ff5dc77f2a2d7fec84592a099c32f6db9eef1",
    libraries: [["libopus.0.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "svt-av1", version: "4.2.0",
    arm64: "3aed847bbc1911739c73b53503bafa33bbf3aa15a792756db1b550738faf51db",
    x86_64: "413ca9c3ca785dcebb9baae17b4b86a70f1c86e5881fa8af87f55ac7e5d8a5eb",
    libraries: [["libSvtAv1Enc.4.dylib", "libSvtAv1Enc.4.2.0.dylib"]],
    licenses: ["LICENSE-BSD2.md", "LICENSE.md"],
  },
  {
    formula: "x264", version: "r3222",
    arm64: "6a932a218451e42a2678ea041e7453e7836249eb6b7013f8d2a3e8bfbb80a574",
    x86_64: "3a260293e96e74afe7c763841d42085092f66711b6cec8aa693a1458e26eae3a",
    libraries: [["libx264.165.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "x265", version: "4.3",
    arm64: "43a69b4518ba9d8d805293f004eda174e755e82da2281d647a328e9e1958a188",
    x86_64: "4897c4847fd853aa6504f46afeeed3ede5be35f3e81c77085ce1c637a6864bc3",
    libraries: [["libx265.217.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "xz", version: "5.8.3",
    arm64: "0a6e40dbeea3358a1277f347ef9b892070096a79a81cda90edfedbfe721c4ba3",
    x86_64: "fcd2df6962b5b94ef14232d02df71ee0b329482c2d8478942e07287f016ebe73",
    libraries: [["liblzma.5.dylib"]],
    licenses: ["COPYING", "COPYING.0BSD", "COPYING.GPLv2", "COPYING.GPLv3", "COPYING.LGPLv2.1"],
  },
];
