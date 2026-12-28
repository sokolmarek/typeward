import { describe, expect, it } from "vitest";
import type { EngineProbe } from "~/ipc";
import { latexEngine, sampleFormat } from "./compile-readiness";

const computer = (installed: string[], tectonicBundled = true): EngineProbe => ({
  engines: ["pdflatex", "xelatex", "lualatex", "latexmk", "tectonic", "typst", "pandoc"].map(
    (name) => ({ name, path: null, version: null, installed: installed.includes(name) }),
  ),
  anyLatexAvailable: installed.some((name) => /^(pdf|xe|lua)latex$/.test(name)),
  tectonicBundled,
});

describe("the LaTeX engine of a computer", () => {
  it("is the installed TeX where there is one", () => {
    expect(latexEngine(computer(["pdflatex", "latexmk"]))).toBe("system-tex");
    expect(latexEngine(computer(["pdflatex", "tectonic"], false))).toBe("system-tex");
  });

  it("is Tectonic only where this build has it or it is installed", () => {
    expect(latexEngine(computer([]))).toBe("tectonic");
    expect(latexEngine(computer(["tectonic"], false))).toBe("tectonic");
    expect(latexEngine(computer(["latexmk", "typst"], false))).toBeNull();
  });
});

describe("the format of the sample", () => {
  it("is LaTeX when an installed TeX will compile it", () => {
    expect(sampleFormat(computer(["pdflatex"]), "system-tex")).toBe("latex");
  });

  it("is Typst when LaTeX would download packages first, or cannot compile", () => {
    expect(sampleFormat(computer([]), "tectonic")).toBe("typst");
    expect(sampleFormat(computer(["pdflatex"]), "tectonic")).toBe("typst");
    expect(sampleFormat(computer([], false), "system-tex")).toBe("typst");
    expect(sampleFormat(null, "system-tex")).toBe("typst");
  });
});
