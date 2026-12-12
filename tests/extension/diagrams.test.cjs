const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// A model's answer cannot make the panel fetch anything through a drawing, in the installed extension under its content security
// policy. Mermaid honours an init directive without its closing }%%, front matter closed by a no-break space, and front matter right
// behind a closed directive; each could switch on HTML labels, and a label's <video> or <audio> would then be fetched with the
// cookies of its host while Mermaid draws. One local server is the model and every host a label names, and records each request.
test("an answer's drawing whose labels hold video and audio addresses draws them as text and asks the server for nothing", async t => {
  const seen = [];
  let answer = "";
  const server = createServer(async (req, res) => {
    seen.push(req.url);
    if (req.url === "/v1/chat/completions") {
      for await (const part of req) void part;
      res.setHeader("Content-Type", "text/event-stream");
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: answer } }] }) + "\n\n");
      return res.end("data: [DONE]\n\n");
    }
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    res.writeHead(404).end();
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const node = door => `flowchart TD\n    A["<video src="${origin}/${door}.webm"></video><audio src="${origin}/${door}.wav"></audio>"] --> B[End]`;
  const doors = [node("unclosed") + '\n%%{init: {"htmlLabels": true}', "---\nconfig:\n  htmlLabels: true\n---\u00a0\n" + node("no-break-space"), '%%{init: {"a": 1}}%%---\nconfig:\n  htmlLabels: true\n---\n' + node("behind-directive")];
  answer = "The plan, drawn. [S1]\n\n" + doors.map(source => "```mermaid\n" + source + "\n```").join("\n\n");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(([endpoint]) => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), [origin]);
  const panel = await context.newPage(), problems = [];
  panel.on("pageerror", e => problems.push("pageerror: " + e.message));
  await panel.addInitScript(() => document.addEventListener("securitypolicyviolation", e => (window.violations ||= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await panel.evaluate(() => { workspace.sources = [{ id: "a", ref: "S1", title: "Quarterly plan", url: "https://example.test/plan", status: "loaded", kind: "article", text: "The plan moves the launch to March." }]; renderWorkspace(); selectReader("summary"); });
  seen.length = 0;
  await panel.evaluate(() => { document.getElementById("chatInput").value = "Draw the plan."; return sendFollowUp(); });
  await panel.waitForFunction(() => document.querySelectorAll(".chat-a .diagram").length === 3 && !document.querySelector(".chat-a .diagram[data-state='rendering'], .chat-a [aria-busy='true']"), null, { timeout: 60000 });
  await panel.waitForTimeout(500);
  const drawn = await panel.evaluate(() => [...document.querySelectorAll(".chat-a .diagram")].map(d => ({ state: d.dataset.state, labelAsText: !!d.querySelector(".diagram-view svg")?.textContent.includes("<video src=") })));
  // the panel's own requests to a model server: the answer, and the load figures a local engine may serve while it waits (llm.js)
  assert.deepEqual({ drawn, requested: seen.filter(url => !url.startsWith("/v1/") && url !== "/metrics"), violations: await panel.evaluate(() => window.violations || []) },
    { drawn: Array(3).fill({ state: "ready", labelAsText: true }), requested: [], violations: [] });
  assert.deepEqual(problems, []);
});
