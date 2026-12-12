const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The extension page runs under the manifest's content security policy: no eval, no inline script. Everything the
// renderer lazy-loads (KaTeX, highlight.js, Mermaid) has to work there, so this runs it in the installed extension and
// treats any policy violation as a failure.
const FENCES = {
  flowchart: ["flowchart TD\n    A[Start] --> B{Choice}\n    B -->|yes| C[Ship]", ["Start", "Choice", "Ship"]],
  "sequence diagram": ["sequenceDiagram\n    Alice->>Bob: Hello Bob", ["Alice", "Bob", "Hello Bob"]],
  mindmap: ["mindmap\n  root((Plan))\n    Research\n    Build", ["Plan", "Research", "Build"]],
  timeline: ["timeline\n    title History\n    2002 : LinkedIn", ["History", "2002", "LinkedIn"]],
  gantt: ["gantt\n    dateFormat YYYY-MM-DD\n    section Build\n    Code :a1, 2026-01-01, 5d", ["Build", "Code"]],
  pie: ['pie showData title Pets\n    "Dogs" : 386\n    "Cats" : 85', ["Pets", "Dogs", "Cats"]],
  xychart: ['xychart-beta\n    title "Sales"\n    x-axis [jan, feb]\n    bar [5, 8]', ["Sales", "jan", "feb"]],
};

test("math, code and every diagram type render in the extension under its content security policy", async t => {
  const extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", {
    channel: "chromium", headless: true, locale: "en-US", viewport: { width: 420, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).host;
  const panel = await context.newPage();
  const problems = [];
  panel.on("pageerror", e => problems.push("pageerror: " + e.message));
  panel.on("console", m => { if (m.type() === "error") problems.push("console: " + m.text()); });
  await panel.addInitScript(() => document.addEventListener("securitypolicyviolation", e => (window.violations ||= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  await panel.goto(`chrome-extension://${id}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  // an inline script is the simplest probe that the page policy is enforced; Mermaid and KaTeX then run under it
  const inline = await panel.evaluate(async () => {
    const probe = document.createElement("script");
    probe.textContent = "window.inlineRan = true";
    document.head.append(probe);
    await new Promise(r => setTimeout(r, 100));
    const blocked = !window.inlineRan && (window.violations || []).length > 0;
    window.violations = [];
    return blocked;
  });
  assert.equal(inline, true, "the page enforces its content security policy");
  problems.length = 0;
  const render = (md) => panel.evaluate(async md => {
    document.getElementById("emptyState").hidden = true;
    const el = document.getElementById("sumBody");
    renderInto(el, md, { final: true });
    for (let i = 0; i < 400 && document.querySelector(".math-pending, [aria-busy='true']"); i++) await new Promise(r => setTimeout(r, 25));
    return { math: el.querySelectorAll(".math .katex").length, mathError: el.querySelectorAll(".math-error").length, highlighted: el.querySelectorAll("code.hljs span").length, svgs: [...el.querySelectorAll(".diagram-view svg")].map(s => s.textContent), errors: [...el.querySelectorAll(".diagram-error")].map(e => e.textContent) };
  }, md);
  const mixed = await render("Energy $E = mc^2$ and $\\ce{H2O}$.\n\n```js\nconst answer = 42;\n```");
  assert.deepEqual([mixed.math, mixed.mathError, mixed.highlighted > 0], [2, 0, true]);
  for (const [name, [source, labels]] of Object.entries(FENCES)) {
    const result = await render("```mermaid\n" + source + "\n```");
    assert.deepEqual(result.errors, [], name);
    assert.equal(result.svgs.length, 1, name + " drew");
    for (const label of labels) assert.ok(result.svgs[0].includes(label), `${name}: ${label}`);
  }
  // a visual card: its stylesheet of icon and width classes is added to the page, and an icon is a mask of the extension's own file
  const card = await panel.evaluate(async md => {
    const el = document.getElementById("sumBody");
    renderInto(el, md, { final: true });
    await new Promise(r => setTimeout(r, 300));
    return { cards: el.querySelectorAll(".visual").length, mask: getComputedStyle(el.querySelector(".vis-i-circle-check")).maskImage, fill: el.querySelector(".vis-fill").getBoundingClientRect().width };
  }, "```visual\n" + JSON.stringify({ title: "Speed", blocks: [{ type: "bars", items: [{ label: "Cold start", value: "14.5×" }] }, { type: "note", icon: "circle-check", tone: "good", title: "Done" }] }) + "\n```");
  assert.deepEqual({ ...card, fill: card.fill > 100 }, { cards: 1, mask: `url("chrome-extension://${id}/vendor/lucide/circle-check.svg")`, fill: true });
  // the share of the icon's box that differs from its corner: an outline drawn through the mask covers part of it; a mask that did not
  // load draws nothing (0), and one that never applied a solid square (0 too, the corner being ink)
  const ink = await panel.evaluate(async png => {
    const image = new Image(), canvas = document.createElement("canvas");
    image.src = "data:image/png;base64," + png;
    await image.decode();
    Object.assign(canvas, { width: image.width, height: image.height });
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const d = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let inked = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 60) inked++;
    return inked / (d.length / 4);
  }, (await panel.locator(".vis-i-circle-check").screenshot()).toString("base64"));
  assert.ok(ink > 0.1 && ink < 0.7, "the icon is drawn through its mask: " + ink.toFixed(2));
  assert.deepEqual(await panel.evaluate(() => window.violations || []), [], "no content security policy violation");
  assert.deepEqual(problems, []);
});
