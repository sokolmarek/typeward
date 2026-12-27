import { closeBrackets } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pendingToasts } from "~/lib/toast";
import { openFile, resetTabs } from "~/stores/editor-store";
import {
  insertAfterSelection,
  insertAtCursor,
  replaceRange,
  setActiveEditorView,
  typeText,
} from "~/stores/editor-view-store";
import { editorLayout, setEditorLayout } from "~/stores/ui-store";

// jsdom has no layout, and scrolling to the cursor asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const file = (name: string, content: string) => ({
  path: `/p/${name}`,
  relPath: name,
  content,
  dirty: false,
});
const viewOf = (doc: string, cursor = 0) =>
  new EditorView({ doc, selection: { anchor: cursor } });

describe("inserting while the editor is hidden", () => {
  beforeEach(() => {
    setActiveEditorView(null);
    resetTabs();
    setEditorLayout("preview");
  });

  it("brings the editor back and inserts at its cursor", async () => {
    openFile(file("a.tex", "one two"));
    expect(insertAtCursor("and ")).toBe(true);
    expect(editorLayout()).toBe("split");

    const view = viewOf("one two", 4);
    setActiveEditorView(view);
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("one and two");
  });

  it("does not put the text into another file", async () => {
    openFile(file("a.tex", "one"));
    replaceRange(0, 0, "zero ");
    openFile(file("b.tex", "two"));

    const view = viewOf("two");
    setActiveEditorView(view);
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("two");
  });

  it("says so when no file is open", () => {
    const before = pendingToasts().length;
    expect(insertAtCursor("x")).toBe(false);
    expect(pendingToasts().slice(before).map((t) => t.title)).toEqual([
      "Open a file first",
    ]);
  });
});

describe("inserting after the selection", () => {
  it("keeps what is selected", () => {
    openFile(file("a.tex", "one two three"));
    const view = new EditorView({ doc: "one two three", selection: { anchor: 7, head: 4 } });
    setActiveEditorView(view);
    expect(insertAfterSelection((before, after) => ` (${before}|${after})`)).toBe(true);
    expect(view.state.doc.toString()).toBe("one two (wo| t) three");
    setActiveEditorView(null);
    view.destroy();
  });
});

describe("typeText", () => {
  let view: EditorView | undefined;
  const open = (doc: string, anchor: number, head = anchor) => {
    view = new EditorView({
      state: EditorState.create({ doc, selection: { anchor, head }, extensions: [closeBrackets()] }),
    });
    setActiveEditorView(view);
    return view;
  };

  afterEach(() => {
    setActiveEditorView(null);
    view?.destroy();
  });

  it("replaces the selection and puts the cursor behind the text", () => {
    const v = open("a bcd e", 2, 5);
    typeText("\\");
    expect(v.state.doc.toString()).toBe("a \\ e");
    expect(v.state.selection.main.head).toBe(3);
  });

  it("closes a bracket like a typed one", () => {
    const v = open("", 0);
    typeText("{");
    expect(v.state.doc.toString()).toBe("{}");
    expect(v.state.selection.main.head).toBe(1);
    typeText("}");
    expect(v.state.doc.toString()).toBe("{}");
  });
});
