// What LaTeX needs for other languages than English, collected from the frozen
// archives of TeX Live 2023: hyphenation patterns, babel files, Cyrillic, Greek
// and Vietnamese fonts, bibliography styles, and a few packages that theses use.
//
// No side effects, so the tests can import it. fetch-texlive.mjs downloads the
// archives and writes the result.

import { spawnSync } from "node:child_process";

import { tarEntries } from "./fetch-texlive.lib.mjs";
import { makeTfm, readAfm, readEncoding } from "./texlive-tfm.mjs";

export const FONT_MAP = "fonts/map/pdftex/updmap/pdftex.map";

/** Date of the font tables below, as LaTeX prints it into its log. */
const MADE = "2026/12/28";

/** What xz made smaller. Node cannot, and which program can depends on the
 *  computer: Linux has xz, and the tar of macOS and Windows reads such files. */
function unxz(bytes) {
  for (const [program, ...args] of [
    ["xz", "-dc"],
    ["tar", "-cf", "-", "@-"],
  ]) {
    const { status, stdout } = spawnSync(program, args, { input: bytes, maxBuffer: 2 ** 30 });
    if (status === 0) return stdout;
  }
  throw new Error("Unpacking the TeX Live archives needs xz. Please install it (xz-utils).");
}

/** The files of a TeX Live archive by their path in a TeX tree. */
export function openArchive(bytes) {
  const files = new Map();
  for (const { name, body } of tarEntries(unxz(bytes))) {
    if (!name.endsWith("/")) files.set(name.replace(/^texmf-dist\//, ""), body);
  }
  return files;
}

/** What installing an archive has to do besides unpacking it. */
function actions(files, verb) {
  const [, about] = [...files].find(([path]) => path.startsWith("tlpkg/tlpobj/")) ?? [];
  if (!about) throw new Error("An archive has no description of itself");
  return [...about.toString("utf8").matchAll(/^execute (\S+)\s+(.+)$/gm)]
    .filter(([, name]) => name.startsWith(verb))
    .map(([, , rest]) => rest);
}

/**
 * Languages without patterns here, so TeX does not break their words. TeX Live
 * 2023 has none for albanian, azerbaijani, breton, japanese, lsorbian, malay and
 * northernsami. Those of ibycus, mongolianlmc and romanian state no licence. The
 * others are under a copyleft licence, or their archive has such patterns.
 *
 * They need the empty patterns of TeX Live, because for a language that is not in
 * the format babel takes the American ones, which break its words wrongly.
 */
export const WITHOUT_PATTERNS = [
  "albanian",
  "armenian",
  "azerbaijani",
  "breton",
  "hungarian",
  "ibycus",
  "indonesian",
  "japanese",
  "latvian",
  "lsorbian",
  "macedonian",
  "malay",
  "mongolianlmc",
  "northernsami",
  "romanian",
  "serbianc",
];
/** Languages that break their words like another one, which TeX Live leaves out. */
const ALIKE = { serbian: ["bosnian"] };
const EMPTY_PATTERNS = "zerohyph.tex";

/** The list of languages that goes into the format, in the form of babel. */
export function languageDat(archives) {
  let dat = archives["hyphen-base"].get("tex/generic/config/language.us").toString("latin1");
  dat = `${dat.trimEnd()}\n`;
  for (const name of Object.keys(archives).sort()) {
    for (const action of actions(archives[name], "AddHyphen")) {
      const { name: language, file, synonyms = "", databases = "dat" } = Object.fromEntries(
        [...action.matchAll(/(\w+)=(\S*)/g)].map((m) => [m[1], m[2]]),
      );
      if (!databases.split(",").includes("dat") || WITHOUT_PATTERNS.includes(language)) continue;
      dat += `${language} ${file}\n`;
      const others = [...synonyms.split(",").filter(Boolean), ...(ALIKE[language] ?? [])];
      for (const synonym of others) dat += `=${synonym}\n`;
    }
  }
  return dat + WITHOUT_PATTERNS.map((language) => `${language} ${EMPTY_PATTERNS}\n`).join("");
}

const PERMISSIVE = /^(BSD|LPPL|MIT)\b/;
/** Under the GNU GPL. The maintainer decided to ship these two, and no others. */
const GPL_PATTERNS = ["hyph-cs.tex", "hyph-sk.tex"];
/** Pattern files without a header that lists licences. Their own words, or those
 *  of the package they are part of, let anybody pass them on. */
const TERMS_IN_WORDS = [
  "cyryoal.tex",
  "dehyphn-x-2023-03-06.tex",
  "dehyphn.tex",
  "dehypht-x-2023-03-06.tex",
  "dehypht.tex",
  "dumyhyph.tex",
  "hyph-bg.tex",
  "hyph-en-us.tex",
  "hyph-eu.tex",
  "hyph-fi.tex",
  "hyph-no.tex",
  "hyphen.tex",
  "hypht2.tex",
  "ruhyphal.tex",
  "ruhyphen.tex",
  "ukrhyph.tex",
  "ukrhypmp.tex",
  "zerohyph.tex",
];

/**
 * The pattern files among `read` that must not be in the format, because no
 * licence that they offer is a permissive one. `files` is all that TeX had: a file
 * for engines with 8 bits often leaves the licence to the one it stands for.
 */
export function refusedPatterns(files, read) {
  const allowed = new Set([...GPL_PATTERNS, ...TERMS_IN_WORDS]);
  const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
  for (const [path, body] of files) {
    if (!/\/hyph-[^/]+\.tex$|\.pat$/.test(path)) continue;
    const text = body.toString("latin1");
    const block = /^% licen[cs]e:.*\n((?:%(?: {2,}.*| *)\n)*)/m.exec(text)?.[1] ?? "";
    if (![...block.matchAll(/name: *(.+)/g)].some(([, name]) => PERMISSIVE.test(name))) continue;
    allowed.add(nameOf(path));
    for (const [, older] of text.matchAll(/^% +legacy_patterns: (\S+)/gm)) allowed.add(older);
  }
  return read
    .filter((path) => /\\patterns\s*\{/.test(files.get(path)?.toString("latin1") ?? ""))
    .filter((path) => {
      const source = /auto-generated from (\S+\.tex)/.exec(files.get(path).toString("latin1"));
      return !allowed.has(source?.[1] ?? nameOf(path));
    });
}

/** The TeX files that a format is made from. `core` has LaTeX itself. */
export function formatFiles(core, archives) {
  // Of these only what the core bundle lacks, because its files belong together.
  const parts = {
    "tex-ini-files": /(pdflatex\.ini|pdftexconfig\.tex)$/,
    kpathsea: /cp227\.tcx$/,
    pdftex: /glyphtounicode\.tex$/,
    "unicode-data": /\.txt$/,
    "latex-fonts": /\.tfm$/,
    "knuth-lib": /null\.tex$/,
  };
  const files = new Map();
  for (const [name, wanted] of Object.entries(parts)) {
    for (const [path, body] of archives[name]) if (wanted.test(path)) files.set(path, body);
  }
  for (const [path, body] of core) files.set(path, body);
  for (const [name, archive] of Object.entries(archives)) {
    if (!(name in parts)) for (const [path, body] of archive) files.set(path, body);
  }
  return files.set("tex/generic/config/language.dat", Buffer.from(languageDat(archives), "latin1"));
}

/** Font tables of these packages point at hundreds of files, so ours replace them. */
const isFontTable = (path) => path.endsWith(".fd");
const CYRILLIC_ENCODING =
  /(t2.enc|x2enc|ot2enc|lcyenc|lcydefs|lcy|cp1251|koi8-[ru]+|iso88595|cp866|maccyr|macukr|mik)\.(def|sty)$/;

/** The parts of a package that are taken, where that is not all of it. */
const ONLY = {
  // French quotes and abbreviations need this file of it.
  carlisle: (path) => path.endsWith("/scalefnt.sty"),
  cyrillic: (path) => !isFontTable(path) && CYRILLIC_ENCODING.test(path),
  // The file for varioref is under the GNU LGPL. No document needs it.
  vntex: (path) =>
    path.startsWith("tex/latex/") && !isFontTable(path) && !path.endsWith("/varioref-vi.sty"),
  "cm-unicode": () => false,
  cbfonts: () => false,
  "cbfonts-fd": () => false,
};

/** Whether pdfLaTeX and its tools can use a file at all. */
const isUseful = (path) =>
  /^(tex|bibtex|makeindex|fonts\/(tfm|vf|type1|enc|map))\//.test(path) &&
  !/^tex\/(luatex|xetex|lualatex|xelatex)\//.test(path);

// One size of CM Unicode for every style: series, shape, and the font file.
const CYRILLIC_STYLES = {
  cmr: [
    ["m", "n", "cmunrm"],
    ["m", "sl", "cmunsl"],
    ["m", "it", "cmunti"],
    ["m", "sc", "cmunrm"],
    ["bx", "n", "cmunbx"],
    ["bx", "sl", "cmunbl"],
    ["bx", "it", "cmunbi"],
    ["bx", "sc", "cmunbx"],
  ],
  cmss: [
    ["m", "n", "cmunss"],
    ["m", "sl", "cmunsi"],
    ["m", "it", "cmunsi"],
    ["bx", "n", "cmunsx"],
    ["bx", "sl", "cmunso"],
    ["bx", "it", "cmunso"],
  ],
  cmtt: [
    ["m", "n", "cmuntt"],
    ["m", "sl", "cmunst"],
    ["m", "it", "cmunit"],
    ["bx", "n", "cmuntb"],
    ["bx", "it", "cmuntx"],
  ],
};
/** The encodings, with the dvips encoding files for text and small capitals. */
const CM_UNICODE_ENCODINGS = { T2A: { text: "la", smallCaps: "lasc" }, T5: { text: "vn" } };
const LATIN_MODERN = { cmr: "lmr", cmss: "lmss", cmtt: "lmtt" };
const SHAPES = ["n", "sl", "it", "sc"];

/** A font definition file. `fonts` are `[series, shape, font]`. */
function fontTable(encoding, family, about, fonts, setting = "") {
  const lines = [
    `\\ProvidesFile{${encoding.toLowerCase()}${family}.fd}[${MADE} ${about}]`,
    `\\DeclareFontFamily{${encoding}}{${family}}{${setting}}`,
    ...fonts.map(
      ([series, shape, font]) =>
        `\\DeclareFontShape{${encoding}}{${family}}{${series}}{${shape}}{<->${font}}{}`,
    ),
  ];
  return Buffer.from(`${lines.join("\n")}\n`);
}

/** The table for Latin Modern in an encoding whose letters it does not have. Without
 *  one LaTeX forgets bold and italic, too. */
const nextToLatinModern = (encoding, family) =>
  fontTable(
    encoding,
    LATIN_MODERN[family],
    `${encoding} next to Latin Modern`,
    ["m", "b", "bx"].flatMap((series) =>
      SHAPES.map((shape) => [series, shape, `ssub*${family}/${series}/${shape}`]),
    ),
  );

/** Words in a typewriter font are not broken. */
const settingOf = (family) => (family === "cmtt" ? "\\hyphenchar\\font=-1" : "");

/** Cyrillic and Vietnamese: CM Unicode, with metrics made from its AFM files. */
function cmUnicode(archive, files, mapLines) {
  const read = (folder, name) => archive.get(`fonts/${folder}/cm-unicode/${name}`);
  const afm = (font) => read("afm/public", `${font}.afm`).toString("latin1");
  for (const [encoding, codes] of Object.entries(CM_UNICODE_ENCODINGS)) {
    const lower = encoding.toLowerCase();
    for (const [family, styles] of Object.entries(CYRILLIC_STYLES)) {
      const fonts = styles.map(([series, shape, file]) => {
        if (shape === "sc" && !codes.smallCaps) {
          return [series, shape, `ssub*${family}/${series}/n`];
        }
        const code = shape === "sc" ? codes.smallCaps : codes.text;
        const font = `${file}-${lower}${shape === "sc" ? "sc" : ""}`;
        const metrics = `fonts/tfm/typeward/${font}.tfm`;
        if (!files.has(metrics)) {
          const table = read("enc/dvips", `cmu-${code}.enc`);
          const options = { scheme: `TeX ${encoding}`, mono: family === "cmtt" };
          files.set(
            metrics,
            makeTfm(readAfm(afm(file)), readEncoding(table.toString("latin1")), options),
          );
          files.set(`fonts/type1/public/cm-unicode/${file}.pfb`, read("type1/public", `${file}.pfb`));
          files.set(`fonts/enc/dvips/cm-unicode/cmu-${code}.enc`, table);
          const postscript = /FontName (\S+)/.exec(afm(file))[1];
          const vector = /\/(\S+) \[/.exec(table.toString("latin1"))[1];
          mapLines.push(
            `${font} ${postscript} "${vector} ReEncodeFont" <cmu-${code}.enc <${file}.pfb`,
          );
        }
        return [series, shape, font];
      });
      // What the family lacks comes from its nearest relative.
      const nearest = {
        sc: family === "cmr" ? null : codes.smallCaps ? "cmr/*/sc" : "cmr/*/n",
        sl: family === "cmtt" ? "cmtt/*/it" : `${family}/*/sl`,
        it: `${family}/*/${family === "cmtt" ? "it" : "sl"}`,
      };
      for (const series of ["m", "bx"]) {
        for (const shape of ["sc", "sl", "it"]) {
          if (styles.some(([s, h]) => s === series && h === shape)) continue;
          fonts.push([series, shape, `ssub*${nearest[shape].replace("*", series)}`]);
        }
      }
      for (const shape of SHAPES) fonts.push(["b", shape, `ssub*${family}/bx/${shape}`]);
      files.set(
        `tex/latex/typeward-fonts/${lower}${family}.fd`,
        fontTable(encoding, family, `CM Unicode for ${encoding}`, fonts, settingOf(family)),
      );
      files.set(
        `tex/latex/typeward-fonts/${lower}${LATIN_MODERN[family]}.fd`,
        nextToLatinModern(encoding, family),
      );
    }
  }
}

/** Greek: the usual CB fonts, at 10 pt only. All sizes would be 66 MB. */
function cbGreek(tables, archive, files, mapLines) {
  const map = fontLines(archive.get("fonts/map/dvips/cbfonts/cbgreek-full.map"));
  for (const [path, body] of tables) {
    const text = body.toString("latin1");
    const family = /\\DeclareFontFamily\{LGR\}\{(\w+)\}/.exec(text)?.[1];
    // The other tables ask for the sizes that are left out.
    if (!isUseful(path) || !isFontTable(path) || !(family in LATIN_MODERN)) continue;
    files.set(
      path.replace(`lgr${family}.fd`, `lgr${LATIN_MODERN[family]}.fd`),
      nextToLatinModern("LGR", family),
    );
    const fonts = [];
    for (const [, series, shape, start] of text.matchAll(
      /^\\EC@family\{LGR\}\{\w+\}\{(\w+)\}\{(\w+)\}\s*\{(\w+)\}/gm,
    )) {
      const font = `${start}1000`;
      const file = /<(\S+\.pfb)/.exec(map.get(font) ?? "")?.[1];
      if (!SHAPES.includes(shape) || !file) continue;
      const metrics = `fonts/tfm/public/cbfonts/${font}.tfm`;
      files.set(metrics, archive.get(metrics));
      const outlines = `fonts/type1/public/cbfonts/${file}`;
      files.set(outlines, archive.get(outlines));
      mapLines.push(map.get(font));
      fonts.push([series, shape, font]);
    }
    for (const [, series, shape, font] of text
      .replace(/%\s*\n/g, "")
      .matchAll(
        /^\\DeclareFontShape\{LGR\}\{\w+\}\{(\w+)\}\{(\w+)\}\s*\{<->\s*(ssub\s*\*\s*\S+?)\}\{\}/gm,
      )) {
      fonts.push([series, shape, font]);
    }
    files.set(path, fontTable("LGR", family, "CB Greek at one size, changed for Typeward", fonts, settingOf(family)));
  }
}

/** The lines of a font map by the font they are for. */
function fontLines(map) {
  const lines = map.toString("latin1").split(/\r?\n/).map((line) => line.trim());
  return new Map(
    lines.filter((line) => /^[^%*#;\s]/.test(line)).map((line) => [line.split(/\s/, 1)[0], line]),
  );
}

/** pdfTeX reads one font map, and warns about a second line for a font. */
export function mergeFontMap(map, more) {
  const known = fontLines(map);
  const added = more.filter((line) => {
    const font = line.split(/\s/, 1)[0];
    return !known.has(font) && known.set(font, line);
  });
  return Buffer.from(`${[map.toString("latin1").trimEnd(), ...added].join("\n")}\n`, "latin1");
}

/**
 * The files of the languages and the packages, and the font map lines that they
 * need. `core` is what the apps have already.
 */
/** Offers the LPPL as well. */
const GNU_AMONG_OTHERS = ["magyar.ldf"];

/** The files that name a GNU licence, and so must not be in the app. */
export const underGnuLicence = (files) =>
  [...files.keys()].filter(
    (path) =>
      !GNU_AMONG_OTHERS.some((name) => path.endsWith(`/${name}`)) &&
      /\bGNU\s+((lesser|library|affero)\s+)?general\s+public\s+licen[sc]e|\b[LA]?GPL\b/i.test(
        // Fonts and other binary files can contain any three letters.
        /^(tex|bibtex|makeindex)\//.test(path) ? files.get(path).toString("latin1").replace(/%+/g, "") : "",
      ),
  );

export function languageFiles(archives, core) {
  const files = new Map();
  const mapLines = [];
  for (const [name, archive] of Object.entries(archives)) {
    const wanted = ONLY[name] ?? (() => true);
    for (const [path, body] of archive) {
      if (isUseful(path) && wanted(path)) files.set(path, body);
    }
    for (const map of actions(archive, "addM")) {
      const [path, body] = [...archive].find(([p]) => p.endsWith(`/${map.trim()}`)) ?? [];
      if (files.has(path)) mapLines.push(...fontLines(body).values());
    }
  }
  cmUnicode(archives["cm-unicode"], files, mapLines);
  cbGreek(archives["cbfonts-fd"], archives.cbfonts, files, mapLines);
  for (const [path, body] of files) if (core.get(path)?.equals(body)) files.delete(path);
  return { files, mapLines };
}
