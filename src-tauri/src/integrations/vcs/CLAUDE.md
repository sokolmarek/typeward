# Git

Desktop only. The rules of `src-tauri/CLAUDE.md` apply too.

- **Git rides on the user's own setup.** The identity comes from gitconfig (`repo.signature()`), the credentials from the user's credential helper. The app stores none. The callback refuses hosts that do not match and gives up after 3 attempts. HTTPS only.
- **Pull is fast-forward only and needs a clean worktree.** Its source is the configured upstream, else the branch of the same name on the remote, never `FETCH_HEAD`.
- **`fast_forward` checks the new tree out BEFORE it moves the branch.** A safe checkout compares against HEAD, so the other order leaves the old files in place, reports success, and the next commit reverts what was pulled.
- **`Remote::push` returns Ok when the server refuses a branch.** The `push_update_reference` callback turns a refusal into an error.
- **Stage and unstage take names literally.** libgit2's `add_all` and `reset_default` read them as globs.
- **Check a path from the webview before `Index::get_path` sees it**: it panics on `../x`. `history.rs` uses `document_path`.
- **`open_repo` refuses a repository whose `core.worktree` is another folder**, because a cloned config would aim every checkout there.
- **`git_restore_file` checks out into a `StagedDir`** (that applies filters and line endings) and lands it with `atomic_write`, never through a linked folder or onto a protected name.
- **A branch switch refuses** when it would overwrite a change, staged ones too, or leave commits on no branch.
- **Call `ensure_listable` before git2 compares two trees.** A few small objects can describe millions of files or paths of any length, and the list has every one.
- **Do not set a revwalk sorting**: libgit2 then reads the whole history before the first commit.
- **`.typeward` stays out through `.git/info/exclude`**, never through the user's `.gitignore`. `is_sidecar_path()` also filters it out of `git_status`, `ensure_clean_worktree` and `git_stage`. Keep both layers.
