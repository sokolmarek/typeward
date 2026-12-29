import { createSignal } from "solid-js";

/**
 * Which sync dialog is open. Kept apart from the components, so that a toast of
 * the engine can open one: engine code never imports a component module.
 */
export type SyncDialog = "conflicts" | "missing-files";

const [syncDialog, setSyncDialog] = createSignal<SyncDialog | null>(null);

export { setSyncDialog, syncDialog };
