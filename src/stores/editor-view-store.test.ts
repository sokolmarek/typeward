import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it } from "vitest";
import { pendingToasts } from "~/lib/toast";
import { openFile, resetTabs } from "~/stores/editor-store";
import {
  insertAtCursor,
  replaceRange,
  setActiveEditorView,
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
