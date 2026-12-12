// Live check of visual cards in the installed extension against the Z.AI Coding Plan. Not part of npm test:
//   ZAI_API_KEY=<a Z.AI Coding Plan key> ZAI_MODEL=glm-5.4 node --test tests/live/visuals.cjs
// TEST_SHOTS=<directory> saves screenshots of each card at 1280 px (dark) and 380 px (light). Four short pages are served by this file
// (a benchmark, an architecture, a project status and two plans), each with a plain question a card should answer; no instruction
// beyond the chat's own system prompt asks for one. Each prints one JSON line: the cards the model wrote, whether each read as a card,
// the block types and icons it chose, Mermaid fences beside them and the time taken. A last line gives the prompt tokens the card format
// costs, as the server counts them: the same request with the system prompt with and without VISUAL_GUIDANCE. The key is read here and
// handed to the extension's storage in a temporary browser profile that goes with the browser; it is never printed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const key = process.env.ZAI_API_KEY;
const MODEL = process.env.ZAI_MODEL || "glm-5.4";
const SHOTS = process.env.TEST_SHOTS;
const PAGES = {
  "/benchmark": ["Three databases under the same load", "How do the three databases compare on throughput, latency and memory?", [
    "We ran the same order-processing workload against three databases on identical 16-core machines with 64 GB of memory, each with its default settings and a 20 GB dataset.",
    "Throughput: Northwind DB completed 41,200 transactions per second, Larch 35,900 and Quarry 18,400. Quarry spent most of its time waiting on its single writer lock.",
    "Latency at the 99th percentile was 12 ms for Larch, 19 ms for Northwind DB and 64 ms for Quarry. Median latency was 3 ms, 4 ms and 9 ms in the same order.",
    "Memory use at steady state was 9.1 GB for Northwind DB, 6.4 GB for Larch and 2.2 GB for Quarry. Quarry's small footprint is its main selling point for edge devices.",
  ]],
  "/architecture": ["How the event pipeline works", "How does data flow through this pipeline, from the clients to storage?", [
    "Events come from three kinds of client: the web app, the mobile apps and about 4,000 sensors in the field. All of them send to one entry point.",
    "That entry point is the gateway. It checks each client's token, applies a rate limit of 500 events per second per client, and drops malformed events before they enter the system.",
    "Accepted events go to a queue with 12 partitions, which absorbs bursts. Two groups of consumers read from it.",
    "The first group writes every event to the warehouse for reporting, the second keeps a cache of the latest reading per sensor for the live dashboard, and both copy raw events to cold storage for a year.",
  ]],
  "/status": ["Project Atlas: status at week 14", "Where does each part of Project Atlas stand?", [
    "Accounts and sign-in are finished and in production since week 11; 412 of 412 tests pass.",
    "Billing is in progress at about 70 percent: invoices work, refunds do not yet. 9 of its 130 tests fail, all of them in refunds.",
    "Search is blocked: the hosted index the team chose was withdrawn by its vendor in week 12, and a replacement has not been picked.",
    "The mobile app has not started; it waits for billing. The launch date of June 3 holds only if search is unblocked by week 16.",
  ]],
  "/plans": ["Choosing a hosting plan for a small team", "Which plan should a small team of five pick, and why?", [
    "The Shared plan costs 20 dollars a month. It runs on shared machines with no uptime guarantee, includes daily backups, and is managed by the host, so nobody on the team needs to look after servers.",
    "The Dedicated plan costs 140 dollars a month. It gives a whole machine, a 99.95 percent uptime guarantee and hourly backups, but the team has to apply security updates itself.",
    "For teams under ten people with no strict uptime promise to their own customers, reviewers recommend starting on Shared and moving once traffic or contracts demand it.",
  ]],
};

// a card's fences in an answer, how each reads, and the icons named that the set does not have
const readCards = () => {
  const answer = conversationTurns.at(-1)?.answer || "", fences = [...answer.matchAll(/```visual[^\n]*\n([\s\S]*?)\n```/g)].map(m => m[1]);
  return { answerChars: answer.length, mermaid: (answer.match(/```mermaid/g) || []).length, fences: fences.map(text => {
    const { card, error } = visualRead(text), named = [...text.matchAll(/"icon"\s*:\s*"([^"]*)"/g)].map(m => m[1]);
    return card ? { title: card.title, types: card.blocks.map(b => b.type), icons: named, unknownIcons: named.filter(name => !visualIcon(name)), chars: text.length } : { error, start: text.slice(0, 160) };
  }), cards: document.querySelectorAll(".chat-a .visual").length, notes: [...document.querySelectorAll(".chat-a .diagram-error")].map(e => e.textContent),
  citationsInCards: document.querySelectorAll(".chat-a .visual button.citation").length, // consumed by: the JSON line each test prints
  error: document.getElementById("err").hidden ? "" : document.getElementById("err").textContent, via: workspace.lastUsage?.via?.model };
};

async function live(t) {
  const server = createServer((req, res) => {
    const page = PAGES[req.url];
    if (!page) { res.writeHead(404).end(); return; }
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><title>${page[0]}</title><article><h1>${page[0]}</h1>${page[2].map(p => `<p>${p}</p>`).join("")}</article>`);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 1280, height: 800 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(() => chrome.storage.local.set({ rememberHistory: false }));
  for (const path of Object.keys(PAGES)) await (await context.newPage()).goto(origin + path);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html?expanded=1`);
  // once init() is done: a connection saved while it still loads the settings is lost when the loaded ones replace cfg, and renderProfile
  // (profiles.js) then reads the name of a connection it does not find (4 of 20 setups of this file, before it waited for panelReady)
  await panel.evaluate(() => panelReady);
  await panel.evaluate(async ({ key, model }) => {
    applyAppearance({ theme: "dark" });
    const conn = newConnection("zai", HOSTED.zai.base, { name: "Z.AI Coding Plan" });
    await saveCfg({ connections: [...cfg.connections.filter(c => c.id !== conn.id), conn] });
    await saveSecret(conn.id, key);
    await refreshModels(conn);
    await selectModel(conn.id, model);
  }, { key, model: MODEL });
  return panel;
}

for (const [path, [title, question]] of Object.entries(PAGES)) test(`${MODEL}: ${title}`, async t => {
  const panel = await live(t), started = Date.now();
  await panel.evaluate(async path => { newWorkspace(); await addTabSources((await chrome.tabs.query({})).filter(tab => tab.url.endsWith(path))); }, path);
  await panel.fill("#chatInput", question);
  await panel.locator("#chatInput").press("Enter");
  await panel.locator(".chat-a").waitFor();
  await panel.waitForFunction(() => !aborter && conversationTurns.length, null, { timeout: 300000 });
  const result = await panel.evaluate(readCards);
  console.log(JSON.stringify({ model: MODEL, page: path, question, seconds: Math.round((Date.now() - started) / 1000), ...result }));
  if (SHOTS) {
    const name = `${SHOTS}/live-${MODEL}-${path.slice(1)}`;
    for (const [i, card] of (await panel.locator(".chat-a .visual").all()).entries()) { await card.scrollIntoViewIfNeeded(); await panel.screenshot({ path: `${name}-${i + 1}-1280-dark.png` }); }
    await panel.setViewportSize({ width: 380, height: 900 });
    await panel.evaluate(() => { applyAppearance({ theme: "light" }); selectReader("summary"); });
    for (const [i, card] of (await panel.locator(".chat-a .visual").all()).entries()) { await card.evaluate(el => el.scrollIntoView({ block: "start" })); await panel.screenshot({ path: `${name}-${i + 1}-380-light.png` }); }
  }
  assert.equal(result.error, "");
});

// GLM's own count of the format's tokens: the system prompt the chat sends, with and without the guidance, in a request of one word
test(`${MODEL}: prompt tokens of the card format`, async t => {
  const panel = await live(t);
  const usage = await panel.evaluate(async ({ key, model }) => {
    const system = sourceMessages([], [])[0].content, count = async content => (await (await fetch(HOSTED.zai.base + "/chat/completions", { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({ model, max_tokens: 8, thinking: { type: "disabled" }, messages: [{ role: "system", content }, { role: "user", content: "Say OK." }] }) })).json()).usage?.prompt_tokens;
    return { with: await count(system), without: await count(system.replace(VISUAL_GUIDANCE, "")), chars: VISUAL_GUIDANCE.length };
  }, { key, model: MODEL });
  console.log(JSON.stringify({ model: MODEL, promptTokens: usage, guidanceTokens: usage.with - usage.without }));
  assert.ok(usage.with > usage.without);
});
