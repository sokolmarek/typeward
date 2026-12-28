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
//!
//! libgit2 stays out of this. A document can write a configuration that keeps it
//! busy for ever, or one that its bindings panic on, and then nothing is said.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use sha2::{Digest, Sha256};

use super::Diagnostic;

const TIME_LIMIT: Duration = Duration::from_secs(10);
/// For one file. A longer one is told by its length and its time.
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// For all files of one look together, as are the limits below. A project that
/// is over a limit from the start is only watched up to it.
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 50_000;
const MAX_FILES: usize = 5_000;
const MAX_REPOSITORIES: usize = 200;
const MAX_CONFIGS: usize = 400;
const MAX_FOLDERS: usize = 300;
const MAX_DEPTH: usize = 4;
const MAX_NAMES_SHOWN: usize = 5;

/// Stands for all that a look had no time or no room for.
const THE_REST: &str = "more in .git than could be read";

/// Each file by its name in the project, with what identifies its content.
type Files = BTreeMap<String, String>;

/// A folder of git, with the folder whose files it keeps if that is known.
type Repository = (PathBuf, Option<PathBuf>);

/// What builds changed and nobody has touched since. A build that follows by
/// itself would take the changed files for the usual ones otherwise.
static UNANSWERED: Mutex<BTreeMap<PathBuf, Files>> = Mutex::new(BTreeMap::new());

pub(super) struct GitPrograms {
    root: PathBuf,
    before: Option<Look>,
}

impl GitPrograms {
    pub(super) async fn read(root: PathBuf) -> Self {
        let before = look(root.clone(), BTreeSet::new()).await;
        Self { root, before }
    }

    /// What to tell the user when the compile, or an earlier one, changed any.
    pub(super) async fn warning(self) -> Option<String> {
        let known = self.before.as_ref().map(|b| b.repositories.clone());
        let now = look(self.root.clone(), known.unwrap_or_default()).await;
        let names = unanswered(self.root, self.before.as_ref(), now.as_ref());
        (!names.is_empty()).then(|| message(&names))
    }
}

async fn look(root: PathBuf, known: BTreeSet<Repository>) -> Option<Look> {
    let looking = tokio::task::spawn_blocking(move || Look::at(&root, &known));
    tokio::time::timeout(TIME_LIMIT, looking).await.ok()?.ok()
}

fn unanswered(root: PathBuf, before: Option<&Look>, now: Option<&Look>) -> Vec<String> {
    let mut all = UNANSWERED.lock().unwrap_or_else(PoisonError::into_inner);
    let mut open = all.remove(&root).unwrap_or_default();
    match (before, now) {
        (Some(before), Some(now)) => {
            for (name, state) in &now.files {
                if before.files.get(name) != Some(state) {
                    open.insert(name.clone(), state.clone());
                }
            }
            if now.cut && !before.cut {
                open.insert(THE_REST.into(), String::new());
            }
            open.retain(|name, state| {
                now.files.get(name) == Some(state) || (now.cut && name == THE_REST)
            });
        }
        (Some(_), None) => {
            open.insert(THE_REST.into(), String::new());
        }
        // Never seen in time, so nothing can be said about a change.
        (None, _) => {}
    }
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

#[derive(Default)]
struct Look {
    root: PathBuf,
    files: Files,
    repositories: BTreeSet<Repository>,
    configs: BTreeSet<Repository>,
    /// Where the user's own settings put the hooks of every repository.
    usual_hooks: Vec<String>,
    entries: usize,
    bytes: u64,
    /// A limit was reached.
    cut: bool,
}

impl Look {
    /// `known` are the repositories of an earlier look. A document could hide
    /// them behind enough new folders.
    fn at(root: &Path, known: &BTreeSet<Repository>) -> Self {
        let mut look = Self {
            root: root.to_path_buf(),
            ..Self::default()
        };
        if let Some(home) = dirs::home_dir() {
            for file in [".gitconfig", ".config/git/config"] {
                let settings = look.paths_in(&home.join(file));
                look.usual_hooks.extend(settings.hooks);
            }
        }
        look.repository(&root.join(".git"), Some(root));
        for (git, files) in known {
            look.repository(git, files.as_deref());
        }
        look.nested();
        look
    }

    fn list(&mut self, folder: &Path) -> Vec<fs::DirEntry> {
        if is_network_path(folder) {
            return Vec::new();
        }
        let left = MAX_ENTRIES - self.entries;
        let found: Vec<_> = fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .take(left)
            .collect();
        self.entries += found.len();
        self.cut |= found.len() == left;
        found
    }

    fn file(&mut self, path: &Path) {
        if self.files.len() >= MAX_FILES {
            self.cut = true;
            return;
        }
        let link = fs::read_link(path).ok();
        if is_network_path(path) || link.as_deref().is_some_and(is_network_path) {
            return;
        }
        let content = match fs::metadata(path) {
            // Reading a pipe would never end.
            Ok(m) if !m.is_file() => "no file".into(),
            Ok(m) if m.len() > MAX_FILE_BYTES || self.bytes + m.len() > MAX_BYTES => {
                self.cut |= m.len() <= MAX_FILE_BYTES;
                format!("{} {:?}", m.len(), m.modified().ok())
            }
            Ok(m) => {
                self.bytes += m.len();
                read(path).map_or("unreadable".into(), |bytes| {
                    format!("{:x?}", &Sha256::digest(&bytes)[..])
                })
            }
            Err(_) if link.is_some() => "nothing".into(),
            Err(_) => return,
        };
        let name = path.strip_prefix(&self.root).unwrap_or(path);
        let name = name.to_string_lossy().replace('\\', "/");
        self.files.insert(name, format!("{link:?} {content}"));
    }

    fn repository(&mut self, git: &Path, files: Option<&Path>) {
        if is_network_path(git) {
            return;
        }
        let Ok(kind) = fs::symlink_metadata(git) else {
            return;
        };
        if !kind.is_dir() {
            // A file or a link in the place of the folder names another one.
            self.file(git);
            if fs::read_link(git).is_ok_and(|to| is_network_path(&to)) {
                return;
            }
        }
        if kind.is_file() {
            let text = text(git);
            if let (Some(to), Some(parent)) = (text.strip_prefix("gitdir:"), git.parent()) {
                self.repository(&parent.join(to.trim()), files);
            }
            return;
        }
        let Ok(git) = git.canonicalize() else {
            return;
        };
        if self.repositories.len() >= MAX_REPOSITORIES {
            self.cut = true;
            return;
        }
        let this = (git.clone(), files.map(Path::to_path_buf));
        if !self.repositories.insert(this) {
            return;
        }

        self.config(&git.join("config"), files);
        self.config(&git.join("config.worktree"), files);
        self.hooks(&git.join("hooks"));
        if let Some(files) = files {
            for hooks in self.usual_hooks.clone() {
                self.hooks(&files.join(hooks));
            }
        }
        let shared = git.join("commondir");
        self.file(&shared);
        let shared = text(&shared);
        if !shared.trim().is_empty() {
            self.repository(&git.join(shared.trim()), files);
        }
        for worktree in self.list(&git.join("worktrees")) {
            self.repository(&worktree.path(), None);
        }
        // The repositories of submodules, which can be nested in folders.
        let mut folders = VecDeque::from([(git.join("modules"), 0)]);
        while let Some((folder, depth)) = folders.pop_front() {
            for entry in self.list(&folder) {
                let path = entry.path();
                if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    continue;
                }
                if path.join("HEAD").exists() {
                    self.repository(&path, None);
                } else if depth < MAX_DEPTH {
                    folders.push_back((path, depth + 1));
                }
            }
        }
    }

    fn hooks(&mut self, folder: &Path) {
        for hook in self.list(folder) {
            // Git ships these, and runs none.
            if !hook.file_name().to_string_lossy().ends_with(".sample") {
                self.file(&hook.path());
            }
        }
    }

    fn config(&mut self, path: &Path, files: Option<&Path>) {
        self.file(path);
        if self.configs.len() >= MAX_CONFIGS {
            self.cut = true;
            return;
        }
        let this = (path.to_path_buf(), files.map(Path::to_path_buf));
        if !self.configs.insert(this) {
            return;
        }
        let named = self.paths_in(path);
        for hooks in named.hooks {
            self.hooks(&files.unwrap_or(&self.root).join(hooks));
        }
        for include in named.includes {
            let folder = path.parent().unwrap_or(path);
            if !is_network_path(Path::new(&include)) {
                self.config(&folder.join(include), files);
            }
        }
    }

    /// The paths that a configuration names. Which section a line is in does not
    /// matter: to watch one file too many does no harm.
    fn paths_in(&self, config: &Path) -> Named {
        let mut named = Named::default();
        if is_network_path(config) {
            return named;
        }
        for line in text(config).lines() {
            let Some((name, value)) = line.split_once('=') else {
                continue;
            };
            let name = name.trim_end().rsplit([' ', '\t', ']']).next();
            let list = match name.unwrap_or_default().to_ascii_lowercase().as_str() {
                "hookspath" => &mut named.hooks,
                "path" => &mut named.includes,
                _ => continue,
            };
            let value = value.trim();
            let value = match value.strip_prefix('"') {
                Some(quoted) => quoted.split('"').next().unwrap_or_default(),
                None => value.split([';', '#']).next().unwrap_or_default().trim(),
            };
            let value = value.replace("\\\\", "\\");
            match (value.strip_prefix("~/"), dirs::home_dir()) {
                _ if value.is_empty() => {}
                (Some(rest), Some(home)) => list.push(home.join(rest).to_string_lossy().into()),
                _ => list.push(value),
            }
        }
        named
    }

    /// The repositories in the folders of the project, the nearest first.
    fn nested(&mut self) {
        let root = self.root.clone();
        let mut folders = VecDeque::from([(root, 0)]);
        let mut visited = 0;
        while let Some((folder, depth)) = folders.pop_front() {
            visited += 1;
            if visited > MAX_FOLDERS {
                self.cut = true;
                return;
            }
            for entry in self.list(&folder) {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.eq_ignore_ascii_case(".git") {
                    if depth > 0 {
                        self.repository(&entry.path(), Some(&folder));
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
    }
}

#[derive(Default)]
struct Named {
    hooks: Vec<String>,
    includes: Vec<String>,
}

/// The start of a regular file.
fn read(path: &Path) -> Option<Vec<u8>> {
    if !fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(MAX_FILE_BYTES).read_to_end(&mut bytes))
        .ok()?;
    Some(bytes)
}

fn text(path: &Path) -> String {
    String::from_utf8_lossy(&read(path).unwrap_or_default()).into_owned()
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
    const HOOK: &str = "#!/bin/sh";

    fn write(path: PathBuf, text: impl AsRef<[u8]>) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn repository() -> PathBuf {
        let root = super::super::test_dir("git-programs")
            .canonicalize()
            .unwrap();
        write(root.join(".git/HEAD"), "ref: refs/heads/main");
        write(root.join(".git/hooks/pre-commit.sample"), "sample");
        write(root.join(".git/hooks/pre-push"), "mine");
        write(root.join(".git/config"), CONFIG);
        root
    }

    fn first(root: &Path) -> Look {
        Look::at(root, &BTreeSet::new())
    }

    fn changed(root: &Path, before: &Look) -> Vec<String> {
        let now = Look::at(root, &before.repositories);
        unanswered(root.to_path_buf(), Some(before), Some(&now))
    }

    #[test]
    fn whatever_a_document_changes_is_named() {
        let cases: &[(&str, &str)] = &[
            (".git/hooks/pre-commit", HOOK),
            // As long as the hook that was there.
            (".git/hooks/pre-push", "evil"),
            (".git/commondir", "../figs/repository"),
            (".git/config.worktree", "[core]\n\tfsmonitor = ./run"),
            (
                ".git/config",
                "[remote \"origin\"]\n\turl = https://a/b\n\tpushurl = figs/evil.git\n",
            ),
            (".git/modules/parts/one/hooks/pre-commit", HOOK),
            (".git/modules/parts/one/config.worktree", "[core]"),
            (".git/worktrees/other/commondir", "../../../figs/repository"),
            ("vendor/one/.git/hooks/pre-commit", HOOK),
            ("vendor/one/.husky/pre-commit", HOOK),
            ("vendor/two/.git", "gitdir: ../../figs/repository"),
        ];
        for (name, text) in cases {
            let root = repository();
            write(root.join(".git/modules/parts/one/HEAD"), "ref");
            write(root.join(".git/worktrees/other/commondir"), "../..");
            write(
                root.join("vendor/one/.git/config"),
                "[core] hooksPath = .husky ; ours",
            );
            write(root.join("vendor/two/main.tex"), "");
            let before = first(&root);
            assert!(changed(&root, &before).is_empty());
            write(root.join(name), text);
            assert_eq!(changed(&root, &before), [*name]);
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
        write(root.join("vendor/.git/config"), CONFIG);
        let before = first(&root);
        assert!(!before.cut);
        for n in 0..=MAX_FOLDERS {
            fs::create_dir(root.join(format!("a{n}"))).unwrap();
        }
        write(root.join("vendor/.git/hooks/pre-commit"), HOOK);
        write(root.join(".git/hooks/pre-commit"), HOOK);
        write(root.join(".git/config"), format!("{long}[core]\n"));
        assert_eq!(
            changed(&root, &before),
            [
                ".git/config",
                ".git/hooks/pre-commit",
                THE_REST,
                "vendor/.git/hooks/pre-commit",
            ]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_files_that_a_configuration_names_count() {
        let root = repository();
        write(
            root.join(".git/config"),
            format!(
                "{CONFIG}[core]\n\thookspath=\".husky\"\n[include]\n\tpath\n\tpath = ../shared/a.cfg\n"
            ),
        );
        write(root.join(".husky/pre-commit"), "npm test");
        write(root.join("shared/a.cfg"), "[include] path = b.cfg # more");
        write(root.join("shared/b.cfg"), "[pull]\n\trebase = true\n");
        let before = first(&root);
        write(root.join(".husky/pre-commit"), "sh figs/run");
        write(root.join("shared/b.cfg"), "[core]\n\tpager = figs/run\n");
        let found = changed(&root, &before);
        for name in [".husky/pre-commit", "shared/b.cfg"] {
            assert!(found.iter().any(|n| n.ends_with(name)), "{found:?}");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn settings_that_include_each_other_end() {
        let root = repository();
        let before = first(&root);
        for n in 0..9 {
            let next = format!("[include]\npath = c{}\n", n + 1).repeat(200);
            write(root.join(format!(".git/c{n}")), next);
        }
        write(root.join(".git/c9"), "[include]\npath = c0\n");
        write(
            root.join(".git/config"),
            b"[include]\npath = c0\n[core]\nhooksPath = \xff\xfe\n",
        );
        let started = std::time::Instant::now();
        assert!(changed(&root, &before).contains(&".git/config".into()));
        assert!(started.elapsed() < TIME_LIMIT / 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_next_build_repeats_it_until_the_file_changes_again() {
        let root = repository();
        let before = first(&root);
        let hook = root.join(".git/hooks/pre-commit");
        write(hook.clone(), HOOK);
        assert_eq!(changed(&root, &before).len(), 1);
        assert_eq!(changed(&root, &first(&root)).len(), 1);
        fs::remove_file(hook).unwrap();
        assert!(changed(&root, &first(&root)).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_look_that_does_not_end_counts_until_one_does() {
        let root = repository();
        let before = first(&root);
        let ask = |before, now| unanswered(root.clone(), before, now);
        assert!(ask(None, None).is_empty());
        assert_eq!(ask(Some(&before), None), [THE_REST]);
        assert_eq!(ask(None, None), [THE_REST]);
        assert!(ask(Some(&before), Some(&before)).is_empty());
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
