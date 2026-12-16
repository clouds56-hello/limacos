import type { Arch } from "../../core/platform";
import type { Bottle } from "../../setup/homebrew";
import { openssl3 } from "../../setup/openssl-bottle";

// Sonoma archive digests from https://formulae.brew.sh/api/formula/<formula>.json
// or the Homebrew OCI index tagged <version>[-<rebuild>] on GHCR. Use the
// sonoma and arm64_sonoma entries from the same tag.
export const cliBottles: Bottle[] = [
  {
    formula: "bat", version: "0.26.1",
    arm64: "9492e6fd0b1ee200e279476da087bf1cb6b2202c5e4c2507336c583b836c5049",
    x86_64: "033b483e2d1b96c314365048f59a80a83c1827a82bcad99d7b7bc5ef90aa0f77",
    libraries: [],
    licenses: ["LICENSE-APACHE", "LICENSE-MIT", "NOTICE"],
  },
  {
    formula: "brotli", version: "1.2.0",
    arm64: "46b1cc7ef8ba325e56f7363de1068a84449dac940187dd2290a75e7008b3b4e1",
    x86_64: "c9d272f3ac33b730d548da14ca323e8b4e0185273a6c85b0f12a4bbcd9f684af",
    libraries: [
      ["libbrotlicommon.1.dylib", "libbrotlicommon.1.2.0.dylib"],
      ["libbrotlidec.1.dylib", "libbrotlidec.1.2.0.dylib"],
      ["libbrotlienc.1.dylib", "libbrotlienc.1.2.0.dylib"],
    ],
    licenses: ["LICENSE"],
  },
  {
    formula: "bzip2", version: "1.0.8", rebuild: 2,
    arm64: "f148a0cf9cec0d1711b5bd16c18047e0a9933acec37bfec30a182f29ae364577",
    x86_64: "0aa9de4f40daf644d2c5745e35a20fac2babda8df0218e58bd471d0132ba8457",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "diffutils", version: "3.12",
    arm64: "9b9673616bcea3eb994a9b3afcb243f1b204f182c9aef25e6abf0c19eb79e2e7",
    x86_64: "710e012f9f4c1f2f4cbd489741e98ac26d3e48133bb5c1c2cad3d6e08d64a5d8",
    libraries: [],
    licenses: ["COPYING"],
  },
  {
    formula: "dust", version: "1.2.5",
    arm64: "80a6ec6ad5cacbbd7b85fe48884b84bfa8765bc91d40ab5811536b7ec42ee30f",
    x86_64: "eadeb1f952f6fdf552800939c71ae43f7e20df8e3e14d8f3c4760e8da714bb1f",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "fd", version: "10.5.0",
    arm64: "d08e1b33c3b39c4ad55a0213c65074ea2c75a7af4559ddfe26f50de361d3f0ac",
    x86_64: "c57f68964c5f724c61ab92d691e84d82123fe258e69d416bca3d58d403eeb73a",
    libraries: [],
    licenses: ["LICENSE-APACHE", "LICENSE-MIT"],
  },
  {
    formula: "findutils", version: "4.11.0",
    arm64: "1ce14cc0e2a6ca3415118b94b1c388f337538a11208b9f4ef63b3be1522099ec",
    x86_64: "327fd9cdb2d0196d87f01e852f07c571caacdef69760cbe04cec4b91f3d8fbfd",
    libraries: [],
    licenses: ["COPYING"],
  },
  {
    formula: "gnu-sed", version: "4.10",
    arm64: "beafe9167ff24d0c7bec394dfd710dba520f5f6cff89d604e718834f04e3cbc6",
    x86_64: "04dad428ef00e0d35bcbb5964058d96e53b01768232679e67f8fa59b13afc576",
    libraries: [],
    licenses: ["COPYING"],
  },
  {
    formula: "hexyl", version: "0.17.0",
    arm64: "64c933b2a5bf71487abbfe7d056960955a4eaf30d28040d5745b661e5cddf8d3",
    x86_64: "1ddae4d3fad1bc47f842293c728ee099aa4b6e1693a93ccc34b34776ecad6a35",
    libraries: [],
    licenses: ["LICENSE-APACHE", "LICENSE-MIT"],
  },
  {
    formula: "jq", version: "1.8.2", rebuild: 1,
    arm64: "39f30266edd431962b606353091035a9cec9a61437252f448a3a8cf69dbc0551",
    x86_64: "af9ddba2379910ceed96961891002b1c8c133f6f3f290ccb3d7c7d877dd4e9e9",
    libraries: [["libjq.1.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "just", version: "1.58.0",
    arm64: "d408b67f8fa9322f6c77146a42f240f1e900026a4b94f70e6ec1e02fa348ac8a",
    x86_64: "244656367fd16d19e250b024dd8a8a81cac3e8a94282920a5d03c3b929bef427",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "libgit2", version: "1.9.1",
    arm64: "31dddaeed7d870255b55862bf1458ea442e726c72fcd516517b93f002a6e4eec",
    x86_64: "e78dcb0d653757bf490171d0f06ef2d2a9cd84adcf06289ae2291abb7af98de3",
    libraries: [["libgit2.1.9.dylib", "libgit2.1.9.1.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "libssh2", version: "1.11.1",
    arm64: "2e6ffae575cf6e8335026f209f24c8a12250afa093e7a49577ee95c3bb781554",
    x86_64: "092a33680301532d2ba966e85b3316198d65891a0aa6211d616575cc82bbd09f",
    libraries: [["libssh2.1.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "lua", version: "5.5.1",
    arm64: "e102957f67a1fe9dc8bfd0d6409c4c776791daacb75f28910e28f0a13d1a438b",
    x86_64: "13ba70d9eeb49a39ed8d44b688f38cee7185bbe2ca88b400796a76a482833423",
    libraries: [["liblua.5.5.dylib", "liblua.5.5.1.dylib"]],
    licenses: ["README"],
  },
  {
    formula: "lz4", version: "1.10.0", rebuild: 1,
    arm64: "6590245dc4a919c46afa16366914cd4b5c0c4a8f4fb35a4f6ab89053f289ae5d",
    x86_64: "96c1ed07b013308a9c205a56c0232e45ae7da70e28200c9adb03ec78b294bffd",
    libraries: [["liblz4.1.dylib", "liblz4.1.10.0.dylib"]],
    licenses: ["LICENSE"],
  },
  {
    formula: "lzip", version: "1.26",
    arm64: "c5cb50f0bc7144d6613498688a4247083529bf5eea95e45bc39a5d42b3de17b0",
    x86_64: "4fbe0a67e5b4d1997c54a07ae733df3e8f80e2cd665a780fad499e6d7fd64d9c",
    libraries: [],
    licenses: ["COPYING"],
  },
  {
    formula: "ninja", version: "1.13.2",
    arm64: "e137aa475dd45d513d0076971afb5f33314eb992ce27d868793ee5c54555cdcd",
    x86_64: "42222a304bd2a7d74e0af1479932821f4edb8855af4d0a89e2c0841e9a807b7c",
    libraries: [],
    licenses: ["COPYING"],
  },
  {
    formula: "oniguruma", version: "6.9.10",
    arm64: "86beadf2205c134bfc642be07b663476532c10591743461c2c64bc85be51afc8",
    x86_64: "174fa500f45c9421915e22c34f51abc2849cbce2c05b64f013e4949bf2edd7e0",
    libraries: [["libonig.5.dylib"]],
    licenses: ["COPYING"],
  },
  openssl3,
  {
    formula: "readline", version: "8.3.3", rebuild: 1,
    arm64: "1b91614cea0d38a2350e91083eee8c6ccf09bd332b9b56b6d92b7406eba8b249",
    x86_64: "f06bb231c836a4b2e2a8a8ab64df69083c9b19ce4b02339441d67ac0ce93e9a0",
    libraries: [["libreadline.8.dylib", "libreadline.8.3.dylib"]],
    licenses: ["COPYING"],
  },
  {
    formula: "ruff", version: "0.16.4",
    arm64: "97d26d7793ca54c41c726f93d3b2fa8480c1232449af0198ec3b4e1fd63c42bb",
    x86_64: "40ee8371f595615a1ad33b22e98569bcdcdf47d027691d34c414cf17aada6e53",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "sd", version: "1.1.0",
    arm64: "418aa7c12129b1f5ac8ceb59f336b2445501796bb0243dcf580c838187049cbe",
    x86_64: "6f040ddb667a0aaffaa71fbe95efe80d3fc5e3364b883b01c8d39b3ad1e461a7",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "shfmt", version: "3.13.1",
    arm64: "bf8528e33b4d5c4d8572fa23f45a2dbe3935b54a21b522cc0e4059e5a70b4fcb",
    x86_64: "b7d542832f29366a897f46c3659e06e190ebf27458d1e8260b410d185cd6e6dc",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "sqlite", version: "3.53.4", rebuild: 1,
    arm64: "45049bbdee244bc9d91e22c36629b5ba93b719b52c4d121b86392b3410be630f",
    x86_64: "32f6a117203a602fe3e06f524c19e431965ecc0bf9ede4c11ab443551558cfe9",
    libraries: [],
    licenses: ["README.txt"],
  },
  {
    formula: "tokei", version: "14.0.0",
    arm64: "8c9bca298c011219d16cfec0bc5616441c50e561364b646303cbc3f54fd3708b",
    x86_64: "6e972212515cb41388ef0c41055a095d306f358f20c886c394443203a1a0ded4",
    libraries: [],
    licenses: ["LICENCE-APACHE", "LICENCE-MIT"],
  },
  {
    formula: "tree", version: "2.3.2",
    arm64: "006880fab518e0dcab2e2c906be4378996138e370199de0898e9dffb701395a9",
    x86_64: "0d8db41e5e26a0ffd2b7b0df8a8e0dd43a24f458ed34e2bf16352271066fcd74",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "xsv", version: "0.13.0", rebuild: 3,
    arm64: "e1851aa7da108f20034e0507616b2f2259d0211c522f0d0446b596181d10dae9",
    x86_64: "7ba92e0a053afcf8f5468e34c67c9a366eeaadd42b6387a6ab19e656774afc8c",
    libraries: [],
    licenses: ["COPYING", "LICENSE-MIT"],
  },
  {
    formula: "xxhash", version: "0.8.3",
    arm64: "32a8ae9615395368644020266663a1758cd4b32b15cdf8c547c9b5a3a3bc3016",
    x86_64: "e2355ea12831286d6858820e7fedcc3a044904f510ecc47d988698cd629a7ab0",
    libraries: [],
    licenses: ["COPYING", "LICENSE"],
  },
  {
    formula: "xz", version: "5.8.3",
    arm64: "0a6e40dbeea3358a1277f347ef9b892070096a79a81cda90edfedbfe721c4ba3",
    x86_64: "fcd2df6962b5b94ef14232d02df71ee0b329482c2d8478942e07287f016ebe73",
    libraries: [["liblzma.5.dylib"]],
    licenses: ["COPYING", "COPYING.0BSD", "COPYING.GPLv2", "COPYING.GPLv3", "COPYING.LGPLv2.1"],
  },
  {
    formula: "yq", version: "4.53.6", rebuild: 1,
    arm64: "a934bada71c9f13d2042fa1257ef4626c66e30953471eddc21f02d7afffaa2b0",
    x86_64: "2c406f9d8fef338fd3813966fdcc8b30858ad16e6ed03e67737cbb844a2967e1",
    libraries: [],
    licenses: ["LICENSE"],
  },
  {
    formula: "zstd", version: "1.5.7_1", rebuild: 1,
    arm64: "ac2e3b3afc6ebfab7d730b3a8d269c4d733706e9b4e7c806000090b8912701fe",
    x86_64: "5748aebe70889c619382c36048b2b2d6895f40ea9c6fbabf7a3452980385d39a",
    libraries: [["libzstd.1.dylib", "libzstd.1.5.7.dylib"]],
    licenses: ["COPYING", "LICENSE"],
  },
];

// Each tool includes its complete set of private libraries. These digests
// cover the installed Mach-O bytes, after any relocation and ad hoc signing.
export const cliTools = [
  {
    name: "bat", formula: "bat",
    libraries: [
      "libcrypto.3.dylib",
      "libgit2.1.9.dylib",
      "libonig.5.dylib",
      "libssh2.1.dylib",
      "libssl.3.dylib",
    ],
    arm64: "cf1d85f893e0b93ee0c6ac48d88edee9aa23188003fcbd3d420f7d3afddf334c",
    x86_64: "1db1731bf5a0ced20aea026bdbdcd3c7d331d7af09411550dfbbc4fdbd166744",
  },
  {
    name: "brotli", formula: "brotli",
    libraries: ["libbrotlicommon.1.dylib", "libbrotlidec.1.dylib", "libbrotlienc.1.dylib"],
    arm64: "1130cf790cebfcef4be9790224e93979c67e1432746bea299af9b6b433086822",
    x86_64: "814aa07cbc3bc171d512f906c3eb9c2f3f5dd84ca3dac02053ce599ef567c880",
  },
  {
    name: "bzip2", formula: "bzip2",
    libraries: [],
    arm64: "b9761a50820f61b0a35a467035f410254407714673649f122a645ef2246437a3",
    x86_64: "ff770e02b6abf6b70095b69577d7984dab16d1ba9240f5dd371a17657ec4201f",
  },
  {
    name: "cmp", formula: "diffutils",
    libraries: [],
    arm64: "40652d9b819431ba12188581ef7431b579b8f72081b673c38dd10a0c2fd617a1",
    x86_64: "91117976b06c6a5e3c5c8e17e5533d972ca4ecf1840b8fd518a7675e043496a4",
  },
  {
    name: "diff", formula: "diffutils",
    libraries: [],
    arm64: "c17f9d726a6bda9f4014705623fd0473a8bf5399c273f79ce222bee1d1321e6a",
    x86_64: "6171287ec2a0e58ed09fd8049602a4f4ad40a161bde2d4b72c04cce3dd9d831b",
  },
  {
    name: "dust", formula: "dust",
    libraries: [],
    arm64: "146efb1fc7e5ed91feff044fbafa9a98dac96a40922271031710f3dda68f1fb7",
    x86_64: "42a151074b88ff31e679cff10bf9dad57d5b7f02203e15aa6c9844fd96f468c5",
  },
  {
    name: "fd", formula: "fd",
    libraries: [],
    arm64: "7b05691a02dfcc0e271f666a23c29806417a8b98f62f5c7e5a9b48485ecb189d",
    x86_64: "99d0efbc645043b6458983bb082c6a4080108d4a3c117d4e8e39a4045689be9f",
  },
  {
    name: "gfind", formula: "findutils",
    libraries: [],
    arm64: "ab06c399109b4c04dd1cbfa039cfd49ac76de5ae43604e1c98e94dfae7a906f4",
    x86_64: "d9efca9706d82b62ff7d06da943109f8be9e75db119d6246dc0da58f9c2a4c9a",
  },
  {
    name: "gsed", formula: "gnu-sed",
    libraries: [],
    arm64: "3e2508ea99632accd93591b0831d4282a51832b55633e0907d1b0aa7311715f3",
    x86_64: "3c1405d7f2d6793d6f0201f86b0925bdd5ded999cc35b4d7501e25f801d4b1a5",
  },
  {
    name: "hexyl", formula: "hexyl",
    libraries: [],
    arm64: "3408a7c9804a67d1fd69c0b71a0e7fca1ce148096cf473e114a8ca7126787eb9",
    x86_64: "7e8d882e4e33df453e87ad65ac790e785a322fdeac96781d0631090140626e13",
  },
  {
    name: "jq", formula: "jq",
    libraries: ["libjq.1.dylib", "libonig.5.dylib"],
    arm64: "33bf2a8497192714170447d99a4b87429d2a3604480f248c1f20a735cea94f6b",
    x86_64: "46b7c707ac20cdeb07019e184b11e94328619063dbe3b77407342d36b5b8c399",
  },
  {
    name: "just", formula: "just",
    libraries: [],
    arm64: "6336a8f3a115eb0cc4e0b15940905d53e9e380c969ffe9698e29865f71900970",
    x86_64: "ad0653a3599e96edcb760a2a72c1c19e6f2a5237117f391a75ce4836ee4470a0",
  },
  {
    name: "lua", formula: "lua",
    libraries: ["liblua.5.5.dylib"],
    arm64: "7c869e1c9d69d7159bc35e582d3c36682afdb1472e51d11761d76e278ccc4473",
    x86_64: "74ea5ae3549819898bd0cde2f49ce712c32a227cb99dcb348378ca7bf0db071b",
  },
  {
    name: "luac", formula: "lua",
    libraries: ["liblua.5.5.dylib"],
    arm64: "3bb5a9f1f2cd6dddcb5eb6c06bc266a0fc8fed108bd484195c64aacde2938936",
    x86_64: "21a5c4648971466be0f250207092fccbc268dfc490176ff56a54f0f6d4e25a68",
  },
  {
    name: "lz4", formula: "lz4",
    libraries: [],
    arm64: "4fef8dd687478d1a8dcf4e2db25defd2daf76f7e0bb3478f023b738f9501f48c",
    x86_64: "bc3a340b4589db077623bab7ffa40d7abc311315ea6d6596e9d80bfa37a432e8",
  },
  {
    name: "lzip", formula: "lzip",
    libraries: [],
    arm64: "80656b59434c57755d478b7469086c4d1e737ae22b362577972ce341e7a6c478",
    x86_64: "f7cbf01c4cfd4f6b10a82b6d4fd6ba9e0430febafcfc273b75f0be8a3bfcc5b6",
  },
  {
    name: "ninja", formula: "ninja",
    libraries: [],
    arm64: "97ce6dc19a5dc4a7d4387bdf70379e810d0d7c6a375a9f38b6c471d747540e02",
    x86_64: "6fbec0883683f3f0b65688ed59b2215421e2c831d6e84e3c11d8f660fe472b11",
  },
  {
    name: "ruff", formula: "ruff",
    libraries: [],
    arm64: "ba356423a282a783e156d5e016ecafa449d790e4feab0306c29f90750681caff",
    x86_64: "bd2e1702b55b4bcd02cc8e4bfa32bd074b14d389fe959dd32af58853e2d886de",
  },
  {
    name: "sd", formula: "sd",
    libraries: [],
    arm64: "5ffc32061670317b9ca5367369a6392af78fe01edad7d256323536f500c48a15",
    x86_64: "d5699a0046c55df46a0f93f00972218e7dd6be70cd889f7f146d49178374c433",
  },
  {
    name: "shfmt", formula: "shfmt",
    libraries: [],
    arm64: "a9cbdd612e18d7106c39c1f20693449256dc4644fbf57ffc2e5d8c7a9df6a38d",
    x86_64: "994401ce49d496ac75f0464ceed49580b61dbc07e0184cab088c5d90cc784c32",
  },
  {
    name: "sqlite3", formula: "sqlite",
    libraries: ["libreadline.8.dylib"],
    arm64: "d81da20d6a31803bc53f01c2e45c8ed67e6f1f4cc2324aaa0f8e5bfed7596d84",
    x86_64: "712bd3f1a74c8244ff71e54130de6d3d2866738c56eabaaead509c2a4dbfcc8b",
  },
  {
    name: "tokei", formula: "tokei",
    libraries: [],
    arm64: "1b6e20729f1f86a6015f7644ed29a45e67f58d1f2ed9d9b50e30070e8f784e94",
    x86_64: "da1d237fa14647dd4cbb1d754cf3f9027f238e189b107ca7201befcb1d7d2ab8",
  },
  {
    name: "tree", formula: "tree",
    libraries: [],
    arm64: "149364dde3afa5ac36bd6b8355cfe297686fc3d651b31a897ad23239b2527abe",
    x86_64: "a09ca6fad069d53e93cb2aa81ec38bebfb81bbb0a2a29817ceb187368d69f374",
  },
  {
    name: "xsv", formula: "xsv",
    libraries: [],
    arm64: "8f8af9a21a17e888833e3595ffc0488d4fe006b6deb5be6699f30af7f2142194",
    x86_64: "f11df34c8bf92e5b8391b8e73e78e0ade8bd49aa084f808378121fc064d81d4f",
  },
  {
    name: "xxhsum", formula: "xxhash",
    libraries: [],
    arm64: "65112b0467ae3d46ddc72efb4c79a6c1636a0a53d2c8eee5e14fd587eec2c132",
    x86_64: "61dc89cc67d3cdcee92f2ac430a35cdcb0fe24720647072db2411eade94df1f7",
  },
  {
    name: "xz", formula: "xz",
    libraries: ["liblzma.5.dylib"],
    arm64: "8ed0be67f402b65957abb74a3063942b3cd7b10597a5352b13d128989a9e028e",
    x86_64: "267482eece2ce002b702a1ae730b5befa3c46c4df290d668becbb1780dc6deb4",
  },
  {
    name: "yq", formula: "yq",
    libraries: [],
    arm64: "46c166845579b330794a87a75c300c222e7c8e91d0fec03964e94c43bb8bc5ea",
    x86_64: "1b9fe6f15e1623dd9d54ecc9e44b22d8914d153b36a2a4fcdfafef7365ae08ea",
  },
  {
    name: "zstd", formula: "zstd",
    libraries: ["liblz4.1.dylib", "liblzma.5.dylib", "libzstd.1.dylib"],
    arm64: "810b44df57d40312cdf7876475ec078f412bf9f6f199e801b4abfd58b8dfd95d",
    x86_64: "9e5cc669421b7de6ad3db0fc091bfa218fe9df4347c0e78fb5e9f3e8c783fda2",
  },
] as const satisfies readonly (Record<Arch, string> & {
  name: string; formula: string; libraries: readonly string[];
})[];

export type CliTool = typeof cliTools[number];
export type CliName = CliTool["name"];

export const cliLibraryPins: Record<string, Record<Arch, string>> = {
  "libbrotlicommon.1.dylib": {
    arm64: "63ed07b50c337a94a5235bb30a541930ce4f706f725d92a20eea7bc16f6263e0",
    x86_64: "a3bcc9a87e934271b4b40b4203ceebf94bd7f4637c4014a677b4220b17ab5fe1",
  },
  "libbrotlidec.1.dylib": {
    arm64: "4f133c16325aac39b41ddfbbdf37f60a3531a1af0bbf4edce6ebeebbc9b96da6",
    x86_64: "705e75d98b9d42be66172b3c3e50968bad4ee0a9a8c229fcda352f6dad62845a",
  },
  "libbrotlienc.1.dylib": {
    arm64: "74393d97a290adabed9cc72948fe9eea566c931dd556d2c1e26a5bb24937b7af",
    x86_64: "9cb3f183cf788c10d68d9e7eb9569ec30981eeee824880e091f4084afa77953a",
  },
  "libcrypto.3.dylib": {
    arm64: "1fc7e0ae324eaf6e70e2529493df3c4788a4914b8e2510720bbf3c35ff133e49",
    x86_64: "5d5c2dcd9cb813ff10667c0b9b98a691d5e677c798f49d94549fbdc671cd1a4f",
  },
  "libgit2.1.9.dylib": {
    arm64: "e14919a7a43e98ac3703155325b49f7d8ae7f80aae8ad12826342392ec178626",
    x86_64: "68a18fa5247f2f6a73698e953989dc3700e8bdada612286251551c2c27552b21",
  },
  "libjq.1.dylib": {
    arm64: "1a038ac38644e8cb43b0c8573e281c64fe91ad93fc6fcb1fdfe59df97e6313b4",
    x86_64: "2e589e73551d266d78b8acdab0aef82dceb8d735df30f6b851002c380dcade65",
  },
  "liblua.5.5.dylib": {
    arm64: "030917e3455e3f8f6eda1e4371c830d68aa90f0797b7f51579b3392a886a7ade",
    x86_64: "3ce368443e5132c81baddb9aced0a419623fca2c27b1337603524d7450efabc7",
  },
  "liblz4.1.dylib": {
    arm64: "3961d11e0cc9713dd3a8220606867365208b5774795390b41c19ad76c72438ef",
    x86_64: "7b991ffe9093f1127b8d88d54479a430f332c80f9c05d06262f03e03459124a7",
  },
  "liblzma.5.dylib": {
    arm64: "6280cd461af68c4e985df3e1e6f7b82f1cfe4ed4ee699622c0c255227ab225ab",
    x86_64: "34635718fa3731180c8750826a2ebaf146e5ee1954ed4cc25f88d93fb979a6b2",
  },
  "libonig.5.dylib": {
    arm64: "3cbd2fbb3c2da1feaf109c90075c501c6e1cdc2a9f2ba08327de72c8f0d5ab6b",
    x86_64: "22d13846bb20f0de5a03c40c196d0d450bd2f67d25598bd61a6b9ef13e47a990",
  },
  "libreadline.8.dylib": {
    arm64: "5a392dedc24d9d51181eda5721de667badcb49fd6259453f9d1fbd0b65181101",
    x86_64: "0a6e3181b812dd80cfeda0a50c5deb532b17ff55dfa7a0695b4d5b1bcede46e2",
  },
  "libssh2.1.dylib": {
    arm64: "38ab97280af44144fd1e1ba004007f4fd5f881fe0d6eb885aceccbf4720f8bcd",
    x86_64: "2e76f41387364dc08d39eb3019155fce62d22f7d007080e3175986d0c6e31035",
  },
  "libssl.3.dylib": {
    arm64: "00fa09678ce4bd8d9894348e3465b9b124601a58e015cf6735e42a74f5a9c471",
    x86_64: "129b72b62fa1d9050462a2d9d574bd1a877c88afdfb615d431e75152813b6726",
  },
  "libzstd.1.dylib": {
    arm64: "d7c9607f4c048af8172f5491d8b90490b9e616ce37ebfa20d3cf48d579285905",
    x86_64: "edbf0c1ef88e3aa46079055c97100480172d075d0f1cb89ce2084a5ddcd16bf5",
  },
};
