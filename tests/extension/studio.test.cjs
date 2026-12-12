const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// Studio in the installed extension, against a real HTTP model server: a server that answers 400 to response_format (as one without
// schema support does) gets asked again in words, a mind map is drawn by Mermaid under the extension's content security policy, and a
// deck downloads as an Anki file. `answers` are the model's replies in order, as the text it streams.
async function installed(t, answers) {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      if (body.response_format && answers.refuseSchema) { res.writeHead(400, { "Content-Type": "application/json" }); res.end('{"error":{"message":"response_format type json_schema is not supported by this server"}}'); return; }
      res.setHeader("Content-Type", "text/event-stream");
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: answers.replies.shift() } }] }) + "\n\n");
      res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
      res.end("data: [DONE]\n\n");
    } else if (req.url.startsWith("/v1/models")) res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    else { res.setHeader("Content-Type", "text/html"); res.end(`<!doctype html><title>Tides</title><article><h1>Tides</h1>${"<p>Tides rise and fall twice a day because of the Moon's pull on the oceans.</p>".repeat(10)}</article>`); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), origin);
  const tides = await context.newPage();
  await tides.goto(origin + "/tides");
  const panel = await context.newPage(), problems = [];
  panel.on("pageerror", e => problems.push("pageerror: " + e.message));
  panel.on("console", m => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push("console: " + m.text()); }); // the 400 is the point of one test
  await panel.addInitScript(() => document.addEventListener("securitypolicyviolation", e => (window.violations ||= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await tides.bringToFront();
  await panel.evaluate(() => { selectReader("studio"); });
  return { panel, requests, problems };
}
const make = async (panel, kind, fill = () => {}) => {
  await panel.locator("#studioKinds button", { hasText: kind }).click();
  await fill();
  await panel.evaluate(() => document.getElementById("btnStudioMake").click());
  await panel.waitForFunction(() => document.querySelector(".studio-result") && !document.getElementById("btnStop").offsetParent, null, { timeout: 30000 });
};

test("a server that answers 400 to response_format is asked again in words and the table comes back", async t => {
  const { panel, requests, problems } = await installed(t, { refuseSchema: true, replies: ['```json\n{"rows":[{"name":"Spring tide","when":"new and full moon"},{"name":"Neap tide","when":"quarter moons"},]}\n```'] });
  await make(panel, "Table", () => panel.locator("#studioColumns").fill("Name\nWhen: which moon phase"));
  assert.equal(requests.length, 2);
  assert.ok(requests[0].response_format && !requests[1].response_format, "the second request has no response_format");
  assert.ok(requests[1].messages.at(-1).content.includes("Reply with only JSON that matches this schema"));
  assert.equal(await panel.locator(".studio-result h2").textContent(), "Table · 2 rows");
  assert.equal(await panel.locator(".studio-result .hint").first().textContent(), "Made by fixture-model. This server does not take a JSON schema, so the model was asked for JSON in words.");
  assert.deepEqual(await panel.locator(".studio-result tbody tr").evaluateAll(rows => rows.map(r => [...r.cells].map(c => c.textContent))), [["Spring tide", "new and full moon"], ["Neap tide", "quarter moons"]]);
  assert.deepEqual(problems, []);
});

test("a mind map is drawn by Mermaid under the extension's content security policy, and a deck downloads as an Anki file", async t => {
  const { panel, problems } = await installed(t, { replies: [
    JSON.stringify({ title: "Tides", branches: [{ label: "Causes", children: [{ label: "Moon (gravity)", children: ["Pull"] }] }, { label: "Effects [local]", children: [] }] }),
    JSON.stringify({ cards: [{ front: "What pulls the sea?", back: "The Moon", source: "S1" }, { front: "Two <b> tides", back: "A day", source: "" }] }),
  ] });
  await make(panel, "Mind map");
  assert.equal(await panel.locator(".studio-result [role=treeitem]").count(), 4, "an outline first: Causes, Moon (gravity), Pull, Effects [local]");
  await panel.getByRole("button", { name: "Show as diagram" }).click();
  await panel.locator(".studio-result .diagram[data-state=ready] svg").waitFor({ timeout: 30000 });
  const labels = await panel.locator(".studio-result .diagram svg").evaluate(svg => [...svg.querySelectorAll("text, tspan, p, span")].map(n => n.textContent.trim()).filter(Boolean));
  for (const label of ["Tides", "Causes", "Moon gravity", "Pull", "Effects local"]) assert.ok(labels.includes(label), label);
  await make(panel, "Flashcards");
  const [download] = await Promise.all([panel.waitForEvent("download"), panel.getByRole("button", { name: "Anki (TSV)" }).click()]);
  assert.equal(readFileSync(await download.path(), "utf8"), '#separator:tab\n#html:true\n"What pulls the sea?"\t"The Moon"\n"Two &lt;b&gt; tides"\t"A day"\n');
  assert.deepEqual(await panel.evaluate(() => window.violations || []), [], "no content security policy violation");
  assert.deepEqual(problems, []);
});
