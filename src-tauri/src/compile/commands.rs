//! The compile commands the webview calls.

use std::path::PathBuf;
use std::time::Instant;

use super::artifacts::{clean_op, last_build_output, latex_output_rel, pdf_signature, replace_ext};
use super::cancel::{COMPILE_CANCELLED, register_compile};
use super::latex::{
    ignored_rc_diagnostic, refuse_planted_tools, run_engine_recipe, run_system_tex, run_tectonic,
};
use super::latex_log::parse_latex_log;
use super::options::{
    BibTool, BuildOptions, BuildRecipe, LatexEngine, TypstEngine, strict_offline,
    validated_include_only,
};
use super::process::{LogSink, merge_io, run_bounded};
use super::typst_log::parse_typst_log;
use super::{COMPILE_OUTPUT_CAP, COMPILE_TIMEOUT, CompileResult, Diagnostic, err};
use crate::commands::checked_project_root_and_file;
use crate::panic_guard::contain;
use crate::project::Project;

type CmdResult<T> = Result<T, String>;

/// Cancel an in-flight compile by id. Quietly succeeds when the id is not
/// registered.
#[tauri::command]
pub async fn compile_cancel(compile_id: String) -> CmdResult<()> {
    super::cancel::cancel(&compile_id)
}

/// Deletes LaTeX auxiliary build files: the root file's artifact set plus
/// every `.aux` in the project tree (multi-file documents leave one per
/// `\include`d chapter). The compiled PDF is left alone. Registered-root
/// gated via `checked_project_root_and_file`; symlinks are not followed.
#[tauri::command]
pub async fn compile_clean(project: Project) -> CmdResult<u32> {
    let (root, root_file) = checked_project_root_and_file(&project)?;
    tokio::task::spawn_blocking(move || clean_op(&root, &root_file))
        .await
        .map_err(|e| e.to_string())
}

/// Finds the PDF a previous build left on disk without compiling anything, so
/// a freshly opened project can show it instead of an empty pane until a full
/// recompile. Registered-root gated via `checked_project_root_and_file`.
#[tauri::command]
pub async fn probe_last_build_output(project: Project) -> CmdResult<Option<String>> {
    let (root, root_file) = checked_project_root_and_file(&project)?;
    tokio::task::spawn_blocking(move || {
        last_build_output(&root, &root_file).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(err)
}

/// Exposes the existing `parse_latex_log` diagnostic extractor over IPC
/// so the WASM CompileProvider can produce diagnostics in the same
/// shape as the desktop path without duplicating the parser in TS.
/// `project_root` enables path validation for file attribution, but only
/// when it names a root the user actually opened — an unregistered root is
/// ignored rather than handing the renderer an existence-probe primitive.
#[tauri::command]
pub async fn parse_latex_log_cmd(
    log: String,
    entry: String,
    project_root: Option<String>,
) -> Vec<Diagnostic> {
    let root = project_root
        .map(PathBuf::from)
        .filter(|r| crate::project::is_registered_root(r));
    // A full texlive-wasm log can run to megabytes; scan it off the event loop.
    tokio::task::spawn_blocking(move || parse_latex_log(&log, &entry, root.as_deref()))
        .await
        .unwrap_or_default()
}

/// Phase 1 baseline LaTeX compile.
///
/// `system-tex` path: invokes the user's `latexmk` (preferred) or `pdflatex`
/// from PATH.
/// `tectonic` path: tries the bundled sidecar binary first
/// (`binaries/tectonic-<target-triple>`, declared in tauri.conf.json's
/// externalBin). Falls back to `tectonic` from PATH if the sidecar isn't
/// shipped — useful during development before running `npm run fetch:tectonic`.
///
/// Diagnostic parsing is intentionally minimal; a richer `.log` parser lands
/// later. Same for incremental builds.
#[tauri::command]
pub async fn compile_latex(
    app: tauri::AppHandle,
    project: Project,
    options: Option<BuildOptions>,
    compile_id: Option<String>,
) -> CmdResult<CompileResult> {
    contain(compile_latex_inner(app, project, options, compile_id)).await
}

async fn compile_latex_inner(
    app: tauri::AppHandle,
    project: Project,
    options: Option<BuildOptions>,
    compile_id: Option<String>,
) -> CmdResult<CompileResult> {
    let started = Instant::now();
    let (root, root_file) = checked_project_root_and_file(&project)?;
    let opts = options.unwrap_or_default();
    // Registered for the whole command; the guard deregisters on every exit
    // path so `compile_cancel` on a finished id stays a quiet no-op.
    let (cancel, _cancel_registration) = register_compile(compile_id)?;

    // Shell-escape lets the document run arbitrary programs during compile, so
    // it's gated on a per-machine trust grant stored OUTSIDE the project (a
    // cloned project.json can't pre-grant itself). Requested-but-untrusted is a
    // hard error rather than a silent drop.
    let shell_escape = opts.shell_escape && crate::trust::shell_escape_granted(&app, &root);
    if opts.shell_escape && !shell_escape {
        return Err("shell-escape requested but this project is not trusted on this machine; approve it in the build menu".into());
    }

    // Validate any chapter-draft `\includeonly` targets before they can reach
    // the engine command line (argument/code injection guard).
    let include_only = validated_include_only(&opts)?;

    // Read on every compile, so a grant given or taken back in the build menu
    // applies to the next one.
    let runs_latexmk = include_only.is_none()
        && !matches!(opts.engine, LatexEngine::Tectonic)
        && opts.recipe == BuildRecipe::LatexmkAuto;
    if runs_latexmk {
        refuse_planted_tools(&root)?;
    }
    let rc_trust = if runs_latexmk {
        crate::trust::latexmkrc_decision(&app, &root, &root_file)
    } else {
        None
    };
    let rc_granted = rc_trust == Some("granted");
    let rc_args = if runs_latexmk {
        let shell_guard = crate::latexmkrc::shell_guard(&app)?;
        crate::latexmkrc::rc_args(&root, &root_file, rc_granted, &shell_guard)
    } else {
        Vec::new()
    };
    let ignored_rc = if runs_latexmk && !rc_granted {
        crate::latexmkrc::project_rc_files(&root, &root_file)
    } else {
        Vec::new()
    };

    // Live log streaming to the LogsDrawer while the build runs. One event
    // name is enough: the frontend serializes compiles (compileState guard),
    // and the listener is scoped to the active attempt.
    let sink = Some(LogSink::tauri(app.clone(), "compile:log"));

    // Snapshot the output PDF's identity before the build so a no-op recompile
    // (latexmk "Nothing to do") can be detected: an unchanged PDF must not
    // trigger a viewer reload, which is otherwise most of a no-op's wall time.
    let pdf_path_pre = root.join(latex_output_rel(&root_file, opts.engine));
    let pdf_sig_before = pdf_signature(&pdf_path_pre);

    let (log, success) = if include_only.is_some() {
        // Chapter draft: always the direct engine (latexmk's fingerprinting and
        // the `\includeonly…\input` code-argument form don't compose), two
        // engine passes, and NO bib pass — the prior full build's `.bbl` is
        // reused (drafts want speed; the plan's fallback documents the
        // "citations may renumber" caveat that the UI badge carries).
        match opts.engine {
            LatexEngine::Tectonic => {
                return Err(
                    "chapter drafts need a latexmk/pdflatex engine (Tectonic has no \\includeonly fast path)"
                        .into(),
                );
            }
            engine => {
                run_engine_recipe(
                    &root_file,
                    &root,
                    engine,
                    opts.halt_on_error,
                    opts.synctex,
                    shell_escape,
                    None,
                    &cancel,
                    sink,
                    &include_only,
                )
                .await?
            }
        }
    } else {
        match opts.engine {
            // Tectonic runs its own bibliography passes, so the recipe is
            // ignored (the UI states this) — it always takes its own path.
            LatexEngine::Tectonic => {
                run_tectonic(
                    &app,
                    &root_file,
                    &root,
                    opts.synctex,
                    shell_escape,
                    strict_offline(&app, &opts),
                    &cancel,
                    sink,
                )
                .await?
            }
            engine => match opts.recipe {
                BuildRecipe::LatexmkAuto => {
                    run_system_tex(
                        &root_file,
                        &root,
                        engine,
                        opts.halt_on_error,
                        opts.synctex,
                        shell_escape,
                        rc_args,
                        &cancel,
                        sink,
                    )
                    .await?
                }
                BuildRecipe::EngineOnly => {
                    run_engine_recipe(
                        &root_file,
                        &root,
                        engine,
                        opts.halt_on_error,
                        opts.synctex,
                        shell_escape,
                        None,
                        &cancel,
                        sink,
                        &None,
                    )
                    .await?
                }
                BuildRecipe::EngineBibtex => {
                    run_engine_recipe(
                        &root_file,
                        &root,
                        engine,
                        opts.halt_on_error,
                        opts.synctex,
                        shell_escape,
                        Some(BibTool::Bibtex),
                        &cancel,
                        sink,
                        &None,
                    )
                    .await?
                }
                BuildRecipe::EngineBiber => {
                    run_engine_recipe(
                        &root_file,
                        &root,
                        engine,
                        opts.halt_on_error,
                        opts.synctex,
                        shell_escape,
                        Some(BibTool::Biber),
                        &cancel,
                        sink,
                        &None,
                    )
                    .await?
                }
            },
        }
    };

    let pdf_path = root.join(latex_output_rel(&root_file, opts.engine));
    let ok = success && pdf_path.exists();
    let mut diagnostics = parse_latex_log(&log, &root_file, Some(&root));
    if let Some(rc) = ignored_rc.first() {
        diagnostics.insert(0, ignored_rc_diagnostic(rc, rc_trust == Some("changed")));
    }
    // A successful build whose PDF is byte-for-byte the one already on disk
    // (latexmk decided nothing changed) needs no viewer reload — the frontend
    // skips bumping pdfVersion, which is most of a no-op recompile's cost.
    let pdf_unchanged =
        ok && pdf_signature(&pdf_path) == pdf_sig_before && pdf_sig_before.is_some();

    Ok(CompileResult {
        ok,
        output_path: if ok {
            Some(pdf_path.to_string_lossy().into())
        } else {
            None
        },
        diagnostics,
        log,
        duration_ms: started.elapsed().as_millis() as u64,
        pdf_unchanged,
    })
}

/// Compile a Typst project, with the built-in engine or by invoking
/// `typst compile <root_file>`. Either way the PDF lands beside the entry file.
///
/// Diagnostics are parsed out of stderr — Typst prints `error:` and
/// `warning:` lines with optional file:line:col context. The parser is
/// intentionally minimal for now; a real impl would walk the structured
/// `--diagnostic-format=json` output once it stabilizes.
#[tauri::command]
pub async fn compile_typst(
    app: tauri::AppHandle,
    project: Project,
    compile_id: Option<String>,
    engine: Option<TypstEngine>,
) -> CmdResult<CompileResult> {
    contain(compile_typst_inner(app, project, compile_id, engine)).await
}

async fn compile_typst_inner(
    app: tauri::AppHandle,
    project: Project,
    compile_id: Option<String>,
    engine: Option<TypstEngine>,
) -> CmdResult<CompileResult> {
    let started = Instant::now();
    let (root, root_file) = checked_project_root_and_file(&project)?;
    let (cancel, _cancel_registration) = register_compile(compile_id)?;

    #[cfg(desktop)]
    {
        let builtin = match engine.unwrap_or_default() {
            TypstEngine::Builtin => true,
            TypstEngine::Cli => false,
            TypstEngine::Auto => crate::detect::resolve_program("typst").is_err(),
        };
        if builtin {
            use tauri::Manager;
            let packages = app
                .path()
                .app_local_data_dir()
                .map_err(err)?
                .join("typst-packages");
            return crate::typst_engine::compile(crate::typst_engine::CompileJob {
                pdf: root.join(replace_ext(&root_file, "pdf")),
                root,
                main: root_file,
                packages,
                offline: strict_offline(&app, &BuildOptions::default()),
                cancel,
                sink: Some(LogSink::tauri(app.clone(), "compile:log")),
            })
            .await;
        }
    }
    #[cfg(not(desktop))]
    let _ = engine;

    // Resolve the absolute path on PATH and spawn THAT, not the bare name.
    // Bare `Command::new("typst")` + `current_dir(project)` lets Windows'
    // CreateProcess search the project dir first, so a planted `typst.exe`
    // in a malicious project would run (argument/binary planting). `which`
    // resolves against the app's CWD/PATH, never the project.
    let typst = crate::detect::resolve_program("typst").map_err(|_| {
        "typst is not on PATH; install it from https://typst.app/download or `cargo install typst-cli`"
            .to_string()
    })?;

    let mut log = String::new();
    log.push_str(&format!("$ typst compile {}\n", root_file));
    let args = vec!["compile".to_string(), root_file.clone()];
    let output = run_bounded(
        &typst,
        &args,
        &root,
        COMPILE_TIMEOUT,
        COMPILE_OUTPUT_CAP,
        cancel,
        Some(LogSink::tauri(app.clone(), "compile:log")),
    )
    .await
    .map_err(|e| format!("failed to spawn typst: {}", e))?;
    log.push_str(&merge_io(&output.stdout, &output.stderr));
    if output.cancelled {
        return Err(COMPILE_CANCELLED.into());
    }
    let success = if output.timed_out {
        // `error:`-prefixed so parse_typst_log lifts it into a diagnostic.
        log.push_str(&format!(
            "\nerror: typst timed out after {} minutes; build aborted\n",
            COMPILE_TIMEOUT.as_secs() / 60
        ));
        false
    } else {
        output.success()
    };

    let pdf_path = root.join(replace_ext(&root_file, "pdf"));
    let ok = success && pdf_path.exists();
    let diagnostics = parse_typst_log(&log, &root_file);

    Ok(CompileResult {
        ok,
        output_path: if ok {
            Some(pdf_path.to_string_lossy().into())
        } else {
            None
        },
        diagnostics,
        log,
        duration_ms: started.elapsed().as_millis() as u64,
        // `typst compile` always rewrites the PDF, so there is no no-op to skip.
        pdf_unchanged: false,
    })
}
