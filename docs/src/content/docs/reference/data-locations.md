---
title: Data locations, credentials, and uninstall
description: Every file and keyring entry Typeward writes, where each one lives on Windows, macOS, and Linux, and how to remove all of it.
---

This page lists every file, folder, and keyring entry Typeward writes on your machine, and what removing each one costs you. See [Privacy and network behavior](/reference/privacy-and-network/) for what does and does not leave the machine. This page describes a computer, where Typeward writes to six places on your own disk. For a tablet, see [Android tablets](#android-tablets).

| Store | Where it lives | What it holds |
| --- | --- | --- |
| Your projects | One folder per project under your projects root | Your files, the compile output beside them, and one `.typeward` folder per project |
| App data folder | A `com.typeward.app` folder in the platform app data location | Settings, version history, themes, snippets, custom templates, dictionaries, your own words, profile picture, shell-escape approvals |
| Downloaded Typst packages | A `typst-packages` folder in the platform's local app data location | The `@preview` packages that the built-in Typst compiler downloaded |
| Window state file | `.window-state.json` in the platform config location | Window size, position, and maximized state |
| Webview storage | The platform webview's own profile storage | Interface state, such as the theme and the open tabs of each project |
| Credentials | Your operating system's keyring, under service names starting with `typeward.` | One entry per connected integration |

There is no account of any kind, no Typeward server, and no copy of your work held anywhere you cannot reach. There is no telemetry file, no crash log, no analytics database, and no local record of an account, because none of those features exist.

## Your projects

Projects are plain folders. Your projects root is `%USERPROFILE%\Documents\Typeward` on Windows and `~/Documents/Typeward` on macOS and Linux.

Typeward records that location as `projectsRoot` in `settings.json`. The **Projects folder** row of the **Storage** card, in **Settings → Projects & files**, carries a **Change…** button that moves it. A projects root has to sit inside your `Documents` folder. Typeward rejects anything outside it on save, and falls back to the default when a stored root no longer validates. A new root changes where new projects are created, and existing projects stay where they are.

Inside a project you keep your own files (`.tex`, `.typ`, `.bib`, figures) alongside everything a compile produces. Compiled output stays next to your sources. With **System TeX**, `main.pdf`, `main.aux`, `main.log`, and the other auxiliary files land at the top of the project folder. Tectonic and the Typst compilers write the PDF beside the main file, also when that file is in a subfolder.

### The project's .typeward folder

Typeward adds one `.typeward` folder to every project, holding its own bookkeeping for that project.

| Path | Contents |
| --- | --- |
| `.typeward/project.json` | Project metadata: name, root path and root file, format, spelling languages, build overrides, tags, deadline, space, archived and trashed state, last-opened time, connected integrations, and a schema version |
| `.typeward/snapshots/` | [Crash-recovery snapshots](/projects/autosave-recovery/) of unsaved edits, one `<file>.snap` per file |
| `.typeward/reviews/<author id>.json` | [Comment threads](/editor/review-comments/), one file per installation, signed with the profile's display name |
| `.typeward/build/` | Staged [export artifacts](/projects/exports/) (source bundle, annotated PDF, Word and HTML output) before they are copied to your chosen destination |
| `.typeward/citations/library.bib` | The aggregated [reference library](/references/how-references-work/), rewritten on every refresh |
| `.typeward/citations/local.bib` | Entries added by DOI and arXiv lookup, which survive provider changes |
| `.typeward/ai/conversations/` | [AI assistant](/ai/overview/) chat history, one JSONL file per conversation, newest 30 kept per project |
| `.typeward/integrations/` | Sync bookkeeping for [cloud-backed projects](/projects/cloud-sync/) only: the poll cursor, `sync-state.json`, and a `staging` folder for files that are being downloaded |

The `.typeward` folder does not travel with a project. Typeward excludes it from git through `.git/info/exclude` rather than your own `.gitignore`, and skips it in cloud sync, in zip exports, and in custom templates. One exception: a source bundle holds the `.bib` files from `.typeward/citations/` when a document refers to them.

Deleting it loses that bookkeeping, not your documents. A fresh clone arrives with no comments, no history of AI chats, and no `library.bib` until you refresh references on the new machine.

### Cloud-backed projects

A project created against a WebDAV server does not sit under the projects root directly. Its local copy lives in a cache folder:

```
<projectsRoot>/.remote-cache/webdav/<projectId>/
```

That cache is a normal Typeward project, with the same `.typeward` folder, the same file watcher, and the same compile pipeline. That is why a cloud-backed project keeps working offline.

When sync cannot reconcile two edits, Typeward keeps both. It writes the losing copy beside the original as `<name>.conflict-<timestamp>.<ext>`, for example `main.conflict-2026-05-22T18-30-00-000Z.tex`. The same kind of copy appears when a file changed on disk underneath an open buffer. See [Cloud sync with WebDAV](/projects/cloud-sync/).

## App data folder

Everything that belongs to the app rather than to one project lives in a single folder, named after the app identifier `com.typeward.app`.

| Operating system | App data folder |
| --- | --- |
| Windows | `%APPDATA%\com.typeward.app` |
| macOS | `~/Library/Application Support/com.typeward.app` |
| Linux | `~/.local/share/com.typeward.app`, or `$XDG_DATA_HOME/com.typeward.app` |

That folder holds one file or subfolder per kind of app data.

| File or folder | Contents |
| --- | --- |
| `settings.json` | Every setting, including your projects root and the non-secret half of each integration (server URL, username, user id). **Never any secret** |
| `settings.json.corrupt` | Written only when `settings.json` cannot be parsed. The original bytes are renamed aside first, and if that rename fails the app refuses to reset rather than overwrite your real settings |
| `profile/` | The copy of your profile picture, one file at most, `png`, `jpg`, `jpeg`, `webp`, or `gif`, up to 8 MB |
| `themes/` | Your [custom theme](/editor/themes/) JSON files |
| `snippets.json` | Your own [snippets](/editor/autocomplete-and-snippets/#snippets) |
| `snippets.json.corrupt` | Written only when `snippets.json` holds something Typeward cannot use. A copy of the file as it was, because the next change to your snippets writes a new one |
| `templates/custom/` | [Custom templates](/projects/templates/) you saved from your own projects, one folder per template |
| `dictionaries/` | [Spelling dictionaries](/editor/grammar-checking/) you downloaded or imported, one folder per language with the `.aff` file, the `.dic` file, and `info.json`, which names the license and the source |
| `grammar/dictionary.txt` | Words you added to your personal dictionary, one per line |
| `grammar/ignored.json` | Spelling and grammar problems you dismissed with **Ignore** |
| `history/` | [Version history](/projects/version-history/): one folder per project, holding gzip-compressed blobs named by content hash plus one `index.json`. When the index cannot be read, Typeward moves it and its blobs into a `damaged-<time>/` folder beside it and starts a new history |
| `shell-escape-trust.json` | Per-machine [shell-escape and latexmkrc approvals](/compiling/build-configuration/), granted or denied, keyed by project path and never stored in the project itself |
| `latexmk-ignore-rc.pl` | A two-line `latexmk` configuration that tells the `latexmk` run by the `texlab` language server to load no configuration files |
| `latexmk-shell-guard.pl` | Loaded into every `latexmk` compile. It stops a document from running a command through the name of a bibliography, index, or main file |

Version history lives here rather than in the project's `.typeward` folder on purpose. It has to survive the case it exists for, which is a project folder that was deleted or overwritten. Keeping it outside the project also keeps it out of git status, cloud sync, and exports.

## Downloaded packages

The built-in Typst compiler keeps the `@preview` packages it downloads in a folder of its own. Deleting that folder costs you only a new download, at the next compile that needs a package from it.

| Operating system | Package folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\com.typeward.app\typst-packages` |
| macOS | `~/Library/Application Support/com.typeward.app/typst-packages` |
| Linux | `~/.local/share/com.typeward.app/typst-packages` |

The compiler also reads the packages that a `typst` command-line tool keeps on your machine, and never changes them. Tectonic, which is a program of its own, keeps the packages it downloads in its own cache. On Windows that cache is in `%LOCALAPPDATA%\TectonicProject\Tectonic`.

## Android tablets

The Android app keeps projects, settings, and downloads in its own private storage. The Files app of Android shows your projects, and other apps see a file only when you pick or share it.

- **LaTeX packages.** The full set that you download is in a `latex-packages` folder. **Remove…** on the **All LaTeX packages** row, in **Settings → Compile & preview**, deletes it.
- **Credentials.** Passwords and keys are encrypted with a key from the Android Keystore. **Disconnect** deletes them, as on a computer.
- **Uninstall.** Android asks whether to keep the data of the app. If you do not keep it, your projects are deleted as well, so export or sync them first.

## Window state file

Typeward saves the window size, position, and maximized state to `.window-state.json` in the app config folder.

| Operating system | Config folder |
| --- | --- |
| Windows | `%APPDATA%\com.typeward.app` |
| macOS | `~/Library/Application Support/com.typeward.app` |
| Linux | `~/.config/com.typeward.app` |

On Windows and macOS that is the same folder as the app data. On Linux the two differ, so a complete cleanup there removes both `~/.local/share/com.typeward.app` and `~/.config/com.typeward.app`.

## Webview storage

The webview keeps a small amount of local storage of its own. It holds your theme and accent color, so the window paints in the right colors before settings load. For each project, it holds the last reference manager and library, the PDF zoom, the files that were open in tabs, and the cursor position in each. It also holds your notifications, and the symbols and commands you used last.

That storage lives in the platform webview's own profile, which differs by operating system. On Windows it is in `%LOCALAPPDATA%\com.typeward.app`, and on Linux it is in the app data folder. **Reset local app data** clears it, along with resetting settings.

## Credentials

Secrets never touch `settings.json`. Every credential goes into your operating system's keyring, under a service name starting with `typeward.`.

| Service | Account | What it holds |
| --- | --- | --- |
| `typeward.zotero-web` | Your numeric Zotero user id | The Zotero Web API key |
| `typeward.mendeley` | Your Mendeley profile id | The OAuth token bundle |
| `typeward.mendeley` | `app-secret` | The client secret of the Mendeley app you registered |
| `typeward.webdav` | `<username>@<host>` | The WebDAV app password |
| `typeward.anthropic` | `default` | Your Claude API key |
| `typeward.openai` | `default` | Your ChatGPT API key |
| `typeward.gemini` | `default` | Your Gemini API key |

Typeward can write a secret, ask whether one exists, and delete it. It can never read one back. The Rust backend resolves each credential and attaches it to the request there, bound to the host it belongs to.

Four details shape what ends up in the keyring:

- Typeward replaces any character outside `A-Za-z0-9._@-` in a WebDAV account name with `_`, so a stored entry may not read exactly like the username you typed.
- **Settings → Integrations → AI providers** offers one row, **Ollama (local)**, which talks to a daemon on your own machine and stores no credential. Builds that expose the Claude, ChatGPT, and Gemini rows write the three cloud entries.
- No git credentials live here. Typeward uses your own git credential helper and your `gitconfig` identity, exactly as the `git` command line does. Any GitHub token left behind by builds from before the account layer was removed is deleted from the keyring at startup. See [Git in Typeward](/projects/git/).
- Windows caps a single credential at 2560 bytes. Typeward never splits a value across records, so the store can refuse an unusually long token.

The keyring is your operating system's own credential store.

| Operating system | Credential store | Where to inspect it |
| --- | --- | --- |
| Windows | Windows Credential Manager | Under Generic Credentials |
| macOS | Keychain | Keychain Access |
| Linux and BSD | Any Secret Service provider, such as `gnome-keyring` or KWallet | Seahorse or KWallet Manager |

Without a Secret Service provider, Linux installs cannot store integration credentials at all. See [Install on Linux](/getting-started/install-linux/). Editing, compiling, preview, templates, and version history never touch the keyring.

### Credential removal

Disconnecting an integration deletes its keyring entry and clears the account from `settings.json`.

| Credential | Where to remove it |
| --- | --- |
| Zotero Web API key | Select **Disconnect** on the **Zotero Web API** row in **Settings → Integrations → References** |
| Mendeley token | Select **Disconnect** on the **Mendeley** row in **Settings → Integrations → References** |
| Mendeley client secret | **Disconnect** keeps it for your next sign-in. Delete the `typeward.mendeley` entry with the account `app-secret` in your operating system's credential store |
| WebDAV app password | Select **Disconnect** on the account in **Settings → Integrations → Cloud storage** |
| Claude, ChatGPT, or Gemini API key from an early build | **Settings** has no row for it. Delete the `typeward.anthropic`, `typeward.openai`, or `typeward.gemini` entry in your operating system's credential store |

To confirm nothing is left, search for `typeward` in the credential store for your operating system and delete what you find.

## Reset local app data

In **Settings → Reset app data**, **Reset local app data** restores default settings and clears local UI state. The confirmation dialog is titled **Reset local app data** and carries the buttons **Reset and reload** and **Cancel**. An open project is closed first, so Typeward asks about unsaved edits when **Autosave** is off. The app reloads afterwards.

A reset rewrites `settings.json` with the defaults, deletes your stored profile picture, and clears the webview's local storage.

A reset never touches your project files, version history, custom themes, snippets, saved templates, dictionaries, personal words, shell-escape approvals, or keyring entries. To clear anything in that list, remove it by hand.

## Complete uninstall

Uninstalling removes the program and nothing else, unless you ask for more. Your settings, history, themes, snippets, templates, keyring entries, and every project folder survive it. On Windows, the uninstaller offers **Delete the application data**, off by default. Selecting it also deletes the two `com.typeward.app` folders under `%APPDATA%` and `%LOCALAPPDATA%`, with your settings and version history in them.

Remove the program the way your operating system removes any app.

| Operating system | How to remove the program |
| --- | --- |
| Windows | **Settings → Apps → Installed apps**, then **Uninstall** on the **Typeward** row |
| macOS | Drag **Typeward** from **Applications** to the Trash |
| Linux | Remove the `.deb` or `.rpm` package with your distribution's package manager, or delete the AppImage file |

On Debian and Ubuntu, `dpkg -l | grep -i typeward` names the installed package, and `sudo apt remove <package>` removes it.

Everything else comes off by hand:

1. Delete the app data folder for your operating system, which removes your settings, version history, themes, snippets, custom templates, profile picture, dictionaries, personal words, and shell-escape approvals.
2. On Linux, delete `~/.config/com.typeward.app` as well, which holds `.window-state.json`. On Windows and macOS that folder is the one you deleted in step 1.
3. On Windows, delete `%LOCALAPPDATA%\com.typeward.app` as well, which holds the downloaded Typst packages and the webview storage.
4. Delete any remaining `typeward.` entries from the credential store for your operating system.
5. Delete your project folders yourself, including `.remote-cache` under your projects root, because Typeward never deletes them for you.

On macOS, the webview's own storage may leave a small cache behind in a location of its own. It holds nothing but the interface state listed under [Webview storage](#webview-storage). If you compiled with Tectonic, its package cache stays as well. See [Downloaded packages](#downloaded-packages).

Nothing else needs cleaning up. No account exists to delete and no server holds a copy. A project you synced to a WebDAV server or pushed to a git remote still exists there until you delete it on that service yourself.

## See also

- [Privacy and network behavior](/reference/privacy-and-network/)
- [Cloud sync with WebDAV](/projects/cloud-sync/)
- [Version history](/projects/version-history/)
- [Install on Linux](/getting-started/install-linux/)
