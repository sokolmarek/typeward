//! Find and replace in all files of a project.
//!
//! The search reports each file as soon as it is done with it and stops when it
//! is told to. A replacement is sent back as the exact ranges the user saw, with
//! the hash of the text they were found in, so a file that has changed since is
//! left alone. Files that are open in a tab are searched as they are on screen
//! and changed in the editor, never here.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use regex::{Captures, Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::fs_ops;
use crate::history;
use crate::project;
use crate::text_encoding;

const MAX_FILES: usize = 5_000;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_MATCHES: usize = 2_000;
const MAX_QUERY_BYTES: usize = 4_000;
/// Memory for a compiled expression. Finding one match takes linear time whatever
/// the expression is, but the factor grows with its size.
const MAX_PATTERN_BYTES: usize = 4 * 1024 * 1024;
/// Finding all of them does not: an expression that can match nothing may read to
/// the end of a line again from every character in it.
const MAX_FILE_TIME: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 5 });

const CHARS_BEFORE: usize = 30;
const CHARS_FOUND: usize = 200;
const CHARS_AFTER: usize = 120;

/// The first file is reported at once, the others in groups.
const REPORT_EVERY: Duration = Duration::from_millis(40);
const EVENT: &str = "project-search";

/// Formats that hold no text of the user's. Reading them would cost time, and
/// not every PDF gives itself away with a zero byte.
const BINARY_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "bmp", "ico", "webp", "tif", "tiff", "heic", "pdf", "ps", "eps",
    "dvi", "xdv", "zip", "gz", "bz2", "xz", "7z", "rar", "tar", "woff", "woff2", "ttf", "otf",
    "pfb", "mp3", "mp4", "mov", "avi", "docx", "xlsx", "pptx", "odt",
];

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    text: String,
    regex: bool,
    match_case: bool,
    whole_word: bool,
    /// Which files to look in: names, parts of paths or patterns such as
    /// `*.tex`, separated by commas. A leading `!` leaves files out.
    files: String,
    /// What each match of a regular expression turns into. Absent unless the
    /// user is about to replace.
    #[serde(default)]
    replacement: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenText {
    rel_path: String,
    text: String,
}

/// One match. Offsets are those of the editor: UTF-16 units in the text with
/// `\n` line endings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Match {
    from: usize,
    to: usize,
    line: usize,
    before: String,
    found: String,
    after: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    replacement: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileMatches {
    rel_path: String,
    /// Of the whole text, with the line endings it has on disk.
    hash: String,
    matches: Vec<Match>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    /// There are more matches than are reported.
    more_matches: bool,
    /// The project has more files than are searched.
    more_files: bool,
    /// Text files that could not be searched.
    unread: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchEvent<'a> {
    search_id: &'a str,
    files: Vec<FileMatches>,
    /// Set on the last event of a search that was not stopped.
    done: Option<Summary>,
}

// ----- what to look for --------------------------------------------------------

fn pattern(query: &SearchQuery) -> Result<Regex, String> {
    if query.text.len() > MAX_QUERY_BYTES {
        return Err("The search text is too long".into());
    }
    let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
    let mut source = if query.regex {
        format!("(?:{})", query.text)
    } else {
        regex::escape(&query.text)
    };
    if query.whole_word {
        // A command such as \section begins with a character that is no part of
        // a word, so there is no word boundary in front of it.
        if query.regex || word(query.text.chars().next()) {
            source.insert_str(0, r"\b{start-half}");
        }
        if query.regex || word(query.text.chars().next_back()) {
            source.push_str(r"\b{end-half}");
        }
    }
    RegexBuilder::new(&source)
        .case_insensitive(!query.match_case)
        .multi_line(true)
        .size_limit(MAX_PATTERN_BYTES)
        .build()
        .map_err(|e| match e {
            regex::Error::CompiledTooBig(_) => "This expression is too large".to_string(),
            // The message shows the expression with a mark under the mistake,
            // and names the mistake in its last line.
            e => {
                let text = e.to_string();
                let last = text.lines().last().unwrap_or_default().trim();
                format!(
                    "Not a valid regular expression: {}",
                    last.strip_prefix("error: ").unwrap_or(last)
                )
            }
        })
}

/// `$1`, `${1}` and `${name}` stand for a group. Every other dollar sign is one:
/// in LaTeX and Typst it is far more often mathematics than a mistyped group,
/// which `regex` itself would silently replace with nothing. `$$1` is a literal
/// `$1`.
fn expand(template: &str, found: &Captures) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some(at) = rest.find('$') {
        out.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        let (name, after) = match rest.strip_prefix('{').and_then(|r| r.split_once('}')) {
            Some((name, after)) => (name, after),
            None => rest.split_at(digits),
        };
        let group = match name.parse::<usize>() {
            Ok(n) if n < found.len() => Some(found.get(n)),
            Ok(_) => None,
            Err(_) => found.name(name).map(Some),
        };
        if let Some(text) = group {
            out.push_str(text.map_or("", |m| m.as_str()));
            rest = after;
            continue;
        }
        let escapes = rest
            .strip_prefix('$')
            .is_some_and(|r| r.starts_with(|c: char| c == '{' || c.is_ascii_digit()));
        out.push('$');
        rest = &rest[usize::from(escapes)..];
    }
    out + rest
}

// ----- where to look -----------------------------------------------------------

struct FileFilter {
    only: Vec<Regex>,
    not: Vec<Regex>,
}

impl FileFilter {
    fn new(text: &str) -> Result<Self, String> {
        let mut filter = FileFilter {
            only: Vec::new(),
            not: Vec::new(),
        };
        for term in text.split(',').map(str::trim) {
            let (list, term) = match term.strip_prefix('!') {
                Some(rest) => (&mut filter.not, rest),
                None => (&mut filter.only, term),
            };
            let term = term.trim().replace('\\', "/");
            let term = term.trim_start_matches("./").trim_start_matches('/');
            if term.is_empty() {
                continue;
            }
            list.push(
                RegexBuilder::new(&path_pattern(term))
                    .case_insensitive(true)
                    .size_limit(MAX_PATTERN_BYTES)
                    .build()
                    .map_err(|_| "The file filter is too long".to_string())?,
            );
        }
        Ok(filter)
    }

    fn allows(&self, rel: &str) -> bool {
        (self.only.is_empty() || self.only.iter().any(|p| p.is_match(rel)))
            && !self.not.iter().any(|p| p.is_match(rel))
    }
}

/// Without a wildcard, any part of the path. With one, the whole file name, or
/// the whole path when there is a folder in it.
fn path_pattern(term: &str) -> String {
    if !term.contains(['*', '?']) {
        return regex::escape(term);
    }
    let mut out = String::from(if term.contains('/') { "^" } else { "(?:^|/)" });
    let mut rest = term;
    while let Some(c) = rest.chars().next() {
        let (piece, len) = if rest.starts_with("**/") {
            ("(?:.*/)?".to_string(), 3)
        } else if rest.starts_with("**") {
            (".*".to_string(), 2)
        } else if c == '*' {
            ("[^/]*".to_string(), 1)
        } else if c == '?' {
            ("[^/]".to_string(), 1)
        } else {
            (regex::escape(&rest[..c.len_utf8()]), c.len_utf8())
        };
        out.push_str(&piece);
        rest = &rest[len..];
    }
    out.push('$');
    out
}

fn is_protected(rel: &str) -> bool {
    rel.split('/').any(project::is_protected_name)
}

fn is_binary_name(rel: &str) -> bool {
    Path::new(rel)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| BINARY_EXTS.iter().any(|b| ext.eq_ignore_ascii_case(b)))
}

// ----- searching ---------------------------------------------------------------

fn to_lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// `None` when it takes too long.
fn matches_in(
    text: &str,
    pattern: &Regex,
    replacement: Option<&str>,
    limit: usize,
    stop: &AtomicBool,
) -> Option<Vec<Match>> {
    let started = Instant::now();
    let mut out = Vec::new();
    // Where the last match ended, in bytes, UTF-16 units and lines.
    let (mut at, mut units, mut line) = (0, 0, 1);
    for found in pattern.captures_iter(text) {
        let m = found.get(0).expect("group 0 is the match");
        if out.len() >= limit || stop.load(Ordering::Relaxed) {
            break;
        }
        if started.elapsed() > MAX_FILE_TIME {
            return None;
        }
        if m.is_empty() {
            continue;
        }
        let skipped = &text[at..m.start()];
        let from = units + skipped.encode_utf16().count();
        line += skipped.matches('\n').count();
        let to = from + m.as_str().encode_utf16().count();
        out.push(Match {
            from,
            to,
            line,
            before: before(&text[..m.start()]),
            found: start_of(m.as_str(), CHARS_FOUND),
            after: start_of(
                text[m.end()..].split('\n').next().unwrap_or_default(),
                CHARS_AFTER,
            ),
            replacement: replacement.map(|r| expand(r, &found)),
        });
        line += m.as_str().matches('\n').count();
        (at, units) = (m.end(), to);
    }
    Some(out)
}

/// The end of the line in front of a match, so that the match itself is in view
/// in a paragraph that is one long line.
fn before(text: &str) -> String {
    let mut chars = text.chars().rev().take_while(|c| *c != '\n');
    let mut tail: Vec<char> = chars.by_ref().take(CHARS_BEFORE).collect();
    let cut = chars.next().is_some();
    if cut {
        tail.push('…');
    }
    let tail: String = tail.into_iter().rev().collect();
    tail.trim_start().to_string()
}

fn start_of(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

/// Whether a tab shows this file under another letter case. A document can say
/// `\input{Intro}` for `intro.tex` where the file system does not mind, and the
/// tab is then named after the document.
fn is_same_file(root: &Path, tab: &str, rel: &str) -> bool {
    let real = |rel: &str| root.join(rel).canonicalize();
    tab != rel
        && tab.to_lowercase() == rel.to_lowercase()
        && matches!((real(tab), real(rel)), (Ok(a), Ok(b)) if a == b)
}

/// `open` holds the text of the tabs that differ from their file.
fn search(
    root: &Path,
    query: &SearchQuery,
    open: &BTreeMap<String, String>,
    stop: &AtomicBool,
    report: &mut dyn FnMut(Vec<FileMatches>),
) -> Result<Summary, String> {
    let pattern = pattern(query)?;
    let filter = FileFilter::new(&query.files)?;
    let mut paths: Vec<String> = crate::integrations::templates::collect_project_files(root)
        .map_err(err)?
        .iter()
        .filter_map(|path| path.strip_prefix(root).ok())
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        .collect();
    paths.retain(|rel| !open.keys().any(|tab| is_same_file(root, tab, rel)));
    // A file can be open and gone from the disk.
    paths.extend(open.keys().filter(|rel| !is_protected(rel)).cloned());
    paths.retain(|rel| !is_binary_name(rel) && filter.allows(rel));
    paths.sort_by_cached_key(|rel| (rel.to_lowercase(), rel.clone()));
    paths.dedup();

    let mut summary = Summary {
        more_files: paths.len() > MAX_FILES,
        ..Summary::default()
    };
    let mut left = MAX_MATCHES;
    let mut batch = Vec::new();
    let mut reported: Option<Instant> = None;
    for rel in paths.into_iter().take(MAX_FILES) {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let text = match open.get(&rel) {
            Some(text) => text.clone(),
            None => match read(&root.join(&rel)) {
                Ok(text) => text,
                Err(skip) => {
                    if skip == Skip::Unread {
                        summary.unread.push(rel);
                    }
                    continue;
                }
            },
        };
        let lf = to_lf(&text);
        // One more than there is room for tells whether anything is left out.
        let found = matches_in(&lf, &pattern, query.replacement.as_deref(), left + 1, stop);
        let Some(mut matches) = found else {
            summary.unread.push(rel);
            continue;
        };
        if matches.len() > left {
            matches.truncate(left);
            summary.more_matches = true;
        }
        left -= matches.len();
        if !matches.is_empty() {
            batch.push(FileMatches {
                hash: history::content_hash(&text),
                rel_path: rel,
                matches,
            });
        }
        if !batch.is_empty() && reported.is_none_or(|t| t.elapsed() >= REPORT_EVERY) {
            report(std::mem::take(&mut batch));
            reported = Some(Instant::now());
        }
        if summary.more_matches {
            break;
        }
    }
    if !batch.is_empty() {
        report(batch);
    }
    Ok(summary)
}

#[derive(PartialEq, Eq)]
enum Skip {
    /// Nothing to find in it: not text, or gone by now.
    Ignored,
    Unread,
}

fn read(path: &Path) -> Result<String, Skip> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.len() > MAX_FILE_BYTES => return Err(Skip::Unread),
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Skip::Ignored),
        Err(_) => return Err(Skip::Unread),
    }
    text_encoding::read_utf8(path).map_err(|e| {
        if text_encoding::is_not_text(&e) {
            Skip::Ignored
        } else {
            Skip::Unread
        }
    })
}

/// The search that is running, or was last. A new one takes its place.
static CURRENT: Mutex<Option<(String, Arc<AtomicBool>)>> = Mutex::new(None);

/// Stop the search that runs and take its place in one step, so that of two
/// that start together only one goes on.
fn start(id: &str) -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let before = CURRENT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .replace((id.to_string(), stop.clone()));
    if let Some((_, before)) = before {
        before.store(true, Ordering::Relaxed);
    }
    stop
}

/// Search the project. What it finds arrives in `project-search` events with
/// the given id; the last one says that the search is done.
#[tauri::command]
pub async fn search_project(
    app: AppHandle,
    search_id: String,
    project_root: String,
    query: SearchQuery,
    open_files: Vec<OpenText>,
) -> Result<(), String> {
    let stop = start(&search_id);
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(err)?;
        let open = open_files
            .into_iter()
            .map(|f| (f.rel_path.replace('\\', "/"), f.text))
            .collect();
        let send = |files, done| {
            if !stop.load(Ordering::Relaxed) {
                let event = SearchEvent {
                    search_id: &search_id,
                    files,
                    done,
                };
                let _ = app.emit_to(crate::ipc_guard::MAIN_LABEL, EVENT, event);
            }
        };
        let summary = search(root, &query, &open, &stop, &mut |files| send(files, None))?;
        send(Vec::new(), Some(summary));
        Ok(())
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn search_stop(search_id: String) -> Result<(), String> {
    let current = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, stop)) = current.as_ref().filter(|(id, _)| *id == search_id) {
        stop.store(true, Ordering::Relaxed);
    }
    Ok(())
}

// ----- replacing ---------------------------------------------------------------

/// Put `text` in the place of a range that a search reported.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    from: usize,
    to: usize,
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEdits {
    rel_path: String,
    /// The hash the search reported.
    hash: String,
    /// In order, and not touching each other.
    edits: Vec<Edit>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplacedFile {
    rel_path: String,
    /// Of the new text, to tell later whether the file still has it.
    hash: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailedFile {
    rel_path: String,
    reason: String,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceResult {
    changed: Vec<ReplacedFile>,
    failed: Vec<FailedFile>,
}

const CHANGED_SINCE: &str = "it changed since the search. Search again first.";

/// The text with the edits made, or `None` when they do not fit it.
fn apply(text: &str, edits: &[Edit]) -> Option<String> {
    let ending = usual_line_ending(text);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.char_indices().peekable();
    // Offsets count a "\r\n" as one, like the editor.
    let mut units = 0;
    let mut byte_at = |offset: usize| -> Option<usize> {
        while units < offset {
            let (_, c) = chars.next()?;
            if c == '\r' && chars.peek().is_some_and(|(_, next)| *next == '\n') {
                chars.next();
            }
            units += c.len_utf16();
        }
        (units == offset).then(|| chars.peek().map_or(text.len(), |(at, _)| *at))
    };
    let mut done = 0;
    for edit in edits {
        let from = byte_at(edit.from)?;
        let to = byte_at(edit.to)?;
        if edit.from >= edit.to || from < done {
            return None;
        }
        out.push_str(&text[done..from]);
        out.push_str(&to_lf(&edit.text).replace('\n', ending));
        done = to;
    }
    out.push_str(&text[done..]);
    Some(out)
}

fn usual_line_ending(text: &str) -> &'static str {
    let crlf = text.matches("\r\n").count();
    if crlf * 2 > text.matches('\n').count() {
        "\r\n"
    } else {
        "\n"
    }
}

/// `keep` gets the present text of every file that is about to change. When it
/// fails, nothing is changed.
fn replace(
    root: &Path,
    files: &[FileEdits],
    keep: impl FnOnce(&[(String, String)]) -> Result<(), String>,
) -> Result<ReplaceResult, String> {
    let mut result = ReplaceResult::default();
    let mut before = Vec::new();
    let mut after = Vec::new();
    for file in files {
        match prepare(root, file) {
            Ok((old, path, new)) => {
                before.push((file.rel_path.clone(), old));
                after.push((path, new));
            }
            Err(reason) => result.failed.push(FailedFile {
                rel_path: file.rel_path.clone(),
                reason,
            }),
        }
    }
    if before.is_empty() {
        return Ok(result);
    }
    keep(&before).map_err(|e| {
        format!("No file was changed, because its present state could not be saved to the version history: {e}")
    })?;
    for ((rel_path, old), (path, new)) in before.into_iter().zip(after) {
        // A sync can have replaced the file while the others were written.
        let written = match text_encoding::read_utf8(&path) {
            Ok(now) if now == old => fs_ops::atomic_write(&path, new.as_bytes()).map_err(err),
            Ok(_) => Err(CHANGED_SINCE.to_string()),
            Err(e) => Err(err(e)),
        };
        match written {
            Ok(()) => result.changed.push(ReplacedFile {
                rel_path,
                hash: history::content_hash(&new),
            }),
            Err(reason) => result.failed.push(FailedFile { rel_path, reason }),
        }
    }
    Ok(result)
}

/// The text of the file now, where it is, and its new text.
fn prepare(root: &Path, file: &FileEdits) -> Result<(String, PathBuf, String), String> {
    if is_protected(&file.rel_path.replace('\\', "/")) {
        return Err("files in this folder cannot be changed here.".into());
    }
    let path = project::resolve_project_write_path(root, &file.rel_path).map_err(err)?;
    // The search lists no links.
    if path.symlink_metadata().map_err(err)?.is_symlink() {
        return Err("this is a link to another file.".into());
    }
    let text = text_encoding::read_utf8(&path).map_err(err)?;
    if history::content_hash(&text) != file.hash {
        return Err(CHANGED_SINCE.into());
    }
    let new = apply(&text, &file.edits).ok_or(CHANGED_SINCE)?;
    Ok((text, path, new))
}

/// Make the given edits in files that are not open in a tab. The version
/// history gets the text of each one first.
#[tauri::command]
pub async fn replace_in_project(
    app: AppHandle,
    project_root: String,
    files: Vec<FileEdits>,
) -> Result<ReplaceResult, String> {
    tokio::task::spawn_blocking(move || -> Result<ReplaceResult, String> {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(err)?;
        replace(root, &files, |before| {
            history::keep_before_change(&app, root, before)
        })
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn temp_dir() -> PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            crate::test_files::root().join(format!("typeward-search-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn project(files: &[(&str, &str)]) -> PathBuf {
        let dir = temp_dir();
        for (rel, text) in files {
            put(&dir, rel, text);
        }
        dir
    }

    fn put(dir: &Path, rel: &str, bytes: impl AsRef<[u8]>) {
        let path = dir.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    fn text(dir: &Path, rel: &str) -> String {
        std::fs::read_to_string(dir.join(rel)).unwrap()
    }

    fn plain(text: &str) -> SearchQuery {
        SearchQuery {
            text: text.into(),
            ..SearchQuery::default()
        }
    }

    fn expression(text: &str) -> SearchQuery {
        SearchQuery {
            regex: true,
            ..plain(text)
        }
    }

    fn run(dir: &Path, query: &SearchQuery) -> (Vec<FileMatches>, Summary) {
        let mut found = Vec::new();
        let summary = search(
            dir,
            query,
            &BTreeMap::new(),
            &AtomicBool::new(false),
            &mut |files| found.extend(files),
        )
        .unwrap();
        (found, summary)
    }

    fn found_in(content: &str, query: &SearchQuery) -> Vec<String> {
        let dir = project(&[("main.tex", content)]);
        let (files, _) = run(&dir, query);
        files
            .into_iter()
            .flat_map(|f| f.matches)
            .map(|m| m.found)
            .collect()
    }

    fn paths(files: &[FileMatches]) -> Vec<&str> {
        files.iter().map(|f| f.rel_path.as_str()).collect()
    }

    /// Every match of the query replaced, the way the frontend asks for it.
    fn edits_of(files: Vec<FileMatches>, with: &str) -> Vec<FileEdits> {
        files
            .into_iter()
            .map(|f| FileEdits {
                rel_path: f.rel_path,
                hash: f.hash,
                edits: f
                    .matches
                    .into_iter()
                    .map(|m| Edit {
                        from: m.from,
                        to: m.to,
                        text: m.replacement.unwrap_or_else(|| with.to_string()),
                    })
                    .collect(),
            })
            .collect()
    }

    #[test]
    fn finds_text_in_every_source_with_its_place_and_surroundings() {
        let dir = project(&[
            ("main.tex", "\\title{Bees}\n  About bees and flowers.\n"),
            ("chapters/one.tex", "no insects"),
            ("refs.bib", "title = {Bees}"),
            ("main.aux", "bees"),
            ("node_modules/x/readme.md", "bees"),
            (".typeward/snapshots/a", "bees"),
            (".git/config", "bees"),
        ]);
        let (files, summary) = run(&dir, &plain("bees"));
        assert_eq!(paths(&files), ["main.tex", "refs.bib"]);
        assert_eq!(summary, Summary::default());
        assert_eq!(
            files[0].matches[1],
            Match {
                from: 21,
                to: 25,
                line: 2,
                before: "About ".into(),
                found: "bees".into(),
                after: " and flowers.".into(),
                replacement: None,
            }
        );
    }

    #[test]
    fn options_narrow_the_search() {
        let text = "Cell cells CELL_1 \\cell{a.b} a+b";
        let case = SearchQuery {
            match_case: true,
            ..plain("cell")
        };
        let word = SearchQuery {
            whole_word: true,
            ..plain("cell")
        };
        assert_eq!(found_in(text, &plain("cell")).len(), 4);
        assert_eq!(found_in(text, &case).len(), 2);
        assert_eq!(found_in(text, &word), ["Cell", "cell"]);
        assert_eq!(found_in(text, &plain("a.b")), ["a.b"]);
        assert_eq!(found_in(text, &expression("a.b")), ["a.b", "a+b"]);
        // Letters outside ASCII have two cases as well, and make words.
        assert_eq!(found_in("Žluťoučký kůň", &plain("žluť")), ["Žluť"]);
        assert_eq!(
            found_in(
                "kůň koně",
                &SearchQuery {
                    whole_word: true,
                    ..plain("k")
                }
            ),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_whole_word_can_be_a_command() {
        let word = |text: &str| SearchQuery {
            whole_word: true,
            ..plain(text)
        };
        let text = "a\\sec b\\section{x} \\sec{y}";
        assert_eq!(found_in(text, &word("\\sec")).len(), 2);
    }

    #[test]
    fn an_expression_can_use_line_anchors_and_span_lines() {
        assert_eq!(found_in("a\r\nab\r\nb", &expression("^a.*$")), ["a", "ab"]);
        assert_eq!(found_in("a\r\nab\r\nb", &expression("a\nab")), ["a\nab"]);
        assert!(found_in("abc", &expression("x*")).is_empty());
    }

    #[test]
    fn a_wrong_expression_is_explained_in_one_line() {
        let dir = project(&[("main.tex", "x")]);
        let fail = |query: &SearchQuery| {
            search(
                &dir,
                query,
                &BTreeMap::new(),
                &AtomicBool::new(false),
                &mut |_| {},
            )
            .unwrap_err()
        };
        assert_eq!(
            fail(&expression("(a")),
            "Not a valid regular expression: unclosed group"
        );
        assert_eq!(
            fail(&expression(r"(\w{500}){500}")),
            "This expression is too large"
        );
    }

    #[test]
    fn the_filter_takes_names_folders_and_patterns() {
        let allows = |filter: &str, rel: &str| FileFilter::new(filter).unwrap().allows(rel);
        assert!(allows("", "a/b.tex"));
        assert!(allows("*.tex, *.typ", "a/b.TEX"));
        assert!(!allows("*.tex", "a/b.texas"));
        assert!(allows("chapters", "chapters/one.tex"));
        assert!(allows("chapters/*.tex", "chapters/one.tex"));
        assert!(!allows("chapters/*.tex", "chapters/old/one.tex"));
        assert!(allows("chapters/**/*.tex", "chapters/old/one.tex"));
        assert!(allows("chapters/**/*.tex", "chapters/one.tex"));
        assert!(allows(".\\chapters\\*", "chapters/one.tex"));
        assert!(!allows("!*.bib", "refs.bib"));
        assert!(allows("!*.bib", "main.tex"));
        assert!(!allows("*.tex, !old", "old/main.tex"));
    }

    #[test]
    fn an_open_file_is_searched_as_it_is_on_screen() {
        let dir = project(&[("main.tex", "old text"), ("b.tex", "text")]);
        let open = BTreeMap::from([
            ("main.tex".to_string(), "new words".to_string()),
            ("gone.tex".to_string(), "words".to_string()),
            (".typeward/x.tex".to_string(), "words".to_string()),
        ]);
        let search_for = |what: &str| {
            let mut found = Vec::new();
            search(
                &dir,
                &plain(what),
                &open,
                &AtomicBool::new(false),
                &mut |files| found.extend(files),
            )
            .unwrap();
            found
        };
        assert_eq!(paths(&search_for("text")), ["b.tex"]);
        let words = search_for("words");
        assert_eq!(paths(&words), ["gone.tex", "main.tex"]);
        assert_eq!(words[1].hash, history::content_hash("new words"));
    }

    #[test]
    fn an_open_file_is_found_once_under_the_name_of_its_tab() {
        let dir = project(&[("Main.tex", "old words")]);
        // `\input{main}` opens the same file where letter case does not count.
        if !dir.join("main.tex").exists() {
            return;
        }
        let open = BTreeMap::from([("main.tex".to_string(), "new words".to_string())]);
        let mut found = Vec::new();
        search(
            &dir,
            &plain("words"),
            &open,
            &AtomicBool::new(false),
            &mut |files| found.extend(files),
        )
        .unwrap();
        assert_eq!(paths(&found), ["main.tex"]);
        assert_eq!(found[0].hash, history::content_hash("new words"));
    }

    #[test]
    fn the_first_file_is_reported_before_the_rest_is_read() {
        let dir = project(&[("a.tex", "x"), ("b.tex", "x")]);
        let stop = AtomicBool::new(false);
        let mut found = Vec::new();
        search(&dir, &plain("x"), &BTreeMap::new(), &stop, &mut |files| {
            found.extend(files);
            stop.store(true, Ordering::Relaxed);
        })
        .unwrap();
        assert_eq!(paths(&found), ["a.tex"]);
    }

    #[test]
    fn a_file_that_takes_too_long_is_named_and_the_others_are_searched() {
        let hostile = "\\cite{".repeat(200_000);
        let dir = project(&[("a.tex", hostile.as_str()), ("b.tex", "\\cite{one}")]);
        let query = SearchQuery {
            regex: true,
            ..plain(r"\\cite\{.*\}|")
        };
        let run = |stop: bool| {
            let started = Instant::now();
            let mut found = Vec::new();
            let stop = AtomicBool::new(stop);
            let summary = search(&dir, &query, &BTreeMap::new(), &stop, &mut |files| {
                found.extend(files)
            });
            assert!(started.elapsed() < Duration::from_secs(20));
            (found, summary.unwrap())
        };
        let (found, summary) = run(false);
        assert_eq!(paths(&found), ["b.tex"]);
        assert_eq!(summary.unread, ["a.tex"]);

        let pattern = pattern(&query).unwrap();
        let started = Instant::now();
        matches_in(&hostile, &pattern, None, 10, &AtomicBool::new(true));
        assert!(started.elapsed() < MAX_FILE_TIME);
        assert!(run(true).0.is_empty());
    }

    #[test]
    fn of_searches_that_start_together_one_goes_on() {
        for _ in 0..200 {
            let barrier = std::sync::Barrier::new(4);
            let stops: Vec<_> = std::thread::scope(|scope| {
                let starts: Vec<_> = (0..4)
                    .map(|i| {
                        let barrier = &barrier;
                        scope.spawn(move || {
                            barrier.wait();
                            start(&i.to_string())
                        })
                    })
                    .collect();
                starts.into_iter().map(|s| s.join().unwrap()).collect()
            });
            let going = stops.iter().filter(|s| !s.load(Ordering::Relaxed));
            assert_eq!(going.count(), 1);
        }
    }

    #[test]
    fn stops_at_the_limit_and_says_so() {
        let exactly = "x".repeat(MAX_MATCHES);
        let dir = project(&[("a.tex", &exactly), ("b.tex", "y")]);
        let (files, summary) = run(&dir, &plain("x"));
        assert_eq!(files[0].matches.len(), MAX_MATCHES);
        assert!(!summary.more_matches);

        put(&dir, "b.tex", "x");
        let (files, summary) = run(&dir, &plain("x"));
        assert_eq!(paths(&files), ["a.tex"]);
        assert!(summary.more_matches);
    }

    #[test]
    fn names_the_text_files_it_could_not_search() {
        let dir = project(&[("main.tex", "x")]);
        put(&dir, "old.tex", b"x caf\xe9");
        put(&dir, "data.bin", b"x\x00\x01\xff");
        put(&dir, "plot.pdf", b"x\xe9");
        put(&dir, "big.csv", vec![b'x'; MAX_FILE_BYTES as usize + 1]);
        let (files, summary) = run(&dir, &plain("x"));
        assert_eq!(paths(&files), ["main.tex"]);
        assert_eq!(summary.unread, ["big.csv", "old.tex"]);
    }

    #[test]
    fn a_match_far_into_a_line_is_shown_with_what_is_around_it() {
        let long = "word ".repeat(100);
        let dir = project(&[("main.tex", &format!("{long}here {long}"))]);
        let (files, _) = run(&dir, &plain("here"));
        let m = &files[0].matches[0];
        assert!(m.before.starts_with('…') && m.before.ends_with("word "));
        assert!(m.before.chars().count() <= CHARS_BEFORE + 1);
        assert_eq!(m.after.chars().count(), CHARS_AFTER + 1);
    }

    #[test]
    fn groups_are_put_in_and_other_dollar_signs_stay() {
        let with = |replacement: &str| {
            let query = SearchQuery {
                replacement: Some(replacement.into()),
                ..expression(r"(\w+)=(?<value>\w+)(!)?")
            };
            let dir = project(&[("main.tex", "a=b")]);
            let (files, _) = run(&dir, &query);
            files[0].matches[0].replacement.clone().unwrap()
        };
        assert_eq!(with("$2=$1"), "b=a");
        assert_eq!(with("${value}s, $1st"), "bs, ast");
        assert_eq!(with("[$3]"), "[]");
        // Mathematics, and groups that do not exist.
        assert_eq!(with("$x$ $9 ${no} $"), "$x$ $9 ${no} $");
        assert_eq!(with("$$1 costs $1"), "$1 costs a");
        assert_eq!(with("$$x$$"), "$$x$$");
    }

    #[test]
    fn replaces_exactly_what_was_found_and_keeps_the_line_endings() {
        let dir = project(&[
            ("a.tex", "one 𝔸 two\r\ntwo\r\n"),
            ("b.tex", "two\nthree"),
            ("c.tex", "three"),
        ]);
        let query = SearchQuery {
            replacement: Some("$1".into()),
            ..expression("(two\nt|two)")
        };
        let (files, _) = run(&dir, &query);
        assert_eq!(paths(&files), ["a.tex", "b.tex"]);
        let mut kept = Vec::new();
        let result = replace(&dir, &edits_of(files, ""), |before| {
            kept.extend_from_slice(before);
            // Nothing is written until this returns.
            assert_eq!(text(&dir, "b.tex"), "two\nthree");
            Ok(())
        })
        .unwrap();
        assert_eq!(text(&dir, "a.tex"), "one 𝔸 two\r\ntwo\r\n");
        assert_eq!(result.changed.len(), 2);
        assert_eq!(kept[1], ("b.tex".to_string(), "two\nthree".to_string()));

        let (files, _) = run(&dir, &plain("two"));
        let result = replace(&dir, &edits_of(files, "2\n2"), |_| Ok(())).unwrap();
        assert_eq!(text(&dir, "a.tex"), "one 𝔸 2\r\n2\r\n2\r\n2\r\n");
        assert_eq!(text(&dir, "b.tex"), "2\n2\nthree");
        assert_eq!(result.changed[1].hash, history::content_hash("2\n2\nthree"));
    }

    #[test]
    fn a_file_that_changed_since_the_search_is_left_alone() {
        let dir = project(&[("a.tex", "two"), ("b.tex", "two"), ("c.tex", "two")]);
        let (files, _) = run(&dir, &plain("two"));
        put(&dir, "a.tex", "one two");
        let result = replace(&dir, &edits_of(files, "2"), |_| {
            put(&dir, "b.tex", "two!");
            Ok(())
        })
        .unwrap();
        assert_eq!(text(&dir, "a.tex"), "one two");
        assert_eq!(text(&dir, "b.tex"), "two!");
        assert_eq!(text(&dir, "c.tex"), "2");
        assert_eq!(result.changed.len(), 1);
        assert_eq!(
            result
                .failed
                .iter()
                .map(|f| f.reason.as_str())
                .collect::<Vec<_>>(),
            [CHANGED_SINCE, CHANGED_SINCE]
        );
    }

    #[test]
    fn nothing_is_changed_when_the_present_state_cannot_be_kept() {
        let dir = project(&[("a.tex", "two")]);
        let (files, _) = run(&dir, &plain("two"));
        let e = replace(&dir, &edits_of(files, "2"), |_| Err("disk full".into())).unwrap_err();
        assert!(e.starts_with("No file was changed") && e.ends_with("disk full"));
        assert_eq!(text(&dir, "a.tex"), "two");
    }

    #[test]
    fn a_replacement_cannot_leave_the_project_or_reach_internal_files() {
        let dir = project(&[(".git/config", "two"), (".typeward/project.json", "two")]);
        let outside = temp_dir();
        put(&outside, "x.tex", "two");
        let edit = |rel: &str| FileEdits {
            rel_path: rel.into(),
            hash: history::content_hash("two"),
            edits: vec![Edit {
                from: 0,
                to: 3,
                text: "2".into(),
            }],
        };
        let outside_rel = format!(
            "../{}/x.tex",
            outside.file_name().unwrap().to_str().unwrap()
        );
        let files = [
            edit(".git/config"),
            edit(".typeward/project.json"),
            edit(&outside_rel),
        ];
        let result = replace(&dir, &files, |_| Ok(())).unwrap();
        assert!(result.changed.is_empty());
        assert_eq!(result.failed.len(), 3);
        assert_eq!(text(&outside, "x.tex"), "two");
    }

    #[test]
    fn edits_that_do_not_fit_the_text_are_refused() {
        let edit = |from, to| Edit {
            from,
            to,
            text: "x".into(),
        };
        assert_eq!(apply("a\r\nb", &[edit(2, 3)]).as_deref(), Some("a\r\nx"));
        assert_eq!(apply("abc", &[edit(2, 9)]), None);
        assert_eq!(apply("abc", &[edit(1, 2), edit(0, 1)]), None);
        assert_eq!(apply("abc", &[edit(1, 1)]), None);
        // Half of a character that takes two units.
        assert_eq!(apply("𝔸", &[edit(0, 1)]), None);
    }
}
