import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () =>
  // Recent symbols are a setting, saved a moment after the insertion.
  (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => {} }),
);

import type { FormattingLanguage } from "~/commands/format-actions";
import { renderMath } from "~/lib/editing/math-render";
import { insertSymbol } from "./insert";
import { findSymbols, SYMBOL_GROUPS, symbolSource, type MathSymbol } from "./symbols";

const ALL = SYMBOL_GROUPS.flatMap((group) => group.symbols);
const named = (latex: string): MathSymbol => {
  const symbol = ALL.find((s) => s.latex === latex);
  if (!symbol) throw new Error(`no ${latex}`);
  return symbol;
};
const found = (query: string, recent: MathSymbol[] = []): string[] =>
  findSymbols(query, recent).map((s) => s.latex);

describe("the table of symbols", () => {
  it("has every command once, with a name", () => {
    expect(new Set(ALL.map((s) => s.latex)).size).toBe(ALL.length);
    expect(ALL.filter((s) => !/^\S.*\S$/.test(s.words))).toEqual([]);
  });

  it("has only math that KaTeX can draw", () => {
    const math = ALL.filter((s) => !s.text);
    const broken = math.filter((s) => !renderMath(s.latex.replace("{}", "{x}"), false, {}));
    expect(broken.map((s) => s.latex)).toEqual([]);
  });
});

describe("finding a symbol", () => {
  it("takes a command, a Typst name, plain words or the character", () => {
    for (const query of ["\\leq", "leq", "lt.eq", "less than or equal", "≤", "<=", "at most"]) {
      expect(found(query)[0], query).toBe("\\leq");
    }
    expect(found("tensor product")[0]).toBe("\\otimes");
    expect(found("degree")).toEqual(expect.arrayContaining(["^\\circ", "\\textdegree"]));
  });

  it("finds every arrow by that word", () => {
    const arrows = SYMBOL_GROUPS.find((g) => g.label === "Arrows")!.symbols.map((s) => s.latex);
    const plain = arrows.filter((latex) => /arrow/.test(latex));
    expect(found("arrow")).toEqual(expect.arrayContaining(plain));
    expect(found("double right")[0]).toBe("\\Rightarrow");
  });

  it("tells capital letters apart", () => {
    expect(found("Gamma")[0]).toBe("\\Gamma");
    expect(found("gamma")[0]).toBe("\\gamma");
  });

  it("puts what was used lately first among equals", () => {
    expect(found("right arrow")[0]).toBe("\\rightarrow");
    expect(found("epsilon v")).toEqual(["\\varepsilon"]);
    const union = found("union");
    expect(union[0]).toBe("\\cup");
    expect(found("big", [named("\\bigoplus")])[0]).toBe("\\bigoplus");
  });

  it("finds nothing for nonsense", () => {
    expect(found("qwertz")).toEqual([]);
  });
});

/**
 * The document after inserting, with "|" for the cursor. In `marked`, "|" is
 * the cursor and "[" and "]" are the ends of a selection.
 */
function inserted(marked: string, lang: FormattingLanguage, ...symbols: MathSymbol[]): string {
  const cursor = marked.indexOf("|");
  const open = marked.indexOf("[");
  const selection =
    cursor >= 0
      ? EditorSelection.single(cursor)
      : EditorSelection.single(open, marked.indexOf("]") - 1);
  const doc = marked.replace(cursor >= 0 ? "|" : /[[\]]/g, "");
  let state = EditorState.create({ doc, selection });
  for (const symbol of symbols) state = state.update(insertSymbol(state, symbol, lang)).state;
  const { head } = state.selection.main;
  return `${state.sliceDoc(0, head)}|${state.sliceDoc(head)}`;
}

const alpha = named("\\alpha");
const leq = named("\\leq");
const beta = named("\\beta");
const hat = named("\\hat{}");

describe("inserting into LaTeX", () => {
  it("adds dollar signs only outside of math", () => {
    expect(inserted("the | value", "latex", alpha)).toBe("the $\\alpha$| value");
    expect(inserted("$x + |$", "latex", alpha)).toBe("$x + \\alpha|$");
    expect(inserted("$|$", "latex", alpha)).toBe("$\\alpha|$");
    expect(inserted("\\[ | \\]", "latex", alpha)).toBe("\\[ \\alpha| \\]");
    expect(inserted("\\begin{equation}\n  |\n\\end{equation}", "latex", alpha)).toBe(
      "\\begin{equation}\n  \\alpha|\n\\end{equation}",
    );
    expect(inserted("\\begin{IEEEeqnarray}{rCl}\n  a |\n\\end{IEEEeqnarray}", "latex", alpha)).toBe(
      "\\begin{IEEEeqnarray}{rCl}\n  a \\alpha|\n\\end{IEEEeqnarray}",
    );
    expect(inserted("\\begin{equation}\n  a\n\\end{equation}|", "latex", alpha)).toBe(
      "\\begin{equation}\n  a\n\\end{equation}$\\alpha$|",
    );
    expect(inserted("% $x|$", "latex", alpha)).toBe("% $x$\\alpha$|$");
    expect(inserted("|", "latex", alpha)).toBe("$\\alpha$|");
  });

  it("puts symbols after each other into one formula", () => {
    expect(inserted("so | holds", "latex", alpha, leq, beta)).toBe(
      "so $\\alpha\\leq\\beta$| holds",
    );
    expect(inserted("so |$x$", "latex", alpha)).toBe("so $\\alpha |x$");
    expect(inserted("\\$|$x$", "latex", leq)).toBe("\\$$\\leq |x$");
  });

  it("keeps a command apart from the letters behind it", () => {
    expect(inserted("$|x$", "latex", alpha)).toBe("$\\alpha |x$");
    expect(inserted("$|2$", "latex", alpha)).toBe("$\\alpha|2$");
  });

  it("goes around the selection, or waits for what it applies to", () => {
    expect(inserted("$[x] + y$", "latex", hat)).toBe("$\\hat{x}| + y$");
    expect(inserted("the [x] value", "latex", hat)).toBe("the $\\hat{x}$| value");
    expect(inserted("the [$x$] value", "latex", hat)).toBe("the $\\hat{x}$| value");
    expect(inserted("the | value", "latex", hat, alpha)).toBe("the $\\hat{\\alpha|}$ value");
    expect(inserted("$x$[ a]", "latex", alpha)).toBe("$x$$\\alpha$|");
  });

  it("writes text as text", () => {
    const copyright = named("\\copyright");
    expect(inserted("| 2026", "latex", copyright)).toBe("\\copyright{}| 2026");
    expect(inserted("$5$|", "latex", named("--"))).toBe("$5$--|");
    expect(inserted("$20|$", "latex", named("\\textdegree"))).toBe("$20\\mbox{\\textdegree}|$");
    expect(inserted("$20|$", "latex", named("\\%"))).toBe("$20\\%|$");
    expect(inserted("$x \\text{ if |}$", "latex", alpha)).toBe("$x \\text{ if $\\alpha$|}$");
  });
});

describe("inserting into Typst", () => {
  it("uses the names of Typst", () => {
    expect(inserted("the | value", "typst", leq)).toBe("the $lt.eq$| value");
    expect(inserted("the | value", "typst", hat)).toBe("the $hat(|)$ value");
    expect(inserted("$ | $", "typst", alpha)).toBe("$ alpha| $");
    expect(inserted("|", "typst", named("\\copyright"))).toBe("©|");
    expect(inserted("|", "typst", named("\\$"))).toBe("\\$|");
  });

  it("keeps names apart", () => {
    expect(inserted("$x|y$", "typst", alpha)).toBe("$x alpha |y$");
    expect(inserted("$|(x)$", "typst", alpha)).toBe("$alpha |(x)$");
    expect(inserted("a | b", "typst", alpha, leq, beta)).toBe("a $alpha lt.eq beta$| b");
    expect(inserted("$ x $|", "typst", alpha)).toBe("$ x alpha $|");
  });

  it("is not misled by what hides a dollar sign", () => {
    expect(inserted("costs \\$5 and |", "typst", alpha)).toBe("costs \\$5 and $alpha$|");
    expect(inserted("`$` and |", "typst", alpha)).toBe("`$` and $alpha$|");
    expect(inserted("a // $\n|", "typst", alpha)).toBe("a // $\n$alpha$|");
    expect(inserted("https://a.b $x + |$", "typst", alpha)).toBe("https://a.b $x + alpha|$");
    expect(inserted("$a$ and | and $b$", "typst", alpha)).toBe("$a$ and $alpha$| and $b$");
  });
});

describe("inserting into Markdown", () => {
  it("writes LaTeX in dollar signs, and characters as they are", () => {
    expect(inserted("the | value", "markdown", alpha)).toBe("the $\\alpha$| value");
    expect(inserted("$$\nx |\n$$", "markdown", alpha)).toBe("$$\nx \\alpha|\n$$");
    expect(inserted("|", "markdown", named("--"))).toBe("–|");
    expect(inserted("|", "markdown", named("~"))).toBe("&nbsp;|");
    expect(inserted("|", "markdown", named("\\#"))).toBe("\\#|");
  });

  it("does not take a price for math", () => {
    expect(inserted("costs $ 5 and | $", "markdown", alpha)).toBe("costs $ 5 and $\\alpha$| $");
    expect(inserted("$5 or | $6", "markdown", alpha)).toBe("$5 or $\\alpha$| $6");
    expect(inserted("$x + |$", "markdown", alpha)).toBe("$x + \\alpha|$");
  });
});

it("escapes in Markdown only what Markdown reads", () => {
  expect(symbolSource(named("\\%"), "markdown")).toBe("%");
  expect(symbolSource(named("\\_"), "markdown")).toBe("\\_");
});
