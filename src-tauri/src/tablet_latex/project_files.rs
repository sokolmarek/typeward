//! Hands the project's files to the engine, which cannot read the disk.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::integrations::http::blocking;
use crate::integrations::ipc::frame_meta_body;
use crate::integrations::templates::collect_export_files;
use crate::project;

/// Android copies every answer into one Java array, and an array that does not
/// fit into what is left of the Java heap ends the whole app. An answer holds one
/// file of this size or several smaller ones.
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// The files are in memory several times while a compile runs, and the PDF with
/// all the pictures in it has to go through that heap twice.
const MAX_TOTAL_BYTES: u64 = 80 * 1024 * 1024;
const MAX_FILES: usize = 5_000;

#[derive(Debug, Serialize)]
struct ProjectFile {
    path: String,
    size: u64,
    /// Changes when the file does.
    stamp: String,
    /// Whether the contents follow. The caller has them otherwise.
    sent: bool,
}

#[derive(Debug, Serialize)]
struct LeftOut {
    path: String,
    size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Listing {
    files: Vec<ProjectFile>,
    left_out: Vec<LeftOut>,
    /// Some changed files are not in this answer. The caller asks again, with
    /// the stamps of what it got.
    more: bool,
}

/// Every file a document can use, with the contents of those that changed since
/// the stamps in `known`, one after another.
#[tauri::command]
pub async fn latex_project_files(
    project_root: String,
    main_file: String,
    known: HashMap<String, String>,
) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        let root = PathBuf::from(&project_root);
        project::require_registered_root(&root).map_err(|e| e.to_string())?;
        project::resolve_existing_project_path(&root, &main_file).map_err(|e| e.to_string())?;
        let (listing, body) = collect(&root, &main_file, &known, MAX_FILE_BYTES, MAX_TOTAL_BYTES)?;
        let meta = serde_json::to_vec(&listing).map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(frame_meta_body(&meta, &body)))
    })
    .await?
}

fn collect(
    root: &Path,
    main_file: &str,
    known: &HashMap<String, String>,
    max_file: u64,
    max_total: u64,
) -> Result<(Listing, Vec<u8>), String> {
    let output = Path::new(main_file).with_extension("pdf");
    let output = output.file_name().map(|name| root.join(name));
    let mut candidates = Vec::new();
    for path in collect_export_files(root).map_err(|e| e.to_string())? {
        if Some(&path) == output.as_ref() {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
        let changed = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |t| t.as_nanos());
        let stamp = format!("{}-{changed}", meta.len());
        candidates.push((path, rel, meta.len(), stamp));
    }
    // The smallest first, so that a limit costs a video and not the chapters.
    candidates.sort_by(|a, b| (a.2, &a.1).cmp(&(b.2, &b.1)));

    let mut listing = Listing {
        files: Vec::new(),
        left_out: Vec::new(),
        more: false,
    };
    let mut body = Vec::new();
    let (mut total, mut count) = (0, 0);
    for (path, rel, size, stamp) in candidates {
        if size > max_file || total + size > max_total || count == MAX_FILES {
            listing.left_out.push(LeftOut { path: rel, size });
            continue;
        }
        total += size;
        count += 1;
        let sent = known.get(&rel) != Some(&stamp);
        if sent && !body.is_empty() && body.len() as u64 + size > max_file {
            listing.more = true;
            continue;
        }
        let mut length = size;
        if sent {
            let contents = fs::read(&path).map_err(|e| format!("could not read {rel}: {e}"))?;
            length = contents.len() as u64;
            body.extend_from_slice(&contents);
        }
        listing.files.push(ProjectFile {
            path: rel,
            size: length,
            stamp,
            sent,
        });
    }
    Ok((listing, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str, files: &[(&str, &[u8])]) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("typeward-inputs-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for (rel, contents) in files {
            let path = root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, contents).unwrap();
        }
        root
    }

    fn paths(listing: &Listing) -> Vec<&str> {
        let mut paths: Vec<&str> = listing.files.iter().map(|f| f.path.as_str()).collect();
        paths.sort();
        paths
    }

    #[test]
    fn hands_over_every_kind_of_file_but_not_the_output() {
        let root = project(
            "kinds",
            &[
                ("main.tex", b"\\input{.typeward/citations/library.bib}"),
                ("main.pdf", b"old output"),
                ("main.aux", b""),
                ("main.synctex.gz", b""),
                ("figures/main.pdf", b"a figure"),
                ("styles/own.bbx", b"x"),
                ("data/run.csv", b"1,2"),
                ("data/table.lua", b""),
                (".git/config", b"secret"),
                (".typeward/citations/library.bib", b"@book{}"),
                (".typeward/project.json", b"{}"),
            ],
        );
        let (listing, body) = collect(&root, "main.tex", &HashMap::new(), 100, 1000).unwrap();
        assert_eq!(
            paths(&listing),
            [
                ".typeward/citations/library.bib",
                "data/run.csv",
                "data/table.lua",
                "figures/main.pdf",
                "main.tex",
                "styles/own.bbx",
            ]
        );
        assert!(listing.left_out.is_empty());
        let mut at = 0;
        for file in &listing.files {
            let end = at + file.size as usize;
            assert_eq!(body[at..end], fs::read(root.join(&file.path)).unwrap());
            at = end;
        }
        assert_eq!(at, body.len());
    }

    #[test]
    fn sends_only_what_changed() {
        let root = project("changed", &[("main.tex", b"one"), ("a.sty", b"two")]);
        let (first, _) = collect(&root, "main.tex", &HashMap::new(), 100, 1000).unwrap();
        let mut known: HashMap<String, String> = first
            .files
            .iter()
            .map(|f| (f.path.clone(), f.stamp.clone()))
            .collect();
        known.insert("a.sty".into(), "older".into());
        let (second, body) = collect(&root, "main.tex", &known, 100, 1000).unwrap();
        assert_eq!(paths(&second), ["a.sty", "main.tex"]);
        assert_eq!(body, b"two");
    }

    #[test]
    fn splits_the_contents_into_answers_of_a_limited_size() {
        let root = project(
            "pieces",
            &[
                ("main.tex", b"text"),
                ("a.png", &[1; 60]),
                ("b.png", &[2; 61]),
                ("c.png", &[3; 90]),
            ],
        );
        let mut known = HashMap::new();
        let mut answers = Vec::new();
        loop {
            let (listing, body) = collect(&root, "main.tex", &known, 100, 1000).unwrap();
            assert!(body.len() <= 100);
            answers.push(body.len());
            known.extend(
                listing
                    .files
                    .iter()
                    .map(|f| (f.path.clone(), f.stamp.clone())),
            );
            if !listing.more {
                assert_eq!(
                    paths(&listing),
                    ["a.png", "b.png", "c.png", "main.tex"],
                    "the last answer lists everything"
                );
                break;
            }
        }
        assert_eq!(answers, [64, 61, 90]);
    }

    #[test]
    fn names_what_does_not_fit() {
        let root = project(
            "large",
            &[
                ("main.tex", b"text"),
                ("huge.mp4", &[0; 200]),
                ("b.png", &[0; 60]),
                ("c.png", &[0; 61]),
            ],
        );
        let (listing, body) = collect(&root, "main.tex", &HashMap::new(), 100, 100).unwrap();
        assert_eq!(paths(&listing), ["b.png", "main.tex"]);
        let left_out: Vec<&str> = listing.left_out.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(left_out, ["c.png", "huge.mp4"]);
        assert_eq!(body.len(), 64);
    }
}
