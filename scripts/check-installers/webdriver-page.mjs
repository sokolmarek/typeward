// The page of app.mjs over WebDriver, which is how WebKitGTK is driven.

import { until } from "./lib.mjs";

const KEYS = { Enter: "\uE007", End: "\uE010", Escape: "\uE00C" };
const CONTROL = "\uE009";

export async function webdriverPage(port, application) {
  const call = async (method, path, body) => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const { value } = await answer.json();
    if (value?.error) throw new Error(`${path}: ${value.error}: ${value.message}`);
    return value;
  };
  const up = await until(async () => {
    try {
      return await call("GET", "/status");
    } catch {
      return null;
    }
  }, 15_000);
  if (!up) throw new Error(`no WebDriver answers on port ${port}`);

  const session = await call("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application } } },
  });
  const at = `/session/${session.sessionId}`;
  const actions = (steps) => call("POST", `${at}/actions`, { actions: steps });
  const keys = (steps) => actions([{ type: "key", id: "keyboard", actions: steps }]);
  const mouse = (steps) => actions([{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: steps }]);
  const moved = (x, y) => ({ type: "pointerMove", duration: 0, x, y, origin: "viewport" });
  const pressed = (value) => [
    { type: "keyDown", value },
    { type: "keyUp", value },
  ];
  return {
    capabilities: session.capabilities,
    evaluate: (expression) => call("POST", `${at}/execute/sync`, { script: `return (${expression});`, args: [] }),
    pointAt: (x, y) => mouse([moved(x, y)]),
    clickAt: (x, y) => mouse([moved(x, y), { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]),
    type: (text) => keys([...text].flatMap(pressed)),
    key: (name, { mod = false } = {}) => {
      const steps = pressed(KEYS[name] ?? name);
      return keys(mod ? [{ type: "keyDown", value: CONTROL }, ...steps, { type: "keyUp", value: CONTROL }] : steps);
    },
    close: () => call("DELETE", at),
  };
}
