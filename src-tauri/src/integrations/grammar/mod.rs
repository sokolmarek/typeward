//! Spelling and grammar.
//!
//! Everything runs in this process, without a server or a network. The prose of
//! a file is taken out of its markup once (`spell::prose`), its words are looked
//! up in the languages of the document (`spell::vocabulary`), and Harper's rules
//! look at the paragraphs that are in English ([`rules`]). Both kinds of findings
//! have the shape of a compile or LSP diagnostic.
//!
//! App-global personal-dictionary words and ignored issues live in
//! [`GrammarState`] (see `config.rs`).

mod config;
mod rules;

pub use config::GrammarState;

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use harper_core::Dialect;
use harper_core::linting::LintKind;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

use self::config::{Ignored, grammar_dir};
use self::rules::{Rules, pieces};
use super::spell::dictionaries;
use super::spell::languages;
use super::spell::prose::{self, Context, Syntax, Word};
use super::spell::vocabulary::{Sources, Suggester, Vocabulary};
use crate::project;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarDiagnostic {
    pub severity: &'static str,
    pub message: String,
    pub file: String,
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    pub end_col: u32,
    pub source: &'static str,
    /// Suggested replacements as plain strings. The CM6 quick-fix surface
    /// renders each as a one-click apply. An empty one removes the text. Those
    /// for a misspelled word take long to find, so they are asked for separately.
    pub replacements: Vec<String>,
    /// Harper `LintKind` key (e.g. `Spelling`, `WordChoice`), drives per-kind
    /// underline styling on the frontend.
    pub kind: String,
    /// The word that is in no dictionary, for a spelling issue.
    pub word: Option<String>,
    /// Stable, position-agnostic hash of this issue's context, as a decimal
    /// string. Passed back to `grammar_ignore_lint` to suppress this exact
    /// issue everywhere it recurs.
    pub context_hash: String,
}

/// The findings in one file, and what they can be relied on for.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarReport {
    pub diagnostics: Vec<GrammarDiagnostic>,
    /// Languages of the document, the main one first.
    pub languages: Vec<String>,
    /// Those of them that need a dictionary first.
    pub missing: Vec<String>,
    /// Most words are in none of the languages, and nobody said that these are
    /// the right ones. Nothing is reported then.
    pub unclear: bool,
    /// False when time ran out. The next check goes on from there.
    pub complete: bool,
}

/// Rules run for at most this long before what is there so far is shown.
const RULES_BUDGET: Duration = Duration::from_millis(300);

/// Who says which languages a document is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NamedBy {
    User,
    Document,
    Nobody,
}

/// The languages to check a document in, the main one first.
struct Languages {
    tags: Vec<String>,
    named_by: NamedBy,
}

impl Languages {
    /// The ones a document declares. One that declares none counts as English.
    fn of_document(tags: Vec<String>) -> Self {
        if tags.is_empty() {
            Self {
                tags: vec!["en".to_string()],
                named_by: NamedBy::Nobody,
            }
        } else {
            Self {
                tags,
                named_by: NamedBy::Document,
            }
        }
    }
}

fn languages_of(project_root: Option<&Path>, file: &str, text: &str) -> Languages {
    let Some((root, project)) =
        project_root.and_then(|root| Some((root, project::read_project(root).ok()?)))
    else {
        return Languages::of_document(Vec::new());
    };
    if !project.languages.is_empty() {
        return Languages {
            tags: project.languages,
            named_by: NamedBy::User,
        };
    }
    let main_file = &project.root_file;
    Languages::of_document(if file == main_file {
        languages::detect(root, project.format, main_file, text)
    } else {
        project::resolve_existing_project_path(root, main_file)
            .ok()
            .and_then(|path| languages::read_start(&path))
            .map(|main| languages::detect(root, project.format, main_file, &main))
            .unwrap_or_default()
    })
}

/// The kind of English to check: the one the document names, or else the one in
/// the settings.
fn dialect_of(tags: &[String], setting: Option<&str>) -> Option<Dialect> {
    let mut english = tags
        .iter()
        .filter(|t| languages::base(t) == "en")
        .peekable();
    english.peek()?;
    Some(
        english
            .find_map(|tag| Dialect::try_from_bcp47(tag))
            .or_else(|| setting.and_then(Dialect::try_from_bcp47))
            .unwrap_or(Dialect::American),
    )
}

/// Dictionaries and rules in memory, for the document that was checked last.
#[derive(Default)]
struct Checker {
    vocabulary: Option<Vocabulary>,
    rules: Option<Rules>,
}

#[derive(Default, Clone)]
pub struct CheckerState(Arc<Mutex<Checker>>);

impl CheckerState {
    fn lock(&self) -> MutexGuard<'_, Checker> {
        // A panic leaves a slot empty at worst, which is filled again.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The dictionaries on disk have changed.
    pub fn forget_dictionaries(&self) {
        self.lock().vocabulary = None;
    }

    pub fn suggester(&self) -> Option<Suggester> {
        self.lock().vocabulary.as_ref().map(Vocabulary::suggester)
    }
}

pub fn dictionaries_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("dictionaries"))
        .map_err(|_| "could not resolve app data dir".to_string())
}

struct Request<'a> {
    text: &'a str,
    file: &'a str,
    syntax: Syntax,
    languages: Languages,
    /// The setting for documents that are in English of no particular kind.
    dialect: Option<&'a str>,
    words: &'a HashSet<String>,
    ignored: &'a Ignored,
    budget: Duration,
}

/// What is known about the words of one paragraph.
#[derive(Default, Clone, Copy)]
struct Tally {
    words: usize,
    unknown: usize,
    english: usize,
}

impl Tally {
    /// Most words are unknown, so it is in some other language. An abstract or a
    /// long quote is not one mistake after another.
    fn is_foreign(self) -> bool {
        self.words >= 8 && self.unknown * 5 >= self.words * 3
    }

    fn is_english(self) -> bool {
        self.words >= 3 && self.english * 3 >= self.words * 2
    }

    fn is_mostly_known(self) -> bool {
        self.unknown * 3 <= self.words
    }
}

impl Checker {
    fn vocabulary(&mut self, dir: &Path, sources: Sources) -> Result<&mut Vocabulary, String> {
        let current = self.vocabulary.take();
        let mut ready = match current {
            Some(v) if *v.sources() == sources => v,
            other => Vocabulary::new(dir, sources, other)?,
        };
        ready.begin_check();
        Ok(self.vocabulary.insert(ready))
    }

    fn check(&mut self, dir: &Path, request: &Request) -> Result<GrammarReport, String> {
        let tags = &request.languages.tags;
        let dialect = dialect_of(tags, request.dialect);
        let installed = dictionaries::installed(dir);
        let mut sources = Sources {
            dictionaries: Vec::new(),
            english: dialect,
        };
        let mut covered = Vec::new();
        let mut missing = Vec::new();
        for tag in tags {
            // Harper knows English. A dictionary only adds to that.
            let english = languages::base(tag) == "en";
            let wanted = match dialect {
                Some(dialect) if english => dialect_tag(dialect),
                _ => tag,
            };
            let serving = dictionaries::serving(&installed, wanted);
            if serving.is_empty() && !english {
                missing.push(tag.clone());
                continue;
            }
            covered.push(tag.clone());
            for dictionary in serving {
                if !sources.dictionaries.contains(&dictionary) {
                    sources.dictionaries.push(dictionary);
                }
            }
        }
        let mut report = GrammarReport {
            languages: tags.clone(),
            complete: true,
            ..Default::default()
        };
        let knows_main = tags.first().is_some_and(|main| !missing.contains(main));
        report.missing = missing;
        if covered.is_empty() || request.text.trim().is_empty() {
            return Ok(report);
        }

        let source: Vec<char> = request.text.chars().collect();
        let prose = prose::extract(
            &source,
            request.syntax,
            &Context {
                languages: &covered,
            },
        );
        let paragraphs = prose.paragraphs();
        let words = prose.words();
        let vocabulary = self.vocabulary(dir, sources)?;
        let mut tallies = vec![Tally::default(); paragraphs.len()];
        let mut misspelled: Vec<(usize, Word)> = Vec::new();
        for (index, word) in words.iter().enumerate() {
            let tally = &mut tallies[word.paragraph as usize];
            tally.words += 1;
            tally.english += usize::from(vocabulary.is_english(&word.text));
            let wrong = vocabulary.misspelled(&prose, word, request.words);
            tally.unknown += usize::from(!wrong.is_empty());
            misspelled.extend(wrong.into_iter().map(|w| (index, w)));
        }
        let unknown: usize = tallies.iter().map(|t| t.unknown).sum();
        // A few unknown words can be names and typos, unless nobody ever said that
        // the text is in English.
        let enough = match request.languages.named_by {
            NamedBy::User => usize::MAX,
            NamedBy::Document => 20,
            NamedBy::Nobody => 3,
        };
        report.unclear = knows_main && words.len() >= enough && unknown * 2 > words.len();
        if report.unclear {
            return Ok(report);
        }

        let positions = Positions::new(&source);
        // By their place, so that a rule about a word that is wrong anyway only
        // adds its fixes to it.
        let mut found: BTreeMap<(usize, usize), Vec<GrammarDiagnostic>> = BTreeMap::new();
        let mut add = |range: (usize, usize),
                       kind: LintKind,
                       message: String,
                       replacements: Vec<String>,
                       word: Option<String>,
                       hash: u64| {
            if request.ignored.contains(hash) {
                return;
            }
            let here = found.entry(range).or_default();
            if let Some(first) = here.first_mut().filter(|d| d.word.is_some()) {
                for replacement in replacements {
                    if !first.replacements.contains(&replacement) {
                        first.replacements.push(replacement);
                    }
                }
                return;
            }
            let (line, col) = positions.locate(range.0);
            let (end_line, end_col) = positions.locate(range.1);
            here.push(GrammarDiagnostic {
                severity: severity_for(kind),
                message,
                file: request.file.to_string(),
                line,
                col,
                end_line,
                end_col,
                source: "harper",
                replacements,
                kind: kind.to_string_key(),
                word,
                context_hash: hash.to_string(),
            });
        };

        let names = dictionary_names(&covered);
        for (index, wrong) in misspelled {
            let tally = tallies[wrong.paragraph as usize];
            // Without the main dictionary nearly every word would be wrong, except
            // in an English abstract. A heading like "Reform in Berlin" is none.
            let is_abstract = tally.is_english() && tally.words >= 8;
            // Without the dictionary of another one, a heading full of unknown
            // words is most likely in that language.
            let explained = report.missing.is_empty() || tally.is_mostly_known();
            if tally.is_foreign() || !explained || !(knows_main || is_abstract) {
                continue;
            }
            add(
                (wrong.start as usize, wrong.end as usize),
                LintKind::Spelling,
                format!("\"{}\" is not in the {names}.", wrong.text),
                Vec::new(),
                Some(wrong.text.clone()),
                spelling_hash(&words, index, &wrong),
            );
        }

        if let Some(dialect) = dialect {
            let only_english = tags.iter().all(|t| languages::base(t) == "en");
            if let Some(rules) = &mut self.rules {
                rules.make_room_for(paragraphs.iter().map(|p| pieces(&p.text).len()).sum());
            }
            let started = Instant::now();
            for (paragraph, tally) in paragraphs.iter().zip(&tallies) {
                let english = tally.is_english() || (only_english && !tally.is_foreign());
                if tally.words == 0 || !english {
                    continue;
                }
                let rules = match &mut self.rules {
                    Some(rules) if rules.dialect() == dialect => rules,
                    slot => slot.insert(Rules::new(dialect)),
                };
                for (at, piece) in pieces(&paragraph.text) {
                    let findings = match rules.remembered(piece) {
                        Some(findings) => findings,
                        None if report.complete => {
                            let findings = rules.check(piece);
                            report.complete = started.elapsed() < request.budget;
                            findings
                        }
                        None => continue,
                    };
                    for finding in findings.iter() {
                        let (start, end) = (at + finding.start, at + finding.end);
                        let Some(range) = paragraph.locate(start, end) else {
                            continue;
                        };
                        let flagged: String = paragraph.text[start..end].iter().collect();
                        if request.words.contains(&flagged) {
                            continue;
                        }
                        let replacements = if paragraph.is_verbatim(start, end, &source) {
                            finding.replacements.clone()
                        } else {
                            Vec::new()
                        };
                        add(
                            range,
                            finding.kind,
                            finding.message.clone(),
                            replacements,
                            None,
                            finding.context_hash,
                        );
                    }
                }
            }
        }
        report.diagnostics = found.into_values().flatten().collect();
        Ok(report)
    }
}

fn dialect_tag(dialect: Dialect) -> &'static str {
    match dialect {
        Dialect::British => "en-GB",
        Dialect::Canadian => "en-CA",
        Dialect::Australian => "en-AU",
        Dialect::Indian => "en-IN",
        _ => "en-US",
    }
}

/// "Czech dictionary", "Czech or English dictionary".
fn dictionary_names(tags: &[String]) -> String {
    match tags {
        [one] => format!("{} dictionary", languages::name(one)),
        [one, other] => format!(
            "{} or {} dictionary",
            languages::name(one),
            languages::name(other)
        ),
        _ => "dictionaries of this project".to_string(),
    }
}

/// Identifies a misspelled word by itself and its neighbors, so ignoring it once
/// does not hide it everywhere. Kept on disk, so it must not change between
/// versions.
fn spelling_hash(words: &[Word], index: usize, wrong: &Word) -> u64 {
    let neighbor = |at: Option<usize>| {
        at.and_then(|i| words.get(i))
            .filter(|w| w.paragraph == wrong.paragraph)
            .map_or("", |w| w.text.as_str())
    };
    let mut hasher = Sha256::new();
    for part in [
        "spelling",
        neighbor(index.checked_sub(1)),
        &wrong.text,
        neighbor(Some(index + 1)),
    ] {
        hasher.update(part.as_bytes());
        hasher.update([0]);
    }
    let digest = hasher.finalize();
    u64::from_le_bytes(digest[..8].try_into().expect("a digest is longer"))
}

/// Warning-grade kinds are outright correctness issues (drives the Logs
/// warning count); everything else (style, readability, redundancy) is
/// advisory and surfaces as info.
fn severity_for(kind: LintKind) -> &'static str {
    match kind {
        LintKind::Spelling
        | LintKind::Typo
        | LintKind::Grammar
        | LintKind::Agreement
        | LintKind::BoundaryError
        | LintKind::Malapropism
        | LintKind::Eggcorn
        | LintKind::Capitalization
        | LintKind::Punctuation => "warning",
        _ => "info",
    }
}

/// Turns `char` offsets into the line and column the editor means. It counts
/// UTF-16 units, so one emoji shifts everything behind it on the line.
struct Positions {
    /// UTF-16 offset of every `char`, and of the end.
    units: Vec<u32>,
    /// `char` offset of the first character of every line.
    line_starts: Vec<usize>,
}

impl Positions {
    fn new(source: &[char]) -> Self {
        let mut units = Vec::with_capacity(source.len() + 1);
        let mut line_starts = vec![0];
        let mut unit = 0;
        for (i, ch) in source.iter().enumerate() {
            units.push(unit);
            unit += ch.len_utf16() as u32;
            if *ch == '\n' {
                line_starts.push(i + 1);
            }
        }
        units.push(unit);
        Self { units, line_starts }
    }

    /// Line and column, both counted from 1.
    fn locate(&self, char_offset: usize) -> (u32, u32) {
        let offset = char_offset.min(self.units.len() - 1);
        let line = self.line_starts.partition_point(|start| *start <= offset) - 1;
        let col = self.units[offset] - self.units[self.line_starts[line]];
        (line as u32 + 1, col + 1)
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn grammar_check(
    app: AppHandle,
    state: State<'_, GrammarState>,
    checker: State<'_, CheckerState>,
    project_root: Option<String>,
    text: String,
    file: String,
    syntax: Syntax,
    dialect: Option<String>,
) -> Result<GrammarReport, String> {
    let state = state.inner().clone();
    let checker = checker.inner().clone();
    tokio::task::spawn_blocking(move || {
        let root = project_root.as_deref().map(Path::new);
        if root.is_some_and(|root| !project::is_registered_root(root)) {
            return Err("the project is not open".to_string());
        }
        let (words, ignored) = state.snapshot(&grammar_dir(&app)?);
        let dir = dictionaries_dir(&app)?;
        let request = Request {
            text: &text,
            file: &file,
            syntax,
            languages: languages_of(root, &file, &text),
            dialect: dialect.as_deref(),
            words: &words,
            ignored: &ignored,
            budget: RULES_BUDGET,
        };
        checker.lock().check(&dir, &request)
    })
    .await
    .map_err(|e| e.to_string())?
}

// The dictionary/ignore mutations lazy-load from disk and write through
// `fs_ops::atomic_write`, whose `sync_all` is an fsync. A sync `#[tauri::command]`
// runs on the main thread, so every "Add to dictionary" / "Ignore lint" click
// would stall the event loop for the duration of that fsync on a slow or
// AV-scanned disk. Each one hops to the blocking pool, like `grammar_check`.
// `GrammarState` is plain `Send + Sync` data, so only the handle is moved.

#[tauri::command]
pub async fn grammar_add_word(
    app: AppHandle,
    state: State<'_, GrammarState>,
    word: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.add_word(&grammar_dir(&app)?, word))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn grammar_remove_word(
    app: AppHandle,
    state: State<'_, GrammarState>,
    word: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.remove_word(&grammar_dir(&app)?, word))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn grammar_list_words(
    app: AppHandle,
    state: State<'_, GrammarState>,
) -> Result<Vec<String>, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.list_words(&grammar_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn grammar_ignore_lint(
    app: AppHandle,
    state: State<'_, GrammarState>,
    context_hash: String,
) -> Result<(), String> {
    let hash: u64 = context_hash
        .parse()
        .map_err(|_| "invalid context hash".to_string())?;
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.ignore_hash(&grammar_dir(&app)?, hash))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn grammar_clear_ignored(
    app: AppHandle,
    state: State<'_, GrammarState>,
) -> Result<(), String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.clear_ignored(&grammar_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::super::spell::dictionaries::tests::{scratch, with_czech};

    /// Check a file whose languages are declared, with a small Czech dictionary
    /// installed.
    fn check(
        checker: &mut Checker,
        dir: &Path,
        text: &str,
        syntax: Syntax,
        tags: &[&str],
        words: &[&str],
        ignored: &Ignored,
    ) -> GrammarReport {
        let words = words.iter().map(|w| w.to_string()).collect();
        let request = Request {
            text,
            file: "test.txt",
            syntax,
            languages: Languages::of_document(tags.iter().map(|t| t.to_string()).collect()),
            dialect: None,
            words: &words,
            ignored,
            budget: Duration::MAX,
        };
        checker.check(dir, &request).unwrap()
    }

    fn report(text: &str, syntax: Syntax, tags: &[&str]) -> GrammarReport {
        static NONCE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let nonce = NONCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = with_czech(&format!("report-{nonce}"));
        let report = check(
            &mut Checker::default(),
            &dir,
            text,
            syntax,
            tags,
            &[],
            &Ignored::default(),
        );
        std::fs::remove_dir_all(&dir).unwrap();
        report
    }

    fn run(text: &str, syntax: Syntax, words: &[&str]) -> Vec<GrammarDiagnostic> {
        check(
            &mut Checker::default(),
            Path::new("no dictionaries"),
            text,
            syntax,
            &["en"],
            words,
            &Ignored::default(),
        )
        .diagnostics
    }

    fn words_of(diags: &[GrammarDiagnostic]) -> Vec<&str> {
        diags.iter().filter_map(|d| d.word.as_deref()).collect()
    }

    #[test]
    fn locate_counts_lines_and_columns_from_one() {
        let source: Vec<char> = "abc\ndef\nghi".chars().collect();
        let positions = Positions::new(&source);
        assert_eq!(positions.locate(0), (1, 1));
        assert_eq!(positions.locate(4), (2, 1));
        assert_eq!(positions.locate(5), (2, 2));
        assert_eq!(positions.locate(8), (3, 1));
        assert_eq!(positions.locate(11), (3, 4));
    }

    /// What the editor does with a one-click fix.
    fn apply(text: &str, diag: &GrammarDiagnostic, replacement: &str) -> String {
        let units: Vec<u16> = text.encode_utf16().collect();
        let offset = |line: u32, col: u32| {
            let start = units
                .split_inclusive(|u| *u == u16::from(b'\n'))
                .take(line as usize - 1)
                .map(<[u16]>::len)
                .sum::<usize>();
            start + col as usize - 1
        };
        let mut fixed = units[..offset(diag.line, diag.col)].to_vec();
        fixed.extend(replacement.encode_utf16());
        fixed.extend(&units[offset(diag.end_line, diag.end_col)..]);
        String::from_utf16_lossy(&fixed)
    }

    #[test]
    fn an_inserting_fix_keeps_the_word_it_inserts_after() {
        let text = "I like apples, bananas and pears.";
        let diags = run(text, Syntax::Plain, &[]);
        let comma = diags
            .iter()
            .find(|d| d.message.contains("Oxford comma"))
            .expect("the missing comma is reported");
        assert_eq!(
            apply(text, comma, &comma.replacements[0]),
            "I like apples, bananas, and pears."
        );
    }

    #[test]
    fn columns_count_the_way_the_editor_does() {
        // The editor counts UTF-16 units, where an emoji or a mathematical
        // letter takes two.
        let text = "First line.\nA \u{1D4D0} and \u{1F600} then an flarnquix here.";
        let diags = run(text, Syntax::Plain, &[]);
        let word = diags
            .iter()
            .find(|d| d.kind == "Spelling")
            .expect("the nonsense word is reported");
        assert_eq!(
            apply(text, word, "word"),
            "First line.\nA \u{1D4D0} and \u{1F600} then an word here."
        );
    }

    #[test]
    fn the_document_decides_on_the_kind_of_english_before_the_settings() {
        let of = |tags: &[&str], setting| {
            let tags: Vec<String> = tags.iter().map(|t| t.to_string()).collect();
            dialect_of(&tags, setting)
        };
        assert_eq!(of(&["cs"], Some("en-GB")), None);
        assert_eq!(of(&["cs", "en"], Some("en-GB")), Some(Dialect::British));
        assert_eq!(of(&["en-AU"], Some("en-GB")), Some(Dialect::Australian));
        assert_eq!(of(&["en"], Some("garbage")), Some(Dialect::American));
        assert_eq!(of(&["en"], None), Some(Dialect::American));
    }

    #[test]
    fn plain_flags_a_misspelling() {
        let diags = run("I have a flarnquix here.", Syntax::Plain, &[]);
        assert!(
            diags.iter().any(|d| d.kind == "Spelling"),
            "expected a spelling lint on the nonsense word, got {diags:?}"
        );
    }

    #[test]
    fn latex_does_not_lint_pure_commands() {
        // A run of masked LaTeX commands has no prose, so nothing to flag.
        let diags = run(
            "\\documentclass{article}\\usepackage{amsmath}\\alpha\\beta",
            Syntax::Latex,
            &[],
        );
        assert!(
            diags.is_empty(),
            "LaTeX command names should be masked, not linted: {diags:?}"
        );
    }

    #[test]
    fn latex_math_is_not_flagged_as_prose() {
        // Inline math is masked; a nonsense identifier in math must not spell-check.
        let diags = run("The value $\\flarnquix$ holds.", Syntax::Latex, &[]);
        assert!(
            !diags.iter().any(|d| d.kind == "Spelling"),
            "math content should not spell-check: {diags:?}"
        );
    }

    #[test]
    fn typst_code_is_skipped() {
        // Pure Typst code (a `#let` binding) carries no prose to lint.
        let diags = run("#let flarnquix = 1", Syntax::Typst, &[]);
        assert!(
            diags.is_empty(),
            "Typst code should be skipped, not linted: {diags:?}"
        );
    }

    #[test]
    fn personal_dictionary_word_suppresses_its_spelling_lint() {
        let text = "The flarnquix appeared.";
        let without = run(text, Syntax::Plain, &[]);
        assert!(
            without.iter().any(|d| d.kind == "Spelling"),
            "baseline should flag the nonsense word: {without:?}"
        );
        let with = run(text, Syntax::Plain, &["flarnquix"]);
        assert!(
            !with.iter().any(|d| d.kind == "Spelling"),
            "dictionary word should not be flagged: {with:?}"
        );
    }

    /// True if any lint touches a masked-argument key (would be a false positive).
    fn flags_key(diags: &[GrammarDiagnostic], needle: &str) -> bool {
        diags
            .iter()
            .any(|d| d.kind == "Spelling" && d.message.contains(needle))
    }

    #[test]
    fn latex_cite_ref_label_keys_are_not_flagged() {
        // Citation / cross-reference keys are identifiers, not prose.
        let text = "We build on \\cite{smith_2020} and revisit \\ref{fig:overview} near \\label{sec:intro}.";
        let diags = run(text, Syntax::Latex, &[]);
        assert!(
            !diags.iter().any(|d| d.kind == "Spelling"),
            "cite/ref/label keys should be masked, got {diags:?}"
        );
    }

    #[test]
    fn latex_url_and_href_mask_the_url_argument() {
        // The URL argument (with underscores/dots) must not spell-check; \href's
        // display text is ordinary prose and may lint, but the URL must not.
        let text = "See \\url{https://foo_bar.example.com/baz_qux} and \\href{https://zap_zop.io}{the site}.";
        let diags = run(text, Syntax::Latex, &[]);
        assert!(
            !flags_key(&diags, "foo_bar")
                && !flags_key(&diags, "baz_qux")
                && !flags_key(&diags, "zap_zop"),
            "URL arguments should be masked, got {diags:?}"
        );
    }

    #[test]
    fn latex_includegraphics_path_is_not_flagged() {
        let text = "Here is the plot:\n\\includegraphics{figures/my_figure_path}\n";
        let diags = run(text, Syntax::Latex, &[]);
        assert!(
            !flags_key(&diags, "my_figure_path") && !flags_key(&diags, "figures"),
            "includegraphics path should be masked, got {diags:?}"
        );
    }

    #[test]
    fn typst_cite_and_raw_blocks_are_masked() {
        // #cite(<key>) label + raw/code content should carry no prose lints.
        let text = "Per @smith_2020 and #cite(<jones_2019>).\n```\nmisspeld_kode_here\n```\n";
        let diags = run(text, Syntax::Typst, &[]);
        assert!(
            !flags_key(&diags, "smith_2020")
                && !flags_key(&diags, "jones_2019")
                && !flags_key(&diags, "misspeld_kode_here"),
            "Typst cite keys and raw blocks should be masked, got {diags:?}"
        );
    }

    #[test]
    fn markdown_fenced_code_is_not_linted() {
        let text = "A sentence.\n\n```rust\nlet misspeld_var = teh_value;\n```\n";
        let diags = run(text, Syntax::Markdown, &[]);
        assert!(
            !flags_key(&diags, "misspeld_var") && !flags_key(&diags, "teh_value"),
            "Markdown fenced code should be masked, got {diags:?}"
        );
    }

    #[test]
    fn an_ignored_word_is_still_reported_elsewhere() {
        let mut checker = Checker::default();
        let mut ignored = Ignored::default();
        let mut run = |text: &str, ignored: &Ignored| {
            check(
                &mut checker,
                Path::new("no dictionaries"),
                text,
                Syntax::Plain,
                &["en"],
                &[],
                ignored,
            )
            .diagnostics
        };
        let first = run("I have a flarnquix here.", &ignored);
        ignored.add(first[0].context_hash.parse().unwrap());
        let text = "I have a flarnquix here.\n\nThis flarnquix is another one.";
        let left = run(text, &ignored);
        assert_eq!(words_of(&left), ["flarnquix"]);
        assert_eq!(left[0].line, 3);
    }

    #[test]
    fn a_czech_document_is_checked_in_czech() {
        let text = "\\section{Česká knniha}\nDobrá \\emph{práce} je slvoo\\footnote{Věta o textu.}, \\cite{Novak}.";
        let report = report(text, Syntax::Latex, &["cs"]);
        assert_eq!(words_of(&report.diagnostics), ["knniha", "slvoo"]);
        let slovo = &report.diagnostics[1];
        assert_eq!((slovo.line, slovo.col, slovo.end_col), (2, 23, 28));
        assert_eq!(slovo.message, "\"slvoo\" is not in the Czech dictionary.");
        assert!(report.missing.is_empty() && report.complete);
    }

    #[test]
    fn without_a_dictionary_for_the_main_language_only_english_is_checked() {
        let text = "Reformen in Berlin\n\nEin ganz normaler deutscher Satz.\n\n\
                    This is the the English sentence with an errror.";
        let report = report(text, Syntax::Plain, &["de", "en"]);
        assert_eq!(report.missing, ["de"]);
        assert_eq!(words_of(&report.diagnostics), ["errror"]);
        assert!(report.diagnostics.len() > 1, "the rules look at it too");
        assert!(report.diagnostics.iter().all(|d| d.line == 5));
    }

    #[test]
    fn a_czech_text_nobody_declared_is_not_bad_english() {
        let text = "Dobrá česká kniha je dobrá práce. ".repeat(5);
        let report = report(&text, Syntax::Plain, &["en"]);
        assert!(report.unclear);
        assert!(report.diagnostics.is_empty());
    }

    #[test]
    fn a_short_text_nobody_declared_is_not_bad_english_either() {
        let dir = Path::new("no dictionaries");
        let words = HashSet::new();
        let ignored = Ignored::default();
        let run = |text: &str, tags: &[&str]| {
            let tags = tags.iter().map(|t| t.to_string()).collect();
            let request = Request {
                text,
                file: "chapter.tex",
                syntax: Syntax::Latex,
                languages: Languages::of_document(tags),
                dialect: None,
                words: &words,
                ignored: &ignored,
                budget: Duration::MAX,
            };
            Checker::default().check(dir, &request).unwrap()
        };
        let chapter = "\\chapter{Závěr}\nZde bude shrnutí výsledků.";
        let report = run(chapter, &[]);
        assert!(report.unclear);
        assert!(report.diagnostics.is_empty());

        // A name or a typo in a few English words does not raise the question.
        let report = run("\\chapter{Results} We thank Zbyněk for teh data.", &[]);
        assert!(!report.unclear);
        assert_eq!(words_of(&report.diagnostics), ["Zbyněk", "teh"]);
        // Neither does a list of names in a document that says it is English.
        assert!(!run("Zbyněk Hradčanský, Jiří Krč", &["en"]).unclear);
    }

    #[test]
    fn a_second_language_without_a_dictionary_is_not_bad_english() {
        let text = "Úvod do problému\n\nCíle práce\n\nWe show teh results of the experiment.";
        let report = report(text, Syntax::Plain, &["en", "sk"]);
        assert_eq!(report.missing, ["sk"]);
        assert_eq!(words_of(&report.diagnostics), ["teh"]);
    }

    #[test]
    fn a_paragraph_in_another_language_is_left_alone() {
        let text = "Dobrá česká kniha je slvoo.\n\n\
                    The abstract of of this thesis is written in a language that nobody declared.\n\n\
                    Česká věta je dobrá práce, česká kniha je dobrá práce, dobrá věta je text.";
        let report = report(text, Syntax::Plain, &["cs"]);
        assert_eq!(words_of(&report.diagnostics), ["slvoo"]);
        assert_eq!(report.diagnostics.len(), 1);
    }

    #[test]
    fn english_rules_skip_the_czech_paragraphs_of_a_mixed_document() {
        let text = "Dobrá kniha je a je je text.\n\nThis is a book about the the weather.";
        let report = report(text, Syntax::Plain, &["cs", "en"]);
        assert!(!report.diagnostics.is_empty());
        assert!(
            report.diagnostics.iter().all(|d| d.line == 3),
            "{:?}",
            report.diagnostics
        );
    }

    #[test]
    fn a_word_two_checks_object_to_is_one_problem() {
        let diags = run("We tried alot of things.", Syntax::Plain, &[]);
        assert_eq!(words_of(&diags), ["alot"]);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].replacements, ["a lot"]);
    }

    #[test]
    fn a_fix_that_would_take_markup_with_it_is_not_offered() {
        let doubled = |text: &str| {
            run(text, Syntax::Latex, &[])
                .into_iter()
                .find(|d| d.kind == "Repetition")
                .expect("the doubled word is reported")
        };
        assert_eq!(doubled("We saw the the weather.").replacements, ["the"]);
        assert!(
            doubled("We saw the \\emph{the} weather.")
                .replacements
                .is_empty()
        );
    }

    #[test]
    fn a_very_long_paragraph_is_read_in_pieces() {
        let filler = "The weather was nice on that day, e.g. in the south. ".repeat(200);
        let text = format!("{filler}We saw the the end. {filler}It was was late.");
        let words = HashSet::new();
        let ignored = Ignored::default();
        let request = Request {
            text: &text,
            file: "test.txt",
            syntax: Syntax::Plain,
            languages: languages_of(None, "test.txt", &text),
            dialect: None,
            words: &words,
            ignored: &ignored,
            budget: Duration::ZERO,
        };
        let mut checker = Checker::default();
        let mut report = GrammarReport::default();
        let mut passes = 0;
        while !report.complete {
            // With no time at all, each pass gets one piece further.
            report = checker.check(Path::new("none"), &request).unwrap();
            passes += 1;
        }
        // The whole paragraph at once takes two. Equal pieces are read once.
        assert!(passes > 2, "{passes}");
        let flagged: Vec<&str> = report
            .diagnostics
            .iter()
            .map(|d| &text[d.col as usize - 1..d.end_col as usize - 1])
            .collect();
        assert_eq!(flagged, ["the the", "was was"]);
    }

    #[test]
    fn a_check_out_of_time_goes_on_the_next_time() {
        let text = "We saw the the first.\n\nWe saw the the second.\n\nWe saw the the third.";
        // It gets there even if the file has more paragraphs than are remembered.
        let mut rules = Rules::new(Dialect::American);
        rules.limit = 1;
        let mut checker = Checker {
            rules: Some(rules),
            ..Default::default()
        };
        let words = HashSet::new();
        let ignored = Ignored::default();
        let request = || Request {
            text,
            file: "test.txt",
            syntax: Syntax::Plain,
            languages: languages_of(None, "test.txt", text),
            dialect: None,
            words: &words,
            ignored: &ignored,
            budget: Duration::ZERO,
        };
        let mut lines = Vec::new();
        let mut passes = 0;
        let mut complete = false;
        while !complete {
            passes += 1;
            assert!(passes < 5);
            let report = checker.check(Path::new("none"), &request()).unwrap();
            complete = report.complete;
            lines = report.diagnostics.iter().map(|d| d.line).collect();
            lines.dedup();
        }
        assert_eq!(lines, [1, 3, 5]);
        assert!(passes > 1);
    }

    #[test]
    fn the_languages_come_from_the_project_or_from_its_main_file() {
        let dir = scratch("project");
        let project =
            project::create_project(&dir, "Thesis", project::ProjectFormat::Latex, None).unwrap();
        let root = Path::new(&project.root_path);
        let main = "\\usepackage[english,czech]{babel}\n\\begin{document}";
        std::fs::write(root.join("main.tex"), main).unwrap();

        // A chapter has no preamble of its own.
        let found = languages_of(Some(root), "chapters/one.tex", "Text");
        assert_eq!(found.tags, ["cs", "en"]);
        assert_eq!(found.named_by, NamedBy::Document);
        // What is in the editor counts before it is saved.
        let unsaved = "\\usepackage[polish]{babel}";
        assert_eq!(languages_of(Some(root), "main.tex", unsaved).tags, ["pl"]);

        project::set_languages(root, vec!["sk".into()]).unwrap();
        let found = languages_of(Some(root), "main.tex", main);
        assert_eq!(found.tags, ["sk"]);
        assert_eq!(found.named_by, NamedBy::User);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
