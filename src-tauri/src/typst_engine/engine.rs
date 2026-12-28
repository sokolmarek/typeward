//! The compiler itself: a `World` confined to one project, and the lookups
//! between a place in the source and a place on a page.

use std::collections::BTreeSet;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use typst::diag::{FileError, FileResult, PackageError, Severity, SourceDiagnostic, Warned};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::introspection::PagedPosition;
use typst::layout::{Abs, Frame, FrameItem, Point};
use typst::syntax::{
    DiagSpan, FileId, LinkedNode, RootedPath, Source, SyntaxKind, VirtualPath, VirtualRoot,
};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World, WorldExt};
use typst_ide::{IdeWorld, Jump};
use typst_kit::datetime::Time;
use typst_kit::files::{FileLoader, FileStore};
use typst_kit::fonts::{self, FontStore};
use typst_layout::PagedDocument;

use super::{CompileReply, CompileRequest, Issue, Location, Place};

/// Largest single file a document may pull in. Typst holds every file in
/// memory, so an unbounded read is an easy way to exhaust it.
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;

/// How many compiles an unused memoized result survives. Higher keeps more memory
/// for little extra speed: a book of 270 pages adds 150 to 400 MB with each edit
/// until the oldest results go, and a tablet ends the process long before ten.
const CACHE_AGE: usize = if cfg!(target_os = "android") { 2 } else { 10 };

/// The same after a compile with errors. One that stops early uses few results,
/// and the next good one still wants those of the last good one. An unknown
/// reference only fails after the whole layout though, and leaves as much behind.
const CACHE_AGE_AFTER_ERRORS: usize = if cfg!(target_os = "android") { 3 } else { 10 };

/// Limits on what one compile reports. A document decides how many errors it
/// raises and what they say, and nobody reads past the first few hundred.
const MAX_ISSUES: usize = 500;
const MAX_TEXT_BYTES: usize = 8 * 1024;
const MAX_HINTS: usize = 10;
const MAX_MISSING: usize = 200;

/// How far from the requested line a forward search looks for typeset text.
const FORWARD_LINE_REACH: usize = 25;

/// Reads files for the compiler, from the project or from a package.
struct Loader {
    root: PathBuf,
    packages: Vec<PathBuf>,
    missing: Mutex<BTreeSet<String>>,
}

impl Loader {
    fn package_dir(&self, spec: &typst::syntax::package::PackageSpec) -> FileResult<PathBuf> {
        let sub = format!("{}/{}/{}", spec.namespace, spec.name, spec.version);
        if let Some(dir) = self
            .packages
            .iter()
            .map(|base| base.join(&sub))
            .find(|dir| dir.is_dir())
        {
            return Ok(dir);
        }
        if spec.namespace == super::packages::NAMESPACE {
            let mut missing = self.missing.lock().unwrap();
            if missing.len() < MAX_MISSING {
                missing.insert(spec.to_string());
            }
        }
        Err(FileError::Package(PackageError::NotFound(spec.clone())))
    }
}

/// Resolve `path` under `root` and refuse anything that ends up outside it.
/// The virtual path cannot climb out on its own; the canonical check is for a
/// symlink inside a cloned project that points at the user's other files.
fn confined(root: &Path, path: &VirtualPath) -> FileResult<PathBuf> {
    let joined = path.realize(root)?;
    let io = |e| FileError::from_io(e, path.as_path_for_error());
    let real = joined.canonicalize().map_err(io)?;
    let real_root = root.canonicalize().map_err(io)?;
    if !real.starts_with(&real_root) {
        return Err(FileError::AccessDenied);
    }
    Ok(real)
}

/// The project-relative form for error text, so a message never carries the
/// user's absolute path.
trait ErrorPath {
    fn as_path_for_error(&self) -> &Path;
}

impl ErrorPath for VirtualPath {
    fn as_path_for_error(&self) -> &Path {
        Path::new(self.get_without_slash())
    }
}

impl FileLoader for Loader {
    fn load(&self, id: FileId) -> FileResult<Bytes> {
        let vpath = id.vpath();
        let real = match id.root() {
            VirtualRoot::Project => confined(&self.root, vpath)?,
            VirtualRoot::Package(spec) => confined(&self.package_dir(spec)?, vpath)?,
        };
        let io = |e| FileError::from_io(e, vpath.as_path_for_error());
        let meta = std::fs::metadata(&real).map_err(io)?;
        if meta.is_dir() {
            return Err(FileError::IsDirectory);
        }
        // Opening a named pipe would wait for a writer that may never come.
        if !meta.is_file() {
            return Err(FileError::AccessDenied);
        }
        if meta.len() > MAX_FILE_BYTES {
            return Err(FileError::Other(Some(
                format!(
                    "the file is larger than {} MB",
                    MAX_FILE_BYTES / (1024 * 1024)
                )
                .into(),
            )));
        }
        std::fs::read(&real).map(Bytes::new).map_err(io)
    }
}

struct ProjectWorld {
    library: LazyHash<Library>,
    fonts: FontStore,
    files: FileStore<Loader>,
    main: FileId,
    time: Time,
}

impl World for ProjectWorld {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }
    fn book(&self) -> &LazyHash<FontBook> {
        self.fonts.book()
    }
    fn main(&self) -> FileId {
        self.main
    }
    fn source(&self, id: FileId) -> FileResult<Source> {
        self.files.source(id)
    }
    fn file(&self, id: FileId) -> FileResult<Bytes> {
        self.files.file(id)
    }
    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.font(index)
    }
    fn today(&self, offset: Option<Duration>) -> Option<Datetime> {
        self.time.today(offset)
    }
}

impl IdeWorld for ProjectWorld {
    fn upcast(&self) -> &dyn World {
        self
    }
}

fn project_file(path: &str) -> Option<FileId> {
    let vpath = VirtualPath::new(path).ok()?;
    Some(RootedPath::new(VirtualRoot::Project, vpath).intern())
}

/// One long-lived compiler. Keeps the fonts for its whole life, and the files
/// and the last document until another project is compiled.
#[derive(Default)]
pub(crate) struct Engine {
    world: Option<ProjectWorld>,
    document: Option<PagedDocument>,
}

impl Engine {
    pub fn compile(&mut self, req: &CompileRequest) -> CompileReply {
        let Some(main) = project_file(&req.main) else {
            return failed("the main file has a name Typst cannot use");
        };
        self.prepare(req, main);
        let world = self.world.as_ref().expect("prepared above");

        let Warned { output, warnings } = typst::compile::<PagedDocument>(world);
        let mut diagnostics: Vec<Issue> = Vec::new();
        let mut reply = CompileReply::default();

        match output {
            Ok(document) => {
                match typst_pdf::pdf(&document, &typst_pdf::PdfOptions::default()) {
                    Ok(bytes) => match write_pdf(&req.pdf, &bytes) {
                        Ok(unchanged) => {
                            reply.ok = true;
                            reply.unchanged = unchanged;
                        }
                        Err(e) => diagnostics.push(plain_error(format!(
                            "could not write the PDF: {e}. If another program has it open, close it there and compile again."
                        ))),
                    },
                    Err(errors) => diagnostics.extend(errors.iter().map(|d| issue(world, d))),
                }
                reply.pages = document.pages().len();
                self.document = Some(document);
            }
            Err(errors) => diagnostics.extend(errors.iter().map(|d| issue(world, d))),
        }
        diagnostics.extend(warnings.iter().map(|d| issue(world, d)));
        if reply.ok {
            diagnostics.extend(self.document.as_ref().and_then(|d| unprintable(world, d)));
        }
        // A failing import is reported once per use; one line per problem is
        // what a reader can act on.
        let mut seen: Vec<Issue> = Vec::new();
        for d in diagnostics {
            if seen.contains(&d) {
                continue;
            }
            if seen.len() == MAX_ISSUES {
                seen.push(plain_error(format!(
                    "Only the first {MAX_ISSUES} problems are listed."
                )));
                break;
            }
            seen.push(d);
        }
        reply.diagnostics = seen;
        reply.missing = std::mem::take(&mut *world.files.loader().missing.lock().unwrap())
            .into_iter()
            .collect();
        typst::comemo::evict(if reply.ok {
            CACHE_AGE
        } else {
            CACHE_AGE_AFTER_ERRORS
        });
        reply
    }

    fn prepare(&mut self, req: &CompileRequest, main: FileId) {
        let same_project = self
            .world
            .as_ref()
            .is_some_and(|w| w.files.loader().root == req.root);
        if same_project {
            let world = self.world.as_mut().expect("checked above");
            // Reset rather than rebuild: sources are then edited in place,
            // which is what lets the compiler reuse unchanged work.
            world.files.reset();
            world.files.loader_mut().packages.clone_from(&req.packages);
            world.main = main;
            world.time = Time::system();
            return;
        }
        let fonts = match self.world.take() {
            Some(previous) => previous.fonts,
            None => {
                let mut store = FontStore::new();
                store.extend(fonts::embedded());
                #[cfg(not(target_os = "android"))]
                store.extend(fonts::system());
                #[cfg(target_os = "android")]
                store.extend(fonts::scan(Path::new("/system/fonts")));
                store
            }
        };
        self.document = None;
        self.world = Some(ProjectWorld {
            library: LazyHash::new(Library::default()),
            fonts,
            files: FileStore::new(Loader {
                root: req.root.clone(),
                packages: req.packages.clone(),
                missing: Mutex::default(),
            }),
            main,
            time: Time::system(),
        });
    }

    fn compiled(&self, root: &Path) -> Option<(&ProjectWorld, &PagedDocument)> {
        let world = self.world.as_ref()?;
        (world.files.loader().root == root).then_some(())?;
        Some((world, self.document.as_ref()?))
    }

    /// Source line to page position. A line can hold only markup that typesets
    /// nothing, so the nearest line with text wins, later lines first.
    pub fn forward(&self, root: &Path, file: &str, line: u32) -> Option<Location> {
        let (world, document) = self.compiled(root)?;
        let source = world.source(project_file(file)?).ok()?;
        let wanted = (line.max(1) - 1) as usize;
        let last = source.lines().len_lines().checked_sub(1)?;
        let nearby = (0..=FORWARD_LINE_REACH)
            .flat_map(|d| {
                [
                    wanted.checked_add(d),
                    (d > 0).then(|| wanted.checked_sub(d)).flatten(),
                ]
            })
            .flatten()
            .filter(|l| *l <= last);
        for candidate in nearby {
            for offset in text_offsets(&source, candidate) {
                let hits = typst_ide::jump_from_cursor(document, &source, offset);
                if let Some(hit) = hits.first() {
                    return Some(Location::Page {
                        page: u32::try_from(hit.page.get()).ok()?,
                        x: hit.point.x.to_pt(),
                        y: hit.point.y.to_pt(),
                    });
                }
            }
        }
        None
    }

    /// Page position to source line. Only glyphs carry a source position, so a
    /// click between words or lines probes the closest text around it.
    pub fn inverse(&self, root: &Path, page: u32, x: f64, y: f64) -> Option<Location> {
        const DY: [f64; 5] = [0.0, -5.0, 5.0, -11.0, 11.0];
        const DX: [f64; 9] = [0.0, -4.0, 4.0, -12.0, 12.0, -36.0, 36.0, -100.0, 100.0];
        let (world, document) = self.compiled(root)?;
        let page = NonZeroUsize::new(page as usize)?;
        for dy in DY {
            for dx in DX {
                let point = Point::new(Abs::pt(x + dx), Abs::pt(y + dy));
                let hit =
                    typst_ide::jump_from_click(world, document, &PagedPosition { page, point });
                if let Some(Jump::File(id, offset)) = hit
                    && matches!(id.root(), VirtualRoot::Project)
                    && let Some(line) = world.source(id).ok()?.lines().byte_to_line(offset)
                {
                    return Some(Location::Source {
                        file: id.vpath().get_without_slash().to_string(),
                        line: u32::try_from(line).ok()? + 1,
                    });
                }
            }
        }
        None
    }
}

/// Byte offsets inside each piece of text on a zero-based line.
fn text_offsets(source: &Source, line: usize) -> Vec<usize> {
    let Some(range) = source.lines().line_to_range(line) else {
        return Vec::new();
    };
    let root = LinkedNode::new(source.root());
    let mut out = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        let span = node.range();
        if span.end <= range.start || span.start >= range.end {
            continue;
        }
        if matches!(node.kind(), SyntaxKind::Text | SyntaxKind::MathText) {
            out.push(span.start.max(range.start));
        }
        stack.extend(node.children());
    }
    out.sort_unstable();
    out
}

/// Typst prints an empty box for a character that none of the fonts has, and
/// says nothing. A document in a language without a font can be all boxes, so
/// they share one warning.
fn unprintable(world: &ProjectWorld, document: &PagedDocument) -> Option<Issue> {
    const SHOWN: usize = 10;
    let mut lost: Vec<char> = Vec::new();
    let mut at = None;
    let mut frames: Vec<&Frame> = document.pages().iter().rev().map(|p| &p.frame).collect();
    while let Some(frame) = frames.pop() {
        for (_, item) in frame.items() {
            match item {
                FrameItem::Group(group) => frames.push(&group.frame),
                FrameItem::Text(text) => {
                    for glyph in text.glyphs.iter().filter(|g| g.id == 0) {
                        for c in text.text[glyph.range()].chars() {
                            let shows = !c.is_whitespace() && !c.is_control();
                            if shows && lost.len() <= SHOWN && !lost.contains(&c) {
                                lost.push(c);
                                at = at.or_else(|| locate(world, glyph.span.0));
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    let list = |show: &dyn Fn(&char) -> String, between: &str| {
        let shown: Vec<String> = lost.iter().take(SHOWN).map(show).collect();
        shown.join(between)
    };
    let more = if lost.len() > SHOWN {
        " and others"
    } else {
        ""
    };
    (!lost.is_empty()).then(|| Issue {
        error: false,
        message: format!(
            "No font has these characters, so the PDF shows empty boxes instead: {}{more}",
            list(&char::to_string, " ")
        ),
        hints: vec![format!(
            "choose a font that has them with #set text(font: ...), or write them differently. Their codes: {}",
            list(&|c| format!("U+{:04X}", *c as u32), ", ")
        )],
        at,
        external: false,
    })
}

fn clip(text: &str) -> String {
    if text.len() <= MAX_TEXT_BYTES {
        return text.to_string();
    }
    format!("{}...", &text[..text.floor_char_boundary(MAX_TEXT_BYTES)])
}

fn failed(message: impl Into<String>) -> CompileReply {
    CompileReply {
        diagnostics: vec![plain_error(message)],
        ..CompileReply::default()
    }
}

fn plain_error(message: impl Into<String>) -> Issue {
    Issue {
        error: true,
        message: message.into(),
        hints: Vec::new(),
        at: None,
        external: false,
    }
}

fn issue(world: &ProjectWorld, d: &SourceDiagnostic) -> Issue {
    let own = locate(world, d.span);
    let in_package = d
        .span
        .id()
        .is_some_and(|id| matches!(id.root(), VirtualRoot::Package(_)));
    // An error raised inside a package is caused by the call that led there, so
    // point at the innermost place in the user's own files.
    let at = own.or_else(|| d.trace.iter().find_map(|t| locate(world, t.span)));
    Issue {
        error: d.severity == Severity::Error,
        message: clip(&d.message),
        hints: d.hints.iter().take(MAX_HINTS).map(|h| clip(&h.v)).collect(),
        external: at.is_none() && in_package,
        at,
    }
}

fn locate(world: &ProjectWorld, span: impl Into<DiagSpan>) -> Option<Place> {
    let span = span.into();
    let id = span.id()?;
    if !matches!(id.root(), VirtualRoot::Project) {
        return None;
    }
    let range = world.range(span)?;
    // Not every located file is Typst source: a bad CSV or bibliography is
    // reported by its own range.
    let lines = match world.source(id) {
        Ok(source) => source.lines().clone(),
        Err(_) => world.file(id).ok()?.lines().ok()?,
    };
    let place = |byte: usize| {
        let line = lines.byte_to_line(byte)?;
        let from = lines.byte_to_utf16(lines.line_to_byte(line)?)?;
        let col = lines.byte_to_utf16(byte)? - from;
        Some((u32::try_from(line).ok()? + 1, u32::try_from(col).ok()? + 1))
    };
    let (line, col) = place(range.start)?;
    let (end_line, end_col) = place(range.end).unwrap_or((line, col));
    Some(Place {
        file: id.vpath().get_without_slash().to_string(),
        line,
        col,
        end_line,
        end_col,
    })
}

/// Returns whether the file already held exactly these bytes.
fn write_pdf(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    let same_size =
        std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() == bytes.len() as u64);
    if same_size && std::fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(true);
    }
    crate::fs_ops::atomic_write(path, bytes)?;
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::integrations::spell::document;
    use crate::integrations::templates::fill_setup;
    use crate::project::ProjectFormat;

    struct Project {
        dir: PathBuf,
        engine: Engine,
    }

    impl Project {
        fn new(name: &str, files: &[(&str, &str)]) -> Self {
            let dir = crate::test_files::root()
                .join(format!("typeward-typst-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("project")).unwrap();
            let project = Self {
                dir: dir.canonicalize().unwrap(),
                engine: Engine::default(),
            };
            for (file, text) in files {
                project.write(file, text);
            }
            project
        }

        fn root(&self) -> PathBuf {
            self.dir.join("project")
        }

        fn write(&self, file: &str, text: &str) {
            let path = self.root().join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        fn compile(&mut self) -> CompileReply {
            let root = self.root();
            self.engine.compile(&CompileRequest {
                pdf: root.join("main.pdf"),
                root,
                main: "main.typ".into(),
                packages: vec![self.dir.join("packages")],
            })
        }
    }

    impl Drop for Project {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn writes_a_pdf_and_notices_an_identical_one() {
        let mut p = Project::new("ok", &[("main.typ", "= Title\nHello")]);
        let first = p.compile();
        assert!(first.ok, "{:?}", first.diagnostics);
        assert_eq!((first.pages, first.unchanged), (1, false));
        assert!(
            std::fs::read(p.root().join("main.pdf"))
                .unwrap()
                .starts_with(b"%PDF")
        );
        assert!(p.compile().unchanged);
        p.write("main.typ", "= Title\nHello again");
        assert!(!p.compile().unchanged);
    }

    #[test]
    fn reports_the_file_and_line_of_an_error_in_an_included_file() {
        let mut p = Project::new(
            "err",
            &[
                ("main.typ", "#include \"parts/one.typ\""),
                ("parts/one.typ", "= Čeština\n\nž😀 #missing-name"),
            ],
        );
        let reply = p.compile();
        assert!(!reply.ok);
        // Columns count as the editor does: the emoji before it takes two.
        assert_eq!(
            reply.diagnostics[0].at,
            Some(Place {
                file: "parts/one.typ".into(),
                line: 3,
                col: 6,
                end_line: 3,
                end_col: 18,
            })
        );
        assert!(reply.diagnostics[0].message.contains("missing-name"));
    }

    /// The symbol palette of the editor writes these names, and Typst renames
    /// them between versions.
    #[test]
    fn every_symbol_of_the_palette_is_a_name_that_typst_knows() {
        let table: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/lib/symbols/symbols.json")).unwrap();
        // Typst has these as the letters of an alphabet, and draws the symbol.
        const LETTERS: [(&str, &str); 3] = [("ℵ", "א"), ("ℶ", "ב"), ("ℏ", "ħ")];
        let mut p = Project::new("symbols", &[]);
        let mut wrong = Vec::new();
        for symbol in table
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|group| group["symbols"].as_array().unwrap())
        {
            let char = symbol["char"].as_str().unwrap();
            let name = symbol["typst"].as_str().unwrap_or(char);
            let source = if symbol["text"] == true {
                name.to_string()
            } else if name.contains("()") {
                format!("${}$", name.replace("()", "(x)"))
            } else {
                let letter = LETTERS.iter().find(|(symbol, _)| *symbol == char);
                let char = serde_json::to_string(letter.map_or(char, |(_, l)| l)).unwrap();
                format!(
                    "#let shown = repr(${name}$.body).replace(\"\\u{{fe0e}}\", \"\")\n\
                     #assert.eq(shown, \"[\" + {char} + \"]\")\n${name}$"
                )
            };
            p.write("main.typ", &source);
            let reply = p.compile();
            if !reply.ok || !reply.diagnostics.is_empty() {
                wrong.push(format!("{name}: {:?}", reply.diagnostics[0].message));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /// The first document a new user sees can be one of these, on a machine
    /// without the internet.
    #[test]
    fn every_built_in_template_compiles_without_a_remark_or_a_download() {
        let templates = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/templates/typst");
        for template in std::fs::read_dir(templates).unwrap() {
            let template = template.unwrap();
            let name = template.file_name().into_string().unwrap();
            let mut p = Project::new(&format!("template-{name}"), &[]);
            for file in std::fs::read_dir(template.path()).unwrap() {
                let file = file.unwrap();
                std::fs::copy(file.path(), p.root().join(file.file_name())).unwrap();
            }
            let source = std::fs::read_to_string(p.root().join("main.typ")).unwrap();
            for language in document::languages_for(ProjectFormat::Typst) {
                let setup = document::setup(ProjectFormat::Typst, Some(language), true).unwrap();
                let filled = fill_setup(&source, &setup)
                    .replace("{{title}}", "On tea")
                    .replace("{{author}}", "A. Author");
                assert!(
                    !filled.contains("{{"),
                    "{name} has a field this test does not fill"
                );
                p.write("main.typ", &filled);
                assert_clean(&p.compile(), &format!("{name} in {language}"));
            }
        }
    }

    #[test]
    fn a_blank_project_compiles_in_every_language() {
        let mut p = Project::new("languages", &[]);
        for language in document::languages_for(ProjectFormat::Typst) {
            let text = ProjectFormat::Typst.starter_content("Notes", Some(language));
            p.write("main.typ", &text.unwrap());
            assert_clean(&p.compile(), language);
        }
    }

    fn assert_clean(reply: &CompileReply, what: &str) {
        assert!(reply.ok && reply.missing.is_empty(), "{what}: {reply:?}");
        assert!(reply.diagnostics.is_empty(), "{what}: {reply:?}");
        assert_eq!(reply.pages, 1, "{what}");
    }

    #[test]
    fn characters_that_no_font_has_are_reported_once() {
        let mut p = Project::new(
            "tofu",
            &[(
                "main.typ",
                "= Úvod\n\nPříliš žluťoučký kůň\u{ad}\u{200b}\u{2060}\n",
            )],
        );
        assert_clean(&p.compile(), "Czech text");

        // Whatever fonts this machine has, only one of them may be used.
        let text = "= Úvod\n\n#set text(fallback: false)\n#box(clip: true)[日本 日]\n#pagebreak()\nžluť 語\n";
        p.write("main.typ", text);
        let reply = p.compile();
        assert!(reply.ok, "{reply:?}");
        let [warning] = &reply.diagnostics[..] else {
            panic!("{reply:?}");
        };
        assert!(!warning.error);
        assert!(warning.message.contains("日 本 語"), "{warning:?}");
        assert!(warning.hints[0].contains("U+65E5"), "{warning:?}");
        assert_eq!(warning.at.as_ref().map(|at| at.line), Some(4));
    }

    #[test]
    fn a_long_text_without_a_font_stays_one_short_warning() {
        let all: String = ('\u{4e00}'..='\u{6e00}').collect();
        let text = format!(
            "#set text(fallback: false)\n{}\n",
            format!("{all} ").repeat(10)
        );
        let mut p = Project::new("tofu-long", &[("main.typ", &text)]);
        let reply = p.compile();
        assert_eq!(reply.diagnostics.len(), 1, "{reply:?}");
        assert!(reply.diagnostics[0].message.len() < 300, "{reply:?}");
        assert!(
            reply.diagnostics[0].message.contains("and others"),
            "{reply:?}"
        );
    }

    #[test]
    fn a_document_cannot_read_outside_its_project() {
        let mut p = Project::new("escape", &[("main.typ", "")]);
        std::fs::write(p.dir.join("secret.txt"), "hunter2").unwrap();
        let absolute = p
            .dir
            .join("secret.txt")
            .to_string_lossy()
            .replace('\\', "/");
        for path in [
            "../secret.txt",
            "/../secret.txt",
            "a/../../secret.txt",
            &absolute,
        ] {
            p.write("main.typ", &format!("#read({path:?})"));
            let reply = p.compile();
            assert!(!reply.ok, "{path} was readable");
            let text = format!("{:?}", reply.diagnostics);
            assert!(!text.contains("hunter2"));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_cannot_lead_out_of_the_project() {
        let mut p = Project::new("symlink", &[("main.typ", "#read(\"link.txt\")")]);
        std::fs::write(p.dir.join("secret.txt"), "hunter2").unwrap();
        std::os::unix::fs::symlink(p.dir.join("secret.txt"), p.root().join("link.txt")).unwrap();
        assert!(!p.compile().ok);
    }

    /// A junction needs no privilege on Windows, so a cloned folder can hold
    /// one where a symlink could not be created.
    #[cfg(windows)]
    #[test]
    fn a_junction_cannot_lead_out_of_the_project() {
        let mut p = Project::new("junction", &[("main.typ", "#read(\"link/secret.txt\")")]);
        let outside = p.dir.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "hunter2").unwrap();
        let plain = |p: &Path| p.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        let made = std::process::Command::new("cmd")
            .args([
                "/C",
                "mklink",
                "/J",
                &plain(&p.root().join("link")),
                &plain(&outside),
            ])
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        assert!(!p.compile().ok);
    }

    #[test]
    fn names_a_package_it_does_not_have_and_uses_one_it_has() {
        let mut p = Project::new(
            "package",
            &[("main.typ", "#import \"@preview/tiny:1.0.0\": x\n#x")],
        );
        assert_eq!(p.compile().missing, ["@preview/tiny:1.0.0"]);

        let dir = p.dir.join("packages/preview/tiny/1.0.0");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("typst.toml"),
            "[package]\nname = \"tiny\"\nversion = \"1.0.0\"\nentrypoint = \"lib.typ\"",
        )
        .unwrap();
        std::fs::write(dir.join("lib.typ"), "#let x = [from the package]").unwrap();
        let reply = p.compile();
        assert!(reply.ok, "{:?}", reply.diagnostics);
        assert!(reply.missing.is_empty());
    }

    #[test]
    fn a_missing_package_outside_the_registry_is_not_offered_for_download() {
        let mut p = Project::new("local", &[("main.typ", "#import \"@local/mine:1.0.0\": x")]);
        let reply = p.compile();
        assert!(!reply.ok);
        assert!(reply.missing.is_empty());
    }

    #[test]
    fn a_document_cannot_flood_the_app_with_errors() {
        let mut p = Project::new("flood", &[("main.typ", "#panic(\"ž\" * 100000)")]);
        let reply = p.compile();
        assert!(reply.diagnostics[0].message.len() < MAX_TEXT_BYTES + 8);

        p.write(
            "main.typ",
            "#for i in range(3000) { context panic(\"x\" + str(i)) }",
        );
        assert_eq!(p.compile().diagnostics.len(), MAX_ISSUES + 1);

        p.write(
            "main.typ",
            "#for i in range(3000) { context { import \"@preview/p\" + str(i) + \":1.0.0\" as q } }",
        );
        assert_eq!(p.compile().missing.len(), MAX_MISSING);
    }

    #[test]
    fn maps_a_line_to_the_page_and_back() {
        let mut p = Project::new(
            "jump",
            &[(
                "main.typ",
                "#set text(size: 11pt)\n\nFirst paragraph.\n\n#pagebreak()\n\nSecond page text.",
            )],
        );
        let root = p.root();
        assert!(
            p.engine.forward(&root, "main.typ", 3).is_none(),
            "nothing compiled yet"
        );
        assert!(p.compile().ok);

        let Some(Location::Page { page, x, y }) = p.engine.forward(&root, "main.typ", 7) else {
            panic!("line 7 has text");
        };
        assert_eq!(page, 2);
        let back = p.engine.inverse(&root, page, x + 2.0, y - 2.0);
        assert_eq!(
            back,
            Some(Location::Source {
                file: "main.typ".into(),
                line: 7
            })
        );

        // A line of pure markup lands on the nearest text instead of nowhere.
        let near = p.engine.forward(&root, "main.typ", 1);
        assert!(
            matches!(near, Some(Location::Page { page: 1, .. })),
            "{near:?}"
        );
        // Another project's document is never consulted.
        assert!(p.engine.forward(&p.dir, "main.typ", 7).is_none());
    }

    #[test]
    fn maps_lines_of_an_included_file() {
        let mut p = Project::new(
            "included",
            &[
                ("main.typ", "#include \"parts/one.typ\""),
                ("parts/one.typ", "= Included\n\nSome text."),
            ],
        );
        assert!(p.compile().ok);
        let root = p.root();
        let Some(Location::Page { page, x, y }) = p.engine.forward(&root, "parts/one.typ", 3)
        else {
            panic!("the included line has text");
        };
        assert_eq!(
            p.engine.inverse(&root, page, x + 2.0, y - 2.0),
            Some(Location::Source {
                file: "parts/one.typ".into(),
                line: 3
            })
        );
    }

    #[test]
    fn a_failed_compile_keeps_the_previous_pdf() {
        let mut p = Project::new("keep", &[("main.typ", "Good")]);
        assert!(p.compile().ok);
        let before = std::fs::read(p.root().join("main.pdf")).unwrap();
        p.write("main.typ", "#broken");
        assert!(!p.compile().ok);
        assert_eq!(std::fs::read(p.root().join("main.pdf")).unwrap(), before);
    }
}
