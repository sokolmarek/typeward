import { createSignal } from "solid-js";
import { updaterInstallKind } from "~/ipc";
import { isTauriMobile } from "~/lib/platform";

/** What Rust answers for a copy from the Microsoft Store. */
const STORE = "msix";

const [kind, setKind] = createSignal("unknown");
let asked: Promise<string> | null = null;

async function ask(): Promise<string> {
  try {
    setKind(await updaterInstallKind());
  } catch {
    // It stays "unknown", as for a copy that nobody packaged.
  }
  return kind();
}

/** How this copy was installed. It cannot change while the app runs, so Rust is asked once. */
export const loadInstallKind = (): Promise<string> => (asked ??= ask());

/**
 * Whether this copy looks for updates and installs them. A store does that for
 * the copies it installed. True until the kind is loaded, so whatever acts on
 * it waits for `loadInstallKind` first.
 */
export const updatesItself = (): boolean => !isTauriMobile() && kind() !== STORE;
