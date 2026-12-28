//! Which package files a document can need, found by reading it the way TeX
//! would: from the main file through everything it loads, into the packages, and
//! from the fonts they name to the font files.
//!
//! This cannot be exact, because TeX builds file names at run time. The folder
//! of every package that is used comes along whole for that reason, and the
//! engine reports what is still missing after a run.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;

use super::packages::{Library, file_name, package_folder};

/// A whole package folder comes along only up to this size.
const MAX_FOLDER_BYTES: u64 = 8 * 1024 * 1024;
const MAX_FOLDERS_BYTES: u64 = 48 * 1024 * 1024;
/// Nothing that TeX reads as text is longer, apart from data tables.
const MAX_SOURCE_BYTES: u64 = 4 * 1024 * 1024;
/// Names to look for in the project folder. Each costs a few looks at the disk,
/// and one file has any number of spellings.
const MAX_PROJECT_NAMES: usize = 20_000;
/// Every family is looked up in every encoding. TeX Live has about a hundred
/// encodings, and a document uses a few.
const MAX_ENCODINGS: usize = 200;
const MAX_FAMILIES: usize = 2_000;

pub(super) fn needed(
    library: &Library,
    root: &Path,
    main_file: &str,
    missing: &[String],
    shipped: &HashSet<&str>,
) -> Result<Vec<String>, String> {
    let mut walk = Walk {
        library,
        root,
        contents: File::open(&library.contents).map_err(|e| e.to_string())?,
        queue: VecDeque::new(),
        project_names: HashMap::new(),
        project_files: HashSet::new(),
        found: HashSet::new(),
        read: HashSet::new(),
        folders: HashSet::new(),
        folder_bytes: 0,
        encodings: ["ot1", "t1", "ts1", "oml", "oms", "omx", "u"]
            .map(String::from)
            .into(),
        families: HashSet::new(),
        font_map: None,
    };
    walk.project_file(main_file);
    for name in missing {
        walk.missing(name);
    }
    while let Some(source) = walk.queue.pop_front() {
        walk.scan(&source)?;
    }
    let mut paths: Vec<String> = walk
        .found
        .into_iter()
        .filter(|path| !shipped.contains(path.as_str()))
        .collect();
    paths.sort();
    Ok(paths)
}

enum Source {
    Project(PathBuf),
    Package(String),
}

struct Walk<'a> {
    library: &'a Library,
    root: &'a Path,
    contents: File,
    queue: VecDeque<Source>,
    /// Every name asked for so far, with whether the project has it.
    project_names: HashMap<String, bool>,
    project_files: HashSet<PathBuf>,
    found: HashSet<String>,
    /// The part of `found` that something asks for by name.
    read: HashSet<String>,
    folders: HashSet<String>,
    folder_bytes: u64,
    encodings: HashSet<String>,
    families: HashSet<String>,
    /// The font map's line for each TFM name, as the files that line names.
    font_map: Option<HashMap<String, Vec<String>>>,
}

/// The commands that name a file or a font. Their arguments are read by hand: a
/// pattern that looks for the end of one would read an unclosed bracket to the
/// end of the file, again for every command in front of it.
fn commands() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?x)
            \\(?P<command>
                documentclass | LoadClass(?:WithOptions)? | usepackage
                | RequirePackage(?:WithOptions)? | input | include | subfile(?:include)?
                | InputIfFileExists | IfFileExists | @{1,2}input | file_input:n
                | use(?:|color|font|inner|outer)theme
                | usetikzlibrary | usepgflibrary | usepgfplotslibrary | tcbuselibrary
                | bibliographystyle | RequireBibliographyStyle | RequireCitationStyle
                | fontfamily | DeclareFontFamily | DeclareSymbolFont | DeclareMathAlphabet
                | DeclareFixedFont | DeclareFontEncoding
            )\*?
            | \\(?:rm|sf|tt|normal|family|encoding)default\}?\s*\{(?P<default>[A-Za-z0-9-]+)\}
            | \\(?:font\s*\\[A-Za-z@]+|newfont\s*\{?\\[A-Za-z@]+\}?)\s*[={]?\s*(?P<font>[A-Za-z0-9-]+)
            ",
        )
        .expect("a valid pattern")
    })
}

/// The arguments at the start of `text`, and where they end. `brackets_end` is
/// how much of the text is left behind the last `]` in it.
fn arguments(text: &str, brackets_end: usize) -> (Vec<&str>, Vec<&str>, usize) {
    let (mut options, mut braces, mut end) = (Vec::new(), Vec::new(), 0);
    loop {
        let rest = text[end..].trim_start();
        let start = text.len() - rest.len() + 1;
        if rest.starts_with('[') && rest.len() > brackets_end {
            let Some(length) = text[start..].find(']') else {
                break;
            };
            options.push(&text[start..start + length]);
            end = start + length + 1;
        } else if rest.starts_with('{') {
            let length = text[start..].find(['{', '}']).unwrap_or(0);
            if !text[start + length..].starts_with('}') {
                break;
            }
            braces.push(&text[start..start + length]);
            end = start + length + 1;
        } else {
            break;
        }
    }
    (options, braces, end)
}

/// The names in a comma-separated argument. One that TeX puts together at run
/// time is not a name yet.
fn names(list: &str) -> impl Iterator<Item = &str> {
    list.split(',')
        .map(str::trim)
        .filter(|n| !n.is_empty() && !n.contains(['\\', '#', '{', '}', '"']))
}

/// Cuts every line at its comment. In the packages, comments mention far more
/// names than the code uses.
fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let mut escaped = false;
        let end = line
            .char_indices()
            .find(|&(_, c)| {
                let comment = c == '%' && !escaped;
                escaped = c == '\\' && !escaped;
                comment
            })
            .map_or(line.len(), |(at, _)| at);
        out.push_str(&line[..end]);
        out.push('\n');
    }
    out
}

/// The name behind `\input` in the form without braces, or nothing.
fn plain_name(text: &str) -> &str {
    let name = text.trim_start();
    if name.len() == text.len() {
        return "";
    }
    let part = |c: char| c.is_ascii_alphanumeric() || "_./-".contains(c);
    name.split(|c| !part(c)).next().unwrap_or("")
}

impl Walk<'_> {
    fn scan(&mut self, source: &Source) -> Result<(), String> {
        let bytes = match source {
            Source::Project(path) => fs::read(path).unwrap_or_default(),
            Source::Package(path) => self.library.read(&mut self.contents, path)?,
        };
        let text = String::from_utf8_lossy(&bytes);
        if let Source::Package(path) = source
            && path.ends_with(".fd")
        {
            return self.scan_font_definitions(&text);
        }
        let text = without_comments(&text);
        let brackets_end = text.rfind(']').map_or(text.len(), |at| text.len() - at - 1);
        let mut at = 0;
        while let Some(found) = commands().captures_at(&text, at) {
            at = found.get(0).map_or(text.len(), |whole| whole.end());
            if let Some(name) = found.name("default") {
                self.family(name.as_str());
            } else if let Some(name) = found.name("font") {
                self.font(name.as_str())?;
            } else if let Some(command) = found.name("command") {
                let (options, braces, end) = arguments(&text[at..], brackets_end);
                if end == 0 && command.as_str() == "input" {
                    self.file(plain_name(&text[at..]));
                } else {
                    self.command(command.as_str(), &options, &braces);
                }
                at += end;
            }
        }
        Ok(())
    }

    fn command(&mut self, command: &str, options: &[&str], braces: &[&str]) {
        let Some(&first) = braces.first() else {
            return;
        };
        let theme = |kind: &str, name: &str| format!("beamer{kind}theme{name}.sty");
        for name in names(first) {
            match command {
                "documentclass" | "LoadClass" | "LoadClassWithOptions" => {
                    self.file(&format!("{name}.cls"));
                }
                "usepackage" | "RequirePackage" | "RequirePackageWithOptions" => {
                    self.file(&format!("{name}.sty"));
                    if name == "biblatex" {
                        self.biblatex_styles(options);
                    }
                }
                "usetheme" => self.file(&theme("", name)),
                "usecolortheme" => self.file(&theme("color", name)),
                "usefonttheme" => self.file(&theme("font", name)),
                "useinnertheme" => self.file(&theme("inner", name)),
                "useoutertheme" => self.file(&theme("outer", name)),
                "usetikzlibrary" => self.tikz_library(name),
                "usepgflibrary" => self.file(&format!("pgflibrary{name}.code.tex")),
                "usepgfplotslibrary" => {
                    self.file(&format!("tikzlibrarypgfplots.{name}.code.tex"));
                    self.file(&format!("pgfplotslibrary{name}.code.tex"));
                }
                "tcbuselibrary" => self.file(&format!("tcb{name}.code.tex")),
                "bibliographystyle" => self.file(&format!("{name}.bst")),
                "RequireBibliographyStyle" => self.file(&format!("{name}.bbx")),
                "RequireCitationStyle" => self.file(&format!("{name}.cbx")),
                "fontfamily" => self.family(name),
                "DeclareFontEncoding" => self.encoding(name),
                "DeclareFontFamily"
                | "DeclareFixedFont"
                | "DeclareSymbolFont"
                | "DeclareMathAlphabet" => {}
                _ => self.file(name),
            }
        }
        match command {
            "DeclareFontFamily" => {
                if let [encoding, family, ..] = braces {
                    self.encoding(encoding);
                    self.family(family);
                }
            }
            "DeclareSymbolFont" | "DeclareMathAlphabet" | "DeclareFixedFont" => {
                if let [_, encoding, family, ..] = braces {
                    self.encoding(encoding);
                    self.family(family);
                }
            }
            "documentclass" | "usepackage" | "RequirePackage" | "LoadClass" => {
                for option in options.iter().flat_map(|o| names(o)) {
                    self.option(option);
                }
            }
            _ => {}
        }
    }

    /// Languages, sizes and encodings are options that name a file.
    fn option(&mut self, option: &str) {
        for name in [
            format!("{option}.ldf"),
            format!("{option}.clo"),
            format!("{option}.def"),
        ] {
            self.package_file(&name);
        }
        let encoding = option.to_ascii_lowercase();
        if self.package_file(&format!("{encoding}enc.def")) {
            self.encoding(&encoding);
        }
    }

    fn biblatex_styles(&mut self, options: &[&str]) {
        for option in options.iter().flat_map(|o| o.split(',')) {
            let Some((key, value)) = option.split_once('=') else {
                continue;
            };
            let value = value.trim().trim_matches(['{', '}']);
            if matches!(key.trim(), "style" | "bibstyle") {
                self.file(&format!("{value}.bbx"));
            }
            if matches!(key.trim(), "style" | "citestyle") {
                self.file(&format!("{value}.cbx"));
            }
        }
    }

    fn tikz_library(&mut self, name: &str) {
        self.file(&format!("tikzlibrary{name}.code.tex"));
        self.file(&format!("pgflibrary{name}.code.tex"));
    }

    /// A name from the engine's own report of what it could not find.
    fn missing(&mut self, name: &str) {
        let bare = file_name(name);
        if let Some(library) = bare.strip_prefix("tikzlibrary") {
            self.tikz_library(library);
        } else if bare.ends_with(".fd") {
            self.package_file(bare);
        } else if self.package_file(bare) || self.package_file(&format!("{bare}.tex")) {
        } else {
            // A failed read of the packages would end the walk anyway.
            let _ = self.font(bare);
        }
    }

    /// A file the document or a package loads. The project's own file wins, as
    /// it does in TeX.
    fn file(&mut self, name: &str) {
        let name = name.trim().trim_start_matches("./");
        if name.is_empty() {
            return;
        }
        let has_extension = file_name(name).contains('.');
        let candidates = [name.to_string(), format!("{name}.tex")];
        for candidate in candidates.iter().skip(usize::from(!has_extension)) {
            if self.project_file(candidate) || self.package_file(candidate) {
                return;
            }
        }
        if !has_extension {
            self.package_file(name);
        }
    }

    fn project_file(&mut self, rel: &str) -> bool {
        if let Some(is_there) = self.project_names.get(rel) {
            return *is_there;
        }
        if self.project_names.len() >= MAX_PROJECT_NAMES {
            return false;
        }
        let path = crate::project::resolve_existing_project_path(self.root, rel).ok();
        let size = path
            .as_ref()
            .and_then(|path| fs::metadata(path).ok())
            .filter(fs::Metadata::is_file)
            .map(|meta| meta.len());
        self.project_names.insert(rel.to_string(), size.is_some());
        if let (Some(path), Some(size)) = (path, size)
            && size <= MAX_SOURCE_BYTES
            && self.project_files.insert(path.clone())
        {
            self.queue.push_back(Source::Project(path));
        }
        size.is_some()
    }

    /// Takes the file with this name, or with this end of its path, and the
    /// folder of its package. Answers whether there is one.
    fn package_file(&mut self, name: &str) -> bool {
        let Some(paths) = self.library.names.get(file_name(name)) else {
            return false;
        };
        let suffix = format!("/{name}");
        let Some(path) = paths
            .iter()
            .filter(|p| p.ends_with(&suffix))
            .min_by_key(|p| (!p.starts_with("tex/latex/"), !p.starts_with("tex/generic/")))
        else {
            return false;
        };
        let path = path.clone();
        self.take(path);
        true
    }

    fn take(&mut self, path: String) {
        if !self.read.insert(path.clone()) {
            return;
        }
        self.found.insert(path.clone());
        if !path.starts_with("tex/") {
            return;
        }
        if let Some(package) = package_folder(&path) {
            self.folder(package);
        }
        let size = self.library.files.get(&path).map_or(0, |f| f.1);
        if size <= MAX_SOURCE_BYTES {
            self.queue.push_back(Source::Package(path));
        }
    }

    fn folder(&mut self, package: &str) {
        if !self.folders.insert(package.to_string()) {
            return;
        }
        let Some(files) = self.library.folders.get(package) else {
            return;
        };
        let bytes: u64 = files.iter().map(|path| self.library.files[path].1).sum();
        if bytes > MAX_FOLDER_BYTES || self.folder_bytes + bytes > MAX_FOLDERS_BYTES {
            return;
        }
        self.folder_bytes += bytes;
        // They are only in reach, and not read. Reading them would bring in
        // what no document uses at once.
        self.found.extend(files.iter().cloned());
    }

    fn encoding(&mut self, encoding: &str) {
        let encoding = encoding.trim().to_ascii_lowercase();
        if self.encodings.len() < MAX_ENCODINGS && self.encodings.insert(encoding.clone()) {
            for family in self.families.clone() {
                self.package_file(&format!("{encoding}{family}.fd"));
            }
        }
    }

    fn family(&mut self, family: &str) {
        let family = family.trim().to_ascii_lowercase();
        if !family.is_empty()
            && self.families.len() < MAX_FAMILIES
            && self.families.insert(family.clone())
        {
            for encoding in self.encodings.clone() {
                self.package_file(&format!("{encoding}{family}.fd"));
            }
        }
    }

    /// Every word of a font definition that is the name of a font.
    fn scan_font_definitions(&mut self, text: &str) -> Result<(), String> {
        let text = without_comments(text);
        for word in text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_')) {
            self.font(word)?;
        }
        // One family often stands in for another.
        for part in text.split("sub").skip(1) {
            if let Some(shape) = part.trim_start().strip_prefix('*') {
                self.family(shape.split('/').next().unwrap_or(""));
            }
        }
        Ok(())
    }

    fn font(&mut self, name: &str) -> Result<(), String> {
        let mut fonts = vec![name.to_string()];
        while let Some(name) = fonts.pop() {
            if name.is_empty() {
                continue;
            }
            let Some(metrics) = self.library.names.get(&format!("{name}.tfm")) else {
                continue;
            };
            if !self.found.insert(metrics[0].clone()) {
                continue;
            }
            if let Some(virtual_font) = self.library.names.get(&format!("{name}.vf")) {
                self.found.insert(virtual_font[0].clone());
                let bytes = self.library.read(&mut self.contents, &virtual_font[0])?;
                fonts.extend(fonts_in_virtual_font(&bytes));
            }
            if self.font_map.is_none() {
                self.font_map = Some(self.read_font_map()?);
            }
            for file in self.font_map.iter().flat_map(|m| m.get(&name)).flatten() {
                if let Some(paths) = self.library.names.get(file) {
                    self.found.insert(paths[0].clone());
                }
            }
        }
        Ok(())
    }

    fn read_font_map(&mut self) -> Result<HashMap<String, Vec<String>>, String> {
        let Some(paths) = self.library.names.get("pdftex.map") else {
            return Ok(HashMap::new());
        };
        let bytes = self.library.read(&mut self.contents, &paths[0])?;
        Ok(String::from_utf8_lossy(&bytes)
            .lines()
            .filter(|line| !line.starts_with('%'))
            .filter_map(|line| {
                let name = line.split_whitespace().next()?;
                let files = line
                    .split('<')
                    .skip(1)
                    .filter_map(|part| part.trim_start_matches('[').split_whitespace().next())
                    .map(String::from)
                    .collect();
                Some((name.to_string(), files))
            })
            .collect())
    }
}

/// The fonts a virtual font draws its characters from: the font definitions at
/// the start of the file, before the first character.
fn fonts_in_virtual_font(bytes: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    // The preamble is a command, a version, a comment, a checksum and a size.
    let Some(comment) = bytes.get(2) else {
        return names;
    };
    let mut at = 3 + usize::from(*comment) + 8;
    while let Some(command @ 243..=246) = bytes.get(at) {
        // The font number, then a checksum and two sizes of four bytes each.
        let lengths = at + 1 + usize::from(command - 242) + 12;
        let (Some(area), Some(name)) = (bytes.get(lengths), bytes.get(lengths + 1)) else {
            break;
        };
        let start = lengths + 2 + usize::from(*area);
        let end = start + usize::from(*name);
        if let Some(name) = bytes.get(start..end) {
            names.push(String::from_utf8_lossy(name).into_owned());
        }
        at = end;
    }
    names
}

#[cfg(test)]
mod tests {
    use super::super::packages::tests::library;
    use super::*;

    fn paths(library: &Library, project: &Path, main: &str, missing: &[&str]) -> Vec<String> {
        fs::write(project.join("main.tex"), main).unwrap();
        let missing: Vec<String> = missing.iter().map(|m| m.to_string()).collect();
        needed(library, project, "main.tex", &missing, &HashSet::new()).unwrap()
    }

    #[test]
    fn follows_packages_and_takes_their_folders() {
        let (library, project) = library(
            "follow",
            &[
                (
                    "texmf/tex/latex/one/one.sty",
                    b"\\RequirePackage[x]{two , three}[2020]",
                ),
                (
                    "texmf/tex/latex/one/one-extra.def",
                    b"\\RequirePackage{unread}",
                ),
                (
                    "texmf/tex/latex/two/two.sty",
                    b"% \\RequirePackage{unread}\n\\input three.cfg ",
                ),
                ("texmf/tex/generic/two/two.tex", b""),
                ("texmf/tex/latex/three/three.cfg", b""),
                ("texmf/tex/latex/unread/unread.sty", b""),
                ("texmf/tex/latex/memoir/memoir.cls", b""),
            ],
        );
        let found = paths(
            &library,
            &project,
            "\\documentclass[a4paper]{memoir}\n\\usepackage{one}\n50\\% \\usepackage{#1}",
            &[],
        );
        assert_eq!(
            found,
            [
                "tex/generic/two/two.tex",
                "tex/latex/memoir/memoir.cls",
                "tex/latex/one/one-extra.def",
                "tex/latex/one/one.sty",
                "tex/latex/three/three.cfg",
                "tex/latex/two/two.sty",
            ]
        );
    }

    #[test]
    fn a_hostile_file_takes_no_longer_than_its_size() {
        let (library, project) = library("hostile", &[("texmf/tex/latex/one/one.sty", b"")]);
        let started = std::time::Instant::now();
        let many = |text: &str| text.repeat(MAX_SOURCE_BYTES as usize / text.len() - 100);
        let families: String = (0..60_000)
            .map(|n| format!("\\fontfamily{{f{n}}}\\DeclareFontEncoding{{e{n}}}{{}}{{}}"))
            .collect();
        for text in [
            many("\\input{a}["),
            many("\\input{"),
            many("\\input "),
            families,
        ] {
            let main = format!("\\usepackage{{one}}{text}");
            let found = paths(&library, &project, &main, &[]);
            assert_eq!(found, ["tex/latex/one/one.sty"]);
        }
        // The same file under many names is read once.
        let names: String = (1..15_000)
            .map(|n| {
                format!(
                    "\\input{{{}main}}",
                    "./x/../".repeat(n % 3) + &"/".repeat(n % 97)
                )
            })
            .collect();
        paths(&library, &project, &names, &[]);
        assert!(started.elapsed() < std::time::Duration::from_secs(60));
    }

    #[test]
    fn reads_arguments_as_tex_does() {
        let read = |text: &'static str| arguments(text, 0);
        assert_eq!(
            read(" [a,\nb] {c}{}\n[2020] text"),
            (vec!["a,\nb", "2020"], vec!["c", ""], 20)
        );
        assert_eq!(read("{a{b}}"), (vec![], vec![], 0));
        assert_eq!(read("{a}[b"), (vec![], vec!["a"], 3));
        assert_eq!(read("encoding{utf8}"), (vec![], vec![], 0));
        assert_eq!(plain_name(" parts/one.tex\n"), "parts/one.tex");
        assert_eq!(plain_name("encoding x"), "");
    }

    #[test]
    fn a_file_reported_missing_is_read_although_its_folder_came_along() {
        let (library, project) = library(
            "missing",
            &[
                ("texmf/tex/latex/one/one.sty", b""),
                (
                    "texmf/tex/latex/one/one-extra.sty",
                    b"\\RequirePackage{two}",
                ),
                ("texmf/tex/latex/two/two.sty", b""),
            ],
        );
        let main = "\\usepackage{one}";
        assert_eq!(paths(&library, &project, main, &[]).len(), 2);
        let found = paths(&library, &project, main, &["one-extra.sty", "nowhere.sty"]);
        assert!(found.contains(&"tex/latex/two/two.sty".to_string()));
    }

    #[test]
    fn the_projects_own_files_win_and_are_followed() {
        let (library, project) = library(
            "own",
            &[
                ("texmf/tex/latex/own/own.sty", b""),
                ("texmf/tex/latex/deep/deep.sty", b""),
            ],
        );
        fs::create_dir_all(project.join("parts")).unwrap();
        fs::write(project.join("own.sty"), "").unwrap();
        fs::write(project.join("parts/one.tex"), "\\usepackage{deep}").unwrap();
        let main = "\\usepackage{own}\\input{./parts/one}\\include{../outside}";
        assert_eq!(
            paths(&library, &project, main, &[]),
            ["tex/latex/deep/deep.sty"]
        );
    }

    #[test]
    fn finds_themes_libraries_styles_and_languages() {
        let files = [
            "tex/latex/beamertheme-metropolis/beamerthememetropolis.sty",
            "tex/generic/pgf/frontendlayer/tikz/libraries/tikzlibrarycalc.code.tex",
            "tex/latex/biblatex-ieee/ieee.bbx",
            "tex/latex/biblatex-ieee/ieee.cbx",
            "tex/generic/babel-czech/czech.ldf",
            "bibtex/bst/ieeetran/IEEEtran.bst",
        ];
        let named: Vec<(String, &[u8])> = files
            .iter()
            .map(|f| (format!("texmf/{f}"), &b""[..]))
            .collect();
        let named: Vec<(&str, &[u8])> = named.iter().map(|(n, b)| (n.as_str(), *b)).collect();
        let (library, project) = library("kinds", &named);
        let main = r"\usetheme[progressbar=none]{metropolis}\usetikzlibrary{calc,none}
            \usepackage[backend=biber, style=ieee]{biblatex}
            \usepackage[english,czech]{babel}\bibliographystyle{IEEEtran}";
        let mut expected = files.to_vec();
        expected.sort();
        assert_eq!(paths(&library, &project, main, &[]), expected);
    }

    #[test]
    fn follows_a_font_family_to_its_files() {
        // A preamble without a comment, then one font definition.
        let mut vf = vec![247, 202, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        vf.extend([243, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6]);
        vf.extend(b"ptmr8r");
        vf.extend([100, 0, 0, 0]);
        let (library, project) = library(
            "fonts",
            &[
                ("texmf/tex/latex/times/times.sty", b"\\renewcommand{\\rmdefault}{ptm}"),
                ("texmf/tex/latex/psnfss/t1ptm.fd", b"\\DeclareFontShape{T1}{ptm}{m}{n}{<-> s*[.9] ptmr8t}{}\n\\DeclareFontShape{T1}{ptm}{m}{x}{<->ssub * phv/m/n}{}"),
                ("texmf/tex/latex/psnfss/t1phv.fd", b""),
                ("texmf/fonts/tfm/ptmr8t.tfm", b""),
                ("texmf/fonts/tfm/ptmr8r.tfm", b""),
                ("texmf/fonts/tfm/other.tfm", b""),
                ("texmf/fonts/vf/ptmr8t.vf", &vf),
                ("texmf/fonts/enc/8r.enc", b""),
                ("texmf/fonts/type1/utmr8a.pfb", b""),
                ("texmf/fonts/map/pdftex.map", b"ptmr8r NimbusRomNo9L-Regu \" TeXBase1Encoding ReEncodeFont \" <8r.enc <utmr8a.pfb\n"),
            ],
        );
        let found = paths(&library, &project, "\\usepackage{times}", &[]);
        for path in [
            "tex/latex/psnfss/t1ptm.fd",
            "fonts/tfm/ptmr8t.tfm",
            "fonts/vf/ptmr8t.vf",
            "fonts/tfm/ptmr8r.tfm",
            "fonts/enc/8r.enc",
            "fonts/type1/utmr8a.pfb",
        ] {
            assert!(found.contains(&path.to_string()), "{path} is missing");
        }
        assert!(!found.contains(&"fonts/tfm/other.tfm".to_string()));
        assert!(paths(&library, &project, "", &["other"]).contains(&"fonts/tfm/other.tfm".into()));
    }
}
