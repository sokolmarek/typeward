//! Unified file watcher service. One Rust `notify` watcher per project root;
//! typed events are emitted on a single channel that all frontend consumers
//! (preview, file tree, editor buffers, build system) subscribe to.
//!
//! Wire shape:
//!   watch_project { project_id, root } -> {}        (invoke)
//!   unwatch_project { project_id } -> {}            (invoke)
//!   `watcher:<project_id>:event` events             (emit -> frontend)
//!
//! Phase 1 v0 emits the raw notify event kinds. A higher-level classifier
//! (compile-output / external-edit / generated-file / branch-switch) will
//! sit on top of this stream once the build pipeline is fleshed out.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify::{Config, Event, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use thiserror::Error;
use tokio::sync::mpsc;

use crate::panic_guard::contain;

#[derive(Debug, Default)]
pub struct WatcherManager {
    watchers: Mutex<HashMap<String, RecommendedWatcher>>,
}

#[derive(Debug, Error)]
pub enum WatcherError {
    #[error("watch error: {0}")]
    Watch(String),
    #[error("project not watched: {0}")]
    NotWatched(String),
}

impl From<notify::Error> for WatcherError {
    fn from(e: notify::Error) -> Self {
        WatcherError::Watch(e.to_string())
    }
}

#[derive(Debug, Deserialize)]
pub struct WatchArgs {
    #[serde(rename = "projectId")]
    pub project_id: String,
    pub root: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WatcherEvent {
    pub kind: String,
    pub paths: Vec<String>,
    /// The project's review shards changed on disk. Carried as a flag rather
    /// than as a path because the sidecar is filtered out of `paths` on
    /// purpose (it must never wake the FileTree), yet a shard write is the one
    /// piece of sidecar churn the app has to react to: in a folder-synced
    /// project it is a collaborator's comment arriving.
    pub reviews_changed: bool,
}

#[tauri::command]
pub async fn watch_project(
    app: AppHandle,
    manager: State<'_, WatcherManager>,
    args: WatchArgs,
) -> Result<(), String> {
    // Runs inside the async command so the runtime context is present for the
    // `tokio::spawn` the impl performs; the impl itself has no `.await`.
    contain(async { watch_project_impl(&app, &manager, args).map_err(|e| e.to_string()) }).await
}

fn watch_project_impl(
    app: &AppHandle,
    manager: &WatcherManager,
    args: WatchArgs,
) -> Result<(), WatcherError> {
    let project_id = args.project_id;
    let root_path = PathBuf::from(&args.root);
    // Gate to opened projects (see project.rs) — XSS must not be able to watch
    // arbitrary directories and exfiltrate filesystem activity.
    if !crate::project::is_registered_root(&root_path) {
        return Err(WatcherError::Watch(format!(
            "not an opened project root: {}",
            args.root
        )));
    }

    // notify uses synchronous callbacks; we hop onto a tokio mpsc to bridge
    // to the async Tauri emit.
    let (tx, mut rx) = mpsc::unbounded_channel::<Event>();
    // Only changes. The default also reports that something was opened, and on
    // Linux and Android the frontend opens the folder to list it: every event
    // would lead to the next one for as long as the project is open.
    let config = Config::default().with_event_kinds(EventKindMask::CORE);
    let on_event = move |res: notify::Result<Event>| {
        match res {
            Ok(ev) => {
                let _ = tx.send(ev);
            }
            // Backend errors used to be dropped silently. An inotify watch-limit
            // failure means files created in new subdirectories never appear
            // until the project is reopened, with nothing to explain it — so at
            // least say so, and force a refresh: the frontend re-reads the tree
            // on any event, which is the recovery for a missed one.
            Err(e) => {
                eprintln!("[watcher] backend error: {e}");
                let _ = tx.send(
                    Event::new(notify::EventKind::Other).set_flag(notify::event::Flag::Rescan),
                );
            }
        }
    };
    let mut watcher = RecommendedWatcher::new(on_event, config)?;
    watcher.watch(&root_path, RecursiveMode::Recursive)?;

    let event_name = format!("watcher:{}:event", project_id);
    let emit_app = app.clone();
    let log_id = project_id.clone();
    tokio::spawn(async move {
        // Coalesce bursts: a single compile writes aux/log/fls/synctex/pdf in
        // one go (10+ raw events). Without this each one drives a separate
        // emit -> fsVersion bump -> FileTree refetch of every expanded dir.
        // We also drop internal-state churn (.typeward/, .git/) at the source
        // so autosave snapshots never wake the tree.
        loop {
            let first = match rx.recv().await {
                Some(e) => e,
                None => break,
            };
            let burst_started = tokio::time::Instant::now();
            let mut events = vec![first];
            let mut closed = false;
            loop {
                // Bound the burst two ways. Quiet-gap-only coalescing never
                // flushes while events keep arriving under the window — an
                // external `latexmk -pvc`, a logger appending to a project file,
                // or a long download into the folder would hold the tree stale
                // indefinitely while `events` grew without limit.
                if events.len() >= MAX_COALESCED_EVENTS
                    || burst_started.elapsed() >= MAX_COALESCE_WINDOW
                {
                    break;
                }
                match tokio::time::timeout(COALESCE_WINDOW, rx.recv()).await {
                    Ok(Some(e)) => events.push(e),
                    Ok(None) => {
                        closed = true;
                        break;
                    }
                    Err(_) => break, // quiet gap — flush the burst
                }
            }

            if let Some(payload) = summarize(&events, &root_path)
                && let Err(e) = emit_app.emit_to(crate::ipc_guard::MAIN_LABEL, &event_name, payload)
            {
                eprintln!("[watcher:{}] emit failed: {}", log_id, e);
            }
            if closed {
                break;
            }
        }
    });

    let mut watchers = manager.watchers.lock().unwrap_or_else(|e| e.into_inner());
    // Replacing an existing watcher drops the old one, which detaches it.
    watchers.insert(project_id, watcher);
    Ok(())
}

/// What one burst of events tells the frontend, or `None` when all of it was
/// internal churn.
fn summarize(events: &[Event], root: &Path) -> Option<WatcherEvent> {
    let mut seen = std::collections::HashSet::new();
    let mut paths: Vec<String> = Vec::new();
    let mut kind = String::from("any");
    let mut needs_rescan = false;
    let mut reviews_changed = false;
    for ev in events {
        needs_rescan |= ev.need_rescan();
        if matches!(ev.kind, EventKind::Access(_)) {
            continue;
        }
        kind = classify(&ev.kind);
        for p in &ev.paths {
            let s = p.to_string_lossy().into_owned();
            if is_internal_path(&s) {
                reviews_changed |= is_review_shard_path(&s);
                continue;
            }
            if seen.insert(s.clone()) {
                paths.push(s);
            }
        }
    }
    // "You missed events, rescan" (a full queue after a git checkout, a large
    // copy or an unzip) comes without a path, often between events that have
    // one. Naming the root is how the frontend hears that the other paths are
    // not the whole story.
    if needs_rescan {
        paths.push(root.to_string_lossy().into_owned());
        kind = String::from("any");
    }
    (!paths.is_empty() || reviews_changed).then_some(WatcherEvent {
        kind,
        paths,
        reviews_changed,
    })
}

#[tauri::command]
pub fn unwatch_project(
    manager: State<'_, WatcherManager>,
    project_id: String,
) -> Result<(), String> {
    let mut watchers = manager.watchers.lock().unwrap_or_else(|e| e.into_inner());
    if watchers.remove(&project_id).is_some() {
        Ok(())
    } else {
        Err(WatcherError::NotWatched(project_id).to_string())
    }
}

const COALESCE_WINDOW: Duration = Duration::from_millis(150);

/// Hard ceilings on one coalesced burst, so a process writing into the project
/// faster than [`COALESCE_WINDOW`] can't starve emits forever (stale tree) while
/// the pending-event vector grows without bound.
const MAX_COALESCE_WINDOW: Duration = Duration::from_secs(1);
const MAX_COALESCED_EVENTS: usize = 512;

/// True for paths under Typeward's own sidecar (`.typeward/`) or VCS metadata
/// (`.git/`) — churn the FileTree never needs to react to, and the source of
/// the autosave feedback loop. Compile artifacts (aux/log/synctex/...) are
/// dropped for the same reason: one latexmk pass otherwise turns into a
/// FileTree refetch + whole-project TODO rescan storm. The PDF itself still
/// passes (it is user-visible state, and its reload is driven by the compile
/// result, not the watcher).
fn is_internal_path(path: &str) -> bool {
    let norm = path.replace('\\', "/");
    if norm.contains("/.typeward/")
        || norm.contains("/.git/")
        || norm.ends_with("/.typeward")
        || norm.ends_with("/.git")
    {
        return true;
    }
    let name = norm.rsplit('/').next().unwrap_or(&norm);
    crate::integrations::templates::is_build_artifact(name)
}

/// True for a write inside `<project>/.typeward/reviews/`. Still "internal" as
/// far as [`is_internal_path`] and the FileTree are concerned; this only
/// distinguishes the one sidecar the review store has to re-read.
fn is_review_shard_path(path: &str) -> bool {
    path.replace('\\', "/").contains("/.typeward/reviews/")
}

fn classify(kind: &EventKind) -> String {
    match kind {
        EventKind::Create(_) => "create".into(),
        EventKind::Modify(_) => "modify".into(),
        EventKind::Remove(_) => "remove".into(),
        EventKind::Access(_) => "access".into(),
        EventKind::Other => "other".into(),
        EventKind::Any => "any".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::ModifyKind;

    #[test]
    fn is_internal_path_flags_sidecar_and_vcs_churn() {
        // The autosave feedback loop and .git churn must be dropped at the source
        // (forward slashes and Windows backslashes both).
        assert!(is_internal_path(
            "/home/u/proj/.typeward/snapshots/main.tex.snap"
        ));
        assert!(is_internal_path("C:\\Users\\u\\proj\\.git\\index"));
        assert!(is_internal_path(
            "C:\\Users\\u\\proj\\.typeward\\build\\main.pdf"
        ));
        assert!(is_internal_path("/proj/.typeward"));
        assert!(is_internal_path("/proj/.git"));
    }

    #[test]
    fn is_internal_path_passes_normal_project_files() {
        assert!(!is_internal_path("/home/u/proj/main.tex"));
        assert!(!is_internal_path("/home/u/proj/chapters/intro.tex"));
        assert!(!is_internal_path("C:\\Users\\u\\proj\\figures\\plot.png"));
        // A file whose name merely starts with .typeward is not the sidecar dir.
        assert!(!is_internal_path("/proj/.typeward-notes.txt"));
        assert!(!is_internal_path("/proj/mygit/config"));
    }

    #[test]
    fn review_shard_writes_are_internal_but_still_recognized() {
        // Both must hold: the FileTree never sees the sidecar, and the review
        // store still learns that a collaborator's shard landed.
        for p in [
            "/home/u/proj/.typeward/reviews/V1StGXR8Z5jdHi6BmyT8x.json",
            "C:\\Users\\u\\proj\\.typeward\\reviews\\aBcDeF.json",
        ] {
            assert!(is_internal_path(p), "{p} must stay out of the tree");
            assert!(is_review_shard_path(p), "{p} must wake the review store");
        }
        // Other sidecar churn must NOT wake it, or autosave becomes a reload loop.
        for p in [
            "/home/u/proj/.typeward/snapshots/main.tex.snap",
            "/home/u/proj/.typeward/build/main.pdf",
            "/home/u/proj/reviews/notes.tex",
        ] {
            assert!(
                !is_review_shard_path(p),
                "{p} must not wake the review store"
            );
        }
    }

    #[test]
    fn is_internal_path_drops_compile_artifact_churn() {
        // One latexmk pass writes aux/log/fls/fdb/synctex next to the root —
        // none of it may reach the frontend as FileTree churn.
        assert!(is_internal_path("/home/u/proj/main.aux"));
        assert!(is_internal_path("C:\\Users\\u\\proj\\main.fdb_latexmk"));
        assert!(is_internal_path("/home/u/proj/main.synctex.gz"));
        assert!(is_internal_path("/home/u/proj/main.synctex(busy)"));
        assert!(is_internal_path("/home/u/proj/chapters/ch010.aux"));
        // The PDF is user-visible output, not churn.
        assert!(!is_internal_path("/home/u/proj/main.pdf"));
        // Sources whose extension merely contains an artifact string pass.
        assert!(!is_internal_path("/home/u/proj/notes.tex"));
        assert!(!is_internal_path("/home/u/proj/data.auxiliary"));
    }

    #[test]
    fn a_missed_event_names_the_root_among_other_paths_too() {
        let root = Path::new("/proj");
        let changed =
            |path: &str| Event::new(EventKind::Modify(ModifyKind::Any)).add_path(path.into());
        let rescan = || Event::new(EventKind::Other).set_flag(notify::event::Flag::Rescan);
        let paths = |events: &[Event]| summarize(events, root).map(|e| e.paths);

        assert_eq!(
            paths(&[changed("/proj/a.tex"), changed("/proj/a.tex")]),
            Some(vec!["/proj/a.tex".to_string()])
        );
        assert_eq!(
            paths(&[changed("/proj/a.tex"), rescan(), changed("/proj/b.tex")]),
            Some(vec![
                "/proj/a.tex".to_string(),
                "/proj/b.tex".to_string(),
                "/proj".to_string()
            ])
        );
        assert_eq!(paths(&[rescan()]), Some(vec!["/proj".to_string()]));
        assert_eq!(paths(&[changed("/proj/.git/index")]), None);
    }

    #[test]
    fn reading_the_project_is_not_a_change() {
        use notify::event::{AccessKind, AccessMode};
        let root = Path::new("/proj");
        let opened = || {
            Event::new(EventKind::Access(AccessKind::Open(AccessMode::Any)))
                .add_path("/proj".into())
        };
        assert!(summarize(&[opened(), opened()], root).is_none());

        let changed = Event::new(EventKind::Modify(ModifyKind::Any)).add_path("/proj/a.tex".into());
        let told = summarize(&[changed, opened()], root).unwrap();
        assert_eq!(told.paths, ["/proj/a.tex"]);
        assert_eq!(told.kind, "modify");
    }

    /// The loop that `EventKindMask::CORE` prevents, on the systems that report
    /// an open at all. Not on macOS, where an earlier change can be told late.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn listing_a_watched_folder_reports_nothing() {
        let dir = crate::test_files::root().join(format!("typeward-watch-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("main.tex"), "text").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let config = Config::default().with_event_kinds(EventKindMask::CORE);
        let mut watcher = RecommendedWatcher::new(tx, config).unwrap();
        watcher.watch(&dir, RecursiveMode::Recursive).unwrap();
        // What the system still reports about the file made above.
        while rx.recv_timeout(Duration::from_millis(500)).is_ok() {}

        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::read(dir.join("main.tex")).unwrap();
        assert!(rx.recv_timeout(Duration::from_millis(500)).is_err());

        std::fs::write(dir.join("main.tex"), "other text").unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(5)).is_ok());
        drop(watcher);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classify_maps_event_kinds() {
        use notify::event::{CreateKind, RemoveKind};
        assert_eq!(classify(&EventKind::Create(CreateKind::Any)), "create");
        assert_eq!(classify(&EventKind::Modify(ModifyKind::Any)), "modify");
        assert_eq!(classify(&EventKind::Remove(RemoveKind::Any)), "remove");
        assert_eq!(classify(&EventKind::Any), "any");
    }
}
