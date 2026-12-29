import { describe, expect, it } from "vitest";
import { lspDocumentLanguage, lspLanguageForFile, previewKindForFile } from "./languages";

describe("files a language server gets", () => {
  it("names a bibliography as one, though texlab serves it like the rest", () => {
    expect(lspLanguageForFile("refs/Main.BIB")).toBe("latex");
    expect(lspDocumentLanguage("refs/Main.BIB")).toBe("bibtex");
    expect(lspDocumentLanguage("main.tex")).toBe("latex");
    expect(lspDocumentLanguage("main.typ")).toBe("typst");
  });
});

describe("files with a preview of their own", () => {
  it.each(["README.md", "notes/Plan.markdown"])("shows %s as Markdown", (file) => {
    expect(previewKindForFile(file)).toBe("markdown");
  });
});
