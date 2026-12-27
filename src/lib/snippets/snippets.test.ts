import {
  acceptCompletion,
  autocompletion,
  completionStatus,
  currentCompletions,
  startCompletion,
} from "@codemirror/autocomplete";
import { history, undo } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const disk = vi.hoisted(() => ({ snippets: [] as unknown[] }));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => undefined,
    readProjectTextFile: async () => "\\documentclass{article}\n",
    snippetsLoad: async () => ({ snippets: disk.snippets as never, problems: [] }),
  });
});

import { pendingToasts } from "~/lib/toast";
import type { Snippet } from "~/ipc";
import { openFile, resetTabs, setLastResult, setProject } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { editorSettings, setEditorSettings } from "~/stores/settings-store";
import { loadSnippets } from "~/stores/snippet-store";
import { refCiteCompletionExtension } from "~/lib/lsp/ref-cite-completion";
import { BUILTIN_SNIPPETS } from "./builtin";
import { snippetSupport } from "./completion";
import { insertSnippet } from "./insert";
import { toCodeMirrorSnippet } from "./template";

let view: EditorView;
/** An editor on `doc` with the cursor at the "|", or the text in "[[ ]]" selected. */
function open(doc: string, relPath = "main.tex", completion: Extension = autocompletion({ activateOnTypingDelay: 0, interactionDelay: 0 })): void {
  view?.destroy();
  resetTabs();
  const anchor = doc.search(/\||\[\[/);
  const head = doc.includes("]]") ? doc.indexOf("]]") - 2 : anchor;
  const text = doc.replace(/\||\[\[|\]\]/g, "");
  openFile({ path: `/A/${relPath}`, relPath, content: text, dirty: false });
  view = new EditorView({
    state: EditorState.create({
      doc: text,
      selection: { anchor, head },
      extensions: [
        snippetSupport(), completion, history(), EditorState.allowMultipleSelections.of(true),
      ],
    }),
    parent: document.body,
  });
  setActiveEditorView(view);
}
const text = () => view.state.doc.toString();
const selected = () => {
  const { from, to } = view.state.selection.main;
  return view.state.sliceDoc(from, to);
};
const type = (typed: string) =>
  view.dispatch(view.state.update(view.state.replaceSelection(typed), { userEvent: "input.type" }));
const press = (key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
};
/** What the list shows after typing, or after asking for it. */
const offered = async (asked = false) => {
  if (asked) startCompletion(view);
  await vi.waitFor(() => expect(completionStatus(view.state)).not.toBe("pending"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  return currentCompletions(view.state).map((c) => c.displayLabel);
};
const own = async (...snippets: Partial<Snippet>[]) => {
  disk.snippets = snippets.map((s, i) => ({
    id: `own-${i}`, name: "Mine", trigger: "", body: "x", format: "any", ...s,
  }));
  await loadSnippets();
};

beforeEach(async () => {
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
  setLastResult(null);
  setEditorSettings({ ...editorSettings(), autocomplete: true });
  await own();
});

describe("the text of a snippet", () => {
  const insert = (body: string, doc = "|") => {
    open(doc);
    insertSnippet(view, { id: "a", name: "A", trigger: "", body, format: "any" });
  };

  it("keeps every brace, backslash and dollar that marks no place", () => {
    for (const body of [
      "\\{ a \\} \\\\{b} #{c} ${d} ${{e}} ${f:g}",
      "$\\frac{1}{2}$ #set text(fill: red)\n\n  $ x^{2} $",
      "\\def\\x#1{#1}",
    ]) {
      insert(body);
      expect(text()).toBe(body);
      expect(view.state.selection.main.head).toBe(body.length);
    }
  });

  it("is filled in by number, and ends at ${0}", () => {
    insert("$${2:b}$ \\x{${1:a}}{${0}} ${2:b}");
    expect(text()).toBe("$b$ \\x{a}{} b");
    expect(selected()).toBe("a");
    type("one");
    press("Tab");
    expect(selected()).toBe("b");
    press("Tab");
    expect(view.state.selection.main.head).toBe(text().indexOf("{}") + 1);
    // Done: Tab leaves the editor again.
    expect(press("Tab")).toBe(false);
  });

  it("goes around the selection, with its lines indented to fit", () => {
    insert("\\begin{x}\n  ${selection}\n\\end{x}", "a\n  [[one\n    two\n\n  three\n]]b");
    expect(text()).toBe("a\n  \\begin{x}\n    one\n      two\n    \n    three\n  \\end{x}\nb");
    undo(view);
    expect(text()).toBe("a\n  one\n    two\n\n  three\nb");
  });

  it("takes a selection with braces as it is", () => {
    insert("\\footnote{${selection}}", "a [[\\textbf{b} ${1} ]]c");
    expect(text()).toBe("a \\footnote{\\textbf{b} ${1}} c");
  });

  it("has a place for the selection when there is none, in its turn", () => {
    insert("\\textcolor{${1:red}}{${selection}} ${2:c}");
    expect(selected()).toBe("red");
    press("Tab");
    expect(view.state.selection.main.head).toBe(text().indexOf("{}") + 1);
    press("Tab");
    expect(selected()).toBe("c");
  });

  it("does not replace a selection it has no place for", () => {
    insert("\\hline", "a [[b]] c");
    expect(text()).toBe("a b\\hline c");
  });
});

describe("a trigger", () => {
  it("is offered once it is complete, and expands", async () => {
    open("See t|");
    type("h");
    expect(await offered()).toEqual([]);
    type("m");
    expect(await offered()).toEqual(["thm"]);
    expect(acceptCompletion(view)).toBe(true);
    expect(text()).toBe("See \\begin{theorem}\n  \\label{thm:name}\n  \n\\end{theorem}");
    expect(selected()).toBe("name");
    undo(view);
    expect(text()).toBe("See thm");
  });

  it("expands with Tab without waiting for the list", () => {
    open("frc|");
    expect(press("Tab")).toBe(true);
    expect(text()).toBe("\\frac{}{}");
    open("no trigger|");
    expect(press("Tab")).toBe(false);
  });

  it("never fires inside a word or a name", async () => {
    for (const doc of [
      "logarithm|", "xfrc|", "frc|tion", "2frc|", "\\frc|", "\\begin{thm|}", "\\label{fig:fig|}",
      "\\ref{thm|}", "\\cite[p. 2]{a, thm|}", "re-frc|", "l'env|",
      // A letter with its accent as a character of its own.
      "caf\u0065\u0301frc|",
    ]) {
      open(doc, "main.tex", refCiteCompletionExtension());
      expect(press("Tab"), doc).toBe(false);
      expect(await offered(true), doc).toEqual([]);
    }
    for (const doc of ["(frc|)", "$frc|$", "{frc|}", "\\emph{frc|}", "x^{frc|", "+frc|"]) {
      open(doc);
      expect(press("Tab"), doc).toBe(true);
    }
  });

  it("is offered next to labels and keys too, where the list has sources of its own", async () => {
    open("thm|", "main.tex", refCiteCompletionExtension());
    expect(await offered(true)).toEqual(["thm"]);
    open("theo|");
    expect(await offered(true)).toEqual(["thm"]);
  });

  it("inserts what the format of the file needs", () => {
    for (const [relPath, start] of [
      ["a.typ", "#figure("], ["a.md", "![Description]"], ["a.tex", "\\begin{figure}"],
    ]) {
      open("fig|", relPath);
      press("Tab");
      expect(text().startsWith(start), relPath).toBe(true);
    }
    open("fig|", "refs.bib");
    expect(press("Tab")).toBe(false);
  });

  it("stays text with autocomplete off", async () => {
    setEditorSettings({ ...editorSettings(), autocomplete: false });
    open("thm|");
    expect(press("Tab")).toBe(false);
    expect(await offered(true)).toEqual([]);
  });

  it("does not start another snippet between the places of one", () => {
    open("env|");
    press("Tab");
    type("thm");
    press("Tab");
    expect(text()).toBe("\\begin{thm}\n  \n\\end{thm}");
  });
});

describe("snippets of the user", () => {
  it("come first, and take the place of a built-in one with the same trigger", async () => {
    await own({ trigger: "thm", body: "\\begin{satz}${0}\\end{satz}", format: "latex" });
    open("thm|");
    expect(await offered(true)).toEqual(["thm"]);
    press("Tab");
    expect(text()).toBe("\\begin{satz}\\end{satz}");
    open("thm|", "a.typ");
    expect(press("Tab")).toBe(false);
  });

  it("may start with any character, and are offered from the second one on", async () => {
    await own({ trigger: ";alpha", body: "\\alpha" }, { trigger: "->", body: "\\to" });
    open("x;|");
    expect(press("Tab")).toBe(false);
    type("a");
    expect(await offered()).toEqual([";alpha"]);
    open("a->|");
    press("Tab");
    expect(text()).toBe("a\\to");
  });
});

describe("the built-in snippets", () => {
  it("each have a trigger of their own in their format, and a valid text", () => {
    const seen = new Set<string>();
    for (const s of BUILTIN_SNIPPETS) {
      const key = `${s.format} ${s.trigger}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
      expect(s.trigger).toMatch(/^[a-z]{3,5}$/);
      expect(s.id).toMatch(/^[a-z-]+$/);
      expect(toCodeMirrorSnippet(s.body)).toMatch(/\$\{\d+/);
    }
  });

  it("say which package they need when the document lacks it", async () => {
    open("fig|");
    press("Tab");
    await vi.waitFor(() =>
      expect(pendingToasts().at(-1)).toMatchObject({
        title: "Inserted figure with caption and label",
        actions: [{ label: "Add graphicx" }],
      }),
    );
  });
});
