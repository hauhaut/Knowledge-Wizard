// Library tools in the panel: the model searches and reads the library itself, each read becomes a source of the
// question, the answer says what was added, and nothing comes from the library unless the model asks. The fake model answers
// with the chat completion chunks a test gives it (harness.cjs); the library holds the 30 fixture sources as 10 workspaces.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const corpus = require("../fixtures/library/corpus.cjs");
const { DAY, makeEntries } = require("./library-util.cjs");
const { calls, ready, ask, requests, toolText, listed } = require("./libtools-util.cjs");

const kiln = corpus.find(s => s.id === "kiln");

test("the model searches, reads one hit and cites it: the read is a source of the question and the answer says what was added", async t => {
  const page = await ready(t);
  await ask(page, "what cone is stoneware fired to?", [calls(["search_library", { query: "stoneware cone" }]), calls(["read_library", { id: "d1", focus: "cone temperature glaze" }]), "Most potters fire stoneware glazes at cone 6 [S2]."]);
  const [first, second, third] = await requests(page);
  // offered: the two tools, whose description says what the library holds
  assert.deepEqual(first.tools.map(tool => tool.function.name), ["search_library", "read_library"]);
  assert.match(first.tools[0].function.description, /It holds 30 items \(\d+ pages?, .*\), saved \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d\./);
  // the hits are compact: at most five, a snippet of at most 200 characters each
  const hits = toolText(second)[0].split("\n").map(line => JSON.parse(line));
  assert.ok(hits.length >= 1 && hits.length <= 5, String(hits.length));
  assert.deepEqual(Object.keys(hits[0]).slice(0, 5), ["id", "title", "kind", "site", "saved"]);
  assert.deepEqual([hits[0].id, hits[0].title], ["d1", kiln.title]);
  assert.ok(hits.every(hit => hit.snippet.length <= 200), hits.map(hit => hit.snippet.length).join());
  // the read: the span of the hit that bears on the focus, named as the question's next source (S1 is the open page)
  const read = toolText(third)[1];
  assert.ok(read.startsWith(`[S2] ${kiln.title} (clayworks.example), saved `), read.slice(0, 80));
  assert.ok(read.includes("Most hobby potters fire stoneware glazes at cone 6 (1,222 °C, or 2,232 °F) in an electric kiln."));
  assert.ok(read.length < 2500 + 200 && read.length < kiln.text.length, String(read.length));
  for (const part of read.split("\n").slice(1, -1).join("\n").split("\n\n[…]\n\n")) assert.ok(kiln.text.includes(part), part.slice(0, 60));
  // the read joins the workspace after the answer, cited and openable, and not sent with later questions
  const source = await page.evaluate(() => workspace.sources.find(s => s.ref === "S2"));
  assert.deepEqual([source.kind, source.status, source.included, source.doc, source.url], ["library", "context", false, "ws-0:kiln", kiln.url]);
  assert.ok(source.text.includes("cone 6 (1,222 °C, or 2,232 °F)"));
  const added = toolText(third).reduce((n, text) => n + text.length, 0);
  assert.equal(await page.locator(".chat-a .library-log").textContent(), `Library: searched 1× (“stoneware cone”) · read 1 passage [S2] · ${added.toLocaleString()} characters`);
  await page.locator(".chat-a .markdown .citation, .chat-a > p .citation").first().click();
  assert.match(await page.locator("#evidenceTitle").textContent(), /^\[S2\] Firing stoneware/);
  await ask(page, "and porcelain?", ["Porcelain goes higher."]);
  const later = (await requests(page)).at(-1);
  assert.ok(!JSON.stringify(later.messages).includes("1,222 °C"), "the read is not carried into a later question");
});

// axe (WCAG 2.1 A and AA, and best practice), as library-a11y.test.cjs runs it over the other library surfaces
for (const theme of ["light", "dark"]) test(`an answer with its step log passes axe in the ${theme} theme`, async t => {
  const page = await ready(t);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  await page.evaluate(theme => document.querySelector(`[data-theme-choice="${theme}"]`).click(), theme);
  await ask(page, "what cone is stoneware fired to?", [calls(["search_library", { query: "stoneware cone" }]), calls(["read_library", { id: "d1", focus: "cone" }]), "Cone 6 [S2]."]);
  const found = await page.evaluate(async () => (await axe.run(document.querySelector(".chat-a"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(" ")}`));
  assert.deepEqual(found, []);
});

test("the step log's [S#] opens the stored passage, and it is back after the conversation is restored", async t => {
  const page = await ready(t);
  await page.evaluate(() => saveCfg({ rememberHistory: true }));
  await ask(page, "what cone is stoneware fired to?", [calls(["search_library", { query: "stoneware cone" }]), calls(["read_library", { id: "d1", focus: "cone 6" }]), "Cone 6 [S2]."]);
  await page.locator(".library-log .citation").click();
  assert.match(await page.locator("#evidenceTitle").textContent(), /^\[S2\] Firing stoneware/);
  const id = await page.evaluate(() => workspace.id);
  await page.evaluate(id => restoreConversation(id), id);
  assert.match(await page.locator(".chat-a .library-log").textContent(), /^Library: searched 1× \(“stoneware cone”\) · read 1 passage \[S2\] · [\d,]+ characters$/);
});

test("a passage already in the request comes back as already in context, from an earlier read or a supplied source", async t => {
  const page = await ready(t);
  // the kiln text with a line of its own: another document than the saved one, holding every sentence of it
  await page.evaluate(text => { workspace.sources = [{ id: "a", ref: "S1", title: "My kiln notes", url: "", kind: "file", status: "loaded", text: text + "\n\nMy own kiln is a small electric one." }]; renderWorkspace(); }, kiln.text);
  await ask(page, "stoneware cone?", [calls(["search_library", { query: "stoneware cone" }]), calls(["read_library", { id: "d1", focus: "cone temperature" }]), "Cone 6 [S1]."]);
  const [hits, read] = toolText((await requests(page))[2]);
  assert.equal(JSON.parse(hits.split("\n")[0]).title, kiln.title);
  assert.equal(read, "Already in context as [S1].");
  await ask(page, "and bread?", [calls(["search_library", { query: "sourdough starter" }]), calls(["read_library", { id: "d1", focus: "feeding" }]), calls(["read_library", { id: "d1", focus: "feeding" }]), "Feed it [S2]."]);
  const reads = toolText((await requests(page)).at(-1)).slice(1);
  assert.match(reads[0], /^\[S2\] Keeping a sourdough starter alive/);
  assert.equal(reads[1], "Already in context as [S2].");
});

test("identical text this workspace already holds is not offered again: its newest copy is this workspace's own", async t => {
  const page = await ready(t);
  await page.evaluate(text => { workspace.sources = [{ id: "a", ref: "S1", title: "Kiln page", url: "", kind: "file", status: "loaded", text }]; renderWorkspace(); }, kiln.text);
  await ask(page, "stoneware cone?", [calls(["search_library", { query: "stoneware cone glaze" }]), "Cone 6 [S1]."]);
  assert.equal(toolText((await requests(page))[1])[0], "Nothing in the library matches “stoneware cone glaze”. Try other words.");
});

// glm-5.4's own call in the live oracle (2026-12-01): a focus with several aspects, whose answer is in a sentence that says "fed",
// matching one aspect, beside a sentence that matches four
test("a focus of several aspects still finds the sentence that answers one of them, through an irregular form (fed for feed)", async t => {
  const page = await ready(t);
  const focus = "how often to feed a sourdough starter; feeding schedule at room temperature vs refrigerator; signs it needs feeding";
  await ask(page, "how often should I feed my sourdough starter", [calls(["search_library", { query: "how often should I feed my sourdough starter" }]), calls(["read_library", { id: "d1", focus }]), "Every 12 hours [S2]."]);
  const read = toolText((await requests(page)).at(-1))[1];
  assert.ok(read.includes("Kept on the counter at about 24 °C, a starter should be fed every 12 hours."), read);
  assert.ok(read.includes("feed it once a week") && read.length < 1800, String(read.length));
});

// The tools ask for a few specific words: a read's focus counts up to about 200 characters, and a search that finds nothing echoes no
// more of its query than that, so a model that writes thousands of words there neither stalls the panel nor fills the request
test("a read's focus counts its first 200 characters, and a search that finds nothing echoes at most that much of its query", async t => {
  const page = await ready(t);
  // the first paragraph's words, then 8,000 words no text holds and every word of the last paragraph
  const focus = "earthenware porous porcelain kaolin translucent".padEnd(200, " ") + Array.from({ length: 8000 }, (_, i) => "qz" + i.toString(36)).join(" ") +
    " finally record every firing write down load program cones bent went wrong months notes tell kiln manual shelf runs hot elements aged controller needs new thermocouple";
  const query = "xqzv ".repeat(6000);
  await ask(page, "what cone is stoneware fired to?", [calls(["search_library", { query: "stoneware cone" }]), calls(["read_library", { id: "d1", focus }]), calls(["search_library", { query }]), "Cone 6 [S2]."]);
  const [read, nothing] = (await requests(page)).slice(2).map(body => toolText(body).at(-1));
  assert.ok(read.includes("Earthenware is fired low") && !read.includes("thermocouple"), read);
  assert.equal(nothing, `Nothing in the library matches “${query.slice(0, 200)}…”. Try other words.`);
});

// windows are 262k–1M, so a document may give up to 16,000 characters to one question
test("more: true adds the text around what was read, a read's 2,500 characters at a time, up to 16,000 for that document", async t => {
  const page = await ready(t);
  const water = corpus.find(s => s.id === "coral"), long = Array.from({ length: 9 }, (_, i) => `Part ${i + 1}. ` + water.text).join("\n\n"); // 18,900 characters
  await page.evaluate(async text => {
    await storeHistory("put", { id: "ws-long", title: "Reef survey", updated: Date.now(), model: "m", count: 1, revision: 1, sources: [{ id: "reef", ref: "S1", title: "Reef survey", url: "https://reef.example/survey", kind: "article", text, status: "ready" }], turns: [], messages: [], copyLog: [], attachments: [] });
    await libraryRebuild();
  }, long);
  const read = calls(["read_library", { id: "d1", more: true }]);
  await ask(page, "starter?", [calls(["search_library", { query: "sourdough starter hooch" }]), calls(["read_library", { id: "d1", focus: "hooch" }]), read, "Done [S2]."]);
  const [first, more] = toolText((await requests(page)).at(-1)).slice(1);
  assert.ok(first.includes("hooch") && first.length < 2000, first.length);
  assert.match(more, /^\[S2\] /);
  assert.equal(await page.evaluate(() => workspace.sources.find(s => s.ref === "S2").text), corpus.find(s => s.id === "sourdough").text, "the 2,878 characters of this document are read whole");
  await ask(page, "reef?", [calls(["search_library", { query: "reef survey" }]), calls(["read_library", { id: "d1", focus: "bleaching" }]), read, read, read, read, read, read, read, "Done [S3]."]);
  const reads = toolText((await requests(page)).at(-1)).slice(1), texts = reads.slice(0, 6).map(r => r.split("\n").slice(1, -1).join("\n"));
  assert.ok(texts.every(t => t.length <= 2500), texts.map(t => t.length).join());
  const kept = await page.evaluate(() => workspace.sources.find(s => s.title === "Reef survey" && s.kind === "library").text);
  assert.ok(kept.length <= 16000 && kept.length > 13500, kept.length);
  assert.match(reads[7], /^Already in context as \[S3\]: nothing more around it fits\./, "the ninth call finds the document's share used up");
});

// ten calls a question, for windows of 262k–1M
test("at most ten library calls per question: then the tools go, with a note to answer from what it has", async t => {
  const page = await ready(t);
  const searches = ["kiln", "bread", "rover", "python", "hurricane", "bees", "chess", "coral", "glaze", "starter", "orbit"].map(query => calls(["search_library", { query }]));
  await ask(page, "everything?", [...searches, "Done."]);
  // rounds 0-9 each run one search; round 10 has no tools, and a call the model makes anyway is not run
  const bodies = await requests(page);
  assert.equal(bodies.length, 12);
  assert.ok(bodies.slice(0, 10).every(body => body.tools), "tools offered until ten calls ran");
  assert.deepEqual(["tools" in bodies[10], "tools" in bodies[11]], [false, false]);
  assert.match(toolText(bodies[10]).at(-1), /No more library calls for this question\. Answer now from what you have\.\)$/);
  assert.match(toolText(bodies[11]).at(-1), /^Not run: at most 10 library calls per question/);
});

test("the library budget per question withdraws the tools once it cannot hold another read", async t => {
  const page = await ready(t);
  await page.evaluate(() => saveCfg({ libraryToolChars: 2600 }));
  // a hit of over 100 characters leaves less than a read's 2,500 of the 2,600
  await ask(page, "stoneware?", [calls(["search_library", { query: "what cone temperature is stoneware glaze fired to" }]), "Cone 6."]);
  const [, second] = await requests(page);
  assert.equal("tools" in second, false);
  assert.match(toolText(second)[0], /No more library calls for this question/);
});

test("nothing from the library by default: no tools when the library is empty, when the setting is off, or for a cloud model when it says local", async t => {
  const empty = await openPanel(t);
  await ask(empty, "hello?", ["Hi."]);
  assert.equal("tools" in (await requests(empty))[0], false, "empty library");
  const page = await ready(t);
  await page.evaluate(() => saveCfg({ libraryTools: "off" }));
  await ask(page, "stoneware?", ["Cone 6."]);
  await page.evaluate(() => saveCfg({ libraryTools: "local" }));
  await ask(page, "stoneware again?", ["Cone 6."]);
  assert.deepEqual((await requests(page)).map(body => "tools" in body), [false, false], "model.test is not on this network");
  await page.evaluate(async () => { const conn = newConnection("local", "http://localhost:8000"); await saveCfg({ connections: [...cfg.connections, conn] }); await selectModel(conn.id, "test-model"); });
  await ask(page, "stoneware once more?", ["Cone 6."]);
  assert.equal("tools" in (await requests(page)).at(-1), true, "a local model searches when the setting says local");
  assert.equal(await page.evaluate(() => DEFAULTS.libraryTools), "all");
});

test("a Local-only workspace's documents and notes never reach a cloud model; a highlight does; a local model sees them all", async t => {
  const entries = makeEntries(Date.now() - 9 * DAY).map(entry => entry.id === "ws-0" ? { ...entry, localOnly: true } : entry);
  const page = await ready(t, entries);
  await page.evaluate(async () => {
    await dbRun("notes", "readwrite", store => store.put({ id: "n1", workspaceId: "ws-0", kind: "note", title: "Kiln log", md: "Stoneware cone 6 kiln log from the private workshop", url: "", created: Date.now(), updated: Date.now() }));
    await saveHighlight({ url: "https://clayworks.example/glaze", selector: { type: "TextQuoteSelector", exact: "stoneware cone 6 glaze highlight", prefix: "", suffix: "" }, title: "Glaze highlight" });
    await libraryAfterChange();
  });
  await ask(page, "stoneware cone?", [calls(["search_library", { query: "stoneware cone kiln" }], ["read_library", { id: "d1" }]), "No."]);
  const [first, second] = await requests(page);
  assert.match(first.tools[0].function.description, /It holds 28 items/, "27 sources and the highlight, not ws-0's three sources or its note");
  const hits = toolText(second)[0].split("\n").map(line => JSON.parse(line));
  assert.ok(!hits.some(hit => /Firing stoneware|Kiln log/.test(hit.title)), hits.map(hit => hit.title).join(" | "));
  assert.ok(hits.some(hit => hit.title === "Glaze highlight"), "a highlight belongs to no workspace");
  assert.ok(!toolText(second)[1].includes("1,222"), "the read cannot reach it either");
  await page.evaluate(async () => { const conn = newConnection("local", "http://localhost:8000"); await saveCfg({ connections: [...cfg.connections, conn] }); await selectModel(conn.id, "test-model"); });
  await ask(page, "stoneware cone again?", [calls(["search_library", { query: "stoneware cone kiln" }]), "Cone 6."]);
  const local = (await requests(page)).at(-1);
  assert.match(local.tools[0].function.description, /It holds 32 items/);
  assert.ok(toolText(local)[0].includes("Firing stoneware") && toolText(local)[0].includes("Kiln log"));
});

test("a model that refuses tools is remembered and answers without them", async t => {
  const page = await ready(t);
  await listed(page);
  await page.evaluate(() => { testHold = true; });
  await page.locator("#chatInput").fill("stoneware?");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 1);
  // llama.cpp tools/server/server-common.cpp, without --jinja
  await page.evaluate(() => testRequests[0].finish(JSON.stringify({ error: { code: 500, message: "tools param requires --jinja flag", type: "server_error" } }), 500));
  await page.waitForFunction(() => testRequests.length === 2);
  await page.evaluate(() => testRequests[1].finish("Cone 6."));
  await page.waitForFunction(() => !document.getElementById("btnSend").disabled);
  const [refused, plain] = await requests(page);
  assert.deepEqual(["tools" in refused, "tools" in plain], [true, false]);
  assert.equal(await page.locator(".chat-a > p").last().textContent(), "Cone 6.");
  assert.equal(await page.evaluate(() => catalogEntry(cfg.selection).tools), false);
  await page.evaluate(() => { testHold = false; });
  await ask(page, "and porcelain?", ["Higher."]);
  assert.equal("tools" in (await requests(page)).at(-1), false);
});

test("a server that ignores tools and lets the model write a raw tool call is remembered, and the question is asked again without tools", async t => {
  const page = await ready(t);
  await ask(page, "stoneware?", ['<tool_call>{"name": "search_library", "arguments": {"query": "stoneware"}}</tool_call>', "Cone 6."]);
  const bodies = await requests(page);
  assert.deepEqual(bodies.map(body => "tools" in body), [true, false]);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6.");
  assert.equal(await page.evaluate(() => libtoolsSupport(cfg.selection)), false, "remembered for the panel: the connection lists no such model");
});

test("text the model writes before calling a tool is not part of the answer", async t => {
  const page = await ready(t);
  const preamble = { chunks: [{ choices: [{ delta: { content: "Let me check your library." } }] }, ...calls(["search_library", { query: "stoneware" }]).chunks] };
  await ask(page, "stoneware?", [preamble, "Cone 6."]);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6.");
  const second = (await requests(page))[1];
  assert.deepEqual(second.messages.at(-2).content, "Let me check your library.", "the model sees its own words with its call");
});

test("Library mode with a model it has not tried: a refusal of tools gets the spans instead, as sources of the question", async t => {
  const page = await ready(t);
  await page.locator('#askMode [data-mode="library"]').click();
  await page.evaluate(() => { testHold = true; });
  await page.locator("#chatInput").fill("what cone temperature is stoneware glaze fired to");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 1);
  const probe = (await requests(page))[0];
  assert.equal(probe.messages.at(-2).tool_calls[0].function.name, "search_library", "the probe is the search itself");
  // Ollama, for a model without tools
  await page.evaluate(() => testRequests[0].finish(JSON.stringify({ error: { message: "registry.ollama.ai/library/gemma3:latest does not support tools" } }), 400));
  await page.waitForFunction(() => testRequests.length === 2);
  await page.evaluate(() => testRequests[1].finish("Cone 6 [S1]."));
  await page.waitForFunction(() => !document.getElementById("btnSend").disabled);
  const spans = (await requests(page))[1], last = spans.messages.at(-1).content;
  assert.equal("tools" in spans, false);
  // the open page is not read for Library mode, so the first passage is [S1]
  assert.ok(last.startsWith("what cone temperature is stoneware glaze fired to\n\n--- attached file [S1]: Firing stoneware: cones, schedules and glaze fit ---\n"), last.slice(0, 160));
  assert.ok(!spans.messages.some(m => m.role === "tool"), "the refused search is not sent again");
  const source = await page.evaluate(() => workspace.sources.find(s => s.ref === "S1"));
  assert.deepEqual([source.kind, source.doc], ["library", "ws-0:kiln"]);
  assert.ok(source.text.includes("cone 6 (1,222 °C, or 2,232 °F)"));
  assert.equal(await page.locator(".chat-a .library-log").count(), 0, "the step log of a refused request is gone");
  assert.equal(await page.evaluate(() => libtoolsSupport(cfg.selection)), false);
});

test("Library mode with a model known to take tools: the first call is a search for the question", async t => {
  const page = await ready(t);
  await listed(page, { tools: true });
  await page.locator('#askMode [data-mode="library"]').click();
  await ask(page, "what cone temperature is stoneware glaze fired to", [calls(["read_library", { id: "d1", focus: "cone" }]), "Cone 6 [S1]."]);
  const [first] = await requests(page);
  const [call, result] = first.messages.slice(-2);
  assert.deepEqual(call.tool_calls.map(c => [c.function.name, JSON.parse(c.function.arguments)]), [["search_library", { query: "what cone temperature is stoneware glaze fired to" }]]);
  assert.equal(JSON.parse(result.content.split("\n")[0]).title, kiln.title);
  assert.ok(!first.messages.some(m => typeof m.content === "string" && m.content.includes("--- attached file")), "no passages are sent up front");
  // the open page is not read for Library mode, so the passage read is [S1]
  assert.match(await page.locator(".chat-a .library-log").textContent(), /^Library: searched 1× \(“what cone temperature is stoneware glaze fired to”\) · read 1 passage \[S1\]/);
});
