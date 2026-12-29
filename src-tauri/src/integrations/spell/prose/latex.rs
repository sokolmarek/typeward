//! LaTeX: one pass over the characters. Commands print nothing unless they are
//! known to, because a missed typo costs less than a cite key underlined in red.

use super::{BREAK, Context, Glyph, OBJECT, PARAGRAPH, REFERENCE, glyph, is_letter, push_space};

/// How the arguments of a command are read, one entry per `{...}`.
#[derive(Clone, Copy, PartialEq)]
enum Arg {
    /// Not prose: a key, a length, a file name.
    Skip,
    /// Prose that continues the sentence around it.
    Inline,
    /// Prose of its own, such as a heading or a caption.
    Block,
    /// Prose printed elsewhere, such as a footnote. The sentence goes on after it.
    Aside,
}

use Arg::{Aside, Block, Inline, Skip};

/// Arguments of the commands whose text is prose. `None` for all others.
fn prose_arguments(name: &str) -> Option<&'static [Arg]> {
    Some(match name {
        "textbf" | "textit" | "emph" | "textsc" | "textsf" | "textsl" | "textrm" | "textmd"
        | "textup" | "textnormal" | "textsuperscript" | "textsubscript" | "underline" | "uline"
        | "uuline" | "uwave" | "sout" | "text" | "mbox" | "hbox" | "fbox" | "makebox"
        | "framebox" | "enquote" | "uv" | "qq" | "MakeUppercase" | "MakeLowercase"
        | "uppercase" | "lowercase" | "hl" | "ul" | "so" | "caps" | "st" | "alert"
        | "structure" | "centerline" | "makecell" | "thead" | "shortstack" | "textquote"
        | "hyperref" | "underbar" | "textlf" => &[Inline],
        "textcolor" | "colorbox" | "href" | "hyperlink" | "hypertarget" | "parbox" | "raisebox"
        | "scalebox" | "rotatebox" | "adjustbox" | "foreignlanguage" => &[Skip, Inline],
        "resizebox" | "fcolorbox" | "multirow" => &[Skip, Skip, Inline],
        "multicolumn" => &[Skip, Skip, Block],
        "part" | "chapter" | "section" | "subsection" | "subsubsection" | "paragraph"
        | "subparagraph" | "addpart" | "addchap" | "addsec" | "minisec" | "title" | "subtitle"
        | "shorttitle" | "caption" | "subcaption" | "legend" | "abstract" | "dedication"
        | "frametitle" | "framesubtitle" | "epigraph" => &[Block],
        "captionof" => &[Skip, Block],
        "addcontentsline" => &[Skip, Skip, Block],
        "markboth" => &[Block, Block],
        "markright" => &[Block],
        "footnote" | "footnotetext" | "thanks" | "marginpar" | "marginnote" | "sidenote"
        | "endnote" | "todo" => &[Aside],
        _ => return None,
    })
}

/// What a command without prose leaves in the text.
fn trace(name: &str) -> char {
    match name {
        "texttt" | "ensuremath" | "TeX" | "LaTeX" | "LaTeXe" | "BibTeX" => OBJECT,
        _ if is_address_command(name) => OBJECT,
        "label" | "index" | "glsadd" | "nocite" | "vspace" | "noindent" | "indent"
        | "centering" | "raggedright" | "raggedleft" | "newpage" | "clearpage"
        | "cleardoublepage" | "pagebreak" | "nopagebreak" | "linebreak" | "nolinebreak"
        | "bigskip" | "medskip" | "smallskip" | "vfill" | "tiny" | "scriptsize"
        | "footnotesize" | "small" | "normalsize" | "large" | "Large" | "LARGE" | "huge"
        | "Huge" | "bfseries" | "itshape" | "slshape" | "scshape" | "upshape" | "mdseries"
        | "rmfamily" | "sffamily" | "ttfamily" | "normalfont" | "bf" | "it" | "em" | "sc"
        | "sf" | "sl" | "rm" | "tt" | "selectlanguage" | "color" | "setlength" | "addtolength"
        | "setcounter" | "addtocounter" | "phantomsection" | "protect" | "relax"
        | "ignorespaces" | "footnotemark" | "allowbreak" | "maketitle" | "tableofcontents"
        | "input" | "include" | "includegraphics" | "hline" | "cline" | "toprule" | "midrule"
        | "cmidrule" | "bottomrule" => BREAK,
        _ => REFERENCE,
    }
}

/// Commands whose arguments can look like a sentence and are none.
fn never_prose(name: &str) -> bool {
    // \cite, \textcite, \parencites, \nocite, \citeauthor and every other of the
    // dozens that bibliography packages define.
    name.contains("cite")
        || name.ends_with("ref")
        || is_address_command(name)
        || matches!(
            name,
            "label"
                | "tag"
                | "index"
                | "input"
                | "include"
                | "includegraphics"
                | "usepackage"
                | "RequirePackage"
                | "documentclass"
                | "bibliography"
                | "addbibresource"
                | "graphicspath"
                | "author"
                | "authors"
                | "affil"
                | "affiliation"
                | "institute"
                | "address"
                | "email"
                | "date"
                | "newcommand"
                | "renewcommand"
                | "providecommand"
                | "newenvironment"
                | "renewenvironment"
                | "NewDocumentCommand"
                | "RenewDocumentCommand"
                | "NewDocumentEnvironment"
                | "DeclareMathOperator"
                | "DeclareRobustCommand"
                | "newtheorem"
                | "fontspec"
                | "setmainfont"
                | "newfontfamily"
                | "setsansfont"
                | "setmonofont"
                | "titleformat"
                | "hypersetup"
                | "tikzset"
                | "tikzstyle"
                | "lstset"
                | "tikz"
                | "pgfplotsset"
                | "newacronym"
                | "newglossaryentry"
                | "hyphenation"
                | "ensuremath"
                | "texttt"
                | "PackageWarning"
                | "typeout"
        )
}

/// Their argument is taken literally, so a `%` in it starts no comment.
fn is_address_command(name: &str) -> bool {
    matches!(name, "url" | "path" | "nolinkurl")
}

fn is_verbatim(name: &str) -> bool {
    matches!(
        name,
        "verbatim"
            | "Verbatim"
            | "BVerbatim"
            | "LVerbatim"
            | "SaveVerbatim"
            | "alltt"
            | "lstlisting"
            | "minted"
            | "comment"
            | "filecontents"
            | "luacode"
            | "pycode"
            | "sagesilent"
            | "asy"
            | "gnuplot"
    )
}

/// Environments whose whole content is something else than prose, but still
/// ordinary TeX: formulas, drawings, pseudocode, and the reference list with
/// its names and foreign titles.
fn is_not_prose(name: &str) -> bool {
    matches!(
        name,
        "equation"
            | "align"
            | "gather"
            | "multline"
            | "flalign"
            | "alignat"
            | "xalignat"
            | "eqnarray"
            | "math"
            | "displaymath"
            | "dmath"
            | "IEEEeqnarray"
            | "array"
            | "tikzpicture"
            | "tikzcd"
            | "pgfpicture"
            | "circuitikz"
            | "forest"
            | "axis"
            | "picture"
            | "algorithmic"
            | "algpseudocode"
            | "thebibliography"
    )
}

fn is_table(name: &str) -> bool {
    matches!(
        name,
        "tabular"
            | "tabularx"
            | "tabulary"
            | "longtable"
            | "xltabular"
            | "supertabular"
            | "tblr"
            | "longtblr"
    )
}

/// The `{...}` arguments that follow `\begin{name}`.
fn environment_arguments(name: &str) -> &'static [Arg] {
    match name {
        "tabular" | "longtable" | "supertabular" | "minipage" | "multicols" | "spacing"
        | "adjustwidth" | "adjustbox" | "otherlanguage" | "list" | "tblr" | "tabbing"
        | "columns" | "column" | "subfigure" | "subtable" | "sidewaystable" | "scope" => {
            &[Skip, Skip]
        }
        "tabularx" | "tabulary" | "wrapfigure" | "wraptable" | "floatingfigure" => {
            &[Skip, Skip, Skip, Skip]
        }
        "frame" | "block" | "alertblock" | "exampleblock" => &[Block, Block],
        _ => &[],
    }
}

/// The accents, as the combining mark each one puts on its letter.
fn accent(name: char) -> Option<char> {
    Some(match name {
        '`' => '\u{300}',
        '\'' => '\u{301}',
        '^' => '\u{302}',
        '~' => '\u{303}',
        '=' => '\u{304}',
        'u' => '\u{306}',
        '.' => '\u{307}',
        '"' => '\u{308}',
        'r' => '\u{30A}',
        'H' => '\u{30B}',
        'v' => '\u{30C}',
        'd' => '\u{323}',
        'c' => '\u{327}',
        'k' => '\u{328}',
        'b' => '\u{331}',
        _ => return None,
    })
}

fn special_letter(name: &str) -> Option<char> {
    Some(match name {
        "ss" => 'ß',
        "SS" => 'ẞ',
        "ae" => 'æ',
        "AE" => 'Æ',
        "oe" => 'œ',
        "OE" => 'Œ',
        "aa" => 'å',
        "AA" => 'Å',
        "o" => 'ø',
        "O" => 'Ø',
        "l" => 'ł',
        "L" => 'Ł',
        "i" => 'ı',
        "j" => 'ȷ',
        "dh" => 'ð',
        "DH" => 'Ð',
        "th" => 'þ',
        "TH" => 'Þ',
        "dj" => 'đ',
        "DJ" => 'Đ',
        "ng" => 'ŋ',
        "NG" => 'Ŋ',
        _ => return None,
    })
}

#[derive(Clone, Copy)]
enum Close {
    Mark(char),
    /// Ends the text of a `[...]`, which is not printed itself.
    Bracket,
    Aside,
}

/// Bounds the search for a `]` that may never come.
const LONGEST_OPTIONAL: usize = 5000;

struct Scanner<'a> {
    src: &'a [char],
    context: &'a Context<'a>,
    german: bool,
    dutch: bool,
    out: Vec<Glyph>,
    at: usize,
    /// For every `{` the place of its `}`, 0 where there is none.
    closing: Vec<u32>,
    /// What to do where an argument ends, the innermost one last.
    pending: Vec<(usize, Close)>,
    /// The text around the footnote being read, and the footnotes read so far.
    outer: Vec<Vec<Glyph>>,
    asides: Vec<Vec<Glyph>>,
    /// How many tables are open here. In one, `\\` ends a row.
    tables: usize,
    /// Up to here nothing is printed (the preamble), unless it is before `shown`
    /// (the argument of a title command in it).
    hidden: usize,
    shown: usize,
}

pub(super) fn scan(source: &[char], context: &Context) -> Vec<Glyph> {
    let mut scanner = Scanner {
        src: source,
        context,
        german: context.uses("de"),
        dutch: context.uses("nl"),
        out: Vec::with_capacity(source.len()),
        at: 0,
        closing: Vec::new(),
        pending: Vec::new(),
        outer: Vec::new(),
        asides: Vec::new(),
        tables: 0,
        hidden: 0,
        shown: 0,
    };
    scanner.match_braces();
    scanner.run();
    scanner.close(usize::MAX);
    let mut out = scanner.out;
    for aside in scanner.asides {
        out.push(glyph(PARAGRAPH, source.len(), source.len()));
        out.extend(aside);
    }
    out
}

impl Scanner<'_> {
    /// Pair the braces up in one pass, so that no input can make the scan look
    /// for the same end over and over. Finds the end of the preamble on the way.
    fn match_braces(&mut self) {
        self.closing = vec![0; self.src.len()];
        let mut open = Vec::new();
        let mut at = 0;
        // Behind it no address can end, so none is searched to the end.
        let last_close = self.src.iter().rposition(|c| *c == '}').unwrap_or(0);
        while at < self.src.len() {
            match self.src[at] {
                '\\' => {
                    if let Some(name) = self.environment_at(at, "begin") {
                        if is_verbatim(&name) {
                            at = self.end_of_environment(at, &name);
                            continue;
                        }
                        if name == "document" {
                            self.hidden = at;
                        }
                    }
                    let name = self.command_name(at + 1);
                    let end = at + 1 + name.chars().count();
                    if (is_address_command(&name) || name == "href")
                        && end < last_close
                        && self.src.get(end) == Some(&'{')
                        && let Some(len) = self.src[end..].iter().position(|c| *c == '}')
                    {
                        self.closing[end] = (end + len) as u32;
                        at = end + len + 1;
                        continue;
                    }
                    at += 2;
                }
                '%' => at = self.line_end(at),
                '{' => {
                    open.push(at);
                    at += 1;
                }
                '}' => {
                    if let Some(start) = open.pop() {
                        self.closing[start] = at as u32;
                    }
                    at += 1;
                }
                _ => at += 1,
            }
        }
    }

    fn run(&mut self) {
        while self.at < self.src.len() {
            self.close(self.at);
            let at = self.at;
            if at >= self.src.len() {
                break;
            }
            match self.src[at] {
                '\\' => self.command(),
                '%' => {
                    // The comment takes the line break and the indentation of
                    // the next line with it, so a word can continue there.
                    self.at = (self.line_end(at) + 1).min(self.src.len());
                    while matches!(self.peek(0), Some(' ' | '\t')) {
                        self.at += 1;
                    }
                    if self.peek(0) == Some('\n') {
                        self.emit(PARAGRAPH, self.at, self.at);
                    }
                }
                '$' => self.dollar_math(),
                '{' => {
                    if !self.braced_letter() {
                        self.at += 1;
                    }
                }
                '}' => self.at += 1,
                '~' => self.print(' ', 1),
                // The next cell of a table does not continue this one.
                '&' => self.print(PARAGRAPH, 1),
                '"' => self.quote(),
                '-' if self.starts_with(at, "---") => self.print('—', 3),
                '-' if self.starts_with(at, "--") => self.print('–', 2),
                '`' if self.starts_with(at, "``") => self.print('“', 2),
                '`' => self.print('‘', 1),
                '\'' if self.starts_with(at, "''") => self.print('”', 2),
                '#' => {
                    let mut end = at + 1;
                    while matches!(self.src.get(end), Some(c) if *c == '#' || c.is_ascii_digit()) {
                        end += 1;
                    }
                    self.print(OBJECT, end - at);
                }
                c if c.is_whitespace() => {
                    let before = self.out.len();
                    self.at = push_space(&mut self.out, self.src, at);
                    if !self.is_visible(at) {
                        self.out.truncate(before);
                    }
                }
                c => self.print(c, 1),
            }
        }
    }

    /// Finish the arguments that end before `at`.
    fn close(&mut self, at: usize) {
        while let Some((end, close)) = self.pending.last().copied()
            && end <= at
        {
            self.pending.pop();
            match close {
                Close::Mark(mark) => self.out.push(glyph(mark, end, end)),
                Close::Bracket => {
                    self.out.push(glyph(PARAGRAPH, end, end));
                    self.at += 1;
                }
                Close::Aside => {
                    let around = self.outer.pop().unwrap_or_default();
                    self.asides.push(std::mem::replace(&mut self.out, around));
                }
            }
        }
    }

    fn peek(&self, ahead: usize) -> Option<char> {
        self.src.get(self.at + ahead).copied()
    }

    fn is_visible(&self, at: usize) -> bool {
        at >= self.hidden || at < self.shown
    }

    fn emit(&mut self, ch: char, start: usize, end: usize) {
        if self.is_visible(start) {
            self.out.push(glyph(ch, start, end));
        }
    }

    /// Start a piece of text here that `mark` sets apart, and that ends at `end`.
    fn open(&mut self, mark: char, end: usize) {
        if self.is_visible(self.at) {
            self.out.push(glyph(mark, self.at, self.at));
            self.pending.push((end, Close::Mark(mark)));
        }
    }

    /// Print `ch` for the next `len` characters of the source.
    fn print(&mut self, ch: char, len: usize) {
        self.emit(ch, self.at, self.at + len);
        self.at += len;
    }

    /// Leave out the next `len` characters, which stand inside a word without
    /// ending it, such as `\-`.
    fn absorb(&mut self, len: usize) {
        let end = (self.at + len) as u32;
        if let Some(last) = self.out.last_mut()
            && last.end as usize == self.at
        {
            last.end = end;
        }
        self.at = end as usize;
    }

    fn line_end(&self, from: usize) -> usize {
        from + self.src[from..].iter().take_while(|c| **c != '\n').count()
    }

    fn starts_with(&self, at: usize, text: &str) -> bool {
        let mut chars = self.src[at.min(self.src.len())..].iter();
        text.chars().all(|c| chars.next() == Some(&c))
    }

    /// The name in `\begin{name}` or `\end{name}` at `at`, without a star.
    fn environment_at(&self, at: usize, command: &str) -> Option<String> {
        if self.src[at] != '\\' || !self.starts_with(at + 1, command) {
            return None;
        }
        let mut open = at + 1 + command.len();
        while self.src.get(open) == Some(&' ') {
            open += 1;
        }
        if self.src.get(open) != Some(&'{') {
            return None;
        }
        let name: String = self.src[open + 1..]
            .iter()
            .take(40)
            .take_while(|c| **c != '}' && **c != '\n')
            .collect();
        Some(name.trim_end_matches('*').to_string())
    }

    /// The place behind the `\end` that belongs to the `\begin{name}` at `from`.
    fn end_of_environment(&self, from: usize, name: &str) -> usize {
        let mut depth = 0;
        let mut at = from;
        while at < self.src.len() {
            if self.src[at] == '\\' {
                // Verbatim text cannot nest, everything else can.
                if !is_verbatim(name) && self.environment_at(at, "begin").as_deref() == Some(name) {
                    depth += 1;
                } else if self.environment_at(at, "end").as_deref() == Some(name) {
                    depth -= 1;
                    if depth <= 0 {
                        let close = self.src[at..].iter().take_while(|c| **c != '}').count();
                        return (at + close + 1).min(self.src.len());
                    }
                }
                at += 1;
                // `\\end` is a line break followed by a word.
                if self.src.get(at) == Some(&'\\') {
                    at += 1;
                }
            } else {
                at += 1;
            }
        }
        at
    }

    /// `$...$` or `$$...$$`. One that is never closed ends with its paragraph,
    /// or a dollar just typed would turn the rest of the text off.
    fn dollar_math(&mut self) {
        let start = self.at;
        let display = self.peek(1) == Some('$');
        let mut at = start + if display { 2 } else { 1 };
        while at < self.src.len() {
            match self.src[at] {
                '\\' => at += 2,
                '$' => {
                    at += if display { 2 } else { 1 };
                    break;
                }
                '\n' if !display && self.is_blank_line(at + 1) => break,
                _ => at += 1,
            }
        }
        self.print(OBJECT, at.min(self.src.len()) - start);
    }

    fn is_blank_line(&self, at: usize) -> bool {
        self.src[at.min(self.src.len())..]
            .iter()
            .find(|c| **c == '\n' || !c.is_whitespace())
            == Some(&'\n')
    }

    /// `\(...\)` and `\[...\]`.
    fn delimited_math(&mut self, close: char) {
        let start = self.at;
        let mut at = start + 2;
        while at < self.src.len() {
            if self.src[at] == '\\' {
                let next = self.src.get(at + 1);
                at += 2;
                if next == Some(&close) {
                    break;
                }
            } else if self.src[at] == '\n' && self.is_blank_line(at + 1) {
                break;
            } else {
                at += 1;
            }
        }
        self.print(OBJECT, at.min(self.src.len()) - start);
    }

    /// A straight double quote. Babel makes shorthands of it.
    fn quote(&mut self) {
        let after_letter = self
            .out
            .last()
            .is_some_and(|g| is_letter(g.ch) && g.end as usize == self.at);
        let next = self.peek(1);
        let before_letter = self.peek(2).is_some_and(is_letter);
        match next {
            // Dutch prints a hyphen where German only allows a break.
            Some('-') if self.dutch && after_letter => self.print('-', 2),
            // An optional break in a word, with or without a hyphen.
            Some('-' | '"' | '|') if after_letter && before_letter => self.absorb(2),
            // A hard hyphen that still allows breaks, and one that forbids them.
            Some('=' | '~') if after_letter => self.print('-', 2),
            Some('`') => self.print('„', 2),
            Some('\'') => self.print('“', 2),
            Some(c) if self.german && "aouAOUei".contains(c) => {
                let at = self.at;
                self.emit(c, at, at + 2);
                self.emit('\u{308}', at + 2, at + 2);
                self.at += 2;
            }
            Some('s' | 'z') if self.german && after_letter => self.print('ß', 2),
            Some('c' | 'f' | 'l' | 'm' | 'n' | 'p' | 'r' | 't') if self.german && after_letter => {
                self.absorb(1)
            }
            // Some other language's shorthand, such as the Dutch `re"eel`. Neither
            // side of it is a word.
            Some(c) if after_letter && is_letter(c) => self.print(OBJECT, 1),
            _ => self.print('"', 1),
        }
    }

    /// `{\'e}`, `{\ss}`: a group that holds a single letter.
    fn braced_letter(&mut self) -> bool {
        let start = self.at;
        if self.peek(1) != Some('\\') {
            return false;
        }
        let Some((letter, mark, end)) = self.letter_command(start + 1) else {
            return false;
        };
        if self.src.get(end) != Some(&'}') {
            return false;
        }
        self.print_letter(letter, mark, end + 1);
        true
    }

    fn print_letter(&mut self, letter: char, mark: Option<char>, end: usize) {
        self.emit(letter, self.at, end);
        if let Some(mark) = mark {
            self.emit(mark, end, end);
        }
        self.at = end;
    }

    /// The letter an accent or a special letter command at `at` prints, the
    /// accent on it, and where the command ends.
    fn letter_command(&self, at: usize) -> Option<(char, Option<char>, usize)> {
        let name = self.command_name(at + 1);
        if let Some(letter) = special_letter(&name) {
            let mut end = at + 1 + name.chars().count();
            if self.starts_with(end, "{}") {
                end += 2;
            } else {
                while self.src.get(end) == Some(&' ') {
                    end += 1;
                }
            }
            return Some((letter, None, end));
        }
        let mut chars = name.chars();
        let mark = chars.next().filter(|_| chars.next().is_none())?;
        let combining = accent(mark)?;
        let mut from = at + 2;
        while self.src.get(from) == Some(&' ') {
            from += 1;
        }
        let braced = self.src.get(from) == Some(&'{');
        if braced {
            from += 1;
        }
        let (letter, mut end) = match *self.src.get(from)? {
            '\\' => {
                let name = self.command_name(from + 1);
                let letter = match special_letter(&name)? {
                    // An accent replaces the dot.
                    'ı' => 'i',
                    'ȷ' => 'j',
                    other => other,
                };
                (letter, from + 1 + name.chars().count())
            }
            c if c.is_alphabetic() => (c, from + 1),
            _ => return None,
        };
        if braced && self.src.get(end) == Some(&'}') {
            end += 1;
        }
        Some((letter, Some(combining), end))
    }

    /// The name of the command whose backslash is right before `at`: a run of
    /// letters, or one other character.
    fn command_name(&self, at: usize) -> String {
        let letters: String = self.src[at.min(self.src.len())..]
            .iter()
            .take_while(|c| c.is_ascii_alphabetic())
            .collect();
        if letters.is_empty() {
            self.src.get(at).map(|c| c.to_string()).unwrap_or_default()
        } else {
            letters
        }
    }

    fn command(&mut self) {
        let start = self.at;
        let name = self.command_name(start + 1);
        if let Some((letter, mark, end)) = self.letter_command(start) {
            self.print_letter(letter, mark, end);
            return;
        }
        let mut chars = name.chars();
        match (chars.next(), chars.next()) {
            (None, _) => self.at += 1,
            (Some(c), None) if !c.is_ascii_alphabetic() => self.control_symbol(c),
            _ => self.control_word(&name),
        }
    }

    fn control_symbol(&mut self, c: char) {
        match c {
            '(' => self.delimited_math(')'),
            '[' => self.delimited_math(']'),
            '-' | '/' => self.absorb(2),
            '!' | '@' => self.at += 2,
            '\\' => {
                self.print(if self.tables > 0 { PARAGRAPH } else { ' ' }, 2);
                if self.peek(0) == Some('*') {
                    self.at += 1;
                }
                self.skip_optional();
            }
            // `\,`, `\ ` and the other spaces. A blank line after a backslash
            // still has to end the paragraph, so the break itself stays.
            '\n' => self.at += 1,
            ',' | ';' | ':' | '>' | ' ' => self.print(' ', 2),
            c => self.print(c, 2),
        }
    }

    fn control_word(&mut self, name: &str) {
        let start = self.at;
        self.at += 1 + name.len();
        match name {
            "begin" => return self.begin(start),
            "end" => {
                let ended = self.environment_at(start, "end");
                self.skip_group();
                self.emit(PARAGRAPH, start, start);
                match ended.as_deref() {
                    Some("document") => self.at = self.src.len(),
                    Some(name) if is_table(name) => self.tables = self.tables.saturating_sub(1),
                    _ => {}
                }
                return;
            }
            "verb" | "lstinline" | "mintinline" => return self.inline_code(name),
            "iffalse" => {
                while self.at < self.src.len() && !self.starts_with(self.at, "\\fi") {
                    self.at += 1;
                }
                return;
            }
            "item" => {
                self.emit(PARAGRAPH, start, start);
                self.optional_prose();
                return;
            }
            "par" => return self.emit(PARAGRAPH, start, start),
            _ => {}
        }
        if self.peek(0) == Some('*') {
            self.at += 1;
        }
        if name == "foreignlanguage" && !self.covers_language_here() {
            self.skip_arguments();
            self.emit(REFERENCE, start, start);
            return;
        }
        match prose_arguments(name) {
            Some([Block, ..]) => return self.heading(name),
            Some(arguments) => {
                self.skip_optional();
                if self.peek(0) != Some('{') {
                    self.emit(BREAK, start, start);
                }
                return self.arguments(arguments);
            }
            None => {}
        }
        // `{}` right after a command that prints something keeps the next
        // letters attached to it.
        if self.starts_with(self.at, "{}") {
            self.at += 2;
            self.emit(OBJECT, start, start);
        } else if never_prose(name) {
            self.skip_arguments();
            self.emit(trace(name), start, start);
        } else if !self.guess_arguments() {
            self.emit(trace(name), start, start);
        }
    }

    /// A heading or a caption, with the short form of it in brackets.
    fn heading(&mut self, name: &str) {
        if let Some(end) = self.group_end(self.after_optional(self.at)) {
            // The one prose there is in a preamble.
            if self.at < self.hidden
                && matches!(name, "title" | "subtitle" | "abstract" | "dedication")
            {
                self.shown = end;
            }
            self.open(PARAGRAPH, end);
        }
        self.optional_prose();
    }

    /// Skip the arguments that are no prose. The scan then simply goes on inside
    /// the braces of the first one that is.
    fn arguments(&mut self, arguments: &[Arg]) {
        for arg in arguments {
            let Some(end) = self.group_end(self.at) else {
                return;
            };
            match arg {
                Skip => {
                    self.at = end;
                    self.skip_optional();
                }
                Block => return self.open(PARAGRAPH, end),
                Inline => return,
                Aside => {
                    if self.is_visible(self.at) {
                        self.out.push(glyph(BREAK, self.at, self.at));
                        self.outer.push(std::mem::take(&mut self.out));
                        self.pending.push((end, Close::Aside));
                    }
                    return;
                }
            }
        }
    }

    /// Arguments of a command nobody here knows. They are read when they look
    /// like a phrase, which keys, file names and options do not. Tells whether
    /// one of them does.
    fn guess_arguments(&mut self) -> bool {
        loop {
            self.skip_optional();
            let Some(end) = self.group_end(self.at) else {
                return false;
            };
            if self.at >= self.hidden && looks_like_prose(&self.src[self.at + 1..end - 1]) {
                self.open(BREAK, end);
                return true;
            }
            self.at = end;
        }
    }

    fn skip_arguments(&mut self) {
        loop {
            self.skip_optional();
            match self.group_end(self.at) {
                Some(end) => self.at = end,
                None => return,
            }
        }
    }

    /// Where the group that opens at `at` ends, behind its brace.
    fn group_end(&self, at: usize) -> Option<usize> {
        if self.src.get(at) != Some(&'{') {
            return None;
        }
        match self.closing[at] {
            0 => None,
            end => Some(end as usize + 1),
        }
    }

    fn skip_group(&mut self) {
        if let Some(end) = self.group_end(self.at) {
            self.at = end;
        }
    }

    /// Where an optional argument at `at` ends, or `at` without one. It has to
    /// close before the paragraph does, so a lone bracket stays a bracket.
    fn after_optional(&self, at: usize) -> usize {
        if self.src.get(at) != Some(&'[') {
            return at;
        }
        let mut end = at + 1;
        let mut depth = 0;
        while end < self.src.len().min(at + LONGEST_OPTIONAL) {
            match self.src[end] {
                '\\' => end += 1,
                '{' => match self.group_end(end) {
                    Some(after) => {
                        end = after;
                        continue;
                    }
                    None => return at,
                },
                '[' => depth += 1,
                ']' if depth == 0 => return end + 1,
                ']' => depth -= 1,
                '\n' if self.is_blank_line(end + 1) => return at,
                _ => {}
            }
            end += 1;
        }
        at
    }

    fn skip_optional(&mut self) {
        loop {
            let end = self.after_optional(self.at);
            if end == self.at {
                return;
            }
            self.at = end;
        }
    }

    /// An optional argument that holds a short title or a label in words. It is
    /// scanned on the spot, because its bracket has no place in `closing`.
    fn optional_prose(&mut self) {
        let end = self.after_optional(self.at);
        if end == self.at {
            return;
        }
        let content = &self.src[self.at + 1..end - 1];
        if content.contains(&'=') {
            self.at = end;
            return;
        }
        if self.is_visible(self.at) {
            self.out.push(glyph(PARAGRAPH, self.at, self.at));
            self.pending.push((end - 1, Close::Bracket));
            self.at += 1;
        } else {
            self.at = end;
        }
    }

    fn covers_language_here(&self) -> bool {
        let Some(end) = self.group_end(self.at) else {
            return true;
        };
        let name: String = self.src[self.at + 1..end - 1].iter().collect();
        crate::integrations::spell::languages::from_babel(name.trim())
            .is_some_and(|tag| self.context.covers(tag))
    }

    fn inline_code(&mut self, name: &str) {
        let start = self.at;
        if self.peek(0) == Some('*') {
            self.at += 1;
        }
        self.skip_optional();
        if name == "mintinline" {
            self.skip_group();
        }
        match self.peek(0) {
            Some('{') => self.skip_group(),
            Some(delimiter) if !delimiter.is_whitespace() => {
                // It ends at its delimiter, or at the latest with the line.
                let code = &self.src[self.at + 1..];
                let len = code.iter().position(|c| *c == delimiter || *c == '\n');
                self.at += 1 + len.unwrap_or(code.len());
                if self.peek(0) == Some(delimiter) {
                    self.at += 1;
                }
            }
            _ => {}
        }
        self.emit(OBJECT, start, start);
    }

    fn begin(&mut self, start: usize) {
        let name = self.environment_at(start, "begin").unwrap_or_default();
        self.emit(PARAGRAPH, start, start);
        if is_verbatim(&name) || is_not_prose(&name) {
            self.at = self.end_of_environment(start, &name);
            return;
        }
        while self.peek(0) == Some(' ') {
            self.at += 1;
        }
        self.skip_group();
        if name == "otherlanguage" && !self.covers_language_here() {
            self.at = self.end_of_environment(start, &name);
            return;
        }
        // `\begin{theorem}[The name of it]`, `\begin{figure}[htb]`
        let options_end = self.after_optional(self.at);
        if options_end > self.at && looks_like_prose(&self.src[self.at + 1..options_end - 1]) {
            self.optional_prose();
            return;
        }
        self.skip_optional();
        if is_table(&name) {
            self.tables += 1;
        }
        match environment_arguments(&name) {
            [] => {
                self.guess_arguments();
            }
            arguments => self.arguments(arguments),
        }
    }
}

/// Whether an argument reads like a phrase: two words next to each other, and
/// nothing that only code has.
fn looks_like_prose(content: &[char]) -> bool {
    let beginning = &content[..content.len().min(500)];
    if beginning.contains(&'=') {
        return false;
    }
    // Letters in the word before, 0 when something else stood there.
    let mut previous = 0;
    for part in beginning.split(|c| c.is_whitespace()) {
        if part.is_empty() {
            continue;
        }
        let code = part.iter().any(|c| matches!(c, '\\' | '_' | '/' | '@'));
        let letters = if code {
            0
        } else {
            part.iter().filter(|c| c.is_alphabetic()).count()
        };
        if letters > 0 && previous > 0 && letters + previous > 2 {
            return true;
        }
        // `arrows, shapes` is a list of names.
        previous = match part.last() {
            Some(',' | ';') => 0,
            _ => letters,
        };
    }
    false
}

#[cfg(test)]
mod tests {
    use super::super::Syntax;
    use super::super::tests::{printed, sources_of, words_in};

    fn words(source: &str) -> Vec<String> {
        words_in(source, Syntax::Latex, &["cs"])
    }

    fn german(source: &str) -> Vec<String> {
        words_in(source, Syntax::Latex, &["de"])
    }

    #[test]
    fn a_hostile_file_takes_no_longer_than_its_size() {
        for (part, end) in [
            (r"\url{", ""),
            (r"\verb||", ""),
            (r"\verb|", ""),
            (r"\x{aa bb ", "}"),
        ] {
            let source = part.repeat(150_000) + &end.repeat(150_000);
            let started = std::time::Instant::now();
            words(&source);
            let took = started.elapsed();
            assert!(took.as_secs() < 10, "{part} took {took:?}");
        }
    }

    #[test]
    fn inline_code_ends_at_its_delimiter_or_with_the_line() {
        assert_eq!(words(r"před \verb|kód| po"), ["před", "po"]);
        assert_eq!(words("před \\verb|kód\npo"), ["před", "po"]);
        assert_eq!(words(r"před \verb|kód"), ["před"]);
    }

    #[test]
    fn reads_headings_captions_footnotes_and_styled_text() {
        assert_eq!(
            words(
                r"\section{Úvod do práce}
\subsection*[Krátce]{Metoda}
\caption{Popis obrázku}
Věta\footnote{Poznámka pod čarou.} pokračuje \textbf{tučně} a \emph{kurzívou}.
\textcolor{red}{červeně} \href{https://example.com/page}{odkaz}"
            ),
            [
                "Úvod",
                "do",
                "práce",
                "Krátce",
                "Metoda",
                "Popis",
                "obrázku",
                "Věta",
                "pokračuje",
                "tučně",
                "kurzívou",
                "červeně",
                "odkaz",
                "Poznámka",
                "pod",
                "čarou"
            ]
        );
    }

    #[test]
    fn prints_what_a_reader_sees() {
        assert_eq!(
            printed(
                r"\section[Short]{A long title}
Two  \label{x} \emph{words}\footnote{A note
  of two lines.}, see \cite[p.~3]{knuth}.\index{word}  % comment
It is ``quoted''---and so on; $x$ is \mbox{one}.
\begin{itemize}
  \item First one
\end{itemize}",
                Syntax::Latex
            ),
            [
                "Short",
                "A long title",
                "Two words, see *. It is “quoted”—and so on; * is one.",
                "First one",
                "A note of two lines.",
            ]
        );
    }

    #[test]
    fn skips_keys_file_names_and_options() {
        assert_eq!(
            words(
                r"\label{sec:uvod}\ref{fig:graf} \cite[viz][str. 12]{novak2020, svoboda} \textcite{dvorak}
\includegraphics[width=0.5\textwidth]{obrazky/graf jedna}
\input{kapitoly/uvod}\usepackage[czech]{babel}\bibliography{literatura}
\gls{zkratka}\url{https://example.com/nejaka%20cesta}\vspace{2cm}\color{modra} konec"
            ),
            ["konec"]
        );
    }

    #[test]
    fn skips_math_verbatim_and_comments() {
        assert_eq!(
            words(
                r"před $\mathrm{sin} abc$ \(def ghi\) \[jkl mno\] $$pqr$$ mezi
\begin{align*} vzorec &= nic \\ \text{jen když} \end{align*}
\begin{verbatim}
int main() { return chyba; }
\end{verbatim}
\begin{tikzpicture}\node {uzel textu};\end{tikzpicture}
\verb|kod tady| \lstinline{dalsi kod}
% komentář se nečte
za\% tím"
            ),
            ["před", "mezi", "za", "tím"]
        );
    }

    #[test]
    fn an_open_dollar_ends_with_its_paragraph() {
        assert_eq!(
            words("cena $x a dále\n\nnový odstavec"),
            ["cena", "nový", "odstavec"]
        );
    }

    #[test]
    fn accent_commands_become_letters() {
        assert_eq!(
            words(
                r#"\v{C}esk\'a \v cesta p\v{r}\'{\i}li\v s {\'e}t{\'e} Schr\"odinger Stra\ss e \L{}\'od\'z fa\c{c}ade na\"{\i}ve"#
            ),
            [
                "Česká",
                "česta",
                "příliš",
                "été",
                "Schrödinger",
                "Straße",
                "Łódź",
                "façade",
                "naïve"
            ]
        );
    }

    #[test]
    fn a_word_with_accent_commands_points_at_all_of_them() {
        assert_eq!(
            sources_of(r"je \v{c}lov\v{e}k a caf{\'e}", Syntax::Latex, &["cs"]),
            ["je", r"\v{c}lov\v{e}k", r"caf{\'e}"]
        );
    }

    #[test]
    fn german_shorthands_are_letters_in_german_only() {
        assert_eq!(
            german(r#"Stra"se "Uber gr"o"ser Zucker"-raffinerie Schiff"|fahrt"#),
            [
                "Straße",
                "Über",
                "größer",
                "Zuckerraffinerie",
                "Schifffahrt"
            ]
        );
        assert_eq!(words(r#"řekl "ahoj" a "Ota""#), ["řekl", "ahoj", "Ota"]);
    }

    #[test]
    fn shorthands_of_other_languages_do_not_leave_half_a_word() {
        let dutch = |source| words_in(source, Syntax::Latex, &["nl"]);
        assert_eq!(dutch(r#"ge"interesseerd in re"eel werk"#), ["in", "werk"]);
        assert_eq!(
            dutch(r#"auto"-ongeluk zee"-egel"#),
            ["auto-ongeluk", "zee-egel"]
        );
        assert_eq!(dutch(r#"zei "ja" en "nee"."#), ["zei", "ja", "en", "nee"]);
    }

    #[test]
    fn table_cells_and_rows_stand_for_themselves() {
        assert_eq!(
            printed(
                r"\begin{tabular}{ll} Yes & Yes \\ \hline Yes & no\\[2mm] no \\ no & a \end{tabular}
A line\\ and its end.",
                Syntax::Latex
            ),
            [
                "Yes",
                "Yes",
                "Yes",
                "no",
                "no",
                "no",
                "a",
                "A line and its end."
            ]
        );
    }

    #[test]
    fn a_word_beside_a_formula_or_torn_by_markup_is_left_alone() {
        assert_eq!(
            words(r"$n$-tý $i$tého \textbf{s}lovo \LaTeX{}ový dobře"),
            ["dobře"]
        );
    }

    #[test]
    fn hyphenation_hints_do_not_split_a_word() {
        assert_eq!(
            sources_of(r"nej\-lep\-ší", Syntax::Latex, &["cs"]),
            [r"nej\-lep\-ší"]
        );
        assert_eq!(words(r"nej\-lep\-ší"), ["nejlepší"]);
    }

    #[test]
    fn only_the_title_counts_in_the_preamble() {
        assert_eq!(
            words(
                r"\documentclass[12pt]{article}
\usepackage{fontspec} \setmainfont{Latin Modern Roman}
nějaký text \newcommand{\pojem}[1]{hodně slov tady #1}
\title{Název práce}
\author{Jan Novák}
\begin{document}
\maketitle
Text práce.
\end{document}
za koncem"
            ),
            ["Název", "práce", "Text", "práce"]
        );
    }

    #[test]
    fn environment_arguments_are_not_text() {
        assert_eq!(
            words(
                r"\begin{tabular}{lll} buňka & druhá \\[2mm] třetí \end{tabular}
\begin{figure}[htb]\centering\end{figure}
\begin{minipage}[t]{0.5\textwidth} uvnitř \end{minipage}
\begin{theorem}[Věta o jednoznačnosti] tvrzení \end{theorem}
\begin{frame}{Název snímku} obsah \end{frame}"
            ),
            [
                "buňka",
                "druhá",
                "třetí",
                "uvnitř",
                "Věta",
                "jednoznačnosti",
                "tvrzení",
                "Název",
                "snímku",
                "obsah"
            ]
        );
    }

    #[test]
    fn own_macros_are_read_when_they_hold_a_phrase() {
        assert_eq!(
            words(
                r"\zvyrazni{celá věta uvnitř} \klic{jedno} \nastav{barva=modra tmava} \knihovny{sipky, tvary}"
            ),
            ["celá", "věta", "uvnitř"]
        );
    }

    #[test]
    fn text_in_a_language_the_project_does_not_use_is_left_out() {
        let source = r"slovo \foreignlanguage{german}{Deutscher Satz} dál \begin{otherlanguage}{english}An English part.\end{otherlanguage} konec";
        assert_eq!(words(source), ["slovo", "dál", "konec"]);
        assert_eq!(
            words_in(source, Syntax::Latex, &["cs", "en"]),
            ["slovo", "dál", "An", "English", "part", "konec"]
        );
    }

    #[test]
    fn unfinished_input_never_panics() {
        for source in [
            "\\",
            "\\v",
            "\\v{",
            "\\begin",
            "\\begin{",
            "\\begin{verbatim",
            "$",
            "$$",
            "\\(",
            "\\[",
            "\\verb",
            "\\verb|",
            "\\foreignlanguage",
            "\\foreignlanguage{",
            "{\\'",
            "\"",
            "a\"",
            "\\section[",
            "\\section[a",
            "\\item[",
            "%",
            "#",
            "\\textcolor{red}",
            "\\\\[",
            "\\begin{tabular}",
            "}",
            "{",
            "\\iffalse",
            "\\end",
            "\\'{}",
            "\\lstinline[",
        ] {
            words(source);
            german(source);
        }
    }

    #[test]
    fn hostile_nesting_stays_fast() {
        let start = std::time::Instant::now();
        let nested = |open: &str, inside: &str, close: &str| {
            format!("{}{inside}{}", open.repeat(20_000), close.repeat(20_000))
        };
        words(&nested("\\a{x y ", "", ""));
        words(&nested("\\a{", "dvě slova", "}"));
        words(&nested("\\a[", "dvě slova", "]"));
        words(&nested("\\textbf{", "dvě slova", "}"));
        words(&"\\begin{a}".repeat(20_000));
        words(&"\\begin{equation}".repeat(3_000));
        words(&"$".repeat(60_000));
        assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
    }
}
