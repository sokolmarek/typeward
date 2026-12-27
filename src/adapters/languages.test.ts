import { describe, expect, it } from "vitest";
import { lspDocumentLanguage, lspLanguageForFile } from "./languages";

describe("files a language server gets", () => {
  it("names a bibliography as one, though texlab serves it like the rest", () => {
    expect(lspLanguageForFile("refs/Main.BIB")).toBe("latex");
    expect(lspDocumentLanguage("refs/Main.BIB")).toBe("bibtex");
    expect(lspDocumentLanguage("main.tex")).toBe("latex");
    expect(lspDocumentLanguage("main.typ")).toBe("typst");
  });
});
