//! A copy of the app from the Microsoft Store.
//!
//! The installer and the Store ship the same program. In a package from the Store,
//! Windows keeps what the app writes to AppData in a private folder. The app itself
//! still finds it under the usual path, but the programs it starts do not.

use std::path::{Path, PathBuf};

/// Windows also shows the package the folders in AppData that an installed copy
/// made, and what the package changes or deletes there is gone for that copy too.
/// The version history, for one, deletes every text that its own list does not
/// name. With another name the folders never meet.
const STORE_IDENTIFIER: &str = "com.typeward.store";

/// Tauri takes the names of all data folders from the identifier, so this has to
/// come before the app is built.
pub fn keep_data_apart(config: &mut tauri::Config) {
    if is_store_copy() {
        config.identifier = STORE_IDENTIFIER.to_string();
    }
}

/// Such a copy gets its updates from the Store and must not replace itself.
pub fn is_store_copy() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::ERROR_SUCCESS;
        use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

        static ANSWER: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ANSWER.get_or_init(|| {
            // The longest name has 127 characters.
            let mut name = [0u16; 128];
            let mut length = name.len() as u32;
            // SAFETY: the buffer has the length that is passed with it.
            let answer = unsafe { GetCurrentPackageFullName(&mut length, name.as_mut_ptr()) };
            answer == ERROR_SUCCESS && is_our_package(&String::from_utf16_lossy(&name))
        })
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// A program can run as part of the package that started it, such as a terminal
/// from the Store. An installed copy in there has to keep its data. The names are
/// the one in the Store and the one that `scripts/build-msix.mjs` uses for tests.
#[cfg(any(windows, test))]
fn is_our_package(full_name: &str) -> bool {
    ["Typeward.Typeward_", "Typeward.Dev_"]
        .iter()
        .any(|ours| full_name.starts_with(ours))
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

/// The same for a folder that this app fills over time, which may not exist yet.
pub fn folder_seen_by_others(path: PathBuf) -> std::io::Result<PathBuf> {
    if is_store_copy() {
        std::fs::create_dir_all(&path)?;
    }
    seen_by_others(&path)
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

    #[test]
    fn only_a_copy_from_the_store_has_folders_of_another_name() {
        let mut config: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        keep_data_apart(&mut config);
        // Another name here would hide the data of everybody who has the app.
        assert_eq!(config.identifier, "com.typeward.app");
        assert_ne!(config.identifier, STORE_IDENTIFIER);
    }

    #[test]
    fn a_package_of_somebody_else_is_not_a_copy_from_the_store() {
        assert!(is_our_package(
            "Typeward.Typeward_1.2.0.0_x64__fzycktqvdz7nj"
        ));
        assert!(is_our_package("Typeward.Dev_1.2.0.0_arm64__62zxxcjh69k66"));
        assert!(!is_our_package(
            "Microsoft.WindowsTerminal_1.24.0.0_x64__8wekyb3d8bbwe"
        ));
        assert!(!is_our_package(""));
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
