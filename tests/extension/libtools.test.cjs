const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The library tools in the installed extension, against a real HTTP model server that calls them (OpenAI chat chunks, as
// tests/fixtures/tool-streams.cjs documents them): a search, a read, the cited answer, the step log and its citation, and the setting,
// all under the extension's content security policy.
const KILN = "A pottery firing happens in two stages.\n\nThe temperature in the chamber is judged by pyrometric cones, small pyramids of ceramic that bend as the kiln accumulates heat work.\n\nPut a witness cone on the shelf next to the pots and read it through the spy hole.";
const call = (name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_" + name, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }];
const say = content => [{ choices: [{ delta: { content }, finish_reason: "stop" }] }];

test("the model searches and reads the library, cites the read, and the answer says what it added", async t => {
  const requests = [], script = [call("search_library", { query: "pyrometric cones" }), call("read_library", { id: "d1", focus: "cones bend" }), say("The cones bend as the kiln accumulates heat work [S2].")];
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") return res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.setHeader("Content-Type", "text/event-stream");
    res.end((script.shift() || say("Done.")).map(c => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n");
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), `http://127.0.0.1:${server.address().port}`);
  const panel = await context.newPage(), problems = [];
  panel.on("pageerror", e => problems.push("pageerror: " + e.message));
  panel.on("console", m => { if (m.type() === "error") problems.push("console: " + m.text()); });
  await panel.addInitScript(() => document.addEventListener("securitypolicyviolation", e => (window.violations ||= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await panel.evaluate(async kiln => {
    await storeHistory("put", { id: "ws-1", title: "Firing stoneware", updated: Date.now(), model: "m", count: 1, revision: 1,
      sources: [{ id: "k", ref: "S1", title: "Firing stoneware", url: "https://clayworks.example/firing", kind: "article", text: kiln, status: "ready" }], turns: [], messages: [], copyLog: [], attachments: [] });
    await libraryOpen(); await libraryRebuild();
    workspace.sources = [{ id: "a", ref: "S1", title: "Open page", url: "https://example.test/page", status: "loaded", kind: "article", text: "A page about something else." }];
    renderWorkspace(); selectReader("summary");
    document.getElementById("chatInput").value = "How do potters judge the kiln's temperature?";
    await sendFollowUp();
  }, KILN);
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.deepEqual(requests.map(r => r.tools?.map(tool => tool.function.name)), [["search_library", "read_library"], ["search_library", "read_library"], ["search_library", "read_library"]]);
  const read = requests[2].messages.at(-1).content;
  assert.ok(read.startsWith("[S2] Firing stoneware (clayworks.example), saved ") && read.includes("pyrometric cones, small pyramids of ceramic that bend"), read);
  const added = requests[2].messages.filter(m => m.role === "tool").reduce((n, m) => n + m.content.length, 0);
  assert.equal(await panel.locator(".chat-a .library-log").textContent(), `Library: searched 1× (“pyrometric cones”) · read 1 passage [S2] · ${added.toLocaleString()} characters`);
  // the answer's citation finds its statement in the stored passage; the step log's opens that passage at its first line
  for (const [citation, marked] of [[".chat-a > p .citation", /pyrometric cones/], [".chat-a .library-log .citation", /^A pottery firing happens in two stages\.$/]]) {
    await panel.locator("#tabSummary").click();
    await panel.locator(citation).click();
    assert.match(await panel.locator("#evidenceTitle").textContent(), /^\[S2\] Firing stoneware/);
    assert.match(await panel.locator("#evidencePassage mark").textContent(), marked, citation);
  }
  // the setting is shown as saved when Settings opens, and kept across a reload
  await panel.locator("#gear").click();
  assert.equal(await panel.locator("#libraryTools").inputValue(), "all");
  await panel.locator("#libraryTools").selectOption("local");
  await panel.waitForFunction(() => cfg.libraryTools === "local");
  await panel.reload();
  await panel.evaluate(() => panelReady);
  await panel.locator("#gear").click();
  assert.equal(await panel.locator("#libraryTools").inputValue(), "local");
  assert.deepEqual(await panel.evaluate(() => window.violations || []), [], "no content security policy violation");
  assert.deepEqual(problems, []);
});
