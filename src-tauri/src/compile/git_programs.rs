//! What git would run in a project, looked at before and after a compile.
//!
//! TeX may write files in the project, also without shell-escape, and not every
//! distribution keeps it out of `.git`: with MiKTeX a document can leave a hook
//! there, which runs at the next `git commit`. The write cannot be prevented, so
//! the user is told.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::Path;

use super::Diagnostic;

const MAX_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_HOOKS: usize = 1000;

/// Each file by its name in the project, with what identifies its content.
#[derive(Default)]
pub(super) struct GitPrograms(BTreeMap<String, String>);

impl GitPrograms {
    pub(super) fn read(root: &Path) -> Self {
        let git = root.join(".git");
        let mut found = BTreeMap::new();
        let hooks = fs::read_dir(git.join("hooks")).into_iter().flatten();
        for hook in hooks.flatten().take(MAX_HOOKS) {
            let name = hook.file_name().to_string_lossy().into_owned();
            // Git ships these, and runs none.
            if name.ends_with(".sample") {
                continue;
            }
            let stamp = hook.metadata().map(|m| (m.len(), m.modified().ok()));
            found.insert(format!(".git/hooks/{name}"), format!("{stamp:?}"));
        }
        for name in ["config", "config.worktree"] {
            let mut bytes = Vec::new();
            if let Ok(file) = fs::File::open(git.join(name))
                && file.take(MAX_CONFIG_BYTES).read_to_end(&mut bytes).is_ok()
            {
                let text = String::from_utf8_lossy(&bytes);
                found.insert(format!(".git/{name}"), settings_that_matter(&text));
            }
        }
        Self(found)
    }

    /// The files that are new or different in `now`.
    fn changed(&self, now: &Self) -> Vec<String> {
        now.0
            .iter()
            .filter(|(name, content)| self.0.get(*name) != Some(content))
            .map(|(name, _)| name.clone())
            .collect()
    }

    /// What to tell the user when the compile changed any of them.
    pub(super) fn warning(&self, root: &Path) -> Option<String> {
        let changed = self.changed(&Self::read(root));
        (!changed.is_empty()).then(|| {
            format!(
                "While this document compiled, files changed that git uses to run programs: {}. \
                 If that was not you, delete or repair them before you use git in this project.",
                changed.join(", ")
            )
        })
    }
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

/// The configuration without the lines that a fetch, a push or a new branch
/// writes, which may happen while a document compiles.
fn settings_that_matter(config: &str) -> String {
    let mut section = "";
    let mut kept = Vec::new();
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            section = line;
        }
        // Another section or a setting can follow on the line of a header.
        let only_a_header = line.ends_with(']') && line.matches('[').count() == 1;
        let is_header = line.starts_with('[');
        let name = line.split(['=', ' ', '\t']).next().unwrap_or_default();
        let routine = if section.starts_with("[branch ") {
            only_a_header || !is_header
        } else if section.starts_with("[remote ") {
            only_a_header
                || ["url", "pushurl", "fetch"]
                    .iter()
                    .any(|n| name.eq_ignore_ascii_case(n))
        } else {
            false
        };
        if !routine && !line.is_empty() {
            kept.push(line);
        }
    }
    kept.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = "[core]\n\tbare = false\n[remote \"origin\"]\n\turl = https://a/b\n";

    fn repository() -> std::path::PathBuf {
        let root = super::super::test_dir("git-programs");
        fs::create_dir_all(root.join(".git/hooks")).unwrap();
        fs::write(root.join(".git/hooks/pre-commit.sample"), "sample").unwrap();
        fs::write(root.join(".git/hooks/pre-push"), "mine").unwrap();
        fs::write(root.join(".git/config"), CONFIG).unwrap();
        root
    }

    #[test]
    fn a_hook_or_a_program_that_a_document_adds_is_named() {
        let root = repository();
        let before = GitPrograms::read(&root);
        assert_eq!(before.warning(&root), None);

        fs::write(root.join(".git/hooks/pre-commit"), "#!/bin/sh").unwrap();
        fs::write(root.join(".git/hooks/pre-push"), "not mine").unwrap();
        fs::write(
            root.join(".git/config"),
            format!("{CONFIG}[core]\n\tfsmonitor = ./run\n"),
        )
        .unwrap();
        assert_eq!(
            before.changed(&GitPrograms::read(&root)),
            [
                ".git/config",
                ".git/hooks/pre-commit",
                ".git/hooks/pre-push"
            ]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_push_during_a_compile_is_no_reason_to_warn() {
        let pushed = format!(
            "{CONFIG}\tfetch = +refs/heads/*:refs/remotes/origin/*\n\
             [branch \"main\"]\n\tremote = origin\n\tmerge = refs/heads/main\n"
        );
        assert_eq!(settings_that_matter(&pushed), settings_that_matter(CONFIG));
        for hidden in [
            "[branch \"x\"][core] fsmonitor = ./run",
            "[remote \"x\"] vcs = run",
            "[branch \"x\"]\n[core]\nhooksPath = figs",
            "[remote \"x\"]\nuploadpack = ./run",
        ] {
            let config = format!("{CONFIG}{hidden}\n");
            assert_ne!(
                settings_that_matter(&config),
                settings_that_matter(CONFIG),
                "{hidden}"
            );
        }
    }
}
