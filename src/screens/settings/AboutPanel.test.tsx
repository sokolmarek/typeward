import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ tablet: false, openUrl: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: h.openUrl }));
vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    updaterInstallKind: async () => "nsis",
    saveSettings: async () => undefined,
  }),
);
vi.mock("~/lib/platform", async (original) => ({
  ...(await original<typeof import("~/lib/platform")>()),
  isTauriMobile: () => h.tablet,
}));

const { loadInstallKind } = await import("~/lib/install-kind");
const { AboutPanel } = await import("./AboutPanel");

afterEach(cleanup);

describe.each([
  ["a computer", false],
  ["a tablet", true],
])("About on %s", (_, tablet) => {
  it("leads to the pages about Typeward, and opens none by itself", async () => {
    h.tablet = tablet;
    h.openUrl.mockClear();
    render(() => <AboutPanel />);
    expect(h.openUrl).not.toHaveBeenCalled();
    for (const name of ["Documentation", "What is new", "Privacy policy", "Licenses"]) {
      fireEvent.click(screen.getByRole("button", { name: `${name}: open` }));
    }
    expect(h.openUrl.mock.calls).toEqual([
      ["https://typeward.com/"],
      ["https://typeward.com/reference/whats-new/"],
      ["https://typeward.com/privacy/"],
      ["https://typeward.com/reference/license/"],
    ]);
  });

  it(`${tablet ? "has no" : "has the"} settings for updates`, async () => {
    h.tablet = tablet;
    await loadInstallKind();
    render(() => <AboutPanel />);
    expect(screen.queryAllByText(/^Check (?:for updates|automatically)$/)).toHaveLength(
      tablet ? 0 : 2,
    );
  });
});
