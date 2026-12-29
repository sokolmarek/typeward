//! Files that cross between the app and the rest of Android.
//!
//! The system picker, the share sheet and other apps deal in `content://`
//! addresses, and only Android code can open those. `DeviceFilesPlugin.kt`
//! copies between such an address and a plain file in the app's cache. What may
//! be copied, under which name and how much of it, is decided here.
//!
//! The rest of the app keeps working with paths: a picked file is copied to
//! `<cache>/incoming/` first, and the import commands accept it from there
//! (`drop_allow::is_allowed`). Nothing else writes to that folder, so a file in
//! it is one that the user picked or that another app was told to hand over. The
//! webview never names an address itself.
//!
//! plugin-fs could open these addresses too, but it passes the bare descriptor
//! on. A cloud app takes that for the end of the transfer and stores an empty
//! file.

use std::path::Path;

/// The name that a file from outside gets inside the app. The name comes from
/// whichever app holds the file, so it can be anything, a path included.
fn received_name(raw: &str) -> String {
    /// Leaves room for the temporary names that saving a file puts around it.
    const MAX_BYTES: usize = 200;

    let last = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = last.chars().filter(|c| !c.is_control()).collect();
    let clean = clean.trim();
    if clean.trim_matches('.').is_empty() {
        return "file".into();
    }
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.len() <= 16 => (stem, format!(".{ext}")),
        _ => (clean, String::new()),
    };
    let mut end = stem.len().min(MAX_BYTES);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{ext}", &stem[..end])
}

/// Remove the folders in `dir` that were made longer than `age` ago.
fn prune(dir: &Path, age: std::time::Duration) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|at| at.elapsed().is_ok_and(|elapsed| elapsed > age));
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(target_os = "android")]
pub use device::*;

#[cfg(target_os = "android")]
mod device {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Mutex, MutexGuard, OnceLock, TryLockError};
    use std::time::Duration;

    use serde::{Deserialize, Serialize};
    use tauri::plugin::{PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Wry};
    use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogKind};
    use url::Url;

    use super::{prune, received_name};
    use crate::project;

    struct DeviceFiles(PluginHandle<Wry>);

    static INCOMING: OnceLock<PathBuf> = OnceLock::new();

    pub fn init() -> TauriPlugin<Wry> {
        tauri::plugin::Builder::new("device-files")
            .setup(|app, api| {
                let handle =
                    api.register_android_plugin("com.typeward.app", "DeviceFilesPlugin")?;
                app.manage(DeviceFiles(handle));
                let incoming = app.path().app_cache_dir()?.join("incoming");
                // Nothing that an earlier run received is still waited for.
                let _ = std::fs::remove_dir_all(&incoming);
                std::fs::create_dir_all(&incoming)?;
                let _ = INCOMING.set(incoming.canonicalize()?);
                Ok(())
            })
            .build()
    }

    /// True for a file that `receive` put there.
    pub fn is_received(path: &Path) -> bool {
        match (INCOMING.get(), path.canonicalize()) {
            (Some(incoming), Ok(path)) => path.starts_with(incoming),
            _ => false,
        }
    }

    /// A new folder in `parent`, so that two files of one name never meet.
    fn fresh_dir(parent: &Path) -> std::io::Result<PathBuf> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let dir = parent.join(format!("{now}-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ReceiveArgs<'a> {
        uri: &'a str,
        dest: &'a Path,
        max_bytes: u64,
    }

    #[derive(Deserialize)]
    struct Received {
        name: String,
        /// Set when the address leads to one of our own projects (the
        /// `ProjectsProvider`). Nothing was copied then.
        path: Option<PathBuf>,
    }

    /// Copy what `uri` leads to into the cache and return the path. Blocks until
    /// the app that holds the file has delivered it.
    fn receive(app: &AppHandle, uri: &Url, max_bytes: u64) -> Result<PathBuf, String> {
        let incoming = INCOMING.get().ok_or("the app's cache folder is missing")?;
        prune(incoming, Duration::from_secs(10 * 60));
        let dir = fresh_dir(incoming).map_err(|e| e.to_string())?;
        let part = dir.join("part");
        let received = app
            .state::<DeviceFiles>()
            .0
            .run_mobile_plugin::<Received>(
                "receive",
                ReceiveArgs {
                    uri: uri.as_str(),
                    dest: &part,
                    max_bytes,
                },
            )
            .map_err(|e| e.to_string())?;
        if let Some(path) = received.path {
            return Ok(path);
        }
        let file = dir.join(received_name(&received.name));
        std::fs::rename(&part, &file).map_err(|e| e.to_string())?;
        Ok(file)
    }

    /// Held while a picker is open. Tauri keeps one place for the answer, so a
    /// second picker, from a double tap for one, takes the answer of the first,
    /// and whoever asked first waits forever.
    static PICKER: Mutex<()> = Mutex::new(());

    /// `None` when a picker is already open.
    fn only_picker() -> Option<MutexGuard<'static, ()>> {
        match PICKER.try_lock() {
            Ok(guard) => Some(guard),
            Err(TryLockError::Poisoned(e)) => Some(e.into_inner()),
            Err(TryLockError::WouldBlock) => None,
        }
    }

    #[derive(Clone, Copy, Deserialize)]
    #[serde(rename_all = "lowercase")]
    pub enum PickKind {
        Any,
        Image,
        Zip,
    }

    /// Let the user pick files and return paths that the import commands accept.
    /// An empty list means that nothing was picked.
    #[tauri::command]
    pub async fn pick_files(
        app: AppHandle,
        kind: PickKind,
        multiple: bool,
    ) -> Result<Vec<String>, String> {
        tokio::task::spawn_blocking(move || {
            let Some(picker) = only_picker() else {
                return Ok(Vec::new());
            };
            let dialog = app.dialog().file();
            let (dialog, max_bytes) = match kind {
                PickKind::Any => (dialog, crate::commands::MAX_IMPORT_FILE_BYTES),
                PickKind::Image => (
                    dialog.add_filter("Image", &["png", "jpg", "webp", "gif"]),
                    crate::profile::MAX_AVATAR_BYTES,
                ),
                // Apps do not agree on the type of a zip file, and the picker
                // grays out every file whose type is not listed.
                PickKind::Zip => (
                    dialog.add_filter(
                        "Zip",
                        &[
                            "application/zip",
                            "application/x-zip-compressed",
                            "application/octet-stream",
                        ],
                    ),
                    crate::integrations::overleaf::MAX_ZIP_TOTAL_BYTES,
                ),
            };
            let picked = if multiple {
                dialog.blocking_pick_files().unwrap_or_default()
            } else {
                dialog.blocking_pick_file().into_iter().collect()
            };
            drop(picker);
            if picked.len() > crate::commands::MAX_IMPORT_FILES {
                return Err(format!(
                    "too many files in one import (max {})",
                    crate::commands::MAX_IMPORT_FILES
                ));
            }
            picked
                .into_iter()
                .map(|file| match file {
                    FilePath::Url(uri) => receive(&app, &uri, max_bytes)
                        .map(|path| path.to_string_lossy().into_owned()),
                    FilePath::Path(_) => Err("the picker did not return a document".into()),
                })
                .collect()
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// A file of an opened project that may leave the app.
    fn outgoing(project_root: &str, rel_path: &str) -> Result<PathBuf, String> {
        let root = Path::new(project_root);
        project::require_registered_root(root).map_err(|e| e.to_string())?;
        let file =
            project::resolve_existing_project_path(root, rel_path).map_err(|e| e.to_string())?;
        if !file.is_file() {
            return Err(format!("not a file: {rel_path}"));
        }
        Ok(file)
    }

    /// Ask where to save a copy of `source` and write it there. `false` means
    /// that the user picked no place, or that a picker was already open.
    fn save_as(app: &AppHandle, source: &Path, name: &str) -> Result<bool, String> {
        #[derive(Serialize)]
        struct Args<'a> {
            source: &'a Path,
            uri: &'a str,
        }
        let Some(picker) = only_picker() else {
            return Ok(false);
        };
        let name = received_name(name);
        // Android numbers a second copy before the extension only when it knows
        // the type. Otherwise the user gets a "thesis.pdf (1)".
        let extension = Path::new(&name).extension().unwrap_or_default();
        let extension = extension.to_string_lossy();
        let dest = app
            .dialog()
            .file()
            .add_filter(&*extension, &[&*extension])
            .set_file_name(&name)
            .blocking_save_file();
        drop(picker);
        let Some(FilePath::Url(uri)) = dest else {
            return Ok(false);
        };
        let uri = uri.as_str();
        app.state::<DeviceFiles>()
            .0
            .run_mobile_plugin::<()>("deliver", Args { source, uri })
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    /// Save a copy of a project file where the user wants it.
    #[tauri::command]
    pub async fn export_file(
        app: AppHandle,
        project_root: String,
        rel_path: String,
        name: String,
    ) -> Result<bool, String> {
        tokio::task::spawn_blocking(move || {
            save_as(&app, &outgoing(&project_root, &rel_path)?, &name)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// The same for text that no file holds, such as the log of a compile.
    #[tauri::command]
    pub async fn export_text(app: AppHandle, text: String, name: String) -> Result<bool, String> {
        tokio::task::spawn_blocking(move || {
            let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
            let dir = fresh_dir(&cache.join("outgoing")).map_err(|e| e.to_string())?;
            let source = dir.join("text");
            let saved = std::fs::write(&source, text)
                .map_err(|e| e.to_string())
                .and_then(|()| save_as(&app, &source, &name));
            let _ = std::fs::remove_dir_all(&dir);
            saved
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Open the share sheet for a compiled PDF. The other app gets a copy from
    /// the cache, because it may read the file long after a recompile has
    /// replaced it, and because the project folder is nobody else's business.
    #[tauri::command]
    pub async fn share_pdf(
        app: AppHandle,
        project_root: String,
        rel_path: String,
        name: String,
    ) -> Result<(), String> {
        #[derive(Serialize)]
        struct Args<'a> {
            path: &'a Path,
        }
        tokio::task::spawn_blocking(move || {
            let source = outgoing(&project_root, &rel_path)?;
            let name = received_name(&name);
            if !name.to_ascii_lowercase().ends_with(".pdf") {
                return Err(format!("not a PDF: {name}"));
            }
            let shared = app
                .path()
                .app_cache_dir()
                .map_err(|e| e.to_string())?
                .join("shared");
            prune(&shared, Duration::from_secs(24 * 60 * 60));
            let copy = fresh_dir(&shared).map_err(|e| e.to_string())?.join(name);
            std::fs::copy(source, &copy).map_err(|e| e.to_string())?;
            app.state::<DeviceFiles>()
                .0
                .run_mobile_plugin::<()>("share", Args { path: &copy })
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Make a project out of a single file that another app handed over.
    #[tauri::command]
    pub async fn import_file_as_project(
        app: AppHandle,
        source_path: String,
    ) -> Result<project::Project, String> {
        tokio::task::spawn_blocking(move || {
            let source = Path::new(&source_path);
            // The second case is a file of our own that lies outside any project,
            // put there with the Files app.
            if !is_received(source) && !project::is_path_under_projects_root(source) {
                return Err("this file was not opened with Typeward".to_string());
            }
            let parent = PathBuf::from(
                crate::settings::load(&app)
                    .map_err(|e| e.to_string())?
                    .projects_root,
            );
            let project =
                project::create_project_from_file(&parent, source).map_err(|e| e.to_string())?;
            let root = Path::new(&project.root_path);
            crate::trust::forget(&app, root);
            project::register_root(root);
            Ok(project)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Ask for access to devices in the home network. Without it Android 17 drops
    /// the connection silently, which looks like a server that is switched off.
    pub fn allow_local_network(app: &AppHandle) -> Result<(), String> {
        #[derive(Deserialize)]
        struct Answer {
            allowed: bool,
        }
        let answer = app
            .state::<DeviceFiles>()
            .0
            .run_mobile_plugin::<Answer>("allowLocalNetwork", ())
            .map_err(|e| e.to_string())?;
        if answer.allowed {
            Ok(())
        } else {
            Err(
                "Android does not let Typeward connect to devices near you. \
                 Allow it in Android's settings for Typeward, then try again."
                    .into(),
            )
        }
    }

    /// Another app asked for a file to be opened ("Open with" or "Share").
    pub fn opened(app: &AppHandle, urls: Vec<Url>) {
        // Shared text and web links arrive here too, and a `file:` address would
        // be opened with our own rights instead of the sender's.
        let Some(uri) = urls.into_iter().find(|u| u.scheme() == "content") else {
            return;
        };
        let app = app.clone();
        std::thread::spawn(move || {
            let opened = receive(&app, &uri, crate::commands::MAX_PROJECT_TEXT_READ_BYTES)
                .and_then(|path| {
                    let extension = path.extension().unwrap_or_default().to_ascii_lowercase();
                    match extension.to_str() {
                        Some("tex" | "typ" | "bib") => Ok(path),
                        _ => Err("Typeward opens .tex, .typ and .bib files.".into()),
                    }
                });
            match opened {
                Ok(path) => {
                    crate::open_with::deliver(&app, path.to_string_lossy().into_owned());
                }
                // Not through the webview, which may not have loaded yet.
                Err(e) => {
                    let own = crate::language::texts();
                    app.dialog()
                        .message(own.about_file(&e))
                        .title(own.file_not_opened)
                        .kind(MessageDialogKind::Error)
                        .show(|_| {});
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_from_another_app_is_one_plain_file_name() {
        assert_eq!(received_name("figure 1.png"), "figure 1.png");
        assert_eq!(received_name("../../settings.json"), "settings.json");
        assert_eq!(received_name("a\\b\\c.tex"), "c.tex");
        assert_eq!(received_name("primary:Download/x.bib"), "x.bib");
        assert_eq!(received_name("line\nbreak\0.tex"), "linebreak.tex");
        assert_eq!(received_name(""), "file");
        assert_eq!(received_name(".."), "file");
        assert_eq!(received_name("dir/"), "file");
        assert_eq!(received_name("Příloha č. 1.typ"), "Příloha č. 1.typ");
    }

    #[test]
    fn a_long_name_keeps_its_extension() {
        let name = received_name(&format!("{}.pdf", "ř".repeat(400)));
        assert!(name.len() <= 210, "{}", name.len());
        assert!(name.ends_with("ř.pdf"));
    }

    #[test]
    fn prune_removes_only_what_is_old() {
        let dir = crate::test_files::root().join(format!("typeward-prune-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("one")).unwrap();
        prune(&dir, std::time::Duration::from_secs(60));
        assert!(dir.join("one").exists());
        std::thread::sleep(std::time::Duration::from_millis(50));
        prune(&dir, std::time::Duration::ZERO);
        assert!(!dir.join("one").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
