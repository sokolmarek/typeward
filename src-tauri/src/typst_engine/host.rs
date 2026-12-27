//! The main-process side: owns the worker, turns its replies into the app's
//! compile result, and downloads packages on its behalf.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::sync::{Mutex, watch};

use super::{CompileReply, CompileRequest, Issue, Location, Request, Response, WORKER_ARG};
use crate::compile::{
    COMPILE_CANCELLED, Columns, CompileResult, Diagnostic, LogSink, wait_cancelled,
};

/// For the whole job, downloads and repeated runs included.
const COMPILE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// A lookup reads the finished document, so it either answers at once or the
/// worker is stuck.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);

/// Every round can reveal packages that the previous ones import. Real
/// documents settle in two or three.
const MAX_PACKAGE_ROUNDS: usize = 12;

/// Package names can be computed, so a document could otherwise have the app
/// fetch the whole registry.
const MAX_PACKAGES: usize = 100;
const MAX_PACKAGE_BYTES: u64 = 256 * 1024 * 1024;

/// Longest reply the app accepts. The worker already trims what it sends; this
/// one holds even when the worker does not, because a document that could fill
/// the memory of the app itself would take unsaved text down with it.
const MAX_REPLY_BYTES: u64 = 16 * 1024 * 1024;

struct Worker {
    // Ends the process with the app, however the app ends. The worker also
    // leaves by itself when its stdin closes.
    _adopted: Option<crate::child_guard::Adopted>,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static WORKER: Mutex<Option<Worker>> = Mutex::const_new(None);

/// Compiles that hold the worker or wait for it. Lookups give up at once while
/// there are any, but queue behind each other: placing the comments of a
/// document on its pages asks for many lines at the same moment.
static COMPILES: AtomicUsize = AtomicUsize::new(0);

struct Compiling;

impl Compiling {
    fn start() -> Self {
        COMPILES.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for Compiling {
    fn drop(&mut self) {
        COMPILES.fetch_sub(1, Ordering::SeqCst);
    }
}

enum Failure {
    Cancelled,
    TimedOut,
    Crashed,
}

/// The program to start, and a folder it can start in.
#[cfg(not(target_os = "android"))]
fn program() -> std::io::Result<(PathBuf, PathBuf)> {
    Ok((std::env::current_exe()?, std::env::temp_dir()))
}

/// The app is a library that Android loads into a process of its own, so the
/// worker is a second program, packed as if it were a library too. That folder
/// is the only one an app may run programs from, and only the system can write
/// to it.
#[cfg(target_os = "android")]
fn program() -> std::io::Result<(PathBuf, PathBuf)> {
    use std::os::unix::ffi::OsStrExt;

    let mut info = std::mem::MaybeUninit::<libc::Dl_info>::zeroed();
    // SAFETY: the address is a function of this library, and `info` is valid
    // for writes. The name is only read after dladdr reports success, and
    // belongs to the loader for as long as the library stays loaded.
    let library = unsafe {
        if libc::dladdr(program as *const libc::c_void, info.as_mut_ptr()) == 0 {
            return Err(std::io::Error::other("the app library was not found"));
        }
        std::ffi::CStr::from_ptr(info.assume_init().dli_fname)
    };
    let folder = Path::new(std::ffi::OsStr::from_bytes(library.to_bytes()))
        .parent()
        .filter(|folder| folder.is_absolute())
        .ok_or_else(|| std::io::Error::other("the app library has no folder"))?
        .to_path_buf();
    Ok((folder.join("libtypst_worker.so"), folder))
}

fn spawn() -> std::io::Result<Worker> {
    // Always our own program by absolute path, and never from the project
    // folder, so nothing a project contains can be started in its place.
    let (program, folder) = program()?;
    let mut cmd = tokio::process::Command::new(program);
    cmd.arg(WORKER_ARG)
        .current_dir(folder)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::detect::prepare_child_async(&mut cmd);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn()?;
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(std::io::Error::other("the worker has no pipes"));
    };
    Ok(Worker {
        _adopted: child.id().map(crate::child_guard::adopt),
        child,
        stdin,
        stdout: BufReader::new(stdout),
    })
}

/// Send one request. Any failure leaves the slot empty and the old process
/// dead, so the next request starts clean instead of reading a late reply that
/// belongs to this one.
async fn ask(
    slot: &mut Option<Worker>,
    request: &Request,
    timeout: Duration,
    cancel: &mut Option<watch::Receiver<bool>>,
) -> Result<Response, Failure> {
    let mut line = serde_json::to_string(request).map_err(|_| Failure::Crashed)?;
    line.push('\n');
    let worker = slot.as_mut().ok_or(Failure::Crashed)?;
    let exchange = async {
        worker.stdin.write_all(line.as_bytes()).await?;
        worker.stdin.flush().await?;
        let mut reply = String::new();
        (&mut worker.stdout)
            .take(MAX_REPLY_BYTES)
            .read_line(&mut reply)
            .await?;
        serde_json::from_str::<Response>(&reply).map_err(std::io::Error::other)
    };
    let outcome = tokio::select! {
        answered = tokio::time::timeout(timeout, exchange) => match answered {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(_)) => Err(Failure::Crashed),
            Err(_) => Err(Failure::TimedOut),
        },
        () = wait_cancelled(cancel) => Err(Failure::Cancelled),
    };
    if outcome.is_err()
        && let Some(mut dead) = slot.take()
    {
        let _ = dead.child.kill().await;
    }
    outcome
}

pub struct CompileJob {
    /// Canonical, registered project root.
    pub root: PathBuf,
    /// Validated project-relative main file.
    pub main: String,
    pub pdf: PathBuf,
    /// Where downloaded packages live.
    pub packages: PathBuf,
    pub offline: bool,
    pub cancel: Option<watch::Receiver<bool>>,
    pub sink: Option<Arc<LogSink>>,
}

pub async fn compile(job: CompileJob) -> Result<CompileResult, String> {
    let started = Instant::now();
    let mut cancel = job.cancel;
    let main = job.main.replace('\\', "/");
    let mut log = String::new();
    let say = |log: &mut String, text: &str| {
        log.push_str(text);
        log.push('\n');
        if let Some(sink) = &job.sink {
            sink.push(format!("{text}\n").as_bytes());
            sink.flush();
        }
    };
    say(
        &mut log,
        &format!("Typst {} (built in): {main}", super::VERSION),
    );

    let request = Request::Compile(CompileRequest {
        root: job.root.clone(),
        main: main.clone(),
        pdf: job.pdf.clone(),
        packages: super::packages::directories(&job.packages),
    });
    let compiling = Compiling::start();
    // Another project's compile can hold the worker for minutes, and Stop has to
    // work during that wait too.
    let mut slot = tokio::select! {
        slot = WORKER.lock() => slot,
        () = wait_cancelled(&mut cancel) => return Err(COMPILE_CANCELLED.into()),
    };
    let deadline = Instant::now() + COMPILE_TIMEOUT;
    let mut downloaded: u64 = 0;
    let mut package_errors: Vec<String> = Vec::new();
    let mut tried: Vec<String> = Vec::new();
    let mut rounds = 0;

    let reply = loop {
        // The worker leaves on its own after a long idle time. Finding that out
        // from a failed request would report a crash that never happened.
        if slot
            .as_mut()
            .is_some_and(|w| !matches!(w.child.try_wait(), Ok(None)))
        {
            *slot = None;
        }
        if slot.is_none() {
            *slot = Some(spawn().map_err(|e| format!("could not start the Typst engine: {e}"))?);
        }
        let reply = match ask(
            &mut slot,
            &request,
            deadline.saturating_duration_since(Instant::now()),
            &mut cancel,
        ).await {
            Ok(Response::Compiled(reply)) => reply,
            Err(Failure::Cancelled) => return Err(COMPILE_CANCELLED.into()),
            Err(Failure::TimedOut) => stopped(format!(
                "Typst was stopped after {} minutes. Look for a loop that never ends.",
                COMPILE_TIMEOUT.as_secs() / 60
            )),
            Ok(Response::Location { .. }) | Err(Failure::Crashed) => stopped(
                "The Typst engine stopped unexpectedly. Compile again; if it keeps happening, the document triggers a bug in Typst.".into(),
            ),
        };
        let wanted: Vec<String> = reply
            .missing
            .iter()
            .filter(|spec| !tried.contains(spec))
            .cloned()
            .collect();
        rounds += 1;
        if wanted.is_empty() || rounds > MAX_PACKAGE_ROUNDS {
            break reply;
        }
        if job.offline {
            package_errors.extend(wanted.iter().map(|spec| {
                format!("{spec} is not on this computer, and Compile offline is on in Settings")
            }));
            break reply;
        }
        if tried.len() + wanted.len() > MAX_PACKAGES {
            package_errors.push(format!(
                "the document asks for more than {MAX_PACKAGES} packages, so none of the remaining ones were downloaded"
            ));
            break reply;
        }
        for spec in wanted {
            say(&mut log, &format!("Downloading {spec}"));
            let fetched = tokio::select! {
                fetched = super::packages::fetch(&spec, &job.packages) => fetched,
                () = wait_cancelled(&mut cancel) => return Err(COMPILE_CANCELLED.into()),
            };
            match fetched {
                Ok(bytes) => downloaded += bytes,
                Err(e) => package_errors.push(e),
            }
            if downloaded > MAX_PACKAGE_BYTES {
                package_errors
                    .push("the packages of this document are too large to download".into());
            }
            if !package_errors.is_empty() {
                break;
            }
            tried.push(spec);
        }
        if !package_errors.is_empty() {
            break reply;
        }
    };
    drop(slot);
    drop(compiling);

    let mut diagnostics: Vec<Diagnostic> = package_errors
        .iter()
        .map(|message| diagnostic("error", message.clone(), &main, 1, "root-fallback"))
        .collect();
    for message in &package_errors {
        say(&mut log, &format!("error: {message}"));
    }
    for issue in &reply.diagnostics {
        // The download error above says more than Typst's own "not found".
        if !package_errors.is_empty() && issue.message.starts_with("package not found") {
            continue;
        }
        say(&mut log, &describe(issue));
        diagnostics.push(to_diagnostic(issue, &main));
    }
    if reply.ok {
        let pages = if reply.pages == 1 { "page" } else { "pages" };
        say(
            &mut log,
            &format!(
                "{} {pages} in {} ms",
                reply.pages,
                started.elapsed().as_millis()
            ),
        );
    }

    Ok(CompileResult {
        ok: reply.ok,
        output_path: reply.ok.then(|| job.pdf.to_string_lossy().into_owned()),
        diagnostics,
        log,
        duration_ms: started.elapsed().as_millis() as u64,
        pdf_unchanged: reply.unchanged,
    })
}

fn stopped(message: String) -> CompileReply {
    CompileReply {
        diagnostics: vec![Issue {
            error: true,
            message,
            hints: Vec::new(),
            at: None,
            external: false,
        }],
        ..CompileReply::default()
    }
}

fn describe(issue: &Issue) -> String {
    let severity = if issue.error { "error" } else { "warning" };
    let mut text = format!("{severity}: {}", issue.message);
    if let Some(at) = &issue.at {
        text.push_str(&format!("\n  at {}:{}:{}", at.file, at.line, at.col));
    }
    for hint in &issue.hints {
        text.push_str(&format!("\n  hint: {hint}"));
    }
    text
}

fn to_diagnostic(issue: &Issue, main: &str) -> Diagnostic {
    let severity = if issue.error { "error" } else { "warning" };
    let message = issue.message.clone();
    let mut found = match &issue.at {
        Some(at) => Diagnostic {
            columns: Columns {
                col: Some(at.col),
                end_line: Some(at.end_line),
                end_col: Some(at.end_col),
            },
            ..diagnostic(severity, message, &at.file, at.line, "project")
        },
        None if issue.external => diagnostic(severity, message, main, 1, "external"),
        None => diagnostic(severity, message, main, 1, "root-fallback"),
    };
    for hint in &issue.hints {
        found.push_hint(hint);
    }
    found
}

fn diagnostic(severity: &str, message: String, file: &str, line: u32, scope: &str) -> Diagnostic {
    Diagnostic {
        severity: severity.into(),
        message,
        file: file.into(),
        line,
        source: "typst".into(),
        scope: scope.into(),
        context: None,
        columns: Columns::default(),
    }
}

/// Ask about the last compiled document. Answers `None` rather than waiting
/// when a compile is running or no worker is alive: a click in the PDF must not
/// queue up behind a long build.
async fn look_up(request: Request) -> Option<Location> {
    if COMPILES.load(Ordering::SeqCst) > 0 {
        return None;
    }
    let mut slot = tokio::time::timeout(LOOKUP_TIMEOUT, WORKER.lock())
        .await
        .ok()?;
    slot.as_ref()?;
    match ask(&mut slot, &request, LOOKUP_TIMEOUT, &mut None).await {
        Ok(Response::Location { at }) => at,
        _ => None,
    }
}

pub async fn forward(root: &Path, file: &str, line: u32) -> Option<(u32, f64, f64)> {
    let request = Request::Forward {
        root: root.to_path_buf(),
        file: file.replace('\\', "/"),
        line,
    };
    match look_up(request).await? {
        Location::Page { page, x, y } => Some((page, x, y)),
        Location::Source { .. } => None,
    }
}

pub async fn inverse(root: &Path, page: u32, x: f64, y: f64) -> Option<(String, u32)> {
    let request = Request::Inverse {
        root: root.to_path_buf(),
        page,
        x,
        y,
    };
    match look_up(request).await? {
        Location::Source { file, line } => Some((file, line)),
        Location::Page { .. } => None,
    }
}
