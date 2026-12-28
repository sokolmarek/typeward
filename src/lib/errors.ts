import { fromBackend } from "~/i18n/backend";

/**
 * Canonical normalizer for unknown thrown values — Tauri IPC rejections,
 * `Error` instances, strings, or serialized objects — into a readable line.
 *
 * Rust commands now reject with a plain string equal to the source error's
 * Display text (the IPC error contract), so a string rejection is the message
 * verbatim. Legacy plugin rejections and non-Error throws can still be objects,
 * so those are unwrapped by `message`/`error` field or JSON — the one thing this
 * must never produce is `[object Object]` (the historical login-error bug).
 */
export const describeIpcError = (e: unknown): string => fromBackend(ipcErrorText(e));

/** The same in the words of Rust, for code that decides by them. */
export function ipcErrorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    if (typeof o.message === "string" && o.message) return o.message;
    if (typeof o.error === "string" && o.error) return o.error;
    try {
      const j = JSON.stringify(e);
      if (j && j !== "{}") return j;
    } catch {
      /* fall through to String() */
    }
  }
  return String(e);
}

/** Whether a read failed because the file is in an older text encoding. */
export const isNotUtf8Error = (e: unknown): boolean =>
  // The wording of `NOT_UTF8` in text_encoding.rs.
  ipcErrorText(e).includes("not saved as UTF-8");

/** Whether Rust refused a folder because it is not in the projects folder. */
export const isOutsideProjectsRootError = (e: unknown): boolean =>
  // The wording of `ensure_registered_or_under_projects_root` in commands.rs.
  ipcErrorText(e).includes("outside the configured projects root");

/**
 * Whether a failed read means the file is not there, as opposed to being locked
 * or forbidden. Rust rejects with the OS message, which is translated on a
 * non-English system, so the codes decide: 2 is a missing file everywhere and 3
 * is a missing folder on Windows (file reads never produce 3 elsewhere).
 */
export function isNotFoundError(e: unknown): boolean {
  const msg = ipcErrorText(e);
  return /\bos error [23]\b/i.test(msg) || /no such file/i.test(msg);
}
