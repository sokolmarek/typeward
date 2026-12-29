//! Jumps between a line of the source and its place in the PDF.
//!
//! The answer is in the `.synctex.gz` that the LaTeX engine writes next to the
//! PDF. Where a TeX installation brings the `synctex` program, that one reads it.
//! Tectonic does not bring it and a tablet cannot start it, so `reader` takes
//! over there.

mod reader;
#[cfg(desktop)]
mod tool;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::integrations::http::blocking;
use crate::project;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ForwardLocation {
    pub page: u32,
    /// PDF point coordinates (1pt = 1/72 inch), origin at top-left.
    pub x: f64,
    pub y: f64,
    /// Left and bottom edge of the line of text.
    pub h: f64,
    pub v: f64,
    /// Its size, or 0.0 when no box is known.
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InverseLocation {
    /// Absolute path of the source file.
    pub file: String,
    pub line: u32,
}

/// What reads the SyncTeX file. Looked up once for a caller that has many
/// questions, because finding a program goes through the whole PATH.
pub(crate) enum Finder {
    #[cfg(desktop)]
    Tool(PathBuf),
    Reader,
}

impl Finder {
    pub(crate) fn pick() -> Self {
        #[cfg(desktop)]
        if let Ok(synctex) = crate::detect::resolve_program("synctex") {
            return Self::Tool(synctex);
        }
        Self::Reader
    }

    /// Forward search: source position to PDF location. `source` is relative to
    /// the project, and `line` starts at 1.
    ///
    /// MUST be called from a blocking thread, see `tool::run_synctex_bounded`.
    pub(crate) fn forward(
        &self,
        root: &Path,
        pdf: &Path,
        source: &str,
        line: u32,
    ) -> Result<Option<ForwardLocation>, String> {
        match self {
            #[cfg(desktop)]
            Self::Tool(synctex) => {
                let source = project::resolve_existing_project_path(root, source)
                    .map_err(|e| e.to_string())?;
                tool::forward(synctex, pdf, &source, line)
            }
            Self::Reader => {
                let Some(path) = synctex_file(root, pdf) else {
                    return Ok(None);
                };
                reader::forward(&path, &roots(root), &source.replace('\\', "/"), line)
                    .map_err(|e| e.to_string())
            }
        }
    }

    /// Inverse search: page and point in the PDF (from the top left) to source
    /// position. Same threads as `forward`.
    fn inverse(
        &self,
        root: &Path,
        pdf: &Path,
        page: u32,
        x: f64,
        y: f64,
    ) -> Result<Option<InverseLocation>, String> {
        match self {
            #[cfg(desktop)]
            Self::Tool(synctex) => tool::inverse(synctex, pdf, page, x, y),
            Self::Reader => {
                let Some(path) = synctex_file(root, pdf) else {
                    return Ok(None);
                };
                // Somebody who presses on the contents wants the document, not
                // the .toc that LaTeX made from it.
                let source = |rel: &str| {
                    !crate::integrations::templates::is_build_artifact(rel)
                        && project::resolve_existing_project_path(root, rel).is_ok()
                };
                let hit = reader::inverse(&path, &roots(root), page, x, y, source)
                    .map_err(|e| e.to_string())?;
                Ok(hit.and_then(|(rel, line)| {
                    // Has the name that the disk has, not the one in the document.
                    let real = project::resolve_existing_project_path(root, &rel).ok()?;
                    let rel = real.strip_prefix(root.canonicalize().ok()?).ok()?;
                    let file = root.join(rel).to_string_lossy().into_owned();
                    Some(InverseLocation { file, line })
                }))
            }
        }
    }
}

fn roots(root: &Path) -> reader::Roots {
    let real = root.canonicalize();
    reader::Roots::of(&[root, real.as_deref().unwrap_or(root)])
}

/// The SyncTeX file of a PDF in the project, or `None` when there is none.
fn synctex_file(root: &Path, pdf: &Path) -> Option<PathBuf> {
    let root = root.canonicalize().ok()?;
    let rel = pdf.strip_prefix(&root).ok()?.with_extension("synctex.gz");
    let rel = rel.to_string_lossy().replace('\\', "/");
    project::resolve_existing_project_path(&root, &rel).ok()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardArgs {
    project_root: String,
    /// PDF path, absolute. Frontend has this from the last compile result.
    pdf_path: String,
    /// Source file relative to project_root.
    source_file: String,
    line: u32,
}

#[tauri::command]
pub async fn synctex_forward(args: ForwardArgs) -> Result<Option<ForwardLocation>, String> {
    blocking(move || {
        let root = PathBuf::from(&args.project_root);
        let Some(pdf) = pdf_of_open_project(&root, &args.pdf_path)? else {
            return Ok(None);
        };
        Finder::pick().forward(&root, &pdf, &args.source_file, args.line)
    })
    .await?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InverseArgs {
    project_root: String,
    pdf_path: String,
    page: u32,
    x: f64,
    y: f64,
}

#[tauri::command]
pub async fn synctex_inverse(args: InverseArgs) -> Result<Option<InverseLocation>, String> {
    blocking(move || {
        let root = PathBuf::from(&args.project_root);
        let Some(pdf) = pdf_of_open_project(&root, &args.pdf_path)? else {
            return Ok(None);
        };
        Finder::pick().inverse(&root, &pdf, args.page, args.x, args.y)
    })
    .await?
}

fn pdf_of_open_project(root: &Path, pdf_path: &str) -> Result<Option<PathBuf>, String> {
    project::require_registered_root(root).map_err(|e| e.to_string())?;
    let real = root.canonicalize().map_err(|e| e.to_string())?;
    resolve_pdf_under_root(&real, pdf_path)
}

pub(crate) fn resolve_pdf_under_root(
    root: &Path,
    pdf_path: &str,
) -> Result<Option<PathBuf>, String> {
    let pdf = PathBuf::from(pdf_path);
    if !pdf.exists() {
        return Ok(None);
    }
    let pdf = pdf.canonicalize().map_err(|e| e.to_string())?;
    if !pdf.starts_with(root) {
        return Err(format!("PDF path escapes project root: {}", pdf.display()));
    }
    if pdf.extension().and_then(|s| s.to_str()) != Some("pdf") {
        return Err(format!("SyncTeX target is not a PDF: {}", pdf.display()));
    }
    Ok(Some(pdf))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// What Tectonic writes for a project with a chapter: absolute names, and
    /// the way the chapter is spelled in the document.
    #[test]
    fn a_document_from_tectonic_is_searched_without_the_synctex_program() {
        let root =
            crate::test_files::root().join(format!("typeward sync ž-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("chapters")).unwrap();
        for name in ["main.tex", "main.pdf", "main.toc", "chapters/One.tex"] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        let chapter = if cfg!(any(windows, target_os = "macos")) {
            "chapters/one.tex"
        } else {
            "chapters/One.tex"
        };
        let name = |rel: &str| root.join(rel).to_string_lossy().into_owned();
        let text = format!(
            "SyncTeX Version:1\nInput:1:{}\nInput:2:\nInput:3:{}\nInput:4:{}\n\
             Magnification:1000\nUnit:65782\nX Offset:0\nY Offset:0\nContent:\n\
             {{1\n(3,9:100,100:400,10,2\ng3,4:110,100\n)\n\
             (4,9:100,200:400,10,2\ng4,2:110,200\n)\n}}1\n",
            name("main.tex"),
            name(chapter),
            name("main.toc"),
        );
        let file = std::fs::File::create(root.join("main.synctex.gz")).unwrap();
        let mut gz = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        gz.write_all(text.as_bytes()).unwrap();
        gz.finish().unwrap();

        let real = root.canonicalize().unwrap();
        let pdf = resolve_pdf_under_root(&real, &name("main.pdf"))
            .unwrap()
            .unwrap();
        let there = Finder::Reader
            .forward(&root, &pdf, "chapters/One.tex", 4)
            .unwrap()
            .unwrap();
        assert_eq!((there.page, there.y.round()), (1, 100.0));
        // A press on the table of contents leads to the document as well.
        for y in [100.0, 200.0] {
            let back = Finder::Reader
                .inverse(&root, &pdf, 1, 112.0, y)
                .unwrap()
                .unwrap();
            assert_eq!(back.line, 4);
            let expected = root.join("chapters").join("One.tex");
            assert_eq!(Path::new(&back.file), expected);
        }
    }

    #[test]
    fn resolve_pdf_under_root_rejects_non_pdf_targets() {
        let mut root = crate::test_files::root();
        root.push(format!("typeward-synctex-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let not_pdf = root.join("main.txt");
        std::fs::write(&not_pdf, "not a pdf").unwrap();
        let root = root.canonicalize().unwrap();

        let err = resolve_pdf_under_root(&root, &not_pdf.to_string_lossy()).unwrap_err();

        assert!(err.contains("not a PDF"));
    }
}
