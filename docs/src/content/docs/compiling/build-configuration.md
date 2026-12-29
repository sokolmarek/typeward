---
title: Per-project build configuration
description: "Every setting in the build menu: engine, recipe, shell-escape and latexmkrc approval, SyncTeX, auto-compile, cleanup, and where the PDF lands."
---

This page lists every setting in the build menu, which holds one LaTeX project's own engine, recipe, and compile options. For the compile loop, error reporting, and jumps between source and PDF, see [Compiling LaTeX and reading errors](/compiling/compiling-latex/). Each setting falls back to a global default until the project overrides it.

| Setting | Default | What it does |
| --- | --- | --- |
| **Engine** | The global **Default engine** setting | Selects the engine this project compiles with. |
| **Recipe** | **Latexmk (auto)** | Sets which programs run, and in what order. |
| **Shell-escape** | Off | Lets the document run external programs during a compile. |
| **Project latexmkrc** | Off, and shown only when the project has one | Lets `latexmk` run the project's own configuration file. |
| **SyncTeX** | On | Generates the sync data forward and inverse search need. |
| **Stop on first error** | The global setting, which ships on | Halts the compile at the first error. |
| **Compile after autosave** | The global setting, which ships off | Recompiles the project each time autosave writes your changes. |

The engine name in the status bar, for example **pdfLaTeX**, opens the build menu.

![Screenshot of the status bar with the engine name pdfLaTeX, the control that opens the build menu.](../../../assets/screens/app/build-pill.png)

## Engine

The build menu picks a concrete engine for one project. The global **Default engine** setting chooses only between **System TeX** and **Tectonic**. See [Choosing a compile engine](/getting-started/compile-engines/).

| Engine | What it does |
| --- | --- |
| **pdfLaTeX** | What a project without an override compiles with when the global setting is **System TeX**. |
| **XeLaTeX** | Handles documents that use system fonts through `fontspec`. Selectable here, never in **Settings**. |
| **LuaLaTeX** | The Lua-extended engine, also `fontspec`-capable. Selectable here, never in **Settings**. |
| **Tectonic** | The bundled, self-contained engine. It needs no TeX distribution and downloads packages on demand. |

With the default recipe, the three **System TeX** engines run through `latexmk` from your TeX distribution, with `-pdf`, `-xelatex`, or `-lualatex`. If `latexmk` is missing or fails, Typeward calls the engine binary (`pdflatex`, `xelatex`, or `lualatex`) directly. After a failure, the log marks the switch. Typeward repeats the engine and runs `bibtex`, `biber`, and `makeindex` as the document needs them.

The engine also decides whether chapter drafts are available. **Draft this chapter** needs one of the **System TeX** engines. With **Tectonic** selected it refuses with `chapter drafts need a latexmk/pdflatex engine (Tectonic has no \includeonly fast path)`. See [Chapter drafts](/compiling/chapter-drafts/).

## Recipe

For the **System TeX** engines, the recipe decides which programs run, and in what order.

| Recipe | What runs |
| --- | --- |
| **Latexmk (auto)** | The default. `latexmk` handles bibliography and rerun passes automatically. |
| **Engine only (×2)** | Two engine passes, no bibliography. |
| **Engine + BibTeX** | Engine, `bibtex`, then two more engine passes, for classic `.bib` workflows. |
| **Engine + Biber** | Engine, `biber`, then two more engine passes, for `biblatex` documents. |

The three recipes whose names start with **Engine** bypass `latexmk` entirely and always run the same passes. A computer without a working `latexmk` does not need them. If `bibtex` or `biber` is missing from `PATH`, the compile still finishes, and the log records that citations were left unresolved.

**Tectonic** runs its own bibliography passes, so the menu replaces this section with a line saying the recipe is ignored.

## Shell-escape

Shell-escape is off until you turn it on. It lets the document run external programs during a compile, which packages such as `minted` need. That same power lets a document run any program at all, so Typeward gates it twice:

- The **Shell-escape** toggle in the build menu carries the hint **Lets the document run programs (needs approval)**.
- Turning that toggle on raises a native confirmation dialog, which grants or refuses shell-escape for this project on this machine.

Typeward stores the answer in its app data on that machine, never in the project folder, so a project you cloned or downloaded cannot arrive with the permission already granted. See [Data locations](/reference/data-locations/).

Decline the dialog and compiles run without the flag. A stored refusal shows as **Blocked on this machine. Re-approve…** in the menu and in **Project settings**, and selecting it clears the block and asks again.

With **Tectonic**, the same grant is what switches the engine out of its hardened mode. Without the grant Tectonic compiles with `--untrusted`; with it Typeward passes `-Z shell-escape` instead.

:::danger[Approved programs run with your permissions]
Approve shell-escape only for projects whose sources you trust. Every program the document starts runs under your user account.
:::

## Project latexmkrc

A `latexmkrc` or `.latexmkrc` file configures `latexmk`, and it is a program: `latexmk` runs the code in it before every compile. Typeward therefore leaves out one that comes with a project until you allow it. Your own file, in your home folder, keeps working.

The **Project latexmkrc** toggle appears in the build menu when three things are true:

- The project carries such a file next to its main file or in the project folder.
- The recipe is **Latexmk (auto)**.
- The engine is one of the **System TeX** engines.

Turning it on raises a native confirmation dialog, and the answer covers this project on this machine. It is a separate decision from shell-escape: approving one never approves the other.

The approval covers the file as it was when you gave it. If the file changes later, for example through a pull or a sync, Typeward stops using it until you turn the toggle on again. Read the file before you do: Typeward does not check other files that a `latexmkrc` loads.

While the file is left out, each compile adds a card that says so. It is in the **Info** tab after a good build and in the **Warnings** tab after a failed one.

:::danger[An approved file runs with your permissions]
Read the file before you allow it, and allow it only for projects whose sources you trust.
:::

Typeward forgets both approvals when a project is deleted, and when a new project is created, duplicated, cloned, or imported at the same path.

## SyncTeX

**SyncTeX** is on by default and carries the hint **Forward/inverse search between source and PDF**. It generates the sync data that forward and inverse search need. With it off, jumping between source and PDF stops working.

## Stop on first error

**Stop on first error** follows the global setting, which ships on, so the compile halts at the first error. Turned off, LaTeX pushes past errors and collects every diagnostic in one pass, usually producing a best-effort PDF. **Tectonic** always halts at the first error, whatever this switch says.

## Compile after autosave

**Compile after autosave** follows the global setting, which ships off. On, an autosave recompiles the project. `Ctrl+S` (`Cmd+S` on macOS) compiles either way. If you save while a compile is running, Typeward compiles once more when it ends, so the PDF catches up with your last edit.

The PDF toolbar changes the global values, not the ones of this project. Its **Compile options** popover edits the global **Compile after autosave** and **Stop on first error** settings. The per-project values live in the build menu and in the **Build** section of **Project settings…**.

## Clean auxiliary files

**Clean auxiliary files** in the menu's footer deletes the regenerable artifacts and keeps the PDF. It removes the main file's whole set at both locations a PDF can land in, plus every `.aux` in the project tree. A multi-file document leaves one `.aux` per included chapter. A `.bbl` file stays unless the project has a `.bib` file and a bibliography program has run, because it can be the only copy of your bibliography. The report is either **Nothing to remove. The build directory was already clean.** or the number of files removed.

The classic case is a build wedged by a stale `.aux` file, usually after a change to the bibliography setup. Every compile then fails at `\begin{document}` no matter what you edit. The log parser recognizes that state and raises a warning that reads **Use Clean auxiliary files in the build menu, then compile again.** The command palette has **Clean auxiliary files** too.

## Main file

**Project settings…** in the menu's footer opens the project settings dialog. Its **Main file** section lists the project's `.tex` files, described as **The entry file the compiler builds.** The selected file is the compile root. In a multi-file project, where chapters arrive through `\input` or `\include`, the main file is the file that contains `\begin{document}`.

## PDF output location

Typeward compiles in place, exactly as running the tools yourself would, and creates no separate build directory. The two engine families disagree on where the PDF goes.

- **System TeX engines** (`latexmk`, `pdflatex`, `xelatex`, `lualatex`) run with the project root as their working directory and pass no output-directory flag. The PDF is `<main file stem>.pdf` in the project root, so a main file at `chapters/thesis.tex` produces `thesis.pdf` at the top of the project, not `chapters/thesis.pdf`.
- **Tectonic** writes beside its input, so `chapters/thesis.tex` produces `chapters/thesis.pdf`.

The two locations coincide only when the main file sits at the top level, which is the common case. Auxiliary files (`.aux`, `.log`, `.bbl`, `.synctex.gz`, and the rest) follow the same rule as the PDF for whichever engine produced them.

## Strictly offline Tectonic builds

Tectonic reaches the network for packages it has not cached yet. **Compile offline** in **Settings → Compile & preview** prevents that for every project by adding Tectonic's `--only-cached` flag.

The setting is off by default, because a first compile with a cold cache would fail instead of downloading. A normal online build warms the cache. The setting has no effect on the **System TeX** engines, which Typeward never tells to fetch anything.

## How these values are stored

Typeward stores every value in the build menu per project, inside the project's `.typeward` folder, in `project.json` under `build`. A value set here wins over the matching global default under **Settings → Compile & preview**, and an unset value follows that default. **Reset to global defaults** at the bottom of the menu clears every override at once, which returns the project to the global settings.

## See also

- [Compiling LaTeX and reading errors](/compiling/compiling-latex/)
- [Choosing a compile engine](/getting-started/compile-engines/)
- [Chapter drafts](/compiling/chapter-drafts/)
- [Data locations, credentials, and uninstall](/reference/data-locations/)
