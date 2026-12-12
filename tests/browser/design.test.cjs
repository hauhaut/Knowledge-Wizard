// Every screen of the panel at 320, 380 and 1280x800, in the light and the dark theme: axe on each (wcag2a, wcag2aa, wcag21aa and
// best-practice, as the other browser tests run it), and a screenshot of each when TEST_ARTIFACTS is set, named
// <theme>-<width>/<NN>-<screen>.png. DESIGN_AUDIT=1 records the violations in axe.json next to the shots instead of failing, which is how
// the screens are measured before anything is changed.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdir, writeFile } = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const harness = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");
const { DAY, makeEntries, seed } = require("./library-util.cjs");

const fixture = file => readFileSync(resolve(__dirname, "../fixtures", file), "utf8");
const OUT = process.env.TEST_ARTIFACTS, AUDIT = !!process.env.DESIGN_AUDIT;
// the side panel narrow and drawn out wide (about 1,240px), and the expanded workspace at 1280x800
const SIZES = [[320, 760], [380, 780], [1240, 900, "panel"], [1280, 800]];
const found = [];

const SUMMARY = `**TL;DR** The sea rises and falls twice a day because of the Moon's pull, with the Sun adding a smaller effect [S1].

## Key points

- The Moon's gravity raises two bulges, so most coasts see two high tides a day [S1].
- Spring tides come when the Sun and Moon line up; neap tides when they sit at right angles [S1].
- The pull falls with distance cubed: $F \\propto \\frac{M}{r^3}$ [S1].

$$\\Delta h = \\frac{3}{2}\\,\\frac{M_m}{M_e}\\left(\\frac{R_e}{d}\\right)^3 R_e$$

| Tide | Moon phase | Range |
|---|---|---:|
| Spring | New or full | 4.2 m |
| Neap | Quarter | 2.1 m |

\`\`\`mermaid
flowchart LR
  A[Moon pull] --> B[Two bulges]
  D[Sun pull] --> B
  B --> C[Two high tides a day]
\`\`\`

> [!NOTE]
> Local geography changes the range a lot.

**Verdict:** the Moon sets the rhythm and the Sun sets the size [S1].`;
const VISUAL = `Here is the structure.\n\n\`\`\`mermaid\nflowchart TD\n  A[Sunlight] --> B[Leaf]\n  B --> C[Sugar]\n\`\`\`\n\n| Input | Output |\n|---|---|\n| Light, water, CO2 | Sugar, oxygen |\n\nNotice that light is the only input that is not material [S1].`;
const CHUNKS = (text, usage = { prompt_tokens: 18423, completion_tokens: 612 }, reasoning = "") => ({ chunks: [
  ...(reasoning ? [{ choices: [{ delta: { reasoning_content: reasoning } }] }] : []), { choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage }] });
const CARDS = '{"cards":[{"front":"What pulls the sea?","back":"The Moon, mostly [S1]","source":"S1"},{"front":"How often are high tides?","back":"About every 12 h 25 min","source":"S1"},{"front":"What are neap tides?","back":"Weak tides, when the Sun and Moon pull at right angles","source":""}]}';

const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
const settle = async page => { await page.evaluate(installTools); await page.evaluate(() => settle()); };

async function open(t, width, height, theme, view) {
  const page = await harness.openPanel(t, { width, height });
  if (width >= 800 && view !== "panel") { await page.goto(harness.origin + "/src/panel/panel.html?expanded=1"); await page.waitForFunction(() => cfg.model === "test-model"); }
  // a long local model name, in the header and every answer's footer
  await page.evaluate(() => { cfg.selection.model = "tarn2.4-30b-a3b-vision-instruct-q4-k-m-long-name"; renderChip(); });
  await page.emulateMedia({ colorScheme: theme });
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page;
}

// One check of one screen: the picture (the whole panel, and the element when one is named), the panel's frame, and axe over the
// whole document
function scene(theme, width) {
  return async (page, name, options = {}) => {
    await page.waitForTimeout(120);
    if (OUT) {
      const dir = join(OUT, `${theme}-${width}`);
      await mkdir(dir, { recursive: true });
      if (options.element) await page.locator(options.element).first().screenshot({ path: join(dir, name + ".png") });
      await page.screenshot({ path: join(dir, name + (options.element ? "-panel" : "") + ".png") });
    }
    // the panel's frame: it never scrolls as a page, its header stays at the top, and an open menu, dialog or popover fits inside it
    assert.deepEqual(await page.evaluate(() => {
      const problems = [], page = document.scrollingElement, header = document.querySelector(".app-header").getBoundingClientRect();
      if (page.scrollTop || page.scrollLeft) problems.push(`the page is scrolled to ${page.scrollLeft},${page.scrollTop}`);
      if (page.scrollHeight > innerHeight + 1 || page.scrollWidth > innerWidth + 1) problems.push(`the page is ${page.scrollWidth}x${page.scrollHeight} in a ${innerWidth}x${innerHeight} panel`);
      if (Math.round(header.top) !== 0) problems.push(`the header is at ${Math.round(header.top)}`);
      for (const open of document.querySelectorAll("dialog[open], :popover-open, .command-list:not([hidden])")) {
        const r = open.getBoundingClientRect();
        if (r.width && (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)) problems.push(`${open.id || open.className} reaches past the panel: ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`);
      }
      return problems;
    }), [], `${theme} ${width}px ${name}: the panel's frame`);
    const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, help: v.help, targets: v.nodes.map(n => n.target.join(" ")).slice(0, 4) })));
    if (violations.length) found.push({ theme, width, name, violations });
    if (!AUDIT) assert.deepEqual(violations, [], `${theme} ${width}px ${name}`);
  };
}

for (const theme of ["light", "dark"]) for (const [width, height, view] of SIZES) {
  const label = `${theme} ${width}px`;

  test(`${label}: empty panel, composer menus, header menus, Settings, History and Library`, async t => {
    const shot = scene(theme, width), page = await open(t, width, height, theme, view);
    await shot(page, "01-empty");
    await page.locator("#chatInput").click();
    await page.keyboard.type("/");
    await page.locator("#commandList [role=option]").first().waitFor();
    await shot(page, "02-composer-slash");
    await page.keyboard.press("Escape");
    await page.fill("#chatInput", "");
    await page.keyboard.type("compare with @Doc");
    await page.locator("#commandList [role=option]").first().waitFor();
    await shot(page, "03-composer-mention");
    await page.fill("#chatInput", "");
    // a few models to switch between, one of them a favorite
    await page.evaluate(async () => { testModels.push({ id: "tarn2.4-30b-a3b-vision-instruct-q4-k-m-long-name", context_length: 262144 }, { id: "glm-5.3-flash", context_length: 200000 }); $("hosts").value = "model.test:80"; await scan(); });
    await page.locator("#chip").click();
    await page.locator("#modelMenu").waitFor();
    await page.getByRole("button", { name: "Add glm-5.3-flash to favorites" }).first().click();
    await shot(page, "04-model-menu");
    await page.keyboard.press("Escape");
    await page.locator("#btnWorkspaceMenu").click();
    await page.locator("#workspaceMenu").waitFor();
    await shot(page, "05-workspace-menu");
    await page.keyboard.press("Escape");
    await seed(page, makeEntries(Date.now() - 20 * DAY));
    await page.locator("#btnHistory").click();
    await page.locator(".history-item").first().waitFor();
    await shot(page, "06-history");
    await page.locator("#btnHistoryBack").click();
    await page.locator("#btnLibrary").click();
    await page.locator(".library-item").first().waitFor();
    await shot(page, "07-library");
    await page.locator("#btnLibraryBack").click();
    await page.locator("#gear").click();
    await page.locator("#viewSettings").waitFor();
    await shot(page, "08-settings-top");
    const sections = await page.evaluate(() => [...document.querySelectorAll("#viewSettings section[aria-labelledby]")].map(s => s.getAttribute("aria-labelledby")));
    for (const [i, id] of sections.entries()) {
      await page.evaluate(id => { const h = document.getElementById(id); h.closest("section").scrollIntoView({ block: "start" }); }, id);
      await shot(page, `09-settings-${String(i + 1).padStart(2, "0")}-${(await page.locator("#" + id).textContent()).toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "")}`, { element: `#viewSettings section[aria-labelledby="${id}"]` });
    }
    await page.evaluate(() => { document.getElementById("advancedSettings").open = true; });
    await shot(page, "09-settings-99-advanced", { element: "#advancedSettings" });
  });

  test(`${label}: a summary with citations, math, a diagram and a table, then a long conversation`, async t => {
    const shot = scene(theme, width), page = await open(t, width, height, theme, view);
    await page.evaluate(([a, b, c, d]) => testAnswers.push(a, b, c, d), [CHUNKS(SUMMARY, { prompt_tokens: 6240, completion_tokens: 880 }),
      CHUNKS("Two high tides, about 12 h 25 min apart. The Moon's orbit moves the next high tide about 50 minutes later each day [S1].", { prompt_tokens: 7210, completion_tokens: 94 }, "The user asks how often tides come. The source says twice a day."),
      CHUNKS(VISUAL, { prompt_tokens: 7432, completion_tokens: 410 }), CHUNKS("Neap tides are the weakest, about half the spring range [S1]. Quote: “neap tides come when the Sun and Moon pull at right angles”.", { prompt_tokens: 7960, completion_tokens: 71 })]);
    await page.locator("#btnGo").click();
    await idle(page);
    await settle(page);
    await page.evaluate(() => { $("out").scrollTop = 0; });
    await shot(page, "10-summary");
    await page.evaluate(() => { $("out").scrollTop = $("out").scrollHeight; });
    await shot(page, "11-summary-footer");
    await page.locator(".diagram-actions button", { hasText: "View larger" }).first().click();
    await page.locator("#diagramDialog[open]").waitFor();
    await shot(page, "11b-diagram-larger");
    await page.keyboard.press("Escape");
    for (const ask of ["How often do tides come?", "/visual photosynthesis", "What are neap tides?"]) {
      await page.fill("#chatInput", ask);
      await page.keyboard.press("Enter");
      await idle(page);
      await settle(page);
    }
    await page.evaluate(() => { $("out").scrollTop = $("out").scrollHeight; });
    await shot(page, "12-conversation-end");
    await page.evaluate(() => { document.querySelectorAll(".turn")[1]?.scrollIntoView({ block: "start" }); });
    await shot(page, "13-conversation-prompted-question");
    await page.fill("#chatInput", "/");
    await page.locator("#commandList [role=option]").first().waitFor();
    await shot(page, "14-composer-slash-in-conversation");
  });

  test(`${label}: Sources, redline, Notes and Studio`, async t => {
    const shot = scene(theme, width), page = await open(t, width, height, theme, view);
    await page.evaluate(async () => { await addTabSources(testTabs.slice(0, 3)); await runWorkspace(); });
    await idle(page);
    await page.locator("#tabSources").click();
    await shot(page, "15-sources");
    await page.locator("#btnTabs").click();
    await page.locator("#tabPicker").waitFor();
    await shot(page, "15b-open-tabs");
    // the page in front reports a dozen links (extract.js injLinks); the other scripts keep the harness's own answer
    await page.evaluate(() => {
      const run = chrome.scripting.executeScript;
      chrome.scripting.executeScript = async details => (details.func?.name === "injLinks" ? [{ result: Array.from({ length: 12 }, (_, i) => ({ url: "https://example.org/tides-" + i, text: "A linked article about tides, number " + (i + 1) })) }] : run(details));
    });
    await page.locator("#btnPageLinks").click();
    await page.locator("#linkPicker").waitFor();
    await shot(page, "15c-links-on-page");
    await page.locator("#btnCancelLinks").click();
    await page.evaluate(() => $("sourceList").scrollIntoView());
    await page.locator("#btnAddUrls").click();
    await shot(page, "16-sources-add-url");
    await page.locator("#btnCancelUrls").click();
    await page.evaluate(([older, newer]) => {
      workspace.sources[0].text = older; workspace.sources[1].text = newer; workspace.sources[0].title = "Statement, September"; workspace.sources[1].title = "Statement, November";
      renderWorkspace(); selectReader("sources");
    }, [fixture("redline/statement-older.txt"), fixture("redline/statement-newer.txt")]);
    await page.locator("#btnRedline").click();
    await page.locator('#redlineForm button[type="submit"]').click();
    await page.locator("#redlineView").waitFor();
    await shot(page, "17-redline");
    await page.locator("#btnRedlineClose").click();
    await page.evaluate(async () => {
      await notePin({ kind: "answer", title: "How often do tides come?", md: "**Q: How often do tides come?**\n\nTwice a day [S1]." });
      await notePin({ kind: "note", title: "Check the Sun's share", md: "Check the **Sun's** share of the range:\n\n- spring: 4.2 m\n- neap: 2.1 m" });
    });
    await page.locator("#tabNotes").click();
    await page.locator(".note").first().waitFor();
    await shot(page, "18-notes");
    await page.locator("#tabStudio").click();
    await shot(page, "19-studio");
    await page.locator("#btnOverview").click();
    await page.locator("#overviewDialog[open]").waitFor();
    await shot(page, "19b-audio-overview");
    await page.keyboard.press("Escape");
    await page.evaluate(cards => testAnswers.push(cards), CARDS);
    await page.locator("#btnStudioMake").click();
    await idle(page);
    await page.locator(".studio-result").first().waitFor();
    await shot(page, "20-studio-result");
  });

  test(`${label}: a PDF's pages to send as images, and a capture's focus area`, async t => {
    const shot = scene(theme, width), page = await open(t, width, height, theme, view);
    await page.locator("#workspaceFiles").setInputFiles({ name: "figures.pdf", mimeType: "application/pdf", buffer: harness.visualPdf(["BT /F1 18 Tf 40 740 Td (Report heading) Tj ET", "0.1 0.6 0.9 rg 40 40 400 600 re f"]) });
    await page.locator(".pdf-pages").first().click();
    await page.locator('#pdfThumbnails input[value="2"]').waitFor();
    await shot(page, "23-pdf-pages");
    await page.locator("#btnCancelPdf").click();
    await page.evaluate(() => { newWorkspace(false); return summarize("visual", 1); });
    await idle(page);
    await page.locator("#tabSources").click();
    await page.locator("#btnFocusArea").click();
    await page.locator("#focusDialog").waitFor({ state: "visible" });
    await shot(page, "24-focus-area");
    await page.locator("#btnCancelCrop").click();
  });

  test(`${label}: a research step log`, async t => {
    const shot = scene(theme, width), page = await open(t, width, height, theme, view);
    await page.evaluate(() => {
      const model = window.fetch;
      window.fetch = async (url, init = {}) => {
        url = String(url);
        const address = new URL(url, location.href);
        if (url.endsWith("/v1/chat/completions") || ["model.test", "127.0.0.1:9"].includes(address.host)) return model(url, init);
        if (address.pathname === "/search") return Response.json({ results: ["https://a.test/moon", "https://b.test/sun"].map(u => ({ url: u, title: "Result at " + u, content: "About " + u })) });
        return new Response(address.host === "a.test" ? "<!doctype html><title>The Moon and the sea</title><article><h1>The Moon and the sea</h1>" + "<p>The Moon pulls on the sea and raises two bulges. </p>".repeat(8) + "</article>" : "<!doctype html><title>The Sun and the sea</title><article><h1>The Sun and the sea</h1>" + "<p>The Sun adds a smaller pull to the tides. </p>".repeat(8) + "</article>", { headers: { "content-type": "text/html; charset=utf-8" } });
      };
    });
    await page.evaluate(() => saveCfg({ search: { backend: "searxng", searxng: "https://searx.test" } }));
    await page.evaluate(a => testAnswers.push(...a), [JSON.stringify({ queries: ["tides moon", "tides sun"] }), CHUNKS("The Moon sets the rhythm [S1] and the Sun adds a smaller pull [S2].")]);
    await page.click('#askMode [data-mode="research"]');
    await page.fill("#chatInput", "How do tides work?");
    await page.click("#btnSend");
    await page.locator(".research-ask form").waitFor();
    await shot(page, "21-research-approval");
    await page.locator('.research-ask button[type="submit"]').click();
    await page.waitForFunction(() => !aborter && document.querySelector(".research-log"));
    await page.evaluate(() => { document.querySelector(".research-log").open = true; document.querySelector(".research-log").scrollIntoView({ block: "start" }); });
    await shot(page, "22-research-log");
  });
}

after(async () => { if (OUT) { await mkdir(OUT, { recursive: true }); await writeFile(join(OUT, "axe.json"), JSON.stringify(found, null, 1)); } });

// Picking a lower Settings section used to move the whole panel up, header and section links out of view and a blank band
// below, worse the lower the section. Only the views' own regions scroll; the panel as a page never does.
for (const [width, height] of [[380, 800], [1240, 1420]]) test(`at ${width}px the panel never scrolls as a page: in any view, or when any settings section is picked`, async t => {
  const page = await harness.openPanel(t, { width, height });
  const still = () => page.evaluate(() => [document.documentElement.scrollHeight, document.scrollingElement.scrollTop, Math.round(document.querySelector(".app-header").getBoundingClientRect().top)]);
  for (const view of ["main", "history", "library", "settings"]) {
    await page.evaluate(view => showView(view), view);
    assert.deepEqual(await still(), [height, 0, 0], view);
  }
  const links = page.locator(".settings-nav a"), count = await links.count();
  assert.ok(count >= 10, `the section links: ${count}`);
  for (let i = 0; i < count; i++) {
    await links.nth(i).click();
    assert.deepEqual(await still(), [height, 0, 0], await links.nth(i).textContent());
  }
});
