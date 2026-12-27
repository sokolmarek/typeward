//! App-global checker state: the user's personal dictionary and the issues told
//! to ignore, persisted under `<app_data>/grammar/`.
//!
//! State is *not* project-scoped: a personal dictionary word or an ignored issue
//! applies everywhere, whatever the language of the document.
//!
//! Persistence is lazy-loaded on first access and write-through on every
//! mutation via `fs_ops::atomic_write`.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::fs_ops;

/// The issues not to report again, by their hash.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Ignored {
    context_hashes: HashSet<u64>,
}

impl Ignored {
    pub fn add(&mut self, hash: u64) {
        self.context_hashes.insert(hash);
    }

    pub fn contains(&self, hash: u64) -> bool {
        self.context_hashes.contains(&hash)
    }
}

/// Cloneable (the state is behind an `Arc`) so the commands can move a handle
/// into `spawn_blocking` — the mutations fsync, which must not run on the main
/// thread. Every clone shares the one lock.
#[derive(Default, Clone)]
pub struct GrammarState {
    inner: Arc<RwLock<GrammarData>>,
}

#[derive(Default)]
struct GrammarData {
    loaded: bool,
    words: Vec<String>,
    ignored: Ignored,
}

fn grammar_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "could not resolve app data dir".to_string())?;
    Ok(dir.join("grammar"))
}

/// Populate `data` from disk once. A missing file leaves the default empty
/// state; a corrupt `ignored.json` is discarded rather than wedging grammar.
fn ensure_loaded(app: &AppHandle, data: &mut GrammarData) -> Result<(), String> {
    if data.loaded {
        return Ok(());
    }
    let dir = grammar_dir(app)?;

    if let Ok(text) = std::fs::read_to_string(dir.join("dictionary.txt")) {
        let mut words: Vec<String> = text
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect();
        words.sort();
        words.dedup();
        data.words = words;
    }

    if let Ok(bytes) = std::fs::read(dir.join("ignored.json"))
        && let Ok(ignored) = serde_json::from_slice::<Ignored>(&bytes)
    {
        data.ignored = ignored;
    }

    data.loaded = true;
    Ok(())
}

fn write_words(app: &AppHandle, words: &[String]) -> Result<(), String> {
    let path = grammar_dir(app)?.join("dictionary.txt");
    fs_ops::atomic_write(&path, words.join("\n").as_bytes()).map_err(|e| e.to_string())
}

fn write_ignored(app: &AppHandle, ignored: &Ignored) -> Result<(), String> {
    let path = grammar_dir(app)?.join("ignored.json");
    let bytes = serde_json::to_vec(ignored).map_err(|e| e.to_string())?;
    fs_ops::atomic_write(&path, &bytes).map_err(|e| e.to_string())
}

/// A personal-dictionary word must be a single non-empty token of at most 64
/// characters. Text is checked word by word, so whitespace could never match,
/// and a line break would end up as another entry of `dictionary.txt`.
fn validate_word(raw: &str) -> Result<String, String> {
    let word = raw.trim();
    if word.is_empty() {
        return Err("word cannot be empty".to_string());
    }
    if word.chars().count() > 64 {
        return Err("word too long (max 64 characters)".to_string());
    }
    if word.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("word must be a single token with no whitespace".to_string());
    }
    Ok(word.to_string())
}

impl GrammarState {
    fn write(&self) -> std::sync::RwLockWriteGuard<'_, GrammarData> {
        self.inner.write().unwrap_or_else(|e| e.into_inner())
    }

    /// What one check needs. Cloned out, so that the lock is not held while it
    /// runs.
    pub fn snapshot(&self, app: &AppHandle) -> Result<(HashSet<String>, Ignored), String> {
        let mut data = self.write();
        ensure_loaded(app, &mut data)?;
        Ok((data.words.iter().cloned().collect(), data.ignored.clone()))
    }

    pub fn list_words(&self, app: &AppHandle) -> Result<Vec<String>, String> {
        let mut data = self.write();
        ensure_loaded(app, &mut data)?;
        Ok(data.words.clone())
    }

    pub fn add_word(&self, app: &AppHandle, word: String) -> Result<(), String> {
        let word = validate_word(&word)?;
        let mut data = self.write();
        ensure_loaded(app, &mut data)?;
        if !data.words.iter().any(|w| w == &word) {
            data.words.push(word);
            data.words.sort();
            write_words(app, &data.words)?;
        }
        Ok(())
    }

    pub fn remove_word(&self, app: &AppHandle, word: String) -> Result<(), String> {
        let mut data = self.write();
        ensure_loaded(app, &mut data)?;
        let before = data.words.len();
        data.words.retain(|w| w != &word);
        if data.words.len() != before {
            write_words(app, &data.words)?;
        }
        Ok(())
    }

    pub fn ignore_hash(&self, app: &AppHandle, hash: u64) -> Result<(), String> {
        let mut data = self.write();
        ensure_loaded(app, &mut data)?;
        data.ignored.add(hash);
        write_ignored(app, &data.ignored)?;
        Ok(())
    }

    pub fn clear_ignored(&self, app: &AppHandle) -> Result<(), String> {
        let mut data = self.write();
        // Load first. Setting `loaded = true` without reading disk would make
        // every later `ensure_loaded` a no-op over an empty `words`, and the
        // next `add_word` would then persist a one-word file over the user's
        // whole personal dictionary.
        ensure_loaded(app, &mut data)?;
        data.ignored = Ignored::default();
        write_ignored(app, &data.ignored)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{Ignored, validate_word};

    #[test]
    fn issues_ignored_by_earlier_versions_stay_ignored() {
        let ignored: Ignored =
            serde_json::from_str(r#"{"context_hashes":[17452300983542194337]}"#).unwrap();
        assert!(ignored.contains(17_452_300_983_542_194_337));
    }

    #[test]
    fn validate_word_accepts_hyphen_and_apostrophe() {
        assert_eq!(validate_word("  well-known  ").unwrap(), "well-known");
        assert_eq!(validate_word("O'Brien").unwrap(), "O'Brien");
    }

    #[test]
    fn validate_word_rejects_empty_multiword_and_overlong() {
        assert!(validate_word("   ").is_err());
        assert!(validate_word("two words").is_err());
        assert!(validate_word(&"x".repeat(65)).is_err());
        assert!(validate_word("bad\nword").is_err());
    }
}
