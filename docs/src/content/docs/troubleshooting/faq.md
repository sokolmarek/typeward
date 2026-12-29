---
title: FAQ
description: Short answers on cost, accounts, telemetry, offline use, file locations, Typst, git, updates, and bug reports, each pointing to the page with the detail.
---

This page gives short answers to the questions that come up most often about Typeward, and each answer links to the page that holds the detail. For a failing compile or an error string you can quote, see [Troubleshooting](/troubleshooting/troubleshooting/).

## Is Typeward free?

Yes. Typeward is source available, licensed under the MIT License with the Commons Clause, and the code lives in the [Typeward source repository](https://github.com/sokolmarek/typeward). You may use, modify, fork, and redistribute it at no cost, and the one thing the clause withholds is selling Typeward itself. There is no paid tier, no editions, and no feature gates: every feature ships in every build for every user. See [License and third-party components](/reference/license/).

## Do I need to install LaTeX?

Usually not. The macOS, Windows x64, and Linux x86_64 builds bundle the **Tectonic** engine, so a new project compiles with nothing else installed. The ARM64 Windows and ARM64 Linux builds ship without it, because upstream Tectonic has no build for every ARM target. On those, install a TeX distribution or a `tectonic` command of your own. See [Install on Windows](/getting-started/install-windows/) and [Install on Linux](/getting-started/install-linux/).

If you already have TeX Live, MacTeX, or MiKTeX, Typeward can use it instead, which adds the full CTAN ecosystem. See [Choosing a compile engine](/getting-started/compile-engines/).

## Do I need an account?

No. Typeward has no sign-up, no sign-in screen, and no server behind it. Optional connections to Zotero Web, Mendeley, or a WebDAV server use credentials you supply, which Typeward stores in your operating system keyring. A git remote uses your own git credential helper. See [Data locations](/reference/data-locations/).

## Does Typeward send telemetry?

No. Typeward has no analytics, no usage tracking, no crash reporting, and no error submission, and it records nothing about how you use it. It checks GitHub for an update after launch, which you can turn off. Every other connection serves something you asked for: a service you set up, a DOI lookup, or the download of a package or a dictionary. See the [Privacy policy](/privacy/) and [Privacy and network behavior](/reference/privacy-and-network/).

## Is my document content used to train AI models?

No. Typeward trains nothing and uploads nothing on its own, and the AI assistant stays off until you turn it on. The provider that **Settings** offers is Ollama, a program on your own machine. It receives your chat messages, and for an editor action the selection with some text around it. See [AI assistant](/ai/overview/).

## Does Typeward work offline?

Yes, for everything local: editing, compiling with a TeX distribution or the built-in Typst compiler, PDF and Markdown preview, templates, [spelling and grammar](/editor/grammar-checking/), autosave, and [version history](/projects/version-history/). These parts of Typeward need a connection at times.

| Feature | Needs a connection | Works offline |
| --- | --- | --- |
| Compiling with **Tectonic** | The first compile that needs a TeX package it has not cached | Every compile once those packages are cached |
| Typst packages | The first compile that imports an `@preview` package | Every compile after that |
| LaTeX packages on an Android tablet | Downloading the full set, once | Every compile after that, and before it every document that needs only the built-in packages |
| References | Zotero Web, Mendeley, and DOI or arXiv lookups | Zotero on the same machine, and the bibliography inside the project |
| Cloud sync and git remotes | Reaching the server, which sync retries on its own | Editing in the local project folder |
| Spelling in a language other than English | Downloading its dictionary, once | Every check after that |

See [Choosing a compile engine](/getting-started/compile-engines/), [How references work](/references/how-references-work/), and [Cloud sync with WebDAV](/projects/cloud-sync/).

## Where are my files?

In plain folders you can open with any other tool, under `Documents/Typeward` by default. Typeward never puts your documents in a database or a proprietary container. See [Data locations](/reference/data-locations/).

## Can I write Typst?

Yes. A project is either LaTeX or Typst, and a Typst project gets the same editor: **Outline**, version history, references, and exports. Typeward contains a Typst compiler, so compiling needs nothing else. Completion comes from `tinymist`, which you install yourself. See [Typst projects](/getting-started/typst/).

## Can I use my Zotero or Mendeley library?

Yes. Zotero on the same machine connects over its local server with no key, and Zotero Web needs an API key you generate in your own Zotero account. Mendeley needs an app you register yourself and exists mainly for migrating away from its discontinued desktop app. Single works go in by DOI or arXiv ID with no account at all, and every source you connect aggregates into one bibliography file inside the project. See [How references work](/references/how-references-work/) and [Connecting reference managers](/references/connecting-reference-managers/).

## Can I keep using git?

Yes, and git is built in. The **SCM** tab in the sidebar commits, compares and restores files, switches branches, and pulls and pushes over HTTPS. Typeward can also clone a repository when you create a project.

Commits use the identity in your own gitconfig, remote access uses your own git credential helper, and any other git client works on the same repository. Typeward pulls fast-forward only and has no merge-conflict interface. See [Git in Typeward](/projects/git/).

## Can I use Typeward with my existing Overleaf projects?

Yes. Import a zip export, or clone over Overleaf's git bridge, which is a feature of Overleaf's paid plans. See [Importing from Overleaf](/getting-started/import-from-overleaf/).

## Can I sync projects with OneDrive or Google Drive?

Yes. Projects are ordinary folders, so you can point any desktop sync client at your projects root. Typeward also syncs directly to a WebDAV server you control, such as Nextcloud or ownCloud. See [Cloud sync with WebDAV](/projects/cloud-sync/).

## Can two people edit the same project at once?

No. Typeward is a single-user desktop editor with no live collaboration. Two people can share a project through a git repository or a synced folder, one writer at a time. Review comments travel only when a desktop sync client carries the whole project folder. See [Review comments and TODOs](/editor/review-comments/).

## Does Typeward run on iPad or Android tablets?

Not as a download. The releases hold desktop builds for Windows, macOS, and Linux only. The source code contains an Android app for tablets, which you can [build yourself](/getting-started/build-from-source/#build-for-an-android-tablet). There is no iPad build and no phone build.

## How do I update Typeward?

Typeward can do it for you. A release build looks for a newer version about ten seconds after launch and raises the **Update available** dialog if it finds one. Nothing downloads until you select **Install and relaunch**. **Check now** under **Settings → About** runs the same check on demand.

To update by hand instead, download the newer installer from the [Typeward releases page](https://github.com/sokolmarek/typeward/releases) and install it the way you installed the current version. See [How updates work](/reference/updates/), and [What is new](/reference/whats-new/) for the changes in each version.

## Why does Windows or macOS warn me when I install Typeward?

Because the installers carry no code signing certificate, and SmartScreen and Gatekeeper warn about any installer without one. Each release says so in its own notes. Operating-system code signing is separate from the updater signature, which every release does carry. Every release attaches a `SHA256SUMS` file so you can check what you downloaded, and every asset carries a GitHub build provenance attestation. See [Install on Windows](/getting-started/install-windows/), [Install on macOS](/getting-started/install-macos/), or [Install on Linux](/getting-started/install-linux/).

## Where do I report a bug?

Open an issue in the [Typeward issue tracker](https://github.com/sokolmarek/typeward/issues), or use **Report a vulnerability** on the repository's Security tab for a security problem. Typeward has no in-app bug report or feedback form and sends nothing on its own, so bring the details with you. Include what you did, what happened, your operating system, the version shown under **Settings → About**, and for a compile problem the raw log from the **All logs** tab. See [Troubleshooting](/troubleshooting/troubleshooting/).
