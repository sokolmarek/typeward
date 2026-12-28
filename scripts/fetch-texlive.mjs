#!/usr/bin/env node
// Downloads the LaTeX engines and the basic TeX Live files that the tablet apps
// ship, into mobile-assets/texlive-wasm/ (not in git). Desktop builds use the
// TeX installation of the computer and never need them.
//
// Run: npm run fetch:texlive
//
// The files end up inside the signed app, so each download and each file that
// comes out of one is compared with a digest in fetch-texlive.lib.mjs. To move to
// another release, change the tag there and every digest with it.

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { constants, gunzipSync } from "node:zlib";

import { MAX_REDIRECTS, assertAllowedUrl } from "./fetch-tectonic.lib.mjs";
import {
  ASSET_DIR,
  DOWNLOADS,
  RELEASE,
  RELEASE_URL,
  icuSubset,
  missingFiles,
  standInFonts,
  tarEntries,
  tarEntry,
  verifyDownload,
} from "./fetch-texlive.lib.mjs";

const ENGINES = ["pdflatex", "bibtexu", "makeindex", "biber"];

async function download(name) {
  const { bytes, size, url: direct } = DOWNLOADS[name];
  console.log(`Downloading ${name} (${(size / 1e6).toFixed(1)} MB)`);
  if (direct) {
    const response = await fetch(direct, { redirect: "error" });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${name}`);
    return verifyDownload(name, Buffer.from(await response.arrayBuffer()));
  }
  let url = assertAllowedUrl(`${RELEASE_URL}/${name}`);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(url, {
      redirect: "manual",
      headers: bytes ? { Range: `bytes=0-${bytes - 1}` } : {},
    });
    if (response.status >= 300 && response.status < 400) {
      url = assertAllowedUrl(new URL(response.headers.get("location"), url).href);
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${name}`);
    return verifyDownload(name, Buffer.from(await response.arrayBuffer()));
  }
  throw new Error(`Too many redirects for ${name}`);
}

function save(name, bytes) {
  const path = join(ASSET_DIR, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
}

/** The EC and TC fonts under their own names, and the font map that knows them. */
function standInEntries(coreEntries) {
  const MAP = "texmf/fonts/map/pdftex/updmap/pdftex.map";
  const core = new Map(coreEntries.map((e) => [e.name, e.body]));
  const map = core.get(MAP).toString("latin1");
  const mapLines = new Map(map.split("\n").map((line) => [line.split(" ", 1)[0], line]));
  const added = [];
  const entries = [];
  for (const [name, source] of standInFonts()) {
    const metrics = core.get(`texmf/fonts/tfm/public/lm/${source}.tfm`);
    const line = mapLines.get(source);
    if (!metrics || !line) throw new Error(`The core bundle has no ${source} for ${name}`);
    entries.push(tarEntry(`texmf/fonts/tfm/typeward/${name}.tfm`, metrics));
    added.push(name + line.slice(source.length));
  }
  entries.unshift(tarEntry(MAP, Buffer.from(`${map.trimEnd()}\n${added.join("\n")}\n`, "latin1")));
  return entries;
}

async function main() {
  if (missingFiles().length === 0) {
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

  save(
    "bibtexu/icu-collation.dat",
    icuSubset(gunzipSync(await download("icudt78l.dat.gz")), ["coll/root.res", "coll/ucadata.icu"]),
  );

  const core = await download("texmf-core-pdflatex.tar.gz");
  save("texmf-core-pdflatex.tar.gz", core);
  const coreEntries = [...tarEntries(gunzipSync(core))];
  save(
    "core-files.txt",
    Buffer.from(coreEntries.map((e) => e.name.replace(/^texmf\//, "")).sort().join("\n") + "\n"),
  );

  // BibTeX and makeindex get a tree of their own. The core bundle would do, but
  // it takes seconds and tens of megabytes to unpack for each of them.
  const start = gunzipSync(await download("texmf.tar.gz"), {
    finishFlush: constants.Z_SYNC_FLUSH,
  });
  const tools = [
    ...coreEntries.filter((e) => e.name === "texmf/web2c/texmf.cnf"),
    ...[...tarEntries(start)].filter((e) => e.name.startsWith("texmf/bibtex/bst/base/")),
  ].map((e) => e.blocks);
  tools.push(tarEntry("texmf/bibtex/bst/ieeetran/IEEEtran.bst", await download("IEEEtran.bst")));
  save("texmf-tools.tar", Buffer.concat([...tools, Buffer.alloc(1024)]));

  const extra = standInEntries(coreEntries);
  extra.push(tarEntry("texmf/tex/latex/ieeetran/IEEEtran.cls", await download("IEEEtran.cls")));
  save("texmf-extra.tar", Buffer.concat([...extra, Buffer.alloc(1024)]));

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
