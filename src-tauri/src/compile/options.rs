//! What a build was asked to do, and the command-line arguments that follow
//! from it. Every argument comes from a fixed match over these types.

use std::path::Path;

use serde::Deserialize;

/// The concrete LaTeX engine to invoke. A strict enum (never a free-form
/// string) so the flags below are compile-time constants selected by match —
/// the argument-injection invariant. `tectonic` is XeLaTeX-based and takes its
/// own path; the other three run via latexmk (or a direct-binary fallback).
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LatexEngine {
    #[default]
    Pdflatex,
    Xelatex,
    Lualatex,
    Tectonic,
}

/// Curated multi-pass build recipe. A strict kebab-case enum (never a free-form
/// string) so each recipe maps to a fixed, compile-time-constant pass sequence —
/// the argument-injection invariant. `latexmk` defers to latexmk's own auto
/// build; the three `engine-*` recipes invoke the raw engine directly (which
/// helps MiKTeX installs that ship no working Perl/latexmk) with an optional
/// bibliography pass in between. Mirrors `project::VALID_BUILD_RECIPES`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BuildRecipe {
    #[default]
    #[serde(rename = "latexmk")]
    LatexmkAuto,
    EngineOnly,
    EngineBibtex,
    EngineBiber,
}

/// The bibliography tool a recipe runs between engine passes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum BibTool {
    Bibtex,
    Biber,
}

impl BibTool {
    pub(super) fn binary(self) -> &'static str {
        match self {
            BibTool::Bibtex => "bibtex",
            BibTool::Biber => "biber",
        }
    }
}

/// Structured, validated build options resolved by the frontend from the global
/// compile settings + the project's `build` override. Every arg the compiler
/// receives is derived from these fields by a fixed match, never passed through.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildOptions {
    #[serde(default)]
    pub engine: LatexEngine,
    #[serde(default)]
    pub recipe: BuildRecipe,
    #[serde(default)]
    pub shell_escape: bool,
    #[serde(default = "default_true")]
    pub synctex: bool,
    #[serde(default = "default_true")]
    pub halt_on_error: bool,
    /// Tectonic `--only-cached`. `None` = not stated by the caller; the
    /// persisted `compile.strictOffline` setting then decides (default off).
    #[serde(default)]
    pub strict_offline: Option<bool>,
    /// Chapter-draft build: only the named `\include` targets are typeset
    /// (`\includeonly{...}`), reusing the full build's `.aux` set for the rest.
    /// Names are project-relative include stems (`chapters/ch010`), validated
    /// against a strict grammar before they reach the engine command line.
    /// `None`/empty = a normal full build.
    #[serde(default, rename = "includeOnly")]
    pub include_only: Option<Vec<String>>,
}

fn default_true() -> bool {
    true
}

impl Default for BuildOptions {
    fn default() -> Self {
        Self {
            engine: LatexEngine::Pdflatex,
            recipe: BuildRecipe::LatexmkAuto,
            shell_escape: false,
            synctex: true,
            halt_on_error: true,
            strict_offline: None,
            include_only: None,
        }
    }
}

/// The non-empty, validated `\includeonly` targets, or None. Every name must be
/// a project-relative include stem made of the SAME safe characters as a
/// project-relative path AND free of any TeX-special byte — the names are
/// spliced into `\includeonly{...}` TeX code on the command line, so a stray
/// `\`, `{`, `}`, `$`, `%`, `#`, `~`, `^`, `&`, or a leading `-` would be code
/// injection or argument injection, not a filename. (Mirrors the leading-dash
/// rule in the security invariants; documented there.)
///
/// The path of the main file becomes TeX code in such a build as well, so it
/// must be free of the same bytes.
pub(super) fn validated_include_only(
    opts: &BuildOptions,
    root_file: &str,
) -> Result<Option<Vec<String>>, String> {
    let Some(raw) = &opts.include_only else {
        return Ok(None);
    };
    let names: Vec<&String> = raw.iter().filter(|n| !n.trim().is_empty()).collect();
    if names.is_empty() {
        return Ok(None);
    }
    let mut out = Vec::with_capacity(names.len());
    for name in names {
        let n = name.trim();
        if n.starts_with('-')
            || n.starts_with('/')
            || n.contains("..")
            || n.contains(['\\', ':'])
            || !safe_in_tex(n)
        {
            return Err(format!("unsafe \\includeonly target: {n}"));
        }
        out.push(n.to_string());
    }
    if !safe_in_tex(root_file) {
        return Err(format!(
            "Chapter drafts do not work with {root_file} as the main file, because its path \
             contains a character that has a meaning in TeX. Rename it, then try again."
        ));
    }
    Ok(Some(out))
}

/// Free of bytes that TeX does not take literally. A backslash counts only as
/// the Windows folder separator, which never reaches TeX.
fn safe_in_tex(path: &str) -> bool {
    !path
        .bytes()
        .any(|b| b"{}$%#~^&\"".contains(&b) || b.is_ascii_control())
}

/// The positional/input arguments an engine pass takes. Normally just the root
/// file. For a chapter draft, `-jobname=<stem>` plus a code argument that
/// declares `\includeonly{...}` before `\input`ing the root — so the source is
/// never edited and the jobname (hence `.aux`/`.pdf` names) stays the root's.
pub(super) fn engine_input_args(
    root_file: &str,
    include_only: &Option<Vec<String>>,
) -> Vec<String> {
    match include_only {
        Some(names) if !names.is_empty() => {
            let stem = Path::new(root_file)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| root_file.to_string());
            let list = names.join(",");
            // The engine runs in the project folder, which is not where a main
            // file in a subfolder is.
            let path = root_file.replace('\\', "/");
            vec![
                format!("-jobname={stem}"),
                format!("\\includeonly{{{list}}}\\input{{{path}}}"),
            ]
        }
        _ => vec![root_file.to_string()],
    }
}

pub(super) fn engine_latexmk_flag(engine: LatexEngine) -> &'static str {
    match engine {
        LatexEngine::Xelatex => "-xelatex",
        LatexEngine::Lualatex => "-lualatex",
        // pdflatex (tectonic never reaches the latexmk path).
        _ => "-pdf",
    }
}

pub(super) fn engine_binary(engine: LatexEngine) -> &'static str {
    match engine {
        LatexEngine::Xelatex => "xelatex",
        LatexEngine::Lualatex => "lualatex",
        _ => "pdflatex",
    }
}

/// Build the shared flag list for a latexmk / direct-binary invocation. Every
/// entry is a compile-time constant; the engine only selects which are present.
pub(super) fn system_tex_flags(
    synctex: bool,
    halt_on_error: bool,
    shell_escape: bool,
) -> Vec<&'static str> {
    let mut args = Vec::new();
    if synctex {
        args.push("-synctex=1");
    }
    args.push("-interaction=nonstopmode");
    if halt_on_error {
        args.push("-halt-on-error");
    }
    if shell_escape {
        args.push("-shell-escape");
    }
    args
}

/// Strict-offline compiles: the caller may state it per build, otherwise the
/// persisted `compile.strictOffline` setting decides. Unset anywhere = OFF, so
/// a cold Tectonic cache can still fetch the packages a document asks for.
pub(super) fn strict_offline(app: &tauri::AppHandle, opts: &BuildOptions) -> bool {
    opts.strict_offline.unwrap_or_else(|| {
        crate::settings::load(app)
            .ok()
            .and_then(|s| s.compile.strict_offline)
            .unwrap_or(false)
    })
}

/// Which Typst compiler to run. A strict enum for the same reason as
/// [`LatexEngine`]: the renderer picks a case, never a program.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TypstEngine {
    /// The installed `typst` tool, or the built-in engine when there is none.
    /// The installed one wins because the user chose its version.
    #[default]
    Auto,
    Builtin,
    Cli,
}

/// Arguments for one run of the installed `typst`. Without a root it takes the
/// folder of the main file and refuses everything above it, so a main file in a
/// subfolder could not import from the rest of the project. The built-in engine
/// and the language server use the project folder too.
pub(super) fn typst_args(root_file: &str) -> Vec<String> {
    ["compile", "--root", ".", root_file]
        .map(String::from)
        .to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_options_default_to_networked_and_untrusted() {
        let opts = BuildOptions::default();
        assert_eq!(opts.strict_offline, None);
        assert!(!opts.shell_escape);

        // A frontend payload that predates the flag stays on the default.
        let legacy: BuildOptions =
            serde_json::from_str(r#"{"engine":"tectonic","recipe":"latexmk"}"#).unwrap();
        assert_eq!(legacy.strict_offline, None);
        let explicit: BuildOptions =
            serde_json::from_str(r#"{"engine":"tectonic","strictOffline":true}"#).unwrap();
        assert_eq!(explicit.strict_offline, Some(true));
    }

    #[test]
    fn validated_include_only_accepts_safe_stems_and_rejects_injection() {
        let ok = BuildOptions {
            include_only: Some(vec!["chapters/ch010".into(), "chapters/ch011".into()]),
            ..Default::default()
        };
        assert_eq!(
            validated_include_only(&ok, "main.tex").unwrap(),
            Some(vec!["chapters/ch010".into(), "chapters/ch011".into()])
        );
        // Empty / whitespace-only collapses to None (a full build).
        let empty = BuildOptions {
            include_only: Some(vec!["".into(), "   ".into()]),
            ..Default::default()
        };
        assert_eq!(validated_include_only(&empty, "main.tex").unwrap(), None);
        // Every TeX-special byte, traversal, absolute, colon, and leading dash
        // is rejected — these would be code or argument injection.
        for bad in [
            "ch010}\\input{/etc/passwd",
            "a\\write18",
            "a$b",
            "a%b",
            "a#b",
            "a~b",
            "a^b",
            "a&b",
            "../secret",
            "/abs/path",
            "-shell-escape",
            "c:drive",
        ] {
            let o = BuildOptions {
                include_only: Some(vec![bad.into()]),
                ..Default::default()
            };
            assert!(
                validated_include_only(&o, "main.tex").is_err(),
                "should reject {bad:?}"
            );
        }
        // The main file is spliced into the same argument.
        assert!(validated_include_only(&ok, "src/thesis.tex").is_ok());
        assert!(validated_include_only(&ok, "a}\\input{b.tex").is_err());
        assert!(validated_include_only(&ok, "50%.tex").is_err());
        assert!(validated_include_only(&BuildOptions::default(), "50%.tex").is_ok());
    }

    #[test]
    fn engine_input_args_injects_includeonly_code_with_a_fixed_shape() {
        // Normal build: just the positional file.
        assert_eq!(
            engine_input_args("main.tex", &None),
            vec!["main.tex".to_string()]
        );
        // Chapter draft: jobname + includeonly-then-input code, jobname is the
        // root stem so the .aux/.pdf keep their names.
        let names = Some(vec![
            "chapters/ch010".to_string(),
            "chapters/ch011".to_string(),
        ]);
        let args = engine_input_args("main.tex", &names);
        assert_eq!(args[0], "-jobname=main");
        assert_eq!(
            args[1],
            "\\includeonly{chapters/ch010,chapters/ch011}\\input{main.tex}"
        );
        // A main file in a subfolder is found from the project folder.
        for root_file in ["src/thesis.tex", "src\\thesis.tex"] {
            let args = engine_input_args(root_file, &names);
            assert_eq!(args[0], "-jobname=thesis");
            assert!(args[1].ends_with("\\input{src/thesis.tex}"));
        }
    }

    #[test]
    fn typst_may_read_the_whole_project() {
        assert_eq!(
            typst_args("chapters/main.typ"),
            ["compile", "--root", ".", "chapters/main.typ"]
        );
    }

    #[test]
    fn build_recipe_enum_matches_valid_recipes_list() {
        // Two-sided drift guard: every string in project::VALID_BUILD_RECIPES must
        // deserialize into a BuildRecipe, and the set sizes must match — so the
        // strict enum and the write-time validation list can't drift apart.
        use crate::project::VALID_BUILD_RECIPES;
        assert_eq!(VALID_BUILD_RECIPES.len(), 4);
        for raw in VALID_BUILD_RECIPES {
            let json = format!("\"{raw}\"");
            serde_json::from_str::<BuildRecipe>(&json)
                .unwrap_or_else(|_| panic!("recipe `{raw}` should deserialize into BuildRecipe"));
        }
        // Spot-check the exact mapping so a rename on either side is caught.
        assert_eq!(
            serde_json::from_str::<BuildRecipe>("\"latexmk\"").unwrap(),
            BuildRecipe::LatexmkAuto
        );
        assert_eq!(
            serde_json::from_str::<BuildRecipe>("\"engine-only\"").unwrap(),
            BuildRecipe::EngineOnly
        );
        assert_eq!(
            serde_json::from_str::<BuildRecipe>("\"engine-bibtex\"").unwrap(),
            BuildRecipe::EngineBibtex
        );
        assert_eq!(
            serde_json::from_str::<BuildRecipe>("\"engine-biber\"").unwrap(),
            BuildRecipe::EngineBiber
        );
    }
}
