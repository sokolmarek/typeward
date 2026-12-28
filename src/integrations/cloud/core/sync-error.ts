import { type Msg, tr, type Values } from "~/i18n";

/**
 * Why sync itself could not handle a file. The sync state on disk keeps the
 * English text with its values, so the reason can be shown in any language.
 */
export class SyncError extends Error {
  constructor(
    readonly text: Msg,
    readonly values: Values = {},
  ) {
    super(tr(text, values));
  }
}
