import { t } from "~/i18n";

/**
 * Post-sanitization: attach a real-DOM copy affordance to each fenced block.
 * Buttons are created here with listeners — never injected through the HTML
 * sink — so the sanitized markup stays inert.
 */
export function decorateCodeBlocks(host: HTMLElement): void {
  for (const pre of Array.from(host.querySelectorAll("pre"))) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-code-copy";
    btn.textContent = t("Copy");
    btn.addEventListener("click", () => {
      const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
      void import("@tauri-apps/plugin-clipboard-manager")
        .then(({ writeText }) => writeText(code.replace(/\n$/, "")))
        .then(() => {
          btn.textContent = t("Copied");
          setTimeout(() => {
            btn.textContent = t("Copy");
          }, 1200);
        })
        .catch(() => {});
    });
    pre.appendChild(btn);
  }
}
