// Regenerate and Continue use the library tools as a new question does. The fake model and the library are those of
// libtools.test.cjs: the library holds the 30 fixture sources as 10 workspaces, and a test gives the model its answers in order.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DAY, makeEntries } = require("./library-util.cjs");
const { calls, ready, ask, requests, toolText, listed } = require("./libtools-util.cjs");

const CONTINUE = "Your previous answer was cut off at the length limit. Continue it exactly where it stopped. Do not repeat anything already written and do not add a preface.";
const cut = text => ({ chunks: [{ choices: [{ delta: { content: text }, finish_reason: "length" }] }] }); // an answer that stopped at the answer limit
const turnButton = (page, name) => page.locator(".chat-a").first().getByRole("button", { name });
const idle = page => page.waitForFunction(() => !document.getElementById("btnSend").disabled && !document.querySelector(".turn-action:disabled"));
const STONEWARE = [calls(["search_library", { query: "stoneware cone" }]), calls(["read_library", { id: "d1", focus: "cone temperature glaze" }])];
const stepLog = page => page.locator(".chat-a .library-log").allTextContents();
const answers = (page, list) => page.evaluate(list => testAnswers.push(...list), list);

test("Regenerate offers the library tools as a new question does: the model searches and reads again, and the step log is its own", async t => {
  const page = await ready(t);
  await ask(page, "what cone is stoneware fired to?", [...STONEWARE, "Cone 6 [S2]."]);
  await answers(page, [calls(["search_library", { query: "stoneware glaze" }]), calls(["read_library", { id: "d1", focus: "glaze" }]), "Cone 6 again [S3]."]);
  await turnButton(page, "Regenerate").click();
  await idle(page);
  const bodies = await requests(page);
  assert.equal(bodies.length, 6);
  assert.deepEqual(bodies[3].tools.map(tool => tool.function.name), ["search_library", "read_library"]);
  assert.ok(!JSON.stringify(bodies[3].messages).includes("1,222 °C"), "what the first answer read does not come back unasked");
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6 again [S3].");
  const added = toolText(bodies[5]).reduce((n, text) => n + text.length, 0);
  assert.deepEqual(await stepLog(page), [`Library: searched 1× (“stoneware glaze”) · read 1 passage [S3] · ${added.toLocaleString()} characters`], "this answer's searches, not the replaced answer's");
  assert.deepEqual(await page.evaluate(() => workspace.sources.filter(s => s.kind === "library").map(s => [s.ref, s.included])), [["S2", false], ["S3", false]]);
});

test("a Regenerate that makes no library calls leaves no step log, and one that fails brings the old answer and its log back", async t => {
  const page = await ready(t);
  await ask(page, "what cone is stoneware fired to?", [...STONEWARE, "Cone 6 [S2]."]);
  const before = await stepLog(page);
  assert.equal(before.length, 1);
  await page.evaluate(() => { testHold = true; });
  await turnButton(page, "Regenerate").click();
  await page.waitForFunction(() => testRequests.length === 4);
  await page.evaluate(() => testRequests[3].finish('{"error":"boom"}', 500));
  await page.locator("#err").waitFor();
  await page.evaluate(() => { testHold = false; });
  assert.deepEqual(await stepLog(page), before);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6 [S2].");
  await answers(page, ["Plain."]);
  await turnButton(page, "Regenerate").click();
  await idle(page);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Plain.");
  assert.deepEqual(await stepLog(page), []);
  assert.equal(await page.evaluate(() => conversationTurns[0].library), undefined);
});

test("Continue sees the passages its answer read, without searching again, and they stay out of the next question", async t => {
  const page = await ready(t);
  await ask(page, "what cone is stoneware fired to?", [...STONEWARE, cut("Cone 6 [S2] and")]);
  const before = await stepLog(page);
  await answers(page, ["the glaze matures [S2]."]);
  await turnButton(page, "Continue").click();
  await idle(page);
  const resumed = (await requests(page))[3];
  assert.deepEqual(resumed.tools.map(tool => tool.function.name), ["search_library", "read_library"], "the tools are offered, as for a new question");
  assert.ok(!resumed.messages.some(m => m.role === "tool" || m.tool_calls), "nothing is searched again");
  const given = resumed.messages[1].content;
  assert.ok(given.includes("[S2] Firing stoneware") && given.includes("cone 6 (1,222 °C, or 2,232 °F)"), "the passage is among the sources, under the ref the answer cites");
  assert.deepEqual(resumed.messages.slice(-2).map(m => [m.role, m.content]), [["assistant", "Cone 6 [S2] "], ["user", CONTINUE]]);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6 [S2] the glaze matures [S2].");
  assert.deepEqual(await stepLog(page), before, "no new calls, so the log is as it was");
  assert.equal(await page.evaluate(() => workspace.sources.find(s => s.ref === "S2").included), false);
  await ask(page, "and porcelain?", ["Higher."]);
  assert.ok(!JSON.stringify((await requests(page)).at(-1).messages).includes("1,222 °C"), "the reads belong to their question");
});

// the first read of the kiln document stops short of its 3,513 characters; a Continue that reads it again adds what it has not seen to the
// source that holds the first passages, and has nothing more to give once they are all in
test("a Continue that reads a document again adds to the source that holds its passages, until there is nothing left to add", async t => {
  const page = await ready(t);
  await ask(page, "what cone is stoneware fired to?", [...STONEWARE, cut("Cone 6 [S2] and")]);
  const read = calls(["read_library", { id: "d1", focus: "cooling and glaze fit" }]);
  await answers(page, [calls(["search_library", { query: "stoneware cone" }]), read, read, read, read, "the glaze matures [S2]."]);
  await turnButton(page, "Continue").click();
  await idle(page);
  const [, first, , , last] = toolText((await requests(page)).at(-1));
  assert.match(first, /^\[S2\] Firing stoneware/);
  assert.equal(last, "Already in context as [S2].");
  assert.deepEqual(await page.evaluate(() => workspace.sources.filter(s => s.kind === "library").map(s => [s.ref, s.included, s.text.includes("cone 6 (1,222 °C"), s.text.includes("Crash cooling")])), [["S2", false, true, true]], "one source holds the passages of both reads");
});

test("a Continue that searches on adds its searches and reads to the answer's step log and the budget of its question", async t => {
  const page = await ready(t);
  await ask(page, "how do I keep a starter and fire stoneware?", [...STONEWARE, cut("Cone 6 [S2] and")]);
  const earlier = toolText((await requests(page))[2]).reduce((n, text) => n + text.length, 0);
  await answers(page, [calls(["search_library", { query: "sourdough starter" }]), calls(["read_library", { id: "d1", focus: "feeding" }]), "feed the starter [S3]."]);
  await turnButton(page, "Continue").click();
  await idle(page);
  const latest = (await requests(page)).at(-1), later = toolText(latest).reduce((n, text) => n + text.length, 0);
  assert.match(toolText(latest)[1], /^\[S3\] Keeping a sourdough starter alive/);
  assert.equal((await stepLog(page))[0], `Library: searched 2× (“stoneware cone”, “sourdough starter”) · read 2 passages [S2] [S3] · ${(earlier + later).toLocaleString()} characters`);
  assert.deepEqual(await page.evaluate(() => workspace.sources.filter(s => s.kind === "library").map(s => [s.ref, s.included])), [["S2", false], ["S3", false]]);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6 [S2] feed the starter [S3].");
});

test("Library mode makes Continue no search for the question again", async t => {
  const page = await ready(t);
  await listed(page, { tools: true });
  await page.locator('#askMode [data-mode="library"]').click();
  await ask(page, "what cone temperature is stoneware glaze fired to", [calls(["read_library", { id: "d1", focus: "cone" }]), cut("Cone 6 [S2] and"), "the glaze matures [S2]."]);
  await turnButton(page, "Continue").click();
  await idle(page);
  const bodies = await requests(page);
  assert.equal(bodies.length, 3);
  assert.ok(bodies[0].messages.some(m => m.tool_calls?.[0].id === "call_library"), "the question's first request searched");
  assert.ok(!bodies[2].messages.some(m => m.tool_calls), "the continuation does not");
  assert.ok(bodies[2].messages[1].content.includes("cone 6 (1,222 °C, or 2,232 °F)"));
});

// no page is open as a source of this question, so the passages are its first sources: [S1]
test("passages sent up front to a model without tools travel with the answer: Continue and Regenerate carry them again", async t => {
  const page = await ready(t);
  await listed(page, { tools: false });
  await page.locator('#askMode [data-mode="library"]').click();
  await ask(page, "what cone temperature is stoneware glaze fired to", [cut("Cone 6 [S1] and"), "the glaze matures [S1].", "Cone 6, plainly [S1]."]);
  assert.ok((await requests(page))[0].messages.at(-1).content.includes("--- attached file [S1]: Firing stoneware"), "sent up front");
  await turnButton(page, "Continue").click();
  await idle(page);
  await turnButton(page, "Regenerate").click();
  await idle(page);
  const [, resumed, again] = await requests(page);
  for (const body of [resumed, again]) {
    assert.equal("tools" in body, false);
    assert.ok(body.messages[1].content.includes("[S1] Firing stoneware") && body.messages[1].content.includes("cone 6 (1,222 °C, or 2,232 °F)"));
  }
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6, plainly [S1].");
});

test("a Continue never sends passages saved in a Local-only workspace to a cloud model", async t => {
  const page = await ready(t, makeEntries(Date.now() - 9 * DAY).map(entry => entry.id === "ws-0" ? { ...entry, localOnly: true } : entry));
  const cloud = await page.evaluate(() => cfg.selection);
  await page.evaluate(async () => { const conn = newConnection("local", "http://localhost:8000"); await saveCfg({ connections: [...cfg.connections, conn] }); await selectModel(conn.id, "test-model"); });
  await ask(page, "stoneware cone?", [calls(["search_library", { query: "stoneware cone kiln" }], ["read_library", { id: "d1" }]), cut("Cone 6 [S2] and")]);
  assert.equal(await page.evaluate(() => workspace.sources.find(s => s.ref === "S2").private), true, "a read from a Local-only workspace says so");
  await page.evaluate(cloud => selectModel(cloud.connectionId, cloud.model), cloud);
  await turnButton(page, "Continue").click();
  await page.locator("#err").waitFor();
  assert.match(await page.locator("#err").textContent(), /not on this machine or network/);
  assert.equal((await requests(page)).length, 2, "nothing was sent");
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Cone 6 [S2] and");
  await page.evaluate(async () => { await selectModel(cfg.connections.at(-1).id, "test-model"); });
  await answers(page, ["the glaze matures [S2]."]);
  await turnButton(page, "Continue").click();
  await idle(page);
  assert.ok((await requests(page)).at(-1).messages[1].content.includes("cone 6 (1,222 °C, or 2,232 °F)"), "a local model gets them");
});

test("a library answer's log survives an export and import, and an import refuses a malformed one", async t => {
  const page = await ready(t);
  await ask(page, "what cone is stoneware fired to?", [...STONEWARE, cut("Cone 6 [S2] and")]);
  const file = await page.evaluate(async () => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) }));
  await page.evaluate(text => importWorkspace(text), file);
  await answers(page, ["the glaze matures [S2]."]);
  await turnButton(page, "Continue").click();
  await idle(page);
  assert.ok((await requests(page)).at(-1).messages[1].content.includes("cone 6 (1,222 °C, or 2,232 °F)"), "the imported answer still has its passages");
  for (const change of [{ refs: "S2" }, { refs: ["S2; drop"] }, { searches: "x" }, { chars: -1.5 }]) {
    const broken = JSON.parse(file);
    Object.assign(broken.workspace.turns[0].library, change);
    assert.equal(await page.evaluate(text => importWorkspace(text).then(() => "imported", e => e.message), JSON.stringify(broken)), "Invalid library log.", JSON.stringify(change));
  }
});

test("suggested follow-ups after an answer that read a Local-only workspace's passages are asked only of a local model", async t => {
  const page = await ready(t, makeEntries(Date.now() - 9 * DAY).map(entry => entry.id === "ws-0" ? { ...entry, localOnly: true } : entry));
  const cloud = await page.evaluate(() => cfg.selection);
  await page.evaluate(async () => { cfg.followUps = "always"; const conn = newConnection("local", "http://localhost:8000"); await saveCfg({ connections: [...cfg.connections, conn] }); await selectModel(conn.id, "test-model"); });
  await ask(page, "stoneware cone?", [calls(["search_library", { query: "stoneware cone kiln" }], ["read_library", { id: "d1" }]), "Cone 6 [S2].", JSON.stringify({ questions: ["What glaze suits cone 6?"] })]);
  await page.locator(".chat-a .follow-ups").waitFor();
  assert.equal((await requests(page)).length, 3, "the search and read, the answer, the suggestions from the local model");
  await page.evaluate(cloud => selectModel(cloud.connectionId, cloud.model), cloud);
  await page.evaluate(() => suggestFollowUps(document.querySelector(".chat-a")));
  await page.waitForFunction(() => !followUpAborter);
  assert.equal((await requests(page)).length, 3, "nothing went to the cloud model");
  assert.equal(await page.locator("#err").isVisible(), false, "a refused suggestion says nothing: the answer stands as it was");
});
