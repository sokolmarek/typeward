import { history } from "@codemirror/commands";
import { foldedRanges } from "@codemirror/language";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { folding } from "~/lib/editing/folding";
import { openFile, resetTabs } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { editorSettings, setEditorSettings } from "~/stores/settings-store";
import { bootCoreCommands } from "./boot";
import { handleKeydown } from "./keyboard";
import { commands } from "./registry";

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    saveSettings: async () => undefined,
    gitAvailable: () => false,
  }),
);

// jsdom has no layout, and the view measures itself after a change.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const DOC = "\\section{A}\none cat\ntwo cat\n\\section{B}\ncat";

// A command loads these when it runs. Loaded here, that takes no time.
beforeAll(() =>
  Promise.all([import("@codemirror/search"), import("~/lib/editing/several-cursors")]),
);

let view: EditorView;
/** Press a key in the editor and wait for the command, which loads its code. */
const press = async (init: KeyboardEventInit): Promise<void> => {
  const event = new KeyboardEvent("keydown", { ctrlKey: true, ...init });
  Object.defineProperty(event, "target", { value: view.contentDOM });
  handleKeydown(event, commands());
  await new Promise((r) => setTimeout(r, 20));
};
const selected = (): string[] =>
  view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to));

describe("commands on the source", () => {
  beforeEach(() => {
    bootCoreCommands();
    resetTabs();
    openFile({ path: "/p/a.tex", relPath: "a.tex", content: DOC, dirty: false });
    setEditorSettings({ ...editorSettings(), keybindings: "none", visualModeLatex: false });
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: DOC.indexOf("cat") },
        extensions: [EditorState.allowMultipleSelections.of(true), folding("latex")],
      }),
    });
    setActiveEditorView(view);
  });

  it("select the next and then all occurrences of a word", async () => {
    await press({ key: "d" });
    expect(selected()).toEqual(["cat"]);
    await press({ key: "d" });
    expect(selected()).toEqual(["cat", "cat"]);
    await press({ key: "L", shiftKey: true });
    expect(selected()).toEqual(["cat", "cat", "cat"]);
  });

  it("take back a change and make it again", async () => {
    const run = (id: string) => commands().find((c) => c.id === `editor.${id}`)!.run();
    view.dispatch({ effects: StateEffect.appendConfig.of(history()) });
    view.dispatch({ changes: { from: 0, insert: "new " }, userEvent: "input.type" });
    await run("undo");
    expect(view.state.doc.toString()).toBe(DOC);
    await run("redo");
    expect(view.state.doc.toString()).toBe(`new ${DOC}`);
  });

  it("fold and unfold", async () => {
    await press({ key: "{", code: "BracketLeft", shiftKey: true });
    expect(foldedRanges(view.state).size).toBe(1);
    await press({ key: "}", code: "BracketRight", shiftKey: true });
    expect(foldedRanges(view.state).size).toBe(0);
    await press({ key: "[", code: "BracketLeft", altKey: true });
    expect(foldedRanges(view.state).size).toBe(2);
    await press({ key: "]", code: "BracketRight", altKey: true });
    expect(foldedRanges(view.state).size).toBe(0);
  });

  it("leave keys to Vim that Vim uses, and visual editing alone", async () => {
    setEditorSettings({ ...editorSettings(), keybindings: "vim" });
    await press({ key: "d" });
    expect(selected()).toEqual([""]);

    setEditorSettings({ ...editorSettings(), keybindings: "none", visualModeLatex: true });
    await press({ key: "[", code: "BracketLeft", altKey: true });
    expect(foldedRanges(view.state).size).toBe(0);
  });
});
