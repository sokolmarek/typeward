//! Keeps the macOS menu bar in step with the shortcuts the user chose. The
//! system takes a menu item's shortcut before the webview sees the key, so an
//! item left on its old one would go on running its command.

use std::collections::HashMap;

use tauri::AppHandle;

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
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    for item in menu.items().map_err(|e| e.to_string())? {
        let Some(submenu) = item.as_submenu() else {
            continue;
        };
        for id in COMMAND_ITEMS {
            let Some(item) = submenu.get(id) else {
                continue;
            };
            if let Some(item) = item.as_menuitem() {
                item.set_accelerator(shortcuts.get(id).map(|s| accelerator(s)))
                    .map_err(|e| e.to_string())?;
            }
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
}
