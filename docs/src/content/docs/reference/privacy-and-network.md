---
title: Privacy and network behavior
description: "No telemetry, no crash reporting, no account, and no Typeward server: this page lists every host the app can reach and what starts each request."
---

This page lists every network request Typeward can make, what starts it, and what it sends. For the short version, see the [Privacy policy](/privacy/).

On a computer, a fresh install makes one request of its own accord. That is the [update check](#update-checks), which runs about ten seconds after launch while **Check automatically** is on. With that toggle off, Typeward makes no request of its own. The Android app never looks for updates, so it makes none either.

Every other request follows from something you do, such as a compile that needs a new package, or from a service you connected. Typeward has no account system, no backend, and no server of its own to talk to. Your files never go to Typeward, because there is no Typeward server to receive them.

Typeward has none of the following. The component of the system that draws the interface has rules of its own, described under [Web components of the system](#web-components-of-the-system).

| What is absent | What that means |
| --- | --- |
| Telemetry and analytics | There is no usage tracking, no event pipeline, no install identifier, and no third-party SDK for any of it. |
| Crash reporting | The crash-submission path, the panic log, and their **Settings** section were removed on 2026-08-13. When something fails, Typeward writes a line to the developer console and shows a toast. It writes no log to disk and transmits nothing. |
| An account | There is nothing to sign in to. See [License and third-party components](/reference/license/). |
| An install or device identifier | No request identifies your copy of Typeward. The update check is the only request Typeward starts on its own, and it carries no identifier. See [Update checks](#update-checks). A random identifier signs your [review comments](/editor/review-comments/). It stays in your settings and in the project folder, and no sync, push, or export takes it along. |
| A feedback endpoint | There is no in-app feedback form and no bug-report submitter. You file an issue yourself at [the Typeward repository](https://github.com/sokolmarek/typeward). |

## Outbound requests

The services in this table are off, or unconfigured, until you set them up. The lookups, the package downloads, and the dictionary downloads need no setup, and they run only when you use them. Your files reach a third party only through a service you connected yourself with your own credentials: your WebDAV server, your git remote, or your AI provider.

| Feature | Host | When it happens | What is sent |
| --- | --- | --- | --- |
| Zotero, local | `127.0.0.1:23119` on your own machine | Off until you enable **Zotero (local)**, apart from the reachability probe. Opening **Settings → Integrations → References**, or selecting **Re-check** there, sends a request to that port whether or not the integration is enabled. Once enabled, also whenever you browse the **Refs** tab or refresh the reference library. | Requests to the Zotero desktop app for your libraries, collections, and their BibTeX. Loopback only, and no credential is ever attached to a loopback host. |
| Zotero Web API | `api.zotero.org` | Off until you paste a read-only API key and your numeric user id. Then on browsing and library refreshes. | Your Zotero API key and the library or collection being read |
| Mendeley | `api.mendeley.com`, including its OAuth endpoints | Off until you enter the details of your Mendeley app and sign in. Then on browsing and library refreshes. | Your OAuth token and the folder and document ids being read. After sign-in, Typeward also reads the id, the name, and the email address of your Mendeley profile. The client secret goes only to the token endpoint, at sign-in and when Typeward renews the token. |
| DOI lookup | `doi.org`, then whichever registration agency it redirects to (`api.crossref.org`, `data.crossref.org`, `data.crosscite.org`, `data.datacite.org`) | Only when you add a citation by DOI or arXiv ID | The identifier you typed. These hosts are metadata-only: no credential may bind to them, and raw authorization headers are rejected. |
| arXiv lookup | `export.arxiv.org` | Only when you add an arXiv id for which `doi.org` has no answer | The arXiv id |
| AI assistant, cloud provider | `api.anthropic.com`, `api.openai.com`, <code>generativelanguage.<wbr/>googleapis.com</code> | Off by default. The assistant must be on, that provider active, and your own key stored. Fires when you send a message, invoke an editor action, or open the chat pane (the model list). | The prompt described in [What an AI request contains](#what-an-ai-request-contains), plus your API key, which is attached inside Rust and pinned to that provider's host |
| AI assistant, local Ollama | Loopback port `11434`, or the loopback port you set | Off by default. The same triggers as a cloud provider, and also when you open **Settings → Integrations → AI providers** with the assistant on. | The same prompt content, over loopback, to the daemon on your machine. No key, no account. |
| Cloud sync | The WebDAV server you connected, and only that one | Off until you add a server under **Settings → Integrations → Cloud storage**. Then, while a cloud-backed project is open, a pull runs when it opens and every 60 seconds after. A push follows about 1.5 seconds after a save or a change in the **Files** tab. A change by another program follows within seconds, and files that have never synced upload when the project opens. **Sync now** runs both at once. | Project file contents in both directions, plus HTTP Basic credentials for that server. Never the project's `.typeward` folder, and never your settings. |
| Git | The HTTPS remote you configured (`github.com`, `git.overleaf.com`, GitLab, a self-hosted host) | Only when you clone, fetch, pull, or push | Repository contents, and whatever credential your own git credential helper hands over for that host. Typeward stores no git credentials. |
| Tectonic package fetches | `relay.fullyjustified.net`, the package bundle of the Tectonic project, and the server it redirects to | Only when you compile with the Tectonic engine and it needs a package it has not cached | A package request from the Tectonic subprocess. Nothing about your files. |
| Typst package downloads | `packages.typst.org` | Only when the built-in Typst compiler meets an `@preview` package that is not on your machine yet, and never with **Compile offline** on | The name and version of the package. Nothing about your files. |
| LaTeX packages, on an Android tablet | `github.com`, which redirects to one of its [two download hosts](#host-allowlist) | Only when you select **Download** or **Continue** on the **All LaTeX packages** row in **Settings → Compile & preview**, and never with **Compile offline** on | A request for one archive of about 108 MB. Nothing about your files. |
| Spelling dictionaries | `raw.githubusercontent.com` | Only when you choose to download a dictionary, in **Settings** or in the status bar | A request for the two files of that dictionary, from the LibreOffice collection. Nothing about your files. |
| Update check, on a computer | `github.com` | About ten seconds after launch while **Check automatically** is on, and whenever you select **Check now**. | Nothing beyond the request itself. No account, no install identifier, no version report. |

For the setup and behavior of each feature, see [How references work](/references/how-references-work/), [Connecting Zotero, Mendeley, and DOI lookup](/references/connecting-reference-managers/), [Cloud sync with WebDAV](/projects/cloud-sync/), and [Git in Typeward](/projects/git/).

An Overleaf zip import makes no network requests at all. Cloning the Overleaf git bridge is an ordinary git clone of `https://git.overleaf.com/<projectId>`, so the Git row covers it. See [Importing from Overleaf](/getting-started/import-from-overleaf/).

Typeward can also hand an address to your default browser, which is a handoff to another application rather than a request Typeward makes. The addresses behind Typeward's own buttons are fixed, and nothing from your files goes into them:

- This documentation on `typeward.com`, and the page for a new issue and the releases page of the Typeward repository on `github.com`
- The Mendeley authorization page, which carries the id of your own Mendeley app, and the key page of `zotero.org`
- The download pages of the tools: `tug.org`, `typst.app/download`, and `tectonic-typesetting.github.io`
- The API key pages at `console.anthropic.com`, `platform.openai.com`, and `aistudio.google.com`

A link inside a document can point anywhere, so Typeward shows its full address in a system dialog and opens it only after you agree.

## Update checks

The update check is the only request Typeward starts without you asking, and only on a computer. The Android app never looks for updates.

The check is a plain HTTPS `GET` of `latest.json`, a manifest attached to the newest release in the `sokolmarek/typeward` repository on GitHub. It carries no identifier of any kind: no account, no install id, and no report of the version you are on. GitHub sees a download of a public file, as it would for anyone fetching that address. It counts the downloads and shows the total to everyone.

The check runs about ten seconds after launch while **Check automatically** is on, which is the default. It also runs whenever you select **Check now** under **Settings → About → Check for updates**. Turning **Check automatically** off stops the launch check, and the toggle is stored locally with the rest of your preferences.

Finding a newer release downloads nothing. Typeward raises the **Update available** dialog and waits, and the download starts only when you select **Install and relaunch**. New versions are also available by hand from [the Typeward releases page](https://github.com/sokolmarek/typeward/releases). See [How updates work](/reference/updates/).

## What an AI request contains

The assistant is off until you turn it on. While it is off, no AI surface renders, no provider activates, and no AI code path runs. The card in **Settings** states it plainly. **Turn it off to hide every AI surface: no provider runs, nothing leaves the machine.**

With the assistant on and a provider active, Typeward enumerates and caps everything that leaves the machine. Pressing **Stop** drops the in-flight request in Rust rather than letting it finish quietly in the background.

:::note[The cloud provider rows are not in Settings]
**Settings** surfaces only the **Ollama (local)** provider row. A key stored by an earlier build keeps working.
:::

### Chat messages

A chat message sends the current conversation: your turns, the assistant's turns, and any images still live in memory. No text from your files, no file path, and no project name is attached to a plain chat message.

### Editor actions

The editor actions are **Rewrite**, **Fix grammar & style**, **Make concise**, **Expand**, **Continue writing**, **Explain this**, and **Ask about selection**. Each one sends a capped slice of the active file.

| What is sent | Cap |
| --- | --- |
| The selected text | 16,000 characters, over which the action is refused |
| Up to 40 lines of surrounding text on each side | 3 KB per side |
| The preamble of the file | 4 KB |
| Compile diagnostics that overlap the selection, plus a log excerpt, sent by **Explain this** only | 4 KB together |

Every editor action also carries a language label. Nothing else about the project is included: not paths, not file names, not sibling files.

### Images

You can attach at most 4 images per message, 5 MB each and 15 MB per request. Typeward downscales an image when its long edge exceeds 1568 px.

### Model lists

Typeward fetches the model list live from the provider when the chat pane opens with a provider active. It also asks Ollama for its models while **AI providers** is open in **Settings**, and whether the selected model accepts images. These requests carry nothing about your files.

### Stored conversations

Typeward saves conversations per project as JSONL under `<project>/.typeward/ai/conversations/` and keeps the newest 30. Image bytes never reach that file, so a reloaded conversation shows a placeholder instead of the picture. Typeward keeps them out of git commits, cloud sync, and project exports, so saved conversations never travel on their own. Full detail is on [AI assistant](/ai/overview/).

## Downloads by external tools

The tools that Typeward starts are programs of their own, with network behavior that Typeward does not control.

- MiKTeX can install packages on the fly during a compile, depending on how you configured it.
- An installed `typst` command-line tool downloads `@preview` packages the first time a file imports them.
- The `tinymist` language server downloads `@preview` packages and the list of them from `packages.typst.org`.
- `pandoc` fetches a picture that a document names by its web address when it writes a Word file.
- Tectonic downloads from its package bundle on demand and caches the result.

To change what one of these tools fetches, configure the tool itself. Of the tools in this list, **Compile offline** stops Tectonic only.

## Web components of the system

Typeward draws its interface with a component of your operating system, which has a privacy policy of its own.

- **Microsoft Edge WebView2 on Windows** sends diagnostic data to Microsoft, and a crash report when it crashes. **Diagnostic data** in the privacy settings of Windows controls the optional part only. See [Data and privacy in WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy).
- **Android System WebView** can send a crash report to Google when you agreed to that on your tablet. Typeward turns off the usage statistics it can collect.

The Windows installer downloads WebView2 from Microsoft on a machine that lacks it.

## Compiles with no network access

A compile that uses a TeX distribution already on your machine (TeX Live, MacTeX, MiKTeX) runs local binaries and needs no connection, apart from whatever MiKTeX does on its own.

Tectonic and the built-in Typst compiler reach the network when a document needs a package that is not on your machine. **Compile offline** in **Settings → Compile & preview** stops both from doing so, and it is off by default. A compile that lacks a package then fails instead of fetching it. See [Choosing a compile engine](/getting-started/compile-engines/) for the engines.

## What never leaves your machine

None of the following has a network path, connected or not, configured or not.

- Editing, [visual editing](/editor/visual-editing/), and [autocomplete](/editor/autocomplete-and-snippets/).
- [Compiling LaTeX](/compiling/compiling-latex/) with a TeX distribution on your machine, and Typst compiles that need no new package.
- [PDF preview](/preview/pdf-preview/), SyncTeX jumps, and [Markdown preview](/preview/markdown-preview/).
- [Spelling and grammar](/editor/grammar-checking/), which run inside the app and are off until you turn them on. Only getting a dictionary needs a connection, and no text is sent for it.
- The `texlab` language server, a local process started from your `PATH` that speaks to Typeward over pipes.
- [Version history](/projects/version-history/), [autosave and crash recovery](/projects/autosave-recovery/), [project templates](/projects/templates/), and [themes](/editor/themes/).
- Your settings. `settings.json` is a local file, and nothing about it is uploaded or synchronized.

## Limits on outbound requests

### The interface window

The window Typeward renders its interface in cannot reach the internet. Its content security policy declares `connect-src 'self' ipc: http://ipc.localhost` and nothing else, so the interface has no external origin it is permitted to contact. Every outbound request comes from the Rust side of the app, or from a subprocess such as a compiler.

### Host allowlist

The requests Typeward itself makes go through one HTTP client in Rust with a fixed host allowlist. Typeward checks the initial URL and re-checks every redirect hop, up to ten hops. The list is exactly `api.zotero.org`, `doi.org`, `api.crossref.org`, `data.crossref.org`, `data.crosscite.org`, `data.datacite.org`, `export.arxiv.org`, `api.mendeley.com`, `generativelanguage.googleapis.com`, `api.openai.com`, and `api.anthropic.com`. Any other host is refused with `blocked outbound URL`.

Four kinds of download are outside that list, each with a source that is fixed in the app:

- **Dictionaries.** Their addresses name one revision of the collection. No redirect is followed, and Typeward compares every file with a checksum before it keeps it.
- **Typst packages.** They come from `packages.typst.org` over HTTPS. No redirect is followed, and a package over 64 MiB is refused.
- **LaTeX packages on a tablet.** They come from one release on GitHub over HTTPS. GitHub redirects the request, and Typeward follows only to `release-assets.githubusercontent.com` and `objects.githubusercontent.com`. It compares the archive with a checksum before it unpacks it.
- **Updates.** They come from this project's GitHub releases, and Typeward installs one only when its signature verifies. See [How updates work](/reference/updates/).

### Loopback traffic

Plain HTTP is permitted to loopback addresses only, and only for two pinned integrations.

- Zotero on port `23119`, under the paths `/better-bibtex*` and `/api/*`.
- Ollama on port `11434` or the loopback port you configured, under `/api/*`.

No other loopback port or path is reachable, and no credential is ever attached to a loopback host.

### Cloud sync screening

Cloud sync is the deliberate exception to the allowlist, because the server is yours and cannot be known in advance. It gets its own screening instead.

- HTTPS is required, even on your own LAN. A plain `http://` server URL is rejected.
- Typeward screens every address the host resolves to before it connects, then pins the connection to the vetted address.
- Loopback, link-local, and cloud-metadata addresses are always blocked.
- Private ranges stay blocked for an account until you select **Allow a private / LAN server (10.x, 172.16.x, 192.168.x). Loopback and cloud-metadata addresses stay blocked.**
- Redirects are followed only to the same host over HTTPS, five hops at most.
- Only hosts matching an account you enrolled and confirmed are accepted at all.

### Git remotes

Git remotes are HTTPS only. Typeward rejects `file://`, `ssh://`, and `user@host:path` remotes. Credentials come from your own git credential helper, are only ever offered to the host of the validated remote, and stop after three attempts.

### Headers and response caps

Requests identify themselves as `Typeward/<version>` and carry nothing else about you. Update checks and git requests come from other components, which send their own name instead. Typeward reads response bodies through a capped stream, 32 MiB for text and 256 MiB for a file from cloud sync. It sanitizes assistant replies before rendering and strips `<a>` and `<img>` tags, so model output can neither navigate anywhere nor load a remote image.

## Credentials

Secrets for the integrations Typeward can reach live in your operating system keyring: Windows Credential Manager, the macOS Keychain, or the Secret Service on Linux and BSD. On Android they are encrypted with a key from the Android Keystore. They never appear in `settings.json`.

The interface cannot read them. It can only write a credential, check that one exists, and delete it. Every read happens in Rust. Rust attaches the credential to the request and binds it to the expected host, so a stored key can never reach a different service.

Git is the exception in the other direction. Typeward stores no git credentials at all and defers entirely to your credential helper.

Removing a credential means disconnecting that integration in **Settings**, which deletes its keyring entry. The Mendeley client secret is the exception, because it stays for your next sign-in. [Data locations](/reference/data-locations/) lists every entry by name, along with everything Typeward writes to disk.

## See also

- [Privacy policy](/privacy/)
- [Data locations, credentials, and uninstall](/reference/data-locations/)
- [License and third-party components](/reference/license/)
- [How updates work](/reference/updates/)
- [AI assistant](/ai/overview/)
- [Cloud sync with WebDAV](/projects/cloud-sync/)
- [Git in Typeward](/projects/git/)
