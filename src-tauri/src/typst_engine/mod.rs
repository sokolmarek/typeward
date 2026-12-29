//! The built-in Typst engine: the official compiler crates, used when no
//! `typst` command-line tool is installed or when the user picks it.
//!
//! It runs in a child process, this same executable started with
//! [`WORKER_ARG`]. A Typst document is a program: it can loop for minutes or
//! hit a compiler bug, and neither can be interrupted from inside a thread.
//! As a process it can be killed by the Stop button and by the compile timeout,
//! and a crash costs one compile instead of the editor and its unsaved text.
//! The worker stays alive between compiles, which is what makes a recompile
//! after a small edit fast.
//!
//! The worker never touches the network. When a document imports a package that
//! is not on disk, the worker names it, and the main process downloads it
//! through the shared outbound client (`packages.rs`) and asks again.

mod engine;
mod host;
mod packages;
mod worker;

#[cfg(desktop)]
pub(crate) use host::forward;
pub use host::{CompileJob, compile};
pub use worker::run as run_worker;

use serde::{Deserialize, Serialize};

use crate::panic_guard::contain;
use std::path::PathBuf;

/// The argument that turns this executable into the worker.
pub const WORKER_ARG: &str = "--typst-worker";

/// The compiler version this build links, for the log and the engine list.
pub const VERSION: &str = "0.15.1";

/// A place in the compiled PDF, in points from the top left of the page.
#[derive(Debug, Clone, Serialize)]
pub struct PagePosition {
    pub page: u32,
    pub x: f64,
    pub y: f64,
}

/// A place in a project file: project-relative path and one-based line.
#[derive(Debug, Clone, Serialize)]
pub struct SourcePosition {
    pub file: String,
    pub line: u32,
}

fn opened_root(project_root: &str) -> Result<PathBuf, String> {
    let root = std::path::Path::new(project_root);
    crate::project::require_registered_root(root).map_err(|e| e.to_string())?;
    root.canonicalize().map_err(|e| e.to_string())
}

/// Where a source line ended up in the PDF the built-in engine last produced.
/// `None` when it did not compile this project, as with an installed `typst`.
#[tauri::command]
pub async fn typst_forward(
    project_root: String,
    source_file: String,
    line: u32,
) -> Result<Option<PagePosition>, String> {
    let root = opened_root(&project_root)?;
    crate::project::validate_project_relative_path(&source_file).map_err(|e| e.to_string())?;
    contain(async {
        Ok(host::forward(&root, &source_file, line)
            .await
            .map(|(page, x, y)| PagePosition { page, x, y }))
    })
    .await
}

/// The source line behind a point in that PDF.
#[tauri::command]
pub async fn typst_inverse(
    project_root: String,
    page: u32,
    x: f64,
    y: f64,
) -> Result<Option<SourcePosition>, String> {
    let root = opened_root(&project_root)?;
    contain(async {
        Ok(host::inverse(&root, page, x, y)
            .await
            .map(|(file, line)| SourcePosition { file, line }))
    })
    .await
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Request {
    Compile(CompileRequest),
    Forward {
        root: PathBuf,
        file: String,
        line: u32,
    },
    Inverse {
        root: PathBuf,
        page: u32,
        x: f64,
        y: f64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct CompileRequest {
    /// Canonical project root. Nothing outside it is readable by the document.
    pub root: PathBuf,
    /// Validated project-relative path of the main file, with forward slashes.
    pub main: String,
    /// Where the finished PDF goes.
    pub pdf: PathBuf,
    /// Package directories in lookup order.
    pub packages: Vec<PathBuf>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Response {
    Compiled(CompileReply),
    /// A named field, because `Location` has a `kind` of its own.
    Location {
        at: Option<Location>,
    },
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub(crate) struct CompileReply {
    pub ok: bool,
    pub pages: usize,
    /// The PDF on disk already had exactly these bytes.
    pub unchanged: bool,
    pub diagnostics: Vec<Issue>,
    /// `@preview` packages the document needs and no directory holds.
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Issue {
    pub error: bool,
    pub message: String,
    pub hints: Vec<String>,
    pub at: Option<Place>,
    /// The problem sits inside a package, so there is no project file to open.
    pub external: bool,
}

/// A piece of a project file. One-based; columns count UTF-16 units, as the
/// editor does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Place {
    pub file: String,
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    pub end_col: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Location {
    /// Points from the top left of a one-based page.
    Page { page: u32, x: f64, y: f64 },
    /// Project-relative path and one-based line.
    Source { file: String, line: u32 },
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The two processes only meet through these lines, so a message that does
    /// not read back shows up as an engine that seems to crash.
    #[test]
    fn every_message_survives_the_trip_between_the_processes() {
        fn trip<T: Serialize + serde::de::DeserializeOwned + std::fmt::Debug>(message: &T) {
            let line = serde_json::to_string(message).unwrap();
            assert!(!line.contains('\n'));
            let back: T = serde_json::from_str(&line).unwrap_or_else(|e| panic!("{line}: {e}"));
            assert_eq!(format!("{message:?}"), format!("{back:?}"));
        }
        trip(&Request::Compile(CompileRequest {
            root: "C:\\a b".into(),
            main: "main.typ".into(),
            pdf: "C:\\a b\\main.pdf".into(),
            packages: vec!["p".into()],
        }));
        trip(&Request::Forward {
            root: "r".into(),
            file: "č/ž.typ".into(),
            line: 3,
        });
        trip(&Request::Inverse {
            root: "r".into(),
            page: 1,
            x: 1.5,
            y: 2.5,
        });
        let issue = |at| Issue {
            error: true,
            message: "two\nlines".into(),
            hints: vec!["hint".into()],
            at,
            external: false,
        };
        trip(&Response::Compiled(CompileReply {
            ok: true,
            pages: 2,
            unchanged: true,
            diagnostics: vec![
                issue(None),
                issue(Some(Place {
                    file: "a.typ".into(),
                    line: 4,
                    col: 1,
                    end_line: 4,
                    end_col: 7,
                })),
            ],
            missing: vec!["@preview/x:1.0.0".into()],
        }));
        trip(&Response::Location { at: None });
        trip(&Response::Location {
            at: Some(Location::Page {
                page: 2,
                x: 70.9,
                y: 80.0,
            }),
        });
        trip(&Response::Location {
            at: Some(Location::Source {
                file: "a.typ".into(),
                line: 4,
            }),
        });
    }
}
