//! Runs one child process with a deadline, a cancel flag, capped output capture
//! and a kill that takes its whole process tree along. Compilers, `synctex` and
//! pandoc all go through [`run_bounded`].

use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::AsyncReadExt;
use tokio::sync::watch;

use super::cancel::wait_cancelled;
use super::err;

/// Rolling window of the most recent output kept alongside the head: TeX puts
/// its fatal `! ...` lines at the END of a run, so a head-only cap would
/// discard exactly the bytes the Issues tab needs.
pub(super) const COMPILE_TAIL_CAP: usize = 256 * 1024;

/// How long to keep draining pipes after the child exits or is killed — a
/// straggling grandchild holding the write end open must not become a hang.
const PIPE_DRAIN_GRACE: Duration = Duration::from_secs(5);

/// What a bounded compiler run produced. `status: None` with `timed_out` set
/// means the deadline killed it; `cancelled` means the user's cancel flag
/// killed it first. Partial output is still captured either way.
pub(crate) struct BoundedOutput {
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: Vec<u8>,
    pub(crate) status: Option<std::process::ExitStatus>,
    pub(crate) timed_out: bool,
    pub(crate) cancelled: bool,
}

impl BoundedOutput {
    pub(crate) fn success(&self) -> bool {
        self.status.map(|s| s.success()).unwrap_or(false)
    }

    pub(super) fn exit_display(&self) -> String {
        self.status
            .map(|s| s.to_string())
            .unwrap_or_else(|| "unknown".into())
    }
}

/// Two-ended bounded capture: the first `head_cap` bytes verbatim plus a
/// rolling window of the most recent `tail_cap` bytes, with everything in
/// between counted rather than stored. TeX's fatal `! ...` lines land at the
/// END of a run, so a head-only cap would discard exactly the bytes the
/// Issues tab needs, while the head preserves the command echo and early
/// context. Appends stay accepted past the caps so the child never blocks on
/// a full pipe (which would turn every big-output build into a timeout).
#[derive(Default)]
pub(super) struct CappedBuffer {
    head: Vec<u8>,
    head_cap: usize,
    tail: VecDeque<u8>,
    tail_cap: usize,
    omitted: u64,
}

impl CappedBuffer {
    pub(super) fn new(head_cap: usize, tail_cap: usize) -> Self {
        Self {
            head_cap,
            tail_cap,
            ..Self::default()
        }
    }

    pub(super) fn append(&mut self, bytes: &[u8]) {
        let mut rest = bytes;
        if self.head.len() < self.head_cap {
            let take = rest.len().min(self.head_cap - self.head.len());
            self.head.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
        }
        if rest.is_empty() {
            return;
        }
        if rest.len() >= self.tail_cap {
            self.omitted += (self.tail.len() + rest.len() - self.tail_cap) as u64;
            self.tail.clear();
            self.tail.extend(&rest[rest.len() - self.tail_cap..]);
            return;
        }
        let evict = (self.tail.len() + rest.len()).saturating_sub(self.tail_cap);
        if evict > 0 {
            self.tail.drain(..evict);
            self.omitted += evict as u64;
        }
        self.tail.extend(rest);
    }

    /// Merge head and tail into the final log bytes. A contiguous capture
    /// (nothing evicted) concatenates losslessly with no marker; a gap trims
    /// dangling multi-byte UTF-8 fragments at the seam (the log gets
    /// string-ified later) and names the omitted byte count.
    pub(super) fn finalize(mut self) -> Vec<u8> {
        if self.omitted == 0 {
            self.head.extend(self.tail);
            return self.head;
        }
        self.omitted += trim_partial_utf8_suffix(&mut self.head) as u64;
        while self
            .tail
            .front()
            .is_some_and(|b| (*b & 0b1100_0000) == 0b1000_0000)
        {
            self.tail.pop_front();
            self.omitted += 1;
        }
        let mut out = self.head;
        out.extend_from_slice(
            format!("\n[output truncated: {} bytes omitted]\n", self.omitted).as_bytes(),
        );
        out.extend(self.tail);
        out
    }
}

/// Drop a trailing incomplete UTF-8 sequence (at most 3 bytes) so a hard cap
/// can't leave half a multi-byte char before the seam. Returns the number of
/// bytes removed; invalid bytes elsewhere are left for `from_utf8_lossy`.
fn trim_partial_utf8_suffix(buf: &mut Vec<u8>) -> usize {
    let len = buf.len();
    let start = len.saturating_sub(4);
    let Some(offset) = buf[start..]
        .iter()
        .rposition(|b| (b & 0b1100_0000) != 0b1000_0000)
    else {
        return 0;
    };
    let pos = start + offset;
    let seq_len = match buf[pos] {
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF7 => 4,
        // ASCII is always complete; invalid leads are left for lossy decode.
        _ => return 0,
    };
    if pos + seq_len > len {
        buf.truncate(pos);
        len - pos
    } else {
        0
    }
}

async fn read_capped<R: tokio::io::AsyncRead + Unpin>(
    mut pipe: R,
    buf: Arc<Mutex<CappedBuffer>>,
    sink: Option<Arc<LogSink>>,
) {
    let mut chunk = [0u8; 8192];
    loop {
        match pipe.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                buf.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .append(&chunk[..n]);
                if let Some(s) = &sink {
                    s.push(&chunk[..n]);
                }
            }
        }
    }
}

/// Streams compile output to a consumer while the subprocess runs. Shared by
/// both pipe readers; flushes at 64 KiB or 100 ms of accumulation — per-read
/// emission is exactly the event storm the watcher's coalesce window exists
/// to prevent. Chunk boundaries may split a UTF-8 sequence; the lossy
/// conversion only affects the LIVE view — the final log goes through
/// `CappedBuffer`, which trims partial sequences properly.
///
/// Deliberately Tauri-free: it holds an emit closure, not an `AppHandle`, so
/// `run_bounded` (reachable from `synctex`/`export_pandoc` and every test
/// module) never names the window runtime. The Tauri wiring lives in the
/// command entry points, which build the sink via [`LogSink::tauri`].
pub(crate) struct LogSink {
    emit: Box<dyn Fn(String) + Send + Sync>,
    buf: Mutex<(String, Instant)>,
}

impl LogSink {
    pub(crate) fn new(emit: impl Fn(String) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self {
            emit: Box::new(emit),
            buf: Mutex::new((String::new(), Instant::now())),
        })
    }

    /// Builds a sink that emits each chunk to the main window on `event`.
    pub(crate) fn tauri(app: tauri::AppHandle, event: impl Into<String>) -> Arc<Self> {
        let event = event.into();
        Self::new(move |text| {
            use tauri::Emitter;
            let _ = app.emit_to(crate::ipc_guard::MAIN_LABEL, &event, text);
        })
    }

    pub(crate) fn push(&self, chunk: &[u8]) {
        let text = {
            let mut g = self.buf.lock().unwrap_or_else(|e| e.into_inner());
            g.0.push_str(&String::from_utf8_lossy(chunk));
            if g.0.len() < 64 * 1024 && g.1.elapsed() < Duration::from_millis(100) {
                return;
            }
            g.1 = Instant::now();
            std::mem::take(&mut g.0)
        };
        (self.emit)(text);
    }

    pub(crate) fn flush(&self) {
        let text = {
            let mut g = self.buf.lock().unwrap_or_else(|e| e.into_inner());
            if g.0.is_empty() {
                return;
            }
            std::mem::take(&mut g.0)
        };
        (self.emit)(text);
    }
}

/// Stops a child together with everything it started: the engine below latexmk
/// would survive a plain kill and keep the pipes and the processor busy.
pub(super) async fn kill_tree(child: Option<u32>, tree: Option<&crate::child_guard::Adopted>) {
    let killed = tree.is_some_and(|tree| tree.kill_tree());
    #[cfg(windows)]
    if !killed && let Some(pid) = child {
        taskkill(pid).await;
    }
    #[cfg(unix)]
    let _ = (killed, child);
}

/// For a child that could not be put into a job of its own. Finds what the
/// child started only as long as every process in between is alive.
#[cfg(windows)]
async fn taskkill(pid: u32) {
    let Ok(system_root) = std::env::var("SystemRoot") else {
        return;
    };
    let taskkill = Path::new(&system_root)
        .join("System32")
        .join("taskkill.exe");
    let mut cmd = tokio::process::Command::new(taskkill);
    cmd.args(["/F", "/T", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::detect::prepare_child_async(&mut cmd);
    let _ = cmd.status().await;
}

async fn kill_compile_child(
    child: &mut tokio::process::Child,
    tree: Option<&crate::child_guard::Adopted>,
) {
    kill_tree(child.id(), tree).await;
    let _ = child.kill().await;
    let _ = child.wait().await;
}

/// Spawn a compiler subprocess with piped, head+tail cap-bounded output and a
/// hard deadline. `Err` is a spawn failure (callers treat it exactly like the
/// old `Command::output()` spawn error); a timeout comes back as `Ok` with
/// `timed_out` set so the partial log still reaches the LogsDrawer. A fired
/// `cancel` flag reuses the exact same kill machinery and comes back as `Ok`
/// with `cancelled` set; the timeout semantics are untouched.
pub(crate) async fn run_bounded(
    program: &Path,
    args: &[String],
    cwd: &Path,
    timeout: Duration,
    cap: usize,
    mut cancel: Option<watch::Receiver<bool>>,
    sink: Option<Arc<LogSink>>,
) -> Result<BoundedOutput, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::detect::prepare_child_async(&mut cmd);
    // Own process group per compiler child: latexmk's real work happens in an
    // engine grandchild that would survive a kill of latexmk alone, spinning
    // at full CPU forever. setsid cannot fail here (a freshly forked child is
    // never already a group leader); if it somehow did, the timeout degrades
    // to the single-process kill. Windows gets the same from a job object.
    #[cfg(unix)]
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(err)?;
    let tree = child.id().map(crate::child_guard::adopt);

    // Readers run as detached tasks over shared buffers so a timeout can
    // still harvest whatever was captured before the kill. The tail window
    // never exceeds the head budget so test-sized caps stay meaningful.
    let tail_cap = cap.min(COMPILE_TAIL_CAP);
    let stdout_buf = Arc::new(Mutex::new(CappedBuffer::new(cap, tail_cap)));
    let stderr_buf = Arc::new(Mutex::new(CappedBuffer::new(cap, tail_cap)));
    let stdout_task = child
        .stdout
        .take()
        .map(|pipe| tokio::spawn(read_capped(pipe, Arc::clone(&stdout_buf), sink.clone())));
    let stderr_task = child
        .stderr
        .take()
        .map(|pipe| tokio::spawn(read_capped(pipe, Arc::clone(&stderr_buf), sink.clone())));

    // The select handlers only classify the outcome — `child.wait()` holds a
    // mutable borrow of `child` for as long as the select's futures live, so
    // the kill (which needs `&mut child` again) must run after the select.
    enum WaitOutcome {
        Exited(std::io::Result<std::process::ExitStatus>),
        TimedOut,
        Cancelled,
    }
    let outcome = tokio::select! {
        waited = tokio::time::timeout(timeout, child.wait()) => match waited {
            Ok(result) => WaitOutcome::Exited(result),
            Err(_) => WaitOutcome::TimedOut,
        },
        _ = wait_cancelled(&mut cancel) => WaitOutcome::Cancelled,
    };
    let (status, timed_out, was_cancelled) = match outcome {
        WaitOutcome::Exited(Ok(status)) => (Some(status), false, false),
        WaitOutcome::Exited(Err(e)) => {
            kill_compile_child(&mut child, tree.as_ref()).await;
            return Err(format!("failed to wait on {}: {}", program.display(), e));
        }
        WaitOutcome::TimedOut => {
            kill_compile_child(&mut child, tree.as_ref()).await;
            (None, true, false)
        }
        WaitOutcome::Cancelled => {
            kill_compile_child(&mut child, tree.as_ref()).await;
            (None, false, true)
        }
    };

    let drain = async {
        if let Some(task) = stdout_task {
            let _ = task.await;
        }
        if let Some(task) = stderr_task {
            let _ = task.await;
        }
    };
    let _ = tokio::time::timeout(PIPE_DRAIN_GRACE, drain).await;

    // A lingering reader past the drain grace appends into the zero-cap
    // default left behind by `take`, so its writes stay bounded and ignored.
    let stdout =
        std::mem::take(&mut *stdout_buf.lock().unwrap_or_else(|e| e.into_inner())).finalize();
    let stderr =
        std::mem::take(&mut *stderr_buf.lock().unwrap_or_else(|e| e.into_inner())).finalize();
    if let Some(s) = &sink {
        s.flush();
    }
    Ok(BoundedOutput {
        stdout,
        stderr,
        status,
        timed_out,
        cancelled: was_cancelled,
    })
}

pub(super) fn merge_io(stdout: &[u8], stderr: &[u8]) -> String {
    let out = String::from_utf8_lossy(stdout);
    let err = String::from_utf8_lossy(stderr);
    if err.is_empty() {
        out.into_owned()
    } else {
        format!("{out}\n{err}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::COMPILE_OUTPUT_CAP;
    use crate::compile::latex_log::parse_latex_log;
    #[cfg(windows)]
    use crate::compile::test_dir;

    #[cfg(windows)]
    fn shell_cmd(script: &str) -> (std::path::PathBuf, Vec<String>) {
        let cmd = which::which("cmd").expect("cmd.exe should be on PATH");
        (cmd, vec!["/C".to_string(), script.to_string()])
    }

    #[cfg(not(windows))]
    fn shell_cmd(script: &str) -> (std::path::PathBuf, Vec<String>) {
        (
            std::path::PathBuf::from("/bin/sh"),
            vec!["-c".to_string(), script.to_string()],
        )
    }

    #[tokio::test]
    async fn run_bounded_passes_short_output_through_untouched() {
        let (prog, args) = shell_cmd("echo hello");
        let out = run_bounded(
            &prog,
            &args,
            &crate::test_files::root(),
            Duration::from_secs(30),
            COMPILE_OUTPUT_CAP,
            None,
            None,
        )
        .await
        .expect("spawn should succeed");
        assert!(out.success());
        assert!(!out.timed_out);
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains("hello"));
        assert!(!text.contains("[output truncated"));
    }

    #[tokio::test]
    async fn run_bounded_caps_output_keeping_head_and_tail() {
        let (prog, args) = shell_cmd("echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        let out = run_bounded(
            &prog,
            &args,
            &crate::test_files::root(),
            Duration::from_secs(30),
            8,
            None,
            None,
        )
        .await
        .expect("spawn should succeed");
        assert!(!out.timed_out);
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.starts_with("aaaaaaaa"));
        assert!(text.contains("[output truncated"));
        assert!(text.contains("bytes omitted]"));
        // The rolling tail keeps the END of the output (line-ending trimmed:
        // \n vs \r\n differ per platform).
        assert!(text.trim_end().ends_with('a'));
    }

    #[tokio::test]
    async fn fatal_error_line_after_the_cap_survives_in_the_final_log() {
        let filler = "f".repeat(60);
        #[cfg(windows)]
        let script = format!("echo {filler} & echo {filler} & echo ! boom");
        #[cfg(not(windows))]
        let script = format!("echo {filler}; echo {filler}; echo '! boom'");
        let (prog, args) = shell_cmd(&script);
        let out = run_bounded(
            &prog,
            &args,
            &crate::test_files::root(),
            Duration::from_secs(30),
            32,
            None,
            None,
        )
        .await
        .expect("spawn should succeed");
        assert!(!out.timed_out);
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains("[output truncated"));
        assert!(text.contains("! boom"), "the tail must keep the fatal line");
        let diags = parse_latex_log(text.as_bytes(), "main.tex", None);
        assert!(
            diags
                .iter()
                .any(|d| d.severity == "error" && d.message.contains("boom")),
            "the post-cap fatal line must still surface as a diagnostic"
        );
    }

    #[tokio::test]
    async fn run_bounded_kills_a_runaway_process_on_timeout() {
        #[cfg(windows)]
        let (prog, args) = shell_cmd("ping -n 30 127.0.0.1 > NUL");
        #[cfg(not(windows))]
        let (prog, args) = shell_cmd("sleep 30");
        let started = std::time::Instant::now();
        let out = run_bounded(
            &prog,
            &args,
            &crate::test_files::root(),
            Duration::from_millis(400),
            COMPILE_OUTPUT_CAP,
            None,
            None,
        )
        .await
        .expect("spawn should succeed");
        assert!(out.timed_out);
        assert!(!out.success());
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the kill must beat the 30s sleeper"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_bounded_timeout_kills_the_grandchild_too() {
        // Mirrors latexmk: the shell child spawns a long-running grandchild.
        // The group SIGKILL must take the grandchild down, not just the shell.
        let pidfile = crate::test_files::root()
            .join(format!("typeward-group-kill-{}.pid", std::process::id()));
        let _ = std::fs::remove_file(&pidfile);
        let script = format!("sleep 30 & echo $! > '{}'; wait", pidfile.display());
        let (prog, args) = shell_cmd(&script);
        let out = run_bounded(
            &prog,
            &args,
            &crate::test_files::root(),
            Duration::from_millis(500),
            COMPILE_OUTPUT_CAP,
            None,
            None,
        )
        .await
        .expect("spawn should succeed");
        assert!(out.timed_out);
        let pid: i32 = std::fs::read_to_string(&pidfile)
            .expect("grandchild pidfile should exist")
            .trim()
            .parse()
            .expect("pidfile should hold a pid");
        let _ = std::fs::remove_file(&pidfile);
        // The SIGKILLed orphan may linger as a zombie until init reaps it.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(
                std::time::Instant::now() < deadline,
                "grandchild sleeper (pid {pid}) survived the group kill"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    #[tokio::test]
    async fn run_bounded_surfaces_spawn_failure_as_err() {
        let missing = std::path::PathBuf::from("definitely-not-a-real-binary-typeward");
        let args: Vec<String> = vec![];
        let result = run_bounded(
            &missing,
            &args,
            &crate::test_files::root(),
            Duration::from_secs(5),
            COMPILE_OUTPUT_CAP,
            None,
            None,
        )
        .await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn run_bounded_cancel_kills_the_process_and_flags_cancelled() {
        #[cfg(windows)]
        let (prog, args) = shell_cmd("ping -n 30 127.0.0.1 > NUL");
        #[cfg(not(windows))]
        let (prog, args) = shell_cmd("sleep 30");
        let (tx, rx) = watch::channel(false);
        let started = std::time::Instant::now();
        let cwd = crate::test_files::root();
        let task = tokio::spawn(async move {
            run_bounded(
                &prog,
                &args,
                &cwd,
                Duration::from_secs(30),
                COMPILE_OUTPUT_CAP,
                Some(rx),
                None,
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        tx.send(true)
            .expect("the run should still hold its receiver");
        let out = task
            .await
            .expect("task should join")
            .expect("spawn should succeed");
        assert!(out.cancelled);
        assert!(!out.timed_out);
        assert!(!out.success());
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the cancel kill must beat the 30s sleeper"
        );
    }

    #[tokio::test]
    async fn run_bounded_with_a_pre_fired_cancel_flag_kills_immediately() {
        #[cfg(windows)]
        let (prog, args) = shell_cmd("ping -n 30 127.0.0.1 > NUL");
        #[cfg(not(windows))]
        let (prog, args) = shell_cmd("sleep 30");
        // Cancel raced ahead of the spawn — the run must still notice it.
        let (tx, rx) = watch::channel(false);
        let _ = tx.send(true);
        let out = run_bounded(
            &prog,
            &args,
            &crate::test_files::root(),
            Duration::from_secs(30),
            COMPILE_OUTPUT_CAP,
            Some(rx),
            None,
        )
        .await
        .expect("spawn should succeed");
        assert!(out.cancelled);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_child_does_not_run_programs_from_its_working_directory() {
        let root = test_dir("lookup");
        std::fs::write(
            root.join("bibtex-planted.bat"),
            "@echo ran> PLANTED_RAN.txt\r\n",
        )
        .unwrap();
        let (prog, args) = shell_cmd("bibtex-planted");
        run_bounded(
            &prog,
            &args,
            &root,
            Duration::from_secs(30),
            COMPILE_OUTPUT_CAP,
            None,
            None,
        )
        .await
        .expect("spawn should succeed");
        assert!(!root.join("PLANTED_RAN.txt").exists());
    }

    #[test]
    fn capped_buffer_passes_small_output_through_untouched() {
        let mut buf = CappedBuffer::new(8, 8);
        buf.append(b"abc");
        buf.append(b"def");
        assert_eq!(buf.finalize(), b"abcdef");
    }

    #[test]
    fn capped_buffer_contiguous_head_and_tail_merge_without_marker() {
        // Overflow that fits entirely in the tail window loses nothing, so the
        // finalized log is the exact original bytes.
        let mut buf = CappedBuffer::new(4, 4);
        buf.append(b"abcdef");
        assert_eq!(buf.finalize(), b"abcdef");
    }

    #[test]
    fn capped_buffer_keeps_head_and_tail_and_counts_the_gap() {
        let mut buf = CappedBuffer::new(4, 4);
        buf.append(b"abcdefghijkl");
        let text = String::from_utf8_lossy(&buf.finalize()).into_owned();
        assert!(text.starts_with("abcd"));
        assert!(text.ends_with("ijkl"));
        assert!(text.contains("4 bytes omitted"));
    }

    #[test]
    fn capped_buffer_tail_rolls_across_appends() {
        let mut buf = CappedBuffer::new(2, 4);
        buf.append(b"ab");
        buf.append(b"cdef");
        buf.append(b"gh");
        let text = String::from_utf8_lossy(&buf.finalize()).into_owned();
        assert!(text.starts_with("ab"));
        assert!(text.ends_with("efgh"));
        assert!(text.contains("2 bytes omitted"));
    }

    #[test]
    fn capped_buffer_trims_split_utf8_at_the_head_seam() {
        // The head cap lands mid-`é` (0xC3 0xA9); the dangling lead byte must
        // be dropped and counted, not left as a mojibake fragment.
        let mut buf = CappedBuffer::new(5, 2);
        buf.append("abcd\u{e9}xyz".as_bytes());
        let out = buf.finalize();
        assert!(!out.contains(&0xC3));
        let text = String::from_utf8_lossy(&out).into_owned();
        assert!(text.starts_with("abcd\n["));
        assert!(text.ends_with("yz"));
        assert!(text.contains("3 bytes omitted"));
    }

    #[test]
    fn capped_buffer_drops_leading_continuation_bytes_in_the_tail() {
        let mut buf = CappedBuffer::new(1, 2);
        buf.append("a\u{e9}b".as_bytes());
        let out = buf.finalize();
        assert!(!out.contains(&0xA9));
        let text = String::from_utf8_lossy(&out).into_owned();
        assert!(text.starts_with("a\n["));
        assert!(text.ends_with('b'));
        assert!(text.contains("2 bytes omitted"));
    }
}
