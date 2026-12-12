// Live check of the reasoning block on real reasoning at the Default level, in the installed extension against the Z.AI Coding Plan (a model
// that always thinks; ZAI_MODEL picks it, glm-5.3-flash by default). Not part of npm test:
//   ZAI_API_KEY=<a Z.AI Coding Plan key> node --test tests/live/chat-thinking.cjs
// TEST_SHOTS=<directory> saves a screenshot while the model thinks and one when the answer is done. The key is read here and handed to the
// extension's storage in a temporary browser profile that goes with the browser; it is never printed. The text sent is a public fixture.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const key = process.env.ZAI_API_KEY;
const MODEL = process.env.ZAI_MODEL || "glm-5.3-flash";
const TEXT = "Tides are the rise and fall of sea levels caused by the combined effects of the gravitational forces exerted by the Moon and the Sun and the rotation of the Earth.\nMost coastal places have two high tides and two low tides each day, about 12 hours and 25 minutes apart.";

for (const [width, scheme] of [[380, "light"], [1280, "dark"]]) test(`the reasoning block on real reasoning (${MODEL}) at ${width}px in the ${scheme} theme`, async t => {
  const extension = resolve(__dirname, "../..");
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width, height: width === 380 ? 780 : 800 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(() => chrome.storage.local.set({ rememberHistory: false }));
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await panel.evaluate(async ({ key, scheme, text, model }) => {
    applyAppearance({ theme: scheme });
    const conn = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" });
    await saveCfg({ connections: [conn], length: "short" });
    await saveSecret(conn.id, key);
    await refreshModels(conn);
    await selectModel(conn.id, model);
    workspace.sources = [{ id: "a", ref: "S1", title: "Tides", url: "https://example.test/tides", status: "loaded", kind: "article", text }];
    renderWorkspace(); selectReader("summary");
    document.getElementById("chatInput").value = "In one sentence, why are there two high tides a day?";
    window.done = sendFollowUp();
  }, { key, scheme, text: TEXT, model: MODEL });
  // the block starts folded (settings.js showReasoning): its text is there behind its line, and the line changes when the answer starts
  await panel.locator(".thinking-text").waitFor({ state: "attached", timeout: 120000 });
  await panel.waitForFunction(() => document.querySelector(".thinking-text").textContent.length > 60 || /^Thought for/.test(document.querySelector(".thinking summary").textContent), null, { timeout: 120000 });
  const during = await panel.evaluate(() => ({ open: document.querySelector(".thinking").open, label: document.querySelector(".thinking summary").textContent, chars: document.querySelector(".thinking-text").textContent.length, phase: document.getElementById("phase").textContent }));
  if (process.env.TEST_SHOTS) await panel.screenshot({ path: `${process.env.TEST_SHOTS}/live-thinking-${width}-${scheme}.png` });
  await panel.evaluate(() => window.done);
  const after = await panel.evaluate(() => ({ open: document.querySelector(".thinking").open, label: document.querySelector(".thinking summary").textContent, chars: document.querySelector(".thinking-text").textContent.length, answer: document.querySelector(".chat-a > p")?.textContent.slice(0, 160), meta: document.querySelector(".chat-a .answer-meta")?.textContent, error: document.getElementById("err").textContent, level: levelInfo(cfg.selection), headroom: reasoningHeadroom(cfg.selection) }));
  console.log(JSON.stringify({ width, during, after }));
  if (process.env.TEST_SHOTS) await panel.screenshot({ path: `${process.env.TEST_SHOTS}/live-answer-${width}-${scheme}.png` });
  assert.equal(after.error, "");
  assert.match(after.label, /^Thought for \d+ s$/);
  assert.equal(after.open, false, "folded once the answer started");
  assert.ok(after.chars > 0 && after.answer, "real reasoning and a real answer");
});
