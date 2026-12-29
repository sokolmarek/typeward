/**
 * The Integrations sections of Settings: references, cloud storage and AI.
 * Git has no card: it rides the user's own git setup and turns itself on when
 * a project is a repository.
 */

import { type Msg, msg, rich, t, tn, tr } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import { openAppLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import {
  Check,
  ExternalLink,
  RefreshCw,
  X,
} from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { Show, createResource, createSignal, For } from "solid-js";

import { errorText, notifyError } from "~/components/feedback/Toaster";
import { Button } from "~/components/primitives/Button";
import { Switch } from "~/components/forms/Switch";
import { TextField } from "~/components/forms/TextField";
import {
  credentialExists,
  deleteCredential,
  setCredential,
} from "~/integrations/auth/credentials";
import { httpRequest } from "~/integrations/http";
import { createOllamaProvider, parseOllamaUrl } from "~/integrations/ai/ollama";
import { type AiProviderId, getProvider } from "~/integrations/ai/registry";
import {
  builtInMendeleyClientId,
  connectMendeley,
  disconnectMendeley,
  hasMendeleyClientSecret,
  setMendeleyClientSecret,
} from "~/integrations/references/mendeley";
import {
  probeBetterBibTexPlugin,
  probeZoteroLocalApi,
  probeZoteroServer,
} from "~/integrations/references/zotero";
import { refreshAvailability } from "~/integrations/references/availability";
import { citationProviders } from "~/integrations/references/registry";
import { connectWebdav, disconnectWebdav } from "~/integrations/cloud/webdav";
import {
  flushSettings,
  integrationsSettings,
  setIntegrationsSettings,
} from "~/stores/settings-store";
import { isTauriAndroid } from "~/lib/platform";
import * as ipc from "~/ipc";
import { Card } from "./panel-parts";
import { SETTINGS, type SettingId } from "./settings-index";

// =================================================================
// References card
// =================================================================

export const ReferencesCard: Component = () => {
  return (
    <Card
      title={t("References")}
      subtitle={
        t("Connect a reference manager to autocomplete {command} keys and append the aggregated library to the project's .bib.", {
          command: "\\cite{…}",
        })
      }
    >
      {/* It asks the Zotero program on the same machine. */}
      <Show when={ipc.isDesktop()}>
        <BetterBibTexRow />
      </Show>
      <ZoteroWebRow />
      <MendeleyRow />
    </Card>
  );
};

const ZOTERO_LOCAL_PROVIDER_ID = "zotero-better-bibtex";

const BetterBibTexRow: Component = () => {
  // "Ready" if either local path answers — Zotero's HTTP server (which Better
  // BibTeX rides on) or plain Zotero 7's built-in API. All three probes run
  // together: the first two decide reachability, `bbt` only picks the hint.
  const [probe, { refetch }] = createResource(async () => {
    const [server, localApi, bbt] = await Promise.all([
      probeZoteroServer(),
      probeZoteroLocalApi(),
      probeBetterBibTexPlugin(),
    ]);
    // Both caches outlive this row: the provider holds a 60s library/entry TTL
    // and `readyProviders` is probed once per session. Without clearing them,
    // this badge says Ready for a Zotero that was started in the meantime while
    // the References panel and the sidebar's Refs tab stay empty.
    if (settings().enabled) {
      citationProviders()
        .find((p) => p.id === ZOTERO_LOCAL_PROVIDER_ID)
        ?.invalidate?.();
      refreshAvailability();
    }
    return { reachable: server || localApi, readable: localApi || bbt, bbt };
  });

  const settings = () => integrationsSettings().references.betterBibTex;

  const toggle = (enabled: boolean) => {
    setIntegrationsSettings({
      ...integrationsSettings(),
      references: {
        ...integrationsSettings().references,
        betterBibTex: { ...settings(), enabled },
      },
    });
  };

  return (
    <ProviderRow
      setting="zotero-local"
      hint={t("Talks to the Zotero app on this machine; no login needed. Works with plain Zotero 7 (enable 'Allow other applications…' under Settings → Advanced); the Better BibTeX plugin is optional and adds nicer citation keys. Your libraries (personal + groups) are discovered automatically.")}
      status={
        probe() === undefined
          ? "checking"
          : probe()!.reachable
            ? "ready"
            : "unreachable"
      }
      controls={
        <div class="flex items-center gap-1.5">
          <Show when={!probe()?.readable}>
            <Button
              variant="ghost"
              size="sm"
              class="h-8"
              loading={probe.loading}
              onClick={() => inBackground(async () => void (await refetch()))}
            >
              {probe.loading ? t("Checking…") : t("Re-check")}
            </Button>
          </Show>
          <Switch
            aria-label={SETTINGS["zotero-local"].label}
            checked={settings().enabled}
            onChange={(checked) => toggle(checked)}
            disabled={!settings().enabled && !probe()?.reachable}
          />
        </div>
      }
    >
      <Show when={settings().enabled && probe()?.reachable && !probe()?.bbt}>
        <div class="mt-3 text-sm text-fg-3">
          <Show
            when={probe()?.readable}
            fallback={t(
              'Zotero is running, but it does not let other apps read your library. Turn on "Allow other applications…" under Settings → Advanced in Zotero, then select {button}.',
              { button: t("Re-check") },
            )}
          >
            {t("Using Zotero's built-in API. Install Better BibTeX for stable, human-readable citation keys.")}
          </Show>
        </div>
      </Show>
    </ProviderRow>
  );
};

const ZoteroWebRow: Component = () => {
  const settings = () => integrationsSettings().references.zoteroWeb;
  const [userIdInput, setUserIdInput] = createSignal(settings().userId ?? "");
  const [apiKeyInput, setApiKeyInput] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const isConnected = () => Boolean(settings().userId);

  const handleConnect = async () => {
    setError(null);
    const userId = userIdInput().trim();
    const apiKey = apiKeyInput().trim();
    if (!userId || !apiKey) {
      setError(t("Both the user id and API key are required."));
      return;
    }

    setBusy(true);
    try {
      // Stash the key first so the probe call uses it via the keyring.
      await setCredential({ service: "zotero-web", account: userId }, apiKey);
      const probe = await httpRequest({
        method: "GET",
        url: `https://api.zotero.org/users/${encodeURIComponent(userId)}/items?limit=1&format=keys`,
        authRef: {
          service: "zotero-web",
          account: userId,
          header: "Authorization",
          prefix: "Bearer ",
        },
      });
      if (probe.status < 200 || probe.status >= 300) {
        await deleteCredential({ service: "zotero-web", account: userId });
        throw new Error(
          t("Zotero rejected the credentials (status {status}).", { status: probe.status }),
        );
      }

      setIntegrationsSettings({
        ...integrationsSettings(),
        references: {
          ...integrationsSettings().references,
          zoteroWeb: { userId },
        },
      });
      setApiKeyInput("");
    } catch (err) {
      setError(describeIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    const userId = settings().userId;
    if (!userId) return;
    try {
      await deleteCredential({ service: "zotero-web", account: userId });
    } catch (e) {
      notifyError(t("Couldn't disconnect Zotero"), errorText(e));
      return;
    }
    setIntegrationsSettings({
      ...integrationsSettings(),
      references: {
        ...integrationsSettings().references,
        zoteroWeb: {},
      },
    });
    setUserIdInput("");
  };

  return (
    <ProviderRow
      setting="zotero-web"
      hint={
        isConnected()
          ? t("Connected as user {user}.", { user: settings().userId ?? "" })
          : t("Create a read-only key at zotero.org/settings/keys, then paste it along with your numeric user id.")
      }
      status={isConnected() ? "ready" : "unconfigured"}
      controls={
        <Show
          when={isConnected()}
          fallback={
            <a
              href="https://www.zotero.org/settings/keys"
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                // wry swallows new-window requests — route to the system
                // browser via the opener plugin instead.
                e.preventDefault();
                openAppLink("https://www.zotero.org/settings/keys");
              }}
              class="lift flex h-8 pointer-coarse:min-h-11 items-center gap-1.5 rounded-md px-2.5 text-sm text-fg-2 hover:text-fg-1 hover:bg-[var(--color-control-fill)]"
            >
              {t("Get key")}
              <ExternalLink class="ui-icon-sm" />
            </a>
          }
        >
          <Button variant="ghost" size="sm" class="h-8" onClick={() => inBackground(handleDisconnect())}>
            {t("Disconnect")}
          </Button>
        </Show>
      }
    >
      <Show when={!isConnected()}>
        <div class="mt-3 flex flex-col gap-2">
          <div class="flex items-end gap-2">
            <div class="min-w-0 flex-1">
              <TextField
                label={t("User id")}
                size="sm"
                type="text"
                placeholder={t("e.g. {example}", { example: "1234567" })}
                value={userIdInput()}
                onInput={(e) => setUserIdInput(e.currentTarget.value)}
              />
            </div>
            <div class="min-w-0 flex-[2]">
              <TextField
                label={t("API key")}
                size="sm"
                mono
                type="password"
                value={apiKeyInput()}
                onInput={(e) => setApiKeyInput(e.currentTarget.value)}
              />
            </div>
            <Button variant="primary" size="sm" class="h-8" onClick={() => inBackground(handleConnect())} loading={busy()}>
              {busy() ? t("Testing…") : t("Connect")}
            </Button>
          </div>
          <Show when={error()}>
            <div class="select-text text-xs text-[var(--color-err)]">{error()}</div>
          </Show>
        </div>
      </Show>
    </ProviderRow>
  );
};

const MendeleyRow: Component = () => {
  const settings = () => integrationsSettings().references.mendeley;
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [clientIdInput, setClientIdInput] = createSignal(settings().clientId ?? "");
  const [secretInput, setSecretInput] = createSignal("");
  const [secretSaved, { refetch: refetchSecret }] = createResource(
    // Read unguarded in JSX below, so a keyring failure must not reject — an
    // errored resource re-throws on read and takes down the app shell.
    () => hasMendeleyClientSecret().catch(() => false),
    { initialValue: false },
  );
  const [redirectInput, setRedirectInput] = createSignal(
    settings().redirectUri ?? "http://localhost:5000/callback",
  );
  const isConnected = () => Boolean(settings().profileId);
  const missing = (): string | null => {
    const hasId = Boolean(clientIdInput().trim() || builtInMendeleyClientId());
    if (hasId && secretSaved()) return null;
    if (hasId) return t("To sign in, save the client secret.");
    return secretSaved()
      ? t("To sign in, enter the client ID.")
      : t("To sign in, enter the client ID and save the client secret.");
  };

  const persistMendeley = (
    extra: { profileId?: string; displayName?: string } = {},
  ) => {
    setIntegrationsSettings({
      ...integrationsSettings(),
      references: {
        ...integrationsSettings().references,
        mendeley: {
          ...extra,
          redirectUri: redirectInput().trim(),
          clientId: clientIdInput().trim() || undefined,
        },
      },
    });
  };

  const handleSaveSecret = async () => {
    const value = secretInput().trim();
    if (!value) return;
    setError(null);
    try {
      await setMendeleyClientSecret(value);
      setSecretInput("");
      await refetchSecret();
    } catch (err) {
      setError(describeIpcError(err));
    }
  };

  const handleConnect = async () => {
    setError(null);
    setBusy(true);
    try {
      persistMendeley(); // keep the app's details even if sign-in fails
      const account = await connectMendeley(redirectInput().trim());
      persistMendeley({
        profileId: account.profileId,
        displayName: account.displayName,
      });
    } catch (err) {
      setError(describeIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    const profileId = settings().profileId;
    if (!profileId) return;
    try {
      await disconnectMendeley(profileId);
    } catch (e) {
      notifyError(t("Couldn't disconnect Mendeley"), errorText(e));
      return;
    }
    persistMendeley(); // drop the account but keep the app's details for reconnect
  };

  return (
    <ProviderRow
      setting="mendeley"
      hint={
        isConnected()
          ? t("Connected as {name}.", { name: settings().displayName ?? "" })
          : t("Mendeley Desktop was discontinued in 2022 and the API is in maintenance mode. Use Zotero for new workflows; this exists for migration.")
      }
      status={isConnected() ? "ready" : "unconfigured"}
      controls={
        <Show
          when={isConnected()}
          fallback={
            <Show when={!missing()}>
              <Button
                variant="primary"
                size="sm"
                class="h-8"
                onClick={() => inBackground(handleConnect())}
                loading={busy()}
              >
                {busy() ? t("Connecting…") : t("Sign in")}
              </Button>
            </Show>
          }
        >
          <Button variant="ghost" size="sm" class="h-8" onClick={() => inBackground(handleDisconnect())}>
            {t("Disconnect")}
          </Button>
        </Show>
      }
    >
      <Show when={!isConnected()}>
        <div class="mt-3 flex flex-col gap-2">
          <div class="text-xs text-fg-3">
            {rich(
              "Mendeley lets a program in only through an app that is registered with it. Register your own at dev.mendeley.com, then enter its ID and secret here. The redirect URL must match the one in your app <b>character for character</b> (host, port, path, and any trailing slash). The secret goes to your system keyring.",
              { b: (text) => <strong>{text}</strong> },
            )}
          </div>
          <Show when={missing()}>
            <div role="status" class="text-sm text-fg-2">
              {missing()}
            </div>
          </Show>
          <TextField
            label={t("Client ID")}
            size="sm"
            mono
            type="text"
            placeholder={builtInMendeleyClientId() ? t("Built in##the client ID") : ""}
            description={
              builtInMendeleyClientId()
                ? t("The built-in ID works only with the secret of the same app. Enter the ID of your own app to use its secret.")
                : undefined
            }
            value={clientIdInput()}
            onInput={(e) => setClientIdInput(e.currentTarget.value)}
            onChange={() => persistMendeley()}
          />
          <TextField
            label={t("Redirect URL")}
            size="sm"
            mono
            type="text"
            placeholder={t("e.g. {example}", { example: "http://localhost:5000/callback" })}
            value={redirectInput()}
            onInput={(e) => setRedirectInput(e.currentTarget.value)}
            onChange={() => persistMendeley()}
          />
          <div class="text-xs text-fg-3">
            {rich(
              "App will send: <a>{url}</a>. This is what Mendeley must have registered.",
              { a: (text) => <span class="mono select-text text-fg-2">{text}</span> },
              { url: redirectInput().trim() || "http://localhost:5000/callback" },
            )}
          </div>
          <div class="flex items-end gap-2">
            <div class="min-w-0 flex-1">
              <TextField
                label={t("Client secret")}
                size="sm"
                mono
                type="password"
                placeholder={secretSaved() ? t("Saved (paste to replace)") : ""}
                value={secretInput()}
                onInput={(e) => setSecretInput(e.currentTarget.value)}
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              onClick={() => inBackground(handleSaveSecret())}
              disabled={!secretInput().trim()}
            >
              {secretSaved() ? t("Update##the saved secret") : t("Save secret")}
            </Button>
          </div>
        </div>
      </Show>
      {/* Android stops an app that is out of sight after about a minute, and the
          browser's request then waits until the app is in front again. */}
      <Show when={busy() && isTauriAndroid()}>
        <div role="status" class="mt-3 text-xs text-fg-2">
          {t("Allow access in the browser, then come back to Typeward to finish.")}
        </div>
      </Show>
      <Show when={error()}>
        <div class="mt-3 select-text text-xs text-[var(--color-err)]">{error()}</div>
      </Show>
    </ProviderRow>
  );
};

// =================================================================
// Cloud storage card
// =================================================================

export const CloudStorageCard: Component = () => {
  return (
    <Card
      title={t("Cloud storage")}
      subtitle={t("Open a project from a WebDAV server. Files stay local-first; the engine polls for remote changes and pushes on autosave.")}
    >
      <WebdavRow />
    </Card>
  );
};

/** Forgiving normalization so users can paste a bare host. Rust validates +
 * screens the host; here we only ensure a parseable https URL. */
function normalizeWebdavUrl(raw: string): string {
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  if (!s.endsWith("/")) s = `${s}/`;
  return s;
}

const WebdavRow: Component = () => {
  const accounts = () =>
    integrationsSettings().cloud.accounts.filter((a) => a.provider === "webdav");
  const [adding, setAdding] = createSignal(false);
  const [url, setUrl] = createSignal("");
  const [username, setUsername] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [allowPrivate, setAllowPrivate] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const handleAdd = async () => {
    setError(null);
    const user = username().trim();
    if (!url().trim() || !user || !password()) {
      setError(t("Server URL, username, and app password are all required."));
      return;
    }
    setBusy(true);
    try {
      const connected = await connectWebdav({
        url: normalizeWebdavUrl(url()),
        username: user,
        password: password(),
        allowPrivateHost: allowPrivate(),
      });
      setIntegrationsSettings({
        ...integrationsSettings(),
        cloud: {
          accounts: [
            ...integrationsSettings().cloud.accounts.filter(
              (a) => !(a.provider === "webdav" && a.accountId === connected.accountId),
            ),
            {
              provider: "webdav",
              accountId: connected.accountId,
              label: connected.label,
              baseUrl: connected.baseUrl,
              username: connected.username,
              allowPrivateHost: connected.allowPrivateHost,
            },
          ],
        },
      });
      setUrl("");
      setUsername("");
      setPassword("");
      setAllowPrivate(false);
      setAdding(false);
    } catch (err) {
      setError(describeIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (accountId: string) => {
    try {
      await disconnectWebdav(accountId);
    } catch (e) {
      notifyError(t("Couldn't disconnect WebDAV"), errorText(e));
      return;
    }
    setIntegrationsSettings({
      ...integrationsSettings(),
      cloud: {
        accounts: integrationsSettings().cloud.accounts.filter(
          (a) => !(a.provider === "webdav" && a.accountId === accountId),
        ),
      },
    });
  };

  return (
    <ProviderRow
      setting="webdav"
      hint={t("Self-hosted or hosted WebDAV: Nextcloud, ownCloud, Fastmail, mailbox.org, a NAS. Use an app password (not your account password); it's required when 2FA is on. Files sync through a local cache, so edits work offline and conflicts surface as `.conflict-*` files.")}
      status={accounts().length > 0 ? "ready" : "unconfigured"}
      controls={
        <Button
          variant={adding() ? "ghost" : "primary"}
          size="sm"
          class="h-8"
          onClick={() => setAdding(!adding())}
        >
          {adding() ? t("Cancel") : t("Add server")}
        </Button>
      }
    >
      <Show when={accounts().length > 0 || adding()}>
        <div class="mt-3 flex flex-col gap-2">
          <For each={accounts()}>
            {(acc) => (
              <div class="flex items-center justify-between gap-2 text-sm text-fg-2">
                <span class="truncate">{acc.label ?? acc.accountId}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-8"
                  onClick={() => inBackground(handleDisconnect(acc.accountId))}
                >
                  {t("Disconnect")}
                </Button>
              </div>
            )}
          </For>
          <Show when={adding()}>
            <div class="flex flex-col gap-2">
              <TextField
                label={t("Server URL")}
                size="sm"
                type="text"
                placeholder={t("e.g. {example}", {
                  example: "https://cloud.example.com/remote.php/dav/files/you/",
                })}
                value={url()}
                onInput={(e) => setUrl(e.currentTarget.value)}
              />
              <div class="flex gap-2">
                <div class="min-w-0 flex-1">
                  <TextField
                    label={t("Username")}
                    size="sm"
                    type="text"
                    value={username()}
                    onInput={(e) => setUsername(e.currentTarget.value)}
                  />
                </div>
                <div class="min-w-0 flex-[2]">
                  <TextField
                    label={t("App password")}
                    size="sm"
                    mono
                    type="password"
                    value={password()}
                    onInput={(e) => setPassword(e.currentTarget.value)}
                  />
                </div>
              </div>
              <label class="flex items-center gap-2 text-xs text-fg-2">
                <input
                  type="checkbox"
                  checked={allowPrivate()}
                  onInput={(e) => setAllowPrivate(e.currentTarget.checked)}
                  class="h-3 w-3 rounded accent-[var(--color-accent-1)]"
                />
                {t("Allow a private / LAN server (10.x, 172.16.x, 192.168.x). Loopback and cloud-metadata addresses stay blocked.")}
              </label>
              <div>
                <Button variant="primary" size="sm" class="h-8" onClick={() => inBackground(handleAdd())} loading={busy()}>
                  {busy() ? t("Connecting…") : t("Connect")}
                </Button>
              </div>
              <Show when={error()}>
                <div class="select-text text-xs text-[var(--color-err)]">{error()}</div>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </ProviderRow>
  );
};

// =================================================================
// AI card
// =================================================================

interface AiKnownProvider {
  id: AiProviderId;
  readonly name: string;
  hint: Msg;
  /** Keyring service for the API key. Ollama has no auth. */
  keyringService?: string;
  /** URL to drop the user at when they need a key. */
  keyUrl?: string;
}

// Keyed by AiProviderId so a new provider added to the registry union is a
// compile error here until its settings card is described — the two used to
// drift silently (the card just wouldn't render).
const AI_PROVIDERS: Record<AiProviderId, AiKnownProvider> = {
  anthropic: {
    id: "anthropic",
    name: "Claude (Anthropic)",
    hint: msg("Paste a key from console.anthropic.com → API Keys. Streaming via the Messages API; the key never leaves the keyring."),
    keyringService: "anthropic",
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  openai: {
    id: "openai",
    name: "ChatGPT (OpenAI)",
    hint: msg("Paste a key from platform.openai.com → API keys. Chat Completions endpoint with bearer auth."),
    keyringService: "openai",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  gemini: {
    id: "gemini",
    name: "Gemini (Google)",
    hint: msg("Paste an API key from aistudio.google.com. The key attaches as a request header inside the Rust layer; it never leaves the keyring on the frontend side."),
    keyringService: "gemini",
    keyUrl: "https://aistudio.google.com/apikey",
  },
  ollama: {
    id: "ollama",
    get name() {
      return SETTINGS.ollama.label;
    },
    hint: msg("Models that run through the Ollama app on this computer. No account and no key."),
  },
};

// Cloud providers (Claude / ChatGPT / Gemini) are HIDDEN for now per user
// direction 2026-07-19 — local Ollama is the only surfaced AI backend. The
// full AI_PROVIDERS record, registries, and streaming paths stay intact so
// re-listing them here is the whole revert; an already-configured cloud
// provider keeps working, it just can't be (re)configured from Settings.
const AI_PROVIDER_LIST: AiKnownProvider[] = [AI_PROVIDERS.ollama];

export const AiCard: Component = () => {
  const ai = () => integrationsSettings().ai;
  // Set by a user who is setting the assistant up right now. Opening this page
  // is no such moment, or it would undo a click on "Active".
  let settingUp = false;

  const setActive = (id: string | undefined) => {
    settingUp = false;
    setIntegrationsSettings({
      ...integrationsSettings(),
      ai: { ...ai(), activeProvider: id },
    });
  };

  const setEnabled = (enabled: boolean) => {
    settingUp = enabled;
    setIntegrationsSettings({
      ...integrationsSettings(),
      ai: { ...ai(), enabled },
    });
  };

  return (
    <Card
      title="AI"
      subtitle={t("Optional assistant chat in the editor, routed through the provider you pick. Turn it off to hide every AI surface: no provider runs, nothing leaves the machine.")}
    >
      <ProviderRow
        setting="ai-assistant"
        hint={t("Master switch. Off removes the chat panel and its toolbar button from the editor and deactivates the provider below.")}
        status={ai().enabled ? "ready" : "unconfigured"}
        controls={
          <Switch aria-label={SETTINGS["ai-assistant"].label} checked={ai().enabled} onChange={setEnabled} />
        }
      />
      <Show when={ai().enabled}>
        <For each={AI_PROVIDER_LIST}>
          {(p) => (
            <AiProviderRow
              provider={p}
              onActivate={setActive}
              onSetUp={() => {
                settingUp = true;
              }}
              onReady={() => {
                if (settingUp && ai().enabled && !ai().activeProvider) setActive(p.id);
              }}
            />
          )}
        </For>
      </Show>
    </Card>
  );
};

const AiProviderRow: Component<{
  provider: AiKnownProvider;
  onActivate: (id: string | undefined) => void;
  /** The user asked to look for the provider again. */
  onSetUp: () => void;
  /** The provider answered and has a model to talk to. */
  onReady: () => void;
}> = (props) => {
  const ai = () => integrationsSettings().ai;
  const [apiKeyInput, setApiKeyInput] = createSignal("");
  const [baseUrlInput, setBaseUrlInput] = createSignal(ai().ollamaBaseUrl ?? "");
  const [baseUrlError, setBaseUrlError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const [hasKey, { refetch: refetchKey }] = createResource(
    () => props.provider.keyringService,
    async (service) => {
      if (!service) return true; // Ollama: no key needed.
      // A keyring that is unavailable or locked (headless Linux session, dead
      // D-Bus) rejects here. `hasKey()` is read directly in JSX, and reading an
      // errored resource re-throws — which would replace the whole window with
      // the crash fallback and re-crash on "Try again". Degrade to
      // "unconfigured" instead, matching the other probes in this file.
      return credentialExists({ service, account: "default" }).catch(() => false);
    },
  );

  // Ollama is zero-config: probe the daemon (settings override or the
  // default localhost:11434) and list its models, instead of pretending
  // it's "ready" while nothing is running.
  const [ollamaProbe, { refetch: refetchOllama }] = createResource(
    () => (props.provider.id === "ollama" ? (ai().ollamaBaseUrl ?? "") : null),
    async (base) => {
      if (base === null) return null;
      const provider = createOllamaProvider(base || undefined);
      try {
        // Rust lets a request through to a new port once the setting is saved.
        // The effect that notices the change runs after this function starts.
        await Promise.resolve();
        await flushSettings();
        const models = await provider.models();
        if (models.length > 0) props.onReady();
        return { ok: true as const, models: models.map((m) => m.id) };
      } catch {
        return { ok: false as const, models: [] as string[] };
      }
    },
  );

  const isActive = () => ai().activeProvider === props.provider.id;

  const status = (): ProviderStatus => {
    if (props.provider.id === "ollama") {
      const probe = ollamaProbe();
      if (probe === undefined || probe === null) return "checking";
      return probe.ok ? "ready" : "unreachable";
    }
    return hasKey() ? "ready" : "unconfigured";
  };

  const saveKey = async () => {
    setError(null);
    const service = props.provider.keyringService;
    if (!service) return;
    const value = apiKeyInput().trim();
    if (!value) {
      setError(t("Paste a key first."));
      return;
    }
    setBusy(true);
    try {
      // Probe the key by hitting the provider's /models endpoint
      // through Rust so the bearer never crosses the IPC the wrong way.
      const { setCredential, deleteCredential } = await import(
        "~/integrations/auth/credentials"
      );
      await setCredential({ service, account: "default" }, value);
      const probe = await probeProvider(props.provider.id);
      if (!probe.ok) {
        await deleteCredential({ service, account: "default" });
        throw new Error(probe.message);
      }
      setApiKeyInput("");
      await refetchKey();
    } catch (err) {
      setError(describeIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async () => {
    const service = props.provider.keyringService;
    if (!service) return;
    try {
      const { deleteCredential } = await import("~/integrations/auth/credentials");
      await deleteCredential({ service, account: "default" });
    } catch (e) {
      notifyError(t("Couldn't remove API key"), errorText(e));
      return;
    }
    if (ai().activeProvider === props.provider.id) {
      props.onActivate(undefined);
    }
    await refetchKey();
  };

  const persistOllamaBaseUrl = (typed: string) => {
    const { url, error } = parseOllamaUrl(typed);
    setBaseUrlError(error);
    if (error) return;
    setBaseUrlInput(url ?? "");
    if (url === ai().ollamaBaseUrl) return;
    props.onSetUp();
    setIntegrationsSettings({
      ...integrationsSettings(),
      ai: { ...ai(), ollamaBaseUrl: url },
    });
  };

  return (
    <ProviderRow
      name={props.provider.name}
      setting={props.provider.id === "ollama" ? "ollama" : undefined}
      hint={tr(props.provider.hint)}
      status={status()}
      controls={
        <div class="flex items-center gap-1.5">
          <Show when={status() === "ready"}>
            <Button
              variant={isActive() ? "secondary" : "ghost"}
              size="sm"
              class="h-8"
              onClick={() => {
                props.onActivate(isActive() ? undefined : props.provider.id);
              }}
            >
              {isActive() ? t("Active") : t("Use this")}
            </Button>
          </Show>
          <Show when={props.provider.keyUrl && !hasKey()}>
            <a
              href={props.provider.keyUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                if (props.provider.keyUrl) openAppLink(props.provider.keyUrl);
              }}
              class="lift flex h-8 pointer-coarse:min-h-11 items-center gap-1.5 rounded-md px-2.5 text-sm text-fg-2 hover:text-fg-1 hover:bg-[var(--color-control-fill)]"
            >
              {t("Get key")}
              <ExternalLink class="ui-icon-sm" />
            </a>
          </Show>
        </div>
      }
    >
      <Show when={props.provider.keyringService && !hasKey()}>
        <div class="mt-3 flex items-end gap-2">
          <div class="min-w-0 flex-1">
            <TextField
              label={t("API key")}
              size="sm"
              mono
              type="password"
              value={apiKeyInput()}
              onInput={(e) => setApiKeyInput(e.currentTarget.value)}
            />
          </div>
          <Button variant="primary" size="sm" class="h-8" onClick={() => inBackground(saveKey())} loading={busy()}>
            {busy() ? t("Testing…") : t("Save")}
          </Button>
        </div>
      </Show>
      <Show when={props.provider.keyringService && hasKey()}>
        <div class="mt-3 text-xs text-fg-3">
          {rich(
            "Key stored in keyring as <a>{service}</a>.",
            { a: (text) => <span class="mono">{text}</span> },
            { service: props.provider.keyringService ?? "" },
          )}
          <button
            type="button"
            onClick={() => inBackground(removeKey())}
            class="ml-2 text-[var(--color-err)] hover:underline"
          >
            {t("Remove")}
          </button>
        </div>
      </Show>
      <Show when={props.provider.id === "ollama" && ollamaProbe()}>
        {(probe) => (
          <div class="mt-3 flex flex-col gap-3 text-sm text-fg-3">
            <div class="flex items-center gap-2">
              <div role="status" class="min-w-0 flex-1">
                <Show
                  when={probe().ok}
                  fallback={
                    <Show
                      when={ai().ollamaBaseUrl}
                      fallback={rich(
                        "Ollama is not running. Install it from <a>{site}</a> and start it, then check again.",
                        { a: (text) => <span class="mono text-fg-2">{text}</span> },
                        { site: "ollama.com" },
                      )}
                    >
                      {rich(
                        "Nothing answers at <a>{address}</a>. Start Ollama there or change the address.",
                        { a: (text) => <span class="mono text-fg-2">{text}</span> },
                        { address: ai().ollamaBaseUrl ?? "" },
                      )}
                    </Show>
                  }
                >
                  <Show
                    when={probe().models.length > 0}
                    fallback={rich(
                      "Ollama is running but has no models. Get one with a command such as <a>{command}</a>, then check again.",
                      { a: (text) => <span class="mono select-text text-fg-2">{text}</span> },
                      { command: "ollama pull gemma3" },
                    )}
                  >
                    <span class="text-fg-2">
                      {tn(probe().models.length, "{n} model", "{n} models")}
                    </span>{" "}
                    <span class="mono">
                      ({probe().models.slice(0, 3).join(", ")}
                      {probe().models.length > 3 ? ", …" : ""})
                    </span>
                    <Show when={!ai().activeProvider}>
                      {" "}
                      {rich(
                        "Choose <b>{button}</b> to answer with Ollama.",
                        { b: (text) => <strong>{text}</strong> },
                        { button: t("Use this") },
                      )}
                    </Show>
                  </Show>
                </Show>
              </div>
              <Button
                variant="ghost"
                size="sm"
                class="h-8 flex-shrink-0"
                loading={ollamaProbe.loading}
                onClick={() => {
                  if (probe().models.length === 0) props.onSetUp();
                  inBackground(refetchOllama());
                }}
              >
                {ollamaProbe.loading ? t("Checking…") : t("Re-check")}
              </Button>
            </div>
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <TextField
                  label={t("Address##of a server")}
                  size="sm"
                  mono
                  type="text"
                  value={baseUrlInput()}
                  error={baseUrlError()}
                  description={t("Leave this empty unless you start Ollama on another port.")}
                  onInput={(e) => setBaseUrlInput(e.currentTarget.value)}
                  onChange={(e) => persistOllamaBaseUrl(e.currentTarget.value)}
                  placeholder={t("e.g. {example}", { example: "http://localhost:9999" })}
                />
              </div>
              <Show when={baseUrlInput()}>
                <Button
                  variant="ghost"
                  size="sm"
                  class="mt-6 h-8 flex-shrink-0"
                  onClick={() => persistOllamaBaseUrl("")}
                >
                  {t("Use default")}
                </Button>
              </Show>
            </div>
          </div>
        )}
      </Show>
      <Show when={error()}>
        <div class="mt-3 select-text text-xs text-[var(--color-err)]">{error()}</div>
      </Show>
    </ProviderRow>
  );
};

async function probeProvider(
  id: AiProviderId,
): Promise<{ ok: true } | { ok: false; message: string }> {
  // Delegate to the provider module's own status() rather than restating each
  // provider's endpoint/header/authRef here — the provider is the single source
  // of truth for its API surface, so a version bump lands in one place.
  try {
    const status = await getProvider(id).status();
    if (status === "ready") return { ok: true };
    const name = AI_PROVIDERS[id].name;
    return {
      ok: false,
      message: t("{provider} rejected the key or is unreachable (status: {status}).", {
        provider: name,
        status,
      }),
    };
  } catch (err) {
    return { ok: false, message: describeIpcError(err) };
  }
}

// =================================================================
// Shared layout
// =================================================================

type ProviderStatus = "ready" | "unconfigured" | "unreachable" | "checking";

const STATUS_TEXT: Record<ProviderStatus, Msg> = {
  ready: msg("Ready##a connection"),
  unconfigured: msg("Not configured"),
  unreachable: msg("Not reachable"),
  checking: msg("Checking…"),
};

const STATUS_BG: Record<ProviderStatus, string> = {
  ready: "color-mix(in srgb, var(--color-ok) 18%, transparent)",
  unconfigured: "var(--color-control-fill)",
  unreachable: "color-mix(in srgb, var(--color-err) 18%, transparent)",
  checking: "var(--color-control-fill)",
};

const STATUS_FG: Record<ProviderStatus, string> = {
  ready: "color-mix(in srgb, var(--color-ok) 65%, var(--color-fg-1))",
  unconfigured: "var(--color-fg-3)",
  unreachable: "color-mix(in srgb, var(--color-err) 65%, var(--color-fg-1))",
  checking: "var(--color-fg-3)",
};

const ProviderRow: Component<{
  setting?: SettingId;
  /** For a provider that is not a setting of its own. */
  name?: string;
  hint: string;
  status: ProviderStatus;
  controls: JSX.Element;
  children?: JSX.Element;
}> = (props) => (
  <div
    class="border-t border-glass-stroke px-5 py-4 first:border-t-0"
    data-setting={props.setting}
  >
    <div class="flex items-start gap-4">
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <span class="text-base font-medium text-fg-1">
            {props.name ?? SETTINGS[props.setting!].label}
          </span>
          <span
            class="mono inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wider"
            style={{ background: STATUS_BG[props.status], color: STATUS_FG[props.status] }}
          >
            <Show when={props.status === "ready"}>
              <Check class="ui-icon-sm" />
            </Show>
            <Show when={props.status === "unreachable"}>
              <X class="ui-icon-sm" />
            </Show>
            <Show when={props.status === "checking"}>
              <RefreshCw class="ui-icon-sm animate-spin" />
            </Show>
            {tr(STATUS_TEXT[props.status])}
          </span>
        </div>
        <div class="mt-0.5 text-sm leading-relaxed text-fg-3">{props.hint}</div>
      </div>
      <div class="flex-shrink-0">{props.controls}</div>
    </div>
    {props.children}
  </div>
);
