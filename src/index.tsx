/* @refresh reload */
import { render } from "solid-js/web";
import { startLanguage } from "./i18n";
import { dismissBootSplash } from "./lib/boot-splash";
import { isPreviewWindow } from "./lib/window-role";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found");

// The detached PDF preview window (E11) loads the SAME index.html with a query
// param. Branch BEFORE importing App: App.tsx runs heavy boot side effects
// (autosave, watcher, cloud/AI init, keyboard router) at module scope, none of
// which belong in the slim preview window. The splash + boot-theme.js run
// identically for both windows.
const failedToStart = (e: unknown) => console.error("Typeward could not start", e);
const language = startLanguage();
if (isPreviewWindow) {
  void Promise.all([import("./screens/preview/PreviewWindowApp"), language]).then(([{ PreviewWindowApp }]) => {
    render(() => <PreviewWindowApp />, root);
    window.setTimeout(dismissBootSplash, 4000);
  }).catch(failedToStart);
} else {
  void Promise.all([import("./App"), language, import("./i18n/native")]).then(([{ default: App }]) => {
    // The splash stays painted (it sits above the app) until the first screen
    // mounts and calls dismissBootSplash() — see src/lib/boot-splash.ts. This
    // safety net guarantees it never strands if a screen fails to mount.
    render(() => <App />, root);
    window.setTimeout(dismissBootSplash, 4000);
  }).catch(failedToStart);
}
