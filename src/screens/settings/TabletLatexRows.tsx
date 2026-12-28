import { type Component, Show, createSignal, onMount } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { inBackground } from "~/lib/in-background";
import {
  cancelPackages,
  deletePackages,
  inMegabytes,
  installPackages,
  packagesProgress,
  packagesStatus,
  refreshPackagesStatus,
} from "~/stores/latex-packages-store";
import { Row } from "./panel-parts";
import { SETTINGS } from "./settings-index";

/** The built-in LaTeX engine and the packages that can be added to it. */
export const TabletLatexRows: Component = () => {
  const [confirming, setConfirming] = createSignal(false);
  onMount(() => inBackground(refreshPackagesStatus()));
  const percent = () => {
    const p = packagesProgress();
    return p ? Math.min(100, Math.floor((p.done / p.total) * 100)) : 0;
  };
  const hint = () => {
    const s = packagesStatus();
    const what =
      "Beamer, biblatex, TikZ, scientific and font packages from TeX Live, for documents that need more than the basic files.";
    if (!s) return what;
    if (packagesProgress()?.step === "unpack") return `Checking and unpacking, ${percent()} %.`;
    if (packagesProgress()) {
      return `Downloading, ${percent()} % of ${inMegabytes(s.downloadBytes)}. You can go on writing, but keep the app open.`;
    }
    if (s.installed) return `${what} Installed, ${inMegabytes(s.installedBytes)}.`;
    const size = `The download is ${inMegabytes(s.downloadBytes)} and takes ${inMegabytes(s.installedBytes)} on this tablet.`;
    return s.downloaded > 0
      ? `${what} ${size} ${inMegabytes(s.downloaded)} are already here, and the download goes on from there.`
      : `${what} ${size}`;
  };

  return (
    <>
      <Row
        setting="builtin-latex"
        hint="pdfLaTeX with BibTeX, Biber and makeindex, built into the app. XeLaTeX and LuaLaTeX do not run on tablets yet."
      >
        <span class="text-sm text-fg-2">Built in</span>
      </Row>
      <Row setting="latex-packages" hint={hint()}>
        <Show
          when={!packagesProgress()}
          fallback={
            <Button class="h-11" onClick={() => inBackground(cancelPackages())}>
              Stop
            </Button>
          }
        >
          <Show
            when={packagesStatus()?.installed}
            fallback={
              <div class="flex gap-2">
                <Show when={packagesStatus()?.downloaded}>
                  <Button variant="ghost" class="h-11" onClick={() => inBackground(deletePackages())}>
                    Discard
                  </Button>
                </Show>
                <Button
                  class="h-11"
                  disabled={!packagesStatus()}
                  onClick={() => inBackground(installPackages())}
                >
                  {packagesStatus()?.downloaded ? "Continue" : "Download"}
                </Button>
              </div>
            }
          >
            <Button variant="ghost" class="h-11" onClick={() => setConfirming(true)}>
              Remove…
            </Button>
          </Show>
        </Show>
      </Row>
      <Show when={packagesProgress()}>
        <div class="px-5 pb-4">
          <div
            role="progressbar"
            aria-label={SETTINGS["latex-packages"].label}
            aria-valuenow={percent()}
            aria-valuemin={0}
            aria-valuemax={100}
            class="h-1.5 overflow-hidden rounded-full bg-[var(--color-control-fill)]"
          >
            <div
              class="h-full rounded-full"
              style={{ width: `${percent()}%`, background: "var(--color-accent-1)" }}
            />
          </div>
        </div>
      </Show>
      <Dialog
        open={confirming()}
        onOpenChange={setConfirming}
        title="Remove the LaTeX packages?"
        footer={
          <>
            <Button class="h-11" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              class="h-11"
              onClick={() => {
                setConfirming(false);
                inBackground(deletePackages());
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p class="text-base text-fg-2">
          Documents that use them do not compile until you download them again. This frees{" "}
          {inMegabytes(packagesStatus()?.installedBytes ?? 0)}.
        </p>
      </Dialog>
    </>
  );
};
