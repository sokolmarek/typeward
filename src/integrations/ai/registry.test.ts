import { describe, expect, it, vi } from "vitest";
import { httpRequest } from "~/integrations/http";
import { parseOllamaUrl } from "./ollama";
import { getProvider } from "./registry";

vi.mock("~/integrations/http", () => ({
  httpRequest: vi.fn(async () => ({ status: 200, headers: {}, body: '{"models":[]}' })),
}));

describe("the address of Ollama", () => {
  it("reaches the provider when it changes", async () => {
    const asked = async (url?: string) => {
      await getProvider("ollama", url).models();
      return vi.mocked(httpRequest).mock.lastCall![0].url;
    };
    expect(await asked()).toBe("http://localhost:11434/api/tags");
    expect(await asked("http://127.0.0.1:9999")).toBe("http://127.0.0.1:9999/api/tags");
    expect(await asked()).toBe("http://localhost:11434/api/tags");
    expect(getProvider("ollama")).toBe(getProvider("ollama"));
  });

  it("does not make another provider start over", () => {
    expect(getProvider("openai", "http://127.0.0.1:9999")).toBe(getProvider("openai"));
  });

  it("is completed from what the user typed", () => {
    expect(parseOllamaUrl(" ")).toEqual({});
    expect(parseOllamaUrl("http://localhost:11434/")).toEqual({});
    expect(parseOllamaUrl("localhost")).toEqual({});
    expect(parseOllamaUrl("localhost:9999")).toEqual({ url: "http://localhost:9999" });
    expect(parseOllamaUrl("http://127.0.0.1:9999/api/")).toEqual({ url: "http://127.0.0.1:9999" });
    expect(parseOllamaUrl("[::1]:9999")).toEqual({ url: "http://[::1]:9999" });
  });

  it("is refused when the app cannot connect to it", () => {
    expect(parseOllamaUrl("http://192.168.1.9:11434").error).toMatch(/this computer only/);
    expect(parseOllamaUrl("ftp://localhost:9999").error).toMatch(/http/);
    expect(parseOllamaUrl("not an address").error).toMatch(/not a valid address/);
  });
});
