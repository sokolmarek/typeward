// APG radio-group keyboard convention for the appearance pickers (theme tiles,
// accent chips, density segments, custom-theme tiles): arrows move focus AND
// select — selection follows focus, like native radios — with a roving
// tabindex on the options. Same shape as lib/tablist-nav's tablist helper, but
// each option carries its own click handler, so selecting delegates to
// `.click()` and disabled options drop out of the cycle.
export function handleRadiogroupKeydown(
  e: KeyboardEvent & { currentTarget: HTMLElement },
): void {
  let delta: -1 | 0 | 1;
  if (e.key === "ArrowLeft" || e.key === "ArrowUp") delta = -1;
  else if (e.key === "ArrowRight" || e.key === "ArrowDown") delta = 1;
  else if (e.key === "Home" || e.key === "End") delta = 0;
  else return;
  const radios = Array.from(
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ).filter((r) => !r.disabled);
  if (radios.length === 0) return;
  e.preventDefault();
  let next: number;
  if (e.key === "Home") next = 0;
  else if (e.key === "End") next = radios.length - 1;
  else {
    let current = radios.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0)
      current = radios.findIndex(
        (r) => r.getAttribute("aria-checked") === "true",
      );
    if (current < 0) current = 0;
    next = (current + delta + radios.length) % radios.length;
  }
  radios[next]!.focus();
  // Skip the synthetic click when the target is already checked: the
  // custom-theme tiles are click-toggles, so re-clicking the active one would
  // DEACTIVATE it — with a single custom theme installed, every arrow key
  // wraps back to it. (No-op guard for the plain set-value groups.)
  if (radios[next]!.getAttribute("aria-checked") !== "true") {
    radios[next]!.click();
  }
}
