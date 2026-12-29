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

Everything Typeward can do is available to everyone. Connections to other
services (Zotero, Mendeley, WebDAV storage, git remotes, a local AI model) are
optional and use your own accounts and programs.

**Documentation: [typeward.com](https://typeward.com)**, with
[your first project](https://typeward.com/getting-started/first-project/) and
[help when something does not work](https://typeward.com/troubleshooting/troubleshooting/).

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.png">
    <img src=".github/assets/hero-light.png" width="100%"
         alt="The Typeward editor: the project sidebar on the left, LaTeX source in the middle with a review highlight and a TODO comment, and the compiled PDF on the right." />
  </picture>
</div>

## Install

Version 0.2.0 is the current public beta. Grab the installer for your system, or
browse [all releases](https://github.com/sokolmarek/typeward/releases).

Still on 0.1.0? Install the newest version by hand once. 0.1.0 looks for updates
at the project's former GitHub address, so it cannot see newer releases. Later
versions offer you each update inside the app.

| System | Architecture | Installer |
| --- | --- | --- |
| Windows 10 and 11 | x86_64 | [`Typeward_0.2.0_x64-setup.exe`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_x64-setup.exe) |
| Windows 10 and 11 | ARM64 | [`Typeward_0.2.0_arm64-setup.exe`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_arm64-setup.exe) |
| macOS 13.3+ | Apple Silicon | [`Typeward_0.2.0_aarch64.dmg`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_aarch64.dmg) |
| macOS 13.3+ | Intel | [`Typeward_0.2.0_x64.dmg`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_x64.dmg) |
| Linux, glibc 2.35+ | x86_64 | [`.deb`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_amd64.deb), [`.rpm`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward-0.2.0-1.x86_64.rpm), [`AppImage`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_amd64.AppImage) |
| Linux, glibc 2.35+ | ARM64 | [`.deb`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_arm64.deb), [`.rpm`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward-0.2.0-1.aarch64.rpm), [`AppImage`](https://github.com/sokolmarek/typeward/releases/download/v0.2.0/Typeward_0.2.0_aarch64.AppImage) |

Step by step: [Windows](https://typeward.com/getting-started/install-windows/),
[macOS](https://typeward.com/getting-started/install-macos/),
[Linux](https://typeward.com/getting-started/install-linux/). See
[Supported systems](#supported-systems) for which distributions each Linux
package covers.

These installers are **not signed by Microsoft or Apple yet**, so SmartScreen and
Gatekeeper will warn on first run. Verify what you downloaded instead, against
the `SHA256SUMS` published with the release:

```
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify <file> --repo sokolmarek/typeward
```

The second command checks GitHub's build provenance, proving the file was built
by this repository's release workflow from the tag it claims.

## What it does

- **LaTeX and Typst projects.** LaTeX compiles with your TeX installation or with
  the bundled Tectonic, which needs none. The Typst compiler is built in.
- **PDF preview.** Jump from source to page and back, search the PDF, and follow
  its links. Errors are explained and marked in the source.
- **Visual editing for LaTeX.** Edit the document without the markup in view. The
  file on disk stays the source you wrote.
- **Writing tools.** Find and replace in the whole project, snippets, a symbol
  palette, completion of citations and labels, Vim and Emacs bindings, and
  language servers (texlab, tinymist) if you have them.
- **Spelling and grammar on your machine.** Spelling in the language of your
  document, grammar in English. Off until you turn it on.
- **Long documents.** Draft one chapter of a book in seconds, with the references
  and page numbers of the last full build.
- **References.** Zotero, Mendeley, DOI, and arXiv lookups end up in one
  `library.bib` inside the project.
- **Safety nets.** Version history for every file, crash recovery, and review
  comments that can go into the PDF.
- **Git, WebDAV, and Overleaf.** Commit, compare, branch, push, and pull; sync with
  Nextcloud, ownCloud, or any WebDAV server; import an Overleaf project.
- **Languages.** The interface is in English and Czech (a draft), and a new
  project is set up for the language you write in.
- **An optional AI assistant.** It talks to a local Ollama model. While it is off,
  no AI request is made.

Templates, Markdown preview, exports, and themes are there too. The
[documentation](https://typeward.com) has a page on each.

**Not there yet:**

- A stable 1.0. Typeward is usable for real writing today, but expect rough edges.
- Merging in git. A pull works only when it can fast-forward.
- Android tablets. The app runs there but is not published;
  [build it from source](https://typeward.com/getting-started/build-from-source/#build-for-an-android-tablet)
  to try it. iPadOS shares the code and has not been built.
- Real-time collaboration. Typeward is a single-user editor.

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
Windows 11; the installer downloads it where it is missing. ARM64 builds for
Windows and Linux do not include the bundled Tectonic engine, so LaTeX there
needs a TeX distribution or a `tectonic` you install yourself.

## Performance on large documents

Typeward is built to stay responsive on book-length projects, not only short
papers. The [`bench/`](bench/) directory holds a reproducible harness: it
generates a deterministic 143-chapter LaTeX book and drives Typeward,
TeXstudio 4.9.6, and LaTeX Workshop 10.17.1 (on VS Code) through the same
operations. These figures were measured in August 2026, before version 0.1.0, on
one Windows 11 machine; [bench/README.md](bench/README.md) explains what each
row measures, the caveats, and how to reproduce them yourself.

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
npm run licenses         # the license texts that go into them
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
`THIRD-PARTY-NOTICES.md` lists them, and every installer carries the full license
texts. Apart from the build files of the Android project and the license texts in
`scripts/licenses/`, nothing third-party is redistributed in this repository:
every dependency resolves from its registry at build time.
