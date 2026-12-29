import { describe, expect, it } from "vitest";
import type { Diagnostic } from "~/adapters/types";
import {
  bibliographyErrors,
  explain,
  locateBibliographyErrors,
  missingNames,
} from "./texlive-wasm-log";

const error = (message: string): Diagnostic => ({
  severity: "error",
  message,
  file: "main.tex",
  line: 3,
  source: "compile",
});

describe("locateBibliographyErrors", () => {
  const files = (entries: Record<string, string>) =>
    new Map(Object.entries(entries).map(([name, s]) => [name, new TextEncoder().encode(s)]));
  const bbl = "\\begin{thebibliography}{1}\n\n\\bibitem{ok}\nFine.\n\n\\bibitem{bad}\nR & D.\n";
  const sources = files({
    "main.tex": "",
    "refs.bib": "@book{ok, title={Fine}}\n\n@book{bad,\n  title={R & D}}\n",
  });
  const misplaced = { ...error("Misplaced alignment tab character &."), line: 7 };

  it("moves an error in the generated bibliography to its .bib entry", () => {
    const log = "(./main.tex (./main.aux)\n(./main.bbl\n! Misplaced alignment tab character &.\nl.7 R &\n";
    const [d] = locateBibliographyErrors([misplaced], log, files({ "main.bbl": bbl }), sources);
    expect([d.file, d.line]).toEqual(["refs.bib", 3]);
    expect(d.message).toContain("bibliography entry bad");
  });

  it("finds the entry behind labels, comments and other entries", () => {
    const bbl = [
      "\\begin{thebibliography}{9}",
      "\\bibitem[{Foo[1]}(2020)]{one}",
      "First",
      "\\bibitem [Long label",
      "  over lines(2021)]%",
      "  {two}",
      "Second & third",
      "\\entry{three}{book}{}",
    ].join("\n");
    const bib = "@book{two-b, title = {x}}\n\n@Article ( two ,\n}\n@book{one,}\n@misc{three,}";
    const at = (line: number) => {
      const [moved] = locateBibliographyErrors(
        [{ ...error("Misplaced"), line }],
        "(./main.tex (./main.bbl\n! Misplaced",
        files({ "main.bbl": bbl }),
        files({ "refs.bib": bib }),
      );
      return [moved.message.split(" ").at(-1), moved.file, moved.line];
    };
    expect(at(3)).toEqual(["one.", "refs.bib", 5]);
    // The key of the next one comes two lines later.
    expect(at(4)).toEqual(["one.", "refs.bib", 5]);
    expect(at(7)).toEqual(["two.", "refs.bib", 3]);
    expect(at(8)).toEqual(["three.", "refs.bib", 6]);
    expect(at(1)[1]).toBe("main.tex");
  });

  it("reads hostile files in a time that grows with their size only", () => {
    const many = (s: string) => s.repeat(Math.ceil(2_000_000 / s.length));
    const errors = Array.from({ length: 400 }, () => ({ ...error("Bad"), line: 1_000_000 }));
    const log = `(./main.tex (./main.bbl\n${many("(./")}\n(./main.bbl\n${"! Bad\n".repeat(400)}`;
    const started = performance.now();
    for (const s of ["\\bibitem[", "\\bibitem{", "\\bibitem ", "\\entry{a}\n", "]{", "@a{", "@a{b,"]) {
      const generated = files({ "main.bbl": `\\bibitem[${many(s)}` });
      locateBibliographyErrors(errors, log, generated, files({ "refs.bib": many(s) }));
    }
    const lines = [
      "File `", "(file ", "Font ", "! Font a=b", "=", "I can't find file `",
      "Found BibTeX data source '", " ERROR - ", "BibTeX subsystem: ", "---line 1 of file ",
    ];
    for (const s of lines) {
      missingNames(`! Font a=${many(s)}`);
      missingNames(many(s));
      bibliographyErrors(many(s));
    }
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  it("leaves an error after the bibliography where it is", () => {
    const log = "(./main.tex\n(./main.bbl)\n! Misplaced alignment tab character &.\nl.7 a &\n";
    const found = locateBibliographyErrors([misplaced], log, files({ "main.bbl": bbl }), sources);
    expect(found).toEqual([misplaced]);
  });
});

describe("missingNames", () => {
  it("reads the names out of what TeX and the packages report", () => {
    const log = [
      "! LaTeX Error: File `beamer.cls' not found.",
      "! I can't find file `chapter.tex'.",
      "! Font T1/ptm/m/n/10=ptmr8t at 10.0pt not loadable: Metric (TFM) file not found.",
      "! Font \\nullfont=nullfont not loadable: Metric (TFM) file not found.",
      "!pdfTeX error: pdflatex (file ptmr8a.pfb): cannot open Type 1 font file for reading",
      "No file T1ptm.fd.",
      "I couldn't open style file IEEEtran.bst",
      "! Package tikz Error: I did not find the tikz library 'cd'.",
      "! Package biblatex Error: Style 'apa' not found.",
    ].join("\n");
    expect(missingNames(log)).toEqual([
      "beamer.cls",
      "chapter.tex",
      "ptmr8t",
      "ptmr8a.pfb",
      "T1ptm.fd",
      "IEEEtran.bst",
      "tikzlibrarycd",
      "apa.bbx",
      "apa.cbx",
    ]);
  });
});

describe("bibliographyErrors", () => {
  it("finds the line in the .bib file that BibTeX stopped at", () => {
    const log = [
      "I couldn't open style file nosuch.bst",
      "---line 3 of file main.aux",
      " : \\bibstyle{nosuch",
      "I found no style file---while reading file main.aux",
      "I was expecting a `,' or a `}'---line 2 of file refs.bib",
    ].join("\n");
    expect(bibliographyErrors(log)).toEqual([
      { message: "File `nosuch.bst' not found.", file: "main.aux", line: 1 },
      { message: "BibTeX: I was expecting a `,' or a `}'", file: "refs.bib", line: 2 },
    ]);
  });

  it("reads the errors of Biber", () => {
    const log = [
      "[97] Biber.pm:4610> INFO - Looking for bibtex file 'refs.bib' for section 0",
      "[127] Utils.pm:410> ERROR - Cannot find 'refs.bib'!",
      "[86] bibtex.pm:1519> INFO - Found BibTeX data source 'more.bib'",
      "[87] Utils.pm:410> ERROR - BibTeX subsystem: /tmp/biber_tmp_W/8f_42.utf8, line 2, syntax error: at end of input",
      "[87] Biber.pm:136> INFO - ERRORS: 1",
    ].join("\n");
    expect(bibliographyErrors(log)).toEqual([
      { message: "Biber: Cannot find 'refs.bib'!", file: "", line: 1 },
      { message: "Biber: syntax error: at end of input", file: "more.bib", line: 2 },
    ]);
  });
});

describe("explain", () => {
  it("names the package and points to the download", () => {
    const { diagnostics, needsMore } = explain(
      [error("LaTeX Error: File `beamer.cls' not found.")],
      false,
    );
    expect(needsMore).toBe(true);
    expect(diagnostics[0]).toMatchObject({ file: "main.tex", line: 3 });
    expect(diagnostics[0].message).toContain("beamer.cls");
    expect(diagnostics[0].message).toContain("Settings");
  });

  it("does not offer a download that is already there", () => {
    const { diagnostics, needsMore } = explain(
      [error("LaTeX Error: File `acmart.cls' not found.")],
      true,
    );
    expect(needsMore).toBe(false);
    expect(diagnostics[0].message).toContain("add the file to the project folder");
  });

  it("leaves the document's own missing files alone", () => {
    const own = [
      error("LaTeX Error: File `figures/plot.pdf' not found."),
      error("LaTeX Error: File `chapters/one.tex' not found."),
      error("Undefined control sequence."),
    ];
    expect(explain(own, false)).toEqual({ diagnostics: own, needsMore: false });
  });

  it.each([
    "LaTeX Error: Unicode character \u4e2d (U+4E2D)",
    "LaTeX Error: Unicode character \uff0c (U+FF0C)",
    "LaTeX Error: Unicode character \ud55c (U+D55C)",
    "LaTeX Error: Unicode character \u3072 (U+3072)",
    "LaTeX Error: Unicode character \u0627 (U+0627)",
    "LaTeX Error: Unicode character \u05e2 (U+05E2)",
    "LaTeX Error: File `ctexart.cls' not found.",
    "LaTeX Error: File `CJKutf8.sty' not found.",
    "LaTeX Error: File `nhe8enc.def' not found.",
    "Package babel Error: Unknown option 'arabic'. Either you misspelled it",
  ])("points to Typst for a script that pdfTeX cannot typeset: %s", (message) => {
    const { diagnostics, needsMore } = explain([error(message)], false);
    expect(diagnostics[0].message).toContain("A Typst project can");
    expect(needsMore).toBe(false);
  });

  it("does not say so about other characters and languages", () => {
    const own = [
      error("LaTeX Error: Unicode character \u2713 (U+2713)"),
      error("LaTeX Error: Unicode character \u0436 (U+0436)"),
      ...["0305", "0307", "0308", "0323"].map((code) =>
        error(`LaTeX Error: Unicode character ${String.fromCodePoint(parseInt(code, 16))} (U+${code})`),
      ),
      error("Package babel Error: Unknown option 'klingon'."),
    ];
    expect(explain(own, false).diagnostics).toEqual(own);
  });

  it("says that fontspec needs another engine", () => {
    const { diagnostics } = explain(
      [error("Fatal Package fontspec Error: The fontspec package requires either XeTeX or")],
      false,
    );
    expect(diagnostics[0].message).toContain("Tablets compile with pdfLaTeX only");
  });
});
