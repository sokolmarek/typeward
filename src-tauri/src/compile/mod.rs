//! LaTeX and Typst compile pipeline.
//!
//! `commands` holds the handlers the webview calls, `latex` the engine runners
//! with their fallbacks, `passes` the builds without latexmk, `latex_log` and `typst_log` the parsers that turn
//! output into [`Diagnostic`]s, `latex_output` the choice of what to parse, `options` what a build was asked to do,
//! `artifacts` the files it leaves behind, `cancel` the Stop button, and
//! `process` the bounded runner every external tool goes through.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;

mod artifacts;
mod cancel;
pub mod commands;
mod git_programs;
mod latex;
mod latex_log;
mod latex_output;
mod options;
mod passes;
mod process;
mod typst_log;

pub use cancel::COMPILE_CANCELLED;
pub(crate) use cancel::wait_cancelled;
pub(crate) use process::LogSink;
#[cfg(desktop)]
pub(crate) use process::run_bounded;

/// Hard ceiling per compiler subprocess. Generous — real multi-pass LaTeX
/// builds run minutes — but finite, so a malicious project (e.g. an infinite
/// `\loop` that `-halt-on-error` never trips) can't wedge the compile IPC.
const COMPILE_TIMEOUT: Duration = Duration::from_secs(600);

/// Per-stream cap on the leading capture. The merged log crosses the IPC
/// bridge as one string; unbounded capture is an OOM primitive for a
/// `\typeout` flood.
const COMPILE_OUTPUT_CAP: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct CompileResult {
    pub ok: bool,
    #[serde(rename = "outputPath")]
    pub output_path: Option<String>,
    pub diagnostics: Vec<Diagnostic>,
    pub log: String,
    #[serde(rename = "durationMs")]
    pub duration_ms: u64,
    /// True when the build succeeded but left the output PDF byte-identical
    /// (a no-op recompile). The frontend then skips the viewer reload.
    #[serde(rename = "pdfUnchanged", default)]
    pub pdf_unchanged: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Diagnostic {
    pub severity: String,
    pub message: String,
    pub file: String,
    pub line: u32,
    pub source: String,
    /// How `file` was attributed, which decides whether it is a jump target:
    /// - "project": validated project-relative path — jumpable.
    /// - "root-fallback": no place known, `file` is the entry file.
    /// - "external": a distro/package file outside the project (`file` is its
    ///   basename); no jump target, collapsed by default in the UI.
    pub scope: String,
    /// The source text TeX was reading when it stopped, up to the place of the
    /// error. Names the command that an "Undefined control sequence" does not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    /// Only Typst names more than a line.
    #[serde(flatten)]
    pub columns: Columns,
}

/// The part of the source a problem is about, as far as it is known. One-based,
/// in the UTF-16 units the editor counts in.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Columns {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_col: Option<u32>,
}

impl Diagnostic {
    /// A problem of the build as a whole, shown at the main file.
    fn for_entry(severity: &str, message: impl Into<String>, entry: &str) -> Self {
        Self {
            severity: severity.into(),
            message: message.into(),
            file: entry.into(),
            line: 1,
            source: "compile".into(),
            scope: "root-fallback".into(),
            context: None,
            columns: Columns::default(),
        }
    }

    /// Adds advice that belongs to the message. Typst writes its messages
    /// without a full stop.
    pub(crate) fn push_hint(&mut self, hint: &str) {
        if !self.message.ends_with(['.', ':', '!', '?']) {
            self.message.push('.');
        }
        self.message.push_str(&format!(" Hint: {hint}."));
    }
}

/// A path a compiler printed as the project-relative path of that file, or None
/// when it leads out of the project or to nothing. `root` is canonical. The
/// result has the spelling on disk, which the document may write differently.
fn project_file(root: &Path, printed: &str) -> Option<String> {
    let file = root.join(printed);
    if !on_volume_of(root, &file) {
        return None;
    }
    let file = file.canonicalize().ok()?;
    let rel = file.strip_prefix(root).ok().filter(|_| file.is_file())?;
    Some(rel.to_string_lossy().replace('\\', "/"))
}

/// Whether looking for `file` stays on this computer, or on the network share
/// the project itself is on. A document decides what a compiler prints, and
/// asking Windows about `\\host\share` signs in to that host.
fn on_volume_of(root: &Path, file: &Path) -> bool {
    use std::path::{Component, Prefix};
    let share = |path: &Path| match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(_) | Prefix::VerbatimDisk(_) => None,
            Prefix::UNC(host, share) | Prefix::VerbatimUNC(host, share) => {
                Some((host.to_ascii_lowercase(), share.to_ascii_lowercase()))
            }
            _ => Some(Default::default()),
        },
        _ => None,
    };
    share(file).is_none_or(|wanted| share(root) == Some(wanted))
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[cfg(test)]
fn test_dir(tag: &str) -> std::path::PathBuf {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let dir = crate::test_files::root().join(format!(
        "typeward-compile-{tag}-{}-{}",
        std::process::id(),
        N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
