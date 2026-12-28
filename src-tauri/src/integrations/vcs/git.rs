//! Local git via libgit2 (the `git2` crate).
//!
//! libgit2 is fully synchronous; every operation here runs inside
//! `tokio::task::spawn_blocking` so we don't park the tokio runtime
//! during long fetches or pushes. HTTPS credentials come from the
//! user's own git setup: the configured `credential.helper` (Git
//! Credential Manager on Windows, osxkeychain on macOS, etc.) resolved
//! via `Cred::credential_helper`. Commit identity likewise comes from
//! `user.name`/`user.email` in the user's gitconfig — the app stores
//! no git identity or credentials of its own.
//!
//! SSH transport is intentionally out of scope: keypair management is a
//! separate surface (agent forwarding, host verification, sometimes
//! hardware keys).
//!
//! The commands validate their input and then call plain functions over a
//! `Repository`, so the tests can drive those against a local bare remote,
//! which `validate_remote_url` would refuse.

use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use git2::{
    BranchType, CheckoutNotificationType, Commit, Config, Cred, CredentialType, ErrorCode,
    FetchOptions, IndexAddOption, ObjectType, Oid, PushOptions, RemoteCallbacks, Repository,
    RepositoryState, Signature, StatusOptions, Tree, build::CheckoutBuilder,
};
use serde::Serialize;
use thiserror::Error;
use url::Url;

#[derive(Debug, Error)]
pub enum GitError {
    #[error("repository at {0} could not be opened")]
    OpenFailed(String),
    #[error(
        "The repository in {0} is set up to keep its files in another folder, so Typeward does \
         not use it."
    )]
    ForeignWorktree(String),
    #[error("{0}")]
    Git(String),
    #[error("io error: {0}")]
    Io(String),
    #[error("invalid path: {0}")]
    InvalidPath(String),
    /// The whole message, for what the user asked and cannot have.
    #[error("{0}")]
    Refused(String),
    #[error("background task failed: {0}")]
    Join(String),
    #[error("no git identity configured; set user.name and user.email in your git config")]
    NoSignature,
    #[error("This project has uncommitted changes: {0}. Commit or discard them, then pull again.")]
    DirtyWorktree(String),
    #[error(
        "This would overwrite files that are not committed: {0}. Move or rename them, then try \
         again."
    )]
    WouldOverwrite(String),
    #[error(
        "Switching would overwrite changes that are not committed: {0}. Commit or discard them, \
         then switch again."
    )]
    SwitchWouldOverwrite(String),
    #[error(
        "You have commits that are on no branch, and switching would leave them behind. Create a \
         branch to keep them, then switch."
    )]
    CommitsOnNoBranch,
    #[error("There is no branch named \"{0}\".")]
    NoSuchBranch(String),
    #[error("There is already a branch named \"{0}\".")]
    BranchExists(String),
    #[error("\"{0}\" cannot be the name of a branch. Use letters, digits, dashes and slashes.")]
    InvalidBranchName(String),
    #[error("Make a first commit before you create a branch.")]
    NothingToBranchFrom,
    #[error("The commit {0} is not in this repository.")]
    NoSuchCommit(String),
    #[error("\"{0}\" does not exist in that version.")]
    NotInVersion(String),
    #[error("\"{0}\" is a link or a folder, not a file, so it was left as it is.")]
    NotAFile(String),
    #[error("\"{0}\" is too large to restore here. Restore it with a git client.")]
    TooLargeToRestore(String),
    #[error("This changes more files than Typeward can list. Use a git client for it.")]
    TooManyChanges,
    #[error("\"{0}\" is stored with Git LFS. Restore it with a git client that supports it.")]
    StoredWithLfs(String),
    #[error(
        "Your branch and the remote have both changed. Merge with a git client, then pull again."
    )]
    Diverged,
    #[error(
        "A {0} is in progress in this repository. Finish or abort it with a git client, then try \
         again."
    )]
    OperationInProgress(&'static str),
    #[error("No branch is checked out. Switch to a branch, then try again.")]
    DetachedHead,
    #[error("This repository has no commits yet. Commit your work, then push.")]
    NothingToPush,
    #[error(
        "This repository has no remote named \"{0}\". Add one with a git client, then try again."
    )]
    NoRemote(String),
    #[error("The remote \"{remote}\" has no branch named \"{branch}\" to pull from.")]
    NoRemoteBranch { remote: String, branch: String },
    #[error("The remote has commits you do not have yet. Pull first, then push again.")]
    PushBehind,
    #[error("The remote refused the push: {0}")]
    PushRefused(String),
}

impl From<git2::Error> for GitError {
    fn from(value: git2::Error) -> Self {
        Self::Git(value.message().to_string())
    }
}

impl From<std::io::Error> for GitError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value.to_string())
    }
}

// ----- Wire types --------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    pub path: String,
    /// "added" | "modified" | "deleted" | "renamed" | "typechange" | "none".
    pub staged: &'static str,
    pub unstaged: &'static str,
    /// `true` if `unstaged` is `"none"` and `staged` is also `"none"` (file is
    /// not tracked in HEAD); used by the UI to render the "U" badge.
    pub untracked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranch {
    pub name: String,
    pub is_head: bool,
    /// Set for a branch that is on a remote only, for example "origin/review".
    /// Switching to it creates the local one.
    pub remote: Option<String>,
    /// Unix epoch seconds of its last commit.
    pub last_commit: Option<i64>,
}

/// Files a change of branch wrote and deleted, relative to the repository.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChangedFiles {
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSummary {
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    /// The commit HEAD is at, or None before the first one.
    pub head: Option<String>,
    pub files: Vec<GitFileStatus>,
    /// Changed files that are not in `files`.
    pub more: usize,
}

/// A folder of thousands of files nobody meant to track would otherwise make
/// every status an enormous list, and the panel asks for one every two seconds.
const MAX_STATUS_FILES: usize = 500;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFetchResult {
    pub remote: String,
    /// Branches and tags that moved or appeared.
    pub updated: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPullResult {
    /// The branch pulled from, for example "origin/main".
    pub upstream: String,
    /// Commits the branch moved forward by; 0 means it was already up to date.
    pub commits: usize,
    /// Files the pull wrote and deleted, relative to the repository.
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPushResult {
    /// The branch pushed to, for example "origin/main".
    pub upstream: String,
    /// True when the push created the branch on the remote.
    pub created: bool,
    /// Commits sent to an existing branch; 0 means it was already up to date.
    pub commits: usize,
}

// ----- Helpers -----------------------------------------------------------

fn open_repo(path: &Path) -> Result<Repository, GitError> {
    let repo = Repository::open(path)
        .map_err(|_| GitError::OpenFailed(path.to_string_lossy().into_owned()))?;
    // `core.worktree` in the repository's own config can name any folder, and a
    // pull or a change of branch writes there. The config comes with the project.
    if let Some(workdir) = repo.workdir()
        && workdir.canonicalize()? != path.canonicalize()?
    {
        return Err(GitError::ForeignWorktree(
            path.to_string_lossy().into_owned(),
        ));
    }
    // Any git operation on a repo is also our chance to guarantee the sidecar
    // is excluded — covers repos opened/initialized outside Typeward too.
    crate::project::ensure_sidecar_git_excluded(path);
    Ok(repo)
}

/// Run `work` on the repository of an opened project, off the async runtime.
pub(super) async fn with_repo<T: Send + 'static>(
    repo_path: String,
    work: impl FnOnce(&Repository, &Path) -> Result<T, GitError> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(move || {
        let path = validate_repo_path(&repo_path)?;
        work(&open_repo(&path)?, &path)
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

/// Git-relative path check: is this path inside Typeward's `.typeward/` sidecar?
/// Matches the first path segment case-insensitively, mirroring the cloud
/// engine's `normalizeRemoteRelPath` guard. Used to keep snapshots / build
/// output / review comments / project.json out of status, the clean-worktree
/// check, and stage-all.
pub(super) fn is_sidecar_path(rel: &str) -> bool {
    rel.replace('\\', "/")
        .split('/')
        .next()
        .map(|seg| seg.eq_ignore_ascii_case(".typeward"))
        .unwrap_or(false)
}

/// Existing-repo operations: the repo must be a project the user opened.
/// Webview XSS == arbitrary IPC, so a bare "absolute path" check would let a
/// compromised renderer run git against any repo on disk. Routes through the
/// canonical `project::require_registered_root` gate.
fn validate_repo_path(repo_path: &str) -> Result<PathBuf, GitError> {
    let path = PathBuf::from(repo_path);
    if !path.is_absolute() {
        return Err(GitError::InvalidPath(repo_path.to_string()));
    }
    crate::project::require_registered_root(&path)
        .map_err(|_| GitError::InvalidPath(repo_path.to_string()))?;
    Ok(path)
}

/// Clone / init destinations don't exist as projects yet, so accept either an
/// already-opened root or a brand-new path under the configured projects root.
/// This stops `git_clone` / `git_init` from writing a repo anywhere on disk.
fn validate_new_repo_path(repo_path: &str) -> Result<PathBuf, GitError> {
    let path = PathBuf::from(repo_path);
    if !path.is_absolute() {
        return Err(GitError::InvalidPath(repo_path.to_string()));
    }
    crate::project::require_new_or_registered_root(&path)
        .map_err(|_| GitError::InvalidPath(repo_path.to_string()))?;
    Ok(path)
}

fn classify(status: git2::Status) -> (&'static str, &'static str, bool) {
    let untracked =
        status.contains(git2::Status::WT_NEW) && !status.contains(git2::Status::INDEX_NEW);

    let staged = if status.contains(git2::Status::INDEX_NEW) {
        "added"
    } else if status.contains(git2::Status::INDEX_MODIFIED) {
        "modified"
    } else if status.contains(git2::Status::INDEX_DELETED) {
        "deleted"
    } else if status.contains(git2::Status::INDEX_RENAMED) {
        "renamed"
    } else if status.contains(git2::Status::INDEX_TYPECHANGE) {
        "typechange"
    } else {
        "none"
    };

    let unstaged = if status.contains(git2::Status::WT_NEW) {
        "added"
    } else if status.contains(git2::Status::WT_MODIFIED) {
        "modified"
    } else if status.contains(git2::Status::WT_DELETED) {
        "deleted"
    } else if status.contains(git2::Status::WT_RENAMED) {
        "renamed"
    } else if status.contains(git2::Status::WT_TYPECHANGE) {
        "typechange"
    } else {
        "none"
    };

    (staged, unstaged, untracked)
}

/// Commit identity comes from the repo / global gitconfig
/// (`user.name` + `user.email`) — the app never supplies one.
fn signature(repo: &Repository) -> Result<Signature<'_>, GitError> {
    repo.signature().map_err(|_| GitError::NoSignature)
}

/// "a.tex, b.tex, c.tex and 4 more", so an error can say which files it means
/// without filling the panel.
fn name_files(mut paths: Vec<String>) -> String {
    const SHOWN: usize = 3;
    paths.sort();
    paths.dedup();
    let rest = paths.len().saturating_sub(SHOWN);
    paths.truncate(SHOWN);
    let shown = paths.join(", ");
    if rest > 0 {
        format!("{shown} and {rest} more")
    } else {
        shown
    }
}

fn ensure_clean_worktree(repo: &Repository) -> Result<(), GitError> {
    let mut opts = StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true);
    let statuses = repo.statuses(Some(&mut opts))?;
    let dirty: Vec<String> = statuses
        .iter()
        .filter(|entry| entry.status() != git2::Status::CURRENT)
        .map(|entry| String::from_utf8_lossy(entry.path_bytes()).into_owned())
        // Typeward's own sidecar must never block a pull.
        .filter(|path| !is_sidecar_path(path))
        .collect();
    if dirty.is_empty() {
        Ok(())
    } else {
        Err(GitError::DirtyWorktree(name_files(dirty)))
    }
}

/// Refuse while another client has a merge, rebase or similar open. A commit
/// made then would record HEAD as its only parent, which silently drops the
/// other side of the merge from history.
fn ensure_no_operation_in_progress(repo: &Repository) -> Result<(), GitError> {
    let name = match repo.state() {
        RepositoryState::Clean => return Ok(()),
        RepositoryState::Merge => "merge",
        RepositoryState::Revert | RepositoryState::RevertSequence => "revert",
        RepositoryState::CherryPick | RepositoryState::CherryPickSequence => "cherry-pick",
        RepositoryState::Bisect => "bisect",
        RepositoryState::Rebase
        | RepositoryState::RebaseInteractive
        | RepositoryState::RebaseMerge
        | RepositoryState::ApplyMailboxOrRebase => "rebase",
        RepositoryState::ApplyMailbox => "patch series",
    };
    Err(GitError::OperationInProgress(name))
}

/// The full ref name HEAD points at. Reads the symbolic ref instead of
/// resolving it, so it also answers before the first commit.
fn head_ref(repo: &Repository) -> Result<String, GitError> {
    let head = repo.find_reference("HEAD")?;
    match head.symbolic_target()? {
        Some(name) if name.starts_with("refs/heads/") => Ok(name.to_string()),
        _ => Err(GitError::DetachedHead),
    }
}

fn head_branch(repo: &Repository) -> Result<String, GitError> {
    Ok(head_ref(repo)?["refs/heads/".len()..].to_string())
}

/// The commit HEAD resolves to, or None before the first commit.
pub(super) fn head_commit(repo: &Repository) -> Result<Option<git2::Commit<'_>>, GitError> {
    match repo.head() {
        Ok(head) => Ok(Some(head.peel_to_commit()?)),
        Err(e) if e.code() == ErrorCode::UnbornBranch => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// The remote the current branch tracks, else `origin`.
fn tracked_remote(repo: &Repository) -> String {
    head_ref(repo)
        .ok()
        .and_then(|name| repo.branch_upstream_remote(&name).ok())
        .and_then(|buf| buf.as_str().ok().map(str::to_string))
        // "." means the branch tracks another local branch.
        .filter(|name| name != ".")
        .unwrap_or_else(|| "origin".to_string())
}

fn find_remote<'r>(repo: &'r Repository, name: &str) -> Result<git2::Remote<'r>, GitError> {
    repo.find_remote(name).map_err(|e| match e.code() {
        ErrorCode::NotFound => GitError::NoRemote(name.to_string()),
        _ => e.into(),
    })
}

fn branch_ahead_behind(
    repo: &Repository,
    local: &git2::Branch,
) -> Result<(Option<String>, usize, usize), GitError> {
    let upstream = match local.upstream() {
        Ok(u) => u,
        Err(e) if e.code() == ErrorCode::NotFound => return Ok((None, 0, 0)),
        Err(e) => return Err(e.into()),
    };
    let upstream_name = upstream.name().ok().map(|s| s.to_string());

    let local_oid = local.get().target().unwrap_or(git2::Oid::ZERO_SHA1);
    let upstream_oid = upstream.get().target().unwrap_or(git2::Oid::ZERO_SHA1);
    let (ahead, behind) = repo.graph_ahead_behind(local_oid, upstream_oid)?;
    Ok((upstream_name, ahead, behind))
}

fn host_of(remote_url: &str) -> Option<String> {
    Url::parse(remote_url)
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_string()))
}

fn validate_remote_url(remote_url: &str) -> Result<(), GitError> {
    // Static message on purpose: the URL may embed a token (the documented
    // credential fallback), and error strings reach toasts and the console.
    let parsed = Url::parse(remote_url).map_err(|_| {
        GitError::Refused(
            "remote URL could not be parsed; use an https:// URL (scp-style user@host:path \
             remotes are not supported)"
                .into(),
        )
    })?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err(GitError::Refused(
            "only HTTPS git remotes are supported".into(),
        ));
    }
    Ok(())
}

fn build_callbacks(remote_url: String) -> RemoteCallbacks<'static> {
    let mut cb = RemoteCallbacks::new();
    let host = host_of(&remote_url);
    // libgit2 re-invokes the callback after a rejected attempt; the helper
    // would hand back the same credentials forever, so cap the retries.
    let mut attempts = 0u32;
    cb.credentials(move |url, username_from_url, allowed| {
        if !allowed.intersects(CredentialType::USER_PASS_PLAINTEXT) {
            return Err(git2::Error::from_str(
                "only HTTPS user/password credentials are supported",
            ));
        }
        let host = host
            .clone()
            .ok_or_else(|| git2::Error::from_str("could not parse host from remote URL"))?;
        // Only authenticate against the host we validated up front. A
        // repository's `.git/config` is attacker-controlled content (cloned
        // repo, imported Overleaf zip), and libgit2 connects to `pushurl`
        // when one is set — so a config naming a benign `url` and a hostile
        // `pushurl` would otherwise coax the user's credential helper into
        // handing that host the credentials stored for the benign one.
        match host_of(url) {
            Some(actual) if actual == host => {}
            _ => {
                return Err(git2::Error::from_str(&format!(
                    "refusing to send credentials for {host} to a different host ({url})"
                )));
            }
        }
        attempts += 1;
        if attempts > 3 {
            return Err(git2::Error::from_str(&format!(
                "authentication failed for {host}; check the credentials in your git credential helper"
            )));
        }
        // The user's own git setup is the only credential source: whatever
        // `credential.helper` their gitconfig names (Git Credential Manager,
        // osxkeychain, store, …). GCM can even prompt interactively.
        //
        // open_default() reads ONLY the trusted global/XDG/system gitconfig —
        // never the repo-local `.git/config`, which is attacker-controlled for
        // cloned/imported projects (same threat as the pushurl check above).
        // git2 EXECUTES `credential.helper` values (`!cmd` via `sh -c`,
        // absolute paths spawned directly), so switching to `repo.config()`
        // to honor repo-specific helpers would hand project content arbitrary
        // code execution. Don't.
        let config = Config::open_default()
            .map_err(|e| git2::Error::from_str(&format!("could not open git config: {e}")))?;
        Cred::credential_helper(&config, url, username_from_url).map_err(|_| {
            git2::Error::from_str(&format!(
                "no credentials for {host}; configure a git credential helper (e.g. Git \
                 Credential Manager) or embed a token in the remote URL"
            ))
        })
    });
    cb
}

/// Callbacks for fetching from a configured remote, after checking its URL.
fn fetch_callbacks(
    repo: &Repository,
    remote_name: &str,
) -> Result<RemoteCallbacks<'static>, GitError> {
    let url = find_remote(repo, remote_name)?
        .url()
        .unwrap_or("")
        .to_string();
    validate_remote_url(&url)?;
    Ok(build_callbacks(url))
}

// ----- Operations --------------------------------------------------------

pub(super) fn stage_all(repo: &Repository) -> Result<(), GitError> {
    let mut index = repo.index()?;
    let mut skip = |path: &Path, _matched: &[u8]| -> i32 {
        let name = path.to_string_lossy();
        // The slash marks a folder that is a repository of its own. Adding it
        // would fail the whole call, and it stays listed for the user to stage.
        i32::from(is_sidecar_path(&name) || name.ends_with('/'))
    };
    index.add_all(["*"], IndexAddOption::DEFAULT, Some(&mut skip))?;
    index.write()?;
    Ok(())
}

/// The path as the index has it. Status lists a folder that is a repository of
/// its own with a slash at the end, which the index refuses.
fn index_path(name: &str) -> &Path {
    Path::new(name.trim_end_matches('/'))
}

/// True when a folder on the way to `rel` is a symlink or a junction.
pub(super) fn has_linked_parent(workdir: &Path, rel: &Path) -> bool {
    rel.ancestors()
        .skip(1)
        .filter(|parent| !parent.as_os_str().is_empty())
        .any(|parent| {
            workdir
                .join(parent)
                .symlink_metadata()
                .is_ok_and(|meta| meta.file_type().is_symlink())
        })
}

/// Stage exactly these files. `Index::add_all` would read each name as a glob
/// pattern, so `fig[1].tex` also staged `fig1.tex`; `add_path` takes it
/// literally.
pub(super) fn stage_paths(repo: &Repository, paths: &[String]) -> Result<(), GitError> {
    let workdir = repo
        .workdir()
        .ok_or_else(|| GitError::Refused("this repository has no working folder".into()))?;
    let mut index = repo.index()?;
    for name in paths {
        if is_sidecar_path(name) {
            continue;
        }
        let rel = index_path(name);
        if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
            return Err(GitError::InvalidPath(name.clone()));
        }
        let on_disk = workdir.join(rel);
        let is_file = match on_disk.symlink_metadata() {
            // The path leads out of the repository, and git tracks only the
            // link itself. libgit2 would store the content behind it.
            Ok(_) if has_linked_parent(workdir, rel) => false,
            // A folder counts only when it is a repository of its own. Any
            // other folder here has taken the place of a deleted file.
            Ok(meta) => !meta.is_dir() || on_disk.join(".git").exists(),
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::NotFound
                        // The parent folder was replaced by a file.
                        | ErrorKind::NotADirectory
                        // Tracked elsewhere under a name this OS cannot store.
                        | ErrorKind::InvalidFilename
                ) =>
            {
                false
            }
            Err(e) => return Err(e.into()),
        };
        if is_file {
            index.add_path(rel)?;
        } else {
            index.remove_path(rel)?;
        }
    }
    index.write()?;
    Ok(())
}

/// Put the index entry of exactly these files back to what HEAD has.
/// `Repository::reset_default` has the same glob problem as `add_all`.
fn unstage_paths(repo: &Repository, paths: &[String]) -> Result<(), GitError> {
    let head_tree = head_commit(repo)?.map(|c| c.tree()).transpose()?;
    let mut index = repo.index()?;
    for name in paths {
        let rel = index_path(name);
        let entry = match head_tree.as_ref().map(|tree| tree.get_path(rel)) {
            // A folder in HEAD: this file took its place, so HEAD lacks it.
            Some(Ok(entry)) if entry.kind() == Some(ObjectType::Tree) => None,
            Some(Ok(entry)) => Some(entry),
            Some(Err(e)) if e.code() != ErrorCode::NotFound => return Err(e.into()),
            _ => None,
        };
        match entry {
            Some(entry) => index.add(&git2::IndexEntry {
                ctime: git2::IndexTime::new(0, 0),
                mtime: git2::IndexTime::new(0, 0),
                dev: 0,
                ino: 0,
                mode: entry.filemode() as u32,
                uid: 0,
                gid: 0,
                file_size: 0,
                id: entry.id(),
                flags: 0,
                flags_extended: 0,
                path: name.trim_end_matches('/').as_bytes().to_vec(),
            })?,
            None => index.remove_path(rel)?,
        }
    }
    index.write()?;
    Ok(())
}

fn commit_index(repo: &Repository, message: &str) -> Result<Oid, GitError> {
    ensure_no_operation_in_progress(repo)?;
    let sig = signature(repo)?;
    let mut index = repo.index()?;
    let tree = repo.find_tree(index.write_tree()?)?;
    let parent = head_commit(repo)?;
    let parents: Vec<&git2::Commit> = parent.iter().collect();
    Ok(repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &parents)?)
}

fn fetch_remote(
    repo: &Repository,
    remote_name: &str,
    callbacks: RemoteCallbacks<'static>,
) -> Result<GitFetchResult, GitError> {
    let mut remote = find_remote(repo, remote_name)?;
    let updated = Cell::new(0);
    let mut callbacks: RemoteCallbacks = callbacks;
    callbacks.update_tips(|_name, _old, _new| {
        updated.set(updated.get() + 1);
        true
    });
    let mut opts = FetchOptions::new();
    opts.remote_callbacks(callbacks);
    remote.fetch::<&str>(&[], Some(&mut opts), None)?;
    drop(opts);
    Ok(GitFetchResult {
        remote: remote_name.to_string(),
        updated: updated.get(),
    })
}

/// The remote-tracking branch to pull from: the configured upstream, else the
/// branch of the same name on `remote_name`. Never `FETCH_HEAD`, whose first
/// line is an unrelated branch when nothing is tracked.
fn pull_source<'r>(
    repo: &'r Repository,
    remote_name: &str,
) -> Result<git2::Reference<'r>, GitError> {
    let head = head_ref(repo)?;
    let source = match repo.branch_upstream_name(&head) {
        Ok(name) => name.as_str()?.to_string(),
        Err(e) if e.code() == ErrorCode::NotFound => {
            format!("refs/remotes/{remote_name}/{}", head_branch(repo)?)
        }
        Err(e) => return Err(e.into()),
    };
    repo.find_reference(&source).map_err(|e| match e.code() {
        ErrorCode::NotFound => GitError::NoRemoteBranch {
            remote: remote_name.to_string(),
            branch: source
                .strip_prefix(&format!("refs/remotes/{remote_name}/"))
                .unwrap_or(&source)
                .to_string(),
        },
        _ => e.into(),
    })
}

/// Bring the current branch up to what the last fetch brought in.
///
/// Fast-forward only: a merge needs a conflict-resolution surface the app does
/// not have.
fn merge_fetched(repo: &Repository, remote_name: &str) -> Result<GitPullResult, GitError> {
    let source = pull_source(repo, remote_name)?;
    let upstream = source.shorthand()?.to_string();
    let target = source.peel_to_commit()?.id();
    let (ahead, behind) = match head_commit(repo)? {
        Some(local) => repo.graph_ahead_behind(local.id(), target)?,
        None => {
            let mut walk = repo.revwalk()?;
            walk.push(target)?;
            (0, walk.count())
        }
    };
    let mut files = GitChangedFiles::default();
    if behind > 0 {
        if ahead > 0 {
            return Err(GitError::Diverged);
        }
        let before = head_commit(repo)?.map(|c| c.tree()).transpose()?;
        files = changed_files(repo, before.as_ref(), &repo.find_commit(target)?.tree()?)?;
        fast_forward(repo, target)?;
    }
    Ok(GitPullResult {
        upstream,
        commits: behind,
        changed: files.changed,
        removed: files.removed,
    })
}

/// More files than any document has.
const MAX_CHANGES: usize = 100_000;
/// Entries of the folders that differ, with the ones that are the same.
const MAX_ENTRIES_SEEN: usize = 2_000_000;
/// No checkout could write a longer one.
const MAX_PATH_BYTES: usize = 4 * 1024;
const MAX_PATHS_BYTES: usize = 64 * 1024 * 1024;

/// Stops before git2 lists what differs between two trees when that is too much.
/// A folder can stand in a tree any number of times, so a few small objects can
/// describe millions of files, and the list has every one of them with its whole
/// path. The check has to stay cheap itself: it holds two folders at a time.
pub(super) fn ensure_listable(
    repo: &Repository,
    before: Option<&Tree>,
    after: &Tree,
) -> Result<(), GitError> {
    let folder =
        |entry: &git2::TreeEntry| (entry.kind() == Some(ObjectType::Tree)).then(|| entry.id());
    let load = |id: Option<Oid>| id.map(|id| repo.find_tree(id)).transpose();
    let twin = |tree: &Option<Tree>, entry: &git2::TreeEntry| {
        tree.as_ref()?
            .get_name_bytes(entry.name_bytes())
            .map(|twin| twin.to_owned())
    };
    let (mut seen, mut found, mut paths_bytes) = (0, 0, 0);
    let mut open = vec![(before.map(Tree::id), Some(after.id()), 0)];
    while let Some((before, after, path_bytes)) = open.pop() {
        let (before, after) = (load(before)?, load(after)?);
        seen += [&before, &after]
            .into_iter()
            .flatten()
            .map(Tree::len)
            .sum::<usize>();
        if seen > MAX_ENTRIES_SEEN {
            return Err(GitError::TooManyChanges);
        }
        let mut differs = |entry: &git2::TreeEntry, old: Option<Oid>, new: Option<Oid>| {
            let path_bytes = path_bytes + 1 + entry.name_bytes().len();
            found += 1;
            paths_bytes += path_bytes;
            if found > MAX_CHANGES || path_bytes > MAX_PATH_BYTES || paths_bytes > MAX_PATHS_BYTES {
                return Err(GitError::TooManyChanges);
            }
            if old.is_some() || new.is_some() {
                open.push((old, new, path_bytes));
            }
            Ok(())
        };
        for entry in after.iter().flatten() {
            match twin(&before, &entry) {
                Some(old) if old.id() == entry.id() && old.filemode() == entry.filemode() => {}
                old => differs(&entry, old.as_ref().and_then(folder), folder(&entry))?,
            }
        }
        for entry in before.iter().flatten() {
            if twin(&after, &entry).is_none() {
                differs(&entry, folder(&entry), None)?;
            }
        }
    }
    Ok(())
}

/// What a checkout that goes from `before` to `after` does to the files.
fn changed_files(
    repo: &Repository,
    before: Option<&Tree>,
    after: &Tree,
) -> Result<GitChangedFiles, GitError> {
    ensure_listable(repo, before, after)?;
    let mut files = GitChangedFiles::default();
    let diff = repo.diff_tree_to_tree(before, Some(after), None)?;
    for delta in diff.deltas() {
        let list = if delta.status() == git2::Delta::Deleted {
            &mut files.removed
        } else {
            &mut files.changed
        };
        if let Some(path) = delta.new_file().path().and_then(Path::to_str) {
            list.push(path.to_string());
        }
    }
    Ok(files)
}

/// Move the current branch and the files on disk to `target`, a descendant of
/// HEAD. On any failure the branch, the index and the files stay as they were.
///
/// The files must be written BEFORE the branch moves. A safe checkout compares
/// the files with HEAD, so once HEAD is the new commit every file still at the
/// old version looks like a local edit and is left alone: the pull "succeeds",
/// and the next commit reverts everything it brought.
fn fast_forward(repo: &Repository, target: Oid) -> Result<(), GitError> {
    ensure_no_operation_in_progress(repo)?;
    ensure_clean_worktree(repo)?;
    let branch = head_ref(repo)?;
    let old_tree = match head_commit(repo)? {
        Some(commit) => commit.tree()?,
        None => repo.find_tree(repo.treebuilder(None)?.write()?)?,
    };
    let commit = repo.find_commit(target)?;
    switch_files(repo, &old_tree, &commit, || {
        move_branch(repo, &branch, target)
    })
}

/// Write the files of `commit`, then run `move_head`. Stops before the first
/// write when a local file is in the way, and puts the files back when a later
/// step fails.
fn switch_files(
    repo: &Repository,
    old_tree: &Tree,
    commit: &Commit,
    move_head: impl FnOnce() -> Result<(), git2::Error>,
) -> Result<(), GitError> {
    let blocked = RefCell::new(Vec::new());
    let mut checkout = CheckoutBuilder::new();
    checkout
        .safe()
        // Git treats an ignored file as disposable. It may still be the only
        // copy of someone's notes, so make it a conflict like any other.
        .overwrite_ignored(false)
        .notify_on(CheckoutNotificationType::CONFLICT)
        .notify(|_, path, _, _, _| {
            if let Some(path) = path {
                blocked
                    .borrow_mut()
                    .push(path.to_string_lossy().into_owned());
            }
            true
        });
    let written = repo.checkout_tree(commit.as_object(), Some(&mut checkout));
    drop(checkout);
    match written {
        // Conflicts are found before the first write.
        Err(e) if e.code() == ErrorCode::Conflict => {
            Err(GitError::WouldOverwrite(name_files(blocked.into_inner())))
        }
        written => written.and_then(|()| move_head()).map_err(|e| {
            // Report the cause, not a second failure while undoing it.
            if let Ok(tree) = commit.tree() {
                let _ = undo_checkout(repo, old_tree, &tree);
            }
            e.into()
        }),
    }
}

fn move_branch(repo: &Repository, branch: &str, target: Oid) -> Result<(), git2::Error> {
    const REASON: &str = "pull: Fast-forward";
    match repo.find_reference(branch) {
        Ok(mut reference) => reference.set_target(target, REASON).map(drop)?,
        Err(e) if e.code() == ErrorCode::NotFound => {
            repo.reference(branch, target, false, REASON).map(drop)?;
        }
        Err(e) => return Err(e),
    }
    repo.set_head(branch)
}

/// Put back the files a stopped checkout already replaced (a file held open by
/// another program is enough to stop one). Forcing is safe here: only paths that
/// differ between the two trees are touched, and the checkout stops before its
/// first write when one of those has local changes. `repo.index()` still knows the files the checkout added, so they
/// are removed as tracked files and nothing untracked is.
fn undo_checkout(repo: &Repository, old: &Tree, new: &Tree) -> Result<(), git2::Error> {
    let diff = repo.diff_tree_to_tree(Some(old), Some(new), None)?;
    let mut checkout = CheckoutBuilder::new();
    checkout.force().disable_pathspec_match(true);
    for delta in diff.deltas() {
        if let Some(path) = delta.new_file().path().or(delta.old_file().path()) {
            checkout.path(path)?;
        }
    }
    repo.checkout_tree(old.as_object(), Some(&mut checkout))
}

/// How many branches a list has at most: a remote can have thousands.
const MAX_BRANCHES: usize = 200;

/// The branches to switch to: the current one, the local ones, then those that
/// are on a remote only. The most recently used come first.
fn list_branches(repo: &Repository) -> Result<Vec<GitBranch>, GitError> {
    let last_commit =
        |branch: &git2::Branch| Some(branch.get().peel_to_commit().ok()?.time().seconds());
    let head = head_branch(repo).ok();
    let mut out = Vec::new();
    // Remote branches somebody already works on here, under whatever name.
    let mut tracked = HashSet::new();
    for entry in repo.branches(Some(BranchType::Local))? {
        let (branch, _) = entry?;
        // A branch name that is not UTF-8 cannot be shown or passed back
        // over IPC; skip it rather than failing the whole list.
        let Ok(name) = branch.name().map(str::to_string) else {
            continue;
        };
        if let Ok(upstream) = branch.upstream()
            && let Ok(name) = upstream.name()
        {
            tracked.insert(name.to_string());
        }
        out.push(GitBranch {
            is_head: head.as_ref() == Some(&name),
            remote: None,
            last_commit: last_commit(&branch),
            name,
        });
    }
    let local: HashSet<String> = out.iter().map(|b| b.name.clone()).collect();
    for entry in repo.branches(Some(BranchType::Remote))? {
        let (branch, _) = entry?;
        // `origin/HEAD` is a pointer to another entry of this list.
        if branch.get().kind() == Some(git2::ReferenceType::Symbolic) {
            continue;
        }
        let Some((full, name)) = branch.name().ok().and_then(|full| {
            let remote = repo
                .branch_remote_name(&format!("refs/remotes/{full}"))
                .ok()?;
            let name = full
                .strip_prefix(remote.as_str().ok()?)?
                .strip_prefix('/')?;
            Some((full.to_string(), name.to_string()))
        }) else {
            continue;
        };
        if tracked.contains(&full) || local.contains(&name) {
            continue;
        }
        out.push(GitBranch {
            is_head: false,
            last_commit: last_commit(&branch),
            remote: Some(full),
            name,
        });
    }
    out.sort_by_key(|b| {
        (
            !b.is_head,
            b.remote.is_some(),
            std::cmp::Reverse(b.last_commit),
        )
    });
    out.truncate(MAX_BRANCHES);
    Ok(out)
}

fn create_branch(repo: &Repository, name: &str) -> Result<(), GitError> {
    ensure_no_operation_in_progress(repo)?;
    if !git2::Branch::name_is_valid(name).unwrap_or(false) {
        return Err(GitError::InvalidBranchName(name.to_string()));
    }
    let Some(head) = head_commit(repo)? else {
        return Err(GitError::NothingToBranchFrom);
    };
    match repo.branch(name, &head, false) {
        Ok(_) => Ok(()),
        Err(e) if e.code() == ErrorCode::Exists => Err(GitError::BranchExists(name.to_string())),
        Err(e) => Err(e.into()),
    }
}

fn switch_branch(
    repo: &Repository,
    name: &str,
    track: Option<&str>,
) -> Result<GitChangedFiles, GitError> {
    let missing = |e: git2::Error| match e.code() {
        ErrorCode::NotFound | ErrorCode::InvalidSpec => GitError::NoSuchBranch(name.to_string()),
        _ => e.into(),
    };
    match (repo.find_branch(name, BranchType::Local), track) {
        (Ok(_), _) => checkout_branch(repo, name),
        (Err(e), Some(track)) if e.code() == ErrorCode::NotFound => {
            let theirs = repo
                .find_branch(track, BranchType::Remote)
                .map_err(missing)?;
            let mut mine = repo.branch(name, &theirs.get().peel_to_commit()?, false)?;
            let switched = mine
                .set_upstream(Some(track))
                .map_err(GitError::from)
                .and_then(|()| checkout_branch(repo, name));
            if switched.is_err() {
                // It would look like a branch the user made.
                let _ = mine.delete();
            }
            switched
        }
        (Err(e), _) => Err(missing(e)),
    }
}

/// Uncommitted changes stay as they are and come along, like in git itself. A
/// file that has some and also differs between the branches stops the switch
/// before anything is written.
fn checkout_branch(repo: &Repository, name: &str) -> Result<GitChangedFiles, GitError> {
    ensure_no_operation_in_progress(repo)?;
    ensure_head_is_on_a_branch(repo)?;
    let refname = format!("refs/heads/{name}");
    let target = repo.find_reference(&refname)?.peel_to_commit()?;
    let head = head_commit(repo)?.map(|c| c.tree()).transpose()?;
    let new_tree = target.tree()?;
    let files = changed_files(repo, head.as_ref(), &new_tree)?;
    ensure_staged_changes_survive(repo, head.as_ref(), &new_tree, &files)?;
    let old_tree = match head {
        Some(tree) => tree,
        None => repo.find_tree(repo.treebuilder(None)?.write()?)?,
    };
    switch_files(repo, &old_tree, &target, || repo.set_head(&refname)).map_err(|e| match e {
        GitError::WouldOverwrite(files) => GitError::SwitchWouldOverwrite(files),
        e => e,
    })?;
    Ok(files)
}

/// A checkout looks at the files on disk only. A change that is staged but was
/// taken back on disk has its one copy in the index, and would be replaced
/// there without a word.
fn ensure_staged_changes_survive(
    repo: &Repository,
    head: Option<&Tree>,
    new_tree: &Tree,
    files: &GitChangedFiles,
) -> Result<(), GitError> {
    let replaced: HashSet<&str> = files
        .changed
        .iter()
        .chain(&files.removed)
        .map(String::as_str)
        .collect();
    let index = repo.index()?;
    let lost: Vec<String> = repo
        .diff_tree_to_index(head, Some(&index), None)?
        .deltas()
        .filter_map(|delta| {
            let path = delta.new_file().path().or(delta.old_file().path())?;
            let name = path.to_str().filter(|name| replaced.contains(name))?;
            // Both already agree on the new text.
            let wanted = new_tree.get_path(path).ok().map(|entry| entry.id());
            let staged = index.get_path(path, 0).map(|entry| entry.id);
            (staged != wanted).then(|| name.to_string())
        })
        .collect();
    if lost.is_empty() {
        Ok(())
    } else {
        Err(GitError::SwitchWouldOverwrite(name_files(lost)))
    }
}

/// Commits made while no branch was checked out can only be found through HEAD.
fn ensure_head_is_on_a_branch(repo: &Repository) -> Result<(), GitError> {
    if !repo.head_detached()? {
        return Ok(());
    }
    let mut walk = repo.revwalk()?;
    walk.push_head()?;
    for refs in ["refs/heads/*", "refs/remotes/*", "refs/tags/*"] {
        walk.hide_glob(refs)?;
    }
    match walk.next() {
        Some(_) => Err(GitError::CommitsOnNoBranch),
        None => Ok(()),
    }
}

fn push_branch(
    repo: &Repository,
    remote_name: &str,
    branch: &str,
    callbacks: RemoteCallbacks<'static>,
) -> Result<GitPushResult, GitError> {
    let refname = format!("refs/heads/{branch}");
    if head_commit(repo)?.is_none() {
        return Err(GitError::NothingToPush);
    }
    let mut remote = find_remote(repo, remote_name)?;
    let update = Cell::new(None);
    let refused = RefCell::new(None);
    let mut callbacks: RemoteCallbacks = callbacks;
    callbacks.push_negotiation(|updates| {
        update.set(updates.first().map(|u| (u.src(), u.dst())));
        Ok(())
    });
    // `Remote::push` returns Ok even when the server turns the branch down (a
    // protected branch, a hook). This callback is the only place it says so.
    callbacks.push_update_reference(|_refname, status| {
        if let Some(reason) = status {
            *refused.borrow_mut() = Some(printable(reason));
        }
        Ok(())
    });
    let mut opts = PushOptions::new();
    opts.remote_callbacks(callbacks);
    remote
        .push(&[format!("{refname}:{refname}")], Some(&mut opts))
        .map_err(|e| match e.code() {
            ErrorCode::NotFastForward => GitError::PushBehind,
            _ => e.into(),
        })?;
    drop(opts);
    if let Some(reason) = refused.into_inner() {
        return Err(GitError::PushRefused(reason));
    }

    let (created, commits) = match update.get() {
        Some((old, _)) if old.is_zero() => (true, 0),
        Some((old, new)) => (false, repo.graph_ahead_behind(new, old)?.0),
        None => (false, 0),
    };
    let upstream = format!("{remote_name}/{branch}");
    // Without this the ahead and behind counts never appear for a repository
    // that did not start as a clone. The push itself is done, so a remote with
    // an unusual fetch setup only goes without the counts.
    if let Err(e) = repo.branch_upstream_name(&refname)
        && e.code() == ErrorCode::NotFound
    {
        let _ = repo
            .find_branch(branch, BranchType::Local)
            .and_then(|mut local| local.set_upstream(Some(&upstream)));
    }
    Ok(GitPushResult {
        upstream,
        created,
        commits,
    })
}

/// The reason in a refusal is text from the server: keep it to one short line.
fn printable(reason: &str) -> String {
    reason
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(200)
        .collect()
}

// ----- IPC commands ------------------------------------------------------

#[tauri::command]
pub async fn git_init(repo_path: String, bare: Option<bool>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), GitError> {
        let path = validate_new_repo_path(&repo_path)?;
        std::fs::create_dir_all(&path)?;
        if bare.unwrap_or(false) {
            Repository::init_bare(&path)?;
        } else {
            Repository::init(&path)?;
        }
        crate::project::ensure_sidecar_git_excluded(&path);
        Ok(())
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_status(repo_path: String) -> Result<GitStatusSummary, String> {
    tokio::task::spawn_blocking(move || -> Result<GitStatusSummary, GitError> {
        let path = validate_repo_path(&repo_path)?;
        let repo = open_repo(&path)?;

        let mut opts = StatusOptions::new();
        opts.include_untracked(true).recurse_untracked_dirs(true);
        let statuses = repo.statuses(Some(&mut opts))?;

        let mut files = Vec::new();
        let mut more = 0;
        for entry in statuses.iter() {
            let rel = entry.path().unwrap_or("").to_string();
            if rel.is_empty() || is_sidecar_path(&rel) {
                continue;
            }
            if files.len() == MAX_STATUS_FILES {
                more += 1;
                continue;
            }
            let (staged, unstaged, untracked) = classify(entry.status());
            files.push(GitFileStatus {
                path: rel,
                staged,
                unstaged,
                untracked,
            });
        }

        let branch = head_branch(&repo).ok();
        let committed = branch
            .as_ref()
            .and_then(|name| repo.find_branch(name, BranchType::Local).ok());
        let (upstream, ahead, behind) = match committed {
            Some(branch) => branch_ahead_behind(&repo, &branch)?,
            // Nothing is committed yet, or no branch is checked out.
            None => (None, 0, 0),
        };

        Ok(GitStatusSummary {
            branch,
            upstream,
            ahead,
            behind,
            head: head_commit(&repo)?.map(|c| c.id().to_string()),
            files,
            more,
        })
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_stage(repo_path: String, paths: Vec<String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), GitError> {
        let repo = open_repo(&validate_repo_path(&repo_path)?)?;
        if paths.is_empty() {
            stage_all(&repo)
        } else {
            stage_paths(&repo, &paths)
        }
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_unstage(repo_path: String, paths: Vec<String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), GitError> {
        let repo = open_repo(&validate_repo_path(&repo_path)?)?;
        unstage_paths(&repo, &paths)
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_commit(repo_path: String, message: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || -> Result<String, GitError> {
        let repo = open_repo(&validate_repo_path(&repo_path)?)?;
        Ok(commit_index(&repo, &message)?.to_string())
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_branch_list(repo_path: String) -> Result<Vec<GitBranch>, String> {
    with_repo(repo_path, |repo, _| list_branches(repo)).await
}

#[tauri::command]
pub async fn git_branch_create(
    repo_path: String,
    name: String,
    checkout: Option<bool>,
) -> Result<(), String> {
    with_repo(repo_path, move |repo, _| {
        create_branch(repo, &name)?;
        if checkout.unwrap_or(false) {
            repo.set_head(&format!("refs/heads/{name}"))?;
        }
        Ok(())
    })
    .await
}

/// Switch to `name`. When it is only on a remote, `track` names it there.
#[tauri::command]
pub async fn git_branch_checkout(
    repo_path: String,
    name: String,
    track: Option<String>,
) -> Result<GitChangedFiles, String> {
    with_repo(repo_path, move |repo, _| {
        switch_branch(repo, &name, track.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn git_fetch(
    repo_path: String,
    remote: Option<String>,
) -> Result<GitFetchResult, String> {
    tokio::task::spawn_blocking(move || -> Result<GitFetchResult, GitError> {
        let repo = open_repo(&validate_repo_path(&repo_path)?)?;
        let remote_name = remote.unwrap_or_else(|| tracked_remote(&repo));
        fetch_remote(&repo, &remote_name, fetch_callbacks(&repo, &remote_name)?)
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_pull(repo_path: String, remote: Option<String>) -> Result<GitPullResult, String> {
    tokio::task::spawn_blocking(move || -> Result<GitPullResult, GitError> {
        let repo = open_repo(&validate_repo_path(&repo_path)?)?;
        let remote_name = remote.unwrap_or_else(|| tracked_remote(&repo));
        fetch_remote(&repo, &remote_name, fetch_callbacks(&repo, &remote_name)?)?;
        merge_fetched(&repo, &remote_name)
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_push(
    repo_path: String,
    remote: Option<String>,
    branch: Option<String>,
) -> Result<GitPushResult, String> {
    let remote_name = remote.unwrap_or_else(|| "origin".to_string());
    tokio::task::spawn_blocking(move || -> Result<GitPushResult, GitError> {
        let repo = open_repo(&validate_repo_path(&repo_path)?)?;
        let branch = match branch {
            Some(branch) => branch,
            None => head_branch(&repo)?,
        };
        // The PUSH url, not the fetch url: libgit2 pushes to `pushurl` when
        // `.git/config` sets one, so validating (and binding credentials to)
        // `remote.url()` would check a destination this push never contacts.
        let url = {
            let remote = find_remote(&repo, &remote_name)?;
            match remote.pushurl() {
                Ok(Some(push)) => push.to_string(),
                _ => remote.url().unwrap_or("").to_string(),
            }
        };
        validate_remote_url(&url)?;
        push_branch(&repo, &remote_name, &branch, build_callbacks(url))
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_clone(
    app: tauri::AppHandle,
    url: String,
    dest_path: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), GitError> {
        let dest = validate_new_repo_path(&dest_path)?;
        if dest.exists() {
            return Err(GitError::Refused(format!(
                "destination already exists: {}",
                dest.to_string_lossy()
            )));
        }
        std::fs::create_dir_all(dest.parent().unwrap_or(Path::new("/")))?;
        validate_remote_url(&url)?;
        let mut fetch_opts = FetchOptions::new();
        fetch_opts.remote_callbacks(build_callbacks(url.clone()));
        let mut builder = git2::build::RepoBuilder::new();
        builder.fetch_options(fetch_opts);
        builder.clone(&url, &dest)?;
        crate::project::ensure_sidecar_git_excluded(&dest);
        // What was approved for an earlier project at this path was other code.
        crate::trust::forget(&app, &dest);
        Ok(())
    })
    .await
    .map_err(|e| GitError::Join(e.to_string()))
    .and_then(|r| r)
    .map_err(|e| e.to_string())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static TEST_COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = crate::test_files::root()
            .join(format!("typeward-git-{}-{id}-{label}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Deletes its folder when dropped. The repository closes first, because
    /// Windows does not delete files that are still open.
    pub(in crate::integrations::vcs) struct TestRepo(Option<Repository>);

    impl std::ops::Deref for TestRepo {
        type Target = Repository;
        fn deref(&self) -> &Repository {
            self.0.as_ref().unwrap()
        }
    }

    impl Drop for TestRepo {
        fn drop(&mut self) {
            let dir = self.workdir().unwrap_or(self.path()).to_path_buf();
            self.0.take();
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// A repository on branch `main` that does not depend on the gitconfig of
    /// whoever runs the suite (identity, default branch, line endings).
    pub(in crate::integrations::vcs) fn init_repo(label: &str) -> TestRepo {
        let mut opts = git2::RepositoryInitOptions::new();
        opts.initial_head("main").unwrap();
        let repo = Repository::init_opts(temp_dir(label), &opts).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        config.set_bool("core.autocrlf", false).unwrap();
        TestRepo(Some(repo))
    }

    fn bare_remote() -> TestRepo {
        let mut opts = git2::RepositoryInitOptions::new();
        opts.initial_head("main").unwrap().bare(true);
        TestRepo(Some(
            Repository::init_opts(temp_dir("remote"), &opts).unwrap(),
        ))
    }

    fn add_origin(repo: &Repository, remote: &Repository) {
        repo.remote("origin", remote.path().to_str().unwrap())
            .unwrap();
    }

    pub(in crate::integrations::vcs) fn file(repo: &Repository, rel: &str) -> PathBuf {
        repo.workdir().unwrap().join(rel)
    }

    pub(in crate::integrations::vcs) fn write(repo: &Repository, rel: &str, content: &str) {
        let path = file(repo, rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    pub(in crate::integrations::vcs) fn read(repo: &Repository, rel: &str) -> String {
        std::fs::read_to_string(file(repo, rel)).unwrap()
    }

    pub(in crate::integrations::vcs) fn commit_all(repo: &Repository, message: &str) -> Oid {
        stage_all(repo).unwrap();
        commit_index(repo, message).unwrap()
    }

    fn switch_to_new(repo: &Repository, name: &str) {
        let tip = repo.head().unwrap().peel_to_commit().unwrap();
        repo.branch(name, &tip, false).unwrap();
        checkout_branch(repo, name).unwrap();
    }

    fn push(repo: &Repository) -> Result<GitPushResult, GitError> {
        let branch = head_branch(repo).unwrap();
        push_branch(repo, "origin", &branch, RemoteCallbacks::new())
    }

    fn pull(repo: &Repository) -> Result<GitPullResult, GitError> {
        let remote = tracked_remote(repo);
        fetch_remote(repo, &remote, RemoteCallbacks::new())?;
        merge_fetched(repo, &remote)
    }

    /// Paths git reports as changed.
    pub(in crate::integrations::vcs) fn dirty(repo: &Repository) -> Vec<String> {
        let mut opts = StatusOptions::new();
        opts.include_untracked(true).recurse_untracked_dirs(true);
        repo.statuses(Some(&mut opts))
            .unwrap()
            .iter()
            .map(|e| e.path().unwrap().to_string())
            .collect()
    }

    fn head_id(repo: &Repository) -> Oid {
        repo.head().unwrap().peel_to_commit().unwrap().id()
    }

    /// The text of a file as the branch tip records it, or None when absent.
    fn committed(repo: &Repository, rel: &str) -> Option<String> {
        let tree = repo.head().unwrap().peel_to_tree().unwrap();
        let entry = tree.get_path(Path::new(rel)).ok()?;
        let blob = repo.find_blob(entry.id()).unwrap();
        Some(String::from_utf8(blob.content().to_vec()).unwrap())
    }

    fn staged(repo: &Repository, rel: &str) -> bool {
        classify(repo.status_file(Path::new(rel)).unwrap()).0 != "none"
    }

    /// Two people on one remote, both starting from `main.tex` = "v1".
    fn two_clones() -> (TestRepo, TestRepo, TestRepo) {
        let remote = bare_remote();
        let alice = init_repo("alice");
        add_origin(&alice, &remote);
        write(&alice, "main.tex", "v1\n");
        write(&alice, "old.tex", "old\n");
        commit_all(&alice, "first");
        push(&alice).unwrap();

        let bob = init_repo("bob");
        add_origin(&bob, &remote);
        fetch_remote(&bob, "origin", RemoteCallbacks::new()).unwrap();
        let tip = bob.refname_to_id("refs/remotes/origin/main").unwrap();
        bob.reference("refs/heads/main", tip, false, "clone")
            .unwrap();
        bob.checkout_head(Some(git2::build::CheckoutBuilder::new().force()))
            .unwrap();
        bob.find_branch("main", BranchType::Local)
            .unwrap()
            .set_upstream(Some("origin/main"))
            .unwrap();
        (remote, alice, bob)
    }

    #[test]
    fn remote_url_validation_accepts_https() {
        assert!(validate_remote_url("https://github.com/typeward/typeward.git").is_ok());
    }

    #[test]
    fn remote_url_validation_rejects_file_and_ssh() {
        assert!(validate_remote_url("file:///tmp/repo.git").is_err());
        assert!(validate_remote_url("git@github.com:typeward/typeward.git").is_err());
        assert!(validate_remote_url("ssh://git@github.com/typeward/typeward.git").is_err());
    }

    // ----- pull -----------------------------------------------------------

    #[test]
    fn first_pull_into_an_empty_repository_brings_the_files() {
        let (remote, _alice, _bob) = two_clones();
        let carol = init_repo("carol");
        add_origin(&carol, &remote);

        assert_eq!(pull(&carol).unwrap().commits, 1);

        assert_eq!(read(&carol, "main.tex"), "v1\n");
        assert_eq!(read(&carol, "old.tex"), "old\n");
        assert!(dirty(&carol).is_empty(), "{:?}", dirty(&carol));
    }

    #[test]
    fn pull_updates_adds_and_removes_files_and_counts_commits() {
        let (_remote, alice, bob) = two_clones();
        write(&alice, "main.tex", "v2\n");
        commit_all(&alice, "edit");
        write(&alice, "chapters/new.tex", "new\n");
        std::fs::remove_file(file(&alice, "old.tex")).unwrap();
        commit_all(&alice, "add and remove");
        push(&alice).unwrap();

        let result = pull(&bob).unwrap();

        assert_eq!(read(&bob, "main.tex"), "v2\n");
        assert_eq!(read(&bob, "chapters/new.tex"), "new\n");
        assert!(!file(&bob, "old.tex").exists());
        assert!(dirty(&bob).is_empty(), "{:?}", dirty(&bob));
        assert_eq!(head_id(&bob), head_id(&alice));
        assert_eq!(result.commits, 2);
        assert_eq!(result.changed, ["chapters/new.tex", "main.tex"]);
        assert_eq!(result.removed, ["old.tex"]);

        let again = pull(&bob).unwrap();
        assert_eq!(again.commits, 0);
        assert!(again.changed.is_empty() && again.removed.is_empty());
    }

    #[test]
    fn commit_after_a_pull_keeps_the_pulled_changes() {
        let (_remote, alice, bob) = two_clones();
        write(&alice, "main.tex", "alice\n");
        write(&alice, "new.tex", "new\n");
        commit_all(&alice, "alice");
        push(&alice).unwrap();

        pull(&bob).unwrap();
        write(&bob, "old.tex", "bob\n");
        stage_paths(&bob, &["old.tex".to_string()]).unwrap();
        commit_index(&bob, "bob").unwrap();

        assert_eq!(committed(&bob, "main.tex").as_deref(), Some("alice\n"));
        assert_eq!(committed(&bob, "new.tex").as_deref(), Some("new\n"));
        assert_eq!(committed(&bob, "old.tex").as_deref(), Some("bob\n"));
    }

    #[test]
    fn pull_without_an_upstream_uses_the_branch_of_the_same_name() {
        let (_remote, alice, bob) = two_clones();
        // Sorts before `draft`, so it heads FETCH_HEAD when nothing is tracked.
        switch_to_new(&alice, "aaa-other");
        write(&alice, "main.tex", "unrelated\n");
        commit_all(&alice, "unrelated");
        push(&alice).unwrap();
        switch_to_new(&bob, "draft");
        let before = head_id(&bob);

        let refused = pull(&bob);

        assert_eq!(read(&bob, "main.tex"), "v1\n");
        assert_eq!(head_id(&bob), before);
        let err = refused.unwrap_err().to_string();
        assert!(err.contains("\"draft\""), "{err}");

        // Once the branch exists on the remote, that is the one merged.
        checkout_branch(&alice, "main").unwrap();
        switch_to_new(&alice, "draft");
        write(&alice, "main.tex", "draft\n");
        commit_all(&alice, "draft");
        push(&alice).unwrap();

        assert_eq!(pull(&bob).unwrap().commits, 1);
        assert_eq!(read(&bob, "main.tex"), "draft\n");
    }

    #[test]
    fn pull_follows_the_configured_upstream_over_the_branch_name() {
        let (_remote, alice, bob) = two_clones();
        switch_to_new(&bob, "mine");
        bob.find_branch("mine", BranchType::Local)
            .unwrap()
            .set_upstream(Some("origin/main"))
            .unwrap();
        write(&alice, "main.tex", "v2\n");
        commit_all(&alice, "edit");
        push(&alice).unwrap();

        let result = pull(&bob).unwrap();

        assert_eq!(result.upstream, "origin/main");
        assert_eq!(read(&bob, "main.tex"), "v2\n");
        assert_eq!(head_branch(&bob).unwrap(), "mine");
    }

    #[test]
    fn pull_of_diverged_histories_changes_nothing() {
        let (_remote, alice, bob) = two_clones();
        write(&alice, "main.tex", "alice\n");
        commit_all(&alice, "alice");
        push(&alice).unwrap();
        write(&bob, "old.tex", "bob\n");
        let bob_tip = commit_all(&bob, "bob");

        let err = pull(&bob).unwrap_err();

        assert!(matches!(err, GitError::Diverged), "{err}");
        assert_eq!(head_id(&bob), bob_tip);
        assert_eq!(read(&bob, "main.tex"), "v1\n");
        assert_eq!(read(&bob, "old.tex"), "bob\n");
        assert!(dirty(&bob).is_empty());
    }

    #[test]
    fn pull_with_only_local_commits_is_up_to_date() {
        let (_remote, _alice, bob) = two_clones();
        write(&bob, "main.tex", "bob\n");
        commit_all(&bob, "bob");
        assert_eq!(pull(&bob).unwrap().commits, 0);
        assert_eq!(read(&bob, "main.tex"), "bob\n");
    }

    #[test]
    fn pull_refuses_uncommitted_edits_and_names_the_file() {
        let (_remote, alice, bob) = two_clones();
        write(&alice, "main.tex", "alice\n");
        write(&alice, "new.tex", "new\n");
        commit_all(&alice, "alice");
        push(&alice).unwrap();
        let before = head_id(&bob);
        write(&bob, "main.tex", "unfinished\n");

        let err = pull(&bob).unwrap_err().to_string();

        assert!(err.contains("main.tex"), "{err}");
        assert_eq!(read(&bob, "main.tex"), "unfinished\n");
        assert!(!file(&bob, "new.tex").exists());
        assert_eq!(head_id(&bob), before);
    }

    #[test]
    fn pull_never_overwrites_an_untracked_or_ignored_file() {
        for ignored in [false, true] {
            let (_remote, alice, bob) = two_clones();
            write(&alice, "main.tex", "v2\n");
            write(&alice, "notes.tex", "from alice\n");
            commit_all(&alice, "alice");
            push(&alice).unwrap();
            let before = head_id(&bob);
            if ignored {
                let exclude = bob.path().join("info").join("exclude");
                std::fs::create_dir_all(exclude.parent().unwrap()).unwrap();
                std::fs::write(exclude, "notes.tex\n").unwrap();
            }
            write(&bob, "notes.tex", "private notes\n");

            let refused = pull(&bob);

            assert_eq!(read(&bob, "notes.tex"), "private notes\n");
            assert_eq!(read(&bob, "main.tex"), "v1\n");
            assert_eq!(head_id(&bob), before);
            let err = refused.unwrap_err().to_string();
            assert!(err.contains("notes.tex"), "ignored={ignored}: {err}");
        }
    }

    #[test]
    fn a_fast_forward_that_cannot_move_the_branch_restores_the_files() {
        let (_remote, alice, bob) = two_clones();
        write(&alice, "main.tex", "v2\n");
        write(&alice, "new.tex", "new\n");
        std::fs::remove_file(file(&alice, "old.tex")).unwrap();
        commit_all(&alice, "edit");
        push(&alice).unwrap();
        fetch_remote(&bob, "origin", RemoteCallbacks::new()).unwrap();
        let before = head_id(&bob);
        // Another git process holding the branch lock.
        let lock = bob.path().join("refs/heads/main.lock");
        std::fs::write(&lock, "").unwrap();

        assert!(merge_fetched(&bob, "origin").is_err());

        assert_eq!(head_id(&bob), before);
        assert_eq!(read(&bob, "main.tex"), "v1\n");
        assert_eq!(read(&bob, "old.tex"), "old\n");
        assert!(!file(&bob, "new.tex").exists());
        assert!(dirty(&bob).is_empty(), "{:?}", dirty(&bob));

        std::fs::remove_file(&lock).unwrap();
        assert_eq!(merge_fetched(&bob, "origin").unwrap().commits, 1);
        assert_eq!(read(&bob, "main.tex"), "v2\n");
    }

    #[cfg(windows)]
    #[test]
    fn a_fast_forward_stopped_by_a_locked_file_restores_the_files() {
        use std::os::windows::fs::OpenOptionsExt;

        let (_remote, alice, bob) = two_clones();
        write(&alice, "added.tex", "added\n");
        write(&alice, "main.tex", "v2\n");
        write(&alice, "old.tex", "changed\n");
        commit_all(&alice, "edit");
        push(&alice).unwrap();
        fetch_remote(&bob, "origin", RemoteCallbacks::new()).unwrap();
        let before = head_id(&bob);
        // Readable by others, writable by nobody: what a PDF viewer does.
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(file(&bob, "old.tex"))
            .unwrap();

        assert!(merge_fetched(&bob, "origin").is_err());
        drop(lock);

        assert_eq!(head_id(&bob), before);
        assert_eq!(read(&bob, "main.tex"), "v1\n");
        assert_eq!(read(&bob, "old.tex"), "old\n");
        assert!(!file(&bob, "added.tex").exists());
        assert!(dirty(&bob).is_empty(), "{:?}", dirty(&bob));
    }

    // ----- fetch and push -------------------------------------------------

    #[test]
    fn fetch_reports_how_many_branches_moved() {
        let (_remote, alice, bob) = two_clones();
        let fetch = |repo: &Repository| {
            fetch_remote(repo, "origin", RemoteCallbacks::new())
                .unwrap()
                .updated
        };
        assert_eq!(fetch(&bob), 0);
        write(&alice, "main.tex", "v2\n");
        commit_all(&alice, "edit");
        push(&alice).unwrap();
        assert_eq!(fetch(&bob), 1);
        assert_eq!(read(&bob, "main.tex"), "v1\n");
    }

    #[test]
    fn first_push_publishes_the_branch_and_tracks_it() {
        let remote = bare_remote();
        let repo = init_repo("solo");
        add_origin(&repo, &remote);
        write(&repo, "main.tex", "v1\n");
        let first = commit_all(&repo, "first");

        let result = push(&repo).unwrap();

        assert_eq!(remote.refname_to_id("refs/heads/main").unwrap(), first);
        let tracking = || {
            let branch = repo.find_branch("main", BranchType::Local).unwrap();
            branch_ahead_behind(&repo, &branch).unwrap()
        };
        assert_eq!(tracking(), (Some("origin/main".to_string()), 0, 0));
        assert!(result.created);
        assert_eq!(result.upstream, "origin/main");

        write(&repo, "main.tex", "v2\n");
        commit_all(&repo, "second");
        assert_eq!(tracking().1, 1);
        let result = push(&repo).unwrap();
        assert!(!result.created);
        assert_eq!(result.commits, 1);
        assert_eq!(push(&repo).unwrap().commits, 0);
    }

    #[test]
    fn push_leaves_a_configured_upstream_alone() {
        let (_remote, _alice, bob) = two_clones();
        switch_to_new(&bob, "mine");
        bob.find_branch("mine", BranchType::Local)
            .unwrap()
            .set_upstream(Some("origin/main"))
            .unwrap();
        push(&bob).unwrap();
        assert_eq!(
            bob.branch_upstream_name("refs/heads/mine")
                .unwrap()
                .as_str()
                .unwrap(),
            "refs/remotes/origin/main"
        );
    }

    #[test]
    fn a_push_the_remote_refuses_is_an_error() {
        let remote = bare_remote();
        let repo = init_repo("solo");
        add_origin(&repo, &remote);
        write(&repo, "main.tex", "v1\n");
        let first = commit_all(&repo, "first");
        push(&repo).unwrap();
        // `topic/a` on the remote makes a branch called `topic` impossible, so
        // the remote answers the update with a refusal, not a transport error.
        let on_remote = remote.find_commit(first).unwrap();
        remote.branch("topic/a", &on_remote, false).unwrap();
        switch_to_new(&repo, "topic");

        let result = push(&repo);

        assert!(remote.refname_to_id("refs/heads/topic").is_err());
        assert!(
            matches!(result, Err(GitError::PushRefused(_))),
            "{result:?}"
        );
        let branch = repo.find_branch("topic", BranchType::Local).unwrap();
        assert_eq!(branch_ahead_behind(&repo, &branch).unwrap().0, None);
    }

    #[test]
    fn a_push_behind_the_remote_asks_for_a_pull() {
        let (_remote, alice, bob) = two_clones();
        write(&alice, "main.tex", "alice\n");
        commit_all(&alice, "alice");
        push(&alice).unwrap();
        write(&bob, "old.tex", "bob\n");
        commit_all(&bob, "bob");
        assert!(matches!(push(&bob), Err(GitError::PushBehind)));
    }

    #[test]
    fn a_missing_remote_is_named() {
        let repo = init_repo("solo");
        let err = pull(&repo).unwrap_err().to_string();
        assert!(err.contains("\"origin\""), "{err}");
    }

    // ----- stage, unstage, commit -----------------------------------------

    #[test]
    fn staging_and_unstaging_treat_names_literally() {
        // `*` is not a legal file name on Windows.
        let pairs: &[(&str, &str)] = if cfg!(windows) {
            &[("fig[1].tex", "fig1.tex")]
        } else {
            &[("fig[1].tex", "fig1.tex"), ("plot*.tex", "plotted.tex")]
        };
        for (odd, plain) in pairs {
            let repo = init_repo("glob");
            write(&repo, odd, "one\n");
            write(&repo, plain, "one\n");
            stage_paths(&repo, &[odd.to_string()]).unwrap();
            assert!(staged(&repo, odd), "{odd}");
            assert!(!staged(&repo, plain), "{plain}");
            commit_all(&repo, "first");

            write(&repo, odd, "two\n");
            write(&repo, plain, "two\n");
            stage_all(&repo).unwrap();
            unstage_paths(&repo, &[odd.to_string()]).unwrap();
            assert!(!staged(&repo, odd), "{odd}");
            assert!(staged(&repo, plain), "{plain}");
        }
    }

    #[test]
    fn a_star_is_not_a_wildcard() {
        let repo = init_repo("star");
        write(&repo, "a.tex", "one\n");
        write(&repo, "b.tex", "one\n");
        commit_all(&repo, "first");
        write(&repo, "a.tex", "two\n");
        write(&repo, "b.tex", "two\n");
        // No file has this name, so there is nothing to stage or unstage.
        stage_paths(&repo, &["*".to_string()]).unwrap();
        assert!(!staged(&repo, "a.tex") && !staged(&repo, "b.tex"));
        stage_all(&repo).unwrap();
        unstage_paths(&repo, &["*".to_string()]).unwrap();
        assert!(staged(&repo, "a.tex") && staged(&repo, "b.tex"));
    }

    #[test]
    fn staging_and_unstaging_a_deletion() {
        let repo = init_repo("delete");
        write(&repo, "main.tex", "one\n");
        write(&repo, "gone.tex", "one\n");
        commit_all(&repo, "first");
        std::fs::remove_file(file(&repo, "gone.tex")).unwrap();

        stage_paths(&repo, &["gone.tex".to_string()]).unwrap();
        assert!(staged(&repo, "gone.tex"));
        unstage_paths(&repo, &["gone.tex".to_string()]).unwrap();
        assert!(!staged(&repo, "gone.tex"));

        stage_paths(&repo, &["gone.tex".to_string()]).unwrap();
        commit_index(&repo, "remove").unwrap();
        assert_eq!(committed(&repo, "gone.tex"), None);
        assert_eq!(committed(&repo, "main.tex").as_deref(), Some("one\n"));
    }

    #[test]
    fn staging_does_not_follow_a_linked_folder_out_of_the_project() {
        let repo = init_repo("linked");
        write(&repo, "main.tex", "one\n");
        commit_all(&repo, "first");
        let outside =
            crate::test_files::root().join(format!("typeward-git-out-{}", std::process::id()));
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "secret").unwrap();
        crate::fs_ops::test_link_dir(&outside, &file(&repo, "link"));

        let _ = stage_paths(&repo, &["link/secret.txt".to_string()]);
        let repo = Repository::open(repo.workdir().unwrap()).unwrap();
        let index = repo.index().unwrap();
        assert!(index.get_path(Path::new("link/secret.txt"), 0).is_none());
    }

    #[test]
    fn switching_branches_keeps_an_ignored_file_that_is_in_the_way() {
        let repo = init_repo("switch-ignored");
        write(&repo, "main.tex", "one\n");
        commit_all(&repo, "first");
        let start = head_branch(&repo).unwrap();
        switch_to_new(&repo, "other");
        write(&repo, "notes.tex", "theirs\n");
        commit_all(&repo, "notes");
        checkout_branch(&repo, &start).unwrap();
        assert!(!file(&repo, "notes.tex").exists());
        write(&repo, ".gitignore", "notes.tex\n");
        write(&repo, "notes.tex", "only copy\n");

        let refused = checkout_branch(&repo, "other");
        assert!(
            matches!(refused, Err(GitError::SwitchWouldOverwrite(files)) if files == "notes.tex")
        );
        assert_eq!(read(&repo, "notes.tex"), "only copy\n");
        assert_eq!(head_branch(&repo).unwrap(), start);
    }

    /// `main` has "one" everywhere; `other` changes main.tex, drops old.tex and
    /// adds new.tex. `main` is checked out.
    fn two_branches(label: &str) -> TestRepo {
        let repo = init_repo(label);
        write(&repo, "main.tex", "one\n");
        write(&repo, "old.tex", "one\n");
        write(&repo, "same.tex", "one\n");
        commit_all(&repo, "first");
        switch_to_new(&repo, "other");
        write(&repo, "main.tex", "two\n");
        write(&repo, "new.tex", "two\n");
        std::fs::remove_file(file(&repo, "old.tex")).unwrap();
        commit_all(&repo, "second");
        checkout_branch(&repo, "main").unwrap();
        repo
    }

    #[test]
    fn switching_branches_reports_the_files_it_wrote_and_removed() {
        let repo = two_branches("switch");
        let files = switch_branch(&repo, "other", None).unwrap();
        assert_eq!(files.changed, ["main.tex", "new.tex"]);
        assert_eq!(files.removed, ["old.tex"]);
        assert_eq!(head_branch(&repo).unwrap(), "other");
        assert_eq!(read(&repo, "main.tex"), "two\n");
        assert!(!file(&repo, "old.tex").exists());
        assert!(dirty(&repo).is_empty());
    }

    #[test]
    fn switching_branches_takes_harmless_changes_along() {
        let repo = two_branches("switch-carry");
        write(&repo, "same.tex", "edited\n");
        write(&repo, "untracked.tex", "mine\n");
        switch_branch(&repo, "other", None).unwrap();
        assert_eq!(read(&repo, "same.tex"), "edited\n");
        assert_eq!(dirty(&repo), ["same.tex", "untracked.tex"]);
    }

    #[test]
    fn switching_branches_refuses_to_lose_a_change_and_names_the_file() {
        let repo = two_branches("switch-refuse");
        write(&repo, "main.tex", "edited\n");
        let refused = switch_branch(&repo, "other", None).unwrap_err();
        assert!(matches!(&refused, GitError::SwitchWouldOverwrite(files) if files == "main.tex"));
        assert_eq!(read(&repo, "main.tex"), "edited\n");
        assert!(!file(&repo, "new.tex").exists());
        assert_eq!(head_branch(&repo).unwrap(), "main");
    }

    #[test]
    fn switching_branches_refuses_to_lose_a_change_that_is_only_staged() {
        let repo = two_branches("switch-staged");
        write(&repo, "main.tex", "staged\n");
        stage_all(&repo).unwrap();
        write(&repo, "main.tex", "one\n");
        let refused = switch_branch(&repo, "other", None).unwrap_err();
        assert!(matches!(&refused, GitError::SwitchWouldOverwrite(files) if files == "main.tex"));
        let entry = repo.index().unwrap().get_path(Path::new("main.tex"), 0);
        let blob = repo.find_blob(entry.unwrap().id).unwrap();
        assert_eq!(blob.content(), b"staged\n");
    }

    #[test]
    fn switching_to_a_branch_of_the_remote_creates_and_tracks_it() {
        let (_remote, alice, bob) = two_clones();
        switch_to_new(&alice, "review");
        write(&alice, "main.tex", "reviewed\n");
        commit_all(&alice, "review");
        push(&alice).unwrap();
        fetch_remote(&bob, "origin", RemoteCallbacks::new()).unwrap();

        let listed = list_branches(&bob).unwrap();
        let names: Vec<_> = listed.iter().map(|b| (&*b.name, &b.remote)).collect();
        assert_eq!(
            names,
            [
                ("main", &None),
                ("review", &Some("origin/review".to_string()))
            ]
        );

        // One that cannot be switched to leaves no local branch behind.
        write(&bob, "main.tex", "edited\n");
        assert!(switch_branch(&bob, "review", Some("origin/review")).is_err());
        assert!(bob.find_branch("review", BranchType::Local).is_err());

        write(&bob, "main.tex", "v1\n");
        switch_branch(&bob, "review", Some("origin/review")).unwrap();
        assert_eq!(read(&bob, "main.tex"), "reviewed\n");
        let local = bob.find_branch("review", BranchType::Local).unwrap();
        assert_eq!(local.upstream().unwrap().name().unwrap(), "origin/review");
        let listed = list_branches(&bob).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed[0].is_head && listed[0].name == "review");
    }

    #[test]
    fn switching_does_not_leave_commits_behind_that_are_on_no_branch() {
        let repo = two_branches("detached");
        repo.set_head_detached(head_id(&repo)).unwrap();
        write(&repo, "same.tex", "found nowhere else\n");
        commit_all(&repo, "loose");
        let refused = switch_branch(&repo, "other", None);
        assert!(matches!(refused, Err(GitError::CommitsOnNoBranch)));

        create_branch(&repo, "kept").unwrap();
        switch_branch(&repo, "other", None).unwrap();
        switch_branch(&repo, "kept", None).unwrap();
        assert_eq!(read(&repo, "same.tex"), "found nowhere else\n");
    }

    #[test]
    fn creating_a_branch_explains_what_is_wrong() {
        let repo = init_repo("create");
        assert!(matches!(
            create_branch(&repo, "draft"),
            Err(GitError::NothingToBranchFrom)
        ));
        write(&repo, "main.tex", "one\n");
        commit_all(&repo, "first");
        for name in ["", "two words", "-x", "a..b", "x.lock"] {
            assert!(
                matches!(
                    create_branch(&repo, name),
                    Err(GitError::InvalidBranchName(_))
                ),
                "{name}"
            );
        }
        create_branch(&repo, "review/intro").unwrap();
        assert!(matches!(
            create_branch(&repo, "review/intro"),
            Err(GitError::BranchExists(_))
        ));
        assert!(matches!(
            switch_branch(&repo, "gone", None),
            Err(GitError::NoSuchBranch(_))
        ));
    }

    #[test]
    fn a_repository_that_keeps_its_files_elsewhere_is_refused() {
        let repo = init_repo("worktree");
        let elsewhere = temp_dir("elsewhere");
        let root = repo.workdir().unwrap().to_path_buf();
        assert!(open_repo(&root).is_ok());
        repo.config()
            .unwrap()
            .set_str("core.worktree", elsewhere.to_str().unwrap())
            .unwrap();
        assert!(matches!(
            open_repo(&root),
            Err(GitError::ForeignWorktree(_))
        ));
        repo.config().unwrap().remove("core.worktree").unwrap();
        std::fs::remove_dir_all(elsewhere).unwrap();
    }

    #[test]
    fn unstaging_before_the_first_commit_drops_the_entry() {
        let repo = init_repo("unborn");
        write(&repo, "main.tex", "one\n");
        write(&repo, "other.tex", "one\n");
        stage_all(&repo).unwrap();
        unstage_paths(&repo, &["other.tex".to_string()]).unwrap();
        assert!(staged(&repo, "main.tex"));
        assert!(!staged(&repo, "other.tex"));
        assert_eq!(read(&repo, "other.tex"), "one\n");
    }

    #[test]
    fn staging_never_takes_the_sidecar_or_a_path_outside_the_repository() {
        let repo = init_repo("sidecar");
        write(&repo, "main.tex", "one\n");
        write(&repo, ".typeward/project.json", "{}");
        stage_all(&repo).unwrap();
        stage_paths(&repo, &[".typeward/project.json".to_string()]).unwrap();
        assert!(staged(&repo, "main.tex"));
        assert!(!staged(&repo, ".typeward/project.json"));
        assert!(stage_paths(&repo, &["../outside.tex".to_string()]).is_err());
    }

    #[test]
    fn unstaging_a_file_that_replaced_a_folder() {
        let repo = init_repo("replaced");
        write(&repo, "ch/a.tex", "one\n");
        commit_all(&repo, "first");
        std::fs::remove_dir_all(file(&repo, "ch")).unwrap();
        write(&repo, "ch", "now a file\n");
        stage_all(&repo).unwrap();

        unstage_paths(&repo, &["ch".to_string()]).unwrap();
        unstage_paths(&repo, &["ch/a.tex".to_string()]).unwrap();

        let index = repo.index().unwrap();
        assert!(index.get_path(Path::new("ch"), 0).is_none());
        assert!(index.get_path(Path::new("ch/a.tex"), 0).is_some());
        assert_eq!(read(&repo, "ch"), "now a file\n");
    }

    #[test]
    fn a_repository_inside_the_project_can_be_staged_and_unstaged() {
        let repo = init_repo("outer");
        write(&repo, "main.tex", "one\n");
        commit_all(&repo, "first");
        let inner = Repository::init(file(&repo, "nested")).unwrap();
        write(&inner, "x.tex", "x\n");
        let mut config = inner.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        commit_all(&inner, "inner");
        // Git reports a folder that is a repository with a slash at the end.
        assert_eq!(dirty(&repo), ["nested/"]);

        stage_paths(&repo, &["nested/".to_string()]).unwrap();
        let in_index = |repo: &Repository| {
            repo.index()
                .unwrap()
                .get_path(Path::new("nested"), 0)
                .is_some()
        };
        assert!(in_index(&repo));
        unstage_paths(&repo, &["nested".to_string()]).unwrap();
        assert!(!in_index(&repo));

        // It does not keep the other files from being staged.
        write(&repo, "main.tex", "two\n");
        stage_all(&repo).unwrap();
        assert!(staged(&repo, "main.tex"));
        assert!(!in_index(&repo));
    }

    #[test]
    fn commit_is_refused_while_a_merge_is_open() {
        let (_remote, alice, bob) = two_clones();
        write(&alice, "main.tex", "alice\n");
        commit_all(&alice, "alice");
        push(&alice).unwrap();
        write(&bob, "old.tex", "bob\n");
        let tip = commit_all(&bob, "bob");
        fetch_remote(&bob, "origin", RemoteCallbacks::new()).unwrap();
        let theirs = bob
            .reference_to_annotated_commit(&bob.find_reference("refs/remotes/origin/main").unwrap())
            .unwrap();
        bob.merge(&[&theirs], None, None).unwrap();

        let refused = commit_index(&bob, "looks normal");

        assert_eq!(head_id(&bob), tip);
        let err = refused.unwrap_err().to_string();
        assert!(err.contains("merge"), "{err}");
        assert_eq!(bob.state(), RepositoryState::Merge);

        bob.cleanup_state().unwrap();
        commit_index(&bob, "after").unwrap();
    }

    #[test]
    fn a_new_repository_reports_its_branch_before_the_first_commit() {
        let repo = init_repo("fresh");
        assert_eq!(head_branch(&repo).unwrap(), "main");
    }

    #[test]
    fn a_checked_out_commit_is_no_branch() {
        let repo = init_repo("no-branch");
        write(&repo, "main.tex", "one\n");
        let commit = commit_all(&repo, "first");
        repo.set_head_detached(commit).unwrap();
        assert!(matches!(head_branch(&repo), Err(GitError::DetachedHead)));
        assert!(!list_branches(&repo).unwrap()[0].is_head);
    }

    #[test]
    fn error_text_is_plain() {
        for err in [
            GitError::Diverged,
            GitError::DirtyWorktree("main.tex".into()),
            GitError::WouldOverwrite("main.tex".into()),
            GitError::SwitchWouldOverwrite("main.tex".into()),
            GitError::ForeignWorktree("project".into()),
            GitError::CommitsOnNoBranch,
            GitError::InvalidBranchName("a b".into()),
            GitError::StoredWithLfs("fig.png".into()),
            GitError::OperationInProgress("merge"),
            GitError::PushRefused("denied".into()),
            GitError::PushBehind,
        ] {
            let text = err.to_string();
            assert!(
                !text.contains("Phase") && !text.contains('\u{2014}'),
                "{text}"
            );
        }
    }
}
