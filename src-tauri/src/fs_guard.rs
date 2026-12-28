//! The fs plugin without its way around the scope on mobile.
//!
//! There the plugin opens every `file:` and `content:` address that the web view
//! names, and checks the scope for plain paths only. So a script in a hostile
//! document could read and replace the app's own settings. The app itself names
//! plain paths: files outside its folder go through `android.rs`.

use tauri::ipc::{Invoke, InvokeBody};
use tauri::plugin::Plugin;
use tauri::{AppHandle, RunEvent, Runtime};
use tauri_plugin_fs::SafeFilePath;

/// Every address-taking command passes it as a top-level argument, or in a header
/// when the body holds the bytes to write.
fn names_an_address(body: &InvokeBody, path_header: Option<&[u8]>) -> bool {
    let is_address = |s: &str| matches!(s.parse(), Ok(SafeFilePath::Url(_)));
    let in_body = match body {
        InvokeBody::Json(serde_json::Value::Object(args)) => {
            args.values().filter_map(|v| v.as_str()).any(is_address)
        }
        _ => false,
    };
    in_body
        || path_header.is_some_and(|raw| {
            is_address(&percent_encoding::percent_decode(raw).decode_utf8_lossy())
        })
}

#[cfg_attr(test, allow(dead_code))] // Desktop runs the test, not the plugin.
pub struct Guarded<P>(pub P);

impl<R: Runtime, P: Plugin<R>> Plugin<R> for Guarded<P> {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(
        &mut self,
        app: &AppHandle<R>,
        config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        self.0.initialize(app, config)
    }

    fn on_event(&mut self, app: &AppHandle<R>, event: &RunEvent) {
        self.0.on_event(app, event)
    }

    fn extend_api(&mut self, invoke: Invoke<R>) -> bool {
        let message = &invoke.message;
        let header = message.headers().get("path").map(|v| v.as_bytes());
        if names_an_address(message.payload(), header) {
            invoke
                .resolver
                .reject("only paths can be used here, not addresses");
            return true;
        }
        self.0.extend_api(invoke)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn addresses_are_found_wherever_a_command_takes_a_path() {
        let json = |v| InvokeBody::Json(v);
        for hostile in [
            json(json!({ "path": "file:///data/data/app/settings.json" })),
            json(json!({ "path": " FILE:///data/data/app/settings.json" })),
            json(json!({ "path": "content://some.app/1", "options": {} })),
            json(json!({ "fromPath": "/a", "toPath": "file:///b" })),
        ] {
            assert!(names_an_address(&hostile, None), "{hostile:?}");
        }
        let bytes = InvokeBody::Raw(b"text".to_vec());
        assert!(names_an_address(&bytes, Some(b"file%3A%2F%2F%2Fb")));

        assert!(!names_an_address(&bytes, Some(b"%2Fdata%2Fmain.tex")));
        assert!(!names_an_address(
            &json(
                json!({ "path": "/data/P\u{159}\u{ed}loha: 1.tex", "options": { "baseDir": 1 } })
            ),
            None
        ));
        assert!(!names_an_address(&json(json!({ "rid": 3 })), None));
    }
}
