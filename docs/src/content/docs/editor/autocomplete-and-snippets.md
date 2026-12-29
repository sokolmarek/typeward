---
title: Autocomplete, snippets, and formatting
description: What Typeward completes on its own, what texlab or tinymist adds, your own snippets, the symbol palette, and formatting for LaTeX, Typst, and Markdown.
---

This page explains what Typeward completes as you type, what an optional language server adds on top, how to write your own snippets, and what the format toolbar inserts. For the built-in jumps and hover previews of LaTeX labels and citations, **Rename label**, and **Find references**, see [Labels, references, and navigation](/editor/latex-navigation/).

## The two sources of completion

Completion comes from Typeward itself, which knows your [snippets](#snippets) and keeps an index of the project, and from a language server you install yourself. Snippets work in every LaTeX, Typst, and Markdown file. What you get beyond them depends on the project and on whether a server is installed:

- LaTeX project, no server installed: `\ref` and `\cite` keys complete from the built-in index, which also warns about undefined and duplicate labels.
- LaTeX project with texlab: the same key completion, plus command and environment names, diagnostics, documentation on hover, more definitions to jump to, and **Outline** symbols.
- Typst project, no server installed: snippets only, because Typeward clears the index in Typst projects.
- Typst project with tinymist: Typst syntax completion, diagnostics, documentation on hover, go to definition, formatting, and **Outline** symbols.
- Any Markdown file: no language server attaches, so snippets and the formatting commands are what you get.

No language server is required, and Typeward downloads none for you. Compiling, the [PDF preview](/preview/pdf-preview/), [visual editing](/editor/visual-editing/), **Outline**, [references](/references/how-references-work/), and every formatting command on this page work without one. Nothing on this page requires an account.

## Reference and citation completion

Typeward keeps an in-memory index of every `\label` definition and every BibTeX key in the project, and completes keys from it as you type. When you open a LaTeX project, Typeward scans TeX-family files (`.tex`, `.ltx`, `.cls`, `.sty`, `.def`, `.clo`) for `\label{...}` definitions and `.bib` files for citation keys. The `library.bib` that Typeward generates from your reference managers is one of them.

The index refreshes when the file watcher sees changes on disk. Typeward overlays the labels in the file you are editing on top of it, so a label you typed a second ago already completes.

Start typing a key inside a reference or citation argument and the list appears. Two command families trigger it:

- The reference family: `\ref`, `\eqref`, `\cref`, `\Cref`, `\pageref`, `\autoref`, `\nameref`, `\vref`, `\Vref`, `\labelcref`, their range forms such as `\crefrange`, and starred variants.
- The citation family: `\cite` plus the usual prefixes and suffixes, so `\citep`, `\citet`, `\textcite`, `\footcite`, and `\parencite` all trigger it, including forms with `[...]` arguments.

Both families take comma-separated key lists, and the source fires on the key segment under the cursor, so the second key in `\cite{einstein1905,` completes as readily as the first.

A suggestion carries a detail line when the index has one. For a label, the detail is the title of the nearest preceding sectioning command. A key such as `fig:setup` therefore reads as the figure's section rather than as a bare key. For a citation, the detail is the `title` field of the BibTeX entry.

The list is never capped. Every label in the project is reachable, however many there are, and lookup is a synchronous in-memory read, so results appear without a round trip.

Completion works the same with or without texlab. When texlab is running, it hands these contexts to the built-in source rather than answering them itself. When texlab is absent, the source mounts on its own.

## Reference warnings

Without a language server attached, Typeward checks the references in a LaTeX file against the index. Two warnings can appear under the text, about half a second after you stop typing:

- `Reference to undefined label "sec:method"` when a reference key matches no `\label` anywhere in the project.
- `Label "sec:method" is defined more than once` when a label repeats within the file or is also defined in another file.

The scope is deliberate. Typeward checks references only and never flags a `\cite` key, because a citation key can legitimately come from a `.bib` file the index never saw. Typeward also skips comments, and never warns on a half-typed `\ref{eq:mass` that has no closing brace.

Both checks stay silent until the first scan finishes, and in a project that defines no labels at all. With texlab attached, Typeward drops both warnings, because texlab ships its own undefined-reference diagnostics.

These are editor warnings rather than compile errors. Compile errors land in the logs panel after you compile. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).

## Language servers

A language server is a separate program that supplies completion, diagnostics, and document symbols for one language. Typeward starts one when a matching binary is on your `PATH` as you open a project:

- texlab serves LaTeX, and `.bib` files attach to the same session.
- tinymist serves Typst.
- Markdown and plain-text files never get a language server.

Typeward resolves the binary against `PATH` only, never the project folder, so a binary planted inside a project can never run. The server runs with the project root as its working directory.

An attached server adds these things, as far as it offers them:

- Completion for everything outside the reference and citation contexts: command and environment names in LaTeX, Typst syntax in `.typ` files. Suggestions appear as you type, and `Ctrl+Space` asks for them explicitly, a literal `Ctrl` on every platform. On macOS, ``Alt+` `` and `Alt+I` do the same.
- Diagnostics as you type, underlined in the source as errors, warnings, or info notes according to the severity the server reports.
- Document symbols, which feed **Outline** in the sidebar. Without a server, **Outline** falls back to a built-in parser. See [Search, replace, and navigation](/editor/search-and-navigation/).
- Documentation of the command, function, or package under the pointer.
- Go to definition, with `F12` or `Ctrl+click` (`Cmd+click` on macOS), across the files of the project. A definition outside the project folder, such as one in a package, is named in a message and not opened.
- **Format document**, `Shift+Alt+F`, which lays out the source of the active file as one step to undo. For `.tex` files, texlab hands this to `latexindent`, which has to work on your computer as well. In `.bib` files it needs nothing else.

`\ref` and `\cite` keys are the exception. Typeward previews and follows them from its own project index, whether or not a server is running, and **Find references** and **Rename label** never use a server.

There is no settings page for language servers, no enable switch, and no configuration Typeward pushes to them. Presence on `PATH` is the whole switch, and the servers run on their own defaults.

One session runs per language per project. Sessions stop when the project closes. A server that crashes is started again after a moment, and the status bar reads **Restarting texlab** or **Restarting tinymist** until then. After four crashes within five minutes Typeward leaves it stopped, says so, and offers **Restart**. The status bar then reads **texlab stopped, restart**, and selecting it starts the server as well.

**Restart language server** in the command palette does the same at any time. When a session finishes starting after a file is already open, the editor reattaches without losing your undo history, cursor, or scroll position.

A missing server is never an error, and Typeward continues without it and says nothing. If completion beyond `\ref` and `\cite` never appears, the server is missing from your `PATH`. Install it, confirm that it runs in a terminal, then run **Restart language server** from the command palette. If Typeward still does not find it, restart Typeward, so that it sees your new `PATH`. See [Troubleshooting](/troubleshooting/troubleshooting/).

:::note[The Autocomplete setting never disables reference completion]
The **Autocomplete** toggle under **Settings → Editor** is for snippets. Turning it off keeps them out of the list and stops `Tab` from expanding them. It leaves the index-backed `\ref` and `\cite` source and any language server untouched.
:::

## Environments in LaTeX

Typing the closing brace of `\begin{name}` adds the matching `\end{name}`, and `Enter` between the two opens an indented line. Nothing is added when that environment already has its end. Changing the name at either end changes the other one with it, and one undo takes both back. The two ends light up while the cursor is on one of them.

The first part follows the **Auto-close brackets** setting and the last one **Bracket matching**, both under **Settings → Editor**.

## Math preview

In a LaTeX file, a formula appears in a card above the line as it will be typeset, while the cursor is in it or the pointer rests on it. The preview knows the commands that you define with `\newcommand`, `\renewcommand`, `\providecommand`, `\DeclareMathOperator`, and `\def`. It looks for them in the main file, in the files it takes in, and in packages that are part of the project.

- A formula that is incomplete, or that needs a package the preview does not know, shows no card and no error. While you edit a formula, the last complete version stays until the cursor leaves.
- Commands with an optional argument are not understood.
- `Esc` puts the card away until the cursor comes back.
- **Math preview** under **Settings → Editor** turns it off.

Typst files have no math preview.

## Paste a picture or a table

Pasting works beyond plain text in LaTeX, Typst, and Markdown files:

- **A picture**, such as a screenshot, is saved into the project and gets a figure at the cursor, with the caption selected so that you can type over it. While the cursor is in a figure or table, the next one goes below it. It goes into the folder `figures`, `images`, or `img` next to the main file, whichever exists, and otherwise into a new `figures` folder. A picture without a name is called after the day, as in `pasted-2026-01-31.png`. Undo removes the figure from the text and leaves the file.
- **Cells copied from a spreadsheet** go in as plain text, and a message offers **Paste as table**. It replaces the plain text with a table whose number columns are aligned to the right. In LaTeX the table uses the rules of `booktabs` when the project loads that package. **Paste as table** is also in the context menu and the command palette.

A picture in LaTeX needs the package `graphicx`. When neither the document nor a class or package that it loads brings it along, the message about the saved picture says so and offers **Add graphicx**. That puts `\usepackage{graphicx}` into the main file, below the packages that are there.

Pictures dropped on the text from the file manager get a figure in the same way. See [Files and folders](/projects/files-and-folders/#add-existing-files-to-a-project).

## Snippets

A snippet is a piece of text that you use often, with places to fill in. Typeward comes with snippets for figures, tables, equations, theorems, code listings, and more, and you can write your own.

Insert one in any of these ways:

- Type its trigger, such as `fig`, and press `Tab`. The trigger has to stand on its own, so `fig` at the end of `config` stays text. So does a trigger inside the braces of `\ref`, `\cite`, `\begin`, and other commands that take a name.
- Pick it from the completion list. The list opens once you have typed a whole trigger, and `Ctrl+Space` shows every snippet for the file.
- Run it by name from the command palette, under the **Snippets** group. Select text first, and a snippet with a place for the selection goes around it.

After that, `Tab` moves to the next place to fill in and `Shift+Tab` goes back. A place that stands twice, such as the name in `\begin` and `\end`, is filled in once. `Esc` leaves the places as they are.

When a built-in LaTeX snippet needs a package that the document does not load, a message names it and offers to add it to the main file. Snippets that you wrote or copied do not check this. The **Theorem** and **Definition** snippets use environments that your class or a `\newtheorem` line has to define.

### Write your own snippet

1. Open **Settings → Snippets**.
2. Select **New snippet**. To start from one that exists, select the copy button in its row under **Built-in snippets** instead.
3. Fill in **Name**, and **Trigger (optional)** if you want to expand it by typing. A trigger has no spaces.
4. Under **Use in**, choose **LaTeX**, **Typst**, **Markdown**, or **All files**.
5. Write the **Text**. The three buttons below it add the marks from this table.
6. Select **Save**.

| Mark | Button | What it becomes |
| --- | --- | --- |
| `${1:text}` | **Place to fill in** | A place that `Tab` stops at, with `text` in it until you type over it. `Tab` visits places in the order of their numbers, and the same number twice is filled in once. `${1}` starts empty. |
| `${selection}` | **Selected text** | The text that was selected. Without a selection, a place to fill in. |
| `${0}` | **Where the cursor ends** | The last stop, wherever it stands in the text. |

This snippet emphasizes a term and adds it to the index:

```latex
\emph{${selection}}\index{${1:term}}
```

A snippet of yours takes the place of a built-in one with the same trigger. To give a snippet a keyboard shortcut, find it under **Settings → Keyboard**. See [Change a shortcut](/reference/keyboard-shortcuts/#change-a-shortcut).

**Export** saves your snippets as one JSON file, and **Import** adds the snippets from such a file to yours, leaving out the ones you have already.

## Symbols

The symbol palette finds a Greek letter, an operator, an arrow, or another character by its name and writes it in the format of the open file. Open it with `Ctrl+Shift+S` (`Cmd+Shift+S` on macOS), with **Insert symbol** in the format toolbar, or with the command of that name in the command palette.

Type any of these into the search field:

- What people call the symbol, such as `less than or equal` or `arrow`.
- The LaTeX command, with or without its backslash, or the Typst name.
- The character itself, such as `≤`, or the way you would type it, such as `<=`.

The arrow keys move through the symbols, `Enter` inserts the highlighted one, and `Esc` closes the palette. Its name and what will be inserted stand at the bottom. With an empty search field, the symbols that you used last come first, and the row of buttons below the field jumps to a group.

- **LaTeX files** get the command, such as `\leq`. When it comes from a package, the palette names the package. If the document does not load it, a message offers to add it to the main file.
- **Typst files** get the name, such as `lt.eq`, and the character itself in running text. The names are those of the Typst version that is built into Typeward. An older `typst` program that you installed may not know all of them.
- **Markdown files** get the LaTeX command for math and the character itself for text.

Outside of a formula, a mathematical symbol brings its own dollar signs. Right next to a formula, it becomes part of that formula. Accents and letter styles, such as `\hat{}`, go around the text that you selected.

Turn on **Keep open** to insert several symbols in a row. The palette then stays until you close it, and you can go on typing in the text next to it. The shortcut takes you back to its search field.

## Insert commands

The buttons of the format toolbar and the command palette's **Format** group insert the constructs you need most. The dialect follows the active file, not the project, so a `README.md` inside a LaTeX project gets Markdown syntax:

| Command | LaTeX | Typst | Markdown |
| --- | --- | --- | --- |
| Inline code | `\texttt{...}` | `` `...` `` | `` `...` `` |
| Heading | `\section{...}` | `= ...` | `# ...` |
| Bulleted list | `itemize` environment | `- ` lines | `- ` lines |
| Numbered list | `enumerate` environment | `+ ` lines | `1. ` lines |
| Block quote | `quote` environment | `#quote(block: true)[...]` | `> ...` |
| Inline math | `$...$` | `$...$` | `$...$` |
| Equation | `equation` environment | `$ ... $` block | `$$ ... $$` |
| Figure | `figure` environment with `\includegraphics`, `\caption{}`, `\label{fig:}` | `#figure` block with `image("")` and `caption: []` | `![]()` |
| Table | `table` environment with a `tabular` skeleton | `#table` block with `columns: 2` | pipe-table skeleton |
| Link | `\href{...}{text}` | `#link("...")[text]` | `[text](...)` |
| Citation | `\cite{...}` | `@...` | `[@...]` |

Insert a citation in a LaTeX file and the cursor lands inside the braces, where the built-in index completes the key. That works with no language server installed.

## Bold, italic, and underline

The three text styles are the only formatting commands with keyboard shortcuts, and they follow the active file's dialect as well:

| Style and shortcut | LaTeX | Typst | Markdown |
| --- | --- | --- | --- |
| Bold, `Ctrl+B` (`Cmd+B` on macOS) | `\textbf{...}` | `*...*` | `**...**` |
| Italic, `Ctrl+I` (`Cmd+I` on macOS) | `\textit{...}` | `_..._` | `*...*` |
| Underline, `Ctrl+U` (`Cmd+U` on macOS) | `\underline{...}` | `#underline[...]` | none |

Markdown has no underline construct, so `Ctrl+U` does nothing in `.md` files and the toolbar hides the button. The behavior matches a word processor:

- With a selection, the style wraps it and keeps it selected, so styles compound: bold, then italic.
- With a bare caret, Typeward inserts the empty construct and leaves the cursor inside.
- With several lines selected, the two list commands convert each line into an item.

## Format toolbar

The toolbar sits under the file tabs whenever the active file takes prose formatting: `.tex`, `.sty`, `.cls`, `.typ`, `.md`, `.markdown`. For `.bib` files and images the whole bar and the formatting shortcuts disappear, since a bold wrap inside a BibTeX entry would corrupt it. Its buttons come in three groups:

- Text style: **Bold**, **Italic**, **Underline**, **Inline code**.
- Structure: **Heading**, **Bulleted list**, **Numbered list**, **Block quote**.
- Insert: **Insert inline math**, **Insert equation**, **Insert figure**, **Insert table**, **Insert link**, **Insert citation**, **Insert symbol**.

Typeward hides the buttons a dialect lacks rather than graying them out. For `.tex` files the toolbar also carries the **Source** and **Visual** switch. See [Visual editing for LaTeX](/editor/visual-editing/).

Every toolbar action is also a command in the command palette, `Ctrl+K` (`Cmd+K` on macOS). **Insert symbol** is under the **Editor** group and the others are under **Format**. The palette titles those **Inline code**, **Heading**, **Bulleted list**, **Numbered list**, **Block quote**, **Insert inline math**, **Insert equation**, **Insert figure**, **Insert table**, **Insert link**, and **Insert citation**. They come without a keyboard shortcut, because only bold, italic, and underline have one from the start. You can [give each of them one](/reference/keyboard-shortcuts/#change-a-shortcut).

Focus mode hides the toolbar with the rest of the editor chrome, and `Ctrl+B`, `Ctrl+I`, and `Ctrl+U` keep working. See [Focus mode and keybindings](/editor/focus-and-vim/).

## Known limitations

- Reference and citation completion is LaTeX only. Typeward clears the index in Typst projects, where tinymist completes everything except snippets.
- Snippets are for the source. In [visual editing](/editor/visual-editing/), triggers do not expand and the snippet commands are not in the palette.
- Only `.tex` and `.bib` files open with the LaTeX editor language. A `.sty` or `.cls` file contributes its labels to the index but is offered only snippets.

## See also

- [Labels, references, and navigation](/editor/latex-navigation/)
- [Search, replace, and navigation](/editor/search-and-navigation/)
- [Visual editing for LaTeX](/editor/visual-editing/)
- [Editor overview](/editor/overview/)
