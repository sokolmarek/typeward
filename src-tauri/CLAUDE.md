# Rust backend notes

Loads when you work under `src-tauri/`. The root `CLAUDE.md` has the project-wide rules. The rules of one area live next to its code: `src/compile/`, `src/synctex/`, `src/typst_engine/`, `src/tablet_latex/`, `src/integrations/` and `src/integrations/vcs/` have a `CLAUDE.md` of their own. **Read the one for your area too**, they are as binding as this one.

## Threat model

The local user is trusted. Adversaries are **malicious project content** (cloned repos, Overleaf zips, custom templates, `.tex`/`.bib`/`.md`/log files) and **attacker-controlled remote content** (cloud-synced files, Zotero/Mendeley records, git remotes, AI endpoints). Webview XSS equals arbitrary IPC, which equals file write plus process spawn, so every command is a security boundary.

## Adding or changing a command

- Register it in `lib.rs`'s `generate_handler!` and give it a frontend caller, or `src/ipc/drift.test.ts` fails.
- **Commands are main-window only** (`ipc_guard.rs`). Capabilities scope plugin commands per window, but ours all go through one handler, so it checks the window label. The exceptions are `custom_themes_list` and `load_settings`. Adding one is a security decision: the detached preview window renders attacker-supplied PDFs.
- **A root from the renderer has to be an opened project**: check `is_registered_root` first. Only `open_project`, `list_projects`, `create_project`, `import_project_folder`, `duplicate_project` and Android's `import_file_as_project` register one, after they prove it. `.git` is never one. Without this, XSS reads `~/.ssh`.
- **Errors reach the webview as a plain `String`** (`.map_err(|e| e.to_string())`); inside, functions keep `thiserror`. A serialized enum shows up as `[object Object]`. Never put secrets, tokens or response bodies into one.
- **What Rust itself says to the user is in `language.rs`**, in every language of the app. A question before something risky never takes its wording from the webview, and a value in it is shortened and cleaned as `trust.rs` and `external_link.rs` do it. A message that the webview shows needs its pattern in `src/i18n/backend.ts`.
- **Anything that touches tokio is `pub async fn`.** Sync commands run outside the runtime, so `tokio::spawn` panics there and the command always fails.
- **A panic stays inside the command that hit it** (`panic = "unwind"`). `panic_guard::dispatch` covers sync commands and `spawn_blocking` its closure. An async command that works outside `spawn_blocking` wraps its body in `panic_guard::contain`, or the promise in the webview stays pending forever.
- **Take a std lock with `.unwrap_or_else(|e| e.into_inner())`**, never `.unwrap()` or `if let Ok(..)`: one panic while it is held would disable that part of the app until a restart.

## Paths and files

- **Project file IO goes through the project-relative commands** (`read_project_text_file` and its siblings), never raw absolute paths. They resolve and check the canonical path.
- **A project-relative path has no component with a leading dash** (`validate_project_relative_path`). `rootFile` is a positional argument of the compilers, so a file named `-shell-escape` would be a flag.
- **Get every path that is written, renamed or removed from `project::resolve_project_write_path`.** It refuses `.git` and `.typeward` at any depth, also behind a link in the project, because git runs what a file in there names. Only what the app itself keeps in `.typeward` goes through `resolve_own_write_path`.
- **Writes never follow a symlink.** Text goes through `fs_ops::atomic_write`, whose temp file has a name nobody can plant. Generated files get their path from `project::build_output_path`, which refuses a link or junction at any level.
- **Text that can be written back is read with `text_encoding::read_utf8`**, never with a lossy decode, which would replace the user's accents on the next save. Its error is also what offers a converted copy in the UI. Scans that never write use `read_for_scan`.
- **Compare a name with `project::is_protected_name`**, never with `== ".git"`: Windows and macOS fold `.git.`, `.git::$INDEX_ALLOCATION` and `GIT~1` into the real folder.
- **Change an existing `project.json` only through `project::update_project`.** Commands overlap, so an unlocked read-change-write drops somebody's change.
- **`replace_in_project` is for files without a tab.** It takes the ranges the user saw and the hash of the text they were found in, and records every file in the version history before it writes the first one. Open tabs change in the editor instead.
- **Zip import, templates and template capture are bounded** (5k entries, 500 MB) and staged in a `fs_ops::StagedDir`, so a failure leaves nothing under the final name.
- **Time spent on a file grows with its size only.** No scan may start over at every command, and no pattern may look for the end of something from every start of it. The regex crate is linear for one match, not for all of them. A new scanner gets a test like `a_hostile_file_takes_no_longer_than_its_size`.
- **The commands that take a label are listed twice**, in `rename.rs` and in `src/lib/label-key.ts`. The first rewrites them and the second offers the rename, so add a new one to both.

## Programs

- **Spawn absolute paths from `detect::resolve_program`, never bare names.** With `current_dir(project)`, Windows looks in the project first, so a planted `typst.exe` runs.
- **Every self-built `Command` needs `detect::prepare_child` or `prepare_child_async`.** Without `CREATE_NO_WINDOW` a release build opens a console window (`tauri dev` never shows it). The same helper sets `NoDefaultCurrentDirectoryInExePath`, because children look programs up too.
- **A child is bounded and tied to the app**: route it through `run_bounded` (version checks through `detect::version_line`). `kill_on_drop` never runs when the process exits; `child_guard.rs` does the work.
- **A path in the app's own data folder that another program gets goes through `store_package::seen_by_others`.** In a copy from the Microsoft Store, Windows keeps that folder in a private place, and only the app itself finds it under the usual path. A guard file that latexmk does not find is worse than an error, so an error there stops the start. Such a copy has the identifier `com.typeward.store`, set before the app is built, because Windows lets it change and delete the files of an installed copy in a folder of the same name. So take the data folders from Tauri's path functions, and never write `com.typeward.app` into a path.
- **Trust grants (`trust.rs`) are per machine, project path and kind** (shell-escape, latexmkrc), and only the native dialog grants them. Anything that puts new content at a project path calls `trust::forget`.
- **macOS**: Finder gives an app a minimal PATH, so `detect.rs::fix_gui_path()` runs at the very top of `run()`, while the process still has one thread. Without it no program is found unless the app starts from a terminal.

## The webview's own file access

- **The scope of plugin-fs is the static entries UNION the runtime scope**, and a runtime *forbid* beats both. `capabilities/default.json` covers the default projects root; `lib.rs::apply_runtime_settings` adds the configured one at startup, on every settings save and on reset. The dialog plugin adds what the user picks.
- **Never add a Documents-wide grant or `fs:default`.** A permission that brings a scope without a command applies to every granted fs command of every window, and that one covers the app's data folder with the trust store in it.
- `requireLiteralLeadingDot: false` in `tauri.conf.json` (fs and asset protocol) must stay: outside Windows a scope otherwise skips `.typeward` and `.remote-cache`, which stops cloud sync there.
- `scopeDroppedPaths: false` keeps dropped files out of the webview's reach; `drop_allow.rs` handles them.
- `fs:allow-read-file` (binary) is separate from `fs:allow-read-text-file`. PDFs need the binary one.

## Settings

- **`settings::merge_backend_owned` carries fields the frontend must not clear** (the profile's `avatarPath` and `localId`, `compile.strictOffline`) forward from disk, because a save from the renderer would drop them.
- The profile picture is *copied* into `<app_data>/profile/` by `set_profile_avatar` alone, so no read scope has to widen to wherever the picker landed.
- **`validate_projects_root` needs an anchor**, and `dirs::document_dir()` is `None` on mobile and on Linux without `xdg-user-dirs`. `root_anchor()` resolves Documents, then the app-data anchor seeded on mobile, then `~/Documents`. Seed it before the first `settings::load`, or no setting ever persists.

## Android

- **`ProjectsProvider.kt` names the projects folder itself.** Change it together with `settings::default_projects_root`.
- **Files from outside have no path.** The picker, "Open with" and the share sheet deal in `content://` addresses. `android.rs` opens the picker itself, and `DeviceFilesPlugin.kt` copies the file into `<cache>/incoming/`, the only folder besides dropped files that the import commands accept there (`drop_allow::is_allowed`). Do not pass addresses through the webview, and do not open them with plugin-fs: on mobile it skips the scope for them (`fs_guard.rs` refuses them), and it can leave an empty file at a cloud app.
- **`ProjectsProvider.kt` shows the projects folder to other apps**, so it is a trust boundary like a command: `fileFor` resolves and checks every document id on every call, and hidden names stay hidden. A place that the save picker returns can be the file that is being exported.
- **An answer to the webview becomes one Java array, and a message from it one Java string.** One that does not fit the heap (256 MB) closes the app. Split what is large, and check a size before it is sent.
- **A change of the device that `configChanges` in `AndroidManifest.xml` does not list restarts the activity**, and the page with every open file. `MainActivity.kt` passes on what the page has to know of it, such as the font size.
- **The version code comes from `scripts/android-version.mjs`**, which reads the tag `android-v<version>-<build>`. Google Play takes no code twice.
- **Git does not exist on mobile.** The `https` feature of `git2` links openssl-sys on Android, which breaks the build, so the crate, `integrations::vcs` and every `git_*` command are desktop only.

## Config

- **Platform overlays merge with RFC 7386, where arrays REPLACE rather than append.** An overlay that states `bundle.resources` restates the full list; dropping `templates` from it silently un-bundles the built-in templates. `tauri.no-tectonic.conf.json` uses the same mechanism to empty `bundle.externalBin` for ARM builds.
- **In `opener:allow-open-url`, `*` after a path is no limit.** It also matches `/../../`, so `github.com/us/repo/*` opens all of GitHub. Name exact addresses, and use `*` only for a whole host or after `[?]`, for a query.
- **`macOS.signingIdentity` is `-`, a signature without a certificate.** Without it, only the linker signs the program for Apple silicon, and macOS calls a downloaded copy "damaged", with no way to open it. `APPLE_SIGNING_IDENTITY` replaces it once there is a certificate.
- **The packages of Linux name every library that the program is linked to** (`linux.deb.depends`, `linux.rpm.depends`). Tauri adds WebKitGTK and GTK by itself, OpenSSL it does not.
- **CSP `connect-src` carries exact origins, never wildcards**, and today has no external origins at all.
- **`dangerousDisableAssetCspModification: ["style-src"]` is load-bearing.** Tauri stamps a nonce onto every `<style>` tag it serves and adds it to `style-src`. A nonce makes `'unsafe-inline'` ignored, so every runtime `<style>` element is blocked, and CodeMirror mounts its whole theme that way: the editor renders unstyled, without wrapping or scrolling. The inline `<style>` in `index.html` (the boot splash) triggers it. This happens **only in release**, because `tauri dev` loads the page from Vite. `style-src-elem` and `style-src-attr` are no fix, WebKit does not have them.

## Test

A test puts its files under `test_files::root()`, never straight into the temporary folder of the system. The next run deletes them there.

```
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo fmt --manifest-path src-tauri/Cargo.toml --check
```

Android has code of its own: `cargo clippy --target aarch64-linux-android --lib` shows what the desktop build does not see.
