import { beforeEach, describe, expect, it } from "vitest";
import { readSavedTabs, writeSavedTabs } from "./saved-tabs";

const tab = (file: string, line = 1, col = 1) => ({ file, line, col });

beforeEach(() => localStorage.clear());

describe("saved tabs", () => {
  it("returns what was saved, per project", () => {
    writeSavedTabs("/A", { tabs: [tab("main.tex", 12, 3), tab("ch/one.tex")], active: "ch/one.tex" });
    writeSavedTabs("/B", { tabs: [tab("main.typ")], active: "main.typ" });

    expect(readSavedTabs("/A")).toEqual({
      tabs: [tab("main.tex", 12, 3), tab("ch/one.tex")],
      active: "ch/one.tex",
    });
    expect(readSavedTabs("/B")?.active).toBe("main.typ");
    expect(readSavedTabs("/C")).toBeNull();
  });

  it("forgets the projects left longest ago instead of growing forever", () => {
    for (let i = 0; i < 100; i++) writeSavedTabs(`/P${i}`, { tabs: [tab("main.tex")], active: null });
    expect(readSavedTabs("/P0")).toBeNull();
    expect(readSavedTabs("/P99")).not.toBeNull();

    // Using a project again keeps it.
    writeSavedTabs("/P70", { tabs: [tab("main.tex")], active: null });
    for (let i = 0; i < 39; i++) writeSavedTabs(`/Q${i}`, { tabs: [], active: null });
    expect(readSavedTabs("/P70")).not.toBeNull();
    expect(readSavedTabs("/P71")).toBeNull();
  });

  it("knows a tab again that Windows saved with its own separator", () => {
    writeSavedTabs("C:\\A", {
      tabs: [tab("text\\main.tex"), tab("text/main.tex"), tab("refs.bib")],
      active: "text\\main.tex",
    });
    expect(readSavedTabs("C:\\A")).toEqual({
      tabs: [tab("text/main.tex"), tab("refs.bib")],
      active: "text/main.tex",
    });
    writeSavedTabs("/A", { tabs: [tab("a\\b.tex")], active: null });
    expect(readSavedTabs("/A")?.tabs).toEqual([tab("a\\b.tex")]);
  });

  it("ignores damaged data", () => {
    for (const raw of ["not json", "null", "{}", '[null, 3, {"root": "/A"}]']) {
      localStorage.setItem("typeward.open-tabs", raw);
      expect(readSavedTabs("/A")).toBeNull();
    }
    localStorage.setItem(
      "typeward.open-tabs",
      JSON.stringify([
        { root: "/A", active: 7, tabs: [null, { file: "" }, { file: "a.tex", line: -4, col: "x" }] },
      ]),
    );
    expect(readSavedTabs("/A")).toEqual({ tabs: [tab("a.tex")], active: null });
    // And writing still works afterwards.
    localStorage.setItem("typeward.open-tabs", "not json");
    writeSavedTabs("/A", { tabs: [tab("b.tex")], active: "b.tex" });
    expect(readSavedTabs("/A")?.tabs).toEqual([tab("b.tex")]);
  });
});
