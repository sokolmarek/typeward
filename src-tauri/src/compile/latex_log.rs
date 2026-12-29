//! Reads the log a TeX engine writes: errors, warnings and box notices, each
//! attributed to the source file and line it came from.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};

use super::Diagnostic;

/// Hard ceiling on diagnostics per build: an 800-page book can emit thousands
/// of box notices, which must not flood the IPC payload or the Issues pane. The
/// rest is counted in one closing notice. Errors have a budget of their own, so
/// notices never push out the reason a build failed.
const MAX_DIAGNOSTICS: usize = 400;

/// How deep the open files and message parentheses may nest before the rest is
/// only counted. A document can print any number of `(`.
const MAX_STACK: usize = 512;

/// How far below an error its `l.<n>` line may be. Macros put their own lines
/// in between.
const MAX_ERROR_LINES: usize = 40;

/// Names looked up on disk for one build. On a network share each takes a
/// moment, and a document can print any number of them.
pub(super) const MAX_LOOKUPS: usize = 2_000;

const MAX_NAME: usize = 1024;
const MAX_MESSAGE_CHARS: usize = 1000;
const MAX_CONTEXT_CHARS: usize = 200;

/// Diagnostics gathered from one build, without repeats and within the limits.
#[derive(Default)]
pub(super) struct Findings {
    list: Vec<Diagnostic>,
    seen: HashSet<u64>,
    errors: usize,
    others: usize,
    omitted: usize,
    lost: Option<LostCharacters>,
}

impl Findings {
    pub(super) fn add(&mut self, d: Diagnostic) {
        if self.is_full(&d.severity) {
            self.omitted += 1;
            return;
        }
        let mut key = DefaultHasher::new();
        (&d.severity, &d.file, d.line, &d.message).hash(&mut key);
        if self.seen.insert(key.finish()) {
            if d.severity == "error" {
                self.errors += 1;
            } else {
                self.others += 1;
            }
            self.list.push(d);
        }
    }

    fn is_full(&self, severity: &str) -> bool {
        let count = if severity == "error" {
            self.errors
        } else {
            self.others
        };
        count >= MAX_DIAGNOSTICS
    }

    pub(super) fn errors(&self) -> impl Iterator<Item = &Diagnostic> {
        self.list.iter().filter(|d| d.severity == "error")
    }

    pub(super) fn into_list(mut self, entry: &str) -> Vec<Diagnostic> {
        self.list
            .extend(self.lost.map(LostCharacters::into_warning));
        if self.omitted > 0 {
            self.list.push(Diagnostic::for_entry(
                "info",
                format!(
                    "This list is cut here (left out: {}). The full log has the rest.",
                    self.omitted
                ),
                entry,
            ));
        }
        self.list
    }
}

/// Characters the document has and its fonts do not. TeX leaves them out of the
/// PDF and tells only the log, once for every place. A text in another alphabet
/// has thousands, so they share one warning, which no limit keeps back.
struct LostCharacters {
    shown: Vec<String>,
    more: bool,
    place: Place,
    remedy: Remedy,
}

/// What helps when a font lacks a character.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Remedy {
    /// It is a font of TeX's own kind, which has at most 256 characters.
    NoFontenc,
    OtherFont,
    Unknown,
}

impl LostCharacters {
    const SHOWN: usize = 10;

    fn add(&mut self, character: &str) {
        if self.more || self.shown.iter().any(|c| c == character) {
            return;
        }
        if self.shown.len() < Self::SHOWN {
            self.shown.push(character.to_string());
        } else {
            self.more = true;
        }
    }

    fn into_warning(self) -> Diagnostic {
        let mut shown = self.shown.join(" ");
        if self.more {
            shown.push_str(" \u{2026}");
        }
        let (file, scope) = self.place;
        Diagnostic {
            severity: "warning".into(),
            // Whole sentences, because src/i18n/backend.ts translates them.
            message: match self.remedy {
                Remedy::NoFontenc => format!(
                    "The font does not have these characters, so they are missing from the PDF: {shown}. If the document loads the package fontenc, take that line out: this engine reads the letters of all languages without it."
                ),
                Remedy::OtherFont => format!(
                    "The font does not have these characters, so they are missing from the PDF: {shown}. Choose a font that has them, for example with \\setmainfont from the package fontspec."
                ),
                Remedy::Unknown => format!(
                    "The font does not have these characters, so they are missing from the PDF: {shown}"
                ),
            },
            file,
            // TeX does not say where.
            line: 1,
            source: "compile".into(),
            scope,
            context: None,
            columns: Default::default(),
        }
    }
}

/// The character and the remedy for `There is no ř ("159) in font ec-lmr10!`.
/// LuaTeX writes the code as `(U+0159)`, and pdfTeX leaves it out.
fn lost_character(report: &str) -> Option<(&str, Remedy)> {
    let report = report.strip_prefix("There is no ")?;
    // Of the whole line only this much can be the character and its code.
    let start = &report[..report.floor_char_boundary(64)];
    let (character, _) = start.split_once(" in font ")?;
    let font = &report[character.len() + " in font ".len()..];
    // The font without any characters, in which TikZ and others hide text.
    if font.starts_with("nullfont") {
        return None;
    }
    let (character, remedy) = match character.rsplit_once(" (") {
        None => (character, Remedy::Unknown),
        // Others are reported as `"[a.otf]/OT:..."` or `name:Arial:mode=node;...`.
        Some((character, _)) if font.contains(['"', '[', ':', '/']) => {
            (character, Remedy::OtherFont)
        }
        Some((character, _)) => (character, Remedy::NoFontenc),
    };
    // Joiners and variation selectors print nothing anyway.
    let prints = |c: char| !matches!(c, '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}');
    character.chars().any(prints).then_some((character, remedy))
}

/// Reads one engine log. File names in it are relative to the project root;
/// with a `root` they are checked against the files there.
pub fn parse_latex_log(log: impl AsRef<[u8]>, entry: &str, root: Option<&Path>) -> Vec<Diagnostic> {
    let mut found = Findings::default();
    read_log(log.as_ref(), &Sources::new(entry, root, ""), &mut found);
    found.into_list(entry)
}

/// A file and its [`Diagnostic::scope`].
type Place = (String, String);

/// Where the names in a log lead.
pub(super) struct Sources<'a> {
    entry: &'a str,
    /// Canonical. None when there is no opened project to check names against.
    root: Option<PathBuf>,
    /// The project folder that relative names start from. TeX distributions run
    /// in the project root, Tectonic works from the folder of the main file.
    base: &'a str,
    /// The names looked up so far.
    known: RefCell<HashMap<String, Option<String>>>,
}

impl<'a> Sources<'a> {
    pub(super) fn new(entry: &'a str, root: Option<&'a Path>, base: &'a str) -> Self {
        let root = root.map(|r| r.canonicalize().unwrap_or_else(|_| r.to_path_buf()));
        Self {
            entry,
            root,
            base,
            known: RefCell::default(),
        }
    }

    fn fallback(&self) -> Place {
        (self.entry.to_string(), "root-fallback".into())
    }

    /// The project file a relative name stands for. TeX leaves out the `.tex`
    /// that the document left out.
    pub(super) fn project_file(&self, name: &str) -> Option<String> {
        self.look_up(name, |root| {
            let path = Path::new(self.base).join(name);
            let path = path.to_string_lossy();
            super::project_file(root, &path)
                .or_else(|| super::project_file(root, &format!("{path}.tex")))
        })
    }

    fn look_up(&self, name: &str, find: impl Fn(&Path) -> Option<String>) -> Option<String> {
        let root = self.root.as_ref()?;
        let mut known = self.known.borrow_mut();
        if let Some(found) = known.get(name) {
            return found.clone();
        }
        if known.len() >= MAX_LOOKUPS {
            return None;
        }
        let found = find(root);
        known.insert(name.to_string(), found.clone());
        found
    }

    /// The `(file, scope)` pair for an open file (see [`Diagnostic::scope`]).
    /// Files outside the project keep only their base name: a path into the TeX
    /// distribution is no jump target.
    fn locate(&self, open: &OpenFile) -> Option<Place> {
        let external = |name: &str| {
            let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
            (base.to_string(), "external".to_string())
        };
        let project = |name: String| (name, "project".to_string());

        let name = open.spaced.as_deref().unwrap_or(&open.name);
        if name.starts_with('/') || name.as_bytes().get(1) == Some(&b':') {
            let inside = self.look_up(name, |root| super::project_file(root, name));
            return Some(inside.map_or_else(|| external(name), project));
        }
        if self.root.is_none() {
            // Nothing to check against (the wasm engine on an unregistered
            // root), so TeX's own relative name is trusted.
            let named = is_file_name(&open.name) || open.name.contains(['/', '\\']);
            return named.then(|| {
                let name = name.replace('\\', "/");
                project(name.strip_prefix("./").unwrap_or(&name).to_string())
            });
        }
        let names = [open.spaced.as_deref(), Some(&open.name)];
        if let Some(rel) = names
            .into_iter()
            .flatten()
            .find_map(|n| self.project_file(n))
        {
            return Some(project(rel));
        }
        if !is_file_name(&open.name) && !open.name.contains(['/', '\\']) {
            // A word in a message.
            return None;
        }
        // Tectonic prints the files of its bundle without a folder.
        let ext = open.name.rsplit('.').next().unwrap_or_default();
        const DISTRIBUTION: &[&str] = &["sty", "cls", "clo", "def", "cfg", "fd", "ldf", "lua"];
        if DISTRIBUTION.contains(&ext) || open.name.ends_with(".code.tex") {
            return Some(external(&open.name));
        }
        Some(self.fallback())
    }
}

/// What followed a `(`, which opens a file or only groups text. TeX prints
/// names with spaces without quotes (LuaTeX adds them), so the name may be only
/// the first word or go on up to `spaced`.
struct OpenFile {
    name: String,
    spaced: Option<String>,
}

/// Something a `(` opened.
struct Level {
    file: Option<OpenFile>,
    /// Where a report at this level belongs, once one was made there or deeper:
    /// this file, or the nearest one around it.
    place: Option<Place>,
}

/// TeX's `(file` push and `)` pop stream. Every `(` pushes, so message-level
/// pairs like `(Font)` balance out.
struct FileStack<'a> {
    sources: &'a Sources<'a>,
    open: Vec<Level>,
    /// Openings beyond [`MAX_STACK`], counted so that closings stay in step.
    overflow: usize,
}

impl<'a> FileStack<'a> {
    fn new(sources: &'a Sources<'a>) -> Self {
        Self {
            sources,
            open: Vec::new(),
            overflow: 0,
        }
    }

    fn clear(&mut self) {
        self.open.clear();
        self.overflow = 0;
    }

    /// The innermost open file, or the main file when none is known. Not
    /// looked up for a report that will only be counted.
    fn current(&mut self, found: &Findings, severity: &str) -> Place {
        if found.is_full(severity) {
            return self.sources.fallback();
        }
        // Only levels opened since the last report are new. A log can hold a
        // hundred thousand reports, each below hundreds of open parentheses.
        let known = self.open.iter().rposition(|level| level.place.is_some());
        let mut place = known
            .and_then(|at| self.open[at].place.clone())
            .unwrap_or_else(|| self.sources.fallback());
        for level in &mut self.open[known.map_or(0, |at| at + 1)..] {
            if let Some(own) = level.file.as_ref().and_then(|f| self.sources.locate(f)) {
                place = own;
            }
            level.place = Some(place.clone());
        }
        place
    }

    /// The same for a report that names no line. In the main file it is about
    /// the document as a whole.
    fn current_without_line(&mut self, found: &Findings, severity: &str) -> Place {
        let place = self.current(found, severity);
        let whole_document = self.sources.fallback();
        if place.0 == whole_document.0 {
            whole_document
        } else {
            place
        }
    }

    /// Feeds one line through the stack. File names that contain parentheses
    /// defeat any log reader, this one included.
    fn scan(&mut self, line: &str) {
        let mut rest = line;
        while let Some(at) = rest.find(['(', ')']) {
            let closing = rest.as_bytes()[at] == b')';
            rest = &rest[at + 1..];
            if closing {
                if self.overflow > 0 {
                    self.overflow -= 1;
                } else {
                    self.open.pop();
                }
                continue;
            }
            let (file, after) = open_file(rest);
            rest = after;
            if self.open.len() < MAX_STACK {
                self.open.push(Level { file, place: None });
            } else {
                self.overflow += 1;
            }
        }
    }
}

/// Reads the name after a `(`. Returns it with the text that follows.
fn open_file(text: &str) -> (Option<OpenFile>, &str) {
    if let Some(quoted) = text.strip_prefix('"') {
        let (name, after) = quoted.split_once('"').unwrap_or((quoted, ""));
        let file = (1..=MAX_NAME).contains(&name.len()).then(|| OpenFile {
            name: name.to_string(),
            spaced: None,
        });
        return (file, after);
    }
    let end = text.find(['(', ')', '"']).unwrap_or(text.len());
    let (segment, after) = text.split_at(end);
    let first = segment.split([' ', '\t']).next().unwrap_or_default();
    if first.is_empty() || first.len() > MAX_NAME {
        return (None, after);
    }
    let spaced = segment
        .match_indices(' ')
        .map(|(at, _)| at)
        .chain([segment.len()])
        .take(12)
        .map(|at| &segment[..at])
        .find(|name| is_file_name(name))
        .filter(|name| name.len() > first.len() && name.len() <= MAX_NAME);
    let file = OpenFile {
        name: first.to_string(),
        spaced: spaced.map(String::from),
    };
    (Some(file), after)
}

/// Whether text ends in something that looks like a file extension, one that
/// starts with a letter, so that `1.2pt` and bare words like `Font` stay out.
fn is_file_name(text: &str) -> bool {
    text.rsplit_once('.').is_some_and(|(stem, ext)| {
        !stem.is_empty()
            && (2..=12).contains(&ext.len())
            && ext.starts_with(|c: char| c.is_ascii_alphabetic())
            && ext.chars().all(|c| c.is_ascii_alphanumeric())
    })
}

pub(super) fn read_log(log: &[u8], sources: &Sources, found: &mut Findings) {
    let lines = join_wrapped_lines(log);
    let mut stack = FileStack::new(sources);
    // An error waits here for the "Emergency stop" that may belong to it, with
    // whether its line is known.
    let mut pending: Option<(Diagnostic, bool)> = None;
    let mut runaway: Option<String> = None;

    let mut i = 0;
    while i < lines.len() {
        let line = &lines[i];
        let trimmed = line.trim_start();
        // Where reading goes on. The lines a report quotes from the document
        // are left out: their parentheses open and close nothing.
        let mut next = i + 1;
        let mut quotes_source = false;

        if let Some(message) = error_message(trimmed) {
            quotes_source = true;
            let (message, after) = with_continuation(message, &lines, i + 1);
            let block = read_error_block(&lines, after);
            next = block.end;
            if message.starts_with("==> Fatal error occurred") {
                // Restates the error above it.
            } else if message == "Emergency stop."
                && let Some((error, placed)) = pending.as_mut().filter(|(_, placed)| !placed)
            {
                // TeX gives up on the error above, and only now says where.
                *placed = block.line.is_some();
                error.line = block.line.unwrap_or(error.line);
                error.context = error.context.take().or(block.context);
            } else {
                found.extend(pending.take().map(|p| finished(p, sources)));
                let (file, scope) = stack.current(found, "error");
                let innermost = message == "Undefined control sequence.";
                let swallowed = runaway.take();
                let error = Diagnostic {
                    severity: "error".into(),
                    message: match block.reason {
                        Some(reason) => format!("{message} {reason}"),
                        None => message,
                    },
                    file,
                    // A source line, never a line of the log: the Issues tab
                    // jumps to it. Line 1 when TeX names none.
                    line: block.line.unwrap_or(1),
                    source: "compile".into(),
                    scope,
                    context: if innermost {
                        block.innermost.or(block.context)
                    } else {
                        swallowed.or(block.context)
                    },
                    columns: Default::default(),
                };
                pending = Some((error, block.line.is_some()));
            }
        } else if trimmed.contains("Warning:") {
            found.extend(pending.take().map(|p| finished(p, sources)));
            quotes_source = ["LaTeX ", "Package ", "Class ", "Module "]
                .iter()
                .any(|p| trimmed.starts_with(p));
            let (message, after) = with_continuation(trimmed, &lines, i + 1);
            next = after;
            let line = digits_after(&message, "on input line ");
            let (file, scope) = match line {
                Some(_) => stack.current(found, "warning"),
                None => stack.current_without_line(found, "warning"),
            };
            found.add(Diagnostic {
                severity: "warning".into(),
                line: line.unwrap_or(1),
                message,
                file,
                source: "compile".into(),
                scope,
                context: None,
                columns: Default::default(),
            });
        } else if (trimmed.starts_with("Overfull") || trimmed.starts_with("Underfull"))
            && trimmed.contains("box")
        {
            found.extend(pending.take().map(|p| finished(p, sources)));
            let (file, scope) = stack.current(found, "info");
            let line = digits_after(trimmed, "at lines ").or(digits_after(trimmed, "at line "));
            found.add(Diagnostic {
                severity: "info".into(),
                message: capped(trimmed, MAX_MESSAGE_CHARS),
                file,
                line: line.unwrap_or(1),
                source: "compile".into(),
                scope,
                context: None,
                columns: Default::default(),
            });
            next = after_box_excerpt(&lines, i);
        } else if trimmed.starts_with("Runaway ") && trimmed.trim_end().ends_with('?') {
            // The text an unclosed brace swallowed, for the error below. TeX
            // notices at the end of the paragraph or the file.
            runaway = lines.get(i + 1).map(|l| capped(l, MAX_CONTEXT_CHARS));
            next = i + 2;
        } else if let Some(report) = trimmed.strip_prefix("Missing character: ") {
            quotes_source = true;
            if let Some((character, remedy)) = lost_character(report) {
                if found.lost.is_none() {
                    found.lost = Some(LostCharacters {
                        shown: Vec::new(),
                        more: false,
                        place: stack.current_without_line(found, "warning"),
                        remedy,
                    });
                }
                if let Some(lost) = &mut found.lost {
                    lost.add(character);
                }
            }
        } else if trimmed.starts_with("[output truncated: ") {
            // The files that closed in the gap are unknown.
            stack.clear();
        }
        if !quotes_source {
            stack.scan(line);
        }
        i = next;
    }
    found.extend(pending.map(|p| finished(p, sources)));
}

/// An error without a line in the main file has no place to go to.
fn finished((mut error, placed): (Diagnostic, bool), sources: &Sources) -> Diagnostic {
    let whole_document = sources.fallback();
    if !placed && error.file == whole_document.0 {
        (error.file, error.scope) = whole_document;
    }
    error
}

impl Extend<Diagnostic> for Findings {
    fn extend<T: IntoIterator<Item = Diagnostic>>(&mut self, items: T) {
        items.into_iter().for_each(|d| self.add(d));
    }
}

/// The text of an error report. pdfTeX and LuaTeX leave out the space for their
/// own errors (`!pdfTeX error: ...`). Tectonic prints the mark twice and adds a
/// full stop for some.
fn error_message(line: &str) -> Option<&str> {
    let rest = line.strip_prefix('!')?;
    let own = rest.starts_with(|c: char| c.is_ascii_alphabetic())
        && rest.find(" error").is_some_and(|at| at < 40);
    if !own && !rest.starts_with(' ') {
        return None;
    }
    let message = rest.trim_start_matches(['!', ' ']).trim_end();
    if message.is_empty() {
        return None;
    }
    let doubled = message.ends_with("..") && !message.ends_with("...");
    Some(if doubled {
        &message[..message.len() - 1]
    } else {
        message
    })
}

/// Adds the lines a package puts under its message, `(package)   more text`.
/// Returns the index of the line after them.
fn with_continuation(message: &str, lines: &[String], from: usize) -> (String, usize) {
    let mut text = message.trim().to_string();
    let mut next = from;
    while let Some(more) = lines.get(next).and_then(|l| continuation(l)) {
        if text.len() < MAX_MESSAGE_CHARS {
            text.push(' ');
            text.push_str(more);
        }
        next += 1;
    }
    (capped(&text, MAX_MESSAGE_CHARS), next)
}

fn continuation(line: &str) -> Option<&str> {
    let (package, text) = line.strip_prefix('(')?.split_once(')')?;
    let is_package = !package.is_empty()
        && package
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    (is_package && text.starts_with("  ")).then(|| text.trim())
}

#[derive(Default)]
struct ErrorBlock {
    line: Option<u32>,
    /// The source line up to the place of the error.
    context: Option<String>,
    /// What TeX was reading at that moment, which is inside a macro when the
    /// error is in one the source line uses.
    innermost: Option<String>,
    /// TeX's own explanation of a stop, `(job aborted, no legal \end found)`.
    reason: Option<String>,
    end: usize,
}

fn read_error_block(lines: &[String], start: usize) -> ErrorBlock {
    let mut block = ErrorBlock {
        end: start,
        ..Default::default()
    };
    let mut innermost = None;
    for (i, line) in lines.iter().enumerate().skip(start).take(MAX_ERROR_LINES) {
        if error_message(line).is_some() {
            break;
        }
        if let Some(reason) = line.strip_prefix("*** (") {
            block.reason = Some(format!("({}", capped(reason.trim_end(), MAX_CONTEXT_CHARS)));
            block.end = i + 1;
            break;
        }
        if let Some((number, source)) = source_position(line) {
            block.line = Some(number);
            block.context = Some(capped(source, MAX_CONTEXT_CHARS));
            block.innermost = innermost.or_else(|| block.context.clone());
            // TeX prints the rest of the source line below, set in as far as
            // the part before the error is wide.
            let rest = lines
                .get(i + 1)
                .is_some_and(|l| l.trim().is_empty() || l.starts_with("    "));
            block.end = i + 1 + usize::from(rest);
            break;
        }
        if innermost.is_none() && !line.trim().is_empty() {
            innermost = Some(capped(line.trim_end(), MAX_CONTEXT_CHARS));
        }
    }
    block
}

/// `l.12 some \source` as its number and text.
fn source_position(line: &str) -> Option<(u32, &str)> {
    let rest = line.strip_prefix("l.")?;
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    let number = rest[..end].parse().ok()?;
    let source = &rest[end..];
    (source.is_empty() || source.starts_with(' ')).then(|| (number, source.trim()))
}

/// Below a box report TeX quotes the text of the box, up to a line that ends in
/// ` []`. A report that carries the mark itself has no such text.
fn after_box_excerpt(lines: &[String], report: usize) -> usize {
    if lines[report].trim_end().ends_with("[]") {
        return report + 1;
    }
    lines
        .iter()
        .enumerate()
        .skip(report + 1)
        .take(10)
        .take_while(|(_, l)| !l.trim().is_empty())
        .find(|(_, l)| l.trim_end().ends_with(" []"))
        .map_or(report + 1, |(i, _)| i + 1)
}

/// Joins the lines TeX broke at `max_print_line`, which splits paths, numbers
/// and even characters. Nearly every distribution keeps the default of 79; a
/// log without longer lines is taken as wrapped there. Any other width has to
/// show up several times, so that one long line cannot join its neighbors.
fn join_wrapped_lines(log: &[u8]) -> Vec<String> {
    const DEFAULT: usize = 79;
    let raw: Vec<&[u8]> = log
        .split(|b| *b == b'\n')
        .map(|l| l.strip_suffix(b"\r").unwrap_or(l))
        .collect();
    let chars = |l: &[u8]| l.iter().filter(|b| **b & 0xC0 != 0x80).count();
    // The banner, the command echo and one of the closing statistics ignore the
    // width.
    let free = |l: &[u8]| {
        [&b"This is "[..], b"$ ", b"Running '"]
            .iter()
            .any(|p| l.starts_with(p))
    };

    // XeTeX counts characters, the other engines bytes.
    let longest = |width: &dyn Fn(&[u8]) -> usize| {
        raw.iter()
            .filter(|l| !free(l))
            .map(|l| width(l))
            .max()
            .unwrap_or(0)
    };
    let by_bytes = longest(&|l| l.len());
    let width: &dyn Fn(&[u8]) -> usize = if by_bytes > DEFAULT + 1 && longest(&chars) <= DEFAULT + 1
    {
        &chars
    } else {
        &|l| l.len()
    };
    let wrap = if longest(width) <= DEFAULT + 1 {
        Some(DEFAULT)
    } else {
        let mut counts: HashMap<usize, usize> = HashMap::new();
        for l in raw.iter().filter(|l| !free(l)) {
            let w = width(l);
            if (DEFAULT..=2048).contains(&w) {
                *counts.entry(w).or_default() += 1;
            }
        }
        counts
            .into_iter()
            .filter(|&(_, c)| c >= 5)
            .max_by_key(|&(w, c)| (c, w))
            .map(|(w, _)| w)
    };

    let mut out = Vec::with_capacity(raw.len());
    let mut cur: Vec<u8> = Vec::new();
    for (i, l) in raw.iter().enumerate() {
        cur.extend_from_slice(l);
        let wrapped = Some(width(l)) == wrap
            && !free(l)
            && !(cur.starts_with(b"Missing character: ") && l.ends_with(b"!"))
            && raw.get(i + 1).is_some_and(|next| !starts_report(next));
        if !wrapped {
            out.push(String::from_utf8_lossy(&cur).into_owned());
            cur.clear();
        }
    }
    out
}

/// Whether a line begins something of its own, so the line above it is full by
/// chance.
fn starts_report(line: &[u8]) -> bool {
    [
        &b"! "[..],
        b"LaTeX Warning:",
        b"LaTeX Font ",
        b"Package ",
        b"Package: ",
        b"Class ",
        b"File: ",
        b"Overfull \\",
        b"Underfull \\",
        b"Missing character: ",
    ]
    .iter()
    .any(|p| line.starts_with(p))
        || std::str::from_utf8(line).is_ok_and(|l| source_position(l).is_some())
}

fn capped(text: &str, max: usize) -> String {
    let text = text.trim();
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}\u{2026}", &text[..at]),
        None => text.to_string(),
    }
}

/// First run of ASCII digits directly after `marker` in `s`, if any.
fn digits_after(s: &str, marker: &str) -> Option<u32> {
    let rest = &s[s.find(marker)? + marker.len()..];
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    rest[..end].parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::test_dir;

    #[test]
    fn a_report_repeated_all_through_a_log_stays_cheap() {
        let root = crate::test_files::root();
        for report in [
            "LaTeX Warning: Citation `a' undefined on input line 3.\n",
            "Warning:()\n",
        ] {
            let mut log = String::from("(main.tex\n");
            log.push_str(&"(a word\n".repeat(500));
            log.push_str(&report.repeat(200_000));
            let started = std::time::Instant::now();
            assert_eq!(parse_latex_log(&log, "main.tex", Some(&root)).len(), 1);
            let took = started.elapsed();
            assert!(took.as_secs() < 10, "took {took:?}");
        }
    }

    #[test]
    fn parse_latex_log_flags_errors_and_warnings() {
        let log =
            "ok line\n! Undefined control sequence.\nPackage hyperref Warning: token\nplain\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].severity, "error");
        assert_eq!(diags[0].message, "Undefined control sequence.");
        assert_eq!(diags[0].file, "main.tex");
        assert_eq!(diags[0].scope, "root-fallback");
        assert_eq!(diags[1].severity, "warning");
        assert_eq!(diags[0].source, "compile");
    }

    #[test]
    fn parse_latex_log_flags_overfull_boxes_as_info() {
        let log = "Overfull \\hbox (12.3pt too wide) in paragraph at lines 5--6\n\
                   Underfull \\vbox (badness 10000) has occurred\nplain line\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.iter().filter(|d| d.severity == "info").count(), 2);
    }

    #[test]
    fn parse_latex_log_attributes_to_the_open_file() {
        // Shapes lifted from a real MiKTeX log: root opens as `(main.tex`
        // (no ./), chapters as ` (chapters/chNNN.tex`, package banners carry
        // self-balancing parens like (DPC,SPQR).
        let log = "(main.tex\n\
                   (C:\\MiKTeX\\tex/latex/graphics\\graphicx.sty\n\
                   Package: graphicx 2024/12/31 v1.2e Enhanced (DPC,SPQR)\n\
                   )\n\
                   Chapter 1.\n (chapters/ch001.tex\n\
                   Overfull \\hbox (3.2pt too wide) in paragraph at lines 40--41\n\
                   ) (chapters/ch002.tex\n\
                   LaTeX Warning: Reference `sec:x' on page 9 undefined on input line 12.\n\
                   ! Undefined control sequence.\n\
                   l.77 \\badmacro\n\
                   ))\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 3);
        assert_eq!(diags[0].file, "chapters/ch001.tex");
        assert_eq!(diags[0].scope, "project");
        assert_eq!(diags[0].line, 40);
        assert_eq!(diags[1].file, "chapters/ch002.tex");
        assert_eq!(diags[1].line, 12);
        assert_eq!(diags[2].file, "chapters/ch002.tex");
        assert_eq!(diags[2].line, 77);
    }

    #[test]
    fn parse_latex_log_marks_distro_files_external_by_basename() {
        // Absolute distro paths (MiKTeX's mixed separators) must never leak
        // into the UI as jump targets — basename + external scope only.
        let log = "(main.tex\n\
                   (C:\\MiKTeX\\tex/latex/hyperref\\hyperref.sty\n\
                   Package hyperref Warning: Draft mode on. on input line 33.\n\
                   ))\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].file, "hyperref.sty");
        assert_eq!(diags[0].scope, "external");
        assert_eq!(diags[0].line, 33);
    }

    #[test]
    fn parse_latex_log_joins_wrapped_lines_before_parsing() {
        // TeX hard-wraps at max_print_line (79 here); the wrap splits paths
        // mid-token. Pad with enough wrapped filler that the modal width
        // detection (>= 5 occurrences) engages, then check the split path is
        // reassembled before the stack sees it.
        let mut log = String::from("(main.tex\n");
        for _ in 0..6 {
            log.push_str(&"x".repeat(79));
            log.push('\n');
            log.push_str("filler\n");
        }
        let full_open = format!("(chapters/{}.tex", "c".repeat(90));
        log.push_str(&full_open[..79]);
        log.push('\n');
        log.push_str(&full_open[79..]);
        log.push('\n');
        log.push_str("LaTeX Warning: Citation `k' on page 2 undefined on input line 55.\n");
        let diags = parse_latex_log(&log, "main.tex", None);
        let w = diags
            .iter()
            .find(|d| d.message.contains("Citation"))
            .expect("warning parsed");
        assert_eq!(w.file, full_open[1..].to_string());
        assert_eq!(w.line, 55);
    }

    #[test]
    fn parse_latex_log_reads_warning_position_from_continuation_lines() {
        // Font warnings put "on input line N" on the (Font) continuation.
        let log = "(main.tex\n\
                   LaTeX Font Warning: Font shape `T1/psy/m/n' undefined\n\
                   (Font)              using `T1/cmr/m/n' instead on input line 5528.\n\
                   )\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].line, 5528);
        // The (Font) continuation's parens self-balance: the stack must be
        // back at main.tex, not corrupted by the marker.
        assert_eq!(diags[0].file, "main.tex");
    }

    #[test]
    fn relative_paths_are_checked_against_the_root() {
        // A relative path that doesn't exist degrades to the entry-file
        // fallback instead of a broken jump target.
        let dir = project(&["main.tex", "chapters/ch001.tex"]);
        let log = "(main.tex\n (chapters/ch001.tex\n\
                   LaTeX Warning: Real file on input line 3.\n\
                   ) (chapters/ghost.tex\n\
                   LaTeX Warning: Ghost file on input line 4.\n\
                   ))\n";
        assert_eq!(
            places(&parse_latex_log(log, "main.tex", Some(&dir))),
            ["chapters/ch001.tex:3 project", "main.tex:4 root-fallback"]
        );
    }

    #[test]
    fn parse_latex_log_caps_diagnostics_with_a_summary() {
        let mut log = String::from("(main.tex\n");
        for i in 0..(MAX_DIAGNOSTICS + 50) {
            log.push_str(&format!(
                "Overfull \\hbox (1.0pt too wide) in paragraph at lines {}--{}\n",
                i + 1,
                i + 2
            ));
        }
        let diags = parse_latex_log(&log, "main.tex", None);
        assert_eq!(diags.len(), MAX_DIAGNOSTICS + 1);
        let last = diags.last().unwrap();
        assert!(last.message.contains("(left out: 50)"));
    }

    #[test]
    fn parse_latex_log_skips_error_context_parens() {
        // The quoted source context after an error can contain unbalanced
        // parens; they must not corrupt the file stack.
        let log = "(main.tex\n (chapters/ch001.tex\n\
                   ! Missing $ inserted.\n\
                   <inserted text>\n\
                   l.10 some user text with a stray ( paren\n\
                   ) \n\
                   LaTeX Warning: After context on input line 20.\n\
                   )\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags[0].severity, "error");
        assert_eq!(diags[0].file, "chapters/ch001.tex");
        assert_eq!(diags[0].line, 10);
        // The `)` line after the context closed ch001; the warning belongs
        // to main.tex.
        assert_eq!(diags[1].file, "main.tex");
    }

    #[test]
    fn parse_latex_log_handles_representative_latexmk_output() {
        // A trimmed-down but representative latexmk/pdflatex run: the command
        // echo, engine banner, a citation warning, a real TeX error with its
        // line-context follow-up, a package warning, and a LaTeX Error line.
        let log = "\
$ latexmk -pdf -synctex=1 -interaction=nonstopmode -halt-on-error main.tex
Latexmk: Run number 1 of rule 'pdflatex'
This is pdfTeX, Version 3.14159265
(./main.tex
LaTeX Warning: Citation `foo' on page 1 undefined on input line 12.
! Undefined control sequence.
l.15 \\badcommand
Package hyperref Warning: Draft mode on.
! LaTeX Error: File `missing.sty' not found.
";
        let diags = parse_latex_log(log, "main.tex", None);
        let errors: Vec<_> = diags.iter().filter(|d| d.severity == "error").collect();
        let warnings: Vec<_> = diags.iter().filter(|d| d.severity == "warning").collect();
        assert_eq!(errors.len(), 2, "expected two `! ` error lines");
        assert_eq!(warnings.len(), 2, "expected two Warning: lines");
        assert_eq!(errors[0].message, "Undefined control sequence.");
        assert!(errors[1].message.contains("File `missing.sty' not found."));
        // Everything is attributed to the entry file with the compile source.
        assert!(
            diags
                .iter()
                .all(|d| d.file == "main.tex" && d.source == "compile")
        );
        // Positions are SOURCE lines: the error takes its `l.15` context
        // line, the citation warning its "on input line 12", and the
        // position-less LaTeX Error falls back to 1.
        assert_eq!(errors[0].line, 15);
        assert_eq!(errors[1].line, 1);
        assert_eq!(warnings[0].line, 12);
    }

    #[test]
    fn parse_latex_log_skips_the_fatal_error_summary() {
        // TeX's abort summary restates the error above it; one error, one card.
        let log = "! Undefined control sequence.\nl.28 \\oops\n\
                   !  ==> Fatal error occurred, no output PDF file produced!\n";
        let diags = parse_latex_log(log, "main.tex", None);
        let errors: Vec<_> = diags.iter().filter(|d| d.severity == "error").collect();
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].message, "Undefined control sequence.");
        assert_eq!(errors[0].line, 28);
    }

    #[test]
    fn parse_latex_log_overfull_boxes_carry_paragraph_lines() {
        let log = "Overfull \\hbox (12.3pt too wide) in paragraph at lines 5--6\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags[0].severity, "info");
        assert_eq!(diags[0].line, 5);
    }

    /// A project folder with empty files at the given paths.
    fn project(files: &[&str]) -> PathBuf {
        let dir = test_dir("log");
        for file in files {
            let path = dir.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "x").unwrap();
        }
        dir
    }

    fn places(diags: &[Diagnostic]) -> Vec<String> {
        diags
            .iter()
            .map(|d| format!("{}:{} {}", d.file, d.line, d.scope))
            .collect()
    }

    fn summary(diags: &[Diagnostic]) -> Vec<String> {
        diags
            .iter()
            .map(|d| format!("{} {}:{} {}", d.severity, d.file, d.line, d.message))
            .collect()
    }

    // Written by MiKTeX and Tectonic for small test documents. Only the name of
    // the user folder was changed, to one of the same length.
    const MIKTEX_ERRORS: &str = include_str!("fixtures/miktex-errors.log");
    const MIKTEX_BROKEN_FIGURE: &str = include_str!("fixtures/miktex-broken-figure.log");
    const LUALATEX_CHAPTERS: &str = include_str!("fixtures/miktex-lualatex-chapters.log");
    const TECTONIC_CHAPTERS: &str = include_str!("fixtures/tectonic-chapters.log");

    #[test]
    fn a_real_log_with_many_errors_places_each_in_its_chapter() {
        let dir = project(&["main.tex", "chapters/a.tex", "chapters/b.tex"]);
        let diags = parse_latex_log(MIKTEX_ERRORS, "main.tex", Some(&dir));
        assert_eq!(
            summary(&diags),
            [
                "error chapters/a.tex:1 Missing $ inserted.",
                "error chapters/a.tex:2 Undefined control sequence.",
                "error chapters/a.tex:3 Missing $ inserted.",
                "info chapters/a.tex:4 Overfull \\hbox (113.77875pt too wide) in paragraph at lines 4--5",
                "info chapters/a.tex:4 Overfull \\hbox (127.05647pt too wide) in paragraph at lines 4--5",
                "warning chapters/a.tex:6 LaTeX Warning: Reference `gone' on page 1 undefined on input line 6.",
                "error chapters/a.tex:9 LaTeX Error: \\begin{itemize} on input line 7 ended by \\end{enumerate}.",
                "error chapters/a.tex:10 LaTeX Error: File `nofigure' not found.",
                "error main.tex:4 File ended while scanning use of \\@xdblarg.",
                "warning chapters/b.tex:1 LaTeX Warning: Reference `gonetoo' on page 1 undefined on input line 1.",
                "error main.tex:5 File ended while scanning use of \\frac .",
                "error main.tex:6 LaTeX Error: File `chapters/nofile.tex' not found.",
            ]
        );
        assert_eq!(diags[1].context.as_deref(), Some("and \\unknown"));
    }

    #[test]
    fn an_error_of_the_engine_itself_is_listed() {
        let diags = parse_latex_log(MIKTEX_BROKEN_FIGURE, "main.tex", None);
        assert_eq!(
            summary(&diags),
            [
                "error main.tex:1 pdfTeX error: pdflatex.exe (file ./bad.pdf): xpdf: reading PDF image failed"
            ]
        );
        let lua = "(main.tex\n!LuaTeX error (file ./bad.pdf): reading image failed\n";
        assert_eq!(parse_latex_log(lua, "main.tex", None)[0].severity, "error");
        assert!(parse_latex_log("!important\n", "main.tex", None).is_empty());
    }

    #[test]
    fn names_with_spaces_accents_and_no_extension_are_found() {
        // The name of the last chapter is long enough to be broken in two.
        let long = "chapters/kapitola-s-velmi-dlouhym-nazvem-aby-se-radek-v-logu-musel-zalomit.tex";
        let dir = project(&[
            "main.tex",
            "chapters/my chapter.tex",
            "chapters/p\u{159}\u{ed}loha.tex",
            long,
            "chapters/box.tex",
        ]);
        let expected = [
            "chapters/my chapter.tex:1 project".to_string(),
            "chapters/p\u{159}\u{ed}loha.tex:1 project".into(),
            format!("{long}:1 project"),
            "chapters/box.tex:3 project".into(),
            "chapters/box.tex:5 project".into(),
            "main.tex:7 project".into(),
            "main.tex:1 root-fallback".into(),
        ];
        for log in [LUALATEX_CHAPTERS, TECTONIC_CHAPTERS] {
            assert_eq!(
                places(&parse_latex_log(log, "main.tex", Some(&dir))),
                expected
            );
        }
    }

    #[test]
    fn a_character_split_by_a_wrapped_line_is_put_back() {
        let mut log = b"(main.tex\n".to_vec();
        let mut message =
            "LaTeX Warning: Citation `P\u{159}\u{ed}li\u{161} \u{17e}lu\u{165}ou\u{10d}k\u{fd} k\u{16f}\u{148}"
                .to_string();
        while message.len() < 78 {
            message.push('x');
        }
        message.push_str("\u{159}' on page 1 undefined on input line 12.");
        let bytes = message.as_bytes();
        assert!(std::str::from_utf8(&bytes[..79]).is_err());
        log.extend(&bytes[..79]);
        log.push(b'\n');
        log.extend(&bytes[79..]);
        let diags = parse_latex_log(&log, "main.tex", None);
        assert_eq!(diags[0].message, message);
        assert_eq!(diags[0].line, 12);
    }

    #[test]
    fn a_full_line_does_not_swallow_the_report_below_it() {
        let full = format!("{:x<79}", "Some text ");
        let log = format!("(main.tex\n{full}\n! Undefined control sequence.\nl.3 \\foo\n");
        let diags = parse_latex_log(&log, "main.tex", None);
        assert_eq!(
            summary(&diags),
            ["error main.tex:3 Undefined control sequence."]
        );
    }

    #[test]
    fn the_text_of_a_message_goes_on_in_the_lines_of_its_package() {
        let log = "(main.tex\n\
                   Package hyperref Warning: Token not allowed in a PDF string (Unicode):\n\
                   (hyperref)                removing `math shift' on input line 4.\n\
                   )\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags[0].line, 4);
        assert!(
            diags[0]
                .message
                .ends_with("(Unicode): removing `math shift' on input line 4.")
        );
    }

    #[test]
    fn an_undefined_command_inside_a_macro_is_the_one_in_the_context() {
        let log = "! Undefined control sequence.\n\
                   \\intro ->Hello \\badcmd \n\
                   \x20                     world\n\
                   l.7 \\intro\n\
                   \x20         \n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags[0].line, 7);
        assert_eq!(
            diags[0].context.as_deref(),
            Some("\\intro ->Hello \\badcmd")
        );
    }

    #[test]
    fn a_stop_keeps_the_reason_tex_gives() {
        let log = "! Emergency stop.\n<*> main.tex\n            \n\
                   *** (job aborted, no legal \\end found)\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(
            diags[0].message,
            "Emergency stop. (job aborted, no legal \\end found)"
        );
    }

    #[test]
    fn an_unclosed_brace_shows_the_text_it_swallowed() {
        // From pdfTeX. The end of the file is no place, and the text after the
        // brace is all that says where to look.
        let log = "(./it.tex\n)\n\
                   Runaway argument?\n\
                   {open \\par \\emph {fine} next \\par \\end {document} \n\
                   ! File ended while scanning use of \\textbf .\n\
                   <inserted text> \n\
                   \x20               \\par \n\
                   <*> ./it.tex\n\
                   \x20           \n\
                   I suspect you have forgotten a `}', causing me\n\
                   to read past where you wanted me to stop.\n\n\
                   ! Emergency stop.\n\
                   <*> ./it.tex\n\
                   \x20           \n\
                   *** (job aborted, no legal \\end found)\n";
        let diags = parse_latex_log(log, "it.tex", None);
        assert_eq!(
            summary(&diags),
            ["error it.tex:1 File ended while scanning use of \\textbf ."]
        );
        assert_eq!(
            diags[0].context.as_deref(),
            Some("{open \\par \\emph {fine} next \\par \\end {document}")
        );
        assert_eq!(diags[0].scope, "root-fallback");
    }

    #[test]
    fn a_parenthesis_a_font_lacks_closes_no_file() {
        let log = "(main.tex (chapters/a.tex\n\
                   Missing character: There is no ) in font nullfont!\n\
                   LaTeX Warning: Here on input line 2.\n))\n";
        assert_eq!(
            places(&parse_latex_log(log, "main.tex", None)),
            ["chapters/a.tex:2 project"]
        );
    }

    #[test]
    fn a_vertical_box_report_reads_its_line_and_skips_nothing_below() {
        let log = "(main.tex (chapters/a.tex\n\
                   Underfull \\vbox (badness 10000) has occurred while \\output is active []\n\
                   ) (chapters/b.tex\n\
                   LaTeX Warning: Here on input line 2.\n))\n";
        assert_eq!(
            places(&parse_latex_log(log, "main.tex", None)),
            ["chapters/a.tex:1 project", "chapters/b.tex:2 project"]
        );
    }

    #[test]
    fn letters_without_a_font_are_one_warning_that_names_them() {
        const LOG: &[u8] = include_bytes!("fixtures/tectonic-lost-letters.log");
        let diags = parse_latex_log(LOG, "main.tex", None);
        let lost: Vec<_> = diags
            .iter()
            .filter(|d| d.message.contains("missing from the PDF"))
            .collect();
        assert_eq!(lost.len(), 1, "{diags:?}");
        assert!(lost[0].message.contains(": ř š ž ť č"), "{lost:?}");
        assert!(lost[0].message.contains("fontenc"), "{lost:?}");
        assert_eq!(
            (&*lost[0].severity, &*lost[0].scope),
            ("warning", "root-fallback")
        );
    }

    #[test]
    fn every_engine_has_its_own_way_to_report_a_lost_letter() {
        let read = |line: &str| lost_character(line).map(|(c, remedy)| (c.to_string(), remedy));
        for (line, character, remedy) in [
            (
                "There is no ř (\"159) in font ec-lmr10!",
                "ř",
                Remedy::NoFontenc,
            ),
            (
                "There is no 日 (U+65E5) in font name:lmroman10-regular:mode=node;!",
                "日",
                Remedy::OtherFont,
            ),
            (
                "There is no 日 (\"65E5) in font Arial/OT:script=latn;!",
                "日",
                Remedy::OtherFont,
            ),
            (
                "There is no ( (\"28) in font \"[cmunrm.otf]/OT:script=latn;\"!",
                "(",
                Remedy::OtherFont,
            ),
            ("There is no ^^99 in font cmr10!", "^^99", Remedy::Unknown),
        ] {
            assert_eq!(read(line), Some((character.to_string(), remedy)), "{line}");
        }
        for harmless in [
            "There is no T in font nullfont!",
            "There is no \u{fe0f} (\"FE0F) in font \"[emoji.ttf]\"!",
            "There is no",
            "a sentence of the document in font size",
        ] {
            assert_eq!(read(harmless), None, "{harmless}");
        }
        assert_eq!(read(&format!("There is no {}", "ř".repeat(100_000))), None);
    }

    #[test]
    fn reports_of_lost_characters_that_fill_their_lines_stay_apart() {
        for (font, width) in [("f".repeat(27), 79), ("f".repeat(45), 97)] {
            let mut log = String::from("(main.tex\n");
            for c in "\u{159}\u{17e}\u{10d}\u{161}\u{11b}\u{16f}".chars() {
                let line = format!(
                    "Missing character: There is no {c} (U+{:04X}) in font {font}!",
                    c as u32
                );
                assert_eq!(line.len(), width);
                log.push_str(&line);
                log.push('\n');
            }
            log.push_str("(./chapter.tex\nLaTeX Warning: Something on input line 4.\n");
            let diags = parse_latex_log(&log, "main.tex", None);
            let lost = diags
                .iter()
                .find(|d| d.message.contains("missing from the PDF"));
            let lost = &lost.expect("the characters are reported").message;
            for c in "\u{159}\u{17e}\u{10d}\u{161}\u{11b}\u{16f}".chars() {
                assert!(lost.contains(c), "{c} in {lost}");
            }
            let warning = diags.iter().find(|d| d.message.contains("Something"));
            assert_eq!(warning.expect("the warning is read").file, "chapter.tex");
        }
    }

    #[test]
    fn a_text_in_another_alphabet_does_not_flood_the_warnings() {
        let mut log = String::from("(main.tex (chapters/a.tex\n");
        for c in ('\u{4e00}'..='\u{8000}').cycle().take(200_000) {
            log.push_str(&format!(
                "Missing character: There is no {c} (\"{:X}) in font \"[a.otf]\"!\n",
                c as u32
            ));
        }
        for i in 0..MAX_DIAGNOSTICS + 5 {
            log.push_str(&format!("LaTeX Warning: number {i}\n"));
        }
        let diags = parse_latex_log(&log, "main.tex", None);
        let lost: Vec<_> = diags
            .iter()
            .filter(|d| d.message.contains("missing from the PDF"))
            .collect();
        assert_eq!(lost.len(), 1);
        assert!(lost[0].message.contains(" \u{2026}") && lost[0].message.len() < 300);
        assert_eq!(lost[0].file, "chapters/a.tex");
    }

    #[test]
    fn a_flood_of_open_parentheses_keeps_the_stack_small_and_in_step() {
        let sources = Sources::new("main.tex", None, "");
        let mut stack = FileStack::new(&sources);
        stack.scan("(main.tex");
        stack.scan(&"(".repeat(2_000_000));
        assert_eq!(stack.open.len(), MAX_STACK);
        stack.scan(&")".repeat(2_000_000));
        assert_eq!(stack.open.len(), 1);
        assert_eq!(stack.current(&Findings::default(), "error").0, "main.tex");
    }

    #[test]
    fn many_notices_do_not_push_out_the_error_that_stopped_the_build() {
        let mut log = String::new();
        for i in 0..MAX_DIAGNOSTICS + 5 {
            log.push_str(&format!("LaTeX Warning: number {i}\n"));
        }
        log.push_str("! Undefined control sequence.\nl.9 \\foo\n");
        let diags = parse_latex_log(&log, "main.tex", None);
        assert!(diags.iter().any(|d| d.severity == "error" && d.line == 9));
        assert!(diags.last().unwrap().message.contains("(left out: 5)"));
    }

    #[test]
    fn open_files_are_forgotten_where_the_log_was_cut() {
        let log = "(main.tex (chapters/a.tex\n[output truncated: 5 bytes omitted]\n\
                   LaTeX Warning: Later on input line 2.\n";
        assert_eq!(
            places(&parse_latex_log(log, "main.tex", None)),
            ["main.tex:2 root-fallback"]
        );
    }
}
