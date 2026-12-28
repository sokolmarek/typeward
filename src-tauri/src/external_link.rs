//! Links inside a document, opened in the user's own browser or mail program.
//!
//! The addresses come from Markdown files and PDFs that may be somebody else's,
//! so they cannot be on the fixed `opener:allow-open-url` list, and widening
//! that list would let a compromised webview send the browser anywhere, with
//! project text in the query string. The question is therefore asked here, by
//! the OS, where the webview can neither answer nor skip it, and it shows the
//! whole address.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::Url;

use crate::language::fill;

/// Longest address the dialog can still show in full.
const MAX_LEN: usize = 2000;

/// Parts of a `mailto:` link that only fill in the message. Some mail programs
/// also accept an attachment path there, which a document has no business naming.
const MAIL_FIELDS: [&str; 4] = ["subject", "body", "cc", "bcc"];

/// The address to show and open, or `None` when a document may not open it.
/// Parsing also turns a lookalike host name into its `xn--` form, so the dialog
/// shows what the browser will visit.
fn checked(raw: &str) -> Option<Url> {
    let mut url = Url::parse(raw.trim()).ok()?;
    match url.scheme() {
        "http" | "https" => {
            url.host_str().filter(|h| !h.is_empty())?;
        }
        "mailto" => {
            let kept: Vec<&str> = url
                .query()
                .unwrap_or_default()
                .split('&')
                .filter(|field| {
                    let name = field.split('=').next().unwrap_or_default();
                    MAIL_FIELDS.iter().any(|f| f.eq_ignore_ascii_case(name))
                })
                .collect();
            let kept = kept.join("&");
            url.set_query((!kept.is_empty()).then_some(kept.as_str()));
            // The parser leaves these alone here, unlike in a web address. A quote
            // would end the argument Windows starts the mail program with.
            let path = url.path().replace('"', "%22").replace(' ', "%20");
            url.set_path(&path.replace('\\', "%5C"));
        }
        _ => return None,
    }
    (url.as_str().len() <= MAX_LEN).then_some(url)
}

/// Characters per line in the question. Windows shortens a longer unbroken piece
/// of text with dots, and even the widest letters fit up to here.
const LINE: usize = 44;

/// The address broken into lines, so that the question shows all of it.
fn in_lines(address: &str) -> String {
    let mut out = String::with_capacity(address.len() + address.len() / LINE);
    for (i, c) in address.chars().enumerate() {
        if i > 0 && i % LINE == 0 {
            out.push('\n');
        }
        out.push(c);
    }
    out
}

/// True while the question is on screen. One at a time, so a document or a
/// script cannot bury the user in dialogs.
static ASKING: AtomicBool = AtomicBool::new(false);

struct Asking;

impl Asking {
    fn begin() -> Option<Self> {
        (!ASKING.swap(true, Ordering::AcqRel)).then_some(Self)
    }
}

impl Drop for Asking {
    fn drop(&mut self) {
        ASKING.store(false, Ordering::Release);
    }
}

/// Ask, then open. Returns whether the link was opened.
#[tauri::command]
pub async fn open_external_link(app: tauri::AppHandle, url: String) -> Result<bool, String> {
    let url = checked(&url).ok_or("Only web and mail addresses can be opened from a document.")?;
    // The dialog parks its thread until the user answers.
    tokio::task::spawn_blocking(move || -> Result<bool, String> {
        use tauri_plugin_opener::OpenerExt;
        let Some(_asking) = Asking::begin() else {
            return Ok(false);
        };
        if !confirm(&app, &url) {
            return Ok(false);
        }
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn question(own: &crate::language::Texts, url: &Url) -> String {
    let address = in_lines(url.as_str());
    if url.scheme() == "mailto" {
        return fill(own.mail, &[("address", &address)]);
    }
    // The site by itself first: in the address, a name before an "@" or a long
    // path can pass for it.
    let host = in_lines(url.host_str().unwrap_or_default());
    fill(own.link, &[("host", &host), ("address", &address)])
}

fn confirm(app: &tauri::AppHandle, url: &Url) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

    let own = crate::language::texts();
    let (title, open) = if url.scheme() == "mailto" {
        (own.mail_title, own.mail_open)
    } else {
        (own.link_title, own.link_open)
    };
    let dialog = app
        .dialog()
        .message(question(own, url))
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            open.into(),
            own.cancel.into(),
        ));
    // On the window the user clicked in, which can be the detached preview.
    #[cfg(desktop)]
    let dialog = {
        use tauri::Manager;
        let windows = app.webview_windows();
        let clicked = windows
            .values()
            .find(|w| w.is_focused().unwrap_or(false))
            .or_else(|| windows.get(crate::ipc_guard::MAIN_LABEL));
        match clicked {
            Some(window) => dialog.parent(window),
            None => dialog,
        }
    };
    dialog.blocking_show()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opened(raw: &str) -> Option<String> {
        checked(raw).map(|u| u.to_string())
    }

    /// Braces are allowed in both places, and a text that is filled in twice
    /// would put the whole address where only the site belongs.
    #[test]
    fn a_link_cannot_change_the_site_that_the_question_names() {
        let own = crate::language::texts();
        for host in ["{address}.evil.example", "%7Baddress%7D.evil.example"] {
            let url = checked(&format!("https://www.overleaf.com@{host}/?q={{host}}")).unwrap();
            let asked = question(own, &url).replace('\n', "");
            let (site, address) = asked.split_once(':').unwrap();
            assert!(!site.contains("overleaf"), "{asked}");
            assert!(site.contains("{address}.evil.example"), "{asked}");
            assert!(address.contains("q={host}"), "{asked}");
        }
    }

    #[test]
    fn web_and_mail_addresses_are_accepted() {
        for (raw, shown) in [
            (
                "https://doi.org/10.1000/182?x=1#frag",
                "https://doi.org/10.1000/182?x=1#frag",
            ),
            ("HTTP://Example.org/a b", "http://example.org/a%20b"),
            ("mailto:ada@example.org", "mailto:ada@example.org"),
        ] {
            assert_eq!(opened(raw).as_deref(), Some(shown), "{raw}");
        }
    }

    #[test]
    fn every_other_scheme_is_refused() {
        for raw in [
            "javascript:alert(1)",
            "data:text/html,x",
            "file:///C:/Windows/System32/calc.exe",
            "\\\\server\\share\\run.exe",
            "C:\\Windows\\notepad.exe",
            "ms-settings:privacy",
            "search-ms:query=x&crumb=location:\\\\evil",
            "ftp://example.org/",
            "tel:+420123456789",
            "tauri://localhost/",
            "https://",
            "notes.md",
            "",
        ] {
            assert_eq!(opened(raw), None, "{raw}");
        }
    }

    #[test]
    fn a_lookalike_host_is_shown_in_its_ascii_form() {
        // The first letter is a Cyrillic "а".
        let url = opened("https://\u{430}pple.com/").unwrap();
        assert!(url.starts_with("https://xn--"), "{url}");
    }

    #[test]
    fn a_mail_link_cannot_name_an_attachment() {
        assert_eq!(
            opened("mailto:a@b.org?attach=/etc/passwd&Subject=Hi%20there&body=x").as_deref(),
            Some("mailto:a@b.org?Subject=Hi%20there&body=x")
        );
        assert_eq!(
            opened("mailto:a@b.org?attachment=C:\\secret.txt").as_deref(),
            Some("mailto:a@b.org")
        );
    }

    #[test]
    fn a_mail_link_cannot_break_out_of_the_command_line() {
        // Windows pastes the address between quotes into the command line of the
        // mail program, so a quote in it would start arguments of its own.
        let url = opened("mailto:a@b.org\" /attach \"C:\\secret.txt?subject=\"hi\"").unwrap();
        assert_eq!(
            url,
            "mailto:a@b.org%22%20/attach%20%22C:%5Csecret.txt?subject=%22hi%22"
        );
        assert_eq!(
            opened("mailto:Ada%20L@example.org,b+c@example.org").as_deref(),
            Some("mailto:Ada%20L@example.org,b+c@example.org")
        );
    }

    #[test]
    fn a_web_address_has_no_raw_quotes_or_spaces() {
        let url = opened("https://u\"s:p\"w@example.org/a\" b?q=\" x#\" y").unwrap();
        assert!(!url.contains(['"', ' ']), "{url}");
    }

    #[test]
    fn the_question_shows_every_character_of_a_long_address() {
        let long = format!("https://example.org/collect?q={}END", "W".repeat(300));
        let shown = in_lines(&long);
        assert!(shown.lines().all(|l| l.chars().count() <= LINE), "{shown}");
        assert_eq!(shown.replace('\n', ""), long);
        assert_eq!(
            in_lines("https://doi.org/10.1000/182"),
            "https://doi.org/10.1000/182"
        );
    }

    #[test]
    fn an_address_too_long_to_show_is_refused() {
        let long = format!("https://example.org/{}", "a".repeat(MAX_LEN));
        assert_eq!(opened(&long), None);
    }

    #[test]
    fn only_one_question_is_open_at_a_time() {
        let first = Asking::begin();
        assert!(first.is_some());
        assert!(Asking::begin().is_none());
        drop(first);
        assert!(Asking::begin().is_some());
    }
}
