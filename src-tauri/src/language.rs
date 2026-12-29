//! What Rust says to the user by itself: the questions before something risky,
//! the page after a sign-in and the menu bar of macOS. The webview only picks one
//! of the languages below. It can never send the wording, or a page that took it
//! over could ask its own question under our name.

use std::sync::atomic::{AtomicUsize, Ordering};

use tauri::AppHandle;
#[cfg(desktop)]
use tauri::{Runtime, menu::MenuItemKind};

/// `{name}`, `{host}` and `{address}` are filled in where a text is shown.
pub struct Texts {
    id: &'static str,
    pub shell_escape_title: &'static str,
    pub shell_escape: &'static str,
    pub shell_escape_allow: &'static str,
    pub latexmkrc_title: &'static str,
    pub latexmkrc: &'static str,
    pub latexmkrc_allow: &'static str,
    pub keep_blocked: &'static str,
    pub mail_title: &'static str,
    pub mail: &'static str,
    pub mail_open: &'static str,
    pub link_title: &'static str,
    pub link: &'static str,
    pub link_open: &'static str,
    pub cancel: &'static str,
    pub signed_in: &'static str,
    pub signed_in_next: &'static str,
    pub sign_in_failed: &'static str,
    pub sign_in_failed_next: &'static str,
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub file_not_opened: &'static str,
    /// What can go wrong with a file from another app, in the order of
    /// `ENGLISH`. DeviceFilesPlugin.kt and android.rs write the English ones.
    from_device: [&'static str; 5],
    /// The menu bar, in the order of `ENGLISH`.
    #[cfg_attr(mobile, allow(dead_code))]
    menu: [&'static str; 30],
}

const ENGLISH: Texts = Texts {
    id: "en",
    shell_escape_title: "Allow shell-escape?",
    shell_escape: "\"{name}\" requests shell-escape, which lets the document run arbitrary programs on this machine during compile.\n\nOnly allow this for projects you trust.",
    shell_escape_allow: "Allow shell-escape",
    latexmkrc_title: "Allow this project's latexmkrc?",
    latexmkrc: "\"{name}\" contains a latexmkrc file. latexmk runs the code in that file on this machine every time you compile.\n\nOnly allow this for projects you trust. If the file changes, you will be asked to allow it again.",
    latexmkrc_allow: "Allow latexmkrc",
    keep_blocked: "Keep blocked",
    mail_title: "Write an email?",
    mail: "This link starts a message in your mail program:\n\n{address}",
    mail_open: "Open mail program",
    link_title: "Open this link?",
    link: "This link opens {host} in your web browser:\n\n{address}",
    link_open: "Open link",
    cancel: "Cancel",
    signed_in: "Signed in.",
    signed_in_next: "You can close this tab and return to Typeward.",
    sign_in_failed: "Sign-in failed.",
    sign_in_failed_next: "Return to Typeward and try again.",
    file_not_opened: "Couldn't open the file",
    from_device: [
        "Typeward opens .tex, .typ and .bib files.",
        "The app that holds the file did not answer.",
        "The app that holds the file did not hand it over.",
        "This is not a file from another app.",
        "This file is too large (over {size}).",
    ],
    menu: [
        "About {app}",
        "Services",
        "Hide {app}",
        "Hide Others",
        "Quit {app}",
        "File",
        "New Project",
        "Save",
        "Close Tab",
        "Close Window",
        "Edit",
        "Undo",
        "Redo",
        "Cut",
        "Copy",
        "Paste",
        "Select All",
        "View",
        "Focus Mode",
        "Toggle Full Screen",
        "Compile",
        "Stop Compile",
        "Jump to PDF",
        "Window",
        "Minimize",
        "Zoom",
        "Help",
        // Without the name of the app, as some versions of the system have them.
        "About",
        "Hide",
        "Quit",
    ],
};

const CZECH: Texts = Texts {
    id: "cs",
    shell_escape_title: "Povolit shell-escape?",
    shell_escape: "Projekt „{name}“ chce používat shell-escape. Dokument pak může při kompilaci spouštět na tomto počítači libovolné programy.\n\nPovolte to jen u projektů, kterým věříte.",
    shell_escape_allow: "Povolit shell-escape",
    latexmkrc_title: "Povolit latexmkrc tohoto projektu?",
    latexmkrc: "Projekt „{name}“ obsahuje soubor latexmkrc. Při každé kompilaci latexmk spustí kód z tohoto souboru na tomto počítači.\n\nPovolte to jen u projektů, kterým věříte. Když se soubor změní, Typeward se zeptá znovu.",
    latexmkrc_allow: "Povolit latexmkrc",
    keep_blocked: "Nepovolit",
    mail_title: "Napsat e-mail?",
    mail: "Tento odkaz začne zprávu ve vašem poštovním programu:\n\n{address}",
    mail_open: "Otevřít poštu",
    link_title: "Otevřít odkaz?",
    link: "Tento odkaz otevře v prohlížeči stránku {host}:\n\n{address}",
    link_open: "Otevřít odkaz",
    cancel: "Zrušit",
    signed_in: "Jste přihlášení.",
    signed_in_next: "Tuto kartu můžete zavřít a vrátit se do Typewardu.",
    sign_in_failed: "Přihlásit se nepodařilo.",
    sign_in_failed_next: "Vraťte se do Typewardu a zkuste to znovu.",
    file_not_opened: "Soubor se nepodařilo otevřít",
    from_device: [
        "Typeward otevírá soubory .tex, .typ a .bib.",
        "Aplikace, ve které je soubor uložený, neodpověděla.",
        "Aplikace, ve které je soubor uložený, ho nepředala.",
        "Tohle není soubor z jiné aplikace.",
        "Soubor je příliš velký (přes {size}).",
    ],
    menu: [
        "O aplikaci {app}",
        "Služby",
        "Skrýt {app}",
        "Skrýt ostatní",
        "Ukončit {app}",
        "Soubor",
        "Nový projekt",
        "Uložit",
        "Zavřít kartu",
        "Zavřít okno",
        "Úpravy",
        "Zpět",
        "Znovu",
        "Vyjmout",
        "Kopírovat",
        "Vložit",
        "Vybrat vše",
        "Zobrazení",
        "Režim soustředění",
        "Celá obrazovka",
        "Zkompilovat",
        "Zastavit kompilaci",
        "Přejít do PDF",
        "Okno",
        "Minimalizovat",
        "Zvětšit",
        "Nápověda",
        "O aplikaci",
        "Skrýt",
        "Ukončit",
    ],
};

const LANGUAGES: [&Texts; 2] = [&ENGLISH, &CZECH];
static CURRENT: AtomicUsize = AtomicUsize::new(0);

pub fn texts() -> &'static Texts {
    LANGUAGES[CURRENT.load(Ordering::Relaxed)]
}

/// Puts the values into a text in one pass. With one replacement after the other,
/// a value that holds the name of the next one is filled in as well: a link to
/// `{address}.example.com` would write its own text into the question.
pub fn fill(text: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let value = values.iter().find_map(|(name, value)| {
            let after = rest[1..].strip_prefix(name)?.strip_prefix('}')?;
            Some((*value, after))
        });
        match value {
            Some((value, after)) => {
                out.push_str(value);
                rest = after;
            }
            None => {
                out.push('{');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

/// A name for a question: on one line, and without the characters that turn the
/// direction of the text around it.
pub fn plain_name(name: &str) -> String {
    const LONGEST: usize = 120;
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{61C}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{206F}')
    };
    let mut out: String = name.chars().filter(|c| !hidden(*c)).take(LONGEST).collect();
    if name.chars().count() > LONGEST {
        out.push('…');
    }
    out
}

impl Texts {
    /// A message about a file from another app. Any other one stays as it is.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub fn about_file(&self, message: &str) -> String {
        for (english, own) in ENGLISH.from_device.iter().zip(self.from_device) {
            let Some((before, after)) = english.split_once("{size}") else {
                if *english == message {
                    return own.to_string();
                }
                continue;
            };
            let size = message
                .strip_prefix(before)
                .and_then(|rest| rest.strip_suffix(after));
            if let Some(size) = size {
                return own.replace("{size}", size);
            }
        }
        message.to_string()
    }
}

/// The language of the interface, by its id. Rust has no say in which one: the
/// setting can be "system", and only the webview knows what that comes to.
#[tauri::command]
pub fn set_interface_language(app: AppHandle, id: String) -> Result<(), String> {
    let index = LANGUAGES
        .iter()
        .position(|l| l.id == id)
        .ok_or("this language is not known")?;
    CURRENT.store(index, Ordering::Relaxed);
    #[cfg(desktop)]
    if let Some(menu) = app.menu() {
        let name = &app.package_info().name;
        menu.items()
            .and_then(|items| translate_menu(&items, name, texts()))
            .map_err(|e| e.to_string())?;
    }
    #[cfg(mobile)]
    let _ = app;
    Ok(())
}

/// Renames the items where they are, whatever language they are in. A new menu
/// would come without the shortcuts the user chose.
#[cfg(desktop)]
fn translate_menu<R: Runtime>(
    items: &[MenuItemKind<R>],
    app: &str,
    into: &Texts,
) -> tauri::Result<()> {
    let own = |now: String| -> Option<String> {
        let now = now.replace('&', "");
        (0..into.menu.len())
            .find(|&i| {
                LANGUAGES
                    .iter()
                    .any(|l| l.menu[i].replace("{app}", app) == now)
            })
            .map(|i| into.menu[i].replace("{app}", app))
    };
    for item in items {
        match item {
            MenuItemKind::MenuItem(item) => {
                if let Some(text) = own(item.text()?) {
                    item.set_text(text)?;
                }
            }
            MenuItemKind::Predefined(item) => {
                if let Some(text) = own(item.text()?) {
                    item.set_text(text)?;
                }
            }
            MenuItemKind::Submenu(menu) => {
                if let Some(text) = own(menu.text()?) {
                    menu.set_text(text)?;
                }
                translate_menu(&menu.items()?, app, into)?;
            }
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The values a text has a place for.
    fn places(text: &str) -> Vec<&str> {
        let mut found: Vec<&str> = text
            .split('{')
            .skip(1)
            .filter_map(|rest| rest.split_once('}').map(|(name, _)| name))
            .collect();
        found.sort_unstable();
        found
    }

    #[test]
    fn every_language_says_what_a_question_is_about() {
        for l in LANGUAGES {
            assert_eq!(places(l.shell_escape), ["name"], "{}", l.id);
            assert_eq!(places(l.latexmkrc), ["name"], "{}", l.id);
            assert_eq!(places(l.mail), ["address"], "{}", l.id);
            assert_eq!(places(l.link), ["address", "host"], "{}", l.id);
            for (own, english) in l.menu.iter().zip(ENGLISH.menu) {
                assert_eq!(places(own), places(english), "{own}");
            }
        }
    }

    #[test]
    fn a_menu_item_has_one_meaning() {
        for l in LANGUAGES {
            let mut seen = std::collections::HashSet::new();
            assert!(l.menu.iter().all(|text| seen.insert(text)), "{}", l.id);
        }
    }

    #[test]
    fn a_value_cannot_bring_another_one_along() {
        let values = [
            ("host", "{address}.evil.example"),
            ("address", "x?q={host}"),
        ];
        assert_eq!(
            fill("Opens {host}: {address} {other} {", &values),
            "Opens {address}.evil.example: x?q={host} {other} {"
        );
    }

    #[test]
    fn a_name_stays_on_its_line_and_in_its_direction() {
        assert_eq!(plain_name("a\nb\u{202E}c\u{2028}d ř"), "abcd ř");
        assert_eq!(plain_name(&"x".repeat(500)).chars().count(), 121);
    }

    #[test]
    fn a_problem_with_a_file_is_told_in_the_language() {
        assert_eq!(
            CZECH.about_file("This file is too large (over 5 MB)."),
            "Soubor je příliš velký (přes 5 MB)."
        );
        assert_eq!(
            CZECH.about_file(ENGLISH.from_device[0]),
            CZECH.from_device[0]
        );
        assert_eq!(CZECH.about_file("os error 13"), "os error 13");
        assert_eq!(
            ENGLISH.about_file("This file is too large (over 5 MB)."),
            "This file is too large (over 5 MB)."
        );
    }

    #[cfg(desktop)]
    #[test]
    #[cfg_attr(
        target_os = "macos",
        ignore = "macOS makes menus on the main thread only"
    )]
    fn the_menu_changes_its_language_and_back() {
        use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
        let app = tauri::test::mock_app();
        let handle = app.handle();
        let edit = Submenu::with_items(
            handle,
            "Edit",
            true,
            &[
                &PredefinedMenuItem::copy(handle, None).unwrap(),
                &MenuItem::with_id(handle, "quit", "Quit Typeward", true, Some("CmdOrCtrl+Q"))
                    .unwrap(),
                &MenuItem::with_id(handle, "own", "Not in the table", true, None::<&str>).unwrap(),
            ],
        )
        .unwrap();
        let menu = Menu::with_items(handle, &[&edit]).unwrap();
        let shown = || -> Vec<String> {
            let mut all = vec![edit.text().unwrap()];
            for item in edit.items().unwrap() {
                all.push(match item {
                    MenuItemKind::Predefined(i) => i.text().unwrap(),
                    MenuItemKind::MenuItem(i) => i.text().unwrap(),
                    _ => unreachable!(),
                });
            }
            all.iter().map(|t| t.replace('&', "")).collect()
        };
        let turn = |into| translate_menu(&menu.items().unwrap(), "Typeward", into).unwrap();
        turn(&CZECH);
        assert_eq!(
            shown(),
            [
                "Úpravy",
                "Kopírovat",
                "Ukončit Typeward",
                "Not in the table"
            ]
        );
        turn(&ENGLISH);
        assert_eq!(
            shown(),
            ["Edit", "Copy", "Quit Typeward", "Not in the table"]
        );
    }
}
