import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import { adoptPageSelection } from "./touch-selection";

let view: EditorView | undefined;
const editor = (doc: string): EditorView => {
  view = new EditorView({ state: EditorState.create({ doc }), parent: document.body });
  return view;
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
  adoptPageSelection(v);
  const { from, to } = v.state.selection.main;
  expect(v.state.sliceDoc(from, to)).toBe("word");
});

it("keeps the selection when something outside the text is selected", () => {
  const v = editor("some text");
  v.dispatch({ selection: { anchor: 0, head: 4 } });
  const other = document.createElement("p");
  other.textContent = "elsewhere";
  document.body.append(other);
  select(other.firstChild!, 0, 9);
  adoptPageSelection(v);
  expect(v.state.selection.main.to).toBe(4);
});
