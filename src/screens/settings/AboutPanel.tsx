import { ExternalLink } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createSignal } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { type Msg, msg, t, tr } from "~/i18n";
import { APP_LINKS, openAppLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import { updatesItself } from "~/lib/install-kind";
import { checkForUpdates } from "~/lib/updater";
import { setUpdatesCheckAutomatically, updatesCheckAutomatically } from "~/stores/settings-store";
import { Card, Row, ToggleRow } from "./panel-parts";
import { SETTINGS, type SettingId } from "./settings-index";

const PAGES: { setting: SettingId; hint: Msg; url: string }[] = [
  {
    setting: "documentation",
    hint: msg("Guides and reference on typeward.com."),
    url: APP_LINKS.documentation,
  },
  {
    setting: "whats-new",
    hint: msg("What changed in each version."),
    url: APP_LINKS.whatsNew,
  },
  {
    setting: "privacy-policy",
    hint: msg("What Typeward stores and what it sends over the network."),
    url: APP_LINKS.privacyPolicy,
  },
  {
    setting: "licenses",
    hint: msg("The license of Typeward and of the components it uses."),
    url: APP_LINKS.licenses,
  },
];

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
        <Show when={updatesItself()}>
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
        <For each={PAGES}>
          {(page) => (
            <Row setting={page.setting} hint={tr(page.hint)}>
              <Button
                variant="secondary"
                size="sm"
                class="h-8"
                aria-label={t("{label}: open", { label: SETTINGS[page.setting].label })}
                trailingIcon={<ExternalLink class="ui-icon-sm" />}
                onClick={() => openAppLink(page.url)}
              >
                {t("Open")}
              </Button>
            </Row>
          )}
        </For>
      </Card>
    </div>
  );
};
