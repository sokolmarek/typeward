//! LaTeX builds without latexmk: the pass lists of the recipes, and the passes
//! a document needs when latexmk does not run on this computer.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::time::SystemTime;

use super::artifacts::read_log_file;
use super::cancel::COMPILE_CANCELLED;
use super::latex::{LatexBuild, latex_timeout_line, pass_succeeded};
use super::latex_output::NO_ENGINE;
use super::options::{BibTool, BuildRecipe, engine_binary, engine_input_args};
use super::process::merge_io;

/// One program run. `program` is a bare name that is looked up on PATH, and the
/// absolute path is what runs, so a program planted in the project cannot be
/// reached.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CompilePass {
    program: String,
    args: Vec<String>,
    /// Without the engine there is no document. A missing or failing helper
    /// only leaves its part out.
    is_engine: bool,
}

/// Every argument is a constant from a fixed match, or the main file and its
/// stem, which `validate_project_relative_path` keeps from starting with a dash.
fn engine_pass(build: &LatexBuild) -> CompilePass {
    let mut args = build.flags();
    // The main file, or for a chapter draft code of a fixed shape with names
    // that passed `validated_include_only`.
    args.extend(engine_input_args(&build.root_file, &build.include_only));
    CompilePass {
        program: engine_binary(build.engine).to_string(),
        args,
        is_engine: true,
    }
}

/// What the engine calls the files of this build.
fn job_name(root_file: &str) -> String {
    Path::new(root_file)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| root_file.to_string())
}

fn recipe_passes(recipe: BuildRecipe, build: &LatexBuild) -> Vec<CompilePass> {
    let engine = || engine_pass(build);
    let bib = |tool: BibTool| CompilePass {
        program: tool.binary().to_string(),
        args: vec![job_name(&build.root_file)],
        is_engine: false,
    };
    match recipe {
        // latexmk is handled by run_system_tex, never this path.
        BuildRecipe::LatexmkAuto => vec![],
        BuildRecipe::EngineOnly => vec![engine(), engine()],
        BuildRecipe::EngineBibtex => vec![engine(), bib(BibTool::Bibtex), engine(), engine()],
        BuildRecipe::EngineBiber => vec![engine(), bib(BibTool::Biber), engine(), engine()],
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PassEnd {
    Passed,
    /// With errors, but later passes still have something to work with.
    Failed,
    /// Nothing that runs after this can help.
    Stopped,
}

/// The ARM builds for Windows and Linux come without Tectonic, so they cannot
/// advise to pick it.
fn no_engine_line(program: &str, tectonic: bool) -> String {
    let choice = if tectonic {
        " or pick the Tectonic engine in the build menu"
    } else {
        ""
    };
    format!("\n{NO_ENGINE} ({program} not found). Install MiKTeX/TeX Live{choice}.\n")
}

/// Run one pass and add what it printed to `log`. An error is a build that the
/// user stopped, or an engine that could not be started.
async fn run_pass(
    build: &LatexBuild,
    pass: &CompilePass,
    log: &mut String,
) -> Result<PassEnd, String> {
    let program = &pass.program;
    let Ok(resolved) = crate::detect::resolve_program(program) else {
        if pass.is_engine {
            log.push_str(&no_engine_line(
                program,
                crate::detect::tectonic_is_bundled(),
            ));
            return Ok(PassEnd::Stopped);
        }
        let lost = match program.as_str() {
            "makeindex" => "the index is not up to date",
            _ => "citations left unresolved",
        };
        log.push_str(&format!("\n[{program} exit: not found on PATH; {lost}]\n"));
        return Ok(PassEnd::Failed);
    };
    log.push_str(&format!("\n$ {program} {}\n", pass.args.join(" ")));
    let output = match build.run(&resolved, &pass.args).await {
        Ok(output) => output,
        Err(e) if pass.is_engine => {
            log.push_str(&format!("[{program} spawn failed: {e}]\n"));
            return Err(format!("compile failed:\n{log}"));
        }
        Err(e) => {
            log.push_str(&format!("\n[{program} exit: spawn failed: {e}]\n"));
            return Ok(PassEnd::Failed);
        }
    };
    let printed = merge_io(&output.stdout, &output.stderr);
    log.push_str(&printed);
    if output.cancelled {
        return Err(COMPILE_CANCELLED.into());
    }
    if output.timed_out {
        log.push_str(&latex_timeout_line(program));
        return Ok(PassEnd::Stopped);
    }
    if !pass.is_engine {
        if output.success() {
            return Ok(PassEnd::Passed);
        }
        log.push_str(&format!("\n[{program} exit: {}]\n", output.exit_display()));
        return Ok(PassEnd::Failed);
    }
    Ok(if pass_succeeded(&output, &printed) {
        PassEnd::Passed
    } else if printed.contains("no output PDF file produced") {
        // bibtex would read half an .aux, and every pass would report the same
        // errors again. Errors that TeX gets past still leave a PDF.
        PassEnd::Stopped
    } else {
        PassEnd::Failed
    })
}

/// Run a recipe's fixed list of passes, without latexmk. The build succeeded
/// when its last engine pass did.
pub(super) async fn run_engine_recipe(
    build: &LatexBuild,
    recipe: BuildRecipe,
) -> Result<(String, bool), String> {
    let mut log = String::new();
    let mut ok = false;
    for pass in recipe_passes(recipe, build) {
        match run_pass(build, &pass, &mut log).await? {
            PassEnd::Stopped => return Ok((log, false)),
            end if pass.is_engine => ok = end == PassEnd::Passed,
            _ => {}
        }
    }
    Ok((log, ok))
}

/// As many engine passes as latexmk makes before it gives up.
const MAX_ENGINE_PASSES: usize = 5;

/// Files that one engine pass writes and the next one reads.
const CARRIED_OVER: &[&str] = &[
    "aux", "bbl", "ind", "toc", "lof", "lot", "loa", "lol", "out", "nav",
];

/// A program that turns what the engine collected into a file for its next pass.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Helper {
    Bibtex,
    Biber,
    Makeindex,
}

impl Helper {
    fn pass(self, job: &str) -> CompilePass {
        let (program, input) = match self {
            Helper::Bibtex => (BibTool::Bibtex.binary(), job.to_string()),
            Helper::Biber => (BibTool::Biber.binary(), job.to_string()),
            Helper::Makeindex => ("makeindex", format!("{job}.idx")),
        };
        CompilePass {
            program: program.to_string(),
            args: vec![input],
            is_engine: false,
        }
    }
}

/// What an engine pass left behind.
#[derive(Debug, Default, PartialEq, Eq)]
struct Leftovers {
    /// A hash of each of [`CARRIED_OVER`] that has something to say.
    files: Vec<Option<u64>>,
    /// The helpers this document needs, each with a hash of what it reads.
    helpers: Vec<(Helper, u64)>,
    /// Those whose result is missing or older than what it was made from.
    outdated: Vec<Helper>,
    /// Whether the document says that it needs another pass.
    asks: bool,
}

/// Read what is there. With `since`, a file that only an earlier build wrote
/// does not name a helper: it may be about a bibliography that is gone.
fn leftovers(root: &Path, job: &str, since: Option<SystemTime>) -> Leftovers {
    let read = |ext: &str, since| read_log_file(root, &format!("{job}.{ext}"), since);
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    let mut found = Leftovers {
        files: carried_over(root, job),
        ..Default::default()
    };

    let log = read("log", since).map(text).unwrap_or_default();
    found.asks = asks_for_another_pass(&log);
    // After an interrupted build, the bibliography can lack an entry although
    // no file of it is older than it should be.
    let unresolved = log.contains("There were undefined");

    let bibliography = if let Some(control) = read("bcf", since).map(text) {
        let sources = biber_sources(&control);
        Some((Helper::Biber, hash_of(&control), sources))
    } else {
        read("aux", since).map(text).and_then(|aux| {
            let (request, sources) = bibtex_request(&aux)?;
            Some((Helper::Bibtex, hash_of(&request), sources))
        })
    };
    if let Some((helper, input, sources)) = bibliography {
        found.helpers.push((helper, input));
        if unresolved || !made_after(root, &format!("{job}.bbl"), sources.as_deref()) {
            found.outdated.push(helper);
        }
    }
    if let Some(index) = read("idx", since).filter(|index| !index.is_empty()) {
        found.helpers.push((Helper::Makeindex, hash_of(&index)));
        if !made_after(root, &format!("{job}.ind"), Some(&[])) {
            found.outdated.push(Helper::Makeindex);
        }
    }
    found
}

fn carried_over(root: &Path, job: &str) -> Vec<Option<u64>> {
    let hash = |ext: &&str| {
        let bytes = read_log_file(root, &format!("{job}.{ext}"), None)?;
        // Every document gets these two lines. When there is nothing else, a
        // second pass has nothing to pick up.
        let says_something = String::from_utf8_lossy(&bytes).lines().any(|line| {
            let line = line.trim();
            !line.is_empty() && line != "\\relax" && !line.starts_with("\\gdef \\@abspage@last{")
        });
        says_something.then(|| hash_of(&bytes))
    };
    CARRIED_OVER.iter().map(hash).collect()
}

fn hash_of(value: &(impl Hash + ?Sized)) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

/// The words LaTeX and its packages use. biblatex asks for "rerun LaTeX
/// afterwards" while its bibliography is missing, which a pass alone never ends.
fn asks_for_another_pass(log: &str) -> bool {
    log.lines().any(|line| {
        line.contains("Rerun to get")
            || line.contains("Rerun LaTeX")
            || line.contains("lease rerun LaTeX")
    })
}

/// The lines of an .aux that BibTeX acts on, and the files it reads. None
/// without a bibliography. The files are None when citations are also in the
/// .aux of a chapter, which is not worth following for so quick a program.
fn bibtex_request(aux: &str) -> Option<(String, Option<Vec<String>>)> {
    let mut request = String::new();
    let mut sources = None;
    let mut chapters = false;
    for line in aux.lines() {
        if let Some(names) = line.strip_prefix("\\bibdata{") {
            let names = names.trim_end().trim_end_matches('}');
            let files = names.split(',').map(|name| match name.trim() {
                name if name.ends_with(".bib") => name.to_string(),
                name => format!("{name}.bib"),
            });
            sources.get_or_insert_with(Vec::new).extend(files);
        } else if line.starts_with("\\@input{") {
            chapters = true;
            continue;
        } else if !line.starts_with("\\citation{") && !line.starts_with("\\bibstyle{") {
            continue;
        }
        request.push_str(line);
        request.push('\n');
    }
    sources.map(|files| (request, (!chapters).then_some(files)))
}

/// The files that Biber's control file names.
fn biber_sources(control: &str) -> Option<Vec<String>> {
    let named = control.split("<bcf:datasource ").skip(1).map(|rest| {
        let (_, rest) = rest.split_once('>')?;
        let (name, _) = rest.split_once('<')?;
        Some(name.trim().to_string())
    });
    named.collect()
}

/// Whether `made` is there and newer than all of `sources`. A source that is not
/// in the project counts as newer: the document chose that path, and asking
/// about it could reach another computer.
fn made_after(root: &Path, made: &str, sources: Option<&[String]>) -> bool {
    const MAX_SOURCES: usize = 64;
    let written = |rel: &str| {
        let path = crate::project::resolve_existing_project_path(root, rel).ok()?;
        std::fs::metadata(path).ok()?.modified().ok()
    };
    let (Some(made), Some(sources)) = (written(made), sources) else {
        return false;
    };
    sources.len() <= MAX_SOURCES
        && sources
            .iter()
            .all(|source| written(source).is_some_and(|edited| edited < made))
}

/// What latexmk does, for a computer where it does not run: the engine, the
/// programs that make the bibliography and the index, and the engine again
/// until the document stops changing. Returns whether the last pass succeeded.
pub(super) async fn run_until_settled(
    build: &LatexBuild,
    log: &mut String,
) -> Result<bool, String> {
    // The files are small, but they are the document's to choose.
    let look = async |since| {
        let (root, job) = (build.root.clone(), job_name(&build.root_file));
        tokio::task::spawn_blocking(move || leftovers(&root, &job, since))
            .await
            .map_err(super::err)
    };
    let before = look(None).await?;
    let mut carried = before.files;
    let mut handled: HashMap<Helper, u64> = before.helpers.into_iter().collect();
    let mut ok = false;
    for pass in 1..=MAX_ENGINE_PASSES {
        let started = SystemTime::now();
        ok = match run_pass(build, &engine_pass(build), log).await? {
            PassEnd::Passed => true,
            // It stopped at the first error, so what it left is not complete.
            PassEnd::Failed if build.halt_on_error => return Ok(false),
            PassEnd::Failed => false,
            PassEnd::Stopped => return Ok(false),
        };
        if pass == MAX_ENGINE_PASSES {
            break;
        }
        let mut left = look(Some(started)).await?;
        let mut helped = false;
        for (helper, input) in &left.helpers {
            let outdated = pass == 1 && left.outdated.contains(helper);
            if handled.insert(*helper, *input) == Some(*input) && !outdated {
                continue;
            }
            let run = helper.pass(&job_name(&build.root_file));
            if run_pass(build, &run, log).await? == PassEnd::Stopped {
                return Ok(false);
            }
            helped = true;
        }
        if helped {
            left.files = look(None).await?.files;
        }
        if left.files == carried && !left.asks {
            break;
        }
        carried = left.files;
    }
    Ok(ok)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::options::LatexEngine;
    use crate::compile::test_dir;
    use std::path::PathBuf;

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
    fn the_advice_names_tectonic_only_where_it_is_there() {
        assert_eq!(
            no_engine_line("pdflatex", true),
            "\nNo LaTeX engine on PATH (pdflatex not found). Install MiKTeX/TeX Live or pick the Tectonic engine in the build menu.\n"
        );
        assert_eq!(
            no_engine_line("xelatex", false),
            "\nNo LaTeX engine on PATH (xelatex not found). Install MiKTeX/TeX Live.\n"
        );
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

    #[test]
    fn a_new_bibliography_or_index_needs_a_program_between_the_passes() {
        let aux = "\\relax \n\\citation{b}\n\\bibstyle{plain}\n\\bibdata{refs,more.bib}\n\\newlabel{x}{{1}{1}}\n";
        let (request, sources) = bibtex_request(aux).unwrap();
        assert_eq!(
            request,
            "\\citation{b}\n\\bibstyle{plain}\n\\bibdata{refs,more.bib}\n"
        );
        assert_eq!(sources.unwrap(), ["refs.bib", "more.bib"]);
        // A label is nothing to BibTeX.
        assert_eq!(
            bibtex_request(&aux.replace("{1}{1}", "{2}{4}")).unwrap().0,
            request
        );
        assert!(bibtex_request("\\relax \n\\citation{b}\n").is_none());
        // Citations of a chapter are in another file.
        let chapters = format!("{aux}\\@input{{one.aux}}\n");
        assert!(bibtex_request(&chapters).unwrap().1.is_none());

        let control =
            "<x/><bcf:datasource type=\"file\" datatype=\"bibtex\">refs.bib</bcf:datasource>";
        assert_eq!(biber_sources(control).unwrap(), ["refs.bib"]);
    }

    #[test]
    fn a_bibliography_is_outdated_when_a_source_is_newer_or_out_of_reach() {
        let root = test_dir("outdated");
        let written = |name: &str, seconds: u64| {
            let file = std::fs::File::create(root.join(name)).unwrap();
            let time = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(seconds);
            file.set_modified(time).unwrap();
        };
        written("refs.bib", 100);
        written("main.bbl", 200);
        written("late.bib", 300);
        let made = |sources: &[&str]| {
            let sources: Vec<String> = sources.iter().map(|s| s.to_string()).collect();
            made_after(&root, "main.bbl", Some(&sources))
        };
        assert!(made(&["refs.bib"]));
        assert!(!made(&["refs.bib", "late.bib"]));
        for elsewhere in [
            "../refs.bib",
            "//host/share/refs.bib",
            "C:/refs.bib",
            "gone.bib",
        ] {
            assert!(!made(&[elsewhere]), "{elsewhere}");
        }
        assert!(!made_after(&root, "main.bbl", None));
        assert!(!made_after(&root, "none.bbl", Some(&[])));
    }

    #[test]
    fn a_missing_bibliography_program_does_not_cause_endless_passes() {
        assert!(asks_for_another_pass(
            "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right."
        ));
        assert!(asks_for_another_pass(
            "(biblatex)                Please rerun LaTeX."
        ));
        assert!(!asks_for_another_pass(
            "Package biblatex Warning: Please (re)run Biber on the file:\n\
             (biblatex)                main\n\
             (biblatex)                and rerun LaTeX afterwards."
        ));
    }

    /// The programs a build started, in order.
    fn programs(log: &str) -> Vec<&str> {
        log.lines()
            .filter_map(|line| line.strip_prefix("$ ")?.split(' ').next())
            .collect()
    }

    fn missing(tools: &[&str]) -> bool {
        let missing = tools
            .iter()
            .find(|t| crate::detect::resolve_program(t).is_err());
        if let Some(tool) = missing {
            eprintln!("{tool} is not installed; skipping");
        }
        missing.is_some()
    }

    async fn settle(root: &Path) -> String {
        let build = LatexBuild {
            root: root.to_path_buf(),
            ..build("main.tex")
        };
        let mut log = String::new();
        let ok = run_until_settled(&build, &mut log).await.unwrap();
        assert!(ok, "{log}");
        log
    }

    const REFS: &str = "@book{knuth, author={Donald Knuth}, title={The TeXbook}, year={1984}, publisher={Addison-Wesley}}\n\
                        @book{lamport, author={Leslie Lamport}, title={LaTeX}, year={1994}, publisher={Addison-Wesley}}\n";

    #[tokio::test]
    async fn without_latexmk_a_document_gets_the_passes_it_needs_and_no_more() {
        if missing(&["pdflatex", "bibtex", "makeindex"]) {
            return;
        }
        let root = test_dir("settle");
        let write = |cite: &str| {
            let tex = format!(
                r"\documentclass{{article}}\usepackage{{makeidx}}\makeindex
\begin{{document}}\tableofcontents\section{{One}}\label{{one}}See \ref{{two}} and \cite{{{cite}}}.\index{{word}}
\newpage\section{{Two}}\label{{two}}\bibliographystyle{{plain}}\bibliography{{refs}}\printindex\end{{document}}"
            );
            std::fs::write(root.join("main.tex"), tex).unwrap();
        };
        let read = |ext: &str| std::fs::read_to_string(root.join(format!("main.{ext}"))).unwrap();
        write("knuth");
        std::fs::write(root.join("refs.bib"), REFS).unwrap();

        let log = settle(&root).await;
        let first = programs(&log);
        assert_eq!(first[..3], ["pdflatex", "bibtex", "makeindex"], "{log}");
        assert!(
            first[3..].iter().all(|p| *p == "pdflatex") && first.len() <= 6,
            "{first:?}"
        );
        assert!(!read("log").contains("undefined"), "{}", read("log"));
        assert!(read("toc").contains("Two") && read("bbl").contains("Knuth"));
        assert!(read("ind").contains("word"));

        // Nothing changed, then the text without its references, then the
        // bibliography, then what is cited.
        assert_eq!(programs(&settle(&root).await), ["pdflatex"]);
        let tex = std::fs::read_to_string(root.join("main.tex")).unwrap();
        std::fs::write(root.join("main.tex"), tex.replace("See ", "Look at ")).unwrap();
        assert_eq!(programs(&settle(&root).await), ["pdflatex"]);
        std::fs::write(root.join("refs.bib"), REFS.replace("TeXbook", "Book")).unwrap();
        let after_bib = settle(&root).await;
        assert_eq!(
            programs(&after_bib)[..3],
            ["pdflatex", "bibtex", "pdflatex"]
        );
        assert!(read("bbl").contains("The Book"));
        write("lamport");
        settle(&root).await;
        assert!(read("bbl").contains("Lamport") && !read("log").contains("undefined"));
    }

    #[tokio::test]
    async fn without_latexmk_biber_runs_for_a_biblatex_document() {
        if missing(&["pdflatex", "biber", "kpsewhich"]) {
            return;
        }
        let root = test_dir("settle-biber");
        std::fs::write(
            root.join("main.tex"),
            r"\documentclass{article}\usepackage[backend=biber]{biblatex}\addbibresource{refs.bib}
\begin{document}\cite{knuth}\printbibliography\end{document}",
        )
        .unwrap();
        std::fs::write(root.join("refs.bib"), REFS).unwrap();
        let log = settle(&root).await;
        assert_eq!(programs(&log)[..2], ["pdflatex", "biber"], "{log}");
        let tex_log = std::fs::read_to_string(root.join("main.log")).unwrap();
        assert!(
            !tex_log.contains("undefined") && !tex_log.contains("(re)run"),
            "{tex_log}"
        );
        assert_eq!(programs(&settle(&root).await), ["pdflatex"]);
    }

    #[tokio::test]
    async fn a_document_with_nothing_to_carry_over_takes_one_pass() {
        if missing(&["pdflatex"]) {
            return;
        }
        let root = test_dir("settle-plain");
        let tex = r"\documentclass{article}\begin{document}Hello\end{document}";
        std::fs::write(root.join("main.tex"), tex).unwrap();
        assert_eq!(programs(&settle(&root).await), ["pdflatex"]);
    }
}
