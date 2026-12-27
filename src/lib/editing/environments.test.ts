import { closeBrackets } from "@codemirror/autocomplete";
import { defaultKeymap, history, undo } from "@codemirror/commands";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { environments } from "./environments";

// jsdom has no layout, and scrolling to the cursor asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

/** An editor on `doc`, with the cursor where the "|" is. */
const open = (doc: string) => {
  const cursor = doc.indexOf("|");
  return new EditorView({
    state: EditorState.create({
      doc: doc.replace("|", ""),
      selection: { anchor: cursor },
      extensions: [
        history(),
        closeBrackets(),
        environments({ close: true, highlight: true }),
        keymap.of(defaultKeymap),
        StreamLanguage.define(stex),
      ],
    }),
  });
};

/** Type like a keyboard does: every character goes past the input handlers. */
const type = (view: EditorView, text: string): void => {
  for (const ch of text) {
    if (ch === "\n") {
      runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Enter" }), "editor");
      continue;
    }
    const { from, to } = view.state.selection.main;
    const insert = () => view.state.replaceSelection(ch);
    const handled = view.state
      .facet(EditorView.inputHandler)
      .some((h) => h(view, from, to, ch, insert as never));
    if (!handled) view.dispatch(insert(), { userEvent: "input.type" });
  }
};

/** The document with the cursor in it. */
const read = (view: EditorView): string => {
  const { head } = view.state.selection.main;
  return `${view.state.sliceDoc(0, head)}|${view.state.sliceDoc(head)}`;
};

const typed = (doc: string, text: string): string => {
  const view = open(doc);
  type(view, text);
  return read(view);
};

describe("closing an environment", () => {
  it("adds the end with the brace, at the same indent", () => {
    expect(typed("  |", "\\begin{itemize}")).toBe("  \\begin{itemize}|\n  \\end{itemize}");
    expect(typed("|", "\\begin{tabular}{l|p{3cm}}\na")).toBe(
      "\\begin{tabular}{l|p{3cm}}\n  a|\n\\end{tabular}",
    );
  });

  it("does so for Enter behind the name too", () => {
    expect(typed("|", "\\begin{itemize\n")).toBe("\\begin{itemize}\n  |\n\\end{itemize}");
    expect(typed("|", "\\begin{verbatim\n")).toBe("\\begin{verbatim}\n|\n\\end{verbatim}");
  });

  it("is undone in one step, and the name stays", () => {
    const view = open("|");
    type(view, "\\begin{itemize}");
    type(view, "x");
    undo(view);
    expect(view.state.doc.toString()).toBe("\\begin{itemize}\n\\end{itemize}");
    undo(view);
    expect(view.state.doc.toString()).toBe("\\begin{itemize}");
  });

  it("closes the inner one of two with the same name", () => {
    expect(typed("\\begin{a}\n|\n\\end{a}", "\\begin{a}")).toBe(
      "\\begin{a}\n\\begin{a}|\n\\end{a}\n\\end{a}",
    );
  });

  it("never adds an end that is there already", () => {
    expect(typed("\\begin{a|\nx\n\\end{a}", "}")).toBe("\\begin{a}|\nx\n\\end{a}");
    expect(typed("|\nx\n\\end{a}", "\\begin{a}")).toBe("\\begin{a}|\nx\n\\end{a}");
  });

  it("leaves comments, listings and a line with more text alone", () => {
    expect(typed("% |", "\\begin{a}")).toBe("% \\begin{a}|");
    expect(typed("\\begin{verbatim}\n|\n\\end{verbatim}", "\\begin{a}")).toBe(
      "\\begin{verbatim}\n\\begin{a}|\n\\end{verbatim}",
    );
    expect(typed("| x \\end{b}", "\\begin{a}")).toBe("\\begin{a}| x \\end{b}");
  });
});

describe("renaming an environment", () => {
  const DOC = "\\begin{equation}\nx\n\\begin{a}\n\\end{a}\n\\end{equation}";

  it("renames the other half with it, as one step to undo", () => {
    const view = open(DOC.replace("equation}", "equation|}"));
    type(view, "*");
    expect(read(view)).toBe(
      "\\begin{equation*|}\nx\n\\begin{a}\n\\end{a}\n\\end{equation*}",
    );
    undo(view);
    expect(view.state.doc.toString()).toBe(DOC);

    const end = DOC.lastIndexOf("equation");
    view.dispatch({
      changes: { from: end, to: end + 8, insert: "align" },
      selection: { anchor: end + 5 },
      userEvent: "input.paste",
    });
    expect(read(view)).toBe("\\begin{align}\nx\n\\begin{a}\n\\end{a}\n\\end{align|}");
  });

  it("does not touch the one around it while a longer name is typed", () => {
    expect(typed("\\begin{align}\n|\n\\end{align}", "\\begin{aligned}")).toBe(
      "\\begin{align}\n\\begin{aligned}|\n\\end{aligned}\n\\end{align}",
    );
    expect(
      typed("\\begin{align}\n\\begin{aligned}\n|\n\\end{align}", "\\end{aligned}"),
    ).toBe("\\begin{align}\n\\begin{aligned}\n\\end{aligned}|\n\\end{align}");
  });
});

describe("the pair at the cursor", () => {
  it("is marked on both ends", () => {
    const view = open("\\begin{a}\n\\begin{b}|\n\\end{b}\n\\end{a}");
    document.body.append(view.dom);
    const marked = () =>
      [...view.contentDOM.querySelectorAll(".cm-matchingBracket")].map((e) => e.textContent);
    expect(marked().join(" ")).toBe("\\begin{b} \\end{b}");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    expect(marked().join(" ")).toBe("\\begin{a} \\end{a}");
    view.destroy();
  });
});
