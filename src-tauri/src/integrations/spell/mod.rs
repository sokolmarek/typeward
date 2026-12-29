//! Spelling in the languages people write in, without a network: which language
//! a document is in, which of its characters are prose, and Hunspell dictionaries
//! to look the words up in. `grammar` puts the pieces together.

use std::path::Path;

use tauri::{AppHandle, State};

use self::dictionaries::DictionaryEntry;
use super::grammar::{CheckerState, dictionaries_dir};

pub mod dictionaries;
pub mod document;
pub mod languages;
pub mod prose;
pub mod vocabulary;

#[tauri::command]
pub async fn spell_dictionaries(app: AppHandle) -> Result<Vec<DictionaryEntry>, String> {
    let dir = dictionaries_dir(&app)?;
    tokio::task::spawn_blocking(move || dictionaries::list(&dir))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn spell_download_dictionary(
    app: AppHandle,
    checker: State<'_, CheckerState>,
    id: String,
) -> Result<(), String> {
    dictionaries::download(dictionaries_dir(&app)?, &id).await?;
    let checker = checker.inner().clone();
    // Waits for a check that is running.
    tokio::task::spawn_blocking(move || checker.forget_dictionaries())
        .await
        .map_err(|e| e.to_string())
}

/// Import a dictionary from the user's disk by either of its two files. The other
/// one is found next to it, so only the picked path has to be vouched for: a
/// webview cannot make this read a path of its own choosing, and what it reads is
/// kept only if it is a dictionary. Returns the language it is for.
#[tauri::command]
pub async fn spell_import_dictionary(
    app: AppHandle,
    checker: State<'_, CheckerState>,
    path: String,
) -> Result<String, String> {
    let checker = checker.inner().clone();
    tokio::task::spawn_blocking(move || {
        let picked = Path::new(&path);
        if !crate::commands::user_designated_source(&app, picked) {
            return Err("choose the file in the file dialog".to_string());
        }
        let tag = dictionaries::import(&dictionaries_dir(&app)?, picked)?;
        checker.forget_dictionaries();
        Ok(tag)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn spell_remove_dictionary(
    app: AppHandle,
    checker: State<'_, CheckerState>,
    id: String,
) -> Result<(), String> {
    let checker = checker.inner().clone();
    tokio::task::spawn_blocking(move || {
        dictionaries::remove(&dictionaries_dir(&app)?, &id)?;
        checker.forget_dictionaries();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Corrections for a word the last check did not know. They take up to a few
/// hundred milliseconds, so they are looked for when somebody asks.
#[tauri::command]
pub async fn spell_suggest(
    checker: State<'_, CheckerState>,
    word: String,
) -> Result<Vec<String>, String> {
    let checker = checker.inner().clone();
    if word.chars().count() > vocabulary::MAX_LETTERS {
        return Ok(Vec::new());
    }
    tokio::task::spawn_blocking(move || {
        checker
            .suggester()
            .map(|s| s.suggest(&word))
            .unwrap_or_default()
    })
    .await
    .map_err(|e| e.to_string())
}
