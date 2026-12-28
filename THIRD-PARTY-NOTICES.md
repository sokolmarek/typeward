# Third-party notices

Typeward's own source is licensed under the MIT License with the Commons Clause
condition (see `LICENSE`), which withholds the right to Sell the software. It
bundles and links third-party components that keep their own licenses, so the
packaged application as a whole carries no single license: the MIT-plus-clause
grant covers Typeward's code, and each third-party component below is governed
by the license named against it. The clause constrains Typeward's own code
only. It places no condition on the third-party components, which remain
available to you under their own terms. Build-only tooling never reaches a shipped binary and therefore
places no condition on the distributed work.

The only third-party files in this repository are build files of the Android
project in `src-tauri/gen/android/`: the Gradle wrapper (`gradlew`,
`gradlew.bat`, `gradle/wrapper/gradle-wrapper.jar`, Apache-2.0) and the scripts
in `buildSrc/` from the Tauri project template (MIT OR Apache-2.0). The license
of the wrapper is in the file headers and inside the jar.

## Linked at build time

Rust crates and npm packages are resolved from their registries and are not
redistributed here in source form. The notable ones and their licenses:

| Component | License |
| --- | --- |
| Tauri, wry, and the Tauri plugins | MIT OR Apache-2.0 |
| `tao` (Tauri's windowing crate) | Apache-2.0 only |
| Solid.js, `@solidjs/router` | MIT |
| CodeMirror 6 packages, `@lezer/highlight` | MIT |
| `@replit/codemirror-vim`, `@replit/codemirror-emacs` | MIT |
| Kobalte, corvu | MIT |
| PDF.js (`pdfjs-dist`) | Apache-2.0 |
| KaTeX | MIT |
| markdown-it | MIT |
| `markdown-it-anchor` | Unlicense |
| DOMPurify | MPL-2.0 OR Apache-2.0 |
| `nanoid` | MIT |
| Inter, JetBrains Mono (`@fontsource-variable/*`) | SIL Open Font License 1.1 |
| lucide-solid | ISC |
| `@typeward/texlive-wasm` (the JS/wasm wrapper package) | MIT |
| `harper-core` (English spelling and grammar) | Apache-2.0 |
| `spellbook` (spelling with Hunspell dictionaries) | MPL-2.0 |
| `encoding_rs` | (Apache-2.0 OR MIT) AND BSD-3-Clause |
| `unicode-normalization` | MIT OR Apache-2.0 |
| `pulldown-cmark` | MIT |
| `typst`, `typst-syntax`, `typst-pdf`, `typst-layout`, `typst-ide`, `typst-kit` (built-in Typst compiler) | Apache-2.0 |
| Libertinus Serif, New Computer Modern (`typst-assets`) | SIL Open Font License 1.1, GUST Font License 1.0 |
| DejaVu Sans Mono (`typst-assets`) | Bitstream Vera and Arev font licenses |
| `git2` (Rust bindings) | MIT OR Apache-2.0 |
| `keyring-core`, `android-native-keyring-store` (Android only) | MIT OR Apache-2.0 |
| Mozilla's root certificates (`webpki-root-certs`, Android only) | CDLA-Permissive-2.0 |
| `mimalloc` (Rust bindings and the C library, Android only) | MIT |
| libgit2 (C library) | GPL-2.0-only WITH a linking exception |

libgit2 is the one dependency worth spelling out. It is GPLv2, which on its own
would force its terms onto anything it is linked into, but it ships a linking
exception giving unlimited permission to link the compiled library into
combinations with other programs and to distribute those combinations without
restriction. That exception is what makes shipping it inside an MIT-licensed
application lawful. libgit2 itself is still conveyed under GPLv2 with that
exception: it is used unmodified, and upstream at https://github.com/libgit2/libgit2
is the corresponding source.

`tao` is the second worth naming: unlike the rest of the Tauri stack it offers
no MIT option, so Apache-2.0 governs it. Apache-2.0 imposes nothing that
conflicts with MIT, but it does carry obligations MIT does not: preserve the
license and any NOTICE file with redistributions, state significant changes,
and accept its patent grant and the termination clause attached to it. PDF.js
and the `harper-core` and `typst*` crates are Apache-2.0 on the same footing. DOMPurify
is taken under its Apache-2.0 option.

`spellbook` is MPL-2.0, which covers its own files and asks that their source stay
available. It is used unmodified, and upstream at
https://github.com/helix-editor/spellbook is the corresponding source.

No spelling dictionary is distributed with Typeward. The app downloads one from
the LibreOffice collection when the user asks for it, names its license first, and
keeps the license and the source next to the files.

The desktop and Android builds embed the fonts the Typst compiler falls back to. They come
from the `typst-assets` crate, whose `NOTICE` file holds the copyright notices
and the full text of every font license named above, along with those of the
smaller data files (ICC profiles, HTML and Unicode tables) in that crate.

The fonts and the compiled frontend assets do end up inside the binary. The
SIL Open Font License 1.1 text and both font copyright notices travel with
the `@fontsource-variable/*` packages, and OFL condition 2 requires them to
accompany a full attribution bundle (see Completeness).

Typeward renders through the platform webview: WebView2 on Windows
(proprietary, Microsoft), WKWebView on macOS, and WebKitGTK on Linux (LGPL).
None is distributed with Typeward. They are operating-system components the
application loads at runtime, and the LGPL's dynamic-linking allowance covers
WebKitGTK on that basis.

Run `cargo tree` or `npm ls` for the exhaustive dependency set.

## Redistributed in release builds

These are not in this repository, since each is fetched per host during
setup, but they are copied into the packaged application, so their notices
travel with it.

- **Tectonic** (MIT), fetched by `npm run fetch:tectonic` into
  `src-tauri/binaries/` and shipped as a Tauri `externalBin` sidecar in
  desktop release builds. MIT requires its copyright notice and permission
  notice to accompany binary copies; that attribution is not yet captured
  here (see Completeness).
- **LaTeX engines and TeX files** (tablets only), fetched by
  `npm run fetch:texlive` into `mobile-assets/texlive-wasm/` and copied into
  Android and iOS packages by `vite.config.ts`. Desktop builds do not contain
  them. The packages carry:
  - pdfTeX, BibTeX (`bibtexu`) and makeindex, compiled to WebAssembly from the
    TeX Live sources. pdfTeX and `bibtexu` are under the GNU GPL, makeindex
    under its own permissive terms. The binaries are used unmodified as
    separate programs that read and write files.
  - Biber (Artistic License 2.0) with the Perl interpreter and modules it needs
    (Artistic License or GPL, and others named in the modules).
  - A small TeX tree with LaTeX and common packages, mostly under the LPPL,
    fonts under the GUST Font License, the SIL Open Font License and Knuth's
    own terms, and the `IEEEtran` class and bibliography style (LPPL 1.3) from
    CTAN.
  - Hyphenation patterns of about 70 languages (`hyph-utf8`, `dehyph`,
    `ruhyphen`, `ukrhyph`), built into the LaTeX format. Each pattern file keeps
    its own terms. Those for Czech and Slovak are under the GNU GPL, version 2 or
    later. All others are under the MIT License, the LPPL, the BSD license or
    similar permissive terms. Irish and the languages of India are offered under
    the MIT License or the GNU GPL (those of India also under the LGPL), and are
    used here under the MIT License. Other patterns under a copyleft license, and
    those that state no license, are left out: the format has empty patterns for
    these languages.
  - The `babel` files of its languages and packages for national typography and
    bibliographies: `abntex2`, `babelbib`, `biblatex-abnt`, `biblatex-gost`,
    `biblatex-iso690`, `francais-bst`, `gost`, `greek-fontenc` (also BSD),
    `greek-inputenc`, `hyphenat`, `lettrine`, `mwcls`, `numprint`, `polski`,
    `scalefnt` from `carlisle` and the encodings of `cyrillic`, all under the
    LPPL; `dinat` (public domain); `vntex` (LPPL and terms of its own); `din1505`
    and `germbib`, which may be copied unchanged, or changed under another name.
  - Fonts: CM Unicode (SIL Open Font License) for Cyrillic and Vietnamese, and
    the CB fonts (LPPL) for Greek, at one size.
  - The packages `elsarticle`, `revtex` and `soul` (LPPL), `llncs` (CC BY 4.0,
    Springer), `fontawesome5` (LPPL, its fonts under the SIL Open Font License),
    `ulem` (free to use, copy and change while its copyright notice stays), and
    `doublestroke` (free to use and distribute; changed fonts may not take the
    names of the Computer Modern fonts).
  - Typeward's own additions to that tree, which are not part of TeX Live:
    copies of the Latin Modern font metrics under the names of the EC fonts,
    metrics for CM Unicode made from its AFM files, font definition files for
    Cyrillic and Vietnamese, font definition files for Greek that take the place
    of those of `cbfonts-fd` under the same names, one font map for all of it,
    and a subset of the ICU collation data (Unicode License).

  The languages, fonts and packages come unmodified from the archives of TeX Live
  2023 at
  https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2023/tlnet-final/archive/.
  `scripts/texlive-archives.json` names each one with its digest. Next to them,
  the archives ending in `.source` and `.doc` hold sources and documentation. The
  scripts that make the additions are in `scripts/`.

  The rest of the package set is not in the app. The user can download it in
  Settings, from the same release, under the same conditions. TeX Live has no
  single license: every part keeps its own, and its copying conditions ship with
  the app as `LICENSE.TL`. The other files come from release `v0.2.3-alpha` of
  https://github.com/sokolmarek/texlive-wasm, which holds the build scripts and
  names the exact sources; the corresponding sources of the programs are at
  https://github.com/TeX-Live/texlive-source and https://github.com/plk/biber,
  those of the packages at https://ctan.org. The `@typeward/texlive-wasm`
  wrapper itself is MIT.

## Tools invoked, not bundled

Typeward shells out to TeX and Typst tools the user installs themselves
(`latexmk`, `pdflatex`, `typst`, `texlab`, `tinymist`, `synctex`). Those are
separate programs under their own licenses and are not part of this work.

## Completeness

This file is a curated summary, not an exhaustive manifest. A complete
per-dependency attribution bundle, meaning every transitive crate and package
with its own copyright holders and full license text, has not been generated;
`cargo-about` on the Rust side and `license-checker` on the npm side are the
tools that would produce it. Until then, license texts for the MIT, ISC, OFL,
Apache-2.0 and (MPL-2.0 OR Apache-2.0) components ship inside their upstream
packages rather than being collected here; the only license text kept in this
repository is Typeward's own `LICENSE`.
