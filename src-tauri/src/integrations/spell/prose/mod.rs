//! What a reader reads: the prose of a source file, taken out of its markup.
//!
//! Every format is turned into one stream of [`Glyph`]s, the characters as they
//! will be printed together with the place in the source that produced them. An
//! accent command (`\v{c}`) is one letter there, and a citation key does not
//! occur at all. Words for the spelling and paragraphs for the grammar rules are
//! then cut out of that stream without knowing about any markup, and still point
//! at the right characters of the file.
//!
//! All offsets are `char` offsets, because Harper counts that way too.

mod latex;
mod markdown;
mod typst;

pub(super) use typst::parse as parse_typst;

use serde::Deserialize;
use unicode_normalization::char::{compose, is_combining_mark};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Syntax {
    Plain,
    Markdown,
    Latex,
    Typst,
}

/// Ends a paragraph, a heading, a caption or a table cell.
const PARAGRAPH: char = '\u{2029}';
/// Something printed that is not text (a formula, code). A word that touches it
/// is only a part of what is printed, as in `$n$-tý`.
const OBJECT: char = '\u{FFFC}';
/// Something printed that stands for itself, such as a citation.
const REFERENCE: char = '\u{E000}';
/// A place where nothing is printed, such as a label. It ends a word all the
/// same: what comes after `\newpage` does not continue the word before it.
const BREAK: char = '\u{E001}';
const SOFT_HYPHEN: char = '\u{AD}';

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Glyph {
    ch: char,
    start: u32,
    end: u32,
}

/// What the scanners have to know about the document beside its text.
pub struct Context<'a> {
    /// Language tags of the project. Text the source marks as being in another
    /// language is left out.
    pub languages: &'a [String],
}

impl Context<'_> {
    fn covers(&self, tag: &str) -> bool {
        // Nothing chosen or declared means nothing to compare with.
        self.languages.is_empty()
            || self
                .languages
                .iter()
                .any(|l| super::languages::base(l) == super::languages::base(tag))
    }

    /// Babel turns `"a` into an umlaut for German only. For everybody else a
    /// straight quote is a quote.
    fn german(&self) -> bool {
        self.languages
            .iter()
            .any(|l| super::languages::base(l) == "de")
    }
}

pub struct Prose {
    glyphs: Vec<Glyph>,
}

/// One word as a reader sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Word {
    /// Composed (NFC) and without soft hyphens.
    pub text: String,
    pub start: u32,
    pub end: u32,
    /// Index of the paragraph it stands in, counted from 0.
    pub paragraph: u32,
    /// A full stop follows, which abbreviations have in the dictionaries too.
    pub before_dot: bool,
    /// Index of its first glyph, for [`Prose::parts`].
    first: u32,
    last: u32,
}

/// The longest run a word can be. Anything beyond is data somebody pasted.
pub const MAX_WORD: usize = 100;

pub fn extract(source: &[char], syntax: Syntax, context: &Context) -> Prose {
    let glyphs = match syntax {
        Syntax::Plain => plain(source),
        Syntax::Markdown => markdown::scan(source),
        Syntax::Latex => latex::scan(source, context),
        Syntax::Typst => typst::scan(source, context),
    };
    Prose {
        glyphs: tidy(glyphs),
    }
}

/// Compose letters with the accents that follow them, and keep one space where
/// the markup in between leaves several.
fn tidy(glyphs: Vec<Glyph>) -> Vec<Glyph> {
    let mut out: Vec<Glyph> = Vec::with_capacity(glyphs.len());
    let mut after_space = true;
    for g in glyphs {
        if let Some(last) = out.last_mut()
            && is_combining_mark(g.ch)
            && let Some(composed) = compose(last.ch, g.ch)
        {
            last.ch = composed;
            last.end = g.end;
            continue;
        }
        if g.ch == ' ' && after_space {
            continue;
        }
        if g.ch != BREAK {
            after_space = matches!(g.ch, ' ' | PARAGRAPH);
        }
        out.push(g);
    }
    out
}

fn plain(source: &[char]) -> Vec<Glyph> {
    let mut out = Vec::with_capacity(source.len());
    let mut at = 0;
    while at < source.len() {
        if source[at].is_whitespace() {
            at = push_space(&mut out, source, at);
        } else {
            out.push(glyph(source[at], at, at + 1));
            at += 1;
        }
    }
    out
}

fn glyph(ch: char, start: usize, end: usize) -> Glyph {
    Glyph {
        ch,
        start: start as u32,
        end: end as u32,
    }
}

/// Take the whole run of whitespace at `at`: a space, or the end of a paragraph
/// when it holds an empty line. Returns where it ends.
fn push_space(out: &mut Vec<Glyph>, source: &[char], at: usize) -> usize {
    let end = at
        + source[at..]
            .iter()
            .take_while(|c| c.is_whitespace())
            .count();
    let lines = source[at..end].iter().filter(|c| **c == '\n').count();
    let ch = if lines > 1 { PARAGRAPH } else { ' ' };
    out.push(glyph(ch, at, end));
    end
}

fn is_letter(c: char) -> bool {
    c.is_alphabetic() || is_combining_mark(c)
}

fn is_apostrophe(c: char) -> bool {
    matches!(c, '\'' | '\u{2019}' | '\u{02BC}')
}

/// Hyphen-minus, hyphen, and the non-breaking hyphen.
fn is_hyphen(c: char) -> bool {
    matches!(c, '-' | '\u{2010}' | '\u{2011}')
}

/// Written inside a word but not a letter of it.
fn is_invisible(c: char) -> bool {
    matches!(c, SOFT_HYPHEN | '\u{200B}'..='\u{200D}' | '\u{2060}')
}

/// Ends the run of characters that words are looked for in.
fn is_separator(c: char) -> bool {
    matches!(c, ' ' | PARAGRAPH | REFERENCE | BREAK)
}

fn is_word_char(c: char) -> bool {
    is_letter(c) || c.is_numeric() || c == '_' || is_invisible(c)
}

impl Prose {
    /// Every word worth looking up. Left out are single letters, words with
    /// digits or underscores, abbreviations in capitals, web and mail addresses,
    /// file names, and words of which the source shows only a part.
    pub fn words(&self) -> Vec<Word> {
        let glyphs = &self.glyphs;
        let mut words = Vec::new();
        let mut paragraph = 0;
        let mut at = 0;
        while at < glyphs.len() {
            let ch = glyphs[at].ch;
            if ch == PARAGRAPH {
                paragraph += 1;
            }
            if is_separator(ch) {
                at += 1;
                continue;
            }
            let end = at
                + glyphs[at..]
                    .iter()
                    .take_while(|g| !is_separator(g.ch))
                    .count();
            if !self.is_address(at, end) {
                self.words_between(at, end, paragraph, &mut words);
            }
            at = end;
        }
        words
    }

    fn is_address(&self, from: usize, to: usize) -> bool {
        let run = &self.glyphs[from..to];
        let has = |needle: &[char]| {
            run.windows(needle.len())
                .any(|w| w.iter().map(|g| g.ch).eq(needle.iter().copied()))
        };
        has(&[':', '/', '/'])
            || has(&['w', 'w', 'w', '.'])
            || run
                .windows(3)
                .any(|w| w[1].ch == '@' && is_word_char(w[0].ch) && is_word_char(w[2].ch))
    }

    /// Cut a run without spaces into words.
    fn words_between(&self, from: usize, to: usize, paragraph: u32, words: &mut Vec<Word>) {
        let g = &self.glyphs;
        // Before the first glyph and after the last one there is a space.
        let ch = |i: usize| g.get(i).map_or(' ', |g| g.ch);
        let joins = |i: usize| {
            (is_apostrophe(ch(i)) || is_hyphen(ch(i)))
                && i > from
                && i + 1 < to
                && is_word_char(ch(i - 1))
                && is_word_char(ch(i + 1))
        };
        // `main.tex`, `example.com`, `e.g.`
        let dot_name = |i: usize| {
            ch(i) == '.'
                && i > from
                && i + 1 < to
                && is_word_char(ch(i - 1))
                && (ch(i + 1).is_lowercase() || ch(i + 1).is_numeric())
        };
        // Two in a row are a dash, one belongs to a word that is cut short.
        let lone_hyphen = |i: usize, beyond: usize| is_hyphen(ch(i)) && !is_hyphen(ch(beyond));

        let mut at = from;
        while at < to {
            if !is_word_char(ch(at)) {
                at += 1;
                continue;
            }
            let first = at;
            while at < to && (is_word_char(ch(at)) || joins(at)) {
                at += 1;
            }
            let last = at;

            let before = first.checked_sub(1).filter(|i| *i >= from);
            let after = Some(last).filter(|i| *i < to);
            let partial = before.is_some_and(|i| {
                ch(i) == OBJECT
                    || dot_name(i)
                    || lone_hyphen(i, i.wrapping_sub(1))
                    // The ending in `soubor(ů)`.
                    || (ch(i) == '(' && i > from && is_letter(ch(i - 1)))
            }) || after
                .is_some_and(|i| ch(i) == OBJECT || dot_name(i) || lone_hyphen(i, i + 1));
            // A command or a brace in the middle: the word is known only in
            // print, and replacing it would tear the markup apart.
            let torn = g[first..last].windows(2).any(|w| w[0].end != w[1].start);
            if partial || torn || last - first > MAX_WORD {
                continue;
            }
            if let Some(word) = self.word(first, last, paragraph) {
                words.push(word);
            }
        }
    }

    /// The word printed by the glyphs `first..last`, or nothing when it is not
    /// one to look up.
    fn word(&self, first: usize, last: usize, paragraph: u32) -> Option<Word> {
        let run = &self.glyphs[first..last];
        let (from, to) = (run.first()?.start, run.last()?.end);
        let text: String = run
            .iter()
            .map(|g| g.ch)
            .filter(|c| !is_invisible(*c))
            .collect();
        let mut letters = 0;
        let mut lowercase = false;
        for c in text.chars() {
            if c.is_numeric() || c == '_' {
                return None;
            }
            if c.is_alphabetic() {
                letters += 1;
                // Scripts without case have no capitals to spell an acronym in.
                lowercase |= !c.is_uppercase();
            }
        }
        (letters > 1 && lowercase).then(|| Word {
            text,
            start: from,
            end: to,
            paragraph,
            before_dot: self.glyphs.get(last).is_some_and(|g| g.ch == '.'),
            first: first as u32,
            last: last as u32,
        })
    }

    /// The pieces to look up of a word written with hyphens or apostrophes, each
    /// with whether an apostrophe follows it. `None` for a word without them.
    pub fn parts(&self, word: &Word) -> Option<Vec<(Word, bool)>> {
        let range = word.first as usize..word.last as usize;
        let splits = |c: char| is_hyphen(c) || is_apostrophe(c);
        if !self.glyphs[range.clone()].iter().any(|g| splits(g.ch)) {
            return None;
        }
        let mut parts = Vec::new();
        let mut first = range.start;
        let mut after_capitals = false;
        for at in range.start..=range.end {
            let ch = (at < range.end).then(|| self.glyphs[at].ch);
            if ch.is_some_and(|c| !splits(c)) {
                continue;
            }
            let run = &self.glyphs[first..at];
            // `DNA-ový`: the ending of an abbreviation is no word of its own.
            let ending = after_capitals && run.len() <= 4;
            if !ending && let Some(part) = self.word(first, at, word.paragraph) {
                parts.push((part, ch.is_some_and(is_apostrophe)));
            }
            after_capitals = run.len() > 1 && run.iter().all(|g| g.ch.is_uppercase());
            first = at + 1;
        }
        Some(parts)
    }

    /// The paragraphs as they are printed, by the numbers the words carry.
    pub fn paragraphs(&self) -> Vec<Paragraph> {
        let mut all = vec![Paragraph::default()];
        let mut glyphs = self.glyphs.iter().peekable();
        while let Some(g) = glyphs.next() {
            let last = all.last_mut().expect("starts with one");
            match g.ch {
                PARAGRAPH => {
                    last.trim_end();
                    all.push(Paragraph::default());
                }
                BREAK => {
                    let between_letters = last.text.last().is_some_and(|c| is_letter(*c))
                        && glyphs.peek().is_some_and(|next| is_letter(next.ch));
                    if between_letters {
                        last.push(' ', g);
                    }
                }
                REFERENCE => last.push(OBJECT, g),
                ch if is_invisible(ch) => {}
                ch => last.push(ch, g),
            }
        }
        if let Some(last) = all.last_mut() {
            last.trim_end();
        }
        all
    }
}

/// One paragraph as a reader sees it.
#[derive(Default)]
pub struct Paragraph {
    pub text: Vec<char>,
    /// Where each character comes from.
    source: Vec<(u32, u32)>,
}

impl Paragraph {
    fn push(&mut self, ch: char, from: &Glyph) {
        self.text.push(ch);
        self.source.push((from.start, from.end));
    }

    fn trim_end(&mut self) {
        while self.text.last() == Some(&' ') {
            self.text.pop();
            self.source.pop();
        }
    }

    /// The place in the source of a piece of `text`.
    pub fn locate(&self, start: usize, end: usize) -> Option<(usize, usize)> {
        let piece = self.source.get(start..end)?;
        Some((piece.first()?.0 as usize, piece.last()?.1 as usize))
    }

    /// Whether a piece of `text` is written in the source just as it is printed.
    /// Only then can it be replaced without taking markup with it.
    pub fn is_verbatim(&self, start: usize, end: usize, source: &[char]) -> bool {
        let Some(places) = self.source.get(start..end) else {
            return false;
        };
        places.windows(2).all(|w| w[0].1 == w[1].0)
            && places.iter().zip(&self.text[start..end]).all(|(at, ch)| {
                let written = &source[at.0 as usize..at.1 as usize];
                if *ch == ' ' {
                    written.iter().all(|c| c.is_whitespace())
                } else {
                    written == [*ch]
                }
            })
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub fn words_in(source: &str, syntax: Syntax, languages: &[&str]) -> Vec<String> {
        let chars: Vec<char> = source.chars().collect();
        let languages: Vec<String> = languages.iter().map(|l| l.to_string()).collect();
        let prose = extract(
            &chars,
            syntax,
            &Context {
                languages: &languages,
            },
        );
        prose.words().into_iter().map(|w| w.text).collect()
    }

    /// The source text each word points at.
    pub fn sources_of(source: &str, syntax: Syntax, languages: &[&str]) -> Vec<String> {
        let chars: Vec<char> = source.chars().collect();
        let languages: Vec<String> = languages.iter().map(|l| l.to_string()).collect();
        let prose = extract(
            &chars,
            syntax,
            &Context {
                languages: &languages,
            },
        );
        prose
            .words()
            .iter()
            .map(|w| chars[w.start as usize..w.end as usize].iter().collect())
            .collect()
    }

    fn plain_words(source: &str) -> Vec<String> {
        words_in(source, Syntax::Plain, &[])
    }

    #[test]
    fn words_of_every_alphabet_are_whole() {
        assert_eq!(
            plain_words("Žluťoučký kůň, příliš; розділ Übergröße (naïve)."),
            ["Žluťoučký", "kůň", "příliš", "розділ", "Übergröße", "naïve"]
        );
    }

    #[test]
    fn decomposed_letters_come_out_composed() {
        // macOS file names and some keyboards write `č` as two characters.
        assert_eq!(plain_words("c\u{30C}lovek"), ["člověk".replace('ě', "e")]);
    }

    #[test]
    fn hyphens_and_apostrophes_stay_inside_a_word_only() {
        assert_eq!(
            plain_words("bude-li l'homme d’une 'quoted' konec- -li slovo--slovo a -- b"),
            ["bude-li", "l'homme", "d’une", "quoted", "slovo", "slovo"]
        );
    }

    #[test]
    fn skips_what_is_no_word() {
        assert_eq!(
            plain_words(
                "x H2O 1990-tých NATO my_name https://example.com/cesta www.example.com \
                 jan.novak@example.com main.tex e.g. ok"
            ),
            ["ok"]
        );
    }

    #[test]
    fn a_missing_space_after_a_full_stop_still_gives_two_words() {
        assert_eq!(plain_words("konec.Začátek"), ["konec", "Začátek"]);
    }

    #[test]
    fn a_bracketed_ending_is_not_a_word() {
        assert_eq!(plain_words("soubor(ův) (celý)"), ["soubor", "celý"]);
    }

    #[test]
    fn soft_hyphens_vanish() {
        assert_eq!(plain_words("nej\u{AD}lepší"), ["nejlepší"]);
    }

    #[test]
    fn parts_know_where_they_stand() {
        let source: Vec<char> = "je česko-slovenský".chars().collect();
        let prose = extract(&source, Syntax::Plain, &Context { languages: &[] });
        let words = prose.words();
        let parts = prose.parts(&words[1]).unwrap();
        let found: Vec<(&str, u32, u32)> = parts
            .iter()
            .map(|(p, _)| (p.text.as_str(), p.start, p.end))
            .collect();
        assert_eq!(found, [("česko", 3, 8), ("slovenský", 9, 18)]);
        assert!(prose.parts(&words[0]).is_none());
    }

    /// The paragraphs as printed, objects shown as `*`.
    pub fn printed(source: &str, syntax: Syntax) -> Vec<String> {
        let chars: Vec<char> = source.chars().collect();
        extract(&chars, syntax, &Context { languages: &[] })
            .paragraphs()
            .into_iter()
            .map(|p| {
                let text: String = p.text.iter().collect();
                text.replace(OBJECT, "*").trim().to_string()
            })
            .filter(|p| !p.is_empty())
            .collect()
    }

    #[test]
    fn a_blank_line_ends_a_paragraph() {
        let source: Vec<char> = "First one.\n\n  Second\none.\n".chars().collect();
        let prose = extract(&source, Syntax::Plain, &Context { languages: &[] });
        assert_eq!(
            printed("First one.\n\n  Second\none.\n", Syntax::Plain),
            ["First one.", "Second one."]
        );
        let numbers: Vec<u32> = prose.words().iter().map(|w| w.paragraph).collect();
        assert_eq!(numbers, [0, 0, 1, 1]);
        let second = &prose.paragraphs()[1];
        assert_eq!(second.locate(7, 10), Some((21, 24)));
        assert!(second.is_verbatim(0, 10, &source));
    }
}
