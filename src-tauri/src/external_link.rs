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
        }
        _ => return None,
    }
    (url.as_str().len() <= MAX_LEN).then_some(url)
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

fn confirm(app: &tauri::AppHandle, url: &Url) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

    let (title, message, open) = if url.scheme() == "mailto" {
        (
            "Write an email?",
            format!("This link starts a message in your mail program:\n\n{url}"),
            "Open mail program",
        )
    } else {
        (
            "Open this link?",
            // The site by itself first: in the address, a name before an "@" or a
            // long path can pass for it.
            format!(
                "This link opens {} in your web browser:\n\n{url}",
                url.host_str().unwrap_or_default()
            ),
            "Open link",
        )
    };
    let dialog =
        app.dialog()
            .message(message)
            .title(title)
            .buttons(MessageDialogButtons::OkCancelCustom(
                open.into(),
                "Cancel".into(),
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
