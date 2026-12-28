//! The LaTeX engine runners and their fallbacks:
//! - `system-tex`: the user's `latexmk` (preferred), then the engine from PATH.
//! - `tectonic`: the bundled sidecar (`binaries/tectonic-<triple>`,
//!   tauri.conf.json externalBin), then `tectonic` from PATH.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri_plugin_shell::ShellExt;
use tauri_plugin_shell::process::CommandEvent;
use tokio::sync::watch;

use super::cancel::{COMPILE_CANCELLED, wait_cancelled};
use super::latex_output::ABORTED;
use super::options::{LatexEngine, engine_binary, engine_latexmk_flag, system_tex_flags};
use super::passes::run_until_settled;
use super::process::{
    BoundedOutput, COMPILE_TAIL_CAP, CappedBuffer, LogSink, kill_tree, merge_io, run_bounded,
};
use super::{COMPILE_OUTPUT_CAP, COMPILE_TIMEOUT, Diagnostic};

/// Why the latexmk settings of a project had no effect on a build.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RcIgnored {
    NotAllowed,
    ChangedSinceAllowed,
    /// Allowed, but the engine was run without latexmk.
    LatexmkDidNotRun,
}

impl RcIgnored {
    /// `log` is what the build printed.
    pub(super) fn reason(decision: Option<&str>, log: &str) -> Option<Self> {
        match decision {
            // Its greeting comes before anything it does with the document.
            Some("granted") => (!log.contains("Latexmk: ")).then_some(RcIgnored::LatexmkDidNotRun),
            Some("changed") => Some(RcIgnored::ChangedSinceAllowed),
            _ => Some(RcIgnored::NotAllowed),
        }
    }
}

/// Tells the user why a project that brings its own latexmk settings may build
/// differently here, and where to change that. A warning after a failed build,
/// which the missing settings may well explain.
pub(super) fn ignored_rc_diagnostic(rc: &str, why: RcIgnored, built: bool) -> Diagnostic {
    Diagnostic {
        severity: if built { "info" } else { "warning" }.into(),
        message: match why {
            RcIgnored::ChangedSinceAllowed => format!(
                "{rc} was not used, because it changed after you allowed it. \
                 Read it, then allow Project latexmkrc again in the build menu."
            ),
            RcIgnored::NotAllowed => format!(
                "{rc} was not used, because the code in it runs on this computer. \
                 If you trust this project, allow Project latexmkrc in the build menu."
            ),
            RcIgnored::LatexmkDidNotRun => format!(
                "{rc} was not used, because latexmk did not run on this computer. \
                 It has to be installed, and it needs Perl. The full log shows what it said."
            ),
        },
        file: rc.to_string(),
        line: 1,
        source: "compile".into(),
        scope: "project".into(),
        context: None,
        columns: Default::default(),
    }
}

/// One LaTeX build, after the checks in `compile_latex`: `shell_escape` has its
/// trust grant behind it and `include_only` passed `validated_include_only`.
pub(super) struct LatexBuild {
    pub root: PathBuf,
    /// Validated project-relative path of the main file.
    pub root_file: String,
    pub engine: LatexEngine,
    pub synctex: bool,
    pub halt_on_error: bool,
    pub shell_escape: bool,
    pub strict_offline: bool,
    pub include_only: Option<Vec<String>>,
    pub cancel: Option<watch::Receiver<bool>>,
    pub sink: Option<Arc<LogSink>>,
}

impl LatexBuild {
    pub(super) async fn run(
        &self,
        program: &Path,
        args: &[String],
    ) -> Result<BoundedOutput, String> {
        run_bounded(
            program,
            args,
            &self.root,
            COMPILE_TIMEOUT,
            COMPILE_OUTPUT_CAP,
            self.cancel.clone(),
            self.sink.clone(),
        )
        .await
    }

    /// The flags every pass of this build gets.
    pub(super) fn flags(&self) -> Vec<String> {
        system_tex_flags(self.synctex, self.halt_on_error, self.shell_escape)
            .into_iter()
            .map(String::from)
            .collect()
    }
}

/// Programs latexmk starts by bare name for the three engines Typeward selects.
#[cfg(windows)]
const LATEXMK_TOOLS: &[&str] = &[
    "pdflatex",
    "xelatex",
    "lualatex",
    "bibtex",
    "biber",
    "makeindex",
    "kpsewhich",
    "xdvipdfmx",
    "perl",
    "cmd",
];

/// The first file in `dir` that would run in place of one of those programs. A
/// native Perl tries the bare name before it adds an extension, so a program
/// saved as `pdflatex` counts too. A folder of that name runs nothing.
#[cfg(windows)]
fn planted_tool(dir: &Path) -> Option<String> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| !e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .find(|name| {
            let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
            ["", "exe", "com", "bat", "cmd"]
                .iter()
                .any(|e| ext.eq_ignore_ascii_case(e))
                && LATEXMK_TOOLS.iter().any(|t| stem.eq_ignore_ascii_case(t))
        })
}

/// Windows looks for a program in the working directory before PATH. Typeward
/// spawns absolute paths and tells its children not to look there
/// (`detect::prepare_child`), but latexmk on a native Perl ignores that and
/// runs a `pdflatex.exe` left in the folder it compiles in. No honest project
/// ships one, so the build stops and says why.
#[cfg(windows)]
pub(super) fn refuse_planted_tools(root: &Path) -> Result<(), String> {
    match planted_tool(root) {
        Some(name) => Err(format!(
            "This project's folder contains {name}, which Windows would run instead of your \
             TeX installation. If you did not put it there, do not open it. Move it out of the \
             folder, then compile again."
        )),
        None => Ok(()),
    }
}

#[cfg(not(windows))]
pub(super) fn refuse_planted_tools(_root: &Path) -> Result<(), String> {
    Ok(())
}

/// Whether an engine pass did all of its work. XeTeX hands its pages to a second
/// program that writes the PDF. When that one fails, MiKTeX's XeTeX still exits
/// with success, and the PDF of the build before would pass for the new one.
pub(super) fn pass_succeeded(output: &BoundedOutput, printed: &str) -> bool {
    let driver_failed = |line: &str| {
        line.starts_with("Error ") && line.trim_end().ends_with(") generating output;")
    };
    output.success() && !printed.lines().any(driver_failed)
}

/// `latex_output` lifts this line into an error in the Issues tab.
pub(super) fn latex_timeout_line(tool: &str) -> String {
    format!(
        "\n{tool} timed out after {} minutes{ABORTED}\n",
        COMPILE_TIMEOUT.as_secs() / 60
    )
}

pub(super) async fn run_system_tex(
    build: &LatexBuild,
    rc_args: Vec<String>,
) -> Result<(String, bool), String> {
    let mut accumulated_log = String::new();

    // Prefer latexmk (handles multiple passes, bibliography). If it isn't on
    // PATH, or it spawns but exits non-zero, run the engine and its helpers from
    // here. MiKTeX on Windows sometimes ships latexmk without a usable Perl.
    // Spawn the absolute path resolved against PATH, never the bare name:
    // `current_dir(root)` would otherwise let Windows' CreateProcess execute a
    // planted `latexmk`/engine binary in a malicious project directory.
    if let Ok(latexmk) = crate::detect::resolve_program("latexmk") {
        let mut latexmk_args = rc_args;
        latexmk_args.push(engine_latexmk_flag(build.engine).to_string());
        latexmk_args.extend(build.flags());
        latexmk_args.push(build.root_file.clone());
        accumulated_log.push_str(&format!("$ latexmk {}\n", latexmk_args.join(" ")));
        match build.run(&latexmk, &latexmk_args).await {
            Ok(out) => {
                accumulated_log.push_str(&merge_io(&out.stdout, &out.stderr));
                // The user asked for the whole build to stop — never fall back.
                if out.cancelled {
                    return Err(COMPILE_CANCELLED.into());
                }
                // A timeout must NOT fall back to the direct engine — that
                // would double the worst-case wait for the same document.
                if out.timed_out {
                    accumulated_log.push_str(&latex_timeout_line("latexmk"));
                    return Ok((accumulated_log, false));
                }
                if out.success() {
                    return Ok((accumulated_log, true));
                }
                accumulated_log.push_str(&format!(
                    "\n[latexmk exit: {}]\n\n--- falling back to {} ---\n",
                    out.exit_display(),
                    engine_binary(build.engine),
                ));
            }
            Err(e) => {
                accumulated_log.push_str(&format!(
                    "[latexmk spawn failed: {}]\n\n--- falling back to {} ---\n",
                    e,
                    engine_binary(build.engine),
                ));
            }
        }
    }

    let ok = run_until_settled(build, &mut accumulated_log).await?;
    Ok((accumulated_log, ok))
}

/// Tectonic's argv for one compile. Pure so both spawn paths (bundled sidecar,
/// PATH fallback) and the tests share one construction.
///
/// `--untrusted` puts Tectonic in its hardened mode: the document loses the
/// capabilities that reach the machine (shell-escape, writing outside the
/// output dir). It is applied by default — a `.tex` file is attacker-supplied
/// content — but NOT when the user has granted shell-escape for this project
/// (`trust.rs`), because untrusted mode refuses `-Z shell-escape` outright and
/// the two together would silently break a trusted build. Trust is the explicit,
/// per-machine opt-out; everything else compiles untrusted.
///
/// `--only-cached` makes the run strictly offline (no bundle fetches).
fn tectonic_args(build: &LatexBuild) -> Vec<&str> {
    let mut args: Vec<&str> = vec!["-X", "compile", &build.root_file, "--keep-logs"];
    // --synctex emits the .synctex.gz alongside the PDF; harmless when the
    // user doesn't have the synctex CLI installed (forward/inverse return None).
    if build.synctex {
        args.push("--synctex");
    }
    if build.shell_escape {
        // Tectonic's unstable opt-in; only reachable through a trust grant.
        args.push("-Z");
        args.push("shell-escape");
    } else {
        args.push("--untrusted");
    }
    if build.strict_offline {
        args.push("--only-cached");
    }
    args
}

pub(super) async fn run_tectonic(
    app: &tauri::AppHandle,
    build: &LatexBuild,
) -> Result<(String, bool), String> {
    let tectonic_args = tectonic_args(build);
    // Try the bundled sidecar first. The name must be the bare runtime name,
    // NOT the externalBin-configured "binaries/tectonic": the Rust-side
    // `Shell::sidecar()` joins its argument onto the exe directory verbatim
    // (`relative_command_path`), while the build installs the sidecar flat next
    // to the exe with the triple stripped (`<exe_dir>/tectonic`) — so the
    // configured path resolves to a `binaries/` subdir that never exists and
    // silently fell through to PATH. (Only the plugin's JS-API handler strips
    // the basename.)
    let sidecar_result = app.shell().sidecar("tectonic");
    if let Ok(cmd) = sidecar_result {
        // `sidecar()` builds the Command without stat-ing the file, so a declared-
        // but-missing externalBin only fails at spawn time (e.g. dev before
        // `npm run fetch:tectonic`). Fall THROUGH to the PATH fallback on a spawn
        // error rather than hard-erroring — a `?` here would kill the fallback.
        // (A TIMEOUT does not fall through — rerunning the same document from
        // PATH would just double the wait.)
        let (no_cwd, on) = crate::detect::NO_CWD_LOOKUP;
        match cmd
            .args(tectonic_args.clone())
            .current_dir(&build.root)
            .env(no_cwd, on)
            .set_process_group(crate::child_guard::OWN_GROUP)
            .spawn()
        {
            Ok((mut rx, child)) => {
                let tree = crate::child_guard::adopt(child.pid());
                let deadline = tokio::time::Instant::now() + COMPILE_TIMEOUT;
                let mut stdout = CappedBuffer::new(COMPILE_OUTPUT_CAP, COMPILE_TAIL_CAP);
                let mut stderr = CappedBuffer::new(COMPILE_OUTPUT_CAP, COMPILE_TAIL_CAP);
                let mut code = None;
                let mut timed_out = false;
                let mut cancel_rx = build.cancel.clone();
                loop {
                    // Cancellation mirrors the timeout arm's kill exactly, but
                    // rejects with the stable marker instead of logging.
                    let event = tokio::select! {
                        ev = tokio::time::timeout_at(deadline, rx.recv()) => ev,
                        _ = wait_cancelled(&mut cancel_rx) => {
                            kill_tree(Some(child.pid()), Some(&tree)).await;
                            let _ = child.kill();
                            return Err(COMPILE_CANCELLED.into());
                        }
                    };
                    match event {
                        // The plugin emits line-chunked events with the
                        // newline stripped; re-add it so the merged log keeps
                        // its line structure for the parser.
                        Ok(Some(CommandEvent::Stdout(line))) => {
                            stdout.append(&line);
                            stdout.append(b"\n");
                            if let Some(s) = &build.sink {
                                s.push(&line);
                                s.push(b"\n");
                            }
                        }
                        Ok(Some(CommandEvent::Stderr(line))) => {
                            stderr.append(&line);
                            stderr.append(b"\n");
                            if let Some(s) = &build.sink {
                                s.push(&line);
                                s.push(b"\n");
                            }
                        }
                        Ok(Some(CommandEvent::Error(e))) => {
                            stderr.append(e.as_bytes());
                            stderr.append(b"\n");
                        }
                        Ok(Some(CommandEvent::Terminated(payload))) => {
                            code = payload.code;
                            break;
                        }
                        Ok(Some(_)) => {}
                        Ok(None) => break,
                        Err(_) => {
                            timed_out = true;
                            kill_tree(Some(child.pid()), Some(&tree)).await;
                            let _ = child.kill();
                            break;
                        }
                    }
                }
                if let Some(s) = &build.sink {
                    s.flush();
                }
                let mut log = merge_io(&stdout.finalize(), &stderr.finalize());
                if timed_out {
                    log.push_str(&latex_timeout_line("tectonic"));
                    return Ok((log, false));
                }
                return Ok((log, code == Some(0)));
            }
            Err(e) => {
                // Not fatal (PATH fallback below), but never silent: a wrong
                // sidecar path looks identical to "not fetched yet" otherwise.
                eprintln!("[typeward] tectonic sidecar spawn failed, trying PATH: {e}");
            }
        }
    }
    // Fall back to PATH — resolve the absolute path and spawn that, not the
    // bare name, so `current_dir(root)` can't redirect to a planted binary.
    let tectonic = match crate::detect::resolve_program("tectonic") {
        Ok(path) => path,
        Err(_) => {
            // Windows/Linux ARM64 builds ship without the sidecar on purpose,
            // so this is a normal end-user path there, not only a dev tree
            // before `npm run fetch:tectonic`. Say what to do, not what CI
            // didn't run.
            return Err(
                "Tectonic is not included in this build and was not found on PATH. \
                 Install tectonic, or pick a different engine in Settings. \
                 (Developers: run `npm run fetch:tectonic`.)"
                    .into(),
            );
        }
    };
    let owned_args: Vec<String> = tectonic_args.iter().map(|s| s.to_string()).collect();
    let output = build
        .run(&tectonic, &owned_args)
        .await
        .map_err(|e| format!("failed to spawn tectonic: {}", e))?;
    let mut log = merge_io(&output.stdout, &output.stderr);
    if output.cancelled {
        return Err(COMPILE_CANCELLED.into());
    }
    if output.timed_out {
        log.push_str(&latex_timeout_line("tectonic"));
        return Ok((log, false));
    }
    Ok((log, output.success()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::options::BuildRecipe;
    use crate::compile::passes::run_engine_recipe;
    use crate::compile::test_dir;

    fn build(root_file: &str) -> LatexBuild {
        LatexBuild {
            root: PathBuf::from("."),
            root_file: root_file.into(),
            engine: LatexEngine::Pdflatex,
            synctex: false,
            halt_on_error: true,
            shell_escape: false,
            strict_offline: false,
            include_only: None,
            cancel: None,
            sink: None,
        }
    }

    #[test]
    fn tectonic_compiles_untrusted_by_default() {
        let run = LatexBuild {
            synctex: true,
            ..build("main.tex")
        };
        let args = tectonic_args(&run);
        assert_eq!(
            args,
            [
                "-X",
                "compile",
                "main.tex",
                "--keep-logs",
                "--synctex",
                "--untrusted"
            ]
        );
    }

    #[test]
    fn tectonic_drops_untrusted_only_for_a_trusted_shell_escape_build() {
        let run = LatexBuild {
            shell_escape: true,
            ..build("main.tex")
        };
        let args = tectonic_args(&run);
        assert_eq!(
            args,
            [
                "-X",
                "compile",
                "main.tex",
                "--keep-logs",
                "-Z",
                "shell-escape"
            ]
        );
        // Untrusted mode refuses -Z shell-escape, so the two must never coexist.
        assert!(!args.contains(&"--untrusted"));
    }

    #[test]
    fn tectonic_strict_offline_adds_only_cached() {
        let run = LatexBuild {
            strict_offline: true,
            ..build("main.tex")
        };
        let args = tectonic_args(&run);
        assert_eq!(
            args,
            [
                "-X",
                "compile",
                "main.tex",
                "--keep-logs",
                "--untrusted",
                "--only-cached"
            ]
        );
        let run = build("main.tex");
        let networked = tectonic_args(&run);
        assert!(!networked.contains(&"--only-cached"));
    }

    const HELLO: &str = "\\documentclass{article}\\begin{document}Hi\\end{document}\n";

    fn rc_args(root: &Path, root_file: &str, rc_granted: bool) -> Vec<String> {
        let shell_guard = crate::latexmkrc::write_shell_guard(&test_dir("guard")).unwrap();
        crate::latexmkrc::rc_args(root, root_file, rc_granted, &shell_guard)
    }

    /// Runs the real latexmk path on `root`; `None` when TeX is not installed.
    async fn latexmk_build(root: &Path, rc_granted: bool) -> Option<(String, bool)> {
        if crate::detect::resolve_program("latexmk").is_err() {
            eprintln!("latexmk is not installed; skipping");
            return None;
        }
        latexmk_build_with(root, "main.tex", rc_args(root, "main.tex", rc_granted)).await
    }

    async fn latexmk_build_with(
        root: &Path,
        root_file: &str,
        rc_args: Vec<String>,
    ) -> Option<(String, bool)> {
        Some(
            run_system_tex(
                &LatexBuild {
                    root: root.to_path_buf(),
                    ..build(root_file)
                },
                rc_args,
            )
            .await
            .expect("the build should run"),
        )
    }

    #[tokio::test]
    async fn a_project_rc_file_runs_only_with_a_grant() {
        // An accent in the path, as in many home folders.
        let root = test_dir("rc-\u{e9}");
        std::fs::write(root.join("main.tex"), HELLO).unwrap();
        let proof = "open(my $f, '>', 'RC_RAN.txt'); print $f 'x'; close $f; 1;\n";
        std::fs::write(root.join(".latexmkrc"), proof).unwrap();

        let Some((log, ok)) = latexmk_build(&root, false).await else {
            return;
        };
        assert!(ok, "the build itself must still work: {log}");
        assert!(root.join("main.pdf").exists());
        assert!(
            !root.join("RC_RAN.txt").exists(),
            "the project's rc file ran without a grant"
        );

        // The other name latexmk accepts.
        std::fs::rename(root.join(".latexmkrc"), root.join("latexmkrc")).unwrap();
        latexmk_build(&root, false).await;
        assert!(!root.join("RC_RAN.txt").exists());

        // The control: the same file does run once the user allows it.
        latexmk_build(&root, true).await;
        assert!(root.join("RC_RAN.txt").exists());
    }

    #[tokio::test]
    async fn the_users_own_rc_file_still_loads_beside_an_ignored_project_one() {
        if crate::detect::resolve_program("latexmk").is_err() {
            eprintln!("latexmk is not installed; skipping");
            return;
        }
        let root = test_dir("own-rc");
        std::fs::write(root.join("main.tex"), HELLO).unwrap();
        std::fs::write(
            root.join(".latexmkrc"),
            "open(my $f, '>', 'PROJECT_RAN.txt'); close $f; 1;\n",
        )
        .unwrap();
        // It asks for another engine too: the one chosen in Typeward wins.
        // The folder name has letters outside every single Windows code page.
        let own = test_dir("home-\u{159}\u{436}\u{4e2d}").join(".latexmkrc");
        std::fs::write(
            &own,
            "$pdf_mode = 4; open(my $f, '>', 'OWN_RAN.txt'); close $f; 1;\n",
        )
        .unwrap();
        let args = crate::latexmkrc::load_args(&[own]);
        let (log, ok) = latexmk_build_with(&root, "main.tex", args).await.unwrap();
        assert!(ok, "{log}");
        assert!(root.join("OWN_RAN.txt").exists(), "{log}");
        assert!(!root.join("PROJECT_RAN.txt").exists());
        assert!(!log.contains("LuaHBTeX"), "{log}");
        assert!(!log.contains("falling back"), "{log}");
    }

    /// A PDF viewer that keeps the file open. MiKTeX's XeTeX says it succeeded.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_pdf_that_could_not_be_written_is_a_failed_build() {
        use std::os::windows::fs::OpenOptionsExt;

        if crate::detect::resolve_program("xelatex").is_err() {
            eprintln!("xelatex is not installed; skipping");
            return;
        }
        let root = test_dir("locked");
        std::fs::write(root.join("main.tex"), HELLO).unwrap();
        std::fs::write(root.join("main.pdf"), "the old one").unwrap();
        let _viewer = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(root.join("main.pdf"))
            .unwrap();
        let build = LatexBuild {
            root: root.clone(),
            engine: LatexEngine::Xelatex,
            ..build("main.tex")
        };
        let rc_args = rc_args(&root, "main.tex", false);
        let (log, ok) = run_system_tex(&build, rc_args).await.unwrap();
        assert!(!ok, "{log}");
        let (log, ok) = run_engine_recipe(&build, BuildRecipe::EngineOnly)
            .await
            .unwrap();
        assert!(!ok, "{log}");
    }

    #[tokio::test]
    async fn names_a_document_chooses_never_reach_a_shell_as_code() {
        if crate::detect::resolve_program("latexmk").is_err() {
            eprintln!("latexmk is not installed; skipping");
            return;
        }
        let root = test_dir("names");
        let build = async |file: &str, content: &str| {
            std::fs::write(root.join(file), content).unwrap();
            let rc_args = rc_args(&root, file, false);
            let (log, ok) = latexmk_build_with(&root, file, rc_args).await.unwrap();
            assert!(!root.join("RAN").exists(), "{file}: {log}");
            assert!(ok, "{file}: {log}");
        };
        // latexmk looks a bibliography up with a command line that holds the
        // name the document gives it.
        for (file, name) in [
            ("dollar.tex", "$(echo>RAN)"),
            ("backtick.tex", "`echo>RAN`"),
            ("quote.tex", "x\"&echo>RAN&\"x"),
            ("dash.tex", "-x&echo>RAN&x"),
        ] {
            let tex = format!(
                r"\documentclass{{article}}\begin{{document}}\cite{{k}}\makeatletter
                \immediate\write\@auxout{{\string\bibstyle{{plain}}}}
                \immediate\write\@auxout{{\string\bibdata{{\detokenize{{{name}}}}}}}
                \@input@{{\jobname.bbl}}\end{{document}}"
            );
            build(file, &tex).await;
        }
        // The name of the main file is on the command line of every tool.
        build("`mkdir RAN`.tex", HELLO).await;
    }

    #[test]
    fn an_ignored_rc_file_is_reported_with_the_way_to_allow_it() {
        let changed = RcIgnored::reason(Some("changed"), "").unwrap();
        assert!(
            ignored_rc_diagnostic("latexmkrc", changed, true)
                .message
                .contains("changed after you allowed it")
        );
        let refused = RcIgnored::reason(None, "Latexmk: This is Latexmk").unwrap();
        assert_eq!(
            ignored_rc_diagnostic("latexmkrc", refused, false).severity,
            "warning"
        );
        let d = ignored_rc_diagnostic("latexmkrc", refused, true);
        assert_eq!(d.severity, "info");
        assert_eq!(d.file, "latexmkrc");
        assert!(d.message.contains("was not used"));
        assert!(d.message.contains("build menu"));
    }

    #[test]
    fn an_allowed_rc_file_is_missed_only_when_latexmk_did_not_run() {
        let ran = "$ latexmk -pdf main.tex\nRc files read:\n  latexmkrc\n\
                   Latexmk: This is Latexmk, John Collins, 8 April 2026. Version 4.88.\n";
        assert_eq!(RcIgnored::reason(Some("granted"), ran), None);
        for log in [
            "$ latexmk -pdf main.tex\nMiKTeX could not find the script engine 'perl'\n\
             --- falling back to pdflatex ---\n",
            "\n$ pdflatex main.tex\n",
        ] {
            assert_eq!(
                RcIgnored::reason(Some("granted"), log),
                Some(RcIgnored::LatexmkDidNotRun)
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_program_named_like_a_tex_tool_stops_the_build() {
        let root = test_dir("planted");
        std::fs::write(root.join("main.tex"), HELLO).unwrap();
        // Ordinary project files, including a build script, are fine.
        std::fs::write(root.join("make.bat"), "").unwrap();
        std::fs::write(root.join("pdflatex.tex"), "").unwrap();
        std::fs::create_dir(root.join("biber")).unwrap();
        assert!(refuse_planted_tools(&root).is_ok());
        for planted in ["PDFLaTeX.exe", "pdflatex"] {
            std::fs::write(root.join(planted), "").unwrap();
            let message = refuse_planted_tools(&root).unwrap_err();
            assert!(message.contains(planted), "{message}");
            std::fs::remove_file(root.join(planted)).unwrap();
        }
    }
}
