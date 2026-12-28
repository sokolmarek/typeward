import { afterEach, describe, expect, it, vi } from "vitest";
import { isTabletLayout, layoutChoice, setLayoutChoice } from "./layout-mode";
import {
  __setViewportWidthForTest,
  filesDrawerOpen,
  logsAreSheet,
  logsSheetOpen,
  onePaneAtATime,
  panesAreChosen,
  setFilesDrawerOpen,
  setLogsSheetOpen,
  sidebarIsDrawer,
} from "./viewport-store";

const parts = () => ({
  sidebarIsDrawer: sidebarIsDrawer(),
  logsAreSheet: logsAreSheet(),
  onePaneAtATime: onePaneAtATime(),
  panesAreChosen: panesAreChosen(),
});

afterEach(() => {
  setLayoutChoice("automatic");
  __setViewportWidthForTest(1440);
});

describe("the layout", () => {
  it("is the one of a computer there, in three steps of width", () => {
    expect(isTabletLayout()).toBe(false);
    const no = { sidebarIsDrawer: false, logsAreSheet: false, onePaneAtATime: false, panesAreChosen: false };
    __setViewportWidthForTest(1440);
    expect(parts()).toEqual({ ...no, panesAreChosen: true });
    __setViewportWidthForTest(900);
    expect(parts()).toEqual({ ...no, sidebarIsDrawer: true });
    __setViewportWidthForTest(700);
    expect(parts()).toEqual({ ...no, logsAreSheet: true, onePaneAtATime: true });
  });

  it("does the same with the parts of the screen at every width of a tablet", () => {
    setLayoutChoice("tablet");
    for (const width of [1440, 900, 480]) {
      __setViewportWidthForTest(width);
      expect(parts()).toEqual({
        sidebarIsDrawer: true,
        logsAreSheet: true,
        onePaneAtATime: false,
        panesAreChosen: true,
      });
    }
  });

  it("keeps an open drawer and sheet when a tablet is turned", async () => {
    setLayoutChoice("tablet");
    __setViewportWidthForTest(900);
    setFilesDrawerOpen(true);
    setLogsSheetOpen(true);
    __setViewportWidthForTest(1440);
    expect([filesDrawerOpen(), logsSheetOpen()]).toEqual([true, true]);
    setLayoutChoice("desktop");
    expect([filesDrawerOpen(), logsSheetOpen()]).toEqual([false, false]);
  });

  it("is automatically the one for tablets there, until another is chosen", async () => {
    vi.resetModules();
    vi.doMock("~/lib/platform", async (original) => ({
      ...(await original<typeof import("~/lib/platform")>()),
      isTauriMobile: () => true,
    }));
    const onTablet = await import("./layout-mode");
    expect(onTablet.isTabletLayout()).toBe(true);
    onTablet.setLayoutChoice("desktop");
    expect(onTablet.isTabletLayout()).toBe(false);
    vi.doUnmock("~/lib/platform");
    vi.resetModules();
  });

  it("remembers a choice by hand, and nothing for automatic", async () => {
    setLayoutChoice("tablet");
    vi.resetModules();
    expect((await import("./layout-mode")).layoutChoice()).toBe("tablet");
    setLayoutChoice("automatic");
    expect(localStorage.length).toBe(0);
    expect(layoutChoice()).toBe("automatic");
  });
});
