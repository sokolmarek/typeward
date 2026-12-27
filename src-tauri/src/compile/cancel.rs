//! Compiles in flight, so the Stop button can end one by its id.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use tokio::sync::watch;

/// Stable marker string `compile_latex`/`compile_typst` reject with when the
/// run was cancelled via `compile_cancel`. The frontend keys on it verbatim
/// (commands reject with the plain Display string) to return the UI to idle
/// instead of surfacing an error. Mirrored by `COMPILE_CANCELLED` in
/// `src/commands/compile-runner.ts` — keep the two in sync.
pub const COMPILE_CANCELLED: &str = "compile-cancelled";

/// Caller-supplied compile ids key a process-global map, so bound them like
/// AI stream ids: short ASCII only, no metacharacters, no unbounded growth.
const MAX_COMPILE_ID_LEN: usize = 64;

fn validate_compile_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > MAX_COMPILE_ID_LEN
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("invalid compile id".into());
    }
    Ok(())
}

/// In-flight compiles keyed by the caller-supplied compile id. The watch
/// sender fans the cancel flag out to every subprocess pass of that compile;
/// removing it (deregistration) makes any pending wait pend forever, which is
/// fine — the compile is already over.
fn active_compiles() -> &'static Mutex<HashMap<String, watch::Sender<bool>>> {
    static MAP: OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Deregisters the compile id on drop, so every exit path (success, error,
/// early `?`) releases the handle and a cancel for a finished compile stays a
/// quiet no-op instead of poking a stale entry.
pub(super) struct CancelRegistration(Option<String>);

impl Drop for CancelRegistration {
    fn drop(&mut self) {
        if let Some(id) = self.0.take() {
            active_compiles()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
        }
    }
}

/// Register an optional caller-supplied compile id and hand back the receiver
/// its subprocess passes select on. `None` id = a legacy caller that never
/// cancels; the run proceeds with no handle.
pub(super) fn register_compile(
    compile_id: Option<String>,
) -> Result<(Option<watch::Receiver<bool>>, CancelRegistration), String> {
    let Some(id) = compile_id else {
        return Ok((None, CancelRegistration(None)));
    };
    validate_compile_id(&id)?;
    let (tx, rx) = watch::channel(false);
    let mut map = active_compiles().lock().unwrap_or_else(|e| e.into_inner());
    // A duplicate would orphan the first registration's cancel handle.
    if map.contains_key(&id) {
        return Err("a compile with this id is already running".into());
    }
    map.insert(id.clone(), tx);
    drop(map);
    Ok((Some(rx), CancelRegistration(Some(id))))
}

/// Resolves when the compile's cancel flag fires; pends forever when the run
/// has no cancel handle (no compileId supplied, or the sender already gone).
pub(crate) async fn wait_cancelled(rx: &mut Option<watch::Receiver<bool>>) {
    let Some(rx) = rx else {
        return std::future::pending().await;
    };
    loop {
        if *rx.borrow() {
            return;
        }
        if rx.changed().await.is_err() {
            return std::future::pending().await;
        }
    }
}

/// Fire the cancel flag of a running compile. An unknown id is a normal race
/// (it finished just before the click), not an error.
pub(super) fn cancel(compile_id: &str) -> Result<(), String> {
    validate_compile_id(compile_id)?;
    if let Some(tx) = active_compiles()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(compile_id)
    {
        let _ = tx.send(true);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compile_id_validation_allows_uuid_shaped_ids_only() {
        assert!(validate_compile_id("0f2a4c66-1d2e-4f3a-9b8c-7d6e5f4a3b2c").is_ok());
        assert!(validate_compile_id("build_42").is_ok());
        assert!(validate_compile_id("").is_err());
        assert!(validate_compile_id(&"x".repeat(MAX_COMPILE_ID_LEN + 1)).is_err());
        assert!(validate_compile_id("id with spaces").is_err());
        assert!(validate_compile_id("../escape").is_err());
    }

    #[test]
    fn register_compile_rejects_duplicates_and_deregisters_on_drop() {
        let id = "test-registration-guard".to_string();
        let (rx, guard) = register_compile(Some(id.clone())).expect("first registration");
        assert!(rx.is_some());
        assert!(register_compile(Some(id.clone())).is_err());
        drop(guard);
        // Dropped guard released the slot — the same id registers again.
        let (_, guard2) = register_compile(Some(id)).expect("re-registration after drop");
        drop(guard2);
    }

    #[test]
    fn compile_cancel_on_an_unknown_id_is_a_quiet_no_op() {
        assert!(cancel("never-registered").is_ok());
        assert!(cancel("bad id!").is_err());
    }
}
