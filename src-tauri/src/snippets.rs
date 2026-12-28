//! The user's own snippets: one JSON file, `<app_data>/snippets.json`.
//!
//! Checked here and not only in the webview, because the file can come from
//! somebody else: snippets are shared as exported files, and what is in one gets
//! typed into documents and shown in the interface.

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::fs_ops;

const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
const MAX_SNIPPETS: usize = 500;
const MAX_NAME_CHARS: usize = 80;
const MAX_TRIGGER_CHARS: usize = 32;
const MAX_BODY_CHARS: usize = 10_000;
/// Enough to see what is wrong with a file, in a list that still fits a panel.
const MAX_PROBLEMS: usize = 20;

static FILE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SnippetFormat {
    Latex,
    Typst,
    Markdown,
    Any,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snippet {
    /// Empty in a file made for sharing. The app that imports it gives a new one.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    pub name: String,
    /// What to type to get the snippet. Empty for one that is only picked by name.
    #[serde(default)]
    pub trigger: String,
    pub body: String,
    pub format: SnippetFormat,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SnippetFile<T> {
    snippets: Vec<T>,
}

#[derive(Debug, Default, Serialize)]
pub struct SnippetsResult {
    pub snippets: Vec<Snippet>,
    /// One line per entry that was left out, and why.
    pub problems: Vec<String>,
}

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The snippet as it is kept, or what is wrong with it.
fn checked(mut snippet: Snippet) -> Result<Snippet, String> {
    snippet.name = snippet.name.trim().to_string();
    snippet.body = snippet.body.replace("\r\n", "\n").replace('\r', "\n");
    if snippet.name.is_empty() || snippet.name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "the name must have 1 to {MAX_NAME_CHARS} characters"
        ));
    }
    if snippet.name.chars().any(char::is_control) {
        return Err("the name must be a single line of text".into());
    }
    if snippet.trigger.chars().count() > MAX_TRIGGER_CHARS {
        return Err(format!(
            "the trigger can have at most {MAX_TRIGGER_CHARS} characters"
        ));
    }
    if snippet
        .trigger
        .chars()
        .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("the trigger cannot contain spaces".into());
    }
    if snippet.body.trim().is_empty() || snippet.body.chars().count() > MAX_BODY_CHARS {
        return Err(format!(
            "the text must have 1 to {MAX_BODY_CHARS} characters"
        ));
    }
    if snippet
        .body
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err("the text contains characters that cannot be typed".into());
    }
    Ok(snippet)
}

/// Every valid snippet in `json`. One bad entry does not cost the others.
fn parse(json: &str) -> Result<SnippetsResult, String> {
    if json.len() > MAX_FILE_BYTES {
        return Err("The file is too large to hold snippets.".into());
    }
    let file: SnippetFile<serde_json::Value> =
        serde_json::from_str(json.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("The file does not hold snippets: {e}"))?;
    let mut result = SnippetsResult::default();
    let mut problem = |line: String| {
        if result.problems.len() < MAX_PROBLEMS {
            result.problems.push(line);
        }
    };
    if file.snippets.len() > MAX_SNIPPETS {
        problem(format!("Only the first {MAX_SNIPPETS} snippets were read."));
    }
    for (i, entry) in file.snippets.into_iter().take(MAX_SNIPPETS).enumerate() {
        let name = entry
            .get("name")
            .and_then(|n| n.as_str())
            .map(|n| n.chars().take(MAX_NAME_CHARS).collect::<String>());
        match serde_json::from_value::<Snippet>(entry)
            .map_err(|e| e.to_string())
            .and_then(checked)
        {
            Ok(snippet) => result.snippets.push(snippet),
            Err(reason) => problem(match name {
                Some(name) => format!("\"{name}\": {reason}."),
                None => format!("Snippet {}: {reason}.", i + 1),
            }),
        }
    }
    Ok(result)
}

/// Snippets that can be stored: each one valid, with an id of its own.
fn checked_all(snippets: Vec<Snippet>) -> Result<Vec<Snippet>, String> {
    if snippets.len() > MAX_SNIPPETS {
        return Err(format!("There can be at most {MAX_SNIPPETS} snippets."));
    }
    let mut ids = HashSet::new();
    snippets
        .into_iter()
        .map(|snippet| {
            if !valid_id(&snippet.id) || !ids.insert(snippet.id.clone()) {
                return Err(format!("\"{}\" has no id of its own.", snippet.name));
            }
            let name = snippet.name.clone();
            checked(snippet).map_err(|reason| format!("\"{name}\": {reason}."))
        })
        .collect()
}

fn read(path: &Path) -> Result<SnippetsResult, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(SnippetsResult::default()),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() {
        return Err("snippets.json is not a regular file, so it was not read.".into());
    }
    let mut result = if meta.len() > MAX_FILE_BYTES as u64 {
        SnippetsResult {
            snippets: Vec::new(),
            problems: vec!["snippets.json is too large to be read.".into()],
        }
    } else {
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        parse(&String::from_utf8_lossy(&bytes)).unwrap_or_else(|problem| SnippetsResult {
            snippets: Vec::new(),
            problems: vec![problem],
        })
    };
    let mut ids = HashSet::new();
    let mut lacking = Vec::new();
    result.snippets.retain(|snippet| {
        let own = valid_id(&snippet.id) && ids.insert(snippet.id.clone());
        if !own {
            lacking.push(format!("\"{}\": it has no id of its own.", snippet.name));
        }
        own
    });
    result.problems.extend(lacking);
    if !result.problems.is_empty() {
        // The next save writes only what could be read, so this keeps the rest.
        // Without a copy nothing may be saved, and the error says so.
        fs::copy(path, path.with_file_name("snippets.json.corrupt"))
            .map_err(|e| format!("snippets.json has errors, and no copy could be made: {e}"))?;
    }
    Ok(result)
}

fn write(path: &Path, snippets: Vec<Snippet>) -> Result<Vec<Snippet>, String> {
    if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_file()) {
        return Err("snippets.json is not a regular file, so it was not written.".into());
    }
    let file = SnippetFile {
        snippets: checked_all(snippets)?,
    };
    let json = serde_json::to_vec_pretty(&file).map_err(|e| e.to_string())?;
    if json.len() > MAX_FILE_BYTES {
        return Err("All snippets together are too large to be saved.".into());
    }
    fs_ops::atomic_write(path, &json).map_err(|e| e.to_string())?;
    Ok(file.snippets)
}

async fn with_file<T: Send + 'static>(
    app: tauri::AppHandle,
    run: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(move || {
        let path: PathBuf = app
            .path()
            .app_data_dir()
            .map_err(|_| "could not resolve app data dir".to_string())?
            .join("snippets.json");
        let _guard = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        run(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn snippets_load(app: tauri::AppHandle) -> Result<SnippetsResult, String> {
    with_file(app, read).await
}

/// Replace all snippets. Returns them as they were stored.
#[tauri::command]
pub async fn snippets_save(
    app: tauri::AppHandle,
    snippets: Vec<Snippet>,
) -> Result<Vec<Snippet>, String> {
    with_file(app, move |path| write(path, snippets)).await
}

/// What is in a file that the user picked to import. Stores nothing.
#[tauri::command]
pub async fn snippets_read_file(
    app: tauri::AppHandle,
    path: String,
) -> Result<SnippetsResult, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&path);
        if !crate::commands::user_designated_source(&app, path) {
            return Err("Choose the file with the import button.".into());
        }
        read_file(path)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_file(path: &Path) -> Result<SnippetsResult, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let json = String::from_utf8(bytes).map_err(|_| "The file does not hold snippets.")?;
    parse(&json)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = crate::test_files::root().join(format!(
            "typeward-snippets-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn snippet(id: &str, name: &str) -> Snippet {
        Snippet {
            id: id.into(),
            name: name.into(),
            trigger: "thm".into(),
            body: "\\begin{theorem}\n\t${0}\n\\end{theorem}".into(),
            format: SnippetFormat::Latex,
        }
    }

    #[test]
    fn keeps_what_was_saved() {
        let dir = temp_dir("saved");
        let path = dir.join("snippets.json");
        assert!(read(&path).unwrap().snippets.is_empty());
        let stored = write(&path, vec![snippet("a", " Theorem "), snippet("b", "B")]).unwrap();
        assert_eq!(stored[0].name, "Theorem");
        let loaded = read(&path).unwrap();
        assert_eq!(loaded.snippets, stored);
        assert!(loaded.problems.is_empty());
    }

    #[test]
    fn refuses_what_does_not_fit() {
        let with = |change: fn(&mut Snippet)| {
            let mut s = snippet("a", "A");
            change(&mut s);
            checked_all(vec![s])
        };
        assert!(with(|_| {}).is_ok());
        assert!(with(|s| s.trigger.clear()).is_ok());
        assert!(with(|s| s.name = "  ".into()).is_err());
        assert!(with(|s| s.name = "x".repeat(MAX_NAME_CHARS + 1)).is_err());
        assert!(with(|s| s.name = "two\nlines".into()).is_err());
        assert!(with(|s| s.trigger = "two words".into()).is_err());
        assert!(with(|s| s.trigger = "x".repeat(MAX_TRIGGER_CHARS + 1)).is_err());
        assert!(with(|s| s.body = "\n".into()).is_err());
        assert!(with(|s| s.body = "x".repeat(MAX_BODY_CHARS + 1)).is_err());
        assert!(with(|s| s.body = "a\u{1b}[0m".into()).is_err());
        assert!(with(|s| s.id = "../x".into()).is_err());
        assert!(checked_all(vec![snippet("a", "A"), snippet("a", "B")]).is_err());
        let many = (0..=MAX_SNIPPETS).map(|i| snippet(&i.to_string(), "A"));
        assert!(checked_all(many.collect()).is_err());
    }

    #[test]
    fn a_file_with_errors_gives_the_rest_and_is_kept() {
        let dir = temp_dir("errors");
        let path = dir.join("snippets.json");
        let text = r#"{"snippets": [
            {"id": "a", "name": "Good", "trigger": "g", "body": "x\r\ny", "format": "any"},
            {"id": "b", "name": "Script", "body": "x", "format": "any", "run": "rm"},
            {"name": "No id", "body": "x", "format": "any"},
            {"id": "c", "name": "Odd", "body": "x", "format": "word"}
        ]}"#;
        fs::write(&path, text).unwrap();
        let loaded = read(&path).unwrap();
        assert_eq!(loaded.snippets.len(), 1);
        assert_eq!(loaded.snippets[0].body, "x\ny");
        assert_eq!(loaded.problems.len(), 3);
        assert!(loaded.problems[0].starts_with("\"Script\": unknown field `run`"));

        write(&path, loaded.snippets).unwrap();
        let kept = fs::read_to_string(dir.join("snippets.json.corrupt")).unwrap();
        assert_eq!(kept, text);
        assert!(read(&path).unwrap().problems.is_empty());
    }

    #[test]
    fn an_imported_file_needs_no_ids() {
        let parsed = parse(
            "\u{feff}{\"snippets\": [{\"name\": \"A\", \"trigger\": \"a\", \"body\": \"x\", \"format\": \"typst\"}]}",
        )
        .unwrap();
        assert_eq!(parsed.snippets.len(), 1);
        assert!(parsed.problems.is_empty());
        assert!(parse("[]").is_err());
        assert!(parse("{\"snippets\": [], \"extra\": 1}").is_err());

        let path = temp_dir("picked").join("any.json");
        fs::write(&path, "{\"snippets\": []}").unwrap();
        assert!(read_file(&path).unwrap().snippets.is_empty());
        fs::write(&path, " ".repeat(MAX_FILE_BYTES + 1)).unwrap();
        assert!(read_file(&path).unwrap_err().contains("too large"));
        fs::write(&path, [0xff, 0xfe]).unwrap();
        assert!(read_file(&path).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_neither_read_nor_written() {
        let dir = temp_dir("link");
        let target = dir.join("target.json");
        fs::write(&target, "{\"snippets\": []}").unwrap();
        let path = dir.join("snippets.json");
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(read(&path).is_err());
        assert!(write(&path, vec![snippet("a", "A")]).is_err());
    }
}
