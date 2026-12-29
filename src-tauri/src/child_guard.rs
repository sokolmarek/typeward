//! Ends running compiler processes together with the app.
//!
//! `kill_on_drop` does not cover this: the process exits without dropping the
//! futures that own the children, so closing the window during a runaway build
//! left latexmk and the engine at full CPU with nothing to stop them.
//!
//! Windows: every child joins one job object that kills its members when the
//! last handle to it closes. The only handle belongs to this process, so that
//! covers a crash and the updater's `process::exit` too, and grandchildren
//! belong to the job as well. Inside it each child gets a job of its own, which
//! is how a single build is stopped.
//!
//! Unix: the running children are kept in a list, and [`kill_all`] signals their
//! process groups when the event loop exits.

/// Keeps a child tied to the app's lifetime. Drop it once the child is gone.
#[must_use]
pub(crate) struct Adopted {
    #[cfg(unix)]
    pid: i32,
    #[cfg(windows)]
    tree: Option<windows_job::Job>,
}

impl Adopted {
    /// Stop the child and everything it started, also what has lost its parent
    /// in between: the Perl of Git for Windows runs latexmk's compiler from a
    /// process that is gone by then. False when the system refused.
    pub(crate) fn kill_tree(&self) -> bool {
        #[cfg(windows)]
        {
            self.tree.as_ref().is_some_and(windows_job::Job::terminate)
        }
        #[cfg(unix)]
        {
            kill_group(self.pid);
            true
        }
    }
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
        Adopted {
            tree: windows_job::add(pid),
        }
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
        SetInformationJobObject, TerminateJobObject,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    pub(super) struct Job(HANDLE);
    // SAFETY: a job handle is a process-wide kernel handle with no thread
    // affinity.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle is ours and closed once.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    impl Job {
        fn new() -> Option<Self> {
            // SAFETY: null attributes give an unnamed job with a handle that
            // children do not inherit.
            let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            (!job.is_null()).then(|| Self(job))
        }

        pub(super) fn terminate(&self) -> bool {
            // SAFETY: the handle is open for as long as `self` lives.
            unsafe { TerminateJobObject(self.0, 1) != 0 }
        }
    }

    /// The job of the app. Never closed on purpose: Windows closes it when this
    /// process ends, and that is the event that kills the job's members.
    fn job() -> Option<&'static Job> {
        static JOB: OnceLock<Option<Job>> = OnceLock::new();
        JOB.get_or_init(|| {
            let job = Job::new()?;
            // SAFETY: the struct and its size match the class.
            let ok = unsafe {
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&limits).cast(),
                    size_of_val(&limits) as u32,
                )
            };
            (ok != 0).then_some(job)
        })
        .as_ref()
    }

    /// Puts the process into the app's job, and then into a new one inside that.
    /// The order matters: a job with a member cannot be moved into another one.
    pub(super) fn add(pid: u32) -> Option<Job> {
        let own = Job::new();
        // SAFETY: the caller still owns the child, so its pid cannot have been
        // reused. The handle is checked and closed.
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                return None;
            }
            if let Some(app) = job() {
                AssignProcessToJobObject(app.0, process);
            }
            let own = own.filter(|own| AssignProcessToJobObject(own.0, process) != 0);
            CloseHandle(process);
            own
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

    /// Not a test by itself: what it does is written in the folder it runs in.
    /// Three of them stand in for latexmk, the shell it uses and the compiler.
    #[cfg(windows)]
    #[test]
    #[allow(clippy::zombie_processes)] // Leaving it behind is the point.
    fn a_step_of_a_build() {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const DETACHED_PROCESS: u32 = 8;
        let next = |step: &str| {
            std::fs::write("step", step).unwrap();
            let mut command = Command::new(std::env::current_exe().unwrap());
            command
                .args(["--exact", "child_guard::tests::a_step_of_a_build"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            command
        };
        match std::fs::read_to_string("step").as_deref() {
            Ok("latexmk") => {
                next("shell").status().unwrap();
                std::thread::sleep(Duration::from_secs(60));
            }
            // Leaves as soon as the compiler runs.
            Ok("shell") => {
                let _compiler = next("compiler")
                    .creation_flags(DETACHED_PROCESS)
                    .spawn()
                    .unwrap();
                while beats(Path::new(".")) == 0 {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            Ok("compiler") => {
                for beat in 1..300 {
                    std::fs::write("beat", "x".repeat(beat)).unwrap();
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
            _ => {}
        }
    }

    /// Under the Perl of Git for Windows the compiler has no console, and the
    /// process that started it has ended. Walking from parent to child does not
    /// find it.
    #[cfg(windows)]
    #[tokio::test]
    async fn stopping_a_build_reaches_a_compiler_that_lost_its_parent() {
        let dir = crate::test_files::root().join(format!("typeward-orphan-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("step"), "latexmk").unwrap();
        let (stop, stopped) = tokio::sync::watch::channel(false);
        let cwd = dir.clone();
        let build = tokio::spawn(async move {
            let program = std::env::current_exe().unwrap();
            let args = ["--exact", "child_guard::tests::a_step_of_a_build"].map(String::from);
            let minute = Duration::from_secs(60);
            crate::compile::run_bounded(&program, &args, &cwd, minute, 1024, Some(stopped), None)
                .await
        });
        let started = Instant::now();
        while beats(&dir) < 5 {
            assert!(started.elapsed() < Duration::from_secs(20), "it never ran");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        stop.send(true).unwrap();
        assert!(build.await.unwrap().unwrap().cancelled);
        let after = beats(&dir);
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(beats(&dir), after, "it kept running");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_running_compile_ends_with_the_app() {
        let dir = crate::test_files::root().join(format!("typeward-guard-{}", std::process::id()));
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
