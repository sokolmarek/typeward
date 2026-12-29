//! The languages a new document can be set up for, and the lines that do it.
//!
//! The words end up in a source file, so a language that is not in this table
//! never gets that far.

use super::languages;
use crate::project::ProjectFormat;

struct Latex {
    /// What pdfTeX needs, because its fonts have at most 256 characters.
    encoding: &'static str,
    /// Options for babel.
    babel: &'static str,
}

const fn latin(babel: &'static str) -> Option<Latex> {
    latex("T1", babel)
}

const fn cyrillic(babel: &'static str) -> Option<Latex> {
    latex("T2A", babel)
}

const fn latex(encoding: &'static str, babel: &'static str) -> Option<Latex> {
    Some(Latex { encoding, babel })
}

/// `None` where LaTeX takes more than a line of babel: another engine, a font
/// that is not part of every distribution, or both. English needs no lines.
/// `src/lib/document-language.ts` offers the same ones.
const LANGUAGES: &[(&str, Option<Latex>)] = &[
    ("en", latin("")),
    ("af", latin("afrikaans")),
    ("ar", None),
    ("be", cyrillic("belarusian")),
    ("bg", cyrillic("bulgarian")),
    ("bs", latin("bosnian")),
    ("ca", latin("catalan")),
    ("cs", latin("czech")),
    ("cy", latin("welsh")),
    ("da", latin("danish")),
    ("de", latin("ngerman")),
    ("el", latex("LGR", "greek")),
    ("es", latin("spanish")),
    ("et", latin("estonian")),
    ("eu", latin("basque")),
    ("fa", None),
    ("fi", latin("finnish")),
    ("fr", latin("french")),
    ("ga", latin("irish")),
    ("gl", latin("galician")),
    ("he", None),
    ("hi", None),
    ("hr", latin("croatian")),
    ("hu", latin("magyar")),
    ("id", latin("indonesian")),
    ("is", latin("icelandic")),
    ("it", latin("italian")),
    ("ja", None),
    ("ko", None),
    ("lt", latin("lithuanian")),
    // Babel's own file for it fails in an article that loads hyperref, and the
    // Macedonian one with XeTeX. This way babel reads its newer description.
    ("lv", latin("latvian,provide=*")),
    ("mk", cyrillic("macedonian,provide=*")),
    ("nb", latin("norsk")),
    ("nl", latin("dutch")),
    ("nn", latin("nynorsk")),
    ("pl", latin("polish")),
    ("pt-BR", latin("brazilian")),
    ("pt-PT", latin("portuguese")),
    ("ro", latin("romanian")),
    ("ru", cyrillic("russian")),
    ("sk", latin("slovak")),
    ("sl", latin("slovene")),
    ("sq", latin("albanian")),
    ("sr", cyrillic("serbianc")),
    ("sv", latin("swedish")),
    ("th", None),
    // Without this `=` is a command, and `\includegraphics[width=...]` fails.
    ("tr", latin("turkish,shorthands=:!")),
    ("uk", cyrillic("ukrainian")),
    ("vi", latex("T5", "vietnamese")),
    ("zh", None),
    ("zh-TW", None),
];

const ENGLISH: &str = "en";

/// The lines that set a document up for `language`, each with its line end.
/// Without a language the document is in English. In LaTeX that takes nothing
/// but the encoding of the fonts, which `with_fonts` asks for.
pub fn setup(
    format: ProjectFormat,
    language: Option<&str>,
    with_fonts: bool,
) -> Result<String, String> {
    let wanted = language.unwrap_or(ENGLISH);
    let (tag, latex) = LANGUAGES
        .iter()
        .find(|(tag, _)| *tag == wanted)
        .ok_or("a new document cannot be set up for this language")?;
    match format {
        ProjectFormat::Typst if *tag == ENGLISH => Ok(String::new()),
        ProjectFormat::Typst => Ok(match tag.split_once('-') {
            Some((lang, region)) => {
                format!("#set text(lang: \"{lang}\", region: \"{region}\")\n")
            }
            None => format!("#set text(lang: \"{tag}\")\n"),
        }),
        ProjectFormat::Latex => {
            let latex = latex.as_ref().ok_or_else(|| {
                let name = languages::name(tag);
                format!("a LaTeX project cannot be set up for {name}, but a Typst project can")
            })?;
            let mut lines = String::new();
            if *tag != ENGLISH || with_fonts {
                lines.push_str(&fonts(latex.encoding));
            }
            if *tag != ENGLISH {
                lines.push_str(&format!("\\usepackage[{}]{{babel}}\n", latex.babel));
            }
            Ok(lines)
        }
    }
}

/// An encoding is for pdfTeX only. The other engines, Tectonic among them, read
/// fonts with all characters, and lose the accented letters if they are given one.
fn fonts(encoding: &str) -> String {
    let mut lines =
        format!("\\usepackage{{iftex}}\n\\ifPDFTeX\n  \\usepackage[{encoding}]{{fontenc}}\n");
    if matches!(encoding, "T2A" | "T5") {
        // The babel files of these languages warn when nothing names it.
        lines.push_str("  \\usepackage[utf8]{inputenc}\n");
    }
    if encoding == "LGR" {
        lines.push_str(
            "  % Latin letters come out as Greek ones, unless they are in \\textlatin{...}.\n",
        );
    }
    lines.push_str(match encoding {
        // Outlines instead of bitmaps, where the accented fonts come only as those.
        "T1" | "T5" => "  \\IfFileExists{lmodern.sty}{\\usepackage{lmodern}}{}\n\\fi\n",
        _ => concat!(
            "\\else\n",
            "  % The usual fonts have Latin letters only.\n",
            "  \\usepackage{fontspec}\n",
            "  \\setmainfont{cmunrm.otf}[BoldFont=cmunbx.otf, ItalicFont=cmunti.otf, BoldItalicFont=cmunbi.otf]\n",
            "  \\setsansfont{cmunss.otf}[BoldFont=cmunsx.otf, ItalicFont=cmunsi.otf, BoldItalicFont=cmunso.otf]\n",
            "  \\setmonofont{cmuntt.otf}[BoldFont=cmuntb.otf, ItalicFont=cmunit.otf, BoldItalicFont=cmuntx.otf]\n",
            "\\fi\n",
        ),
    });
    lines
}

/// What can be chosen for a format.
#[cfg(test)]
pub(crate) fn languages_for(format: ProjectFormat) -> impl Iterator<Item = &'static str> {
    LANGUAGES
        .iter()
        .filter(move |(_, latex)| matches!(format, ProjectFormat::Typst) || latex.is_some())
        .map(|(tag, _)| *tag)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::ProjectFormat::{Latex, Typst};

    #[test]
    fn a_document_starts_with_the_lines_for_its_language() {
        let latex = setup(Latex, Some("cs"), false).unwrap();
        assert!(latex.contains("\\ifPDFTeX\n  \\usepackage[T1]{fontenc}\n"));
        assert!(latex.ends_with("\\fi\n\\usepackage[czech]{babel}\n"));
        assert_eq!(
            setup(Typst, Some("cs"), false).unwrap(),
            "#set text(lang: \"cs\")\n"
        );
        assert_eq!(
            setup(Typst, Some("pt-BR"), true).unwrap(),
            "#set text(lang: \"pt\", region: \"BR\")\n"
        );
    }

    #[test]
    fn cyrillic_and_vietnamese_name_the_encoding_of_the_file() {
        for (language, named) in [("bg", true), ("be", true), ("vi", true), ("cs", false)] {
            let lines = setup(Latex, Some(language), false).unwrap();
            assert_eq!(
                lines.contains("  \\usepackage[utf8]{inputenc}\n"),
                named,
                "{language}"
            );
        }
    }

    #[test]
    fn english_says_nothing_about_the_language() {
        for language in [None, Some("en")] {
            assert_eq!(setup(Latex, language, false).unwrap(), "");
            assert_eq!(setup(Typst, language, true).unwrap(), "");
            let fonts = setup(Latex, language, true).unwrap();
            assert!(fonts.contains("[T1]{fontenc}") && !fonts.contains("babel"));
        }
    }

    #[test]
    fn only_a_language_from_the_table_reaches_a_file() {
        for bad in [
            "",
            "xx",
            "CS",
            "cs-CZ",
            "cs\")",
            "czech}\\input{secret",
            "en\n",
        ] {
            for format in [Latex, Typst] {
                assert!(setup(format, Some(bad), false).is_err(), "{bad:?}");
            }
        }
    }

    #[test]
    fn latex_refuses_the_languages_it_needs_another_engine_for() {
        for tag in ["zh", "zh-TW", "ja", "ko", "ar", "he"] {
            let refused = setup(Latex, Some(tag), false).unwrap_err();
            assert!(refused.contains(languages::name(tag)), "{refused}");
            assert!(setup(Typst, Some(tag), false).is_ok());
        }
    }

    /// Otherwise the spelling check would look for another dictionary.
    #[test]
    fn the_language_of_a_new_document_is_recognized() {
        let nowhere = std::path::Path::new("nowhere");
        for format in [Latex, Typst] {
            for tag in languages_for(format).filter(|tag| *tag != ENGLISH) {
                let text = format.starter_content("Notes", Some(tag)).unwrap();
                let main = format.default_root_file();
                assert_eq!(languages::detect(nowhere, format, main, &text), [tag]);
            }
        }
    }

    /// Text with the letters the encodings disagree about.
    const LETTERS: &[(&str, &str)] = &[
        ("af", "sê môre reën hoër geïnteresseerd"),
        ("be", "Прывітанне, ўсё жыццё і мова ў Беларусі"),
        ("bg", "Здравей, ябълка и щъркел ьо"),
        ("bs", "Čovjek đak šuma žaba ćevapi"),
        ("ca", "Això és il·lús, açò és què, país"),
        ("cs", "Příliš žluťoučký kůň úpěl ďábelské ódy"),
        ("cy", "Tŷ dŵr tân gwên môr"),
        ("da", "Rødgrød med fløde på ærø"),
        ("de", "Zwölf Boxkämpfer jagen Viktor über den Deich, ß"),
        ("el", "Γειά σου Κόσμε, ήλιος και θάλασσα"),
        ("es", "¿Dónde está el niño? ¡Aquí, pingüino!"),
        ("et", "Õun ja öö, šokolaad, žanr, üks"),
        ("eu", "Kaixo, ñabar eta güne"),
        ("fi", "Yö ja päivä, šakki"),
        ("fr", "Où est l’œuvre ? Dès Noël, ça va à l’aÿ"),
        ("ga", "Dia dhuit, éan óg agus úll í"),
        ("gl", "O corazón da nación, ñu, güi"),
        ("hr", "Čovjek đak šuma žaba ćevapi"),
        ("hu", "Árvíztűrő tükörfúrógép"),
        ("id", "Selamat pagi, dunia yang indah"),
        ("is", "Það er þörf á ást og æði, ý"),
        ("it", "Perché è così, là, giù, può"),
        ("lt", "Ąžuolas, ėjo, įdomu, ūkis, šuo, žmogus, ų, ę, č"),
        ("lv", "Ģimene, ķirsis, ļoti, ņem, šūna, āda, ē, ī, ž, č"),
        ("mk", "Ѓорѓи, ќерка, љубов, њива, џеб, ѕвезда, ј"),
        ("nb", "Blåbærsyltetøy på øya"),
        ("nl", "Coördinatie, één, reünie"),
        ("nn", "Eg er frå øya, så ærleg"),
        ("pl", "Zażółć gęślą jaźń, łódź, ś, ć"),
        ("pt-BR", "Ação, coração, você, à, é, ü"),
        ("pt-PT", "Ação, coração, você, à, é"),
        ("ro", "Știință, țară, înălțime, ă, â"),
        ("ru", "Съешь ещё этих мягких французских булок"),
        ("sk", "Kŕdeľ šťastných ďatľov, ĺ, ô, ä"),
        ("sl", "Čebela, šola, žaba"),
        ("sq", "Përshëndetje, çaj"),
        ("sr", "Љубав, њива, ђак, ћирилица, џеп, ј"),
        ("sv", "Räksmörgås på ön"),
        ("tr", "Işık, ığdır, İstanbul, şeker, çocuk, ağaç, öğün, ü"),
        ("uk", "Їжак, ґанок, єдність, щастя, і"),
        ("vi", "Tiếng Việt: ăn, đường, người, ử, ỹ, ợ"),
    ];

    /// The documents are what a user would have next: the lines of the language
    /// must leave the options of `graphicx`, labels and links alone.
    fn samples() -> Vec<(String, String)> {
        let template = |name: &str| {
            let file = format!("resources/templates/latex/{name}/main.tex");
            let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
            std::fs::read_to_string(file).unwrap()
        };
        let mut samples = Vec::new();
        for tag in languages_for(Latex) {
            let letters = LETTERS.iter().find(|(t, _)| *t == tag);
            let letters = letters.map_or("Plain words", |(_, letters)| letters);
            let blank = Latex.starter_content("Notes", Some(tag)).unwrap();
            let blank = blank.replace(
                "\n\\end{document}",
                &format!(
                    "\n\n{letters} \\textbf{{{letters}}} \\emph{{{letters}}} \\texttt{{{letters}}}\n\\end{{document}}"
                ),
            );
            samples.push((format!("{tag}-blank"), blank));
            let setup = setup(Latex, Some(tag), true).unwrap();
            for name in ["article", "beamer"] {
                let filled = crate::integrations::templates::fill_setup(&template(name), &setup)
                    .replace("{{title}}", letters)
                    .replace("{{author}}", letters)
                    .replace("{{abstract}}", letters)
                    .replace("{{institute}}", letters)
                    .replacen(
                        "\\section{Method}",
                        "\\section{Method}\n\\label{sec:a-b}\\rule[1pt]{2pt}{3pt}",
                        1,
                    );
                assert!(!filled.contains("{{"), "{name} has a field left");
                samples.push((format!("{tag}-{name}"), filled));
            }
        }
        samples
    }

    #[test]
    fn every_language_of_latex_has_a_sample_with_its_letters() {
        assert_eq!(samples().len(), languages_for(Latex).count() * 3);
        for tag in languages_for(Latex).filter(|tag| *tag != ENGLISH) {
            assert!(LETTERS.iter().any(|(t, _)| *t == tag), "{tag}");
        }
    }

    /// Needs the internet, minutes and `npm run fetch:tectonic`:
    /// `cargo test every_language_compiles_with_tectonic -- --ignored`
    #[test]
    #[ignore]
    fn every_language_compiles_with_tectonic() {
        let binaries = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let tectonic = std::fs::read_dir(binaries)
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.to_string_lossy().contains("tectonic-"))
            .unwrap();
        let root = crate::test_files::root().join("document-languages");
        let queue = std::sync::Mutex::new(samples());
        let failures = std::sync::Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    loop {
                        let Some((name, source)) = queue.lock().unwrap().pop() else {
                            break;
                        };
                        let dir = root.join(&name);
                        std::fs::create_dir_all(&dir).unwrap();
                        std::fs::write(dir.join("main.tex"), source).unwrap();
                        let run = std::process::Command::new(&tectonic)
                            .args(["-X", "compile", "--keep-logs", "--untrusted", "main.tex"])
                            .current_dir(&dir)
                            .output()
                            .unwrap();
                        let log = std::fs::read(dir.join("main.log")).unwrap_or_default();
                        let lost = String::from_utf8_lossy(&log)
                            .lines()
                            .filter(|l| l.contains("Missing character") && !l.contains("nullfont"))
                            .count();
                        if !run.status.success() || lost > 0 {
                            failures.lock().unwrap().push((name, lost));
                        }
                    }
                });
            }
        });
        let mut failures = failures.into_inner().unwrap();
        failures.sort();
        assert!(failures.is_empty(), "{failures:?} in {}", root.display());
    }
}
