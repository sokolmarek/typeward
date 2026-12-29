---
title: Keyboard shortcuts
description: Every keyboard shortcut in Typeward for Windows, Linux, and macOS, with the command palette, the macOS menu bar, and the Vim and Emacs setting.
---

The tables on this page list Typeward's keyboard shortcuts, Windows and Linux first, macOS second. They cover the application and the source pane; the keys that drive a panel, a popover, or a menu while it is open are described alongside that feature. Where the macOS column shows `Ctrl`, the shortcut uses the physical Control key, not `Cmd`. They are the keys that Typeward comes with: you can give every command others under **Settings → Keyboard**, see [Change a shortcut](#change-a-shortcut). Commands with no shortcut still run from the command palette, `Ctrl+K` (`Cmd+K` on macOS).

## Application

These shortcuts fire anywhere in the app, including while you are typing in a form field.

| Command | Windows/Linux | macOS | Available when |
| --- | --- | --- | --- |
| Toggle command palette | `Ctrl+K` | `Cmd+K` | Anywhere |
| Go to file | `Ctrl+P` | `Cmd+P` | A project is open in the editor screen |
| Search in project | `Ctrl+Shift+F` | `Cmd+Shift+F` | A project is open in the editor screen |
| New project | `Ctrl+N` | `Cmd+N` | Anywhere |
| Open settings | `Ctrl+,` | `Cmd+,` | Anywhere |
| Toggle focus mode | `Ctrl+Shift+D` | `Cmd+Shift+D` | A project is open in the editor screen |
| Toggle visual editing | `Ctrl+Shift+V` | `Cmd+Shift+V` | The active file is `.tex` |
| Go to next pane | `F6` | `F6` | A project is open in the editor screen |
| Go to previous pane | `Shift+F6` | `Shift+F6` | A project is open in the editor screen |
| Zoom in | `Ctrl+=` | `Cmd+=` | Anywhere |
| Zoom out | `Ctrl+-` | `Cmd+-` | Anywhere |
| Reset zoom | `Ctrl+0` | `Cmd+0` | Anywhere |
| Close command palette | `Esc` | `Esc` | The palette is open |

Four of these commands behave in ways the columns cannot show:

- **Go to file** needs the editor screen. From the projects library or **Settings**, the key does nothing. The palette still opens with `Ctrl+K` and lists commands and recent projects, but no files.
- `Esc` never leaves focus mode. Press `Ctrl+Shift+D` again, or select the **Exit focus** pill. See [Focus mode and keybindings](/editor/focus-and-vim/).
- **Go to next pane** goes through the sidebar, the source, the preview, and the logs, and leaves out what is not on screen. In a narrow window it opens the pane it goes to.
- **Toggle visual editing** is LaTeX only, and it writes the persisted setting shared with the **Source | Visual** control in the format toolbar. See [Visual editing for LaTeX](/editor/visual-editing/).

### Zoom

The three zoom commands step the interface scale by 5 percent, between 90 and 150 percent, and **Reset zoom** returns it to 100 percent. They move the same value as the **Interface scale** slider in **Settings → Appearance**, so a zoom change survives a restart. Zoom scales text and controls together rather than the document alone.

Typeward applies the scale itself instead of relying on the platform web view, so the three commands behave identically on Windows, macOS, and Linux. Zooming the PDF page is a separate control in the preview toolbar. See [PDF preview](/preview/pdf-preview/).

## Source pane

These shortcuts, and those in the three sections that follow, apply while the source pane has focus.

| Command | Windows/Linux | macOS |
| --- | --- | --- |
| Undo | `Ctrl+Z` | `Cmd+Z` |
| Redo | `Ctrl+Y` | `Cmd+Shift+Z` |
| Redo selection | `Alt+U` | `Cmd+Shift+U` |
| Bold | `Ctrl+B` | `Cmd+B` |
| Italic | `Ctrl+I` | `Cmd+I` |
| Underline | `Ctrl+U` | `Cmd+U` |
| Insert symbol | `Ctrl+Shift+S` | `Cmd+Shift+S` |
| Request completions | `Ctrl+Space` | `Ctrl+Space` |
| Toggle line comment | `Ctrl+/` | `Cmd+/` |
| Toggle block comment | `Shift+Alt+A` | `Ctrl+Shift+A` |
| Move line up / down | `Alt+Up` / `Alt+Down` | `Alt+Up` / `Alt+Down` |
| Copy line up / down | `Shift+Alt+Up` / `Shift+Alt+Down` | `Shift+Alt+Up` / `Shift+Alt+Down` |
| Delete line | `Ctrl+Shift+K` | `Cmd+Shift+K` |
| Select line | `Alt+L` | `Ctrl+L` |
| Select all | `Ctrl+A` | `Cmd+A` |
| Indent less / more | `Ctrl+[` / `Ctrl+]` | `Cmd+[` / `Cmd+]` |
| Indent selection | `Ctrl+Alt+\` | `Cmd+Alt+\` |
| Toggle tab-focus mode | `Ctrl+M` | `Shift+Alt+M` |

Some rows depend on the file type, the platform, or how the source pane treats a key:

- On Linux, `Ctrl+Shift+Z` is a second shortcut for **Redo**.
- **Bold**, **Italic**, and **Underline** follow the active file, not the project. They work in files that take prose formatting (LaTeX, Typst, and Markdown) and disappear in `.bib` and plain-text files. Markdown has no underline construct, so `Ctrl+U` does nothing in a `.md` file. A `README.md` inside a LaTeX project gets Markdown syntax.
- **Insert symbol** opens the [symbol palette](/editor/autocomplete-and-snippets/#symbols), in the same files as **Bold**.
- **Toggle line comment** inserts `%` in LaTeX and `//` in Typst.
- `Tab` never indents. It accepts the highlighted completion, expands the trigger of a [snippet](/editor/autocomplete-and-snippets/#snippets), and moves through the places of the snippet that you inserted. Otherwise it moves keyboard focus out of the source pane, which keeps the app navigable without a mouse. `Ctrl+[` and `Ctrl+]` indent instead. **Toggle tab-focus mode** forces `Tab` to move focus even where the source pane would otherwise capture it.
- macOS also honors the Emacs-style `Ctrl` shortcuts (`Ctrl+A`, `Ctrl+E`, `Ctrl+K`, and the rest) that come with the platform keymap.
- On macOS, `` Alt+` `` and `Alt+I` also request completions, alongside `Ctrl+Space`.

### Several cursors

Typing with several cursors edits every place at once, and one undo takes it back.

| Command | Windows/Linux | macOS |
| --- | --- | --- |
| Add cursor above / below | `Ctrl+Alt+Up` / `Ctrl+Alt+Down` | `Cmd+Alt+Up` / `Cmd+Alt+Down` |
| Select next occurrence | `Ctrl+D` | `Cmd+D` |
| Select all occurrences | `Ctrl+Shift+L` | `Cmd+Shift+L` |
| Add a cursor with the mouse | `Alt+click` | `Alt+click` |
| Select a column with the mouse | `Shift+Alt+drag` | `Shift+Alt+drag` |

- `Esc` returns to a single cursor.
- Visual editing mode keeps one cursor, so none of these apply there.
- `Ctrl+D` belongs to the Vim or Emacs bindings while one of them is on. The command still runs from the palette.

### Folding and layout

| Command | Windows/Linux | macOS |
| --- | --- | --- |
| Fold / unfold section or block | `Ctrl+Shift+[` / `Ctrl+Shift+]` | `Cmd+Shift+[` / `Cmd+Shift+]` |
| Fold all / unfold all | `Ctrl+Alt+[` / `Ctrl+Alt+]` | `Cmd+Alt+[` / `Cmd+Alt+]` |
| Format document | `Shift+Alt+F` | `Shift+Alt+F` |

**Format document** needs a running language server that formats. See [Language servers](/editor/autocomplete-and-snippets/#language-servers), and for folding, [Fold sections and blocks](/editor/search-and-navigation/#fold-sections-and-blocks).

## Navigation

These shortcuts move between tabs and within a file.

| Command | Windows/Linux | macOS |
| --- | --- | --- |
| Close tab | `Ctrl+W` | `Cmd+W` |
| Next tab | `Ctrl+Tab` | `Ctrl+Tab` |
| Previous tab | `Ctrl+Shift+Tab` | `Ctrl+Shift+Tab` |
| Find / replace | `Ctrl+F` | `Cmd+F` |
| Find next | `F3` or `Ctrl+G` | `F3` or `Cmd+G` |
| Find previous | `Shift+F3` or `Ctrl+Shift+G` | `Shift+F3` or `Cmd+Shift+G` |
| Go to line | `Ctrl+Alt+G` | `Cmd+Alt+G` |
| Go to matching bracket | `Ctrl+Shift+\` | `Cmd+Shift+\` |
| Start / end of document | `Ctrl+Home` / `Ctrl+End` | `Cmd+Home` / `Cmd+End` |
| Go to definition | `F12` | `F12` |
| Go to next problem | `F8` | `F8` |
| Go to previous problem | `Shift+F8` | `Shift+F8` |
| Close the search panel | `Esc` | `Esc` |

Tabs, search, and jumps each carry a condition:

- The tab keys are registered only while a project is open. Tab switching uses the literal `Ctrl` key on macOS as well, because `Cmd+Tab` belongs to the macOS app switcher.
- The find keys run on the open file. **Search in project**, `Ctrl+Shift+F` (`Cmd+Shift+F` on macOS), covers all files, and **Go to file**, `Ctrl+P` (`Cmd+P` on macOS), moves between files by name. See [Search, replace, and navigation](/editor/search-and-navigation/).
- The problem keys step through the errors of the last build, or its warnings when it has no errors. See [Step through the problems](/compiling/compiling-latex/#step-through-the-problems).
- **Go to definition** works on `\ref`-family and `\cite` keys in LaTeX files, and on whatever else a running language server knows. `Ctrl+click` (`Cmd+click` on macOS) does the same thing, and a click that resolves nothing keeps its normal behavior. See [Labels, references, and navigation](/editor/latex-navigation/).
- In visual editing mode, `Ctrl+F` opens a simplified find panel over the rendered text, because the standard panel searches raw source you can no longer see. `Enter` goes to the next match, `Shift+Enter` to the previous one, and `Esc` closes it. A counter shows the position, and visual mode has no replace. Typing `$` in visual mode opens the math popover rather than inserting a dollar sign.

## File tree

These shortcuts apply while the focus is on an entry in the **Files** tab.

| Command | Windows/Linux | macOS |
| --- | --- | --- |
| Open a file, or open or close a folder | `Enter` | `Enter` |
| Open or close a folder | `Right` / `Left` | `Right` / `Left` |
| Rename | `F2` | `F2` |
| Delete | `Del` | `Cmd+Backspace` |
| Select or deselect an entry | `Space` or `Ctrl+click` | `Space` or `Cmd+click` |
| Extend the selection | `Shift+Up` / `Shift+Down` or `Shift+click` | `Shift+Up` / `Shift+Down` or `Shift+click` |
| Select all entries | `Ctrl+A` | `Cmd+A` |
| Back to a single entry | `Esc` | `Esc` |
| Open the menu of an entry | `Shift+F10` or the menu key | `Shift+F10` |

Typing the first letters of a name moves to the next entry that starts with them. See [Files and folders](/projects/files-and-folders/#rename-move-or-delete-a-file).

## Compile and preview

These shortcuts write the file, start a compile, and jump into the PDF.

| Command | Windows/Linux | macOS |
| --- | --- | --- |
| Save and compile | `Ctrl+S` | `Cmd+S` |
| Compile | `Ctrl+Enter` | `Cmd+Enter` |
| Jump to PDF | `Ctrl+J` | `Cmd+J` |
| Find in PDF | `Ctrl+F` | `Cmd+F` |
| Next match in the PDF | `F3` or `Ctrl+G` | `F3` or `Cmd+G` |
| Previous match in the PDF | `Shift+F3` or `Ctrl+Shift+G` | `Shift+F3` or `Cmd+Shift+G` |
| Go back after a jump in the PDF | `Alt+Left` | `Option+Left` |

- **Save and compile** writes every open file with unsaved changes to disk, and it always starts a compile afterward. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).
- The four PDF rows apply while the focus is in the preview. Select a page to put it there. In the source pane, `Ctrl+F` searches the file. See [PDF preview](/preview/pdf-preview/).
- **Jump to PDF** needs SyncTeX in a LaTeX project and the built-in compiler in a Typst project. The inverse direction is a mouse gesture, not a key: double-click a page in the preview pane, or `Shift+click` it, to jump to the matching source line.
- **Stop compiling** comes with no shortcut. While a compile runs, the **Compile** button in the preview toolbar turns into **Stop**. On macOS, **Compile → Stop Compile** in the menu bar does the same.

## Review

Both of these commands require a non-empty selection in the source pane.

| Command | Windows/Linux | macOS |
| --- | --- | --- |
| Add review comment | `Ctrl+Shift+M` | `Cmd+Shift+M` |
| Add TODO | `Ctrl+Shift+T` | `Cmd+Shift+T` |

The thread anchors to the selection. Each command opens a compose popover first, and Typeward creates the thread only when you submit it. `Ctrl+Enter` (`Cmd+Enter` on macOS) adds it, and `Esc` closes the popover without adding. Replies in the review panel send the same way.

See [Review comments and TODOs](/editor/review-comments/).

## Command palette

`Ctrl+K` opens the palette on every screen, including the projects library and **Settings**. To open it with the mouse, select the search field in the top bar, or the command button inside that field in the projects library. The palette is the complete list of what the app can do. It hides commands whose conditions are not met, so every row it shows can run.

With an empty query, the palette browses by group. **Recently used** holds up to eight commands you ran from the palette and survives a restart. **Recent projects** holds up to five. Every runnable command follows, under its group label. The sections of **Settings** and your snippets come last.

The groups are **Navigation**, **Project**, **File**, **Editor**, **References**, **Review**, **View**, **Format**, **Build**, **Refactor**, **Export**, **PDF**, **Snippets**, and **AI**. The **Snippets** group holds the [snippets](/editor/autocomplete-and-snippets/#snippets) for the active file. The **AI** group appears only when the assistant is turned on. See [AI assistant](/ai/overview/).

Start typing and the view flattens into one ranked **Results** list across commands, projects, and files. Every setting that matches is in a **Settings** group, which comes first when a setting is the best match and last otherwise. Selecting one opens **Settings** at its row. `Up` and `Down` move through the list and wrap around, `Enter` runs the highlighted row, and `Esc` closes the palette.

`Ctrl+P` opens the same palette pre-seeded with a `file:` prefix, which narrows it to text files in the open project. Removing the prefix returns you to the full search.

Many commands come with no shortcut and run from the palette until you give them one. They include:

- **Save project as template**, **Project history**, **Project settings**, and **Sync now**
- **Add citation from DOI or arXiv** and **Refresh reference library**
- **Draft this chapter**, **Clean auxiliary files**, and **Restart language server**
- **Rename label**, **Find references**, **Paste as table**, and **Open review panel**
- **Open documentation**, which opens this documentation in your browser
- The commands for layouts, files, logs, exports, and the PDF
- Every Format command except **Bold**, **Italic**, and **Underline**, and every AI command

**Insert inline math** has no shortcut on purpose, because the obvious key would be `Cmd+M` on macOS, which minimizes the window.

## macOS menu bar

On macOS, Typeward installs a native menu bar. Its items use the same keys as the in-app shortcuts and run the same commands, but the menu handles the keystroke first:

| Menu item | Key |
| --- | --- |
| Typeward → Quit Typeward | `Cmd+Q` |
| File → New Project | `Cmd+N` |
| File → Save | `Cmd+S` |
| File → Close Tab | `Cmd+W` |
| File → Close Window | `Cmd+Shift+W` |
| View → Focus Mode | `Cmd+Shift+D` |
| Compile → Compile | `Cmd+Enter` |
| Compile → Stop Compile | None |
| Compile → Jump to PDF | `Cmd+J` |

**Close Window** is the one shortcut with no Windows or Linux equivalent. **Close Tab** closes the window too when no file is open. The Edit menu carries the standard system **Undo**, **Redo**, **Cut**, **Copy**, **Paste**, and **Select All** entries.

The menu follows the shortcuts you choose under **Settings → Keyboard**. Quit and **Close Window** are not commands of Typeward, so their keys stay.

Two behaviors follow from the menu owning these keys:

- Menu items skip the editor-focus check, because selecting a menu is an explicit request no matter where the cursor sits.
- When the detached preview window has focus, `Cmd+W` closes that window rather than a tab in the main window.

## Keybindings

**Settings → Editor** has a **Keybindings** row with three options: **None**, **Vim**, and **Emacs**. The default is **None**. Its hint reads "Vim or Emacs keys for the source. Emacs keys win over the app's shortcuts there, except over Compile and the command palette, and C-x C-s saves."

The setting affects the source pane only. There, Vim and Emacs take the keys they know before any shortcut on this page does. [Focus mode and keybindings](/editor/focus-and-vim/#keys-that-the-app-also-uses) lists which ones. Visual editing mode suspends the engine while it is on, because modal keys and the widget navigation of visual mode do not combine coherently. The setting itself is untouched, and the engine returns when you leave visual mode.

## Change a shortcut

**Settings → Keyboard** lists every command with its keys, and you can filter the list by name or by keys.

1. Select **Change** beside the command.
2. Press the new keys together. The dialog shows them, and says what they do now.
3. Select **Save**, or press `Enter`.

A shortcut works at once, on every screen, and menus, tooltips, and the command palette show it. **Remove shortcut** in the same dialog leaves the command without keys. The arrow beside a changed command gives it back the keys it came with, and **Reset all** does that for every command.

What the dialog reports before you save depends on who has the keys:

- **Another command.** Saving moves the keys, and the other command has no shortcut until you give it one.
- **The source pane or the PDF preview.** Saving is possible, and the keys then run your command in place of what the source pane does with them. In the preview, its own keys for finding and going back come first.
- **Typing, the clipboard, undo, or the system.** These keys cannot be a shortcut. A shortcut needs `Ctrl`, `Alt`, or `Cmd`, or it is a function key.

Commands for a project or a PDF are in the list at all times and work while one is open. Compile and **Jump to PDF** each have one shortcut for LaTeX and Typst projects.

The choices are part of the local settings on this computer. The keys to hold while you click are listed under **With the mouse** and cannot be changed: **Add a cursor**, **Select a column**, **Follow a definition**, and **Jump to source**.

## See also

- [Settings reference](/reference/settings/)
- [Focus mode and keybindings](/editor/focus-and-vim/)
- [Search, replace, and navigation](/editor/search-and-navigation/)
- [PDF preview](/preview/pdf-preview/)
