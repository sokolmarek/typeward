import { touchAffordances } from "~/stores/viewport-store";
import { type SectionId, type SettingId, rowAbove } from "./settings-index";

/** A section, and maybe the row in it that somebody is looking for. */
export interface SettingsTarget {
  section: SectionId;
  setting?: SettingId;
  /** A command of the keyboard section. */
  command?: string;
}

const MARKED_FOR_MS = 2000;

let unmark = () => {};

const find = (panel: HTMLElement, attribute: string, id: string): HTMLElement | null =>
  panel.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(id)}"]`);

/** Empties a filter field the way typing would. */
export function clearSearchField(field: HTMLInputElement): void {
  field.value = "";
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

function rowOf(panel: HTMLElement, { setting, command }: SettingsTarget): HTMLElement | null {
  if (command) {
    const row = find(panel, "data-command", command);
    if (row) return row;
    // The filter of the list still hides it.
    const filter = panel.querySelector<HTMLInputElement>('input[type="search"]');
    if (filter?.value) clearSearchField(filter);
    return find(panel, "data-command", command);
  }
  for (let id = setting; id; id = rowAbove(id)) {
    const row = find(panel, "data-setting", id);
    if (row) return row;
  }
  return null;
}

function focusControl(row: HTMLElement): void {
  const control =
    row.querySelector<HTMLElement>('input[type="search"]') ??
    row.querySelector<HTMLElement>(
      'input:not(:disabled), button:not(:disabled):not([tabindex="-1"]), [role="slider"]',
    );
  if (!control) return;
  // A field would bring up the keyboard, over the row that was asked for.
  const isField = control.matches("input:not([type=checkbox]):not([type=range])");
  if (isField && touchAffordances()) return;
  control.focus({ preventScroll: true });
}

/** `scrollIntoView` moves the whole screen as well, and the top bar is gone. */
function scrollTo(panel: HTMLElement, row: HTMLElement): void {
  const { top, height } = row.getBoundingClientRect();
  // The top of a whole card says more than its middle.
  const above = row.matches("section") ? 0 : Math.max(0, (panel.clientHeight - height) / 2);
  panel.scrollTop += top - panel.getBoundingClientRect().top - above;
}

/** Scrolls to a row, puts the focus on its control, and marks it for a moment. */
export function revealRow(panel: HTMLElement, target: SettingsTarget): void {
  const row = rowOf(panel, target);
  if (!row) return;
  scrollTo(panel, row);
  focusControl(row);
  unmark();
  row.setAttribute("data-found", "");
  const timer = setTimeout(() => unmark(), MARKED_FOR_MS);
  unmark = () => {
    clearTimeout(timer);
    row.removeAttribute("data-found");
  };
}
