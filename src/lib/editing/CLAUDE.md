# The source editor

Loads when you work under `src/lib/editing/`. The tabs and views around it are described in `src/screens/editor/CLAUDE.md`.

- **A key bound in CodeMirror and in the command registry would act twice.** `app-keys.ts` takes the keys of commands before any keymap does. Its place in the extensions is the contract: after the Vim and Emacs bindings, before everything else. Vim and Emacs win over the app by stopping the event, except that `emacs.ts` leaves Compile and the palette to the app.
- **`OpenFile.content` has the line endings of the file, the document in CodeMirror has `\n` only.** Text on its way out goes through `fileText(state)` (`line-endings.ts`), never `doc.toString()`, or one edit rewrites every line of a CRLF file. Offsets are always those of the document.
- **Code that edits a tab other than the visible one goes through `editOpenText`** (`kept-states.ts`), then `updateFileContentByPath`. A tab without a mounted editor keeps its undo history there, and writing to the store alone would drop it.
- **A completion list with `override` hides every source it does not name.** So each one (`lib/lsp/cm6.ts`, `lib/lsp/ref-cite-completion.ts`) names `snippetSource`, or snippets disappear there.
- **The line numbers of a build are about the text it read**, not the text on screen when it ends. `lib/build-marks.ts` keeps the edits in between and moves the marks along.
- **An editor takes `carets()` (`caret.ts`), not `drawSelection()`**, or its caret costs more on Linux, in a large window twice as much.
