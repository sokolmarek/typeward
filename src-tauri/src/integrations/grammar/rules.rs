//! Harper's grammar rules, one paragraph at a time.
//!
//! A pass over a long thesis takes seconds, and a paragraph takes a few
//! milliseconds, so the result of each is kept. After an edit only the paragraph
//! that changed is looked at again.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

use harper_core::linting::{LintGroup, LintKind, Linter, Suggestion};
use harper_core::parsers::PlainEnglish;
use harper_core::spell::FstDictionary;
use harper_core::{Dialect, Document, LintContext};

/// Paragraphs of all open files together. Far more than a book has.
const MAX_REMEMBERED: usize = 20_000;

/// In characters. The time for a paragraph grows faster than its length, and
/// nothing can interrupt it.
const MAX_PIECE: usize = 4_000;

#[derive(Debug, Clone)]
pub struct Finding {
    /// Range of characters in the paragraph.
    pub start: usize,
    pub end: usize,
    pub kind: LintKind,
    pub message: String,
    /// What the text becomes. Empty to remove it.
    pub replacements: Vec<String>,
    pub context_hash: u64,
}

pub struct Rules {
    dialect: Dialect,
    dictionary: Arc<FstDictionary>,
    linter: LintGroup,
    remembered: HashMap<u64, Arc<Vec<Finding>>>,
    pub(super) limit: usize,
}

fn build_linter(dictionary: &Arc<FstDictionary>, dialect: Dialect) -> LintGroup {
    let mut linter = LintGroup::new_curated(dictionary.clone(), dialect);
    // Spelling is checked in all languages of the document at once.
    linter.config.set_rule_enabled("SpellCheck", false);
    linter
}

fn key(paragraph: &[char]) -> u64 {
    let mut hasher = DefaultHasher::new();
    paragraph.hash(&mut hasher);
    hasher.finish()
}

/// The parts of a paragraph to check one by one, with the place where each
/// starts. That is the whole paragraph, unless it is very long. Then it is cut
/// between sentences, and a "sentence" that is too long itself is left out,
/// because it is data and not prose.
pub fn pieces(paragraph: &[char]) -> Vec<(usize, &[char])> {
    let is_between = |w: &[char]| {
        matches!(w[0], '.' | '!' | '?') && w[1].is_whitespace() && !w[2].is_lowercase()
    };
    let mut pieces = Vec::new();
    let mut start = 0;
    while paragraph.len() - start > MAX_PIECE {
        let rest = &paragraph[start..];
        if let Some(end) = rest[..MAX_PIECE].windows(3).rposition(is_between) {
            pieces.push((start, &rest[..end + 2]));
            start += end + 2;
        } else if let Some(end) = rest.windows(3).position(is_between) {
            start += end + 2;
        } else {
            return pieces;
        }
    }
    pieces.push((start, &paragraph[start..]));
    pieces
}

impl Rules {
    pub fn new(dialect: Dialect) -> Self {
        let dictionary = FstDictionary::curated();
        Self {
            dialect,
            linter: build_linter(&dictionary, dialect),
            dictionary,
            remembered: HashMap::new(),
            limit: MAX_REMEMBERED,
        }
    }

    pub fn dialect(&self) -> Dialect {
        self.dialect
    }

    /// Forget what was found so far once it is far more than this file needs. A
    /// smaller limit would let a check that has to be continued lose its own
    /// results on the way, and so never end.
    pub fn make_room_for(&mut self, pieces: usize) {
        if self.remembered.len() > self.limit.max(2 * pieces) {
            self.remembered.clear();
        }
    }

    pub fn remembered(&self, paragraph: &[char]) -> Option<Arc<Vec<Finding>>> {
        self.remembered.get(&key(paragraph)).cloned()
    }

    pub fn check(&mut self, paragraph: &[char]) -> Arc<Vec<Finding>> {
        // Harper indexes into text it does not expect here and there. That costs
        // this paragraph its result, not the whole file.
        let checked = catch_unwind(AssertUnwindSafe(|| {
            lint(&mut self.linter, &self.dictionary, paragraph)
        }));
        let findings = Arc::new(checked.unwrap_or_else(|_| {
            self.linter = build_linter(&self.dictionary, self.dialect);
            Vec::new()
        }));
        self.remembered.insert(key(paragraph), findings.clone());
        findings
    }
}

fn lint(linter: &mut LintGroup, dictionary: &FstDictionary, paragraph: &[char]) -> Vec<Finding> {
    let document = Document::new_from_chars(paragraph.into(), &PlainEnglish, dictionary);
    linter
        .lint(&document)
        .iter()
        .map(|lint| {
            let flagged = document.get_span_content(&lint.span);
            Finding {
                start: lint.span.start,
                end: lint.span.end,
                kind: lint.lint_kind,
                message: lint.message.clone(),
                replacements: lint
                    .suggestions
                    .iter()
                    .map(|s| replacement(s, flagged))
                    .collect(),
                context_hash: LintContext::from_lint(lint, &document).default_hash(),
            }
        })
        .collect()
}

/// What the flagged text becomes. The editor always replaces all of it, so an
/// insertion has to bring the original text along.
fn replacement(suggestion: &Suggestion, flagged: &[char]) -> String {
    match suggestion {
        Suggestion::ReplaceWith(chars) => chars.iter().collect(),
        Suggestion::InsertAfter(chars) => flagged.iter().chain(chars).collect(),
        Suggestion::Remove => String::new(),
    }
}
