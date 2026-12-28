<div align="center">

<img src=".github/assets/icon.png" alt="Typeward" width="128" height="128" />

# Typeward

**A LaTeX and Typst editor that runs on your machine. No account, no server, no paid tier.**

[![Tests](https://github.com/sokolmarek/typeward/actions/workflows/tests.yml/badge.svg)](https://github.com/sokolmarek/typeward/actions/workflows/tests.yml)
[![License: MIT + Commons Clause](https://img.shields.io/badge/License-MIT%20%2B%20Commons%20Clause-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-8250df.svg)](#install)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#contributing)

</div>

Write, compile, and preview scientific documents the way you would in Overleaf:
split editor and PDF, SyncTeX, a reference library, templates. Except there is
no account to create, nothing to subscribe to, and no server holding your work.
Projects are ordinary folders on your disk that you can back up, version, and
open with any other tool.

Everything Typeward can do is available to everyone. Third-party services
(Zotero, Mendeley, WebDAV storage, git remotes, AI providers) are optional and
use your own credentials.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.png">
    <img src=".github/assets/hero-light.png" width="100%"
         alt="The Typeward editor: the project sidebar on the left, LaTeX source in the middle with a review highlight and a TODO comment, and the compiled PDF on the right." />
  </picture>
</div>

## Install

Version 0.1.1 is the current public beta. Grab the installer for your system, or
browse [all releases](https://github.com/sokolmarek/typeward/releases).

Already on 0.1.0? Install 0.1.1 by hand once. 0.1.0 looks for updates at the
project's former GitHub address, so it cannot see newer releases; from 0.1.1 on,
in-app updates work again.

| System | Architecture | Installer |
| --- | --- | --- |
| Windows 10 and 11 | x86_64 | [`Typeward_0.1.1_x64-setup.exe`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_x64-setup.exe) |
| Windows 10 and 11 | ARM64 | [`Typeward_0.1.1_arm64-setup.exe`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_arm64-setup.exe) |
| macOS 13.3+ | Apple Silicon | [`Typeward_0.1.1_aarch64.dmg`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_aarch64.dmg) |
| macOS 13.3+ | Intel | [`Typeward_0.1.1_x64.dmg`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_x64.dmg) |
| Linux, glibc 2.35+ | x86_64 | [`.deb`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_amd64.deb), [`.rpm`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward-0.1.1-1.x86_64.rpm), [`AppImage`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_amd64.AppImage) |
| Linux, glibc 2.35+ | ARM64 | [`.deb`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_arm64.deb), [`.rpm`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward-0.1.1-1.aarch64.rpm), [`AppImage`](https://github.com/sokolmarek/typeward/releases/download/v0.1.1/Typeward_0.1.1_aarch64.AppImage) |

See [Supported systems](#supported-systems) for which distributions each Linux
package covers and for the two platform caveats (WebView2 on Windows, and no
bundled Tectonic on the ARM64 Windows and Linux builds).

These installers are **not code-signed yet**, so SmartScreen and Gatekeeper will
warn on first run. Verify what you downloaded instead, against the `SHA256SUMS`
published with the release:

```
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify <file> --repo sokolmarek/typeward
```

The second command checks GitHub's build provenance, proving the file was built
by this repository's release workflow from the tag it claims.

## Progress

Typeward is pre-1.0 and under active development. Everything checked below
ships today, in every build, for every user; unchecked items are on the
roadmap.

- [x] **LaTeX and Typst projects.** LaTeX compiles through your system TeX
      (`latexmk`, falling back to `pdflatex`) or through the bundled Tectonic
      sidecar, which needs no TeX installation. Typst compiles with nothing
      installed: the compiler is built in, and a `typst` CLI on your PATH is
      used instead when there is one.
- [x] **PDF preview with source sync.** Forward search from the cursor, inverse
      search by double-clicking the page, in LaTeX and with the built-in Typst
      compiler, with text search, links, and the outline of the document.
      Compile errors and warnings are marked in the source, with the raw log a
      click away.
- [x] **Search, snippets, and symbols.** Find and replace in the whole project
      with a preview and a way back, your own snippets, a symbol palette for
      LaTeX and Typst, and shortcuts you can change, Vim and Emacs bindings
      included.
- [x] **Chapter drafts for big documents.** After a full build, "Draft this
      chapter" recompiles only the chapter you are editing against the last
      build's cross-references (`\includeonly`), so one chapter of a
      book-length project redraws in seconds with its references and page
      numbers intact.
- [x] **A visual editor for `.tex`.** A hidden-source WYSIWYG mode that you turn
      on for all `.tex` files: the document on disk stays the verbatim source,
      and markup is edited through a popover rather than rendered inline. Source
      mode is always one click away.
- [x] **Language servers.** texlab for LaTeX and tinymist for Typst, if they
      are on your PATH: completion, diagnostics, hover, go-to-definition.
- [x] **Spelling and grammar on device.** Spelling in the language of your
      document with Hunspell dictionaries, grammar in English with Harper. Runs
      in-process in Rust; no text leaves the machine. Off by default.
- [x] **Markdown preview.** Open a `.md` file and the right pane renders it
      with KaTeX math, sandboxed and sanitized.
- [x] **Review comments.** Comment threads and TODOs that stay with their text,
      live in the project folder, and export as PDF annotations.
- [x] **Version history and recovery.** Saves are snapshotted into a local,
      content-addressed store you can browse and restore per file, and an
      autosave layer recovers unsaved buffers after a crash.
- [x] **Templates.** Built-in LaTeX and Typst starters with variable
      substitution, plus saving any open project back out as your own
      template.
- [x] **Local git.** Stage, commit, compare, restore, switch branches, clone,
      push, and pull over HTTPS via libgit2, riding your own git setup
      (gitconfig identity, credential helper).
- [x] **Overleaf import.** Import a project `.zip`, or clone the premium git
      bridge at `git.overleaf.com` with the same clone dialog.
- [x] **References.** Zotero (local or Web) and Mendeley are aggregated into a
      single `library.bib` inside the project, alongside DOI and arXiv
      lookups, and `\cite{}` completes the keys in it.
- [x] **WebDAV sync.** Bidirectional sync against Nextcloud, ownCloud, or any
      WebDAV host, with conflict detection that preserves both sides. No
      registered app needed.
- [x] **An optional AI assistant.** Chat and editor actions through a local
      Ollama model. Off by default; with it off, no AI code path runs and no
      AI request is made.
- [ ] **Stable 1.0 release.** Usable for real writing today, but rough edges
      are expected.
- [ ] **Merge-conflict UI for git.** Pulls are fast-forward only for now.
- [ ] **Android tablets.** The app runs on a tablet and compiles LaTeX and
      Typst there without a connection. It is not published yet:
      [build it from source](https://typeward.com/getting-started/build-from-source/#build-for-an-android-tablet)
      to try it. iPadOS shares the code and has not been built.
- [ ] **Real-time collaboration.** Typeward is a single-user editor today.

## Supported systems

| Operating system            | Architectures        | Installers               |
| --------------------------- | -------------------- | ------------------------ |
| Windows 10 and 11           | x86_64, ARM64        | `.exe` (NSIS)            |
| macOS 13.3 or newer         | Apple Silicon, Intel | `.dmg`                   |
| Linux with glibc 2.35+      | x86_64, ARM64        | `.deb`, `.rpm`, AppImage |

Linux is one build per architecture rather than one per distribution. The
`.deb` covers the Debian family (Debian 12+, Ubuntu 22.04+, Mint, Pop!_OS,
elementary), the `.rpm` covers the RPM family (Fedora 36+, openSUSE, and the
RHEL derivatives), and the AppImage runs on anything else at or above that
glibc level, Arch and other rolling releases included. The glibc floor comes
from compiling on the oldest base Tauri 2 supports, which is what lets one
binary reach the widest range of distributions.

Two caveats. Windows needs the WebView2 runtime, which is preinstalled on
Windows 11 and installed on demand elsewhere. ARM64 builds for Windows and
Linux do not include the bundled Tectonic engine, so LaTeX there needs a TeX
distribution or a `tectonic` you install yourself; see
[Build from source](#build-from-source).

## Performance on large documents

Typeward is built to stay responsive on book-length projects, not only short
papers. The [`bench/`](bench/) directory holds a reproducible harness: it
generates a deterministic 143-chapter LaTeX book and drives Typeward,
TeXstudio 4.9.6, and LaTeX Workshop 10.17.1 (on VS Code) through the same
operations. The figures below are a representative run on one Windows 11
machine; [bench/README.md](bench/README.md) explains what each row measures,
the caveats, and how to reproduce them yourself.

|                                   | Typeward                  | TeXstudio 4.9.6 | LaTeX Workshop 10.17.1 |
| --------------------------------- | ------------------------- | --------------- | ---------------------- |
| Open to an editable buffer        | ~55 ms                    | ~1.1 s          | ~1.6 s                 |
| First `\cite` / `\ref` completion | ~0.4 ms (1287 candidates) | ~25 ms          | ~5-120 ms              |
| Switch to a chapter tab           | ~1 ms                     | ~1 ms           | ~23 ms                 |

## Build from source

**Prerequisites**

- **Node** `^22.22.2 || ^24.15 || >=26` (jsdom 31, which the tests run on). CI uses 24.
- **Rust.** The toolchain is pinned in `rust-toolchain.toml`; with
  rustup installed, the right version is fetched automatically on first build.
- **Tauri 2 system dependencies** for your platform; see
  <https://v2.tauri.app/start/prerequisites/>. On Windows that is the WebView2
  runtime plus the MSVC build tools; on macOS, Xcode command line tools.
- On **Linux**:

  ```sh
  sudo apt install -y libdbus-1-dev libwebkit2gtk-4.1-dev build-essential \
    libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
  ```

**Build and run**

```sh
npm install
npm run fetch:tectonic   # required, see below
npm run tauri dev
```

`npm run fetch:tectonic` downloads the Tectonic binary for your host into
`src-tauri/binaries/`. That directory is gitignored, so this step is needed on
every machine, and not only if you intend to use Tectonic: Tauri's build
script validates the declared sidecar path, so the build fails without it. On
Linux the fetched binary is the musl static build while Tauri looks for the
gnu triple; if the build complains, link them:

```sh
cd src-tauri/binaries
ln -sf tectonic-x86_64-unknown-linux-musl tectonic-x86_64-unknown-linux-gnu
```

To produce installers instead of a dev window:

```sh
npm run tauri build
```

A system TeX distribution (TeX Live, MiKTeX, MacTeX) and the `typst` CLI are
both optional and neither is bundled. Install them if you want to use them;
Tectonic covers LaTeX with no TeX install at all, and the built-in compiler
covers Typst. Forward and inverse search work with these two and with a TeX
distribution, not with an installed `typst`.

One exception: **ARM64 builds for Windows and Linux do not include Tectonic**
(upstream ships no Windows ARM binary), so on those a TeX distribution or a
self-installed `tectonic` is needed to compile LaTeX. To build for ARM64
yourself, skip `fetch:tectonic` and pass the overlay that drops the sidecar:

```sh
npm run tauri build -- --config src-tauri/tauri.no-tectonic.conf.json
```

## Contributing

Issues and pull requests are welcome. `CLAUDE.md` is the guide to the codebase.
Read "Seams" in `src/CLAUDE.md` before adding a format or an
integration, and `src-tauri/CLAUDE.md` before touching compilation, IPC, the
outbound HTTP allowlist, or anything that handles a path from a project. The
folders below have notes of their own. Report security problems privately, see `SECURITY.md`.

These must pass before a change lands, and CI runs all of them:

```sh
npm run typecheck
npm run lint
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

House conventions worth knowing up front: no emoji and no em dashes in code,
files, or commit messages; comments explain *why*, not *what* (if a line needs
a comment restating what it does, rewrite the line); and use npm, not pnpm or
yarn.

## License

MIT with the Commons Clause. The full text is in `LICENSE`.

The Commons Clause withholds exactly one right the MIT license would otherwise
grant: you may not **Sell** Typeward, meaning you may not charge a fee for a
product or service whose value derives entirely or substantially from its
functionality, hosting and support offerings included. Everything else stays:
use it for anything including commercial work, copy it, modify it, fork it, run
it across your organization, and redistribute it free of charge.

That condition puts Typeward in the source available category rather than OSI
open source, so package repositories that accept only OSI-approved licenses
(Debian, Fedora, Homebrew core, F-Droid) will not carry it. Install from the
[releases here](#install) instead.

Typeward bundles and links third-party components under their own licenses;
`THIRD-PARTY-NOTICES.md` lists them. Apart from the build files of the Android
project, nothing third-party is redistributed in this repository: every
dependency resolves from its registry at build time.
