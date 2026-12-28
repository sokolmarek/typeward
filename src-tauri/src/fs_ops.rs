use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Replace `path` with `tmp`. On Windows, `MoveFileEx(MOVEFILE_REPLACE_EXISTING)`
/// fails with a sharing violation whenever the destination is open without
/// `FILE_SHARE_DELETE` — routinely true while a compile engine has the `.tex`
/// open for read (up to the 10-minute compile deadline), and while Defender or
/// OneDrive momentarily hold a just-written file under the default
/// `$DOCUMENT/Typeward` root. Every editor save, settings.json, project.json,
/// history blob and autosave snapshot lands here, so a single-shot rename turns
/// ordinary AV timing into an "Access is denied" save failure. Retry briefly
/// (~330ms total) before giving up; other platforms keep the single attempt.
#[cfg(windows)]
fn rename_replacing(tmp: &Path, path: &Path) -> io::Result<()> {
    const ATTEMPTS: u32 = 10;
    const BACKOFF: std::time::Duration = std::time::Duration::from_millis(30);
    let mut last = None;
    for attempt in 0..ATTEMPTS {
        match fs::rename(tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                let retryable = matches!(
                    e.kind(),
                    io::ErrorKind::PermissionDenied | io::ErrorKind::ResourceBusy
                );
                if !retryable {
                    return Err(e);
                }
                last = Some(e);
                if attempt + 1 < ATTEMPTS {
                    std::thread::sleep(BACKOFF);
                }
            }
        }
    }
    Err(last.unwrap_or_else(|| io::Error::other("rename failed")))
}

#[cfg(not(windows))]
fn rename_replacing(tmp: &Path, path: &Path) -> io::Result<()> {
    fs::rename(tmp, path)
}

/// The path with the name the file already has where letter case makes no
/// difference. `\input{appendix}` opens Appendix.tex there, and a rename onto
/// "appendix.tex" would give it that name, so that the document no longer
/// compiles on Linux.
#[cfg(any(windows, target_os = "macos"))]
fn as_named_on_disk(path: &Path) -> std::borrow::Cow<'_, Path> {
    let is_file = fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file());
    if is_file
        && let Ok(real) = path.canonicalize()
        && let (Some(real), Some(asked)) = (real.file_name(), path.file_name())
        && real != asked
        && real.to_string_lossy().to_lowercase() == asked.to_string_lossy().to_lowercase()
    {
        return path.with_file_name(real).into();
    }
    path.into()
}

#[cfg(not(any(windows, target_os = "macos")))]
fn as_named_on_disk(path: &Path) -> std::borrow::Cow<'_, Path> {
    path.into()
}

/// Write bytes to `path` via a temp-file rename, so a process crash mid-write
/// can never leave a half-written project.json on disk.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let path = &*as_named_on_disk(path);
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    fs::create_dir_all(dir)?;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("typeward");

    for _ in 0..100 {
        let nonce = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = dir.join(format!(
            ".{file_name}.{}.{}.tmp",
            std::process::id(),
            now ^ nonce as u128
        ));

        let mut f = match OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };

        // The temp file replaces the target, so it has to take over its mode, or
        // saving a script would drop the executable bit.
        #[cfg(unix)]
        if let Ok(meta) = fs::metadata(path) {
            let _ = f.set_permissions(meta.permissions());
        }

        if let Err(e) = f.write_all(bytes).and_then(|_| f.sync_all()) {
            drop(f);
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
        drop(f);

        if let Err(e) = rename_replacing(&tmp, path) {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
        return Ok(());
    }

    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not allocate a unique temporary file",
    ))
}

/// A folder that is filled out of sight and moved into place only when it is
/// complete, so a failure halfway never leaves a half-written project under the
/// name the user asked for (which would also block every retry). Removed with
/// its content on drop.
pub struct StagedDir {
    dir: PathBuf,
}

impl StagedDir {
    /// `parent` must be the parent of the final folder, so that the move is a
    /// rename on one volume.
    pub fn new(parent: &Path) -> io::Result<Self> {
        fs::create_dir_all(parent)?;
        loop {
            let nonce = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = parent.join(format!(".typeward-new-{}-{nonce}", std::process::id()));
            match fs::create_dir(&dir) {
                Ok(()) => return Ok(Self { dir }),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
    }

    pub fn path(&self) -> &Path {
        &self.dir
    }

    /// Move `content`, the staged folder or a folder inside it, to `dest`.
    pub fn publish(&self, content: &Path, dest: &Path) -> io::Result<()> {
        if dest.symlink_metadata().is_ok() {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                format!("{} already exists", dest.display()),
            ));
        }
        // On Windows a virus scanner still reading one of the new files makes
        // the rename fail, and with many files that takes a while to clear.
        let mut last = rename_replacing(content, dest);
        for _ in 0..10 {
            match &last {
                Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                    last = rename_replacing(content, dest);
                }
                _ => break,
            }
        }
        last
    }
}

impl Drop for StagedDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

pub fn write_text(path: &Path, content: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    atomic_write(path, content.as_bytes())
}

/// Make `link` a directory link to `target`: a junction on Windows, which needs
/// no privilege to create and so is what a hostile project can contain there.
#[cfg(test)]
pub(crate) fn test_link_dir(target: &Path, link: &Path) {
    #[cfg(windows)]
    {
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            // mklink reads a forward slash as the start of a switch.
            .args([link, target].map(|p| p.to_string_lossy().replace('/', "\\")))
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[cfg(test)]
mod portable_tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static TEST_COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_dir() -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let mut dir = crate::test_files::root();
        dir.push(format!(
            "typeward-fs-portable-test-{}-{}",
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn atomic_write_produces_intact_content() {
        let dir = temp_dir();
        let dest = dir.join("project.json");
        atomic_write(&dest, b"{\"ok\":true}").unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "{\"ok\":true}");
    }

    #[test]
    fn atomic_write_overwrites_existing_file() {
        let dir = temp_dir();
        let dest = dir.join("settings.json");
        atomic_write(&dest, b"first").unwrap();
        atomic_write(&dest, b"second-longer").unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "second-longer");
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn atomic_write_keeps_the_name_the_file_has() {
        let dir = temp_dir();
        fs::write(dir.join("Übersicht.tex"), "old").unwrap();
        atomic_write(&dir.join("übersicht.TEX"), b"new").unwrap();
        let names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names.len(), 1);
        assert_eq!(names[0].chars().count(), "Übersicht.tex".chars().count());
        assert!(names[0].ends_with("bersicht.tex"), "{names:?}");
        assert_eq!(fs::read_to_string(dir.join(&names[0])).unwrap(), "new");
    }

    #[test]
    fn atomic_write_leaves_no_temp_files_behind() {
        // The temp-then-rename primitive must clean up after itself so a
        // directory listing never shows the transient `.<name>.<pid>.<n>.tmp`.
        let dir = temp_dir();
        let dest = dir.join("main.tex.snap");
        atomic_write(&dest, b"content").unwrap();
        let leftover: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftover.is_empty(), "unexpected temp files: {leftover:?}");
    }

    #[test]
    fn write_text_creates_parent_directories() {
        let dir = temp_dir();
        let dest = dir.join("nested").join("deep").join("file.txt");
        write_text(&dest, "hello").unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "hello");
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static TEST_COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_dir() -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let mut dir = crate::test_files::root();
        dir.push(format!("typeward-fs-test-{}-{}", std::process::id(), id));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn saving_keeps_the_mode_of_an_existing_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir();
        let script = dir.join("build.sh");
        fs::write(&script, "old").unwrap();
        for mode in [0o755, 0o600] {
            fs::set_permissions(&script, fs::Permissions::from_mode(mode)).unwrap();
            atomic_write(&script, b"new").unwrap();
            let now = fs::metadata(&script).unwrap().permissions().mode() & 0o777;
            assert_eq!(now, mode);
        }
        assert_eq!(fs::read_to_string(&script).unwrap(), "new");
    }

    #[test]
    fn atomic_write_does_not_follow_preexisting_temp_symlink() {
        let dir = temp_dir();
        let target = dir.join("outside.txt");
        let dest = dir.join("note.txt");
        let old_fixed_temp = dir.join(".note.txt.tmp");
        fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, &old_fixed_temp).unwrap();

        write_text(&dest, "new").unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
        assert_eq!(fs::read_to_string(&dest).unwrap(), "new");
        assert!(old_fixed_temp.exists());
    }
}
