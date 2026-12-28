import type { Diagnostic } from "~/adapters/types";

/**
 * One plain sentence for the errors writers meet most, shown under the
 * compiler's own message and never instead of it. An unknown message gets no
 * sentence: a wrong guess costs a reader more than none.
 */

/** Where the commands and environments come from that people use before they
 *  load the package. Only names that one package clearly owns. */
const PACKAGE_COMMANDS: Record<string, string> = {
  amsmath:
    "\\text \\dfrac \\tfrac \\binom \\eqref \\operatorname \\DeclareMathOperator \\intertext \\boldsymbol \\iint",
  amssymb:
    "\\mathbb \\mathfrak \\leqslant \\geqslant \\lesssim \\gtrsim \\varnothing \\square \\blacksquare \\therefore \\because \\nexists",
  amsthm: "\\theoremstyle \\newtheoremstyle \\qedhere",
  biblatex: "\\addbibresource \\printbibliography \\autocite \\textcite \\parencite \\footcite",
  bm: "\\bm",
  booktabs: "\\toprule \\midrule \\bottomrule \\cmidrule \\addlinespace",
  cleveref: "\\cref \\Cref \\crefrange \\crefname",
  csquotes: "\\enquote \\MakeOuterQuote",
  enumitem: "\\setlist \\newlist",
  fancyhdr: "\\fancyhf \\fancyhead \\fancyfoot",
  float: "\\newfloat \\floatstyle",
  fontspec: "\\setmainfont \\setsansfont \\setmonofont \\newfontfamily",
  geometry: "\\geometry \\newgeometry",
  glossaries: "\\gls \\Gls \\glspl \\newglossaryentry \\newacronym \\makeglossaries \\printglossaries",
  graphicx: "\\includegraphics \\graphicspath \\resizebox \\scalebox \\rotatebox",
  hyperref: "\\href \\url \\autoref \\nameref \\hypersetup \\texorpdfstring",
  lipsum: "\\lipsum",
  listings: "\\lstinputlisting \\lstset \\lstinline",
  mathtools: "\\coloneqq \\DeclarePairedDelimiter \\mathclap",
  minted: "\\mintinline \\inputminted \\setminted",
  multirow: "\\multirow",
  natbib: "\\citep \\citet \\citeauthor \\citeyear",
  setspace: "\\onehalfspacing \\doublespacing \\setstretch",
  siunitx: "\\SI \\si \\qty \\unit \\num \\ang \\sisetup",
  soul: "\\hl \\ul",
  subcaption: "\\subcaption \\subcaptionbox \\captionof",
  tikz: "\\tikz \\usetikzlibrary \\tikzset",
  titlesec: "\\titleformat \\titlespacing",
  todonotes: "\\todo \\listoftodos \\missingfigure",
  ulem: "\\uline \\sout",
  xcolor: "\\textcolor \\color \\definecolor \\colorbox \\pagecolor",
};

const PACKAGE_ENVIRONMENTS: Record<string, string> = {
  algorithm: "algorithm",
  algpseudocode: "algorithmic",
  amsmath:
    "align gather multline alignat split aligned gathered cases matrix pmatrix bmatrix vmatrix subequations",
  amsthm: "proof",
  listings: "lstlisting",
  longtable: "longtable",
  minted: "minted",
  multicol: "multicols",
  pdflscape: "landscape",
  subcaption: "subfigure subtable",
  tabularx: "tabularx",
  tcolorbox: "tcolorbox",
  threeparttable: "threeparttable tablenotes",
  tikz: "tikzpicture",
  wrapfig: "wrapfigure wraptable",
};

function byName(table: Record<string, string>): Map<string, string> {
  return new Map(
    Object.entries(table).flatMap(([pkg, names]) =>
      names.split(" ").map((name) => [name, pkg] as const),
    ),
  );
}

const packageOfCommand = byName(PACKAGE_COMMANDS);
const packageOfEnvironment = byName(PACKAGE_ENVIRONMENTS);

const loadPackage = (what: string, pkg: string): string =>
  `${what} comes from the package ${pkg}: add \\usepackage{${pkg}} before \\begin{document}.`;

function undefinedCommand(context: string | undefined): string {
  // TeX breaks the line after the command it does not know, so it is the last.
  const command = context?.match(/\\(?:[A-Za-z@]+|[^A-Za-z@\s])/g)?.at(-1);
  if (!command) {
    return "TeX does not know a command on this line: check the spelling, or load the package that defines it.";
  }
  const pkg = packageOfCommand.get(command);
  return pkg
    ? loadPackage(command, pkg)
    : `TeX does not know ${command}: check the spelling, or load the package that defines it.`;
}

function undefinedEnvironment(name: string): string {
  const pkg = packageOfEnvironment.get(name.replace(/\*$/, ""));
  return pkg
    ? loadPackage(`The environment ${name}`, pkg)
    : `No package you load defines the environment ${name}: check the spelling, or define it with \\newenvironment or \\newtheorem.`;
}

function unmatchedEnd(opened: string, line: string, closed: string): string {
  if (opened === "document") {
    return `\\end{${closed}} has no \\begin{${closed}} that worked: add it, or fix the error reported before this one.`;
  }
  return closed === "document"
    ? `The ${opened} that starts on line ${line} is never closed: add \\end{${opened}}.`
    : `The ${opened} that starts on line ${line} has to end with \\end{${opened}} before \\end{${closed}}.`;
}

function missingFile(name: string, tectonic: boolean): string {
  const [, stem, ext] = /^(.*?)(?:\.([A-Za-z0-9]+))?$/.exec(name) ?? [];
  if (ext === "sty" || ext === "cls") {
    const what = `${ext === "sty" ? "package" : "document class"} ${stem}`;
    // Tectonic has already looked for a download, so there is none to install.
    return tectonic
      ? `Tectonic could not get the ${what}: check its name, the internet connection, and that Compile offline is off in Settings, or add ${name} to the project.`
      : `The ${what} is missing: check its name, install it with your TeX distribution, or add ${name} to the project.`;
  }
  return `There is no file ${name} at that path: check the name, its capital letters and its folder.`;
}

interface Circumstances {
  /** The source TeX had read when it stopped. */
  context?: string;
  tectonic: boolean;
}

type Rule = [RegExp, (m: string[], c: Circumstances) => string];

const RULES: Rule[] = [
  // ---- LaTeX: commands, packages, files
  [/^Undefined control sequence/, (_, c) => undefinedCommand(c.context)],
  [/Environment (\S+) undefined/, (m) => undefinedEnvironment(m[1])],
  [
    /requires either XeTeX or LuaTeX/,
    () => "This package needs XeLaTeX or LuaLaTeX: choose one of them as the engine in the build menu.",
  ],
  [/File [`'"]([^'"]+)['"] not found/, (m, c) => missingFile(m[1], c.tectonic)],
  [/Bibliography file not found: (.+)$/, (m, c) => missingFile(m[1], c.tectonic)],
  [/couldn't open (?:database|style) file (\S+)/, (m, c) => missingFile(m[1], c.tectonic)],
  [/Cannot find file [`']([^']+)'/, (m, c) => missingFile(m[1], c.tectonic)],
  [
    // The file is there: a missing one is reported before the engine opens it.
    /Unable to load picture or PDF file '([^']+)'|\(file (?:\.\/)?([^)]+)\).*reading .*(?:image|PDF)/,
    (m) => `TeX cannot read ${m[1] ?? m[2]}: the file is damaged, or its content is not what its extension says. Export the picture again.`,
  ],
  [
    /Unknown graphics extension: \.?(\w+)/,
    (m) => `LaTeX cannot read .${m[1]} images: save the image as PDF, PNG or JPG.`,
  ],
  [
    /Tectonic failed to download/,
    () =>
      "Tectonic downloads a package the first time a document needs it: check the internet connection, and that Compile offline is off in Settings.",
  ],
  [
    // What Tectonic says about a font that it may not download.
    /without \.vf or "physical" font/,
    () =>
      "A font of this document is not on this computer yet: connect to the internet, turn off Compile offline in Settings, and compile again.",
  ],
  [
    /invoke LaTeX with the -shell-escape flag/,
    () =>
      "This package has to start another program: turn on Shell-escape in the build menu if you trust the document.",
  ],
  [
    /Option clash for package ([^\s.]+)/,
    (m) => `The package ${m[1]} is loaded twice with different options: load it once, with all the options together.`,
  ],
  [
    /Command (\\?\S+) already defined/,
    (m) => `${m[1]} already exists: choose another name, or use \\renewcommand to replace it.`,
  ],
  [
    /Unknown float option [`']H'/,
    () => loadPackage("The option H", "float"),
  ],
  [
    /The font "([^"]+)" cannot be found/,
    (m) => `The font ${m[1]} is not installed on this computer: install it, or choose another one.`,
  ],
  [
    /can't write on file [`']([^']+)'|dvipdfmx: Unable to open "([^"]+)"/,
    (m) => `Another program has ${m[1] ?? m[2]} open: close it there, then compile again.`,
  ],
  [
    // Tectonic does not name the file, and Windows words the rest in its own
    // language.
    /(?<!Broken pipe )\(os error 32\)/,
    () => "Another program, often a PDF viewer, has a file of this build open: close it there, then compile again.",
  ],

  // ---- LaTeX: structure
  [
    /\\begin\{([^}]+)\}(?: on input line (\d+))? ended by \\end\{([^}]+)\}/,
    (m) => unmatchedEnd(m[1], m[2], m[3]),
  ],
  [
    /no legal \\end found/,
    () => "TeX reached the end of the file without \\end{document}: add it, or close the brace or environment that hides it.",
  ],
  [
    /File ended while scanning use of (\\\S+)|Paragraph ended before (\\\S+)\s+was complete/,
    (m) => {
      const command = m[1] ?? m[2];
      // A macro inside \section or \footnote, which is not in the source.
      return command.includes("@")
        ? "A brace that opens here is never closed: add the missing }."
        : `The brace that opens after ${command} is never closed: add the missing }.`;
    },
  ],
  [
    /Missing \\begin\{document\}/,
    () => "Text or a stray character stands before \\begin{document}: only commands belong there.",
  ],
  [
    /Can be used only in preamble/,
    () => "This command has to stand before \\begin{document}.",
  ],
  [
    /Too many \}'s/,
    () => "This line closes a brace that was never opened: remove the }, or add the missing {.",
  ],
  [
    /Extra \}, or forgotten/,
    () => "A brace or a math formula is not closed in the right order: check the braces and dollar signs on this line.",
  ],
  [
    /missing \\item/,
    () => "A list holds text before its first \\item: start every entry with \\item.",
  ],
  [/Too deeply nested/, () => "LaTeX allows four lists inside each other: take one level out."],
  [
    /\\caption outside float/,
    () => "\\caption works only inside a figure or table environment.",
  ],
  [
    /no line here to end/,
    () => "\\\\ stands where no line has begun: remove it, or leave an empty line for a new paragraph.",
  ],
  [
    /\\verb ended by end of line/,
    () => "\\verb has to end on the line it starts on, with the character that follows \\verb.",
  ],

  // ---- LaTeX: math and tables
  [
    /Missing \$ inserted/,
    () => "A math symbol stands outside a formula: put it between $ and $, or write \\_ for a plain underscore.",
  ],
  [
    /Double (super|sub)script/,
    (m) => (m[1] === "super"
      ? "Two exponents follow each other: group them with braces, as in x^{a^b}."
      : "Two indices follow each other: group them with braces, as in x_{a_b}."),
  ],
  [
    /Missing \\right|Extra \\right/,
    () => "Every \\left needs a \\right in the same formula: use \\right. where no bracket should show.",
  ],
  [
    /Extra alignment tab/,
    () => "This row has more cells than the table has columns: remove an &, or add a column.",
  ],
  [
    /Misplaced alignment tab character/,
    () => "& separates table cells: write \\& for the character itself.",
  ],
  [
    /Misplaced \\noalign/,
    () => "A line such as \\hline stands inside a table row: end the row with \\\\ before it.",
  ],
  [
    /macro parameter character #/,
    () => "# has a special meaning in TeX: write \\# for the character itself.",
  ],
  [
    /Missing number, treated as zero|Illegal unit of measure/,
    () => "TeX expected a length or a number here: write a value with its unit, such as 2cm or 12pt.",
  ],
  [
    /Unicode character (\S+)(?: \(U\+\w+\))?/,
    (m) => `pdfLaTeX has no definition for ${m[1]}: replace it with a command, or choose XeLaTeX or LuaLaTeX in the build menu.`,
  ],

  // ---- LaTeX: references and the bibliography
  [
    /Reference [`']([^']+)' on page \S+ undefined/,
    (m) => `No \\label{${m[1]}} was found: check the spelling, or compile once more if the label is new.`,
  ],
  [
    /Citation [`']([^']+)' on page \S+ undefined/,
    (m) => `The bibliography has no entry with the key ${m[1]}: check the spelling, or add the entry.`,
  ],
  [
    /Label [`']([^']+)' multiply defined/,
    (m) => `Two places use \\label{${m[1]}}: rename one of them.`,
  ],
  [
    /^I was expecting a [`']|syntax error: found/,
    () => "The bibliography entry around this line has a mistake: look for a missing comma, brace or quotation mark.",
  ],
  [
    /^Overfull \\hbox \(([\d.]+)pt too wide\)/,
    (m) => `This line runs ${m[1]}pt into the margin: rephrase it, or allow a break in a long word or link.`,
  ],

  // ---- Typst
  [
    /^unclosed delimiter/,
    () => "A bracket, parenthesis, brace, dollar sign or * that opens here is never closed.",
  ],
  [
    /would escape the project root|outside of the project sandbox/,
    () => "A document can read only files inside its own project: copy the file into the project folder.",
  ],
  [
    /^package not found \(searched for (@[^:)\s]+)/,
    (m) => `There is no package ${m[1]}: check its name on Typst Universe.`,
  ],
  [
    /^file not found/,
    () => "There is no file at that path: a path starts from the folder of the document that names it, or from the project folder when it begins with /.",
  ],
  [
    /^unknown font family: (.+)$/,
    (m) => `The font ${m[1]} is not installed on this computer, so the text uses another one.`,
  ],
  [
    /^label `<(.+)>` does not exist/,
    (m) => `Nothing has the label <${m[1]}>, and no bibliography entry has that key: check the spelling.`,
  ],
  [
    /^label `<(.+)>` occurs multiple times/,
    (m) => `Two places use the label <${m[1]}>: rename one of them.`,
  ],
  [
    /^the document does not contain a bibliography/,
    () => 'Citations need a bibliography: add #bibliography("refs.bib") with the name of your .bib file.',
  ],
  [
    /^unknown variable: (\S+)$/,
    (m) => `Nothing here is called ${m[1]}: check the spelling, define it with #let, or import it.`,
  ],
];

export function diagnosticHelp(
  { message, context }: Pick<Diagnostic, "message" | "context">,
  tectonic = false,
): string | null {
  for (const [pattern, sentence] of RULES) {
    const match = pattern.exec(message);
    if (match) return sentence(match, { context, tectonic });
  }
  return null;
}
