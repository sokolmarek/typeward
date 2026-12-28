import { openUrl } from "@tauri-apps/plugin-opener";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { notifyInfo } from "~/lib/toast";

const notOpened = (url: string) => () => notifyInfo(t("Link not opened"), url);

/** Whether a link from a document is one the user may be asked to open. */
export const isExternalLink = (url: string): boolean =>
  /^(?:https?:\/\/|mailto:)/i.test(url.trim());

/** Open a link that came out of a document, after a question that shows it. */
export function openDocumentLink(url: string): void {
  if (!isExternalLink(url)) return;
  void ipc.openExternalLink(url.trim()).catch(notOpened(url));
}

/**
 * Open one of the app's own fixed addresses. Each has to be on the
 * `opener:allow-open-url` list in `src-tauri/capabilities/default.json`.
 */
export function openAppLink(url: string): void {
  void openUrl(url).catch(notOpened(url));
}
