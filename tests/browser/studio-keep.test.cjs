// Studio results are kept with their workspace, as the audio overview is: they are in History, back after a reload, and in an
// exported workspace file; practice starts again, since a card turned over or an option picked is not a result. What a model answered is
// written by hand, as in studio-practice.test.cjs and studio-table.test.cjs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const CARDS = '{"cards":[{"front":"What pulls the sea?","back":"The Moon, mostly [S1]","source":"S1"},{"front":"How often are high tides?","back":"About every 12 h 25 min","source":"S1"}]}';
const QUIZ = JSON.stringify({ questions: [{ question: "What mostly pulls the sea?", options: ["The Sun", "The Moon", "Wind", "Earth's core"], answer: 1, explanation: "The Moon's gravity is the main cause [S1]." }] });
const ROWS = '{"rows":[{"product":"Pen","price":"$2.50"},{"product":"Pad","price":"$3"}]}';
const idle = page => page.waitForFunction(() => !document.getElementById("btnSend").disabled && !document.getElementById("btnStop").offsetParent);
const titles = page => page.locator(".studio-result h2").allTextContents();

async function make(page, kind, answer, columns = "") {
  await page.locator("#tabStudio").click();
  await page.locator("#studioKinds button", { hasText: kind }).click();
  await page.evaluate(answer => { testAnswers.push(answer); }, answer);
  if (columns) await page.locator("#studioColumns").fill(columns);
  await page.locator("#btnStudioMake").click();
  await idle(page);
}
async function withResults(t) {
  const page = await openPanel(t);
  await make(page, "Flashcards", CARDS);
  await make(page, "Quiz", QUIZ);
  await make(page, "Table", ROWS, "Product\nPrice");
  return page;
}
const exported = page => page.evaluate(async () => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) }));
const imported = (page, file) => page.evaluate(text => importWorkspace(text).then(() => "imported", e => e.message), typeof file === "string" ? file : JSON.stringify(file));
const ALL = ["Table · 2 rows", "Quiz · 1 question", "Flashcards · 2 cards"];

test("results are back after a reload, with no model asked, and practice starts again", async t => {
  const page = await withResults(t);
  assert.deepEqual(await titles(page), ALL);
  await page.locator(".studio-result", { hasText: "Flashcards" }).getByRole("button", { name: "Show answer" }).click();
  assert.equal(await page.locator(".flash-back").count(), 1);
  await page.reload();
  await page.waitForFunction(() => workspace.studio?.outputs.length === 3);
  await page.locator("#tabStudio").click();
  assert.deepEqual(await titles(page), ALL);
  assert.equal(await page.locator(".flash-back").count(), 0, "the card is face down again");
  assert.equal(await page.locator(".studio-result", { hasText: "Flashcards" }).locator(".studio-body .hint").textContent(), "0 of 2 known · 2 to go");
  assert.deepEqual(await page.locator(".studio-result th").allTextContents(), ["Product", "Price"], "a table comes back with its table tools");
  assert.deepEqual(await page.locator(".studio-result .table-tools button").first().textContent(), "Chart");
  assert.equal(await page.evaluate(() => testRequests.length), 0, "the reload asked no model for them");
});

test("results belong to their workspace: a new one has none, and History opens the old one with its results", async t => {
  const page = await withResults(t);
  const id = await page.evaluate(() => workspace.id);
  await page.evaluate(() => newWorkspace());
  await page.locator("#tabStudio").click();
  assert.deepEqual(await titles(page), []);
  await page.evaluate(id => restoreConversation(id), id);
  await page.locator("#tabStudio").click();
  assert.deepEqual(await titles(page), ALL);
  await page.getByLabel("The Moon", { exact: true }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  assert.match(await page.locator(".quiz-why").textContent(), /^Correct\. The Moon's gravity is the main cause/, "a restored quiz is a working quiz");
});

test("Remove takes a result out for good", async t => {
  const page = await withResults(t);
  await page.locator(".studio-result", { hasText: "Quiz" }).getByRole("button", { name: "Remove" }).click();
  assert.deepEqual(await titles(page), ["Table · 2 rows", "Flashcards · 2 cards"]);
  await page.reload();
  await page.waitForFunction(() => workspace.studio);
  await page.locator("#tabStudio").click();
  assert.deepEqual(await titles(page), ["Table · 2 rows", "Flashcards · 2 cards"]);
});

test("an exported workspace holds its results, not the state of practice, and imports as results", async t => {
  const page = await withResults(t);
  await page.getByRole("button", { name: "Show answer" }).click();
  const file = await exported(page), saved = JSON.parse(file).workspace.studio;
  assert.deepEqual(saved.outputs.map(o => [o.kind, o.title, o.mode, o.truncated]), [["table", "Table · 2 rows", "schema", false], ["quiz", "Quiz · 1 question", "schema", false], ["flashcards", "Flashcards · 2 cards", "schema", false]]);
  assert.deepEqual(saved.outputs[2].data, { cards: [{ front: "What pulls the sea?", back: "The Moon, mostly [S1]", source: "S1" }, { front: "How often are high tides?", back: "About every 12 h 25 min", source: "S1" }] });
  assert.deepEqual(saved.outputs[0].data.cells, [["Product", "Price"], ["Pen", "$2.50"], ["Pad", "$3"]]);
  assert.ok(saved.outputs.every(o => !("ui" in o)), "no practice state");
  assert.equal(await imported(page, file), "imported");
  await page.locator("#tabStudio").click();
  assert.deepEqual(await titles(page), ALL);
  assert.equal(await page.locator(".flash-back").count(), 0);
  assert.equal(await page.evaluate(() => workspace.studio.outputs.every(o => /^[0-9a-f-]{36}$/.test(o.id))), true);
});

test("an import keeps what each kind can use and refuses a file whose results it cannot read", async t => {
  const page = await withResults(t);
  const file = JSON.parse(await exported(page));
  const change = fn => { const copy = structuredClone(file); fn(copy.workspace); return copy; };
  // a result's title and practice state are not taken from the file: the title is made from the data, and the state is the panel's
  const tidy = change(({ studio }) => { studio.outputs[2].title = "<img src=x onerror=alert(1)>"; studio.outputs[2].ui = { queue: "not a list" }; studio.outputs[2].data.cards.push({ front: "", back: "no front" }); });
  assert.equal(await imported(page, tidy), "imported");
  await page.locator("#tabStudio").click();
  assert.deepEqual(await titles(page), ALL);
  assert.equal(await page.locator(".studio-result img").count(), 0);
  assert.equal(await page.locator(".studio-result", { hasText: "Flashcards" }).locator(".studio-body .hint").textContent(), "0 of 2 known · 2 to go");
  for (const [what, edit] of [
    ["results that are not an object", ws => { ws.studio = "x"; }],
    ["results that are not a list", ws => { ws.studio.outputs = "x"; }],
    ["a kind that does not exist", ws => { ws.studio.outputs[0].kind = "poem"; }],
    ["a kind that every object has", ws => { ws.studio.outputs[0].kind = "constructor"; }],
    ["a kind that is not text", ws => { ws.studio.outputs[0].kind = { toString: "x" }; }],
    ["cards that are not a list", ws => { ws.studio.outputs[2].data = { cards: "none" }; }],
    ["a quiz without a question", ws => { ws.studio.outputs[1].data = { questions: [] }; }],
    ["a table of uneven rows", ws => { ws.studio.outputs[0].data.cells[1].push("extra"); }],
    ["a table cell that is not text", ws => { ws.studio.outputs[0].data.cells[1][0] = 5; }],
    ["a table with a header only", ws => { ws.studio.outputs[0].data.cells.length = 1; }],
    ["a model that is not described", ws => { ws.studio.outputs[0].via = { model: 5 }; }],
  ]) assert.equal(await imported(page, change(edit)), "Invalid Studio results.", what);
  assert.equal(await imported(page, change(ws => { ws.studio.outputs[0].via = { connectionId: "c", model: "m", local: true }; })), "imported", "a model that is");
});
