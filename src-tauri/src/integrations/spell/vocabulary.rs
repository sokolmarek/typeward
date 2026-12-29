//! All the words a document may use: a word is right when any of its languages
//! has it. English comes from Harper, every other language from a Hunspell
//! dictionary.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use harper_core::spell::{Dictionary as _, FstDictionary, suggest_correct_spelling};
use harper_core::{CharStringExt, Dialect};

use super::dictionaries::{self, Loaded, script};
use super::prose::{Prose, Word};

/// More distinct words than the longest book has.
const MAX_REMEMBERED: usize = 500_000;
const MAX_SUGGESTIONS: usize = 6;
/// The longest word a dictionary is asked about. Where words are joined freely,
/// as in Hungarian, the ways to split one double every few letters: 40 letters
/// can take a third of a second, 60 never end. Long German words stay below it.
pub const MAX_LETTERS: usize = 40;
/// No word people write takes this long.
const SLOW: Duration = Duration::from_millis(3);
/// What all slow words of one check may take together.
const MAX_SLOW: Duration = Duration::from_secs(3);

/// What a vocabulary is made of. Two checks that agree on it share one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sources {
    /// Tags of the installed dictionaries, the document's main language first.
    pub dictionaries: Vec<String>,
    /// Set when English is among the languages.
    pub english: Option<Dialect>,
}

#[derive(Clone, Copy)]
struct Known {
    english: bool,
    other: bool,
    /// No dictionary was asked, so the word is neither right nor wrong.
    unjudged: bool,
}

pub struct Vocabulary {
    sources: Sources,
    loaded: Vec<(String, Arc<Loaded>)>,
    english: Arc<FstDictionary>,
    /// Looking a word up takes microseconds, and a file repeats its words all
    /// the time.
    remembered: HashMap<String, Known>,
    /// What slow words have taken in this check.
    slow: Duration,
}

impl Vocabulary {
    /// `previous` lends the dictionaries it has in memory, and drops the others.
    pub fn new(dir: &Path, sources: Sources, previous: Option<Vocabulary>) -> Result<Self, String> {
        let previous = previous.map(|p| p.loaded).unwrap_or_default();
        let loaded = sources
            .dictionaries
            .iter()
            .map(|tag| {
                let dictionary = match previous.iter().find(|(t, _)| t == tag) {
                    Some((_, loaded)) => loaded.clone(),
                    None => Arc::new(dictionaries::load(dir, tag)?),
                };
                Ok((tag.clone(), dictionary))
            })
            .collect::<Result<_, String>>()?;
        Ok(Self {
            sources,
            loaded,
            english: FstDictionary::curated(),
            remembered: HashMap::new(),
            slow: Duration::ZERO,
        })
    }

    pub fn sources(&self) -> &Sources {
        &self.sources
    }

    /// A new check has its own time for slow words. Those of the last one are
    /// remembered, so a file full of them gets done in a few checks.
    pub fn begin_check(&mut self) {
        self.slow = Duration::ZERO;
    }

    fn look_up(&mut self, word: &str) -> Known {
        if let Some(known) = self.remembered.get(word) {
            return *known;
        }
        let unjudged = self.slow > MAX_SLOW || word.chars().count() > MAX_LETTERS;
        let started = Instant::now();
        let known = Known {
            english: self
                .sources
                .english
                .is_some_and(|dialect| is_english(&self.english, dialect, word)),
            other: !unjudged
                && self
                    .loaded
                    .iter()
                    .any(|(_, l)| spellings(word).any(|w| l.dictionary.check(&w))),
            unjudged,
        };
        if unjudged {
            return known;
        }
        let took = started.elapsed();
        if took > SLOW {
            self.slow += took;
        }
        if self.remembered.len() >= MAX_REMEMBERED {
            self.remembered.clear();
        }
        self.remembered.insert(word.to_string(), known);
        known
    }

    pub fn knows(&mut self, word: &str) -> bool {
        let known = self.look_up(word);
        known.english || known.other
    }

    pub fn is_english(&mut self, word: &str) -> bool {
        self.look_up(word).english
    }

    /// Whether any language here is written in the letters of `word`. A Greek
    /// name in a Czech text is not a Czech word spelled wrong.
    fn can_judge(&self, word: &str) -> bool {
        word.chars().filter(|c| c.is_alphabetic()).all(|c| {
            let script = script(c);
            (script == 0 && self.sources.english.is_some())
                || self.loaded.iter().any(|(_, l)| l.scripts.contains(&script))
        })
    }

    /// The parts of `word` that are wrong, usually all of it. In
    /// `česko-slovnský` it is only the second half.
    pub fn misspelled(
        &mut self,
        prose: &Prose,
        word: &Word,
        personal: &HashSet<String>,
    ) -> Vec<Word> {
        let is_right = |word: &Word, vocabulary: &mut Self| {
            let text = &word.text;
            personal.contains(text)
                || vocabulary.knows(text)
                || (text.starts_with(char::is_uppercase) && personal.contains(&text.to_lowercase()))
                || (word.before_dot && vocabulary.knows(&format!("{text}.")))
                || !vocabulary.can_judge(text)
        };
        if is_right(word, self) {
            return Vec::new();
        }
        let Some(parts) = prose.parts(word) else {
            return match self.look_up(&word.text).unjudged {
                true => Vec::new(),
                false => vec![word.clone()],
            };
        };
        let mut wrong = Vec::new();
        for (part, before_apostrophe) in parts {
            let elided = |vocabulary: &mut Self| {
                before_apostrophe && vocabulary.knows(&format!("{}'", part.text))
            };
            if !is_right(&part, self) && !elided(self) && !self.look_up(&part.text).unjudged {
                wrong.push(part);
            }
        }
        wrong
    }

    /// What `suggest` needs, without holding on to the vocabulary meanwhile.
    pub fn suggester(&self) -> Suggester {
        Suggester {
            dictionaries: self.loaded.iter().map(|(_, l)| l.clone()).collect(),
            english: self.sources.english.map(|d| (self.english.clone(), d)),
        }
    }
}

/// A word as dictionaries may spell it: some have straight apostrophes, some
/// have typographic ones.
fn spellings(word: &str) -> impl Iterator<Item = String> {
    let apostrophes = ['\'', '\u{2019}', '\u{02BC}'];
    let variants = if word.contains(apostrophes) { 3 } else { 1 };
    (0..variants).map(move |i| match variants {
        1 => word.to_string(),
        _ => word.replace(apostrophes, &apostrophes[i].to_string()),
    })
}

/// The test Harper's own spelling rule applies.
fn is_english(dictionary: &FstDictionary, dialect: Dialect, word: &str) -> bool {
    let chars: Vec<char> = word.chars().collect();
    dictionary
        .get_word_metadata(&chars)
        .is_some_and(|meta| meta.dialects.is_dialect_enabled(dialect))
        && (dictionary.contains_exact_word(&chars)
            || dictionary.contains_exact_word(chars.normalized().as_ref())
            || dictionary.contains_exact_word(chars.normalized().to_lower().as_ref()))
}

pub struct Suggester {
    dictionaries: Vec<Arc<Loaded>>,
    english: Option<(Arc<FstDictionary>, Dialect)>,
}

impl Suggester {
    /// Likely corrections, the closest first. Takes up to a few hundred
    /// milliseconds.
    pub fn suggest(&self, word: &str) -> Vec<String> {
        let mut found: Vec<String> = Vec::new();
        for loaded in &self.dictionaries {
            let mut out = Vec::new();
            loaded.dictionary.suggest(word, &mut out);
            found.extend(out);
        }
        if let Some((dictionary, dialect)) = &self.english {
            found.extend(suggest_english(dictionary, *dialect, word));
        }
        let mut seen = HashSet::new();
        found.retain(|s| s != word && seen.insert(s.clone()));
        // Every dictionary has its best guesses first, which the stable sort
        // keeps among equals.
        found.sort_by_cached_key(|s| distance(word, s));
        // An English word far off is no help with a Czech one.
        if let Some(closest) = found.first().map(|s| distance(word, s)) {
            found.retain(|s| distance(word, s) <= closest + 1);
        }
        found.truncate(MAX_SUGGESTIONS);
        found
    }
}

fn suggest_english(dictionary: &FstDictionary, dialect: Dialect, word: &str) -> Vec<String> {
    let chars: Vec<char> = word.chars().collect();
    let capitalized = chars.first().is_some_and(|c| c.is_uppercase());
    (2..5)
        .map(|distance| {
            suggest_correct_spelling(&chars, 100, distance, dictionary)
                .into_iter()
                .filter(|s| {
                    dictionary
                        .get_word_metadata(s)
                        .is_some_and(|meta| meta.dialects.is_dialect_enabled(dialect))
                })
                .take(MAX_SUGGESTIONS)
                .map(|s| {
                    let text: String = s.iter().collect();
                    if capitalized && s.iter().skip(1).all(|c| !c.is_uppercase()) {
                        capitalize(&text)
                    } else {
                        text
                    }
                })
                .collect::<Vec<String>>()
        })
        .find(|found| !found.is_empty())
        .unwrap_or_default()
}

fn capitalize(word: &str) -> String {
    let mut chars = word.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// How many letters have to be added, removed, changed or swapped with their
/// neighbor to get from one word to the other.
fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut before_last: Vec<usize> = Vec::new();
    let mut last: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut row = vec![i];
        for j in 1..=b.len() {
            let change = usize::from(a[i - 1] != b[j - 1]);
            let mut best = (last[j] + 1).min(row[j - 1] + 1).min(last[j - 1] + change);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                best = best.min(before_last[j - 2] + 1);
            }
            row.push(best);
        }
        before_last = std::mem::replace(&mut last, row);
    }
    last[b.len()]
}

#[cfg(test)]
mod tests {
    use super::super::dictionaries::tests::{install_test, with_czech};
    use super::super::prose::{Context, Syntax, extract};
    use super::*;

    fn vocabulary(dir: &Path, tags: &[&str], english: bool) -> Vocabulary {
        let sources = Sources {
            dictionaries: tags.iter().map(|t| t.to_string()).collect(),
            english: english.then_some(Dialect::American),
        };
        Vocabulary::new(dir, sources, None).unwrap()
    }

    fn wrong(vocabulary: &mut Vocabulary, text: &str, personal: &[&str]) -> Vec<String> {
        let source: Vec<char> = text.chars().collect();
        let prose = extract(&source, Syntax::Plain, &Context { languages: &[] });
        let personal = personal.iter().map(|w| w.to_string()).collect();
        prose
            .words()
            .iter()
            .flat_map(|w| vocabulary.misspelled(&prose, w, &personal))
            .map(|w| w.text)
            .collect()
    }

    #[test]
    fn a_word_is_right_when_any_language_knows_it() {
        let dir = with_czech("any");
        let text = "Dobrá kniha je a good book, slvoo recieve";
        let mut both = vocabulary(&dir, &["cs"], true);
        assert_eq!(wrong(&mut both, text, &[]), ["slvoo", "recieve"]);
        let mut czech = vocabulary(&dir, &["cs"], false);
        assert_eq!(
            wrong(&mut czech, text, &[]),
            ["good", "book", "slvoo", "recieve"]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_the_wrong_part_of_a_compound_is_wrong() {
        let dir = with_czech("parts");
        let mut czech = vocabulary(&dir, &["cs"], false);
        assert_eq!(wrong(&mut czech, "bude-li česká-prcáe", &[]), ["prcáe"]);
        // Nothing in these is a Czech word that could be wrong.
        assert!(wrong(&mut czech, "DNA-ový l'UEFA", &[]).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_word_that_splits_in_endless_ways_does_not_hold_the_check_up() {
        let dir = with_czech("splits");
        let aff = "SET UTF-8\nCOMPOUNDFLAG Y\nCOMPOUNDMIN 2\n";
        install_test(&dir, "hu", aff, "3\nab/Y\nabab/Y\nababab/Y\n");
        let mut joined = vocabulary(&dir, &["hu"], false);
        assert_eq!(wrong(&mut joined, "abababab ababc", &[]), ["ababc"]);

        let endless = format!("{}c", "ab".repeat(40));
        let started = Instant::now();
        assert!(wrong(&mut joined, &endless, &[]).is_empty());
        assert_eq!(
            wrong(&mut joined, &format!("{endless}-ababc"), &[]),
            ["ababc"]
        );
        let took = started.elapsed();
        assert!(took.as_secs() < 5, "took {took:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn slow_words_have_their_time_and_the_next_check_goes_on() {
        let dir = with_czech("slow");
        let mut czech = vocabulary(&dir, &["cs"], false);
        czech.slow = MAX_SLOW * 2;
        assert!(wrong(&mut czech, "slvoo", &[]).is_empty());
        czech.begin_check();
        assert_eq!(wrong(&mut czech, "slvoo", &[]), ["slvoo"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_abbreviation_is_known_with_its_dot() {
        let dir = with_czech("dot");
        install_test(&dir, "sk", "SET UTF-8\n", "2\nnapr.\natď.\n");
        let mut slovak = vocabulary(&dir, &["sk"], false);
        assert_eq!(
            wrong(&mut slovak, "napr. atď., napr bez", &[]),
            ["napr", "bez"]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_personal_dictionary_counts_in_every_language() {
        let dir = with_czech("personal");
        let mut czech = vocabulary(&dir, &["cs"], false);
        assert_eq!(
            wrong(&mut czech, "xeno Xeno xylo Xylo", &["xeno", "Xylo"]),
            ["xylo"]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_in_another_alphabet_are_left_alone() {
        let dir = with_czech("script");
        let mut czech = vocabulary(&dir, &["cs"], false);
        assert!(wrong(&mut czech, "ψυχή наука", &[]).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn either_apostrophe_finds_the_word() {
        let dir = with_czech("apostrophe");
        install_test(&dir, "fr", "SET UTF-8\n", "2\naujourd'hui\nl'\n");
        install_test(&dir, "uk", "SET UTF-8\n", "1\nм’яч\n");
        let mut words = vocabulary(&dir, &["fr", "uk"], false);
        assert_eq!(
            wrong(&mut words, "aujourd’hui aujourd'hui l’xyl м'яч", &[]),
            ["xyl"]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn suggestions_come_from_all_languages_the_closest_first() {
        let dir = with_czech("suggest");
        let suggester = vocabulary(&dir, &["cs"], true).suggester();
        assert_eq!(suggester.suggest("knihha")[0], "kniha");
        assert_eq!(suggester.suggest("recieve")[0], "receive");
        assert_eq!(suggester.suggest("Recieve")[0], "Receive");
        let all = suggester.suggest("knihha");
        assert!(all.len() <= MAX_SUGGESTIONS);
        assert!(all.iter().all(|s| distance("knihha", s) <= 2), "{all:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn distance_counts_a_swap_as_one() {
        assert_eq!(distance("slvoo", "slovo"), 1);
        assert_eq!(distance("kniha", "knihy"), 1);
        assert_eq!(distance("", "abc"), 3);
    }
}
