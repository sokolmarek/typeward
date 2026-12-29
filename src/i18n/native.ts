import { createEffect, createRoot } from "solid-js";
import { setInterfaceLanguage } from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { language } from "./index";

/**
 * Rust asks some questions by itself and fills the menu bar on a Mac, from texts
 * of its own (src-tauri/src/language.rs). It only learns which language to use.
 */
createRoot(() => createEffect(() => inBackground(setInterfaceLanguage(language()))));
