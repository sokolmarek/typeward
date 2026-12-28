import type { Snippet } from "~/ipc";

export interface BuiltinSnippet extends Snippet {
  /** The LaTeX packages without which it does not compile. */
  needs?: string[];
}

/** Triggers are no words, so that writing prose does not run into them. */
const latex: Omit<BuiltinSnippet, "format">[] = [
  {
    id: "latex-environment",
    name: "Environment",
    trigger: "env",
    body: "\\begin{${1:name}}\n  ${selection}\n\\end{${1:name}}",
  },
  {
    id: "latex-chapter",
    name: "Chapter with label",
    trigger: "chapl",
    body: "\\chapter{${1:Title}}\n\\label{ch:${2:name}}\n\n",
  },
  {
    id: "latex-section",
    name: "Section with label",
    trigger: "secl",
    body: "\\section{${1:Title}}\n\\label{sec:${2:name}}\n\n",
  },
  {
    id: "latex-subsection",
    name: "Subsection with label",
    trigger: "ssecl",
    body: "\\subsection{${1:Title}}\n\\label{sec:${2:name}}\n\n",
  },
  {
    id: "latex-figure",
    name: "Figure with caption and label",
    trigger: "fig",
    needs: ["graphicx"],
    body: "\\begin{figure}[${1:htbp}]\n  \\centering\n  \\includegraphics[width=${2:0.8}\\linewidth]{${3:file}}\n  \\caption{${4:Caption}}\n  \\label{fig:${5:name}}\n\\end{figure}\n",
  },
  {
    id: "latex-subfigures",
    name: "Two figures side by side",
    trigger: "sfig",
    needs: ["graphicx", "subcaption"],
    body: "\\begin{figure}[htbp]\n  \\centering\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${1:left}}\n    \\caption{${2:Caption}}\n    \\label{fig:${3:left}}\n  \\end{subfigure}\n  \\hfill\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${4:right}}\n    \\caption{${5:Caption}}\n    \\label{fig:${6:right}}\n  \\end{subfigure}\n  \\caption{${7:Caption}}\n  \\label{fig:${8:both}}\n\\end{figure}\n",
  },
  {
    id: "latex-table",
    name: "Table with caption and label",
    trigger: "tbl",
    body: "\\begin{table}[htbp]\n  \\centering\n  \\caption{${1:Caption}}\n  \\label{tab:${2:name}}\n  \\begin{tabular}{${3:lr}}\n    \\hline\n    ${4:Name} & ${5:Value} \\\\\n    \\hline\n    ${6} & ${7} \\\\\n    \\hline\n  \\end{tabular}\n\\end{table}\n",
  },
  {
    id: "latex-equation",
    name: "Numbered equation",
    trigger: "eqn",
    body: "\\begin{equation}\n  ${selection}\n  \\label{eq:${1:name}}\n\\end{equation}",
  },
  {
    id: "latex-align",
    name: "Aligned equations",
    trigger: "algn",
    needs: ["amsmath"],
    body: "\\begin{align}\n  ${1:a} &= ${2:b} \\\\\n  ${3:c} &= ${4:d}\n\\end{align}",
  },
  {
    id: "latex-cases",
    name: "Cases",
    trigger: "csn",
    needs: ["amsmath"],
    body: "\\begin{cases}\n  ${1:a} & \\text{if } ${2:x > 0} \\\\\n  ${3:b} & \\text{otherwise}\n\\end{cases}",
  },
  {
    id: "latex-matrix",
    name: "Matrix",
    trigger: "pmat",
    needs: ["amsmath"],
    body: "\\begin{pmatrix}\n  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n\\end{pmatrix}",
  },
  {
    id: "latex-fraction",
    name: "Fraction",
    trigger: "frc",
    body: "\\frac{${selection}}{${1}}",
  },
  {
    id: "latex-sum",
    name: "Sum with limits",
    trigger: "suml",
    body: "\\sum_{${1:i = 1}}^{${2:n}} ",
  },
  {
    id: "latex-integral",
    name: "Integral with limits",
    trigger: "intl",
    body: "\\int_{${1:a}}^{${2:b}} ${3:f(x)} \\, d${4:x}",
  },
  {
    id: "latex-theorem",
    name: "Theorem",
    trigger: "thm",
    body: "\\begin{theorem}\n  \\label{thm:${1:name}}\n  ${selection}\n\\end{theorem}",
  },
  {
    id: "latex-definition",
    name: "Definition",
    trigger: "dfn",
    body: "\\begin{definition}\n  \\label{def:${1:name}}\n  ${selection}\n\\end{definition}",
  },
  {
    id: "latex-proof",
    name: "Proof",
    trigger: "prf",
    needs: ["amsthm"],
    body: "\\begin{proof}\n  ${selection}\n\\end{proof}",
  },
  {
    id: "latex-description",
    name: "Description list",
    trigger: "dsc",
    body: "\\begin{description}\n  \\item[${1:Term}] ${2:Meaning}\n  \\item[${3:Term}] ${4:Meaning}\n\\end{description}",
  },
  {
    id: "latex-listing",
    name: "Code listing",
    trigger: "lstn",
    needs: ["listings"],
    body: "\\begin{lstlisting}[language=${1:Python}, caption={${2:Caption}}, label={lst:${3:name}}]\n${selection}\n\\end{lstlisting}",
  },
  {
    id: "latex-footnote",
    name: "Footnote",
    trigger: "ftn",
    body: "\\footnote{${selection}}",
  },
  {
    id: "latex-color",
    name: "Colored text",
    trigger: "clr",
    needs: ["xcolor"],
    body: "\\textcolor{${1:red}}{${selection}}",
  },
  {
    id: "latex-frame",
    name: "Beamer slide",
    trigger: "frm",
    body: "\\begin{frame}{${1:Title}}\n  ${selection}\n\\end{frame}",
  },
];

const typst: Omit<BuiltinSnippet, "format">[] = [
  {
    id: "typst-section",
    name: "Heading with label",
    trigger: "secl",
    body: "= ${1:Title} <sec:${2:name}>\n",
  },
  {
    id: "typst-figure",
    name: "Figure with caption and label",
    trigger: "fig",
    body: '#figure(\n  image("${1:file.png}", width: ${2:80%}),\n  caption: [${3:Caption}],\n) <fig:${4:name}>\n',
  },
  {
    id: "typst-subfigures",
    name: "Two figures side by side",
    trigger: "sfig",
    body: '#figure(\n  grid(\n    columns: 2,\n    gutter: 1em,\n    image("${1:left.png}"), image("${2:right.png}"),\n  ),\n  caption: [${3:Caption}],\n) <fig:${4:name}>\n',
  },
  {
    id: "typst-table",
    name: "Table with caption and label",
    trigger: "tbl",
    body: "#figure(\n  table(\n    columns: 2,\n    [${1:Name}], [${2:Value}],\n    [${3}], [${4}],\n  ),\n  caption: [${5:Caption}],\n) <tab:${6:name}>\n",
  },
  {
    id: "typst-equation",
    name: "Equation with label",
    trigger: "eqn",
    body: "$ ${selection} $ <eq:${1:name}>",
  },
  {
    id: "typst-align",
    name: "Aligned equations",
    trigger: "algn",
    body: "$ ${1:a} &= ${2:b} \\\n  &= ${3:c} $",
  },
  {
    id: "typst-cases",
    name: "Cases",
    trigger: "csn",
    body: 'cases(\n  ${1:a} &"if" ${2:x > 0},\n  ${3:b} &"otherwise",\n)',
  },
  {
    id: "typst-matrix",
    name: "Matrix",
    trigger: "pmat",
    body: "mat(${1:a}, ${2:b}; ${3:c}, ${4:d})",
  },
  {
    id: "typst-sum",
    name: "Sum with limits",
    trigger: "suml",
    body: "sum_(${1:i = 1})^(${2:n}) ",
  },
  {
    id: "typst-integral",
    name: "Integral with limits",
    trigger: "intl",
    body: "integral_(${1:a})^(${2:b}) ${3:f(x)} dif ${4:x}",
  },
  {
    id: "typst-code",
    name: "Code block",
    trigger: "cblk",
    body: "```${1:python}\n${selection}\n```",
  },
  {
    id: "typst-footnote",
    name: "Footnote",
    trigger: "ftn",
    body: "#footnote[${selection}]",
  },
  {
    id: "typst-color",
    name: "Colored text",
    trigger: "clr",
    body: "#text(fill: ${1:red})[${selection}]",
  },
];

const markdown: Omit<BuiltinSnippet, "format">[] = [
  {
    id: "markdown-picture",
    name: "Picture with description",
    trigger: "fig",
    body: "![${1:Description}](${2:file.png})",
  },
  {
    id: "markdown-table",
    name: "Table",
    trigger: "tbl",
    body: "| ${1:Name} | ${2:Value} |\n| --- | --- |\n| ${3} | ${4} |\n",
  },
  {
    id: "markdown-code",
    name: "Code block",
    trigger: "cblk",
    body: "```${1:python}\n${selection}\n```",
  },
  {
    id: "markdown-tasks",
    name: "Task list",
    trigger: "tsk",
    body: "- [ ] ${1:First}\n- [ ] ${2:Second}\n",
  },
  {
    id: "markdown-equation",
    name: "Equation",
    trigger: "eqn",
    body: "$$\n${selection}\n$$",
  },
  {
    id: "markdown-footnote",
    name: "Footnote",
    trigger: "ftn",
    body: "[^${1:1}]",
  },
];

export const BUILTIN_SNIPPETS: readonly BuiltinSnippet[] = [
  ...latex.map((s) => ({ ...s, format: "latex" as const })),
  ...typst.map((s) => ({ ...s, format: "typst" as const })),
  ...markdown.map((s) => ({ ...s, format: "markdown" as const })),
];
