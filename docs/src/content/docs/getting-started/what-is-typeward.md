---
title: What is Typeward
description: "Typeward is a source-available desktop editor for LaTeX and Typst: plain-folder projects, local compiling, no account, and no paid tier."
---

This page explains what Typeward is, what every build contains, and where to go next in these docs. Typeward is a source-available desktop app for writing, compiling, and previewing LaTeX and Typst projects. It runs on Windows, macOS, and Linux, and everything it does happens on your own machine.

## Where to start

Start from the row that matches what you already have.

| What you have | Where to go |
| --- | --- |
| No app yet | [Install on Windows](/getting-started/install-windows/), [Install on macOS](/getting-started/install-macos/), or [Install on Linux](/getting-started/install-linux/) |
| The app, and no PDF yet | [Your first project](/getting-started/first-project/) |
| A project on Overleaf | [Importing from Overleaf](/getting-started/import-from-overleaf/) |
| No LaTeX experience | [LaTeX basics in Typeward](/getting-started/latex-basics/) |
| A Typst project | [Typst projects](/getting-started/typst/) |

## Plain-folder projects

A Typeward project is a plain folder on your disk, and your `.tex`, `.typ`, `.bib`, and figure files sit in it as ordinary files. You can open them in another tool, back them up however you like, or hand the project to a co-author as a zip. New projects go under the projects root, which is `Documents/Typeward` by default. You can move it to any other folder inside Documents.

Typeward keeps its own bookkeeping in the project's `.typeward` folder: project metadata, crash-recovery snapshots, the aggregated bibliography, and similar files. See [Data locations, credentials, and uninstall](/reference/data-locations/).

## Local compiles

Every compile runs on your machine. LaTeX projects use your TeX distribution or the bundled Tectonic engine, and Typst projects use the built-in compiler or your own `typst` command-line tool. Compiled output lands in the project folder, the same place a command-line compile puts it. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/) and [Typst projects](/getting-started/typst/).

## No account and no telemetry

Typeward runs without an account, and it collects nothing about how you use it.

- There is no account of any kind. No sign-in screen exists, Typeward runs no server, and there is nothing to subscribe to.
- There is no telemetry and no crash reporting.
- There is one automatic network request: a check for a newer release on GitHub shortly after launch. It carries no identifiers, and you can turn it off. See [How updates work](/reference/updates/).
- Every other connection goes to a service you set up, or fetches something you need: packages during a compile, a citation you look up, or a dictionary you download.

Optional integrations use your own credentials. Zotero, Mendeley, and a WebDAV server keep theirs in your operating system's keyring, and git uses the same credential helper your command line uses. Typeward stores none of them in a plain file, and sends them nowhere except to the service you pointed them at. See [Privacy and network behavior](/reference/privacy-and-network/).

## Source available

Typeward is licensed under the MIT License with the Commons Clause condition. You may use it for anything including commercial work, read the source, modify it, fork it, and redistribute it free of charge. The one right the clause withholds is selling Typeward itself.

The source, the issue tracker, and the installers for Windows, macOS, and Linux all live in the [Typeward repository](https://github.com/sokolmarek/typeward), and every release so far is a public beta. The [releases page](https://github.com/sokolmarek/typeward/releases) has the newest version, and [What is new](/reference/whats-new/) lists what changed in each one. You can also build the app yourself. See [Build from source](/getting-started/build-from-source/).

For the license, the third-party notices, and how to contribute, see [License and third-party components](/reference/license/).

## Features in every build

Typeward has no editions and no paid tier. Every build contains every feature, for every user, and no feature sits behind a plan.

### Editor

- [Editor overview](/editor/overview/): syntax highlighting, one tab per open file, the **Files** tab and the **Outline** in the sidebar, and the command palette on `Ctrl+K` (`Cmd+K` on macOS).
- [Search, replace, and navigation](/editor/search-and-navigation/): find and replace in one file or in the whole project, and jump by file name or heading.
- [Autocomplete, snippets, and formatting](/editor/autocomplete-and-snippets/): built-in completion for `\ref` and `\cite` that needs no extra tooling, snippets of your own, and a symbol palette. The texlab and tinymist language servers add to it when they are on your PATH.
- [Visual editing for LaTeX](/editor/visual-editing/): work through a rendered view of your `.tex` files, with the file on disk staying the verbatim source you wrote.
- [Themes and appearance](/editor/themes/): six built-in themes, plus custom JSON themes.
- [Focus mode and keybindings](/editor/focus-and-vim/): focus mode, plus Vim or Emacs keybindings for the source pane.
- [Keyboard shortcuts](/reference/keyboard-shortcuts/): every shortcut of the app, and how to change one.

### Citations and cross-references

- [How references work](/references/how-references-work/): Zotero (local and web), Mendeley, and DOI or arXiv lookup, aggregated into one bibliography per project.
- [Labels, references, and navigation](/editor/latex-navigation/): jump from a `\ref` or `\cite` to where it is defined, preview the target on hover, and rename a label across the project.

### Compilation and preview

- [Choosing a compile engine](/getting-started/compile-engines/): your TeX distribution, or the bundled Tectonic engine, which needs no TeX distribution on the machine.
- [Chapter drafts](/compiling/chapter-drafts/): after a full compile, recompile only the chapter you are editing, with cross-references and page numbers intact.
- [PDF preview](/preview/pdf-preview/): a live preview with text search, links, the outline, and jumps in both directions, from source to PDF and back.
- [Markdown preview](/preview/markdown-preview/): a live rendered view of `.md` files inside a project, math included.

### Projects and history

- [Project templates](/projects/templates/): built-in LaTeX and Typst templates, plus saving any project back out as a template of your own.
- [Importing from Overleaf](/getting-started/import-from-overleaf/): bring an existing project over from a zip export, or clone the git bridge.
- [Version history](/projects/version-history/): local per-file history with diff and restore.
- [Autosave and crash recovery](/projects/autosave-recovery/): edits reach the disk after a short pause, and what could not be saved is offered back after a crash.
- [Review comments and TODOs](/editor/review-comments/): comments anchored to lines in your source, kept in the project's `.typeward` folder rather than in the text.

### Version control, sync, and export

- [Git in Typeward](/projects/git/): commit, compare, restore, switch branches, clone, pull, and push over HTTPS, using your own git identity and credential helper. Typeward ships its own git library, so you need no git installation.
- [Cloud sync with WebDAV](/projects/cloud-sync/): optional sync against a WebDAV server you control, such as Nextcloud, ownCloud, or a NAS. No Typeward server is involved.
- [Exporting your work](/projects/exports/): PDF, a source bundle, a PDF with your annotations, and Word or HTML through pandoc.

### Optional assistance

- [AI assistant](/ai/overview/): off until you turn it on in **Settings**. With it off, no AI code path runs and Typeward makes no AI request.
- [Spelling and grammar](/editor/grammar-checking/): spelling in the language of your document and grammar in English, off until you turn it on in **Settings**. The check runs inside the app, and no text leaves your machine.

## Known limitations

Every feature these docs describe ships in the build you downloaded. These are the limits of that build.

- The ARM64 builds for Windows and Linux come without the Tectonic engine, so on those you install a LaTeX engine yourself. See [Choosing a compile engine](/getting-started/compile-engines/).
- The releases are desktop builds only. An Android app for tablets is part of the source code, and you can [build it yourself](/getting-started/build-from-source/#build-for-an-android-tablet).
- Typeward pulls fast-forward only and has no merge-conflict UI. Resolve a diverged history with an outside git client. See [Git in Typeward](/projects/git/).
- Typeward is a single-user editor with no real-time collaboration. Git and cloud sync cover asynchronous co-authoring.
- The AI assistant offers one provider in **Settings**, a local Ollama. **Settings** lists no cloud provider row, so it takes no cloud API key.
- Builds carry no code signature and no notarization, so Windows SmartScreen and macOS Gatekeeper warn you the first time you launch. Your install guide walks through the prompt.

## See also

- [Editor overview](/editor/overview/)
- [Privacy and network behavior](/reference/privacy-and-network/)
- [Data locations, credentials, and uninstall](/reference/data-locations/)
- [License and third-party components](/reference/license/)
- [Troubleshooting](/troubleshooting/troubleshooting/)
- [FAQ](/troubleshooting/faq/)
