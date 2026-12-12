const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const corpus = require("../fixtures/library/corpus.cjs");
const { DAY, makeEntries, seed } = require("./library-util.cjs");

const kiln = corpus.find(s => s.id === "kiln");
const mode = (page, which) => page.locator(`#askMode [data-mode="${which}"]`).click();
// a model that does not take tools gets Library mode's passages up front (libtools.test.cjs covers a model that searches)
const ready = async t => {
  const page = await openPanel(t);
  await seed(page, makeEntries(Date.now() - 9 * DAY));
  await page.evaluate(() => libtoolsLearn(cfg.selection, false));
  return page;
};
// what the model was sent as the user's last message
const lastUser = page => page.evaluate(() => testRequests.at(-1).body.messages.at(-1).content);
const ask = async (page, question) => {
  await page.locator("#chatInput").fill(question);
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => !document.getElementById("btnSend").disabled);
};

test("the composer switches between Ask and Library, and says what Library does", async t => {
  const page = await openPanel(t);
  assert.deepEqual(await page.locator("#askMode button").evaluateAll(b => b.map(x => [x.textContent, x.getAttribute("aria-pressed")])), [["Ask", "true"], ["Library", "false"], ["Research", "false"]]);
  assert.equal(await page.locator("#libraryModeHint").isVisible(), false);
  await mode(page, "library");
  assert.deepEqual(await page.locator("#askMode button").evaluateAll(b => b.map(x => x.getAttribute("aria-pressed"))), ["false", "true", "false"]);
  assert.equal(await page.locator("#libraryModeHint").isVisible(), true);
  await mode(page, "ask");
  assert.equal(await page.locator("#libraryModeHint").isVisible(), false);
});

// Library mode: a model that cannot search gets the best matching spans, at most 12,000 characters in all, instead of
// 0.9.3's five whole documents at up to 40,000
test("in Library mode the best matching passages are sent as the question's cited sources", async t => {
  const page = await ready(t);
  await mode(page, "library");
  await page.evaluate(() => { testAnswers.push("Stoneware glaze is fired at cone 6 [S1]."); });
  await ask(page, "what cone temperature is stoneware glaze fired to");
  assert.equal(await page.evaluate(() => testRequests.length), 1);
  const content = await lastUser(page);
  assert.ok(content.startsWith("what cone temperature is stoneware glaze fired to\n\n--- attached file [S1]: Firing stoneware: cones, schedules and glaze fit ---\n"), content.slice(0, 200));
  const blocks = content.split(/\n\n--- attached file \[S\d+\]: /).slice(1);
  assert.ok(blocks.length >= 2 && blocks.length <= 5, String(blocks.length));
  // every excerpt is spans of a saved text, each shorter than its text, and the first holds the answer
  const excerpts = blocks.map(b => b.replace(/^.*? ---\n/, ""));
  for (const part of excerpts.flatMap(e => e.split("\n\n[…]\n\n"))) assert.ok(corpus.some(s => s.text.includes(part)), part.slice(0, 80));
  assert.ok(excerpts[0].includes("cone 6 (1,222 °C, or 2,232 °F)"));
  assert.ok(excerpts[0].length < kiln.text.length && excerpts.every(e => e.length <= 2500), excerpts.map(e => e.length).join());
  assert.ok(excerpts.reduce((n, e) => n + e.length, 0) <= 12000);
  const added = await page.evaluate(() => workspace.sources.map(s => [s.ref, s.kind, s.status, s.url, s.doc]));
  assert.deepEqual(added[0], ["S1", "library", "context", kiln.url, "ws-0:kiln"]);
  assert.equal(await page.evaluate(() => attachments.length), 0);
});

test("a citation of a library source opens the stored passage, and Open on page goes to the saved address", async t => {
  const page = await ready(t);
  await mode(page, "library");
  await page.evaluate(() => { testAnswers.push("“cone 6 (1,222 °C, or 2,232 °F)” [S1]"); });
  await ask(page, "what cone temperature is stoneware glaze fired to");
  await page.locator(".citation").first().click();
  assert.equal(await page.locator("#passageKind").textContent(), "Matched passage");
  assert.equal(await page.locator("#evidencePassage mark").textContent(), "cone 6 (1,222 °C, or 2,232 °F)");
  assert.equal(await page.locator("#btnOpenEvidence").textContent(), "Open on page");
  assert.equal(await page.evaluate(() => evidenceMatch.source.url), kiln.url);
});

test("a question that matches nothing in the library says so, sends nothing and keeps the question", async t => {
  const page = await ready(t);
  await mode(page, "library");
  await ask(page, "quokkas on rottnest island");
  assert.match(await page.locator("#err").textContent(), /Nothing in your library matches/);
  assert.equal(await page.evaluate(() => testRequests.length), 0);
  assert.equal(await page.locator("#chatInput").inputValue(), "quokkas on rottnest island");
});

test("back in Ask mode a question gets no library passages, and a broad question stays within five sources and the character cap", async t => {
  const page = await ready(t);
  await mode(page, "library");
  await ask(page, "water");
  const content = await lastUser(page);
  const blocks = content.split(/\n\n--- attached file \[S\d+\]: /).slice(1);
  assert.ok(blocks.length >= 3 && blocks.length <= 5, String(blocks.length));
  assert.ok(blocks.reduce((n, b) => n + b.length, 0) <= 12000 + blocks.length * 200);
  await mode(page, "ask");
  await ask(page, "and one more thing");
  assert.equal((await lastUser(page)), "and one more thing");
});

// README: Library mode takes answers from the library first ("Answers come from passages you saved"), with a model that searches as with
// one given the passages up front: an empty workspace does not read the open page, and sources switched off are no reason to refuse
test("Library mode with a model that searches neither reads the open page nor refuses when every source is off", async t => {
  const tooled = require("./libtools-util.cjs"), question = "what cone is stoneware fired to";
  const empty = await tooled.ready(t);
  await mode(empty, "library");
  await tooled.ask(empty, question, [tooled.calls(["read_library", { id: "d1", focus: "cone" }]), "Cone 6 [S1]."]);
  const sent = await empty.evaluate(() => [workspace.sources.map(s => s.kind), testRequests.some(r => JSON.stringify(r.body.messages).includes("Source 1 full text"))]);
  assert.deepEqual(sent, [["library"], false]);

  const off = await tooled.ready(t);
  await off.evaluate(() => { workspace = { id: "w", sources: [{ id: "a", ref: "S1", title: "Page", url: "https://example.test/a", status: "loaded", kind: "article", text: "Water rises." }].map(s => ({ ...s, included: false })), multi: true, nextRef: 1 }; renderWorkspace(); });
  await mode(off, "library");
  await tooled.ask(off, question, [tooled.calls(["read_library", { id: "d1", focus: "cone" }]), "Cone 6 [S2]."]);
  assert.deepEqual(await off.evaluate(() => [testRequests.length, conversationTurns.length, testRequests.some(r => JSON.stringify(r.body.messages).includes("Water rises."))]), [2, 1, false]);
});

test("Add whole source puts the complete saved text of a cited library source into the workspace", async t => {
  const page = await ready(t);
  await mode(page, "library");
  await ask(page, "what cone temperature is stoneware glaze fired to");
  await page.locator("#tabSources").click();
  await page.getByRole("button", { name: "Add Firing stoneware: cones, schedules and glaze fit to workspace" }).first().click();
  await page.waitForFunction(() => workspace.sources.some(s => s.kind === "article" && s.title.startsWith("Firing stoneware")));
  const added = await page.evaluate(() => workspace.sources.find(s => s.kind === "article"));
  assert.equal(added.text, kiln.text);
  assert.deepEqual([added.status, added.url], ["loaded", kiln.url]);
});
