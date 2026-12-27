//! Small helpers for LaTeX source text.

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

#[cfg(test)]
mod tests {
    use super::*;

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
