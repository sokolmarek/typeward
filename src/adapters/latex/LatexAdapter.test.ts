import { describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

const compileLatex = vi.hoisted(() => vi.fn(async () => ({ ok: true, diagnostics: [], log: "", durationMs: 1 })));
vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ compileLatex }));

import { LatexAdapter } from "./LatexAdapter";

describe("LatexAdapter", () => {
  it("publishes a Mod+J forward-search command", () => {
    const sync = LatexAdapter.commands.find((c) => c.id === "latex.syncForward");
    expect(sync).toBeDefined();
    expect(sync?.shortcut).toBe("Mod+J");
    expect(sync?.scope).toBe("editor");
    expect(sync?.group).toBe("Navigation");
  });

  it("registers the compile, forward-search, chapter-draft, rename, and find-refs commands", () => {
    const ids = LatexAdapter.commands.map((c) => c.id).sort();
    expect(ids).toEqual([
      "latex.compile",
      "latex.draftChapter",
      "latex.findReferences",
      "latex.renameLabel",
      "latex.syncForward",
    ]);
  });

  it("publishes a rename-label command in the Refactor group", () => {
    const rename = LatexAdapter.commands.find((c) => c.id === "latex.renameLabel");
    expect(rename).toBeDefined();
    expect(rename?.group).toBe("Refactor");
    expect(rename?.scope).toBe("editor");
  });

  it("says when a result holds only the drafted chapter", async () => {
    const p = {
      name: "thesis",
      rootPath: "/work/thesis",
      rootFile: "main.tex",
      format: "latex",
      build: { engine: "pdflatex" },
    } as Project;
    expect((await LatexAdapter.compile(p)).chapterOnly).toBeUndefined();
    expect((await LatexAdapter.compile(p, { includeOnly: ["ch02"] })).chapterOnly).toBe(true);
  });

  it("publishes a chapter-draft command in the Build group", () => {
    const draft = LatexAdapter.commands.find((c) => c.id === "latex.draftChapter");
    expect(draft).toBeDefined();
    expect(draft?.group).toBe("Build");
    expect(draft?.scope).toBe("editor");
  });
});
