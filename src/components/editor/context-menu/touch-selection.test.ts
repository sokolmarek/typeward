import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import { selectForTouchMenu } from "./touch-selection";

let view: EditorView | undefined;
const editor = (doc: string): EditorView => {
  view = new EditorView({ state: EditorState.create({ doc }), parent: document.body });
  return view;
};
const selected = (v: EditorView): string => {
  const { from, to } = v.state.selection.main;
  return v.state.sliceDoc(from, to);
};
const select = (node: Node, from: number, to: number): void =>
  getSelection()!.setBaseAndExtent(node, from, node, to);

afterEach(() => {
  view?.destroy();
  document.body.replaceChildren();
});

it("takes over the word that a long press selected in the page", () => {
  const v = editor("first line\nsecond word here");
  select(v.contentDOM.querySelectorAll(".cm-line")[1].firstChild!, 7, 11);
  selectForTouchMenu(v, 20);
  expect(selected(v)).toBe("word");
});

it("selects the word under the finger when the page selected none", () => {
  const v = editor("first line\nsecond word here");
  getSelection()!.removeAllRanges();
  selectForTouchMenu(v, 20);
  expect(selected(v)).toBe("word");
});

it("keeps a longer selection that the finger is on, and only that one", () => {
  const v = editor("one two three four");
  getSelection()!.removeAllRanges();
  v.dispatch({ selection: { anchor: 0, head: 13 } });
  selectForTouchMenu(v, 5);
  expect(selected(v)).toBe("one two three");
  selectForTouchMenu(v, 16);
  expect(selected(v)).toBe("four");
});

it("keeps the selection when something outside the text is selected", () => {
  const v = editor("some text");
  v.dispatch({ selection: { anchor: 0, head: 4 } });
  const other = document.createElement("p");
  other.textContent = "elsewhere";
  document.body.append(other);
  select(other.firstChild!, 0, 9);
  selectForTouchMenu(v, 2);
  expect(v.state.selection.main.to).toBe(4);
});
