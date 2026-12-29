---
title: Privacy policy
description: Typeward collects no data. What stays on your device, which connections you can start, what each one sends, and how to delete everything.
---

This policy explains what the Typeward app does with your data. It covers the desktop app for Windows, macOS, and Linux and the Android app for tablets. It was last changed on 29 December 2026.

## Summary

- The developer of Typeward receives no data from the app. Typeward has no server that could receive any.
- Typeward has no account, no advertising, no analytics, and no crash reporting.
- Parts of your system, such as the component that draws the interface, can report to their own makers. See [Programs and system components](#programs-and-system-components).
- Your documents stay on your device. They leave it only through a service that you connect, or a file that you share.
- Typeward sells no data, and shares none.

## Data on your device

Typeward stores the following on your device, because it needs it to work:

- Your projects, with their version history, review comments, and conversations with the AI assistant.
- Your settings, snippets, dictionaries, templates, and themes.
- Your profile, which can hold a name, an email address, an affiliation, and a picture. On a computer, the name starts as the name of your user account.
- The address, the username, and the key or password of each service that you connect.

Your name and a random identifier sign your review comments, so people you give a whole project folder to can see both. A PDF that you export with your comments shows the name. The random identifier is made on your device, and Typeward sends it nowhere. [Data locations, credentials, and uninstall](/reference/data-locations/) lists every folder on a computer.

On Android, Typeward keeps all of this in the private storage of the app. The Files app of Android shows your projects, and another app gets a file only when you pick or share it. Nothing goes into the cloud backup of Android. When you set up a new tablet directly from the old one, your projects can move along, without passwords and keys.

Typeward does not use your location, your contacts, your camera, or your microphone. On Android it asks for one permission only: access to devices on your own network, when you add a server there.

## Connections to other services

A server that you connect to always sees your internet address. Most requests also name the version of Typeward. Apart from your sign-in to a service, no request carries an identifier of you or your device. The privacy policy of each service applies to what it receives.

| Connection | When it happens | What is sent | Whose policy applies |
| --- | --- | --- | --- |
| Update check and update, on a computer | About ten seconds after launch while **Check automatically** is on, on **Check now**, and on **Install and relaunch** | A request for a public file | [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) |
| Cloud sync over WebDAV | When you add a server or create a project on it, and while a synced project is open | The files of that project, your username, and your app password | The operator of your server |
| Git, on a computer | When you clone, fetch, pull, or push | The files and the history of the repository, with the names and email addresses in its commits, and the sign-in from your own git setup | The host of your repository |
| Zotero Web API | After you add a key, when Typeward reads your references | Your key, your user id, and the library or collection to read | [Zotero](https://www.zotero.org/support/privacy) |
| Mendeley | After you sign in, when Typeward reads your references | Your sign-in, and the folders and documents to read. Mendeley answers with your name and email address, and Typeward keeps the name and the id of your profile in your settings | [Elsevier](https://www.elsevier.com/legal/privacy-policy) |
| DOI and arXiv lookup | When you look up a work by its identifier | That identifier | The DOI Foundation, [Crossref](https://www.crossref.org/operations-and-sustainability/privacy/), [DataCite](https://datacite.org/privacy-policy/), and [arXiv](https://info.arxiv.org/help/policies/privacy_policy.html) |
| Spelling dictionaries | When you download one | A request for the files of that language | [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) |
| Typst packages | When a document needs a package that is not on your device | The name and version of the package | [Typst](https://typst.app/privacy/) |
| LaTeX packages for Tectonic, on a computer | When a document needs a package that is not on your device | A request for the parts that hold the package | The Tectonic project |
| LaTeX packages, on Android | When you select **Download** or **Continue** | A request for one archive | [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) |

Typeward encrypts each of these connections with HTTPS. [Privacy and network behavior](/reference/privacy-and-network/) names every host and every limit.

GitHub counts how often each release file is downloaded, including the file that the update check reads, and shows the total to everyone. The total does not say who downloaded a file.

A link in a document opens in your browser only after Typeward has shown you its address and you agree.

### Services on your own computer

The desktop app can read references from the Zotero app and send questions to Ollama. Both run on your computer, so these requests do not leave it. The AI assistant is off until you turn it on, and the Android app has none.

Two cases send your text further. Ollama passes it on when you choose one of its cloud models, which have `cloud` in their name. A provider that you set up in an early build (Claude, ChatGPT, or Gemini) keeps answering under your own key, and its own policy applies.

## Programs and system components

Some programs that Typeward works with make connections of their own, under their own policies:

- **Programs that you installed**, such as a TeX distribution, the `typst` tool, a language server, `pandoc`, or git. Some of them download packages, or a picture that a document names by its web address.
- **Microsoft Edge WebView2**, the part of Windows that draws the interface. It sends diagnostic data to Microsoft, and a crash report when it crashes. **Diagnostic data** in the settings of Windows controls the optional part. See [Data and privacy in WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy).
- **Android System WebView**, the part of Android that draws the interface. Typeward turns off the usage statistics it can collect. It can still send a crash report to Google if you agreed to that on your tablet. See the [Google Privacy Policy](https://policies.google.com/privacy).

The developer of Typeward does not receive this data.

If you install Typeward from an app store, the store handles the download and the updates under its own policy. It can show the developer totals, such as the number of installations, and crash reports from people who agreed to share them. These reports carry no name.

## Passwords and keys

Typeward keeps passwords and keys in the credential store of your system, and never in its settings file. That is Windows Credential Manager, the macOS Keychain, or the Secret Service on Linux. On Android they are encrypted with a key from the Android Keystore.

Each password or key goes only to the service it belongs to. Typeward stores no git passwords, because git uses the credential helper that you set up yourself.

## Your choices

- **Check automatically** in **Settings → About** turns the update check after launch off.
- **Compile offline** in **Settings → Compile & preview** stops every download of LaTeX and Typst packages by Typeward and Tectonic.
- **Disconnect** in **Settings → Integrations** ends the connection to a service and deletes its password or key. Only the secret of your own Mendeley app stays, for your next sign-in.

Every other connection in the table starts only when you use the feature it belongs to.

## Deletion of your data

The developer holds no data about you, so there is nothing to request, correct, or delete there. To delete what is on your device:

1. In **Settings → Integrations**, select **Disconnect** for each service. On a computer, [Credential removal](/reference/data-locations/#credential-removal) says how to delete the rest.
2. Delete the projects that you no longer want.
3. On a computer, uninstall Typeward and delete its folders. See [Complete uninstall](/reference/data-locations/#complete-uninstall).
4. On Android, uninstall Typeward, and do not keep its data when Android asks.

The files that you synced or pushed to a service stay there until you delete them there.

## The website

The website typeward.com has no analytics and sets no cookies. Your browser remembers the theme that you choose there, and that stays on your device. GitHub hosts the website and sees the internet address of its visitors, under [its own policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Children

Typeward is not directed at children. It collects no data from anyone, and so none from children.

## Changes to this policy

A change appears on this page with a new date. When a new version of Typeward changes what happens with your data, [What is new](/reference/whats-new/) says so as well.

## Contact

Ask questions about this policy in the [Typeward issue tracker](https://github.com/sokolmarek/typeward/issues). Everybody can read it, so write nothing private there. For something private, use the [private report form](https://github.com/sokolmarek/typeward/security/advisories/new), which only the developer can read. If you installed Typeward from an app store, its page there shows a contact address for private questions.

## See also

- [Privacy and network behavior](/reference/privacy-and-network/)
- [Data locations, credentials, and uninstall](/reference/data-locations/)
- [What is new](/reference/whats-new/)
