import { describe, expect, it } from "vitest";
import type { Diagnostic } from "~/adapters/types";
import { explain, missingNames } from "./texlive-wasm-log";

const error = (message: string): Diagnostic => ({
  severity: "error",
  message,
  file: "main.tex",
  line: 3,
  source: "compile",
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

  it("says that fontspec needs another engine", () => {
    const { diagnostics } = explain(
      [error("Fatal Package fontspec Error: The fontspec package requires either XeTeX or")],
      false,
    );
    expect(diagnostics[0].message).toContain("Tablets compile with pdfLaTeX only");
  });
});
