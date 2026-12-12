"use strict";

// ---------- Settings: the navigation between its sections ----------
// A link jumps to its section and puts focus on the section's heading; the link of the section being read is the current one.
const settingsLinks = [...document.querySelectorAll("#settingsNav a")];
const settingsSection = link => $(link.getAttribute("href").slice(1));
let settingsClicked = null; // { link, at }: the link last clicked, and where the page stood once it had scrolled there

function settingsMark(chosen) {
  const page = $("settingsBody");
  if (chosen) settingsClicked = { link: chosen, at: page.scrollTop };
  // a section near the end of the page cannot reach its top, so the page is not where the position alone would put it until it is scrolled on
  else if (settingsClicked && Math.abs(page.scrollTop - settingsClicked.at) > 4) settingsClicked = null;
  const line = page.getBoundingClientRect().top + 80, end = page.scrollTop + page.clientHeight >= page.scrollHeight - 2 && page.scrollTop > 0;
  const current = settingsClicked?.link ?? (end ? settingsLinks.at(-1) : settingsLinks.findLast(link => settingsSection(link).getBoundingClientRect().top <= line) ?? settingsLinks[0]);
  for (const link of settingsLinks) link === current ? link.setAttribute("aria-current", "location") : link.removeAttribute("aria-current");
}

for (const link of settingsLinks) link.addEventListener("click", event => {
  event.preventDefault();
  const section = settingsSection(link);
  if (section.localName === "details") section.open = true;
  section.scrollIntoView({ block: "start" });
  section.querySelector("h2, summary").focus({ preventScroll: true });
  settingsMark(link);
});
$("settingsBody").addEventListener("scroll", () => settingsMark(), { passive: true });
// the view starts at its top whenever it is opened again
new MutationObserver(() => { if (!$("viewSettings").hidden) settingsMark(); }).observe($("viewSettings"), { attributes: true, attributeFilter: ["hidden"] });
