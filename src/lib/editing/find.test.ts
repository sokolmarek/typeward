import { findNext, getSearchQuery, openSearchPanel, replaceAll } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Find,
  closeFind,
  countMatches,
  currentFind,
  findInText,
  openFind,
  setFind,
} from "./find";

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const DOC = String.raw`\textbf{one} \ref{a}
\newpage \textbf{two}
Textbf \textbf{three}`;

let view: EditorView;
const open = (doc = DOC, cursor = 0) => {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, selection: { anchor: cursor }, extensions: findInText() }),
  });
  return view;
};
afterEach(() => view.destroy());

const query = (find: Partial<Find>): Find => ({
  search: "",
  replace: "",
  caseSensitive: false,
  wholeWord: false,
  regexp: false,
  ...find,
});
const selected = () => {
  const { from, to } = view.state.selection.main;
  return { from, text: view.state.sliceDoc(from, to) };
};

describe("the find panel of the editor", () => {
  const typeInPanel = (text: string) => {
    openSearchPanel(view);
    const field = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=search]")!;
    field.value = text;
    field.dispatchEvent(new Event("change", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  };

  it.each([String.raw`\textbf`, String.raw`\ref`, String.raw`\newpage`])("finds %s", (command) => {
    open();
    typeInPanel(command);
    expect(getSearchQuery(view.state).search).toBe(command);
    findNext(view);
    expect(selected().text).toBe(command);
  });
});

describe("the search of the tablet bar", () => {
  it("goes to the first match from the cursor, and stays there while one types on", () => {
    open(DOC, 20);
    openFind(view);
    setFind(view, query({ search: String.raw`\t` }));
    const first = selected().from;
    expect(first).toBe(DOC.indexOf(String.raw`\textbf{two}`));
    setFind(view, query({ search: String.raw`\textbf` }));
    expect(selected()).toEqual({ from: first, text: String.raw`\textbf` });
  });

  it("starts over at the top when nothing follows", () => {
    open(DOC, DOC.length);
    openFind(view, String.raw`\ref`);
    expect(selected().from).toBe(DOC.indexOf(String.raw`\ref`));
  });

  it("counts the matches and knows which one is selected", () => {
    open();
    openFind(view, "textbf");
    expect(countMatches(view.state)).toEqual({ count: 4, position: 1, more: false });
    findNext(view);
    expect(countMatches(view.state).position).toBe(2);
    setFind(view, { ...currentFind(view.state), caseSensitive: true });
    expect(countMatches(view.state).count).toBe(3);
  });

  it("has nothing to count for an expression that is not finished", () => {
    open();
    openFind(view);
    setFind(view, query({ search: "(text", regexp: true }));
    expect(countMatches(view.state)).toEqual({ count: 0, position: 0, more: false });
  });

  it("stops counting in a file with too many", () => {
    open("a".repeat(6000));
    openFind(view, "a");
    expect(countMatches(view.state)).toMatchObject({ count: 5000, more: true });
  });

  it("replaces with a command as it is written", () => {
    open(String.raw`\textbf{one}`);
    openFind(view);
    setFind(view, query({ search: String.raw`\textbf`, replace: String.raw`\textit` }));
    replaceAll(view);
    expect(view.state.doc.toString()).toBe(String.raw`\textit{one}`);
  });

  it("leaves the cursor behind the match", () => {
    open();
    openFind(view, String.raw`\ref`);
    closeFind(view);
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.selection.main.head).toBe(DOC.indexOf(String.raw`\ref`) + 4);
  });
});
