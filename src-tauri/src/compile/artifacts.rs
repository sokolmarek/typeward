//! The files a build leaves behind: where they land, which one is newest, and
//! which ones are safe to delete.

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::COMPILE_OUTPUT_CAP;
use super::options::LatexEngine;
use super::process::COMPILE_TAIL_CAP;

/// Auxiliary-artifact extensions latexmk/pdflatex regenerate freely. A stale
/// `.aux` from a bibliography-backend switch is the classic wedge: it carries
/// macros (`\abx@aux@...`) the new preamble no longer defines, every rerun
/// fails at `\begin{document}`, and latexmk exits 12 with "gave an error in
/// previous invocation" while claiming everything is up to date.
const CLEANABLE_EXTS: &[&str] = &[
    "aux",
    "bbl",
    "bcf",
    "blg",
    "fls",
    "fdb_latexmk",
    "log",
    "out",
    "toc",
    "lof",
    "lot",
    "nav",
    "snm",
    "vrb",
    "idx",
    "ilg",
    "ind",
    "run.xml",
    "synctex",
    "synctex.gz",
];

/// The root file's artifact set plus every `.aux` in the project tree.
pub(super) fn clean_op(root: &Path, root_file: &str) -> u32 {
    let mut removed = 0u32;
    // Two artifact locations, because the engines disagree: latexmk and the
    // raw engines write `<jobname>.ext` into the CWD (the project root)
    // while Tectonic writes beside the source. For a root file at the top
    // level these are the same path; for a nested one they differ, and
    // cleaning only the source-adjacent set left the real artifacts behind.
    let mut bases = vec![root.join(root_file)];
    let root_level = root.join(latex_output_rel(root_file, LatexEngine::Pdflatex));
    if !bases.contains(&root_level) {
        bases.push(root_level);
    }
    let has_bib = project_has_bib(root);
    for base in &bases {
        // A .bbl can be the only copy of a bibliography: papers from arXiv ship
        // it instead of the .bib. It is regenerable only when there is a .bib
        // and the log shows that a bibliography program ran here.
        let keep_bbl = !(has_bib && base.with_extension("blg").is_file());
        for ext in CLEANABLE_EXTS {
            if *ext == "bbl" && keep_bbl {
                continue;
            }
            let p = base.with_extension(ext);
            if p.is_file() && std::fs::remove_file(&p).is_ok() {
                removed += 1;
            }
        }
    }
    remove_aux_recursive(root, 0, &mut removed);
    removed
}

fn project_has_bib(root: &Path) -> bool {
    crate::integrations::templates::collect_project_files(root)
        .unwrap_or_default()
        .into_iter()
        .chain(crate::project::citation_files(root))
        .any(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("bib")))
}

fn remove_aux_recursive(dir: &std::path::Path, depth: u32, removed: &mut u32) {
    if depth > 5 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            remove_aux_recursive(&path, depth + 1, removed);
        } else if meta.is_file()
            && path.extension().is_some_and(|e| e == "aux")
            && std::fs::remove_file(&path).is_ok()
        {
            *removed += 1;
        }
    }
}

/// The newest PDF a previous build left on disk. The engines disagree on where
/// output lands: latexmk and the raw engines write `<stem>.pdf` into the
/// project root, Tectonic (and typst) beside the source file, texlive-wasm under
/// `.typeward/build/`. Links are skipped.
pub(super) fn last_build_output(root: &Path, root_file: &str) -> Option<PathBuf> {
    let stem = Path::new(root_file)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| root_file.to_string());
    let mut candidates = vec![
        root.join(latex_output_rel(root_file, LatexEngine::Pdflatex)),
        root.join(replace_ext(root_file, "pdf")),
        root.join(".typeward")
            .join("build")
            .join(format!("{stem}.pdf")),
    ];
    candidates.dedup();
    candidates
        .into_iter()
        .filter_map(|p| {
            let meta = std::fs::symlink_metadata(&p).ok()?;
            if !meta.is_file() {
                return None;
            }
            Some((p, meta.modified().ok()?))
        })
        .max_by_key(|(_, mtime)| *mtime)
        .map(|(p, _)| p)
}

/// A log that a build left in the project, or None when it is missing or was
/// last written before `since`. The folder may come from anyone, so a link is
/// not followed, and only the two ends of a very long file are read, as for
/// captured output.
pub(super) fn read_log_file(root: &Path, rel: &str, since: Option<SystemTime>) -> Option<Vec<u8>> {
    // Some file systems keep times in steps of two seconds.
    const TIME_STEP: Duration = Duration::from_secs(2);

    let path = root.join(rel);
    if !std::fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    // The check above is about the file. This one is about its folders.
    let path = crate::project::resolve_existing_project_path(root, rel).ok()?;
    let mut file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if let Some(since) = since
        && meta.modified().ok()? + TIME_STEP < since
    {
        return None;
    }
    let (head, tail) = (COMPILE_OUTPUT_CAP as u64, COMPILE_TAIL_CAP as u64);
    let mut log = Vec::new();
    if meta.len() <= head + tail {
        file.take(head + tail).read_to_end(&mut log).ok()?;
        return Some(log);
    }
    (&mut file).take(head).read_to_end(&mut log).ok()?;
    let omitted = meta.len() - head - tail;
    log.extend(format!("\n[output truncated: {omitted} bytes omitted]\n").bytes());
    file.seek(SeekFrom::Start(head + omitted)).ok()?;
    file.take(tail).read_to_end(&mut log).ok()?;
    Some(log)
}

/// A cheap identity for the output PDF (mtime + size) used to detect a no-op
/// recompile. `None` when the file is absent; two equal `Some` values mean the
/// build did not rewrite it. Not a content hash — latexmk rewrites the PDF
/// (new timestamp) whenever it actually recompiles, so mtime+size is a
/// sufficient and O(1) discriminator.
pub(super) fn pdf_signature(path: &Path) -> Option<(u64, u128)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    Some((meta.len(), mtime))
}

/// Strip the trailing extension and append `new_ext`. Idempotent for files
/// that already end in `.<new_ext>`. Falls back to appending when the
/// source has no extension.
pub(super) fn replace_ext(rel_path: &str, new_ext: &str) -> String {
    match rel_path.rfind('.') {
        Some(idx) => format!("{}.{}", &rel_path[..idx], new_ext),
        None => format!("{}.{}", rel_path, new_ext),
    }
}

/// Project-relative path of the PDF a LaTeX build produces.
///
/// latexmk and the raw engines are spawned with `current_dir(root)` and no
/// `-output-directory`, so TeX writes `<jobname>.pdf` into the CWD — the project
/// root — regardless of where the entry file lives. A nested root file such as
/// `chapters/thesis.tex` therefore yields `<root>/thesis.pdf`, not
/// `<root>/chapters/thesis.pdf`; looking beside the source made every otherwise
/// successful nested-entry build report `ok: false` with no PDF. Tectonic writes
/// beside its input instead, so it keeps the source-relative path.
pub(super) fn latex_output_rel(root_file: &str, engine: LatexEngine) -> String {
    match engine {
        LatexEngine::Tectonic => replace_ext(root_file, "pdf"),
        _ => {
            let stem = Path::new(root_file)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| root_file.to_string());
            format!("{stem}.pdf")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::test_dir;

    #[test]
    fn replace_ext_swaps_trailing_extension() {
        assert_eq!(replace_ext("main.typ", "pdf"), "main.pdf");
        assert_eq!(replace_ext("paper.md", "pdf"), "paper.pdf");
        assert_eq!(replace_ext("notes", "pdf"), "notes.pdf");
        assert_eq!(replace_ext("a.b.tex", "pdf"), "a.b.pdf");
    }

    #[test]
    fn nested_root_file_resolves_the_pdf_where_the_engine_actually_writes_it() {
        // latexmk/pdflatex run with current_dir(root) and no -output-directory,
        // so the PDF lands at the ROOT as <jobname>.pdf — not beside the source.
        // Looking beside the source made every nested-entry build report failure.
        assert_eq!(
            latex_output_rel("chapters/thesis.tex", LatexEngine::Pdflatex),
            "thesis.pdf"
        );
        assert_eq!(
            latex_output_rel("main.tex", LatexEngine::Pdflatex),
            "main.pdf"
        );
        // Tectonic writes beside its input, so the source-relative path holds.
        assert_eq!(
            latex_output_rel("chapters/thesis.tex", LatexEngine::Tectonic),
            "chapters/thesis.pdf"
        );
    }

    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn cleaning_keeps_a_bibliography_nothing_here_can_rebuild() {
        // The shape of an arXiv download: a .bbl and no .bib.
        let root = test_dir("clean-supplied");
        for name in ["main.tex", "main.bbl", "main.aux", "main.log", "main.pdf"] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        assert_eq!(clean_op(&root, "main.tex"), 2);
        assert_eq!(file_names(&root), ["main.bbl", "main.pdf", "main.tex"]);

        // A .bib for something else does not make the supplied file ours: no
        // bibliography program has written a log here.
        std::fs::write(root.join("talks.bib"), "").unwrap();
        clean_op(&root, "main.tex");
        assert!(root.join("main.bbl").exists());
    }

    #[test]
    fn cleaning_removes_a_bibliography_that_a_run_produced() {
        let root = test_dir("clean-generated");
        for name in ["main.tex", "refs.bib", "main.bbl", "main.blg", "main.bcf"] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        assert_eq!(clean_op(&root, "main.tex"), 3);
        assert_eq!(file_names(&root), ["main.tex", "refs.bib"]);

        // The library Typeward assembles counts as a source too.
        let root = test_dir("clean-library");
        std::fs::create_dir_all(root.join(".typeward/citations")).unwrap();
        for name in [
            "main.tex",
            ".typeward/citations/library.bib",
            "main.bbl",
            "main.blg",
        ] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        assert_eq!(clean_op(&root, "main.tex"), 2);
        assert!(!root.join("main.bbl").exists());
    }
}
