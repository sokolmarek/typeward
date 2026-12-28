import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ total: 0, urls: [] as string[] }));
vi.mock("~/integrations/http", () => ({
  httpRequest: vi.fn(async ({ url }: { url: string }) => {
    if (url.includes("/groups?")) return { status: 200, headers: {}, body: "[]" };
    h.urls.push(url);
    const start = Number(new URL(url).searchParams.get("start"));
    return {
      status: 200,
      headers: { "total-results": String(h.total) },
      body: `@book{k${start}, title = {Entry ${start}}}`,
    };
  }),
}));

const { createZoteroWebProvider } = await import("./web");

beforeEach(() => {
  h.urls = [];
});

it("reads every page of a library, without the attachments of an entry", async () => {
  h.total = 6_250;
  const bibtex = await createZoteroWebProvider({ userId: "1" }).exportAllAsBibTex();
  expect(h.urls).toHaveLength(63);
  expect(h.urls.every((url) => url.includes("/users/1/items/top?"))).toBe(true);
  expect(bibtex).toContain("k6200");
});

it("reads no part of a library that is too large", async () => {
  h.total = 20_001;
  await expect(createZoteroWebProvider({ userId: "1" }).exportAllAsBibTex()).rejects.toThrow(
    "too large",
  );
  expect(h.urls).toHaveLength(1);
});
