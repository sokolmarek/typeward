---
title: Git in Typeward
description: Commit, compare, restore, switch branches, clone, push, and pull over HTTPS with the git identity and credential helper you already have.
---

This guide shows you how to clone a repository, commit your work, look back at earlier commits, use branches, and push, all with Typeward's built-in git. Typeward links libgit2 directly instead of calling the `git` command, so all of it works on a machine with no git installation. For the local snapshots Typeward keeps on its own, see [Version history](/projects/version-history/).

## Known limitations

Typeward ships a small subset of git, and these limits shape every workflow in this guide.

- Typeward pulls fast-forward only. Diverged histories fail with an error, and the app offers no merge, no rebase, and no conflict resolution.
- Typeward creates branches and switches between them. It does not merge, rename, or delete them.
- **Fetch**, **Pull**, and **Push** act on the current branch and one remote, and nothing else.
- Only `https://` remotes work. Typeward rejects `ssh://`, scp-style `git@host:path`, and `file://` remotes.
- Typeward discards or restores one whole file at a time, never single lines of it.
- Typeward compares text files up to 2 MB. For an image, a PDF, or a larger file, it says only that the file changed.
- Typeward handles no blame, tags, stashes, submodules, rebases, or reverts.
- Git actions come without a keyboard shortcut, and the command palette offers only one of them: **Initialize repository**.

None of this locks you in. A Typeward project is a plain folder, and the repository inside it is an ordinary git repository. Any git client, graphical or command line, can work in that folder while Typeward is open, and the panel picks up the result within a couple of seconds. See [Files and folders](/projects/files-and-folders/).

## Before you start

Git ships in the desktop app. Typeward compiles the git commands out of mobile builds, and no mobile build ships.

Your own git setup is the configuration. Typeward has no git settings, no sign-in, and no credential storage of its own, so it reads the identity and the credential helper you already use on the command line. Set both up before your first commit and your first push.

## Set your git identity

Typeward takes the commit author from `user.name` and `user.email` in your gitconfig, exactly as the `git` command resolves them. Typeward never supplies a fallback identity, so a machine with no configured identity cannot commit. The commit fails with:

```
no git identity configured; set user.name and user.email in your git config
```

Set both values once per machine, from a terminal:

```sh
git config --global user.name "Ada Lovelace"
git config --global user.email "ada@example.com"
```

Your Typeward profile name and email are a separate thing. The name fills in the author of a project you create from a template and signs your review comments. Neither one reaches a commit.

## Authenticate with a remote

Typeward reaches a remote over HTTPS only. The app contains no SSH transport, so Typeward rejects `git@host:path` and `ssh://` remotes before making any connection, and rejects `file://` paths as well.

Credentials come from your own git credential helper. When a remote asks for authentication, Typeward resolves whatever `credential.helper` your gitconfig names and hands the result to libgit2. Typeward stores nothing of its own: there is no git entry in the OS keyring, and no place in the app to type a password.

The helper behaves differently on each platform.

| Platform | Usual helper | What to expect |
| --- | --- | --- |
| Windows | Git Credential Manager, installed and configured by Git for Windows | The helper can prompt during a Typeward fetch, pull, or push, including a browser sign-in |
| macOS | `osxkeychain` | The helper returns credentials that are already stored, and never prompts. Authenticate once from the command line, or embed a token in the URL |
| Linux | Often none configured on a fresh install | Configure a helper, such as a libsecret-backed one, or embed a token in the URL |

The fallback that always works is a token in the remote URL, for example `https://git:TOKEN@git.overleaf.com/<projectId>` for the Overleaf git bridge.

:::danger
A token embedded in a remote URL then lives in `.git/config` inside that repository, which is worth knowing before you share or sync that folder.
:::

Three guards sit around credential handling.

| Guard | What it does |
| --- | --- |
| Helper lookup | Typeward reads only the global, XDG, and system gitconfig when it resolves `credential.helper`. Typeward never consults a repository's own `.git/config` for this, because helper values are executed as commands and a cloned repository is content you did not write |
| Host binding | Typeward sends credentials only to the host of the remote URL it validated. A repository configured to contact a different host stops with `refusing to send credentials for {host} to a different host ({url})` |
| Retry cap | After three rejected attempts the operation gives up rather than replaying the same rejected credentials forever |

Git remotes are the one outbound destination Typeward cannot list in advance, because you choose the host. See [Privacy and network behavior](/reference/privacy-and-network/).

## Clone a repository

Typeward clones an HTTPS repository into a new folder under your projects root. Start from the projects screen.

1. Select **New project**.
2. In the **Or start from:** row, next to **Template** and **Overleaf zip**, select **Clone repository**. The dialog opens with the description `Paste an HTTPS git URL: GitHub, Overleaf git-bridge, GitLab, any host.`
3. In **URL**, paste the HTTPS address of the repository.
4. Optional: In **Project name**, type a name. Left empty, the name comes from the last path segment of the URL with any `.git` removed.
5. Select **Clone**. The button reads `Cloning…` while the clone runs.

The dialog's helper text spells out authentication:

```
Private repos authenticate through your git credential helper (Git Credential Manager, osxkeychain, …), or embed a token in the URL, e.g. Overleaf's git bridge: https://git:TOKEN@git.overleaf.com/…
```

Typeward names the new folder from the project name, replacing anything outside letters, digits, `_`, and `-` with `-`. That folder must not already exist.

After the clone, Typeward looks for a main file at the top level: `main.tex`, otherwise the `.tex` file that is a whole document, otherwise a `.typ` file. The [projects library](/projects/library/) page has the full order. Typeward never searches subdirectories. That file turns the folder into a project, which then appears in your library. Typeward never opens the clone automatically.

When the repository holds no top-level `.tex` or `.typ`, the dialog says so and leaves the files on disk:

```
Cloned to {path}, but no LaTeX/Typst entry was found. Add a main.tex/main.typ, then open the folder.
```

Add a `main.tex` or a `main.typ` at the top level of the cloned folder, then import the folder again. When a project opens with the wrong main file, change it under **Main file** in the project settings dialog rather than cloning again.

Overleaf's premium git bridge is an ordinary HTTPS remote, so it goes through this same dialog. See [Importing from Overleaf](/getting-started/import-from-overleaf/).

## Put an existing project under git

1. Open the project.
2. Press `Ctrl+K` (`Cmd+K` on macOS) to open the command palette.
3. Run **Initialize repository**.

A **Repository created** message confirms it, and the **SCM** tab appears in the sidebar. The new repository holds no commits yet, so your next step is to [stage and commit your files](#stage-and-commit-a-change).

A `git init` in a terminal works too. Run **Initialize repository** afterwards, or open **Settings** and come back to the project, to make the **SCM** tab appear. The command never touches a repository that already exists.

Whichever way the repository is created, Typeward writes the `.typeward/` exclusion into `.git/info/exclude` the first time it touches that repository, so a fresh `git status` never lists that folder.

## Open the SCM tab

In the sidebar, select **SCM**, or run **Show source control** from the command palette. The tab appears only when the open project contains a `.git` entry, so a project that is not a repository never shows it. Typeward runs that check whenever the sidebar comes into view and after each git action in the app. A `git init` you run in a terminal therefore does not show up at once.

The top bar carries the second git surface: a chip showing the current branch name next to the sync badge. An up chevron and a count mean the branch is ahead of its upstream, and a down chevron and a count mean it is behind. The chip's tooltip reads `Tracking {upstream} · ahead {n} · behind {n}`, or `No upstream configured` when the branch tracks nothing. The chip disappears on projects that are not repositories.

The SCM panel starts with the branch menu, which names the current branch. The line under it counts the commits you have to push and to pull, as of the last fetch. Two tabs follow: **Changes** for your uncommitted work, and **History** for the commits.

## Stage and commit a change

The **Changes** tab of the SCM panel lists changed files in two sections, **Staged** and **Changes**, each with a count.

1. In **Changes**, select the plus button on a file's row. The file moves to **Staged**.
2. Repeat for every file that belongs in the commit, or select **Stage all** in the **Changes** header to take every file at once. A folder that is a git repository of its own is left out; stage it on its row if you want it.
3. In **Commit message**, type a message.
4. Select **Commit**. The button reads `Committing…` while the commit runs, and a **Committed** message confirms it.

**Commit** stays disabled until at least one file is staged and the box holds a message. To take a file back out of the commit, select the minus button on its row under **Staged**.

Git records a file as it was when you staged it. If you edit a staged file again, it appears in both sections: **Staged** holds the version the commit takes, and **Changes** holds your newer edits. Stage the file again to include them. When a commit leaves newer edits behind, the **Committed** message names the files.

Typeward saves your open files before it stages or commits, so git always sees the text on your screen. If a file cannot be saved, the action stops and the message names that file.

Each row carries a one-letter badge for what happened to the file.

| Badge | Meaning |
| --- | --- |
| `A` | Added |
| `M` | Modified |
| `D` | Deleted |
| `R` | Renamed |
| `T` | Type changed |
| `U` | Untracked (tooltip `Untracked`) |

The list stops at 500 files and says how many more there are. The panel re-reads status every two seconds while it is visible, so a file you edit, or a command you run in a terminal, shows up on its own. An error raised by an action stays on screen until your next action, so a background refresh never clears an authentication message.

Typeward's own `.typeward/` folder never appears in this list. On every repository open, init, and clone, Typeward adds `.typeward/` to `<repo>/.git/info/exclude`, which is the repository's private exclude file, and never to your tracked `.gitignore`. That keeps snapshots, build output, review comments, and project metadata out of your commits. See [Data locations](/reference/data-locations/).

## See what changed in a file

1. In the **SCM** tab, select a file under **Staged** or **Changes**. A comparison opens.
2. Read the comparison. Removed text is struck through, added text is underlined, and unchanged parts are folded away.
3. Optional: Select **Show the whole file** to read the change in its place.

A file under **Changes** is compared with the last commit, or with the version you staged when you edited it after that. A file under **Staged** shows what goes into the next commit.

## Discard the changes to a file

1. In **Changes**, select the file.
2. Select **Discard changes…** and read what goes away.
3. Select **Discard changes**.

The file goes back to the last commit, or to the version you staged. Typeward first keeps the text you had in [Version history](/projects/version-history/), so you can still get it back.

Two kinds of file work differently:

- A new file is in no commit, so the button reads **Delete file…**. It moves the file to the trash of your system.
- A deleted file has the button **Bring the file back**.

:::danger
Version history keeps UTF-8 text only. Discarding changes to an image, to another binary file, or to text in an older encoding cannot be undone, and Typeward says so before you confirm.
:::

## Look at earlier commits

1. In the **SCM** tab, select **History**. The newest commit comes first, each with its message, author, and date.
2. Select a commit to see its full message and the files it changed.
3. Select a file to see what the commit changed in it.

**History** covers the branch you are on. **Show older commits** at the end of the list loads more.

## Restore a file from an earlier commit

1. In **History**, select the commit, then the file.
2. Select **Restore this version…**. The comparison now shows that version next to your current text.
3. Select **Restore this version**.

Typeward writes that version into your project as an uncommitted change, and your commits stay as they are. The text it replaces goes to [Version history](/projects/version-history/) first. For a file the commit deleted, you get the version from right before the deletion.

## Work on a branch

A branch holds a separate line of commits, for example for a revision that a reviewer asked for. The branch menu at the start of the SCM panel lists your branches and those that exist only on the remote.

To create a branch in a repository that has at least one commit:

1. Open the branch menu and select **New branch…**.
2. In **Branch name**, type a name. Typeward turns spaces into dashes.
3. Select **Create branch**. The new branch starts at the commit you are on, and your files stay as they are.

To switch to another branch, open the branch menu and select it. Selecting a branch that exists only on the remote creates your own copy, which tracks the remote one.

Uncommitted changes come along when the two branches agree on those files. When they do not, Typeward switches nothing and names the files. Commit or discard the changes, then switch again.

To bring the work of two branches together, merge them with another git client.

## Fetch, pull, and push

Three icon buttons sit in the panel header: **Fetch**, **Pull**, and **Push**. Each one reports its result in a message: how many commits it moved, or **Already up to date** when it found nothing to do.

**Fetch** and **Pull** use the remote your branch tracks, and `origin` when it tracks none. **Push** always uses `origin`.

**Push** sends the current branch to a branch of the same name on `origin`. The first push of a branch also makes it track that remote branch, so the ahead and behind counts work from then on. A branch that already tracks something keeps its setting. When the server turns the push down, for example because the branch is protected, Typeward shows the reason the server gave.

**Pull** is a fetch followed by a fast-forward, and only a fast-forward. It brings in the branch yours tracks, or the branch of the same name on the remote when yours tracks none. A pull that cannot finish leaves your files and your branch as they were. These things stop it:

- **Uncommitted changes.** Typeward tests for these only once the fetch has brought something new. The message names the files. Commit or [discard them](#discard-the-changes-to-a-file), then pull again. Changes in the project's `.typeward` folder do not count.
- **A file in the way.** A pull never overwrites a file git does not track, not even one your `.gitignore` lists. The message names the file. Move or rename it, then pull again. This can be a file in `.typeward` too, if someone committed theirs.
- **A diverged branch.** Your branch and the remote have both moved, so the two need a merge. Merge with a git client outside Typeward, then come back.
- **An unfinished operation.** While a merge, a rebase, or something similar is open in another git client, Typeward does not pull, commit, or change branches. Finish or abort it there first.

### Open tabs after a pull or a branch switch

Typeward saves your open files before it pulls or switches branches, and then shows the new text in the tabs you have open. Your cursor stays where it was. The tab of a file that the other branch does not have closes. A switch you make in another git client reaches your open tabs too.

If you typed in a file while git replaced it, Typeward keeps your text and asks which version you want. See [Work with changes made outside Typeward](/projects/files-and-folders/#work-with-changes-made-outside-typeward).

## Check that it worked

A successful commit empties the **Staged** section. When the project has nothing left to show, the panel reads **Nothing has changed since the last commit.**

The branch chip in the top bar follows each git action you run in Typeward. After a command in a terminal it refreshes when the window regains focus, and otherwise roughly every 30 seconds. For an independent check, run `git status` in the project folder from a terminal.

## If it does not work

Every message in this table comes from Typeward's git, and the last column is the shortest way out.

| Message | Cause | What to do |
| --- | --- | --- |
| `no git identity configured; set user.name and user.email in your git config` | No `user.name` or `user.email` in your gitconfig | Set both with `git config --global`, then commit again |
| `only HTTPS git remotes are supported` | The remote is `ssh://`, `file://`, or another non-HTTPS scheme | Use the repository's HTTPS URL |
| `remote URL could not be parsed; use an https:// URL (scp-style user@host:path remotes are not supported)` | The URL is an scp-style remote such as `git@github.com:you/repo.git`, or is malformed | Rewrite it as `https://github.com/you/repo.git` |
| `no credentials for {host}; configure a git credential helper (e.g. Git Credential Manager) or embed a token in the remote URL` | Your gitconfig names no credential helper, or the helper holds nothing for that host | Configure a helper, authenticate once from the command line, or put a token in the URL |
| `authentication failed for {host}; check the credentials in your git credential helper` | Three attempts were rejected by the host | Update or delete the stored credential for that host, then retry. Expired tokens are the usual cause |
| `refusing to send credentials for {host} to a different host ({url})` | The repository is configured to contact a different host than the one that was validated, typically through a `pushurl` | Inspect `.git/config` before continuing. Treat it as suspicious in a repository you did not create |
| `This project has uncommitted changes: {files}. Commit or discard them, then pull again.` | Pull needs a project without uncommitted changes | Commit or discard the named files, then pull again |
| `Switching would overwrite changes that are not committed: {files}. Commit or discard them, then switch again.` | The other branch has a different version of a file you changed | Commit or discard the named files, then switch again |
| `You have commits that are on no branch, and switching would leave them behind. Create a branch to keep them, then switch.` | Another git client left the repository on a commit instead of a branch, and you committed there | Select **New branch…** in the branch menu |
| `No branch is checked out. Switch to a branch, then try again.` | Another git client left the repository on a commit instead of a branch | Select a branch in the branch menu |
| `"{file}" is stored with Git LFS. Restore it with a git client that supports it.` | The repository holds only a pointer to the file | Restore it with a git client that has Git LFS |
| `The repository in {folder} is set up to keep its files in another folder, so Typeward does not use it.` | The repository's own configuration sets `core.worktree` | Use another git client for this repository |
| `This would overwrite files that are not committed: {files}. Move or rename them, then try again.` | The remote added a file where you already have one of your own | Move or rename your file |
| `Your branch and the remote have both changed. Merge with a git client, then pull again.` | Local and remote have diverged | Merge with a git client outside Typeward, then continue in the app |
| `A {operation} is in progress in this repository. Finish or abort it with a git client, then try again.` | Another git client left a merge, rebase, or similar open | Finish or abort it there |
| `The remote has commits you do not have yet. Pull first, then push again.` | Someone else pushed to the branch | Pull, then push |
| `The remote refused the push: {reason}` | The server turned the branch down, often because it is protected | Follow the reason, or push to a branch you may write to |
| `The remote "{remote}" has no branch named "{branch}" to pull from.` | Your branch exists only on your computer | Push it first |
| `This repository has no remote named "origin". Add one with a git client, then try again.` | The repository is not connected to a server yet | In a terminal, run `git remote add origin <URL>` |
| `Could not save "{file}": {reason}` | A file with unsaved edits could not be written, so the git action stopped | Close whatever holds the file open, then try again |
| `destination already exists: {path}` | A folder of that name is already under your projects root | Pick a different project name, or remove the existing folder |
| `Cloned to {path}, but no LaTeX/Typst entry was found. Add a main.tex/main.typ, then open the folder.` | The clone succeeded but has no top-level `.tex` or `.typ` | Add one at the top level, then import the folder |
| `Your saved settings have not loaded yet. Select Retry in the notification, or restart Typeward, then try again.` | Typeward does not know your projects folder until the settings load | Do what the message says |
| `Could not derive a project name from the URL. Fill in Project name.` | The URL has no usable last path segment | Type a name into the **Project name** field |

## See also

- [Importing from Overleaf](/getting-started/import-from-overleaf/), for the git bridge and the zip route.
- [Version history](/projects/version-history/), for the local snapshots Typeward keeps outside git.
- [Troubleshooting](/troubleshooting/troubleshooting/), for compile and engine failures beyond git.
