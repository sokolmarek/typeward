//! Reads what the `typst` command-line tool prints. The built-in engine reports
//! its problems as data and never comes through here.

use std::path::Path;

use super::Diagnostic;

/// Split a codespan location tail (`path:line:col` or `path:line`) into its
/// path and line. Peeled from the right so a Windows drive letter in the path
/// (`C:\work\main.typ:12:5`) doesn't get mistaken for the line number.
fn split_typst_location(s: &str) -> Option<(String, u32)> {
    let (head, last) = s.trim().rsplit_once(':')?;
    let last_num = last.parse::<u32>().ok()?;
    if let Some((head2, mid)) = head.rsplit_once(':')
        && let Ok(line) = mid.parse::<u32>()
    {
        // `path:line:col` — `last_num` was the column.
        return Some((head2.to_string(), line));
    }
    Some((head.to_string(), last_num))
}

/// The `┌─ file:line:col` (or `--> file:line:col`) line codespan prints
/// directly under a Typst diagnostic.
fn parse_typst_location(line: &str) -> Option<(String, u32)> {
    let rest = line
        .split_once("┌─")
        .or_else(|| line.split_once("-->"))
        .map(|(_, r)| r)?;
    split_typst_location(rest)
}

/// Lines like `error: ...` and `warning: ...` are surfaced as Diagnostics.
///
/// The line number must be a SOURCE line, never the log line index — the Issues
/// tab feeds it straight to `requestGotoSource`, so a log index would jump the
/// editor to an unrelated place on every Typst failure. Typst prints the real
/// position on the codespan location line right under each diagnostic; that is
/// what gets attached here, with line 1 as the honest fallback when a
/// diagnostic carries no location (matching the LaTeX parser's convention).
pub(super) fn parse_typst_log(log: &str, entry: &str) -> Vec<Diagnostic> {
    let mut out: Vec<Diagnostic> = Vec::new();
    // Index of the diagnostic still waiting for its location line, if any.
    let mut pending: Option<usize> = None;
    for line in log.lines() {
        let trimmed = line.trim();
        if let Some(idx) = pending
            && let Some((file, src_line)) = parse_typst_location(trimmed)
        {
            let d = &mut out[idx];
            d.line = src_line;
            // Typst is spawned with `current_dir(root)`, so a relative path it
            // prints is already project-relative and usable for click-to-jump;
            // an absolute one (a package or an out-of-project include) is not,
            // so the entry file stays the anchor there.
            if !Path::new(&file).is_absolute() {
                d.file = file.replace('\\', "/");
                d.scope = "project".into();
            }
            pending = None;
            continue;
        }
        let (severity, rest) = if let Some(rest) = trimmed.strip_prefix("error:") {
            ("error", rest.trim())
        } else if let Some(rest) = trimmed.strip_prefix("warning:") {
            ("warning", rest.trim())
        } else if let Some(rest) = trimmed.strip_prefix("hint:") {
            ("info", rest.trim())
        } else {
            continue;
        };
        out.push(Diagnostic {
            severity: severity.into(),
            message: rest.to_string(),
            file: entry.to_string(),
            line: 1,
            source: "typst".into(),
            scope: "root-fallback".into(),
            context: None,
        });
        pending = Some(out.len() - 1);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::COMPILE_TIMEOUT;

    #[test]
    fn typst_diagnostics_take_the_line_from_the_location_line() {
        // The line must be a SOURCE line: the Issues tab feeds it straight to
        // click-to-jump. Reporting the log line index sent the cursor somewhere
        // unrelated on every Typst failure.
        let log = "\
error: unknown variable: foo
   ┌─ main.typ:42:5
   │
warning: this is deprecated
   ┌─ chapters/intro.typ:7:1
";
        let diags = parse_typst_log(log, "main.typ");
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].line, 42);
        assert_eq!(diags[0].file, "main.typ");
        assert_eq!(diags[1].line, 7);
        assert_eq!(diags[1].file, "chapters/intro.typ");
    }

    #[test]
    fn typst_diagnostic_without_a_location_falls_back_to_line_one() {
        let diags = parse_typst_log("error: failed to load package\n", "main.typ");
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].line, 1);
        assert_eq!(diags[0].file, "main.typ");
    }

    #[test]
    fn typst_location_parsing_survives_a_windows_drive_letter() {
        // Peeled from the right, so `C:` is not mistaken for a line number.
        assert_eq!(
            split_typst_location(r"C:\work\main.typ:12:5"),
            Some((r"C:\work\main.typ".to_string(), 12))
        );
        assert_eq!(
            split_typst_location("main.typ:9"),
            Some(("main.typ".to_string(), 9))
        );
        assert_eq!(split_typst_location("no-numbers-here"), None);
    }

    #[test]
    fn parse_typst_log_picks_up_error_and_warning_lines() {
        let log = "  error: undefined variable `x`\nnote: at main.typ:3:1\nwarning: unused parameter\nrandom line\n";
        let diags = parse_typst_log(log, "main.typ");
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].severity, "error");
        assert!(diags[0].message.contains("undefined variable"));
        assert_eq!(diags[1].severity, "warning");
        assert_eq!(diags[0].source, "typst");
    }

    #[test]
    fn parse_typst_log_flags_hints_as_info() {
        let log = "error: unknown variable\nhint: did you mean `x`?\n";
        let diags = parse_typst_log(log, "main.typ");
        assert_eq!(diags.iter().filter(|d| d.severity == "info").count(), 1);
        assert_eq!(diags.iter().filter(|d| d.severity == "error").count(), 1);
    }

    #[test]
    fn typst_timeout_line_parses_as_an_error_diagnostic() {
        let log = format!(
            "\nerror: typst timed out after {} minutes; build aborted\n",
            COMPILE_TIMEOUT.as_secs() / 60
        );
        let diags = parse_typst_log(&log, "main.typ");
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].severity, "error");
        assert!(diags[0].message.contains("timed out"));
    }
}
