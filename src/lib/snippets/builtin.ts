import { type Msg, msg, tr } from "~/i18n";
import type { Snippet } from "~/ipc";

export interface BuiltinSnippet extends Snippet {
  /** The LaTeX packages without which it does not compile. */
  needs?: string[];
}

/** Triggers are no words, so that writing prose does not run into them. */
const latex: Omit<BuiltinSnippet, "format">[] = [
  {
    id: "latex-environment",
    name: msg("Environment"),
    trigger: "env",
    body: "\\begin{${1:name}}\n  ${selection}\n\\end{${1:name}}",
  },
  {
    id: "latex-chapter",
    name: msg("Chapter with label"),
    trigger: "chapl",
    body: "\\chapter{${1:Title}}\n\\label{ch:${2:name}}\n\n",
  },
  {
    id: "latex-section",
    name: msg("Section with label"),
    trigger: "secl",
    body: "\\section{${1:Title}}\n\\label{sec:${2:name}}\n\n",
  },
  {
    id: "latex-subsection",
    name: msg("Subsection with label"),
    trigger: "ssecl",
    body: "\\subsection{${1:Title}}\n\\label{sec:${2:name}}\n\n",
  },
  {
    id: "latex-figure",
    name: msg("Figure with caption and label"),
    trigger: "fig",
    needs: ["graphicx"],
    body: "\\begin{figure}[${1:htbp}]\n  \\centering\n  \\includegraphics[width=${2:0.8}\\linewidth]{${3:file}}\n  \\caption{${4:Caption}}\n  \\label{fig:${5:name}}\n\\end{figure}\n",
  },
  {
    id: "latex-subfigures",
    name: msg("Two figures side by side"),
    trigger: "sfig",
    needs: ["graphicx", "subcaption"],
    body: "\\begin{figure}[htbp]\n  \\centering\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${1:left}}\n    \\caption{${2:Caption}}\n    \\label{fig:${3:left}}\n  \\end{subfigure}\n  \\hfill\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${4:right}}\n    \\caption{${5:Caption}}\n    \\label{fig:${6:right}}\n  \\end{subfigure}\n  \\caption{${7:Caption}}\n  \\label{fig:${8:both}}\n\\end{figure}\n",
  },
  {
    id: "latex-table",
    name: msg("Table with caption and label"),
    trigger: "tbl",
    body: "\\begin{table}[htbp]\n  \\centering\n  \\caption{${1:Caption}}\n  \\label{tab:${2:name}}\n  \\begin{tabular}{${3:lr}}\n    \\hline\n    ${4:Name} & ${5:Value} \\\\\n    \\hline\n    ${6} & ${7} \\\\\n    \\hline\n  \\end{tabular}\n\\end{table}\n",
  },
  {
    id: "latex-equation",
    name: msg("Numbered equation"),
    trigger: "eqn",
    body: "\\begin{equation}\n  ${selection}\n  \\label{eq:${1:name}}\n\\end{equation}",
  },
  {
    id: "latex-align",
    name: msg("Aligned equations"),
    trigger: "algn",
    needs: ["amsmath"],
    body: "\\begin{align}\n  ${1:a} &= ${2:b} \\\\\n  ${3:c} &= ${4:d}\n\\end{align}",
  },
  {
    id: "latex-cases",
    name: msg("Cases"),
    trigger: "csn",
    needs: ["amsmath"],
    body: "\\begin{cases}\n  ${1:a} & \\text{if } ${2:x > 0} \\\\\n  ${3:b} & \\text{otherwise}\n\\end{cases}",
  },
  {
    id: "latex-matrix",
    name: msg("Matrix"),
    trigger: "pmat",
    needs: ["amsmath"],
    body: "\\begin{pmatrix}\n  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n\\end{pmatrix}",
  },
  {
    id: "latex-fraction",
    name: msg("Fraction"),
    trigger: "frc",
    body: "\\frac{${selection}}{${1}}",
  },
  {
    id: "latex-sum",
    name: msg("Sum with limits"),
    trigger: "suml",
    body: "\\sum_{${1:i = 1}}^{${2:n}} ",
  },
  {
    id: "latex-integral",
    name: msg("Integral with limits"),
    trigger: "intl",
    body: "\\int_{${1:a}}^{${2:b}} ${3:f(x)} \\, d${4:x}",
  },
  {
    id: "latex-theorem",
    name: msg("Theorem"),
    trigger: "thm",
    body: "\\begin{theorem}\n  \\label{thm:${1:name}}\n  ${selection}\n\\end{theorem}",
  },
  {
    id: "latex-definition",
    name: msg("Definition"),
    trigger: "dfn",
    body: "\\begin{definition}\n  \\label{def:${1:name}}\n  ${selection}\n\\end{definition}",
  },
  {
    id: "latex-proof",
    name: msg("Proof"),
    trigger: "prf",
    needs: ["amsthm"],
    body: "\\begin{proof}\n  ${selection}\n\\end{proof}",
  },
  {
    id: "latex-description",
    name: msg("Description list"),
    trigger: "dsc",
    body: "\\begin{description}\n  \\item[${1:Term}] ${2:Meaning}\n  \\item[${3:Term}] ${4:Meaning}\n\\end{description}",
  },
  {
    id: "latex-listing",
    name: msg("Code listing"),
    trigger: "lstn",
    needs: ["listings"],
    body: "\\begin{lstlisting}[language=${1:Python}, caption={${2:Caption}}, label={lst:${3:name}}]\n${selection}\n\\end{lstlisting}",
  },
  {
    id: "latex-footnote",
    name: msg("Footnote"),
    trigger: "ftn",
    body: "\\footnote{${selection}}",
  },
  {
    id: "latex-color",
    name: msg("Colored text"),
    trigger: "clr",
    needs: ["xcolor"],
    body: "\\textcolor{${1:red}}{${selection}}",
  },
  {
    id: "latex-frame",
    name: msg("Beamer slide"),
    trigger: "frm",
    body: "\\begin{frame}{${1:Title}}\n  ${selection}\n\\end{frame}",
  },
];

const typst: Omit<BuiltinSnippet, "format">[] = [
  {
    id: "typst-section",
    name: msg("Heading with label"),
    trigger: "secl",
    body: "= ${1:Title} <sec:${2:name}>\n",
  },
  {
    id: "typst-figure",
    name: msg("Figure with caption and label"),
    trigger: "fig",
    body: '#figure(\n  image("${1:file.png}", width: ${2:80%}),\n  caption: [${3:Caption}],\n) <fig:${4:name}>\n',
  },
  {
    id: "typst-subfigures",
    name: msg("Two figures side by side"),
    trigger: "sfig",
    body: '#figure(\n  grid(\n    columns: 2,\n    gutter: 1em,\n    image("${1:left.png}"), image("${2:right.png}"),\n  ),\n  caption: [${3:Caption}],\n) <fig:${4:name}>\n',
  },
  {
    id: "typst-table",
    name: msg("Table with caption and label"),
    trigger: "tbl",
    body: "#figure(\n  table(\n    columns: 2,\n    [${1:Name}], [${2:Value}],\n    [${3}], [${4}],\n  ),\n  caption: [${5:Caption}],\n) <tab:${6:name}>\n",
  },
  {
    id: "typst-equation",
    name: msg("Equation with label"),
    trigger: "eqn",
    body: "$ ${selection} $ <eq:${1:name}>",
  },
  {
    id: "typst-align",
    name: msg("Aligned equations"),
    trigger: "algn",
    body: "$ ${1:a} &= ${2:b} \\\n  &= ${3:c} $",
  },
  {
    id: "typst-cases",
    name: msg("Cases"),
    trigger: "csn",
    body: 'cases(\n  ${1:a} &"if" ${2:x > 0},\n  ${3:b} &"otherwise",\n)',
  },
  {
    id: "typst-matrix",
    name: msg("Matrix"),
    trigger: "pmat",
    body: "mat(${1:a}, ${2:b}; ${3:c}, ${4:d})",
  },
  {
    id: "typst-sum",
    name: msg("Sum with limits"),
    trigger: "suml",
    body: "sum_(${1:i = 1})^(${2:n}) ",
  },
  {
    id: "typst-integral",
    name: msg("Integral with limits"),
    trigger: "intl",
    body: "integral_(${1:a})^(${2:b}) ${3:f(x)} dif ${4:x}",
  },
  {
    id: "typst-code",
    name: msg("Code block"),
    trigger: "cblk",
    body: "```${1:python}\n${selection}\n```",
  },
  {
    id: "typst-footnote",
    name: msg("Footnote"),
    trigger: "ftn",
    body: "#footnote[${selection}]",
  },
  {
    id: "typst-color",
    name: msg("Colored text"),
    trigger: "clr",
    body: "#text(fill: ${1:red})[${selection}]",
  },
];

const markdown: Omit<BuiltinSnippet, "format">[] = [
  {
    id: "markdown-picture",
    name: msg("Picture with description"),
    trigger: "fig",
    body: "![${1:Description}](${2:file.png})",
  },
  {
    id: "markdown-table",
    name: msg("Table"),
    trigger: "tbl",
    body: "| ${1:Name} | ${2:Value} |\n| --- | --- |\n| ${3} | ${4} |\n",
  },
  {
    id: "markdown-code",
    name: msg("Code block"),
    trigger: "cblk",
    body: "```${1:python}\n${selection}\n```",
  },
  {
    id: "markdown-tasks",
    name: msg("Task list"),
    trigger: "tsk",
    body: "- [ ] ${1:First}\n- [ ] ${2:Second}\n",
  },
  {
    id: "markdown-equation",
    name: msg("Equation"),
    trigger: "eqn",
    body: "$$\n${selection}\n$$",
  },
  {
    id: "markdown-footnote",
    name: msg("Footnote"),
    trigger: "ftn",
    body: "[^${1:1}]",
  },
];

export const BUILTIN_SNIPPETS: readonly BuiltinSnippet[] = [
  ...latex.map((s) => ({ ...s, format: "latex" as const })),
  ...typst.map((s) => ({ ...s, format: "typst" as const })),
  ...markdown.map((s) => ({ ...s, format: "markdown" as const })),
];

/** The name to show. The user's own snippets are called what the user called them. */
export const snippetName = (snippet: Snippet): string =>
  BUILTIN_SNIPPETS.includes(snippet) ? tr(snippet.name as Msg) : snippet.name;
