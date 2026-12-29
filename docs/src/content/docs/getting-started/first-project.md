---
title: Your first project
description: Finish the first-run setup, create a LaTeX project, and compile it to a PDF, all on your own machine.
---

This tutorial takes you from a fresh install to a compiled PDF on screen. It assumes Typeward is installed and assumes no LaTeX experience. For a Typst project, see [Typst projects](/getting-started/typst/).

## Before you start

There is no account and no sign-in: every step in this tutorial happens on your machine, on ordinary files you can open in your file manager.

## Finish the first-run setup

The first launch opens one screen. It says what your machine can compile, and it offers a finished sample document.

![Screenshot of the first-run screen, which says what compiles on your machine and offers a sample.](../../../assets/screens/onboarding/welcome.png)

The menu in the corner sets the language of the app, English or Czech. You can change it later in [Settings](/reference/settings/#language).

1. Wait until the heading **Checking what this computer can compile…** changes to **Ready to compile LaTeX and Typst**.
2. Under **Start with a sample**, keep the format that Typeward selected, or select the other one.
3. Select **Open the sample**.

You should now see the sample in the editor, with its finished page in the preview pane. It is one page with a figure, an equation, a citation, and a cross-reference. The sample is an ordinary project in your library, so change anything, and delete it when you no longer need it.

Typeward selects **LaTeX** when a TeX distribution is on your `PATH`. Otherwise it selects **Typst**, because Typst is built in and compiles offline. A LaTeX compile with the bundled **Tectonic** engine downloads about 40 MB of packages the first time, and the preview pane says so while that happens.

If instead the heading reads **Ready for Typst. LaTeX needs one more thing.**, your build comes without a LaTeX engine. Install TeX Live or Tectonic, then select **Check again**, and restart Typeward if it does not find the engine. See [Choosing a compile engine](/getting-started/compile-engines/).

If the first-run screen never appears, Typeward has run before. The projects library offers **Open the sample** as long as it is empty, and both samples are also in the [template gallery](/projects/templates/).

:::tip[The sample is optional]
**Go to the library** skips the sample. Typeward sets the engine from what it found either way, and you can change it later in **Settings**.
:::

## Create a project

Typeward creates the project folder for you, under your projects root.

![Screenshot of the New project dialog, where you name the project and pick the LaTeX format.](../../../assets/screens/app/new-project.png)

1. In the projects library, select **New project**. From the sample, **Back to all projects** in the project pill leads there. The dialog reads "Pick a format. Typeward creates a folder under your projects root with a starter file."
2. In **Name**, type a name for your project, and leave **Deadline (optional)** empty.
3. Under **Format**, select **LaTeX**, described in the dialog as "main.tex + bib + figures".
4. In **Document language**, select the language you write in. It starts as the language of your system.
5. Select **Create**.

You should now see `main.tex` open in the source pane, with your project's files under the **Files** tab in the sidebar. See [Editor overview](/editor/overview/).

Typeward created the folder under your projects root, `Documents/Typeward` by default, and named it after the project. If instead the folder name differs from the name you typed, Typeward replaced everything other than letters, digits, hyphens, and underscores with a hyphen.

For every language other than English, the starter file loads the language, for example with `\usepackage[czech]{babel}`. LaTeX then hyphenates by the rules of that language and writes words such as "Contents" in it. Change that line to change the language later. A language with another alphabet, such as Russian or Greek, also needs other font lines above it. Arabic, Chinese, Hebrew, Hindi, Japanese, Korean, Persian, and Thai need another LaTeX engine or other fonts, so the dialog offers them for [Typst projects](/getting-started/typst/) only.

Your `.tex` files, `.bib` files, and figures stay ordinary files that other tools can open, sync, or track with git, and compile output lands beside them. Typeward keeps its own bookkeeping in the project's `.typeward` folder. See [Files and folders](/projects/files-and-folders/).

## Compile the project

The starter `main.tex` carries a title block and one line of body text, and it compiles as it stands.

1. In the source pane, type a sentence of your own on a new line after `\maketitle`.
2. Press `Ctrl+S` (`Cmd+S` on macOS), which runs **Save and compile**.

While the compile runs, the preview toolbar button turns into a red **Stop** with an elapsed-time ticker beside it. The first compile with the bundled **Tectonic** engine downloads the packages your document needs, so it takes noticeably longer than the compiles after it.

You should now see your sentence in the PDF in the preview pane, and the preview toolbar button reads **Recompile**. If instead the compile fails, the logs panel holds the errors. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).

`Ctrl+S` saves every open file with unsaved changes and then compiles once, whatever the **Compile after autosave** setting says.

Autosave is on by default, so Typeward writes your edits to disk after a short idle pause and you rarely need to save by hand. Crash-recovery snapshots catch edits that never reached disk. See [Autosave and crash recovery](/projects/autosave-recovery/).

## Next steps

- [Compiling LaTeX and reading errors](/compiling/compiling-latex/) covers the whole compile loop, the log tabs, and how to read a LaTeX error.
- [Choosing a compile engine](/getting-started/compile-engines/) explains what **System TeX** and the bundled **Tectonic** engine each give you.
- [LaTeX basics in Typeward](/getting-started/latex-basics/) tours LaTeX itself, from sections to cross-references.
- [Project templates](/projects/templates/) starts a project from a document class and a title block instead of a bare starter file.
- [Importing from Overleaf](/getting-started/import-from-overleaf/) moves an Overleaf project in with a zip export or the git bridge.
- [Git in Typeward](/projects/git/) clones a repository into a new project, then stages, commits, and pushes from inside the app.
