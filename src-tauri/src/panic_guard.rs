//! Turns a panic inside an IPC command into an error the interface can show.
//!
//! Commands that do their work in `spawn_blocking` get this from tokio. The
//! others do not: a panic in a sync command unwinds into the webview's native
//! callback, which ends the process, and a panic in an async command drops its
//! task without an answer, so the promise in the webview never settles.

use std::future::Future;
use std::panic::{AssertUnwindSafe, catch_unwind};

use futures_util::FutureExt;
use tauri::Runtime;
use tauri::ipc::Invoke;

const MESSAGE: &str =
    "Typeward ran into an internal error. Try again, and restart the app if it keeps happening.";

/// Run the generated command handler. Covers every sync command.
pub fn dispatch<R: Runtime>(handler: impl Fn(Invoke<R>) -> bool, invoke: Invoke<R>) -> bool {
    let resolver = invoke.resolver.clone();
    // Nothing is shared with the caller except state behind locks, and those
    // tolerate a holder that panicked.
    catch_unwind(AssertUnwindSafe(|| handler(invoke))).unwrap_or_else(|_| {
        resolver.reject(MESSAGE);
        true
    })
}

/// Run the body of an async command, or of a task the interface waits for.
pub async fn contain<T>(work: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    AssertUnwindSafe(work)
        .catch_unwind()
        .await
        .unwrap_or_else(|_| Err(MESSAGE.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
    use tauri::webview::InvokeRequest;

    #[tauri::command]
    fn sync_panic() -> Result<(), String> {
        panic!("sync")
    }

    #[tauri::command]
    async fn async_panic() -> Result<(), String> {
        contain(async { panic!("async") }).await
    }

    #[tauri::command]
    async fn blocking_panic() -> Result<(), String> {
        tokio::task::spawn_blocking(|| panic!("blocking"))
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    async fn healthy() -> Result<String, String> {
        contain(async { Ok("fine".to_string()) }).await
    }

    #[test]
    fn a_panicking_command_answers_with_an_error_and_the_app_goes_on() {
        let handler: fn(Invoke<tauri::test::MockRuntime>) -> bool =
            tauri::generate_handler![sync_panic, async_panic, blocking_panic, healthy];
        let app = mock_builder()
            .invoke_handler(move |invoke| dispatch(handler, invoke))
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        // The app's own origin, which differs per platform.
        let origin = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        let call = |cmd: &str| {
            get_ipc_response(
                &window,
                InvokeRequest {
                    cmd: cmd.into(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: origin.parse().unwrap(),
                    body: InvokeBody::default(),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_string(),
                },
            )
        };
        for _ in 0..2 {
            assert_eq!(call("sync_panic").unwrap_err(), MESSAGE);
            assert_eq!(call("async_panic").unwrap_err(), MESSAGE);
            assert!(call("blocking_panic").is_err());
            let answer: String = call("healthy").unwrap().deserialize().unwrap();
            assert_eq!(answer, "fine");
        }
    }
}
