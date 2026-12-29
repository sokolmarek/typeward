---
title: Cloud sync with WebDAV
description: "Bidirectional file sync between a Typeward project and a WebDAV server you control: setup, sync cadence, conflict copies, and limits."
---

This guide shows you how to sync a Typeward project with a WebDAV server you control: Nextcloud, ownCloud, Fastmail, mailbox.org, a NAS, or any other WebDAV host. Sync is bidirectional, it is free like everything else in the app, and Typeward talks only to the server whose address you type in, using credentials you supply. For a change history with messages rather than a mirrored folder, see [Git in Typeward](/projects/git/).

There is no Typeward account and no Typeward server anywhere in the path. WebDAV is the only cloud backend Typeward ships, and Typeward has no Dropbox, Google Drive, or OneDrive integration.

A cloud-backed project is a normal folder on your disk. Editing, compiling, preview, and version history all work with the server unreachable, and sync catches up the next time it reaches the server. Files inside the project's folder on the server sync in both directions: sources, images, bibliographies, and anything else the folder holds.

## Known limitations

- Sync runs only while the cloud-backed project is open. Closing it or switching to another project stops sync, and nothing runs in the background for projects you are not working in.
- An empty folder never syncs. It appears on the server with the first file you put in it.
- A PDF that a compile writes is not uploaded. If the server holds a file with that name from another program, Typeward updates it when the project opens and on **Sync now**, not after every compile.

Some files never leave the machine that made them.

| Never syncs | Where it stays |
| --- | --- |
| Settings and preferences | `settings.json` on each machine, so theme, editor options, and engine choice stay where you set them. See [Data locations, credentials, and uninstall](/reference/data-locations/). |
| The WebDAV app password | The operating system keyring on that one machine |
| The project's `.typeward` folder | The local project. Crash-recovery snapshots, review comments, AI conversations, the citation cache, and the sync engine's own bookkeeping are rejected in both directions, at any depth |
| Version history | The app data folder rather than the project, so it is per machine too. See [Version history](/projects/version-history/). |
| Conflict copies | Beside the file they belong to, on the machine where the conflict was found |
| Build output | The local project. LaTeX auxiliary files, SyncTeX data, and the PDF that a compile writes are recreated on each machine. A PDF you use as a figure syncs like any other file |
| Files of the operating system | This machine: `.DS_Store`, `Thumbs.db`, and `desktop.ini` |
| Symbolic links | This machine. Neither the link nor what it leads to is uploaded, because it can lead anywhere on the disk |
| Version control and dependency folders | Neither side: `.git`, `.svn`, `.hg`, and `node_modules` are not uploaded, and they are not downloaded when another program put them in the remote folder |

## Connect a WebDAV server

Before you start, issue an application password on your server. Most servers require one when two-factor authentication is on.

1. Open **Settings → Integrations → Cloud storage** and select **Add server**. The button turns into **Cancel** while the form is open.
2. In **Server URL**, enter the WebDAV path for your account, not the address of the web interface. The placeholder shows the shape: `e.g. https://cloud.example.com/remote.php/dav/files/you/`.
3. In **Username**, enter your account name on that server.
4. In **App password**, enter that application password rather than your account password.
5. Optional: Select **Allow a private / LAN server (10.x, 172.16.x, 192.168.x). Loopback and cloud-metadata addresses stay blocked.** when the server sits on your own network.
6. Select **Connect**. The button reads **Connecting…** while it works.

A bare host is accepted in **Server URL**, and Typeward adds `https://` and a trailing slash for you. An address that contains credentials, such as `https://you:password@cloud.example.com/`, is rejected before anything is saved. Enter the username and the password in their own fields.

Connecting runs three checks in order. Typeward validates and screens the host, writes the password to the operating system keyring, then makes one probe request to confirm the credentials. Nothing is saved unless all three pass. If the probe fails, the stored password is deleted again and the form shows "WebDAV sign-in failed. Check the username and app password." Leaving a field empty gives "Server URL, username, and app password are all required."

The **Cloud storage** card names **WebDAV** as its provider, and that row reads **Not configured** until an account is connected. A connected account is listed as `username@host`, with a **Disconnect** button beside it.

HTTPS is mandatory, including for servers on your own network. An `http://` address is rejected with a message that WebDAV requires https.

Every request resolves the host and screens the addresses it resolves to. Loopback and cloud-metadata addresses are always blocked. Private and carrier-grade ranges are blocked unless you selected the private-server option for that account, and a redirect may only stay on the same host over HTTPS. See [Privacy and network behavior](/reference/privacy-and-network/).

The password is stored only in the operating system keyring: Windows Credential Manager, the macOS Keychain, or the Secret Service on Linux. Typeward never writes it to `settings.json`, the app interface cannot read it back, and Typeward fetches it from the keyring for each request.

## Create a cloud-backed project

Every cloud project lives in one `Typeward` folder on the server, in a folder named after the project. Typeward creates both on first use, so you prepare nothing on the server.

1. In the projects library, select **New project**.
2. Under **Where**, select **Cloud**, "Sync with a connected WebDAV server". The chooser appears once at least one account is connected, and its other option is **Local**, "Folder under your projects root".
3. In **WebDAV server**, select the account to sync with.
4. In **Name**, type the project name. **Remote folder** then shows where the project goes, for example `Typeward/My thesis`.
5. Select **Create**.

Characters that a folder name cannot hold on every system, such as `/` and `:`, become hyphens in the remote folder name. With a single connected account, Typeward selects it for you. Submitting without an account selected gives "Pick a cloud account first."

## Open a cloud project on another machine

1. Connect the same WebDAV account in **Settings → Integrations → Cloud storage**.
2. In the projects library, select **New project**, then **Cloud**, then the account.
3. Under **Remote folder**, select the project from the list headed **Already there (pick one to sync it to this device):**. Typeward fills in **Name** for you.
4. Select **Create**, and Typeward downloads the project.

Typing the name of a project that is already on the server does the same thing. A line under **Remote folder** says so first: "That folder is already on the server. Creating the project gets its files from there instead of starting empty."

A machine keeps one copy of each remote folder. A project that is already on this machine is marked **On this device** in the list, and the button reads **Open project** instead of **Create**. If that copy is in the trash, the list says **In the trash here** and the button reads **Restore and open**.

A project created by an early version of Typeward keeps syncing with the remote folder you chose for it then, wherever that is.

What happens on create depends on what the remote folder already holds.

| Remote folder | Result |
| --- | --- |
| Holds files, with a `.tex` or `.typ` at its top level | Everything downloads first and is recorded as the sync baseline, so the first poll has nothing to argue with |
| Holds files, but no `.tex` or `.typ` at its top level | The same download, plus a starter `main.tex` or `main.typ` written locally, which uploads when the project opens |
| Empty | The normal starter project, which uploads when the project opens |

The project itself lives in a cache folder inside your projects root, under `.remote-cache/webdav/<project-id>/`. When the remote folder already held files, that cache folder is the project root. When the remote folder was empty, the starter project sits one level deeper, in a subfolder named after the project.

It is a normal Typeward project, down to the project's `.typeward` folder, the file watcher, and the compile pipeline. The binding to the server is stored with the project, so opening it later resumes sync automatically. The library lists it next to your other projects, with a **Cloud** chip whose tooltip names the remote folder and the account. See [The projects library](/projects/library/).

## Check that it worked

The sync status badge sits in the top bar and stays hidden unless Typeward is tracking a cloud-backed project.

1. Open the cloud-backed project. The badge reads **Synced** once the first pull finishes.
2. Edit a file and save it. The badge shows **Pushing…**, then returns to **Synced**.
3. Open the remote folder in your server's own interface. Your saved file is there.

Select the badge to open the **Cloud sync** panel. It names the remote folder and the account, says when the project last synced, and explains the current state in full.

| Badge | What it means |
| --- | --- |
| **Synced** | Nothing in flight. Local and remote agree as of the last pass |
| **Pulling…** and **Pushing…** | A pass is running, or changes are waiting to be sent, for example until another program has finished a file |
| **Offline, will retry** | The server could not be reached. Pull retries at the next poll; push backs off from 15 seconds up to 5 minutes, and a successful pull resets it to fast |
| **Sync off** | This project remembers a WebDAV account that is not connected on this machine. Select **Open Settings** in the panel to get to **Settings → Integrations → Cloud storage** |
| **Sync error** | Something else failed. The panel names the file and the reason, and says whether Typeward tries again by itself. The badge stays until the failed part has worked |
| **14 files missing** | Files that were synced are gone from this machine, too many to delete on the server without asking. See [Answer a question about missing files](#answer-a-question-about-missing-files) |
| **2 conflicts** | Files changed on both sides. The number counts unresolved files. Select **Resolve conflicts…** in the panel to open the resolver |

Connection trouble is deliberately not treated as an error. Dropped connections, timeouts, and DNS failures land in **Offline, will retry** and keep retrying, and sync never gives up on its own.

## Know when Typeward syncs

Typeward syncs on its own while the project is open. To sync at once, for example before you shut the laptop, select **Sync now** in the panel behind the badge, or run **Sync now** from the command palette. It saves your open files, fetches what changed on the server, compares the whole project folder, and uploads what differs.

- Pull: once as soon as the project opens, then every 60 seconds for as long as it stays open. WebDAV offers no change feed for files, so each poll re-walks the remote folder and compares revisions against the last snapshot.
- Push: on save, and after every file operation in the **Files** tab, which means new file, add, rename, move, duplicate, and delete. Autosave is on by default at a 500 ms idle pause, and uploads coalesce on a further 1.5 second debounce. An edit typically reaches the server about two seconds after you stop typing.
- Changes by other programs: a file that you add, edit, rename, or delete outside Typeward, for example in Explorer, a figure editor, or Zotero. Typeward uploads it once the file has stopped changing, usually within 10 seconds. A large change, such as a copied folder or a switch of git branches, takes a little longer and goes up as one result.

With autosave off, only real saves push: `Ctrl+S` (`Cmd+S` on macOS), which is **Save and compile**, and the save-all that runs before a compile. Crash-recovery snapshots never push. See [Autosave and crash recovery](/projects/autosave-recovery/).

Opening a project also runs a catch-up pass, after the first pull. Typeward compares every tracked file against the hash it recorded at the last sync and queues anything that differs, together with files that have never synced. That recovers uploads lost to an offline save, a project switch, or a quit at the wrong moment. It also picks up what other programs changed while the project was closed.

Tracked files that are now missing locally are deleted on the server in the same pass, but only after the new files have arrived there. A file you renamed is therefore never absent from the server.

## Answer a question about missing files

Files that vanish look the same to Typeward whether you deleted them, a drive was unplugged, or another program went wrong. When more than 10 synced files are missing at once, or all of them, Typeward deletes nothing on the server and asks you first. Files that you delete in the **Files** tab, and files that only moved to another name, do not count.

1. Select **Choose** on the toast "14 files are missing from this project", or select the badge and then **Decide what happens…**.
2. Read the list in **Files missing from this project**.
3. Select **Get them back** to download the files again, or **Delete on the server** if you deleted them on purpose.

**Decide later** closes the dialog and leaves everything as it is. The rest of the project keeps syncing meanwhile. If the files come back on their own, for example with the drive, the question goes away.

## Resolve a conflict

A conflict is a file that changed on both sides: your copy changed locally, and the server's revision changed too, since the last successful sync. Typeward compares the recorded content hash and the server revision rather than trusting file timestamps alone, so a touched but unchanged file is never a conflict. A file that exists on both sides but has never synced from this machine is a conflict only when the contents differ.

The resolution rule is newest wins, and the loser is always kept.

- The copy with the newer modification time stays at the real path. A file that has never synced from this machine always stays in place, whatever its age.
- Typeward writes the other copy beside it as `<name>.conflict-<timestamp><extension>`, for example `main.conflict-2026-05-22T18-30-00-000Z.tex`. The timestamp is the ISO time with colons and dots replaced by hyphens, milliseconds included.
- If the file was deleted on the server while you edited it locally, your version is renamed to that conflict copy.

Typeward never attempts a three-way merge, because sync carries arbitrary text and binary files that a wrong merge would corrupt silently. Both versions survive, and you decide.

The first conflict raises a toast titled `Sync conflict in "main.tex"`, with a **Resolve** action and a sentence that says whose version is in place. The toast goes away once you resolve one of the conflicts it is about. Further conflicts stay quiet, because the badge count already carries them. Conflicts stay on the badge until you resolve each one, also after you restart Typeward. A conflict copy that Typeward finds in the project without a record of its own, for example from an earlier version, joins the list at the next project open.

Select **Resolve** on the toast, or **Resolve conflicts…** in the panel behind the badge, to open **Resolve sync conflicts (N)**. Each row shows the file path, a sentence that says which version is where, and both versions with their date and size. For an image, the row shows both pictures. Read the sentence first: the conflict copy holds your version in some conflicts and the server's version in others.

| Action | What it does |
| --- | --- |
| **Keep mine** | Your version ends up at the real path, whether it is there already or in the conflict copy. The server's version is discarded |
| **Keep theirs** | The server's version ends up at the real path, and yours is discarded. If the server had deleted the file, the deletion is accepted |
| **Open both** | Opens the file and its conflict copy as tabs, so you can merge by hand. Offered for text files only |

**Keep mine** and **Keep theirs** delete one version for good, so each asks first and names the version you are about to lose. The one exception is **Keep mine** for a file the server deleted, which loses nothing. Your choice uploads on its own, and an open tab of the file shows the version you kept.

Text in that tab that is not saved yet belongs to your version. **Keep mine** keeps and saves it, and **Keep theirs** says that it will be lost before it does anything. If sync brings in a newer version while the dialog is asking, nothing is discarded, and you choose again with that version in view.

**Open both** is usually what you want for a `.tex` or `.typ` file. Merge into the real file, not the copy, and save it. The merge uploads like any other save. Then open the resolver again and clear the conflict: select **Keep current file** when it is offered, or **Keep mine** when the row says that your version is in place.

**Keep current file** and **Use conflict copy** replace the usual pair when Typeward cannot be sure whose version is whose, for example after you edited the file by hand. If the file itself is gone, the row offers **Restore from the copy** and **Delete the copy**. If the conflict copy is gone, or both versions became the same, the row says so and offers **Dismiss**.

When nothing is outstanding the dialog reads "All conflicts are resolved." Close it with **Close**.

## Plan around the limits

| Limit | Value |
| --- | --- |
| File size, either direction | 256 MB |
| Folder listing response | 32 MB |
| Entries in the remote tree | 20,000 |
| Connect timeout | 15 seconds |
| Stall timeout | 60 seconds without data, not a deadline for the whole transfer, so large files on a slow uplink still finish |

Exceeding the tree cap fails the pass with "Remote folder listing exceeded 20000 entries. Pick a narrower project folder, or check the server for a directory loop." Every poll walks the whole tree, so point sync at a project folder rather than at the root of everything you own.

Several safeguards run without any action from you.

- An upload never overwrites a version Typeward has not seen. Another device may have changed the file inside the poll window, or created one with the same name. Typeward then fetches that version first and treats the pair as a normal conflict, with both kept. Servers that send no usable ETag cannot make that check part of the upload, so Typeward asks for the file's current state right before it uploads.
- A download lands beside the project's own records first and replaces your file only when it is complete. An edit you save in the meantime is noticed and kept.
- Missing parent folders on the server are created automatically on upload.
- The sync cursor and the file manifest are written by atomic replace, so a crash or a power cut cannot leave a half-written baseline.
- A baseline that exists but cannot be read stops the engine, which says so on the badge instead of starting from a blank slate. Starting fresh would risk resurrecting files you deleted remotely and would lose conflict detection.
- An operational failure aborts the pull without advancing the cursor, so the change is picked up again next time.
- After three failed attempts at the same batch, the entries that work are applied and the rest are recorded as pending retries, retried at the head of every later pull.
- Hostile remote entries are skipped one by one and logged. Absolute paths, `..` traversal, Windows drive prefixes, and anything aimed at the project's `.typeward` folder never touch your disk, and one bad entry cannot wedge the rest of the sync.

## If it does not work

1. Confirm the cloud-backed project is open. Sync runs only for the project you are working in.
2. Read the sync status badge in the top bar. **Offline, will retry** means the server could not be reached and Typeward is still retrying, so no action is needed.
3. Select the badge when it reads **Sync error**, and read the reason in the panel. Then select **Sync now** to try again at once.
4. Reconnect the account under **Settings → Integrations → Cloud storage** when the badge reads **Sync off**.
5. If a file has not uploaded, select **Sync now**, which compares the whole project folder. Files in the table under [Known limitations](#known-limitations) stay on the machine by design.
6. Look in the panel for a reason such as "2 files couldn't be synced and will be retried", followed by the file names. The usual cause on Windows is a remote file whose name Windows reserves, such as `aux.tex`. On Windows and macOS it can also be two remote files whose names differ only in letter case, such as `Fig.png` and `fig.png`. The disk can hold only one of them, and both stay untouched on the server. Rename one of them there.

## Disconnect a server

**Disconnect** on the account row removes the keyring credential and the account from settings. Projects bound to it keep working: they open, edit, and compile as ordinary local folders. The badge shows **Sync off** with "WebDAV isn't connected on this machine. Reconnect it in Settings to resume syncing. Your files stay safe locally." Reconnect the same server URL and username to resume where you left off. A disconnect that fails raises the toast "Couldn't disconnect WebDAV".

## Archive, copy, or delete a cloud project

Every action in the projects library affects only the copy on this machine. The following table lists what each one means for the server.

| Action | What happens |
| --- | --- |
| Rename, archive, tags, spaces, deadline | Stored in the project's `.typeward` folder on this machine. The remote folder keeps its name, and other machines see nothing |
| Duplicate | Makes a plain local project in your projects root. The copy does not sync |
| Move to trash | Takes the project out of the library on this machine and stops syncing it. The files on the server stay |
| Restore | Puts it back. Sync continues where it stopped the next time you open the project |
| Delete permanently | Moves the folder on this machine to the system trash. The files on the server stay |

The **Delete permanently** dialog names the remote folder. If a file on this machine is newer than the one on the server, or was never uploaded, the dialog lists it, because it would be lost with the folder. To remove a project from the server as well, delete its folder in your server's own interface.

## Sync with a desktop client instead

Typeward's own sync is optional, and a Typeward project is an ordinary folder. Putting your projects root inside a folder that a desktop sync client already watches works: Nextcloud, Dropbox, Syncthing, OneDrive, iCloud Drive, or a NAS client. That is the simpler option if you already run one of those.

What you trade away:

- Conflict handling is the sync client's, not Typeward's, so you get its conflicted-copy naming and its rules, and Typeward's conflict badge and resolver never appear.
- The project's `.typeward` folder syncs along with everything else unless you exclude it, so crash-recovery snapshots and the citation cache travel between machines. They are not designed to.
- A client that syncs during a compile can pick up half-written `.aux` and `.pdf` output. Excluding auxiliary files and the PDF from the client avoids the churn.

## See also

- [Autosave and crash recovery](/projects/autosave-recovery/)
- [Version history](/projects/version-history/)
- [Git in Typeward](/projects/git/)
- [The projects library](/projects/library/)
- [Privacy and network behavior](/reference/privacy-and-network/)
- [Data locations, credentials, and uninstall](/reference/data-locations/)
