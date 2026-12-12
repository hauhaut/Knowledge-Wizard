// Live checks of prompts and Studio in the installed extension against the Z.AI Coding Plan. Not part of npm test:
//   ZAI_API_KEY=<a Z.AI Coding Plan key> node --test tests/live/commands.cjs
// ZAI_MODEL picks the model (glm-5.3-flash by default); TEST_SHOTS=<directory> saves screenshots. The key is read here and handed to the
// extension's storage in a temporary browser profile that goes with the browser; it is never printed. The two pages are served by this
// file, short articles of well-known facts, so no private text is sent. Each check prints one JSON line.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const key = process.env.ZAI_API_KEY;
const MODEL = process.env.ZAI_MODEL || "glm-5.3-flash";
const SHOTS = process.env.TEST_SHOTS;
const PAGES = {
  "/tides": ["Tides and their range", [
    "Tides are the rise and fall of sea level caused by the gravity of the Moon and the Sun and by the rotation of the Earth. Most coasts have two high tides and two low tides each lunar day, which lasts 24 hours and 50 minutes, so high tides come about 12 hours and 25 minutes apart.",
    "The range, the height between high and low water, differs a great deal from place to place. The Bay of Fundy in Canada has the largest in the world, up to 16 metres. Mont-Saint-Michel in France reaches about 14 metres at the biggest tides. Bristol Channel tides in the United Kingdom reach about 12 metres. In the Mediterranean Sea the range is under 1 metre, and in the Baltic Sea it is only a few centimetres.",
    "Spring tides, the largest, happen about every 14.8 days when the Sun, Earth and Moon line up at new and full Moon. Neap tides, the smallest, come a week later at the quarter Moons, when the Sun and Moon pull at right angles. A spring tide is not a tide of the spring season; the name comes from the idea of the water springing up.",
    "Local shape matters as much as the sky. A funnel-shaped bay squeezes the incoming water and raises it, and a basin that rings like a bell at the tide's own rhythm, as the Bay of Fundy does, raises it further.",
  ]],
  "/moon": ["The Moon and its phases", [
    "The Moon orbits the Earth once in about 27.3 days, but its phases repeat every 29.5 days, the synodic month, because the Earth moves around the Sun meanwhile and the Moon must travel a little further to line up again.",
    "The orbit is not a circle. At perigee the Moon is 363,300 km from the Earth, and at apogee 405,500 km away. A full Moon at perigee, called a supermoon, looks about 14 percent wider and 30 percent brighter than one at apogee.",
    "The phases in order are the new Moon, the waxing crescent, the first quarter, the waxing gibbous, the full Moon, the waning gibbous, the last quarter and the waning crescent. The Moon always shows the same face to the Earth because its rotation takes as long as its orbit.",
    "The Moon's gravity is what raises ocean tides on Earth. Its pull is about 2.2 times stronger than the Sun's tidal pull, even though the Sun is far more massive, because the Moon is so much closer.",
  ]],
};

async function live(t, { width = 380, height = 780, theme = "light" } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const page = PAGES[req.url];
    if (!page) { res.writeHead(404).end(); return; }
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><title>${page[0]}</title><article><h1>${page[0]}</h1>${page[1].map(p => `<p>${p}</p>`).join("")}</article>`);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width, height }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(() => chrome.storage.local.set({ rememberHistory: false }));
  for (const path of Object.keys(PAGES)) await (await context.newPage()).goto(origin + path);
  const panel = await context.newPage();
  // what went to the model: whether the request carried a response_format, and how the server answered (never the headers)
  panel.on("request", req => { if (req.url().endsWith("/chat/completions")) { const body = JSON.parse(req.postData() || "{}"); requests.push({ responseFormat: !!body.response_format, thinking: body.thinking?.type, model: body.model, maxTokens: body.max_tokens, status: null }); } });
  panel.on("response", res => { if (res.url().endsWith("/chat/completions")) requests.findLast(r => r.status === null).status = res.status(); });
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await panel.evaluate(async ({ key, model, theme }) => {
    applyAppearance({ theme });
    const conn = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" });
    await saveCfg({ connections: [conn] });
    await saveSecret(conn.id, key);
    await refreshModels(conn);
    await selectModel(conn.id, model);
  }, { key, model: MODEL, theme });
  const pages = context.pages().filter(p => p !== panel);
  await pages[0].bringToFront();
  return { panel, requests, shot: async name => SHOTS && panel.screenshot({ path: `${SHOTS}/live-${name}.png` }), settle: () => panel.waitForFunction(() => !document.getElementById("btnStop").offsetParent && !document.getElementById("btnSend").disabled, null, { timeout: 240000 }) };
}
const both = panel => panel.evaluate(async () => { newWorkspace(); await addTabSources((await chrome.tabs.query({})).filter(t => /\/(tides|moon)$/.test(t.url))); });

for (const [width, height, theme] of [[380, 780, "light"], [1280, 800, "dark"]]) test(`1. Explain visually over both pages draws a diagram and a table (${MODEL}, ${width}px, ${theme})`, async t => {
  const { panel, requests, shot, settle } = await live(t, { width, height, theme });
  await both(panel);
  await panel.locator("#tabSummary").click();
  await panel.locator("#promptChips button", { hasText: "Explain visually" }).click();
  const asked = await panel.locator("#chatInput").inputValue();
  await panel.locator("#chatInput").press("Enter");
  await panel.locator(".chat-a").waitFor();
  await settle();
  const result = await panel.evaluate(() => ({ error: document.getElementById("err").hidden ? "" : document.getElementById("err").textContent, diagrams: document.querySelectorAll(".chat-a .diagram[data-state=ready] svg").length, diagramErrors: [...document.querySelectorAll(".chat-a .diagram-error")].map(e => e.textContent), tables: document.querySelectorAll(".chat-a table").length, citations: document.querySelectorAll(".chat-a .citation").length, meta: document.querySelector(".chat-a .answer-meta")?.textContent }));
  console.log(JSON.stringify({ check: 1, model: MODEL, width, theme, asked: asked.slice(0, 80), requests, ...result }));
  if (SHOTS) for (const part of ["diagram", "table"]) { await panel.locator(`.chat-a .${part === "diagram" ? "diagram" : "table-block"}`).first().scrollIntoViewIfNeeded(); await shot(`visual-${part}-${width}-${theme}`); }
  assert.equal(result.error, "");
  assert.ok(result.diagrams >= 1, "a Mermaid diagram was drawn: " + JSON.stringify(result.diagramErrors));
  assert.ok(result.tables >= 1, "a table was rendered");
});

test(`2. Studio flashcards from one page, exported as an Anki file (${MODEL})`, async t => {
  const { panel, requests, shot, settle } = await live(t);
  await panel.evaluate(async () => { newWorkspace(); await addTabSources((await chrome.tabs.query({})).filter(t => /\/tides$/.test(t.url))); });
  await panel.locator("#tabStudio").click();
  await panel.locator("#studioCount").fill("6");
  await panel.locator("#btnStudioMake").click();
  await panel.locator(".studio-result").waitFor({ timeout: 240000 });
  await settle();
  const [download] = await Promise.all([panel.waitForEvent("download"), panel.getByRole("button", { name: "Anki (TSV)" }).click()]);
  const file = readFileSync(await download.path(), "utf8");
  await shot("flashcards");
  console.log(JSON.stringify({ check: 2, model: MODEL, requests, title: await panel.locator(".studio-result h2").textContent(), mode: await panel.locator(".studio-result .hint").first().textContent(), error: await panel.locator("#err").textContent(), ankiFile: file.split("\n").slice(0, 5) }));
  assert.match(file, /^#separator:tab\n#html:true\n"[^\t]+"\t"[^\t]+"\n/);
  assert.ok(file.trim().split("\n").length >= 4, "a header and cards");
});

test(`3. Extract to table with three columns: did Z.AI take response_format, or did the fallback run? (${MODEL})`, async t => {
  const { panel, requests, shot, settle } = await live(t);
  await panel.evaluate(async () => { newWorkspace(); await addTabSources((await chrome.tabs.query({})).filter(t => /\/tides$/.test(t.url))); });
  await panel.locator("#tabStudio").click();
  await panel.locator("#studioKinds button", { hasText: "Table" }).click();
  await panel.locator("#studioColumns").fill("Place\nTidal range: in metres, number only\nCountry");
  await panel.locator("#studioFocus").fill("place whose tidal range is given");
  await panel.locator("#btnStudioMake").click();
  await panel.locator(".studio-result, #err:not([hidden])").first().waitFor({ timeout: 240000 });
  await settle();
  const rows = await panel.locator(".studio-result tbody tr").evaluateAll(rows => rows.map(r => [...r.cells].map(c => c.textContent)));
  await shot("table");
  console.log(JSON.stringify({ check: 3, model: MODEL, requests, mode: await panel.locator(".studio-result .hint").first().textContent().catch(() => ""), error: await panel.locator("#err").isVisible() ? await panel.locator("#err").textContent() : "", header: await panel.locator(".studio-result th").allTextContents(), rows }));
  assert.ok(rows.length >= 3, "rows came back");
  assert.equal(rows[0].length, 3);
});

test(`4. A slash prompt and an @ mention in one question (${MODEL})`, async t => {
  const { panel, requests, shot, settle } = await live(t);
  await panel.evaluate(async () => { newWorkspace(); await addTabSources((await chrome.tabs.query({})).filter(t => /\/tides$/.test(t.url))); });
  await panel.locator("#tabSummary").click();
  const box = panel.locator("#chatInput");
  await box.click();
  await panel.keyboard.type("/simple");
  await panel.locator("#commandList [role=option]").first().waitFor();
  await panel.keyboard.press("Enter");
  await panel.keyboard.type("How does the Moon matter here? @Moon");
  await panel.locator("#commandList [role=option]").first().waitFor();
  const offered = await panel.locator("#commandList .command-label").allTextContents();
  await panel.keyboard.press("Enter");
  const asked = await box.inputValue();
  await box.press("Enter");
  await panel.locator(".chat-a").waitFor();
  await settle();
  const answer = await panel.evaluate(() => ({ text: document.querySelector(".chat-a")?.innerText.slice(0, 500), citations: [...document.querySelectorAll(".chat-a .citation")].map(c => c.textContent), sources: workspace.sources.map(s => [s.ref, s.title, s.status]), error: document.getElementById("err").hidden ? "" : document.getElementById("err").textContent }));
  await shot("slash-mention");
  console.log(JSON.stringify({ check: 4, model: MODEL, requests, offered, asked: asked.slice(-60), ...answer }));
  assert.equal(answer.error, "");
  assert.deepEqual(answer.sources.map(s => s[1]), ["Tides and their range", "The Moon and its phases"]);
  assert.ok(answer.citations.length >= 1);
});
