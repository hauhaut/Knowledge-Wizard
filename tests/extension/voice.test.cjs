const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");
const { fakeSpeech, marked } = require("../browser/voice-util.cjs");

// Read aloud and the audio overview in the installed extension, against a real HTTP model server and the real IndexedDB, under the
// extension's content security policy. Speech is the recording fake of tests/browser/voice-util.cjs, put in once the panel has loaded.
const SCRIPT = { title: "Tides", turns: [
  { host: "A", chapter: "The Moon", text: "The Moon pulls on the sea [S1]. That makes the tide." },
  { host: "B", chapter: "", text: "And the Sun? [S1]" },
  { host: "A", chapter: "The Sun", text: "A smaller pull [S1]." },
] };

async function installed(t, script) {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("Content-Type", "text/event-stream");
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: script.shift() } }] }) + "\n\n");
      res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
      res.end("data: [DONE]\n\n");
    } else res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: true, followUps: "off" }), origin);
  const panel = await context.newPage(), problems = [];
  panel.on("pageerror", e => problems.push("pageerror: " + e.message));
  panel.on("console", m => { if (m.type() === "error") problems.push("console: " + m.text()); });
  await panel.addInitScript(() => document.addEventListener("securitypolicyviolation", e => (window.violations ||= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  const open = async () => { await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`); await panel.evaluate(() => panelReady); await panel.evaluate(fakeSpeech); };
  await open();
  await panel.evaluate(() => { workspace.id = crypto.randomUUID(); workspace.multi = true; workspace.sources = [{ id: "a", ref: "S1", title: "Tides", url: "https://example.test/tides", status: "loaded", kind: "article", text: "The Moon pulls on the sea." }]; renderWorkspace(); selectReader("summary"); });
  return { panel, requests, problems, open };
}

test("an answer is read with the highlight on a sentence, and an audio overview is written, played and kept, all under the content security policy", async t => {
  const { panel, requests, problems } = await installed(t, ["The Moon pulls the sea [S1]. High tide comes twice a day.", JSON.stringify(SCRIPT)]);
  await panel.evaluate(() => { document.getElementById("chatInput").value = "Why?"; return sendFollowUp(); });
  await panel.locator(".chat-a .answer-voice").waitFor();
  await panel.locator(".chat-a .answer-voice").getByRole("button", { name: "Read aloud" }).click();
  assert.deepEqual(await marked(panel), ["The Moon pulls the sea [S1]."]);
  await panel.evaluate(() => speechFinish());
  await panel.waitForFunction(() => speechLog.length === 2);
  assert.deepEqual(await marked(panel), ["High tide comes twice a day."]);
  await panel.locator(".chat-a .answer-voice").getByRole("button", { name: "Stop" }).click();
  assert.deepEqual(await marked(panel), []);

  await panel.locator("#tabStudio").click();
  await panel.locator("#btnOverview").click();
  await panel.locator("#btnOverviewMake").click();
  await panel.locator("#overviewPlayer").waitFor();
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages[0].content, /^You write the script of an audio overview/);
  assert.equal(requests[1].response_format.json_schema.name, "result");
  assert.deepEqual(await panel.locator("#overviewChapters button").allTextContents(), ["The Moon", "The Sun"]);
  await panel.locator("#btnOverviewPlay").click();
  await panel.waitForFunction(() => speechLog.at(-1) === "The Moon pulls on the sea. That makes the tide.");
  await panel.locator("#overviewChapters button", { hasText: "The Sun" }).click();
  await panel.waitForFunction(() => speechLog.at(-1) === "A smaller pull.");
  assert.deepEqual(await panel.locator('#overviewChapters button[aria-current="true"]').allTextContents(), ["The Sun"]);
  await panel.locator("#btnOverviewSave").click();
  await panel.waitForFunction(() => workspace.overview);
  assert.deepEqual(problems, []);
  assert.deepEqual(await panel.evaluate(() => window.violations || []), [], "no blocked inline script or style");
});

test("a kept overview is still there after the panel is closed and opened again", async t => {
  const { panel, open } = await installed(t, [JSON.stringify(SCRIPT)]);
  await panel.locator("#tabStudio").click();
  await panel.locator("#btnOverview").click();
  await panel.locator("#btnOverviewMake").click();
  await panel.locator("#overviewPlayer").waitFor();
  await panel.locator("#btnOverviewSave").click();
  await panel.waitForFunction(() => document.getElementById("btnOverviewSave").getAttribute("aria-pressed") === "true");
  await open(); // a new panel restores the last workspace from IndexedDB
  await panel.waitForFunction(() => workspace.overview);
  await panel.locator("#tabStudio").click();
  await panel.locator("#btnOverview").click();
  assert.equal(await panel.locator("#overviewPlayer").isVisible(), true);
  assert.equal(await panel.locator("#overviewTranscript li").count(), 3);
  assert.match(await panel.locator("#overviewMeta").textContent(), /^Written by fixture-model · 3 turns · kept with this workspace$/);
});
