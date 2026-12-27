const LATEX: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
  // The default font encoding has other characters in these places.
  "<": "\\textless{}",
  ">": "\\textgreater{}",
  "|": "\\textbar{}",
  // The minus sign of spreadsheets, which pdfLaTeX does not know as text.
  "−": "$-$",
};

/** Plain text as LaTeX that prints the same. */
export const escapeLatex = (text: string): string =>
  text.replace(/[\\{}%&#_$^~<>|−]/g, (char) => LATEX[char] ?? `\\${char}`);

/** Plain text as Typst that prints the same. */
export const escapeTypst = (text: string): string =>
  text
    .replace(/[\\#$*_`<>@~[\]]|\/(?=[/*])/g, "\\$&")
    // At the start of a line these make a heading, a list or a term.
    .replace(/^(?:[=+\-/]+|\d+\.)(?=\s)/gm, (mark) => `${mark.slice(0, -1)}\\${mark.slice(-1)}`);
