import { beforeEach, describe, expect, it, vi } from "vitest";

// Regression coverage for the abort dead-await: `ai_stream_abort` emits no
// terminal event (Rust's StreamEnd::Aborted is silent by design), so the
// iterator must resolve itself when the AbortSignal fires.

const invokeMock = vi.hoisted(() => vi.fn());
const listenMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

import { aiStream, type AiStreamChunk, type AiStreamRequest } from "./stream";

const REQ: AiStreamRequest = {
  method: "POST",
  url: "https://api.anthropic.com/v1/messages",
  body: "{}",
  format: "anthropic-sse",
};

describe("aiStream abort semantics", () => {
  let emit: ((payload: Record<string, unknown>) => void) | null;
  let unlisten: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    emit = null;
    unlisten = vi.fn();
    invokeMock.mockReset().mockResolvedValue(undefined);
    listenMock.mockReset().mockImplementation((_event: string, handler: (e: { payload: unknown }) => void) => {
      emit = (payload) => handler({ payload });
      return Promise.resolve(unlisten);
    });
  });

  it("resolves the iterator locally when the signal aborts mid-stream", async () => {
    const controller = new AbortController();
    const deltas: string[] = [];

    const consume = (async () => {
      for await (const chunk of aiStream(REQ, controller.signal)) {
        deltas.push(chunk.delta);
        if (deltas.length === 1) controller.abort();
      }
    })();

    // Let the listen + start invokes settle, then feed one delta; the consumer
    // aborts after receiving it and no terminal event ever arrives.
    await Promise.resolve();
    await Promise.resolve();
    emit!({ streamId: "x", kind: "delta", delta: "partial " });

    await consume;

    expect(deltas).toEqual(["partial "]);
    expect(invokeMock).toHaveBeenCalledWith("ai_stream_abort", {
      streamId: expect.any(String),
    });
    expect(unlisten).toHaveBeenCalled();
  });

  it("yields nothing when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const deltas: string[] = [];
    for await (const chunk of aiStream(REQ, controller.signal)) {
      deltas.push(chunk.delta);
    }
    expect(deltas).toEqual([]);
    expect(invokeMock).not.toHaveBeenCalledWith(
      "ai_stream_start",
      expect.anything(),
    );
  });

  it("stops a request that Rust did not know yet when Stop was pressed", async () => {
    let registered: () => void = () => {};
    invokeMock.mockImplementation((command: string) =>
      command === "ai_stream_start"
        ? new Promise<void>((resolve) => {
            registered = resolve;
          })
        : Promise.resolve(),
    );
    const aborts = () => invokeMock.mock.calls.filter(([c]) => c === "ai_stream_abort").length;
    const controller = new AbortController();
    const consume = (async () => {
      for await (const _ of aiStream(REQ, controller.signal));
    })();
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalled());

    controller.abort();
    // The consumer is free at once, although Rust is still at the start.
    await consume;
    const early = aborts();
    registered();
    await vi.waitFor(() => expect(aborts()).toBe(early + 1));
  });

  it("stops the request when the consumer leaves the loop", async () => {
    const consume = (async () => {
      for await (const _ of aiStream(REQ)) break;
    })();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit!({ streamId: "x", kind: "delta", delta: "a" });
    await consume;
    expect(invokeMock).toHaveBeenCalledWith("ai_stream_abort", { streamId: expect.any(String) });
  });

  it("passes on that the reply was cut off", async () => {
    const chunks: AiStreamChunk[] = [];
    const consume = (async () => {
      for await (const chunk of aiStream(REQ)) chunks.push(chunk);
    })();
    await vi.waitFor(() => expect(emit).not.toBeNull());
    emit!({ streamId: "x", kind: "delta", delta: "a" });
    emit!({ streamId: "x", kind: "done", cutOff: true });
    await consume;
    expect(chunks).toEqual([{ delta: "a" }, { delta: "", cutOff: true }]);
  });

  it("completes on the terminal done event and stops listening", async () => {
    const deltas: string[] = [];
    const consume = (async () => {
      for await (const chunk of aiStream(REQ)) deltas.push(chunk.delta);
    })();

    await Promise.resolve();
    await Promise.resolve();
    emit!({ streamId: "x", kind: "delta", delta: "a" });
    emit!({ streamId: "x", kind: "delta", delta: "b" });
    emit!({ streamId: "x", kind: "done" });

    await consume;
    expect(deltas).toEqual(["a", "b"]);
    expect(unlisten).toHaveBeenCalled();
  });

  it("throws the provider error from an error event", async () => {
    const consume = (async () => {
      const seen: string[] = [];
      for await (const chunk of aiStream(REQ)) seen.push(chunk.delta);
      return seen;
    })();

    await Promise.resolve();
    await Promise.resolve();
    emit!({ streamId: "x", kind: "error", error: "429 rate limited" });

    await expect(consume).rejects.toThrow("429 rate limited");
  });
});
