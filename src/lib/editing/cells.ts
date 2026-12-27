import type { FormattingLanguage } from "~/commands/format-actions";
import { escapeLatex, escapeTypst } from "./escape";

/** Markup to insert, and the placeholder in it to select. */
export interface Block {
  text: string;
  select?: [from: number, to: number];
}

export const CAPTION = "Caption";

/** `text` with the last thing in it that reads "Caption" as its placeholder. */
export const blockOf = (text: string): Block => {
  const at = text.lastIndexOf(CAPTION);
  return at < 0 ? { text } : { text, select: [at, at + CAPTION.length] };
};

const CELL_RE = /(?:"((?:[^"]|"")*)"(?=[\t\n]|$)|([^\t\n]*))([\t\n]|$)/y;

/**
 * The cells in text that a spreadsheet put on the clipboard, or null when it
 * is only text. `html` is what came with it, where a table settles the matter.
 */
export function cellsIn(text: string, html = ""): string[][] | null {
  text = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!text.includes("\t")) return null;
  const rows: string[][] = [[]];
  CELL_RE.lastIndex = 0;
  for (;;) {
    const [, quoted, bare, end] = CELL_RE.exec(text)!;
    const cell = quoted === undefined ? bare : quoted.replace(/""/g, '"');
    rows[rows.length - 1].push(cell.replace(/\s+/g, " ").trim());
    if (end === "\n") rows.push([]);
    else if (end !== "\t") break;
  }
  const columns = Math.max(...rows.map((row) => row.length));
  if (!/<table[\s>]/i.test(html)) {
    // Indented code has tabs as well, but not as many in every line.
    const even = rows.filter((row) => row.length === columns).length;
    if (rows.length < 2 || rows.some((row) => row[0] === "") || even < rows.length - 1) return null;
    if (even < rows.length && rows[rows.length - 1].length === columns) return null;
  }
  return rows.map((row) => [...row, ...Array<string>(columns - row.length).fill("")]);
}

const NUMBER_RE = /^[^\p{L}\d]*\d[\d\s.,'’]*(?:[eE][+-]?\d+)?\s*[^\p{L}\d]*$/u;

export function tableMarkup(
  lang: FormattingLanguage,
  rows: string[][],
  { booktabs }: { booktabs: boolean },
): Block {
  const isNumber = (cell: string): boolean => NUMBER_RE.test(cell);
  const header = rows.length > 1 && !rows[0].some(isNumber);
  const body = header ? rows.slice(1) : rows;
  const numeric = rows[0].map(
    (_, i) => body.some((row) => isNumber(row[i])) && body.every((row) => !row[i] || isNumber(row[i])),
  );

  if (lang === "markdown") {
    const line = (cells: string[]): string => `| ${cells.join(" | ")} |`;
    const cells = rows.map((row) => line(row.map((cell) => cell.replace(/[\\|]/g, "\\$&"))));
    // The first row is always the header there.
    cells.splice(1, 0, line(numeric.map((right) => (right ? "--:" : "---"))));
    return { text: cells.join("\n") };
  }

  if (lang === "typst") {
    const line = (row: string[]): string => row.map((cell) => `[${escapeTypst(cell)}]`).join(", ");
    return blockOf(
      [
        "#figure(",
        "  table(",
        `    columns: ${rows[0].length},`,
        `    align: (${numeric.map((right) => (right ? "right" : "left")).join(", ")}),`,
        ...(header ? [`    table.header(${line(rows[0])}),`] : []),
        ...body.map((row) => `    ${line(row)},`),
        "  ),",
        `  caption: [${CAPTION}],`,
        ")",
      ].join("\n"),
    );
  }

  const [top, middle, bottom] = booktabs
    ? ["\\toprule", "\\midrule", "\\bottomrule"]
    : ["\\hline", "\\hline", "\\hline"];
  const line = (row: string[]): string =>
    `${row
      .map(escapeLatex)
      .join(" & ")
      // Behind the end of a row, or a rule, these would belong to its command.
      .replace(/^[[*]/, "{$&}")} \\\\`;
  return blockOf(
    [
      "\\begin{table}[h]",
      "  \\centering",
      `  \\begin{tabular}{${numeric.map((right) => (right ? "r" : "l")).join("")}}`,
      `    ${top}`,
      ...(header ? [`    ${line(rows[0])}`, `    ${middle}`] : []),
      ...body.map((row) => `    ${line(row)}`),
      `    ${bottom}`,
      "  \\end{tabular}",
      `  \\caption{${CAPTION}}`,
      "\\end{table}",
    ].join("\n"),
  );
}
