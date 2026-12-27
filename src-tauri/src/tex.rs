//! Small helpers for LaTeX and Typst source text.

/// Splits a line at its comment: the code before the first `%` that is not
/// escaped, and the text after it. In `\\%` the backslashes belong to each
/// other, so the comment still starts there.
pub(crate) fn split_comment(line: &str) -> (&str, Option<&str>) {
    let mut escaped = false;
    for (i, b) in line.bytes().enumerate() {
        match b {
            b'%' if !escaped => return (&line[..i], Some(&line[i + 1..])),
            b'\\' => escaped = !escaped,
            _ => escaped = false,
        }
    }
    (line, None)
}

/// Plain text as LaTeX source that typesets it unchanged.
pub(crate) fn escape_tex(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' | '%' | '$' | '#' | '_' | '{' | '}' => {
                out.push('\\');
                out.push(c);
            }
            '\\' => out.push_str("\\textbackslash{}"),
            '^' => out.push_str("\\textasciicircum{}"),
            '~' => out.push_str("\\textasciitilde{}"),
            // The default font encoding has other characters in their places.
            '<' => out.push_str("\\textless{}"),
            '>' => out.push_str("\\textgreater{}"),
            '|' => out.push_str("\\textbar{}"),
            _ => out.push(c),
        }
    }
    out
}

/// Plain text as Typst markup that typesets it unchanged.
pub(crate) fn escape_typst(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if r"\#*_`$@<>[]~/".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// Escapes the given characters where no backslash has done so yet. For text
/// that may hold markup of its own.
pub(crate) fn escape_bare(text: &str, specials: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut escaped = false;
    for c in text.chars() {
        if !escaped && specials.contains(c) {
            out.push('\\');
        }
        escaped = c == '\\' && !escaped;
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_keeps_its_meaning_in_both_languages() {
        assert_eq!(escape_tex("R&D 50% plan"), r"R\&D 50\% plan");
        assert_eq!(
            escape_tex(r"& % $ # _ { } ~ ^ \"),
            r"\& \% \$ \# \_ \{ \} \textasciitilde{} \textasciicircum{} \textbackslash{}"
        );
        assert_eq!(escape_typst("C# notes"), r"C\# notes");
        assert_eq!(
            escape_typst(r"# * _ @ $ < // \ [a]"),
            r"\# \* \_ \@ \$ \< \/\/ \\ \[a\]"
        );
    }

    #[test]
    fn markup_the_user_wrote_stays() {
        assert_eq!(
            escape_bare(r"Erd\'e & $x^2$ \& 5% \\& a", "&%#"),
            r"Erd\'e \& $x^2$ \& 5\% \\\& a"
        );
    }

    #[test]
    fn a_comment_starts_at_the_first_percent_that_is_not_escaped() {
        assert_eq!(
            split_comment(r"a \% b % comment"),
            (r"a \% b ", Some(" comment"))
        );
        assert_eq!(split_comment("no comment"), ("no comment", None));
        assert_eq!(split_comment("% whole line"), ("", Some(" whole line")));
        // A table row that ends in a line break, then a comment.
        assert_eq!(
            split_comment(r"x & y \\% \label{old}"),
            (r"x & y \\", Some(r" \label{old}"))
        );
        assert_eq!(
            split_comment(r"\\\% still text"),
            (r"\\\% still text", None)
        );
        assert_eq!(
            split_comment("\u{159}% \u{17e}"),
            ("\u{159}", Some(" \u{17e}"))
        );
    }
}
