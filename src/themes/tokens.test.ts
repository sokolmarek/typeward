import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SRC = join(process.cwd(), "src");

const files = (extensions: RegExp): string[] =>
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((path) => extensions.test(path) && !/\.test\.tsx?$/.test(path))
    .map((path) => join(SRC, path));

it("every color a component asks for is defined by the themes", () => {
  const defined = new Set(
    files(/^themes.*\.css$/).flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]),
    ),
  );
  const missing = files(/\.(tsx?|css)$/).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/var\((--(?:color|syntax|shadow|format)-[\w-]+)/g)]
      .filter((m) => !defined.has(m[1]))
      .map((m) => `${m[1]} in ${path.slice(SRC.length + 1)}`),
  );
  expect(missing).toEqual([]);
});
