//! Typst Universe packages: where they are looked up, and the bounded download
//! of one the document asks for.
//!
//! A package is code from a public registry, so it gets the same treatment as
//! any other archive from outside: a fixed host, no redirects, size and entry
//! limits, and no links or paths that leave its own folder.

use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::str::FromStr;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use typst::syntax::package::PackageSpec;

use crate::integrations::http::{OutboundRedirect, outbound_client_builder};

/// The only namespace the public registry serves.
pub(super) const NAMESPACE: &str = "preview";
const REGISTRY: &str = "https://packages.typst.org";

const MAX_DOWNLOAD_BYTES: u64 = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 256 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;

/// The folder downloads go to, then the two folders the `typst` command-line
/// tool uses, so packages that are already on the machine (and `@local` ones)
/// work without a second copy.
pub(super) fn directories(own: &Path) -> Vec<PathBuf> {
    [
        Some(own.to_path_buf()),
        dirs::data_dir().map(|d| d.join("typst").join("packages")),
        dirs::cache_dir().map(|d| d.join("typst").join("packages")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Parse a package name the worker reported, refusing anything that is not a
/// plain `@preview/name:1.2.3`. It becomes part of a URL and of a path.
fn parse(spec: &str) -> Result<PackageSpec, String> {
    let bad = || format!("{spec} is not a package Typeward can download");
    let parsed = PackageSpec::from_str(spec).map_err(|_| bad())?;
    let plain = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    (parsed.namespace == NAMESPACE && plain(&parsed.name))
        .then_some(parsed)
        .ok_or_else(bad)
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            outbound_client_builder(OutboundRedirect::None)
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(120))
                .https_only(true)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Download `spec` into `own` and report how many bytes that took. A package
/// that is already there is left alone.
pub(super) async fn fetch(spec: &str, own: &Path) -> Result<u64, String> {
    let parsed = parse(spec)?;
    let parent = own.join(NAMESPACE).join(parsed.name.as_str());
    let target = parent.join(parsed.version.to_string());
    if target.is_dir() {
        return Ok(0);
    }
    let url = format!(
        "{REGISTRY}/{NAMESPACE}/{}-{}.tar.gz",
        parsed.name, parsed.version
    );
    let unreachable =
        |_| format!("could not download {spec}. Check the internet connection and compile again.");
    let mut response = client()?.get(&url).send().await.map_err(unreachable)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(format!(
            "{spec} does not exist on Typst Universe. Check the name and the version."
        ));
    }
    if !response.status().is_success() {
        return Err(format!(
            "could not download {spec}: the server answered {}",
            response.status().as_u16()
        ));
    }
    let mut archive: Vec<u8> = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
        if (archive.len() + chunk.len()) as u64 > MAX_DOWNLOAD_BYTES {
            return Err(format!("{spec} is too large to download"));
        }
        archive.extend_from_slice(&chunk);
    }

    let spec = spec.to_string();
    tokio::task::spawn_blocking(move || {
        static NONCE: AtomicU64 = AtomicU64::new(0);
        let staging = parent.join(format!(
            ".tmp-{}-{}",
            std::process::id(),
            NONCE.fetch_add(1, Ordering::Relaxed)
        ));
        let result = unpack(&archive, &staging).and_then(|()| {
            // Losing a race to another download of the same version is fine,
            // because both hold the same files.
            std::fs::rename(&staging, &target).or_else(|e| {
                if target.is_dir() {
                    Ok(())
                } else {
                    Err(e.to_string())
                }
            })
        });
        let _ = std::fs::remove_dir_all(&staging);
        result
            .map(|()| archive.len() as u64)
            .map_err(|e| format!("could not unpack {spec}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn unpack(archive: &[u8], into: &Path) -> Result<(), String> {
    std::fs::create_dir_all(into).map_err(|e| e.to_string())?;
    // The limit sits on the decompressed stream itself, so a small archive that
    // expands without end stops here whatever its headers claim.
    let bounded = flate2::read::GzDecoder::new(archive).take(MAX_UNPACKED_BYTES);
    let mut tar = tar::Archive::new(bounded);
    let entries = tar.entries().map_err(|e| e.to_string())?;
    for (index, entry) in entries.enumerate() {
        if index >= MAX_ENTRIES {
            return Err("it holds too many files".into());
        }
        let mut entry = entry.map_err(|_| "the archive is damaged or too large".to_string())?;
        let kind = entry.header().entry_type();
        let path = entry.path().map_err(|e| e.to_string())?.into_owned();
        // Global headers only carry comments, such as the commit an archive was
        // made from.
        if kind.is_dir() || kind.is_pax_global_extensions() {
            continue;
        }
        if !kind.is_file() {
            return Err("it contains a link or a special file".into());
        }
        let relative = plain_path(&path).ok_or("it contains an unsafe path")?;
        let destination = into.join(relative);
        if let Some(dir) = destination.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut file)
            .map_err(|_| "the archive is damaged or too large".to_string())?;
    }
    // Reading on to the end does two things: it checks the archive's checksum,
    // and it notices a cut by the size limit that happened to fall between two
    // files, which would otherwise install half a package as if it were whole.
    let mut rest = tar.into_inner();
    std::io::copy(&mut rest, &mut std::io::sink())
        .map_err(|_| "the archive is damaged".to_string())?;
    if rest.limit() == 0 {
        return Err("it is too large".into());
    }
    Ok(())
}

/// Keep only names that mean one plain path on every system. `:` opens an
/// alternate data stream on Windows, Windows drops trailing dots and spaces,
/// which would let two entries land on one file, and names such as `nul` are
/// devices there, whatever the extension.
fn plain_path(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::Normal(name) => {
                let name = name.to_str()?;
                let stem = name.split('.').next().unwrap_or(name).trim_end();
                let device = ["con", "prn", "aux", "nul", "conin$", "conout$"]
                    .iter()
                    .any(|d| stem.eq_ignore_ascii_case(d))
                    || (stem.chars().count() == 4
                        && stem.is_char_boundary(3)
                        && (stem[..3].eq_ignore_ascii_case("com")
                            || stem[..3].eq_ignore_ascii_case("lpt"))
                        && stem[3..].contains(|c: char| {
                            c.is_ascii_digit() || matches!(c, '¹' | '²' | '³')
                        }));
                let odd = device
                    || name.contains([':', '\\', '<', '>', '"', '|', '?', '*'])
                    || name.chars().any(char::is_control)
                    || name.ends_with(['.', ' ']);
                if odd {
                    return None;
                }
                out.push(name);
            }
            _ => return None,
        }
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn archive(build: impl FnOnce(&mut tar::Builder<Vec<u8>>)) -> Vec<u8> {
        let mut tar = tar::Builder::new(Vec::new());
        build(&mut tar);
        let raw = tar.into_inner().unwrap();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&raw).unwrap();
        gz.finish().unwrap()
    }

    /// Writes the name straight into the header, because the builder refuses
    /// the very paths these tests need.
    fn raw_entry(tar: &mut tar::Builder<Vec<u8>>, name: &str, body: &[u8]) {
        let mut header = tar::Header::new_gnu();
        header.as_gnu_mut().unwrap().name[..name.len()].copy_from_slice(name.as_bytes());
        header.set_size(body.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        tar.append(&header, body).unwrap();
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("typeward-pkg-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn unpacks_a_normal_package() {
        let dir = scratch("ok");
        let data = archive(|t| {
            raw_entry(t, "typst.toml", b"[package]");
            raw_entry(t, "./src/lib.typ", b"#let x = 1");
        });
        unpack(&data, &dir).unwrap();
        assert_eq!(
            std::fs::read(dir.join("src/lib.typ")).unwrap(),
            b"#let x = 1"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_paths_that_leave_the_package_folder() {
        for name in [
            "../evil.typ",
            "/evil.typ",
            "a/../../evil.typ",
            "a:b",
            "C:/evil",
            "x.",
            "nul",
            "a/NUL.typ",
            "com1.txt",
            "LPT9",
            "a?b",
        ] {
            let dir = scratch("escape");
            let data = archive(|t| raw_entry(t, name, b"x"));
            assert!(unpack(&data, &dir).is_err(), "{name} was accepted");
            assert!(!dir.parent().unwrap().join("evil.typ").exists());
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn refuses_links() {
        for kind in [tar::EntryType::Symlink, tar::EntryType::Link] {
            let dir = scratch("link");
            let data = archive(|t| {
                let mut header = tar::Header::new_gnu();
                header.set_entry_type(kind);
                header.set_size(0);
                header.set_cksum();
                t.append_link(&mut header, "link", "/etc/passwd").unwrap();
            });
            assert!(unpack(&data, &dir).is_err());
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn a_size_cut_between_two_files_is_an_error_not_half_a_package() {
        // One header block plus this body is exactly one 64 MiB step, so the
        // limit lands where a new entry would start.
        let step = 64 * 1024 * 1024;
        let body = vec![0u8; step - 512];
        let dir = scratch("cut");
        let data = archive(|t| {
            for i in 0..5 {
                raw_entry(t, &format!("f{i}"), &body);
            }
        });
        assert_eq!(MAX_UNPACKED_BYTES as usize % step, 0);
        assert!(unpack(&data, &dir).unwrap_err().contains("too large"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn refuses_a_damaged_archive_and_accepts_a_commit_header() {
        let dir = scratch("sum");
        let mut data = archive(|t| {
            let mut header = tar::Header::new_ustar();
            header.set_entry_type(tar::EntryType::XGlobalHeader);
            let body = b"18 comment=abcdef\n";
            header.set_size(body.len() as u64);
            header.set_cksum();
            t.append_data(&mut header, "pax_global_header", &body[..])
                .unwrap();
            raw_entry(t, "lib.typ", b"#let x = 1");
        });
        unpack(&data, &dir).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();

        let checksum = data.len() - 8;
        data[checksum] ^= 0xff;
        assert!(unpack(&data, &dir).unwrap_err().contains("damaged"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn stops_an_archive_with_too_many_files() {
        let dir = scratch("many");
        let data = archive(|t| {
            for i in 0..=MAX_ENTRIES {
                raw_entry(t, &format!("f{i}"), b"");
            }
        });
        assert!(unpack(&data, &dir).unwrap_err().contains("too many"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn accepts_only_plain_registry_names() {
        assert!(parse("@preview/cetz:0.3.4").is_ok());
        for spec in [
            "@local/cetz:0.3.4",
            "@preview/../x:1.0.0",
            "@preview/čaj:1.0.0",
            "cetz",
            "@preview/a/b:1.0.0",
            "@preview/a?b:1.0.0",
        ] {
            assert!(parse(spec).is_err(), "{spec} was accepted");
        }
    }
}
