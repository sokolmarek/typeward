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
 * Where the app itself leads. The addresses are fixed: nothing of a document or
 * of the settings goes into one.
 */
export const APP_LINKS = {
  documentation: "https://typeward.com/",
  whatsNew: "https://typeward.com/reference/whats-new/",
  privacyPolicy: "https://typeward.com/privacy/",
  licenses: "https://typeward.com/reference/license/",
  newIssue: "https://github.com/sokolmarek/typeward/issues/new",
  latestRelease: "https://github.com/sokolmarek/typeward/releases/latest",
} as const;

/**
 * Open one of the app's own fixed addresses. Each has to be on the
 * `opener:allow-open-url` list in `src-tauri/capabilities/default.json`.
 */
export function openAppLink(url: string): void {
  void openUrl(url).catch(notOpened(url));
}
