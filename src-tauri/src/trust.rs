//! Per-machine trust store for the two ways a LaTeX project can run programs of
//! its own choosing during a compile: shell-escape (`\write18`) and a
//! `latexmkrc`, which latexmk executes as Perl. Both are opt-in per project AND
//! recorded OUTSIDE the project (a cloned project.json can't grant itself).
//! Analogous to VS Code's workspace trust. Keyed by canonical root path.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::fs_ops;
use crate::project;

/// What a grant covers. Separate decisions: approving a document that needs
/// `minted` says nothing about the Perl in a `latexmkrc` next to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TrustKind {
    ShellEscape,
    Latexmkrc,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct TrustStore {
    #[serde(default)]
    version: u32,
    /// Shell-escape decisions. The key predates the second kind, so it keeps
    /// its name: existing files must go on working.
    #[serde(default)]
    entries: HashMap<String, String>, // canonical root -> "granted" | "denied"
    #[serde(default)]
    latexmkrc: HashMap<String, String>,
}

impl TrustStore {
    fn entries(&self, kind: TrustKind) -> &HashMap<String, String> {
        match kind {
            TrustKind::ShellEscape => &self.entries,
            TrustKind::Latexmkrc => &self.latexmkrc,
        }
    }

    fn entries_mut(&mut self, kind: TrustKind) -> &mut HashMap<String, String> {
        match kind {
            TrustKind::ShellEscape => &mut self.entries,
            TrustKind::Latexmkrc => &mut self.latexmkrc,
        }
    }
}

/// Serializes the read-modify-write of the store file, so two decisions made at
/// once cannot drop one another.
static STORE_LOCK: Mutex<()> = Mutex::new(());

fn trust_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("shell-escape-trust.json"))
}

fn read_store(path: &Path) -> std::io::Result<TrustStore> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(TrustStore::default()),
        Err(e) => Err(e),
    }
}

/// For lookups: a store that cannot be read grants nothing.
fn load(path: &Path) -> TrustStore {
    read_store(path).unwrap_or_default()
}

/// Apply `change` to the store on disk; it is rewritten only when `change`
/// reports that it changed something.
fn update(path: &Path, change: impl FnOnce(&mut TrustStore) -> bool) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // Not `load`: writing after a failed read would drop every other decision.
    let mut store = read_store(path).map_err(|e| e.to_string())?;
    if !change(&mut store) {
        return Ok(());
    }
    let json = serde_json::to_vec_pretty(&store).map_err(|e| e.to_string())?;
    fs_ops::atomic_write(path, &json).map_err(|e| e.to_string())
}

fn canon(root: &Path) -> String {
    root.canonicalize()
        .unwrap_or_else(|_| root.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn stored(path: &Path, kind: TrustKind, key: &str) -> Option<String> {
    load(path).entries(kind).get(key).cloned()
}

fn clear_denial(path: &Path, kind: TrustKind, key: &str) -> Result<(), String> {
    update(path, |store| {
        let entries = store.entries_mut(kind);
        let denied = entries.get(key).is_some_and(|v| v == "denied");
        if denied {
            entries.remove(key);
        }
        denied
    })
}

/// Record a decision and return the effective one. `confirm` raises the OS
/// dialog and runs without the store lock held.
fn decide(
    path: &Path,
    kind: TrustKind,
    key: &str,
    grant: bool,
    confirm: impl FnOnce() -> bool,
) -> Result<&'static str, String> {
    if grant && stored(path, kind, key).is_some_and(|v| v == "denied") {
        return Ok("denied");
    }
    let effective = if grant && confirm() {
        "granted"
    } else {
        "denied"
    };
    update(path, |store| {
        store
            .entries_mut(kind)
            .insert(key.to_string(), effective.to_string());
        true
    })?;
    Ok(effective)
}

fn forget_key(path: &Path, key: &str) -> Result<(), String> {
    update(path, |store| {
        let shell = store.entries.remove(key).is_some();
        let rc = store.latexmkrc.remove(key).is_some();
        shell || rc
    })
}

/// True when this project's canonical root has a `granted` entry of this kind.
pub fn is_granted(app: &tauri::AppHandle, root: &Path, kind: TrustKind) -> bool {
    trust_path(app)
        .and_then(|path| stored(&path, kind, &canon(root)))
        .is_some_and(|v| v == "granted")
}

/// Drop every decision recorded for this folder. Trust belongs to the project
/// the user looked at, not to the path, so this runs whenever the content at a
/// path is replaced: before a project is deleted, and after one is created,
/// duplicated, cloned or imported there.
pub fn forget(app: &tauri::AppHandle, root: &Path) {
    let Some(path) = trust_path(app) else {
        return;
    };
    if let Err(e) = forget_key(&path, &canon(root)) {
        eprintln!(
            "[trust] could not clear approvals for {}: {e}",
            root.display()
        );
    }
}

#[tauri::command]
pub async fn trust_get(
    app: tauri::AppHandle,
    project_root: String,
    kind: TrustKind,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(|e| e.to_string())?;
        Ok(trust_path(&app).and_then(|path| stored(&path, kind, &canon(root))))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Clear a stored DENIAL so the trust prompt can run again. A stored grant is
/// left untouched: revoking a grant stays an explicit `trust_set(.., "denied")`.
#[tauri::command]
pub async fn trust_clear_denial(
    app: tauri::AppHandle,
    project_root: String,
    kind: TrustKind,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(|e| e.to_string())?;
        let path = trust_path(&app).ok_or_else(|| "no app data dir".to_string())?;
        clear_denial(&path, kind, &canon(root))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Record a trust decision. Returns the EFFECTIVE decision, which is not always
/// the requested one.
///
/// Granting is the dangerous direction (it lets project content run programs
/// during compile), so the confirmation cannot live in the renderer: under the
/// app's own threat model (webview XSS == arbitrary IPC) a compromised frontend
/// would simply skip its own dialog and call this with "granted". The prompt is
/// therefore raised here, by the OS, where the renderer cannot fabricate or
/// answer it.
///
/// Declining is remembered as "denied", and a stored denial answers later grant
/// requests without a dialog, so a refused project does not ask again on every
/// compile. `trust_clear_denial` is the way back.
///
/// Denying/revoking needs no confirmation: it only ever removes authority.
#[tauri::command]
pub async fn trust_set(
    app: tauri::AppHandle,
    project_root: String,
    kind: TrustKind,
    grant: String,
) -> Result<String, String> {
    if grant != "granted" && grant != "denied" {
        return Err("grant must be 'granted' or 'denied'".into());
    }
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(|e| e.to_string())?;
        let path = trust_path(&app).ok_or_else(|| "no app data dir".to_string())?;
        // Already inside spawn_blocking, which is where the plugin's blocking
        // dialog API must run (it parks the thread on the OS dialog).
        decide(&path, kind, &canon(root), grant == "granted", || {
            confirm(&app, root, kind)
        })
        .map(str::to_string)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Native OS confirmation for a grant. Must not be called from the main thread:
/// `blocking_show` parks until the user answers.
fn confirm(app: &tauri::AppHandle, root: &Path, kind: TrustKind) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned());
    let (title, message, allow) = match kind {
        TrustKind::ShellEscape => (
            "Allow shell-escape?",
            format!(
                "\"{name}\" requests shell-escape, which lets the document run arbitrary programs on this machine during compile.\n\nOnly allow this for projects you trust."
            ),
            "Allow shell-escape",
        ),
        TrustKind::Latexmkrc => (
            "Allow this project's latexmkrc?",
            format!(
                "\"{name}\" contains a latexmkrc file. latexmk runs the code in that file on this machine every time you compile.\n\nOnly allow this for projects you trust."
            ),
            "Allow latexmkrc",
        ),
    };
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            allow.into(),
            "Keep blocked".into(),
        ))
        .blocking_show()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn store_file(tag: &str) -> PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "typeward-trust-{tag}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("shell-escape-trust.json")
    }

    #[test]
    fn a_store_written_before_the_second_kind_keeps_its_grants() {
        let file = store_file("old");
        std::fs::write(
            &file,
            br#"{"version":0,"entries":{"/p":"granted","/q":"denied"}}"#,
        )
        .unwrap();
        assert_eq!(
            stored(&file, TrustKind::ShellEscape, "/p").as_deref(),
            Some("granted")
        );
        assert_eq!(stored(&file, TrustKind::Latexmkrc, "/p"), None);

        decide(&file, TrustKind::Latexmkrc, "/p", true, || true).unwrap();
        assert_eq!(
            stored(&file, TrustKind::ShellEscape, "/p").as_deref(),
            Some("granted")
        );
        assert_eq!(
            stored(&file, TrustKind::ShellEscape, "/q").as_deref(),
            Some("denied")
        );
    }

    #[test]
    fn a_shell_escape_grant_does_not_allow_the_rc_file() {
        let file = store_file("kinds");
        decide(&file, TrustKind::ShellEscape, "/p", true, || true).unwrap();
        assert_eq!(stored(&file, TrustKind::Latexmkrc, "/p"), None);
    }

    #[test]
    fn a_remembered_refusal_answers_without_asking_again() {
        let file = store_file("denied");
        let first = decide(&file, TrustKind::ShellEscape, "/p", true, || false).unwrap();
        assert_eq!(first, "denied");
        let second = decide(&file, TrustKind::ShellEscape, "/p", true, || {
            panic!("a stored refusal must not raise the dialog")
        })
        .unwrap();
        assert_eq!(second, "denied");

        // The menu's re-approve path clears the refusal first, then asks.
        clear_denial(&file, TrustKind::ShellEscape, "/p").unwrap();
        let third = decide(&file, TrustKind::ShellEscape, "/p", true, || true).unwrap();
        assert_eq!(third, "granted");
    }

    #[test]
    fn clearing_a_denial_leaves_a_grant_alone() {
        let file = store_file("clear");
        decide(&file, TrustKind::Latexmkrc, "/p", true, || true).unwrap();
        clear_denial(&file, TrustKind::Latexmkrc, "/p").unwrap();
        assert_eq!(
            stored(&file, TrustKind::Latexmkrc, "/p").as_deref(),
            Some("granted")
        );
    }

    #[test]
    fn revoking_needs_no_dialog() {
        let file = store_file("revoke");
        decide(&file, TrustKind::ShellEscape, "/p", true, || true).unwrap();
        let after = decide(&file, TrustKind::ShellEscape, "/p", false, || {
            panic!("removing authority must not ask")
        })
        .unwrap();
        assert_eq!(after, "denied");
    }

    #[test]
    fn forgetting_a_project_clears_both_kinds_and_only_that_project() {
        let file = store_file("forget");
        for key in ["/p", "/other"] {
            decide(&file, TrustKind::ShellEscape, key, true, || true).unwrap();
            decide(&file, TrustKind::Latexmkrc, key, true, || true).unwrap();
        }
        forget_key(&file, "/p").unwrap();
        for kind in [TrustKind::ShellEscape, TrustKind::Latexmkrc] {
            assert_eq!(stored(&file, kind, "/p"), None);
            assert_eq!(stored(&file, kind, "/other").as_deref(), Some("granted"));
        }
    }

    #[test]
    fn decisions_made_at_the_same_time_are_all_kept() {
        let file = store_file("race");
        std::thread::scope(|s| {
            for i in 0..12 {
                let file = &file;
                s.spawn(move || {
                    decide(
                        file,
                        TrustKind::ShellEscape,
                        &format!("/p{i}"),
                        true,
                        || true,
                    )
                    .unwrap();
                });
            }
        });
        assert_eq!(load(&file).entries.len(), 12);
    }
}
