//! Markdown: the text events of the parser, which carry their source ranges.

use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};

use super::{BREAK, Glyph, OBJECT, PARAGRAPH, glyph};

pub(super) fn scan(source: &[char]) -> Vec<Glyph> {
    let text: String = source.iter().collect();
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_MATH
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS;

    // The parser counts bytes. Its events come in source order, so one walk
    // over the characters is enough to translate them.
    let mut chars = text.char_indices().map(|(byte, _)| byte).peekable();
    let mut passed = 0;
    let mut position = |byte: usize| {
        while chars.next_if(|b| *b < byte).is_some() {
            passed += 1;
        }
        passed
    };

    let mut out = Vec::with_capacity(source.len());
    let mut in_code = false;
    for (event, range) in Parser::new_ext(&text, options).into_offset_iter() {
        match event {
            Event::Start(Tag::CodeBlock(_) | Tag::MetadataBlock(_)) => in_code = true,
            Event::End(TagEnd::CodeBlock | TagEnd::MetadataBlock(_)) => in_code = false,
            Event::Text(content) if !in_code => {
                let start = position(range.start);
                if text[range.clone()] == *content {
                    for (index, ch) in content.chars().enumerate() {
                        out.push(glyph(ch, start + index, start + index + 1));
                    }
                } else {
                    // An entity such as `&amp;`.
                    out.push(glyph(OBJECT, start, position(range.end)));
                }
            }
            Event::Code(_)
            | Event::InlineMath(_)
            | Event::DisplayMath(_)
            | Event::InlineHtml(_) => {
                let start = position(range.start);
                out.push(glyph(OBJECT, start, start));
            }
            Event::SoftBreak | Event::HardBreak => {
                let start = position(range.start);
                out.push(glyph(' ', start, position(range.end)));
            }
            Event::FootnoteReference(_) => {
                let start = position(range.start);
                out.push(glyph(BREAK, start, start));
            }
            Event::End(
                TagEnd::Paragraph
                | TagEnd::Heading(_)
                | TagEnd::Item
                | TagEnd::TableCell
                | TagEnd::FootnoteDefinition,
            ) => {
                // The range of an end event is that of the whole block.
                let at = out.last().map_or(0, |g: &Glyph| g.end as usize);
                out.push(glyph(PARAGRAPH, at, at));
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::Syntax;
    use super::super::tests::{sources_of, words_in};

    #[test]
    fn reads_text_and_leaves_out_code_math_and_links() {
        let source = "# Úvod práce\n\nVěta s `kodem tady` a [odkazem](https://example.com/cesta) $x y$.\n\n\
                      ```js\nlet chyba = 1\n```\n\n- položka\n\n| buňka | druhá |\n| --- | --- |\n| třetí | čtvrtá |\n\n<b>tučně</b>\n";
        let expected = [
            "Úvod", "práce", "Věta", "odkazem", "položka", "buňka", "druhá", "třetí", "čtvrtá",
        ];
        let words = words_in(source, Syntax::Markdown, &["cs"]);
        assert_eq!(words[..expected.len()], expected);
        assert_eq!(
            sources_of(source, Syntax::Markdown, &["cs"]),
            words,
            "offsets are off"
        );
    }
}
