// The page of app.mjs over the debugger of WebView2.

import { connect } from "../../bench/lib/cdp.mjs";
import { until } from "./lib.mjs";

const KEYS = { Enter: ["Enter", 13], End: ["End", 35], Escape: ["Escape", 27] };

export async function cdpPage(port, timeoutMs = 60_000) {
  let lastError;
  const cdp = await until(async () => {
    try {
      return await connect(port);
    } catch (e) {
      lastError = e;
      return null;
    }
  }, timeoutMs);
  if (!cdp) throw new Error(`the app opened no page to connect to: ${lastError?.message}`);
  const { send, evaluate, close } = cdp;
  const pointAt = (x, y) => send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  return {
    evaluate,
    close,
    pointAt,
    async clickAt(x, y) {
      const at = { x, y, button: "left", clickCount: 1 };
      await pointAt(x, y);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
    },
    type: (text) => send("Input.insertText", { text }),
    async key(name, { mod = false } = {}) {
      const [code, number] = KEYS[name] ?? [`Key${name.toUpperCase()}`, name.toUpperCase().charCodeAt(0)];
      const event = { key: name, code, windowsVirtualKeyCode: number, modifiers: mod ? 2 : 0 };
      await send("Input.dispatchKeyEvent", { type: mod ? "rawKeyDown" : "keyDown", ...event, ...(name === "Enter" ? { text: "\r" } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    },
  };
}
