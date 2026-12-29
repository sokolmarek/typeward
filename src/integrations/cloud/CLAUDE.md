# Cloud sync

Rules for the engine (`core/engine.ts`), the providers, and everything that touches the files of a cloud project. This code can delete someone's thesis: when a rule here is in the way, the rule is right until proven otherwise.

## The local copy

- A cloud project is a normal project in `<projectsRoot>/.remote-cache/<provider>/<id>/`, or one folder deeper when it started from an empty server folder. Rust lists both shapes (`project.rs::cloud_project_folders`). Change the layout on both sides or the library loses the projects.
- One server folder has at most one copy on a device. Anything that sets a folder up asks `findLocalCopy` first, trash included, because a second copy makes the edits in the first look lost.
- No library action reaches the server. Trashing, deleting, renaming and duplicating change this device only, and the UI says so. `unsentFiles` answers what would be lost with the local copy, without a network request.
- Creating a project: `ensureFolder`, then `seedFromRemote`, then the project metadata. Seeding a folder the server does not have fails, and metadata written before the download would conflict with it.
- New projects go to `Typeward/<name>` (`core/remote-root.ts`), but sync always follows the stored `cloudOrigin.remotePath`, which can be any folder.
- The state directory name must go through `providerStateSegment`: a provider id contains characters that Windows does not allow in a path. `adoptLegacyStateDir` runs before either state file is read.

## Passes

- Every pass runs through `runExclusive`. Never await a queued pass from inside one, it would wait for itself.
- A cursor or `sync-state.json` that exists and cannot be read stops the engine. Starting from an empty baseline instead would bring deleted files back and lose every conflict.
- After `stop()` nothing may write state or status (`dead`), and a pass ends between two files, so closing a project never waits for a whole queue.
- A failed pull does not advance the cursor. After three attempts at the same page the entries that work are applied, and the others become `pendingRetries`, retried against the server's current state and not against the change that failed.
- A failed upload never blocks the rest of the queue.
- The resting phase is decided in `settlePhaseAfterPass` only. A failed pull is remembered until a pull succeeds, and the same for pushes, so success in one direction cannot hide a failure in the other. Changes that still have to be sent count as "pushing", not as synced.
- Everything a server answers is untrusted. Listings are walked with a visited set and a limit, or a cycle would block every later pass and `stop()`.

## The baseline

- `files[rel]` pairs a server revision with the hash of the content at that revision, taken from the bytes that were transferred and never from a later read of the disk. It is never written ahead of a transfer. A local file with another hash is therefore always known to be unsent.
- Its size and date are those of the local file, and the watcher path relies on them to recognize our own downloads and uploads.
- A local file without a baseline is never overwritten or deleted by a pull.
- A write that failed may have been carried out. Its result goes into `unconfirmed`, and until that is settled even a file equal to its baseline counts as edited (`isUnedited`).
- `rev` and hash decide what changed. File dates only pick the version that stays in place.

## Writing to the server

- Every upload and deletion carries the state we last saw (`UploadPrecondition`, `rev`). An unconditional write is a lost update that nothing detects afterwards. A provider that cannot send a condition compares the current state right before the write, and throws `RemoteChangedError`.
- A deletion waits for the uploads of the same change (`pendingDelete`), so the server never lacks both names of a renamed file.
- "Removed" deletes a local file, so a provider reports it only after asking for that file by its id. Missing from a listing is not enough, and neither is an answer that does not mention it.

## Changes on this device

- Three ways in: `notifyLocalSave` after a save, `notifyLocalPathsChanged` after every file operation in the app (a rename is `removed` plus `changed`, a folder stands for its files), and `notifyDiskChange` from the file watcher for everything else.
- The watcher also reports our own writes, half-written files, and links together with what is behind them. It only makes the engine look: a file is sent once it is in the project's own listing, differs from its baseline and stayed the same for several looks.
- One file that cannot be looked at must not end a look. The others found in it would be dropped, and nothing reports them a second time.
- A deletion that nobody asked for in the app may only be queued through `deletionsToSend`. It deletes nothing on an incomplete listing or when the project's own metadata is gone, and it asks when many files or all of them are missing.
- What is never uploaded lives in `core/ignore.ts`. The PDFs a compile writes are not uploaded, and one that the server has anyway is compared only at project open and on Sync now.

## Writing to the disk

- Paths from the server go through `checkRemoteName` before any file access. A name it would have to rewrite is refused, because under another name the file would look deleted at the next poll.
- Protected folders (`isProtectedName`) are refused at any depth, in the spellings Windows opens as the same folder too. A hook in `.git` is a program that git runs.
- Downloads land in `staging/` and are renamed into place. Keep the last look at the local file and the rename adjacent, with no other IO between them: plugin-fs has no rename that refuses to replace.
- Windows and macOS ignore letter case. A respelled file keeps its baseline (`recordOfRespelled`), and the second of two names that differ only in case is refused.
- `onPulled` reports each file right after it changed on disk, so open tabs follow (`setCloudPullListener`). A conflict is on record before that, because the editor stays quiet about a file the conflict list asks about (`hasSyncConflict`).

## Conflicts

- Every path that replaces or removes differing local content records a conflict and keeps the content as a `.conflict-*` copy. A copy without a record is listed as `unknown`.
- Which side the copy holds differs per conflict. Every label, question and action derives from `sidecarHolds` (`components/sync/conflict-view.ts`, `fileToKeep`).
- A choice carries what the user was shown: the hash, and whether unsaved text would be lost. Sync goes on while the question is on screen, so anything else needs a new choice.
- After a choice the open tab, the disk and the server agree. `resolveCloudConflict` runs in the file's save queue with autosave held, because a tab left behind would bring the discarded version back.
- The copy is deleted only after the file was verified.

## Modules

- `init.ts` is imported by the save path, so it must not import `commands/actions.ts`. What needs both lives in `commands.ts`.
- Engine code never imports a component. It opens a dialog through `core/prompts.ts`.
