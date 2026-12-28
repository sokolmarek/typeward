//! Reads what the `typst` command-line tool prints. The built-in engine reports
//! its problems as data and never comes through here.

use std::collections::HashMap;
use std::path::Path;

use super::Diagnostic;
use super::latex_log::MAX_LOOKUPS;

/// A file full of brackets is as many errors.
const MAX_DIAGNOSTICS: usize = 500;

/// Split a codespan location tail (`path:line:col` or `path:line`) into its
/// path, line and column. Peeled from the right so a Windows drive letter in the
/// path (`C:\work\main.typ:12:5`) doesn't get mistaken for the line number.
fn split_typst_location(s: &str) -> Option<(String, u32, Option<u32>)> {
    let (head, last) = s.trim().rsplit_once(':')?;
    let last_num = last.parse::<u32>().ok()?;
    if let Some((head2, mid)) = head.rsplit_once(':')
        && let Ok(line) = mid.parse::<u32>()
    {
        // `path:line:col`, so `last_num` was the column.
        return Some((head2.to_string(), line, Some(last_num)));
    }
    Some((head.to_string(), last_num, None))
}

/// The place a line names: `┌─ file:line:col` below a message, or the end of
/// `while calling ... at file:line:col` further down, which older versions
/// print as another `┌─`.
fn parse_typst_location(line: &str) -> Option<(String, u32, Option<u32>)> {
    let place = match line.split_once("┌─").or_else(|| line.split_once("-->")) {
        Some((_, place)) => place,
        None => line.strip_prefix("while ")?.rsplit_once(" at ")?.1,
    };
    split_typst_location(place)
}

/// Lists the errors and warnings with their hints, in the wording of the
/// built-in engine.
///
/// The line is always a source line, never a line of the output: the Issues tab
/// jumps to it. An error inside a package belongs to the place in the project
/// that led there, which Typst prints further down.
pub(super) fn parse_typst_log(log: &str, entry: &str, root: &Path) -> Vec<Diagnostic> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut out: Vec<Diagnostic> = Vec::new();
    let mut known: HashMap<String, Option<String>> = HashMap::new();
    // Whether the last one still waits for its place in the project.
    let mut unplaced = false;
    for line in log.lines() {
        if let Some((severity @ ("error" | "warning"), message)) = line.split_once(':') {
            if out.len() == MAX_DIAGNOSTICS {
                let message = format!("Only the first {MAX_DIAGNOSTICS} problems are listed.");
                out.push(Diagnostic::for_entry("error", message, entry));
                break;
            }
            out.push(Diagnostic {
                source: "typst".into(),
                ..Diagnostic::for_entry(severity, message.trim(), entry)
            });
            unplaced = true;
            continue;
        }
        let Some(d) = out.last_mut() else {
            continue;
        };
        let line = line.trim();
        if let Some(hint) = line
            .strip_prefix("= ")
            .unwrap_or(line)
            .strip_prefix("hint:")
        {
            d.push_hint(hint.trim());
        } else if unplaced && let Some((file, number, col)) = parse_typst_location(line) {
            let found = match known.get(&file) {
                Some(found) => found.clone(),
                None if known.len() >= MAX_LOOKUPS => None,
                None => {
                    let found = super::project_file(&root, &file);
                    known.insert(file.clone(), found.clone());
                    found
                }
            };
            if let Some(file) = found {
                d.file = file;
                d.line = number;
                d.columns.col = col;
                d.scope = "project".into();
                unplaced = false;
            } else if file.starts_with('@') && d.scope != "external" {
                // `@preview/name:version/path/in/it.typ`
                let package: Vec<&str> = file.splitn(3, '/').take(2).collect();
                d.message.push_str(&format!(" (in {})", package.join("/")));
                d.scope = "external".into();
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::{COMPILE_TIMEOUT, test_dir};

    fn project() -> std::path::PathBuf {
        let root = test_dir("typst-log");
        std::fs::create_dir_all(root.join("chapters")).unwrap();
        for file in ["main.typ", "chapters/intro.typ"] {
            std::fs::write(root.join(file), "").unwrap();
        }
        root
    }

    fn summary(diags: &[Diagnostic]) -> Vec<String> {
        diags
            .iter()
            .map(|d| {
                format!(
                    "{} {}:{} {} {}",
                    d.severity, d.file, d.line, d.scope, d.message
                )
            })
            .collect()
    }

    /// What typst 0.15.1 printed for small documents. `{root}` stands for the
    /// project folder, which it prints in full on Windows.
    const REAL_OUTPUT: &str = "\
error: can only be used when context is known
  ┌─ {root}main.typ:3:1
  │
3 │ #counter(page).display()
  │  ^^^^^^^^^^^^^^^^^^^^^^^
  │
  = hint: try wrapping this in a `context` expression
  = hint: the `context` expression should wrap everything that depends on this function

warning: unknown font family: nosuch font
  ┌─ {root}chapters{sep}intro.typ:1:12
  │
1 │ #text(font: \"Nosuch Font\")[x]
  │             ^^^^^^^^^^^^^

error: cannot add integer and string
  ┌─ @preview/broken:1.0.0/lib.typ:2:2
  │
2 │   x + \"a\"
  │   ^^^^^^^

  while calling `boom` at {root}main.typ:2:1
    boom(1)

error: cannot add integer and string
  ┌─ @preview/broken:1.0.0/lib.typ:2:2
  │
";

    #[test]
    fn real_output_leads_to_the_project_file_and_keeps_its_hints() {
        let root = project();
        let expected = [
            "error main.typ:3 project can only be used when context is known. \
             Hint: try wrapping this in a `context` expression. \
             Hint: the `context` expression should wrap everything that depends on this function.",
            "warning chapters/intro.typ:1 project unknown font family: nosuch font",
            "error main.typ:2 project cannot add integer and string (in @preview/broken:1.0.0)",
            "error main.typ:1 external cannot add integer and string (in @preview/broken:1.0.0)",
        ];
        let folder = root.canonicalize().unwrap();
        let sep = std::path::MAIN_SEPARATOR_STR;
        let folder = format!("{}{sep}", folder.display());
        for printed in [folder.as_str(), ""] {
            let log = REAL_OUTPUT.replace("{root}", printed).replace("{sep}", sep);
            assert_eq!(summary(&parse_typst_log(&log, "main.typ", &root)), expected);
        }
    }

    #[test]
    fn a_place_outside_the_project_is_not_offered() {
        let root = project();
        let log = "error: file not found\n  ┌─ ../elsewhere.typ:7:1\n";
        assert_eq!(
            summary(&parse_typst_log(log, "main.typ", &root)),
            ["error main.typ:1 root-fallback file not found"]
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_place_on_another_computer_is_never_looked_up() {
        use super::super::on_volume_of;
        let project = Path::new(r"\\?\C:\thesis");
        for printed in [
            r"\\host\share\a.typ",
            "//host/share/a.typ",
            r"\\?\UNC\host\share\a.typ",
            r"\\.\pipe\a",
        ] {
            assert!(!on_volume_of(project, &project.join(printed)), "{printed}");
        }
        for printed in ["a.typ", r"..\a.typ", "/a.typ", r"D:\a.typ", r"\\?\D:\a.typ"] {
            assert!(on_volume_of(project, &project.join(printed)), "{printed}");
        }
        // A project on a share is on that share, however it is written.
        let project = Path::new(r"\\?\UNC\Server\Work\thesis");
        assert!(on_volume_of(project, &project.join("a.typ")));
        assert!(on_volume_of(
            project,
            Path::new(r"\\server\work\thesis\a.typ")
        ));
        assert!(!on_volume_of(
            project,
            Path::new(r"\\other\work\thesis\a.typ")
        ));
    }

    #[test]
    fn lists_only_the_first_of_very_many_problems() {
        let log = "error: unexpected end\n".repeat(MAX_DIAGNOSTICS + 100);
        let found = parse_typst_log(&log, "main.typ", &project());
        assert_eq!(found.len(), MAX_DIAGNOSTICS + 1);
        assert_eq!(
            found.last().unwrap().message,
            "Only the first 500 problems are listed."
        );
    }

    #[test]
    fn typst_location_parsing_survives_a_windows_drive_letter() {
        // Peeled from the right, so `C:` is not mistaken for a line number.
        assert_eq!(
            split_typst_location(r"C:\work\main.typ:12:5"),
            Some((r"C:\work\main.typ".to_string(), 12, Some(5)))
        );
        assert_eq!(
            split_typst_location("main.typ:9"),
            Some(("main.typ".to_string(), 9, None))
        );
        assert_eq!(split_typst_location("no-numbers-here"), None);
    }

    /// On a network share every name takes a moment to look up.
    #[test]
    fn a_log_full_of_places_is_not_looked_up_forever() {
        let root = project();
        let line_after = |misses: usize| {
            let mut log = String::from("error: x\n");
            for n in 0..misses {
                log.push_str(&format!("  ┌─ missing{n}.typ:1:1\n").repeat(2));
            }
            log.push_str("  ┌─ main.typ:9:1\n");
            parse_typst_log(&log, "main.typ", &root)[0].line
        };
        assert_eq!(line_after(MAX_LOOKUPS - 1), 9);
        assert_ne!(line_after(MAX_LOOKUPS), 9);
    }

    #[test]
    fn typst_timeout_line_parses_as_an_error_diagnostic() {
        let log = format!(
            "\nerror: typst timed out after {} minutes; build aborted\n",
            COMPILE_TIMEOUT.as_secs() / 60
        );
        let diags = parse_typst_log(&log, "main.typ", &project());
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].severity, "error");
        assert!(diags[0].message.contains("timed out"));
    }
}
