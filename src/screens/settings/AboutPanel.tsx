import type { Component } from "solid-js";
import { Show, createSignal } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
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
        title={t("About Typeward")}
        subtitle={t("The installed build and how updates are handled.")}
      >
        <Row setting="version" hint={t("The version of Typeward you're running.")}>
          <span class="mono select-text text-sm text-fg-1">
            {__APP_VERSION__}
          </span>
        </Row>
        <Show when={!isTauriMobile()}>
          <Row
            setting="check-updates"
            hint={t("Look for a newer release right now. This is a plain HTTPS request to GitHub; no identifiers are sent.")}
          >
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              loading={checking()}
              onClick={() => inBackground(check())}
            >
              {checking() ? t("Checking…") : t("Check now")}
            </Button>
          </Row>
          <ToggleRow
            setting="auto-updates"
            hint={t("Shortly after launch, look for a newer release and prompt you to install it. The check is a plain HTTPS GET to GitHub with no identifiers, and updates never install without your confirmation.")}
            checked={updatesCheckAutomatically()}
            onChange={setUpdatesCheckAutomatically}
          />
        </Show>
      </Card>
    </div>
  );
};
