---
title: Search, replace, and navigation
description: Find and replace in a file or in the whole project, go to a line, open a file by name, use the Outline, cycle tabs, and search from the command palette.
---

This guide shows you how to find text in a file or in the whole project. It also covers jumping to a line or a file by name, and moving around from the keyboard. To jump from a `\ref` or `\cite` key to its target, or to list every use of a label with **Find references**, see [Labels, references, and navigation](/editor/latex-navigation/).

Open a project in the editor before you start. Every route here except the command palette acts on an open project.

## Known limitations

- The find bar in visual editing mode has no replace field and no regexp toggle.
- A search in the project lists at most 2,000 matches, in at most 5,000 files of up to 8 MB each. The panel says so when it reaches a limit.
- Files that are not saved as UTF-8 text are not searched. The panel names them. See [Open a file in an older text encoding](/projects/files-and-folders/#open-a-file-in-an-older-text-encoding).

To search the compiled document instead, see [Find text in the PDF](/preview/pdf-preview/#find-text-in-the-pdf).

## Find and replace in the open file

The search panel opens in the source pane and acts on the file in the active tab.

1. Press `Ctrl+F` (`Cmd+F` on macOS) to open the search panel.
2. Type your text in the **Find** field.
3. Press `F3` or `Ctrl+G` (`Cmd+G` on macOS) to step to the next match, or `Shift+F3` or `Ctrl+Shift+G` (`Cmd+Shift+G` on macOS) to step back.
4. Optional: Type the replacement in the **Replace** field.
5. Optional: Select **replace** or **replace all**.
6. Press `Escape` to close the panel.

The panel also carries the **match case**, **regexp**, and **by word** checkboxes, plus the **next**, **previous**, and **all** buttons. A backslash counts as you type it: `\textbf` finds that command, and `\n` in the **Replace** field writes those two characters, not a line break.

:::tip
`Ctrl+D` (`Cmd+D` on macOS) selects the word under the cursor, and each further press also selects its next occurrence, so that you can change them together.
:::

## Search the whole project

The **Search** tab of the sidebar finds text in every file of the project.

1. Press `Ctrl+Shift+F` (`Cmd+Shift+F` on macOS). Text that is selected in the source pane becomes the search text.
2. Type your text in the **Search in all files** field. The matches appear by file, with the line number and the text around each one.
3. Select a match to open its file there.

Text you have not saved yet is searched as it is on screen, and the list follows the files as they change. From the field, `Down` moves into the list. `Up`, `Down`, `Home`, and `End` move through it, `Left` and `Right` close and open a file, and `Enter` opens the match. `Esc` in the field returns to the source pane.

To end a long search early, select **Stop searching**. `Enter` in the field searches again.

Three buttons in the field change what matches:

| Button | Effect |
| --- | --- |
| **Match case** | `Bee` no longer finds `bee` |
| **Whole words** | `cell` no longer finds `cells` |
| **Regular expression** | The text is a pattern, such as `colou?r`. `^` and `$` stand for the start and the end of a line |

The field below limits the search to some files. Separate several entries with commas.

| What you type | Which files are searched |
| --- | --- |
| `chapters` | Files with `chapters` anywhere in their path |
| `*.tex, *.bib` | LaTeX sources and bibliographies |
| `chapters/**/*.tex` | LaTeX sources in `chapters` and its subfolders |
| `!old` | All files except those with `old` in their path |

Figures, PDFs, auxiliary files from a compile, and the `.git`, `.typeward`, and `node_modules` folders are never searched.

### Replace in the whole project

1. Search for the text you want to change.
2. Select **Show replace** beside the field, and type the new text in **Replace with**. Every match in the list now shows the old and the new text.
3. Select what to change. Each match and each file has its own button, and **Replace all…** asks before it changes the whole list.

A single match is replaced in the source pane, and its file opens there. When you replace in a file or in all files, two things can happen:

- An open file changes in the source pane. One undo takes back all replacements in it, and the file is saved like after any other edit.
- A file without a tab changes on disk. Typeward records its present text in the [version history](/projects/version-history/) first. The message at the end has a button that restores these files.

A file that changed after the search is left as it is, and a message names it. The line endings of a file stay as they are.

With **Regular expression** on, `$1` in the replacement stands for the first group in parentheses, and `${name}` for a group with a name. Any other `$` is a plain dollar sign, so `$x$` works as written. Type `$$1` for a literal `$1`.

:::tip
To rename a label, use **Rename label** instead. It changes the `\label` and its references and nothing else. See [Labels, references, and navigation](/editor/latex-navigation/#rename-a-label-across-the-project).
:::

## Find text in visual editing mode

While [Visual editing for LaTeX](/editor/visual-editing/) renders a `.tex` file, `Ctrl+F` opens a compact find bar at the top of the source pane instead of the full panel.

1. Press `Ctrl+F` to open the find bar.
2. Type your text in the field whose placeholder reads **Find in document…**.
3. Press `Enter` to step to the next match, or `Shift+Enter` to step back.
4. Press `Escape` to close the bar.

The counter gives your position as `3 of 12`, and reads `0 results` when nothing matches. Selecting the `↑`, `↓`, and `✕` buttons does the same work, and their tooltips read **Previous (Shift+Enter)**, **Next (Enter)**, and **Close (Escape)**.

The bar searches the text you can see, case-insensitively and literally, so hidden markup never matches. Typeward counts every widget and every hidden run as a single space, and selects a match where it sits. To replace, to use regexp, or to search for commands, switch to **Source** mode.

## Go to a line or a matching bracket

1. Press `Ctrl+Alt+G` (`Cmd+Alt+G` on macOS) to open the **Go to line** prompt, prefilled with the current line number.
2. Type a destination and press `Enter`, or select **go**.

The prompt accepts four forms of destination.

| What you type | Where the cursor lands |
| --- | --- |
| `240` | Line 240 |
| `+10` or `-5` | Ten lines forward, or five lines back |
| `50%` | Halfway through the file |
| `120:8` | Line 120, column 8 |

To move the cursor to the bracket matching the one beside it, press `Ctrl+Shift+\` (`Cmd+Shift+\` on macOS).

## Open a file by name

1. Press `Ctrl+P` (`Cmd+P` on macOS) to run **Go to file**, which opens the command palette prefilled with the `file:` prefix.
2. Type part of a file name, and the matches rank by file name first and project-relative path second.
3. Press `Enter` to open the file in a new tab, or to activate its existing tab with the cursor and scroll position intact. A new tab starts at line 1, or where the cursor was if you closed the file earlier in this session.

The `file:` prefix switches the palette to files-only matching, so typing `file:` yourself in the `Ctrl+K` (`Cmd+K` on macOS) palette does the same thing.

**Go to file** indexes text files only: `.tex`, `.typ`, `.md`, `.markdown`, `.bib`, `.cls`, `.sty`, `.bst`, `.def`, `.ldf`, `.fd`, `.clo`, `.cnf`, `.txt`, `.csv`, `.json`, `.yaml`/`.yml`, and `.toml`. Indexing stops at 2000 files and 12 folder levels deep, and skips dot-directories such as `.git` and `.typeward`, along with `node_modules`, `build`, `out`, and `dist`.

Typeward caches the index and refreshes it when files change on disk. **Go to file** runs only while a project is open in the editor.

## Jump through the Outline

The **Outline** sits under the sidebar tabs, with the hint **document structure**, and shows the active file's heading structure as a tree. The **Search** tab has no **Outline**, so that there is room for the matches.

- Select an entry to jump the cursor to that line.
- Select a chevron to fold or unfold a branch.
- Select the **Outline** header to collapse or expand the whole section.

Typeward highlights the heading your cursor sits under. Typeward refreshes the tree about half a second after you stop typing, and immediately when you switch files.

What counts as a heading depends on the file format.

| Format | Outline entries |
| --- | --- |
| LaTeX | `\part` through `\subparagraph`, including starred forms |
| Typst | `=` heading lines; the number of `=` characters sets the nesting level |
| Markdown | `#` headings (fenced code blocks are ignored) |

When a language server is running for the file, texlab for LaTeX or tinymist for Typst, the **Outline** uses its document symbols instead of the built-in parser. See [Autocomplete, snippets, and formatting](/editor/autocomplete-and-snippets/).

A file with no headings shows **No headings in this file.** File types with no heading structure, such as `.bib` and `.txt`, show **Outline unavailable for this file type.**

## Fold sections and blocks

A section, an environment, a Typst heading or block, or a Markdown section that spans several lines can be folded to its first line. Rest the pointer on the line numbers and select the arrow beside the line, or use the keyboard:

- `Ctrl+Shift+[` (`Cmd+Shift+[` on macOS) folds what the cursor is in, and `Ctrl+Shift+]` (`Cmd+Shift+]` on macOS) unfolds it.
- `Ctrl+Alt+[` and `Ctrl+Alt+]` (`Cmd+Alt+[` and `Cmd+Alt+]` on macOS) fold and unfold the whole file.

Folding changes nothing in the file. A jump to a folded place, from the **Outline**, a search, or an error, opens the fold. Folds stay as they are while you switch tabs. Visual editing mode has no folds.

## Edit in several places at once

- `Ctrl+D` (`Cmd+D` on macOS) selects the word at the cursor, and each further press adds its next occurrence. `Ctrl+Shift+L` (`Cmd+Shift+L` on macOS) selects all of them.
- `Ctrl+Alt+Up` and `Ctrl+Alt+Down` (`Cmd+Alt+Up` and `Cmd+Alt+Down` on macOS) add a cursor on the line above or below.
- `Alt+click` adds a cursor, and dragging with `Shift+Alt` held selects a column.

Whatever you type goes to every cursor. `Esc` returns to one. See [Keyboard shortcuts](/reference/keyboard-shortcuts/#several-cursors).

## Move between tabs

- `Ctrl+Tab` and `Ctrl+Shift+Tab` cycle forward and backward through the open tabs, wrapping at the ends. Both use the literal `Ctrl` key on macOS as well, because `Cmd+Tab` belongs to the operating system app switcher.
- `Ctrl+W` (`Cmd+W` on macOS) closes the active tab. Typeward asks first when that tab has unsaved changes, offering **Discard changes** or **Keep open**.
- `ArrowLeft`, `ArrowRight`, `Home`, and `End` move between tabs and activate them while the tab strip has focus.

Opening a file that already has a tab, from the file tree, **Go to file**, or the command palette, switches to that tab and keeps its cursor and scroll position.

## Search from the command palette

From anywhere in the app, `Ctrl+K` opens the command palette, whose field reads **Search commands, files, projects, and settings…**. The search field in the top bar opens it too, which is the way on a tablet without a keyboard.

- With an empty query, the palette lists your recently used commands, then up to five projects under **Recent projects**, then every available command under its own group. The sections of **Settings** and your snippets come last.
- With a query, the palette fuzzy-matches commands, projects, and the current project's text files into one ranked **Results** list. The settings that match have their own **Settings** group, which comes first when a setting is the best match.

What you can do with the mouse in the editor is a command too. That includes the layouts, the tabs of the sidebar and of the logs panel, and the exports. It also includes creating, renaming, or moving a file. You do not need the exact name. The words may come in any order, and a command also answers to other words for it, so **WYSIWYG** finds **Toggle visual editing**.

Selecting a project switches to it. Selecting a file opens or activates its tab, exactly as **Go to file** does. Selecting a setting opens **Settings** at it. `Escape` closes the palette.

![Screenshot of the command palette narrowing to matching commands as you type a query.](../../../assets/screens/app/palette.png)

## Check that it worked

1. Press `Ctrl+P` to open **Go to file**.
2. Type three letters of a file name that has no tab open.
3. Press `Enter` to open the file in a new tab.

You should now see that file's heading structure in the **Outline**, with the heading holding your cursor highlighted.

## See also

- [Labels, references, and navigation](/editor/latex-navigation/)
- [Keyboard shortcuts](/reference/keyboard-shortcuts/)
- [Editor overview](/editor/overview/)
