import { describe, expect, it } from "vitest";
import { diagnosticHelp } from "./diagnostic-help";

const help = (message: string, context?: string) => diagnosticHelp({ message, context });

describe("diagnosticHelp", () => {
  // Messages as pdfTeX, Tectonic, BibTeX and Typst print them.
  it.each([
    ["LaTeX Error: File `tikz-cd.sty' not found.", "package tikz-cd is missing"],
    ["LaTeX Error: File `thesis.cls' not found.", "document class thesis is missing"],
    ["LaTeX Error: File `chapters/none.tex' not found.", "no file chapters/none.tex"],
    ["Package pdftex.def Error: File `none.png' not found: using draft setting.", "no file none.png"],
    ["Bibliography file not found: refs.bib", "no file refs.bib"],
    ["Package pdfpages Error: Cannot find file `nofile.pdf'.", "no file nofile.pdf"],
    ["Unable to load picture or PDF file 'bad.pdf'.", "TeX cannot read bad.pdf"],
    [
      "pdfTeX error: pdflatex.exe (file ./img/bad.pdf): xpdf: reading PDF image failed",
      "TeX cannot read img/bad.pdf",
    ],
    ["error:  (file bad.png) (pdf backend): reading image file failed", "TeX cannot read bad.png"],
    ["I can't write on file `main.pdf'.", "Another program has main.pdf open"],
    ['xdvipdfmx: Unable to open "main.pdf".', "Another program has main.pdf open"],
    [
      "The process cannot access the file because it is being used by another process. (os error 32)",
      "close it there",
    ],
    ["LaTeX Error: Environment align* undefined.", "\\usepackage{amsmath}"],
    ["LaTeX Error: Environment theorem undefined.", "\\newtheorem"],
    [
      "LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{enumerate}.",
      "itemize that starts on line 3 has to end with \\end{itemize}",
    ],
    [
      "LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{document}.",
      "line 3 is never closed: add \\end{itemize}",
    ],
    ["LaTeX Error: \\begin{document} ended by \\end{align}.", "\\end{align} has no \\begin{align}"],
    ["Missing $ inserted.", "between $ and $"],
    ["File ended while scanning use of \\textbf .", "after \\textbf is never closed"],
    ["Paragraph ended before \\textbf  was complete.", "after \\textbf is never closed"],
    // What TeX prints for \\textbf{, \\section{ and \\footnote{: the name of an inner macro.
    ["Paragraph ended before \\text@command was complete.", "A brace that opens here"],
    ["File ended while scanning use of \\@xdblarg.", "A brace that opens here"],
    ["File ended while scanning use of \\@footnotetext.", "A brace that opens here"],
    ["Emergency stop. (job aborted, no legal \\end found)", "without \\end{document}"],
    ["LaTeX Error: Command \\section already defined.", "\\section already exists"],
    ["LaTeX Error: Unicode character \u2264 (U+2264)", "definition for \u2264:"],
    ["Extra alignment tab has been changed to \\cr.", "more cells than the table has columns"],
    [
      "LaTeX Warning: Citation `nobody' on page 2 undefined on input line 5.",
      "no entry with the key nobody",
    ],
    ["Overfull \\hbox (15.2pt too wide) in paragraph at lines 4--5", "15.2\u00a0pt into the margin"],
    ["unclosed delimiter", "never closed"],
    ["unknown variable: foo", "called foo"],
    ["package not found (searched for @preview/nosuchpkg:0.1.0)", "no package @preview/nosuchpkg:"],
    ["file not found (searched at C:\\work\\none.png)", "no file at that path"],
    ["label `<missing>` does not exist in the document", "label <missing>"],
    ["unknown font family: nosuch font", "font nosuch font is not installed"],
  ])("explains %s", (message, part) => {
    expect(help(message)).toContain(part);
  });

  it("names the package of an undefined command", () => {
    const undefinedCommand = "Undefined control sequence.";
    expect(help(undefinedCommand, "\\centering \\includegraphics")).toBe(
      "\\includegraphics comes from the package graphicx: add \\usepackage{graphicx} before \\begin{document}.",
    );
    expect(help(undefinedCommand, "some \\textbf {x} \\alhpa")).toContain("does not know \\alhpa:");
    expect(help(undefinedCommand)).toContain("a command on this line");
  });

  it("does not send Tectonic users to a TeX distribution", () => {
    const message = "LaTeX Error: File `tikz-cd.sty' not found.";
    expect(help(message)).toContain("install it with your TeX distribution");
    expect(diagnosticHelp({ message }, true)).toBe(
      "Tectonic could not get the package tikz-cd: check its name, the internet connection, and that Compile offline is off in Settings, or add tikz-cd.sty to the project.",
    );
  });

  it("says that a font is not on the computer yet", () => {
    expect(
      help(
        'something bad happened inside xdvipdfmx; its output follows:, caused by: Cannot proceed without .vf or "physical" font for PDF output...',
      ),
    ).toContain("turn off Compile offline in Settings");
  });

  it("stays quiet when it has nothing to add", () => {
    expect(help("Something nobody has seen before.")).toBeNull();
    // The compiler's own hint says it already.
    expect(help("unknown variable: ab. Hint: try adding spaces between each letter.")).toBeNull();
    expect(help("LaTeX Font Info: Checking defaults")).toBeNull();
    // The same number means a locked file on Windows only.
    expect(help("Broken pipe (os error 32)")).toBeNull();
  });
});
