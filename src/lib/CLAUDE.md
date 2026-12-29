# Project session, saving, watcher and language servers

Loads when you work under `src/lib/`. `src/CLAUDE.md` has the rules for the whole frontend. `editing/` and `visual/` have notes of their own.

## The open project

- **It belongs to the app, not to `EditorScreen`.** Settings and the library take the screen away while tabs, unsaved text, the build, the language server and the watcher stay.
- **Go through `openProject()` and `closeProject()`** (`open-project.ts`). Only the session calls `setProject()` with another root; `updateProject()` takes over changed details of the open one.
- **The order is in `project-session.ts`.** What waits, fails or asks happens while the old project is whole. The change itself is one synchronous batch, so never put an `await` into `resetWorkspace` or into the detaching half of `stopBackground`.
- The module is part of the bundle that starts the app, so nothing it imports may import CodeMirror statically.
- **Open tabs are remembered per project in local storage** (`saved-tabs.ts`), not in the project folder, where a sync would carry them to another machine. `requestGotoSource` and `requestOpenFile` name their project, wait until its tabs are loaded, and are dropped when another project opens.

## Saving

- **Every write of a buffer goes through `queueOnFile`** (`autosave/save-queue.ts`) and decides what to write only when its turn comes, through `pendingSave()`. An `OpenFile` that was captured earlier would put old text over new, and its `baseHash` makes our own last save look like a foreign change.
- **Autosave writes a recovery copy instead of the file** when it is switched off, when saving fails, or when the file waits for a decision. The copies are in `<project>/.typeward/snapshots/`.
- Its effect is async and can overlap itself, because Solid does not wait for one run before the next. It carries a run number for that.
- **A tab outside the project folder is never saved**, so the text of one project cannot reach the folder of another.

## Watcher and language servers

- **One Rust watcher serves the app**, and `fsVersion` is the signal the file tree reads. Its id is unique per start: with an id made from the folder, a late `stop()` ended the watcher that had just started for the same folder.
- **The watcher asks for changes only** (`EventKindMask::CORE`). Linux and Android also report that a folder was opened, and the file tree opens it to list it, so each refresh would cause the next one. Windows and macOS do not report it, so nothing shows there.
- `.typeward/` never reaches `paths`. A write under `.typeward/reviews/` sets `reviewsChanged` instead, which is how a comment from a synced folder arrives without waking the file tree.
- **Language servers talk over Tauri event channels, not `invoke`** (`lsp/client.ts`, `lsp/cm6.ts`). Rust owns the processes. `invoke` is for starting, stopping and sending.
- texlab reports the LaTeX log a second time under the source `latex`. `lsp/cm6.ts` drops those, so nothing is marked twice.
- **CodeMirror does not check an unchanged document again**, not even through `forceLinting`. Whatever changes what the spelling check knows ends with `recheckGrammar()` (`grammar/issues.ts`), or with `languagesChanged()` when it is about languages or dictionaries.

## Updates

- **A copy that a store updates never calls the updater plugin**, which is not loaded there. Whatever offers an update asks `updatesItself()` (`install-kind.ts`), after `loadInstallKind()`. `isTauriMobile()` alone misses a copy from the Microsoft Store.

## Open with Typeward

It is a handshake, not an event (`open-with.ts`). A cold start hands Rust the path before the webview exists, and on macOS the Apple Event is the only way in. Rust keeps the path, and the frontend fetches it with `take_pending_open` once it listens. An event sent at once would reach nobody. Do not bring back a delay.
