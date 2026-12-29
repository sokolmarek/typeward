import { t } from "~/i18n";

/**
 * Platform-native names for OS surfaces the UI points users at — copy that
 * names the wrong app ("Explorer" on a Mac) reads as broken. The single home
 * for navigator.platform sniffing.
 */

function platform(): string {
  return typeof navigator !== "undefined" ? navigator.platform.toLowerCase() : "";
}

export function fileManagerLabel(): string {
  const p = platform();
  if (p.includes("mac")) return t("Reveal in Finder");
  if (p.includes("win")) return t("Show in Explorer");
  return t("Show in file manager");
}

/** Goes on after "to the", which some languages decline it for. */
export function trashLabel(): string {
  const p = platform();
  if (p.includes("win")) return t("Recycle Bin##moved to the");
  if (p.includes("mac")) return t("Trash##moved to the");
  return t("system trash##moved to the");
}
