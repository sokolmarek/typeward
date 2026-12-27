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
use super::latex_output::{ABORTED, NO_ENGINE};
use super::options::{
    BibTool, BuildRecipe, LatexEngine, engine_binary, engine_input_args, engine_latexmk_flag,
    system_tex_flags,
};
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
    async fn run(&self, program: &Path, args: &[String]) -> Result<BoundedOutput, String> {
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
    fn flags(&self) -> Vec<String> {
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
fn pass_succeeded(output: &BoundedOutput, printed: &str) -> bool {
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
    // PATH, or it spawns but exits non-zero, fall back to the engine's direct
    // binary. MiKTeX on Windows sometimes ships latexmk without a usable Perl.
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

    let bin_name = engine_binary(build.engine);
    let bin = match crate::detect::resolve_program(bin_name) {
        Ok(path) => path,
        Err(_) => {
            accumulated_log.push_str(&format!(
                "\n{NO_ENGINE} ({bin_name} not found). Install MiKTeX/TeX Live or pick the Tectonic engine in the build menu."
            ));
            return Ok((accumulated_log, false));
        }
    };

    // Direct binary: same flags minus latexmk's engine selector.
    let mut bin_args = build.flags();
    bin_args.push(build.root_file.clone());
    accumulated_log.push_str(&format!("\n$ {bin_name} {}\n", bin_args.join(" ")));
    let output = match build.run(&bin, &bin_args).await {
        Ok(out) => out,
        Err(e) => {
            accumulated_log.push_str(&format!("[{bin_name} spawn failed: {}]\n", e));
            return Err(format!("compile failed:\n{}", accumulated_log));
        }
    };
    let printed = merge_io(&output.stdout, &output.stderr);
    accumulated_log.push_str(&printed);
    if output.cancelled {
        return Err(COMPILE_CANCELLED.into());
    }
    if output.timed_out {
        accumulated_log.push_str(&latex_timeout_line(bin_name));
        return Ok((accumulated_log, false));
    }
    Ok((accumulated_log, pass_succeeded(&output, &printed)))
}

/// One subprocess pass in a recipe. `program` is the logical tool name (engine
/// binary or `bibtex`/`biber`); the spawn resolves it to an absolute path via
/// `which` and runs THAT with `current_dir(root)` — never the bare name — so a
/// planted binary in a malicious project can't be reached (binary-planting RCE).
#[derive(Debug, Clone, PartialEq, Eq)]
struct CompilePass {
    program: String,
    args: Vec<String>,
    /// Engine passes gate `ok` and hard-fail on a missing binary; bib passes are
    /// best-effort (a missing bibtex/biber logs and continues).
    is_engine: bool,
}

/// The ordered pass list a recipe runs, as a pure function so the exact argument
/// vectors are unit-testable without spawning. Every arg is a compile-time
/// constant selected by a fixed match plus the validated positional file/stem —
/// the argument-injection invariant. `<base>` is the entry file stem (its last
/// component is already leading-dash-guarded by `validate_project_relative_path`).
fn recipe_passes(recipe: BuildRecipe, build: &LatexBuild) -> Vec<CompilePass> {
    let base = Path::new(&build.root_file)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| build.root_file.clone());
    let engine_pass = || {
        let mut args = build.flags();
        // The positional file, or a chapter-draft `-jobname=<stem>` +
        // `\includeonly{...}\input{stem}` code argument (fixed shape;
        // names pre-validated in `validated_include_only`).
        args.extend(engine_input_args(&build.root_file, &build.include_only));
        CompilePass {
            program: engine_binary(build.engine).to_string(),
            args,
            is_engine: true,
        }
    };
    let bib_pass = |tool: BibTool| CompilePass {
        program: tool.binary().to_string(),
        args: vec![base.clone()],
        is_engine: false,
    };
    match recipe {
        // latexmk is handled by run_system_tex, never this path.
        BuildRecipe::LatexmkAuto => vec![],
        BuildRecipe::EngineOnly => vec![engine_pass(), engine_pass()],
        BuildRecipe::EngineBibtex => vec![
            engine_pass(),
            bib_pass(BibTool::Bibtex),
            engine_pass(),
            engine_pass(),
        ],
        BuildRecipe::EngineBiber => vec![
            engine_pass(),
            bib_pass(BibTool::Biber),
            engine_pass(),
            engine_pass(),
        ],
    }
}

/// Run a curated recipe's fixed pass sequence directly against the raw engine
/// (no latexmk). Engine passes hard-fail on a missing engine; the bib pass is
/// best-effort — a missing/failing `bibtex`/`biber` logs a `[<tool> exit: …]`
/// line and continues (citations unresolved but the PDF still builds). `ok`
/// tracks the last engine pass's success (paired with the pdf-exists check in
/// `compile_latex`). Resolves each program to its absolute path via `which`,
/// mirroring `run_system_tex`, and spawns that with `current_dir(root)`.
pub(super) async fn run_engine_recipe(
    build: &LatexBuild,
    recipe: BuildRecipe,
) -> Result<(String, bool), String> {
    let mut log = String::new();
    let mut last_engine_ok = false;
    for pass in recipe_passes(recipe, build) {
        let resolved = match crate::detect::resolve_program(&pass.program) {
            Ok(path) => path,
            Err(_) => {
                if pass.is_engine {
                    log.push_str(&format!(
                        "\n{NO_ENGINE} ({} not found). Install MiKTeX/TeX Live or pick the Tectonic engine in the build menu.\n",
                        pass.program
                    ));
                    return Ok((log, false));
                }
                // Missing bib tool: unresolved citations, but keep building.
                log.push_str(&format!(
                    "\n[{} exit: not found on PATH; citations left unresolved]\n",
                    pass.program
                ));
                continue;
            }
        };
        log.push_str(&format!("\n$ {} {}\n", pass.program, pass.args.join(" ")));
        match build.run(&resolved, &pass.args).await {
            Ok(output) => {
                let merged = merge_io(&output.stdout, &output.stderr);
                log.push_str(&merged);
                // A cancel aborts the whole recipe, not just the current pass.
                if output.cancelled {
                    return Err(COMPILE_CANCELLED.into());
                }
                // A timed-out pass aborts the whole recipe — the best-effort
                // continue is for missing/failed bib tools, not runaway ones.
                if output.timed_out {
                    log.push_str(&latex_timeout_line(&pass.program));
                    return Ok((log, false));
                }
                if pass.is_engine {
                    last_engine_ok = pass_succeeded(&output, &merged);
                    // An engine pass that aborted WITHOUT producing a PDF
                    // poisons everything after it: bibtex reads a truncated
                    // .aux, and each rerun re-reports the same errors into the
                    // concatenated log (duplicate cards, broken line
                    // attribution). Later passes exist only to settle
                    // references — there is nothing to settle without a
                    // document. Recoverable nonstopmode errors still emit a
                    // PDF and keep the full sequence, so compile-with-errors
                    // workflows are unaffected.
                    if !last_engine_ok && merged.contains("no output PDF file produced") {
                        return Ok((log, false));
                    }
                } else if !output.success() {
                    log.push_str(&format!(
                        "\n[{} exit: {}]\n",
                        pass.program,
                        output.exit_display()
                    ));
                }
            }
            Err(e) => {
                if pass.is_engine {
                    log.push_str(&format!("[{} spawn failed: {}]\n", pass.program, e));
                    return Err(format!("compile failed:\n{}", log));
                }
                log.push_str(&format!("\n[{} exit: spawn failed: {}]\n", pass.program, e));
            }
        }
    }
    Ok((log, last_engine_ok))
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

    #[test]
    fn recipe_passes_engine_only_runs_two_engine_passes() {
        let passes = recipe_passes(
            BuildRecipe::EngineOnly,
            &LatexBuild {
                synctex: true,
                ..build("main.tex")
            },
        );
        assert_eq!(passes.len(), 2);
        assert!(
            passes
                .iter()
                .all(|p| p.is_engine && p.program == "pdflatex")
        );
        for p in &passes {
            assert_eq!(p.args.last().unwrap(), "main.tex");
            assert!(p.args.contains(&"-synctex=1".to_string()));
            assert!(p.args.contains(&"-halt-on-error".to_string()));
            assert!(!p.args.iter().any(|a| a == "-shell-escape"));
        }
    }

    #[test]
    fn recipe_passes_bibtex_sequence_is_engine_bib_engine_engine() {
        let passes = recipe_passes(
            BuildRecipe::EngineBibtex,
            &LatexBuild {
                engine: LatexEngine::Lualatex,
                synctex: true,
                ..build("main.tex")
            },
        );
        assert_eq!(passes.len(), 4);
        assert_eq!(passes.iter().filter(|p| p.is_engine).count(), 3);
        assert!(
            passes
                .iter()
                .filter(|p| p.is_engine)
                .all(|p| p.program == "lualatex")
        );
        // The single bib pass runs `bibtex <stem>` with no other args.
        assert_eq!(passes[1].program, "bibtex");
        assert!(!passes[1].is_engine);
        assert_eq!(passes[1].args, vec!["main".to_string()]);
    }

    #[test]
    fn recipe_passes_biber_uses_biber_and_file_stem_base() {
        let passes = recipe_passes(
            BuildRecipe::EngineBiber,
            &LatexBuild {
                engine: LatexEngine::Xelatex,
                halt_on_error: false,
                shell_escape: true,
                ..build("sections/main.tex")
            },
        );
        assert_eq!(passes.len(), 4);
        assert_eq!(passes[1].program, "biber");
        // <base> is the entry's file stem (jobname), not the full subdir path.
        assert_eq!(passes[1].args, vec!["main".to_string()]);
        // Engine passes carry the full relative entry as the positional arg, and
        // shell-escape flows through from the (already trust-gated) bool.
        assert_eq!(passes[0].args.last().unwrap(), "sections/main.tex");
        assert!(passes[0].args.iter().any(|a| a == "-shell-escape"));
        // synctex=false / halt=false omit their flags.
        assert!(!passes[0].args.iter().any(|a| a == "-synctex=1"));
        assert!(!passes[0].args.iter().any(|a| a == "-halt-on-error"));
    }

    #[test]
    fn recipe_passes_latexmk_auto_has_no_direct_passes() {
        // latexmk defers to run_system_tex; this path must not synthesize passes.
        let passes = recipe_passes(
            BuildRecipe::LatexmkAuto,
            &LatexBuild {
                synctex: true,
                ..build("main.tex")
            },
        );
        assert!(passes.is_empty());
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
