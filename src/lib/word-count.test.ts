import { describe, expect, it } from "vitest";
import { countWords, ProjectWords, type TextKind } from "./word-count";

const words = (kind: TextKind, text: string) => countWords(text, kind).words;
/** The words in the part of `text` between "«" and "»". */
const selected = (kind: TextKind, marked: string) => {
  const from = marked.indexOf("«");
  const to = marked.indexOf("»") - 1;
  return countWords(marked.replace(/[«»]/g, ""), kind, [{ from, to }]).words;
};

describe("words of a LaTeX file", () => {
  it("counts prose, headings and captions of the document body", () => {
    expect(
      words(
        "latex",
        String.raw`
\documentclass[11pt]{article}
\usepackage{graphicx} % not a word
\newcommand{\thing}[1]{some words here #1}
\title{My thesis}
\begin{document}
\maketitle
\section[Short]{A long heading} \label{sec:a}
Two words.
\begin{figure}[ht]
  \centering
  \includegraphics[width=0.5\linewidth]{figures/cat}
  \caption{A cat}
\end{figure}
\end{document}
Nothing after the end.
`,
      ),
    ).toBe(2 + 3 + 2 + 2);
  });

  it("leaves out math, comments, code, tables and references", () => {
    const counts: [string, number][] = [
      ["Let $x + y$ and \\(a b\\) hold.", 3],
      ["$$a b c$$ one \\[ d e \\] two", 2],
      ["one \\begin{align*} a &= b \\\\ c &= d \\end{align*} two", 2],
      ["one % two three\nfour 5\\% six", 4],
      ["\\begin{verbatim}\n\\end{x} % a b\n\\end{verbatim} one", 1],
      ["\\begin{comment} a b \\end{comment} one", 1],
      ["\\begin{tabular}{ll} a & b \\end{tabular} one", 1],
      ["\\begin{tikzpicture} \\node {a b}; \\end{tikzpicture} one", 1],
      ["see \\cite[p.~3]{knuth1984}, \\cref{fig:a} and \\verb|a b|", 2],
      ["\\href{https://a.b/c d}{the link} \\url{http://x.y}", 2],
      ["\\hyperref[sec:a]{the section} \\nameref{sec:a}", 2],
      ["\\captionsetup{font=small} one", 1],
      ["\\setmainfont{Libertinus Serif} one", 1],
      ["\\titleformat{\\section}{\\large}{\\thesection}{1em}{} one", 1],
      ["\\textcolor{red}{red words} \\todo{later on}", 2],
      ["\\newcommand{\\a}[2][x y]{b c} \\def\\d#1{e f} one", 1],
      ["\\vspace*{2 cm} one\\\\[2 ex] two", 2],
      ["\\begin{minipage}[t]{0.5\\linewidth} one \\end{minipage}", 1],
      ["\\begin{itemize} \\item[Term] text \\end{itemize}", 2],
    ];
    for (const [text, n] of counts) expect([text, words("latex", text)]).toEqual([text, n]);
  });

  it("takes a word as a reader does", () => {
    const counts: [string, number][] = [
      ["well-known don't 1984 e.g. (see)", 5],
      ["one---two three--four five~six", 6],
      ["\\textbf{bold}face {\\itshape sh}ape", 2],
      ["caf\\'e na\\\"{\\i}ve \\v{S}koda \\c{c}a \\'{e}t\\'e stra\\ss e", 6],
      ["hy\\-phen \\LaTeX{} \\gls{cpu}", 3],
      ["word\\footnote{A note.} next", 4],
      ["\\& \\$ -- .", 0],
      ["Příliš žluťoučký kůň", 3],
      ["日本語 text", 4],
    ];
    for (const [text, n] of counts) expect([text, words("latex", text)]).toEqual([text, n]);
  });

  it("gets through a file that is not finished", () => {
    for (const text of [
      "one $a b",
      "one \\textbf{two",
      "one \\begin{align} a b",
      "one \\begin{",
      "one \\cite{a",
      "one \\",
      "one \\verb",
      "one \\[ a b",
    ]) {
      expect([text, words("latex", text) >= 1]).toEqual([text, true]);
    }
    // A forgotten dollar must not swallow the rest of the chapter.
    expect(words("latex", "costs $5 here\n\ntwo words")).toBe(3);
  });

  it("counts what is selected, knowing what stands around it", () => {
    expect(selected("latex", "one «two three» four")).toBe(2);
    expect(selected("latex", "a «$x y$ two» b")).toBe(1);
    expect(selected("latex", "a $x + «y z» + b$ c")).toBe(0);
    expect(selected("latex", "% a «comment here»\n")).toBe(0);
    expect(selected("latex", "half«way there»")).toBe(2);
    const text = "one two\nthree four\nfive six";
    const second = [0, 1, 2].map((i) => {
      const from = [4, 14, 24][i];
      return { from, to: from + 3 };
    });
    expect(countWords(text, "latex", second).words).toBe(3);
  });
});

describe("words of a Typst file", () => {
  it("counts prose, headings and captions", () => {
    expect(
      words(
        "typst",
        `#import "lib.typ": note
#set page(header: [Not counted])
#let title(body) = {
  [neither is this #body]
}
#show heading: it => [nor this]
#show: article.with(title: [My thesis], authors: ("A B",))
= A heading <sec>
Two words.
#figure(
  table(columns: 2, [a], [b]),
  caption: [A cat],
) <fig>
`,
      ),
    ).toBe(2 + 2 + 2 + 2);
  });

  it("leaves out math, comments, code and references", () => {
    const counts: [string, number][] = [
      ["one $x + y$ two // three\nfour /* five /* six */ seven */ eight", 4],
      ["```py\na b\n``` one `c d` two", 2],
      ["see @fig:a and #ref(<b>)", 2],
      ["#emph[one]two *three* _four_", 3],
      ["#footnote[a note] #link(\"https://a.b\")[the link].", 4],
      ["#text(size: 12pt, fill: red)[one two] three", 3],
      ["1. first\n2. second\n- third\n+ fourth", 4],
      ["#if draft [one] else [two]\nthree", 3],
      ["\\#not \\$5", 2],
      ["https://typst.app/docs one", 2],
      ["[a [b] c] #block[d]", 4],
      ["#for x in xs {\n  [one]\n}\ntwo", 2],
      ["one#h(1em)two ~ three--four", 4],
      ["#{ let a = [one]; a }\n#lorem(50) two", 2],
    ];
    for (const [text, n] of counts) expect([text, words("typst", text)]).toEqual([text, n]);
  });

  it("gets through a file that is not finished", () => {
    for (const text of ["one #figure(", "one $a", "one ```a", "one #", "one /* a", "one #let", "one ]) }"]) {
      expect([text, words("typst", text) >= 1]).toEqual([text, true]);
    }
  });

  it("counts what is selected", () => {
    expect(selected("typst", "#f(a: «1)[two three]» four")).toBe(2);
    expect(selected("typst", "$a «b» c$")).toBe(0);
  });
});

it("counts Markdown without its markup, and plain text as it is", () => {
  expect(
    words(
      "markdown",
      "---\ntitle: a b\n---\n# A heading\n\n1. one [link text](http://a.b/c) ![no](d.png)\n\n```\na b\n```\n<!-- c d -->two <b>three</b>",
    ),
  ).toBe(2 + 1 + 2 + 2);
  // Math by the rules of the preview, which leaves prices alone.
  expect(words("markdown", "one $a + b$ two\n\n$$\nc d\n$$\nthree \\$4")).toBe(4);
  expect(words("markdown", "from $5 to $ 6, or $7\n\nthree$ words")).toBe(8);
  expect(words("plain", "a % b $c$\n3")).toBe(4);
});

describe("words of a project", () => {
  const project = (files: Record<string, string>) => {
    const reads: string[] = [];
    const counter = new ProjectWords(async (relPath) => {
      reads.push(relPath);
      return files[relPath] ?? null;
    });
    return { counter, reads, files };
  };

  it("follows the files that the main LaTeX file takes in", async () => {
    const { counter } = project({
      "book/main.tex": String.raw`\input{preamble}
\begin{document} one \input{ch/a} \include{ch/b.v2} % \input{ch/c}
\subfile{ch/s} \input{gone} \input{ch/a} \end{document}`,
      "book/preamble.tex": "words that are not printed",
      "book/ch/a.tex": "two three \\input{ch/deep}",
      "book/ch/b.v2.tex": "four",
      "book/ch/c.tex": "five",
      "book/ch/deep.tex": "six \\input{main}",
      "book/ch/s.tex":
        "\\documentclass[../main]{subfiles}\\begin{document} seven \\end{document}",
      "book/unused.tex": "eight",
    });
    expect(await counter.total("book/main.tex")).toBe(6);
  });

  it("follows Typst includes from the file they are in", async () => {
    const { counter } = project({
      "main.typ": 'one\n#include "ch/a.typ"\n// #include "ch/c.typ"',
      "ch/a.typ": 'two #include "b.typ"\n#include "/ch/c.typ"\n#include "../../outside.typ"',
      "ch/b.typ": "three",
      "ch/c.typ": "four",
    });
    expect(await counter.total("main.typ")).toBe(4);
  });

  it("prefers the open text and reads each file once until told that files changed", async () => {
    const { counter, reads, files } = project({
      "main.tex": "\\begin{document}\\input{a}\\input{b}\\end{document}",
      "a.tex": "one",
      "b.tex": "two",
    });
    const open = (relPath: string) => (relPath === "a.tex" ? "one more word" : undefined);
    expect(await counter.total("main.tex", open)).toBe(4);
    expect(await counter.total("main.tex", open)).toBe(4);
    expect(reads.sort()).toEqual(["b.tex", "main.tex"]);
    files["b.tex"] = "two three";
    counter.filesChanged();
    expect(await counter.total("main.tex", open)).toBe(5);
  });

  it("has no total without a main file", async () => {
    expect(await project({}).counter.total("main.tex")).toBeNull();
  });
});
