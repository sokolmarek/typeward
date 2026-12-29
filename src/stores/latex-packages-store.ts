import { listen } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import { t } from "~/i18n";
import { number } from "~/i18n/format";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";

/** The full set of LaTeX packages, an optional download on tablets. */
const [packagesStatus, setPackagesStatus] = createSignal<ipc.LatexPackagesStatus | null>(null);
const [packagesProgress, setPackagesProgress] = createSignal<ipc.LatexPackagesProgress | null>(null);

export { packagesProgress, packagesStatus };

export const inMegabytes = (bytes: number): string => `${number(Math.round(bytes / 1e6))}\u00a0MB`;

export async function refreshPackagesStatus(): Promise<ipc.LatexPackagesStatus | null> {
  try {
    const status = await ipc.latexPackagesStatus();
    setPackagesStatus(status);
    // The download runs in Rust and outlives a page that is loaded again.
    if (status.installing && !packagesProgress()) inBackground(showProgress(untilInstalled));
  } catch (e) {
    notifyError(t("Couldn't check the LaTeX packages"), describeIpcError(e));
  }
  return packagesStatus();
}

async function untilInstalled(): Promise<void> {
  while ((await ipc.latexPackagesStatus()).installing) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function showProgress(work: () => Promise<void>): Promise<void> {
  const before = packagesStatus();
  setPackagesProgress({
    step: "download",
    done: before?.downloaded ?? 0,
    total: before?.downloadBytes ?? 1,
  });
  const unlisten = await listen<ipc.LatexPackagesProgress>("latex-packages:progress", (e) =>
    setPackagesProgress(e.payload),
  );
  try {
    await work();
  } catch (e) {
    notifyError(t("Couldn't install the LaTeX packages"), describeIpcError(e));
  } finally {
    unlisten();
    setPackagesProgress(null);
    await refreshPackagesStatus();
  }
}

export const installPackages = (): Promise<void> =>
  showProgress(async () => {
    if (await ipc.latexPackagesInstall()) {
      notifySuccess(
        t("LaTeX packages installed"),
        t("Compile the document again to use them."),
      );
    }
  });

export const cancelPackages = (): Promise<void> => ipc.latexPackagesCancel();

export async function deletePackages(): Promise<void> {
  try {
    await ipc.latexPackagesDelete();
  } catch (e) {
    notifyError(t("Couldn't remove the LaTeX packages"), describeIpcError(e));
  }
  await refreshPackagesStatus();
}

/** Points a document that lacks a package to the download. */
export async function offerLatexPackages(): Promise<void> {
  if (packagesProgress()) return;
  const status = await refreshPackagesStatus();
  if (!status || status.installed) return;
  notifyInfo(
    t("This document needs more LaTeX packages"),
    t("The full set is a {download} download and takes {size} on this tablet.", {
      download: inMegabytes(status.downloadBytes),
      size: inMegabytes(status.installedBytes),
    }),
    {
      label: t("Open Settings"),
      run: () => inBackground(import("~/commands/actions").then((m) => m.openSettings("latex-packages"))),
    },
  );
}
