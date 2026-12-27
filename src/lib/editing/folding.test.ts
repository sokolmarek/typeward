import { foldedRanges } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import type { EditorLanguage } from "~/adapters/languages";
import { foldAll, foldAtCursor, folding, unfoldAll } from "./folding";

const open = (doc: string, language: EditorLanguage = "latex", cursor = 0) =>
  new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: cursor },
      extensions: folding(language),
    }),
  });

/** What is left to read, with an ellipsis where text is hidden. */
const shown = (view: EditorView): string => {
  const folds: [number, number][] = [];
  foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
    folds.push([from, to]);
  });
  let out = "";
  let at = 0;
  for (const [from, to] of folds.sort(([a], [b]) => a - b)) {
    if (from < at) continue;
    out += view.state.sliceDoc(at, from) + "…";
    at = to;
  }
  return out + view.state.sliceDoc(at);
};

/** Put the cursor behind the first `text` and fold there. */
const foldAt = (view: EditorView, text: string): string => {
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + text.length } });
  foldAtCursor(view);
  return shown(view);
};

const THESIS = String.raw`\begin{document}
\chapter{One}
Intro.
\section{A}
Text.
\begin{figure}[ht]
  \centering
  \caption{A cat}
\end{figure}
More.

\section{B}
Text.

\chapter{Two}
Text.
\end{document}`;

describe("folding LaTeX", () => {
  it("hides a section up to the next heading of its level", () => {
    expect(foldAt(open(THESIS), "More")).toBe(
      THESIS.replace(/A}[^]*More\./, "A}…"),
    );
  });

  it("hides a chapter with its sections, and the last one up to the end", () => {
    expect(foldAt(open(THESIS), "Intro")).toBe(THESIS.replace(/One}[^]*Text\.(?=\n\n\\chapter)/, "One}…"));
    expect(foldAt(open(THESIS), "{Two}")).toBe(THESIS.replace(/Two}\nText\./, "Two}…"));
  });

  it("hides the inside of an environment, then what is around it", () => {
    const view = open(THESIS);
    expect(foldAt(view, "centering")).toContain("\\begin{figure}[ht]…\\end{figure}\nMore.");
    foldAtCursor(view);
    expect(shown(view)).toBe(THESIS.replace(/A}[^]*More\./, "A}…"));
  });

  it("matches nested environments and passes over comments and listings", () => {
    const doc = String.raw`\begin{a}
% \end{a}
\begin{a}
x
\end{a}
\begin{verbatim}
\end{a}
% \end{verbatim}
y
\end{a}`;
    expect(foldAt(open(doc), "\\begin{a}")).toBe("\\begin{a}…\\end{a}");
  });

  it("offers nothing for an environment without an end or without lines in it", () => {
    for (const doc of ["\\begin{a}\nx\ny", "\\begin{a}\n\\end{a}", "\\begin{a}x\\end{a}\ny\nz"]) {
      expect(foldAt(open(doc), "\\begin{a}")).toBe(doc);
    }
  });

  it("offers nothing for the text of a listing", () => {
    const doc = String.raw`\begin{verbatim}
\section{A}
one
\end{verbatim}
two
three`;
    expect(foldAt(open(doc), "one")).toBe("\\begin{verbatim}…\\end{verbatim}\ntwo\nthree");
  });

  it("follows edits", () => {
    const view = open("\\section{A}\none\ntwo\n\\section{B}\nthree");
    view.dispatch({ changes: { from: view.state.doc.toString().indexOf("two"), insert: "\\section{C}\n" } });
    expect(foldAt(view, "one")).toBe("\\section{A}…\n\\section{C}\ntwo\n\\section{B}\nthree");
  });

  it("folds all levels at once and opens what a jump lands in", () => {
    const view = open(THESIS);
    foldAll(view);
    expect(shown(view)).toBe("\\begin{document}\n\\chapter{One}…\n\n\\chapter{Two}…\n\\end{document}");

    view.dispatch({ selection: { anchor: THESIS.indexOf("Intro") } });
    expect(shown(view)).toContain("Intro.\n\\section{A}…\n\n\\section{B}…");

    unfoldAll(view);
    expect(shown(view)).toBe(THESIS);
  });
});

describe("folding Typst", () => {
  it("hides sections and blocks", () => {
    const doc = `#set text(
  size: 11pt,
  lang: "en",
)
= One
Text (see https://a.b/(c).
#figure(
  table(
    [a], [b) // )
    ],
  ),
  caption: [A],
) <t>
== Two
Text.
= Three
End.`;
    const view = open(doc, "typst");
    expect(foldAt(view, "size")).toContain("#set text(…)\n= One");
    expect(foldAt(view, "caption")).toContain("#figure(…) <t>\n== Two");
    expect(foldAt(view, "= One")).toContain("= One…\n= Three");
  });
});
