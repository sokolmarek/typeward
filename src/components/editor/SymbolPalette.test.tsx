import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no layout.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

vi.mock("~/integrations/cloud/init", () => ({
  notifyLocalPathsChanged: () => {},
  notifyLocalSave: () => {},
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => undefined,
    readProjectTextFile: async (root, rel) => {
      const text = memoryFs.text(`${root}/${rel}`);
      if (text === null) throw "io error: file not found (os error 2)";
      return text;
    },
  });
});

import { EDITOR_COMMANDS } from "~/commands/editor-commands";
import { claimedBy } from "~/commands/keyboard";
import { setSymbolsOpen, symbolsOpen } from "~/commands/palette-store";
import { msg } from "~/i18n";
import { pendingToasts } from "~/lib/toast";
import { openFile, resetTabs, setProject } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { memoryFs } from "~/test/memory-fs";
import { SymbolPalette } from "./SymbolPalette";

let view: EditorView;
const text = () => view.state.doc.toString();

function open(relPath: string, content: string, cursor = content.length): void {
  resetTabs();
  const format = relPath.endsWith(".typ") ? "typst" : "latex";
  setProject({ rootPath: "/A", rootFile: relPath, format, name: "A" });
  memoryFs.put(`/A/${relPath}`, content);
  openFile({ path: `/A/${relPath}`, relPath, content, dirty: false });
  view = new EditorView({
    state: EditorState.create({ doc: content, selection: { anchor: cursor } }),
    parent: document.body,
  });
  setActiveEditorView(view);
  setSymbolsOpen(true);
  render(() => <SymbolPalette />);
}
const search = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Find a symbol" });
const type = (value: string) => fireEvent.input(search(), { target: { value } });
const press = (key: string) => fireEvent.keyDown(search(), { key });
/** The name of the symbol that Enter inserts. */
const chosen = () =>
  document
    .getElementById(search().getAttribute("aria-activedescendant")!)!
    .getAttribute("aria-label");

beforeEach(() => {
  localStorage.clear();
  memoryFs.reset();
});
afterEach(() => {
  cleanup();
  view.destroy();
  setActiveEditorView(null);
});

describe("the symbol palette", () => {
  it("inserts what was searched for with Enter, and hands the text back", () => {
    open("main.tex", "where x ");
    type("less than or eq");
    press("Enter");
    expect(text()).toBe("where x $\\leq$");
    expect(symbolsOpen()).toBe(false);
    expect(view.hasFocus).toBe(true);
  });

  it("writes the names of the open file's format", () => {
    open("main.typ", "where x ");
    type("≤");
    press("Enter");
    expect(text()).toBe("where x $lt.eq$");
  });

  it("stays open for several symbols when asked to, and remembers that", () => {
    open("main.tex", "");
    fireEvent.click(screen.getByRole("switch", { name: "Keep open" }));
    for (const word of ["alpha", "in", "real numbers"]) {
      type(word);
      press("Enter");
    }
    expect(text()).toBe("$\\alpha\\in\\mathbb{R}$");
    expect(symbolsOpen()).toBe(true);

    cleanup();
    view.destroy();
    open("main.tex", "");
    press("Enter");
    expect(symbolsOpen()).toBe(true);
  });

  it("takes the keyboard back from the text when it is asked for again", async () => {
    open("main.tex", "");
    fireEvent.click(screen.getByRole("switch", { name: "Keep open" }));
    type("alpha");
    view.focus();
    await EDITOR_COMMANDS.find((c) => c.id === "editor.insertSymbol")!.run();
    expect(document.activeElement).toBe(search());
    // Selected, so that typing starts a new search.
    expect(search().selectionEnd! - search().selectionStart!).toBe(5);
  });

  it("leaves the shortcuts of the editor working", () => {
    open("main.tex", "");
    const save = { id: "x", title: msg("X"), shortcut: "Mod+S", scope: "editor" as const, run: () => {} };
    let claim: unknown;
    const listen = (e: KeyboardEvent) => (claim = claimedBy(e, [save]));
    window.addEventListener("keydown", listen);
    fireEvent.keyDown(search(), { key: "s", ctrlKey: true });
    window.removeEventListener("keydown", listen);
    expect(claim).toBe(save);
  });

  it("starts with what was used last", () => {
    open("main.tex", "");
    type("nabla");
    press("Enter");
    cleanup();
    view.destroy();
    open("main.tex", "");
    const recent = screen.getByRole("group", { name: "Recently used" });
    expect(within(recent).getAllByRole("option")).toHaveLength(1);
    expect(chosen()).toBe("Nabla");
  });

  it("moves by rows and columns, across the groups", () => {
    open("main.tex", "");
    expect(chosen()).toBe("Alpha");
    press("ArrowRight");
    expect(chosen()).toBe("Beta");
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    // The last row of the Greek letters has two.
    expect(chosen()).toBe("Kappa variant");
    press("ArrowDown");
    expect(chosen()).toBe("Minus or plus");
    press("ArrowUp");
    expect(chosen()).toBe("Kappa variant");
    press("ArrowLeft");
    press("ArrowUp");
    expect(chosen()).toBe("Capital delta");
  });

  it("goes to a group from its button, and on from there with the arrow keys", () => {
    open("main.tex", "");
    type("alpha");
    const button = screen.getByRole("button", { name: "Arrows" });
    button.focus();
    fireEvent.click(button);
    expect(search().value).toBe("");
    expect(document.activeElement).toBe(search());
    expect(chosen()).toBe("Right arrow");
    press("ArrowRight");
    press("Enter");
    expect(text()).toBe("$\\leftarrow$");
  });

  it("names the package a symbol needs, and offers to load it", async () => {
    open("main.tex", "\\documentclass{article}\n\\begin{document}\n\n\\end{document}", 41);
    type("leqslant");
    expect(screen.getByText(/Needs the package\s+amssymb/)).toBeTruthy();
    press("Enter");
    await vi.waitFor(() =>
      expect(pendingToasts().at(-1)).toMatchObject({
        title: "Inserted less than or equal",
        actions: [{ label: "Add amssymb" }],
      }),
    );
  });

  it("says when nothing is found, and then inserts nothing", () => {
    open("main.tex", "x");
    type("qwertz");
    expect(screen.getByText(/No symbol has this name/)).toBeTruthy();
    press("Enter");
    expect(text()).toBe("x");
  });

  it("closes with Escape, and with the file it was for", () => {
    open("main.tex", "x");
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(symbolsOpen()).toBe(false);
    setSymbolsOpen(true);
    openFile({ path: "/A/a.bib", relPath: "a.bib", content: "", dirty: false });
    expect(symbolsOpen()).toBe(false);
  });
});
