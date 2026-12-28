import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ android: true }));
vi.mock("~/lib/platform", () => ({ isTauriAndroid: () => platform.android }));

import { applyInterfaceSize, pageScale, stepInterfaceSize } from "./interface-size";

const root = document.documentElement;
let meta: HTMLMetaElement;

beforeEach(() => {
  platform.android = true;
  meta = document.createElement("meta");
  meta.name = "viewport";
  document.head.append(meta);
});
afterEach(() => {
  meta.remove();
  root.style.removeProperty("--ui-scale");
  localStorage.clear();
});

describe("the size of the interface on a tablet", () => {
  it("scales the page, and leaves the size tokens alone", () => {
    applyInterfaceSize(125);
    expect(meta.content).toContain("initial-scale=1.25, minimum-scale=1.25");
    expect(pageScale()).toBe(1.25);
    expect(root.style.getPropertyValue("--page-scale")).toBe("1.25");
    expect(root.style.getPropertyValue("--ui-scale")).toBe("");
  });

  it("remembers the size for the first picture of the next start", () => {
    applyInterfaceSize(140);
    expect(localStorage.getItem("typeward.pageSize")).toBe("140");
  });

  it("takes the nearest step for a size chosen on a computer", () => {
    applyInterfaceSize(90);
    expect(pageScale()).toBe(1);
    applyInterfaceSize(130);
    expect(pageScale()).toBe(1.25);
  });

  it("zooms through the steps and stops at both ends", () => {
    expect([100, 110, 125, 140, 150].map((s) => stepInterfaceSize(s, 1))).toEqual([
      110, 125, 140, 150, 150,
    ]);
    expect(stepInterfaceSize(100, -1)).toBe(100);
  });
});

describe("the size of the interface on a computer", () => {
  it("multiplies the size tokens, and leaves the page alone", () => {
    platform.android = false;
    applyInterfaceSize(120);
    expect(root.style.getPropertyValue("--ui-scale")).toBe("1.2");
    expect(meta.content).toBe("");
    applyInterfaceSize(100);
    expect(root.style.getPropertyValue("--ui-scale")).toBe("");
    expect(stepInterfaceSize(100, 1)).toBe(105);
    expect(stepInterfaceSize(90, -1)).toBe(90);
  });
});
