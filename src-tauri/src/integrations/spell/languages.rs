//! Language tags, their names, and what a document says about its languages.
//!
//! A tag is a two or three letter language code with an optional region, such as
//! `cs` or `pt-BR`. The same form names a project's languages and the
//! dictionaries.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use typst_syntax::{SyntaxKind, SyntaxNode};

use super::prose::parse_typst;
use crate::project::{self, ProjectFormat};

/// Tag, English name, and the names babel and polyglossia use.
const LANGUAGES: &[(&str, &str, &[&str])] = &[
    ("en", "English", &["english"]),
    (
        "en-US",
        "American English",
        &["american", "usenglish", "USenglish"],
    ),
    (
        "en-GB",
        "British English",
        &["british", "ukenglish", "UKenglish"],
    ),
    ("en-CA", "Canadian English", &["canadian"]),
    ("en-AU", "Australian English", &["australian", "newzealand"]),
    ("af", "Afrikaans", &["afrikaans"]),
    ("ar", "Arabic", &["arabic"]),
    ("be", "Belarusian", &["belarusian"]),
    ("bg", "Bulgarian", &["bulgarian"]),
    ("br", "Breton", &["breton"]),
    ("bs", "Bosnian", &["bosnian"]),
    ("ca", "Catalan", &["catalan"]),
    ("cs", "Czech", &["czech"]),
    ("cy", "Welsh", &["welsh"]),
    ("da", "Danish", &["danish"]),
    ("de", "German", &["german", "ngerman", "germanb"]),
    ("de-AT", "Austrian German", &["austrian", "naustrian"]),
    ("de-CH", "Swiss German", &["swissgerman", "nswissgerman"]),
    ("el", "Greek", &["greek", "polutonikogreek"]),
    ("eo", "Esperanto", &["esperanto"]),
    ("es", "Spanish", &["spanish"]),
    ("et", "Estonian", &["estonian"]),
    ("eu", "Basque", &["basque"]),
    ("fa", "Persian", &["persian", "farsi"]),
    ("fi", "Finnish", &["finnish"]),
    (
        "fr",
        "French",
        &["french", "francais", "frenchb", "acadian", "canadien"],
    ),
    ("ga", "Irish", &["irish"]),
    ("gd", "Scottish Gaelic", &["scottish"]),
    ("gl", "Galician", &["galician"]),
    ("he", "Hebrew", &["hebrew"]),
    ("hi", "Hindi", &["hindi"]),
    ("hr", "Croatian", &["croatian"]),
    ("hsb", "Upper Sorbian", &["uppersorbian"]),
    ("hu", "Hungarian", &["hungarian", "magyar"]),
    ("hy", "Armenian", &["armenian"]),
    ("id", "Indonesian", &["indonesian", "indonesia", "bahasa"]),
    ("is", "Icelandic", &["icelandic"]),
    ("it", "Italian", &["italian"]),
    ("ja", "Japanese", &["japanese"]),
    ("ka", "Georgian", &["georgian"]),
    ("ko", "Korean", &["korean"]),
    ("la", "Latin", &["latin"]),
    ("lt", "Lithuanian", &["lithuanian"]),
    ("lv", "Latvian", &["latvian"]),
    ("mk", "Macedonian", &["macedonian"]),
    ("nb", "Norwegian Bokmål", &["norsk", "norwegian"]),
    ("nl", "Dutch", &["dutch"]),
    ("nn", "Norwegian Nynorsk", &["nynorsk"]),
    ("oc", "Occitan", &["occitan"]),
    ("pl", "Polish", &["polish"]),
    ("pt", "Portuguese", &[]),
    ("pt-BR", "Brazilian Portuguese", &["brazilian", "brazil"]),
    ("pt-PT", "European Portuguese", &["portuguese", "portuges"]),
    ("ro", "Romanian", &["romanian"]),
    ("ru", "Russian", &["russian"]),
    ("sk", "Slovak", &["slovak"]),
    ("sl", "Slovenian", &["slovene", "slovenian"]),
    ("sq", "Albanian", &["albanian"]),
    ("sr", "Serbian", &["serbianc"]),
    ("sr-Latn", "Serbian (Latin script)", &["serbian"]),
    ("sv", "Swedish", &["swedish"]),
    ("th", "Thai", &["thai"]),
    ("tr", "Turkish", &["turkish"]),
    ("uk", "Ukrainian", &["ukrainian"]),
    ("vi", "Vietnamese", &["vietnamese"]),
    (
        "zh",
        "Chinese",
        &["chinese", "chinese-simplified", "chinese-hans"],
    ),
    (
        "zh-TW",
        "Traditional Chinese",
        &["chinese-traditional", "chinese-hant"],
    ),
];

/// The language of a tag without its region.
pub fn base(tag: &str) -> &str {
    tag.split('-').next().unwrap_or(tag)
}

/// `cs`, `pt-BR`, `sr-Latn`. The tag becomes the name of a folder, so nothing
/// else gets through.
pub fn is_valid_tag(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let language = parts.next().unwrap_or_default();
    let valid_part = |part: &str| {
        let bytes = part.as_bytes();
        match bytes.len() {
            2 => bytes.iter().all(u8::is_ascii_uppercase),
            4 => bytes[0].is_ascii_uppercase() && bytes[1..].iter().all(u8::is_ascii_lowercase),
            _ => false,
        }
    };
    matches!(language.len(), 2 | 3)
        && language.bytes().all(|b| b.is_ascii_lowercase())
        && parts.clone().count() <= 2
        && parts.all(valid_part)
}

/// Read a tag out of the ways languages are written elsewhere: `cs_CZ`,
/// `de_DE_frami`, `PT-br`. `None` when it does not begin with one.
pub fn parse_tag(raw: &str) -> Option<String> {
    let mut parts = raw.split(['-', '_', '.', ' ']);
    let language = parts.next()?.to_ascii_lowercase();
    // Old and collective codes for Bokmål.
    let language = if language == "no" {
        "nb".into()
    } else {
        language
    };
    // A script counts too: `sr-Latn` and `sr` are two dictionaries.
    let region = parts.next().and_then(|r| {
        let script = ["Latn", "Cyrl"].iter().find(|s| r.eq_ignore_ascii_case(s));
        match script {
            Some(script) => Some(script.to_string()),
            None if r.len() == 2 && r.bytes().all(|b| b.is_ascii_alphabetic()) => {
                Some(r.to_ascii_uppercase())
            }
            None => None,
        }
    });
    let tag = match region {
        Some(region) => format!("{language}-{region}"),
        None => language,
    };
    is_valid_tag(&tag).then_some(tag)
}

pub fn is_known(tag: &str) -> bool {
    LANGUAGES.iter().any(|(t, ..)| base(t) == base(tag))
}

/// The English name of a language, or its tag when it is not in the table.
pub fn name(tag: &str) -> &str {
    let find = |wanted: &str| LANGUAGES.iter().find(|(t, ..)| *t == wanted);
    find(tag)
        .or_else(|| find(base(tag)))
        .map_or(tag, |(_, name, _)| name)
}

pub fn from_babel(name: &str) -> Option<&'static str> {
    LANGUAGES
        .iter()
        .find(|(_, _, names)| names.contains(&name))
        .map(|(tag, ..)| *tag)
}

/// Whether a dictionary for `dictionary` can judge text in `language`. A tag
/// without a region stands for all of them, and so does the German of Germany,
/// which is what most German dictionaries call themselves.
pub fn serves(dictionary: &str, language: &str) -> bool {
    let region = |tag: &str| {
        tag.split('-')
            .nth(1)
            .filter(|_| tag != "de-DE")
            .map(str::to_string)
    };
    base(dictionary) == base(language)
        && match (region(dictionary), region(language)) {
            (Some(a), Some(b)) => a == b,
            // Another alphabet: the dictionary `sr` has no word of `sr-Latn`.
            (None, Some(b)) => b != "Latn",
            _ => true,
        }
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a fixed pattern")
}

// Options stop at another opening bracket. Otherwise every unclosed one is
// followed to the end of the file, once for each command behind it.
static COMMENT: LazyLock<Regex> = LazyLock::new(|| regex(r"(?m)(^|[^\\])%.*$"));
static CLASS: LazyLock<Regex> =
    LazyLock::new(|| regex(r"\\(?:documentclass|LoadClass)\s*\[([^\[\]]*)\]"));
static BABEL: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"\\(?:usepackage|RequirePackage)\s*\[([^\[\]]*)\]\s*\{[^}]*\bbabel\b[^}]*\}")
});
static BABEL_PROVIDE: LazyLock<Regex> =
    LazyLock::new(|| regex(r"\\babelprovide\s*(?:\[([^\[\]]*)\])?\s*\{([^}]*)\}"));
static POLYGLOSSIA: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"\\set(default|main|other)languages?\s*(?:\[([^\[\]]*)\])?\s*\{([^}]*)\}")
});
static LATEX_FILES: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"\\(input|include|subfile|usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\[\]]*\])?\s*\{([^}]*)\}",
    )
});

/// Collects tags in the order of their weight, each once.
#[derive(Default)]
struct Found {
    main: Option<String>,
    others: Vec<String>,
}

impl Found {
    fn add(&mut self, tag: impl Into<String>, main: bool) {
        let tag = tag.into();
        if main {
            self.main = Some(tag);
        } else {
            self.others.push(tag);
        }
    }

    fn into_tags(self) -> Vec<String> {
        let mut tags: Vec<String> = Vec::new();
        for tag in self.main.into_iter().chain(self.others) {
            if !tags.contains(&tag) {
                tags.push(tag);
            }
        }
        tags
    }
}

fn latex_languages(source: &str) -> Vec<String> {
    let source = COMMENT.replace_all(source, "$1");
    let mut found = Found::default();
    let mut babel = Vec::new();
    let options = |list: &str| -> Vec<String> {
        list.split(',')
            .map(|o| o.split('.').next().unwrap_or(o).trim().to_string())
            .collect()
    };
    for list in CLASS
        .captures_iter(&source)
        .chain(BABEL.captures_iter(&source))
    {
        for option in options(&list[1]) {
            if let Some(main) = option.strip_prefix("main") {
                let name = main.trim_start().trim_start_matches('=').trim();
                if let Some(tag) = from_babel(name) {
                    found.add(tag, true);
                }
            } else if let Some(tag) = from_babel(&option) {
                babel.push(tag);
            }
        }
    }
    for provide in BABEL_PROVIDE.captures_iter(&source) {
        let main = provide
            .get(1)
            .is_some_and(|o| options(o.as_str()).iter().any(|o| o == "main"));
        if let Some(tag) = from_babel(provide[2].trim()) {
            found.add(tag, main);
        }
    }
    for set in POLYGLOSSIA.captures_iter(&source) {
        let options = options(set.get(2).map_or("", |m| m.as_str()));
        let mut variants = vec![
            ("british", "en-GB"),
            ("american", "en-US"),
            ("us", "en-US"),
            ("uk", "en-GB"),
            ("brazilian", "pt-BR"),
        ];
        variants.retain(|(variant, _)| {
            options
                .iter()
                .any(|o| o.trim_start_matches("variant").trim_matches([' ', '=']) == *variant)
        });
        for name in set[3].split(',') {
            let tag = from_babel(name.trim()).map(|tag| {
                let variant = variants.iter().find(|(_, v)| base(v) == base(tag));
                variant.map_or(tag, |(_, variant)| variant)
            });
            if let Some(tag) = tag {
                found.add(tag, &set[1] != "other");
            }
        }
    }
    // Babel's main language is the last one it is given.
    if found.main.is_none() {
        found.main = babel.pop().map(String::from);
    }
    babel.reverse();
    found.others.extend(babel.into_iter().map(String::from));
    found.into_tags()
}

/// The language named by the arguments of a Typst call: `lang: "pt", region: "br"`.
pub fn typst_language(args: &SyntaxNode) -> Option<String> {
    let argument = |wanted: &[&str]| {
        args.children()
            .filter(|n| n.kind() == SyntaxKind::Named)
            .find(|n| {
                n.children()
                    .next()
                    .is_some_and(|name| wanted.contains(&name.leaf_text().as_str()))
            })
            .and_then(|n| n.children().find(|v| v.kind() == SyntaxKind::Str))
            .map(|value| value.leaf_text().trim_matches('"').to_string())
    };
    let language = argument(&["lang", "language"])?;
    let tag = match argument(&["region"]) {
        Some(region) => format!("{language}-{region}"),
        None => language,
    };
    parse_tag(&tag)
}

pub(super) fn typst_languages(source: &str) -> Vec<String> {
    fn walk(node: &SyntaxNode, found: &mut Found) {
        if is_about_code(node) {
            return;
        }
        if node.kind() == SyntaxKind::Args
            && let Some(tag) = typst_language(node)
            && is_known(&tag)
        {
            // The first setting is the document's, later ones are passages.
            let main = found.main.is_none();
            found.add(tag, main);
        }
        for child in node.children() {
            walk(child, found);
        }
    }
    let mut found = Found::default();
    if let Some(root) = parse_typst(source) {
        walk(&root, &mut found);
    }
    found.into_tags()
}

/// Whether a call or a rule is one of `raw`, whose `lang` is that of a program:
/// `#raw(code, lang: "cs")`, `#show raw.where(lang: "pl")`.
fn is_about_code(node: &SyntaxNode) -> bool {
    if !matches!(node.kind(), SyntaxKind::FuncCall | SyntaxKind::SetRule) {
        return false;
    }
    let mut target = node
        .children()
        .find(|n| matches!(n.kind(), SyntaxKind::Ident | SyntaxKind::FieldAccess));
    while let Some(first) = target.and_then(|n| n.children().next()) {
        target = Some(first);
    }
    target.is_some_and(|name| name.leaf_text() == "raw")
}

fn typst_files(source: &str) -> Vec<String> {
    fn walk(node: &SyntaxNode, files: &mut Vec<String>) {
        if matches!(
            node.kind(),
            SyntaxKind::ModuleImport | SyntaxKind::ModuleInclude
        ) {
            files.extend(
                node.children()
                    .find(|n| n.kind() == SyntaxKind::Str)
                    .map(|n| n.leaf_text().trim_matches('"').to_string())
                    .filter(|path| !path.starts_with('@')),
            );
        }
        for child in node.children() {
            walk(child, files);
        }
    }
    let mut files = Vec::new();
    if let Some(root) = parse_typst(source) {
        walk(&root, &mut files);
    }
    files
}

/// Files of the project the preamble of a LaTeX document is spread over.
fn latex_files(source: &str) -> Vec<String> {
    let source = COMMENT.replace_all(source, "$1");
    let mut files = Vec::new();
    for call in LATEX_FILES.captures_iter(&source) {
        let extension = match &call[1] {
            "usepackage" | "RequirePackage" => ".sty",
            "documentclass" | "LoadClass" => ".cls",
            _ => ".tex",
        };
        for name in call[2].split(',').map(str::trim) {
            let has_extension = Path::new(name).extension().is_some();
            files.push(if has_extension && extension == ".tex" {
                name.to_string()
            } else {
                format!("{name}{extension}")
            });
        }
    }
    files
}

const MAX_FILES: usize = 40;
const MAX_FILE_BYTES: usize = 512 * 1024;

/// The languages a project's main file declares, the document's own one first.
/// Many templates do it in a file the main one loads, so when the main file is
/// silent, those are asked too. Empty when nothing says anything.
pub fn detect(root: &Path, format: ProjectFormat, main_file: &str, text: &str) -> Vec<String> {
    let languages = |source: &str| match format {
        ProjectFormat::Latex => latex_languages(source),
        ProjectFormat::Typst => typst_languages(source),
    };
    // What follows is the document itself, which can be long.
    let head = match format {
        ProjectFormat::Latex => text
            .find("\\begin{document}")
            .map_or(text, |end| &text[..end]),
        ProjectFormat::Typst => text,
    };
    let found = languages(head);
    if !found.is_empty() {
        return found;
    }
    let files = match format {
        ProjectFormat::Latex => latex_files(head),
        ProjectFormat::Typst => typst_files(head),
    };
    let folder = Path::new(main_file).parent().unwrap_or(Path::new(""));
    files
        .iter()
        .take(MAX_FILES)
        .filter_map(|file| {
            let relative = match file.strip_prefix('/') {
                Some(from_root) => from_root.to_string(),
                None => folder.join(file).to_string_lossy().replace('\\', "/"),
            };
            let path = project::resolve_existing_project_path(root, &relative).ok()?;
            read_start(&path)
        })
        .map(|source| languages(&source))
        .find(|found| !found.is_empty())
        .unwrap_or_default()
}

pub fn read_start(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(MAX_FILE_BYTES as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_that_never_close_do_not_slow_the_search_down() {
        let source = r"\input[\input{a}\setmainlanguage[\babelprovide[".repeat(20_000);
        let started = std::time::Instant::now();
        latex_languages(&source);
        assert!(LATEX_FILES.captures_iter(&source).count() >= 20_000);
        let took = started.elapsed();
        assert!(took.as_secs() < 10, "took {took:?}");
    }

    #[test]
    fn many_languages_with_many_options_stay_cheap() {
        let source = format!(
            r"\setmainlanguages[{}]{{{}}}",
            "a,".repeat(20_000),
            "english,".repeat(5_000)
        );
        let started = std::time::Instant::now();
        assert_eq!(latex_languages(&source), ["en"]);
        let took = started.elapsed();
        assert!(took.as_secs() < 10, "took {took:?}");
    }

    #[test]
    fn a_command_among_the_options_does_not_hide_the_language() {
        assert_eq!(
            latex_languages(r"\documentclass[ngerman,BCOR=\mybcor]{scrbook}"),
            ["de"]
        );
        assert_eq!(
            latex_languages(r"\usepackage[main=czech,\other]{babel}"),
            ["cs"]
        );
    }

    #[test]
    fn babel_options_name_the_languages_and_the_last_is_the_main_one() {
        assert_eq!(
            latex_languages(r"\usepackage[english,ngerman,czech]{babel}"),
            ["cs", "de", "en"]
        );
        assert_eq!(
            latex_languages(r"\usepackage[main=slovak, english, shorthands=off]{babel}"),
            ["sk", "en"]
        );
        assert_eq!(
            latex_languages("\\documentclass[12pt,a4paper,czech]{report}\n\\usepackage{babel}"),
            ["cs"]
        );
        assert_eq!(
            latex_languages(r"\usepackage[T1]{fontenc}\usepackage[british]{babel}"),
            ["en-GB"]
        );
        assert_eq!(
            latex_languages(r"\babelprovide[import]{english}\babelprovide[main, import]{polish}"),
            ["pl", "en"]
        );
    }

    #[test]
    fn polyglossia_is_read_too() {
        assert_eq!(
            latex_languages(
                "\\setdefaultlanguage{czech}\n\\setotherlanguages{english,german}\n\\setotherlanguage[variant=brazilian]{portuguese}"
            ),
            ["cs", "en", "de", "pt-BR"]
        );
        assert_eq!(
            latex_languages(r"\setmainlanguage[variant=british]{english}"),
            ["en-GB"]
        );
    }

    #[test]
    fn a_commented_line_declares_nothing() {
        assert_eq!(
            latex_languages(
                "%\\usepackage[czech]{babel}\n\\usepackage[polish]{babel} % \\usepackage[german]{babel}"
            ),
            ["pl"]
        );
        assert!(latex_languages(r"\documentclass[12pt]{article}").is_empty());
    }

    #[test]
    fn typst_settings_name_the_languages() {
        assert_eq!(
            typst_languages(
                "#set page(paper: \"a4\")\n#set text(font: \"X\", lang: \"cs\")\n#text(lang: \"de\")[Zitat]"
            ),
            ["cs", "de"]
        );
        assert_eq!(
            typst_languages("#set text(lang: \"pt\", region: \"BR\")"),
            ["pt-BR"]
        );
        assert_eq!(
            typst_languages("#show: thesis.with(title: [Práce], lang: \"sk\")"),
            ["sk"]
        );
        // Here `cs` is C#, and `pl` is Perl.
        assert!(
            typst_languages("#raw(read(\"a.cs\"), lang: \"cs\")\n#set raw(lang: \"pl\")")
                .is_empty()
        );
        assert_eq!(
            typst_languages("#show raw.where(lang: \"pl\"): it => it\n#set text(lang: \"hu\")"),
            ["hu"]
        );
        // A default in a template's signature is not a choice.
        assert!(typst_languages("#let thesis(lang: \"en\", body) = body").is_empty());
        assert!(typst_languages("Prostý text.").is_empty());
    }

    #[test]
    fn a_preamble_in_another_file_is_followed() {
        let root = crate::test_files::root().join(format!("typeward-lang-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("setup")).unwrap();
        std::fs::write(
            root.join("setup/preamble.tex"),
            "\\usepackage[czech]{babel}",
        )
        .unwrap();
        std::fs::write(root.join("thesis.typ"), "#set text(lang: \"hu\")").unwrap();
        std::fs::write(root.join("own.sty"), "\\RequirePackage[polish]{babel}").unwrap();
        let latex = |text: &str| detect(&root, ProjectFormat::Latex, "main.tex", text);

        assert_eq!(latex("\\input{setup/preamble}\n\\begin{document}"), ["cs"]);
        assert_eq!(latex("\\usepackage{amsmath, own}"), ["pl"]);
        assert!(latex("\\input{../../etc/passwd}").is_empty());
        assert!(latex("\\begin{document}\\input{setup/preamble}").is_empty());
        assert_eq!(
            detect(
                &root,
                ProjectFormat::Typst,
                "main.typ",
                "#import \"thesis.typ\": *"
            ),
            ["hu"]
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn tags_are_strict_because_they_become_folder_names() {
        for good in ["cs", "pt-BR", "hsb", "sr-Latn", "sr-Latn-RS"] {
            assert!(is_valid_tag(good), "{good}");
        }
        for bad in [
            "", "c", "CS", "cs_CZ", "..", "cs/..", "cs-", "cs-cz", "con.", "abcd", "cs-CZ-x",
            "nul:", "cs CZ",
        ] {
            assert!(!is_valid_tag(bad), "{bad}");
        }
        assert_eq!(parse_tag("cs_CZ").as_deref(), Some("cs-CZ"));
        assert_eq!(parse_tag("de_DE_frami").as_deref(), Some("de-DE"));
        assert_eq!(parse_tag("sr-Latn").as_deref(), Some("sr-Latn"));
        assert_eq!(parse_tag("sr_latn_RS").as_deref(), Some("sr-Latn"));
        assert_eq!(parse_tag("cs_test").as_deref(), Some("cs"));
        assert_eq!(parse_tag("no").as_deref(), Some("nb"));
        assert_eq!(parse_tag("fr").as_deref(), Some("fr"));
        assert_eq!(parse_tag("index"), None);
        assert_eq!(parse_tag("../x"), None);
    }

    #[test]
    fn a_dictionary_without_a_region_serves_every_region() {
        assert!(serves("de", "de-AT"));
        assert!(serves("cs-CZ", "cs"));
        assert!(serves("pt-PT", "pt"));
        assert!(serves("de-DE", "de-AT"));
        assert!(!serves("de-CH", "de-AT"));
        assert!(!serves("pt-PT", "pt-BR"));
        assert!(!serves("cs", "sk"));
        assert!(!serves("sr", "sr-Latn") && !serves("sr", "sr-Latn-RS"));
        assert!(serves("sr", "sr-Cyrl"));
        assert!(serves("sr-Latn", "sr") && serves("sr-Latn", "sr-Latn"));
    }
}
