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
//! The second look reads what a document wrote to mislead it. So libgit2 stays
//! out, which such files keep busy for ever, nothing here calls itself, and
//! whatever a limit leaves out is a change as well.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::Diagnostic;

const TIME_LIMIT: Duration = Duration::from_secs(8);
/// For one file. A longer one is told by its length and its time.
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FILES: usize = 5_000;
const MAX_LISTED: usize = 20_000;
const MAX_STEPS: usize = 1_000;
const MAX_HOOK_FOLDERS: usize = 20;
const MAX_FOLDERS: usize = 300;
const MAX_DEPTH: usize = 4;
const MAX_NAMES_SHOWN: usize = 5;

/// Stands for all that a look had no time or no room for.
const THE_REST: &str = "more in .git than could be read";
const NO_TIME: &str = "time";

/// Each file by its name in the project, with what identifies its content.
type Files = BTreeMap<String, String>;

/// A folder of git, with the folder whose files it keeps if that is known.
type Repository = (PathBuf, Option<PathBuf>);

/// What builds changed and nobody has touched since. A build that follows by
/// itself would take the changed files for the usual ones otherwise.
#[derive(Default)]
struct Open {
    files: Files,
    /// The state before a build whose second look did not end.
    before: Option<Look>,
}

static UNANSWERED: Mutex<BTreeMap<PathBuf, Open>> = Mutex::new(BTreeMap::new());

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
        let names = unanswered(&self.root, self.before, now.as_ref());
        (!names.is_empty()).then(|| message(&names))
    }
}

async fn look(root: PathBuf, known: BTreeSet<Repository>) -> Option<Look> {
    let deadline = Instant::now() + TIME_LIMIT;
    let looking = tokio::task::spawn_blocking(move || Look::at(&root, &known, deadline));
    // A look keeps to its deadline, unless the disk does not answer.
    tokio::time::timeout(TIME_LIMIT * 2, looking)
        .await
        .ok()?
        .ok()
}

fn unanswered(root: &Path, before: Option<Look>, now: Option<&Look>) -> Vec<String> {
    let mut all = UNANSWERED.lock().unwrap_or_else(PoisonError::into_inner);
    let mut open = all.remove(root).unwrap_or_default();
    // Without a whole look to compare with, nothing can be said about a change.
    if let Some(before) = open.before.take().or(before.filter(Look::ended)) {
        let Some(now) = now.filter(|now| now.ended()) else {
            open.files.insert(THE_REST.into(), String::new());
            open.before = Some(before);
            return keep(&mut all, root, open);
        };
        for (name, state) in &now.files {
            if before.files.get(name) != Some(state) {
                open.files.insert(name.clone(), state.clone());
            }
        }
        let left_out = |name: &String| {
            !now.files.contains_key(name) && fs::symlink_metadata(root.join(name)).is_ok()
        };
        if !now.cut.is_subset(&before.cut) || before.files.keys().any(left_out) {
            open.files.insert(THE_REST.into(), String::new());
        }
        open.files.retain(|name, state| {
            now.files.get(name) == Some(state) || (name == THE_REST && !now.cut.is_empty())
        });
    }
    keep(&mut all, root, open)
}

fn keep(all: &mut BTreeMap<PathBuf, Open>, root: &Path, open: Open) -> Vec<String> {
    let names: Vec<String> = open.files.keys().cloned().collect();
    if !names.is_empty() {
        all.insert(root.to_path_buf(), open);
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

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Step {
    Repository(PathBuf, Option<PathBuf>),
    Config(PathBuf, Option<PathBuf>),
}

struct Look {
    root: PathBuf,
    deadline: Instant,
    files: Files,
    repositories: BTreeSet<Repository>,
    /// The limits that were reached, each with its place.
    cut: BTreeSet<String>,
    seen: BTreeSet<Step>,
    next: VecDeque<Step>,
    /// Where the user's own settings put the hooks of every repository.
    usual_hooks: BTreeSet<String>,
    bytes: u64,
}

impl Look {
    /// `known` are the repositories of an earlier look. A document could hide
    /// them behind enough new folders.
    fn at(root: &Path, known: &BTreeSet<Repository>, deadline: Instant) -> Self {
        let mut look = Self {
            root: root.to_path_buf(),
            deadline,
            files: Files::new(),
            repositories: BTreeSet::new(),
            cut: BTreeSet::new(),
            seen: BTreeSet::new(),
            next: VecDeque::new(),
            usual_hooks: BTreeSet::new(),
            bytes: 0,
        };
        if let Some(home) = dirs::home_dir() {
            for file in [".gitconfig", ".config/git/config"] {
                let settings = paths_in(&home.join(file));
                look.usual_hooks.extend(settings.hooks);
            }
        }
        look.then(Step::Repository(root.join(".git"), Some(root.into())));
        for (git, files) in known {
            look.then(Step::Repository(git.clone(), files.clone()));
        }
        look.go();
        look.nested();
        look.go();
        look
    }

    fn ended(&self) -> bool {
        !self.cut.contains(NO_TIME)
    }

    fn is_late(&mut self) -> bool {
        let late = Instant::now() >= self.deadline;
        if late {
            self.cut.insert(NO_TIME.into());
        }
        late
    }

    fn then(&mut self, step: Step) {
        if self.seen.contains(&step) {
            return;
        }
        if self.seen.len() >= MAX_STEPS {
            self.cut.insert("steps".into());
            return;
        }
        self.seen.insert(step.clone());
        self.next.push_back(step);
    }

    fn go(&mut self) {
        while !self.is_late()
            && let Some(step) = self.next.pop_front()
        {
            match step {
                Step::Repository(git, files) => self.repository(&git, files),
                Step::Config(path, files) => self.config(&path, files),
            }
        }
    }

    fn list(&mut self, folder: &Path) -> Vec<fs::DirEntry> {
        let mut found = Vec::new();
        if is_network_path(folder) {
            return found;
        }
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            if self.is_late() {
                break;
            }
            // Git ships these beside the hooks, and runs none.
            if entry.file_name().to_string_lossy().ends_with(".sample") {
                continue;
            }
            if found.len() == MAX_LISTED {
                self.cut.insert(folder.to_string_lossy().into_owned());
                break;
            }
            found.push(entry);
        }
        found
    }

    fn file(&mut self, path: &Path) {
        if self.is_late() {
            return;
        }
        if self.files.len() >= MAX_FILES {
            self.cut.insert("files".into());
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
                if m.len() <= MAX_FILE_BYTES {
                    self.cut.insert("bytes".into());
                }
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

    fn repository(&mut self, git: &Path, files: Option<PathBuf>) {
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
                self.then(Step::Repository(parent.join(to.trim()), files));
            }
            return;
        }
        let Ok(git) = git.canonicalize() else {
            return;
        };
        if !self.repositories.insert((git.clone(), files.clone())) {
            return;
        }

        self.hooks(&git.join("hooks"));
        if let Some(files) = &files {
            for hooks in self.usual_hooks.clone() {
                self.hooks(&files.join(hooks));
            }
        }
        for name in ["config", "config.worktree"] {
            let step = Step::Config(git.join(name), files.clone());
            if self.seen.insert(step) {
                self.config(&git.join(name), files.clone());
            }
        }
        let shared = git.join("commondir");
        self.file(&shared);
        let shared = text(&shared);
        if !shared.trim().is_empty() {
            self.then(Step::Repository(git.join(shared.trim()), files));
        }

        for worktree in self.list(&git.join("worktrees")) {
            if worktree.path().join("commondir").exists() {
                self.then(Step::Repository(worktree.path(), None));
            }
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
                    self.then(Step::Repository(path, None));
                } else if depth < MAX_DEPTH {
                    folders.push_back((path, depth + 1));
                }
            }
        }
    }

    fn hooks(&mut self, folder: &Path) {
        for hook in self.list(folder) {
            self.file(&hook.path());
        }
    }

    fn config(&mut self, path: &Path, files: Option<PathBuf>) {
        self.file(path);
        let named = paths_in(path);
        if named.hooks.len() > MAX_HOOK_FOLDERS {
            self.cut.insert(path.to_string_lossy().into_owned());
        }
        for hooks in named.hooks.iter().take(MAX_HOOK_FOLDERS) {
            let folder = files.as_deref().unwrap_or(&self.root).join(hooks);
            self.hooks(&folder);
        }
        for include in named.includes {
            let folder = path.parent().unwrap_or(path);
            self.then(Step::Config(folder.join(include), files.clone()));
        }
    }

    /// The repositories in the folders of the project, the nearest first.
    fn nested(&mut self) {
        let mut folders = VecDeque::from([(self.root.clone(), 0)]);
        let mut visited = 0;
        while let Some((folder, depth)) = folders.pop_front() {
            visited += 1;
            if visited > MAX_FOLDERS {
                self.cut.insert("folders".into());
                return;
            }
            for entry in self.list(&folder) {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.eq_ignore_ascii_case(".git") {
                    self.then(Step::Repository(entry.path(), Some(folder.clone())));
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
    hooks: BTreeSet<String>,
    includes: BTreeSet<String>,
}

/// The paths that a configuration names. Which section a line is in does not
/// matter: to watch one file too many does no harm.
fn paths_in(config: &Path) -> Named {
    let mut named = Named::default();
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
            (Some(rest), Some(home)) => {
                list.insert(home.join(rest).to_string_lossy().into());
            }
            _ => {
                list.insert(value);
            }
        }
    }
    named
}

/// The start of a regular file.
fn read(path: &Path) -> Option<Vec<u8>> {
    if is_network_path(path) || !fs::metadata(path).ok()?.is_file() {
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
        Look::at(root, &BTreeSet::new(), Instant::now() + TIME_LIMIT)
    }

    /// What a build that found the project as in `before` says about it.
    fn after(root: &Path, before: Look) -> Vec<String> {
        let deadline = Instant::now() + TIME_LIMIT;
        let now = Look::at(root, &before.repositories, deadline);
        assert!(now.ended());
        unanswered(root, Some(before), Some(&now))
    }

    fn late(root: &Path) -> Look {
        Look::at(root, &BTreeSet::new(), Instant::now())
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
            assert!(after(&root, first(&root)).is_empty());
            let before = first(&root);
            write(root.join(name), text);
            assert_eq!(after(&root, before), [*name]);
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
        assert!(before.cut.is_empty());
        for n in 0..=MAX_FOLDERS {
            fs::create_dir(root.join(format!("a{n}"))).unwrap();
        }
        write(root.join("vendor/.git/hooks/pre-commit"), HOOK);
        write(root.join(".git/hooks/pre-commit"), HOOK);
        write(root.join(".git/config"), format!("{long}[core]\n"));
        assert_eq!(
            after(&root, before),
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
        let found = after(&root, before);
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
        assert!(after(&root, before).contains(&".git/config".into()));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_folder_of_git_that_names_itself_ends() {
        let root = repository();
        let before = first(&root);
        write(root.join(".git/commondir"), "loop");
        write(root.join(".git/loop"), "gitdir: loop");
        write(root.join("figs/.git"), "gitdir: ./.git");
        write(root.join("more/.git"), "gitdir: ../more/.git");
        let found = after(&root, before);
        for name in [".git/commondir", "figs/.git", "more/.git"] {
            assert!(found.contains(&name.into()), "{found:?}");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_project_over_one_limit_is_still_watched() {
        let root = repository();
        write(root.join("vendor/.git/config"), CONFIG);
        for n in 0..=MAX_FOLDERS {
            fs::create_dir(root.join(format!("z{n}"))).unwrap();
        }
        let mut before = first(&root);
        assert!(!before.cut.is_empty());
        // Whether the listing reached it depends on the file system.
        before.repositories.insert((
            root.join("vendor/.git").canonicalize().unwrap(),
            Some(root.join("vendor")),
        ));
        for n in 0..=MAX_STEPS {
            fs::create_dir_all(root.join(format!(".git/worktrees/w{n}"))).unwrap();
        }
        write(root.join("vendor/.git/hooks/pre-commit"), HOOK);
        write(root.join(".git/hooks/pre-commit"), HOOK);
        let found = after(&root, before);
        for name in [".git/hooks/pre-commit", "vendor/.git/hooks/pre-commit"] {
            assert!(found.contains(&name.into()), "{found:?}");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_next_build_repeats_it_until_the_file_changes_again() {
        let root = repository();
        let before = first(&root);
        let hook = root.join(".git/hooks/pre-commit");
        write(hook.clone(), HOOK);
        assert_eq!(after(&root, before).len(), 1);
        assert_eq!(after(&root, first(&root)).len(), 1);
        fs::remove_file(hook).unwrap();
        assert!(after(&root, first(&root)).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn looks_that_do_not_end_do_not_wash_a_hook_out() {
        let root = repository();
        assert!(unanswered(&root, None, None).is_empty());
        assert!(unanswered(&root, Some(late(&root)), Some(&first(&root))).is_empty());

        let before = first(&root);
        write(root.join(".git/hooks/pre-commit"), HOOK);
        assert_eq!(unanswered(&root, Some(before), None), [THE_REST]);
        let found = unanswered(&root, Some(late(&root)), Some(&late(&root)));
        assert_eq!(found, [THE_REST]);
        assert_eq!(after(&root, first(&root)), [".git/hooks/pre-commit"]);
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
