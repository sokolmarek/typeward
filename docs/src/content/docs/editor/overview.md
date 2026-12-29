---
title: Editor overview
description: "Every region of the editor named once: top bar, sidebar, Outline, file tabs, format toolbar, source pane, preview pane, logs panel, and status bar."
---

The editor shows one project: the sidebar lists its files, the source pane holds the file you are editing, and the preview pane renders the compiled PDF. Selecting a project in the [projects library](/projects/library/) opens the editor on that project, and the project pill in the top bar switches to another one. This page names every region once, and the rest of these docs reuse those names.

![Screenshot of the Typeward editor with a project open, showing where the regions this page names are.](../../../assets/screens/app/editor.png)

## Top bar

The project pill carries the project name, and selecting it opens the **Recent** list of your other projects and **Back to all projects**. The **Search files and commands…** field in the middle opens the command palette, which finds the files of the project and everything that Typeward can do. See [Search from the command palette](/editor/search-and-navigation/#search-from-the-command-palette).

The dot beside that field reads **Saved** or **Unsaved** for the active file. Typeward saves that file for you while **Autosave** is on. See [Autosave and crash recovery](/projects/autosave-recovery/).

The rest of the top bar holds these controls:

- **Compile** is here while the preview pane and its own compile button are not on screen, for example in the **Editor only** layout.
- The branch chip names the current git branch in a project that is a git repository. See [Git in Typeward](/projects/git/#open-the-scm-tab).
- The sync badge shows the sync state in projects backed by a WebDAV server, and is absent in every other project. Select it for the details and for **Sync now**. See [Cloud sync with WebDAV](/projects/cloud-sync/).
- **Project history** opens the local version history popover. See [Version history](/projects/version-history/).
- **Layout** sets the pane arrangement and the position of the logs panel.
- **Notifications** opens a drawer that keeps what you may have missed: available updates, project deadlines, sync conflicts, and new review comments from co-authors. The problems of a compile are in the logs panel, not here.
- **Settings**, or `Ctrl+,` (`Cmd+,` on macOS) from anywhere, opens **Settings**. **Settings → Editor** holds font size, line numbers, autosave, and the **Keybindings** setting. The compile defaults are under **Settings → Compile & preview**. See [Settings reference](/reference/settings/).

## Sidebar

The sidebar is tabbed. **Files**, **Search**, **Review**, and **TODO** are always present, and **Refs** and **SCM** appear when they have something to show.

- **Files** is the file tree, headed **File tree** with **New folder** and **New file** buttons. Create, rename, move, and import files from this tab. See [Files and folders](/projects/files-and-folders/).
- **Search** finds and replaces text in all files of the project. `Ctrl+Shift+F` (`Cmd+Shift+F` on macOS) opens it. See [Search the whole project](/editor/search-and-navigation/#search-the-whole-project).
- **Refs** appears once a reference manager is configured, and lists your reference entries. See [How references work](/references/how-references-work/).
- **SCM** appears when the project folder is a git repository, and holds your changes, the commits so far, and the branches. See [Git in Typeward](/projects/git/).
- **Review** and **TODO** carry live counters: open comment threads on **Review**, and scanned markers plus open TODO threads on **TODO**. See [Review comments and TODOs](/editor/review-comments/).

The sidebar footer holds a **Project settings** gear and live word counts. **Words in file** covers the active file and becomes **Words selected** while text is selected. **In project** adds up the main file and every file it includes. The counts take in text, headings, captions, and footnotes, and leave out commands, math, comments, code, tables, and the bibliography.

## Outline

The **Outline** section of the sidebar shows the active file's heading tree, and selecting an entry jumps the cursor there. The section collapses, and it is hidden while the **Search** tab is open. A file with no headings reads **No headings in this file.** A file type with no heading structure, such as `.bib` or `.txt`, reads **Outline unavailable for this file type.** See [Search, replace, and navigation](/editor/search-and-navigation/).

## File tabs

Each open file gets a tab showing its project-relative path, a colored dot while the file has unsaved changes, and a close button. Right-clicking a tab offers **Close**, **Close others**, and **Close saved**.

Opening a project brings back the tabs you had open in it, the active tab, and the cursor position in each file. Files that no longer exist are skipped. Typeward keeps this list on your computer, not in the project.

With more tabs than fit, the strip scrolls sideways, also with the mouse wheel, and the active tab stays in view.

`Ctrl+W` (`Cmd+W` on macOS) closes the active tab. `Ctrl+Tab` and `Ctrl+Shift+Tab` cycle through the open tabs, using the literal `Ctrl` key on every platform, including macOS. See [Keyboard shortcuts](/reference/keyboard-shortcuts/).

## Format toolbar

When the active file takes prose formatting (`.tex`, `.sty`, `.cls`, `.typ`, `.md`, and `.markdown` files, but not `.bib`), a format toolbar appears between the file tabs and the source pane. It carries style, structure, and insert groups, and for `.tex` files a **Source** and **Visual** switch at its end. See [Visual editing for LaTeX](/editor/visual-editing/).

## Source pane

The source pane is the text editor itself. Each part of it has its own guide:

- [Autocomplete, snippets, and formatting](/editor/autocomplete-and-snippets/): completion from the built-in project index and from the optional language servers, your own snippets, the symbol palette, and the insert commands behind the format toolbar.
- [Labels, references, and navigation](/editor/latex-navigation/): `Ctrl+click` (`Cmd+click` on macOS) or `F12` jumps from a `\ref` or `\cite` to its definition. The page also covers hover previews, label warnings, and a project-wide label rename.
- [Search, replace, and navigation](/editor/search-and-navigation/): find and replace in a file or in the project, go to a file or a line, the command palette, and the **Outline**.
- [Spelling and grammar](/editor/grammar-checking/): a check on your own machine in the language of your document, off until you turn it on.
- [Editor context menu](/editor/context-menu/): what right-clicking offers in the source pane.
- [Focus mode and keybindings](/editor/focus-and-vim/): `Ctrl+Shift+D` (`Cmd+Shift+D` on macOS) hides the surrounding regions, and the **Keybindings** setting switches the source pane to Vim or Emacs bindings.
- [Themes and appearance](/editor/themes/): how the editor looks.

## Preview pane

The preview pane renders the compiled PDF. Its toolbar holds the compile button, a compile-options caret, page navigation, zoom, **Find in PDF**, and **PDF outline**. The button reads **Compile** until a PDF is showing, **Recompile** afterwards, and **Stop** while a cancelable compile runs. See [PDF preview](/preview/pdf-preview/).

Three more controls share that toolbar:

- The **Export** menu. See [Exporting your work](/projects/exports/).
- A **Logs** toggle, while the logs position is **In preview panel**.
- An **AI** toggle, once you switch the assistant on. See [AI assistant](/ai/overview/).

When the active tab is a Markdown file, the pane switches to a live [Markdown preview](/preview/markdown-preview/).

## Logs panel

The logs panel holds the compile output. The **Layout** menu gives it two positions. **In preview panel**, the default, makes it a tab next to the PDF, and **Bottom drawer** puts it in a strip under the source pane.

Either position carries five tabs, most of them badged with a count: **All logs**, **Errors**, **Warnings**, **Info**, and **Spelling**. The **Spelling** tab lists spelling and grammar problems while the check is on. Typeward parses errors and warnings from the raw log into clickable cards. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).

## Status bar

The status bar shows the cursor position and the language of the active file. In LaTeX projects it also names the effective engine, for example **pdfLaTeX**. Select the name to open the build menu. See [Per-project build configuration](/compiling/build-configuration/). Four indicators can appear at its end, each only when it has something to say:

- **Not saved** and a file name mean that Typeward could not save the file, or that another program changed or deleted it. Select it to try again or to decide what to keep. See [Autosave and crash recovery](/projects/autosave-recovery/).
- **Restarting texlab** means that the language server crashed and is starting again. **texlab stopped, restart** starts it when you select it. For Typst, both name tinymist. See [Language servers](/editor/autocomplete-and-snippets/#language-servers).
- The spelling indicator counts spelling and grammar problems, for example **3 problems**, and selecting it opens the **Spelling** tab. While the check is off, it reads **Spelling off** and turns the check on. For a language without a dictionary, it offers the download, for example **Get Czech dictionary, 3.8 MB**. See [Spelling and grammar](/editor/grammar-checking/).
- The compile indicator says how the last compile went: how long it took and how many warnings it left, for example **1.5 s, 2 warnings**, or the number of errors. Select it to read them in the logs panel. It is absent until you compile for the first time after opening the project. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).

## Layout and what persists

The **Layout** button in the top bar sets the pane arrangement: **Split view** (the default), **Editor only**, **PDF only**, or **Detached preview**. **Detached preview** moves the PDF into its own window. See [PDF preview](/preview/pdf-preview/). In a window narrower than 1024 pixels, the panes have an arrangement of their own. The menu then offers only the position of the logs, and **Reattach preview** while the preview is detached.

`F6` moves the keyboard focus to the next pane, in the order sidebar, source, preview, and logs, and `Shift+F6` moves it to the previous one.

Typeward keeps the layout you set, with one exception:

| Part of the layout | How you change it | Across restarts |
| --- | --- | --- |
| Pane arrangement | **Layout → Pane layout** | Kept |
| Logs position | **Layout → Logs** | Kept |
| Sidebar width | Drag the sidebar's edge, between 200 and 440 px. Double-click it to reset | Kept |
| Source and preview split | Drag the divider between the panes. Double-click it to reset | Kept |
| **Detached preview** | **Layout → Pane layout** | The PDF returns to the preview pane |

Focus mode uses the same split between the source pane and the preview pane, so leaving focus mode puts them back exactly where they were.

## See also

- [Keyboard shortcuts](/reference/keyboard-shortcuts/)
- [Settings reference](/reference/settings/)
- [Glossary](/reference/glossary/)
