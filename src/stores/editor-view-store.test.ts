import { closeBrackets } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { setActiveEditorView, typeText } from "./editor-view-store";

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

describe("typeText", () => {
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
