//! Overleaf import — zip + git-bridge.
//!
//! Two paths:
//!   1. **Zip**: free-tier Overleaf users export their project as `.zip`.
//!      We unzip into the projects root and create a Typeward project
//!      shell pointing at the discovered root file. This is the only
//!      path that needs a dedicated IPC here.
//!   2. **Git bridge** (premium): users clone
//!      `https://git.overleaf.com/<projectId>` via the existing
//!      `git_clone` command, supplying their Overleaf email + a
//!      project-specific token via the standard keyring slot
//!      `git.git.overleaf.com`. No extra Rust code needed.
//!
//! The unzipper rejects entries whose normalized path escapes the
//! destination (zip-slip guard) so a malicious zip can't write outside
//! its target folder.

use std::fs;
use std::io;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use thiserror::Error;
use zip::ZipArchive;

use crate::fs_ops::StagedDir;
use crate::project::{self, Project, ProjectFormat};

#[derive(Debug, Error, Serialize)]
pub enum OverleafError {
    #[error("io error: {0}")]
    Io(String),
    #[error("zip error: {0}")]
    Zip(String),
    #[error("destination already exists: {0}")]
    AlreadyExists(String),
    #[error("invalid project name: {0}")]
    InvalidName(String),
    #[error("zip entry path is unsafe: {0}")]
    UnsafeEntry(String),
    #[error("no .tex or .typ file found in the zip (is this an Overleaf export?)")]
    NoRootFile,
    #[error("zip archive exceeds the import limit (decompression bomb guard)")]
    TooLarge,
    #[error("project metadata write failed: {0}")]
    ProjectError(String),
}

impl From<io::Error> for OverleafError {
    fn from(value: io::Error) -> Self {
        Self::Io(value.to_string())
    }
}

impl From<zip::result::ZipError> for OverleafError {
    fn from(value: zip::result::ZipError) -> Self {
        Self::Zip(value.to_string())
    }
}

impl From<project::ProjectError> for OverleafError {
    fn from(value: project::ProjectError) -> Self {
        Self::ProjectError(value.to_string())
    }
}

#[tauri::command]
pub async fn overleaf_import_zip(
    app: tauri::AppHandle,
    zip_path: String,
    parent_dir: String,
    name: String,
) -> Result<Project, String> {
    tokio::task::spawn_blocking(move || -> Result<Project, OverleafError> {
        // The zip is picked in a file dialog, which adds that exact path to
        // plugin-fs's runtime scope. Requiring it here stops a compromised
        // webview from naming any other zip-shaped file on disk and having its
        // contents extracted into a project it can then read back.
        let zip = Path::new(&zip_path);
        if !fs_scope_allows(&app, zip) && !crate::drop_allow::is_allowed(zip) {
            return Err(OverleafError::UnsafeEntry(
                "zip path was not picked in a file dialog".into(),
            ));
        }
        let parent = PathBuf::from(&parent_dir);
        let safe_name = sanitize(&name);
        if safe_name.is_empty() {
            return Err(OverleafError::InvalidName(name));
        }
        let dest = parent.join(&safe_name);
        // Gate the renderer-supplied destination to the configured projects
        // root, mirroring git_clone/create_project. Zip contents are untrusted,
        // so without this an XSS-driven call could extract a file tree anywhere
        // the OS user can write.
        if !project::is_new_path_under_projects_root(&dest) {
            return Err(OverleafError::UnsafeEntry(format!(
                "destination is outside the configured projects root: {}",
                dest.display()
            )));
        }
        let project = import_zip(zip, &parent, &dest, name)?;
        crate::trust::forget(&app, &dest);
        Ok(project)
    })
    .await
    // Commands reject with a plain Display string (the IPC error contract); a
    // serialized enum would surface as a variant name or raw JSON in the UI.
    .map_err(|e| format!("background task failed: {e}"))?
    .map_err(|e| e.to_string())
}

fn import_zip(
    zip_path: &Path,
    parent: &Path,
    dest: &Path,
    name: String,
) -> Result<Project, OverleafError> {
    if dest.exists() {
        return Err(OverleafError::AlreadyExists(dest.to_string_lossy().into()));
    }
    let staged = StagedDir::new(parent)?;
    extract_zip(zip_path, staged.path())?;
    let content = single_folder(staged.path())?.unwrap_or_else(|| staged.path().to_path_buf());
    let (root_file, format) = discover_root_file(&content)?;
    staged.publish(&content, dest)?;

    let project = Project {
        root_path: dest.to_string_lossy().to_string(),
        root_file,
        format,
        name,
        ..Default::default()
    };
    // Written at its final path, because that is what it records.
    if let Err(e) = project::write_project(&project) {
        let _ = fs::remove_dir_all(dest);
        return Err(e.into());
    }
    Ok(project)
}

/// The one folder that holds everything, when the zip was made by compressing a
/// project folder rather than its content. `__MACOSX` is macOS metadata that
/// the Finder adds next to it.
fn single_folder(dir: &Path) -> Result<Option<PathBuf>, OverleafError> {
    let mut only = None;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_name() == "__MACOSX" {
            continue;
        }
        if only.is_some() || !entry.file_type()?.is_dir() {
            return Ok(None);
        }
        only = Some(entry.path());
    }
    Ok(only)
}

/// True when plugin-fs's runtime scope covers `path` — the dialog plugin adds
/// every user-picked path to it, so this is proof of a real pick.
fn fs_scope_allows(app: &tauri::AppHandle, path: &Path) -> bool {
    use tauri_plugin_fs::FsExt;
    app.try_fs_scope()
        .map(|scope| scope.is_allowed(path))
        .unwrap_or(false)
}

// Decompression-bomb guards: a malicious Overleaf export can claim a small
// compressed size while expanding to gigabytes. Cap total entries and total
// uncompressed bytes written.
const MAX_ZIP_ENTRIES: usize = 5_000;
pub(crate) const MAX_ZIP_TOTAL_BYTES: u64 = 500 * 1024 * 1024;

fn extract_zip(zip_path: &Path, dest: &Path) -> Result<(), OverleafError> {
    let file = fs::File::open(zip_path)?;
    let mut archive = ZipArchive::new(file)?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(OverleafError::TooLarge);
    }

    let mut total_written: u64 = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        // Only for error messages: a name that does not decode is rejected by
        // `enclosed_name` below.
        let label = entry
            .name()
            .map(|n| n.into_owned())
            .unwrap_or_else(|_| format!("entry {i}"));
        if is_zip_symlink(&entry) {
            return Err(OverleafError::UnsafeEntry(label));
        }
        let raw_name = entry
            .enclosed_name()
            .map(|p| p.to_path_buf())
            .ok_or_else(|| OverleafError::UnsafeEntry(label.clone()))?;
        let safe = sanitize_relative(&raw_name)
            .ok_or_else(|| OverleafError::UnsafeEntry(label.clone()))?;
        let out_path = dest.join(&safe);

        if entry.is_dir() {
            fs::create_dir_all(&out_path)?;
            continue;
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        // Bound the copy by the remaining byte budget so `io::copy` can't be
        // tricked into writing the whole bomb before we notice.
        let remaining = MAX_ZIP_TOTAL_BYTES.saturating_sub(total_written);
        let mut out_file = fs::File::create(&out_path)?;
        let written = io::copy(&mut entry.by_ref().take(remaining + 1), &mut out_file)?;
        total_written = total_written.saturating_add(written);
        if total_written > MAX_ZIP_TOTAL_BYTES {
            return Err(OverleafError::TooLarge);
        }
    }
    Ok(())
}

/// Reject `..`, absolute paths, drive prefixes, root components, and any name
/// that would not land as the plain file or folder it claims to be. Returns the
/// normalized relative path on success.
fn sanitize_relative(input: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    // Typeward's own source bundle carries the reference library a document
    // cites from. Only that exact path is let through the sidecar rule.
    let library = input.parent().filter(|dir| {
        dir.ends_with(".typeward/citations") && input.extension().is_some_and(|e| e == "bib")
    });
    for component in input.components() {
        match component {
            Component::Normal(part) => {
                let is_sidecar_of_library = part == ".typeward"
                    && library
                        .and_then(Path::parent)
                        .is_some_and(|sidecar| sidecar == out.join(part));
                if !is_sidecar_of_library && !project::is_importable_name(&part.to_string_lossy()) {
                    return None;
                }
                out.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return None;
            }
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

fn is_zip_symlink<R: std::io::Read>(entry: &zip::read::ZipFile<'_, R>) -> bool {
    const S_IFMT: u32 = 0o170000;
    const S_IFLNK: u32 = 0o120000;
    entry
        .unix_mode()
        .map(|mode| mode & S_IFMT == S_IFLNK)
        .unwrap_or(false)
}

fn sanitize(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

fn discover_root_file(dest: &Path) -> Result<(String, ProjectFormat), OverleafError> {
    // Prefer `main.tex` at the project root; then any `.tex`; then
    // any `.typ`. Overleaf projects are almost always LaTeX so the
    // search is heavily TeX-biased.
    if dest.join("main.tex").exists() {
        return Ok(("main.tex".into(), ProjectFormat::Latex));
    }
    if let Some(found) = find_by_ext(dest, "tex")? {
        return Ok((found, ProjectFormat::Latex));
    }
    if let Some(found) = find_by_ext(dest, "typ")? {
        return Ok((found, ProjectFormat::Typst));
    }
    Err(OverleafError::NoRootFile)
}

fn find_by_ext(dir: &Path, ext: &str) -> Result<Option<String>, OverleafError> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|s| s.to_str()) == Some(ext)
            && let Some(name) = path.file_name().and_then(|s| s.to_str())
        {
            return Ok(Some(name.to_string()));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_relative_rejects_internal_and_cli_flag_entries() {
        assert!(sanitize_relative(Path::new(".typeward/project.json")).is_none());
        assert!(sanitize_relative(Path::new(".git/config")).is_none());
        assert!(sanitize_relative(Path::new("-shell-escape.tex")).is_none());
        assert!(sanitize_relative(Path::new("sections/intro.tex")).is_some());
    }

    #[test]
    fn sanitize_project_name_can_be_empty_for_punctuation_only() {
        assert!(sanitize(" !!! ").is_empty());
    }

    fn temp_dir(tag: &str) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "typeward-zip-{tag}-{}-{}",
            std::process::id(),
            N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn zip_of(dir: &Path, entries: &[(&str, &str)]) -> PathBuf {
        use std::io::Write;
        let path = dir.join("export.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (name, content) in entries {
            zip.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn a_zip_cannot_plant_a_git_or_sidecar_folder_under_another_spelling() {
        for name in [
            ".git./config",
            ".git /config",
            ".git::$INDEX_ALLOCATION/config",
            "GIT~1/config",
            "sub/.Git./config",
            ".typeward./project.json",
        ] {
            let dir = temp_dir("planted");
            let zip = zip_of(&dir, &[("main.tex", "x"), (name, "[core]")]);
            let dest = dir.join("project");
            fs::create_dir_all(&dest).unwrap();
            assert!(extract_zip(&zip, &dest).is_err(), "{name}");
            for folder in [".git", "sub/.git", ".typeward"] {
                assert!(!dest.join(folder).exists(), "{name} created {folder}");
            }
        }
    }

    #[test]
    fn a_zip_cannot_reach_the_sidecar_through_a_short_name_with_a_hash() {
        // Once four names share a short form, Windows adds a hash to the next.
        // The library is the one entry that may create the sidecar folder.
        let dir = temp_dir("hashed");
        let zip = zip_of(
            &dir,
            &[
                ("typewardA/x", ""),
                ("typewardB/x", ""),
                ("typewardC/x", ""),
                ("typewardD/x", ""),
                (".typeward/citations/library.bib", "@book{k}"),
                ("TYE2F0~1/reviews.json", "planted"),
            ],
        );
        let dest = dir.join("project");
        fs::create_dir_all(&dest).unwrap();
        let refused = extract_zip(&zip, &dest).is_err();
        assert!(!dest.join(".typeward/reviews.json").exists());
        assert!(refused);
    }

    /// Everything in the projects folder, so a leftover of any name shows up.
    fn listing(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_failed_import_leaves_nothing_behind_and_can_be_retried() {
        let zips = temp_dir("retry-zips");
        let projects = temp_dir("retry-projects");
        let dest = projects.join("thesis");
        let no_source: &[(&str, &str)] = &[("notes.txt", "no source here")];
        let bad_name: &[(&str, &str)] = &[("main.tex", "x"), ("-evil.tex", "x")];
        for entries in [no_source, bad_name] {
            let bad = zip_of(&zips, entries);
            assert!(import_zip(&bad, &projects, &dest, "Thesis".into()).is_err());
            assert!(listing(&projects).is_empty(), "{:?}", listing(&projects));
        }

        let good = zip_of(&zips, &[("main.tex", "hello"), ("figures/a.txt", "a")]);
        let project = import_zip(&good, &projects, &dest, "Thesis".into()).unwrap();
        assert_eq!(listing(&projects), ["thesis"]);
        assert_eq!(project.root_file, "main.tex");
        assert_eq!(fs::read_to_string(dest.join("main.tex")).unwrap(), "hello");
        assert_eq!(project::read_project(&dest).unwrap().name, "Thesis");
        // An existing project is never replaced.
        assert!(import_zip(&good, &projects, &dest, "Thesis".into()).is_err());
        assert_eq!(listing(&projects), ["thesis"]);
    }

    #[test]
    fn a_zip_of_a_whole_folder_imports_its_content() {
        let zips = temp_dir("folder-zips");
        let projects = temp_dir("folder-projects");
        let zip = zip_of(
            &zips,
            &[
                ("thesis/main.tex", "hello"),
                ("thesis/chapters/one.tex", "one"),
                ("__MACOSX/thesis/._main.tex", "metadata"),
            ],
        );
        let dest = projects.join("mine");
        let project = import_zip(&zip, &projects, &dest, "Mine".into()).unwrap();
        assert_eq!(project.root_file, "main.tex");
        assert_eq!(
            fs::read_to_string(dest.join("chapters/one.tex")).unwrap(),
            "one"
        );
        assert_eq!(listing(&dest), [".typeward", "chapters", "main.tex"]);
        assert_eq!(listing(&projects), ["mine"]);
    }

    #[test]
    fn folders_beside_other_content_are_left_alone() {
        let zips = temp_dir("plain-zips");
        let projects = temp_dir("plain-projects");
        let zip = zip_of(&zips, &[("main.typ", "x"), ("figures/a.txt", "a")]);
        let dest = projects.join("p");
        let project = import_zip(&zip, &projects, &dest, "P".into()).unwrap();
        assert_eq!(project.root_file, "main.typ");
        assert!(dest.join("figures/a.txt").exists());
    }

    #[test]
    fn only_the_reference_library_passes_the_sidecar_rule() {
        for good in [
            ".typeward/citations/library.bib",
            "thesis/.typeward/citations/library.bib",
        ] {
            assert_eq!(sanitize_relative(Path::new(good)), Some(good.into()));
        }
        for bad in [
            ".typeward/project.json",
            ".typeward/citations/run.tex",
            ".typeward/citations/deeper/library.bib",
            ".typeward/other/library.bib",
            ".typeward/.typeward/citations/library.bib",
            ".Typeward/citations/library.bib",
            ".git/.typeward/citations/library.bib",
            ".typeward/citations/-x.bib",
        ] {
            assert_eq!(sanitize_relative(Path::new(bad)), None, "{bad}");
        }
    }

    #[test]
    fn a_source_bundle_imports_with_its_reference_library() {
        let zips = temp_dir("bundle-zips");
        let projects = temp_dir("bundle-projects");
        let zip = zip_of(
            &zips,
            &[
                ("main.tex", "x"),
                (".typeward/citations/library.bib", "@book{k}"),
            ],
        );
        let dest = projects.join("p");
        import_zip(&zip, &projects, &dest, "P".into()).unwrap();
        assert_eq!(
            fs::read_to_string(dest.join(".typeward/citations/library.bib")).unwrap(),
            "@book{k}"
        );
        assert_eq!(project::read_project(&dest).unwrap().name, "P");
    }
}
