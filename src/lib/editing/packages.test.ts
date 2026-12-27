import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/integrations/cloud/init", () => ({
  notifyLocalPathsChanged: () => {},
  notifyLocalSave: () => {},
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => undefined,
    historyRecord: async () => undefined as never,
    writeProjectTextFile: async (root, rel, text) => memoryFs.put(`${root}/${rel}`, text),
    readProjectTextFile: async (root, rel) => {
      const text = memoryFs.text(`${root}/${rel}`);
      if (text === null) throw "io error: file not found (os error 2)";
      return text;
    },
  });
});

import { pendingToasts } from "~/lib/toast";
import { openFile, openFiles, resetTabs, setLastResult, setProject } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { memoryFs } from "~/test/memory-fs";
import { addPackages, documentHas, loadPackages } from "./packages";

const add = (text: string, ...names: string[]): string | null => {
  const change = loadPackages(text, names.length > 0 ? names : ["graphicx"]);
  return change && text.slice(0, change.from) + change.insert + text.slice(change.from);
};

beforeEach(() => {
  resetTabs();
  memoryFs.reset();
  setLastResult(null);
  setActiveEditorView(null);
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
});

describe("where the package line goes", () => {
  it("is below the packages that are there", () => {
    expect(
      add("\\documentclass{book}\n\\usepackage[a4paper,\n  margin=2cm]{geometry} % page\n\nx\n\\begin{document}\n\\usepackage{no}\n"),
    ).toBe(
      "\\documentclass{book}\n\\usepackage[a4paper,\n  margin=2cm]{geometry} % page\n\\usepackage{graphicx}\n\nx\n\\begin{document}\n\\usepackage{no}\n",
    );
  });

  it("is below the class when there are none, or only ones in a comment or a condition", () => {
    expect(add("% !TeX root\n\\documentclass[12pt]{article}\n% \\usepackage{a}\n\\iftrue\n  \\usepackage{b}\n\\fi\n")).toBe(
      "% !TeX root\n\\documentclass[12pt]{article}\n\\usepackage{graphicx}\n% \\usepackage{a}\n\\iftrue\n  \\usepackage{b}\n\\fi\n",
    );
    expect(add("\\documentclass{article}")).toBe("\\documentclass{article}\n\\usepackage{graphicx}");
  });

  it("ends the way the other lines of the file do", () => {
    expect(add("\\documentclass{article}\r\n\\begin{document}\r\n")).toBe(
      "\\documentclass{article}\r\n\\usepackage{graphicx}\r\n\\begin{document}\r\n",
    );
  });

  it("is a line for each of several", () => {
    expect(add("\\documentclass{book}\n", "graphicx", "subcaption")).toBe(
      "\\documentclass{book}\n\\usepackage{graphicx}\n\\usepackage{subcaption}\n",
    );
  });

  it("names the encoding, without which fontenc changes nothing", () => {
    expect(add("\\documentclass{book}\n", "fontenc")).toBe(
      "\\documentclass{book}\n\\usepackage[T1]{fontenc}\n",
    );
  });

  it("is nowhere in a file without a class", () => {
    expect(add("\\input{setup}\n\\begin{document}\n")).toBeNull();
  });
});

describe("whether the document has a package", () => {
  const has = (main: string, name = "graphicx") => {
    memoryFs.put("/A/main.tex", main);
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: main, dirty: false });
    return documentHas(name);
  };

  it("looks into what loads it: a package, a class, or the project's own class", async () => {
    expect(await has("\\documentclass{article}\n\\usepackage{amsmath}\n")).toBe(false);
    resetTabs();
    expect(await has("\\documentclass{article}\n\\usepackage{xcolor,tikz}\n")).toBe(true);
    resetTabs();
    expect(await has("\\documentclass[t]{beamer}\n")).toBe(true);
    resetTabs();
    memoryFs.put("/A/uni-thesis.cls", "\\LoadClass{book}\n\\RequirePackage{graphicx}\n");
    expect(await has("\\documentclass{uni-thesis}\n")).toBe(true);
  });

  it("is not fooled by a line that is commented out", async () => {
    expect(await has("\\documentclass{article}\n% \\usepackage{graphicx}\n")).toBe(false);
    resetTabs();
    expect(await has("\\documentclass{article}\n100\\% \\usepackage{graphicx} % ok\n")).toBe(true);
  });

  it("needs no encoding for an engine that has every letter", async () => {
    const main = "\\documentclass{article}\n";
    const build = (engine: "pdflatex" | "xelatex") =>
      setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A", build: { engine } });
    build("pdflatex");
    expect(await has(main, "fontenc")).toBe(false);
    build("xelatex");
    expect(await has(main, "fontenc")).toBe(true);
  });

  it("believes the log of the last build", async () => {
    const main = "\\documentclass{obscure}\n";
    expect(await has(main)).toBe(false);
    setLastResult({
      success: true,
      diagnostics: [],
      log: "(C:/texmf/tex/latex/graphics/graph\nicx.sty\nPackage: graphicx",
      durationMs: 1,
    } as never);
    expect(await documentHas("graphicx")).toBe(true);
    expect(await documentHas("graphics")).toBe(false);
  });

  it("reads the log of MiKTeX, which writes a backslash before the file name", async () => {
    expect(await has("\\documentclass{obscure}\n")).toBe(false);
    setLastResult({
      success: true,
      diagnostics: [],
      log: "(C:\\Programs\\MiKTeX\\tex/latex/graphics\\graphicx.sty\nPackage: graphicx",
      durationMs: 1,
    } as never);
    expect(await documentHas("graphicx")).toBe(true);
  });

  it("knows where colors and proofs come from", async () => {
    expect(await has("\\documentclass{article}\n\\usepackage{tikz}\n", "xcolor")).toBe(true);
    resetTabs();
    expect(await has("\\documentclass{amsart}\n", "amsthm")).toBe(true);
    resetTabs();
    expect(await has("\\documentclass{article}\n", "amsthm")).toBe(false);
  });
});

describe("adding a package", () => {
  const main = "\\documentclass{article}\r\n\\begin{document}\r\n";
  const wanted = "\\documentclass{article}\r\n\\usepackage{graphicx}\r\n\\begin{document}\r\n";

  it("writes the main file when it is not open", async () => {
    memoryFs.put("/A/main.tex", main);
    await addPackages(["graphicx"]);
    expect(memoryFs.text("/A/main.tex")).toBe(wanted);
    expect(openFiles()).toEqual([]);
  });

  it("keeps the unsaved text of a tab in the background", async () => {
    memoryFs.put("/A/main.tex", "\\documentclass{article}\n");
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: main, dirty: true });
    openFile({ path: "/A/one.tex", relPath: "one.tex", content: "", dirty: false });
    await addPackages(["graphicx"]);
    expect(openFiles()[0]).toMatchObject({ content: wanted, dirty: false });
    expect(memoryFs.text("/A/main.tex")).toBe(wanted);
  });

  it("leaves a file that also changed on disk to the user's decision", async () => {
    memoryFs.put("/A/main.tex", "from elsewhere\n");
    openFile({
      path: "/A/main.tex",
      relPath: "main.tex",
      content: main,
      dirty: true,
      diskConflict: "changed",
    });
    openFile({ path: "/A/one.tex", relPath: "one.tex", content: "", dirty: false });
    await addPackages(["graphicx"]);
    expect(openFiles()[0]).toMatchObject({ content: wanted, dirty: true, diskConflict: "changed" });
    expect(memoryFs.text("/A/main.tex")).toBe("from elsewhere\n");
  });

  it("types into the editor that shows the main file", async () => {
    memoryFs.put("/A/main.tex", main);
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: main, dirty: false });
    const view = new EditorView({
      state: EditorState.create({ doc: main }),
      parent: document.body,
    });
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    setActiveEditorView(view);
    await addPackages(["graphicx"]);
    expect(view.state.doc.toString()).toBe(wanted.replaceAll("\r", ""));
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(view.hasFocus).toBe(true);
    expect(memoryFs.text("/A/main.tex")).toBe(main);
    view.destroy();
  });

  it("says where to put it when it cannot", async () => {
    memoryFs.put("/A/main.tex", "\\input{setup}\n");
    await addPackages(["graphicx"]);
    expect(pendingToasts().at(-1)?.description).toContain("no \\documentclass line");
    expect(memoryFs.text("/A/main.tex")).toBe("\\input{setup}\n");
  });
});
