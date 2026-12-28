import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  documentLanguages,
  hasDocumentLanguage,
  systemDocumentLanguage,
} from "./document-language";

/** The table Rust checks against: `("cs", latin("czech"))`, `("ja", None)`. */
function rustTable(): { tag: string; latex: boolean }[] {
  const source = readFileSync("src-tauri/src/integrations/spell/document.rs", "utf8");
  const table = /const LANGUAGES[^=]*= &\[(.*?)\n\];/s.exec(source)![1];
  return [...table.matchAll(/^ {4}\("([A-Za-z-]+)", (\w+)/gm)].map(([, tag, latex]) => ({
    tag,
    latex: latex !== "None",
  }));
}

const tags = (format: "latex" | "typst") =>
  documentLanguages(format)
    .map((l) => l.value)
    .sort();

describe("the languages of a new document", () => {
  it("are the ones Rust accepts", () => {
    const table = rustTable();
    expect(table.length).toBeGreaterThan(40);
    expect(tags("typst")).toEqual(table.map((l) => l.tag).sort());
    expect(tags("latex")).toEqual(
      table
        .filter((l) => l.latex)
        .map((l) => l.tag)
        .sort(),
    );
  });

  it("start with English and have names", () => {
    const offered = documentLanguages("typst");
    expect(offered[0]).toEqual({ value: "en", label: "English" });
    expect(offered.find((l) => l.value === "cs")?.label).toBe("Czech");
    expect(new Set(offered.map((l) => l.label)).size).toBe(offered.length);
  });

  it("leave out what pdfLaTeX cannot typeset", () => {
    for (const tag of ["zh", "zh-TW", "ja", "ko", "ar", "he"]) {
      expect(hasDocumentLanguage("latex", tag), tag).toBe(false);
      expect(hasDocumentLanguage("typst", tag), tag).toBe(true);
    }
  });

  it("begin with the one of the system", () => {
    const found = Object.fromEntries(
      [
        "cs-CZ", "de-AT", "en-GB", "pt", "pt-BR", "pt-AO", "zh-CN", "zh-HK", "zh-TW",
        "no", "nn-NO", "sr-RS", "sr-Latn-RS", "mt-MT", "not a tag",
      ].map((system) => [system, systemDocumentLanguage(system)]),
    );
    expect(found).toEqual({
      "cs-CZ": "cs", "de-AT": "de", "en-GB": "en", pt: "pt-BR", "pt-BR": "pt-BR", "pt-AO": "pt-PT",
      "zh-CN": "zh", "zh-HK": "zh-TW", "zh-TW": "zh-TW", no: "nb", "nn-NO": "nn", "sr-RS": "sr",
      "sr-Latn-RS": "en", "mt-MT": "en", "not a tag": "en",
    });
  });
});
