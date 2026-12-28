use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::fs_ops;
use crate::integrations::spell::document;

/// Mirrors the TypeScript `Project` type in src/adapters/types.ts. Persisted
/// at `<rootPath>/.typeward/project.json`.
///
/// `Default` is derived so additive fields land in one place — the creation
/// paths spread `..Default::default()` instead of respelling every field.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    /// Absolute folder path.
    pub root_path: String,
    /// Entry file relative to rootPath, e.g. "main.tex".
    pub root_file: String,
    pub format: ProjectFormat,
    pub name: String,
    /// Optional user-set deadline, ISO date (`YYYY-MM-DD`). Additive — older
    /// project.json files load with `deadline = None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deadline: Option<String>,
    /// Free-form tags for library filtering. Additive; older files load empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// Space id (from the workspace spaces catalog in settings.json) this
    /// project belongs to, if any. The catalog is not cross-checked here — the
    /// frontend renders an unknown id as unassigned. Additive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space: Option<String>,
    /// Whether the project is archived (hidden from the default library view).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    /// In-app soft-trash stamp (epoch ms). `Some` hides the project from every
    /// library view except Trashed and blocks opening; cleared on restore.
    /// Epoch ms rather than bool so a future auto-purge can age entries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<i64>,
    /// Last time the project was opened, epoch millis. Unlike created/modified
    /// (derived from filesystem metadata at listing time) this IS persisted —
    /// stamped on open via `touch_opened`. Additive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_opened_at: Option<i64>,
    /// Per-project integration state (cloud origin, git binding, reference
    /// library binding). Optional / additive — older project.json files
    /// without this block load with `ProjectIntegrations::default()`.
    #[serde(default)]
    pub integrations: ProjectIntegrations,
    /// Per-project LaTeX build overrides (engine, flags). `None` falls back to
    /// the global compile settings. Additive; validated on write.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<ProjectBuild>,
    /// Languages to check the spelling in, as tags such as `cs` or `pt-BR`, the
    /// main one first. Empty means the ones the document declares. Additive.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<String>,
}

/// Per-project LaTeX build configuration. Every field is optional so an
/// unset entry defers to the global compile settings; a missing block defers
/// entirely. The `engine` string is tolerated on read (an unknown value is
/// treated as unset by the frontend resolver) and validated on write.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBuild {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    /// Curated multi-pass recipe (`latexmk` | `engine-only` | `engine-bibtex` |
    /// `engine-biber`). `None` defers to `latexmk`. Tolerated on read (an unknown
    /// value is treated as unset by the frontend resolver) and validated on write.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipe: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell_escape: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synctex: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_on_first_error: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_compile: Option<bool>,
}

/// Listing view of a project: the persisted `Project` plus filesystem
/// timestamps computed at read time (epoch millis). The timestamps are NOT
/// part of project.json — they're derived from the folder/root-file metadata
/// each time the library is enumerated, so they can't go stale on disk.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectListing {
    #[serde(flatten)]
    pub project: Project,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIntegrations {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud_origin: Option<CloudOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git: Option<GitState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<ReferenceBinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOrigin {
    pub provider: String,
    pub account_id: String,
    pub remote_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitState {
    pub remote: Option<String>,
    pub branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceBinding {
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectFormat {
    #[default]
    Latex,
    Typst,
}

impl ProjectFormat {
    pub fn default_root_file(self) -> &'static str {
        match self {
            Self::Latex => "main.tex",
            Self::Typst => "main.typ",
        }
    }

    /// Minimal starter content for a new project's root file, set up for the
    /// language it will be written in. `None` is English.
    pub fn starter_content(
        self,
        name: &str,
        language: Option<&str>,
    ) -> Result<String, ProjectError> {
        let setup =
            document::setup(self, language, false).map_err(ProjectError::DocumentLanguage)?;
        Ok(match self {
            Self::Latex => {
                let name = crate::tex::escape_tex(name);
                format!(
                    "\\documentclass{{article}}\n{setup}\\title{{{name}}}\n\\author{{}}\n\\date{{\\today}}\n\n\\begin{{document}}\n\\maketitle\n\nWelcome to {name}.\n\\end{{document}}\n"
                )
            }
            Self::Typst => {
                let name = crate::tex::escape_typst(name);
                let gap = if setup.is_empty() { "" } else { "\n" };
                format!("{setup}{gap}= {name}\n\nWelcome to {name}.\n")
            }
        })
    }
}

/// Current schema version stamped into `.typeward/project.json` (written by
/// `write_project`, checked tolerantly by `read_project`). The version lives in
/// the JSON artifact, not the in-memory `Project` struct, so additive fields
/// never ripple into every `Project { .. }` literal. Bump only for a
/// non-additive change that needs a migration. See CLAUDE.md's
/// persisted-artifact note; mirrors the sync-state.json versioning convention.
pub const CURRENT_PROJECT_SCHEMA: u64 = 1;

#[derive(Debug, Error)]
pub enum ProjectError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("project already exists at {0}")]
    AlreadyExists(String),
    #[error("path is not a directory: {0}")]
    NotADirectory(String),
    #[error("invalid project-relative path: {0}")]
    InvalidRelativePath(String),
    #[error("invalid project name: {0}")]
    InvalidProjectName(String),
    #[error("project path escapes root: {0}")]
    PathEscapesRoot(String),
    #[error("cannot modify protected path: {0}")]
    ProtectedPath(String),
    #[error("no .tex or .typ entry file found in folder")]
    NoRootFile,
    #[error("project root is not registered: {0}")]
    UnregisteredRoot(String),
    #[error("invalid tag: {0}")]
    InvalidTag(String),
    #[error("too many tags (max 32)")]
    TooManyTags,
    #[error("invalid space id: {0}")]
    InvalidSpace(String),
    #[cfg(desktop)]
    #[error("could not move project to trash: {0}")]
    Trash(String),
    #[error("invalid build engine: {0}")]
    InvalidBuildEngine(String),
    #[error("invalid build recipe: {0}")]
    InvalidBuildRecipe(String),
    #[error("{0} is not a language code")]
    InvalidLanguage(String),
    #[error("{0}")]
    DocumentLanguage(String),
    #[error("a project can have at most {0} languages")]
    TooManyLanguages(usize),
    #[error("{0} is a link to another place, so nothing was written; remove it and try again")]
    LinkedOutput(String),
    #[error("the project's .typeward/project.json is larger than 1 MB, so it was not read")]
    ProjectFileTooLarge,
    #[error("root file extension does not match project format: {0}")]
    InvalidRootFileExtension(String),
}

const SIDECAR_DIR: &str = ".typeward";
const PROJECT_JSON: &str = "project.json";
/// Where the projects root keeps the local copies of cloud projects, one per
/// `<provider>/<id>`. The renderer's `REMOTE_CACHE_DIR` has to match.
const CLOUD_CACHE_DIR: &str = ".remote-cache";
/// Folder entries looked at for cloud projects. The library waits for the
/// listing, so a cache another program filled must not hold it up.
const MAX_CLOUD_ENTRIES: usize = 10_000;
/// Those looked at in one copy that is no project itself. The project in it has
/// no more than the state of its first sync beside it, while an unfinished
/// download can hold any number of files.
const MAX_ENTRIES_PER_COPY: usize = 100;

pub fn sidecar_dir(root: &Path) -> PathBuf {
    root.join(SIDECAR_DIR)
}

pub fn project_json_path(root: &Path) -> PathBuf {
    sidecar_dir(root).join(PROJECT_JSON)
}

/// Where a file the app generates for the user goes: `.typeward/build/<name>`,
/// with the folders created as needed. A cloned project can bring any of these
/// as a link (a junction needs no privilege on Windows, and both read as a
/// symlink here), so none of them is followed: writing through one would
/// overwrite a file outside the project.
pub fn build_output_path(root: &Path, name: &str) -> Result<PathBuf, ProjectError> {
    let mut path = root.to_path_buf();
    for folder in [SIDECAR_DIR, "build"] {
        path.push(folder);
        if !refuse_link(&path)?
            && let Err(e) = fs::create_dir(&path)
        {
            // Another export may have been faster.
            let made_by_another = e.kind() == std::io::ErrorKind::AlreadyExists;
            if !(made_by_another && refuse_link(&path)?) {
                return Err(e.into());
            }
        }
    }
    path.push(name);
    refuse_link(&path)?;
    Ok(path)
}

/// `Ok(true)` when something other than a link is there, `Ok(false)` when
/// nothing is.
fn refuse_link(path: &Path) -> Result<bool, ProjectError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            Err(ProjectError::LinkedOutput(path.to_string_lossy().into()))
        }
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

/// The bibliographies Typeward keeps for a project, in `.typeward/citations/`.
/// A document can cite from them, so they count as sources although the sidecar
/// as a whole does not.
pub fn citation_files(root: &Path) -> Vec<PathBuf> {
    let mut dir = root.to_path_buf();
    for folder in [SIDECAR_DIR, "citations"] {
        dir.push(folder);
        if !matches!(refuse_link(&dir), Ok(true)) {
            return Vec::new();
        }
    }
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "bib"))
        .collect();
    files.sort();
    files
}

/// Ensure `.typeward/` is listed in `<root>/.git/info/exclude` so Typeward's
/// sidecar (snapshots, build output, review comments, project.json) never
/// registers as untracked churn. We touch `.git/info/exclude`, never the user's
/// tracked `.gitignore`. Idempotent and best-effort: a non-git folder or an
/// unwritable exclude file is silently a no-op. Mirrors the cloud engine's
/// `.typeward` guard — without this chokepoint every Typeward-opened repo is
/// permanently pull-blocked (dirty worktree) and stage-all sweeps snapshots
/// into commits.
pub fn ensure_sidecar_git_excluded(root: &Path) {
    let info = root.join(".git").join("info");
    if !info.is_dir() {
        return;
    }
    let exclude = info.join("exclude");
    let existing = fs::read_to_string(&exclude).unwrap_or_default();
    let already = existing.lines().any(|line| {
        let t = line.trim();
        t == ".typeward" || t == ".typeward/"
    });
    if already {
        return;
    }
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(".typeward/\n");
    let _ = fs::write(&exclude, updated);
}

/// Real files are a few KB. The folder can come from anywhere, and listing the
/// library reads every one of them.
const MAX_PROJECT_JSON: u64 = 1024 * 1024;

/// Read project metadata from `<root>/.typeward/project.json`.
pub fn read_project(root: &Path) -> Result<Project, ProjectError> {
    let path = project_json_path(root);
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_PROJECT_JSON + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PROJECT_JSON {
        return Err(ProjectError::ProjectFileTooLarge);
    }
    let value: serde_json::Value = serde_json::from_slice(&bytes)?;
    // Schema evolution degrades gracefully: older files (no `schemaVersion`)
    // are treated as the current schema, and a newer version than we understand
    // is still loaded best-effort so an older app never bricks a newer
    // project.json (fields are additive; serde ignores unknown keys). A
    // non-additive change must bump CURRENT_PROJECT_SCHEMA and migrate here.
    let _schema = value
        .get("schemaVersion")
        .and_then(|v| v.as_u64())
        .unwrap_or(CURRENT_PROJECT_SCHEMA);
    let mut project: Project = serde_json::from_value(value)?;
    // Windows used to save its own separator, which is part of a name elsewhere.
    // Before the check, which has to see the path that is used.
    project.root_file = project.root_file.replace('\\', "/");
    validate_project_relative_path(&project.root_file)?;
    // Heal a stale rootPath if the project folder was moved.
    project.root_path = root.to_string_lossy().to_string();
    Ok(project)
}

pub fn write_project(project: &Project) -> Result<(), ProjectError> {
    validate_project_relative_path(&project.root_file)?;
    let root = Path::new(&project.root_path);
    let sidecar = sidecar_dir(root);
    fs::create_dir_all(&sidecar)?;
    let path = sidecar.join(PROJECT_JSON);
    // Stamp the schema version into the artifact (not the struct — see
    // CURRENT_PROJECT_SCHEMA) so future evolution has a discriminator.
    let mut value = serde_json::to_value(project)?;
    if let serde_json::Value::Object(map) = &mut value {
        map.insert(
            "schemaVersion".into(),
            serde_json::Value::from(CURRENT_PROJECT_SCHEMA),
        );
    }
    let json = serde_json::to_vec_pretty(&value)?;
    fs_ops::atomic_write(&path, &json)?;
    Ok(())
}

/// Change an existing project.json. Every change goes through here: opening a
/// project already stamps the file while the UI saves other fields, and without
/// one lock around read and write the later write would restore the old values
/// of everything else.
fn update_project(
    root: &Path,
    change: impl FnOnce(&mut Project) -> Result<(), ProjectError>,
) -> Result<Project, ProjectError> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut project = read_project(root)?;
    change(&mut project)?;
    write_project(&project)?;
    Ok(project)
}

/// Update of the integrations block. Used after
/// `create_project` to attach a cloudOrigin / git binding without
/// shipping a separate setter for every field. Keeps the rest of the
/// project shape (rootFile, format, name) untouched.
pub fn update_project_integrations(
    root: &Path,
    integrations: ProjectIntegrations,
) -> Result<Project, ProjectError> {
    update_project(root, |project| {
        project.integrations = integrations;
        Ok(())
    })
}

/// The local copies of cloud projects under `root`. A project created from files
/// on the server is `<provider>/<id>` itself. One that started empty sits a level
/// deeper, in a folder with its name.
fn cloud_project_folders(root: &Path) -> Vec<PathBuf> {
    let mut left = MAX_CLOUD_ENTRIES;
    // A link is left out at every level. It could lead anywhere on the disk, and
    // listing a project is what allows the app to work in its folder.
    let mut folders_in = |dir: &Path, limit: usize| -> Vec<PathBuf> {
        if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
            return Vec::new();
        }
        let entries = fs::read_dir(dir).into_iter().flatten().flatten();
        let entries: Vec<_> = entries.take(left.min(limit)).collect();
        left -= entries.len();
        entries
            .into_iter()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.path())
            .collect()
    };
    let is_project = |dir: &PathBuf| project_json_path(dir).exists();
    let mut found = Vec::new();
    for provider in folders_in(&root.join(CLOUD_CACHE_DIR), MAX_CLOUD_ENTRIES) {
        for copy in folders_in(&provider, MAX_CLOUD_ENTRIES) {
            if is_project(&copy) {
                found.push(copy);
            } else {
                let inside = folders_in(&copy, MAX_ENTRIES_PER_COPY);
                found.extend(inside.into_iter().filter(is_project));
            }
        }
    }
    found
}

/// The folder a new project goes into, seen from an existing one: its parent.
/// For a cloud project that is the library around the cache, because nobody would
/// look for a plain local project inside the cache.
pub fn library_folder(project_root: &Path) -> Option<&Path> {
    project_root
        .ancestors()
        .skip(2)
        .take(2)
        .find(|dir| dir.file_name().is_some_and(|name| name == CLOUD_CACHE_DIR))
        .and_then(Path::parent)
        .or_else(|| project_root.parent())
}

/// Enumerate Typeward projects under `root`: one folder per project, and the
/// local copies of cloud projects.
pub fn list_projects(root: &Path) -> Result<Vec<Project>, ProjectError> {
    if !root.exists() {
        return Ok(vec![]);
    }
    if !root.is_dir() {
        return Err(ProjectError::NotADirectory(root.to_string_lossy().into()));
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if !project_json_path(&path).exists() {
            continue;
        }
        if let Ok(project) = read_project(&path) {
            out.push(project);
        }
    }
    let cloud = cloud_project_folders(root);
    out.extend(cloud.iter().filter_map(|dir| read_project(dir).ok()));
    out.sort_by_key(|a| a.name.to_lowercase());
    Ok(out)
}

/// Like `list_projects` but attaches filesystem timestamps (created/modified)
/// so the Projects screen can offer date-based sorts and activity cards
/// without persisting volatile mtimes into project.json.
pub fn list_project_listings(root: &Path) -> Result<Vec<ProjectListing>, ProjectError> {
    let projects = list_projects(root)?;
    Ok(projects
        .into_iter()
        .map(|project| {
            let (created_at, modified_at) = project_fs_times(&project);
            ProjectListing {
                project,
                created_at,
                modified_at,
            }
        })
        .collect())
}

/// (created, modified) epoch-millis for a project. "Modified" is the newest of
/// the folder and root-file mtimes (a content edit bumps the root file; adding
/// a file bumps the folder). "Created" falls back to the modified time on
/// filesystems that don't record a birth time (e.g. some Linux setups).
fn project_fs_times(project: &Project) -> (Option<i64>, Option<i64>) {
    let root = Path::new(&project.root_path);
    let folder_meta = fs::metadata(root).ok();
    let file_meta = fs::metadata(root.join(&project.root_file)).ok();

    let to_ms = |t: std::time::SystemTime| -> Option<i64> {
        t.duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|d| d.as_millis() as i64)
    };

    let folder_mtime = folder_meta.as_ref().and_then(|m| m.modified().ok());
    let file_mtime = file_meta.as_ref().and_then(|m| m.modified().ok());
    let modified = match (folder_mtime, file_mtime) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    };

    let created = folder_meta
        .as_ref()
        .and_then(|m| m.created().ok())
        .or(modified);

    (created.and_then(to_ms), modified.and_then(to_ms))
}

/// Read-modify-write the project's deadline (`None` clears it). Returns the
/// updated project. Deadlines are plain ISO dates; the caller validates shape.
pub fn set_deadline(root: &Path, deadline: Option<String>) -> Result<Project, ProjectError> {
    update_project(root, |project| {
        project.deadline = deadline;
        Ok(())
    })
}

const MAX_TAGS: usize = 32;
const MAX_TAG_LEN: usize = 48;
const MAX_SPACE_ID_LEN: usize = 64;
const MAX_PROJECT_NAME_LEN: usize = 128;

/// Trim, reject control chars / empty / over-long, dedupe case-insensitively
/// (keeping first casing), and cap the count. Enforced at the data layer so the
/// invariant holds regardless of caller.
pub fn normalize_tags(tags: Vec<String>) -> Result<Vec<String>, ProjectError> {
    let mut out: Vec<String> = Vec::new();
    for raw in tags {
        let t = raw.trim();
        if t.is_empty() {
            continue;
        }
        if t.chars().any(|c| c.is_control()) || t.chars().count() > MAX_TAG_LEN {
            return Err(ProjectError::InvalidTag(raw));
        }
        if out.iter().any(|e| e.eq_ignore_ascii_case(t)) {
            continue;
        }
        if out.len() >= MAX_TAGS {
            return Err(ProjectError::TooManyTags);
        }
        out.push(t.to_string());
    }
    Ok(out)
}

fn validate_space_id(space: &str) -> Result<(), ProjectError> {
    if space.is_empty()
        || space.chars().count() > MAX_SPACE_ID_LEN
        || space.chars().any(|c| c.is_control())
    {
        return Err(ProjectError::InvalidSpace(space.to_string()));
    }
    Ok(())
}

/// Trim + validate a user-supplied display name.
pub fn normalize_project_name(name: &str) -> Result<String, ProjectError> {
    let t = name.trim();
    if t.is_empty() || t.chars().count() > MAX_PROJECT_NAME_LEN || t.chars().any(|c| c.is_control())
    {
        return Err(ProjectError::InvalidProjectName(name.to_string()));
    }
    Ok(t.to_string())
}

pub fn set_tags(root: &Path, tags: Vec<String>) -> Result<Project, ProjectError> {
    let tags = normalize_tags(tags)?;
    update_project(root, |project| {
        project.tags = tags;
        Ok(())
    })
}

pub fn set_space(root: &Path, space: Option<String>) -> Result<Project, ProjectError> {
    let space = match space {
        Some(s) => {
            let t = s.trim().to_string();
            validate_space_id(&t)?;
            Some(t)
        }
        None => None,
    };
    update_project(root, |project| {
        project.space = space;
        Ok(())
    })
}

pub fn set_trashed(root: &Path, trashed_at: Option<i64>) -> Result<Project, ProjectError> {
    update_project(root, |project| {
        project.trashed_at = trashed_at;
        Ok(())
    })
}

pub fn set_archived(root: &Path, archived: bool) -> Result<Project, ProjectError> {
    update_project(root, |project| {
        project.archived = archived;
        Ok(())
    })
}

/// Stamp the last-opened time (epoch millis). Writing into `.typeward/` bumps
/// only the sidecar dir's mtime, not the project folder / root-file mtimes that
/// drive the modified-sort — so this is safe to call on every open.
pub fn touch_opened(root: &Path, at_ms: i64) -> Result<(), ProjectError> {
    update_project(root, |project| {
        project.last_opened_at = Some(at_ms);
        Ok(())
    })
    .map(drop)
}

const VALID_BUILD_ENGINES: &[&str] = &["pdflatex", "xelatex", "lualatex", "tectonic"];

/// The curated recipe values, mirroring the strict `BuildRecipe` enum in
/// `compile/options.rs`. Kept in sync by a two-sided drift test there, exactly like
/// `VALID_BUILD_ENGINES` mirrors `LatexEngine`.
pub const VALID_BUILD_RECIPES: &[&str] =
    &["latexmk", "engine-only", "engine-bibtex", "engine-biber"];

/// Set (or clear with `None`) the per-project build config. The engine and
/// recipe strings are validated against their fixed sets so an unknown value
/// never reaches the compile command (which maps each to a strict enum).
pub fn set_build(root: &Path, build: Option<ProjectBuild>) -> Result<Project, ProjectError> {
    if let Some(b) = &build {
        if let Some(engine) = &b.engine
            && !VALID_BUILD_ENGINES.contains(&engine.as_str())
        {
            return Err(ProjectError::InvalidBuildEngine(engine.clone()));
        }
        if let Some(recipe) = &b.recipe
            && !VALID_BUILD_RECIPES.contains(&recipe.as_str())
        {
            return Err(ProjectError::InvalidBuildRecipe(recipe.clone()));
        }
    }
    update_project(root, |project| {
        project.build = build;
        Ok(())
    })
}

const MAX_LANGUAGES: usize = 8;

/// Set the languages the spelling is checked in, or leave them to the document
/// with an empty list.
pub fn set_languages(root: &Path, languages: Vec<String>) -> Result<Project, ProjectError> {
    if languages.len() > MAX_LANGUAGES {
        return Err(ProjectError::TooManyLanguages(MAX_LANGUAGES));
    }
    if let Some(bad) = languages
        .iter()
        .find(|tag| !crate::integrations::spell::languages::is_valid_tag(tag))
    {
        return Err(ProjectError::InvalidLanguage(bad.clone()));
    }
    update_project(root, |project| {
        project.languages = languages;
        Ok(())
    })
}

/// Point the project at a different entry file. The path must be a validated,
/// existing project-relative file whose extension matches the project format
/// (`tex` for LaTeX, `typ` for Typst) so the picker can't retarget compile at an
/// unrelated file. `write_project` re-validates `rootFile` (leading-dash guard).
pub fn set_root_file(root: &Path, rel_path: &str) -> Result<Project, ProjectError> {
    let rel_path = &rel_path.replace('\\', "/");
    let rel = validate_project_relative_path(rel_path)?;
    let resolved = resolve_existing_project_path(root, rel_path)?;
    if !resolved.is_file() {
        return Err(ProjectError::NoRootFile);
    }
    update_project(root, |project| {
        let expected_ext = match project.format {
            ProjectFormat::Latex => "tex",
            ProjectFormat::Typst => "typ",
        };
        let ext_ok = Path::new(rel_path)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case(expected_ext))
            .unwrap_or(false);
        if !ext_ok {
            return Err(ProjectError::InvalidRootFileExtension(rel_path.to_string()));
        }
        project.root_file = rel.to_string_lossy().replace('\\', "/");
        Ok(())
    })
}

/// Rewrite the display name only. Folder rename is deliberately out of scope
/// (it would invalidate the registered-root registry, the watcher, open-editor
/// URLs, and the cloud/git bindings) — the folder name only surfaces in the
/// import picker.
pub fn rename(root: &Path, name: String) -> Result<Project, ProjectError> {
    let name = normalize_project_name(&name)?;
    update_project(root, |project| {
        project.name = name;
        Ok(())
    })
}

/// Move a project folder to the OS trash (Recycle Bin / Trash / freedesktop).
/// Recoverable, so the UI confirms with a plain dialog rather than a typed
/// confirmation. Mobile has no trash concept — fall back to a hard delete.
pub fn delete_project(root: &Path) -> Result<(), ProjectError> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    trash::delete(root).map_err(|e| ProjectError::Trash(e.to_string()))?;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    fs::remove_dir_all(root)?;
    remove_leftover_cloud_folder(root);
    Ok(())
}

/// A cloud project that started empty has a folder of its own around it, with
/// nothing else in it than the state of its first sync. Take that along when the
/// project goes. Best effort: a leftover does no harm.
fn remove_leftover_cloud_folder(project_root: &Path) {
    let Some(folder) = project_root.parent() else {
        return;
    };
    let in_cache = folder
        .ancestors()
        .nth(2)
        .and_then(Path::file_name)
        .is_some_and(|name| name == CLOUD_CACHE_DIR);
    let Ok(mut entries) = fs::read_dir(folder) else {
        return;
    };
    let is_project = project_json_path(folder).exists();
    if in_cache && !is_project && entries.all(|e| e.is_ok_and(|e| e.file_name() == SIDECAR_DIR)) {
        let _ = fs::remove_dir_all(folder);
    }
}

/// Directories dropped wholesale when duplicating (VCS + dependency dirs). The
/// sidecar `.typeward` is handled specially — only its `citations/` survives.
const DUPLICATE_SKIP_DIRS: &[&str] = &[".git", ".svn", ".hg", "node_modules"];

/// Copy a project into a fresh folder of the library, skipping VCS/dependency dirs and
/// most of the sidecar (only `.typeward/citations/` is carried so `\cite`
/// completions stay instant). Returns the new folder and its persisted Project.
/// The copy drops cloud-origin and git bindings (two projects can't push one
/// remote, and the copy has no `.git`) but keeps the reference-library binding.
pub fn duplicate_project(
    source_root: &Path,
    new_name: Option<String>,
) -> Result<(PathBuf, Project), ProjectError> {
    let source = read_project(source_root)?;
    let parent = library_folder(source_root)
        .ok_or_else(|| ProjectError::InvalidRelativePath(source_root.to_string_lossy().into()))?;

    let display_name = match new_name {
        Some(n) => normalize_project_name(&n)?,
        // The auto-generated name bypasses the interactive rename validator, so
        // apply the same length cap here rather than persisting an over-long name.
        None => format!("{} copy", source.name)
            .chars()
            .take(MAX_PROJECT_NAME_LEN)
            .collect(),
    };
    let mut base = sanitize_folder_name(&display_name);
    if base.is_empty() {
        base = sanitize_folder_name(&source.name);
    }
    if base.is_empty() {
        return Err(ProjectError::InvalidProjectName(display_name));
    }

    let dest = free_sibling(parent, &base);

    copy_project_tree(source_root, &dest)?;

    let mut integrations = source.integrations.clone();
    integrations.cloud_origin = None;
    integrations.git = None;

    let project = Project {
        root_path: dest.to_string_lossy().to_string(),
        root_file: source.root_file.clone(),
        format: source.format,
        name: display_name,
        deadline: source.deadline.clone(),
        tags: source.tags.clone(),
        space: source.space.clone(),
        archived: false,
        trashed_at: None,
        last_opened_at: None,
        integrations,
        build: source.build.clone(),
        languages: source.languages.clone(),
    };
    write_project(&project)?;
    Ok((dest, project))
}

fn copy_project_tree(src: &Path, dest: &Path) -> Result<(), ProjectError> {
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let src_path = entry.path();
        let dest_path = dest.join(&name);
        if file_type.is_dir() {
            if name_str == SIDECAR_DIR {
                // Carry only the citations library; project.json is rewritten
                // fresh and snapshots/build/reviews must not travel.
                let citations = src_path.join("citations");
                if citations.is_dir() {
                    copy_dir_recursive(&citations, &dest_path.join("citations"))?;
                }
                continue;
            }
            if DUPLICATE_SKIP_DIRS.contains(&name_str.as_ref()) {
                continue;
            }
            copy_dir_recursive(&src_path, &dest_path)?;
        } else if file_type.is_file() && !is_protected_name(&name_str) {
            fs::copy(&src_path, &dest_path)?;
        }
    }
    Ok(())
}

/// Leaves out a `.git` *file*: in a worktree or a submodule it names the
/// original's repository, and commits made in the copy would land there.
fn copy_dir_recursive(src: &Path, dest: &Path) -> Result<(), ProjectError> {
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let src_path = entry.path();
        let dest_path = dest.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dest_path)?;
        } else if file_type.is_file() && !is_protected_name(&entry.file_name().to_string_lossy()) {
            fs::copy(&src_path, &dest_path)?;
        }
    }
    Ok(())
}

/// Turn an existing folder (e.g. a freshly cloned git repo) into a Typeward
/// project: if it already carries `.typeward/project.json` read it unchanged,
/// otherwise detect the root file and write the metadata. Without this a normal
/// repo clone never appears in the library (`list_projects` requires the
/// sidecar). Errors when no LaTeX/Typst entry is present.
pub fn import_folder_as_project(root: &Path, name: Option<&str>) -> Result<Project, ProjectError> {
    if !root.is_dir() {
        return Err(ProjectError::NotADirectory(root.to_string_lossy().into()));
    }
    ensure_sidecar_git_excluded(root);
    if project_json_path(root).exists() {
        return read_project(root);
    }
    let (root_file, format) = discover_root_file(root)?;
    let name = name
        .map(str::to_string)
        .or_else(|| {
            root.file_name()
                .and_then(|s| s.to_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "Imported project".to_string());
    let project = Project {
        root_path: root.to_string_lossy().to_string(),
        root_file,
        format,
        name,
        ..Default::default()
    };
    write_project(&project)?;
    Ok(project)
}

/// Turn folders that were copied into the projects folder from outside the app
/// into projects. Android's Files app is the only way to bring a whole folder
/// there, because an app gets no path to a folder that the user picks.
#[cfg(any(target_os = "android", test))]
pub fn adopt_plain_folders(projects_root: &Path) {
    for entry in fs::read_dir(projects_root).into_iter().flatten().flatten() {
        let is_visible_dir = entry.file_type().is_ok_and(|t| t.is_dir())
            && !entry.file_name().to_string_lossy().starts_with('.');
        if is_visible_dir && !project_json_path(&entry.path()).exists() {
            // Fails for a folder without a document, which then stays what it is.
            let _ = import_folder_as_project(&entry.path(), None);
        }
    }
}

/// Pick the main file from the top level of a folder: `main.tex`, then the
/// `.tex` file that looks most like a whole document, then a `.typ` file.
pub(crate) fn discover_root_file(root: &Path) -> Result<(String, ProjectFormat), ProjectError> {
    let mut names: Vec<String> = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry.path().is_file()
            && let Ok(name) = entry.file_name().into_string()
            // project.json would name another file: see `read_project`.
            && !name.contains('\\')
        {
            names.push(name);
        }
    }
    names.sort();
    let with_ext = |ext: &str| {
        let names = names
            .iter()
            .filter(|n| Path::new(n).extension().is_some_and(|e| e == ext));
        names.cloned().collect::<Vec<_>>()
    };

    let tex = with_ext("tex");
    if let Some(main) = tex.iter().find(|n| n.eq_ignore_ascii_case("main.tex")) {
        return Ok((main.clone(), ProjectFormat::Latex));
    }
    if let Some(found) = main_tex_file(root, tex) {
        return Ok((found, ProjectFormat::Latex));
    }
    let typ = with_ext("typ");
    let main = typ.iter().find(|n| *n == "main.typ").or(typ.first());
    match main {
        Some(found) => Ok((found.clone(), ProjectFormat::Typst)),
        None => Err(ProjectError::NoRootFile),
    }
}

/// What the first part of a `.tex` file says about its place in the document.
#[derive(Default)]
struct TexHead {
    class: bool,
    body: bool,
    /// The main file that a `% !TEX root = ...` comment names.
    root: Option<String>,
}

fn read_tex_head(path: &Path) -> TexHead {
    const HEAD_BYTES: u64 = 64 * 1024;
    let mut head = TexHead::default();
    let mut bytes = Vec::new();
    // Not through a link: the folder may come from anyone.
    if fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
        && let Ok(file) = fs::File::open(path)
    {
        let _ = std::io::Read::read_to_end(&mut std::io::Read::take(file, HEAD_BYTES), &mut bytes);
    }
    for line in String::from_utf8_lossy(&bytes).lines() {
        let (code, comment) = crate::tex::split_comment(line);
        // A chapter of the `subfiles` package or a `standalone` figure is a
        // whole document as well, but only a part of this one.
        head.class |= code.contains("\\documentclass")
            && !code.contains("{subfiles}")
            && !code.contains("{standalone}");
        head.body |= code.contains("\\begin{document}");
        if let Some((key, name)) = comment.and_then(|c| c.split_once('='))
            && key.trim().eq_ignore_ascii_case("!tex root")
        {
            head.root = Some(name.trim().trim_start_matches("./").to_string());
        }
    }
    head
}

/// The likeliest main file among sorted names: one with both a document class
/// and a body, then one with either. Among equals the one that other files name
/// as their root wins, then a usual name, then the alphabet.
fn main_tex_file(root: &Path, names: Vec<String>) -> Option<String> {
    // A folder with more files at its top level is no single document.
    const MAX_READ: usize = 200;
    const USUAL: &[&str] = &["thesis", "dissertation", "paper", "article", "report", "ms"];

    let heads: Vec<TexHead> = names
        .iter()
        .take(MAX_READ)
        .map(|n| read_tex_head(&root.join(n)))
        .collect();
    let rank = |(i, name): &(usize, &String)| {
        let head = heads.get(*i);
        let likeness = head.map_or(0, |h| match (h.class, h.body) {
            (true, true) => 3,
            (false, true) => 2,
            (true, false) => 1,
            (false, false) => 0,
        });
        let stem = name.trim_end_matches(".tex");
        let named = heads
            .iter()
            .filter_map(|h| h.root.as_deref())
            .any(|r| r == *name || r == stem);
        let usual = USUAL.iter().position(|u| stem.eq_ignore_ascii_case(u));
        (
            std::cmp::Reverse((likeness, named)),
            usual.unwrap_or(USUAL.len()),
            *i,
        )
    };
    let best = names.iter().enumerate().min_by_key(rank)?.1;
    Some(best.clone())
}

pub fn create_project(
    parent: &Path,
    name: &str,
    format: ProjectFormat,
    language: Option<&str>,
) -> Result<Project, ProjectError> {
    let content = format.starter_content(name, language)?;
    let safe_name = sanitize_folder_name(name);
    if safe_name.is_empty() {
        return Err(ProjectError::InvalidProjectName(name.to_string()));
    }
    let root = parent.join(&safe_name);
    if root.exists() {
        return Err(ProjectError::AlreadyExists(root.to_string_lossy().into()));
    }
    fs::create_dir_all(&root)?;

    let root_file = format.default_root_file();
    let root_file_path = root.join(root_file);
    fs::write(&root_file_path, content)?;

    let project = Project {
        root_path: root.to_string_lossy().to_string(),
        root_file: root_file.to_string(),
        format,
        name: name.to_string(),
        ..Default::default()
    };
    write_project(&project)?;
    Ok(project)
}

/// A project around one file that arrived on its own, named after it.
#[cfg(any(target_os = "android", test))]
pub fn create_project_from_file(parent: &Path, source: &Path) -> Result<Project, ProjectError> {
    let file_name = source
        .file_name()
        .and_then(|n| n.to_str())
        // The second one is about project.json: see `read_project`.
        .filter(|n| is_importable_name(n) && !n.contains('\\'))
        .ok_or_else(|| ProjectError::InvalidRelativePath(source.to_string_lossy().into()))?;
    let extension = source.extension().unwrap_or_default().to_ascii_lowercase();
    let format = match extension.to_str() {
        Some("tex") => ProjectFormat::Latex,
        Some("typ") => ProjectFormat::Typst,
        _ => return Err(ProjectError::NoRootFile),
    };
    let stem = source.file_stem().unwrap_or_default().to_string_lossy();
    let mut base = sanitize_folder_name(&stem);
    if base.is_empty() {
        base = "imported".into();
    }
    let dest = free_sibling(parent, &base);

    let staged = crate::fs_ops::StagedDir::new(parent)?;
    fs::copy(source, staged.path().join(file_name))?;
    staged.publish(staged.path(), &dest)?;

    let project = Project {
        root_path: dest.to_string_lossy().to_string(),
        root_file: file_name.to_string(),
        format,
        name: stem.chars().take(MAX_PROJECT_NAME_LEN).collect(),
        ..Default::default()
    };
    write_project(&project)?;
    Ok(project)
}

/// `base` in `parent`, or `base-2`, `base-3` and so on when that is taken.
fn free_sibling(parent: &Path, base: &str) -> PathBuf {
    let mut dest = parent.join(base);
    let mut n = 2;
    while dest.exists() {
        dest = parent.join(format!("{base}-{n}"));
        n += 1;
    }
    dest
}

fn sanitize_folder_name(name: &str) -> String {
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

/// True for a file or folder name that a file system would take for `.git` or
/// `.typeward`, not only one spelled that way. Windows drops trailing dots and
/// spaces, NTFS reads `:` as the start of a stream name and gives long names a
/// short alias (`GIT~1`), and macOS ignores invisible characters on some
/// volumes. Every one of those reaches the real folder.
pub fn is_protected_name(name: &str) -> bool {
    is_git_name(name) || reaches(name, SIDECAR_DIR, "typewa", "ty")
}

fn is_git_name(name: &str) -> bool {
    reaches(name, ".git", "git", "gi")
}

fn reaches(name: &str, folder: &str, short: &str, hashed: &str) -> bool {
    let visible: String = name
        .chars()
        .filter(|c| {
            !matches!(c, '\u{200c}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
                | '\u{206a}'..='\u{206f}' | '\u{feff}')
        })
        .collect();
    let base = visible.split(':').next().unwrap_or_default();
    let base = base.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    if base == folder {
        return true;
    }
    // A short name is up to six characters of the long one and a number, or two
    // characters and a hash once four names in the folder share the first form.
    base.split_once('~').is_some_and(|(stem, number)| {
        let is_hashed = stem
            .strip_prefix(hashed)
            .is_some_and(|hash| hash.len() == 4 && hash.bytes().all(|b| b.is_ascii_hexdigit()));
        !number.is_empty()
            && number.bytes().all(|b| b.is_ascii_digit())
            && (stem == short || is_hashed)
    })
}

/// True for a name that Windows does not store as an ordinary file: a device
/// (`nul.tex` is one too) or a `:` stream.
#[cfg(not(target_os = "ios"))]
pub(crate) fn is_special_on_windows(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default();
    let stem = stem.trim_end().to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "1" | "2"
                    | "3"
                    | "4"
                    | "5"
                    | "6"
                    | "7"
                    | "8"
                    | "9"
                    | "\u{b9}"
                    | "\u{b2}"
                    | "\u{b3}"
            )
        })
    };
    name.contains(':')
        || ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
        || numbered("COM")
        || numbered("LPT")
}

/// True when a name that arrived from outside (a zip, a template) can be created
/// inside a project as the plain file or folder it claims to be.
pub fn is_importable_name(name: &str) -> bool {
    #[cfg(windows)]
    if is_special_on_windows(name) {
        return false;
    }
    !name.starts_with('-') && !is_protected_name(name)
}

pub fn validate_project_relative_path(rel_path: &str) -> Result<PathBuf, ProjectError> {
    if rel_path.trim().is_empty() {
        return Err(ProjectError::InvalidRelativePath(rel_path.to_string()));
    }

    let path = Path::new(rel_path);
    if path.is_absolute() {
        return Err(ProjectError::InvalidRelativePath(rel_path.to_string()));
    }

    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                // Reject components that a downstream CLI would parse as an
                // option flag. project.rootFile flows straight into latexmk /
                // pdflatex / tectonic / typst as a positional argument; a file
                // named `-shell-escape` or `-output-directory=...` would
                // otherwise be interpreted as a flag (argument injection).
                if part.to_string_lossy().starts_with('-') {
                    return Err(ProjectError::InvalidRelativePath(rel_path.to_string()));
                }
                out.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(ProjectError::InvalidRelativePath(rel_path.to_string()));
            }
        }
    }

    if out.as_os_str().is_empty() {
        return Err(ProjectError::InvalidRelativePath(rel_path.to_string()));
    }
    Ok(out)
}

pub fn resolve_existing_project_path(root: &Path, rel_path: &str) -> Result<PathBuf, ProjectError> {
    let rel = validate_project_relative_path(rel_path)?;
    let root = root.canonicalize()?;
    let resolved = root.join(rel).canonicalize()?;
    if !resolved.starts_with(&root) {
        return Err(ProjectError::PathEscapesRoot(
            resolved.to_string_lossy().into_owned(),
        ));
    }
    Ok(resolved)
}

/// Where a project-relative path may be written, renamed or removed: inside the
/// project, and not in a `.git` or `.typeward` at any depth. Git runs what
/// `.git/hooks` and `.git/config` name, so a write there runs programs.
///
/// The last part of the path is not followed, so a caller that would write
/// through a link has to look at it with `symlink_metadata`.
pub fn resolve_project_write_path(root: &Path, rel_path: &str) -> Result<PathBuf, ProjectError> {
    resolve_write_path(root, rel_path, false)
}

/// The same for what the app keeps in the `.typeward` of the project itself:
/// comments, chats and the reference library.
pub fn resolve_own_write_path(root: &Path, rel_path: &str) -> Result<PathBuf, ProjectError> {
    resolve_write_path(root, rel_path, true)
}

fn resolve_write_path(root: &Path, rel_path: &str, own: bool) -> Result<PathBuf, ProjectError> {
    let rel = validate_project_relative_path(rel_path)?;
    let root = root.canonicalize()?;
    let path = root.join(&rel);
    let parent = path
        .parent()
        .ok_or_else(|| ProjectError::InvalidRelativePath(rel_path.to_string()))?;
    let existing_parent = canonical_existing_ancestor(parent)?;
    let Ok(real_parent) = existing_parent.strip_prefix(&root) else {
        return Err(ProjectError::PathEscapesRoot(
            existing_parent.to_string_lossy().into_owned(),
        ));
    };
    // The real one too: a project can bring a link that leads into its `.git`.
    for place in [rel.as_path(), real_parent] {
        let mut names = place.iter().peekable();
        if own {
            names.next_if(|first| *first == SIDECAR_DIR);
        }
        if names.any(|name| is_protected_name(&name.to_string_lossy())) {
            return Err(ProjectError::ProtectedPath(rel_path.to_string()));
        }
    }
    Ok(path)
}

fn canonical_existing_ancestor(path: &Path) -> Result<PathBuf, ProjectError> {
    let mut current = path;
    loop {
        if current.exists() {
            return Ok(current.canonicalize()?);
        }
        current = current.parent().ok_or_else(|| {
            ProjectError::InvalidRelativePath(path.to_string_lossy().into_owned())
        })?;
    }
}

// ----- Runtime trust boundary --------------------------------------------
//
// Threat model: webview XSS == arbitrary IPC. The custom file IPC, compile,
// snapshot, synctex, watcher, and git commands all validate paths relative to
// a *renderer-supplied* root — on their own they'd let a compromised webview
// read/write/compile anywhere the OS user can reach (e.g. ~/.ssh). Two gates
// bound that surface:
//
//   - the registry of project roots the user actually opened this session
//     (`register_root` is called only from the trusted open/list/create/import
//     paths, never from an unproven renderer path). File IO, compile,
//     snapshots, synctex, the watcher, and existing-repo git ops require the
//     root to be registered.
//   - the configured projects root, for validating brand-new destinations
//     (git clone) that aren't projects yet.

static OPENED_ROOTS: OnceLock<RwLock<HashSet<PathBuf>>> = OnceLock::new();
static PROJECTS_ROOT: OnceLock<RwLock<Option<PathBuf>>> = OnceLock::new();

fn opened_roots() -> &'static RwLock<HashSet<PathBuf>> {
    OPENED_ROOTS.get_or_init(|| RwLock::new(HashSet::new()))
}

fn projects_root_cell() -> &'static RwLock<Option<PathBuf>> {
    PROJECTS_ROOT.get_or_init(|| RwLock::new(None))
}

/// Record a project root the user opened. Call ONLY from trusted command paths
/// (open/list/create/import) that have proven the path is a real project.
///
/// A folder inside `.git` is no project: every check below looks at names in the
/// root, so git's own files would be ordinary ones there.
pub fn register_root(root: &Path) {
    if let Ok(canon) = root.canonicalize()
        && !is_inside_git_folder(&canon)
    {
        opened_roots()
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(canon);
    }
}

/// True if `root` canonicalizes to a project root opened this session.
pub fn is_registered_root(root: &Path) -> bool {
    let Ok(canon) = root.canonicalize() else {
        return false;
    };
    opened_roots()
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .contains(&canon)
}

/// Canonical registered-root gate. Every command taking a renderer-supplied
/// project root must route through this: on its own the custom file IPC,
/// compile, snapshots, synctex, the watcher, and existing-repo git ops validate
/// paths relative to whatever root the webview hands them, so a compromised
/// renderer could reach `~/.ssh` without it. Returns `Err` for any root the
/// user did not open this session. (Prefer this to raw `is_registered_root` in
/// new callers so the gate stays a single chokepoint.)
pub fn require_registered_root(root: &Path) -> Result<(), ProjectError> {
    if is_registered_root(root) {
        Ok(())
    } else {
        Err(ProjectError::UnregisteredRoot(
            root.to_string_lossy().into_owned(),
        ))
    }
}

/// Like `require_registered_root` but also accepts a brand-new destination
/// under the configured projects root (clone/init/template targets that aren't
/// projects yet). Route new-destination commands through this.
#[cfg(desktop)]
pub fn require_new_or_registered_root(root: &Path) -> Result<(), ProjectError> {
    if is_registered_root(root) || is_new_path_under_projects_root(root) {
        Ok(())
    } else {
        Err(ProjectError::UnregisteredRoot(
            root.to_string_lossy().into_owned(),
        ))
    }
}

/// Record the configured projects root (persisted-settings value, read at
/// startup and on settings save).
pub fn set_projects_root(root: &Path) {
    let canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    *projects_root_cell()
        .write()
        .unwrap_or_else(|e| e.into_inner()) = Some(canon);
}

/// True if a not-yet-existing path (e.g. a clone destination) sits under the
/// configured projects root. The leaf doesn't exist yet, so the nearest
/// existing ancestor is canonicalized for the prefix check.
pub fn is_path_under_projects_root(path: &Path) -> bool {
    let guard = projects_root_cell()
        .read()
        .unwrap_or_else(|e| e.into_inner());
    let Some(root) = guard.as_ref() else {
        return false;
    };
    match canonical_existing_ancestor(path) {
        Ok(ancestor) => {
            ancestor.starts_with(root)
                && !is_inside_git_folder(&ancestor)
                && !is_inside_git_folder(path)
        }
        Err(_) => false,
    }
}

/// True for `.git` itself and for everything in it.
fn is_inside_git_folder(path: &Path) -> bool {
    path.components().any(|part| {
        let name = part.as_os_str().to_string_lossy();
        matches!(part, std::path::Component::Normal(_)) && is_git_name(&name)
    })
}

pub fn is_new_path_under_projects_root(path: &Path) -> bool {
    is_path_under_projects_root(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static TEST_COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_dir() -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let mut dir = crate::test_files::root();
        dir.push(format!("typeward-test-{}-{}", std::process::id(), id));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_file_on_its_own_becomes_a_project() {
        let parent = temp_dir();
        let incoming = temp_dir();
        let source = incoming.join("Má práce.tex");
        fs::write(&source, "hello").unwrap();

        let first = create_project_from_file(&parent, &source).unwrap();
        assert_eq!(first.name, "Má práce");
        assert_eq!(first.root_file, "Má práce.tex");
        assert!(matches!(first.format, ProjectFormat::Latex));
        let root = PathBuf::from(&first.root_path);
        assert_eq!(
            fs::read_to_string(root.join("Má práce.tex")).unwrap(),
            "hello"
        );
        assert_eq!(read_project(&root).unwrap().root_file, "Má práce.tex");

        // The same file again must not land in the first project.
        fs::write(&source, "other").unwrap();
        let second = create_project_from_file(&parent, &source).unwrap();
        assert_ne!(second.root_path, first.root_path);
        assert_eq!(
            fs::read_to_string(root.join("Má práce.tex")).unwrap(),
            "hello"
        );
        assert_eq!(list_projects(&parent).unwrap().len(), 2);

        for bad in ["-shell-escape.tex", "refs.bib", "photo.png"] {
            let source = incoming.join(bad);
            fs::write(&source, "x").unwrap();
            assert!(create_project_from_file(&parent, &source).is_err(), "{bad}");
        }
        assert_eq!(fs::read_dir(&parent).unwrap().count(), 2);
    }

    #[test]
    fn a_folder_copied_in_from_outside_becomes_a_project() {
        let parent = temp_dir();
        for (dir, file) in [
            ("thesis", "main.tex"),
            ("pictures", "cat.png"),
            (".remote-cache", "main.tex"),
        ] {
            fs::create_dir_all(parent.join(dir)).unwrap();
            fs::write(parent.join(dir).join(file), "x").unwrap();
        }
        adopt_plain_folders(&parent);
        let found = list_projects(&parent).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].name.as_str(), found[0].root_file.as_str()),
            ("thesis", "main.tex")
        );
        assert!(!sidecar_dir(&parent.join("pictures")).exists());
    }

    #[test]
    fn round_trips_project_json() {
        let dir = temp_dir();
        let project = create_project(&dir, "Test", ProjectFormat::Latex, None).unwrap();
        let read = read_project(Path::new(&project.root_path)).unwrap();
        assert_eq!(read.name, "Test");
        assert_eq!(read.root_file, "main.tex");
        assert!(matches!(read.format, ProjectFormat::Latex));
    }

    #[test]
    fn write_project_stamps_schema_version() {
        let dir = temp_dir();
        let project = create_project(&dir, "Stamped", ProjectFormat::Latex, None).unwrap();
        let raw = fs::read_to_string(project_json_path(Path::new(&project.root_path))).unwrap();
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            value.get("schemaVersion").and_then(|v| v.as_u64()),
            Some(CURRENT_PROJECT_SCHEMA)
        );
    }

    #[test]
    fn read_project_accepts_missing_schema_version() {
        // Older project.json files predate the schemaVersion field; they must
        // still load (treated as the current schema).
        let dir = temp_dir();
        fs::create_dir_all(dir.join(SIDECAR_DIR)).unwrap();
        fs::write(
            project_json_path(&dir),
            r#"{
  "rootPath": "ignored",
  "rootFile": "main.tex",
  "format": "latex",
  "name": "Legacy"
}"#,
        )
        .unwrap();
        let read = read_project(&dir).unwrap();
        assert_eq!(read.name, "Legacy");
    }

    #[test]
    fn read_project_drops_legacy_starred_key_on_next_write() {
        // The `starred` field was removed; legacy project.json files carrying it
        // must still deserialize (serde ignores unknown keys) and the stale key
        // must not survive the next metadata write.
        let dir = temp_dir();
        fs::create_dir_all(dir.join(SIDECAR_DIR)).unwrap();
        fs::write(
            project_json_path(&dir),
            r#"{
  "rootPath": "ignored",
  "rootFile": "main.tex",
  "format": "latex",
  "name": "Starry",
  "starred": true
}"#,
        )
        .unwrap();
        let read = read_project(&dir).unwrap();
        assert_eq!(read.name, "Starry");

        write_project(&read).unwrap();
        let raw = fs::read_to_string(project_json_path(&dir)).unwrap();
        assert!(!raw.contains("starred"));
    }

    #[test]
    fn read_project_tolerates_unknown_future_schema_version() {
        // A newer app version may have written a higher schema; load it
        // best-effort rather than bricking the project.
        let dir = temp_dir();
        fs::create_dir_all(dir.join(SIDECAR_DIR)).unwrap();
        fs::write(
            project_json_path(&dir),
            r#"{
  "schemaVersion": 999,
  "rootPath": "ignored",
  "rootFile": "main.tex",
  "format": "latex",
  "name": "FromTheFuture"
}"#,
        )
        .unwrap();
        let read = read_project(&dir).unwrap();
        assert_eq!(read.name, "FromTheFuture");
    }

    #[test]
    fn ensure_sidecar_git_excluded_is_idempotent_and_git_only() {
        // No .git → no-op (no file created).
        let plain = temp_dir();
        ensure_sidecar_git_excluded(&plain);
        assert!(!plain.join(".git").exists());

        // With .git/info → writes `.typeward/` once, even across repeat calls
        // and without clobbering existing entries.
        let repo = temp_dir();
        let info = repo.join(".git").join("info");
        fs::create_dir_all(&info).unwrap();
        fs::write(info.join("exclude"), "# git ls-files exclude\n*.log\n").unwrap();
        ensure_sidecar_git_excluded(&repo);
        ensure_sidecar_git_excluded(&repo);
        let contents = fs::read_to_string(info.join("exclude")).unwrap();
        assert_eq!(contents.matches(".typeward/").count(), 1);
        assert!(contents.contains("*.log"));
    }

    #[test]
    fn deadline_round_trips_and_clears() {
        let dir = temp_dir();
        let project = create_project(&dir, "Deadline", ProjectFormat::Latex, None).unwrap();
        assert!(project.deadline.is_none());

        let root = Path::new(&project.root_path);
        let set = set_deadline(root, Some("2026-07-01".into())).unwrap();
        assert_eq!(set.deadline.as_deref(), Some("2026-07-01"));
        assert_eq!(
            read_project(root).unwrap().deadline.as_deref(),
            Some("2026-07-01")
        );

        let cleared = set_deadline(root, None).unwrap();
        assert!(cleared.deadline.is_none());
        assert!(read_project(root).unwrap().deadline.is_none());
    }

    #[test]
    fn listings_attach_filesystem_timestamps() {
        let dir = temp_dir();
        create_project(&dir, "Timed", ProjectFormat::Typst, None).unwrap();
        let listings = list_project_listings(&dir).unwrap();
        assert_eq!(listings.len(), 1);
        assert!(listings[0].modified_at.is_some());
        // `created` falls back to `modified` when birth time is unavailable, so
        // it should always be populated for a folder we just created.
        assert!(listings[0].created_at.is_some());
    }

    #[test]
    fn list_skips_folders_without_sidecar() {
        let dir = temp_dir();
        create_project(&dir, "Real", ProjectFormat::Typst, None).unwrap();
        fs::create_dir_all(dir.join("Plain")).unwrap();
        let projects = list_projects(&dir).unwrap();
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].name, "Real");
    }

    /// A cloud project at `<cache>/webdav/<rel>`, the way the app binds one.
    fn cloud_project(projects_root: &Path, rel: &str, name: &str) -> PathBuf {
        let dir = projects_root.join(".remote-cache/webdav").join(rel);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("main.tex"), "text").unwrap();
        import_folder_as_project(&dir, Some(name)).unwrap();
        update_project_integrations(
            &dir,
            ProjectIntegrations {
                cloud_origin: Some(CloudOrigin {
                    provider: "webdav".into(),
                    account_id: "me@dav.example.com".into(),
                    remote_path: format!("Typeward/{name}"),
                }),
                ..Default::default()
            },
        )
        .unwrap();
        dir
    }

    #[test]
    fn list_includes_the_local_copies_of_cloud_projects() {
        let dir = temp_dir();
        create_project(&dir, "Local", ProjectFormat::Typst, None).unwrap();
        // Adopted from the server: the cache folder is the project.
        let adopted = cloud_project(&dir, "thesis-avxfj0", "Thesis");
        // Started empty: the project sits a level deeper, beside sync state.
        let started = cloud_project(&dir, "paper-k3j2h1/Paper", "Paper");
        let state = dir.join(".remote-cache/webdav/paper-k3j2h1/.typeward/integrations");
        fs::create_dir_all(state).unwrap();
        // A download that never finished, and a project inside a project.
        fs::create_dir_all(dir.join(".remote-cache/webdav/broken-1/chapters")).unwrap();
        create_project(&adopted, "Nested", ProjectFormat::Typst, None).unwrap();

        let listed: Vec<(String, PathBuf, bool)> = list_projects(&dir)
            .unwrap()
            .into_iter()
            .map(|p| {
                let cloud = p.integrations.cloud_origin.is_some();
                (p.name, p.root_path.into(), cloud)
            })
            .collect();
        assert_eq!(
            listed,
            [
                ("Local".to_string(), dir.join("Local"), false),
                ("Paper".to_string(), started, true),
                ("Thesis".to_string(), adopted, true),
            ]
        );
    }

    #[test]
    fn a_large_unfinished_copy_hides_no_other_project() {
        let dir = temp_dir();
        let copy = dir.join(".remote-cache/webdav/a-large");
        fs::create_dir_all(&copy).unwrap();
        for i in 0..MAX_CLOUD_ENTRIES {
            fs::write(copy.join(format!("{i}.txt")), "").unwrap();
        }
        cloud_project(&dir, "paper-1", "Paper");
        cloud_project(&dir, "paper-2/Thesis", "Thesis");
        assert_eq!(list_projects(&dir).unwrap().len(), 2);
    }

    #[test]
    fn listing_cloud_projects_follows_no_link() {
        let outside = temp_dir();
        cloud_project(&outside, "real-1", "Elsewhere");
        let cache = outside.join(".remote-cache");

        let dir = temp_dir();
        fs_ops::test_link_dir(&cache, &dir.join(".remote-cache"));
        assert!(list_projects(&dir).unwrap().is_empty());

        let dir = temp_dir();
        fs::create_dir(dir.join(".remote-cache")).unwrap();
        fs_ops::test_link_dir(&cache.join("webdav"), &dir.join(".remote-cache/webdav"));
        assert!(list_projects(&dir).unwrap().is_empty());

        let dir = temp_dir();
        fs::create_dir_all(dir.join(".remote-cache/webdav/id")).unwrap();
        for link in ["linked", "id/linked"] {
            let link = dir.join(".remote-cache/webdav").join(link);
            fs_ops::test_link_dir(&cache.join("webdav/real-1"), &link);
        }
        assert!(list_projects(&dir).unwrap().is_empty());
    }

    #[test]
    fn a_copy_of_a_cloud_project_is_a_plain_project_in_the_library() {
        let dir = temp_dir();
        for (rel, name) in [("thesis-1", "Thesis"), ("paper-1/Paper", "Paper")] {
            let source = cloud_project(&dir, rel, name);
            fs::create_dir_all(source.join(".typeward/integrations/webdav%3Ame")).unwrap();

            let (dest, copy) = duplicate_project(&source, None).unwrap();

            assert_eq!(dest, dir.join(format!("{name}-copy")));
            assert!(copy.integrations.cloud_origin.is_none());
            assert!(
                read_project(&dest)
                    .unwrap()
                    .integrations
                    .cloud_origin
                    .is_none()
            );
            assert!(!dest.join(".typeward/integrations").exists());
            assert!(
                read_project(&source)
                    .unwrap()
                    .integrations
                    .cloud_origin
                    .is_some()
            );
        }
        // Anywhere else a copy still goes next to its original.
        assert_eq!(
            library_folder(&dir.join("a/b")),
            Some(dir.join("a").as_path())
        );
    }

    #[test]
    fn removing_a_cloud_project_takes_only_its_own_empty_folder_along() {
        let dir = temp_dir();
        let project = cloud_project(&dir, "paper-1/Paper", "Paper");
        let folder = dir.join(".remote-cache/webdav/paper-1");
        fs::create_dir_all(folder.join(".typeward/integrations")).unwrap();

        remove_leftover_cloud_folder(&project);
        assert!(project.exists(), "the project is still there");

        fs::remove_dir_all(&project).unwrap();
        fs::write(folder.join("notes.txt"), "mine").unwrap();
        remove_leftover_cloud_folder(&project);
        assert!(folder.join("notes.txt").exists());

        fs::remove_file(folder.join("notes.txt")).unwrap();
        let settings = project_json_path(&folder);
        fs::write(&settings, "{}").unwrap();
        remove_leftover_cloud_folder(&project);
        assert!(settings.exists(), "the folder is a project itself");

        fs::remove_file(settings).unwrap();
        remove_leftover_cloud_folder(&project);
        assert!(!folder.exists());

        // The shared folders, and a library that only looks empty, stay.
        remove_leftover_cloud_folder(&folder);
        assert!(dir.join(".remote-cache/webdav").exists());
        fs::create_dir_all(dir.join("Plain/.typeward")).unwrap();
        remove_leftover_cloud_folder(&dir.join("Plain/Gone"));
        assert!(dir.join("Plain").exists());
    }

    #[test]
    fn sanitize_folder_name_strips_unsafe_chars() {
        assert_eq!(sanitize_folder_name("My Project!"), "My-Project");
        assert_eq!(sanitize_folder_name("foo/bar"), "foo-bar");
    }

    #[test]
    fn create_project_rejects_empty_sanitized_name() {
        let dir = temp_dir();
        let err = create_project(&dir, " !!! ", ProjectFormat::Latex, None).unwrap_err();
        assert!(matches!(err, ProjectError::InvalidProjectName(_)));
    }

    #[test]
    fn write_project_rejects_unsafe_root_file() {
        let dir = temp_dir();
        let project = Project {
            root_path: dir.to_string_lossy().to_string(),
            root_file: "-shell-escape.tex".into(),
            format: ProjectFormat::Latex,
            name: "Bad".into(),
            ..Default::default()
        };
        let err = write_project(&project).unwrap_err();
        assert!(matches!(err, ProjectError::InvalidRelativePath(_)));
    }

    #[test]
    fn library_metadata_round_trips_and_defaults_empty() {
        let dir = temp_dir();
        let project = create_project(&dir, "Meta", ProjectFormat::Latex, None).unwrap();
        // Fresh projects default to empty/false/none.
        assert!(project.tags.is_empty());
        assert!(project.space.is_none());
        assert!(!project.archived);
        assert!(project.trashed_at.is_none());
        assert!(project.last_opened_at.is_none());

        let root = Path::new(&project.root_path);
        set_tags(root, vec!["ML".into(), "  ml  ".into(), "Draft".into()]).unwrap();
        set_space(root, Some("space-1".into())).unwrap();
        set_archived(root, true).unwrap();
        set_trashed(root, Some(1_720_000_000_001)).unwrap();
        touch_opened(root, 1_720_000_000_000).unwrap();

        let read = read_project(root).unwrap();
        assert_eq!(read.tags, vec!["ML".to_string(), "Draft".to_string()]); // deduped
        assert_eq!(read.space.as_deref(), Some("space-1"));
        assert!(read.archived);
        assert_eq!(read.trashed_at, Some(1_720_000_000_001));
        assert_eq!(read.last_opened_at, Some(1_720_000_000_000));

        // Clearing trash works.
        let untrashed = set_trashed(root, None).unwrap();
        assert!(untrashed.trashed_at.is_none());
        assert!(read_project(root).unwrap().trashed_at.is_none());

        // Clearing space works.
        let cleared = set_space(root, None).unwrap();
        assert!(cleared.space.is_none());
    }

    #[test]
    fn normalize_tags_enforces_limits() {
        assert!(normalize_tags(vec!["\u{0007}bad".into()]).is_err());
        let long = "x".repeat(49);
        assert!(normalize_tags(vec![long]).is_err());
        let many: Vec<String> = (0..40).map(|i| format!("t{i}")).collect();
        assert!(matches!(
            normalize_tags(many).unwrap_err(),
            ProjectError::TooManyTags
        ));
        assert_eq!(
            normalize_tags(vec!["  a ".into(), "".into(), "A".into()]).unwrap(),
            vec!["a".to_string()]
        );
    }

    #[test]
    fn rename_updates_display_name_only() {
        let dir = temp_dir();
        let project = create_project(&dir, "Original", ProjectFormat::Latex, None).unwrap();
        let root = Path::new(&project.root_path);
        let renamed = rename(root, "  Renamed Paper  ".into()).unwrap();
        assert_eq!(renamed.name, "Renamed Paper");
        // Folder path is unchanged.
        assert_eq!(renamed.root_path, project.root_path);
        assert!(rename(root, "   ".into()).is_err());
    }

    #[test]
    fn duplicate_copies_sources_and_resets_state() {
        let dir = temp_dir();
        let project = create_project(&dir, "Source", ProjectFormat::Latex, None).unwrap();
        let root = Path::new(&project.root_path);
        set_trashed(root, Some(1)).unwrap();
        set_tags(root, vec!["keep".into()]).unwrap();
        // Plant a citations file and a snapshot; only the former should copy.
        let cite_dir = sidecar_dir(root).join("citations");
        fs::create_dir_all(&cite_dir).unwrap();
        fs::write(cite_dir.join("local.bib"), "@book{k, title={T}}").unwrap();
        let snap_dir = sidecar_dir(root).join("snapshots");
        fs::create_dir_all(&snap_dir).unwrap();
        fs::write(snap_dir.join("x.snap"), "junk").unwrap();
        // How a worktree and a submodule name their repository.
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("sub/part.tex"), "").unwrap();
        for git in [".git", "sub/.git"] {
            fs::write(root.join(git), "gitdir: /elsewhere").unwrap();
        }

        let (dest, copy) = duplicate_project(root, None).unwrap();
        assert!(!dest.join(".git").exists());
        assert!(!dest.join("sub/.git").exists());
        assert!(dest.join("sub/part.tex").exists());
        assert_eq!(copy.name, "Source copy");
        assert_eq!(copy.tags, vec!["keep".to_string()]);
        assert!(copy.trashed_at.is_none()); // reset
        assert!(dest.join("main.tex").exists());
        assert!(
            dest.join(".typeward")
                .join("citations")
                .join("local.bib")
                .exists()
        );
        assert!(!dest.join(".typeward").join("snapshots").exists());
    }

    #[test]
    fn set_root_file_requires_existing_matching_extension() {
        let dir = temp_dir();
        let project = create_project(&dir, "Roots", ProjectFormat::Latex, None).unwrap();
        let root = Path::new(&project.root_path);

        // A second .tex entry that exists and matches the format switches cleanly.
        fs::write(root.join("chapter.tex"), "\\section{X}").unwrap();
        let updated = set_root_file(root, "chapter.tex").unwrap();
        assert_eq!(updated.root_file, "chapter.tex");
        assert_eq!(read_project(root).unwrap().root_file, "chapter.tex");

        // Wrong extension for a LaTeX project is rejected even when the file exists.
        fs::write(root.join("notes.typ"), "= Notes").unwrap();
        let err = set_root_file(root, "notes.typ").unwrap_err();
        assert!(matches!(err, ProjectError::InvalidRootFileExtension(_)));

        // A non-existent file is rejected (canonicalize fails before the ext check).
        assert!(set_root_file(root, "ghost.tex").is_err());

        // Traversal / dash-flag names are rejected by the shared validator.
        assert!(set_root_file(root, "../outside.tex").is_err());

        fs::create_dir(root.join("text")).unwrap();
        fs::write(root.join("text/main.tex"), "text").unwrap();
        let updated = set_root_file(root, "text/main.tex").unwrap();
        assert_eq!(
            updated.root_file, "text/main.tex",
            "the same on every system"
        );
        #[cfg(windows)]
        assert_eq!(
            set_root_file(root, "text\\main.tex").unwrap().root_file,
            "text/main.tex"
        );
    }

    #[test]
    fn set_languages_keeps_the_choice_and_refuses_what_is_no_language() {
        let dir = temp_dir();
        let project = create_project(&dir, "Languages", ProjectFormat::Latex, None).unwrap();
        let root = Path::new(&project.root_path);
        assert!(project.languages.is_empty());

        set_languages(root, vec!["cs".into(), "pt-BR".into()]).unwrap();
        assert_eq!(read_project(root).unwrap().languages, ["cs", "pt-BR"]);

        for bad in ["../cs", "CS", ""] {
            assert!(matches!(
                set_languages(root, vec![bad.into()]).unwrap_err(),
                ProjectError::InvalidLanguage(_)
            ));
        }
        assert!(set_languages(root, vec!["cs".into(); 9]).is_err());

        set_languages(root, Vec::new()).unwrap();
        let raw = fs::read_to_string(project_json_path(root)).unwrap();
        assert!(!raw.contains("languages"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn set_build_validates_recipe_and_engine() {
        let dir = temp_dir();
        let project = create_project(&dir, "Recipe", ProjectFormat::Latex, None).unwrap();
        let root = Path::new(&project.root_path);

        for recipe in VALID_BUILD_RECIPES {
            let build = ProjectBuild {
                recipe: Some((*recipe).to_string()),
                ..Default::default()
            };
            assert!(
                set_build(root, Some(build)).is_ok(),
                "recipe {recipe} should be accepted"
            );
        }

        let bad = ProjectBuild {
            recipe: Some("engine-nonsense".into()),
            ..Default::default()
        };
        assert!(matches!(
            set_build(root, Some(bad)).unwrap_err(),
            ProjectError::InvalidBuildRecipe(_)
        ));

        let bad_engine = ProjectBuild {
            engine: Some("ghostscript".into()),
            ..Default::default()
        };
        assert!(matches!(
            set_build(root, Some(bad_engine)).unwrap_err(),
            ProjectError::InvalidBuildEngine(_)
        ));
    }

    #[test]
    fn read_project_rejects_root_file_that_escapes_root() {
        let dir = temp_dir();
        fs::create_dir_all(dir.join(SIDECAR_DIR)).unwrap();
        fs::write(
            project_json_path(&dir),
            r#"{
  "rootPath": "ignored",
  "rootFile": "../outside.tex",
  "format": "latex",
  "name": "Bad"
}"#,
        )
        .unwrap();

        let err = read_project(&dir).expect_err("unsafe rootFile should be rejected");
        assert!(err.to_string().contains("invalid project-relative path"));
    }

    #[test]
    fn read_project_understands_a_main_file_saved_on_windows() {
        let dir = temp_dir();
        fs::create_dir_all(dir.join(SIDECAR_DIR)).unwrap();
        let write = |root_file: &str| {
            let json = serde_json::json!({
                "rootPath": "ignored", "rootFile": root_file, "format": "latex", "name": "Moved"
            });
            fs::write(project_json_path(&dir), json.to_string()).unwrap();
        };
        write("text\\main.tex");
        assert_eq!(read_project(&dir).unwrap().root_file, "text/main.tex");
        for outside in [
            "..\\outside.tex",
            "text\\..\\..\\outside.tex",
            "text\\-shell-escape.tex",
        ] {
            write(outside);
            assert!(read_project(&dir).is_err(), "{outside}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_name_with_a_backslash_is_never_the_main_file() {
        let dir = temp_dir();
        fs::write(dir.join("..\\x.tex"), "\\documentclass{article}").unwrap();
        assert!(discover_root_file(&dir).is_err());
        assert!(set_root_file(&dir, "..\\x.tex").is_err());
        assert!(create_project_from_file(&dir, &dir.join("..\\x.tex")).is_err());
        fs::write(dir.join("paper.tex"), "\\documentclass{article}").unwrap();
        assert_eq!(discover_root_file(&dir).unwrap().0, "paper.tex");
    }

    #[test]
    fn project_path_resolution_rejects_parent_and_absolute_paths() {
        let dir = temp_dir();

        for rel in [
            "../outside.tex",
            "/tmp/outside.tex",
            "sections/../../outside.tex",
        ] {
            let err = resolve_existing_project_path(&dir, rel)
                .expect_err("unsafe relative path should be rejected");
            assert!(err.to_string().contains("invalid project-relative path"));
        }
    }

    #[test]
    fn validate_rejects_components_that_look_like_cli_flags() {
        // A root file / project path whose component begins with `-` would be
        // parsed as an option by latexmk/pdflatex/tectonic/typst.
        for rel in [
            "-shell-escape",
            "-output-directory=/tmp",
            "sections/-x.tex",
            "-r.bib",
        ] {
            let err = validate_project_relative_path(rel)
                .expect_err("leading-dash component should be rejected");
            assert!(err.to_string().contains("invalid project-relative path"));
        }
        // Dashes elsewhere in a name remain valid.
        assert!(validate_project_relative_path("my-paper/intro-section.tex").is_ok());
    }

    #[test]
    fn project_write_path_stays_under_canonical_root() {
        let dir = temp_dir();
        let resolved = resolve_project_write_path(&dir, "sections/intro.tex").unwrap();
        assert!(resolved.starts_with(dir.canonicalize().unwrap()));
        assert!(resolved.ends_with(Path::new("sections").join("intro.tex")));
    }

    #[test]
    fn files_of_a_repository_and_of_the_app_are_not_written() {
        let root = temp_dir();
        fs::create_dir_all(root.join(".git/hooks")).unwrap();
        fs::create_dir_all(root.join("figs")).unwrap();
        crate::fs_ops::test_link_dir(&root.join(".git"), &root.join("linked"));
        crate::fs_ops::test_link_dir(&root.join("figs"), &root.join("also figs"));

        for bad in [
            ".git",
            ".git/hooks/pre-commit",
            "./.GIT/config",
            "GIT~1/config",
            ".git::$INDEX_ALLOCATION/config",
            "vendor/template/.git/hooks/post-checkout",
            "linked/config",
            "linked/hooks/pre-commit",
            "chapters/.typeward/project.json",
            ".typeward./project.json",
        ] {
            for check in [resolve_project_write_path, resolve_own_write_path] {
                assert!(
                    matches!(check(&root, bad), Err(ProjectError::ProtectedPath(_))),
                    "{bad} should be refused"
                );
            }
        }
        for fine in [
            "chapters/intro.tex",
            "also figs/plot.png",
            ".gitignore",
            ".github/workflows/build.yml",
        ] {
            assert!(resolve_project_write_path(&root, fine).is_ok(), "{fine}");
        }

        let comments = ".typeward/reviews/a.json";
        assert!(resolve_own_write_path(&root, comments).is_ok());
        assert!(resolve_project_write_path(&root, comments).is_err());
        assert!(resolve_own_write_path(&root, ".typeward/.git/config").is_err());
        // The folder of the app is itself a link into the repository.
        crate::fs_ops::test_link_dir(&root.join(".git"), &root.join(".typeward"));
        assert!(resolve_own_write_path(&root, ".typeward/config").is_err());
    }

    #[test]
    fn registry_gates_only_registered_roots() {
        let opened = temp_dir();
        let other = temp_dir();
        assert!(!is_registered_root(&opened));
        register_root(&opened);
        assert!(is_registered_root(&opened));
        // A sibling directory we never opened stays out.
        assert!(!is_registered_root(&other));
    }

    #[test]
    fn new_path_under_projects_root_accepts_children_rejects_outside() {
        let root = temp_dir();
        set_projects_root(&root);
        // A brand-new child dir (clone destination) is allowed.
        assert!(is_new_path_under_projects_root(&root.join("cloned-repo")));
        assert!(is_new_path_under_projects_root(
            &root.join("nested").join("repo")
        ));
        // Outside the projects root is rejected (parent escape).
        let outside = temp_dir().join("evil");
        assert!(!is_new_path_under_projects_root(&outside));
    }

    #[test]
    fn build_output_goes_into_a_real_folder_only() {
        let root = temp_dir();
        let path = build_output_path(&root, "export.html").unwrap();
        assert_eq!(
            path,
            root.join(".typeward").join("build").join("export.html")
        );
        assert!(path.parent().unwrap().is_dir());

        let elsewhere = temp_dir();
        crate::fs_ops::test_link_dir(&elsewhere, &path);
        assert!(matches!(
            build_output_path(&root, "export.html"),
            Err(ProjectError::LinkedOutput(_))
        ));
        // A neighbour of the link is unaffected.
        assert!(build_output_path(&root, "annotated.pdf").is_ok());

        // The general write path does not leave the project either.
        let root = temp_dir();
        fs::create_dir_all(root.join(".typeward")).unwrap();
        crate::fs_ops::test_link_dir(&elsewhere, &root.join(".typeward/build"));
        assert!(matches!(
            resolve_own_write_path(&root, ".typeward/build/main.pdf"),
            Err(ProjectError::PathEscapesRoot(_))
        ));
    }

    #[test]
    fn two_first_exports_at_once_both_get_their_folder() {
        for _ in 0..50 {
            let root = temp_dir();
            let at_once = std::sync::Barrier::new(4);
            std::thread::scope(|s| {
                for n in 0..4 {
                    let (root, at_once) = (&root, &at_once);
                    s.spawn(move || {
                        at_once.wait();
                        build_output_path(root, &format!("{n}.pdf")).unwrap();
                    });
                }
            });
        }
    }

    #[test]
    fn every_spelling_a_file_system_folds_to_a_protected_folder_is_caught() {
        for name in [
            ".git",
            ".GIT",
            ".git.",
            ".git. .",
            ".git ",
            ".git::$INDEX_ALLOCATION",
            ".git...:stream",
            "GIT~1",
            "git~12",
            ".typeward",
            ".TypeWard.",
            ".typeward:$DATA",
            "TYPEWA~1",
            "GI2837~1",
            "TYE2F0~1",
            ".g\u{200c}it",
        ] {
            assert!(is_protected_name(name), "{name:?}");
        }
        for name in [
            ".gitignore",
            ".gitattributes",
            "git",
            "git~",
            "git~a",
            "typeward",
            "notes~1",
            "gifted~1",
            "gi\u{e9}~1",
            "typing~1",
            ".git-notes",
            "main.tex",
        ] {
            assert!(!is_protected_name(name), "{name:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn names_windows_gives_to_devices_and_streams_cannot_be_imported() {
        for name in [
            "aux", "aux.tex", "NUL", "con.txt", "Com1.log", "LPT9", "conin$", "nul .tex", "a:b",
        ] {
            assert!(!is_importable_name(name), "{name:?}");
        }
        for name in [
            "auxiliary.tex",
            "com10",
            "console.log",
            "main.aux",
            "commands.tex",
        ] {
            assert!(is_importable_name(name), "{name:?}");
        }
    }

    #[test]
    fn overlapping_changes_to_one_project_all_survive() {
        let dir = temp_dir();
        let created = create_project(&dir, "Test", ProjectFormat::Latex, None).unwrap();
        let root = PathBuf::from(&created.root_path);
        for round in 0..40i64 {
            let at_once = std::sync::Barrier::new(4);
            std::thread::scope(|s| {
                s.spawn(|| {
                    at_once.wait();
                    touch_opened(&root, round).unwrap();
                });
                s.spawn(|| {
                    at_once.wait();
                    set_tags(&root, vec![format!("tag{round}")]).unwrap();
                });
                s.spawn(|| {
                    at_once.wait();
                    set_deadline(&root, Some(format!("2027-01-{:02}", round % 28 + 1))).unwrap();
                });
                s.spawn(|| {
                    at_once.wait();
                    rename(&root, format!("Name {round}")).unwrap();
                });
            });
            let now = read_project(&root).unwrap();
            assert_eq!(now.last_opened_at, Some(round));
            assert_eq!(now.tags, [format!("tag{round}")]);
            assert_eq!(now.deadline, Some(format!("2027-01-{:02}", round % 28 + 1)));
            assert_eq!(now.name, format!("Name {round}"));
        }
    }

    #[test]
    fn an_oversized_project_file_is_refused_and_does_not_hide_the_others() {
        let dir = temp_dir();
        create_project(&dir, "Good", ProjectFormat::Latex, None).unwrap();
        let bad = create_project(&dir, "Bad", ProjectFormat::Latex, None).unwrap();
        let bad_root = PathBuf::from(&bad.root_path);
        let path = project_json_path(&bad_root);
        let padded = fs::read_to_string(&path).unwrap() + &" ".repeat(MAX_PROJECT_JSON as usize);
        fs::write(&path, padded).unwrap();
        assert!(matches!(
            read_project(&bad_root),
            Err(ProjectError::ProjectFileTooLarge)
        ));
        let names: Vec<String> = list_projects(&dir)
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(names, ["Good"]);
    }

    #[test]
    fn a_panic_while_the_project_registry_is_locked_does_not_lock_everyone_out() {
        let dir = temp_dir();
        let holder = std::thread::spawn(|| {
            let _roots = opened_roots().write().unwrap_or_else(|e| e.into_inner());
            let _root = projects_root_cell()
                .write()
                .unwrap_or_else(|e| e.into_inner());
            panic!("while holding both locks");
        });
        assert!(holder.join().is_err());
        assert!(opened_roots().is_poisoned());

        register_root(&dir);
        assert!(require_registered_root(&dir).is_ok());
        assert!(!is_registered_root(&dir.join("..")));
        // Only that this answers at all: other tests set the same global.
        is_path_under_projects_root(&dir);
    }

    #[test]
    fn a_folder_of_git_never_becomes_a_project() {
        let dir = temp_dir();
        let git = dir.join("paper/.git");
        fs::create_dir_all(git.join("hooks")).unwrap();
        for inside in [git.clone(), git.join("hooks")] {
            register_root(&inside);
            assert!(!is_registered_root(&inside), "{}", inside.display());
        }
        for (path, inside) in [
            ("paper/.git", true),
            ("paper/.git/hooks", true),
            ("paper/figs/.GIT/new", true),
            ("GIT~1/new", true),
            ("paper/.github", false),
            ("digit/.gitignore", false),
        ] {
            assert_eq!(is_inside_git_folder(&dir.join(path)), inside, "{path}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_starter_document_survives_special_characters_in_the_name() {
        let starter = |format: ProjectFormat, name| format.starter_content(name, None).unwrap();
        let tex = starter(ProjectFormat::Latex, "R&D 50% plan");
        assert!(tex.contains(r"\title{R\&D 50\% plan}"));
        assert!(tex.contains(r"Welcome to R\&D 50\% plan."));
        let typ = starter(ProjectFormat::Typst, "C# notes");
        assert!(typ.starts_with(r"= C\# notes"));
    }

    #[test]
    fn a_project_for_an_unknown_language_leaves_no_folder_behind() {
        let dir = temp_dir();
        for (format, language) in [
            (ProjectFormat::Typst, "cs\")\n#read(\"x"),
            (ProjectFormat::Latex, "ja"),
        ] {
            assert!(matches!(
                create_project(&dir, "Notes", format, Some(language)).unwrap_err(),
                ProjectError::DocumentLanguage(_)
            ));
        }
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);

        let project = create_project(&dir, "Notes", ProjectFormat::Typst, Some("cs")).unwrap();
        let main = Path::new(&project.root_path).join("main.typ");
        assert_eq!(
            fs::read_to_string(main).unwrap(),
            "#set text(lang: \"cs\")\n\n= Notes\n\nWelcome to Notes.\n"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    fn discovered(files: &[(&str, &str)]) -> Option<String> {
        let root = temp_dir();
        for (name, text) in files {
            fs::write(root.join(name), text).unwrap();
        }
        let found = discover_root_file(&root).ok().map(|(name, _)| name);
        let _ = fs::remove_dir_all(&root);
        found
    }

    #[test]
    fn the_main_file_is_the_one_that_is_a_document() {
        const DOC: &str = "\\documentclass{book}\n\\begin{document}\n\\end{document}\n";
        let pick = |files: &[(&str, &str)]| discovered(files).unwrap();

        assert_eq!(
            pick(&[
                ("abstract.tex", "Text."),
                ("macros.tex", ""),
                ("work.tex", DOC)
            ]),
            "work.tex"
        );
        // main.tex wins as it is: its class may come from another file.
        assert_eq!(
            pick(&[("main.tex", "\\input{preamble}"), ("preamble.tex", DOC)]),
            "main.tex"
        );
        assert_eq!(
            pick(&[
                ("a-preamble.tex", "\\documentclass{book}"),
                ("work.tex", "\\input{a-preamble}\\begin{document}"),
            ]),
            "work.tex"
        );
        // Only a comment, a chapter that compiles by itself, and a figure.
        assert_eq!(
            pick(&[
                ("a.tex", "% \\documentclass{x} \\begin{document}"),
                (
                    "b.tex",
                    "\\documentclass[work]{subfiles}\n\\begin{document}"
                ),
                (
                    "c.tex",
                    "\\documentclass[tikz]{standalone}\n\\begin{document}"
                ),
                ("work.tex", DOC),
            ]),
            "work.tex"
        );
        // Several documents: the one the parts belong to, then a usual name.
        assert_eq!(
            pick(&[
                ("a.tex", DOC),
                ("intro.tex", "% !TeX root = ./work.tex\nText."),
                ("thesis.tex", DOC),
                ("work.tex", DOC),
            ]),
            "work.tex"
        );
        assert_eq!(pick(&[("a.tex", DOC), ("Thesis.tex", DOC)]), "Thesis.tex");
        assert_eq!(
            pick(&[("Appendix.tex", DOC), ("Main.tex", "\\input{body}")]),
            "Main.tex"
        );
        // Nothing to go by.
        assert_eq!(pick(&[("b.tex", "x"), ("a.tex", "y")]), "a.tex");
        assert_eq!(pick(&[("abstract.typ", ""), ("main.typ", "")]), "main.typ");
        assert_eq!(discovered(&[("notes.txt", "")]), None);
    }
}
