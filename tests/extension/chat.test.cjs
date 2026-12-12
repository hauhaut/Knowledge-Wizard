const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The chat pipeline in the installed extension, against a real HTTP model server: the reasoning block, the answer footer and Continue,
// the quote marks and their preview (the popover), the stall watch on a real network stream, and the content security policy.
// `script` answers the model's requests in order; a step is { reasoning, content, fin, usage, hang } and `hang` keeps the connection open.
async function installed(t, script, stored = {}) {
  const requests = [], closed = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      const n = requests.length;
      res.on("close", () => closed.push(n)); // the client dropped the connection (or the response ended)
      const step = script.shift() || { content: "Answer." };
      res.setHeader("Content-Type", "text/event-stream");
      const send = delta => res.write("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
      if (step.reasoning) send({ reasoning_content: step.reasoning });
      send({ content: step.content });
      if (step.hang) return; // silence, with no finish reason and the connection left open
      res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: step.fin || "stop" }], ...(step.usage && { usage: step.usage }) }) + "\n\n");
      res.end("data: [DONE]\n\n");
    } else res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  // followUps "off" unless a test asks for them: the server is on 127.0.0.1, so each answer would bring a request for suggestions
  await worker.evaluate(([endpoint, stored]) => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off", ...stored }), [origin, stored]);
  const panel = await context.newPage(), problems = [];
  panel.on("pageerror", e => problems.push("pageerror: " + e.message));
  panel.on("console", m => { if (m.type() === "error") problems.push("console: " + m.text()); });
  await panel.addInitScript(() => document.addEventListener("securitypolicyviolation", e => (window.violations ||= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await panel.evaluate(() => { workspace.sources = [{ id: "a", ref: "S1", title: "Capacity report", url: "https://example.test/report", status: "loaded", kind: "article", text: "Home\nThe server supports 250000 tokens per request.\nEnd of report." }]; renderWorkspace(); selectReader("summary"); });
  return { panel, requests, closed, problems };
}
const ask = (panel, question) => panel.evaluate(q => { document.getElementById("chatInput").value = q; return sendFollowUp(); }, question);

test("reasoning, footer, Continue, quote marks and previews work in the installed extension under its content security policy", async t => {
  const { panel, requests, problems } = await installed(t, [
    { reasoning: "Check the report for the limit first.", content: "“The server supports 250000 tokens per request.” [S1] And the rest of the", fin: "length", usage: { prompt_tokens: 321, completion_tokens: 40 } },
    { content: "the answer is complete." },
  ]);
  await ask(panel, "What is the limit?");
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.equal(await panel.locator(".chat-a .thinking").evaluate(d => d.open), false, "folded once the answer began");
  assert.equal(await panel.locator(".chat-a .thinking-text").textContent(), "Check the report for the limit first.");
  assert.match(await panel.locator(".chat-a .answer-meta").first().textContent(), /fixture-model · 321 input · 40 output tokens$/);
  assert.equal(await panel.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 1 match");
  await panel.locator(".chat-a .citation").hover();
  await panel.locator("#quotePreview").waitFor();
  assert.equal(await panel.locator("#quotePreview mark").textContent(), "The server supports 250000 tokens per request.");
  await panel.keyboard.press("Escape");
  await panel.locator(".chat-a .answer-cut").getByRole("button", { name: "Continue" }).click();
  await panel.waitForFunction(() => !document.querySelector(".chat-a .answer-cut"));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages.slice(-2), [{ role: "assistant", content: "“The server supports 250000 tokens per request.” [S1] And the rest of " }, { role: "user", content: "Your previous answer was cut off at the length limit. Continue it exactly where it stopped. Do not repeat anything already written and do not add a preface." }]);
  assert.equal(await panel.evaluate(() => conversationTurns[0].answer), "“The server supports 250000 tokens per request.” [S1] And the rest of the answer is complete.");
  assert.deepEqual(await panel.evaluate(() => window.violations || []), [], "no content security policy violation");
  assert.deepEqual(problems, []);
});

test("a real stream that goes quiet is dropped, its server told to stop, and the answer so far continued", async t => {
  const { panel, requests, closed, problems } = await installed(t, [{ content: "The limit is 250000 to", hang: true }, { content: "tokens." }]);
  await panel.evaluate(() => saveProfile(cfg.selection, { stallSeconds: 1 }));
  await ask(panel, "What is the limit?");
  assert.equal(await panel.locator(".chat-a > p").textContent(), "The limit is 250000 to");
  assert.match(await panel.locator(".chat-a .answer-cut").textContent(), /^Stopped: the model stopped sending data/);
  for (let i = 0; i < 40 && !closed.length; i++) await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(closed, [1], "the connection to the quiet server was closed");
  await panel.locator(".chat-a .answer-cut").getByRole("button", { name: "Continue" }).click();
  await panel.waitForFunction(() => !document.querySelector(".chat-a .answer-cut"));
  assert.equal(await panel.evaluate(() => conversationTurns[0].answer), "The limit is 250000 tokens.");
  assert.equal(requests.length, 2);
  assert.deepEqual(problems, []);
});

test("a local-only workspace asks a server on this machine, and the switch is in the workspace menu", async t => {
  const { panel, requests } = await installed(t, [{ content: "Answered." }]);
  await panel.locator("#btnWorkspaceMenu").click();
  await panel.locator("#localOnly").check();
  await panel.keyboard.press("Escape");
  await ask(panel, "Anything?");
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.equal(requests.length, 1);
  assert.match(await panel.locator("#contextInfo").textContent(), /local only$/);
});

test("a model on this machine suggests follow-up questions by default, under the latest answer, and one click asks it", async t => {
  const { panel, requests, problems } = await installed(t, [
    { content: "The server supports 250000 tokens per request [S1]." },
    { content: JSON.stringify({ questions: ["Does the limit include the answer?", "What happens above the limit?", "Is the cache shared?"] }) },
  ], { followUps: "local" });
  await ask(panel, "What is the limit?");
  await panel.locator(".chat-a .follow-ups button").first().waitFor();
  assert.deepEqual(await panel.locator(".chat-a .follow-ups button").allTextContents(), ["Does the limit include the answer?", "What happens above the limit?", "Is the cache shared?"]);
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages.at(-1).content, /^Suggest three follow-up questions/);
  await panel.locator(".chat-a .follow-ups button").nth(1).click();
  await panel.waitForFunction(() => conversationTurns.length === 2);
  assert.equal(requests[2].messages.at(-1).content, "What happens above the limit?");
  assert.deepEqual(await panel.evaluate(() => window.violations || []), []);
  assert.deepEqual(problems, []);
});
