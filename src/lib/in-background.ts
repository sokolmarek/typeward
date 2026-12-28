import { t } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import { notifyError } from "~/lib/toast";

/**
 * Starts work that nobody waits for, which is what most clicks do. Work that
 * reports its own failures never rejects. For the rest this is the only place
 * where a failure can still reach the person: without it, the click looks as if
 * it did nothing.
 *
 * Takes a promise or a function that returns one. Any other value has nothing
 * left to fail, such as what the refetch of a resource can return.
 *
 * Work that the app repeats by itself should end in a `.catch` of its own, or
 * the same message comes up over and over.
 */
export function inBackground(work: unknown, title?: string): void {
  Promise.resolve(typeof work === "function" ? (work() as unknown) : work).catch((e: unknown) =>
    notifyError(title ?? t("Something went wrong"), describeIpcError(e)),
  );
}
