import { afterEach, expect, it, vi } from "vitest";
import { bytes, compare, date, list, locale, nameOfLanguage, number } from "./format";
import { setLanguage } from "./index";

afterEach(async () => {
  vi.restoreAllMocks();
  await setLanguage("en");
});

const day = new Date(2026, 6, 5);
const short = { month: "short", day: "numeric" } as const;

it("writes numbers, dates and lists the way the interface speaks", async () => {
  expect(number(1234.5)).toBe("1,234.5");
  expect(date(day, short)).toBe("Jul 5");
  expect(list(["a", "b", "c"])).toBe("a, b, and c");
  expect([bytes(840), bytes(1536), bytes(3_800_000), bytes(250 * 1024 * 1024)]).toEqual([
    "840\u00a0B",
    "1.5\u00a0KB",
    "3.6\u00a0MB",
    "250\u00a0MB",
  ]);
  await setLanguage("cs");
  expect(number(1234.5)).toBe("1\u00a0234,5");
  expect(date(day, short)).toBe("5. 7.");
  expect(list(["a", "b", "c"])).toBe("a, b a\u00a0c");
  expect(bytes(1536)).toBe("1,5\u00a0KB");
  expect(nameOfLanguage("de")).toBe("němčina");
});

it("sorts by the alphabet of the language", async () => {
  const words = ["zub", "čáp", "Cyril", "chata", "had"];
  expect([...words].sort(compare)).toEqual(["čáp", "chata", "Cyril", "had", "zub"]);
  await setLanguage("cs");
  expect([...words].sort(compare)).toEqual(["Cyril", "čáp", "had", "chata", "zub"]);
});

it("takes the region of the system only in the same language", async () => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["cs-CZ", "en-GB"]);
  expect(locale()).toBe("en-GB");
  expect(date(day, short)).toBe("5 Jul");
  await setLanguage("cs");
  expect(locale()).toBe("cs-CZ");
});
