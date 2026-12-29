import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ARCHIVES } from "./fetch-texlive.lib.mjs";
import { filesRead, formatErrors } from "./texlive-format.mjs";
import {
  FONT_MAP,
  WITHOUT_PATTERNS,
  formatFiles,
  languageDat,
  languageFiles,
  mergeFontMap,
  refusedPatterns,
  underGnuLicence,
} from "./texlive-languages.mjs";
import { cluster, makeTfm, readAfm, readEncoding } from "./texlive-tfm.mjs";

const archive = (name, files = {}, ...actions) =>
  new Map(
    Object.entries({
      [`tlpkg/tlpobj/${name}.tlpobj`]: ["name x", ...actions.map((a) => `execute ${a}`)].join("\n"),
      ...files,
    }).map(([path, body]) => [path, Buffer.from(body)]),
  );

const base = archive("hyphen-base", { "tex/generic/config/language.us": "english hyphen.tex\n=usenglish\n" });

describe("the list of languages in the format", () => {
  it("has every language of the archives, with its other names", () => {
    const dat = languageDat({
      "hyphen-uk": archive("uk", {}, "AddHyphen \tname=ukenglish synonyms=british,UKenglish \tfile=loadhyph-en-gb.tex"),
      "hyphen-cs": archive("cs", {}, "AddHyphen \tname=czech \tlefthyphenmin=2 \tfile=loadhyph-cs.tex"),
      "hyphen-base": base,
    });
    expect(dat.slice(0, dat.indexOf(WITHOUT_PATTERNS[0]))).toBe(
      "english hyphen.tex\n=usenglish\nczech loadhyph-cs.tex\nukenglish loadhyph-en-gb.tex\n=british\n=UKenglish\n",
    );
  });

  it("gives empty patterns to the languages whose own are left out", () => {
    const own = WITHOUT_PATTERNS.map((name) => `AddHyphen name=${name} file=own.tex`);
    const lines = languageDat({ "hyphen-base": base, some: archive("some", {}, ...own) }).split("\n");
    for (const name of ["hungarian", "romanian"]) expect(WITHOUT_PATTERNS).toContain(name);
    for (const name of WITHOUT_PATTERNS) {
      // Without a line of its own babel would break its words by American rules.
      expect(lines.filter((line) => line.startsWith(`${name} `))).toEqual([`${name} zerohyph.tex`]);
    }
  });

  it("knows every language that a new LaTeX project can be in", () => {
    const table = readFileSync("src-tauri/src/integrations/spell/document.rs", "utf8");
    const offered = [...table.matchAll(/^    \("[\w-]+", (?:latin|cyrillic|latex)\((?:"\w+", )?"([a-z]+)/gm)];
    expect(offered.length).toBeGreaterThan(35);
    const own = Object.keys(ARCHIVES.format).join(" ");
    // Of these the archive has another name than babel.
    const named = { ngerman: "german", brazilian: "portuguese", magyar: "hungarian", slovene: "slovenian" };
    Object.assign(named, { norsk: "norwegian", nynorsk: "norwegian", vietnamese: "base" });
    const dat = languageDat({
      "hyphen-base": base,
      "hyphen-serbian": archive("sr", {}, "AddHyphen name=serbian file=loadhyph-sh-latn.tex"),
    });
    expect(dat).toContain("serbian loadhyph-sh-latn.tex\n=bosnian\n");
    const missing = offered.map((m) => named[m[1]] ?? m[1]).filter(
      (name) => !WITHOUT_PATTERNS.includes(name) && !own.includes(`hyphen-${name}`) && !dat.includes(`=${name}\n`),
    );
    expect(missing).toEqual([]);
  });

  it("does not download patterns under a copyleft licence, but for Czech and Slovak", () => {
    const left = ["armenian", "hungarian", "indonesian", "latvian", "macedonian", "romanian"];
    for (const name of left) expect(ARCHIVES.format).not.toHaveProperty([`hyphen-${name}`]);
    for (const name of ["czech", "slovak"]) expect(ARCHIVES.format).toHaveProperty([`hyphen-${name}`]);
  });

  it("leaves out patterns for other engines", () => {
    const dat = languageDat({
      "hyphen-base": base,
      "hyphen-mn": archive(
        "mn",
        {},
        "AddHyphen name=mongolian file=loadhyph-mn-cyrl.tex",
        "AddHyphen name=other file=other.tex databases=def,lua",
      ),
    });
    expect(dat).toContain("mongolian loadhyph-mn-cyrl.tex");
    expect(dat).not.toContain("other");
  });

  it("takes LaTeX from the core bundle, not from an archive of another date", () => {
    const parts = ["tex-ini-files", "kpathsea", "pdftex", "unicode-data", "latex-fonts", "knuth-lib"];
    const archives = Object.fromEntries(parts.map((name) => [name, archive(name)]));
    archives["unicode-data"].set("tex/generic/unicode-data/a.txt", Buffer.from("archive"));
    const core = new Map([["tex/generic/unicode-data/a.txt", Buffer.from("core")]]);
    const files = formatFiles(core, { ...archives, "hyphen-base": base });
    expect(files.get("tex/generic/unicode-data/a.txt").toString()).toBe("core");
    expect(files.get("tex/generic/config/language.dat").toString()).toContain("english hyphen.tex");
  });

  it("finds the errors that TeX goes on after", () => {
    const log = "This is pdfTeX\n! Undefined control sequence.\nl.5 \\foo\nok ! no error\n! I can't find file `x'.\n";
    expect(formatErrors(log)).toEqual([
      "! Undefined control sequence.\nl.5 \\foo",
      "! I can't find file `x'.\n",
    ]);
    expect(formatErrors("Beginning to dump on file pdflatex.fmt")).toEqual([]);
  });
});

describe("the licences of the patterns", () => {
  const header = (names, more = "") =>
    `% title: x\n% licence:\n${names.map((n) => `%     -\n%         name: ${n}\n`).join("")}` +
    `% hyphenmins:\n%     name: MIT\n${more}% ====\n\\patterns{\na1b\n}\n`;
  const refused = (contents, read = Object.keys(contents)) =>
    refusedPatterns(
      new Map(Object.entries(contents).map(([name, s]) => [`tex/generic/x/${name}`, Buffer.from(s)])),
      read.map((name) => `tex/generic/x/${name}`),
    ).map((path) => path.split("/").at(-1));

  it("refuses copyleft and unknown ones, and lets only Czech and Slovak through", () => {
    expect(
      refused({
        "hyph-id.tex": header(["GPL"]),
        "hyph-hy.tex": header(["LGPL"]),
        "hyph-lv.tex": header(["LGPL", "GPL"]),
        "hyph-hu.tex": header(["MPL", "GPL", "LGPL"]),
        "hyph-ro.tex": header(["[None]"]),
        "ibyhyph.tex": "\\patterns{%\n2+\n}",
        "hyph-cs.tex": header(["GPL"]),
        "hyph-sk.tex": header(["GPL"]),
        "hyph-pl.tex": header(["MIT"]),
      }),
    ).toEqual(["hyph-id.tex", "hyph-hy.tex", "hyph-lv.tex", "hyph-hu.tex", "hyph-ro.tex", "ibyhyph.tex"]);
  });

  it("takes the permissive licence where a file offers a choice", () => {
    expect(refused({ "hyph-ga.tex": header(["GPL", "MIT"]) })).toEqual([]);
  });

  it("follows a file to the one that states its licence", () => {
    const older = "%     legacy_patterns: grphyph5.tex\n";
    const made = (from) => `% This file has been auto-generated from ${from}\n\\patterns{\na1b\n}`;
    const files = {
      "hyph-el-polyton.tex": header(["LPPL"], older),
      "grphyph5.tex": "\\patterns{a1b}",
      "hyph-id.tex": header(["GPL"]),
      "hyph-el-polyton.ec.tex": made("hyph-el-polyton.tex"),
      "hyph-id.ec.tex": made("hyph-id.tex"),
    };
    const read = ["grphyph5.tex", "hyph-el-polyton.ec.tex", "hyph-id.ec.tex"];
    expect(refused(files, read)).toEqual(["hyph-id.ec.tex"]);
  });

  it("looks at what TeX read, which an archive can have more of", () => {
    const files = { "hyph-sh-cyrl.tex": header(["LPPL"]), "hyph-sr-cyrl.tex": header(["GPL"]) };
    expect(refused(files, ["hyph-sh-cyrl.tex"])).toEqual([]);
    const log = "(/texmf-dist/tex/a/hyph-cs.tex\nEC) (/texmf-dist/tex/b.tex) (/texmf-dist/tex/b.tex)";
    expect(filesRead(log)).toEqual(["tex/a/hyph-cs.tex", "tex/b.tex"]);
  });
});

it("finds files under a GNU licence", () => {
  const files = {
    "tex/a.sty": "% the GNU LESSER GENERAL\n% PUBLIC LICENSE, either",
    "tex/b.sty": "% Under the GPL.",
    "tex/c.sty": "% LPPL 1.3 or later",
    "tex/babel/magyar.ldf": "% LPPL, GPL or MPL",
    "fonts/type1/d.pfb": "\0GPL\0",
  };
  const map = new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
  expect(underGnuLicence(map)).toEqual(["tex/a.sty", "tex/b.sty"]);
});

describe("the font map", () => {
  it("has one line for each font", () => {
    const map = Buffer.from("% comment\nlmr10 LMRoman10 <lm.pfb\n");
    const merged = mergeFontMap(map, ["dsrom10 DSRom <ds.pfb", "lmr10 Other <x.pfb", "dsrom10 Again <y.pfb"]);
    expect(merged.toString()).toBe("% comment\nlmr10 LMRoman10 <lm.pfb\ndsrom10 DSRom <ds.pfb\n");
  });

  it("goes to where the engine looks for it", () => {
    expect(FONT_MAP).toMatch(/\/pdftex\.map$/);
  });
});

const AFM = [
  "FontName Test",
  "ItalicAngle 0",
  "XHeight 431",
  "C 32 ; WX 333 ; N space ; B 0 0 0 0 ;",
  "C 102 ; WX 306 ; N f ; B 26 0 372 705 ;",
  "C 105 ; WX 278 ; N i ; B 33 0 247 657 ;",
  "C -1 ; WX 556 ; N f_i ; B 27 0 527 705 ;",
  "C 112 ; WX 556 ; N p ; B 28 -194 522 442 ;",
  "C -1 ; WX 0 ; N mark ; B -300 500 -200 700 ;",
  "KPX f p -20",
].join("\n");
const ENCODING = "% [ /not /these ]\n/Vector [ /.notdef /space /f /i /fi /f_i /p /mark ] def";

/** The numbers of a TFM file, as TeX reads them. */
function readTfm(tfm) {
  const [words, header, first, last, widths, heights, depths, italics, steps, kerns, , params] =
    Array.from({ length: 12 }, (_, i) => tfm.readInt16BE(i * 2));
  const chars = 6 + header;
  const tables = chars + (last - first + 1);
  const value = (word) => Math.round((tfm.readInt32BE(word * 4) / 2 ** 20) * 1000);
  const stepsAt = tables + widths + heights + depths + italics;
  const info = (code) => tfm.subarray((chars + code - first) * 4, (chars + code - first) * 4 + 4);
  return {
    words,
    used: stepsAt + steps + kerns + params,
    width: (code) => value(tables + info(code)[0]),
    exists: (code) => info(code)[0] !== 0,
    depth: (code) => value(tables + widths + heights + (info(code)[1] & 15)),
    program: (code) => {
      if ((info(code)[2] & 3) !== 1) return [];
      const jump = tfm.subarray((stepsAt + info(code)[3]) * 4);
      const found = [];
      for (let at = jump[2] * 256 + jump[3]; ; at++) {
        const [skip, next, kind, rest] = tfm.subarray((stepsAt + at) * 4, (stepsAt + at) * 4 + 4);
        const kern = () => value(stepsAt + steps + (kind - 128) * 256 + rest);
        found.push(kind < 128 ? { next, becomes: rest } : { next, kern: kern() });
        if (skip >= 128) return found;
      }
    },
  };
}

describe("font metrics", () => {
  const encoding = readEncoding(ENCODING);

  it("reads the glyph names of an encoding", () => {
    expect(encoding).toEqual([".notdef", "space", "f", "i", "fi", "f_i", "p", "mark"]);
  });

  it("writes widths, depths, ligatures and kerns that TeX can read", () => {
    const tfm = makeTfm(readAfm(AFM), encoding, { scheme: "TeX TEST" });
    const read = readTfm(tfm);
    expect(tfm.length).toBe(read.words * 4);
    expect(read.used).toBe(read.words);
    expect([read.width(1), read.width(2), read.width(5)]).toEqual([333, 306, 556]);
    expect(read.depth(6)).toBe(194);
    expect(read.program(2)).toEqual([
      { next: 3, becomes: 5 },
      { next: 6, kern: -20 },
    ]);
  });

  it("tells a character without a width from one that does not exist", () => {
    const read = readTfm(makeTfm(readAfm(AFM), encoding, { scheme: "TeX TEST" }));
    expect([read.exists(7), read.width(7)]).toEqual([true, 0]);
    expect(read.exists(4)).toBe(false);
  });

  it("keeps the letters of a typewriter font apart", () => {
    const read = readTfm(makeTfm(readAfm(AFM), encoding, { scheme: "TeX TEST", mono: true }));
    expect(read.program(2)).toEqual([]);
  });

  it("brings many heights down to the number that fits", () => {
    const values = Array.from({ length: 200 }, (_, i) => i * 5);
    const { table, index } = cluster(values, 15);
    expect(table.length).toBeLessThanOrEqual(16);
    for (const value of values) expect(Math.abs(table[index.get(value)] - value)).toBeLessThan(40);
  });
});

describe("the files of the languages", () => {
  const none = {
    "cm-unicode": archive("cm-unicode"),
    cbfonts: archive("cbfonts", { "fonts/map/dvips/cbfonts/cbgreek-full.map": "" }),
    "cbfonts-fd": archive("cbfonts-fd"),
  };

  it("takes a package with its font map, without what the app has or cannot use", () => {
    const some = {
      "tex/latex/some/some.sty": "new",
      "tex/latex/some/same.sty": "same",
      "tex/lualatex/some/some.lua": "lua",
      "doc/latex/some/some.pdf": "manual",
      "fonts/map/dvips/some/some.map": "% fonts\nsome10 Some <some.pfb\n",
    };
    // CM Unicode is made into fonts, which needs its files.
    const styles = "rm sl ti bx bl bi ss si sx so tt st it tb tx".split(" ");
    for (const style of styles) {
      none["cm-unicode"].set(`fonts/afm/public/cm-unicode/cmun${style}.afm`, Buffer.from(AFM));
      none["cm-unicode"].set(`fonts/type1/public/cm-unicode/cmun${style}.pfb`, Buffer.from("font"));
    }
    for (const code of ["la", "lasc", "vn"]) {
      none["cm-unicode"].set(`fonts/enc/dvips/cm-unicode/cmu-${code}.enc`, Buffer.from(ENCODING));
    }
    const { files, mapLines } = languageFiles(
      { ...none, some: archive("some", some, "addMap some.map") },
      new Map([["tex/latex/some/same.sty", Buffer.from("same")]]),
    );
    const of = (folder) => [...files.keys()].filter((path) => path.includes(folder));
    expect(of("/some/")).toEqual(["tex/latex/some/some.sty", "fonts/map/dvips/some/some.map"]);
    expect(mapLines).toContain("some10 Some <some.pfb");
    expect(mapLines).toContain('cmunrm-t2a Test "Vector ReEncodeFont" <cmu-la.enc <cmunrm.pfb');
    expect(files.get("tex/latex/typeward-fonts/t2acmr.fd").toString()).toContain(
      "\\DeclareFontShape{T2A}{cmr}{bx}{it}{<->cmunbi-t2a}{}",
    );
  });

  it("has Greek at one size, and no table that asks for another", () => {
    const greek = {
      "tex/latex/cbfonts-fd/lgrcmr.fd":
        "\\DeclareFontFamily{LGR}{cmr}{}\n\\EC@family{LGR}{cmr}{m}{n}{grmn}\n",
      "tex/latex/cbfonts-fd/lgrlmr.fd": "\\DeclareFontFamily{LGR}{lmr}{} <15-> grmn1728",
      "tex/latex/cbfonts-fd/lgrlcmss.fd": "\\DeclareFontFamily{LGR}{lcmss}{} <15-> gmmn1728",
    };
    const fonts = {
      "fonts/map/dvips/cbfonts/cbgreek-full.map": "grmn1000 GRMN <grmn1000.pfb\n",
      "fonts/tfm/public/cbfonts/grmn1000.tfm": "metrics",
      "fonts/type1/public/cbfonts/grmn1000.pfb": "outlines",
    };
    const { files } = languageFiles(
      { ...none, "cbfonts-fd": archive("cbfonts-fd", greek), cbfonts: archive("cbfonts", fonts) },
      new Map(),
    );
    const table = (name) => files.get(`tex/latex/cbfonts-fd/${name}`)?.toString();
    expect(table("lgrcmr.fd")).toContain("{m}{n}{<->grmn1000}{}");
    expect(table("lgrlmr.fd")).toContain("{m}{n}{<->ssub*cmr/m/n}{}");
    expect(table("lgrlcmss.fd")).toBeUndefined();
  });
});
