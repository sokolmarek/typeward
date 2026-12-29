import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

/** The script that runs before the app, on a computer of this kind. */
const start = (platform: string, userAgent: string): void => {
  const navigator = { platform, userAgent };
  runInNewContext(read("public/boot-theme.js"), { document, localStorage, navigator, window });
};
const onLinux = () =>
  start("Linux x86_64", "Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)");

afterEach(() => {
  delete document.documentElement.dataset.platform;
});

it("the page knows which engine draws it", () => {
  const stamp = () => document.documentElement.dataset.platform;
  start("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  expect(stamp()).toBeUndefined();
  start("Linux armv8l", "Mozilla/5.0 (Linux; Android 15; SM-X710; wv)");
  expect(stamp()).toBeUndefined();
  start("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
  expect(stamp()).toBe("macos");
  onLinux();
  expect(stamp()).toBe("linux");
});

describe("the glass of the editor", () => {
  let styles: HTMLStyleElement;
  beforeEach(() => {
    styles = document.createElement("style");
    styles.textContent = read("src/themes/utilities.css");
    document.head.append(styles);
    document.body.innerHTML = `
      <div class="still-backdrop"><div class="ambient"></div><div class="glass"></div></div>
      <div id="library"><div class="ambient"></div><div class="glass"></div></div>`;
  });
  afterEach(() => {
    styles.remove();
    document.body.innerHTML = "";
  });
  const of = (selector: string, property: string) =>
    getComputedStyle(document.querySelector(selector)!).getPropertyValue(property);

  it("needs no blur on Linux, and looks the same without", () => {
    const blur = of("#library .glass", "backdrop-filter");
    expect(blur).toMatch(/^blur\(\d+px\) saturate\([\d.]+\)$/);
    expect(of(".still-backdrop .glass", "backdrop-filter")).toBe(blur);
    expect(of(".still-backdrop .ambient", "filter")).toBe("none");

    onLinux();
    expect(of(".still-backdrop .glass", "backdrop-filter")).toBe("none");
    // What the glass did to the colors behind it.
    expect(of(".still-backdrop .ambient", "filter")).toBe(blur.split(" ")[1]);
    // The library shows the ambient light beside its panels too.
    expect(of("#library .glass", "backdrop-filter")).toBe(blur);
    expect(of("#library .ambient", "filter")).toBe("none");
  });
});
