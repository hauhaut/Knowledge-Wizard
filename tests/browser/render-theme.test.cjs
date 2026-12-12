const { test } = require("node:test");
const assert = require("node:assert/strict");
const harness = require("./harness.cjs");
const { openPanel } = harness;
const { installTools } = require("./render-util.cjs");

async function panelWithTools(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  return page;
}
const themeOf = page => page.evaluate(() => document.documentElement.dataset.theme);
const choose = (page, name) => page.locator(`#viewSettings [data-theme-choice="${name}"]`).click();
const openSettings = page => page.locator("#gear").click();

test("System follows the browser live, Light and Dark override it", async t => {
  const page = await panelWithTools(t);
  assert.equal(await themeOf(page), "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await openSettings(page);
  await choose(page, "light");
  assert.equal(await themeOf(page), "light", "an explicit choice wins over the browser");
  await page.emulateMedia({ colorScheme: "light" });
  await choose(page, "dark");
  assert.equal(await themeOf(page), "dark");
  await choose(page, "system");
  assert.equal(await themeOf(page), "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#viewSettings [data-theme-choice]")].map(b => b.getAttribute("aria-pressed"))), ["true", "false", "false"]);
});

test("the workspace menu switches the theme too, and both controls agree", async t => {
  const page = await panelWithTools(t);
  await page.locator("#btnWorkspaceMenu").click();
  await page.locator('#workspaceMenu [data-theme-choice="dark"]').click();
  assert.equal(await themeOf(page), "dark");
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("[data-theme-choice]")].map(b => b.getAttribute("aria-pressed"))), ["false", "false", "true", "false", "false", "true"]);
});

test("the choice is saved in cfg and cached so the next page paints in it", async t => {
  const page = await panelWithTools(t);
  await openSettings(page);
  await choose(page, "dark");
  await page.locator("#textSize").selectOption("115");
  await page.locator("#lineWidth").selectOption("narrow");
  const saved = await page.evaluate(() => ({ cfg: JSON.parse(localStorage.getItem("config")), cache: JSON.parse(localStorage.getItem("kw-appearance")) }));
  assert.deepEqual([saved.cfg.theme, saved.cfg.textSize, saved.cfg.lineWidth], ["dark", 115, "narrow"]);
  assert.deepEqual(saved.cache, { theme: "dark", textSize: 115, lineWidth: "narrow" });
  // a fresh load: record the theme at DOMContentLoaded, before init() has read any storage
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { window.firstPaint = document.documentElement.dataset.theme + " " + getComputedStyle(document.body).backgroundColor; }));
  await page.reload();
  assert.equal(await page.evaluate(() => window.firstPaint), "dark rgb(27, 28, 24)");
});

test("another extension page changing the choice updates this one", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "kw-appearance", newValue: JSON.stringify({ theme: "dark", textSize: 130, lineWidth: "wide" }) }));
    const style = getComputedStyle(document.documentElement);
    return [document.documentElement.dataset.theme, style.getPropertyValue("--text-scale").trim(), style.getPropertyValue("--line-width").trim()];
  });
  assert.deepEqual(result, ["dark", "1.3", "820px"]);
});

// The measure is the text column's maximum width in pixels at the default size and scales with the text size.
test("text size scales the reading text and line width limits the column", async t => {
  const page = await panelWithTools(t, { width: 1400, height: 900 });
  await page.evaluate(() => { document.getElementById("emptyState").hidden = true; renderInto(document.getElementById("sumBody"), "# Heading\n\n" + "A long paragraph of reading text that wraps. ".repeat(80), { final: true }); });
  const read = () => page.evaluate(() => ({ body: getComputedStyle(document.getElementById("out")).fontSize, h1: getComputedStyle(document.querySelector("#sumBody h1")).fontSize, width: Math.round(document.getElementById("sumBody").getBoundingClientRect().width), out: Math.round(document.getElementById("out").clientWidth) }));
  const setting = async (id, value) => { await openSettings(page); await page.locator(id).selectOption(value); await page.locator("#btnBack").click(); };
  const base = await read();
  assert.deepEqual([base.body, base.h1, base.width], ["16px", "28px", 660]);
  await setting("#textSize", "130");
  const big = await read();
  assert.deepEqual([big.body, big.h1, big.width], ["20.8px", "36.4px", 858]);
  await setting("#textSize", "100");
  await setting("#lineWidth", "narrow");
  assert.equal((await read()).width, 520);
  await setting("#lineWidth", "wide");
  assert.equal((await read()).width, 820);
  await setting("#lineWidth", "full");
  const full = await read();
  assert.equal(full.width, full.out - 40, "full width fills the column apart from its padding");
});

test("printing uses the light palette and gives the dark one back afterwards", async t => {
  const page = await panelWithTools(t);
  await openSettings(page);
  await choose(page, "dark");
  const seen = await page.evaluate(() => { window.dispatchEvent(new Event("beforeprint")); const during = document.documentElement.dataset.theme; window.dispatchEvent(new Event("afterprint")); return [during, document.documentElement.dataset.theme]; });
  assert.deepEqual(seen, ["light", "dark"]);
});

test("the PDF reader takes the theme from the extension's choice", async t => {
  const page = await panelWithTools(t);
  await openSettings(page);
  await choose(page, "dark");
  await page.goto(harness.origin + "/src/sources/pdf-reader.html?" + new URLSearchParams({ url: harness.origin + "/citation.pdf", page: "1" }));
  await page.waitForFunction(() => document.getElementById("pdfSheet").dataset.page === "1");
  const style = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, body: getComputedStyle(document.body).backgroundColor, header: getComputedStyle(document.querySelector(".app-header")).backgroundColor, status: getComputedStyle(document.getElementById("pdfStatus")).color, filter: getComputedStyle(document.querySelector("#pdfSheet canvas")).filter }));
  assert.deepEqual(style, { theme: "dark", body: "rgb(27, 28, 24)", header: "rgb(34, 36, 31)", status: "rgb(174, 178, 165)", filter: "brightness(0.92)" });
});

const RICH = "# Report\n\nInline `code`, math $E = mc^2$ and a [link](https://example.test).\n\n> [!WARNING]\n> Careful.\n\n| Model | Tokens |\n|---|---:|\n| a | 1,250 |\n\n```js\nconst answer = 42; // note\n```\n\n```diff\n-old\n+new\n```\n\n```mermaid\nflowchart TD\n    A[Start] --> B{Choice}\n```\n\n- [x] done\n\n<details>\n<summary>More</summary>\n\nHidden.\n\n</details>\n\n## Two\n\n## Three\n\n## Four\n\nNote[^1].\n\n[^1]: A footnote.";

// Dark values come from theme.css; these are the oracle: KaTeX, highlight.js, tables and diagrams read the same custom properties.
test("rendered content takes its colors from the dark palette", async t => {
  const page = await panelWithTools(t);
  await openSettings(page);
  await choose(page, "dark");
  const colors = await page.evaluate(async md => {
    document.getElementById("emptyState").hidden = true;
    renderInto(document.getElementById("sumBody"), md, { final: true });
    await settle();
    const style = (sel, prop) => getComputedStyle(document.querySelector("#sumBody " + sel))[prop];
    return { text: style("p", "color"), katex: style(".katex", "color"), keyword: style(".hljs-keyword", "color"), addition: style(".hljs-addition", "backgroundColor"), th: style("th", "backgroundColor"), code: style(".code-block", "backgroundColor"), node: style(".diagram-view svg .node rect, .diagram-view svg .node polygon", "fill"), callout: style("blockquote.callout .callout-title", "color") };
  }, RICH);
  assert.deepEqual(colors, { text: "rgb(233, 231, 221)", katex: "rgb(233, 231, 221)", keyword: "rgb(215, 161, 224)", addition: "rgb(31, 58, 42)", th: "rgb(45, 47, 41)", code: "rgb(26, 28, 24)", node: "rgb(37, 48, 42)", callout: "rgb(224, 163, 90)" });
});

// axe checks every rule including color contrast on what is actually on screen, in each theme
for (const theme of ["light", "dark"]) {
  test(`${theme} theme: rich answer, settings, sources, history, menu and dialogs are free of accessibility violations`, async t => {
    const page = await panelWithTools(t);
    await openSettings(page);
    await choose(page, theme);
    await page.locator("#btnBack").click();
    await page.evaluate(async md => {
      workspace.sources = [{ ref: "S1", title: "Doc", id: "a", text: "x" }];
      document.getElementById("emptyState").hidden = true;
      renderInto(document.getElementById("sumBody"), md + " [S1]", { final: true });
      await settle();
    }, RICH);
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    const audit = label => page.evaluate(async label => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ label, id: v.id, targets: v.nodes.map(n => n.target) })), label);
    const found = [...await audit("conversation")];
    await page.locator("#btnWorkspaceMenu").click();
    found.push(...await audit("menu"));
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.getElementById("diagramStage").replaceChildren(document.querySelector(".diagram-view svg").cloneNode(true)) || document.getElementById("diagramDialog").showModal());
    found.push(...await audit("diagram dialog"));
    await page.evaluate(() => document.getElementById("diagramDialog").close());
    await page.evaluate(() => document.getElementById("pdfDialog").showModal());
    found.push(...await audit("pdf dialog"));
    await page.evaluate(() => document.getElementById("pdfDialog").close());
    for (const view of ["sources", "settings", "history"]) {
      await page.evaluate(view => { if (view === "sources") selectReader("sources"); else showView(view); }, view);
      found.push(...await audit(view));
      await page.evaluate(() => { showView("main"); selectReader("summary"); });
    }
    assert.deepEqual(found, []);
  });
}

test("the PDF reader passes automated accessibility checks in both themes", async t => {
  const page = await panelWithTools(t);
  for (const theme of ["light", "dark"]) {
    await page.evaluate(theme => localStorage.setItem("kw-appearance", JSON.stringify({ theme })), theme);
    await page.goto(harness.origin + "/src/sources/pdf-reader.html?" + new URLSearchParams({ url: harness.origin + "/citation.pdf", page: "1" }));
    await page.waitForFunction(() => document.getElementById("pdfSheet").dataset.page === "1");
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
    assert.deepEqual(violations, [], theme);
  }
});
