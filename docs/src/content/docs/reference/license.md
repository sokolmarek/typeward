---
title: License and third-party components
description: "Typeward is MIT-licensed with the Commons Clause: what the license grants, what it withholds, and the third-party code it bundles."
---

This page explains what the Typeward license lets you do, what it withholds, where the source and the installers come from, and which third-party components ship inside the application. Typeward is licensed under the MIT License with the Commons Clause condition, and the whole application lives in one repository, [sokolmarek/typeward on GitHub](https://github.com/sokolmarek/typeward). For the network requests Typeward can make, see [Privacy and network behavior](/reference/privacy-and-network/).

:::note
The `LICENSE` file in the repository root is the authoritative text, and this page is a summary rather than legal advice.
:::

## What the license grants

The MIT License is the base grant, so you may do all of the following with the copy of Typeward you are running.

- Run Typeward for any purpose, private or commercial, on as many machines as you like. There is no key, no registration, and no account to create.
- Read the source of every part of the application you are running.
- Change the source, run your modified version, and fork the project.
- Deploy Typeward across an organization, commercial or otherwise, at no cost.
- Redistribute Typeward, original or modified, free of charge, with the license and copyright notices intact.

## The Sell condition

The Commons Clause withholds exactly one right that the MIT License would otherwise grant: you may not **Sell** Typeward.

In the words of the clause, to Sell means providing a product or service to third parties for a fee or other consideration. The value of that product or service derives entirely or substantially from the functionality of Typeward. Charging for hosting or for consulting and support around Typeward counts as selling it. Every other permission survives untouched, including commercial use of the application itself.

The condition applies to Typeward's own code. It places no condition on the [third-party components](#third-party-components), which remain available to you under their own terms.

One practical consequence is worth knowing: package repositories that accept only licenses approved by the Open Source Initiative do not carry software under the Commons Clause. Debian, Fedora, Homebrew core, and F-Droid will not distribute Typeward, so the releases page is the install route. See [Install on Windows](/getting-started/install-windows/), [Install on macOS](/getting-started/install-macos/), and [Install on Linux](/getting-started/install-linux/).

## One build for everyone

A release is one build per platform and architecture, and every feature in that build is available to every user.

- No plans, tiers, trials, or license keys, and nothing behind a paywall
- No account of any kind, and no Typeward server holding your work
- No telemetry and no crash reporting

Projects are ordinary folders on your disk. For everything Typeward writes to disk, see [Data locations, credentials, and uninstall](/reference/data-locations/).

[Reference manager accounts](/references/connecting-reference-managers/), [cloud sync](/projects/cloud-sync/), [git remotes](/projects/git/), and the [AI assistant](/ai/overview/) are optional, and each stays off until you configure it. Typeward stores their credentials in the operating system keyring rather than in a settings file, and leaves git credentials to your own credential helper.

A few features reach the network without an account, such as the update check, package downloads, and [DOI and arXiv lookup](/references/connecting-reference-managers/#add-a-citation-by-doi-or-arxiv-id). [Privacy and network behavior](/reference/privacy-and-network/) lists all of them.

## Source and releases

One repository holds the source, the issue tracker, and the releases.

| What | Where |
| --- | --- |
| Source, issues, and pull requests | [github.com/sokolmarek/typeward](https://github.com/sokolmarek/typeward) |
| Installers, release notes, and checksums | [github.com/sokolmarek/typeward/releases](https://github.com/sokolmarek/typeward/releases) |

The release workflow in that repository produces every installer from a tagged commit. v0.1.0, the first public beta, was published on 4 September 2026. [What is new](/reference/whats-new/) lists every version since.

To build the application yourself rather than download it, see [Build from source](/getting-started/build-from-source/).

## Checksums and build provenance

Every release carries two checks you can run against the file you downloaded.

`SHA256SUMS` is a file attached to the release, listing the checksum of every asset in it. The release notes carry a "Verify your download" section with the command, and the per-platform commands are on [Install on Windows](/getting-started/install-windows/), [Install on macOS](/getting-started/install-macos/), and [Install on Linux](/getting-started/install-linux/).

GitHub attests each asset at build time. Running `gh attestation verify <file> --repo sokolmarek/typeward` ties the file in your downloads folder to the workflow run and the tagged commit that produced it.

## Known limitations

- Typeward carries no Windows Authenticode signature and no Apple notarization. SmartScreen and Gatekeeper warn about the installers, and the release notes say so in a section named "Unsigned installers". Operating-system code signing is separate from the updater signature, which every release does carry. See [How updates work](/reference/updates/).
- Merge-conflict resolution for git pulls and real-time collaboration are not implemented, and no mobile build is published. Nothing is held back for a paid tier, because Typeward has none.
- The releases before 1.0 are public betas. Expect rough edges, and open an issue for anything you hit.

## Third-party components

Typeward links and bundles third-party code, each piece under its own license. `THIRD-PARTY-NOTICES.md` in the repository root lists them. The packaged application as a whole therefore carries no single license. The MIT grant with the Commons Clause covers Typeward's own code, and the license named against each third-party component governs that component. These are the notable entries.

| Component | License |
| --- | --- |
| Tauri, wry, and the Tauri plugins | MIT OR Apache-2.0 |
| `tao`, Tauri's windowing crate | Apache-2.0 only |
| Solid.js and `@solidjs/router` | MIT |
| CodeMirror 6 packages | MIT |
| PDF.js | Apache-2.0 |
| KaTeX | MIT |
| DOMPurify | MPL-2.0 OR Apache-2.0 |
| Inter and JetBrains Mono | SIL Open Font License 1.1 |
| `harper-core`, English spelling and grammar | Apache-2.0 |
| `spellbook`, spelling with Hunspell dictionaries | MPL-2.0 |
| The Typst compiler crates | Apache-2.0 |
| Libertinus Serif, New Computer Modern, and DejaVu Sans Mono, the fonts of the built-in Typst compiler | SIL Open Font License 1.1, GUST Font License 1.0, and the Bitstream Vera and Arev font licenses |
| `git2`, the Rust bindings | MIT OR Apache-2.0 |
| libgit2, the C library | GPL-2.0-only WITH a linking exception |
| Tectonic | MIT, with parts under other licenses |

Apart from the build files of the Android project and the license texts in `scripts/licenses/`, nothing third-party is redistributed in the Typeward repository. Every other dependency resolves from its registry at build time.

Three entries need more explanation than a row holds.

libgit2 provides git support in Typeward and is GPL-2.0-only, which on its own would force its terms onto anything it is linked into. It ships a linking exception. That exception gives unlimited permission to link the compiled library into combinations with other programs, and to distribute those combinations without restriction. It is what makes shipping libgit2 inside Typeward lawful. libgit2 is used unmodified, and [the libgit2 repository](https://github.com/libgit2/libgit2) is the corresponding source. See [Git in Typeward](/projects/git/).

`tao` is the second. Unlike the rest of the Tauri stack it offers no MIT option, so Apache-2.0 governs it. Apache-2.0 conflicts with nothing in MIT, but it carries obligations MIT does not. You preserve the license and any `NOTICE` file with redistributions and state significant changes. You also accept its patent grant along with the termination clause attached to it.

PDF.js, `harper-core`, and the Typst compiler crates are Apache-2.0 on the same footing, and DOMPurify is taken under its Apache-2.0 option.

`spellbook` is the third. MPL-2.0 covers its own files and asks that their source stay available, which [the spellbook repository](https://github.com/helix-editor/spellbook) provides, because Typeward uses the crate unmodified. It does not extend to the rest of the app.

Typeward ships no spelling dictionaries. Each one you download for the [spelling and grammar](/editor/grammar-checking/) check carries a license of its own, which Typeward shows before the download and stores next to the files.

## What the notices file leaves out

Three kinds of software sit outside the main dependency table.

- Tectonic is fetched per host during setup rather than committed to the repository, and the desktop installers copy the binary in as a sidecar. It ships in the Windows x64, Linux x86_64, and both macOS builds, and not in the ARM64 Windows or ARM64 Linux builds. It is under the MIT License, with parts under other licenses, among them the GNU GPL. `THIRD-PARTY-NOTICES.md` names them.
- The platform webview that Typeward renders through is an operating system component: WebView2 on Windows (proprietary, from Microsoft), WKWebView on macOS, and WebKitGTK on Linux (LGPL). They are loaded at runtime, and the dynamic-linking allowance in the LGPL covers WebKitGTK on that basis. Only the AppImage brings a copy of WebKitGTK and the libraries it needs, as unmodified files from Ubuntu. No other package contains one of these components.
- Tools you install yourself, such as `latexmk`, `pdflatex`, `typst`, `texlab`, and `tinymist`, are separate programs that Typeward invokes. They are under their own licenses and are not part of Typeward.

The Android app for tablets contains no Tectonic. It carries pdfTeX, BibTeX, Biber, `makeindex`, and a set of TeX files instead. Each part keeps its own license, and `THIRD-PARTY-NOTICES.md` names the license and the place of the source.

`THIRD-PARTY-NOTICES.md` is a curated summary rather than an exhaustive per-dependency manifest, and it says so. The license texts travel with the app. From version 0.2.0 on, every installer puts these files into a `licenses` folder among the files of the app:

- `LICENSE`, the license of Typeward
- `THIRD-PARTY-NOTICES.md`, the summary
- `THIRD-PARTY-LICENSES.txt`, the license texts of the libraries. The end of the notices file names the two groups that it leaves out.

In a checkout, `cargo tree` and `npm ls` list every transitive dependency.

## Contributions

Issues and pull requests are welcome in [the Typeward repository](https://github.com/sokolmarek/typeward).

`CLAUDE.md` in the repository root is the guide to the codebase. Before adding a format or an integration, read "Seams" in `src/CLAUDE.md`. Before touching compilation, IPC, the outbound HTTP allowlist, or anything that handles a path coming from a project, read `src-tauri/CLAUDE.md`. The folders below both have notes of their own.

Six checks must pass before a change lands, and CI runs all of them:

- TypeScript typecheck
- Frontend lint
- Frontend test suite
- `cargo fmt` in check mode
- `cargo clippy` with warnings denied
- Rust test suite

The exact commands are in the repository README and under [Build from source](/getting-started/build-from-source/).

Three house conventions apply to every change:

- Code, files, and commit messages carry no emoji and no em dashes.
- Comments explain why rather than what.
- The project uses npm, not pnpm or yarn.

When you file a bug, include the build version from **Settings → About**, along with your operating system and how you installed Typeward.

## See also

- [Privacy and network behavior](/reference/privacy-and-network/)
- [Data locations, credentials, and uninstall](/reference/data-locations/)
- [Build from source](/getting-started/build-from-source/)
- [How updates work](/reference/updates/)
