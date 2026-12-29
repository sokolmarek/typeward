---
title: What is new
description: What changed in each version of Typeward, in plain words and newest first, and what to check before you update.
---

This page lists what changed in each version of Typeward, newest first, and what to check before you update. To install an update, see [How updates work](/reference/updates/).

## Version 0.2.0

December 2026

### Compiles and the PDF

- **Typst needs no installation.** Typeward contains a Typst compiler and uses it when no `typst` tool is installed. See [Choose the Typst compiler](/getting-started/typst/#choose-the-typst-compiler).
- **Common errors come with an explanation.** One sentence says what to do, the text marks the place, and `F8` moves to the next problem. See [Step through the problems](/compiling/compiling-latex/#step-through-the-problems).
- **The PDF has a search, links, and an outline.** See [Find text in the PDF](/preview/pdf-preview/#find-text-in-the-pdf).
- **Jumps between source and PDF need no TeX distribution.** They work with the bundled Tectonic engine and with the built-in Typst compiler. See [Forward and inverse search](/preview/pdf-preview/#forward-and-inverse-search).

### Source pane

- **Find and replace works in the whole project**, with `Ctrl+Shift+F` (`Cmd+Shift+F` on macOS). See [Search the whole project](/editor/search-and-navigation/#search-the-whole-project).
- **You can write your own snippets** and expand them with `Tab`. See [Write your own snippet](/editor/autocomplete-and-snippets/#write-your-own-snippet).
- **A symbol palette finds a symbol by its name.** See [Symbols](/editor/autocomplete-and-snippets/#symbols).
- **Pictures and spreadsheet cells can be pasted** as a figure or a table. See [Paste a picture or a table](/editor/autocomplete-and-snippets/#paste-a-picture-or-a-table).
- **Formulas show as they will be typeset** while you write them. See [Math preview](/editor/autocomplete-and-snippets/#math-preview).
- **Several cursors and folding** are part of the source pane. See [Edit in several places at once](/editor/search-and-navigation/#edit-in-several-places-at-once) and [Fold sections and blocks](/editor/search-and-navigation/#fold-sections-and-blocks).

### Languages

- **Spelling follows the language of your document.** Typeward offers 47 dictionaries to download, and grammar rules stay English only. See [Spelling and grammar](/editor/grammar-checking/).
- **A new project asks for its language** and sets up hyphenation and words such as "Contents". See [Create a project](/getting-started/first-project/#create-a-project).
- **The interface is in English and Czech.** Czech is marked as a draft, because no native speaker has read all of it. See [Language](/reference/settings/#language).

### Projects, git, and sync

- **Git has branches, earlier commits, and comparisons.** See [Work on a branch](/projects/git/#work-on-a-branch) and [Look at earlier commits](/projects/git/#look-at-earlier-commits).
- **Version history marks changes inside a line** and folds away what is the same. See [Version history](/projects/version-history/).
- **Cloud sync notices what other programs change**, and it asks before it deletes many files on the server. See [Know when Typeward syncs](/projects/cloud-sync/#know-when-typeward-syncs).
- **Review comments of a Typst project can go into the PDF.** See [Export a PDF with your review comments](/projects/exports/#export-a-pdf-with-your-review-comments).
- **The first launch ends on a finished page.** A sample document opens and compiles. See [Your first project](/getting-started/first-project/).

### Keyboard and settings

- **Every command can have a shortcut of your choice.** See [Change a shortcut](/reference/keyboard-shortcuts/#change-a-shortcut).
- **Settings finds every setting by its name.** The command palette finds them too. See [Settings reference](/reference/settings/).

### Fixed problems of version 0.1.1

- An update could install while a file was still unsaved. Typeward now stops and names the files.
- Settings that Typeward could not read at launch were replaced by the default ones.
- Cloud sync could lose one version of a file that had changed in two places.
- With **Autosave** off, unsaved text of one project could be offered as the recovery copy of another.
- **Font size** in **Settings** had no effect.
- Find did not find some commands, such as `\textbf`, `\newpage`, and `\ref`.
- A main file in a subfolder, chosen on Windows, was not found on macOS and Linux.
- On a Mac with Apple silicon, macOS called a downloaded copy damaged and offered no way to open it.
- On Linux, an open project could keep the processor busy while nobody typed.
- On Fedora 45, the `.rpm` package did not install OpenSSL 3, without which Typeward does not start.

### Differences you will notice

- **Toggle focus mode** moved to `Ctrl+Shift+D` (`Cmd+Shift+D` on macOS), because its old keys now search the project.
- A `latexmkrc` that comes with a project no longer runs until you allow it. See [Project latexmkrc](/compiling/build-configuration/#project-latexmkrc).
- The text in the source pane can change its size, because the **Font size** you once chose now applies.
- The PDF opens at **Fit width** unless you chose another zoom.
- On macOS, the title bar goes with the theme: it is dark with a dark theme.

### Before you update to 0.2.0

- Save your open files first. The version you have carries out the update, and 0.1.1 does not stop for a file that it cannot save.
- On 0.1.0, install the new version by hand once. See [Moving from v0.1.0](/reference/updates/#moving-from-v010).
- On Linux, a copy installed from a `.deb` or `.rpm` package asks for an administrator password.
- On Fedora 45, the update of an `.rpm` package inside the app can fail. Download the new `.rpm`, and run `sudo dnf install ./Typeward-0.2.0-1.x86_64.rpm` in the folder you saved it to. On ARM, the name ends in `aarch64.rpm`.
- If the update does not install, download the new version and install it over the old one. Your projects and settings stay. See [Manual installation](/reference/updates/#manual-installation).

## Version 0.1.1

November 2026

- Typeward moved to [its new repository](https://github.com/sokolmarek/typeward), and the documentation moved to typeward.com.
- Bundled components received security updates.
- No feature changed.

### Before you update to 0.1.1

Version 0.1.0 cannot find this version by itself, so install it by hand once. From 0.1.1 on, the update inside the app works.

## Version 0.1.0

September 2026

The first public beta, for Windows, macOS, and Linux:

- LaTeX and Typst projects in plain folders, with a [PDF preview](/preview/pdf-preview/)
- [Visual editing for LaTeX](/editor/visual-editing/) and [chapter drafts](/compiling/chapter-drafts/)
- [References](/references/how-references-work/) from Zotero, Mendeley, DOI, and arXiv
- [Git](/projects/git/), [cloud sync](/projects/cloud-sync/), and [import from Overleaf](/getting-started/import-from-overleaf/)
- [Templates](/projects/templates/), [crash recovery](/projects/autosave-recovery/), and [exports](/projects/exports/)

## See also

- [How updates work](/reference/updates/)
- [Typeward releases page](https://github.com/sokolmarek/typeward/releases), with the release notes (changelog) and the files of each version
