import type { Diagnostic } from "~/adapters/types";
import { t } from "~/i18n";
import { number } from "~/i18n/format";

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

const BEGIN = "\\begin{document}";
const loading = (pkg: string) => ({ pkg, code: `\\usepackage{${pkg}}`, begin: BEGIN });

function undefinedCommand(context: string | undefined): string {
  // TeX breaks the line after the command it does not know, so it is the last.
  const command = context?.match(/\\(?:[A-Za-z@]+|[^A-Za-z@\s])/g)?.at(-1);
  if (!command) {
    return t(
      "TeX does not know a command on this line: check the spelling, or load the package that defines it.",
    );
  }
  const pkg = packageOfCommand.get(command);
  return pkg
    ? t("{command} comes from the package {pkg}: add {code} before {begin}.", {
        command,
        ...loading(pkg),
      })
    : t(
        "TeX does not know {command}: check the spelling, or load the package that defines it.",
        { command },
      );
}

function undefinedEnvironment(name: string): string {
  const pkg = packageOfEnvironment.get(name.replace(/\*$/, ""));
  return pkg
    ? t("The environment {name} comes from the package {pkg}: add {code} before {begin}.", {
        name,
        ...loading(pkg),
      })
    : t(
        "No package you load defines the environment {name}: check the spelling, or define it with \\newenvironment or \\newtheorem.",
        { name },
      );
}

function unmatchedEnd(opened: string, line: string, closed: string): string {
  const [end, other] = [`\\end{${opened}}`, `\\end{${closed}}`];
  if (opened === "document") {
    return t(
      "{end} has no {begin} that worked: add it, or fix the error reported before this one.",
      { end: other, begin: `\\begin{${closed}}` },
    );
  }
  return closed === "document"
    ? t("The {name} that starts on line {line} is never closed: add {end}.", {
        name: opened,
        line,
        end,
      })
    : t("The {name} that starts on line {line} has to end with {end} before {other}.", {
        name: opened,
        line,
        end,
        other,
      });
}

function missingFile(name: string, tectonic: boolean): string {
  const [, stem, ext] = /^(.*?)(?:\.([A-Za-z0-9]+))?$/.exec(name) ?? [];
  if (ext === "sty" || ext === "cls") {
    const what = { name: stem, file: name };
    // Tectonic has already looked for a download, so there is none to install.
    if (tectonic) {
      return ext === "sty"
        ? t(
            "Tectonic could not get the package {name}: check its name, the internet connection, and that Compile offline is off in Settings, or add {file} to the project.",
            what,
          )
        : t(
            "Tectonic could not get the document class {name}: check its name, the internet connection, and that Compile offline is off in Settings, or add {file} to the project.",
            what,
          );
    }
    return ext === "sty"
      ? t(
          "The package {name} is missing: check its name, install it with your TeX distribution, or add {file} to the project.",
          what,
        )
      : t(
          "The document class {name} is missing: check its name, install it with your TeX distribution, or add {file} to the project.",
          what,
        );
  }
  return t(
    "There is no file {name} at that path: check the name, its capital letters and its folder.",
    { name },
  );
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
    () => t("This package needs XeLaTeX or LuaLaTeX: choose one of them as the engine in the build menu."),
  ],
  [/File [`'"]([^'"]+)['"] not found/, (m, c) => missingFile(m[1], c.tectonic)],
  [/Bibliography file not found: (.+)$/, (m, c) => missingFile(m[1], c.tectonic)],
  [/couldn't open (?:database|style) file (\S+)/, (m, c) => missingFile(m[1], c.tectonic)],
  [/Cannot find file [`']([^']+)'/, (m, c) => missingFile(m[1], c.tectonic)],
  [
    // The file is there: a missing one is reported before the engine opens it.
    /Unable to load picture or PDF file '([^']+)'|\(file (?:\.\/)?([^)]+)\).*reading .*(?:image|PDF)/,
    (m) =>
      t(
        "TeX cannot read {file}: the file is damaged, or its content is not what its extension says. Export the picture again.",
        { file: m[1] ?? m[2] },
      ),
  ],
  [
    /Unknown graphics extension: \.?(\w+)/,
    (m) =>
      t("LaTeX cannot read {kind} images: save the image as PDF, PNG or JPG.", {
        kind: `.${m[1]}`,
      }),
  ],
  [
    /Tectonic failed to download/,
    () =>
      t("Tectonic downloads a package the first time a document needs it: check the internet connection, and that Compile offline is off in Settings."),
  ],
  [
    // What Tectonic says about a font that it may not download.
    /without \.vf or "physical" font/,
    () =>
      t("A font of this document is not on this computer yet: connect to the internet, turn off Compile offline in Settings, and compile again."),
  ],
  [
    /invoke LaTeX with the -shell-escape flag/,
    () =>
      t("This package has to start another program: turn on Shell-escape in the build menu if you trust the document."),
  ],
  [
    /Option clash for package ([^\s.]+)/,
    (m) =>
      t(
        "The package {name} is loaded twice with different options: load it once, with all the options together.",
        { name: m[1] },
      ),
  ],
  [
    /Command (\\?\S+) already defined/,
    (m) =>
      t("{command} already exists: choose another name, or use \\renewcommand to replace it.", {
        command: m[1],
      }),
  ],
  [
    /Unknown float option [`']H'/,
    () =>
      t("The option H comes from the package {pkg}: add {code} before {begin}.", loading("float")),
  ],
  [
    /The font "([^"]+)" cannot be found/,
    (m) =>
      t("The font {name} is not installed on this computer: install it, or choose another one.", {
        name: m[1],
      }),
  ],
  [
    /can't write on file [`']([^']+)'|dvipdfmx: Unable to open "([^"]+)"/,
    (m) =>
      t("Another program has {file} open: close it there, then compile again.", {
        file: m[1] ?? m[2],
      }),
  ],
  [
    // Tectonic does not name the file, and Windows words the rest in its own
    // language.
    /(?<!Broken pipe )\(os error 32\)/,
    () => t("Another program, often a PDF viewer, has a file of this build open: close it there, then compile again."),
  ],

  // ---- LaTeX: structure
  [
    /\\begin\{([^}]+)\}(?: on input line (\d+))? ended by \\end\{([^}]+)\}/,
    (m) => unmatchedEnd(m[1], m[2], m[3]),
  ],
  [
    /no legal \\end found/,
    () =>
      t(
        "TeX reached the end of the file without {end}: add it, or close the brace or environment that hides it.",
        { end: "\\end{document}" },
      ),
  ],
  [
    /File ended while scanning use of (\\\S+)|Paragraph ended before (\\\S+)\s+was complete/,
    (m) => {
      const command = m[1] ?? m[2];
      // A macro inside \section or \footnote, which is not in the source.
      return command.includes("@")
        ? t("A brace that opens here is never closed: add the missing {brace}.", { brace: "}" })
        : t("The brace that opens after {command} is never closed: add the missing {brace}.", {
            command,
            brace: "}",
          });
    },
  ],
  [
    /Missing \\begin\{document\}/,
    () =>
      t("Text or a stray character stands before {begin}: only commands belong there.", {
        begin: BEGIN,
      }),
  ],
  [
    /Can be used only in preamble/,
    () => t("This command has to stand before {begin}.", { begin: BEGIN }),
  ],
  [
    /Too many \}'s/,
    () =>
      t("This line closes a brace that was never opened: remove the {close}, or add the missing {open}.", {
        close: "}",
        open: "{",
      }),
  ],
  [
    /Extra \}, or forgotten/,
    () => t("A brace or a math formula is not closed in the right order: check the braces and dollar signs on this line."),
  ],
  [
    /missing \\item/,
    () => t("A list holds text before its first \\item: start every entry with \\item."),
  ],
  [/Too deeply nested/, () => t("LaTeX allows four lists inside each other: take one level out.")],
  [
    /\\caption outside float/,
    () => t("\\caption works only inside a figure or table environment."),
  ],
  [
    /no line here to end/,
    () => t("\\\\ stands where no line has begun: remove it, or leave an empty line for a new paragraph."),
  ],
  [
    /\\verb ended by end of line/,
    () => t("\\verb has to end on the line it starts on, with the character that follows \\verb."),
  ],

  // ---- LaTeX: math and tables
  [
    /Missing \$ inserted/,
    () => t("A math symbol stands outside a formula: put it between $ and $, or write \\_ for a plain underscore."),
  ],
  [
    /Double (super|sub)script/,
    (m) => (m[1] === "super"
      ? t("Two exponents follow each other: group them with braces, as in {example}.", {
          example: "x^{a^b}",
        })
      : t("Two indices follow each other: group them with braces, as in {example}.", {
          example: "x_{a_b}",
        })),
  ],
  [
    /Missing \\right|Extra \\right/,
    () => t("Every \\left needs a \\right in the same formula: use \\right. where no bracket should show."),
  ],
  [
    /Extra alignment tab/,
    () => t("This row has more cells than the table has columns: remove an &, or add a column."),
  ],
  [
    /Misplaced alignment tab character/,
    () => t("& separates table cells: write \\& for the character itself."),
  ],
  [
    /Misplaced \\noalign/,
    () => t("A line such as \\hline stands inside a table row: end the row with \\\\ before it."),
  ],
  [
    /macro parameter character #/,
    () => t("# has a special meaning in TeX: write \\# for the character itself."),
  ],
  [
    /Missing number, treated as zero|Illegal unit of measure/,
    () => t("TeX expected a length or a number here: write a value with its unit, such as 2cm or 12pt."),
  ],
  [
    /Unicode character (\S+)(?: \(U\+\w+\))?/,
    (m) =>
      t(
        "pdfLaTeX has no definition for {character}: replace it with a command, or choose XeLaTeX or LuaLaTeX in the build menu.",
        { character: m[1] },
      ),
  ],

  // ---- LaTeX: references and the bibliography
  [
    /Reference [`']([^']+)' on page \S+ undefined/,
    (m) =>
      t("No {label} was found: check the spelling, or compile once more if the label is new.", {
        label: `\\label{${m[1]}}`,
      }),
  ],
  [
    /Citation [`']([^']+)' on page \S+ undefined/,
    (m) =>
      t("The bibliography has no entry with the key {key}: check the spelling, or add the entry.", {
        key: m[1],
      }),
  ],
  [
    /Label [`']([^']+)' multiply defined/,
    (m) => t("Two places use {label}: rename one of them.", { label: `\\label{${m[1]}}` }),
  ],
  [
    /^I was expecting a [`']|syntax error: found/,
    () => t("The bibliography entry around this line has a mistake: look for a missing comma, brace or quotation mark."),
  ],
  [
    /^Overfull \\hbox \(([\d.]+)pt too wide\)/,
    (m) =>
      t("This line runs {width} into the margin: rephrase it, or allow a break in a long word or link.", {
        width: `${number(Number(m[1]))}\u00a0pt`,
      }),
  ],

  // ---- Typst
  [
    /^unclosed delimiter/,
    () => t("A bracket, parenthesis, brace, dollar sign or * that opens here is never closed."),
  ],
  [
    /would escape the project root|outside of the project sandbox/,
    () => t("A document can read only files inside its own project: copy the file into the project folder."),
  ],
  [
    /^package not found \(searched for (@[^:)\s]+)/,
    (m) => t("There is no package {name}: check its name on Typst Universe.", { name: m[1] }),
  ],
  [
    /^file not found/,
    () => t("There is no file at that path: a path starts from the folder of the document that names it, or from the project folder when it begins with /."),
  ],
  [
    /^unknown font family: (.+)$/,
    (m) =>
      t("The font {name} is not installed on this computer, so the text uses another one.", {
        name: m[1],
      }),
  ],
  [
    /^label `<(.+)>` does not exist/,
    (m) =>
      t("Nothing has the label {label}, and no bibliography entry has that key: check the spelling.", {
        label: `<${m[1]}>`,
      }),
  ],
  [
    /^label `<(.+)>` occurs multiple times/,
    (m) => t("Two places use the label {label}: rename one of them.", { label: `<${m[1]}>` }),
  ],
  [
    /^the document does not contain a bibliography/,
    () => t('Citations need a bibliography: add #bibliography("refs.bib") with the name of your .bib file.'),
  ],
  [
    /^unknown variable: (\S+)$/,
    (m) =>
      t("Nothing here is called {name}: check the spelling, define it with #let, or import it.", {
        name: m[1],
      }),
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
