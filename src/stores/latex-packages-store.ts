import { listen } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";

/** The full set of LaTeX packages, an optional download on tablets. */
const [packagesStatus, setPackagesStatus] = createSignal<ipc.LatexPackagesStatus | null>(null);
const [packagesProgress, setPackagesProgress] = createSignal<ipc.LatexPackagesProgress | null>(null);

export { packagesProgress, packagesStatus };

export const inMegabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;

export async function refreshPackagesStatus(): Promise<ipc.LatexPackagesStatus | null> {
  try {
    setPackagesStatus(await ipc.latexPackagesStatus());
  } catch (e) {
    notifyError("Couldn't check the LaTeX packages", describeIpcError(e));
  }
  return packagesStatus();
}

export async function installPackages(): Promise<void> {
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
    if (await ipc.latexPackagesInstall()) {
      notifySuccess("LaTeX packages installed", "Compile the document again to use them.");
    }
  } catch (e) {
    notifyError("Couldn't install the LaTeX packages", describeIpcError(e));
  } finally {
    unlisten();
    setPackagesProgress(null);
    await refreshPackagesStatus();
  }
}

export const cancelPackages = (): Promise<void> => ipc.latexPackagesCancel();

export async function deletePackages(): Promise<void> {
  try {
    await ipc.latexPackagesDelete();
  } catch (e) {
    notifyError("Couldn't remove the LaTeX packages", describeIpcError(e));
  }
  await refreshPackagesStatus();
}

/** Points a document that lacks a package to the download. */
export async function offerLatexPackages(): Promise<void> {
  if (packagesProgress()) return;
  const status = await refreshPackagesStatus();
  if (!status || status.installed) return;
  notifyInfo(
    "This document needs more LaTeX packages",
    `The full set is a ${inMegabytes(status.downloadBytes)} download and takes ${inMegabytes(status.installedBytes)} on this tablet.`,
    {
      label: "Open Settings",
      run: () => void import("~/commands/actions").then((m) => m.openSettings("editor")),
    },
  );
}
