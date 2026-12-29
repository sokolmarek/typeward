use std::path::PathBuf;

/// Result of probing the user's PATH for TeX-related binaries. The first run
/// decides from it what compiles here, and lists each with its version line.
#[cfg(desktop)]
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TexEngine {
    pub name: String,
    pub path: Option<String>,
    pub version: Option<String>,
    pub installed: bool,
}

#[cfg(desktop)]
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineProbe {
    pub engines: Vec<TexEngine>,
    /// True if any LaTeX engine is installed and a build manager is available
    /// (latexmk preferred, but pdflatex alone is workable).
    pub any_latex_available: bool,
    /// True when the Tectonic sidecar file ships next to this executable.
    pub tectonic_bundled: bool,
}

/// Merge the user's login-shell PATH into the process environment.
///
/// Finder-launched apps inherit launchd's minimal PATH (`/usr/bin:/bin:
/// /usr/sbin:/sbin`), never the user's shell PATH — so `which` misses
/// everything MacTeX, Homebrew, MacPorts, or rustup installed, engine
/// detection reports nothing, and every compile / LSP / SyncTeX spawn fails
/// unless the app happened to be started from a terminal. Ask the login shell
/// for its PATH once at startup and fall back to the well-known install dirs
/// when the capture yields nothing (e.g. an exotic shell).
///
/// Must run before the Tauri builder: children inherit the fixed PATH, and
/// mutating the environment is only sound while the process is still
/// single-threaded.
#[cfg(target_os = "macos")]
pub fn fix_gui_path() {
    let captured = capture_login_shell_path();

    let mut merged: Vec<String> = Vec::new();
    let mut push = |dir: &str| {
        if !dir.is_empty() && !merged.iter().any(|d| d == dir) {
            merged.push(dir.to_string());
        }
    };
    for dir in captured.as_deref().unwrap_or_default().split(':') {
        push(dir);
    }
    for dir in std::env::var("PATH").unwrap_or_default().split(':') {
        push(dir);
    }
    for dir in [
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/opt/local/bin",
        "/Library/TeX/texbin",
    ] {
        push(dir);
    }
    if let Some(home) = dirs::home_dir() {
        push(&home.join(".cargo/bin").to_string_lossy());
    }

    // SAFETY: called from `run()` before the builder, plugins, or async
    // runtime exist — no other thread can be reading the environment yet.
    unsafe { std::env::set_var("PATH", merged.join(":")) };
}

/// Ask the user's login shell for its PATH, defensively: profile scripts are
/// free to echo banners on stdout (only the text between the sentinels is
/// trusted), and fish joins `$PATH` with spaces unless told otherwise.
#[cfg(target_os = "macos")]
fn capture_login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let path = if std::path::Path::new(&shell)
        .file_name()
        .is_some_and(|n| n == "fish")
    {
        "(string join : $PATH)"
    } else {
        "\"$PATH\""
    };
    let limit = std::time::Duration::from_secs(3);
    ask_login_shell(&shell, path, limit).filter(|path| !path.is_empty())
}

/// Has a login shell print one word and returns it, or None after `limit`.
///
/// Nothing here may wait without a limit, or a Finder launch becomes a dead app
/// with no window. A profile can hang (an nvm network probe, a mounted volume),
/// and it can leave a program running that keeps the pipe open after the shell
/// has gone, so the end of the output may never come.
#[cfg(any(target_os = "macos", all(test, unix)))]
fn ask_login_shell(shell: &str, word: &str, limit: std::time::Duration) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;

    const START: &str = "__TYPEWARD_PATH_START__";
    const END: &str = "__TYPEWARD_PATH_END__";
    const MAX_BYTES: usize = 1024 * 1024;

    let mut child = std::process::Command::new(shell)
        .args(["-l", "-c", &format!("printf '{START}%s{END}' {word}")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (found, answer) = std::sync::mpsc::channel();
    // This thread may outlive the call when it is stuck in `read`. It never
    // looks at the environment, so changing PATH meanwhile stays sound.
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let mut chunk = [0u8; 4096];
        while let Ok(n @ 1..) = stdout.read(&mut chunk) {
            out.extend_from_slice(&chunk[..n]);
            let text = String::from_utf8_lossy(&out);
            let word = text
                .split_once(START)
                .and_then(|(_, rest)| rest.split_once(END));
            if let Some((word, _)) = word {
                let _ = found.send(word.trim().to_string());
                return;
            }
            if out.len() > MAX_BYTES {
                return;
            }
        }
    });
    let word = answer.recv_timeout(limit).ok();
    if word.is_some() {
        let _ = reader.join();
    }
    let _ = child.kill();
    let _ = child.wait();
    word
}

/// Resolve a tool to its absolute path via `which`, so callers spawn the
/// resolved path and never a bare name. On Windows `CreateProcess` searches the
/// process CWD before PATH; a subprocess launched with `current_dir(project)`
/// and a bare program name would run a binary planted in a malicious project
/// (binary-planting RCE). This is the single chokepoint for that invariant:
/// subprocess sites resolve here, then `Command::new(resolved)`.
pub fn resolve_program(name: &str) -> Result<PathBuf, String> {
    which::which(name).map_err(|_| format!("`{name}` was not found on PATH"))
}

/// `CREATE_NO_WINDOW`. Release builds set `windows_subsystem = "windows"`, so
/// the app itself owns no console — and Windows then allocates a *fresh*,
/// visible console for every console-subsystem child we spawn. Piped stdio does
/// not suppress that. Without this flag an installed build pops a black window
/// for each compile (staying up for the whole latexmk run), parks one on the
/// taskbar for the lifetime of a texlab/tinymist session, and flashes one per
/// `--version` probe. `tauri-plugin-shell` already sets it for the bundled
/// Tectonic sidecar; these helpers cover every Command we build ourselves.
/// Dev builds keep a console and children inherit it, which is why `tauri dev`
/// never shows the problem.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Tells Windows program lookup to skip the working directory. `resolve_program`
/// covers what we spawn, but the children look up programs too: TeX runs
/// `bibtex` and `makeindex` by bare name even with shell-escape off, and with
/// the project as the working directory that would start a `bibtex.exe` planted
/// there. Read by `cmd.exe` and by the Windows API behind most lookups.
pub const NO_CWD_LOOKUP: (&str, &str) = ("NoDefaultCurrentDirectoryInExePath", "1");

/// Windows safety settings every std subprocess needs: no console window, no
/// program lookup in the working directory. No-op elsewhere.
pub fn prepare_child(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.env(NO_CWD_LOOKUP.0, NO_CWD_LOOKUP.1);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// [`prepare_child`] for a tokio subprocess.
pub fn prepare_child_async(cmd: &mut tokio::process::Command) {
    prepare_child(cmd.as_std_mut());
}

#[cfg(desktop)]
const ENGINES: &[&str] = &[
    "pdflatex", "xelatex", "lualatex", "latexmk", "tectonic", "typst", "pandoc",
];

/// All tools are asked at once, so one that hangs costs its own time limit and
/// not the sum of them.
#[cfg(desktop)]
pub async fn probe() -> EngineProbe {
    let engines = futures_util::future::join_all(ENGINES.iter().map(|&n| probe_one(n))).await;
    let any_latex_available = engines.iter().any(|e| {
        e.installed && (e.name == "pdflatex" || e.name == "xelatex" || e.name == "lualatex")
    });
    EngineProbe {
        engines,
        any_latex_available,
        // Whether THIS build actually ships the sidecar, not whether tectonic
        // is reachable: Windows/Linux ARM64 builds exclude it on purpose (the
        // tauri.no-tectonic.conf.json overlay), and a dev tree before
        // `npm run fetch:tectonic` doesn't have it either. Onboarding copy
        // must not promise a bundled engine that isn't there.
        tectonic_bundled: tectonic_is_bundled(),
    }
}

pub(crate) fn tectonic_is_bundled() -> bool {
    bundled_sidecar("tectonic").is_some()
}

#[cfg(desktop)]
async fn probe_one(name: &str) -> TexEngine {
    // Tectonic ships as a Tauri sidecar next to the app executable; the compile
    // path tries it before PATH (`run_tectonic`), so detection must mirror that
    // order or onboarding reports the bundled engine as missing on machines
    // without a system tectonic — and Re-scan can never fix it.
    let resolved = if name == "tectonic" {
        bundled_sidecar(name).or_else(|| resolve_program(name).ok())
    } else {
        resolve_program(name).ok()
    };
    let path = resolved.as_ref().map(|p| p.to_string_lossy().into_owned());
    let version = match &resolved {
        Some(exe) => version_line(exe).await,
        None => None,
    };
    TexEngine {
        installed: path.is_some(),
        name: name.to_string(),
        path,
        version,
    }
}

/// Locate a bundled sidecar binary. Tauri installs `externalBin` entries next
/// to the app executable with the target triple stripped, so the runtime name
/// is just `<name>` (plus `.exe` on Windows) in the exe's directory —
/// deliberately not on PATH, which is why the probe needs this leg at all:
/// without it, the engine Typeward itself ships counts as missing on exactly the
/// machines that rely on it.
fn bundled_sidecar(name: &str) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let candidate = exe
        .parent()?
        .join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    candidate.is_file().then_some(candidate)
}

/// The first line of `<tool> --version`, or None when the tool fails or does
/// not answer in time.
#[cfg(desktop)]
pub(crate) async fn version_line(exe: &std::path::Path) -> Option<String> {
    // Generous, because MiKTeX refreshes its file database on a first run.
    const LIMIT: std::time::Duration = std::time::Duration::from_secs(10);
    const OUTPUT_CAP: usize = 64 * 1024;

    let mut args = vec!["--version".to_string()];
    // latexmk runs the configuration it finds in the working folder before it
    // looks at the option, and anyone may write to a shared temp folder.
    if exe.file_stem().is_some_and(|s| s == "latexmk") {
        args.insert(0, "-norc".into());
    }
    let cwd = std::env::temp_dir();
    let output = crate::compile::run_bounded(exe, &args, &cwd, LIMIT, OUTPUT_CAP, None, None)
        .await
        .ok()?;
    if !output.success() && output.stdout.is_empty() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines().next().map(|line| line.trim().to_string())
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn latexmk_is_asked_for_its_version_without_reading_settings() {
        let dir =
            crate::test_files::root().join(format!("typeward-version-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Prints the options it was given.
        let (name, body) = if cfg!(windows) {
            ("latexmk.cmd", "@echo %*\r\n")
        } else {
            ("latexmk", "#!/bin/sh\necho \"$@\"\n")
        };
        let exe = dir.join(name);
        std::fs::write(&exe, body).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(version_line(&exe).await.unwrap(), "-norc --version");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_program_left_running_by_the_profile_does_not_hold_up_the_answer() {
        use std::os::unix::fs::PermissionsExt;
        use std::time::{Duration, Instant};

        let dir = crate::test_files::root().join(format!("typeward-shell-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = |name: &str, body: &str| {
            let path = dir.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            let mode = std::fs::Permissions::from_mode(0o755);
            std::fs::set_permissions(&path, mode).unwrap();
            path.to_string_lossy().into_owned()
        };
        let started = Instant::now();
        // Called like a login shell: `-l -c <command>`.
        let noisy = script("noisy", "echo Welcome\nsleep 30 &\neval \"$3\"");
        let limit = Duration::from_secs(5);
        assert_eq!(
            ask_login_shell(&noisy, "/usr/bin:/bin", limit).as_deref(),
            Some("/usr/bin:/bin")
        );
        let silent = script("silent", "sleep 30 &");
        assert_eq!(
            ask_login_shell(&silent, "x", Duration::from_millis(300)),
            None
        );
        let stuck = script("stuck", "sleep 30");
        assert_eq!(
            ask_login_shell(&stuck, "x", Duration::from_millis(300)),
            None
        );
        assert!(started.elapsed() < Duration::from_secs(10));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_tool_answers_with_its_first_line_or_not_at_all() {
        // Every machine that runs these tests has cargo.
        let cargo = resolve_program("cargo").unwrap();
        assert!(version_line(&cargo).await.unwrap().starts_with("cargo "));
        assert_eq!(
            version_line(std::path::Path::new("/no/such/tool")).await,
            None
        );
    }
}
