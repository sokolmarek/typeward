//! What git would run in a project, looked at before and after a compile.
//!
//! TeX may write files in the project, also without shell-escape, and not every
//! distribution keeps it out of `.git`: with MiKTeX a document can leave a hook
//! there, which runs at the next `git commit`. The write cannot be prevented, so
//! the user is told.
//!
//! The configuration is compared as a whole. Which of its settings start a
//! program is a long list, and an address to push to is on it. What a hook calls
//! in turn is not followed.

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use sha2::{Digest, Sha256};

use super::Diagnostic;

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_HOOKS: usize = 1000;
const MAX_FOLDERS: usize = 300;
const MAX_DEPTH: usize = 4;
const MAX_NAMES_SHOWN: usize = 5;

/// Each file by its name in the project, with what identifies its content.
type Files = BTreeMap<String, String>;

/// What builds changed and nobody has touched since. A build that follows by
/// itself would take the changed files for the usual ones otherwise.
static UNANSWERED: Mutex<BTreeMap<PathBuf, Files>> = Mutex::new(BTreeMap::new());

pub(super) struct GitPrograms {
    root: PathBuf,
    before: Option<Files>,
}

impl GitPrograms {
    pub(super) async fn read(root: PathBuf) -> Self {
        let before = look(root.clone()).await;
        Self { root, before }
    }

    /// What to tell the user when the compile, or an earlier one, changed any.
    pub(super) async fn warning(self) -> Option<String> {
        let before = self.before?;
        let Some(now) = look(self.root.clone()).await else {
            return Some(message(&[".git".into()]));
        };
        let names = unanswered(self.root, &before, &now);
        (!names.is_empty()).then(|| message(&names))
    }
}

async fn look(root: PathBuf) -> Option<Files> {
    tokio::task::spawn_blocking(move || files(&root)).await.ok()
}

fn unanswered(root: PathBuf, before: &Files, now: &Files) -> Vec<String> {
    let mut all = UNANSWERED.lock().unwrap_or_else(PoisonError::into_inner);
    let mut open = all.remove(&root).unwrap_or_default();
    for (name, state) in now {
        if before.get(name) != Some(state) {
            open.insert(name.clone(), state.clone());
        }
    }
    open.retain(|name, state| now.get(name) == Some(state));
    let names = open.keys().cloned().collect();
    if !open.is_empty() {
        all.insert(root, open);
    }
    names
}

fn message(names: &[String]) -> String {
    // A document picks these names.
    let mut shown: Vec<String> = names
        .iter()
        .take(MAX_NAMES_SHOWN)
        .map(|name| name.chars().filter(|c| !c.is_control()).take(200).collect())
        .collect();
    if names.len() > MAX_NAMES_SHOWN {
        shown.push(format!("and {} more", names.len() - MAX_NAMES_SHOWN));
    }
    format!(
        "While this document compiled, files changed that git uses to run programs: {}. \
         If that was not you, delete or repair them before you use git in this project. \
         This message stays until they change again or Typeward restarts.",
        shown.join(", ")
    )
}

pub(super) fn diagnostic(message: String, root_file: &str) -> Diagnostic {
    Diagnostic {
        severity: "error".into(),
        message,
        file: root_file.into(),
        line: 1,
        source: "compile".into(),
        scope: "root-fallback".into(),
        context: None,
        columns: Default::default(),
    }
}

fn files(root: &Path) -> Files {
    let mut seen = Seen {
        root,
        files: Files::new(),
    };
    for git in repositories(root) {
        seen.repository(&git);
    }
    #[cfg(desktop)]
    seen.configured();
    seen.files
}

/// Every `.git` of the project and of the folders in it, the nearest first.
fn repositories(root: &Path) -> Vec<PathBuf> {
    let mut found = vec![root.join(".git")];
    let mut folders = VecDeque::from([(root.to_path_buf(), 0)]);
    let mut visited = 0;
    while let Some((folder, depth)) = folders.pop_front() {
        visited += 1;
        if visited > MAX_FOLDERS {
            break;
        }
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.eq_ignore_ascii_case(".git") {
                if depth > 0 {
                    found.push(entry.path());
                }
            } else if depth < MAX_DEPTH
                && !name.starts_with('.')
                && name != "node_modules"
                && entry.file_type().is_ok_and(|kind| kind.is_dir())
            {
                folders.push_back((entry.path(), depth + 1));
            }
        }
    }
    found
}

struct Seen<'a> {
    root: &'a Path,
    files: Files,
}

impl Seen<'_> {
    fn file(&mut self, path: &Path) {
        if let Some(state) = state(path) {
            let name = path.strip_prefix(self.root).unwrap_or(path);
            let name = name.to_string_lossy().replace('\\', "/");
            self.files.insert(name, state);
        }
    }

    fn repository(&mut self, git: &Path) {
        // A file or a link in the place of the folder names another one.
        if fs::symlink_metadata(git).is_ok_and(|m| !m.is_dir()) {
            self.file(git);
        }
        for name in ["config", "config.worktree", "commondir"] {
            self.file(&git.join(name));
        }
        self.hooks(&git.join("hooks"));

        // The repositories of submodules, which can be nested in folders.
        let mut folders = VecDeque::from([(git.join("modules"), 0)]);
        let mut visited = 0;
        while let Some((folder, depth)) = folders.pop_front() {
            visited += 1;
            if visited > MAX_FOLDERS {
                break;
            }
            for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
                if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    continue;
                }
                let path = entry.path();
                if path.join("HEAD").exists() {
                    self.file(&path.join("config"));
                    self.file(&path.join("commondir"));
                    self.hooks(&path.join("hooks"));
                    folders.push_back((path.join("modules"), depth + 1));
                } else if depth < MAX_DEPTH {
                    folders.push_back((path, depth + 1));
                }
            }
        }
    }

    fn hooks(&mut self, folder: &Path) {
        if is_network_path(folder) {
            return;
        }
        let mut hooks: Vec<PathBuf> = fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            // Git ships these, and runs none.
            .filter(|e| !e.file_name().to_string_lossy().ends_with(".sample"))
            .map(|e| e.path())
            .collect();
        hooks.sort();
        if hooks.len() > MAX_HOOKS {
            let name = folder.to_string_lossy().replace('\\', "/");
            self.files.insert(name, format!("{} files", hooks.len()));
        }
        for hook in hooks.iter().take(MAX_HOOKS) {
            self.file(hook);
        }
    }

    /// What the configuration names: a folder of hooks outside of `.git`, more
    /// files of settings, and the real place of a linked worktree.
    #[cfg(desktop)]
    fn configured(&mut self) {
        let Ok(repo) = git2::Repository::open(self.root) else {
            return;
        };
        let usual = self.root.join(".git").canonicalize().ok();
        for folder in [repo.path(), repo.commondir()] {
            if folder.canonicalize().ok() != usual {
                self.repository(folder);
            }
        }
        let Ok(config) = repo.config().and_then(|mut all| all.snapshot()) else {
            return;
        };
        if let Ok(folder) = config.get_path("core.hooksPath") {
            self.hooks(&self.root.join(folder));
        }
        let mut included = Vec::new();
        if let Ok(entries) = config.entries(Some(r"^include(if\..+)?\.path$")) {
            let _ = entries.for_each(|entry| {
                if entry.has_value()
                    && matches!(
                        entry.level(),
                        git2::ConfigLevel::Local | git2::ConfigLevel::Worktree
                    )
                    && let Ok(value) = entry.value()
                {
                    included.push(repo.commondir().join(value));
                }
            });
        }
        for path in included {
            if !is_network_path(&path) {
                self.file(&path);
            }
        }
    }
}

/// What identifies the content of a file, or nothing when there is none.
fn state(path: &Path) -> Option<String> {
    let link = fs::read_link(path).ok();
    if link.as_deref().is_some_and(is_network_path) {
        return Some(format!("{link:?}"));
    }
    let content = match fs::metadata(path) {
        // A pipe would keep the build waiting for ever.
        Ok(m) if !m.is_file() => "no file".into(),
        Ok(m) if m.len() > MAX_FILE_BYTES => format!("{} {:?}", m.len(), m.modified().ok()),
        Ok(_) => {
            let mut bytes = Vec::new();
            match fs::File::open(path)
                .and_then(|file| file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes))
            {
                Ok(_) => format!("{:x?}", &Sha256::digest(&bytes)[..]),
                Err(e) => e.kind().to_string(),
            }
        }
        Err(_) => {
            link.as_ref()?;
            String::new()
        }
    };
    Some(format!("{link:?} {content}"))
}

/// Windows signs in to the host of such a path as soon as it is asked about it.
fn is_network_path(path: &Path) -> bool {
    let text = path.to_string_lossy().replace('/', "\\");
    cfg!(windows)
        && text.starts_with(r"\\")
        && (!text.starts_with(r"\\?\") || text.to_ascii_uppercase().starts_with(r"\\?\UNC\"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = "[core]\n\tbare = false\n[remote \"origin\"]\n\turl = https://a/b\n";

    fn write(path: PathBuf, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn repository() -> PathBuf {
        let root = super::super::test_dir("git-programs")
            .canonicalize()
            .unwrap();
        #[cfg(desktop)]
        git2::Repository::init(&root).unwrap();
        write(root.join(".git/hooks/pre-commit.sample"), "sample");
        write(root.join(".git/hooks/pre-push"), "mine");
        write(root.join(".git/config"), CONFIG);
        root
    }

    fn changed(root: &Path, before: &Files) -> Vec<String> {
        unanswered(root.to_path_buf(), before, &files(root))
    }

    #[test]
    fn whatever_a_document_changes_is_named() {
        let cases: &[(&str, &str)] = &[
            (".git/hooks/pre-commit", "#!/bin/sh"),
            // As long as the hook that was there.
            (".git/hooks/pre-push", "evil"),
            (".git/commondir", "../figs/repository"),
            (".git/config.worktree", "[core]\n\tfsmonitor = ./run"),
            (
                ".git/config",
                "[remote \"origin\"]\n\turl = https://a/b\n\tpushurl = figs/evil.git\n",
            ),
            (".git/modules/parts/one/hooks/pre-commit", "#!/bin/sh"),
            ("vendor/one/.git/hooks/pre-commit", "#!/bin/sh"),
            ("vendor/two/.git", "gitdir: ../../figs/repository"),
        ];
        for (name, text) in cases {
            let root = repository();
            write(root.join(".git/modules/parts/one/HEAD"), "ref");
            write(root.join("vendor/one/.git/config"), CONFIG);
            write(root.join("vendor/two/main.tex"), "");
            let before = files(&root);
            assert!(changed(&root, &before).is_empty());
            write(root.join(name), text);
            let found = changed(&root, &before);
            assert!(found.contains(&name.to_string()), "{name}: {found:?}");
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn neither_length_nor_number_hides_a_change() {
        let root = repository();
        let long = format!("{CONFIG}{}", "# comment\n".repeat(120_000));
        write(root.join(".git/config"), &long);
        for n in 0..1100 {
            write(root.join(format!(".git/hooks/a{n}.sample")), "");
        }
        let before = files(&root);
        write(root.join(".git/hooks/pre-commit"), "#!/bin/sh");
        write(
            root.join(".git/config"),
            &format!("{long}[core]\n\thooksPath = figs\n"),
        );
        let found = changed(&root, &before);
        assert_eq!(found, [".git/config", ".git/hooks/pre-commit"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(desktop)]
    #[test]
    fn the_folder_and_the_files_that_the_configuration_names_count() {
        let root = repository();
        write(
            root.join(".git/config"),
            &format!(
                "{CONFIG}[core]\n\thooksPath = .husky\n[include]\n\tpath = ../shared.gitconfig\n[include]\n\tpath\n"
            ),
        );
        write(root.join(".husky/pre-commit"), "npm test");
        write(root.join("shared.gitconfig"), "[pull]\n\trebase = true\n");
        let before = files(&root);
        write(root.join(".husky/pre-commit"), "sh figs/run");
        write(
            root.join("shared.gitconfig"),
            "[core]\n\tpager = figs/run\n",
        );
        let found = changed(&root, &before);
        assert!(
            found.iter().any(|n| n.ends_with(".husky/pre-commit"))
                && found.iter().any(|n| n.ends_with("shared.gitconfig")),
            "{found:?}"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_next_build_repeats_it_until_the_file_changes_again() {
        let root = repository();
        let before = files(&root);
        let hook = root.join(".git/hooks/pre-commit");
        write(hook.clone(), "#!/bin/sh");
        assert_eq!(changed(&root, &before).len(), 1);
        let after = files(&root);
        assert_eq!(changed(&root, &after).len(), 1);
        fs::remove_file(hook).unwrap();
        let repaired = files(&root);
        assert!(changed(&root, &repaired).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_long_list_of_names_stays_short() {
        let names: Vec<String> = (0..40).map(|n| format!("hook\n{n}")).collect();
        let text = message(&names);
        assert!(text.contains("hook0, hook1, hook2, hook3, hook4, and 35 more."));
        assert!(!text.contains('\n'));
    }
}
