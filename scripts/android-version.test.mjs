// @vitest-environment node
import { describe, expect, it } from "vitest";

import { androidBuild, versionCode } from "./android-version.mjs";

describe("versionCode", () => {
  it("leaves room for 99 uploads of one version", () => {
    expect(versionCode("0.2.0", 1)).toBe(200_001);
    expect(versionCode("0.2.0", 99)).toBe(200_099);
    expect(versionCode("1.12.3", 7)).toBe(101_200_307);
  });

  it("grows with the build and with every part of the version", () => {
    const releases = [
      ["0.1.1", 99],
      ["0.2.0", 1],
      ["0.2.0", 2],
      ["0.2.1", 1],
      ["0.999.999", 99],
      ["1.0.0", 1],
      ["20.999.999", 99],
    ];
    const codes = releases.map(([version, build]) => versionCode(version, build));
    expect(codes).toEqual([...new Set(codes)].sort((a, b) => a - b));
  });

  it("is above every code that Tauri works out itself for the same version", () => {
    expect(versionCode("0.1.1", 1)).toBeGreaterThan(1001);
  });

  it.each([
    ["0.2.0", 0],
    ["0.2.0", 100],
    ["0.2.0", 1.5],
    ["0.2.0", Number.NaN],
    ["0.2", 1],
    ["0.2.0-beta.1", 1],
    ["0.1000.0", 1],
    ["0.0.1000", 1],
    ["21.0.0", 1],
  ])("refuses %s build %s", (version, build) => {
    expect(() => versionCode(version, build)).toThrow();
  });
});

describe("androidBuild", () => {
  it("reads a tag and a bare build number", () => {
    const expected = { version: "0.2.0", build: 12, code: 200_012 };
    expect(androidBuild("android-v0.2.0-12", "0.2.0")).toEqual(expected);
    expect(androidBuild("12", "0.2.0")).toEqual(expected);
  });

  it("refuses the tag of another version", () => {
    expect(() => androidBuild("android-v0.2.1-1", "0.2.0")).toThrow("package.json");
  });

  it.each([
    "",
    "v0.2.0",
    "v0.2.0-1",
    "android-v0.2.0",
    "android-v0.2.0-0",
    "android-v0.2.0-01",
    "android-v0.2.0-100",
    "android-v0.2.0-1-2",
    "android-v0.2.0-1\n",
    "xandroid-v0.2.0-1",
  ])("refuses %j", (tag) => {
    expect(() => androidBuild(tag, "0.2.0")).toThrow();
  });
});
