//! A copy of the app from the Microsoft Store.
//!
//! The installer and the Store ship the same program. In a package from the Store,
//! Windows keeps what the app writes to AppData in a private folder. The app itself
//! still finds it under the usual path, but the programs it starts do not.

use std::path::{Path, PathBuf};

/// Such a copy gets its updates from the Store and must not replace itself.
pub fn is_store_copy() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE;
        use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

        static ANSWER: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ANSWER.get_or_init(|| {
            let mut length = 0;
            // SAFETY: with a length of 0 the buffer may be null, and only the length
            // is written.
            let answer = unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) };
            answer != APPMODEL_ERROR_NO_PACKAGE
        })
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// The path under which another program finds a file or folder that this app wrote.
/// It has to exist. An error means that the other program would not see it, so
/// nothing that depends on the file may start.
pub fn seen_by_others(path: &Path) -> std::io::Result<PathBuf> {
    if is_store_copy() {
        real_path(path)
    } else {
        Ok(path.to_path_buf())
    }
}

/// The same for a folder that this app fills over time. A folder of this name that
/// an installed copy left behind would stay where it is while Windows puts the new
/// files elsewhere, so a copy from the Store has one of its own.
pub fn folder_seen_by_others(path: PathBuf) -> std::io::Result<PathBuf> {
    if !is_store_copy() {
        return Ok(path);
    }
    let mut own = path.into_os_string();
    own.push("-store");
    std::fs::create_dir_all(&own)?;
    real_path(Path::new(&own))
}

fn real_path(path: &Path) -> std::io::Result<PathBuf> {
    let real = path.canonicalize()?;
    // Perl and Explorer do not take the `\\?\` form that this gives on Windows.
    let plain = real
        .to_str()
        .and_then(|real| real.strip_prefix(r"\\?\"))
        .map(|rest| match rest.strip_prefix(r"UNC\") {
            Some(share) => PathBuf::from(format!(r"\\{share}")),
            None => PathBuf::from(rest),
        });
    Ok(plain.unwrap_or(real))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_test_is_not_a_copy_from_the_store() {
        assert!(!is_store_copy());
        let missing = Path::new("no such file");
        assert_eq!(seen_by_others(missing).unwrap(), missing);
    }

    #[cfg(windows)]
    #[test]
    fn a_redirected_file_gets_the_path_where_it_really_is() {
        let root = crate::test_files::root().join("store-package");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("private")).unwrap();
        std::fs::write(root.join("private").join("guard.pl"), "1;").unwrap();
        // A junction stands in for the redirection, which only a package has.
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(root.join("AppData"))
            .arg(root.join("private"))
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");

        let real = real_path(&root.join("AppData").join("guard.pl")).unwrap();
        assert!(real.ends_with(r"private\guard.pl"), "{real:?}");
        assert!(!real.to_str().unwrap().starts_with(r"\\?\"), "{real:?}");
        assert!(real_path(&root.join("AppData").join("missing.pl")).is_err());
    }
}
