// The article that every capture shows, with its earlier versions and the edit
// that the compile clip types. make-pdf.mjs sets it, and capture.mjs opens it.

// The clock of the app in every capture. Without it "2h ago" lands on the day
// before when the capture runs at night, and the dates change with every run.
export const NOW = Date.UTC(2026, 11, 28, 15, 30);

export const MAIN_TEX = String.raw`\documentclass[11pt]{article}
\usepackage[utf8]{inputenc}
\usepackage[T1]{fontenc}
\usepackage{amsmath, amssymb, amsfonts}
\usepackage{graphicx}
\usepackage[hidelinks]{hyperref}

\title{My first article}
\author{you}
\date{\today}

\begin{document}
\maketitle

\begin{abstract}
A short note written in Typeward. The whole loop, editing, compiling, and
preview, happens on this machine; this page is the compiled output of
\texttt{main.tex}.
\end{abstract}

\section{Introduction}

Typesetting is a solved problem; waiting for it is not. A local compiler
admits no queue, so the round trip from keystroke to page collapses to the
time your own hardware needs. Consider the identity
\begin{equation}
  a^2 + b^2 = c^2
\end{equation}
set from a single line of source, hyphenated and justified in the same pass.

\section{Method}

Write in the source pane on the left; save with \texttt{Ctrl+S} and the
compiled page on the right catches up.

\section{Results}

The compile finished in under a second, and the preview swapped the new
pages in without a flash.

\section{Discussion}

Plain files in a plain folder: this project compiles the same way from the
command line.

\end{document}
`;

export const REFS_BIB = String.raw`@article{knuth1984,
  author  = {Donald E. Knuth},
  title   = {Literate Programming},
  journal = {The Computer Journal},
  volume  = {27},
  number  = {2},
  pages   = {97--111},
  year    = {1984}
}
`;

/** What the compile clip types, at the end of the line that ends in `after`. */
export const EDIT = { after: 'pages in without a flash.', typed: ' No queue, no upload.' };
export const EDITED_TEX = MAIN_TEX.replace(EDIT.after, EDIT.after + EDIT.typed);

// Earlier versions, newest first. They have to differ near the top of the file,
// or the first screen of the comparison shows two texts that are the same.
const beforeDiscussion = MAIN_TEX.replace(/\n\\section\{Discussion\}[\s\S]*?(?=\n\\end\{document\})/, '');
const firstDraft = beforeDiscussion
  .replace('My first article', 'Untitled')
  .replace(/The whole loop[\s\S]*?\\texttt\{main\.tex\}\./, '')
  .replace('Typeward. \n', 'Typeward.\n');
export const EARLIER = [
  MAIN_TEX,
  beforeDiscussion,
  firstDraft,
  firstDraft.replace(/\n\\section\{Results\}[\s\S]*?(?=\n\\end\{document\})/, ''),
];
