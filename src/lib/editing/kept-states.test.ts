import { history, undo, undoDepth } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { editOpenText, keepState, keptState, setLiveView } from "./kept-states";
import { fileText, lineEndingsOf } from "./line-endings";
import { rememberCursor } from "~/stores/editor-view-store";

let seq = 0;
const newPath = () => `/A/${++seq}.tex`;
const edits = [
  { from: 0, to: 3, insert: "two" },
  { from: 5, to: 8, insert: "three" },
];

const views: EditorView[] = [];
function mount(path: string, text: string, extra: Extension = []): EditorView {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: text.replaceAll("\r\n", "\n"),
      extensions: [history(), lineEndingsOf(() => text), extra],
    }),
  });
  views.push(view);
  setLiveView(path, view);
  return view;
}
afterEach(() => views.splice(0).forEach((v) => v.destroy()));

/** The editor that a tab gets when the user turns to it. */
function reopen(path: string, text: string): EditorView {
  const kept = keptState(path, text, [history(), lineEndingsOf(() => text)]);
  if (!kept) throw new Error("no state was kept");
  const view = new EditorView({ state: kept.state });
  views.push(view);
  return view;
}

describe("editing the text of an open file", () => {
  it("is one step to undo in an editor on screen, apart from what was typed before", () => {
    const path = newPath();
    const view = mount(path, "one, one");
    view.dispatch({ changes: { from: 8, insert: "!" }, userEvent: "input.type" });
    expect(editOpenText(path, "one, one!", edits)).toBe("two, three!");
    view.dispatch({ changes: { from: 11, insert: "?" }, userEvent: "input.type" });
    undo(view);
    expect(view.state.doc.toString()).toBe("two, three!");
    undo(view);
    expect(view.state.doc.toString()).toBe("one, one!");
    undo(view);
    expect(view.state.doc.toString()).toBe("one, one");
  });

  it("is one step to undo in a tab that has no editor yet", () => {
    const path = newPath();
    rememberCursor(path, 1, 5);
    const after = editOpenText(path, "one, one", edits)!;
    expect(after).toBe("two, three");
    const view = reopen(path, after);
    expect(view.state.selection.main.head).toBe(4);
    undo(view);
    expect(view.state.doc.toString()).toBe("one, one");
  });

  it("keeps the earlier undo steps of a tab whose editor is gone", () => {
    const path = newPath();
    const view = mount(path, "one, on");
    view.dispatch({ changes: { from: 7, insert: "e" }, userEvent: "input.type" });
    keepState(path, view.state, 120);
    setLiveView(path, null, view);
    const after = editOpenText(path, "one, one", edits)!;
    const again = reopen(path, after);
    expect(keptState(path, after, [])?.scrollTop).toBe(120);
    expect(undoDepth(again.state)).toBe(2);
    undo(again);
    undo(again);
    expect(again.state.doc.toString()).toBe("one, on");
  });

  it("keeps the line endings of the file", () => {
    const path = newPath();
    const text = "one\r\none\r\n";
    const second = [{ from: 4, to: 7, insert: "a\nb" }];
    expect(editOpenText(path, text, second)).toBe("one\r\na\r\nb\r\n");
    const view = mount(newPath(), text);
    setLiveView("/A/live.tex", view);
    editOpenText("/A/live.tex", text, second);
    expect(fileText(view.state)).toBe("one\r\na\r\nb\r\n");
  });

  it("changes exactly what was asked, whatever the editor does to typing", () => {
    const path = newPath();
    const widen = EditorState.transactionFilter.of((tr) =>
      tr.docChanged ? [{ changes: { from: 0, to: tr.startState.doc.length } }] : tr,
    );
    mount(path, "one, one", widen);
    expect(editOpenText(path, "one, one", edits)).toBe("two, three");
  });

  it("refuses when the editor has another text", () => {
    const path = newPath();
    const view = mount(path, "one, one, newer");
    expect(editOpenText(path, "one, one", edits)).toBeNull();
    expect(view.state.doc.toString()).toBe("one, one, newer");
  });

  it("selects the new text when it is to be seen", () => {
    const path = newPath();
    const view = mount(path, "one, one");
    editOpenText(path, "one, one", [edits[1]], true);
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("three");
  });

  it("is not taken off by an older editor of the same file that closes late", () => {
    const path = newPath();
    const old = mount(path, "one, one");
    const now = mount(path, "one, one");
    setLiveView(path, null, old);
    editOpenText(path, "one, one", edits);
    expect(now.state.doc.toString()).toBe("two, three");
  });
});
