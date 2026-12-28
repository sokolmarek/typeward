# Commands, saving and building

Loads when you work under `src/commands/`. `src/CLAUDE.md` has the rules for the whole frontend.

## Commands

- **Whatever the mouse can do in the editor is a command too** (`workspace-commands.ts`), with `aliases` for other words that somebody may look for. A new button or menu item there needs one, and a button is named like its command.
- **`when()` says whether a command would do something now.** The palette offers only those. It is asked again each time the palette opens, so it may read the page or other state that is not a signal. It must not run while the palette is closed: keep the early return in `CommandPalette.tsx`, or every keystroke in the editor asks every command.
- **Shortcuts are dispatched in `keyboard.ts`**, and CodeMirror binds none of them. `stores/shortcut-store.ts` holds what the user changed, over what a command declares.
- **`catalog.ts` lists the commands for the settings**, including those that are registered only while a project or a PDF is open. A new group of such commands has to be added there.
- **A macOS menu item is listed in three files**: `lib.rs`, `menu_shortcuts.rs` and `lib/menu-bridge.ts`. An id that the bridge lacks does nothing, and an item without its shortcut entry keeps the old key and takes it from the webview.
- A command of the editor asks whether the focus is in `.cm-content` or `[data-editor-shell]`. Commands about a pane look for its `data-pane`, and `view.outline` for `data-outline`.

## Saving and building

- **`actions.ts` owns saving and compiling.** Adapters start a build through `compile-runner.ts`, a leaf module, because `actions.ts` imports the adapters.
- **Anything that replaces project files on disk calls `reconcileOpenFilesWithDisk(rootPath, relPaths?)`** afterwards and holds saves with `holdAutosave()` while it runs. A clean tab takes the new text in place. A tab with edits gets `diskConflict`, which only Reload or a save of that very tab clears.
- **Git commands that replace files go through `replacingFiles`** (`git-actions.ts`), which does all of that.
- `adoptDiskContent` without `inPlace` builds the editor again. It is for another version of the file (from the history, or after a sync conflict).
- **To drop an edit on purpose, call `discardOpenFile`**, never plain `closeFile`: a closed tab still saves what was typed.
- **The console takes the preview over for a failed build** and gives it back after the next good one (`showConsoleForErrors` and `hideConsoleAfterErrors` in `stores/ui-store.ts`). `setPreviewMode()` means that the user chose, and a build never overrules it.
- **After a failed build there may be half a PDF at the path of the good one.** Everything that hands the PDF out asks whether the last build was good, as the export menu does.
