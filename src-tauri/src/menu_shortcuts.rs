//! Keeps the macOS menu bar in step with the shortcuts the user chose. The
//! system takes a menu item's shortcut before the webview sees the key, so an
//! item left on its old one would go on running its command.

use std::collections::HashMap;

use tauri::menu::{Menu, MenuItem};
use tauri::{AppHandle, Runtime};

/// The items of `install_macos_menu` that have a command behind them, and whose
/// shortcut can change with it.
const COMMAND_ITEMS: [&str; 6] = [
    "core.newProject",
    "core.save",
    "close-tab",
    "core.toggleFocusMode",
    "editor.compile",
    "latex.syncForward",
];

/// `shortcuts` maps a menu item to a shortcut the way the frontend writes them
/// ("Mod+Shift+F"). An item that is not in it has none. Does nothing where
/// there is no menu bar.
#[tauri::command]
pub fn set_menu_shortcuts(
    app: AppHandle,
    shortcuts: HashMap<String, String>,
) -> Result<(), String> {
    match app.menu() {
        Some(menu) => renew_items(&app, &menu, &shortcuts).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Puts a new item in the place of each one, because on macOS an item cannot
/// lose the shortcut it has: `set_accelerator(None)` does nothing there.
fn renew_items<R: Runtime>(
    app: &AppHandle<R>,
    menu: &Menu<R>,
    shortcuts: &HashMap<String, String>,
) -> tauri::Result<()> {
    for item in menu.items()? {
        let Some(submenu) = item.as_submenu() else {
            continue;
        };
        for (position, item) in submenu.items()?.iter().enumerate() {
            let Some(id) = COMMAND_ITEMS.into_iter().find(|id| item.id() == id) else {
                continue;
            };
            let Some(item) = item.as_menuitem() else {
                continue;
            };
            let (text, enabled) = (item.text()?, item.is_enabled()?);
            let with = |keys| MenuItem::with_id(app, id, &text, enabled, keys);
            // A key that no menu can show reaches the webview all the same.
            let renewed =
                with(shortcuts.get(id).map(|s| accelerator(s))).or_else(|_| with(None))?;
            submenu.remove_at(position)?;
            submenu.insert(&renewed, position)?;
        }
    }
    Ok(())
}

fn accelerator(shortcut: &str) -> String {
    let parts: Vec<&str> = shortcut
        .split('+')
        .map(|part| if part == "Mod" { "CmdOrCtrl" } else { part })
        .collect();
    parts.join("+")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shortcut_becomes_a_menu_accelerator() {
        assert_eq!(accelerator("Mod+Shift+F"), "CmdOrCtrl+Shift+F");
        assert_eq!(accelerator("Ctrl+Alt+ArrowUp"), "Ctrl+Alt+ArrowUp");
        assert_eq!(accelerator("F9"), "F9");
    }

    #[test]
    #[cfg_attr(
        target_os = "macos",
        ignore = "macOS makes menus on the main thread only"
    )]
    fn the_menu_keeps_its_items_and_their_order() {
        use tauri::menu::{PredefinedMenuItem, Submenu};

        let app = tauri::test::mock_app();
        let app = app.handle();
        let item = |id: &str| MenuItem::with_id(app, id, id, id != "core.save", Some("Ctrl+S"));
        let file = Submenu::with_items(
            app,
            "File",
            true,
            &[
                &item("core.newProject").unwrap(),
                &item("core.save").unwrap(),
                &PredefinedMenuItem::separator(app).unwrap(),
                &item("close-tab").unwrap(),
                &item("close-window").unwrap(),
            ],
        )
        .unwrap();
        let menu = Menu::with_items(app, &[&file]).unwrap();
        let shown = || -> Vec<(String, bool)> {
            let items = file.items().unwrap();
            items
                .iter()
                .filter_map(|i| i.as_menuitem())
                .map(|i| (i.text().unwrap(), i.is_enabled().unwrap()))
                .collect()
        };
        let before = shown();
        assert_eq!(before.len(), 4);

        for keys in ["Mod+Alt+N", "Plus", "AudioVolumeUp"] {
            let shortcuts = HashMap::from([("core.newProject".into(), keys.into())]);
            renew_items(app, &menu, &shortcuts).unwrap();
            assert_eq!(shown(), before);
            assert_eq!(file.items().unwrap().len(), 5);
            assert!(file.items().unwrap()[2].as_predefined_menuitem().is_some());
        }
    }
}
