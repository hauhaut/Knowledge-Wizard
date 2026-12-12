"use strict";

// ---------- appearance ----------
// Theme, text size and line width reach every extension page as attributes and custom properties on the root element.
// This script runs in <head>, so the choice cached in localStorage is in place before the first paint; cfg in
// chrome.storage stays the record and bindAppearance() keeps the two together.
const APPEARANCE_DEFAULTS = { theme: "system", textSize: 100, lineWidth: "standard" };
const LINE_WIDTHS = { narrow: "520px", standard: "660px", wide: "820px", full: "100000px" };
const darkQuery = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
let appearance = { ...APPEARANCE_DEFAULTS };

// next may be the whole cfg: only the three appearance keys are kept, and only they reach localStorage
function applyAppearance(next) {
  appearance = { theme: next.theme ?? APPEARANCE_DEFAULTS.theme, textSize: Number(next.textSize) || APPEARANCE_DEFAULTS.textSize, lineWidth: next.lineWidth ?? APPEARANCE_DEFAULTS.lineWidth };
  const { theme, textSize, lineWidth } = appearance, root = document.documentElement;
  root?.setAttribute("data-theme", theme === "dark" || (theme === "system" && darkQuery?.matches) ? "dark" : "light");
  root?.style.setProperty("--text-scale", textSize / 100);
  root?.style.setProperty("--line-width", LINE_WIDTHS[lineWidth] ?? LINE_WIDTHS.standard);
  globalThis.localStorage?.setItem("kw-appearance", JSON.stringify(appearance));
  root?.dispatchEvent(new CustomEvent("kw-appearance", { bubbles: true }));
}

try { applyAppearance(JSON.parse(globalThis.localStorage?.getItem("kw-appearance") ?? "{}")); } catch { applyAppearance({}); }
darkQuery?.addEventListener("change", () => appearance.theme === "system" && applyAppearance(appearance));
// another extension page changed the choice
window.addEventListener("storage", event => { if (event.key === "kw-appearance" && event.newValue) applyAppearance(JSON.parse(event.newValue)); });
// printing always uses the light palette
window.addEventListener("beforeprint", () => document.documentElement.setAttribute("data-theme", "light"));
window.addEventListener("afterprint", () => applyAppearance(appearance));

// settings controls and the workspace menu switch; saveCfg is the record, applyAppearance the effect
function bindAppearance() {
  const choose = patch => { applyAppearance({ ...appearance, ...patch }); saveCfg(patch); sync(); };
  const sync = () => {
    document.querySelectorAll("[data-theme-choice]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.themeChoice === appearance.theme)));
    $("textSize").value = appearance.textSize;
    $("lineWidth").value = appearance.lineWidth;
  };
  applyAppearance(cfg);
  sync();
  document.querySelectorAll("[data-theme-choice]").forEach(button => button.addEventListener("click", () => choose({ theme: button.dataset.themeChoice })));
  $("textSize").addEventListener("change", () => choose({ textSize: Number($("textSize").value) }));
  $("lineWidth").addEventListener("change", () => choose({ lineWidth: $("lineWidth").value }));
}
