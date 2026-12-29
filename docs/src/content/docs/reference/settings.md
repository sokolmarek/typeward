---
title: Settings reference
description: Every section of Typeward's Settings, with exact labels, defaults, and where each value is stored on your machine.
---

This page lists every section of Typeward's **Settings**, in the app's own order, with each control's exact label and default. Open **Settings** with `Ctrl+,` (`Cmd+,` on macOS), the gear in the top bar, or **Open settings** in the command palette. It opens on the section you used last, and on **Appearance** the first time.

**Search settings** finds every setting by its name and by other words for it. Typing `vim` finds **Keybindings**, and typing `dark mode` finds **Theme**. Commands are found by their names as well, under **Shortcuts**, and open at their row in **Keyboard**. Select a result, or press `Enter` for the first one, and **Settings** opens its section, scrolls to the row, and highlights it for a moment. The command palette finds the same settings from every screen.

A few rows depend on the device. On an Android tablet, **Settings** adds **Layout**, **LaTeX engine**, and **All LaTeX packages**. It leaves out **Custom themes**, **Default engine**, **Typst compiler**, **Projects folder**, **Zotero (local)**, **AI providers**, and the two update rows.

`Escape` clears the search first. Otherwise it closes **Settings** and returns to the editor or the projects library, wherever you came from.

## General

### Appearance

**Appearance** holds five cards: **Language**, **Theme**, **Accent**, **Custom themes**, and **Density & motion**. See [Themes](/editor/themes/).

#### Language

| Setting | Default | What it does |
| --- | --- | --- |
| **Language** | **Language of the system** | **Language of the system**, **English**, or **Čeština (draft)**. It sets the language of the menus and messages. A system language that Typeward does not have gives English. |

A translation marked as a draft has not been read by a native speaker, and some of its texts can still be in English. The output of LaTeX and Typst stays in English in every language, so an error message can be looked up on the web.

This page and the rest of the documentation name every control by its English label. The language of a document is a different setting: see [Choose the languages of a project](/editor/grammar-checking/#choose-the-languages-of-a-project).

#### Theme

The card subtitle reads "System matches your device: Daylight when it is light, Lamplight when it is dark."

| Setting | Default | What it does |
| --- | --- | --- |
| **Theme** | **Daylight** | Two groups of tiles. **Basic** holds **System**, **Light**, and **Dark**; **Styled** holds **Daylight**, **Lamplight**, **Aurora**, and **Paper**. **System** follows the operating system appearance live, resolving to **Daylight** while the OS is light and **Lamplight** while it is dark. Arrow keys, `Home`, and `End` move between tiles. |

While a custom theme is active, this card dims and reads "Managed by your custom theme. Turn it off in Custom themes below to change these."

#### Accent

The card subtitle reads "The signature gradient on buttons, active items, and highlights."

| Setting | Default | What it does |
| --- | --- | --- |
| **Accent** | **Theme default** | **Theme default** (each theme's own accent), **Ember**, **Tide**, or **Orchid**. |
| **Gradient** | On | "Blend both accent stops across buttons, active items, and highlights. Off uses the solid accent color." |
| **Glow** | On | "Soft accent glow behind primary buttons and card hovers." This row appears only while a Styled theme is active, since **Light** and **Dark** have no glow. |

#### Custom themes

The card subtitle reads "JSON theme files layered over a built-in base. Edit a file, hit Reload, and the app re-skins live. See the sample for the full token vocabulary."

| Setting | Default | What it does |
| --- | --- | --- |
| **Enable custom themes** | Off | "While a custom theme is active the built-in theme and accent pickers above are bypassed." |
| **Theme files** | None | Appears once **Enable custom themes** is on. "One .json per theme in the app's themes folder. The file name becomes the theme id." The buttons are **Open folder**, **Create sample**, and **Reload**. Selecting a theme tile activates it, and selecting the active tile deactivates it. Reloading is manual: nothing watches the folder. |

The themes folder sits beside `settings.json` in the app data folder. The token vocabulary, the size limits, and how to write a theme file are on [Themes](/editor/themes/).

#### Density & motion

Four rows set spacing, scale, and motion.

| Setting | Default | What it does |
| --- | --- | --- |
| **UI density** | **Cozy** | **Compact**, **Cozy**, or **Comfortable**: "Affects padding and row heights across the app." On a touch device with no previous choice, the first launch switches to **Comfortable** and remembers that it did. |
| **Interface scale** | 100% | On a computer, 90 to 150% in steps of 5. On an Android tablet, 100, 110, 125, 140, or 150%. Scales text and controls together, and on a tablet your document as well. The hint names the shortcuts that change it from anywhere. |
| **Animations** | On | "Toggles transitions, easings, and ambient motion across the app." With Reduce Motion enabled in the operating system, the hint changes to "Your system's Reduce Motion setting is on, so animations stay off regardless of this toggle." |
| **Ambient lights** | On | "Soft radial blobs behind the glass surfaces. Disable for a flat, distraction-free backdrop." Like **Glow**, this row appears only while a Styled theme is active. |

**Interface scale** is the app's zoom. `Ctrl+=` (`Cmd+=` on macOS) zooms in, `Ctrl+-` zooms out, and `Ctrl+0` resets it to 100%. Typeward has no separate window zoom.

### Editor

**Editor** holds two cards: **Editing** and **Saving**.

![Screenshot of the Editor section of Settings, where you choose how the source pane works.](../../../assets/screens/app/settings-editor.png)

#### Editing

The card subtitle reads "How the source pane works."

| Setting | Default | What it does |
| --- | --- | --- |
| **Font size** | 13 px | 10, 11, 12, 13, 14, 15, 16, 18, or 20 px. |
| **Soft wrap long lines** | On | Wraps at the pane edge instead of scrolling sideways. |
| **Line height** | **Normal** | **Compact**, **Normal**, or **Relaxed**. |
| **Tab size** | 2 | "Indent width in spaces." 2, 4, or 8. |
| **Line numbers** | On | Shows the line-number gutter. |
| **Highlight active line** | On | Tints the line the cursor is on. |
| **Autocomplete** | On | "Offers snippets while you type, and expands their triggers with Tab. Off or on, \ref and \cite keys and language servers keep completing." |
| **Bracket matching** | On | "Highlight the matching bracket at the cursor, and the matching \begin or \end in LaTeX." |
| **Auto-close brackets** | On | "Insert the closing bracket or quote. In LaTeX, \begin{name} also gets its \end{name}, and renaming one renames the other." |
| **Math preview** | On | "Show the formula at the cursor, or under the pointer, as it will be typeset. LaTeX only." |
| **Keybindings** | **None** | **None**, **Vim**, or **Emacs**: "Vim or Emacs keys for the source. Emacs keys win over the app's shortcuts there, except over Compile and the command palette, and C-x C-s saves." |
| **Visual editing for LaTeX** | Off | Renders `.tex` files as a formatted document, with the markup hidden. One preference for every `.tex` file: `Ctrl+Shift+V` (`Cmd+Shift+V` on macOS) and the **Source** / **Visual** control in the format toolbar write this same setting. The shortcut is available only while the active file is `.tex`. |

The last row, **Spelling and grammar**, has no switch of its own. Its **Open** button goes to the section with that name.

See [Autocomplete and snippets](/editor/autocomplete-and-snippets/), [Focus mode and Vim](/editor/focus-and-vim/), [Visual editing](/editor/visual-editing/), and [Spelling and grammar](/editor/grammar-checking/).

#### Saving

The card subtitle reads "What happens to your changes while you write."

| Setting | Default | What it does |
| --- | --- | --- |
| **Autosave** | On | "Write changes to disk automatically after an idle pause." |
| **Autosave delay** | 500 ms | 300, 500, 1000, or 2000 ms. "Idle time before changes are saved (crash-recovery snapshot when autosave is off)." A hand-edited value between 200 and 5000 ms is accepted on load even though the menu does not offer it. |
| **Versions kept per file** | 50 | How many versions Typeward keeps of each file, on this device only. A slider from 10 to 200 in steps of 5. The bounds are enforced on load as well, so a hand-edited value outside them is clamped. |

See [Autosave and crash recovery](/projects/autosave-recovery/) and [Version history](/projects/version-history/).

### Compile & preview

**Compile & preview** holds two cards: **Compilation** and **PDF preview**.

#### Compilation

The card subtitle reads "How your project compiles to PDF when you write."

| Setting | Default | What it does |
| --- | --- | --- |
| **Default engine** | **System TeX** | **System TeX** or **Tectonic**. The hint reads "Default for projects without their own build settings (set those in the editor's build menu). System TeX uses your local install; Tectonic is self-contained." The first-run screen picks **Tectonic** when it finds Tectonic and no TeX installation. |
| **Typst compiler** | **Automatic** | **Automatic**, **Built in**, or **Installed typst**. The hint reads "Automatic uses the typst tool installed on this computer, or the built-in compiler when there is none. Jumping between source and PDF needs the built-in one." It ends with the version of the tool that was found. |
| **Compile offline** | Off | "Tectonic and the built-in Typst compiler never download packages. Compile each document once while online first." |
| **Compile after autosave** | Off | Recompiles each time autosave writes your changes. **Save and compile** always does both, also with this off. A LaTeX project with its own build settings overrides it, and Typst projects always follow the global setting. |
| **Stop on first error** | On | "Halt latexmk/pdflatex at the first error. Off = push through and collect every diagnostic in one pass (Tectonic always halts)." On passes `-halt-on-error`. |

The **Default engine** row carries a live status line reporting what the probe found for the engine you have selected, and a **Re-check** button runs the probe again. Every line it can show, and what each one means, is listed in [The engine status line in Settings](/getting-started/compile-engines/#the-engine-status-line-in-settings).

See [Choosing a compile engine](/getting-started/compile-engines/), [Build configuration](/compiling/build-configuration/), and [Compiling LaTeX](/compiling/compiling-latex/).

#### PDF preview

The card subtitle reads "How the compiled output is displayed."

| Setting | Default | What it does |
| --- | --- | --- |
| **Default zoom** | **Fit width** | "Zoom level the preview opens at." **Fit width**, **Fit page**, or 80, 90, 100, 125, or 150%. |
| **Invert on dark themes** | Off | "Flip the white page to dark for night reading (only while a dark theme is active)." |

See [PDF preview](/preview/pdf-preview/).

### Spelling and grammar

This card turns the check on and holds its dictionaries. The languages of a project are in its **Project settings**.

| Setting | Default | What it does |
| --- | --- | --- |
| **Check spelling and grammar** | Off | Underlines misspelled words in the language of your document, and grammar and style problems in English. The other rows appear once it is on. |
| **English variety** | **American (en-US)** | **American (en-US)**, **British (en-GB)**, **Canadian (en-CA)**, **Australian (en-AU)**, or **Indian (en-IN)**, for documents that do not name one themselves. |
| **Dictionaries** | None | **Add** lists the dictionaries on offer with their size and license. **Import from disk** takes a Hunspell dictionary you already have. |
| **Personal dictionary** | 0 words | The words you added with **Add to dictionary**, which are right in every language. **Manage** lists the words and lets you remove them one at a time, and **Done** closes the list. |
| **Ignored problems** | None | **Restore** shows every problem again that you dismissed with **Ignore**. |

The dictionaries and the ignore list are plain files in the app data folder, beside `settings.json`. See [Spelling and grammar](/editor/grammar-checking/).

### Keyboard

**Keyboard** lists every command of the app with its keys. **Change** beside a command asks for new ones and says what they do now, and **Reset all** brings back the keys the app came with. See [Change a shortcut](/reference/keyboard-shortcuts/#change-a-shortcut).

The card **With the mouse** names the keys to hold while you click, such as `Shift` for **Jump to source**. These cannot be changed.

Shortcuts read `Ctrl` on Windows and Linux and `⌘` on macOS. The keys of the source pane that belong to no command are only in [Keyboard shortcuts](/reference/keyboard-shortcuts/).

### Snippets

**Snippets** holds two cards. **Your snippets** lists the ones you wrote, with **Import**, **Export**, and **New snippet**, a filter box, and buttons to edit or delete each one. A deleted snippet can be brought back with **Undo** in the message that follows. **Built-in snippets** lists the ones that come with Typeward, each with a button that copies it into a new one of yours.

See [Snippets](/editor/autocomplete-and-snippets/#snippets).

### Projects & files

**Projects & files** holds three cards: **Storage**, **File tree**, and **Projects screen**.

#### Storage

One row sets where Typeward creates new projects.

| Setting | Default | What it does |
| --- | --- | --- |
| **Projects folder** | `Documents/Typeward` | "New projects are created here. Existing projects stay where they are." **Change…** opens a directory picker titled "Choose the projects folder". The new location must be an absolute path inside your Documents folder, and anything else is refused with "projects root must be an absolute path under Documents". |

See [Data locations](/reference/data-locations/).

#### File tree

| Setting | Default | What it does |
| --- | --- | --- |
| **Show hidden files** | Off | "List files whose name starts with a dot, the .typeward folder, and the auxiliary files of a LaTeX compile." |

See [Find a hidden file](/projects/files-and-folders/#find-a-hidden-file).

#### Projects screen

Four toggles change what the [projects library](/projects/library/) shows.

| Setting | Default | What it does |
| --- | --- | --- |
| **Enable Spaces** | On | "Show the Spaces grouping in the projects sidebar." |
| **Enable Tags** | On | "Show the Tags list in the projects sidebar." |
| **Notifications panel default** | Off | "Show the right-side notifications drawer on every projects-screen visit." |
| **Word count on project cards** | Off | "Show how many words each project has. Reads the files of every project when the library loads." |

## Integrations

Every integration is off or unconfigured out of the box. The credentials you supply live in the operating system keyring rather than in `settings.json`. Provider rows carry an uppercase status chip: **Ready**, **Not configured**, **Not reachable**, or **Checking…**.

### References

The card subtitle reads "Connect a reference manager to autocomplete \cite{…} keys and append the aggregated library to the project's .bib."

| Setting | Default | What it does |
| --- | --- | --- |
| **Zotero (local)** | Off | Reads your libraries from the Zotero app on the same machine, with no login. The switch stays disabled until the local probe succeeds, and a **Re-check** button appears while Typeward cannot read the library. The hint reads "Talks to the Zotero app on this machine; no login needed. Works with plain Zotero 7 (enable 'Allow other applications…' under Settings → Advanced); the Better BibTeX plugin is optional and adds nicer citation keys. Your libraries (personal + groups) are discovered automatically." |
| **Zotero Web API** | Not configured | Needs a numeric **User id** (placeholder "e.g. 1234567") and a read-only **API key** created on [Zotero's API keys page](https://zotero.org/settings/keys), which the **Get key** link opens in your browser. **Connect** stores the key in the keyring, tries it against Zotero's API, and deletes it again if Zotero rejects it. Once connected, the row reads "Connected as user {id}." and offers **Disconnect**. |
| **Mendeley** | Not configured | Kept for migration only. The row says so itself: "Mendeley Desktop was discontinued in 2022 and the API is in maintenance mode. Use Zotero for new workflows; this exists for migration." It needs the **Client ID** of an app that you register at `dev.mendeley.com`. The **Redirect URL** (default `http://localhost:5000/callback`) has to match the one in that app character for character. The app's **Client secret** goes to the keyring. **Sign in** appears once the ID and the secret are there, and completes the OAuth round trip. |

See [How references work](/references/how-references-work/) and [Connecting reference managers](/references/connecting-reference-managers/).

### Cloud storage

The card subtitle reads "Open a project from a WebDAV server. Files stay local-first; the engine polls for remote changes and pushes on autosave."

**Cloud storage** offers one provider, **WebDAV**, and its hint names the servers it is tested against: "Self-hosted or hosted WebDAV: Nextcloud, ownCloud, Fastmail, mailbox.org, a NAS. Use an app password (not your account password); it's required when 2FA is on. Files sync through a local cache, so edits work offline and conflicts surface as `.conflict-*` files."

**Add server** opens three fields and a checkbox.

| Setting | Default | What it does |
| --- | --- | --- |
| **Server URL** | Empty | Placeholder "e.g. https://cloud.example.com/remote.php/dav/files/you/". A bare host gets `https://` and a trailing slash added for you. HTTPS is required, including on a local network. |
| **Username** | Empty | Your account name on the server. |
| **App password** | Empty | An app password, not your login password. Required when the server has two-factor authentication. |
| **Allow a private / LAN server (10.x, 172.16.x, 192.168.x). Loopback and cloud-metadata addresses stay blocked.** | Off | Permits private-range addresses for this account only. |

**Connect** ("Connecting…" while it works) screens the host, writes the password to the keyring, and verifies the credentials before the account is saved. A failed check answers with "WebDAV sign-in failed. Check the username and app password." Typeward then deletes the password again. Missing fields raise "Server URL, username, and app password are all required."

You can add more than one account, and each is listed with a **Disconnect** button. Disconnecting removes the credential, and any project bound to that account keeps working as a plain local folder. See [Cloud sync](/projects/cloud-sync/).

### AI providers

The nav item is **AI providers**, and the card inside it is titled **AI**. The card subtitle reads "Optional assistant chat in the editor, routed through the provider you pick. Turn it off to hide every AI surface: no provider runs, nothing leaves the machine."

| Setting | Default | What it does |
| --- | --- | --- |
| **AI assistant** | Off | "Master switch. Off removes the chat panel and its toolbar button from the editor and deactivates the provider below." Provider rows appear only while it is on. |

With the master switch on, one provider row appears: **Ollama (local)**, which needs no key and no account. Its hint reads "Models that run through the Ollama app on this computer. No account and no key."

While the daemon is running, the row shows the number of models with the first few names. Turning on **AI assistant** then makes Ollama the active provider, if it has at least one model, and its button reads **Active**. Select it to stop using Ollama, after which the button reads **Use this**.

While the daemon is not running, the row says so. **Re-check** looks again in either state.

| Setting | Default | What it does |
| --- | --- | --- |
| **Address** | Empty, which means `http://localhost:11434` | The address of an Ollama that listens on another port. It must be on this computer, so a remote Ollama is refused. **Use default** clears it. |

**Settings** offers no cloud providers. The code that talks to them still ships, so a provider configured by an older build keeps answering, but it cannot be set up or changed here. See [AI assistant](/ai/overview/) for what the assistant sends, and when.

## Application

### Profile

The card subtitle reads "Stored on this machine. Fills in new projects and signs your review comments."

| Setting | Default | What it does |
| --- | --- | --- |
| **Picture** | None | **Change picture** opens a file dialog titled "Choose a profile picture". PNG, JPEG, WebP, or GIF up to 8 MB. **Remove** appears once a picture is set. |
| **Display name** | Your computer account name | The author in a new project from a template, and the name on your review comments. |
| **Email** | Empty | Placeholder "e.g. you@example.com". |
| **Affiliation** | Empty | The institute in a new project from the **Beamer slides** template. Placeholder "e.g. Department of Physics". |

Typeward copies the image into its app data folder, so moving or renaming the original does not break it. Only one avatar file is kept, so switching formats deletes the previous one. A file over 8 MB is refused with "image is too large (max 8 MB)".

With no picture set, the circle shows up to two initials from your display name. It falls back to the local part of your email when the name is empty, and to a generic icon when both fields are empty.

A footnote in the card says where the name goes: "The name and affiliation fill in templates that ask for them. The name also signs your review comments, so anyone you share a project folder with sees it. It starts as your computer account name. Git commits use the identity from your git config." Typeward never writes these values into a commit. See [Git in Typeward](/projects/git/).

### Reset app data

**Reset app data** holds one action, **Reset local app data**. Its card reads "Restores default settings and clears local UI state. Your project files on disk are untouched; the app reloads afterwards." The **Reset** button asks first, in a dialog titled "Reset local app data" whose buttons are **Reset and reload** and **Cancel**. The dialog reads "Reset Typeward to its defaults? Settings, theme preferences, and local UI state are cleared; project files on disk are untouched. The app reloads afterwards."

Confirming closes the open project first, and asks about unsaved edits if **Autosave** is off. It then resets `settings.json` to defaults, clears the app's local UI state, deletes the stored profile picture, and reloads the window. Projects, files, version history, snippets, custom themes, dictionaries, and keyring credentials stay as they are.

After the reload, the first-run screen opens and **Projects folder** is back at its default.

There are no crash-report, telemetry, analytics, or feedback settings in this section or anywhere else in the app. See [Privacy and network](/reference/privacy-and-network/).

### About

The **About Typeward** card carries the subtitle "The installed build and how updates are handled."

| Setting | Default | What it does |
| --- | --- | --- |
| **Version** | Read-only | The version of the build you are running. |
| **Check for updates** | Read-only | **Check now** looks for a newer release immediately. The hint is exact: "Look for a newer release right now. This is a plain HTTPS request to GitHub; no identifiers are sent." The button reads "Checking…" while it runs. |
| **Check automatically** | On | "Shortly after launch, look for a newer release and prompt you to install it. The check is a plain HTTPS GET to GitHub with no identifiers, and updates never install without your confirmation." The check runs about ten seconds after launch. |
| **Documentation** | None | **Open** opens this documentation in your browser. |
| **What is new** | None | **Open** opens [What is new](/reference/whats-new/) in your browser. |
| **Privacy policy** | None | **Open** opens the [Privacy policy](/privacy/) in your browser. |
| **Licenses** | None | **Open** opens [License and third-party components](/reference/license/) in your browser. |

Release builds carry an update signing key, so both controls are live: a newer release raises the **Update available** dialog, and nothing installs until you confirm it. You can also install new versions by hand from the [Typeward releases page](https://github.com/sokolmarek/typeward/releases). A fork that strips the signing key keeps the updater dormant and answers **Check now** with an information toast reading **Updates aren't configured yet**. See [How updates work](/reference/updates/).

## How these values are stored

Typeward writes the values in **Settings** to `settings.json` in its app data folder. Snippets, dictionaries, your own words, and theme files are separate files in the same folder.

Writes are debounced by 250 ms, and a failed write raises a **Couldn't save settings** toast. If Typeward cannot read the file at launch, it raises **Couldn't load your settings** with a **Retry** action and leaves the file alone. A hand-edited value outside the allowed range is clamped, or falls back to the default, the next time the app loads it, so a bad edit cannot wedge the app. See [Data locations](/reference/data-locations/) for the exact path.

Nothing here syncs. There is no account, no Typeward server, and no settings sync of any kind, so every value belongs to the machine you set it on. Passwords, API keys, and OAuth tokens never reach `settings.json`, because they go to the operating system keyring (Windows Credential Manager, Apple Keychain, or the Secret Service on Linux).

The one thing that moves between machines is project files, and only if you connect a WebDAV server yourself. See [Cloud sync](/projects/cloud-sync/).

### Values set outside Settings

Some preferences are set where you use them and never appear in **Settings**, though they land in the same `settings.json`:

- The projects library view mode and sort order
- Your Spaces
- The editor's split layout, logs panel position, and sidebar width
- The AI model you picked in the chat
- The templates you used recently

**Reset local app data** clears these along with everything else.

:::note
On a narrow window, **Settings** shows one level at a time: the section list first, then the panel behind a back header, with `Escape` stepping back out.
:::

## See also

- [Data locations](/reference/data-locations/)
- [Keyboard shortcuts](/reference/keyboard-shortcuts/)
- [Privacy and network](/reference/privacy-and-network/)
- [Themes](/editor/themes/)
