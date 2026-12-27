import { beforeEach, describe, expect, it } from "vitest";
import { readSavedZoom, writeSavedZoom } from "./saved-zoom";

const pdf = (project: string, file = "main") => `C:\\work\\${project}\\.typeward\\build\\${file}.pdf`;

describe("preview zoom per project", () => {
  beforeEach(() => localStorage.clear());

  it("remembers each project's zoom, whichever of its files was compiled", () => {
    writeSavedZoom(pdf("thesis"), "fit-width");
    writeSavedZoom(pdf("paper"), 135);
    expect(readSavedZoom(pdf("thesis", "slides"))).toBe("fit-width");
    expect(readSavedZoom(pdf("paper"))).toBe(135);
    expect(readSavedZoom(pdf("other"))).toBeNull();
    writeSavedZoom(pdf("paper"), 90);
    expect(readSavedZoom(pdf("paper"))).toBe(90);
  });

  it("ignores stored values it cannot use", () => {
    localStorage.setItem("typeward.pdf-zoom", '[["C:/work/a",9000],["C:/work/b","huge"],5]');
    expect(readSavedZoom(pdf("a"))).toBeNull();
    expect(readSavedZoom(pdf("b"))).toBeNull();
    localStorage.setItem("typeward.pdf-zoom", "not json");
    expect(readSavedZoom(pdf("a"))).toBeNull();
  });

  it("forgets the longest unused projects first", () => {
    for (let i = 0; i < 50; i++) writeSavedZoom(pdf(`p${i}`), 100);
    expect(readSavedZoom(pdf("p0"))).toBeNull();
    expect(readSavedZoom(pdf("p49"))).toBe(100);
  });
});
