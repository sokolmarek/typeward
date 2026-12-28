import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "~/ipc";
import { integrationsSettings, setIntegrationsSettings } from "~/stores/settings-store";
import { IntegrationsPanel } from "./IntegrationsPanel";

const h = vi.hoisted(() => ({
  /** Models of the daemon that answers at each address. */
  daemons: {} as Record<string, string[]>,
  /** The port Rust lets requests through to, as saved in settings.json. */
  saved: undefined as string | undefined,
  secrets: new Set<string>(),
  oauth: vi.fn(async (_: { clientId: string }) => ({ accessToken: "t", refreshToken: "r" })),
}));

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    isDesktop: () => false,
    loadSettings: async () => {
      throw new Error("no settings in tests");
    },
    saveSettings: async (s: AppSettings) => {
      h.saved = s.integrations.ai.ollamaBaseUrl;
    },
  }),
);
vi.mock("~/integrations/http", () => ({
  httpRequest: async ({ url }: { url: string }) => {
    if (url.includes("mendeley")) {
      return { status: 200, headers: {}, body: '{"id":"p1","display_name":"Ada"}' };
    }
    const base = url.replace("/api/tags", "");
    if (base !== "http://localhost:11434" && base !== h.saved) throw new Error("blocked");
    const models = h.daemons[base];
    if (!models) throw new Error("connection refused");
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({ models: models.map((name) => ({ name })) }),
    };
  },
}));
vi.mock("~/integrations/auth/credentials", () => ({
  credentialExists: async ({ account }: { account: string }) => h.secrets.has(account),
  setCredential: async ({ account }: { account: string }) => void h.secrets.add(account),
  deleteCredential: async ({ account }: { account: string }) => void h.secrets.delete(account),
}));
vi.mock("~/integrations/auth/oauth-client", () => ({ runOauthFlow: h.oauth }));

const DEFAULT = "http://localhost:11434";
const ai = () => integrationsSettings().ai;
const button = (name: string) => screen.findByRole("button", { name });
const type = async (label: string, value: string) => {
  const field = await screen.findByLabelText(new RegExp(`^${label}`));
  await fireEvent.input(field, { target: { value } });
  await fireEvent.change(field);
};

beforeEach(() => {
  h.daemons = {};
  h.saved = undefined;
  h.secrets.clear();
  h.oauth.mockClear();
  const settings = integrationsSettings();
  setIntegrationsSettings({
    ...settings,
    ai: { enabled: false, perProviderModel: {} },
    references: { ...settings.references, mendeley: {} },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("the assistant card", () => {
  const show = () => render(() => <IntegrationsPanel section="ai" />);

  it("uses Ollama as soon as the assistant is switched on", async () => {
    h.daemons[DEFAULT] = ["gemma3"];
    show();
    await fireEvent.click(screen.getByRole("switch", { name: "AI assistant" }));
    await waitFor(() => expect(ai().activeProvider).toBe("ollama"));
  });

  it("respects a provider that was switched off", async () => {
    h.daemons[DEFAULT] = ["gemma3"];
    show();
    await fireEvent.click(screen.getByRole("switch", { name: "AI assistant" }));
    await fireEvent.click(await button("Active"));
    expect(ai().activeProvider).toBeUndefined();
    await fireEvent.click(await button("Re-check"));
    await button("Re-check");
    cleanup();

    show();
    await button("Use this");
    expect(ai().activeProvider).toBeUndefined();
  });

  it("uses Ollama once it is started and has a model", async () => {
    show();
    await fireEvent.click(screen.getByRole("switch", { name: "AI assistant" }));
    await screen.findByText(/Ollama is not running/);
    h.daemons[DEFAULT] = [];
    await fireEvent.click(await button("Re-check"));
    await screen.findByText(/has no models/);
    expect(ai().activeProvider).toBeUndefined();
    h.daemons[DEFAULT] = ["gemma3"];
    await fireEvent.click(await button("Re-check"));
    await waitFor(() => expect(ai().activeProvider).toBe("ollama"));
  });

  it("lets the address be changed and cleared while Ollama answers", async () => {
    h.daemons = { [DEFAULT]: ["gemma3"], "http://localhost:9999": ["qwen3", "phi4"] };
    show();
    await fireEvent.click(screen.getByRole("switch", { name: "AI assistant" }));
    await screen.findByText("1 model");
    await type("Address", "localhost:9999");
    await screen.findByText("2 models");
    expect(ai().ollamaBaseUrl).toBe("http://localhost:9999");
    await fireEvent.click(await button("Use default"));
    await screen.findByText("1 model");
    expect(ai().ollamaBaseUrl).toBeUndefined();
  });

  it("says why an address on another computer does not work", async () => {
    show();
    await fireEvent.click(screen.getByRole("switch", { name: "AI assistant" }));
    await type("Address", "http://192.168.1.9:11434");
    expect(await screen.findByText(/on this computer only/)).toBeTruthy();
    expect(ai().ollamaBaseUrl).toBeUndefined();
  });
});

describe("the Mendeley row", () => {
  const show = () => render(() => <IntegrationsPanel section="references" />);
  const mendeley = () => integrationsSettings().references.mendeley;

  it("offers the sign-in only when it can work, and says what is missing", async () => {
    vi.stubEnv("VITE_MENDELEY_CLIENT_ID", "");
    show();
    await screen.findByText("To sign in, enter the client ID and save the client secret.");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();

    await type("Client ID", " 4711 ");
    await screen.findByText("To sign in, save the client secret.");
    await type("Client secret", "s3cret");
    await fireEvent.click(await button("Save secret"));

    await fireEvent.click(await button("Sign in"));
    await fireEvent.click(await button("Disconnect"));
    await button("Sign in");
    expect(h.oauth.mock.calls[0][0].clientId).toBe("4711");
    // Token refreshes need it too, and so does the next sign-in.
    expect(mendeley()).toEqual({
      clientId: "4711",
      redirectUri: "http://localhost:5000/callback",
    });
  });

  it("prefers the ID the user entered over the built-in one", async () => {
    vi.stubEnv("VITE_MENDELEY_CLIENT_ID", "built-in");
    h.secrets.add("app-secret");
    show();
    await fireEvent.click(await button("Sign in"));
    await fireEvent.click(await button("Disconnect"));
    await type("Client ID", "4711");
    await fireEvent.click(await button("Sign in"));
    await button("Disconnect");
    expect(h.oauth.mock.calls.map(([req]) => req.clientId)).toEqual(["built-in", "4711"]);
    const { mendeleyAuthRef } = await import("~/integrations/references/mendeley/auth");
    expect(mendeleyAuthRef("p1").clientId).toBe("4711");
  });
});
