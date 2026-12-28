import { createSignal } from "solid-js";

/**
 * Route the user came from before navigating to a "modal" screen (Settings).
 * Drives the back affordance so we don't bounce to /projects when the user
 * was deep in the editor.
 *
 * Set this *before* navigating to Settings; the Settings screen reads it on
 * back-button click and clears it after navigating.
 */
const [previousRoute, setPreviousRoute] = createSignal<string | null>(null);

export { previousRoute, setPreviousRoute };

/**
 * What the Settings screen should open at: a section or a setting of
 * `settings-index.ts`. Set before navigating to /settings; the screen takes it
 * once and ignores an id it does not know.
 */
const [settingsSectionIntent, setSettingsSectionIntent] = createSignal<
  string | null
>(null);

export { settingsSectionIntent, setSettingsSectionIntent };
