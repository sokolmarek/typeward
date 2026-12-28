// The pinned LaTeX assets of the tablet apps, and the checks on them. No
// shebang and no side effects, so the tests and vite.config.ts can import it.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import archives from "./texlive-archives.json" with { type: "json" };

export const RELEASE = "v0.2.3-alpha";
export const RELEASE_URL = `https://github.com/sokolmarek/texlive-wasm/releases/download/${RELEASE}`;

/** Outside `public/`, because everything in there ships with the desktop apps. */
const MOBILE_ASSETS = join(dirname(fileURLToPath(import.meta.url)), "..", "mobile-assets");
export const ASSET_DIR = join(MOBILE_ASSETS, "texlive-wasm");
/** Keeps what was downloaded, so that a change here does not load it again. */
export const DOWNLOAD_DIR = join(MOBILE_ASSETS, "downloads");

/**
 * The last state of TeX Live 2023, which the engines and their files are from.
 * It does not change any more. Every archive is pinned in texlive-archives.json:
 * those the format is built from, those with files for a language, and packages.
 */
const TEX_LIVE = "historic/systems/texlive/2023/tlnet-final/archive";
export const ARCHIVE_URLS = [
  `https://ftp.math.utah.edu/pub/tex/${TEX_LIVE}`,
  `https://ftp.tu-chemnitz.de/pub/tug/${TEX_LIVE}`,
];
export const ARCHIVES = archives;

/**
 * What is downloaded. `bytes` asks for the start of a file only: the core
 * bundle has no bibliography styles, and the archive with every package keeps
 * the standard ones right at its start.
 */
export const DOWNLOADS = {
  "pdflatex-emscripten.tar.gz": {
    size: 533273,
    sha256: "3bd23081c00dfa4770b71887947cfad16dc57cec4758b69ed30bd3cc5bab06dd",
  },
  "bibtexu-emscripten.tar.gz": {
    size: 356696,
    sha256: "688843f415ec937990f8318ee5a543488f07173331be98d279d13b325cbd1859",
  },
  "makeindex-emscripten.tar.gz": {
    size: 93690,
    sha256: "1b8838428b4ea7aeb82601970c6f12b100eceb3d96dd2dee3a9f180b465e860c",
  },
  "biber-emscripten.tar.gz": {
    size: 16744197,
    sha256: "021f7ddf596997938868ddf72bf7f12e0881b5889dfe849dbae11cc7d5c85f73",
  },
  "texmf-core-pdflatex.tar.gz": {
    size: 28351165,
    sha256: "b4f1236b97eee201ea1a60df4fb6213d188c6bfa8783465ccc84403b3cb54c64",
  },
  "icudt78l.dat.gz": {
    size: 9684582,
    sha256: "f63534648f480b082d9c4a1d50e1cc05377178f94e685a0c6c0efd8c2f7c7ef1",
  },
  // The archive with every package lacks this class, and the app has a template
  // for it.
  "IEEEtran.cls": {
    url: "https://tug.ctan.org/macros/latex/contrib/IEEEtran/IEEEtran.cls",
    size: 281957,
    sha256: "da751920a317ed318b7b5cd7fa585a6cc7d28502d457856382e9be24b10a3bd7",
  },
  "IEEEtran.bst": {
    url: "https://tug.ctan.org/macros/latex/contrib/IEEEtran/bibtex/IEEEtran.bst",
    size: 57748,
    sha256: "314f0ece704568faf827011bac498650691b2b5ee06320720830e782416d5a5f",
  },
  "texmf.tar.gz": {
    bytes: 192 * 1024,
    size: 192 * 1024,
    sha256: "4daaeb454aaff0a90055263a91f2ce24c5b64a6b7e1d3571b6667ba7d305f7bc",
  },
};

/** What the app serves, with the digest of each file (see `unpackedDigest`). */
export const FILES = {
  "LICENSE.TL":
    "42da738c9dabfda74d3e8fa767cbea0170673f6e821985b994cda9d47be5572a",
  "biber/emscripten/NOTICE":
    "3e6e1dd5ba0f4ebfc274bc674314d114e548707928b72bcb8f52ced7052be79b",
  "biber/emscripten/biber-vfs.tar.gz":
    "32a56738957b77c059042cbb05fb3c46195a43ce02766887152989d253a6a88b",
  "biber/emscripten/biber.js":
    "f108bb5a21f6886b80cedc29529fc12faf1f2df3c329dce39a5891cb360a5b75",
  "biber/emscripten/biber.wasm":
    "d45585f6a92ce82cfa8daa7e50cac995af95a2e3a13a8e60fc4f54aa4cbf2504",
  "bibtexu/emscripten/NOTICE":
    "d805d0c7c7e3a95e16db5d9a5ccf0c0181b36014c9ec533902729877caf77f5e",
  "bibtexu/emscripten/bibtexu.js":
    "35acfc41d4090f66dd5efaf85b5094f321a50e7b19a1590379546a706dff5b74",
  "bibtexu/emscripten/bibtexu.wasm":
    "db5503b156277e94a9ca8ad4aab48a9ac4246737c545d3ca2e6b71673476010d",
  "bibtexu/icu-collation.dat":
    "83768d6e687a603c480bb9e201e868fd0ffd77ca74ae6fb0cde62f656bd76d5a",
  "core-files.txt":
    "7c71969970ec93c96700770d5f30bdcc695209bc30df94f1aedba86fa478df90",
  "makeindex/emscripten/NOTICE":
    "268656ddbfbd2780999fb904b9cb6994194b19876498d343712156703ddcd1ce",
  "makeindex/emscripten/makeindex.js":
    "36381a291895081a3e0000e19cb94e90a77666163c73e7c1684cb85211072d0f",
  "makeindex/emscripten/makeindex.wasm":
    "72917dc0d3dbe8df3647dbd2f25ea863b92cc859a8899c5b090fe68e49c876d4",
  "pdflatex/emscripten/NOTICE":
    "0340382db8df9b8a2583004416635da8de25ec7273f63c50fd5862ab58043dc8",
  "pdflatex/emscripten/pdflatex.js":
    "bb93dbec4c0a1c5ecaaf49a6a75f27bd0238273f30362d27afe76d61e713aeec",
  "pdflatex/emscripten/pdflatex.wasm":
    "2c368a879cef411da7bee9f428a6a6314a7209fc4e23f7e4d62d311f5e118b50",
  "texmf-core-pdflatex.tar.gz":
    "1b3bae58054c7e609d0219cb2697f872ceaad5c28f03bd373076403245a63211",
  "texmf-extra.tar":
    "55613ce912934f552e18d303ea6b06140eb5818a03d4b97ce2ecec279089ea2d",
  "texmf-tools.tar":
    "0f4315c81aacd0b16c8fb83c53ace36dfb39e744268d628936283b42c35cd2f8",
};

/** The languages whose alphabet BibTeX can sort by. */
const COLLATION_LANGUAGES =
  "af az be bg bs ca cs cy da de el es et fi fil fr gl hr hu hy is it ka kk lt lv " +
  "mk nl no pl pt ro ru sk sl sq sr sv tr uk vi";
export const COLLATIONS = [
  "coll/res_index.res",
  "coll/root.res",
  "coll/ucadata.icu",
  ...COLLATION_LANGUAGES.split(" ").map((language) => `coll/${language}.res`),
];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Digest of a shipped file. For a .gz file it is the digest of its content,
 *  because one Node compresses the same bytes differently from the next. */
export const unpackedDigest = (name, bytes) =>
  sha256(name.endsWith(".gz") ? gunzipSync(bytes) : bytes);

export function verifyDownload(name, bytes, pin) {
  if (bytes.length !== pin.size || sha256(bytes) !== pin.sha256) {
    throw new Error(
      `${name} is not the file that is pinned in scripts/ ` +
        `(${bytes.length} bytes, SHA-256 ${sha256(bytes)}). Refusing to use it.`,
    );
  }
  return bytes;
}

/** Names of the files that are absent or are not the pinned ones. */
export function missingFiles(dir = ASSET_DIR) {
  return Object.entries(FILES)
    .filter(([name, digest]) => {
      try {
        return unpackedDigest(name, readFileSync(join(dir, name))) !== digest;
      } catch {
        return true;
      }
    })
    .map(([name]) => name);
}

// The fonts LaTeX asks for with \usepackage[T1]{fontenc}, and for the bullets of
// a plain list, are drawn by the cm-super package. No release has it, and
// without it such a document gives no PDF at all. Latin Modern is in the core
// bundle, has the same design, and stands in for them under their names.
const ROMAN = ["r", { 500: 5, 600: 6, 700: 7, 800: 8, 900: 9, 1000: 10, 1200: 12, 1728: 17 }];
const BOLD = ["bx", { 500: 5, 600: 6, 700: 7, 800: 8, 900: 9, 1000: 10, 1200: 12 }];
const SLANTED = ["ro", { 800: 8, 900: 9, 1000: 10, 1200: 12, 1728: 17 }];
const ITALIC = ["ri", { 700: 7, 800: 8, 900: 9, 1000: 10, 1200: 12 }];
const SANS = ["ss", { 800: 8, 900: 9, 1000: 10, 1200: 12, 1728: 17 }];
const SANS_SLANTED = ["sso", SANS[1]];
const TYPEWRITER = ["tt", { 800: 8, 900: 9, 1000: 10, 1200: 12 }];
const single = (name) => [name, { 1000: 10 }];

const STAND_INS = {
  rm: ROMAN,
  sl: SLANTED,
  ti: ITALIC,
  cc: single("csc"),
  bx: BOLD,
  rb: single("b"),
  bi: single("bxi"),
  bl: single("bxo"),
  xc: single("csc"),
  ui: single("u"),
  sc: single("csco"),
  oc: single("csco"),
  ss: SANS,
  si: SANS_SLANTED,
  sx: single("ssbx"),
  so: single("ssbo"),
  tt: TYPEWRITER,
  st: single("tto"),
  it: single("tti"),
  tc: single("tcsc"),
  vt: single("vtt"),
  vi: single("vtto"),
};
const SIZES = [500, 600, 700, 800, 900, 1000, 1095, 1200, 1440, 1728, 2074, 2488, 2986, 3583];

/** Every EC and TC font name with the Latin Modern font that stands in for it. */
export function standInFonts() {
  const fonts = [];
  for (const [prefix, encoding] of [
    ["ec", "ec-lm"],
    ["tc", "ts1-lm"],
  ]) {
    for (const [style, [name, designs]] of Object.entries(STAND_INS)) {
      const drawn = Object.keys(designs).map(Number);
      for (const size of SIZES) {
        const design = designs[drawn.filter((d) => d <= size).pop() ?? drawn[0]];
        fonts.push([`${prefix}${style}${String(size).padStart(4, "0")}`, `${encoding}${name}${design}`]);
      }
    }
  }
  return [...fonts, ["ecssdc10", "ec-lmssdc10"]];
}

/**
 * Keeps the named items of an ICU data file. BibTeX stops without a word when
 * it cannot sort, and to sort it needs these tables, one twentieth of the file.
 */
export function icuSubset(data, names) {
  const base = data.readUInt16LE(0);
  const count = data.readUInt32LE(base);
  const items = Array.from({ length: count }, (_, i) => {
    const nameAt = base + data.readUInt32LE(base + 4 + i * 8);
    return {
      name: data.toString("latin1", nameAt, data.indexOf(0, nameAt) + 1),
      start: base + data.readUInt32LE(base + 8 + i * 8),
    };
  });
  const kept = items
    .map((item, i) => ({ ...item, body: data.subarray(item.start, items[i + 1]?.start) }))
    .filter((item) => names.includes(item.name.slice(item.name.indexOf("/") + 1, -1)));
  if (kept.length !== names.length) throw new Error("The ICU data does not have every table");

  const aligned = (length) => Math.ceil(length / 16) * 16;
  let nameAt = 4 + kept.length * 8;
  let bodyAt = aligned(nameAt + kept.reduce((sum, item) => sum + item.name.length, 0));
  const contents = Buffer.alloc(bodyAt);
  contents.writeUInt32LE(kept.length, 0);
  const bodies = kept.map(({ name, body }, i) => {
    contents.writeUInt32LE(nameAt, 4 + i * 8);
    contents.writeUInt32LE(bodyAt, 8 + i * 8);
    contents.write(name, nameAt, "latin1");
    nameAt += name.length;
    bodyAt += aligned(body.length);
    return Buffer.concat([body, Buffer.alloc(aligned(body.length) - body.length)]);
  });
  return Buffer.concat([data.subarray(0, base), contents, ...bodies]);
}

/** One tar entry with a fixed date and owner, so the archive has one digest. */
export function tarEntry(name, body) {
  if (name.length > 100) throw new Error(`The path is too long for a tar header: ${name}`);
  const header = Buffer.alloc(512);
  const octal = (value, length) => value.toString(8).padStart(length - 1, "0") + "\0";
  header.write(name, 0, 100, "latin1");
  header.write(octal(0o644, 8), 100);
  header.write(octal(0, 8), 108);
  header.write(octal(0, 8), 116);
  header.write(octal(body.length, 12), 124);
  header.write(octal(0, 12), 136);
  header.write("        0", 148);
  header.write("ustar\x0000", 257, "latin1");
  header.write(octal(header.reduce((sum, byte) => sum + byte, 0), 7) + " ", 148);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

/** The entries of an unpacked tar as `{ name, blocks, body }`, where `blocks`
 *  is the entry with its header, ready to be copied into another archive. An
 *  entry that the end of the data cuts off is left out. */
export function* tarEntries(tar) {
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const field = (from, length) =>
      tar.toString("latin1", at + from, at + from + length).replace(/\0.*$/s, "");
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const size = parseInt(field(124, 12), 8);
    const end = at + 512 + Math.ceil(size / 512) * 512;
    if (end > tar.length) return;
    yield { name, blocks: tar.subarray(at, end), body: tar.subarray(at + 512, at + 512 + size) };
    at = end;
  }
}
