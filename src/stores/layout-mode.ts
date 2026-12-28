import { createSignal } from "solid-js";
import { isTauriMobile } from "~/lib/platform";

/**
 * Which of the two interfaces the app shows: the one of a computer, with a
 * sidebar, tabs and bars at the top, or the one for tablets, with everything in
 * one bar at the bottom. The choice belongs to the device, so it is not in the
 * settings file.
 *
 * Ask `viewport-store.ts` what a layout can do (`sidebarIsDrawer()` and the like)
 * and not which one it is, wherever that answers the question.
 */
export type Layout = "tablet" | "desktop";
export type LayoutChoice = "automatic" | Layout;

const STORAGE_KEY = "typeward.layout";

const stored = (): LayoutChoice => {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "tablet" || value === "desktop" ? value : "automatic";
  } catch {
    return "automatic";
  }
};

const [layoutChoice, setChoice] = createSignal<LayoutChoice>(stored());
export { layoutChoice };

export function setLayoutChoice(choice: LayoutChoice): void {
  setChoice(choice);
  try {
    if (choice === "automatic") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Without storage the choice lasts until the app is closed.
  }
}

/** A computer has one layout. A stored choice still counts there, for tests. */
export const layoutIsOffered = (): boolean => isTauriMobile();

const automaticLayout = (): Layout => (isTauriMobile() ? "tablet" : "desktop");

export const layout = (): Layout => {
  const choice = layoutChoice();
  return choice === "automatic" ? automaticLayout() : choice;
};

export const isTabletLayout = (): boolean => layout() === "tablet";
