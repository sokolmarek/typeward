---
title: Typst projects
description: What a Typst project needs, how it compiles, and every place Typst differs from LaTeX in Typeward.
---

This page explains what a Typst project needs in Typeward and where it differs from a LaTeX project. A Typst project compiles to a PDF in the same source pane and preview pane, and it uses the same projects library, sidebar, version history, and review tools. For LaTeX projects and their engines, see [Choosing a compile engine](/getting-started/compile-engines/).

## What a Typst project needs

Nothing. Every desktop build of Typeward contains a Typst compiler, so a Typst project compiles on a machine that has nothing else installed. Two tools add to that when they are on your `PATH`:

- With `typst`, Typeward compiles with that tool instead, unless you choose otherwise. See [Choose the Typst compiler](#choose-the-typst-compiler).
- With `tinymist`, the source pane adds completion, diagnostics, and **Outline** symbols. Without it, the source pane and the **Outline** work on Typeward's own parsing.

## Known limitations

These features belong to the LaTeX side of the app, and a Typst project does not get them.

- **System TeX**, **Tectonic**, the build menu, the engine name in the status bar, and the **Build** section of **Project settings** are all LaTeX-only.
- An installed `typst` records no link between source and PDF. Jumping in either direction, review highlights on the PDF, and the **PDF + annotations** export all need the built-in compiler.
- Chapter drafts stay LaTeX-only, because **Draft this chapter** is built on LaTeX's `\includeonly`. See [Chapter drafts](/compiling/chapter-drafts/).
- The visual editor renders `.tex` files only. See [Visual editing for LaTeX](/editor/visual-editing/).
- The label index skips `.typ` files. Key completion without a server, **Rename label**, and **Find references** belong to [LaTeX navigation](/editor/latex-navigation/), and go to definition in a `.typ` file needs `tinymist`.

## Choose the Typst compiler

**Settings → Compile & preview** holds a **Typst compiler** setting that applies to every Typst project.

| Choice | What compiles |
| --- | --- |
| **Automatic** (default) | The `typst` tool on your `PATH`, or the built-in compiler when there is none |
| **Built in** | The compiler inside Typeward |
| **Installed typst** | The `typst` tool on your `PATH` |

Choose **Built in** to jump between source and PDF. Choose **Installed typst** when a document needs a Typst version other than the one Typeward contains. The first line of a build log names the built-in version.

Both read the same document in the same way. The project folder is the root, so a path that begins with `/` starts there, and a document cannot read a file outside that folder. Both download packages from [Typst Universe](https://typst.app/universe) the first time a document imports them. **Compile offline** in the same section stops the built-in compiler from doing so.

Typeward looks for the installed tool on your `PATH`, never in the project folder. A `typst` executable inside a project you opened is never the one that runs. With **Installed typst** selected and no tool found, the compile fails with this message:

```
typst is not on PATH; install it from https://typst.app/download or `cargo install typst-cli`
```

## New Typst projects

A Typst project starts the same way as a LaTeX one, from `Ctrl+N` (`Cmd+N` on macOS) or **New project** in the projects library. The dialog asks for a format, and it describes the **Typst** card as "Modern alternative to LaTeX". Typeward creates a folder under your projects root holding a starter `main.typ`. That file is a level-one `=` heading with the project name and one line of body text. **Document language** adds a line such as `#set text(lang: "cs")`, which sets the hyphenation and words such as "Contents".

A template start is the other route, through **Template** in the dialog's "Or start from:" strip. Two built-in Typst templates ship. **Typst article** has **Title** and **Author** variables that substitute into `main.typ` at create time, and **Typst sample** is a finished page to change. Any Typst project can become a reusable template of your own through **Save project as template**. See [Project templates](/projects/templates/).

Existing folders import as Typst projects too. **Import folder** and repository clones look for a main file at the top level. They take `main.tex`, then the `.tex` file that looks most like a whole document, then `main.typ`, then any other `.typ`. A folder with no `.tex` and at least one `.typ` therefore opens as a Typst project.

You can change the main file later. Select **Project settings** at the bottom of the sidebar, then pick one of the project's `.typ` files under **Main file**. See [Files and folders](/projects/files-and-folders/).

## The compile loop

`Ctrl+Enter` (`Cmd+Enter` on macOS) runs **Compile**. The compile button in the preview toolbar does the same thing. `Ctrl+S` (`Cmd+S` on macOS) runs **Save and compile**, which saves every dirty buffer and then compiles once. Every compile saves first, so the compiler always sees what is on screen.

Typst projects follow the global **Compile after autosave** setting in **Settings → Compile & preview**, which is off by default. Typst has no per-project build settings, so the global value is the only one in play. With it on, an autosave triggers a recompile as well. See [Per-project build configuration](/compiling/build-configuration/) for what a LaTeX project can override.

The build log opens with the compiler that ran. For the built-in one, that line holds its version and the main file. For an installed `typst`, it is the command line:

```
$ typst compile --root . main.typ
```

Output streams into the **All logs** tab while the build runs, and the primary toolbar button turns into a red **Stop** that kills the process tree. Typeward stops a runaway build after ten minutes and reports it as an error.

The PDF lands beside the entry file as `<main file stem>.pdf`, so `main.typ` produces `main.pdf`. The viewer restores your scroll offset when it reloads the [PDF preview](/preview/pdf-preview/).

With the built-in compiler, `Ctrl+J` (`Cmd+J` on macOS) scrolls the preview pane to the text under the cursor. Double-click a page to go the other way. Both need a compile in the current session, because the compiler keeps the links in memory.

:::caution[The Compile options popover is the LaTeX one]
The **Compile options** popover next to the compile button belongs to the LaTeX build. Its **Compile after autosave** switch does apply. **Stop on first error** describes LaTeX compiles and changes nothing about a Typst build.
:::

## Typst diagnostics

Typeward turns every problem the compiler reports into a card in the **Errors** or **Warnings** tab of the logs panel. A hint from the compiler is part of the card it belongs to. For the common errors, Typeward adds one sentence of its own below the message.

The place the compiler names decides where selecting the card jumps.

| Place in the diagnostic | Where the card jumps |
| --- | --- |
| A file of the project | That place in the file |
| A file inside a package | The line of your project that calls the package, when the compiler names it |
| No place at all | The main file, line 1 |

`F8` and `Shift+F8` move the cursor through the problems of the last build. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/#step-through-the-problems). The output of the compiler is always in **All logs**.

## Editor support

The source pane treats `.typ` files as Typst throughout: highlighting, the **Outline**, the format toolbar, comments, the spelling check, and word counts all use the Typst dialect. The highlighter is a compact one rather than a full Typst parser. It colors comments, strings, math runs, headings, function and variable hashes, emphasis, and brackets.

### tinymist

Typeward starts tinymist, the Typst language server, when a Typst project opens and the `tinymist` binary is on your `PATH`. What that adds:

- Completion as you type
- Diagnostics as squiggles in the source pane
- Document symbols for the **Outline**
- Documentation of the function under the pointer
- Go to definition with `F12` or `Ctrl+click` (`Cmd+click` on macOS), across files
- **Format document** with `Shift+Alt+F`

Without tinymist, the completion list holds only [snippets](/editor/autocomplete-and-snippets/#snippets). There is no error, no notification, and no setting to switch it on: presence on `PATH` is the only control. If you install tinymist while a project is open, run **Restart language server** from the command palette.

Typeward sends the server no configuration of its own, so it runs on its defaults. Typeward resolves tinymist from `PATH` only, never from the project folder.

The **Outline** still fills without tinymist. The built-in parser reads `=` heading lines and nests them by the number of `=` marks. See [Search, replace, and navigation](/editor/search-and-navigation/).

### Markup the format toolbar writes

The format toolbar and the matching command palette entries insert Typst markup in `.typ` files. The three text styles come with a shortcut: `Ctrl+B` (`Cmd+B` on macOS) for bold, `Ctrl+I` (`Cmd+I` on macOS) for italic, and `Ctrl+U` (`Cmd+U` on macOS) for underline. **Insert symbol** has `Ctrl+Shift+S` (`Cmd+Shift+S` on macOS). The rest are toolbar buttons and palette commands that come without one.

Each action inserts a fixed piece of Typst markup.

| Action | Markup inserted |
| --- | --- |
| Bold | `*text*` |
| Italic | `_text_` |
| Underline | `#underline[text]` |
| Inline code | `` `text` `` |
| Heading | `= ` |
| Bulleted list | `- ` |
| Numbered list | `+ ` |
| Block quote | `#quote(block: true)[...]` |
| Inline math | `$...$` |
| Equation | `$ ... $` on its own line |
| Figure | `#figure(image("..."), caption: [])` |
| Table | `#table(columns: 2, ...)` |
| Link | `#link("...")[text]` |
| Citation | `@`, with the cursor after it for the key |

See [Autocomplete, snippets, and formatting](/editor/autocomplete-and-snippets/) for how these inserts behave around a selection.

### Comments, references, and grammar

The line comment token is `//`, and block comments use `/* ... */`. **Toggle comment** in the [editor context menu](/editor/context-menu/) writes the line form. The sidebar word count leaves out comments, code, and definitions, and counts the text inside content blocks.

Citations use Typst's `@key` syntax. Picking an entry in the **Refs** tab writes `@key` at the cursor, and every reference source works the same in a Typst project as in a LaTeX one.

The aggregated bibliography lands in the project's `.typeward` folder, at `.typeward/citations/library.bib`. Typeward never edits your document to load it, so the `#bibliography` call that points at that file is yours to write. See [How references work](/references/how-references-work/).

[Spelling and grammar](/editor/grammar-checking/) reads `.typ` files as Typst, so code and markup are left out and only prose is checked. The language comes from `#set text(lang: "cs")` in the main file.

## Exports

**Export PDF** and **Source bundle (.zip)** behave the same as in any project. **Word (.docx)** and **HTML** convert Typst input through pandoc, which must be on your `PATH`. Typst input needs pandoc 3.1.12 or newer, and an older build fails with a message ending "is too old for Typst input; 3.1.12+ required". See [Exporting your work](/projects/exports/).

## What stays the same

Typst projects are ordinary Typeward projects. [Version history](/projects/version-history/) versions `.typ` files exactly as it versions `.tex` files, and autosave and crash recovery cover every text file. The projects library, templates, git, and cloud sync do not care which format a project uses. Where a page in these docs does not name a format, it applies to both.

## See also

- [Choosing a compile engine](/getting-started/compile-engines/)
- [Per-project build configuration](/compiling/build-configuration/)
- [Autocomplete, snippets, and formatting](/editor/autocomplete-and-snippets/)
- [Project templates](/projects/templates/)
- [Exporting your work](/projects/exports/)
