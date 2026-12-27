//! Ends running compiler processes together with the app.
//!
//! `kill_on_drop` does not cover this: the process exits without dropping the
//! futures that own the children, so closing the window during a runaway build
//! left latexmk and the engine at full CPU with nothing to stop them.
//!
//! Windows: every child joins one job object that kills its members when the
//! last handle to it closes. The only handle belongs to this process, so that
//! covers a crash and the updater's `process::exit` too, and grandchildren
//! belong to the job as well.
//!
//! Unix: the running children are kept in a list, and [`kill_all`] signals their
//! process groups when the event loop exits.

/// Keeps a child tied to the app's lifetime. Drop it once the child is gone.
#[must_use]
pub(crate) struct Adopted {
    #[cfg(unix)]
    pid: i32,
}

/// What to pass to the shell plugin's `set_process_group` for a child that is
/// going to be adopted. On unix the group is what gets killed. On Windows the
/// plugin would put each child in a job of its own, and only the first such
/// child can still join ours: every later run would outlive the app.
pub(crate) const OWN_GROUP: bool = cfg!(unix);

/// Tie a running child, and everything it starts, to the app's lifetime. On
/// unix the child must lead its own process group.
pub(crate) fn adopt(pid: u32) -> Adopted {
    #[cfg(windows)]
    {
        windows_job::add(pid);
        Adopted {}
    }
    #[cfg(unix)]
    {
        let pid = pid as i32;
        let mut running = running();
        running.pids.insert(pid);
        if running.exiting {
            kill_group(pid);
        }
        Adopted { pid }
    }
}

#[cfg(unix)]
impl Drop for Adopted {
    fn drop(&mut self) {
        running().pids.remove(&self.pid);
    }
}

/// Stop every adopted child. Called when the app exits; a no-op on Windows,
/// where the job object does it.
pub(crate) fn kill_all() {
    #[cfg(unix)]
    {
        let mut running = running();
        running.exiting = true;
        for pid in &running.pids {
            kill_group(*pid);
        }
    }
}

#[cfg(unix)]
fn kill_group(pid: i32) {
    // SAFETY: plain signal delivery. A group that is already gone is an ignored
    // ESRCH.
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
}

#[cfg(unix)]
#[derive(Default)]
struct Running {
    pids: std::collections::HashSet<i32>,
    /// The process lives on for a moment after `kill_all`, long enough for a
    /// build whose latexmk was just killed to start its pdflatex fallback.
    exiting: bool,
}

#[cfg(unix)]
fn running() -> std::sync::MutexGuard<'static, Running> {
    use std::sync::{LazyLock, Mutex};
    static RUNNING: LazyLock<Mutex<Running>> = LazyLock::new(Mutex::default);
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(windows)]
mod windows_job {
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    /// Never closed on purpose: Windows closes it when this process ends, and
    /// that is the event that kills the job's members.
    struct Job(HANDLE);
    // SAFETY: a job handle is a process-wide kernel handle with no thread
    // affinity.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    fn job() -> Option<&'static Job> {
        static JOB: OnceLock<Option<Job>> = OnceLock::new();
        JOB.get_or_init(|| {
            // SAFETY: null attributes give an unnamed job with a handle that
            // children do not inherit; the struct and its size match the class.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return None;
                }
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&limits).cast(),
                    size_of_val(&limits) as u32,
                );
                if ok == 0 {
                    CloseHandle(job);
                    return None;
                }
                Some(Job(job))
            }
        })
        .as_ref()
    }

    pub(super) fn add(pid: u32) {
        let Some(job) = job() else {
            return;
        };
        // SAFETY: the caller still owns the child, so its pid cannot have been
        // reused. The handle is checked and closed.
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                return;
            }
            AssignProcessToJobObject(job.0, process);
            CloseHandle(process);
        }
    }

    #[cfg(test)]
    pub(super) fn contains(pid: u32) -> bool {
        use windows_sys::Win32::System::JobObjects::IsProcessInJob;
        use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;
        let mut inside = 0;
        // SAFETY: the test still owns the child, and the handle is closed.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            assert!(!process.is_null());
            IsProcessInJob(process, job().unwrap().0, &mut inside);
            CloseHandle(process);
        }
        inside != 0
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    const HELPER_DIR: &str = "TYPEWARD_TEST_CHILD_GUARD_DIR";

    /// Appends to `beat` twice a second, from a process below the shell.
    fn heartbeat() -> (PathBuf, Vec<String>) {
        #[cfg(windows)]
        {
            let cmd = which::which("cmd").unwrap();
            let script = "for /L %i in (1,1,120) do @(echo x>>beat& ping -n 2 127.0.0.1 >NUL)";
            (cmd, vec!["/C".into(), script.into()])
        }
        #[cfg(unix)]
        {
            let script = "(while true; do echo x >> beat; sleep 0.5; done) & wait";
            ("/bin/sh".into(), vec!["-c".into(), script.into()])
        }
    }

    fn beats(dir: &Path) -> u64 {
        std::fs::metadata(dir.join("beat")).map_or(0, |m| m.len())
    }

    /// Not a test by itself: `a_running_compile_ends_with_the_app` starts the
    /// test binary again with this selected, as a stand-in for the app.
    #[test]
    fn app_with_a_running_compile() {
        let Some(dir) = std::env::var_os(HELPER_DIR).map(PathBuf::from) else {
            return;
        };
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let build = |cwd: PathBuf| async move {
            let (program, args) = heartbeat();
            let minute = Duration::from_secs(60);
            crate::compile::run_bounded(&program, &args, &cwd, minute, 1024, None, None).await
        };
        runtime.spawn(build(dir.clone()));
        while beats(&dir) == 0 {
            std::thread::sleep(Duration::from_millis(20));
        }
        std::fs::write(dir.join("ready"), "").unwrap();
        // Windows: wait to be killed, as in a crash. Unix: exit as the event
        // loop does.
        #[cfg(windows)]
        std::thread::sleep(Duration::from_secs(60));
        super::kill_all();
        // The build reacts to the kill by starting its fallback engine.
        #[cfg(unix)]
        let _ = runtime
            .block_on(async { tokio::time::timeout(Duration::from_secs(1), build(dir)).await });
        std::process::exit(0);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn every_sidecar_run_is_tied_to_the_app() {
        use tauri_plugin_shell::ShellExt;
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        for run in 1..=3 {
            let (_events, child) = app
                .shell()
                .command("ping")
                .args(["-n", "30", "127.0.0.1"])
                .set_process_group(super::OWN_GROUP)
                .spawn()
                .unwrap();
            let _guard = super::adopt(child.pid());
            let tied = super::windows_job::contains(child.pid());
            child.kill().unwrap();
            assert!(tied, "run {run} would outlive the app");
        }
    }

    #[test]
    fn a_running_compile_ends_with_the_app() {
        let dir = std::env::temp_dir().join(format!("typeward-guard-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut app = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "child_guard::tests::app_with_a_running_compile"])
            .env(HELPER_DIR, &dir)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        while !dir.join("ready").exists() {
            assert!(Instant::now() < deadline, "the stand-in app never started");
            std::thread::sleep(Duration::from_millis(20));
        }
        #[cfg(windows)]
        app.kill().unwrap();
        app.wait().unwrap();

        // One beat may already be on its way.
        std::thread::sleep(Duration::from_millis(500));
        let after_exit = beats(&dir);
        std::thread::sleep(Duration::from_secs(3));
        assert_eq!(
            beats(&dir),
            after_exit,
            "the compiler outlived the app that started it"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
