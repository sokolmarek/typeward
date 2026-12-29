---
title: Troubleshooting
description: Compile failures, missing engines and language servers, SyncTeX, credential problems, and how to read Typeward's logs when something breaks.
---

This page covers the failures you can hit while compiling, editing, exporting, and connecting an integration, and it names the exact message Typeward shows for each one. Typeward reports every failure inside the running app: compile problems in the logs panel, and most other problems as a toast at the moment they happen. For questions that are not failures, see [FAQ](/troubleshooting/faq/).

## Start here

Find your symptom, then open the section that fixes it.

| Symptom | Where to look |
| --- | --- |
| No LaTeX project compiles at all | [`No LaTeX engine on PATH`](/troubleshooting/troubleshooting/#no-latex-engine-on-path) |
| A Typst project does not compile | [`typst is not on PATH`](/troubleshooting/troubleshooting/#typst-is-not-on-path) |
| A tool you installed stays invisible to Typeward | [Typeward cannot see a tool you installed](/troubleshooting/troubleshooting/#typeward-cannot-see-a-tool-you-installed) |
| LaTeX does not know a command | [`Undefined control sequence`](/troubleshooting/troubleshooting/#undefined-control-sequence) |
| LaTeX asks for a dollar sign | [`Missing $ inserted`](/troubleshooting/troubleshooting/#missing--inserted) |
| LaTeX does not know an environment | [`Environment align undefined`](/troubleshooting/troubleshooting/#environment-align-undefined) |
| The log names a missing picture or `.tex` file | [A picture or chapter file is not found](/troubleshooting/troubleshooting/#a-picture-or-chapter-file-is-not-found) |
| The log names a missing `.sty` file | [A package is missing](/troubleshooting/troubleshooting/#a-package-is-missing) |
| One citation comes out as a question mark | [A citation is undefined](/troubleshooting/troubleshooting/#a-citation-is-undefined) |
| The build runs forever, or stops after ten minutes | [`latexmk timed out after 10 minutes`](/troubleshooting/troubleshooting/#latexmk-timed-out-after-10-minutes) |
| The build fails after a change to the bibliography setup | [`Stale auxiliary files are blocking this build`](/troubleshooting/troubleshooting/#stale-auxiliary-files-are-blocking-this-build) |
| Every citation comes out as a question mark | [`bibtex exit: not found on PATH`](/troubleshooting/troubleshooting/#bibtex-exit-not-found-on-path) |
| Citations in a chapter draft stay unresolved | [Citations stay unresolved in a chapter draft](/troubleshooting/troubleshooting/#citations-stay-unresolved-in-a-chapter-draft) |
| A document needs shell-escape | [`You must invoke LaTeX with the -shell-escape flag`](/troubleshooting/troubleshooting/#you-must-invoke-latex-with-the--shell-escape-flag) |
| A card says that files changed that git uses to run programs | [A document changed files that git runs](/troubleshooting/troubleshooting/#a-document-changed-files-that-git-runs) |
| Completion, hover, and jump to definition do nothing | [Completions never appear](/troubleshooting/troubleshooting/#completions-never-appear) |
| The PDF does not jump to the matching source line | [Double-clicking the PDF does not jump to the source](/troubleshooting/troubleshooting/#double-clicking-the-pdf-does-not-jump-to-the-source) |
| The preview shows an older PDF than your source | [`Preview is stale`](/troubleshooting/troubleshooting/#preview-is-stale) |
| The preview shows a PDF from a previous session | [`From last build`](/troubleshooting/troubleshooting/#from-last-build) |
| An export to Word or HTML fails | [`pandoc was not found on PATH`](/troubleshooting/troubleshooting/#pandoc-was-not-found-on-path) |
| An integration asks for its credentials again | [Integration credentials do not stick](/troubleshooting/troubleshooting/#integration-credentials-do-not-stick) |
| Every setting is back to its default | [Settings went back to their defaults](/troubleshooting/troubleshooting/#settings-went-back-to-their-defaults) |
| Typeward closed unexpectedly | [The app crashed](/troubleshooting/troubleshooting/#the-app-crashed) |

## Where failures appear

Typeward keeps no error log on disk and sends nothing anywhere on its own, so everything you need is in the running app. See [Privacy and network behavior](/reference/privacy-and-network/) for what that means in detail.

The logs panel is a tab next to the preview pane by default, and the **Layout** menu can move it to a **Bottom drawer** under the source pane. Its five tabs are **All logs**, **Errors**, **Warnings**, **Info**, and **Spelling**.

**All logs** holds the raw compiler output, streamed live while the build runs. With a TeX distribution or an installed `typst`, the log shows each command before its output (`$ latexmk ...`). The **Errors**, **Warnings**, and **Info** tabs hold the diagnostics parsed out of that log, and each card jumps to the file and line it was attributed to. Diagnostics that came from a distribution or package file stay collapsed behind a **Show N from packages and classes** toggle. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).

The status bar shows the compile indicator: a duration with a check when the build succeeded, the number of errors with a red mark when it failed. Selecting it opens the logs panel, on the **Errors** tab after a failure. When no logs panel is on screen (focus mode, an editor-only layout, or a detached preview), a failed compile raises a **Compile failed** toast with a **View errors** action.

Most other problems surface as a toast at the moment they happen. An export that you start from the **Export** menu shows its error in that menu. Typeward writes no diagnostics log, no crash report, and no usage data, and **Settings** has no Diagnostics panel.

## Engines and external tools

### `No LaTeX engine on PATH`

The full line reads `No LaTeX engine on PATH (pdflatex not found). Install MiKTeX/TeX Live or pick the Tectonic engine in the build menu.` Builds without the bundled Tectonic, which are those for ARM64 Windows and ARM64 Linux, leave out the second half.

Typeward could not find `pdflatex` on your `PATH`, or `xelatex` or `lualatex` when one of those engines is selected. Either no TeX distribution is installed, or the one you installed is invisible to Typeward.

Two fixes work, cheapest first:

- In the build menu, pick the bundled **Tectonic** engine, which needs no TeX distribution at all.
- Install MiKTeX or TeX Live, then restart Typeward.

Both options are covered in [Choosing a compile engine](/getting-started/compile-engines/).

To confirm what Typeward itself can see, open **Settings → Compile & preview**. With **Default engine** set to **System TeX**, the status line under the engine picker reports what was found:

- `No TeX installation detected; the Tectonic engine runs without one`
- `latexmk is missing, so Typeward repeats the engine itself`, which compiles documents in full
- `latexmk does not run without Perl, so Typeward repeats the engine itself`, which does the same
- The version of `latexmk`, for example `latexmk 4.88 · pdflatex found`

The **Re-check** button probes again without restarting the app.

### `typst is not on PATH`

The full line reads `` typst is not on PATH; install it from https://typst.app/download or `cargo install typst-cli` ``.

This is the same problem in a Typst project. It appears only when **Typst compiler** in **Settings → Compile & preview** is set to **Installed typst** and the tool is not on your `PATH`.

To fix it, do one of the following:

- Set **Typst compiler** to **Automatic** or **Built in**. The built-in compiler needs no installation.
- Install the `typst` command-line tool, then restart Typeward.

See [Typst projects](/getting-started/typst/).

### `Tectonic is not included in this build`

The full line reads `` Tectonic is not included in this build and was not found on PATH. Install tectonic, or pick a different engine in Settings. (Developers: run `npm run fetch:tectonic`.) ``

This appears on the ARM64 Windows and Linux builds, which ship without a bundled Tectonic binary, and in a build you compiled yourself without running `npm run fetch:tectonic`.

To fix it:

1. Install the `tectonic` command-line tool so it is on your `PATH`, or install MiKTeX or TeX Live and pick **pdfLaTeX**, **XeLaTeX**, or **LuaLaTeX** in the build menu.
2. If you built the app yourself, run `npm run fetch:tectonic` and build again.

See [Choosing a compile engine](/getting-started/compile-engines/) and [Build from source](/getting-started/build-from-source/).

### Typeward cannot see a tool you installed

Typeward resolves every external tool (the TeX engines, `synctex`, `pandoc`, `texlab`, `tinymist`) against the `PATH` of the process it was launched from, and never against the project folder. Excluding the project folder is deliberate: a binary planted inside a project can never run.

On macOS, Typeward merges your login shell's `PATH` at startup with `/usr/local/bin`, `/opt/homebrew/bin`, `/opt/local/bin`, `/Library/TeX/texbin`, and `~/.cargo/bin`. A Finder or Dock launch therefore finds MacTeX, Homebrew, and cargo installs the same way a terminal launch does. Quitting and reopening Typeward is normally enough after installing something new.

On Windows and Linux, Typeward inherits the environment of whatever launched it, with no fix-up:

1. Restart Typeward.
2. If the tool is still invisible, sign out and back in, because Explorer or your desktop session still holds the old `PATH`.
3. Start Typeward again.

## Compile failures

LaTeX errors cascade, so fix the first one and compile again before you work through the rest. For the errors that writers meet most, the card in the **Errors** tab adds a sentence that says what to do.

### `Undefined control sequence`

LaTeX met a command that it does not know. Either the name of the command is misspelled, or the document does not load the package that defines it.

To fix it:

1. On the line that the card names, check the spelling of the command.
2. Load the package that defines the command with `\usepackage{...}` before `\begin{document}`. For example, `\includegraphics` comes from `graphicx`, and `\toprule` comes from `booktabs`.
3. Compile again.

### `Missing $ inserted`

LaTeX met a math symbol outside a formula. The usual cause is an underscore (`_`) or a caret (`^`) in plain text, for example in a file name. A formula that lacks one of its dollar signs has the same effect.

To fix it:

1. For a plain underscore, write `\_`.
2. For a formula, put a dollar sign on both sides, as in `$x_1$`.
3. Compile again.

### `Environment align undefined`

The full line reads `LaTeX Error: Environment align undefined.`, with the name of your environment in place of `align`. No package that the document loads defines the environment that starts with `\begin{align}`.

To fix it:

1. Check the spelling of the name in `\begin{...}` and `\end{...}`.
2. Load the package that defines the environment before `\begin{document}`. For example, `align` comes from `amsmath`, `tikzpicture` from `tikz`, and `lstlisting` from `listings`.
3. For an environment of your own, such as a theorem, define it with `\newtheorem` or `\newenvironment`.

### A picture or chapter file is not found

An error such as ``LaTeX Error: File `chapters/intro.tex' not found.`` names your file. There is no file at the path that the document names. The name is misspelled, or the file is in another folder.

A chapter that the document loads with `\include` gives no error. The PDF comes without the chapter, and the **All logs** tab reads `No file chapters/intro.tex.`

Capital letters can be the cause too. Windows and macOS usually accept `Plot.png` for `plot.png`, and Linux does not, so the same project can compile on one computer and fail on another.

To fix it:

1. In the **Files** tab, compare the name and the folder of the file with the path in the document, letter by letter.
2. Write the path from the folder of the main file, also when the command stands in a chapter that is in a subfolder.
3. Separate the folders with `/`, on Windows too.

### A citation is undefined

The line in the **Warnings** tab reads ``LaTeX Warning: Citation `einstein1905' on page 1 undefined``, with the key of your citation. The bibliography has no entry with that key, so the PDF shows a question mark or the key itself in its place.

To fix it:

1. Compare the key in `\cite{...}` with the keys in your `.bib` file.
2. If the entry is missing, add it. See [How references work](/references/how-references-work/#citations-in-your-document).
3. Check that the document loads the file, with `\bibliography{...}` or `\addbibresource{...}`.
4. If every citation is undefined, see [`bibtex exit: not found on PATH`](/troubleshooting/troubleshooting/#bibtex-exit-not-found-on-path).

This is a warning, not an error. You can ignore it unless the citation is still undefined in a full compile.

### A package is missing

A log line like `File 'xyz.sty' not found` or `Tectonic failed to download "xyz.sty"` means the document wants a package your setup does not have. What to do next depends on the engine.

| Engine | What to do |
| --- | --- |
| **Tectonic** | Check your network connection and compile again, because packages download on demand during the first compile that needs them. |
| **MiKTeX** | Enable on-the-fly package installation. |
| **TeX Live** | Run `tlmgr install <package>`. |

If a Tectonic compile fails offline every time, check **Compile offline** in **Settings → Compile & preview**. While it is on, Tectonic compiles from its cache and downloads nothing. The built-in Typst compiler follows the same switch, and its error names the package that is not on your computer.

### Letters are missing from the PDF

The **Warnings** tab reads `The font does not have these characters, so they are missing from the PDF:` and lists them. For Typst it reads `No font has these characters, so the PDF shows empty boxes instead:`. The build itself succeeds, because neither compiler counts a missing letter as an error.

| Document | What to do |
| --- | --- |
| LaTeX with **Tectonic**, **XeLaTeX**, or **LuaLaTeX**, and the package `fontenc` | Remove the line that loads `fontenc`. These engines read the letters of all languages without it. |
| LaTeX with a font of your choice | Choose a font that has the characters, with `\setmainfont` from the package `fontspec`. |
| Typst | Choose a font that has them, with `#set text(font: ...)`. |

### `latexmk timed out after 10 minutes`

The log ends with `latexmk timed out after 10 minutes; build aborted.`, and a Typst build writes the equivalent `error:` line. Ten minutes is Typeward's hard ceiling on a single compiler run, and on the deadline Typeward kills the whole process tree.

A document that hits the ceiling is almost always looping. The log capture keeps both the head and the tail of the output, so the last TeX lines before the stall survive even in an enormous log.

You do not have to wait for the ceiling. While a build runs, the preview toolbar's primary button turns into a red **Stop**, which kills the process tree and returns to idle with a **Compile stopped** message.

### `Stale auxiliary files are blocking this build`

The full warning reads `Stale auxiliary files are blocking this build (often after changing the bibliography setup). Use Clean auxiliary files in the build menu, then compile again.` The log parser raised it because it found the signature of a wedged `.aux` set.

To clear it:

1. In the status bar, select the engine name, for example **pdfLaTeX**, to open the build menu.
2. At the bottom of the build menu, select **Clean auxiliary files**.
3. Compile again.

**Clean auxiliary files** deletes what the next compile makes again, such as the `.aux` and `.log` files, and leaves the PDF alone. See [Per-project build configuration](/compiling/build-configuration/).

### `bibtex exit: not found on PATH`

The build log contains `[bibtex exit: not found on PATH; citations left unresolved]`, or the same line for `biber`, and your citations come out as question marks. The document or the recipe asked for a bibliography pass, and that tool is not installed. The line for `makeindex` ends in `the index is not up to date` instead.

Install `bibtex` or `biber` with your TeX distribution. If the document does not use the tool that the message names, switch the recipe in the build menu to **Latexmk (auto)**, which picks the right one.

Tectonic runs its own bibliography passes and ignores the recipe entirely.

### Citations stay unresolved in a chapter draft

A chapter draft never runs a bibliography pass. Citations added since the last full build therefore stay unresolved until you compile the whole document again. See [Chapter drafts](/compiling/chapter-drafts/).

### `You must invoke LaTeX with the -shell-escape flag`

A package such as `minted` has to start another program, and the document compiled with shell-escape off. Shell-escape lets a document run arbitrary programs while it compiles, so Typeward makes it a per-project, per-machine decision. Without the approval, Typeward compiles with shell-escape off, whatever the project asks for.

To approve it:

1. In the build menu, turn on shell-escape for the project.
2. Approve the native prompt that follows.

The approval is recorded outside the project, so copying or cloning a project never carries its approval along. If you declined once, the toggle's hint reads **Blocked on this machine. Re-approve…**, and selecting that clears the block and prompts again.

### The project's latexmkrc is ignored

The **Info** tab, or the **Warnings** tab after a failed build, shows a card such as `latexmkrc was not used, because the code in it runs on this computer.`, and the build may differ from the one your co-authors get. A `latexmkrc` is a program that `latexmk` runs, so Typeward asks before it uses one that came with a project.

The card says `it changed after you allowed it` when you approved an earlier version of the file.

It says `latexmk did not run on this computer` when you allowed the file, but Typeward had to run the engine directly. Install `latexmk` together with Perl, then compile again. The **All logs** tab shows what `latexmk` said.

To allow it, read the file, then turn on **Project latexmkrc** in the build menu and approve the native prompt that follows. See [Per-project build configuration](/compiling/build-configuration/#project-latexmkrc).

### A document changed files that git runs

The **Errors** tab shows a card that begins with `While this document compiled, files changed that git uses to run programs:`, followed by up to five file names. It appears after a build that you stopped, too. A document may write files into its project while it compiles, and some TeX distributions let it write into the `.git` folder too. Git runs a hook from there at your next commit.

If you or a tool of yours changed those files at the same moment, ignore the card. It stays until the files change again or Typeward restarts. Otherwise do this before you use git in the project:

1. Delete each named file that is in a `hooks` folder.
2. Open every other named file, such as `.git/config`, in a text editor, and remove each line that you do not recognize.
3. If the card names `more in .git than could be read`, look through the `.git` folder yourself. If the list ends with `and 3 more` or another number, check the rest of the `hooks` folder too.
4. Find out where the document comes from before you compile it again.

### The project folder contains a program named like a TeX tool

On Windows, the compile stops with `This project's folder contains pdflatex.exe, which Windows would run instead of your TeX installation.` The name in the message varies. A document has no reason to ship such a file, and Windows prefers the copy in the working folder over the installed one.

If you did not put the file there, never open it. Move it out of the project folder, then compile again.

## Source pane and preview pane

### Completions never appear

Typeward starts a language server when a project opens: `texlab` for LaTeX, `tinymist` for Typst. Both are resolved from your `PATH`, and a missing one is passed over silently. No toast appears and no setting turns them on, because presence on the `PATH` Typeward sees is the only switch.

So the symptom is an absence. If completion beyond `\ref` and `\cite` never appears, the server is missing from the `PATH` Typeward sees.

To restore full completion:

1. Install `texlab` for a LaTeX project, or `tinymist` for a Typst project.
2. Confirm that the server runs in a terminal.
3. Run **Restart language server** from the command palette. If the server still does not start, a message names the reason.
4. Restart Typeward if your `PATH` has changed, because a running app keeps the old one.

If the server stays invisible after a restart, see [Typeward cannot see a tool you installed](/troubleshooting/troubleshooting/#typeward-cannot-see-a-tool-you-installed).

In a LaTeX project, a great deal keeps working without any server, because it comes from Typeward's own project index rather than from the language server:

- Uncapped `\ref` and `\cite` completion, with section and bibliography titles
- Jump to definition and hover previews for labels and citations
- The `Reference to undefined label "<key>"` and `Label "<key>" is defined more than once` warnings

See [Labels, references, and navigation](/editor/latex-navigation/). A Typst project has no such index, so `tinymist` is the only source of completion there.

A server that was running and crashed is a different case. The status bar says that it is restarting, and after repeated crashes a message offers **Restart**. Compiling, preview, and [visual editing for LaTeX](/editor/visual-editing/) never need a language server.

### Double-clicking the PDF does not jump to the source

In a LaTeX project, the jumps read the `.synctex.gz` file that a compile writes next to the PDF. Without that file, nothing in the app reports its absence.

To get it back:

1. Open the build menu and turn on **SyncTeX**.
2. Compile the project.

Three things depend on the file: forward search with `Ctrl+J` (`Cmd+J` on macOS), double-click inverse search, and the scroll anchor that keeps your place across recompiles. Everything else works without it. A project that you moved or renamed needs one compile as well, because the file holds the old folder.

A Typst project does not use SyncTeX. It jumps in both directions after a compile with the built-in compiler, and not after one with an installed `typst`. See [Choosing a compile engine](/getting-started/compile-engines/), [Typst projects](/getting-started/typst/), and [PDF preview](/preview/pdf-preview/).

### `Preview is stale`

The ribbon reads `Preview is stale. Showing the last successful compile`. The most recent compile failed, so the previous PDF is still on screen.

To get back to a current PDF:

1. Select **View errors** in the ribbon to open the diagnostics.
2. Fix the first error the cards report.
3. Compile again.

### `From last build`

The ribbon reads `From last build. Nothing compiled yet this session`. Typeward found a PDF from a previous session on disk and seeded the preview with it.

This is a notice, not an error. One compile replaces the seeded PDF with a live result.

## Export failures

### `pandoc was not found on PATH`

The full line reads `pandoc was not found on PATH; install it from pandoc.org to export Word/HTML`. Word and HTML export shell out to pandoc, which Typeward does not bundle.

To fix it:

1. Install pandoc.
2. Restart Typeward.

### `pandoc is too old for Typst input`

The full line reads `pandoc <version> is too old for Typst input; 3.1.12+ required`. Exporting a Typst project through pandoc needs pandoc 3.1.12 or newer.

To fix it:

1. Upgrade pandoc.
2. Export again.

### `No comment could be placed in the PDF`

The **PDF + annotations** export finds the place of a comment through SyncTeX in a LaTeX project, and through the built-in compiler in a Typst project. This message means that neither knew the lines of your comments. Compile the project, then export again. An installed `typst` records no positions, so in a Typst project set **Typst compiler** to **Built in** first.

For what a LaTeX project needs, see [Double-clicking the PDF does not jump to the source](/troubleshooting/troubleshooting/#double-clicking-the-pdf-does-not-jump-to-the-source). For the export itself, see [Exporting your work](/projects/exports/).

## Integrations and credentials

Typeward has no account and no sign-in of its own. The only secrets it stores are the ones an optional integration needs: a Zotero Web API key, a Mendeley sign-in, or a WebDAV app password. Those go into the OS keyring under service names beginning with `typeward.`, never into a file. The interface can write, probe, and delete them, and it can never read them back.

Nothing in the editor depends on the keyring. Editing, compiling, preview, templates, exports, and version history work with no keyring at all. [Git in Typeward](/projects/git/) authenticates through your own git credential helper rather than through Typeward's keyring entries.

### Integration credentials do not stick

A credential you saved is gone the next time the integration needs it, or saving it fails outright. On Windows, the Credential Manager caps a single credential at 2560 bytes, and Typeward does not split secrets across entries, so an unusually long token can fail to store. On macOS, a locked Keychain prompts you, and that prompt comes from the OS, not from Typeward.

To start clean:

1. Under **Settings → Integrations**, open **References** or **Cloud storage**.
2. Select **Disconnect** for the integration, which deletes its keyring entry.
3. Connect it again.

You can also delete `typeward.*` entries by hand in Credential Manager, Keychain Access, Seahorse, or KWallet. Which entry belongs to what is listed in [Data locations](/reference/data-locations/), and the per-provider setup steps are in [Connecting reference managers](/references/connecting-reference-managers/) and [Cloud sync](/projects/cloud-sync/).

### Saving an integration credential fails with `keyring error`

The message begins `keyring error:` and continues with whatever your operating system's credential store reported. On Linux and BSD, a Secret Service provider must be running, such as `gnome-keyring` or KWallet. Minimal window manager setups often have none, which is why the Debian package declares `libdbus-1-3`.

To fix it:

1. Install and start a Secret Service provider.
2. Connect the integration again.

See [Install on Linux](/getting-started/install-linux/).

## Settings and crashes

### Settings went back to their defaults

If a **Couldn't load your settings** toast is on screen, your settings are still on disk. Another program, often antivirus or a backup tool, is holding `settings.json`, so Typeward runs on defaults until it can read the file. Changes you make to settings before that are not saved. Close that program or wait a moment, then select **Retry** in the toast. If you dismissed the toast, restart Typeward.

Without that toast, Typeward could not parse `settings.json` after a torn write or a bad hand edit, so it started from defaults. Your old values are still readable, because Typeward renames the unreadable file to `settings.json.corrupt` in the same folder before resetting. If that rename cannot be done at all, Typeward refuses to reset and leaves the original file alone.

Both files live in the app data folder listed in [Data locations](/reference/data-locations/). The settings themselves are documented in the [Settings reference](/reference/settings/).

### The app crashed

Reopen the project. If Typeward buffered edits that never reached disk, a **Recover unsaved changes?** dialog offers them back. See [Autosave and crash recovery](/projects/autosave-recovery/). If you saved and then lost the content, look in [Version history](/projects/version-history/) instead.

Typeward has no crash reporter. It keeps no crash log that you could read, and it sends nothing about the crash. On Windows, the WebView2 component that draws the interface can report a crash of its own to Microsoft. See [Web components of the system](/reference/privacy-and-network/#web-components-of-the-system).

## Still stuck

Open an issue at [github.com/sokolmarek/typeward/issues](https://github.com/sokolmarek/typeward/issues). Typeward sends nothing on its own, so this is something you write in your browser, and you decide exactly what goes in it.

Collect these first:

- The version from **Settings → About**
- Your operating system and its version
- The compile engine you use
- The part of the **All logs** tab that covers the failure

A short file that reproduces the problem helps more than a long description of one. The source you are filing against is described in [License and third-party components](/reference/license/).
