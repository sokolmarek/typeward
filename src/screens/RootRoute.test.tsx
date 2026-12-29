import { MemoryRouter, Route, createMemoryHistory, useNavigate } from "@solidjs/router";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

const [settings, setSettings] = createSignal({ loaded: false, failed: false, onboarded: false });
vi.mock("~/stores/settings-store", async (original) => ({
  ...(await original<typeof import("~/stores/settings-store")>()),
  settingsLoaded: () => settings().loaded,
  settingsLoadFailed: () => settings().failed,
  onboarded: () => settings().onboarded,
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    loadSettings: async () => ({}) as never,
    saveSettings: async () => {},
    listProjects: async () => [],
    gitAvailable: () => false,
  });
});

import { openNewProjectDialog } from "~/commands/actions";
import { setNavigator } from "~/commands/palette-store";
import ProjectsScreen from "./projects/ProjectsScreen";
import { RootRoute } from "./RootRoute";

afterEach(cleanup);

/** The app as it starts: at "/", with the settings still to come. */
function start() {
  setSettings({ loaded: false, failed: false, onboarded: false });
  const history = createMemoryHistory();
  render(() => (
    <MemoryRouter
      history={history}
      root={(props) => {
        const navigate = useNavigate();
        setNavigator((path) => navigate(path));
        return props.children;
      }}
    >
      <Route path="/" component={RootRoute} />
      <Route path="/projects" component={ProjectsScreen} />
      <Route path="/onboarding" component={() => <p>First run</p>} />
    </MemoryRouter>
  ));
  return history;
}

const page = () => document.body.textContent;

describe("starting the app", () => {
  it("opens the New project dialog the first time it is asked for", async () => {
    start();
    setSettings({ loaded: true, failed: false, onboarded: true });
    await vi.waitFor(() => expect(page()).toContain("Library"));

    openNewProjectDialog();
    // The dialog came up and went away again when the route changed under it.
    await new Promise((r) => setTimeout(r, 100));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("New project");
  });

  it("leads a new user to the first run", async () => {
    const history = start();
    setSettings({ loaded: true, failed: false, onboarded: false });
    await vi.waitFor(() => expect(history.get()).toBe("/onboarding"));
  });

  it("does not take unreadable settings for a new user", async () => {
    const history = start();
    setSettings({ loaded: true, failed: true, onboarded: false });
    await vi.waitFor(() => expect(page()).toContain("Library"));
    expect(history.get()).not.toBe("/onboarding");
  });
});
