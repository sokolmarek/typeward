import { history, undo } from "@codemirror/commands";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no layout, and measuring the text asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
const clipboard = vi.hoisted(() => ({ text: "" }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readText: async () => clipboard.text }));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
// Files change on disk here without a watcher to say so.
let looks = 0;
vi.mock("~/stores/watcher-store", () => ({ fsVersion: () => ++looks }));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => undefined,
    writeProjectBinaryFile: async (root, rel, bytes) => memoryFs.put(`${root}/${rel}`, bytes),
    readProjectTextFile: async (root, rel) => {
      const text = memoryFs.text(`${root}/${rel}`);
      if (text === null) throw "io error: file not found (os error 2)";
      return text;
    },
  });
});

import { pendingToasts } from "~/lib/toast";
import { openFile, resetTabs, setProject } from "~/stores/editor-store";
import { getActiveEditorView, setActiveEditorView } from "~/stores/editor-view-store";
import { memoryFs } from "~/test/memory-fs";
import { latexStructure, typstStructure } from "./structure";
import { figuresMarkup, importPictures, insertBlock, pictureName } from "./figures";
import { pasteAsTable, richPaste } from "./paste";

let view: EditorView;
const open = (relPath: string, doc: string, rootFile = "main.tex"): EditorView => {
  const format = rootFile.endsWith(".typ") ? "typst" : "latex";
  setProject({ rootPath: "/A", rootFile, format, name: "A" });
  openFile({ path: `/A/${relPath}`, relPath, content: doc, dirty: false });
  view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        richPaste(),
        relPath.endsWith(".tex") ? latexStructure : relPath.endsWith(".typ") ? typstStructure : [],
      ],
    }),
    parent: document.body,
  });
  setActiveEditorView(view);
  return view;
};
const cursorAfter = (text: string) =>
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + text.length } });

const paste = (data: { text?: string; html?: string; files?: File[] }): void => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: data.files ?? [],
      getData: (type: string) =>
        (type === "text/plain" ? data.text : type === "text/html" ? data.html : "") ?? "",
    },
  });
  view.contentDOM.dispatchEvent(event);
};
const text = () => view.state.doc.toString();
const selected = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
const newToast = (seen: number) => pendingToasts().slice(seen).at(-1);
const png = (name = "image.png") => {
  const bytes = Uint8Array.from([137, 80, 78, 71]);
  const file = new File([bytes], name, { type: "image/png" });
  // jsdom has no such method.
  file.arrayBuffer ??= async () => bytes.buffer;
  return file;
};

beforeEach(() => {
  view?.destroy();
  resetTabs();
  memoryFs.reset();
  memoryFs.put("/A/main.tex", "");
});

describe("a picture on the clipboard", () => {
  it("becomes a file and a figure, whose text one undo removes", async () => {
    const doc = "Some words and more";
    open("chapters/one.tex", doc);
    cursorAfter("Some words");
    paste({ files: [png()], html: "<img>" });
    await vi.waitFor(() => expect(text()).toContain("figure"));

    const [saved] = memoryFs.list("/A").filter((p) => p.endsWith(".png"));
    expect(saved).toMatch(/^figures\/pasted-\d{4}-\d\d-\d\d\.png$/);
    expect(memoryFs.bytes(`/A/${saved}`)).toEqual([137, 80, 78, 71]);
    expect(text()).toBe(
      `Some words\n\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${saved}}\n` +
        `  \\caption{Caption}\n  \\label{fig:${saved.slice(8, -4)}}\n\\end{figure}\n and more`,
    );
    expect(selected()).toBe("Caption");
    undo(view);
    expect(text()).toBe(doc);
    expect(memoryFs.has(`/A/${saved}`)).toBe(true);
  });

  it("goes into the folder that the project has, and never over another file", async () => {
    memoryFs.put("/A/Images/cat.png", "old");
    open("main.tex", "");
    for (let i = 0; i < 2; i++) {
      paste({ files: [png("cat.png")] });
      await vi.waitFor(() =>
        expect(memoryFs.list("/A").filter((p) => p.endsWith(".png"))).toHaveLength(i + 2),
      );
    }
    expect(memoryFs.text("/A/Images/cat.png")).toBe("old");
    expect(memoryFs.has("/A/Images/cat-2.png")).toBe(true);
    expect(memoryFs.has("/A/Images/cat-3.png")).toBe(true);
  });

  it("keeps two pastes in a row apart", async () => {
    open("main.tex", "");
    paste({ files: [png("cat.png")] });
    paste({ files: [png("cat.png")] });
    await vi.waitFor(() => expect(text().match(/includegraphics/g)).toHaveLength(2));
    expect(memoryFs.list("/A").filter((p) => p.endsWith(".png"))).toEqual([
      "figures/cat-2.png",
      "figures/cat.png",
    ]);
  });

  it("gets a name that the project takes", () => {
    // A leading "-" would read as an option of the compiler, and is refused.
    expect(pictureName(png("(1) plot.png"))).toBe("1-plot.png");
    expect(pictureName(png("-shell-escape.png"))).toBe("shell-escape.png");
    expect(pictureName(png("plot (2).png"))).toBe("plot-2.png");
    expect(pictureName(png("???.png"), new Date(2026, 0, 31))).toBe("pasted-2026-01-31.png");
  });

  it("is found from where each language looks for it", async () => {
    memoryFs.put("/A/book/main.typ", "");
    open("book/parts/one.typ", "", "book/main.typ");
    paste({ files: [png("cat.png")] });
    await vi.waitFor(() => expect(text()).toContain('image("../figures/cat.png"'));
    expect(memoryFs.has("/A/book/figures/cat.png")).toBe(true);
    view.destroy();
    open("book/parts/one.tex", "", "book/main.tex");
    paste({ files: [png("dog.png")] });
    await vi.waitFor(() => expect(text()).toContain("{figures/dog.png}"));
  });

  it("comes with the offer of the package that shows it, when the document lacks it", async () => {
    const main = "\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n";
    memoryFs.put("/A/main.tex", main);
    open("main.tex", main);
    cursorAfter("\\begin{document}\n");
    const seen = pendingToasts().length;
    paste({ files: [png("cat.png")] });
    await vi.waitFor(() => expect(newToast(seen)?.title).toBe("Saved figures/cat.png"));
    const offer = newToast(seen);
    expect(offer?.description).toContain("graphicx");

    offer?.actions?.[0].run();
    await vi.waitFor(() =>
      expect(text()).toMatch(/^\\documentclass\{article\}\n\\usepackage\{graphicx\}\n\\begin\{document\}\n/),
    );
    // Typing goes on in the caption.
    expect(selected()).toBe("Caption");
  });

  it("says nothing about packages where none is missing", async () => {
    memoryFs.put("/A/main.tex", "\\documentclass{article}\n\\usepackage{graphicx}\n");
    open("one.tex", "");
    const seen = pendingToasts().length;
    paste({ files: [png("cat.png")] });
    await vi.waitFor(() => expect(newToast(seen)?.kind).toBe("success"));
    view.destroy();
    open("one.typ", "", "main.typ");
    paste({ files: [png("dog.png")] });
    await vi.waitFor(() => expect(newToast(seen)?.title).toBe("Saved figures/dog.png"));
    expect(newToast(seen)?.kind).toBe("success");
  });

  it("is left alone when there is text too, or no way to show it", async () => {
    open("main.tex", "");
    paste({ files: [png()], text: "from a document" });
    expect(text()).toBe("from a document");
    view.destroy();
    open("refs.bib", "");
    paste({ files: [png()] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(text()).toBe("");
    expect(memoryFs.list("/A")).toEqual(["main.tex"]);
  });
});

describe("cells on the clipboard", () => {
  const cells = "Name\tScore\r\nAda\t3\r\n";

  it("go in as text, with the offer of a table in their place", async () => {
    memoryFs.put("/A/main.tex", "\\usepackage{booktabs, xcolor}");
    open("chapter.tex", "Before. After.");
    cursorAfter("Before.");
    const seen = pendingToasts().length;
    paste({ text: cells, html: "<table></table>" });
    await Promise.resolve();
    expect(text()).toBe("Before.Name\tScore\nAda\t3\n After.");
    const toast = newToast(seen)!;
    expect(toast.actions!.map((a) => a.label)).toEqual(["Paste as table"]);

    // The offer holds while someone types elsewhere.
    view.dispatch({ changes: { from: 0, insert: "X " } });
    toast.actions![0].run();
    await vi.waitFor(() => expect(text()).toContain("tabular"));
    expect(text()).toMatch(/^X Before\.\n\\begin\{table\}[^]*\\toprule[^]*\\end\{table\}\n After\.$/);
    expect(text()).not.toContain("\t");
    undo(view);
    expect(text()).toBe("X Before.Name\tScore\nAda\t3\n After.");
  });

  it("become a table whatever else happens in the editor meanwhile", async () => {
    open("main.tex", "");
    const seen = pendingToasts().length;
    paste({ text: cells, html: "<table></table>" });
    await Promise.resolve();
    newToast(seen)!.actions![0].run();
    // Such as problems from a language server, or more typing.
    view.dispatch({ effects: StateEffect.appendConfig.of([]) });
    view.dispatch({ changes: { from: 0, insert: "X" } });
    await vi.waitFor(() => expect(text()).toContain("tabular"));
    expect(text()).toMatch(/^X\n\\begin\{table\}/);
    expect(text()).not.toContain("\t");
  });

  it("offer nothing for ordinary text", async () => {
    open("main.tex", "");
    const seen = pendingToasts().length;
    paste({ text: "two\nlines" });
    await Promise.resolve();
    expect(text()).toBe("two\nlines");
    expect(newToast(seen)).toBeUndefined();
  });

  it("become a table at once when asked for by name", async () => {
    open("main.typ", "", "main.typ");
    clipboard.text = "a\tb";
    await pasteAsTable(view);
    expect(text()).toContain("[a], [b],");
    const seen = pendingToasts().length;
    clipboard.text = "nothing";
    await pasteAsTable(view);
    expect(newToast(seen)!.title).toBe("No table cells to paste");
  });
});

describe("a dropped picture", () => {
  const project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" } as const;

  beforeEach(async () => {
    const ipc = await import("~/ipc");
    vi.spyOn(ipc, "importFilesIntoProject").mockImplementation(async (root, dir, [source]) => {
      memoryFs.put(`${root}/${dir}/${source.split("/").pop()}`, "x");
      return [`${dir}/${source.split("/").pop()}`];
    });
    vi.spyOn(ipc, "renameProjectFile").mockImplementation(async (root, from, to) => {
      if (memoryFs.has(`${root}/${to}`)) throw `destination already exists: ${to}`;
      await memoryFs.rename(`${root}/${from}`, `${root}/${to}`);
    });
  });

  it("gets a name that LaTeX can read, every time", async () => {
    expect(await importPictures(project, ["/downloads/50% done.png"])).toEqual([
      "figures/50- done.png",
    ]);
    expect(await importPictures(project, ["/downloads/50% done.png"])).toEqual([
      "figures/50- done-2.png",
    ]);
    expect(await importPictures(project, ["/downloads/%.png"])).toEqual(["figures/picture.png"]);
    expect(memoryFs.list("/A")).toEqual([
      "figures/50- done-2.png",
      "figures/50- done.png",
      "figures/picture.png",
      "main.tex",
    ]);
  });

  it("leaves the name of the folder alone", async () => {
    memoryFs.put("/A/R&D/main.tex", "");
    const inFolder = { ...project, rootFile: "R&D/main.tex" };
    expect(await importPictures(inFolder, ["/downloads/cat.png"])).toEqual(["R&D/figures/cat.png"]);
    expect(await importPictures(inFolder, ["/downloads/a#b.png"])).toEqual(["R&D/figures/a-b.png"]);
  });
});

it("selects the caption, and not a file that is called the same", () => {
  const project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" } as const;
  for (const [lang, file] of [["markdown", "a.md"], ["latex", "a.tex"], ["typst", "a.typ"]] as const) {
    const { text, select } = figuresMarkup(lang, project, file, ["figures/Caption.png"]);
    const [from, to] = select!;
    expect(text.slice(from - 1, to + 1)).toMatch(/^[[{]Caption[\]}]$/);
  }
});

describe("a picture or table while the cursor is in a figure", () => {
  it.each([
    ["main.tex", "\\end{figure}\n\n\\begin{figure}", "\\end{figure}\n\n\\begin{table}"],
    ["main.typ", "\n)\n\n#figure(\n  image", "\n)\n\n#figure(\n  table"],
    ["notes.md", "a.png)\n\n![", "b.png)\n\n| Name"],
  ])("goes below that figure in %s", async (file, second, third) => {
    open(file, "", file === "notes.md" ? "main.tex" : file);
    paste({ files: [png("a.png")] });
    await vi.waitFor(() => expect(text()).toContain("a.png"));
    // The caption of the first one is still selected, to be typed over.
    paste({ files: [png("b.png")] });
    await vi.waitFor(() => expect(text()).toContain("b.png"));
    expect(text()).toContain(second);
    expect(text().match(/Caption/g)).toHaveLength(2);
    expect(view.state.selection.main.from).toBe(text().lastIndexOf("Caption"));

    // With a caption, and cells that first went into it as text.
    view.dispatch(view.state.replaceSelection("Mine "));
    const seen = pendingToasts().length;
    paste({ text: "Name\tn\nx\t1", html: "<table></table>" });
    await Promise.resolve();
    newToast(seen)!.actions![0].run();
    await vi.waitFor(() => expect(text()).not.toContain("\t"));
    expect(text()).toContain(third);
    expect(text()).toMatch(/[[{]Mine [\]}]/);
    undo(view);
    expect(text()).toContain("Mine Name\tn\nx\t1");
  });

  it("replaces a figure that is selected as a whole", () => {
    const figure = "\\begin{figure}\nA\n\\end{figure}";
    open("main.tex", figure);
    insertBlock(view, { text: "BLOCK" }, 0, figure.length);
    expect(text()).toBe("BLOCK");
  });
});

it("keeps an empty line for the block itself", () => {
  open("main.tex", "one\n\ntwo");
  insertBlock(view, { text: "BLOCK" }, 4, 4);
  expect(getActiveEditorView()!.state.doc.toString()).toBe("one\nBLOCK\ntwo");
});
