import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { today } from "./today";

const at = new Date(2026, 7, 1);

describe("today", () => {
  it.each([
    ["", "August 1, 2026"],
    ["\\usepackage[czech]{babel}", "1. srpna 2026"],
    ["\\usepackage[english,ngerman]{babel}", "1. August 2026"],
    ["\\usepackage[main=french, english]{babel}", "1 août 2026"],
    ["\\usepackage{polyglossia}\n\\setmainlanguage[variant=brazilian]{polish}", "1 sierpnia 2026"],
    ["% \\usepackage[czech]{babel}", "August 1, 2026"],
    ["\\documentclass[12pt,czech,a4paper]{article}\n\\usepackage{babel}", "1. srpna 2026"],
    ["\\documentclass[czech]{article}", "August 1, 2026"],
    ["\\documentclass[czech]{article}\n\\usepackage[english]{babel}", "August 1, 2026"],
    ["\\usepackage[turkish,shorthands=:!]{babel}", "1 Ağustos 2026"],
    ["\\usepackage[klingon]{babel}", "August 1, 2026"],
  ])("follows the language of the document: %s", (preamble, shown) => {
    expect(today(preamble, at)).toBe(shown);
  });

  it("knows every language that Typeward sets up", () => {
    const table = readFileSync("src-tauri/src/integrations/spell/document.rs", "utf8");
    const options = [...table.matchAll(/^    \("[\w-]+", (?:latin|cyrillic|latex)\((?:"\w+", )?"([^"]+)"/gm)];
    expect(options.length).toBeGreaterThan(35);
    const english = options.filter((m) => today(`\\usepackage[${m[1]}]{babel}`, at) === today("", at));
    expect(english.map((m) => m[1])).toEqual([]);
  });
});
