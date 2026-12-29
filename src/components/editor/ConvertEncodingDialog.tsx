import type { Component } from "solid-js";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { type Msg, msg, t, tr } from "~/i18n";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { openProjectFile } from "~/lib/open-project";
import { notifySuccess } from "~/lib/toast";

const ENCODINGS: [encoding: string, label: Msg][] = [
  ["windows-1252", msg("Western European (Windows-1252, Latin-1)")],
  ["iso-8859-15", msg("Western European (Latin-9)")],
  ["macintosh", msg("Western European (Mac OS Roman)")],
  ["windows-1250", msg("Central European (Windows-1250)")],
  ["iso-8859-2", msg("Central European (Latin-2)")],
  ["windows-1257", msg("Baltic (Windows-1257)")],
  ["windows-1251", msg("Cyrillic (Windows-1251)")],
  ["koi8-r", msg("Cyrillic (KOI8-R)")],
  ["windows-1253", msg("Greek (Windows-1253)")],
  ["windows-1254", msg("Turkish (Windows-1254, Latin-5)")],
  ["shift_jis", msg("Japanese (Shift JIS)")],
  ["euc-jp", msg("Japanese (EUC-JP)")],
  ["gb18030", msg("Chinese, simplified (GB 18030)")],
  ["big5", msg("Chinese, traditional (Big5)")],
  ["euc-kr", msg("Korean (EUC-KR)")],
  ["utf-16le", msg("UTF-16 (little endian)")],
  ["utf-16be", msg("UTF-16 (big endian)")],
];

/**
 * Offered for a text file the editor cannot open because it is not UTF-8. Saves
 * a converted copy beside it; the original is never written to.
 */
export const ConvertEncodingDialog: Component<{
  projectRoot: string;
  /** The file in question, or null while the dialog is closed. */
  relPath: string | null;
  onClose: () => void;
}> = (props) => {
  const [encoding, setEncoding] = createSignal("");
  const [shown, setShown] = createSignal<ipc.EncodingPreview | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  let latest = 0;

  const preview = async (relPath: string, chosen?: string): Promise<void> => {
    const request = ++latest;
    setError(null);
    try {
      const result = await ipc.previewTextEncoding(props.projectRoot, relPath, chosen);
      if (request !== latest) return;
      setShown(result);
      setEncoding(result.encoding);
    } catch (e) {
      if (request !== latest) return;
      setShown(null);
      setError(describeIpcError(e));
    }
  };

  createEffect(
    on(
      () => props.relPath,
      (relPath) => {
        latest++;
        setShown(null);
        setError(null);
        if (relPath) inBackground(preview(relPath));
      },
    ),
  );

  // A document can name an encoding that is not one of the common ones.
  const options = () =>
    encoding() === "" || ENCODINGS.some(([id]) => id === encoding())
      ? ENCODINGS
      : [...ENCODINGS, [encoding(), encoding()] as [string, Msg]];

  const convert = async (): Promise<void> => {
    const relPath = props.relPath;
    const root = props.projectRoot;
    if (!relPath || saving()) return;
    setSaving(true);
    try {
      const copy = await ipc.convertTextCopy(root, relPath, encoding());
      notifyLocalPathsChanged(root, { changed: [copy] });
      props.onClose();
      notifySuccess(
        t('Saved "{name}"', { name: copy }),
        relPath.toLowerCase().endsWith(".tex")
          ? t(
              "The original file is unchanged. If your document sets another encoding with the inputenc package, change it to utf8, and use the new file name where the old one is included.",
            )
          : t("The original file is unchanged."),
      );
      await openProjectFile(copy);
    } catch (e) {
      setError(describeIpcError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={props.relPath !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={t("This file is not UTF-8")}
      description={t(
        '"{file}" is saved in an older text encoding. Typeward edits UTF-8 only, because saving the file any other way would damage its accented letters. It can save a UTF-8 copy and leave the original as it is.',
        { file: props.relPath ?? "" },
      )}
      widthClass="w-[560px]"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={props.onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!shown()?.fits}
            loading={saving()}
            onClick={() => inBackground(convert())}
          >
            {t("Save a UTF-8 copy")}
          </Button>
        </>
      }
    >
      <label class="flex flex-wrap items-center justify-between gap-2 text-sm font-medium text-fg-1">
        {t("Encoding of the original")}
        <select
          autofocus
          value={encoding()}
          onChange={(e) => {
            setEncoding(e.currentTarget.value);
            if (props.relPath) inBackground(preview(props.relPath, e.currentTarget.value));
          }}
          class="glass-inset h-8 max-w-full rounded-md px-2.5 text-sm font-normal text-fg-1 outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)]"
        >
          <For each={options()}>
            {([id, label]) => (
              <option value={id} selected={id === encoding()}>
                {tr(label)}
              </option>
            )}
          </For>
        </select>
      </label>
      <div aria-live="polite" class="mt-3 text-sm text-fg-2">
        <Show when={error()}>
          <p role="alert" class="text-[var(--color-err)]">
            {error()}
          </p>
        </Show>
        <Show when={shown()}>
          {(result) => (
            <>
              <Show when={!result().fits}>
                <p class="mb-2 text-[var(--color-err)]">
                  {t("Parts of the file have no meaning in this encoding, so it cannot be the right one.")}
                </p>
              </Show>
              <Show
                when={result().lines.length > 0}
                fallback={<p>{t("The file has no accented or special letters to compare.")}</p>}
              >
                <p>{t("These lines should read correctly. If not, try another encoding.")}</p>
                <pre class="glass-inset mono scroll mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md p-2.5 text-xs text-fg-1">
                  {result().lines.join("\n")}
                </pre>
              </Show>
            </>
          )}
        </Show>
      </div>
    </Dialog>
  );
};
