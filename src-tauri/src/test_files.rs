//! Where tests put their files.

use std::fs;
use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::Duration;

/// One folder for each run of the tests. Most tests leave their files behind,
/// so a run first deletes the folders of the ones before it.
pub(crate) fn root() -> PathBuf {
    static ROOT: LazyLock<PathBuf> = LazyLock::new(|| {
        let runs = std::env::temp_dir().join("typeward-tests");
        for run in fs::read_dir(&runs).into_iter().flatten().flatten() {
            // A run that has not ended yet is younger than this.
            let old = run
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| t.elapsed().is_ok_and(|age| age > Duration::from_secs(600)));
            if old {
                let _ = fs::remove_dir_all(run.path());
            }
        }
        let root = runs.join(std::process::id().to_string());
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    });
    ROOT.clone()
}
