//! What a finished LaTeX build has to say for itself. TeX overwrites its log on
//! every pass, so the log on disk holds the problems that are left, without the
//! ones an earlier pass had and a later one solved. Everything else that can go
//! wrong is only in the captured output or in the bibliography program's log.

use std::collections::HashMap;
use std::path::Path;
use std::time::SystemTime;

use super::Diagnostic;
use super::artifacts::{latex_output_rel, read_log_file, replace_ext};
use super::latex_log::{Findings, Sources, read_log};
use super::options::LatexEngine;

/// Ends the line the runners add when they stop an engine that ran too long.
pub(super) const ABORTED: &str = "; build aborted.";
/// Starts the line the runners add when the chosen engine is not installed.
pub(super) const NO_ENGINE: &str = "No LaTeX engine on PATH";

/// Files that LaTeX writes in one pass and reads in the next. An error in one
/// comes from an earlier state of the document.
const CARRIED_OVER: &[&str] = &["aux", "toc", "lof", "lot", "out", "nav", "snm"];

/// The end of a LaTeX build, as its problems are read from it.
pub(super) struct FinishedBuild<'a> {
    pub root: &'a Path,
    pub root_file: &'a str,
    pub engine: LatexEngine,
    /// Everything the programs printed, with the lines the runners added.
    pub output: &'a str,
    pub success: bool,
    pub started: SystemTime,
}

pub(super) fn latex_diagnostics(build: &FinishedBuild) -> Vec<Diagnostic> {
    let entry = build.root_file;
    let tectonic = matches!(build.engine, LatexEngine::Tectonic);
    let folder = entry.rsplit_once('/').map_or("", |(folder, _)| folder);
    let sources = Sources::new(entry, Some(build.root), if tectonic { folder } else { "" });
    let mut found = Findings::default();

    let printed = last_pass(build.output);
    // A successful build in which no engine ran had nothing to do, so the log
    // of the build before it still describes the document.
    let since = (tectonic || printed.is_some() || !build.success).then_some(build.started);
    let pdf = latex_output_rel(entry, build.engine);
    let log = read_log_file(build.root, &replace_ext(&pdf, "log"), since);
    match &log {
        Some(log) => read_log(log, &sources, &mut found),
        None => read_log(
            printed.unwrap_or(build.output).as_bytes(),
            &sources,
            &mut found,
        ),
    }

    let blames_leftovers = found.errors().any(|e| {
        e.context.as_ref().is_some_and(|c| c.contains("\\abx@aux@"))
            || CARRIED_OVER
                .iter()
                .any(|ext| e.file.ends_with(&format!(".{ext}")))
    });
    let refused = build.output.contains(LATEXMK_REFUSAL) && found.errors().next().is_none();
    if tectonic {
        read_tectonic(build, &sources, log.is_some(), &mut found);
    }
    read_runner_lines(build, &mut found);
    if let Some(log) = &log {
        read_bibliography_log(build, &replace_ext(&pdf, "blg"), log, &sources, &mut found);
    }

    let mut list = found.into_list(entry);
    if blames_leftovers || refused {
        list.insert(0, stale_files(entry));
    }
    list
}

/// latexmk does not repeat a build that failed until something changes.
const LATEXMK_REFUSAL: &str = "gave an error in previous invocation of latexmk";

fn stale_files(entry: &str) -> Diagnostic {
    Diagnostic::for_entry(
        "warning",
        "Stale auxiliary files are blocking this build (often after changing the bibliography \
         setup). Use Clean auxiliary files in the build menu, then compile again.",
        entry,
    )
}

/// The output of the last engine pass, from the banner every TeX engine starts
/// with. None when no engine ran.
fn last_pass(output: &str) -> Option<&str> {
    let mut last = None;
    let mut at = 0;
    for line in output.split_inclusive('\n') {
        if line.starts_with("This is ")
            && line.contains("TeX, Version")
            && !line.starts_with("This is BibTeX")
        {
            last = Some(at);
        }
        at += line.len();
    }
    last.map(|at| &output[at..])
}

/// Lines from the runners and from latexmk that no log file has.
fn read_runner_lines(build: &FinishedBuild, found: &mut Findings) {
    let entry = build.root_file;
    let mut missing_bib = false;
    for line in build.output.lines() {
        if missing_bib {
            // latexmk lists the files, set in, and then skips the bibliography.
            missing_bib = line.starts_with("  ");
            if missing_bib {
                let message = format!("Bibliography file not found: {}", line.trim());
                found.add(Diagnostic::for_entry("error", message, entry));
                continue;
            }
        }
        if line == "Bib file(s) not found in search path:" {
            missing_bib = true;
        } else if line.ends_with(ABORTED) || line.starts_with(NO_ENGINE) {
            found.add(Diagnostic::for_entry("error", line, entry));
        } else if line.contains(" exit: not found on PATH; ") {
            let message = line.trim_matches(['[', ']']);
            found.add(Diagnostic::for_entry("warning", message, entry));
        } else if !build.success
            && let Some((_, reason)) = line.split_once("dvipdfmx:fatal: ")
        {
            // The program that writes the PDF for XeTeX has no log of its own.
            let message = format!("xdvipdfmx: {reason}");
            found.add(Diagnostic::for_entry("error", message, entry));
        }
    }
}

/// Tectonic's own messages. TeX's errors are in the log as well, with more
/// detail, so they count only when there is no log.
fn read_tectonic(build: &FinishedBuild, sources: &Sources, logged: bool, found: &mut Findings) {
    let entry = build.root_file;
    let mut general: Option<String> = None;
    for line in build.output.lines() {
        if let Some(cause) = line.strip_prefix("caused by: failed to download ") {
            // The log only says that the file was not found.
            let severity = if build.success { "warning" } else { "error" };
            let message = format!("Tectonic failed to download {cause}");
            found.add(Diagnostic::for_entry(severity, message, entry));
            continue;
        }
        let (severity, message) = match line.split_once(": ") {
            Some((s @ ("error" | "warning"), message)) => (s, message),
            Some(("caused by", cause)) => {
                if let Some(general) = general.as_mut().filter(|g| !g.contains('\n')) {
                    general.push_str("\ncaused by: ");
                    general.push_str(cause);
                }
                continue;
            }
            _ => continue,
        };
        match source_location(message) {
            Some((file, line, message)) if !logged && found.errors().next().is_none() => {
                let file = sources.project_file(file);
                let known = file.is_some();
                found.add(Diagnostic {
                    severity: severity.into(),
                    message: message.trim_start_matches("! ").into(),
                    file: file.unwrap_or_else(|| entry.into()),
                    line: if known { line } else { 1 },
                    source: "compile".into(),
                    scope: if known { "project" } else { "root-fallback" }.into(),
                    context: None,
                    columns: Default::default(),
                });
            }
            Some(_) => {}
            None if severity == "error" && general.is_none() && !AFTERMATH.contains(&message) => {
                general = Some(message.into());
            }
            None => {}
        }
    }
    if let Some(general) = general.filter(|_| found.errors().next().is_none()) {
        found.add(Diagnostic::for_entry(
            "error",
            general.replace('\n', ", "),
            entry,
        ));
    }
}

/// What Tectonic prints after the message that matters.
const AFTERMATH: &[&str] = &[
    "something bad happened inside XeTeX; its output follows:",
    "something bad happened inside XeTeX, but no output was logged",
    "the XeTeX engine had an unrecoverable error",
];

/// `chapters/one.tex:3: message` as its three parts.
fn source_location(text: &str) -> Option<(&str, u32, &str)> {
    let (place, message) = text.split_once(": ")?;
    let (file, line) = place.rsplit_once(':')?;
    Some((file, line.parse().ok()?, message))
}

/// The errors BibTeX or Biber found in the bibliography. TeX only reports the
/// citations that are missing as a result, and a build that has nothing to do
/// does not print them again.
fn read_bibliography_log(
    build: &FinishedBuild,
    blg: &str,
    log: &[u8],
    sources: &Sources,
    found: &mut Findings,
) {
    // A document that no longer reads a .bbl has nothing to do with the
    // bibliography log an earlier version of it left.
    let bbl = replace_ext(blg, "bbl");
    let bbl = bbl.rsplit('/').next().unwrap_or(&bbl);
    if !String::from_utf8_lossy(log).contains(bbl) {
        return;
    }
    let Some(blg_text) = read_log_file(build.root, blg, None) else {
        return;
    };
    let written = std::fs::metadata(build.root.join(blg)).and_then(|m| m.modified());
    let blg_text = String::from_utf8_lossy(&blg_text);
    // Each file with whether it was edited since. The message may then be about
    // text that is gone.
    let mut files: HashMap<&str, Option<(String, bool)>> = HashMap::new();
    let mut before = "";
    let mut biber_source = "";
    for line in blg_text.lines() {
        let place = if let Some((message, place)) = line.split_once("---line ") {
            // BibTeX: `Repeated entry---line 12 of file refs.bib`. A long
            // message stands on the line above.
            let message = if message.is_empty() { before } else { message };
            place
                .split_once(" of file ")
                .and_then(|(n, file)| Some((message, file, n.parse().ok()?)))
        } else if let Some((_, message)) = line.split_once("> ERROR - ") {
            // Biber reads a copy with a random name, so the file it means is
            // the one it last said it had found.
            let syntax = message
                .split_once(", line ")
                .and_then(|(_, rest)| rest.split_once(", "))
                .and_then(|(n, text)| Some((text, biber_source, n.parse().ok()?)));
            Some(syntax.unwrap_or((message, "", 1)))
        } else {
            if let Some((_, name)) = line.split_once("Found BibTeX data source '") {
                biber_source = name.trim_end_matches('\'');
            }
            None
        };
        before = line;
        let Some((message, file, number)) = place else {
            continue;
        };
        let known = files.entry(file).or_insert_with(|| {
            let bib = Some(file).filter(|f| f.ends_with(".bib"))?;
            let bib = sources.project_file(bib)?;
            let changed = std::fs::metadata(build.root.join(&bib)).and_then(|m| m.modified());
            let edited =
                matches!((&changed, &written), (Ok(changed), Ok(written)) if changed > written);
            Some((bib, edited))
        });
        let Some((bib, edited)) = known else {
            found.add(Diagnostic::for_entry("error", message, build.root_file));
            continue;
        };
        if *edited {
            continue;
        }
        found.add(Diagnostic {
            severity: "error".into(),
            message: message.into(),
            file: bib.clone(),
            line: number,
            source: "compile".into(),
            scope: "project".into(),
            context: None,
            columns: Default::default(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::latex::latex_timeout_line;
    use crate::compile::test_dir;
    use std::path::PathBuf;
    use std::time::Duration;

    // Written by the programs themselves for small test documents. Only the
    // name of the user folder was changed, to one of the same length.
    const TWO_PASSES_OUT: &str = include_str!("fixtures/miktex-two-passes.out");
    const TWO_PASSES_LOG: &str = include_str!("fixtures/miktex-two-passes.log");
    const UNDEFINED_OUT: &str = include_str!("fixtures/tectonic-undefined.out");
    const UNDEFINED_LOG: &str = include_str!("fixtures/tectonic-undefined.log");
    const NO_NETWORK_OUT: &str = include_str!("fixtures/tectonic-no-network.out");
    const NO_NETWORK_LOG: &str = include_str!("fixtures/tectonic-no-network.log");
    const BIBTEX_BLG: &str = include_str!("fixtures/bibtex.blg");
    const BIBER_BLG: &str = include_str!("fixtures/biber.blg");

    const NOTHING_TO_DO: &str = "Rc files read (in order):\n  NONE\n\
                                 Latexmk: This is Latexmk, John Collins, 9 March 2026. Version 4.88.\n\
                                 Latexmk: Nothing to do for 'main.tex'.\n\
                                 Latexmk: All targets (main.pdf) are up-to-date\n";

    fn project(files: &[(&str, &str)]) -> PathBuf {
        let dir = test_dir("output");
        for (name, text) in files {
            let path = dir.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    fn finished<'a>(root: &'a Path, output: &'a str) -> FinishedBuild<'a> {
        FinishedBuild {
            root,
            root_file: "main.tex",
            engine: LatexEngine::Pdflatex,
            output,
            success: true,
            started: SystemTime::now() - Duration::from_secs(60),
        }
    }

    fn summary(diags: &[Diagnostic]) -> Vec<String> {
        diags
            .iter()
            .map(|d| format!("{} {}:{} {}", d.severity, d.file, d.line, d.message))
            .collect()
    }

    // The first pass also missed a section and a citation that were found later.
    const LEFT_AFTER_TWO_PASSES: [&str; 3] = [
        "warning chapters/one.tex:5 LaTeX Warning: Reference `gone' on page 2 undefined on input line 5.",
        "warning chapters/one.tex:5 LaTeX Warning: Citation `nobody' on page 2 undefined on input line 5.",
        "warning main.tex:1 LaTeX Warning: There were undefined references.",
    ];

    #[test]
    fn a_finished_build_reports_what_the_last_pass_left() {
        let root = project(&[
            ("main.tex", ""),
            ("chapters/one.tex", ""),
            ("chapters/two.tex", ""),
            ("main.log", TWO_PASSES_LOG),
        ]);
        assert!(TWO_PASSES_OUT.contains("Citation `knuth' on page 2 undefined"));
        let diags = latex_diagnostics(&finished(&root, TWO_PASSES_OUT));
        assert_eq!(summary(&diags), LEFT_AFTER_TWO_PASSES);
        // The last one is about the whole document, so it leads to no line.
        let scopes: Vec<_> = diags.iter().map(|d| d.scope.as_str()).collect();
        assert_eq!(scopes, ["project", "project", "root-fallback"]);
    }

    #[test]
    fn a_build_with_nothing_to_do_keeps_the_problems_of_the_one_before() {
        let root = project(&[
            ("main.tex", ""),
            ("chapters/one.tex", ""),
            ("main.log", TWO_PASSES_LOG),
        ]);
        let mut build = finished(&root, NOTHING_TO_DO);
        build.started = SystemTime::now() + Duration::from_secs(3600);
        assert_eq!(summary(&latex_diagnostics(&build)), LEFT_AFTER_TWO_PASSES);

        // A failed one says nothing about the document it did not read.
        build.success = false;
        assert!(latex_diagnostics(&build).is_empty());
    }

    #[test]
    fn without_a_log_only_the_last_pass_of_the_output_counts() {
        let root = project(&[("main.tex", ""), ("chapters/one.tex", "")]);
        let diags = latex_diagnostics(&finished(&root, TWO_PASSES_OUT));
        assert_eq!(summary(&diags), LEFT_AFTER_TWO_PASSES);
    }

    #[test]
    fn tectonic_errors_come_from_its_log_with_their_place() {
        let root = project(&[("main.tex", ""), ("main.log", UNDEFINED_LOG)]);
        let build = FinishedBuild {
            engine: LatexEngine::Tectonic,
            success: false,
            ..finished(&root, UNDEFINED_OUT)
        };
        let diags = latex_diagnostics(&build);
        assert_eq!(
            summary(&diags),
            ["error main.tex:3 Undefined control sequence."]
        );
        assert_eq!(diags[0].scope, "project");
        assert_eq!(diags[0].context.as_deref(), Some("Hello \\badcmd"));
    }

    #[test]
    fn a_failed_download_says_why_a_package_is_missing() {
        let root = project(&[("main.tex", ""), ("main.log", NO_NETWORK_LOG)]);
        let build = FinishedBuild {
            engine: LatexEngine::Tectonic,
            success: false,
            ..finished(&root, NO_NETWORK_OUT)
        };
        assert_eq!(
            summary(&latex_diagnostics(&build)),
            [
                "error main.tex:3 LaTeX Error: File `tikz-cd.sty' not found.",
                "error main.tex:1 Tectonic failed to download \"tikz-cd.sty\"; please check your network connection.",
            ]
        );
    }

    #[test]
    fn a_tectonic_failure_before_tex_starts_is_listed() {
        let root = project(&[("main.tex", "")]);
        let output = "note: Running TeX ...\n\
                      error: primary input not available (?!)\n\
                      error: something bad happened inside XeTeX, but no output was logged\n\
                      error: the XeTeX engine had an unrecoverable error\n\
                      caused by: failed to open input file \"main.tex\"\n";
        let build = FinishedBuild {
            engine: LatexEngine::Tectonic,
            success: false,
            ..finished(&root, output)
        };
        assert_eq!(
            summary(&latex_diagnostics(&build)),
            [
                "error main.tex:1 primary input not available (?!), caused by: failed to open input file \"main.tex\""
            ]
        );
    }

    #[test]
    fn tectonic_names_files_from_the_folder_of_the_main_file() {
        let log = "**\n(thesis.tex (hyperref.sty\n\
                   Package hyperref Warning: Draft mode on input line 9.\n) (box\n\
                   LaTeX Warning: Reference `gone' on page 1 undefined on input line 1.\n))\n";
        let root = project(&[
            ("ch/thesis.tex", ""),
            ("ch/box.tex", ""),
            ("box.tex", ""),
            ("ch/thesis.log", log),
        ]);
        let build = FinishedBuild {
            root_file: "ch/thesis.tex",
            engine: LatexEngine::Tectonic,
            ..finished(&root, "")
        };
        let diags = latex_diagnostics(&build);
        assert_eq!(
            (&*diags[0].file, &*diags[0].scope),
            ("hyperref.sty", "external")
        );
        assert_eq!((&*diags[1].file, diags[1].line), ("ch/box.tex", 1));
    }

    #[test]
    fn a_log_from_before_the_build_is_not_used() {
        let root = project(&[("main.tex", ""), ("main.log", "! Old error.\nl.1 x\n")]);
        let build = FinishedBuild {
            success: false,
            started: SystemTime::now() + Duration::from_secs(3600),
            ..finished(&root, "")
        };
        assert!(latex_diagnostics(&build).is_empty());
    }

    #[test]
    fn a_very_long_log_is_read_from_both_ends() {
        let mut log = "! First error.\nl.1 x\n".to_string();
        log.push_str(&"filler line\n".repeat(600_000));
        log.push_str("! Last error.\nl.2 y\n");
        let root = project(&[("main.tex", ""), ("main.log", &log)]);
        let read = read_log_file(&root, "main.log", None).unwrap();
        assert!(read.len() < 5 * 1024 * 1024);
        let diags = latex_diagnostics(&finished(&root, ""));
        assert_eq!(
            summary(&diags),
            [
                "error main.tex:1 First error.",
                "error main.tex:2 Last error."
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_log_that_is_a_link_is_not_read() {
        let outside = project(&[("secret", "! Secret text.\nl.1 x\n")]);
        let root = project(&[("main.tex", "")]);
        std::os::unix::fs::symlink(outside.join("secret"), root.join("main.log")).unwrap();
        assert!(read_log_file(&root, "main.log", None).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn a_log_in_a_folder_that_leads_out_of_the_project_is_not_read() {
        let outside = project(&[("main.log", "! Secret text.\nl.1 x\n")]);
        let root = project(&[("main.tex", "")]);
        // A junction needs no special rights, unlike a symbolic link.
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(root.join("sub"))
            .arg(&outside)
            .output()
            .unwrap();
        assert!(made.status.success());
        assert!(root.join("sub/main.log").is_file());
        assert!(read_log_file(&root, "sub/main.log", None).is_none());
    }

    #[test]
    fn leftover_files_that_break_the_build_are_named() {
        let hint = |output: &str, log: &str| {
            let root = project(&[("main.tex", ""), ("main.aux", ""), ("main.log", log)]);
            let build = FinishedBuild {
                success: false,
                ..finished(&root, output)
            };
            latex_diagnostics(&build)
                .iter()
                .any(|d| d.severity == "warning" && d.message.contains("Clean auxiliary files"))
        };
        let refusal = "Latexmk: Nothing to do for 'main.tex'.\n\
                       \x20 pdflatex: gave an error in previous invocation of latexmk.\n";
        // Macros of a bibliography package that the document no longer loads.
        assert!(hint(
            "",
            "! Undefined control sequence.\nl.7 \\abx@aux@refcontext\n"
        ));
        assert!(hint(
            "",
            "(main.tex (main.aux\n! Missing } inserted.\nl.3 x\n"
        ));
        assert!(hint(refusal, ""));
        // The direct run after the refusal found an ordinary mistake.
        assert!(!hint(refusal, "! Undefined control sequence.\nl.7 \\foo\n"));
        assert!(!hint("", "all good\n"));
    }

    #[test]
    fn problems_that_only_the_runner_knows_are_listed() {
        let root = project(&[("main.tex", "")]);
        let output = format!(
            "{}\n[bibtex exit: not found on PATH; citations left unresolved]\n{NO_ENGINE} (x)\n\
             Bib file(s) not found in search path:\n  nofile.bib\nLatexmk: done\n",
            latex_timeout_line("latexmk")
        );
        let diags = latex_diagnostics(&FinishedBuild {
            success: false,
            ..finished(&root, &output)
        });
        assert_eq!(
            summary(&diags),
            [
                "error main.tex:1 latexmk timed out after 10 minutes; build aborted.",
                "warning main.tex:1 bibtex exit: not found on PATH; citations left unresolved",
                "error main.tex:1 No LaTeX engine on PATH (x)",
                "error main.tex:1 Bibliography file not found: nofile.bib",
            ]
        );
    }

    #[test]
    fn a_pdf_that_could_not_be_written_is_listed_once() {
        let root = project(&[("main.tex", "")]);
        // From latexmk, then from XeTeX itself in the run after it.
        let output = "xdvipdfmx:fatal: Unable to open \"main.pdf\".\n\n\
                      No output PDF file written.\n\
                      Error 1 (driver return code) generating output;\n\
                      file main.pdf may not be valid.\n\
                      \ndvipdfmx:fatal: Unable to open \"main.pdf\".\n";
        let mut build = FinishedBuild {
            engine: LatexEngine::Xelatex,
            success: false,
            ..finished(&root, output)
        };
        assert_eq!(
            summary(&latex_diagnostics(&build)),
            ["error main.tex:1 xdvipdfmx: Unable to open \"main.pdf\"."]
        );
        // The second run got through.
        build.success = true;
        assert!(latex_diagnostics(&build).is_empty());
    }

    #[test]
    fn errors_in_the_bibliography_lead_to_the_bib_file() {
        let bib = ("refs.bib", "@article{a,\n}");
        let blg = |text| {
            let root = project(&[
                ("main.tex", ""),
                bib,
                ("main.log", "(main.tex (main.bbl))"),
                ("main.blg", text),
            ]);
            summary(&latex_diagnostics(&finished(&root, "")))
        };
        assert_eq!(
            blg(BIBTEX_BLG),
            [
                "error main.tex:1 I couldn't open database file nofile.bib",
                "error refs.bib:4 I was expecting a `,' or a `}'",
            ]
        );
        assert_eq!(
            blg(BIBER_BLG),
            [
                "error refs.bib:4 syntax error: found \"year\", expected end of entry (\"}\" or \")\") (skipping to next \"@\")"
            ]
        );

        // A document without a bibliography is not judged by an old one.
        let root = project(&[
            ("main.tex", ""),
            bib,
            ("main.log", "(main.tex)"),
            ("main.blg", BIBTEX_BLG),
        ]);
        assert!(latex_diagnostics(&finished(&root, "")).is_empty());
    }
}
