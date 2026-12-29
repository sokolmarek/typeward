// Prevents an additional console window from appearing on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Before anything else: the worker must not register as a second instance
    // of the app, open a window, or load a webview.
    #[cfg(desktop)]
    typeward_lib::run_typst_worker_if_requested();
    typeward_lib::run()
}
