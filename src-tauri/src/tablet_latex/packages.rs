//! The full set of LaTeX packages.
//!
//! The app ships a small set. The rest is one pinned archive that the user
//! downloads when a document needs it. It is kept as two files, the contents of
//! all packages one after another and a list of where each starts, because
//! fifteen thousand small files take a tablet minutes to write and to delete.
//! The engine holds every file it is given in memory, so `needed` works out
//! which few of them a document can use.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};
use tokio::sync::watch;

use crate::fs_ops::StagedDir;
use crate::integrations::http::{OutboundRedirect, blocking, outbound_client_builder};
use crate::integrations::ipc::frame_meta_body;
use crate::project;

use super::needed;

const RELEASE: &str = "v0.2.3-alpha";
const ARCHIVE_URL: &str =
    "https://github.com/sokolmarek/texlive-wasm/releases/download/v0.2.3-alpha/texmf.tar.gz";
/// GitHub answers a release download with a redirect to one of these.
const ARCHIVE_HOSTS: &[&str] = &[
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
];
const ARCHIVE_BYTES: u64 = 107_649_536;
const ARCHIVE_SHA256: &str = "63e16703bd22bcce04266ba4bd28cac02807659f0ad2382e01dcecd684c764f5";
/// What the packages take once they are installed, for the text that asks.
const INSTALLED_BYTES: u64 = 198_884_000;

const MAX_UNPACKED_BYTES: u64 = 400 * 1024 * 1024;
const MAX_FILES: usize = 40_000;
/// Four times what a thesis with TikZ and biblatex needs. One answer to the
/// webview must not be larger, see `project_files`.
const MAX_READ_BYTES: u64 = 64 * 1024 * 1024;
const STALLED: Duration = Duration::from_secs(60);

const CONTENTS: &str = "contents.bin";
const LIST: &str = "list.txt";
const PARTIAL: &str = "download.part";
const PROGRESS_EVENT: &str = "latex-packages:progress";

const CANCELLED: &str = "cancelled";
const INTERRUPTED: &str = "The download was interrupted. Check the internet connection and try again; it continues where it stopped.";

#[derive(Default)]
pub struct LatexPackages {
    library: Mutex<Option<Arc<Library>>>,
    /// Present while a download runs; sending `true` stops it.
    install: Mutex<Option<watch::Sender<bool>>>,
}

impl LatexPackages {
    fn library(&self) -> MutexGuard<'_, Option<Arc<Library>>> {
        self.library.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn install(&self) -> MutexGuard<'_, Option<watch::Sender<bool>>> {
        self.install.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Where each package file lies in `contents.bin`.
pub(super) struct Library {
    pub(super) contents: PathBuf,
    pub(super) files: HashMap<String, (u64, u64)>,
    /// File name to the paths that end with it.
    pub(super) names: HashMap<String, Vec<String>>,
    /// Name of a package to all files of its folders.
    pub(super) folders: HashMap<String, Vec<String>>,
}

impl Library {
    fn open(dir: &Path) -> Result<Self, String> {
        let damaged = || {
            "The LaTeX packages are damaged. Remove them in Settings and download them again."
                .to_string()
        };
        let list = fs::read_to_string(dir.join(LIST)).map_err(|_| damaged())?;
        let mut files = HashMap::new();
        let mut names: HashMap<String, Vec<String>> = HashMap::new();
        let mut folders: HashMap<String, Vec<String>> = HashMap::new();
        let mut offset = 0;
        for line in list.lines() {
            let (size, path) = line.split_once(' ').ok_or_else(damaged)?;
            let size: u64 = size.parse().map_err(|_| damaged())?;
            files.insert(path.to_string(), (offset, size));
            names
                .entry(file_name(path).to_string())
                .or_default()
                .push(path.to_string());
            if let Some(package) = package_folder(path) {
                folders
                    .entry(package.to_string())
                    .or_default()
                    .push(path.to_string());
            }
            offset += size;
        }
        let contents = dir.join(CONTENTS);
        if fs::metadata(&contents).map(|m| m.len()).ok() != Some(offset) || files.is_empty() {
            return Err(damaged());
        }
        Ok(Self {
            contents,
            files,
            names,
            folders,
        })
    }

    pub(super) fn read(&self, file: &mut File, path: &str) -> Result<Vec<u8>, String> {
        let &(offset, size) = self
            .files
            .get(path)
            .ok_or_else(|| format!("{path} is not one of the LaTeX packages"))?;
        let mut bytes = vec![0; size as usize];
        file.seek(SeekFrom::Start(offset))
            .and_then(|_| file.read_exact(&mut bytes))
            .map_err(|e| format!("could not read the LaTeX packages: {e}"))?;
        Ok(bytes)
    }
}

pub(super) fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// The package whose folder a macro file lies in. LaTeX and generic macros of
/// one package share its name.
pub(super) fn package_folder(path: &str) -> Option<&str> {
    let rest = path
        .strip_prefix("tex/latex/")
        .or_else(|| path.strip_prefix("tex/generic/"))?;
    rest.split_once('/').map(|(package, _)| package)
}

fn base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("latex-packages"))
        .map_err(|e| e.to_string())
}

fn library(app: &tauri::AppHandle) -> Result<Option<Arc<Library>>, String> {
    let state = app.state::<LatexPackages>();
    let mut held = state.library();
    if held.is_none() {
        let dir = base_dir(app)?.join(RELEASE);
        if !dir.is_dir() {
            return Ok(None);
        }
        *held = Some(Arc::new(Library::open(&dir)?));
    }
    Ok(held.clone())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackagesStatus {
    installed: bool,
    installing: bool,
    /// Bytes of an unfinished download that the next one continues from.
    downloaded: u64,
    download_bytes: u64,
    installed_bytes: u64,
}

#[tauri::command]
pub async fn latex_packages_status(app: tauri::AppHandle) -> Result<PackagesStatus, String> {
    blocking(move || {
        let base = base_dir(&app)?;
        Ok(PackagesStatus {
            installed: base.join(RELEASE).is_dir(),
            installing: app.state::<LatexPackages>().install().is_some(),
            downloaded: fs::metadata(base.join(PARTIAL)).map_or(0, |m| m.len()),
            download_bytes: ARCHIVE_BYTES,
            installed_bytes: INSTALLED_BYTES,
        })
    })
    .await?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    step: &'static str,
    done: u64,
    total: u64,
}

/// Downloads and installs the packages, continuing an earlier download. The
/// answer is `false` when the user stopped it.
#[tauri::command]
pub async fn latex_packages_install(app: tauri::AppHandle) -> Result<bool, String> {
    let offline = crate::settings::load(&app)
        .ok()
        .and_then(|s| s.compile.strict_offline)
        .unwrap_or(false);
    if offline {
        return Err(
            "Compile offline is on. Turn it off in Settings to download the packages.".into(),
        );
    }
    let state = app.state::<LatexPackages>();
    let (stop, stopped) = watch::channel(false);
    {
        let mut install = state.install();
        if install.is_some() {
            return Err("The LaTeX packages are already being downloaded.".into());
        }
        *install = Some(stop);
    }
    let result = crate::panic_guard::contain(install(&app, stopped)).await;
    *state.install() = None;
    match result {
        Err(e) if e == CANCELLED => Ok(false),
        other => other.map(|()| true),
    }
}

#[tauri::command]
pub async fn latex_packages_cancel(state: tauri::State<'_, LatexPackages>) -> Result<(), String> {
    if let Some(stop) = state.install().as_ref() {
        let _ = stop.send(true);
    }
    Ok(())
}

#[tauri::command]
pub async fn latex_packages_delete(app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<LatexPackages>();
        let install = state.install();
        if install.is_some() {
            return Err("Stop the download first.".to_string());
        }
        *state.library() = None;
        match fs::remove_dir_all(base_dir(&app)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(format!("could not remove the LaTeX packages: {e}"))
            }
            _ => Ok(()),
        }
    })
    .await?
}

async fn install(app: &tauri::AppHandle, stopped: watch::Receiver<bool>) -> Result<(), String> {
    let base = base_dir(app)?;
    let partial = base.join(PARTIAL);
    download(app, &partial, stopped.clone()).await?;

    let app = app.clone();
    blocking(move || {
        let report = |done, total| {
            let _ = app.emit(
                PROGRESS_EVENT,
                Progress {
                    step: "unpack",
                    done,
                    total,
                },
            );
            !*stopped.borrow()
        };
        verify(&partial, ARCHIVE_SHA256)?;
        let staged = StagedDir::new(&base).map_err(disk_error)?;
        unpack(&partial, staged.path(), &report)?;
        // Leftovers of an earlier release or of a run that was cut short.
        let target = base.join(RELEASE);
        *app.state::<LatexPackages>().library() = None;
        for entry in fs::read_dir(&base).map_err(disk_error)?.flatten() {
            if entry.path().is_dir() && entry.path() != staged.path() {
                fs::remove_dir_all(entry.path()).map_err(disk_error)?;
            }
        }
        staged.publish(staged.path(), &target).map_err(disk_error)?;
        let _ = fs::remove_file(&partial);
        Ok(())
    })
    .await?
}

fn disk_error(e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::StorageFull {
        "There is not enough free space for the LaTeX packages.".into()
    } else {
        format!("could not save the LaTeX packages: {e}")
    }
}

async fn download(
    app: &tauri::AppHandle,
    partial: &Path,
    mut stopped: watch::Receiver<bool>,
) -> Result<(), String> {
    let mut have = fs::metadata(partial).map_or(0, |m| m.len());
    if have > ARCHIVE_BYTES {
        fs::remove_file(partial).map_err(disk_error)?;
        have = 0;
    }
    if have == ARCHIVE_BYTES {
        return Ok(());
    }
    let unreachable = |_: reqwest::Error| INTERRUPTED.to_string();
    let client = outbound_client_builder(OutboundRedirect::Hosts(ARCHIVE_HOSTS))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(STALLED)
        .https_only(true)
        // The archive is stored as it arrives, so nothing may unpack it here.
        .no_gzip()
        .no_brotli()
        .build()
        .map_err(|e| e.to_string())?;
    let request = client
        .get(ARCHIVE_URL)
        .header(reqwest::header::RANGE, format!("bytes={have}-"));
    let mut response = tokio::select! {
        response = request.send() => response.map_err(unreachable)?,
        _ = stopped.wait_for(|stop| *stop) => return Err(CANCELLED.into()),
    };
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "could not download the LaTeX packages: the server answered {}",
            status.as_u16()
        ));
    }
    // A server that ignores the range sends the archive from its start.
    let continued = status == reqwest::StatusCode::PARTIAL_CONTENT
        && response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with(&format!("bytes {have}-")));
    if !continued {
        have = 0;
    }

    if let Some(dir) = partial.parent() {
        fs::create_dir_all(dir).map_err(disk_error)?;
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(!continued)
        .append(continued)
        .open(partial)
        .map_err(disk_error)?;
    let mut file = tokio::io::BufWriter::with_capacity(1 << 20, tokio::fs::File::from_std(file));
    let mut reported = 0;
    let result = loop {
        let chunk = tokio::select! {
            chunk = response.chunk() => chunk.map_err(unreachable),
            _ = stopped.wait_for(|stop| *stop) => Err(CANCELLED.into()),
        };
        let chunk = match chunk {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break Ok(()),
            Err(e) => break Err(e),
        };
        have += chunk.len() as u64;
        if have > ARCHIVE_BYTES {
            break Err("The download is larger than the LaTeX packages. Try again.".into());
        }
        if let Err(e) = tokio::io::AsyncWriteExt::write_all(&mut file, &chunk).await {
            break Err(disk_error(e));
        }
        if have - reported >= 1 << 20 {
            reported = have;
            let _ = app.emit(
                PROGRESS_EVENT,
                Progress {
                    step: "download",
                    done: have,
                    total: ARCHIVE_BYTES,
                },
            );
        }
    };
    // Whatever arrived is kept, because the next download continues from it.
    tokio::io::AsyncWriteExt::flush(&mut file)
        .await
        .map_err(disk_error)?;
    result?;
    if have < ARCHIVE_BYTES {
        return Err(INTERRUPTED.into());
    }
    Ok(())
}

fn verify(archive: &Path, expected: &str) -> Result<(), String> {
    let mut hasher = Sha256::new();
    let mut file = File::open(archive).map_err(disk_error)?;
    let mut chunk = vec![0; 1 << 20];
    loop {
        match file.read(&mut chunk).map_err(disk_error)? {
            0 => break,
            n => hasher.update(&chunk[..n]),
        }
    }
    let found: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if found == expected {
        return Ok(());
    }
    // Continuing from damaged bytes would fail the same way every time.
    let _ = fs::remove_file(archive);
    Err("The download is damaged, so it was removed. Download the packages again.".into())
}

/// Writes the files pdfLaTeX, BibTeX and makeindex can use into `into`.
/// `report` gets the archive bytes read so far and answers whether to go on.
fn unpack(archive: &Path, into: &Path, report: &dyn Fn(u64, u64) -> bool) -> Result<(), String> {
    let damaged = |_| "the archive with the LaTeX packages is damaged".to_string();
    let source = File::open(archive).map_err(disk_error)?;
    let total = source.metadata().map_err(disk_error)?.len();
    let read = std::cell::Cell::new(0u64);
    let counted = Counted {
        inner: BufReader::with_capacity(1 << 20, source),
        read: &read,
    };
    // The limit sits on the decompressed stream, so an archive that expands
    // without end stops here whatever its headers claim.
    let bounded = flate2::read::GzDecoder::new(counted).take(MAX_UNPACKED_BYTES);
    let mut tar = tar::Archive::new(bounded);

    let contents = File::create(into.join(CONTENTS)).map_err(disk_error)?;
    let mut contents = BufWriter::with_capacity(1 << 20, contents);
    let mut list = String::new();
    let mut seen = HashSet::new();
    let mut files = 0;
    let mut reported = 0;
    for entry in tar.entries().map_err(damaged)? {
        files += 1;
        if files > MAX_FILES {
            return Err("the archive with the LaTeX packages holds too many files".into());
        }
        if read.get() - reported >= 1 << 20 {
            reported = read.get();
            if !report(reported, total) {
                return Err(CANCELLED.into());
            }
        }
        let mut entry = entry.map_err(damaged)?;
        let kind = entry.header().entry_type();
        if kind.is_dir() || kind.is_pax_global_extensions() {
            continue;
        }
        let path = plain_path(&entry.path_bytes())
            .filter(|_| kind.is_file())
            .ok_or("the archive with the LaTeX packages holds a link or an unsafe path")?;
        if !is_useful(&path) || !seen.insert(path.clone()) {
            continue;
        }
        let size = std::io::copy(&mut entry, &mut contents).map_err(disk_error)?;
        list.push_str(&format!("{size} {path}\n"));
    }
    // Reading on to the end checks the archive's own checksum.
    let mut rest = tar.into_inner();
    std::io::copy(&mut rest, &mut std::io::sink()).map_err(damaged)?;
    if rest.limit() == 0 {
        return Err("the archive with the LaTeX packages is too large".into());
    }
    contents
        .into_inner()
        .map_err(|e| disk_error(e.into_error()))?
        .sync_all()
        .map_err(disk_error)?;
    crate::fs_ops::atomic_write(&into.join(LIST), list.as_bytes()).map_err(disk_error)
}

struct Counted<'a, R> {
    inner: R,
    read: &'a std::cell::Cell<u64>,
}

impl<R: Read> Read for Counted<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.read.set(self.read.get() + n as u64);
        Ok(n)
    }
}

/// The path inside the TeX tree, or `None` for one that is not a plain relative
/// path in ASCII. It becomes a path in the engine's file system and a line in
/// the list.
fn plain_path(path: &[u8]) -> Option<String> {
    let path = std::str::from_utf8(path).ok()?;
    let path = path.strip_prefix("texmf/").unwrap_or(path);
    let plain = |part: &str| {
        !matches!(part, "" | "." | "..") && part.bytes().all(|b| b.is_ascii_graphic() && b != b'\\')
    };
    path.split('/').all(plain).then(|| path.to_string())
}

/// Leaves out what only LuaTeX, XeTeX and command-line tools read, a third of
/// the archive.
fn is_useful(path: &str) -> bool {
    let mut parts = path.split('/');
    let (top, second) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    match top {
        "tex" => !matches!(
            second,
            "luatex" | "lualatex" | "xetex" | "xelatex" | "latex-dev" | "optex" | "context"
        ),
        "fonts" => matches!(second, "tfm" | "vf" | "type1" | "enc" | "map" | "cmap"),
        "bibtex" | "makeindex" => true,
        _ => false,
    }
}

/// Paths of the package files the document can need and the app does not ship.
/// `missing` holds names the engine asked for in vain. Empty without the full
/// set of packages.
#[tauri::command]
pub async fn latex_packages_needed(
    app: tauri::AppHandle,
    project_root: String,
    main_file: String,
    missing: Vec<String>,
) -> Result<Vec<String>, String> {
    blocking(move || {
        let root = PathBuf::from(&project_root);
        project::require_registered_root(&root).map_err(|e| e.to_string())?;
        project::resolve_existing_project_path(&root, &main_file).map_err(|e| e.to_string())?;
        let Some(library) = library(&app)? else {
            return Ok(Vec::new());
        };
        let shipped = app
            .asset_resolver()
            .get("texlive-wasm/core-files.txt".into())
            .map(|asset| String::from_utf8_lossy(&asset.bytes).into_owned())
            .unwrap_or_default();
        let shipped: HashSet<&str> = shipped.lines().collect();
        needed::needed(&library, &root, &main_file, &missing, &shipped)
    })
    .await?
}

#[derive(Serialize)]
struct PackageFile<'a> {
    path: &'a str,
    size: usize,
}

/// The contents of the named package files, one after another.
#[tauri::command]
pub async fn latex_packages_read(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        let library = library(&app)?.ok_or("The LaTeX packages are not installed.")?;
        let total: u64 = paths
            .iter()
            .filter_map(|p| library.files.get(p))
            .map(|(_, size)| size)
            .sum();
        if total > MAX_READ_BYTES {
            return Err("This document needs more packages than fit in memory.".to_string());
        }
        let mut file = File::open(&library.contents).map_err(|e| e.to_string())?;
        let mut body = Vec::with_capacity(total as usize);
        let mut files = Vec::with_capacity(paths.len());
        for path in &paths {
            let bytes = library.read(&mut file, path)?;
            files.push(PackageFile {
                path,
                size: bytes.len(),
            });
            body.extend_from_slice(&bytes);
        }
        let meta = serde_json::to_vec(&files).map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(frame_meta_body(&meta, &body)))
    })
    .await?
}

#[cfg(test)]
pub(super) mod tests {
    use std::io::Write;

    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            crate::test_files::root().join(format!("typeward-latex-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Writes the name straight into the header, because the builder refuses
    /// the very paths these tests need.
    fn archive(dir: &Path, files: &[(&str, &[u8])]) -> PathBuf {
        let mut tar = tar::Builder::new(Vec::new());
        for (name, body) in files {
            let mut header = tar::Header::new_gnu();
            header.as_gnu_mut().unwrap().name[..name.len()].copy_from_slice(name.as_bytes());
            header.set_size(body.len() as u64);
            header.set_cksum();
            tar.append(&header, *body).unwrap();
        }
        write_gz(dir, &tar.into_inner().unwrap())
    }

    fn write_gz(dir: &Path, raw: &[u8]) -> PathBuf {
        let path = dir.join("archive.tar.gz");
        let file = File::create(&path).unwrap();
        let mut gz = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        gz.write_all(raw).unwrap();
        gz.finish().unwrap();
        path
    }

    /// A library with these files, and an empty project next to it.
    pub(in crate::tablet_latex) fn library(
        name: &str,
        files: &[(&str, &[u8])],
    ) -> (Library, PathBuf) {
        let dir = scratch(name);
        unpack(&archive(&dir, files), &dir, &|_, _| true).unwrap();
        let project = dir.join("project");
        fs::create_dir_all(&project).unwrap();
        (Library::open(&dir).unwrap(), project)
    }

    #[test]
    fn reads_back_every_file_it_unpacked() {
        let (library, _) = library(
            "read",
            &[
                ("texmf/tex/latex/a/a.sty", b"first"),
                ("texmf/tex/luatex/x/x.lua", b"left out"),
                ("texmf/fonts/tfm/b/b.tfm", b""),
                ("texmf/bibtex/bst/c/c.bst", b"third"),
            ],
        );
        let mut file = File::open(&library.contents).unwrap();
        let mut read = |path: &str| library.read(&mut file, path);
        assert_eq!(read("bibtex/bst/c/c.bst").unwrap(), b"third");
        assert_eq!(read("tex/latex/a/a.sty").unwrap(), b"first");
        assert_eq!(read("fonts/tfm/b/b.tfm").unwrap(), b"");
        for other in ["tex/luatex/x/x.lua", "../list.txt", "tex/latex/a", ""] {
            assert!(read(other).is_err(), "{other} was read");
        }
    }

    #[test]
    fn refuses_unsafe_paths_links_and_damage() {
        for name in [
            "texmf/../evil",
            "/evil",
            "texmf/a\\b",
            "texmf/a b",
            "texmf/a\nb",
        ] {
            let dir = scratch("unsafe");
            let path = archive(&dir, &[(name, b"x")]);
            assert!(unpack(&path, &dir, &|_, _| true).is_err(), "{name}");
            assert!(!dir.join(LIST).exists());
        }

        let dir = scratch("link");
        let mut tar = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Symlink);
        header.set_size(0);
        header.set_cksum();
        tar.append_link(&mut header, "texmf/tex/latex/a.sty", "/etc/passwd")
            .unwrap();
        let path = write_gz(&dir, &tar.into_inner().unwrap());
        assert!(unpack(&path, &dir, &|_, _| true).is_err());

        let dir = scratch("damaged");
        let path = archive(&dir, &[("texmf/tex/latex/a/a.sty", b"first")]);
        let mut bytes = fs::read(&path).unwrap();
        let checksum = bytes.len() - 8;
        bytes[checksum] ^= 0xff;
        fs::write(&path, bytes).unwrap();
        assert!(unpack(&path, &dir, &|_, _| true).is_err());
    }

    #[test]
    fn a_stopped_unpack_and_a_cut_file_are_errors() {
        let dir = scratch("stop");
        // Bytes that do not compress, so the archive is longer than one report.
        let mut state = 1u32;
        let noise: Vec<u8> = std::iter::repeat_with(|| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as u8
        })
        .take(3 << 20)
        .collect();
        let path = archive(
            &dir,
            &[
                ("texmf/tex/latex/a/a", &noise),
                ("texmf/tex/latex/a/b", b"x"),
            ],
        );
        assert_eq!(unpack(&path, &dir, &|_, _| false).unwrap_err(), CANCELLED);

        unpack(&path, &dir, &|_, _| true).unwrap();
        assert!(Library::open(&dir).is_ok());
        let contents = File::options()
            .write(true)
            .open(dir.join(CONTENTS))
            .unwrap();
        contents.set_len(100).unwrap();
        assert!(Library::open(&dir).is_err());
    }

    #[test]
    fn a_download_that_is_not_the_pinned_one_is_removed() {
        let dir = scratch("verify");
        let path = dir.join(PARTIAL);
        fs::write(&path, b"abc").unwrap();
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        verify(&path, abc).unwrap();
        assert!(path.exists());
        assert!(verify(&path, ARCHIVE_SHA256).is_err());
        assert!(!path.exists());
    }
}
