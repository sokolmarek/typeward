import { describe, expect, it } from "vitest";
import { cellsIn, tableMarkup } from "./cells";

describe("cells copied from a spreadsheet", () => {
  it("are read with their line breaks and quotes", () => {
    expect(cellsIn("Name\tNote\r\nA\t\"two\r\nlines, \"\"quoted\"\"\"\r\n")).toEqual([
      ["Name", "Note"],
      ["A", 'two lines, "quoted"'],
    ]);
    expect(cellsIn("a\tb\nc\n")).toEqual([
      ["a", "b"],
      ["c", ""],
    ]);
    // A quote that is only a quote.
    expect(cellsIn('5" pipe\t"x" y\nb\tc')).toEqual([
      ['5" pipe', '"x" y'],
      ["b", "c"],
    ]);
  });

  it("are told apart from text and code", () => {
    for (const text of [
      "",
      "one line",
      "two\nlines",
      "\tindented\n\tcode",
      "if x:\n\treturn\ty",
      "a\tb\nno tab here\nc\td",
      "one\ttab",
    ]) {
      expect([text, cellsIn(text)]).toEqual([text, null]);
    }
    // A table on the clipboard settles it, down to a single row.
    expect(cellsIn("one\ttwo", "<table><tr><td>one</td></tr></table>")).toEqual([["one", "two"]]);
    expect(cellsIn("one", "<table><tr><td>one</td></tr></table>")).toBeNull();
  });
});

describe("a table from cells", () => {
  const rows = [
    ["Model", "Error", "Cost"],
    ["A_1 & co", "0.5", "$3"],
    ["#2 [x]", "−1,200", "4 %"],
  ];

  it("is LaTeX, with numbers to the right", () => {
    expect(tableMarkup("latex", rows, { booktabs: true }).text).toBe(
      String.raw`\begin{table}[h]
  \centering
  \begin{tabular}{lrr}
    \toprule
    Model & Error & Cost \\
    \midrule
    A\_1 \& co & 0.5 & \$3 \\
    \#2 [x] & $-$1,200 & 4 \% \\
    \bottomrule
  \end{tabular}
  \caption{Caption}
\end{table}`,
    );
    expect(tableMarkup("latex", rows, { booktabs: false }).text).not.toMatch(/rule\b/);
    // A bracket right behind a row's end would be taken for its option.
    expect(tableMarkup("latex", [["a", "b"], ["[1]", "c"]], { booktabs: false }).text).toContain(
      "{[}1] & c",
    );
    // So would a star, as in the note below a table of results.
    expect(tableMarkup("latex", [["a", "b"], ["* p", ""]], { booktabs: false }).text).toContain(
      "{*} p & ",
    );
  });

  it("prints every character of a cell in LaTeX", () => {
    const { text } = tableMarkup("latex", [["a<b>|c", "x^2~\\{y}"]], { booktabs: false });
    expect(text).toContain(
      "a\\textless{}b\\textgreater{}\\textbar{}c & x\\textasciicircum{}2\\textasciitilde{}\\textbackslash{}\\{y\\}",
    );
  });

  it("is Typst", () => {
    expect(tableMarkup("typst", rows, { booktabs: false }).text).toBe(
      String.raw`#figure(
  table(
    columns: 3,
    align: (left, right, right),
    table.header([Model], [Error], [Cost]),
    [A\_1 & co], [0.5], [\$3],
    [\#2 \[x\]], [−1,200], [4 %],
  ),
  caption: [Caption],
)`,
    );
  });

  it("is Markdown", () => {
    expect(tableMarkup("markdown", [["a|b", "c"], ["1", "2"]], { booktabs: false }).text).toBe(
      "| a\\|b | c |\n| --: | --: |\n| 1 | 2 |",
    );
  });

  it("has no header when the first row holds numbers", () => {
    const text = tableMarkup("latex", [["x", "1"], ["y", "2"]], { booktabs: true }).text;
    expect(text).not.toContain("\\midrule");
    expect(tableMarkup("typst", [["x", "1"], ["y", "2"]], { booktabs: true }).text).not.toContain(
      "header",
    );
  });

  it("marks the caption to type over", () => {
    for (const lang of ["latex", "typst"] as const) {
      const { text, select } = tableMarkup(lang, rows, { booktabs: true });
      expect(text.slice(...select!)).toBe("Caption");
    }
    // Markdown has none, and a cell is not one.
    const cells = [["Caption", "n"], ["x", "1"]];
    expect(tableMarkup("markdown", cells, { booktabs: false }).select).toBeUndefined();
  });
});
