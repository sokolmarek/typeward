//! Cross-file `\label` rename and find-references.
//!
//! A label is defined by `\label{key}` and referenced by the `\ref` family
//! (`\ref`, `\eqref`, `\cref`, `\pageref`, ...). Renaming one by hand across a
//! book-length project is error-prone; this walks every source file and
//! rewrites the key inside those commands ONLY — never as a substring, never in
//! prose, never in an unrelated command — so the operation is safe to run over
//! the whole project. The pure rewrite (`rename_key_in_content`) is
//! exhaustively unit-tested because it edits the user's source.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;

use crate::project;

/// Single-argument label commands: `\cmd*[opt]{arg}` in three groups: up to
/// and including the `{`, the argument (a comma-separated key list), and the
/// closing `}`. Longer names precede their prefixes (`labelcref` before
/// `label`), so the alternation binds the whole name. The two-argument range
/// commands are handled by [`range_re`], `\hyperref` by [`hyperref_re`]. The
/// editor reads the key under the cursor with the same list
/// (`src/lib/label-key.ts`).
fn single_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(\\(?:labelcpageref|labelcref|lcnamecrefs?|name[cC]refs?|[cC]pageref|[vV]pageref|[aA]utoref|autopageref|[nN]ameref|pageref|eqref|subref|fullref|zcpageref|zcref|label|[cC]ref|[vV]ref|ref)\*?(?:\[[^\]]{0,300}\]){0,2}\{)([^{}]*)(\})",
        )
        .expect("single label command regex")
    })
}

/// Two-argument range commands such as `\crefrange{start}{end}`, where both
/// brace groups are label keys. Group 1 is the command, groups 2 and 3 are the
/// two `{...}` args.
fn range_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(\\(?:[cC]refrange|[cC]pagerefrange|[vV]refrange|vpagerefrange)\*?(?:\[[^\]]{0,300}\]){0,2})(\{[^{}]*\})(\{[^{}]*\})",
        )
        .expect("range label command regex")
    })
}

/// `\hyperref[key]{text}`, the one command whose key is in square brackets.
/// Its braces hold the text of the link.
fn hyperref_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(\\hyperref\[)([^\[\]{}]*)(\])").expect("hyperref command regex")
    })
}

/// Whether the captured opening is the label DEFINITION command `\label`
/// (not `\labelcref`, which references one).
fn is_label_def(open: &str) -> bool {
    open.strip_prefix("\\label")
        .is_some_and(|rest| rest.starts_with('{') || rest.starts_with('*') || rest.starts_with('['))
}

/// The single key `key` occupies its own comma segment in `arg`.
fn arg_contains_key(arg: &str, key: &str) -> bool {
    arg.split(',').any(|seg| seg.trim() == key)
}

/// Rewrite an argument's comma segments, replacing those exactly equal to `old`
/// with `new` while preserving each segment's surrounding whitespace. Bumps
/// `count` per replaced segment.
fn rewrite_arg(arg: &str, old: &str, new: &str, count: &mut usize) -> String {
    arg.split(',')
        .map(|seg| {
            if seg.trim() == old {
                *count += 1;
                let lead = &seg[..seg.len() - seg.trim_start().len()];
                let trail = &seg[seg.trim_end().len()..];
                format!("{lead}{new}{trail}")
            } else {
                seg.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// Rewrite a whole `{arg}` brace group, replacing exact-match segments.
fn rewrite_brace(brace: &str, old: &str, new: &str, count: &mut usize) -> String {
    let inner = &brace[1..brace.len() - 1];
    format!("{{{}}}", rewrite_arg(inner, old, new, count))
}

/// Replace `old` with `new` inside every `\label`/`\ref`-family argument in
/// `content`. Returns the rewritten content and the number of segments changed.
pub fn rename_key_in_content(content: &str, old: &str, new: &str) -> (String, usize) {
    let mut count = 0usize;
    let mut step1 = content.to_string();
    for re in [single_re(), hyperref_re()] {
        step1 = re
            .replace_all(&step1, |caps: &regex::Captures| {
                format!(
                    "{}{}{}",
                    &caps[1],
                    rewrite_arg(&caps[2], old, new, &mut count),
                    &caps[3]
                )
            })
            .into_owned();
    }
    let step2 = range_re()
        .replace_all(&step1, |caps: &regex::Captures| {
            format!(
                "{}{}{}",
                &caps[1],
                rewrite_brace(&caps[2], old, new, &mut count),
                rewrite_brace(&caps[3], old, new, &mut count)
            )
        })
        .into_owned();
    (step2, count)
}

/// A single occurrence of a key, for find-references.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub file: String,
    pub line: u32,
    /// "label" (the definition) or "ref" (a use).
    pub kind: String,
    /// The trimmed source line, capped, for the results list.
    pub context: String,
}

/// In characters, never bytes: cutting a string inside a character panics.
const MAX_CONTEXT: usize = 160;

/// Finds the lines of matches that come in order, so that a file full of them is
/// read once and not once for each.
struct Lines<'a> {
    content: &'a str,
    at: usize,
    line: u32,
    line_start: usize,
    context: Option<String>,
}

impl<'a> Lines<'a> {
    fn new(content: &'a str) -> Self {
        Self {
            content,
            at: 0,
            line: 1,
            line_start: 0,
            context: None,
        }
    }

    /// The line number and the text to show for the match at `offset`.
    fn find(&mut self, offset: usize) -> (u32, String) {
        let passed = &self.content[self.at..offset];
        if let Some(last) = passed.rfind('\n') {
            self.line += passed.matches('\n').count() as u32;
            self.line_start = self.at + last + 1;
            self.context = None;
        }
        self.at = offset;
        let context = self.context.get_or_insert_with(|| {
            let line = self.content[self.line_start..].lines().next();
            line.unwrap_or_default()
                .trim()
                .chars()
                .take(MAX_CONTEXT)
                .collect()
        });
        (self.line, context.clone())
    }
}

/// The occurrences of `key` in a `\label`/`\ref`-family command in `content`,
/// until `out` holds [`MAX_REFERENCES`].
pub fn find_uses_in_content(content: &str, key: &str, rel: &str, out: &mut Vec<Reference>) {
    let mut add = |lines: &mut Lines, offset: usize, kind: &str| {
        let (line, context) = lines.find(offset);
        out.push(Reference {
            file: rel.to_string(),
            line,
            kind: kind.to_string(),
            context,
        });
        out.len() < MAX_REFERENCES
    };
    for re in [single_re(), hyperref_re()] {
        let mut lines = Lines::new(content);
        for caps in re.captures_iter(content) {
            let kind = if is_label_def(&caps[1]) {
                "label"
            } else {
                "ref"
            };
            if arg_contains_key(&caps[2], key) && !add(&mut lines, caps.get_match().start(), kind) {
                return;
            }
        }
    }
    let mut lines = Lines::new(content);
    for caps in range_re().captures_iter(content) {
        let uses = |arg: &str| arg_contains_key(&arg[1..arg.len() - 1], key);
        if (uses(&caps[2]) || uses(&caps[3])) && !add(&mut lines, caps.get_match().start(), "ref") {
            return;
        }
    }
}

/// A valid label key for rename: non-empty and free of the bytes that would
/// break out of the brace argument or split the comma list (or inject TeX).
fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && !key.bytes().any(|b| {
            matches!(
                b,
                b'{' | b'}' | b',' | b'\\' | b'%' | b'#' | b'~' | b'^' | b'$' | b'&'
            ) || b.is_ascii_whitespace()
        })
}

const MAX_FILES: usize = 2000;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// All of them are in memory together, so that a rename can be all or nothing.
const MAX_TOTAL_BYTES: u64 = 256 * 1024 * 1024;
const TEX_EXTS: &[&str] = &["tex", "ltx", "cls", "sty", "def", "clo"];

fn is_tex(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| TEX_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// The TeX sources of a project, as far as they could be read.
#[derive(Default)]
struct Sources {
    /// Path, project-relative path and content.
    files: Vec<(PathBuf, String, String)>,
    /// Files that were left out: too large, not UTF-8, or not readable.
    unread: Vec<String>,
    /// The project has more TeX files than are read.
    truncated: bool,
}

fn read_sources(root: &Path) -> Result<Sources, String> {
    let mut sources = Sources::default();
    let files =
        crate::integrations::templates::collect_project_files(root).map_err(|e| e.to_string())?;
    let mut total = 0;
    for path in files.into_iter().filter(|p| is_tex(p)) {
        if sources.files.len() >= MAX_FILES || total > MAX_TOTAL_BYTES {
            sources.truncated = true;
            break;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        let small = std::fs::metadata(&path).is_ok_and(|m| m.len() <= MAX_FILE_BYTES);
        match small.then(|| std::fs::read_to_string(&path)) {
            Some(Ok(content)) => {
                total += content.len() as u64;
                sources.files.push((path, rel, content));
            }
            _ => sources.unread.push(rel),
        }
    }
    Ok(sources)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    /// Project-relative paths of the files that were rewritten.
    pub files_changed: Vec<String>,
    pub total_occurrences: usize,
    /// Files that may still use the old key, because they could not be read.
    pub unread: Vec<String>,
    /// More TeX files than the limit: the rest was not looked at.
    pub truncated: bool,
}

/// Rewrites every file that uses the key, or none of them.
fn rename_in(root: &Path, old: &str, new: &str) -> Result<RenameResult, String> {
    let sources = read_sources(root)?;
    let mut result = RenameResult {
        files_changed: Vec::new(),
        total_occurrences: 0,
        unread: sources.unread,
        truncated: sources.truncated,
    };
    let mut changes = Vec::new();
    for (path, rel, before) in sources.files {
        let (after, count) = rename_key_in_content(&before, old, new);
        if count > 0 {
            result.files_changed.push(rel.clone());
            result.total_occurrences += count;
            changes.push((path, rel, before, after));
        }
    }
    for (i, (path, rel, _, after)) in changes.iter().enumerate() {
        let Err(e) = crate::fs_ops::atomic_write(path, after.as_bytes()) else {
            continue;
        };
        // Half a rename leaves references to a label that is gone.
        let stuck: Vec<&str> = changes[..i]
            .iter()
            .filter(|(path, _, before, _)| {
                crate::fs_ops::atomic_write(path, before.as_bytes()).is_err()
            })
            .map(|(_, rel, _, _)| rel.as_str())
            .collect();
        return Err(if stuck.is_empty() {
            format!("Could not write {rel}: {e}. No file was changed.")
        } else {
            format!(
                "Could not write {rel}: {e}. These files already use the new key: {}.",
                stuck.join(", ")
            )
        });
    }
    Ok(result)
}

/// Rename a `\label` and every reference to it across the project's `.tex`
/// files. The caller saves dirty buffers first and reloads the affected open
/// files afterward.
#[tauri::command]
pub async fn rename_project_label(
    project_root: String,
    old_key: String,
    new_key: String,
) -> Result<RenameResult, String> {
    tokio::task::spawn_blocking(move || -> Result<RenameResult, String> {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(|e| e.to_string())?;
        if !valid_key(&old_key) || !valid_key(&new_key) {
            return Err("invalid label key".into());
        }
        rename_in(root, &old_key, &new_key)
    })
    .await
    .map_err(|e| e.to_string())?
}

const MAX_REFERENCES: usize = 5000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundReferences {
    pub references: Vec<Reference>,
    /// TeX files that were not searched: too large, not UTF-8, or not readable.
    pub unread: Vec<String>,
    /// There is more than was looked at or is listed.
    pub truncated: bool,
}

fn find_in(root: &Path, key: &str) -> Result<FoundReferences, String> {
    let sources = read_sources(root)?;
    let mut references = Vec::new();
    for (_, rel, content) in &sources.files {
        if references.len() >= MAX_REFERENCES {
            break;
        }
        find_uses_in_content(content, key, rel, &mut references);
    }
    Ok(FoundReferences {
        truncated: sources.truncated || references.len() >= MAX_REFERENCES,
        references,
        unread: sources.unread,
    })
}

/// Every occurrence of `key` (as a label definition or reference) across the
/// project. Read-only — powers a find-references list and the pre-rename count.
#[tauri::command]
pub async fn find_project_references(
    project_root: String,
    key: String,
) -> Result<FoundReferences, String> {
    tokio::task::spawn_blocking(move || -> Result<FoundReferences, String> {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(|e| e.to_string())?;
        find_in(root, &key)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rn(content: &str, old: &str, new: &str) -> (String, usize) {
        rename_key_in_content(content, old, new)
    }

    #[test]
    fn options_that_never_close_do_not_slow_a_rename_down() {
        let source = r"\ref[\ref{k}\crefrange[\crefrange{k}{l}".repeat(20_000);
        let started = std::time::Instant::now();
        assert_eq!(rn(&source, "k", "m").1, 40_000);
        let took = started.elapsed();
        assert!(took.as_secs() < 20, "took {took:?}");
    }

    #[test]
    fn a_label_used_all_over_a_file_is_found_fast() {
        for source in [r"\ref{k}".repeat(200_000), "\\ref{k}\n".repeat(200_000)] {
            let started = std::time::Instant::now();
            let mut out = Vec::new();
            find_uses_in_content(&source, "k", "a.tex", &mut out);
            assert_eq!(out.len(), MAX_REFERENCES);
            let took = started.elapsed();
            assert!(took.as_secs() < 10, "took {took:?}");
        }
    }

    #[test]
    fn every_kind_of_use_knows_its_line() {
        let source =
            "\\hyperref[k]{a}\n\n  \\ref{k} and \\crefrange{a}{k}\n\\hyperref[k]{b} \\ref{k}";
        let mut out = Vec::new();
        find_uses_in_content(source, "k", "a.tex", &mut out);
        let found: Vec<_> = out.iter().map(|r| (r.line, r.context.as_str())).collect();
        let (third, fourth) = (r"\ref{k} and \crefrange{a}{k}", r"\hyperref[k]{b} \ref{k}");
        assert_eq!(
            found,
            [
                (3, third),
                (4, fourth),
                (1, r"\hyperref[k]{a}"),
                (4, fourth),
                (3, third)
            ]
        );
    }

    #[test]
    fn renames_label_definition_and_ref() {
        let (out, n) = rn("\\label{fig:a}\nSee \\ref{fig:a}.", "fig:a", "fig:b");
        assert_eq!(out, "\\label{fig:b}\nSee \\ref{fig:b}.");
        assert_eq!(n, 2);
    }

    #[test]
    fn renames_across_ref_families() {
        let (out, n) = rn(
            "\\eqref{e}\\cref{e}\\Cref{e}\\pageref{e}\\autoref{e}\\crefrange{e}{e}",
            "e",
            "E",
        );
        assert_eq!(
            out,
            "\\eqref{E}\\cref{E}\\Cref{E}\\pageref{E}\\autoref{E}\\crefrange{E}{E}"
        );
        // 5 single-arg commands + 2 keys in \crefrange{E}{E}.
        assert_eq!(n, 7);
    }

    #[test]
    fn replaces_only_the_matching_segment_in_a_list() {
        let (out, n) = rn("\\cref{a, old, b}", "old", "new");
        assert_eq!(out, "\\cref{a, new, b}");
        assert_eq!(n, 1);
    }

    #[test]
    fn never_touches_a_substring_or_prose() {
        // `old` is a substring of `oldish` and appears in prose — neither changes.
        let (out, n) = rn("\\ref{oldish} the word old \\ref{old}", "old", "X");
        assert_eq!(out, "\\ref{oldish} the word old \\ref{X}");
        assert_eq!(n, 1);
    }

    #[test]
    fn does_not_touch_cite_or_unrelated_commands() {
        let (out, n) = rn("\\cite{k}\\href{k}{t}\\section{k}", "k", "Z");
        assert_eq!(out, "\\cite{k}\\href{k}{t}\\section{k}");
        assert_eq!(n, 0);
    }

    #[test]
    fn labelcref_and_crefrange_bind_the_whole_name() {
        let (out, n) = rn("\\labelcref{k} \\crefrange{k}{k}", "k", "Q");
        assert_eq!(out, "\\labelcref{Q} \\crefrange{Q}{Q}");
        assert_eq!(n, 3);
    }

    #[test]
    fn find_uses_reports_line_and_kind() {
        let mut out = Vec::new();
        find_uses_in_content("x\n\\label{k}\n\\ref{k}", "k", "a.tex", &mut out);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].line, 2);
        assert_eq!(out[0].kind, "label");
        assert_eq!(out[1].line, 3);
        assert_eq!(out[1].kind, "ref");
    }

    #[test]
    fn rejects_invalid_keys() {
        assert!(!valid_key(""));
        assert!(!valid_key("a b"));
        assert!(!valid_key("a,b"));
        assert!(!valid_key("a}b"));
        assert!(!valid_key("a\\b"));
        assert!(valid_key("fig:sub-1_a.2"));
    }

    #[test]
    fn a_long_non_ascii_line_is_capped_by_characters_not_bytes() {
        // One ASCII byte in front puts every two-byte character on an odd
        // boundary, so a byte cap at an even offset lands inside one of them.
        let line = format!("x{} \\ref{{sec:a}}", "\u{e9}".repeat(200));
        let mut out = Vec::new();
        find_uses_in_content(&line, "sec:a", "a.tex", &mut out);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].context.chars().count(), MAX_CONTEXT);
        assert!(out[0].context.ends_with('\u{e9}'));
    }

    #[test]
    fn every_command_that_takes_a_label_is_renamed() {
        for cmd in [
            "ref",
            "pageref",
            "eqref",
            "nameref",
            "Nameref",
            "autoref",
            "Autoref",
            "autopageref",
            "cref",
            "Cref",
            "cpageref",
            "Cpageref",
            "namecref",
            "nameCref",
            "namecrefs",
            "nameCrefs",
            "lcnamecref",
            "lcnamecrefs",
            "labelcref",
            "labelcpageref",
            "vref",
            "Vref",
            "vpageref",
            "subref",
            "subref*",
            "fullref",
            "zcref",
            "zcref[S]",
            "zcpageref",
            "vref[a][b]",
        ] {
            let (out, n) = rn(&format!("\\{cmd}{{k}}"), "k", "z");
            assert_eq!((out, n), (format!("\\{cmd}{{z}}"), 1));
        }
        for cmd in [
            "crefrange",
            "Crefrange",
            "cpagerefrange",
            "vrefrange",
            "vpagerefrange",
        ] {
            let (out, n) = rn(&format!("\\{cmd}{{a}}{{k}}"), "k", "z");
            assert_eq!((out, n), (format!("\\{cmd}{{a}}{{z}}"), 1));
        }
        let (out, n) = rn("\\hyperref[k]{the k} \\hyperref{k}{a}{b}{c}", "k", "z");
        assert_eq!(
            (&*out, n),
            ("\\hyperref[z]{the k} \\hyperref{k}{a}{b}{c}", 1)
        );

        let mut found = Vec::new();
        find_uses_in_content("\\hyperref[k]{text}", "k", "a.tex", &mut found);
        assert_eq!(found[0].kind, "ref");
    }

    fn project(files: &[(&str, &[u8])]) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let root =
            crate::test_files::root().join(format!("typeward-rename-{}-{n}", std::process::id()));
        for (name, content) in files {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
        root
    }

    #[test]
    fn figures_do_not_use_up_the_file_limit() {
        let figures: Vec<String> = (0..MAX_FILES + 10).map(|i| format!("a/{i}.png")).collect();
        let mut files: Vec<(&str, &[u8])> = figures.iter().map(|f| (&**f, &b""[..])).collect();
        files.push(("main.tex", b"\\ref{k}"));
        let root = project(&files);
        let result = rename_in(&root, "k", "z").unwrap();
        assert_eq!(result.files_changed, ["main.tex"]);
        assert!(!result.truncated);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_search_names_the_files_it_left_out() {
        let root = project(&[
            ("main.tex", b"\\label{k} \\ref{k}"),
            ("old.tex", b"\\ref{k} caf\xe9"),
        ]);
        let found = find_in(&root, "k").unwrap();
        assert_eq!(found.references.len(), 2);
        assert_eq!(found.unread, ["old.tex"]);
        assert!(!found.truncated);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_named() {
        let root = project(&[
            ("main.tex", b"\\label{k}"),
            ("old.tex", b"\\ref{k} caf\xe9"),
        ]);
        let result = rename_in(&root, "k", "z").unwrap();
        assert_eq!(result.files_changed, ["main.tex"]);
        assert_eq!(result.unread, ["old.tex"]);
    }

    #[test]
    fn a_failed_write_leaves_no_file_renamed() {
        let root = project(&[("a.tex", b"\\label{k}"), ("sub/b.tex", b"\\ref{k}")]);
        // Something that lets the file be read but not replaced.
        #[cfg(windows)]
        let _held = {
            use std::os::windows::fs::OpenOptionsExt;
            let mut open = std::fs::OpenOptions::new();
            open.read(true)
                .share_mode(1)
                .open(root.join("sub/b.tex"))
                .unwrap()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let read_only = std::fs::Permissions::from_mode(0o555);
            std::fs::set_permissions(root.join("sub"), read_only).unwrap();
            if std::fs::write(root.join("sub/probe"), "").is_ok() {
                return; // Permissions do not stop root.
            }
        }
        let error = rename_in(&root, "k", "z").unwrap_err();
        assert!(
            error.contains("b.tex") && error.contains("No file was changed"),
            "{error}"
        );
        let first = std::fs::read_to_string(root.join("a.tex")).unwrap();
        assert_eq!(first, "\\label{k}");
    }
}
