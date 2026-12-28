//! Text files that are not UTF-8, as older LaTeX documents and exported `.bib`
//! files often are. The editor holds and writes UTF-8 only, so it does not open
//! such a file: it shows how the text reads in an encoding the user picks, and
//! saves a UTF-8 copy beside it. Nothing here ever writes to the original.

use std::io;
use std::path::Path;
use std::sync::OnceLock;

use encoding_rs::Encoding;
use regex::bytes::Regex;
use serde::Serialize;

use crate::commands;
use crate::fs_ops;
use crate::project;

/// The frontend recognizes this text (`isNotUtf8Error`) and offers the copy.
pub const NOT_UTF8: &str = "This file is not saved as UTF-8 text";
const NOT_TEXT: &str = "This file does not contain text";

const PREVIEW_LINES: usize = 6;
const PREVIEW_CHARS: usize = 160;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

/// UTF-16 is full of zero bytes, and always starts with a mark in practice.
/// Zero bytes in anything else mean that it is not text.
fn is_binary(bytes: &[u8]) -> bool {
    Encoding::for_bom(bytes).is_none() && bytes.contains(&0)
}

/// Whether reading failed because the file is no text file at all.
pub fn is_not_text(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::InvalidData && e.to_string() == NOT_TEXT
}

/// Text to edit: UTF-8, or an error that says why not.
pub fn read_utf8(path: &Path) -> io::Result<String> {
    String::from_utf8(std::fs::read(path)?).map_err(|e| {
        invalid(if is_binary(e.as_bytes()) {
            NOT_TEXT
        } else {
            NOT_UTF8
        })
    })
}

/// Text to look through, never to write back: a legacy encoding is decoded as
/// well as can be guessed, because labels and commands are ASCII in all of them.
pub fn read_for_scan(path: &Path) -> io::Result<String> {
    match String::from_utf8(std::fs::read(path)?) {
        Ok(text) => Ok(text),
        Err(e) if is_binary(e.as_bytes()) => Err(invalid(NOT_TEXT)),
        Err(e) => {
            let bytes = e.as_bytes();
            Ok(declared(bytes)
                .unwrap_or(encoding_rs::WINDOWS_1252)
                .decode(bytes)
                .0
                .into_owned())
        }
    }
}

/// A document names its encoding in the preamble. Looking further would let a
/// file that names one everywhere take a search of the rest for each.
const MAX_DECLARED_AT: usize = 64 * 1024;

/// The encoding a document names itself: a byte order mark, the `inputenc`
/// option, or the comment that TeXShop and TeXworks write.
fn declared(bytes: &[u8]) -> Option<&'static Encoding> {
    static NAMED: OnceLock<Regex> = OnceLock::new();
    if let Some((encoding, _)) = Encoding::for_bom(bytes) {
        return Some(encoding);
    }
    let named = NAMED.get_or_init(|| {
        Regex::new(concat!(
            // Bytes, not characters: the text around it is in the encoding that
            // is not known yet.
            r"(?m-u)^[^%\r\n]*?\\usepackage\s*\[([^\]]{0,200})\]",
            r"\s*\{[^}]{0,200}\binputenc\b[^}]{0,200}\}",
            r"|^[^%\r\n]*?\\inputencoding\s*\{([^}]{0,200})\}",
            r"|(?i:^\s*%\s*!\s*TEX\s+encoding\s*=\s*([^\r\n]{1,200}))",
        ))
        .expect("valid pattern")
    });
    let start = &bytes[..bytes.len().min(MAX_DECLARED_AT)];
    named.captures_iter(start).find_map(|found| {
        let options = found.iter().skip(1).flatten().next()?;
        // The last option is the one inputenc applies.
        let name = String::from_utf8_lossy(options.as_bytes());
        for_tex_name(name.rsplit(',').next()?.trim())
    })
}

/// inputenc and the TeX editors have their own names for encodings.
fn for_tex_name(name: &str) -> Option<&'static Encoding> {
    let name = name.to_ascii_lowercase();
    let label = match name.as_str() {
        "latin1" | "ansinew" | "isolatin" | "isolatin1" | "windows latin 1" => "windows-1252",
        "latin2" | "isolatin2" => "iso-8859-2",
        "latin3" => "iso-8859-3",
        "latin4" => "iso-8859-4",
        "latin5" => "windows-1254",
        "latin9" | "isolatin9" => "iso-8859-15",
        "latin10" => "iso-8859-16",
        "applemac" | "macosroman" => "macintosh",
        "koi8-ru" => "koi8-u",
        other => match other.strip_prefix("cp") {
            Some(page) if page.starts_with("125") => {
                return for_tex_name(&format!("windows-{page}"));
            }
            _ => other,
        },
    };
    Encoding::for_label_no_replacement(label.as_bytes()).filter(|e| *e != encoding_rs::UTF_8)
}

/// How a file reads in one encoding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodingPreview {
    pub encoding: String,
    /// The first lines that contain more than ASCII, which are the ones that
    /// show whether the encoding is right.
    pub lines: Vec<String>,
    /// Whether every byte has a meaning in this encoding.
    pub fits: bool,
}

fn preview(bytes: &[u8], encoding: &'static Encoding) -> EncodingPreview {
    let (text, had_errors) = encoding.decode_with_bom_removal(bytes);
    EncodingPreview {
        encoding: encoding.name().to_ascii_lowercase(),
        lines: text
            .lines()
            .filter(|line| !line.is_ascii())
            .take(PREVIEW_LINES)
            .map(|line| line.trim().chars().take(PREVIEW_CHARS).collect())
            .collect(),
        fits: !had_errors,
    }
}

fn picked(label: &str) -> Result<&'static Encoding, String> {
    Encoding::for_label_no_replacement(label.as_bytes())
        .ok_or_else(|| format!("unknown text encoding: {label}"))
}

fn guess(root: &Path, bytes: &[u8]) -> &'static Encoding {
    declared(bytes)
        // A chapter relies on what the main document declares.
        .or_else(|| {
            let main = project::read_project(root).ok()?.root_file;
            let path = project::resolve_existing_project_path(root, &main).ok()?;
            declared(&commands::read_text_bytes(&path).ok()?)
        })
        .unwrap_or(encoding_rs::WINDOWS_1252)
}

fn preview_op(root: &Path, rel_path: &str, label: Option<&str>) -> Result<EncodingPreview, String> {
    let path = project::resolve_existing_project_path(root, rel_path).map_err(err)?;
    let bytes = commands::read_text_bytes(&path)?;
    let encoding = match label {
        Some(label) => picked(label)?,
        None => guess(root, &bytes),
    };
    Ok(preview(&bytes, encoding))
}

fn convert_copy_op(root: &Path, rel_path: &str, label: &str) -> Result<String, String> {
    let path = project::resolve_existing_project_path(root, rel_path).map_err(err)?;
    let encoding = picked(label)?;
    let bytes = commands::read_text_bytes(&path)?;
    let (text, had_errors) = encoding.decode_with_bom_removal(&bytes);
    if had_errors {
        return Err(format!(
            "Some characters of this file do not exist in {}. Choose another encoding.",
            encoding.name()
        ));
    }
    let copy_rel = commands::free_sibling_rel(root, rel_path, "-utf8")?;
    let copy = project::resolve_project_write_path(root, &copy_rel).map_err(err)?;
    fs_ops::write_text(&copy, &text).map_err(err)?;
    Ok(copy_rel)
}

/// Show how a file reads in `encoding`, or in the most likely one.
#[tauri::command]
pub async fn preview_text_encoding(
    project_root: String,
    rel_path: String,
    encoding: Option<String>,
) -> Result<EncodingPreview, String> {
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(err)?;
        preview_op(root, &rel_path, encoding.as_deref())
    })
    .await
    .map_err(err)?
}

/// Save a UTF-8 copy of a file beside it and return the copy's path.
#[tauri::command]
pub async fn convert_text_copy(
    project_root: String,
    rel_path: String,
    encoding: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&project_root);
        project::require_registered_root(root).map_err(err)?;
        convert_copy_op(root, &rel_path, &encoding)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn project(files: &[(&str, &[u8])]) -> PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let root =
            crate::test_files::root().join(format!("typeward-encoding-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for (name, content) in files {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
        root
    }

    #[test]
    fn a_file_that_is_not_utf8_is_refused_with_the_reason() {
        let root = project(&[
            ("old.tex", b"caf\xe9"),
            ("wide.tex", b"\xff\xfea\0b\0"),
            ("image.tex", b"\x89PNG\0\0\xff"),
            ("new.tex", "\u{feff}caf\u{e9}".as_bytes()),
        ]);
        let read = |name: &str| read_utf8(&root.join(name)).map_err(|e| e.to_string());
        assert_eq!(read("old.tex").unwrap_err(), NOT_UTF8);
        assert_eq!(read("wide.tex").unwrap_err(), NOT_UTF8);
        assert_eq!(read("image.tex").unwrap_err(), NOT_TEXT);
        assert_eq!(read("new.tex").unwrap(), "\u{feff}caf\u{e9}");
    }

    #[test]
    fn a_hostile_file_takes_no_longer_than_its_size() {
        let mut text = b"\\usepackage[\n\\inputencoding{q}\n".repeat(200_000);
        text.push(0xe9);
        let root = project(&[("a.tex", &text)]);
        let started = std::time::Instant::now();
        assert!(
            read_for_scan(&root.join("a.tex"))
                .unwrap()
                .ends_with('\u{e9}')
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }

    #[test]
    fn a_declaration_is_found_after_text_in_the_same_encoding() {
        let text = b"{\xf8} \\usepackage[T1]{fontenc} \\usepackage[\nlatin2]{\n inputenc}\n\xb9";
        let root = project(&[("a.tex", text)]);
        let read = read_for_scan(&root.join("a.tex")).unwrap();
        assert!(read.starts_with("{\u{159}}") && read.ends_with('\u{161}'));
    }

    #[test]
    fn a_copy_is_converted_and_the_original_keeps_its_bytes() {
        let latin2 = b"P\xf8\xedli\xb9 \xbelu\xbbou\xe8k\xfd k\xf9\xf2\r\n";
        let root = project(&[("ch/old.tex", latin2), ("ch/old-utf8.tex", b"mine")]);
        let copy = convert_copy_op(&root, "ch/old.tex", "iso-8859-2").unwrap();
        assert_eq!(copy, "ch/old-utf8 (2).tex");
        assert_eq!(
            std::fs::read_to_string(root.join(&copy)).unwrap(),
            "P\u{159}\u{ed}li\u{161} \u{17e}lu\u{165}ou\u{10d}k\u{fd} k\u{16f}\u{148}\r\n"
        );
        assert_eq!(std::fs::read(root.join("ch/old.tex")).unwrap(), latin2);
        assert_eq!(
            std::fs::read(root.join("ch/old-utf8.tex")).unwrap(),
            b"mine"
        );
    }

    #[test]
    fn utf16_is_converted_without_its_mark() {
        let root = project(&[("wide.txt", b"\xff\xfe\xe9\0\n\0")]);
        assert_eq!(
            preview_op(&root, "wide.txt", None).unwrap().encoding,
            "utf-16le"
        );
        let copy = convert_copy_op(&root, "wide.txt", "utf-16le").unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join(copy)).unwrap(),
            "\u{e9}\n"
        );
    }

    #[test]
    fn an_encoding_that_does_not_fit_makes_no_copy() {
        // Half a character at the end of the line.
        let root = project(&[("old.tex", b"\x82\xa0\x82\n")]);
        assert!(
            !preview_op(&root, "old.tex", Some("shift_jis"))
                .unwrap()
                .fits
        );
        let error = convert_copy_op(&root, "old.tex", "shift_jis").unwrap_err();
        assert!(error.contains("Shift_JIS"), "{error}");
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
    }

    #[test]
    fn the_preview_shows_the_lines_that_tell_encodings_apart() {
        let root = project(&[("old.tex", b"\\section{A}\n  na\xefve\nplain\n")]);
        let shown = preview_op(&root, "old.tex", None).unwrap();
        assert_eq!(shown.encoding, "windows-1252");
        assert_eq!(shown.lines, ["na\u{ef}ve"]);
        assert!(shown.fits);
    }

    #[test]
    fn the_declared_encoding_is_the_first_guess() {
        for (declaration, expected) in [
            ("\\usepackage[latin1]{inputenc}", Some("windows-1252")),
            ("\\usepackage[utf8,latin2]{inputenc}", Some("ISO-8859-2")),
            ("\\usepackage[cp1250]{inputenc}", Some("windows-1250")),
            (
                "\\usepackage [ansinew] {fontenc,inputenc}",
                Some("windows-1252"),
            ),
            ("\\inputencoding{koi8-r}", Some("KOI8-R")),
            ("% !TEX encoding = IsoLatin2", Some("ISO-8859-2")),
            ("%!TEX encoding = MacOSRoman", Some("macintosh")),
            ("% \\usepackage[latin2]{inputenc}", None),
            ("\\usepackage[utf8]{inputenc}", None),
            ("\\usepackage[T1]{fontenc}", None),
        ] {
            let text = format!("\\documentclass{{article}}\n{declaration}\n");
            assert_eq!(
                declared(text.as_bytes()).map(|e| e.name()),
                expected,
                "{declaration}"
            );
        }
    }

    #[test]
    fn scanning_reads_what_editing_refuses() {
        let root = project(&[
            (
                "old.tex",
                b"\\usepackage[latin2]{inputenc}\n% TODO p\xf8idat\n",
            ),
            ("image.tex", b"\0\xff"),
        ]);
        let text = read_for_scan(&root.join("old.tex")).unwrap();
        assert!(text.contains("TODO p\u{159}idat"), "{text}");
        assert!(read_for_scan(&root.join("image.tex")).is_err());
    }
}
