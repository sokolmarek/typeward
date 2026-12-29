import { cleanup, fireEvent, render, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ android: true }));
vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    isDesktop: () => !h.android,
    saveSettings: async () => undefined,
    customThemesList: async () => ({ themes: [], warnings: [] }),
  }),
);
vi.mock("~/lib/platform", async (original) => ({
  ...(await original<typeof import("~/lib/platform")>()),
  isTauriAndroid: () => h.android,
  isTauriMobile: () => h.android,
}));

const { AppearancePanel } = await import("./AppearancePanel");
const { setUiScale, uiScale } = await import("~/stores/settings-store");

const row = () => within(document.querySelector<HTMLElement>('[data-setting="ui-scale"]')!);

afterEach(() => {
  cleanup();
  setUiScale(100);
});

it("offers the sizes a tablet draws, and shows the one it draws", () => {
  h.android = true;
  // Chosen on a computer, where every 5 % is a step.
  setUiScale(130);
  render(() => <AppearancePanel />);
  expect(row().queryByRole("slider")).toBeNull();
  expect(row().getByText(/^125\s%$/)).toBeTruthy();

  const press = (name: string, times: number) => {
    const button = row().getByRole<HTMLButtonElement>("button", { name });
    const sizes = Array.from({ length: times }, () => {
      fireEvent.click(button);
      return uiScale();
    });
    return { sizes, end: button.disabled };
  };
  expect(press("Interface scale: larger", 2)).toEqual({ sizes: [140, 150], end: true });
  expect(press("Interface scale: smaller", 4)).toEqual({ sizes: [140, 125, 110, 100], end: true });
});

it("keeps the slider on a computer", () => {
  h.android = false;
  render(() => <AppearancePanel />);
  expect(row().getAllByRole("slider", { name: "Interface scale" })).not.toHaveLength(0);
  expect(row().queryByRole("button")).toBeNull();
});
