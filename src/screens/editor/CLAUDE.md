# Editor screen

Loads when you work under `src/screens/editor/`. `src/CLAUDE.md` has the rules for the whole frontend.

- **`shells/EditorPool.tsx` keeps up to four CodeMirror views mounted**, so a change of tabs does not measure the whole document again. There is **at most one live view per file path**: a new language server or a grammar switch replaces the view of its file, first out, then in. Two views would send a second `didOpen` for one address.
- **Each view belongs to its own file, never to the active one.** `onChange` writes with `updateFileContentByPath(entry.path, ...)`, and extensions take the path and text of their entry. An edit in a hidden view would otherwise land in the file on screen. Never put another file's text into an existing view.
- Only the visible view owns the handle in `editor-view-store` and feeds the cursor signals.
- **`shells/layouts.tsx` has one layout per `paneTier()`**, for the desktop layout: three panes, two panes with the files in a drawer, and one pane at a time. Do not assume a width inside a pane.
- **`tablet/` is the layout for tablets** (`stores/layout-mode.ts` chooses, `TabletShell.tsx` is its root). It reuses the panes of `shells/`, so a change there shows in both layouts. A new action of the editor needs a place in both: the bars of `shells/`, and the bar or the More sheet of `tablet/`.
- **The bar of a tablet leaves out what does not fit** in the order of `LEAVE_OUT` (`tablet/bar-fit.ts`), which it measures. What it can leave out must also be reachable elsewhere: in the More sheet, or for a search in the second row above the bar. A part that may not be cut off is marked `data-fit`.
- **`tablet/arrange.ts` decides beside or below by the space without a keyboard.** The space that is left would turn the layout around every time the keyboard opens.
- **F6 finds the panes by `data-pane`** on their outermost element (`commands/pane-focus.ts`), so a new pane needs it.
- **The file drawer and the logs sheet lie over the text.** They need an opaque background, not glass, or the document shows through behind the file names.
