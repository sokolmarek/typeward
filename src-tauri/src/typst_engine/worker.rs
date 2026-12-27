//! The child process: one JSON request per line on stdin, one JSON reply per
//! line on stdout.

use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::Duration;

use super::engine::Engine;
use super::{Request, Response};

/// Fonts and memoized layouts take real memory, so a worker nobody has used
/// for a while gives it back. The next compile starts a new one.
const IDLE_EXIT: Duration = Duration::from_secs(30 * 60);

/// Deeply nested documents recurse, and the default stack of a Windows main
/// thread is only 1 MiB.
const STACK_BYTES: usize = 64 * 1024 * 1024;

pub fn run() {
    let (tx, rx) = mpsc::channel::<String>();
    let engine = std::thread::Builder::new()
        .name("typst".into())
        .stack_size(STACK_BYTES)
        .spawn(move || {
            // A panic only ends this thread. Without the exit the process would
            // live on and the app would wait for a reply that never comes.
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| serve(&rx)));
            std::process::exit(1);
        });
    if engine.is_err() {
        std::process::exit(1);
    }
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if tx.send(line).is_err() {
            break;
        }
    }
    // The app is gone. Exit from here rather than after the current compile:
    // a document that never finishes would otherwise outlive the editor.
    std::process::exit(0);
}

fn serve(rx: &mpsc::Receiver<String>) {
    let mut engine = Engine::default();
    while let Ok(line) = rx.recv_timeout(IDLE_EXIT) {
        let Ok(request) = serde_json::from_str::<Request>(&line) else {
            std::process::exit(1);
        };
        let response = match request {
            Request::Compile(req) => Response::Compiled(engine.compile(&req)),
            Request::Forward { root, file, line } => Response::Location {
                at: engine.forward(&root, &file, line),
            },
            Request::Inverse { root, page, x, y } => Response::Location {
                at: engine.inverse(&root, page, x, y),
            },
        };
        let Ok(mut text) = serde_json::to_string(&response) else {
            std::process::exit(1);
        };
        text.push('\n');
        let mut out = std::io::stdout().lock();
        if out
            .write_all(text.as_bytes())
            .and_then(|()| out.flush())
            .is_err()
        {
            break;
        }
    }
    std::process::exit(0);
}
