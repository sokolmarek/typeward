//! App-global checker state: the user's personal dictionary and the issues told
//! to ignore, persisted under `<app_data>/grammar/`.
//!
//! State is *not* project-scoped: a personal dictionary word or an ignored issue
//! applies everywhere, whatever the language of the document.
//!
//! Persistence is lazy-loaded on first access and write-through on every
//! mutation via `fs_ops::atomic_write`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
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

/// Where this state is kept.
pub fn grammar_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "could not resolve app data dir".to_string())?;
    Ok(dir.join("grammar"))
}

/// The bytes of a file, none when there is no such file.
fn read(path: &Path) -> Result<Vec<u8>, String> {
    match std::fs::read(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            Err(format!("could not read {name}: {e}"))
        }
        found => Ok(found.unwrap_or_default()),
    }
}

/// Populate `data` from disk once. A missing file leaves the default empty state
/// and a corrupt `ignored.json` is discarded. Any other file that cannot be read
/// is an error, because the next change would write an empty state over it.
fn ensure_loaded(dir: &Path, data: &mut GrammarData) -> Result<(), String> {
    if data.loaded {
        return Ok(());
    }
    let text = String::from_utf8(read(&dir.join("dictionary.txt"))?)
        .map_err(|_| "dictionary.txt is not in UTF-8. Save it in that encoding.".to_string())?;
    let mut words: Vec<String> = text
        .trim_start_matches('\u{FEFF}')
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    words.sort();
    words.dedup();
    data.ignored = serde_json::from_slice(&read(&dir.join("ignored.json"))?).unwrap_or_default();
    data.words = words;
    data.loaded = true;
    Ok(())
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
    /// runs. A file that cannot be read is no reason not to check at all.
    pub fn snapshot(&self, dir: &Path) -> (HashSet<String>, Ignored) {
        let mut data = self.write();
        let _ = ensure_loaded(dir, &mut data);
        (data.words.iter().cloned().collect(), data.ignored.clone())
    }

    pub fn list_words(&self, dir: &Path) -> Result<Vec<String>, String> {
        let mut data = self.write();
        ensure_loaded(dir, &mut data)?;
        Ok(data.words.clone())
    }

    /// What is on disk is what counts. A word that could not be saved would be
    /// right until the next start only, after the user was told that it failed.
    fn change_words(
        &self,
        dir: &Path,
        change: impl FnOnce(&mut Vec<String>),
    ) -> Result<(), String> {
        let mut data = self.write();
        ensure_loaded(dir, &mut data)?;
        let mut words = data.words.clone();
        change(&mut words);
        if words != data.words {
            fs_ops::atomic_write(&dir.join("dictionary.txt"), words.join("\n").as_bytes())
                .map_err(|e| e.to_string())?;
            data.words = words;
        }
        Ok(())
    }

    pub fn add_word(&self, dir: &Path, word: String) -> Result<(), String> {
        let word = validate_word(&word)?;
        self.change_words(dir, |words| {
            if !words.contains(&word) {
                words.push(word);
                words.sort();
            }
        })
    }

    pub fn remove_word(&self, dir: &Path, word: String) -> Result<(), String> {
        self.change_words(dir, |words| words.retain(|w| *w != word))
    }

    fn change_ignored(&self, dir: &Path, change: impl FnOnce(&mut Ignored)) -> Result<(), String> {
        let mut data = self.write();
        ensure_loaded(dir, &mut data)?;
        let mut ignored = data.ignored.clone();
        change(&mut ignored);
        let bytes = serde_json::to_vec(&ignored).map_err(|e| e.to_string())?;
        fs_ops::atomic_write(&dir.join("ignored.json"), &bytes).map_err(|e| e.to_string())?;
        data.ignored = ignored;
        Ok(())
    }

    pub fn ignore_hash(&self, dir: &Path, hash: u64) -> Result<(), String> {
        self.change_ignored(dir, |ignored| ignored.add(hash))
    }

    pub fn clear_ignored(&self, dir: &Path) -> Result<(), String> {
        self.change_ignored(dir, |ignored| *ignored = Ignored::default())
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::spell::dictionaries::tests::scratch;
    use super::{GrammarState, Ignored, validate_word};

    #[test]
    fn a_word_that_could_not_be_saved_is_not_learned() {
        let folder = scratch("words");
        let dir = folder.join("grammar");
        let state = GrammarState::default();
        state.add_word(&dir, "xylo".into()).unwrap();
        state.ignore_hash(&dir, 1).unwrap();

        // A file where the folder should be, so nothing can be written there.
        std::fs::rename(&dir, folder.join("away")).unwrap();
        std::fs::write(&dir, "").unwrap();
        assert!(state.add_word(&dir, "xeno".into()).is_err());
        assert!(state.remove_word(&dir, "xylo".into()).is_err());
        assert!(state.ignore_hash(&dir, 2).is_err());
        assert!(state.clear_ignored(&dir).is_err());
        assert_eq!(state.list_words(&dir).unwrap(), ["xylo"]);
        let (_, ignored) = state.snapshot(&dir);
        assert!(ignored.contains(1) && !ignored.contains(2));

        // Trying again works once the disk does.
        std::fs::remove_file(&dir).unwrap();
        state.add_word(&dir, "xeno".into()).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("dictionary.txt")).unwrap(),
            "xeno\nxylo"
        );
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_dictionary_that_cannot_be_read_is_not_overwritten() {
        let dir = scratch("unreadable-words");
        let path = dir.join("dictionary.txt");
        // "háček" saved by an old editor in Windows-1250.
        let legacy = b"h\xE1\xE8ek\nxylo";
        std::fs::write(&path, legacy).unwrap();
        let state = GrammarState::default();
        assert!(state.add_word(&dir, "xeno".into()).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), legacy);
        // The check itself goes on without it.
        assert!(state.snapshot(&dir).0.is_empty());

        // Notepad starts a file with a byte order mark.
        std::fs::write(&path, "\u{FEFF}háček\r\nxylo\r\n").unwrap();
        assert_eq!(state.list_words(&dir).unwrap(), ["háček", "xylo"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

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
