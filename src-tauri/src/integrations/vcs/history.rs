//! Looking into the repository: the list of commits, what one of them changed,
//! the two texts behind a diff, and putting one file back to an earlier state.
//!
//! Everything here has a bound, because the repository decides how much there
//! is: a page of commits, a number of files per commit, a size per file. A diff
//! goes to the frontend as two whole texts, which is what the editor's own diff
//! view compares.

use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use git2::{
    Delta, DiffFindOptions, DiffOptions, ErrorCode, Index, IndexEntry, IndexTime, ObjectType, Oid,
    Repository, Tree, build::CheckoutBuilder,
};
use serde::Serialize;

use super::git::{GitError, ensure_listable, has_linked_parent, head_commit, with_repo};
use crate::fs_ops::{self, StagedDir};
use crate::project::{self, ProjectError};

/// Larger files are named but not compared: no chapter is this long, and the
/// diff view would take seconds over one.
const MAX_DIFF_BYTES: u64 = 2 * 1024 * 1024;
const MAX_COMMITS: usize = 500;
const MAX_COMMIT_FILES: usize = 1000;
/// Looking for renames compares every added file with every deleted one.
const MAX_RENAME_CANDIDATES: usize = 200;
/// And it reads both, unless they are the same.
const MAX_RENAME_BYTES: usize = 32 * 1024 * 1024;
const MAX_MESSAGE_CHARS: usize = 20_000;
/// Without an empty line the summary is the whole message.
const MAX_SUMMARY_CHARS: usize = 500;
const MAX_AUTHOR_CHARS: usize = 200;
/// A figure or a data set may be large. This is about not running out of memory.
const MAX_RESTORE_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub oid: String,
    pub short_oid: String,
    /// The first line of the message.
    pub message: String,
    pub author_name: String,
    pub author_email: String,
    /// Unix epoch seconds.
    pub timestamp: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
    pub path: String,
    /// The earlier name of a renamed file.
    pub old_path: Option<String>,
    /// The kinds of `GitFileStatus`.
    pub kind: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetail {
    pub message: String,
    /// The commit before this one; the first one of a merge. None for the very
    /// first commit.
    pub parent: Option<String>,
    pub files: Vec<GitCommitFile>,
    /// Changed files that are not in `files`.
    pub more: usize,
}

/// One side of a comparison.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileSide {
    /// "text" | "binary" | "large" | "other" (a link, a folder, a submodule).
    /// A large file on disk is text; a large one in a commit was not looked at.
    pub kind: &'static str,
    /// Set for "text" only.
    pub text: Option<String>,
    /// Text in another encoding than UTF-8, so `text` is not exactly the file.
    pub lossy: bool,
}

/// A side is None when the file does not exist there.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDiff {
    pub before: Option<GitFileSide>,
    pub after: Option<GitFileSide>,
}

/// Which change of a file to look at.
enum Change {
    /// What is on disk against what is staged, or committed when nothing is.
    Unstaged,
    /// What is staged against the last commit.
    Staged,
    /// A commit against the one before it.
    Commit(Oid),
}

fn parse_oid(text: &str) -> Result<Oid, GitError> {
    Oid::from_str(text).map_err(|_| GitError::NoSuchCommit(text.chars().take(40).collect()))
}

fn find_commit(repo: &Repository, oid: Oid) -> Result<git2::Commit<'_>, GitError> {
    repo.find_commit(oid).map_err(|e| match e.code() {
        ErrorCode::NotFound => GitError::NoSuchCommit(oid.to_string()),
        _ => e.into(),
    })
}

/// Commits from `start` (HEAD when None) backwards, newest first. Paging keeps
/// naming the same start, so a commit made in between shifts nothing.
fn log(
    repo: &Repository,
    start: Option<Oid>,
    skip: usize,
    limit: usize,
) -> Result<Vec<GitCommit>, GitError> {
    let start = match start {
        Some(oid) => oid,
        None => match head_commit(repo)? {
            Some(commit) => commit.id(),
            None => return Ok(Vec::new()),
        },
    };
    let start_of = |bytes: &[u8], max: usize| -> String {
        // Four bytes are the most a character has.
        let bytes = &bytes[..bytes.len().min(max * 4)];
        String::from_utf8_lossy(bytes).chars().take(max).collect()
    };
    // No sorting: the default is newest first already, and asking for it by name
    // makes libgit2 load the whole history before it returns the first commit.
    let mut walk = repo.revwalk()?;
    walk.push(start)?;
    walk.skip(skip)
        .take(limit)
        .map(|oid| {
            let oid = oid?;
            let commit = repo.find_commit(oid)?;
            let author = commit.author();
            Ok(GitCommit {
                oid: oid.to_string(),
                short_oid: oid.to_string().chars().take(7).collect(),
                message: start_of(
                    commit.summary_bytes().unwrap_or_default(),
                    MAX_SUMMARY_CHARS,
                ),
                author_name: start_of(author.name_bytes(), MAX_AUTHOR_CHARS),
                author_email: start_of(author.email_bytes(), MAX_AUTHOR_CHARS),
                timestamp: commit.time().seconds(),
            })
        })
        .collect()
}

fn commit_detail(repo: &Repository, oid: Oid) -> Result<GitCommitDetail, GitError> {
    let commit = find_commit(repo, oid)?;
    let parent = parent_of(&commit)?;
    let before = parent.as_ref().map(|c| c.tree()).transpose()?;
    let after = commit.tree()?;
    ensure_listable(repo, before.as_ref(), &after)?;
    let mut opts = DiffOptions::new();
    opts.include_typechange(true);
    let mut diff = repo.diff_tree_to_tree(before.as_ref(), Some(&after), Some(&mut opts))?;
    if diff.deltas().len() <= MAX_RENAME_CANDIDATES {
        let odb = repo.odb()?;
        let size = |id| odb.read_header(id).map_or(0, |(size, _)| size);
        let to_read: usize = diff
            .deltas()
            .map(|delta| match delta.status() {
                Delta::Added => size(delta.new_file().id()),
                Delta::Deleted => size(delta.old_file().id()),
                _ => 0,
            })
            .fold(0, usize::saturating_add);
        let mut find = DiffFindOptions::new();
        find.renames(true)
            .exact_match_only(to_read > MAX_RENAME_BYTES);
        diff.find_similar(Some(&mut find))?;
    }

    let mut files: Vec<GitCommitFile> = diff
        .deltas()
        .filter_map(|delta| {
            let kind = match delta.status() {
                Delta::Added | Delta::Copied => "added",
                Delta::Deleted => "deleted",
                Delta::Renamed => "renamed",
                Delta::Typechange => "typechange",
                _ => "modified",
            };
            // A name that is not UTF-8 could not be passed back to look at it.
            let path = delta
                .new_file()
                .path()
                .or(delta.old_file().path())?
                .to_str()?;
            let old_path = (kind == "renamed")
                .then(|| delta.old_file().path()?.to_str().map(str::to_string))
                .flatten();
            Some(GitCommitFile {
                path: path.to_string(),
                old_path,
                kind,
            })
        })
        .filter(|file| !super::git::is_sidecar_path(&file.path))
        .collect();
    let more = files.len().saturating_sub(MAX_COMMIT_FILES);
    files.truncate(MAX_COMMIT_FILES);
    Ok(GitCommitDetail {
        message: String::from_utf8_lossy(commit.message_bytes())
            .trim()
            .chars()
            .take(MAX_MESSAGE_CHARS)
            .collect(),
        parent: parent.map(|c| c.id().to_string()),
        files,
        more,
    })
}

fn parent_of<'r>(commit: &git2::Commit<'r>) -> Result<Option<git2::Commit<'r>>, GitError> {
    if commit.parent_count() == 0 {
        return Ok(None);
    }
    Ok(Some(commit.parent(0)?))
}

fn is_regular(mode: u32) -> bool {
    mode & 0o170_000 == 0o100_000
}

fn without_text(kind: &'static str) -> GitFileSide {
    GitFileSide {
        kind,
        text: None,
        lossy: false,
    }
}

/// Text in an older encoding is still text: show it with the characters that
/// do not translate replaced. Bytes that are neither UTF-8 nor free of control
/// characters are not.
fn is_binary(bytes: &[u8]) -> bool {
    let start = &bytes[..bytes.len().min(8000)];
    let control = |b: &u8| *b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r' | 0x0c);
    start.contains(&0) || (std::str::from_utf8(bytes).is_err() && start.iter().any(control))
}

fn side_of(bytes: &[u8]) -> GitFileSide {
    if is_binary(bytes) {
        return without_text("binary");
    }
    GitFileSide {
        kind: "text",
        text: Some(String::from_utf8_lossy(bytes).into_owned()),
        lossy: std::str::from_utf8(bytes).is_err(),
    }
}

fn blob_side(repo: &Repository, id: Oid, mode: u32) -> Result<GitFileSide, GitError> {
    if !is_regular(mode) {
        return Ok(without_text("other"));
    }
    let size = repo.odb()?.read_header(id)?.0 as u64;
    if size > MAX_DIFF_BYTES {
        return Ok(without_text("large"));
    }
    Ok(side_of(repo.find_blob(id)?.content()))
}

/// The blob or other object a tree has at `name`.
fn tree_entry(tree: &Tree, name: &Path) -> Result<Option<(Oid, u32)>, GitError> {
    match tree.get_path(name) {
        // A folder where the file is now: the file did not exist.
        Ok(entry) if entry.kind() == Some(ObjectType::Tree) => Ok(None),
        Ok(entry) => Ok(Some((entry.id(), entry.filemode() as u32))),
        Err(e) if e.code() == ErrorCode::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn tree_side(
    repo: &Repository,
    tree: Option<&Tree>,
    name: &Path,
) -> Result<Option<GitFileSide>, GitError> {
    let Some(tree) = tree else { return Ok(None) };
    tree_entry(tree, name)?
        .map(|(id, mode)| blob_side(repo, id, mode))
        .transpose()
}

fn index_side(repo: &Repository, name: &Path) -> Result<Option<GitFileSide>, GitError> {
    repo.index()?
        .get_path(name, 0)
        .map(|entry| blob_side(repo, entry.id, entry.mode))
        .transpose()
}

/// A path inside the project, checked before git2 sees it (it panics over some
/// that are not). Neither Typeward's own folder nor git's is anybody's document,
/// and `.git/config` can hold a token.
fn document_path(name: &str) -> Result<PathBuf, GitError> {
    let invalid = || GitError::InvalidPath(name.to_string());
    let rel = project::validate_project_relative_path(name).map_err(|_| invalid())?;
    let protected = rel
        .iter()
        .any(|part| project::is_protected_name(&part.to_string_lossy()));
    if protected { Err(invalid()) } else { Ok(rel) }
}

fn disk_side(root: &Path, name: &Path) -> Result<Option<GitFileSide>, GitError> {
    let missing = |e: &std::io::Error| {
        matches!(
            e.kind(),
            ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::InvalidFilename
        )
    };
    if has_linked_parent(root, name) {
        // Git tracks the link, so to it the files behind are not there.
        return Ok(None);
    }
    match root.join(name).symlink_metadata() {
        Ok(meta) if !meta.is_file() => return Ok(Some(without_text("other"))),
        Ok(_) => {}
        Err(e) if missing(&e) => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let name = name.to_string_lossy();
    let path = match project::resolve_existing_project_path(root, &name) {
        Ok(path) => path,
        Err(ProjectError::Io(e)) if missing(&e) => return Ok(None),
        Err(_) => return Err(GitError::InvalidPath(name.into_owned())),
    };
    let file = std::fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.take(MAX_DIFF_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_DIFF_BYTES {
        // Large text can be kept before it is overwritten, a large image cannot.
        if is_binary(&bytes) {
            return Ok(Some(without_text("binary")));
        }
        return Ok(Some(GitFileSide {
            // Reading may have stopped inside a character. That is no mistake.
            lossy: std::str::from_utf8(&bytes).is_err_and(|e| e.error_len().is_some()),
            ..without_text("large")
        }));
    }
    Ok(Some(side_of(&bytes)))
}

fn file_diff(
    repo: &Repository,
    root: &Path,
    name: &str,
    old_name: Option<&str>,
    change: Change,
) -> Result<GitFileDiff, GitError> {
    let name = &document_path(name)?;
    let (before, after) = match change {
        Change::Unstaged => (index_side(repo, name)?, disk_side(root, name)?),
        Change::Staged => {
            let head = head_commit(repo)?.map(|c| c.tree()).transpose()?;
            (
                tree_side(repo, head.as_ref(), name)?,
                index_side(repo, name)?,
            )
        }
        Change::Commit(oid) => {
            let commit = find_commit(repo, oid)?;
            let before = parent_of(&commit)?.map(|c| c.tree()).transpose()?;
            let old_name = old_name.map(document_path).transpose()?;
            (
                tree_side(repo, before.as_ref(), old_name.as_ref().unwrap_or(name))?,
                tree_side(repo, Some(&commit.tree()?), name)?,
            )
        }
    };
    Ok(GitFileDiff { before, after })
}

/// Put one file back to how `commit` has it, or to how it is staged (which is
/// how it was committed when nothing is staged). Only the file on disk changes,
/// so it shows up as an ordinary edit.
///
/// The caller keeps what is replaced: this overwrites it.
fn restore_file(
    repo: &Repository,
    root: &Path,
    name: &str,
    commit: Option<Oid>,
) -> Result<(), GitError> {
    let rel = document_path(name)?;
    let entry = match commit {
        Some(oid) => tree_entry(&find_commit(repo, oid)?.tree()?, &rel)?,
        None => repo.index()?.get_path(&rel, 0).map(|e| (e.id, e.mode)),
    };
    let (blob, mode) = match entry {
        None => return Err(GitError::NotInVersion(name.to_string())),
        Some((_, mode)) if !is_regular(mode) => return Err(GitError::NotAFile(name.to_string())),
        Some(found) => found,
    };
    if repo.odb()?.read_header(blob)?.0 > MAX_RESTORE_BYTES {
        return Err(GitError::TooLargeToRestore(name.to_string()));
    }
    // A project can bring a link to its own `.git`, where a file written from an
    // older commit would be run as a hook. A link out of the project is no
    // better.
    if has_linked_parent(root, &rel) {
        return Err(GitError::InvalidPath(name.to_string()));
    }
    let dest = project::resolve_project_write_path(root, &rel.to_string_lossy())
        .map_err(|_| GitError::InvalidPath(name.to_string()))?;
    if dest.symlink_metadata().is_ok_and(|meta| !meta.is_file()) {
        return Err(GitError::NotAFile(name.to_string()));
    }

    // Git decides about the line endings, from its settings and the project's
    // attributes, so it writes the file. It does so in a folder of its own and
    // not over the one on disk: it empties a file before it fills it.
    //
    // It gets a list of this one file. From a whole commit it would also take
    // MAIN.TEX for main.tex where the disk makes no difference between them, and
    // that one can be a link to anywhere.
    let mut only = Index::new()?;
    only.add(&index_entry(&rel, blob, mode))?;
    let staged = StagedDir::new(&std::env::temp_dir())?;
    let mut checkout = CheckoutBuilder::new();
    checkout
        .force()
        .update_index(false)
        .disable_pathspec_match(true)
        .target_dir(staged.path())
        .path(&rel)?;
    repo.checkout_index(Some(&mut only), Some(&mut checkout))?;
    let written = staged.path().join(&rel);
    if !written.symlink_metadata()?.is_file() {
        return Err(GitError::NotAFile(name.to_string()));
    }
    let bytes = std::fs::read(&written)?;
    if bytes.starts_with(b"version https://git-lfs.github.com/spec/") {
        return Err(GitError::StoredWithLfs(name.to_string()));
    }
    fs_ops::atomic_write(&dest, &bytes)?;
    #[cfg(unix)]
    std::fs::set_permissions(&dest, std::fs::metadata(&written)?.permissions())?;
    // The file is back by now. A locked index only means that it stays listed.
    let _ = note_unchanged(repo, &rel, blob);
    Ok(())
}

fn index_entry(rel: &Path, id: Oid, mode: u32) -> IndexEntry {
    let parts: Vec<_> = rel.iter().map(|part| part.to_string_lossy()).collect();
    IndexEntry {
        ctime: IndexTime::new(0, 0),
        mtime: IndexTime::new(0, 0),
        dev: 0,
        ino: 0,
        mode,
        uid: 0,
        gid: 0,
        file_size: 0,
        id,
        flags: 0,
        flags_extended: 0,
        path: parts.join("/").into_bytes(),
    }
}

/// Tell the index that the file on disk is what it has staged, when it is.
///
/// Git takes a file with another size than the one it staged for changed. A file
/// that was written with other line endings than git itself uses gets another
/// size here, so it would stay in the list of changes and stop every pull.
fn note_unchanged(repo: &Repository, rel: &Path, restored: Oid) -> Result<(), git2::Error> {
    let mut index = repo.index()?;
    let staged = |index: &git2::Index| index.get_path(rel, 0).map(|e| (e.id, e.mode));
    let before = staged(&index);
    if before.is_some_and(|(id, _)| id == restored) {
        index.add_path(rel)?;
        // Never stage anything that way, whatever the filters make of the file.
        if staged(&index) == before {
            index.write()?;
        }
    }
    Ok(())
}

// ----- IPC commands ------------------------------------------------------

#[tauri::command]
pub async fn git_log(
    repo_path: String,
    start: Option<String>,
    skip: Option<usize>,
    limit: Option<usize>,
) -> Result<Vec<GitCommit>, String> {
    with_repo(repo_path, move |repo, _| {
        let start = start.as_deref().map(parse_oid).transpose()?;
        let limit = limit.unwrap_or(50).min(MAX_COMMITS);
        log(repo, start, skip.unwrap_or(0), limit)
    })
    .await
}

#[tauri::command]
pub async fn git_commit_detail(
    repo_path: String,
    commit: String,
) -> Result<GitCommitDetail, String> {
    with_repo(repo_path, move |repo, _| {
        commit_detail(repo, parse_oid(&commit)?)
    })
    .await
}

/// The change a commit made to a file, or the one that waits to be committed.
#[tauri::command]
pub async fn git_file_diff(
    repo_path: String,
    path: String,
    old_path: Option<String>,
    commit: Option<String>,
    staged: bool,
) -> Result<GitFileDiff, String> {
    with_repo(repo_path, move |repo, root| {
        let change = match commit {
            Some(commit) => Change::Commit(parse_oid(&commit)?),
            None if staged => Change::Staged,
            None => Change::Unstaged,
        };
        file_diff(repo, root, &path, old_path.as_deref(), change)
    })
    .await
}

#[tauri::command]
pub async fn git_restore_file(
    repo_path: String,
    path: String,
    commit: Option<String>,
) -> Result<(), String> {
    with_repo(repo_path, move |repo, root| {
        let commit = commit.as_deref().map(parse_oid).transpose()?;
        restore_file(repo, root, &path, commit)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::git::tests::{TestRepo, commit_all, dirty, file, init_repo, read, write};
    use super::super::git::{stage_all, stage_paths};
    use super::*;

    fn root(repo: &Repository) -> &Path {
        repo.workdir().unwrap()
    }

    fn text(side: &Option<GitFileSide>) -> Option<&str> {
        side.as_ref()?.text.as_deref()
    }

    fn diff(repo: &Repository, name: &str, change: Change) -> GitFileDiff {
        file_diff(repo, root(repo), name, None, change).unwrap()
    }

    /// main.tex goes through "one" and "two"; old.tex exists in the first
    /// commit only.
    fn two_commits(label: &str) -> (TestRepo, Oid, Oid) {
        let repo = init_repo(label);
        write(&repo, "main.tex", "one\n");
        write(&repo, "old.tex", "a line\nanother line\nand a third\n");
        let first = commit_all(&repo, "Start the thesis\n\nWith an outline.");
        write(&repo, "main.tex", "two\n");
        std::fs::remove_file(file(&repo, "old.tex")).unwrap();
        let second = commit_all(&repo, "Rewrite the start");
        (repo, first, second)
    }

    #[test]
    fn the_log_is_read_in_pages_that_stay_put() {
        let repo = init_repo("log");
        assert!(log(&repo, None, 0, 10).unwrap().is_empty());
        for n in 0..5 {
            write(&repo, "main.tex", &format!("{n}\n"));
            commit_all(&repo, &format!("commit {n}\n\nmore"));
        }
        let first = log(&repo, None, 0, 2).unwrap();
        let subjects =
            |page: &[GitCommit]| page.iter().map(|c| c.message.clone()).collect::<Vec<_>>();
        assert_eq!(subjects(&first), ["commit 4", "commit 3"]);
        let start = parse_oid(&first[0].oid).unwrap();

        write(&repo, "main.tex", "later\n");
        commit_all(&repo, "later");

        let second = log(&repo, Some(start), 2, 2).unwrap();
        assert_eq!(subjects(&second), ["commit 2", "commit 1"]);
        let last = log(&repo, Some(start), 4, 2).unwrap();
        assert_eq!(subjects(&last), ["commit 0"]);
    }

    /// A commit with files a checkout on this computer could not all write.
    fn commit_of(repo: &Repository, files: &[(&str, &str, i32)]) -> Oid {
        let mut tree = repo.treebuilder(None).unwrap();
        for (name, text, mode) in files {
            let blob = repo.blob(text.as_bytes()).unwrap();
            tree.insert(name, blob, *mode).unwrap();
        }
        commit_tree(repo, tree.write().unwrap())
    }

    fn commit_tree(repo: &Repository, tree: Oid) -> Oid {
        let author = git2::Signature::now("A", "a@example.com").unwrap();
        let tree = repo.find_tree(tree).unwrap();
        repo.commit(None, &author, &author, "add", &tree, &[])
            .unwrap()
    }

    /// Windows and macOS have one file where the commit has two.
    #[test]
    fn a_restored_file_is_the_one_with_exactly_that_name() {
        let repo = init_repo("fold");
        repo.config()
            .unwrap()
            .set_bool("core.ignorecase", true)
            .unwrap();
        for (mode, theirs) in [(0o100_644, "other"), (0o120_000, "../outside.txt")] {
            let files = [("main.tex", "shown", 0o100_644), ("MAIN.TEX", theirs, mode)];
            let commit = commit_of(&repo, &files);
            let shown = diff(&repo, "main.tex", Change::Commit(commit));
            assert_eq!(text(&shown.after), Some("shown"));
            restore_file(&repo, root(&repo), "main.tex", Some(commit)).unwrap();
            assert_eq!(read(&repo, "main.tex"), "shown", "{mode:o}");
        }
    }

    #[test]
    fn a_few_objects_that_describe_a_million_files_are_refused() {
        let repo = init_repo("bomb");
        let blob = repo.blob(b"x").unwrap();
        let mut tree = repo.treebuilder(None).unwrap();
        for n in 0..10 {
            tree.insert(format!("{n}.tex"), blob, 0o100_644).unwrap();
        }
        let mut id = tree.write().unwrap();
        for _ in 0..5 {
            let mut tree = repo.treebuilder(None).unwrap();
            for n in 0..10 {
                tree.insert(format!("{n}"), id, 0o040_000).unwrap();
            }
            id = tree.write().unwrap();
        }
        let commit = commit_tree(&repo, id);
        assert!(matches!(
            commit_detail(&repo, commit),
            Err(GitError::TooManyChanges)
        ));
    }

    #[test]
    fn long_paths_and_many_equal_entries_are_refused_as_well() {
        let repo = init_repo("wide");
        let blobs = [repo.blob(b"x").unwrap(), repo.blob(b"y").unwrap()];
        let folder = |entries: &[(String, Oid, i32)]| {
            let mut tree = repo.treebuilder(None).unwrap();
            for (name, id, mode) in entries {
                tree.insert(name, *id, *mode).unwrap();
            }
            tree.write().unwrap()
        };
        let refused = |id: Oid| {
            let commit = commit_tree(&repo, id);
            matches!(commit_detail(&repo, commit), Err(GitError::TooManyChanges))
        };

        let files = folder(&[("a.tex".to_string(), blobs[0], 0o100_644)]);
        assert!(refused(folder(&[("n".repeat(5_000), files, 0o040_000)])));

        // Two thousand folders with the same four thousand files, of which one
        // is different in the next commit.
        let versions = blobs.map(|first| {
            let files: Vec<_> = (0..4_000)
                .map(|n| {
                    let blob = if n == 0 { first } else { blobs[0] };
                    (format!("{n}.tex"), blob, 0o100_644)
                })
                .collect();
            let files = folder(&files);
            let folders: Vec<_> = (0..2_000)
                .map(|n| (format!("{n}"), files, 0o040_000))
                .collect();
            folder(&folders)
        });
        let [before, after] = versions.map(|id| repo.find_tree(id).unwrap());
        assert!(matches!(
            super::super::git::ensure_listable(&repo, Some(&before), &after),
            Err(GitError::TooManyChanges)
        ));
    }

    #[test]
    fn the_log_and_the_search_for_renames_do_not_grow_with_the_repository() {
        let repo = init_repo("long");
        write(&repo, "main.tex", "one\n");
        // Twice the same, and twice nearly the same: 20 MB each.
        let table = "1,2,3,4,5,6,7,8,9\n".repeat(20 << 20 >> 4);
        write(&repo, "moved.csv", &format!("a{table}"));
        write(&repo, "edited.csv", &format!("b{table}"));
        commit_all(&repo, &"word ".repeat(10_000));
        let page = log(&repo, None, 0, 10).unwrap();
        assert_eq!(page[0].message.chars().count(), MAX_SUMMARY_CHARS);

        std::fs::rename(file(&repo, "moved.csv"), file(&repo, "here.csv")).unwrap();
        std::fs::remove_file(file(&repo, "edited.csv")).unwrap();
        write(&repo, "there.csv", &format!("c{table}"));
        let commit = commit_all(&repo, "move");
        let files = commit_detail(&repo, commit).unwrap().files;
        let mut kinds: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.kind)).collect();
        kinds.sort_unstable();
        let expected = [
            ("edited.csv", "deleted"),
            ("here.csv", "renamed"),
            ("there.csv", "added"),
        ];
        assert_eq!(kinds, expected);
    }

    #[test]
    fn a_commit_lists_what_it_changed() {
        let (repo, first, second) = two_commits("detail");
        let detail = commit_detail(&repo, first).unwrap();
        assert_eq!(detail.message, "Start the thesis\n\nWith an outline.");
        assert_eq!(detail.parent, None);
        assert!(detail.files.iter().all(|f| f.kind == "added"));

        let detail = commit_detail(&repo, second).unwrap();
        assert_eq!(detail.parent, Some(first.to_string()));
        let files: Vec<_> = detail.files.iter().map(|f| (&*f.path, f.kind)).collect();
        assert_eq!(files, [("main.tex", "modified"), ("old.tex", "deleted")]);
        assert!(matches!(
            commit_detail(&repo, Oid::ZERO_SHA1),
            Err(GitError::NoSuchCommit(_))
        ));
    }

    #[test]
    fn a_renamed_file_is_compared_with_its_old_name() {
        let repo = init_repo("rename");
        let body = "a line\nanother line\nand a third\n";
        write(&repo, "old.tex", body);
        commit_all(&repo, "first");
        std::fs::remove_file(file(&repo, "old.tex")).unwrap();
        write(&repo, "chapters/new.tex", &format!("{body}one more\n"));
        let commit = commit_all(&repo, "move");

        let detail = commit_detail(&repo, commit).unwrap();
        assert_eq!(detail.files.len(), 1);
        assert_eq!(detail.files[0].kind, "renamed");
        assert_eq!(detail.files[0].old_path.as_deref(), Some("old.tex"));
        let diff = file_diff(
            &repo,
            root(&repo),
            "chapters/new.tex",
            Some("old.tex"),
            Change::Commit(commit),
        )
        .unwrap();
        assert_eq!(text(&diff.before), Some(body));
    }

    #[test]
    fn a_diff_has_the_two_texts_of_the_change_it_is_about() {
        let (repo, first, second) = two_commits("diff");
        write(&repo, "main.tex", "three\n");
        stage_all(&repo).unwrap();
        write(&repo, "main.tex", "four\n");

        let sides = |change| {
            let d = diff(&repo, "main.tex", change);
            (
                text(&d.before).map(str::to_string),
                text(&d.after).map(str::to_string),
            )
        };
        let pair = |a: &str, b: &str| (Some(a.to_string()), Some(b.to_string()));
        assert_eq!(sides(Change::Unstaged), pair("three\n", "four\n"));
        assert_eq!(sides(Change::Staged), pair("two\n", "three\n"));
        assert_eq!(sides(Change::Commit(second)), pair("one\n", "two\n"));
        assert_eq!(
            sides(Change::Commit(first)),
            (None, Some("one\n".to_string()))
        );

        let gone = diff(&repo, "old.tex", Change::Commit(second));
        assert!(gone.before.is_some() && gone.after.is_none());
        write(&repo, "fresh.tex", "new\n");
        let added = diff(&repo, "fresh.tex", Change::Unstaged);
        assert!(added.before.is_none());
        assert_eq!(text(&added.after), Some("new\n"));
    }

    #[test]
    fn a_diff_does_not_load_binary_or_huge_files() {
        let repo = init_repo("bounds");
        std::fs::write(file(&repo, "fig.png"), b"\x89PNG\r\n\x1a\n\0\0").unwrap();
        std::fs::write(file(&repo, "latin1.tex"), b"caf\xe9\n").unwrap();
        write(&repo, "data.csv", &"1,2,3\n".repeat(400_000));
        let kind = |name: &str, change| {
            let side = diff(&repo, name, change).after.unwrap();
            assert_eq!(side.text.is_some(), side.kind == "text", "{name}");
            side.kind
        };
        assert_eq!(kind("fig.png", Change::Unstaged), "binary");
        assert_eq!(kind("data.csv", Change::Unstaged), "large");
        // Project history keeps UTF-8 only, and reading stops inside a character.
        let lossy = |text: Vec<u8>| {
            std::fs::write(file(&repo, "long.tex"), text).unwrap();
            let side = diff(&repo, "long.tex", Change::Unstaged).after.unwrap();
            assert_eq!(side.kind, "large");
            side.lossy
        };
        assert!(!lossy(
            "\u{e9}".repeat(MAX_DIFF_BYTES as usize).into_bytes()
        ));
        assert!(lossy(b"caf\xe9\n".repeat(MAX_DIFF_BYTES as usize / 4)));
        // Only text can be kept when a change is discarded.
        let mut scan = b"%PDF-1.7\n\0".to_vec();
        scan.resize(MAX_DIFF_BYTES as usize + 10, b'x');
        std::fs::write(file(&repo, "scan.pdf"), scan).unwrap();
        assert_eq!(kind("scan.pdf", Change::Unstaged), "binary");
        let commit = commit_all(&repo, "add");
        assert_eq!(kind("fig.png", Change::Commit(commit)), "binary");
        assert_eq!(kind("data.csv", Change::Commit(commit)), "large");
        let latin1 = diff(&repo, "latin1.tex", Change::Commit(commit));
        assert_eq!(text(&latin1.after), Some("caf\u{fffd}\n"));
        assert!(latin1.after.unwrap().lossy);
        // The character itself is ordinary text, often copied out of a PDF.
        write(&repo, "pasted.tex", "caf\u{fffd}\n");
        let pasted = diff(&repo, "pasted.tex", Change::Unstaged);
        assert!(!pasted.after.unwrap().lossy);
    }

    #[test]
    fn a_diff_stays_inside_the_project_and_out_of_git_itself() {
        let repo = init_repo("inside");
        write(&repo, "main.tex", "one\n");
        write(&repo, ".typeward/project.json", "{}");
        let outside = root(&repo).with_extension("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.tex"), "secret").unwrap();
        fs_ops::test_link_dir(&outside, &file(&repo, "linked"));

        for name in [
            "../x.tex",
            ".git/config",
            ".GIT/config",
            ".typeward/project.json",
        ] {
            let read = file_diff(&repo, root(&repo), name, None, Change::Unstaged);
            assert!(matches!(read, Err(GitError::InvalidPath(_))), "{name}");
            assert!(restore_file(&repo, root(&repo), name, None).is_err());
        }
        let behind = diff(&repo, "linked/secret.tex", Change::Unstaged);
        assert!(behind.after.is_none());
        let link = diff(&repo, "linked", Change::Unstaged);
        assert_eq!(link.after.unwrap().kind, "other");
        std::fs::remove_dir_all(outside).unwrap();
    }

    #[test]
    fn restoring_from_a_commit_changes_the_file_and_nothing_else() {
        let (repo, first, _) = two_commits("restore");
        write(&repo, "other.tex", "staged\n");
        stage_paths(&repo, &["other.tex".to_string()]).unwrap();

        restore_file(&repo, root(&repo), "main.tex", Some(first)).unwrap();
        assert_eq!(read(&repo, "main.tex"), "one\n");
        // A change to review and commit, not one that is staged already.
        let status = repo.status_file(Path::new("main.tex")).unwrap();
        assert_eq!(status, git2::Status::WT_MODIFIED);

        // A file that no longer exists comes back, with its folder.
        restore_file(&repo, root(&repo), "old.tex", Some(first)).unwrap();
        assert!(read(&repo, "old.tex").starts_with("a line"));
        assert_eq!(dirty(&repo), ["main.tex", "old.tex", "other.tex"]);
        assert!(matches!(
            restore_file(&repo, root(&repo), "other.tex", Some(first)),
            Err(GitError::NotInVersion(_))
        ));
    }

    #[test]
    fn discarding_goes_back_to_what_is_staged_or_committed() {
        let (repo, ..) = two_commits("discard");
        write(&repo, "main.tex", "edited\n");
        restore_file(&repo, root(&repo), "main.tex", None).unwrap();
        assert_eq!(read(&repo, "main.tex"), "two\n");
        assert!(dirty(&repo).is_empty());

        write(&repo, "main.tex", "staged\n");
        stage_all(&repo).unwrap();
        write(&repo, "main.tex", "edited\n");
        restore_file(&repo, root(&repo), "main.tex", None).unwrap();
        assert_eq!(read(&repo, "main.tex"), "staged\n");

        std::fs::remove_file(file(&repo, "main.tex")).unwrap();
        restore_file(&repo, root(&repo), "main.tex", None).unwrap();
        assert_eq!(read(&repo, "main.tex"), "staged\n");
    }

    #[test]
    fn a_restored_file_gets_the_line_endings_the_project_asks_for() {
        let repo = init_repo("eol");
        write(&repo, ".gitattributes", "*.tex text eol=crlf\n");
        write(&repo, "ch/main.tex", "one\r\ntwo\r\n");
        let commit = commit_all(&repo, "first");
        write(&repo, "ch/main.tex", "edited\r\n");
        restore_file(&repo, root(&repo), "ch/main.tex", None).unwrap();
        assert_eq!(read(&repo, "ch/main.tex"), "one\r\ntwo\r\n");
        write(&repo, "ch/main.tex", "edited\r\n");
        restore_file(&repo, root(&repo), "ch/main.tex", Some(commit)).unwrap();
        assert_eq!(read(&repo, "ch/main.tex"), "one\r\ntwo\r\n");
        assert!(dirty(&repo).is_empty());
    }

    /// Git for Windows turns this conversion on by default, and the editor writes
    /// new files with plain line feeds.
    #[test]
    fn a_discarded_file_is_unchanged_whatever_line_endings_it_had() {
        let repo = init_repo("eol-convert");
        repo.config()
            .unwrap()
            .set_bool("core.autocrlf", true)
            .unwrap();
        write(&repo, "main.tex", "one\ntwo\n");
        let commit = commit_all(&repo, "first");
        for source in [None, Some(commit)] {
            write(&repo, "main.tex", "edited\n");
            restore_file(&repo, root(&repo), "main.tex", source).unwrap();
            assert_eq!(read(&repo, "main.tex"), "one\r\ntwo\r\n");
            assert!(dirty(&repo).is_empty(), "{source:?}");
        }
    }

    #[test]
    fn a_name_is_not_a_pattern_when_restoring() {
        let repo = init_repo("restore-literal");
        write(&repo, "fig[1].tex", "one\n");
        write(&repo, "fig1.tex", "one\n");
        commit_all(&repo, "first");
        write(&repo, "fig[1].tex", "two\n");
        write(&repo, "fig1.tex", "two\n");
        restore_file(&repo, root(&repo), "fig[1].tex", None).unwrap();
        assert_eq!(read(&repo, "fig[1].tex"), "one\n");
        assert_eq!(read(&repo, "fig1.tex"), "two\n");
    }

    #[test]
    fn restoring_never_writes_outside_the_project_or_over_a_folder() {
        let repo = init_repo("restore-outside");
        write(&repo, "ch/a.tex", "one\n");
        write(&repo, "b", "one\n");
        write(
            &repo,
            "fig.png",
            "version https://git-lfs.github.com/spec/v1\n",
        );
        let commit = commit_all(&repo, "first");
        let outside = root(&repo).with_extension("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("a.tex"), "theirs\n").unwrap();
        std::fs::remove_dir_all(file(&repo, "ch")).unwrap();
        fs_ops::test_link_dir(&outside, &file(&repo, "ch"));

        for commit in [None, Some(commit)] {
            assert!(restore_file(&repo, root(&repo), "ch/a.tex", commit).is_err());
        }
        assert_eq!(
            std::fs::read_to_string(outside.join("a.tex")).unwrap(),
            "theirs\n"
        );
        write(&repo, "hooks/pre-commit", "run me\n");
        let hook = commit_all(&repo, "a folder");
        std::fs::remove_dir_all(file(&repo, "hooks")).unwrap();
        fs_ops::test_link_dir(&repo.path().join("hooks"), &file(&repo, "hooks"));
        assert!(restore_file(&repo, root(&repo), "hooks/pre-commit", Some(hook)).is_err());
        assert!(!repo.path().join("hooks/pre-commit").exists());

        std::fs::remove_file(file(&repo, "b")).unwrap();
        write(&repo, "b/kept.tex", "mine\n");
        assert!(matches!(
            restore_file(&repo, root(&repo), "b", None),
            Err(GitError::NotAFile(_))
        ));
        assert_eq!(read(&repo, "b/kept.tex"), "mine\n");
        assert!(matches!(
            restore_file(&repo, root(&repo), "fig.png", None),
            Err(GitError::StoredWithLfs(_))
        ));
        std::fs::remove_dir_all(outside).unwrap();
    }
}
