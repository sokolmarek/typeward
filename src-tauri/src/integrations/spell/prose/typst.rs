//! Typst: the text nodes of the syntax tree.

use typst_syntax::{SyntaxKind, SyntaxNode};

use super::{BREAK, Context, Glyph, OBJECT, PARAGRAPH, REFERENCE, glyph, is_letter, push_space};

struct Walker<'a> {
    source: &'a [char],
    context: &'a Context<'a>,
    out: Vec<Glyph>,
    /// Footnotes, which are printed elsewhere.
    asides: Vec<Vec<Glyph>>,
    /// Characters passed so far. The tree covers the source without gaps.
    at: usize,
}

pub(super) fn scan(source: &[char], context: &Context) -> Vec<Glyph> {
    let text: String = source.iter().collect();
    let Some(root) = parse(&text) else {
        return Vec::new();
    };
    let mut walker = Walker {
        source,
        context,
        out: Vec::with_capacity(source.len()),
        asides: Vec::new(),
        at: 0,
    };
    walker.markup(&root);
    let mut out = walker.out;
    for aside in walker.asides {
        out.push(glyph(PARAGRAPH, source.len(), source.len()));
        out.extend(aside);
    }
    out
}

/// Levels of a tree that can be walked without running out of stack. The parser
/// itself goes no deeper than 256 into brackets.
const MAX_DEPTH: usize = 1000;

/// The parser calls itself for every `else if` and does not count these calls.
/// No document has nearly as many, whether as code or as a word.
const MAX_ELSE: usize = 2000;

/// The syntax tree of `source`, or nothing when it is too deep to walk. A sum of
/// ten thousand numbers nests as deep, and a stack overflow ends the whole app.
pub fn parse(source: &str) -> Option<SyntaxNode> {
    if source.matches("else").nth(MAX_ELSE).is_some() {
        return None;
    }
    let root = typst_syntax::parse(source);
    let mut deepest = 0;
    let mut ahead = vec![(&root, 1)];
    while let Some((node, depth)) = ahead.pop() {
        deepest = deepest.max(depth);
        ahead.extend(node.children().map(|child| (child, depth + 1)));
    }
    if deepest <= MAX_DEPTH {
        return Some(root);
    }
    // Dropping it recurses just the same. Holding on to every node until its
    // parent is gone leaves each of them nothing to drop but itself.
    let mut nodes = vec![root];
    let mut at = 0;
    while at < nodes.len() {
        let children: Vec<SyntaxNode> = nodes[at].children().cloned().collect();
        nodes.extend(children);
        at += 1;
    }
    nodes.into_iter().for_each(drop);
    None
}

/// Characters of source under `node`.
fn length(node: &SyntaxNode) -> usize {
    let children = node.children();
    if children.len() == 0 {
        node.leaf_text().chars().count()
    } else {
        children.map(length).sum()
    }
}

impl Walker<'_> {
    fn mark(&mut self, ch: char) {
        self.out.push(glyph(ch, self.at, self.at));
    }

    fn skip(&mut self, node: &SyntaxNode) {
        self.at += length(node);
    }

    fn print(&mut self, ch: char, node: &SyntaxNode) {
        let end = self.at + length(node);
        self.out.push(glyph(ch, self.at, end));
        self.at = end;
    }

    fn markup(&mut self, parent: &SyntaxNode) {
        for node in parent.children() {
            match node.kind() {
                SyntaxKind::Text => {
                    for ch in node.leaf_text().chars() {
                        let ch = if ch.is_whitespace() { ' ' } else { ch };
                        self.out.push(glyph(ch, self.at, self.at + 1));
                        self.at += 1;
                    }
                }
                SyntaxKind::Space | SyntaxKind::Parbreak => {
                    self.at =
                        push_space(&mut self.out, self.source, self.at).min(self.at + length(node));
                }
                SyntaxKind::Linebreak => self.print(' ', node),
                SyntaxKind::SmartQuote => {
                    let ch = node.leaf_text().chars().next().unwrap_or('"');
                    self.print(ch, node);
                }
                SyntaxKind::Escape => {
                    let ch = node.leaf_text().chars().nth(1).unwrap_or(' ');
                    // `\u{1F600}` against `\u`
                    let coded = node.leaf_text().contains('{');
                    self.print(if coded { OBJECT } else { ch }, node);
                }
                SyntaxKind::Shorthand => match node.leaf_text().as_str() {
                    "-?" => self.hyphenation_hint(node),
                    "~" => self.print(' ', node),
                    "..." => self.print('…', node),
                    "---" => self.print('—', node),
                    _ => self.print('–', node),
                },
                SyntaxKind::Strong | SyntaxKind::Emph => self.markup(node),
                SyntaxKind::Heading
                | SyntaxKind::ListItem
                | SyntaxKind::EnumItem
                | SyntaxKind::TermItem => {
                    self.mark(PARAGRAPH);
                    self.markup(node);
                    self.mark(PARAGRAPH);
                }
                // The part of `/ Term: description` and of the items above
                // that holds their text.
                SyntaxKind::Markup => self.markup(node),
                SyntaxKind::Equation | SyntaxKind::Raw => self.print(OBJECT, node),
                SyntaxKind::Ref | SyntaxKind::Link => {
                    self.mark(REFERENCE);
                    self.code(node);
                }
                SyntaxKind::Star
                | SyntaxKind::Underscore
                | SyntaxKind::HeadingMarker
                | SyntaxKind::ListMarker
                | SyntaxKind::EnumMarker
                | SyntaxKind::TermMarker
                | SyntaxKind::LineComment
                | SyntaxKind::BlockComment
                | SyntaxKind::Label
                | SyntaxKind::Colon
                | SyntaxKind::Shebang
                | SyntaxKind::Error => self.skip(node),
                SyntaxKind::Hash => self.skip(node),
                SyntaxKind::FuncCall if is_text_style(node) => self.code(node),
                kind => {
                    // `#name` and `#cite(<key>)` print something of their own.
                    let before = self.out.len();
                    let asides = self.asides.len();
                    self.mark(BREAK);
                    self.code(node);
                    let silent = matches!(
                        kind,
                        SyntaxKind::SetRule
                            | SyntaxKind::ShowRule
                            | SyntaxKind::LetBinding
                            | SyntaxKind::ModuleImport
                            | SyntaxKind::Semicolon
                    );
                    if !silent && self.out.len() == before + 1 && self.asides.len() == asides {
                        self.out[before].ch = REFERENCE;
                    } else {
                        self.mark(BREAK);
                    }
                }
            }
        }
    }

    /// `-?` in the middle of a word.
    fn hyphenation_hint(&mut self, node: &SyntaxNode) {
        let end = self.at + length(node);
        if let Some(last) = self.out.last_mut()
            && last.end as usize == self.at
            && is_letter(last.ch)
        {
            last.end = end as u32;
        }
        self.at = end;
    }

    /// Code holds prose in its content blocks only.
    fn code(&mut self, node: &SyntaxNode) {
        if node.children().len() == 0 || node.kind() == SyntaxKind::Equation {
            return self.skip(node);
        }
        if let Some(tag) = language_argument(node)
            && !self.context.covers(&tag)
        {
            return self.skip(node);
        }
        if node.kind() != SyntaxKind::FuncCall {
            return self.content(node, Some(PARAGRAPH));
        }
        for child in node.children() {
            if child.kind() != SyntaxKind::Args {
                self.code(child);
            } else if callee(node) == "footnote" {
                let around = std::mem::take(&mut self.out);
                self.content(child, Some(PARAGRAPH));
                let aside = std::mem::replace(&mut self.out, around);
                self.asides.push(aside);
            } else {
                self.content(child, (!is_text_style(node)).then_some(BREAK));
            }
        }
    }

    /// The content blocks among the children of `node`. What `trailing` puts
    /// around the `[text]` in `#name[text]` depends on the call. The one in
    /// `#name(caption: [text])` always stands for itself.
    fn content(&mut self, node: &SyntaxNode, trailing: Option<char>) {
        let mut in_parentheses = false;
        for child in node.children() {
            match child.kind() {
                SyntaxKind::LeftParen => in_parentheses = true,
                SyntaxKind::RightParen => in_parentheses = false,
                _ => {}
            }
            if child.kind() != SyntaxKind::ContentBlock {
                self.code(child);
                continue;
            }
            let mark = if in_parentheses {
                Some(PARAGRAPH)
            } else {
                trailing
            };
            if let Some(mark) = mark {
                self.mark(mark);
            }
            for part in child.children() {
                if part.kind() == SyntaxKind::Markup {
                    self.markup(part);
                } else {
                    self.skip(part);
                }
            }
            if let Some(mark) = mark {
                self.mark(mark);
            }
        }
    }
}

/// The name of the function a call goes to, if it is a plain one.
fn callee(call: &SyntaxNode) -> &str {
    call.children()
        .next()
        .map_or("", |n| n.leaf_text().as_str())
}

/// Functions that only change how their text looks. A word may go on after one,
/// as in `#smallcaps[T]ypst`.
fn is_text_style(call: &SyntaxNode) -> bool {
    matches!(
        callee(call),
        "emph"
            | "strong"
            | "text"
            | "smallcaps"
            | "underline"
            | "overline"
            | "strike"
            | "highlight"
            | "super"
            | "sub"
            | "upper"
            | "lower"
    )
}

/// The language of a call such as `text(lang: "de")[...]`.
fn language_argument(node: &SyntaxNode) -> Option<String> {
    if node.kind() != SyntaxKind::FuncCall {
        return None;
    }
    let args = node.children().find(|n| n.kind() == SyntaxKind::Args)?;
    // Without content of its own the call only sets something.
    args.children()
        .find(|n| n.kind() == SyntaxKind::ContentBlock)?;
    super::super::languages::typst_language(args)
}

#[cfg(test)]
mod tests {
    use super::super::Syntax;
    use super::super::tests::{printed, sources_of, words_in};

    fn words(source: &str) -> Vec<String> {
        words_in(source, Syntax::Typst, &["cs"])
    }

    #[test]
    fn a_chain_of_conditions_too_long_for_the_parser_is_left_alone() {
        let chain = |n: usize| format!("#{}{{}}", "if a {} else ".repeat(n));
        assert!(super::parse(&chain(50)).is_some());
        assert!(super::parse(&chain(50_000)).is_none());
    }

    #[test]
    fn the_longest_chain_that_is_parsed_fits_the_stack_of_a_worker_thread() {
        let source = format!("#{}{{}}", "if a {} else ".repeat(super::MAX_ELSE));
        std::thread::Builder::new()
            .stack_size(2 * 1024 * 1024)
            .spawn(move || drop(super::parse(&source)))
            .unwrap()
            .join()
            .unwrap();
    }

    #[test]
    fn reads_headings_lists_captions_and_footnotes() {
        assert_eq!(
            words(
                "= Úvod do práce\n\n- první položka\n+ druhá\n/ Pojem: vysvětlení\n
Věta#footnote[Poznámka pod čarou.] a *tučně* i _kurzívou_ #emph[důraz].\n
#figure(image(\"graf vysledku.png\"), caption: [Popis obrázku])"
            ),
            [
                "Úvod",
                "do",
                "práce",
                "první",
                "položka",
                "druhá",
                "Pojem",
                "vysvětlení",
                "Věta",
                "tučně",
                "kurzívou",
                "důraz",
                "Popis",
                "obrázku",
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
                "= A title\n\nTwo  _words_#footnote[A note\nof two lines.], see @knuth.  // comment\n\
                 It is \"quoted\"---and so on; $x$ is #strong[one] #name.\n#set text(size: 11pt)\n\n- First one\n\
                 #figure(image(\"a.png\"), caption: [A caption])",
                Syntax::Typst
            ),
            [
                "A title",
                "Two words, see *. It is \"quoted\"—and so on; * is one *.",
                "First one",
                "A caption",
                "A note of two lines.",
            ]
        );
    }

    #[test]
    fn skips_code_math_raw_references_and_comments() {
        assert_eq!(
            words(
                "#set text(font: \"New Computer Modern\", lang: \"cs\")\n#let pocet = 3\n
Text $x + \"nic\"$ `kod tady` @novak2020 <znacka> // komentář sem\n
```rust\nfn chyba() {}\n```\n#lorem(20) https://example.com/cesta /* další */ konec"
            ),
            ["Text", "konec"]
        );
    }

    #[test]
    fn words_point_at_the_source() {
        assert_eq!(
            sources_of("Žlutý #strong[kůň] nej-?lepší", Syntax::Typst, &["cs"]),
            ["Žlutý", "kůň", "nej-?lepší"]
        );
        assert_eq!(words("nej-?lepší"), ["nejlepší"]);
    }

    #[test]
    fn a_word_beside_a_formula_or_torn_by_markup_is_left_alone() {
        assert_eq!(words("$n$-tý #strong[s]lovo $i$tého dobře"), ["dobře"]);
    }

    #[test]
    fn text_in_a_language_the_project_does_not_use_is_left_out() {
        let source = "slovo #text(lang: \"de\")[Deutscher Satz] konec";
        assert_eq!(words(source), ["slovo", "konec"]);
        assert_eq!(
            words_in(source, Syntax::Typst, &["cs", "de"]),
            ["slovo", "Deutscher", "Satz", "konec"]
        );
    }

    #[test]
    fn a_tree_too_deep_to_walk_is_left_alone() {
        // The parser stops at nested brackets, but not at these: every `+` and
        // every call wraps all of the expression before it.
        for code in ["+1".repeat(50_000), ".a()".repeat(50_000)] {
            let source = format!("#(1{code}) slovo");
            assert_eq!(words(&source), Vec::<String>::new());
            assert!(super::super::super::languages::typst_languages(&source).is_empty());
        }
        let short = format!("#(1{}) slovo", "+1".repeat(100));
        assert_eq!(words(&short), ["slovo"]);
    }

    #[test]
    fn unfinished_input_never_panics() {
        for source in [
            "#",
            "#(",
            "#for ",
            "#(.$#$$$. ",
            "=#{m\"\".'m\"\"#p#",
            "\\",
            "\\u{",
            "$",
            "*",
            "@",
            "#text(lang: ",
            "#figure(caption: [",
            "~",
            "-?",
            "`",
        ] {
            words(source);
        }
    }
}
