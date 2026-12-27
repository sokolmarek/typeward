//! Reads LaTeX logs: errors, warnings and box notices, each attributed to the
//! source file and line it came from.

use std::collections::HashMap;
use std::path::Path;

use super::Diagnostic;

/// Hard ceiling on diagnostics per parse — a pathological log (an 800-page
/// book can emit thousands of box notices) must not flood the IPC payload or
/// the Issues pane. The tail is summarized in one closing info diagnostic.
const MAX_DIAGNOSTICS: usize = 400;

/// LaTeX log scanner with file attribution: joins `max_print_line`-wrapped
/// lines back together (the wrap splits paths and even line numbers), tracks
/// TeX's `(file` push / `)` pop stream, and resolves each diagnostic to a
/// validated project-relative path, the entry-file fallback, or an external
/// distro file (see [`Diagnostic::scope`]). `root` enables validation; without
/// it relative paths are trusted as project files but never canonicalized.
pub fn parse_latex_log(log: &str, entry: &str, root: Option<&Path>) -> Vec<Diagnostic> {
    let mut out = Vec::new();
    // Stale-aux wedge: biblatex macros in the .aux with no biblatex in the
    // current preamble (backend/package switch), or latexmk refusing to act
    // on a previously-failed run. Both clear the same way — clean aux files.
    if log.contains("\\abx@aux@") || log.contains("gave an error in previous invocation of latexmk")
    {
        out.push(Diagnostic {
            severity: "warning".into(),
            message: "Stale auxiliary files are blocking this build (often after changing \
                      the bibliography setup). Use Engine \u{2192} Clean auxiliary files, \
                      then compile again."
                .into(),
            file: entry.to_string(),
            line: 1,
            source: "compile".into(),
            scope: "root-fallback".into(),
        });
    }
    let lines = join_wrapped_lines(log);
    let mut stack: Vec<Option<String>> = Vec::new();
    let mut cache: HashMap<String, (String, String)> = HashMap::new();
    // Lines still inside an error's source-context block (between `! ` and
    // its `l.<n>` line) — they quote user text whose parens would corrupt
    // the file stack, so they are excluded from stack scanning.
    let mut skip_stack_until = 0usize;

    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("! ") {
            let message = trimmed.trim_start_matches("! ").trim_start().to_string();
            // TeX's abort summary ("!  ==> Fatal error occurred, no output
            // PDF file produced!") restates the error reported just above it;
            // a second card carrying no independent information is noise, and
            // the failure state is already surfaced by the errors pill.
            if message.starts_with("==> Fatal error occurred") {
                continue;
            }
            // The diagnostic's line must be a SOURCE line, never the log line
            // index: click-to-jump feeds it to the editor. TeX prints the
            // source position as an `l.<n>` context line shortly after the
            // error; without one the position is unknown, and line 1 is the
            // honest fallback.
            let mut src_line = 1u32;
            for (j, follow) in lines.iter().enumerate().skip(i + 1).take(15) {
                let f = follow.trim_start();
                if f.starts_with("! ") {
                    break;
                }
                if f.starts_with("l.")
                    && let Some(n) = digits_after(f, "l.")
                {
                    src_line = n;
                    skip_stack_until = j + 1;
                    break;
                }
            }
            let (file, scope) = resolve_diag_file(&stack, entry, root, &mut cache);
            out.push(Diagnostic {
                severity: "error".into(),
                message,
                file,
                line: src_line,
                source: "compile".into(),
                scope,
            });
        } else if trimmed.contains("Warning:") {
            // The position may sit on the warning line itself or on one of
            // its `(package)`-prefixed continuation lines (Font warnings put
            // "on input line N" on the continuation).
            let mut src_line = digits_after(trimmed, "on input line ");
            if src_line.is_none() {
                for follow in lines.iter().skip(i + 1).take(4) {
                    let f = follow.trim_start();
                    if !f.starts_with('(') {
                        break;
                    }
                    src_line = digits_after(f, "on input line ");
                    if src_line.is_some() {
                        break;
                    }
                }
            }
            let (file, scope) = resolve_diag_file(&stack, entry, root, &mut cache);
            out.push(Diagnostic {
                severity: "warning".into(),
                message: trimmed.to_string(),
                file,
                line: src_line.unwrap_or(1),
                source: "compile".into(),
                scope,
            });
        } else if (trimmed.starts_with("Overfull") || trimmed.starts_with("Underfull"))
            && trimmed.contains("box")
        {
            // Boxes that don't fit — informational, not errors/warnings.
            // Their position reads "in paragraph at lines 5--6".
            let (file, scope) = resolve_diag_file(&stack, entry, root, &mut cache);
            out.push(Diagnostic {
                severity: "info".into(),
                message: trimmed.to_string(),
                file,
                line: digits_after(trimmed, "at lines ").unwrap_or(1),
                source: "compile".into(),
                scope,
            });
        }
        if i >= skip_stack_until {
            scan_parens_into_stack(line, &mut stack);
        }
    }
    if out.len() > MAX_DIAGNOSTICS {
        let dropped = out.len() - MAX_DIAGNOSTICS;
        out.truncate(MAX_DIAGNOSTICS);
        out.push(Diagnostic {
            severity: "info".into(),
            message: format!(
                "{dropped} further diagnostic{} omitted; see the full build log.",
                if dropped == 1 { "" } else { "s" }
            ),
            file: entry.to_string(),
            line: 1,
            source: "compile".into(),
            scope: "root-fallback".into(),
        });
    }
    out
}

/// Re-joins the log's hard-wrapped lines. TeX wraps at `max_print_line`,
/// which MiKTeX configures in miktex.ini — never assume 79. Detection: the
/// modal length among long lines; a wrapped log has hundreds of lines at
/// exactly that width (splitting paths and even digits), an unwrapped log
/// has none, and requiring several occurrences keeps a lone naturally-long
/// line from triggering false joins.
fn join_wrapped_lines(log: &str) -> Vec<String> {
    let raw: Vec<&str> = log.lines().collect();
    let mut counts: HashMap<usize, usize> = HashMap::new();
    for l in &raw {
        if l.len() >= 79 && l.len() <= 2048 {
            *counts.entry(l.len()).or_default() += 1;
        }
    }
    let wrap = counts
        .into_iter()
        .filter(|&(_, c)| c >= 5)
        .max_by_key(|&(_, c)| c)
        .map(|(len, _)| len);
    let Some(wrap) = wrap else {
        return raw.into_iter().map(String::from).collect();
    };
    let mut out = Vec::with_capacity(raw.len());
    let mut cur = String::new();
    for l in raw {
        cur.push_str(l);
        if l.len() == wrap {
            continue;
        }
        out.push(std::mem::take(&mut cur));
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Feeds one (joined) log line into the `(file` push / `)` pop stack. Every
/// `(` pushes — `Some(path)` when the following token looks like a file,
/// `None` for grouping/message parens — and every `)` pops, so message-level
/// pairs like `(Font)` or `(DPC,SPQR)` self-balance. Quoted opens
/// (`("C:/path with spaces/f.tex"`) are consumed as one token. Filenames
/// containing parens defeat any log parser, including this one.
fn scan_parens_into_stack(line: &str, stack: &mut Vec<Option<String>>) {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'(' => {
                i += 1;
                let token = if i < bytes.len() && bytes[i] == b'"' {
                    let start = i + 1;
                    let end = line[start..]
                        .find('"')
                        .map(|e| start + e)
                        .unwrap_or(bytes.len());
                    i = (end + 1).min(bytes.len());
                    &line[start..end.min(bytes.len())]
                } else {
                    let start = i;
                    while i < bytes.len() && !matches!(bytes[i], b'(' | b')' | b' ' | b'\t' | b'"')
                    {
                        i += 1;
                    }
                    &line[start..i]
                };
                stack.push(file_candidate(token));
            }
            b')' => {
                stack.pop();
                i += 1;
            }
            _ => i += 1,
        }
    }
}

/// Whether a post-`(` token plausibly names a file: it carries a path
/// separator, or a dotted extension that starts with a letter (so `1.2pt`
/// and bare words like `Font` stay out).
fn file_candidate(token: &str) -> Option<String> {
    if token.is_empty() {
        return None;
    }
    let has_sep = token.contains('/') || token.contains('\\');
    let ext_ok = token.contains('.')
        && token
            .rsplit('.')
            .next()
            .map(|e| {
                (2..=12).contains(&e.len())
                    && e.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
                    && e.chars().all(|c| c.is_ascii_alphanumeric())
            })
            .unwrap_or(false);
    if has_sep || ext_ok {
        Some(token.to_string())
    } else {
        None
    }
}

/// Resolves the file stack's innermost real file into a `(file, scope)` pair
/// (see [`Diagnostic::scope`]). Relative paths are TeX's own view from the
/// compile CWD (the project root); with a root they are existence+containment
/// validated, without one they are trusted. Absolute paths inside the root
/// become project-relative; outside it they are external (basename only —
/// never leak distro paths into the UI).
fn resolve_diag_file(
    stack: &[Option<String>],
    entry: &str,
    root: Option<&Path>,
    cache: &mut HashMap<String, (String, String)>,
) -> (String, String) {
    let Some(raw) = stack.iter().rev().find_map(|s| s.as_deref()) else {
        return (entry.to_string(), "root-fallback".into());
    };
    if let Some(hit) = cache.get(raw) {
        return hit.clone();
    }
    let norm = raw.replace('\\', "/");
    let norm = norm.strip_prefix("./").unwrap_or(&norm).to_string();
    let is_abs = norm.starts_with('/') || (norm.len() >= 2 && norm.as_bytes()[1] == b':');
    let resolved: (String, String) = if is_abs {
        let external = || -> (String, String) {
            let base = norm.rsplit('/').next().unwrap_or(&norm).to_string();
            (base, "external".into())
        };
        match root {
            Some(r) => {
                let canon_root = r.canonicalize().unwrap_or_else(|_| r.to_path_buf());
                match std::path::Path::new(&norm).canonicalize() {
                    Ok(abs) if abs.starts_with(&canon_root) => {
                        let rel = abs
                            .strip_prefix(&canon_root)
                            .map(|p| p.to_string_lossy().replace('\\', "/"))
                            .unwrap_or_else(|_| norm.clone());
                        (rel, "project".into())
                    }
                    _ => external(),
                }
            }
            None => external(),
        }
    } else {
        match root {
            Some(r) => match crate::project::resolve_existing_project_path(r, &norm) {
                Ok(_) => (norm.clone(), "project".into()),
                Err(_) => (entry.to_string(), "root-fallback".into()),
            },
            // No root to validate against (e.g. the wasm provider running
            // without a registered root): trust TeX's own relative path.
            None => (norm.clone(), "project".into()),
        }
    };
    cache.insert(raw.to_string(), resolved.clone());
    resolved
}

/// First run of ASCII digits directly after `marker` in `s`, if any.
fn digits_after(s: &str, marker: &str) -> Option<u32> {
    let rest = &s[s.find(marker)? + marker.len()..];
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    if end == 0 {
        None
    } else {
        rest[..end].parse().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_latex_log_flags_errors_and_warnings() {
        let log =
            "ok line\n! Undefined control sequence.\nPackage hyperref Warning: token\nplain\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].severity, "error");
        assert_eq!(diags[0].message, "Undefined control sequence.");
        assert_eq!(diags[0].file, "main.tex");
        assert_eq!(diags[0].scope, "root-fallback");
        assert_eq!(diags[1].severity, "warning");
        assert_eq!(diags[0].source, "compile");
    }

    #[test]
    fn parse_latex_log_hints_stale_aux_recovery() {
        // The biblatex-macro-in-aux signature (backend switch wedge).
        let log = "! Undefined control sequence.\nl.7 \\abx@aux@refcontext\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert!(
            diags
                .iter()
                .any(|d| d.severity == "warning" && d.message.contains("Clean auxiliary files"))
        );

        // latexmk exit-12 refusal after a previously failed run.
        let log2 = "Latexmk: Nothing to do for 'main.tex'.\n  pdflatex: gave an error in previous invocation of latexmk.\n";
        let diags2 = parse_latex_log(log2, "main.tex", None);
        assert!(
            diags2
                .iter()
                .any(|d| d.message.contains("Clean auxiliary files"))
        );

        // A clean log gets no hint.
        assert!(
            parse_latex_log("all good\n", "main.tex", None)
                .iter()
                .all(|d| !d.message.contains("Clean auxiliary files"))
        );
    }

    #[test]
    fn parse_latex_log_flags_overfull_boxes_as_info() {
        let log = "Overfull \\hbox (12.3pt too wide) in paragraph at lines 5--6\n\
                   Underfull \\vbox (badness 10000) has occurred\nplain line\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.iter().filter(|d| d.severity == "info").count(), 2);
    }

    #[test]
    fn parse_latex_log_attributes_to_the_open_file() {
        // Shapes lifted from a real MiKTeX log: root opens as `(main.tex`
        // (no ./), chapters as ` (chapters/chNNN.tex`, package banners carry
        // self-balancing parens like (DPC,SPQR).
        let log = "(main.tex\n\
                   (C:\\MiKTeX\\tex/latex/graphics\\graphicx.sty\n\
                   Package: graphicx 2024/12/31 v1.2e Enhanced (DPC,SPQR)\n\
                   )\n\
                   Chapter 1.\n (chapters/ch001.tex\n\
                   Overfull \\hbox (3.2pt too wide) in paragraph at lines 40--41\n\
                   ) (chapters/ch002.tex\n\
                   LaTeX Warning: Reference `sec:x' on page 9 undefined on input line 12.\n\
                   ! Undefined control sequence.\n\
                   l.77 \\badmacro\n\
                   ))\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 3);
        assert_eq!(diags[0].file, "chapters/ch001.tex");
        assert_eq!(diags[0].scope, "project");
        assert_eq!(diags[0].line, 40);
        assert_eq!(diags[1].file, "chapters/ch002.tex");
        assert_eq!(diags[1].line, 12);
        assert_eq!(diags[2].file, "chapters/ch002.tex");
        assert_eq!(diags[2].line, 77);
    }

    #[test]
    fn parse_latex_log_marks_distro_files_external_by_basename() {
        // Absolute distro paths (MiKTeX's mixed separators) must never leak
        // into the UI as jump targets — basename + external scope only.
        let log = "(main.tex\n\
                   (C:\\MiKTeX\\tex/latex/hyperref\\hyperref.sty\n\
                   Package hyperref Warning: Draft mode on. on input line 33.\n\
                   ))\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].file, "hyperref.sty");
        assert_eq!(diags[0].scope, "external");
        assert_eq!(diags[0].line, 33);
    }

    #[test]
    fn parse_latex_log_joins_wrapped_lines_before_parsing() {
        // TeX hard-wraps at max_print_line (79 here); the wrap splits paths
        // mid-token. Pad with enough wrapped filler that the modal width
        // detection (>= 5 occurrences) engages, then check the split path is
        // reassembled before the stack sees it.
        let mut log = String::from("(main.tex\n");
        for _ in 0..6 {
            log.push_str(&"x".repeat(79));
            log.push('\n');
            log.push_str("filler\n");
        }
        let full_open = format!("(chapters/{}.tex", "c".repeat(90));
        log.push_str(&full_open[..79]);
        log.push('\n');
        log.push_str(&full_open[79..]);
        log.push('\n');
        log.push_str("LaTeX Warning: Citation `k' on page 2 undefined on input line 55.\n");
        let diags = parse_latex_log(&log, "main.tex", None);
        let w = diags
            .iter()
            .find(|d| d.message.contains("Citation"))
            .expect("warning parsed");
        assert_eq!(w.file, full_open[1..].to_string());
        assert_eq!(w.line, 55);
    }

    #[test]
    fn parse_latex_log_reads_warning_position_from_continuation_lines() {
        // Font warnings put "on input line N" on the (Font) continuation.
        let log = "(main.tex\n\
                   LaTeX Font Warning: Font shape `T1/psy/m/n' undefined\n\
                   (Font)              using `T1/cmr/m/n' instead on input line 5528.\n\
                   )\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].line, 5528);
        // The (Font) continuation's parens self-balance: the stack must be
        // back at main.tex, not corrupted by the marker.
        assert_eq!(diags[0].file, "main.tex");
    }

    #[test]
    fn parse_latex_log_validates_relative_paths_against_the_root() {
        // With a real root, a relative path that doesn't exist degrades to
        // the entry-file fallback instead of a broken jump target.
        let dir = std::env::temp_dir().join(format!("tw-logattr-{}", std::process::id()));
        let chapters = dir.join("chapters");
        std::fs::create_dir_all(&chapters).unwrap();
        std::fs::write(dir.join("main.tex"), "x").unwrap();
        std::fs::write(chapters.join("ch001.tex"), "x").unwrap();
        let log = "(main.tex\n (chapters/ch001.tex\n\
                   LaTeX Warning: Real file on input line 3.\n\
                   ) (chapters/ghost.tex\n\
                   LaTeX Warning: Ghost file on input line 4.\n\
                   ))\n";
        let diags = parse_latex_log(log, "main.tex", Some(&dir));
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].file, "chapters/ch001.tex");
        assert_eq!(diags[0].scope, "project");
        assert_eq!(diags[1].file, "main.tex");
        assert_eq!(diags[1].scope, "root-fallback");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_latex_log_caps_diagnostics_with_a_summary() {
        let mut log = String::from("(main.tex\n");
        for i in 0..(MAX_DIAGNOSTICS + 50) {
            log.push_str(&format!(
                "Overfull \\hbox (1.0pt too wide) in paragraph at lines {}--{}\n",
                i + 1,
                i + 2
            ));
        }
        let diags = parse_latex_log(&log, "main.tex", None);
        assert_eq!(diags.len(), MAX_DIAGNOSTICS + 1);
        let last = diags.last().unwrap();
        assert!(last.message.contains("50 further diagnostics omitted"));
    }

    #[test]
    fn parse_latex_log_skips_error_context_parens() {
        // The quoted source context after an error can contain unbalanced
        // parens; they must not corrupt the file stack.
        let log = "(main.tex\n (chapters/ch001.tex\n\
                   ! Missing $ inserted.\n\
                   <inserted text>\n\
                   l.10 some user text with a stray ( paren\n\
                   ) \n\
                   LaTeX Warning: After context on input line 20.\n\
                   )\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags[0].severity, "error");
        assert_eq!(diags[0].file, "chapters/ch001.tex");
        assert_eq!(diags[0].line, 10);
        // The `)` line after the context closed ch001; the warning belongs
        // to main.tex.
        assert_eq!(diags[1].file, "main.tex");
    }

    #[test]
    fn parse_latex_log_handles_representative_latexmk_output() {
        // A trimmed-down but representative latexmk/pdflatex run: the command
        // echo, engine banner, a citation warning, a real TeX error with its
        // line-context follow-up, a package warning, and a LaTeX Error line.
        let log = "\
$ latexmk -pdf -synctex=1 -interaction=nonstopmode -halt-on-error main.tex
Latexmk: Run number 1 of rule 'pdflatex'
This is pdfTeX, Version 3.14159265
(./main.tex
LaTeX Warning: Citation `foo' on page 1 undefined on input line 12.
! Undefined control sequence.
l.15 \\badcommand
Package hyperref Warning: Draft mode on.
! LaTeX Error: File `missing.sty' not found.
";
        let diags = parse_latex_log(log, "main.tex", None);
        let errors: Vec<_> = diags.iter().filter(|d| d.severity == "error").collect();
        let warnings: Vec<_> = diags.iter().filter(|d| d.severity == "warning").collect();
        assert_eq!(errors.len(), 2, "expected two `! ` error lines");
        assert_eq!(warnings.len(), 2, "expected two Warning: lines");
        assert_eq!(errors[0].message, "Undefined control sequence.");
        assert!(errors[1].message.contains("File `missing.sty' not found."));
        // Everything is attributed to the entry file with the compile source.
        assert!(
            diags
                .iter()
                .all(|d| d.file == "main.tex" && d.source == "compile")
        );
        // Positions are SOURCE lines: the error takes its `l.15` context
        // line, the citation warning its "on input line 12", and the
        // position-less LaTeX Error falls back to 1.
        assert_eq!(errors[0].line, 15);
        assert_eq!(errors[1].line, 1);
        assert_eq!(warnings[0].line, 12);
    }

    #[test]
    fn parse_latex_log_skips_the_fatal_error_summary() {
        // TeX's abort summary restates the error above it; one error, one card.
        let log = "! Undefined control sequence.\nl.28 \\oops\n\
                   !  ==> Fatal error occurred, no output PDF file produced!\n";
        let diags = parse_latex_log(log, "main.tex", None);
        let errors: Vec<_> = diags.iter().filter(|d| d.severity == "error").collect();
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].message, "Undefined control sequence.");
        assert_eq!(errors[0].line, 28);
    }

    #[test]
    fn parse_latex_log_overfull_boxes_carry_paragraph_lines() {
        let log = "Overfull \\hbox (12.3pt too wide) in paragraph at lines 5--6\n";
        let diags = parse_latex_log(log, "main.tex", None);
        assert_eq!(diags[0].severity, "info");
        assert_eq!(diags[0].line, 5);
    }
}
