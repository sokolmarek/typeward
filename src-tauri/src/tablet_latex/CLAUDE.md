# LaTeX on tablets

Serves the engine that runs in the webview (`src/providers/compile/`). Compiled for mobile and for the tests.

- **The package set is one pinned archive** (exact URL, size and SHA-256, refused with `compile.strictOffline` on), kept as one contents file and one list, never as a folder tree. `latex_packages_read` takes only paths that are in that list.
- **The engine keeps every file it is given in memory.** So it gets the project files and the few package files a document needs (`needed.rs`), never a whole tree.
- `latex_project_files` splits what is large over several answers, see "Android" in `src-tauri/CLAUDE.md`.
- `needed.rs` reads the document like TeX would. A file can load itself under any number of names, and every family is looked up in every encoding, so files count once by their real path and the lists have limits.
