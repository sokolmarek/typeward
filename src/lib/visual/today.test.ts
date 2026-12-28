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
    ["\\usepackage[klingon]{babel}", "August 1, 2026"],
  ])("follows the language of the document: %s", (preamble, shown) => {
    expect(today(preamble, at)).toBe(shown);
  });
});
