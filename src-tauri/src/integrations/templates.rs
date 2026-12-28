//! Project templates (built-in + user custom).
//!
//! Built-in templates live under `src-tauri/resources/templates/`
//! (declared in `tauri.conf.json` so they ship with the bundle).
//! User custom templates live under `<app_data>/templates/custom/`.
//!
//! Each template is a directory with:
//!   - `template.json` (the manifest below)
//!   - the actual project files (LaTeX / Typst sources, .bib, etc.)
//!
//! At instantiate time, files marked `template: true` go through
//! Handlebars-subset `{{varname}}` substitution, and a line of `{{languageSetup}}`
//! becomes the lines for the document's language. Everything else is
//! copied verbatim — keeps `.cls` files and binary assets safe from
//! accidental token expansion.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
#[cfg(not(target_os = "android"))]
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};
use thiserror::Error;

use super::spell::document;
use crate::fs_ops::StagedDir;
use crate::project::{self, Project, ProjectFormat};
use crate::tex::escape_bare;

#[derive(Debug, Error, Serialize)]
pub enum TemplateError {
    #[error("io error: {0}")]
    Io(String),
    #[error("json error: {0}")]
    Json(String),
    #[error("template '{0}' not found")]
    NotFound(String),
    #[error("destination already exists: {0}")]
    AlreadyExists(String),
    #[error("template entry path escapes destination: {0}")]
    UnsafePath(String),
    #[error("could not resolve {0}")]
    BadPath(String),
    #[error("too large for a template (the limit is 5000 files and 500 MB)")]
    TooLarge,
    #[error("project metadata write failed: {0}")]
    ProjectError(String),
    #[error("{0}")]
    Language(String),
}

impl From<std::io::Error> for TemplateError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value.to_string())
    }
}
impl From<serde_json::Error> for TemplateError {
    fn from(value: serde_json::Error) -> Self {
        Self::Json(value.to_string())
    }
}
impl From<project::ProjectError> for TemplateError {
    fn from(value: project::ProjectError) -> Self {
        Self::ProjectError(value.to_string())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateVariable {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub default: String,
    #[serde(default)]
    pub multiline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateFile {
    pub path: String,
    /// Whether to run `{{var}}` substitution. Defaults to false.
    #[serde(default)]
    pub template: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateManifestDoc {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub format: ProjectFormat,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub thumbnail: Option<String>,
    pub root_file: String,
    /// Whether to ask which language the document is in. A template that does
    /// has a line `{{languageSetup}}` among its files.
    #[serde(default)]
    pub language: bool,
    #[serde(default)]
    pub variables: Vec<TemplateVariable>,
    #[serde(default)]
    pub files: Vec<TemplateFile>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TemplateSource {
    Builtin,
    Custom,
}

/// What the IPC returns — manifest doc plus where it came from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateManifest {
    #[serde(flatten)]
    pub doc: TemplateManifestDoc,
    pub source: TemplateSource,
}

#[tauri::command]
pub async fn templates_list(app: AppHandle) -> Result<Vec<TemplateManifest>, String> {
    let builtin_root = builtin_root(&app).map_err(|e| e.to_string())?;
    let custom_root = custom_root(&app).map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || -> Result<Vec<TemplateManifest>, TemplateError> {
        let mut out = Vec::new();
        scan_root(&builtin_root, TemplateSource::Builtin, &mut out)?;
        if custom_root.exists() {
            scan_root(&custom_root, TemplateSource::Custom, &mut out)?;
        }
        out.sort_by_key(|a| a.doc.name.to_lowercase());
        Ok(out)
    })
    .await
    // Commands reject with a plain Display string (the IPC error contract); a
    // serialized enum would surface as a variant name or raw JSON in the UI.
    .map_err(|e| format!("background task failed: {e}"))?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn template_instantiate(
    app: AppHandle,
    template_id: String,
    dest_parent: String,
    name: String,
    vars: HashMap<String, String>,
    language: Option<String>,
) -> Result<Project, String> {
    let builtin_root = builtin_root(&app).map_err(|e| e.to_string())?;
    let custom_root = custom_root(&app).map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || -> Result<Project, TemplateError> {
        let source = locate_template(&template_id, &builtin_root, &custom_root)?;
        let manifest = read_manifest(&source.dir)?;

        let parent = PathBuf::from(&dest_parent);
        let safe_name = sanitize(&name);
        if safe_name.is_empty() {
            return Err(TemplateError::BadPath(
                "project name produced an empty folder name".into(),
            ));
        }
        let dest = parent.join(&safe_name);
        // Gate the renderer-supplied destination to the projects root, as
        // create_project does — keeps template materialization inside the
        // sandbox even if the webview is compromised.
        if !project::is_new_path_under_projects_root(&dest) {
            return Err(TemplateError::BadPath(format!(
                "destination is outside the configured projects root: {}",
                dest.display()
            )));
        }
        let setup = document::setup(manifest.format, language.as_deref(), true)
            .map_err(TemplateError::Language)?;
        let values = Values {
            setup: &setup,
            vars: &vars,
        };
        let project = instantiate(&source.dir, &manifest, &parent, &dest, name, &values)?;
        crate::trust::forget(&app, &dest);
        Ok(project)
    })
    .await
    // Commands reject with a plain Display string (the IPC error contract); a
    // serialized enum would surface as a variant name or raw JSON in the UI.
    .map_err(|e| format!("background task failed: {e}"))?
    .map_err(|e| e.to_string())
}

/// What a template is filled with.
struct Values<'a> {
    /// The lines for the document's language. They are not a variable, because
    /// those come from the webview and are escaped.
    setup: &'a str,
    vars: &'a HashMap<String, String>,
}

fn instantiate(
    template_dir: &Path,
    manifest: &TemplateManifestDoc,
    parent: &Path,
    dest: &Path,
    name: String,
    values: &Values,
) -> Result<Project, TemplateError> {
    if dest.exists() {
        return Err(TemplateError::AlreadyExists(dest.to_string_lossy().into()));
    }
    let files = walk_files(template_dir, &|_| true)?;
    enforce_limits(&files)?;
    let staged = StagedDir::new(parent)?;

    // Files explicitly enumerated in the manifest are processed
    // with their `template` flag honored. Anything else in the
    // directory (except the manifest itself) is copied verbatim, which
    // gives template authors a quick path to ship `.cls`, images,
    // and other static assets without listing each one.
    let explicit_paths: std::collections::HashSet<String> =
        manifest.files.iter().map(|f| f.path.clone()).collect();

    for file in &manifest.files {
        let safe = sanitize_relative(&file.path)
            .ok_or_else(|| TemplateError::UnsafePath(file.path.clone()))?;
        copy_or_render(template_dir, staged.path(), &safe, file.template, values)?;
    }

    for entry in files {
        let rel = entry
            .strip_prefix(template_dir)
            .map_err(|_| TemplateError::BadPath(entry.to_string_lossy().into()))?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str == "template.json" || explicit_paths.contains(&rel_str) {
            continue;
        }
        copy_or_render(template_dir, staged.path(), rel, false, values)?;
    }
    staged.publish(staged.path(), dest)?;

    let project = Project {
        root_path: dest.to_string_lossy().to_string(),
        root_file: manifest.root_file.clone(),
        format: manifest.format,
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

/// Directories never captured into a saved template: our own sidecar, VCS
/// metadata, and dependency dirs.
const TEMPLATE_SKIP_DIRS: &[&str] = &[".typeward", ".git", ".svn", ".hg", "node_modules"];

/// Capture the currently-open project as a reusable custom template under
/// `<app_data>/templates/custom/<id>`. Files are copied verbatim (no `{{var}}`
/// extraction — a captured project has concrete content); the author can add
/// `variables`/`files[*].template` to the generated `template.json` by hand.
#[tauri::command]
pub async fn template_save(
    app: AppHandle,
    project: Project,
    name: String,
    description: String,
) -> Result<TemplateManifest, String> {
    let custom_root = custom_root(&app).map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || -> Result<TemplateManifest, TemplateError> {
        let src_root = PathBuf::from(&project.root_path).canonicalize()?;
        // Only capture from a project root the user actually opened — mirrors
        // export_project_zip's gate. Without this an XSS-driven call could copy
        // ~/.ssh, .env, etc. into app-data and read them back via a template.
        if !project::is_registered_root(&src_root) {
            return Err(TemplateError::BadPath(
                "project root is not an opened project".into(),
            ));
        }
        // root_file must be a sane project-relative path (it becomes the
        // template's entry point and is re-validated on instantiate).
        project::validate_project_relative_path(&project.root_file)?;

        capture(&src_root, &custom_root, &project, name, description)
    })
    .await
    // Commands reject with a plain Display string (the IPC error contract); a
    // serialized enum would surface as a variant name or raw JSON in the UI.
    .map_err(|e| format!("background task failed: {e}"))?
    .map_err(|e| e.to_string())
}

fn capture(
    src_root: &Path,
    custom_root: &Path,
    project: &Project,
    name: String,
    description: String,
) -> Result<TemplateManifest, TemplateError> {
    let raw_id = sanitize(&name);
    if raw_id.is_empty() {
        return Err(TemplateError::BadPath(
            "template name produced an empty id".into(),
        ));
    }
    let dest = custom_root.join(&raw_id);
    if dest.exists() {
        return Err(TemplateError::AlreadyExists(dest.to_string_lossy().into()));
    }
    let files = collect_project_files(src_root)?;
    if files.is_empty() {
        return Err(TemplateError::BadPath(
            "project has no files to capture".into(),
        ));
    }
    enforce_limits(&files)?;

    let staged = StagedDir::new(custom_root)?;
    for entry in files {
        let rel = entry
            .strip_prefix(src_root)
            .map_err(|_| TemplateError::BadPath(entry.to_string_lossy().into()))?;
        let dest_path = staged.path().join(rel);
        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&entry, &dest_path)?;
    }

    let doc = TemplateManifestDoc {
        id: raw_id,
        name,
        description,
        format: project.format,
        tags: Vec::new(),
        thumbnail: None,
        root_file: project.root_file.clone(),
        language: false,
        variables: Vec::new(),
        files: Vec::new(),
    };
    // The on-disk manifest carries the bare id (source is implied by the
    // directory it lives in). serialize before qualifying the returned id.
    fs::write(
        staged.path().join("template.json"),
        serde_json::to_string_pretty(&doc)?,
    )?;
    staged.publish(staged.path(), &dest)?;

    let mut returned = doc;
    returned.id = qualify_id(TemplateSource::Custom, &returned.id);
    Ok(TemplateManifest {
        doc: returned,
        source: TemplateSource::Custom,
    })
}

/// Walk a project root collecting regular files to capture, skipping
/// sidecar/VCS dirs, symlinks, and LaTeX build artifacts. Shared with the
/// source-bundle zip export, which wants exactly the same "just the
/// sources" view of a project.
pub(crate) fn collect_project_files(root: &Path) -> Result<Vec<PathBuf>, TemplateError> {
    walk_files(root, &|name| !is_build_artifact(name))
}

/// The files the source bundle holds: the project's own files, plus every
/// `.bbl`, which a paper that ships without its `.bib` cannot do without, plus
/// the reference library when a document cites from it. A library that nothing
/// uses is left out, because it can be the user's whole personal collection. The
/// compiled PDF stays out as well: it is in the project folder or next to the main
/// document, depending on the engine. Other PDFs are figures.
pub(crate) fn collect_export_files(
    root: &Path,
    root_file: &str,
) -> Result<Vec<PathBuf>, TemplateError> {
    let mut files = walk_files(root, &|name| {
        !is_build_artifact(name) || name.to_ascii_lowercase().ends_with(".bbl")
    })?;
    let beside = root.join(root_file).with_extension("pdf");
    let on_top = beside.file_name().map(|name| root.join(name));
    files.retain(|file| *file != beside && Some(file) != on_top.as_ref());
    if files.iter().any(|f| cites_from_library(f)) {
        files.extend(project::citation_files(root));
    }
    Ok(files)
}

fn cites_from_library(file: &Path) -> bool {
    const NEEDLE: &[u8] = b".typeward/citations/";
    let is_source = file
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| ["tex", "ltx", "typ", "sty", "cls"].contains(&e));
    // In pieces, because a source file can have any size.
    let Some(mut file) = is_source.then(|| fs::File::open(file).ok()).flatten() else {
        return false;
    };
    let mut buffer = vec![0; 64 * 1024];
    let mut kept = 0;
    while let Ok(read @ 1..) = file.read(&mut buffer[kept..]) {
        let filled = kept + read;
        if buffer[..filled].windows(NEEDLE.len()).any(|w| w == NEEDLE) {
            return true;
        }
        kept = filled.min(NEEDLE.len() - 1);
        buffer.copy_within(filled - kept..filled, 0);
    }
    false
}

/// Recursion ceiling for the project walk. A hostile clone can materialize an
/// arbitrarily deep tree, and this walk backs template capture, the source-zip
/// export, and the TODO scan — an unbounded recursion there overflows the
/// blocking pool's small stack, which aborts the process rather than unwinding.
/// No real project nests anywhere near this.
const MAX_WALK_DEPTH: usize = 64;

/// The same ceilings the zip import has, for the two places that copy a tree
/// somebody else may have written.
const MAX_TEMPLATE_FILES: usize = 5_000;
const MAX_TEMPLATE_BYTES: u64 = 500 * 1024 * 1024;

fn enforce_limits(files: &[PathBuf]) -> Result<(), TemplateError> {
    let bytes: u64 = files
        .iter()
        .filter_map(|f| fs::symlink_metadata(f).ok())
        .map(|m| m.len())
        .sum();
    if files.len() > MAX_TEMPLATE_FILES || bytes > MAX_TEMPLATE_BYTES {
        return Err(TemplateError::TooLarge);
    }
    Ok(())
}

/// Every regular file under `root` whose name passes `keep`, without following
/// links and without entering the sidecar, VCS or dependency folders.
fn walk_files(root: &Path, keep: &dyn Fn(&str) -> bool) -> Result<Vec<PathBuf>, TemplateError> {
    let mut out = Vec::new();
    walk(root, keep, &mut out, 0)?;
    Ok(out)
}

fn walk(
    dir: &Path,
    keep: &dyn Fn(&str) -> bool,
    out: &mut Vec<PathBuf>,
    depth: usize,
) -> Result<(), TemplateError> {
    if depth >= MAX_WALK_DEPTH {
        return Ok(()); // skip the subtree, keep everything found so far
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        if file_type.is_dir() {
            if is_template_internal_segment(&name) {
                continue;
            }
            walk(&entry.path(), keep, out, depth + 1)?;
        } else if file_type.is_file()
            // In a worktree or a submodule `.git` is a file that names another
            // folder as the repository.
            && !project::is_protected_name(&name.to_string_lossy())
            && keep(&name.to_string_lossy())
        {
            out.push(entry.path());
        }
    }
    Ok(())
}

/// LaTeX/compile leftovers that shouldn't pollute a captured template.
/// Also consumed by `watcher::is_internal_path` to drop the per-pass artifact
/// churn a compile writes into the project root — extend, don't fork, when a
/// new artifact extension shows up. Deliberately excludes `pdf`: the compiled
/// PDF appearing in the FileTree is user-visible state, not churn.
pub(crate) fn is_build_artifact(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    if lower.contains(".synctex") {
        return true; // .synctex, .synctex.gz, .synctex(busy)
    }
    Path::new(&lower)
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            matches!(
                ext,
                "aux"
                    | "log"
                    | "out"
                    | "toc"
                    | "lof"
                    | "lot"
                    | "fls"
                    | "fdb_latexmk"
                    | "bbl"
                    | "blg"
                    | "bcf"
                    | "nav"
                    | "snm"
                    | "vrb"
            )
        })
        .unwrap_or(false)
}

struct LocatedTemplate {
    dir: PathBuf,
}

fn locate_template(
    template_id: &str,
    builtin_root: &Path,
    custom_root: &Path,
) -> Result<LocatedTemplate, TemplateError> {
    let (prefix, id) = template_id
        .split_once(':')
        .ok_or_else(|| TemplateError::NotFound(template_id.to_string()))?;
    let root = match prefix {
        "builtin" => builtin_root,
        "custom" => custom_root,
        _ => return Err(TemplateError::NotFound(template_id.to_string())),
    };

    // The id is joined onto the templates root, so a value like
    // `../../../../some/dir` would escape it. Reject any separators or
    // parent-dir tokens before touching the filesystem.
    if id.is_empty()
        || id.contains('/')
        || id.contains('\\')
        || id.split(['/', '\\']).any(|seg| seg == "..")
    {
        return Err(TemplateError::NotFound(template_id.to_string()));
    }

    // template paths are always `<format>/<id>` for builtins and just
    // `<id>` for customs. Try both shapes — keeps the manifest's id
    // field decoupled from the on-disk layout convention.
    let direct = root.join(id);
    if direct.join("template.json").exists() {
        return Ok(LocatedTemplate { dir: direct });
    }
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let candidate = entry.path().join(id);
        if candidate.join("template.json").exists() {
            return Ok(LocatedTemplate { dir: candidate });
        }
    }
    Err(TemplateError::NotFound(template_id.to_string()))
}

fn scan_root(
    root: &Path,
    source: TemplateSource,
    out: &mut Vec<TemplateManifest>,
) -> Result<(), TemplateError> {
    if !root.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let path = entry.path();
        let manifest_path = path.join("template.json");
        if manifest_path.exists() {
            if let Ok(mut doc) = read_manifest(&path) {
                // Prefix the id so different sources can share short names.
                doc.id = qualify_id(source, &doc.id);
                out.push(TemplateManifest { doc, source });
            }
        } else {
            // Built-in directory is grouped by format (latex/, typst/);
            // descend one level.
            for inner in fs::read_dir(&path)? {
                let inner = inner?;
                if !inner.file_type()?.is_dir() {
                    continue;
                }
                if inner.path().join("template.json").exists()
                    && let Ok(mut doc) = read_manifest(&inner.path())
                {
                    doc.id = qualify_id(source, &doc.id);
                    out.push(TemplateManifest { doc, source });
                }
            }
        }
    }
    Ok(())
}

fn qualify_id(source: TemplateSource, raw: &str) -> String {
    let prefix = match source {
        TemplateSource::Builtin => "builtin",
        TemplateSource::Custom => "custom",
    };
    format!("{prefix}:{raw}")
}

fn read_manifest(template_dir: &Path) -> Result<TemplateManifestDoc, TemplateError> {
    let raw = fs::read_to_string(template_dir.join("template.json"))?;
    let doc: TemplateManifestDoc = serde_json::from_str(&raw)?;
    project::validate_project_relative_path(&doc.root_file)?;
    for file in &doc.files {
        sanitize_relative(&file.path)
            .ok_or_else(|| TemplateError::UnsafePath(file.path.clone()))?;
    }
    Ok(doc)
}

fn copy_or_render(
    src_root: &Path,
    dest_root: &Path,
    rel: &Path,
    do_template: bool,
    values: &Values,
) -> Result<(), TemplateError> {
    let src_path = src_root.join(rel);
    let dest_path = dest_root.join(rel);
    let meta = fs::symlink_metadata(&src_path)?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(TemplateError::UnsafePath(
            rel.to_string_lossy().into_owned(),
        ));
    }
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)?;
    }
    if do_template {
        let raw = fill_setup(&fs::read_to_string(&src_path)?, values.setup);
        let ext = src_path.extension().and_then(|e| e.to_str()).unwrap_or("");
        let rendered = render(&raw, ext, values.vars);
        fs::write(&dest_path, rendered)?;
    } else {
        fs::copy(&src_path, &dest_path)?;
    }
    Ok(())
}

/// Put the lines for the document's language in their place. They need a line of
/// their own, so that nothing stays behind when there are none.
pub(crate) fn fill_setup(input: &str, setup: &str) -> String {
    let setup = if input.contains("\r\n") {
        setup.replace('\n', "\r\n")
    } else {
        setup.to_string()
    };
    input
        .split_inclusive('\n')
        .map(|line| match line.trim() {
            "{{languageSetup}}" => setup.as_str(),
            _ => line,
        })
        .collect()
}

/// Handlebars-subset `{{var}}` substitution. Unknown vars resolve to
/// the empty string — template authors shouldn't crash a new-project
/// flow because the user left a field blank. `ext` is the language of the file.
fn render(input: &str, ext: &str, vars: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if ch == '{'
            && input[i..].starts_with("{{")
            && let Some(close) = input[i..].find("}}")
        {
            let key = input[i + 2..i + close].trim();
            if !key.is_empty() && key.chars().all(|c| c.is_alphanumeric() || c == '_') {
                let value = vars.get(key).map(|s| s.as_str()).unwrap_or("");
                out.push_str(&fit_value(value, ext, &out));
                // Skip past the closing braces.
                while let Some((j, _)) = chars.peek() {
                    if *j < i + close + 2 {
                        chars.next();
                    } else {
                        break;
                    }
                }
                continue;
            }
        }
        out.push(ch);
    }
    out
}

/// A value as source of the file it goes into. A title or an abstract may hold
/// markup on purpose, so only the characters that people type as plain text and
/// that stop a compile are escaped: `R&D`, `50%`, `C#`, a mail address.
fn fit_value(value: &str, ext: &str, before: &str) -> String {
    match ext.to_ascii_lowercase().as_str() {
        "tex" | "ltx" | "sty" | "cls" => escape_bare(value, "&%#"),
        "typ" => {
            let line = before.rsplit('\n').next().unwrap_or(before);
            let quotes = line
                .replace("\\\\", "")
                .replace("\\\"", "")
                .matches('"')
                .count();
            if quotes % 2 == 1 {
                // Inside a string, where no markup works.
                value.replace('\\', "\\\\").replace('"', "\\\"")
            } else {
                escape_bare(value, "#@")
            }
        }
        _ => value.to_string(),
    }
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

fn sanitize_relative(input: &str) -> Option<PathBuf> {
    let out = project::validate_project_relative_path(input).ok()?;
    for component in out.components() {
        if let Component::Normal(part) = component
            && (is_template_internal_segment(part)
                || !project::is_importable_name(&part.to_string_lossy()))
        {
            return None;
        }
    }
    Some(out)
}

fn is_template_internal_segment(part: &std::ffi::OsStr) -> bool {
    let value = part.to_string_lossy();
    TEMPLATE_SKIP_DIRS
        .iter()
        .any(|skip| value.eq_ignore_ascii_case(skip))
        || project::is_protected_name(&value)
}

/// Where the bundled templates actually land.
///
/// `bundle.resources` is declared as `resources/templates/**/*`, and Tauri
/// copies each entry into the resource directory **preserving its path relative
/// to `tauri.conf.json`** — so the files end up at
/// `<resource_dir>/resources/templates/...`, not `<resource_dir>/templates/...`.
/// Resolving the bare `"templates"` therefore pointed at a directory that never
/// exists, and because `scan_root` treats a missing root as "no templates" the
/// failure was completely silent: the built-in gallery was empty in every build,
/// dev and installed alike, with no error anywhere.
///
/// Both spellings are probed (prefixed first) rather than hard-coding one:
/// `resource_dir()` differs per platform (`Contents/Resources` on macOS, the exe
/// directory on Windows/Linux), and a tolerant lookup cannot silently regress
/// the way the single hard-coded path did.
#[cfg(not(target_os = "android"))]
fn builtin_root(app: &AppHandle) -> Result<PathBuf, TemplateError> {
    let resolve = |rel: &str| {
        app.path()
            .resolve(rel, BaseDirectory::Resource)
            .map_err(|e| TemplateError::BadPath(e.to_string()))
    };
    let prefixed = resolve("resources/templates")?;
    if prefixed.is_dir() {
        return Ok(prefixed);
    }
    let bare = resolve("templates")?;
    if bare.is_dir() {
        return Ok(bare);
    }
    // Neither exists: hand back the expected location so the (empty) scan and
    // any error message name the path a packager should have populated.
    Ok(prefixed)
}

/// Android keeps the resources inside the package, where no path leads, so the
/// built-in templates are compiled in and written out once per start.
#[cfg(target_os = "android")]
fn builtin_root(app: &AppHandle) -> Result<PathBuf, TemplateError> {
    static WRITTEN: std::sync::Mutex<bool> = std::sync::Mutex::new(false);
    let root = app
        .path()
        .app_data_dir()
        .map_err(|e| TemplateError::BadPath(e.to_string()))?
        .join("templates")
        .join("builtin");
    let mut written = WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
    if !*written {
        write_embedded(&root)?;
        *written = true;
    }
    Ok(root)
}

#[cfg(any(target_os = "android", test))]
macro_rules! embedded {
    ($($path:literal),* $(,)?) => {
        &[$(($path, include_bytes!(concat!("../../resources/templates/", $path)))),*]
    };
}

#[cfg(any(target_os = "android", test))]
const EMBEDDED: &[(&str, &[u8])] = embedded![
    "latex/article/main.tex",
    "latex/article/template.json",
    "latex/beamer/main.tex",
    "latex/beamer/template.json",
    "latex/ieee-conference/main.tex",
    "latex/ieee-conference/references.bib",
    "latex/ieee-conference/template.json",
    "latex/latex-sample/cooling.pdf",
    "latex/latex-sample/main.tex",
    "latex/latex-sample/references.bib",
    "latex/latex-sample/template.json",
    "typst/typst-article/main.typ",
    "typst/typst-article/template.json",
    "typst/typst-sample/cooling.svg",
    "typst/typst-sample/main.typ",
    "typst/typst-sample/references.bib",
    "typst/typst-sample/template.json",
];

#[cfg(any(target_os = "android", test))]
fn write_embedded(root: &Path) -> Result<(), TemplateError> {
    // A template that a newer version no longer ships has to go.
    if root.exists() {
        std::fs::remove_dir_all(root)?;
    }
    for (rel, bytes) in EMBEDDED {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(path, bytes)?;
    }
    Ok(())
}

fn custom_root(app: &AppHandle) -> Result<PathBuf, TemplateError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| TemplateError::BadPath(e.to_string()))?;
    Ok(dir.join("templates").join("custom"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn render_substitutes_known_vars() {
        let vars = HashMap::from([
            ("title".to_string(), "Hello".to_string()),
            ("author".to_string(), "Marek".to_string()),
        ]);
        assert_eq!(
            render("title={{title}}, by {{author}}", "tex", &vars),
            "title=Hello, by Marek"
        );
    }

    #[test]
    fn render_treats_unknown_vars_as_empty() {
        let vars = HashMap::new();
        assert_eq!(render("hi {{name}}", "tex", &vars), "hi ");
    }

    #[test]
    fn render_leaves_invalid_braces_alone() {
        let vars = HashMap::new();
        assert_eq!(render("{{ not-a-key }}", "tex", &vars), "{{ not-a-key }}");
        assert_eq!(render("{ single }", "tex", &vars), "{ single }");
    }

    #[test]
    fn build_artifacts_are_filtered_from_captured_templates() {
        for junk in [
            "main.aux",
            "main.log",
            "main.fdb_latexmk",
            "main.synctex.gz",
            "refs.bbl",
            "slides.nav",
        ] {
            assert!(is_build_artifact(junk), "{junk} should be skipped");
        }
        for keep in [
            "main.tex",
            "refs.bib",
            "figure.pdf",
            "logo.png",
            "thesis.cls",
        ] {
            assert!(!is_build_artifact(keep), "{keep} should be kept");
        }
    }

    #[test]
    fn a_git_file_does_not_travel_with_the_project() {
        let dir =
            crate::test_files::root().join(format!("typeward-walk-git-{}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        for name in ["main.tex", ".git", "sub/.GIT", "sub/part.tex"] {
            fs::write(dir.join(name), "gitdir: assets/g").unwrap();
        }
        let mut found = Vec::new();
        walk(&dir, &|_| true, &mut found, 0).unwrap();
        found.sort();
        assert_eq!(
            found,
            vec![dir.join("main.tex"), dir.join("sub").join("part.tex")]
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sanitize_relative_rejects_parent_escape() {
        assert!(sanitize_relative("../outside.tex").is_none());
        assert!(sanitize_relative("/abs/path").is_none());
        assert!(sanitize_relative("ok/sub.tex").is_some());
    }

    #[test]
    fn sanitize_relative_rejects_project_internal_and_cli_flag_paths() {
        assert!(sanitize_relative(".typeward/project.json").is_none());
        assert!(sanitize_relative("nested/.TypeWard/cursor").is_none());
        assert!(sanitize_relative("-shell-escape.tex").is_none());
    }

    fn temp_dir(tag: &str) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let dir = crate::test_files::root().join(format!(
            "typeward-template-{tag}-{}-{}",
            std::process::id(),
            N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn listing(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn manifest(files: Vec<TemplateFile>) -> TemplateManifestDoc {
        TemplateManifestDoc {
            id: "t".into(),
            name: "T".into(),
            description: String::new(),
            format: ProjectFormat::Latex,
            tags: vec![],
            thumbnail: None,
            root_file: "main.tex".into(),
            language: false,
            variables: vec![],
            files,
        }
    }

    #[test]
    fn every_built_in_template_is_embedded_for_android() {
        let dir = temp_dir("embedded");
        write_embedded(&dir).unwrap();
        let shipped = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/templates");
        let relative = |root: &Path| -> Vec<PathBuf> {
            let mut files: Vec<_> = walk_files(root, &|_| true)
                .unwrap()
                .iter()
                .map(|f| f.strip_prefix(root).unwrap().to_path_buf())
                .collect();
            files.sort();
            files
        };
        assert_eq!(relative(&dir), relative(&shipped));

        let mut found = Vec::new();
        scan_root(&dir, TemplateSource::Builtin, &mut found).unwrap();
        assert_eq!(found.len(), 6);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_template_that_fails_halfway_leaves_no_project_behind() {
        let template = temp_dir("broken");
        fs::write(template.join("main.tex"), "{{title}}").unwrap();
        let projects = temp_dir("projects");
        let dest = projects.join("paper");
        let vars = HashMap::from([("title".to_string(), "Hello".to_string())]);
        let values = Values {
            setup: "",
            vars: &vars,
        };
        let main = TemplateFile {
            path: "main.tex".into(),
            template: true,
        };
        let missing = TemplateFile {
            path: "missing.cls".into(),
            template: false,
        };
        let broken = manifest(vec![main.clone(), missing]);
        assert!(instantiate(&template, &broken, &projects, &dest, "P".into(), &values).is_err());
        assert!(listing(&projects).is_empty(), "{:?}", listing(&projects));

        let fixed = manifest(vec![main]);
        instantiate(&template, &fixed, &projects, &dest, "P".into(), &values).unwrap();
        assert_eq!(listing(&projects), ["paper"]);
        assert_eq!(fs::read_to_string(dest.join("main.tex")).unwrap(), "Hello");
    }

    #[test]
    fn saving_a_template_is_all_or_nothing_and_size_limited() {
        let src = temp_dir("source");
        let custom = temp_dir("custom");
        fs::write(src.join("main.tex"), "x").unwrap();
        // Sparse, so the test does not write half a gigabyte.
        let huge = fs::File::create(src.join("data.bin")).unwrap();
        huge.set_len(MAX_TEMPLATE_BYTES + 1).unwrap();
        drop(huge);
        let project = Project {
            root_file: "main.tex".into(),
            ..Default::default()
        };
        let save = || capture(&src, &custom, &project, "Mine".into(), String::new());
        assert!(matches!(save(), Err(TemplateError::TooLarge)));
        assert!(listing(&custom).is_empty());

        fs::remove_file(src.join("data.bin")).unwrap();
        assert_eq!(save().unwrap().doc.id, "custom:Mine");
        assert_eq!(listing(&custom), ["Mine"]);
        assert_eq!(listing(&custom.join("Mine")), ["main.tex", "template.json"]);
    }

    #[test]
    fn a_template_with_a_bottomless_folder_tree_is_cut_off() {
        let template = temp_dir("deep");
        fs::write(template.join("main.tex"), "x").unwrap();
        let mut dir = template.clone();
        for _ in 0..MAX_WALK_DEPTH + 5 {
            dir.push("d");
        }
        // Windows needs the long-path form for a tree this deep.
        let long = template.canonicalize().unwrap();
        fs::create_dir_all(long.join(dir.strip_prefix(&template).unwrap())).unwrap();
        fs::write(
            long.join(dir.strip_prefix(&template).unwrap()).join("x"),
            "x",
        )
        .unwrap();
        assert_eq!(walk_files(&long, &|_| true).unwrap().len(), 1);
    }

    #[test]
    fn the_lines_for_the_language_leave_no_gap_when_there_are_none() {
        let page = "#set page()\n{{languageSetup}}\n= Start\n";
        assert_eq!(fill_setup(page, ""), "#set page()\n= Start\n");
        assert_eq!(
            fill_setup(&page.replace('\n', "\r\n"), "#set text(lang: \"cs\")\n"),
            "#set page()\r\n#set text(lang: \"cs\")\r\n= Start\r\n"
        );
    }

    #[test]
    fn a_template_asks_for_the_language_when_it_has_a_place_for_it() {
        let shipped = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/templates");
        let mut found = Vec::new();
        scan_root(&shipped, TemplateSource::Builtin, &mut found).unwrap();
        let mut asking = 0;
        for template in found {
            let (_, id) = template.doc.id.split_once(':').unwrap();
            let dir = locate_template(&template.doc.id, &shipped, &shipped);
            let main = fs::read_to_string(dir.unwrap().dir.join(&template.doc.root_file));
            let has_place = main.unwrap().contains("\n{{languageSetup}}");
            assert_eq!(template.doc.language, has_place, "{id}");
            asking += usize::from(has_place);
        }
        assert_eq!(asking, 3);
    }

    /// The webview only names the language. It cannot write the lines.
    #[test]
    fn a_new_project_gets_the_language_from_the_table_only() {
        let template = temp_dir("language");
        fs::write(template.join("main.tex"), "{{languageSetup}}\n{{title}}").unwrap();
        let projects = temp_dir("projects");
        let doc = manifest(vec![TemplateFile {
            path: "main.tex".into(),
            template: true,
        }]);
        let vars = HashMap::from([
            ("title".to_string(), "{{languageSetup}}".to_string()),
            ("languageSetup".to_string(), "\\input{secret}".to_string()),
        ]);
        let setup = document::setup(doc.format, Some("cs"), true).unwrap();
        let values = Values {
            setup: &setup,
            vars: &vars,
        };
        let dest = projects.join("paper");
        instantiate(&template, &doc, &projects, &dest, "P".into(), &values).unwrap();
        assert_eq!(
            fs::read_to_string(dest.join("main.tex")).unwrap(),
            format!("{setup}{{{{languageSetup}}}}")
        );
    }

    #[test]
    fn values_are_escaped_for_the_language_of_the_file() {
        let vars: HashMap<String, String> = [
            ("title", r#"R&D: 50% "C#" $x_1$"#),
            ("author", r"Erd\H{o}s, a@b.eu"),
        ]
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .into();
        assert_eq!(
            render(r"\title{{{title}}} {{author}}", "tex", &vars),
            r#"\title{R\&D: 50\% "C\#" $x_1$} Erd\H{o}s, a@b.eu"#
        );
        assert_eq!(
            render(r#"#set document(title: "{{title}}")"#, "typ", &vars),
            r##"#set document(title: "R&D: 50% \"C#\" $x_1$")"##
        );
        assert_eq!(
            render("[{{title}}] {{author}}", "typ", &vars),
            r##"[R&D: 50% "C\#" $x_1$] Erd\H{o}s, a\@b.eu"##
        );
        assert_eq!(render("{{title}}", "txt", &vars), vars["title"]);
    }
}
