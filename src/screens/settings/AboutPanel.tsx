import type { Component } from "solid-js";
import { Show, createSignal } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { isTauriMobile } from "~/lib/platform";
import { checkForUpdates } from "~/lib/updater";
import { setUpdatesCheckAutomatically, updatesCheckAutomatically } from "~/stores/settings-store";
import { Card, Row, ToggleRow } from "./panel-parts";

export const AboutPanel: Component = () => {
  const [checking, setChecking] = createSignal(false);

  const check = async () => {
    if (checking()) return;
    setChecking(true);
    try {
      await checkForUpdates({ silent: false });
    } finally {
      setChecking(false);
    }
  };

  return (
    <div class="space-y-3">
      <Card
        title="About Typeward"
        subtitle="The installed build and how updates are handled."
      >
        <Row label="Version" hint="The version of Typeward you're running.">
          <span class="mono select-text text-sm text-fg-1">
            {__APP_VERSION__}
          </span>
        </Row>
        <Show when={!isTauriMobile()}>
          <Row
            label="Check for updates"
            hint="Look for a newer release right now. This is a plain HTTPS request to GitHub; no identifiers are sent."
          >
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              disabled={checking()}
              onClick={() => void check()}
            >
              {checking() ? "Checking…" : "Check now"}
            </Button>
          </Row>
          <ToggleRow
            label="Check automatically"
            hint="Shortly after launch, look for a newer release and prompt you to install it. The check is a plain HTTPS GET to GitHub with no identifiers, and updates never install without your confirmation."
            checked={updatesCheckAutomatically()}
            onChange={setUpdatesCheckAutomatically}
          />
        </Show>
      </Card>
    </div>
  );
};
