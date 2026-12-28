import { Trash2 } from "lucide-solid";
import type { Component } from "solid-js";
import { Button } from "~/components/primitives/Button";
import * as ipc from "~/ipc";
import { closeProject } from "~/lib/open-project";
import { Card } from "./panel-parts";

const resetAppData = async (): Promise<void> => {
  let proceed = false;
  try {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    proceed = await ask(
      "Reset Typeward to its defaults? Settings, theme preferences, and local UI state are cleared; project files on disk are untouched. The app reloads afterwards.",
      {
        title: "Reset local app data",
        kind: "warning",
        okLabel: "Reset and reload",
        cancelLabel: "Cancel",
      },
    );
  } catch {
    proceed = window.confirm("Reset Typeward to its defaults and reload?");
  }
  if (!proceed) return;
  // The open project stays loaded behind this screen. The reload would drop its
  // unsaved text without a word, and leave its language server and watcher
  // running in Rust with nobody to stop them.
  if (!(await closeProject())) return;
  try {
    await ipc.resetSettings();
  } catch {
    // settings.json may not exist yet — the reload boots on defaults anyway.
  }
  try {
    localStorage.clear();
  } catch {
    /* storage unavailable */
  }
  window.location.reload();
};

export const SecurityPanel: Component = () => {
  return (
    <div class="space-y-3">
      <Card title="Danger zone">
        <div class="flex items-center gap-4 px-5 py-4">
          <div
            class="flex h-9 w-9 items-center justify-center rounded-md"
            style={{ background: "color-mix(in srgb, var(--color-err) 10%, transparent)" }}
          >
            <Trash2 size={14} style={{ color: "var(--color-err)" }} />
          </div>
          <div class="flex-1">
            <div class="text-base font-medium" style={{ color: "var(--color-err)" }}>
              Reset local app data
            </div>
            <div class="mt-0.5 text-xs text-fg-2">
              Restores default settings and clears local UI state. Your project
              files on disk are untouched; the app reloads afterwards.
            </div>
          </div>
          <Button
            variant="danger"
            size="sm"
            class="h-8"
            onClick={() => void resetAppData()}
          >
            Reset
          </Button>
        </div>
      </Card>
    </div>
  );
};
