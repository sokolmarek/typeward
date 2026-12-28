import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no layout, and measuring the text asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({ ...fakeDisk.ipc, saveSettings: async () => undefined });
});

import { fakeDisk } from "~/test/fake-disk";
import { resetTabs, setProject } from "~/stores/editor-store";
import { mathAt, mathPreview } from "./math-preview";
import { macrosIn } from "./project-macros";

/** The math at "|", with its delimiters, or null. */
const found = (marked: string): string | null => {
  const pos = marked.indexOf("|");
  const doc = marked.replace("|", "");
  const state = EditorState.create({ doc, extensions: mathPreview() });
  const span = mathAt(state, pos);
  return span && doc.slice(span.from, span.to);
};

describe("the math at the cursor", () => {
  it("is found between any delimiters, from edge to edge", () => {
    expect(found("a $x|$ b")).toBe("$x$");
    expect(found("a |$x$ b")).toBe("$x$");
    expect(found("a $x$| b")).toBe("$x$");
    expect(found("a $$x\n|y$$ b")).toBe("$$x\ny$$");
    expect(found("a \\(x|\\) b")).toBe("\\(x\\)");
    expect(found("a \\[\n x| \\] b")).toBe("\\[\n x \\]");
    expect(found("a\n\\begin{align*}\n a &= |b \\\\\n\\end{align*}\nb")).toBe(
      "\\begin{align*}\n a &= b \\\\\n\\end{align*}",
    );
  });

  it("is not text, a comment, code or a price", () => {
    expect(found("$a$ te|xt $b$")).toBeNull();
    expect(found("% $x|$")).toBeNull();
    expect(found("costs \\$5 and 6|\\$")).toBeNull();
    expect(found("\\begin{verbatim}\necho $a|$b\n\\end{verbatim}")).toBeNull();
    expect(found("\\verb|".replace("|", "+") + "$a|$+")).toBeNull();
    expect(found("a $x\n\ny|$ b")).toBeNull();
    expect(found("\\begin{itemize}\n\\item a|\n\\end{itemize}")).toBeNull();
  });
});

it("reads the ways to define a command", () => {
  expect(
    macrosIn(String.raw`
\newcommand{\R}{\mathbb{R}}
\newcommand\eps{\varepsilon}
\renewcommand*{\vec}[1]{\mathbf{#1}} % \newcommand{\no}{x}
\providecommand{\norm}[1]{\left\lVert #1 \right\rVert}
\newcommand{\opt}[2][x]{#1 #2}
\DeclareMathOperator{\rank}{rank}
\DeclareMathOperator*{\argmin}{arg\,min}
\def\half{\frac{1}{2}}
\newcommand{\broken}{\frac{1}`),
  ).toEqual({
    "\\R": "\\mathbb{R}",
    "\\eps": "\\varepsilon",
    "\\vec": "\\mathbf{#1}",
    "\\norm": "\\left\\lVert #1 \\right\\rVert",
    "\\rank": "\\operatorname{rank}",
    "\\argmin": "\\operatorname*{arg\\,min}",
    "\\half": "\\frac{1}{2}",
  });
});

describe("the preview", () => {
  // Loaded by the first formula. On a busy computer that alone can take longer
  // than a test waits for the card.
  beforeAll(() => import("./math-render"));

  let view: EditorView;
  const edit = (doc: string): EditorView => {
    view = new EditorView({
      state: EditorState.create({ doc, extensions: mathPreview() }),
      parent: document.body,
    });
    view.focus();
    return view;
  };
  const shown = () => document.querySelector(".cm-math-preview .katex-html")?.textContent ?? null;
  const goTo = (text: string) =>
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + text.length } });
  const later = () => new Promise((resolve) => setTimeout(resolve, 200));

  beforeEach(() => {
    resetTabs();
    setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
    fakeDisk.reset({
      "main.tex":
        "\\usepackage{mine}\\input{macros}\\begin{document}\\input{one}\\end{document}",
      "macros.tex": "\\newcommand{\\R}{\\mathbb{R}}",
      "mine.sty": "\\DeclareMathOperator{\\rank}{rank}",
    });
  });
  afterEach(() => view.destroy());

  it("follows the cursor, with the commands of the whole project", async () => {
    edit("Let $x \\in \\R$ with $\\rank x$ and \\newcommand{\\here}{h} $\\here$ be.");
    goTo("$x");
    await vi.waitFor(() => expect(shown()).toBe("x∈R"));
    goTo("Let");
    expect(shown()).toBeNull();
    goTo("$\\rank");
    await vi.waitFor(() => expect(shown()).toMatch(/rank\s*x/));
    goTo("$\\here");
    await vi.waitFor(() => expect(shown()).toBe("h"));
  });

  it("comes up whatever else happens in the editor meanwhile", async () => {
    const slow = vi.spyOn(await import("~/ipc"), "readProjectTextFile");
    slow.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return "";
    });
    setProject({ rootPath: "/slow", rootFile: "main.tex", format: "latex", name: "B" });
    edit("$y$");
    goTo("$y");
    // Problems from a language server arrive while the project is read.
    const others = setInterval(() => view.dispatch({ effects: [] }), 5);
    try {
      await vi.waitFor(() => expect(shown()).toBe("y"));
      expect(slow).toHaveBeenCalled();
    } finally {
      clearInterval(others);
      slow.mockRestore();
    }
  });

  it("numbers nothing and leaves labels out", async () => {
    edit("\\begin{align}\n a &= b \\label{eq:a} \\\\\n c &= d\n\\end{align}");
    goTo("a &");
    await vi.waitFor(() => expect(shown()).toMatch(/^[\sa-d=\u200b]+$/));
  });

  it("shows nothing for math that is not finished or not known", async () => {
    edit("$\\frac{1}{$ and $\\unknown{x}$ and $y$");
    goTo("$\\frac");
    await later();
    expect(shown()).toBeNull();
    goTo("$\\unk");
    await later();
    expect(shown()).toBeNull();
    expect(document.body.textContent).not.toMatch(/error/i);
  });

  it("holds on to the last complete formula while the next one is typed", async () => {
    edit("$y$");
    goTo("$y");
    await vi.waitFor(() => expect(shown()).toBe("y"));
    view.dispatch(view.state.replaceSelection("^{"));
    await later();
    expect(shown()).toBe("y");
    view.dispatch(view.state.replaceSelection("2}"));
    await vi.waitFor(() => expect(shown()).toBe("y2"));
  });

  it("goes away with Escape until the cursor comes back", async () => {
    edit("$y$ and");
    goTo("$y");
    await vi.waitFor(() => expect(shown()).toBe("y"));
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(shown()).toBeNull();
    view.dispatch(view.state.replaceSelection("x"));
    await later();
    expect(shown()).toBeNull();
    goTo("and");
    goTo("$yx");
    await vi.waitFor(() => expect(shown()).toBe("yx"));
  });
});
