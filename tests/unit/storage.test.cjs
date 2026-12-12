// README, Library & storage: the cleanups take old images and files, and saved reasoning, out of saved workspaces. A workspace a cleanup
// rewrote keeps it: the view that ran it carries on from the cleaned workspace, and another view that still holds the old copy is
// refused its next save ("changed in another panel", as for any two views of one workspace), so neither writes back what was removed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel, viewOf } = require("./loader.cjs");

const IMAGE = { url: "data:image/png;base64,AAAA" };
// what each cleanup takes out of the workspace below, and what is left of it: the screenshot and the image in the saved prompt; the
// reasoning kept with an answer and with a source's summary
const removed = {
  btnCleanImages: [w => [w.sources[0].image, w.messages[0].content.map(part => part.type)], [undefined, ["text"]]],
  btnCleanReasoning: [w => [w.turns[0].reasoning, w.sources[0].reasoning], [undefined, undefined]],
};

for (const [cleanup, [what, left]] of Object.entries(removed)) test(`${cleanup === "btnCleanImages" ? "Remove images and files" : "Remove saved reasoning"} is not undone by a view that held the workspace open`, async () => {
  const a = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: true, followUps: "off" } });
  await a.run("init()");
  a.ctx.source = { id: "s", ref: "S1", title: "Dashboard", url: "https://example.test/dash", kind: "capture", status: "ready", text: "Orders: 42.", image: IMAGE, reasoning: "read the chart" };
  await a.run(`workspace = { id: "W", sources: [source] }; conversationTurns = [{ question: "Q1", answer: "A1", reasoning: "thought" }]; copyLog = ["**Q: Q1**", "A1"];
    chatMessages = [{ role: "user", content: [{ type: "text", text: "Orders?" }, { type: "image_url", image_url: { url: "${IMAGE.url}" } }] }]; saveConversation()`);
  const b = viewOf(a);
  await b.run("init()"); // opens the last workspace, W
  assert.equal(b.run("workspace.id"), "W");
  await a.node(cleanup).click(); // the cleanup's offer, in Settings → Library & storage (an age of 0 days: W counts as old)
  await a.node("btnCleanupConfirm").click();
  assert.match(a.node("cleanupStatus").textContent, /^Removed .* from 1 workspace\.$/);
  b.ctx.t = { question: "from B", answer: "b" };
  await b.run("conversationTurns.push(t); saveConversation()");
  a.ctx.t = { question: "Q2", answer: "A2" };
  await a.run("conversationTurns.push(t); saveConversation()");
  const stored = await a.run('storeHistory("get", "W")');
  assert.deepEqual([what(stored), stored.turns.map(t => t.question)], [left, ["Q1", "Q2"]]);
  assert.match(b.node("err").textContent, /This workspace changed in another panel/);
  assert.equal(a.node("err").textContent, "", "the view that ran the cleanup saves as before");
});

// A cleanup asks first and works at Confirm, on the workspaces as they are stored then: a turn another view saved after the offer stays,
// and that view, which holds the copy from before the cleanup, is refused its next save instead of putting the reasoning back
test("Remove saved reasoning keeps a turn another view saved between the offer and Confirm, and stays done", async () => {
  const a = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: true, followUps: "off" } });
  await a.run("init()");
  await a.run(`workspace = { id: "W", sources: [{ id: "s", ref: "S1", title: "Doc", url: "https://example.test/", kind: "article", status: "ready", text: "Text." }] };
    conversationTurns = [{ question: "Q1", answer: "A1", reasoning: "thought" }]; copyLog = ["**Q: Q1**", "A1"]; saveConversation()`);
  const b = viewOf(a);
  await b.run("init()"); // the expanded tab, with W open
  a.run("newWorkspace()");
  await a.node("btnCleanReasoning").click();
  b.ctx.t = { question: "Q2", answer: "A2", reasoning: "more thought" };
  await b.run("conversationTurns.push(t); saveConversation()"); // an answer finishes there while the offer waits
  await a.node("btnCleanupConfirm").click();
  assert.equal(a.node("cleanupStatus").textContent, "Removed saved reasoning from 1 workspace.");
  const cleaned = await a.run('storeHistory("get", "W")');
  assert.deepEqual(cleaned.turns.map(t => [t.question, t.reasoning]), [["Q1", undefined], ["Q2", undefined]]);
  b.ctx.t = { question: "Q3", answer: "A3" };
  await b.run("conversationTurns.push(t); saveConversation()");
  assert.match(b.node("err").textContent, /This workspace changed in another panel/);
  assert.deepEqual((await a.run('storeHistory("get", "W")')).turns.map(t => [t.question, t.reasoning]), [["Q1", undefined], ["Q2", undefined]]);
});

test("a workspace used again between the offer and Confirm is left out of an age cleanup, and the status says so", async () => {
  const a = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: true, followUps: "off" } });
  a.ctx.MiniSearch = require("../../vendor/minisearch.js");
  await a.run("init()");
  a.run("loadScript = async () => {}"); // the page's own <script> has loaded MiniSearch
  for (const id of ["V", "W"]) await a.run(`workspace = { id: "${id}", sources: [{ id: "s", ref: "S1", title: "Doc ${id}", url: "https://example.test/", kind: "article", status: "ready", text: "Text." }] }; conversationTurns = []; copyLog = ["x"]; saveConversation()`);
  const b = viewOf(a);
  await b.run("init()"); // with W, the last one saved, open
  a.run("newWorkspace()");
  await new Promise(resolve => setTimeout(resolve, 5));
  await a.node("btnCleanWorkspaces").click(); // older than 0 days: both
  assert.match(a.node("cleanupStatus").textContent, /^Delete 2 workspaces older than 0 days\?/);
  await new Promise(resolve => setTimeout(resolve, 5));
  await b.run('copyLog.push("y"); saveConversation()');
  await a.node("btnCleanupConfirm").click();
  assert.equal(a.node("cleanupStatus").textContent, "Deleted 1 workspace. 1 workspace changed after you were asked and was left as it is.");
  assert.deepEqual([!!(await a.run('storeHistory("get", "V")')), !!(await a.run('storeHistory("get", "W")'))], [false, true]);
});
