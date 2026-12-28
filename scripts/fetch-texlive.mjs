#!/usr/bin/env node
// Downloads the LaTeX engines and the basic TeX Live files that the tablet apps
// ship, and builds the files for other languages than English from the archives
// of TeX Live 2023. All of it ends up in mobile-assets/ (not in git). Desktop
// builds use the TeX installation of the computer and never need them.
//
// Run: npm run fetch:texlive
//
// The files end up inside the signed app, so each download and each file that is
// made of them is compared with a digest: the engines and the results in
// fetch-texlive.lib.mjs, the archives in texlive-archives.json. To move to
// another release, change the tag there and every digest with it. After a change
// here, run it with --print-digests and copy the ones that it prints.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { constants, gunzipSync, gzipSync } from "node:zlib";

import { MAX_REDIRECTS, assertAllowedUrl } from "./fetch-tectonic.lib.mjs";
import {
  ARCHIVES,
  ARCHIVE_URLS,
  ASSET_DIR,
  COLLATIONS,
  DOWNLOADS,
  DOWNLOAD_DIR,
  FILES,
  RELEASE,
  RELEASE_URL,
  icuSubset,
  missingFiles,
  standInFonts,
  tarEntries,
  tarEntry,
  unpackedDigest,
  verifyDownload,
} from "./fetch-texlive.lib.mjs";
import { buildFormat } from "./texlive-format.mjs";
import {
  FONT_MAP,
  formatFiles,
  languageFiles,
  mergeFontMap,
  openArchive,
  refusedPatterns,
  underGnuLicence,
} from "./texlive-languages.mjs";

const ENGINES = ["pdflatex", "bibtexu", "makeindex", "biber"];
const AT_ONCE = 6;

function saveIn(dir, name, bytes) {
  const path = join(dir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
}
const save = (name, bytes) => saveIn(ASSET_DIR, name, bytes);

/** The pinned file from the folder of earlier downloads, or from `get`. */
async function pinned(name, pin, get) {
  try {
    return verifyDownload(name, readFileSync(join(DOWNLOAD_DIR, name)), pin);
  } catch {
    const bytes = verifyDownload(name, await get(), pin);
    saveIn(DOWNLOAD_DIR, name, bytes);
    return bytes;
  }
}

async function bodyOf(response, name) {
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${name}`);
  return Buffer.from(await response.arrayBuffer());
}

const download = (name) =>
  pinned(name, DOWNLOADS[name], async () => {
    const { bytes, size, url: direct } = DOWNLOADS[name];
    console.log(`Downloading ${name} (${(size / 1e6).toFixed(1)} MB)`);
    if (direct) return bodyOf(await fetch(direct, { redirect: "error" }), name);
    let url = assertAllowedUrl(`${RELEASE_URL}/${name}`);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetch(url, {
        redirect: "manual",
        headers: bytes ? { Range: `bytes=0-${bytes - 1}` } : {},
      });
      if (response.status < 300 || response.status >= 400) return bodyOf(response, name);
      url = assertAllowedUrl(new URL(response.headers.get("location"), url).href);
    }
    throw new Error(`Too many redirects for ${name}`);
  });

/** A TeX Live archive from the first server that has it. */
const downloadArchive = (name, pin) =>
  pinned(`${name}.tar.xz`, pin, async () => {
    let reason;
    for (const url of ARCHIVE_URLS) {
      try {
        const response = await fetch(`${url}/${name}.tar.xz`, { redirect: "error" });
        return verifyDownload(name, await bodyOf(response, name), pin);
      } catch (e) {
        reason = e;
      }
    }
    throw reason;
  });

/** The archives of a group, unpacked, by name. */
async function openArchives(group) {
  const pins = Object.entries(ARCHIVES[group]);
  const size = pins.reduce((sum, [, pin]) => sum + pin.size, 0);
  console.log(`TeX Live ${group}: ${pins.length} archives (${(size / 1e6).toFixed(1)} MB)`);
  const bytes = {};
  const waiting = [...pins];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        bytes[next[0]] = await downloadArchive(...next);
      }
    }),
  );
  return Object.fromEntries(pins.map(([name]) => [name, openArchive(bytes[name])]));
}

/** The files of a tar with a TeX tree, by their path in it. */
const treeOf = (tar) =>
  new Map([...tarEntries(tar)].map((e) => [e.name.replace(/^texmf\//, ""), e.body]));

/** The same the other way round, in an order that does not depend on anything. */
const tarOf = (tree) =>
  Buffer.concat([
    ...[...tree.keys()].sort().map((path) => tarEntry(`texmf/${path}`, tree.get(path))),
    Buffer.alloc(1024),
  ]);

/** The EC and TC fonts under their own names, and their lines for the font map. */
function standInFiles(core) {
  const map = core.get(FONT_MAP).toString("latin1");
  const mapLines = new Map(map.split("\n").map((line) => [line.split(" ", 1)[0], line]));
  const files = new Map();
  const added = [];
  for (const [name, source] of standInFonts()) {
    const metrics = core.get(`fonts/tfm/public/lm/${source}.tfm`);
    const line = mapLines.get(source);
    if (!metrics || !line) throw new Error(`The core bundle has no ${source} for ${name}`);
    files.set(`fonts/tfm/typeward/${name}.tfm`, metrics);
    added.push(name + line.slice(source.length));
  }
  return { files, mapLines: added };
}

async function main() {
  const printDigests = process.argv.includes("--print-digests");
  if (!printDigests && missingFiles().length === 0) {
    console.log(`LaTeX for tablets (${RELEASE}) is already in place and verified: ${ASSET_DIR}`);
    return;
  }
  rmSync(ASSET_DIR, { recursive: true, force: true });

  for (const engine of ENGINES) {
    const archive = gunzipSync(await download(`${engine}-emscripten.tar.gz`));
    for (const { name, body } of tarEntries(archive)) {
      if (name === `${engine}/emscripten/LICENSE.TL`) save("LICENSE.TL", body);
      else save(name, body);
    }
  }

  const icu = gunzipSync(await download("icudt78l.dat.gz"));
  save("bibtexu/icu-collation.dat", icuSubset(icu, COLLATIONS));

  const core = treeOf(gunzipSync(await download("texmf-core-pdflatex.tar.gz")));
  const formatInput = formatFiles(core, await openArchives("format"));
  console.log("Building the LaTeX format with the hyphenation patterns");
  const { format, read } = await buildFormat(
    join(ASSET_DIR, "pdflatex/emscripten/pdflatex.js"),
    formatInput,
  );
  const refused = refusedPatterns(formatInput, read);
  if (refused.length > 0) {
    throw new Error(`The licence of these patterns does not allow them here: ${refused.join(", ")}`);
  }
  core.set("web2c/pdftex/pdflatex.fmt", format);
  // For output in DVI, which the apps do not make.
  core.delete("web2c/pdftex/latex.fmt");
  save("texmf-core-pdflatex.tar.gz", gzipSync(tarOf(core), { level: 9 }));

  const languages = languageFiles(
    { ...(await openArchives("languages")), ...(await openArchives("packages")) },
    core,
  );
  const gnu = underGnuLicence(languages.files);
  if (gnu.length > 0) throw new Error(`These files are under a GNU licence: ${gnu.join(", ")}`);
  const standIns = standInFiles(core);
  const isForTools = (path) => /^(bibtex|makeindex)\//.test(path);
  const extra = new Map([
    ...standIns.files,
    [
      FONT_MAP,
      mergeFontMap(core.get(FONT_MAP), [...standIns.mapLines, ...languages.mapLines]),
    ],
    ["tex/latex/ieeetran/IEEEtran.cls", await download("IEEEtran.cls")],
    ...[...languages.files].filter(([path]) => !isForTools(path)),
  ]);
  save("texmf-extra.tar", tarOf(extra));

  // BibTeX and makeindex get a tree of their own. The core bundle would do, but
  // it takes seconds and tens of megabytes to unpack for each of them.
  const start = gunzipSync(await download("texmf.tar.gz"), {
    finishFlush: constants.Z_SYNC_FLUSH,
  });
  const tools = new Map([
    ["web2c/texmf.cnf", core.get("web2c/texmf.cnf")],
    ...[...treeOf(start)].filter(([path]) => path.startsWith("bibtex/bst/base/")),
    ["bibtex/bst/ieeetran/IEEEtran.bst", await download("IEEEtran.bst")],
    ...[...languages.files].filter(([path]) => isForTools(path)),
  ]);
  save("texmf-tools.tar", tarOf(tools));

  // Files that the backend never has to look up in the full set of packages.
  const shipped = new Set([...core.keys(), ...extra.keys(), ...tools.keys()]);
  save("core-files.txt", Buffer.from(`${[...shipped].sort().join("\n")}\n`));

  if (printDigests) {
    for (const name of Object.keys(FILES)) {
      const digest = unpackedDigest(name, readFileSync(join(ASSET_DIR, name)));
      console.log(`  "${name}":\n    "${digest}",`);
    }
    return;
  }
  const wrong = missingFiles();
  if (wrong.length > 0) {
    throw new Error(`These files are not the pinned ones: ${wrong.join(", ")}`);
  }
  console.log(`LaTeX for tablets (${RELEASE}) is in place: ${ASSET_DIR}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
