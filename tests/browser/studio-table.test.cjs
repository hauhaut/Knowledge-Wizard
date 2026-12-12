const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { openPanel } = require("./harness.cjs");

// What a model answers (hand-written): the rows of a three-column table, one cell with a pipe in it
const ROWS = '{"rows":[{"product":"Pen","price":"$2.50","rating":"4.5"},{"product":"Ink | blue","price":"$7","rating":"4.1"},{"product":"Pad","price":"$3","rating":"3.9"}]}';
const COLUMNS = "Product\nPrice: in dollars\nRating: out of 5";
const idle = page => page.waitForFunction(() => !document.getElementById("btnSend").disabled && !document.getElementById("btnStop").offsetParent);
const studio = async (t, options) => {
  const page = await openPanel(t, options);
  await page.locator("#tabStudio").click();
  await page.locator("#studioKinds button", { hasText: "Table" }).click();
  return page;
};
const make = async (page, { columns = COLUMNS, focus = "product on the page", answer = ROWS } = {}) => {
  if (answer) await page.evaluate(answer => { testAnswers.push(answer); }, answer);
  await page.locator("#studioColumns").fill(columns);
  await page.locator("#studioFocus").fill(focus);
  await page.locator("#btnStudioMake").click();
  await idle(page);
};

test("Table asks for columns and what one row is", async t => {
  const page = await studio(t);
  assert.equal(await page.locator("#studioView").isVisible(), true);
  assert.deepEqual(await page.locator("#studioKinds button").evaluateAll(b => b.map(x => [x.textContent, x.getAttribute("aria-pressed")])), [["Flashcards", "false"], ["Quiz", "false"], ["Mind map", "false"], ["Timeline", "false"], ["Slides", "false"], ["Table", "true"], ["Audio overview", null]]);
  assert.equal(await page.locator("#studioColumnsLabel").isVisible(), true);
  assert.equal(await page.locator("#studioCountLabel").isVisible(), false);
  assert.equal(await page.locator("#studioFocusText").textContent(), "One row for each");
  assert.equal(await page.locator("#studioFocus").getAttribute("placeholder"), "product, person, event…");
});

test("the table is asked for with a strict JSON schema of the columns, from the page that is open, and drawn with the table tools", async t => {
  const page = await studio(t);
  await make(page);
  assert.equal(await page.evaluate(() => testRequests.length), 1);
  const body = await page.evaluate(() => testRequests[0].body);
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.deepEqual(body.response_format.json_schema.schema, {
    type: "object", additionalProperties: false, required: ["rows"],
    properties: { rows: { type: "array", items: { type: "object", additionalProperties: false, required: ["product", "price", "rating"], properties: {
      product: { type: "string", description: "Product" }, price: { type: "string", description: "Price: in dollars" }, rating: { type: "string", description: "Rating: out of 5" } } } } },
  });
  const sent = body.messages.at(-1).content;
  assert.ok(sent.startsWith("Extract data from the sources into a table. The columns, in order: Product; Price (in dollars); Rating (out of 5). One row for each product on the page. Copy every value exactly as the sources give it, and use an empty string where they do not say.\n\nReply with only JSON that matches this schema"), sent.slice(0, 340));
  assert.ok(body.messages.some(m => typeof m.content === "string" && m.content.includes("Source 1 full text.")), "the page that was open is the source");
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.ref, s.title, s.status])), [["S1", "Document 1", "loaded"]]);
  assert.equal(await page.locator(".studio-result h2").textContent(), "Table · 3 rows");
  // who made it, as an answer's footer says it (this test's model is on another host, so it is a cloud one)
  assert.equal(await page.locator(".studio-result .hint").first().textContent(), "Made by test-model · model.test · cloud. The server's JSON schema was used.");
  assert.deepEqual(await page.locator(".studio-result th").allTextContents(), ["Product", "Price", "Rating"]);
  assert.deepEqual(await page.locator(".studio-result tbody tr").evaluateAll(rows => rows.map(r => [...r.cells].map(c => c.textContent))), [["Pen", "$2.50", "4.5"], ["Ink | blue", "$7", "4.1"], ["Pad", "$3", "3.9"]]);
  assert.deepEqual(await page.locator(".studio-result .table-tools button").allTextContents(), ["Chart", "Copy TSV", "Download CSV", "Download JSON"]);
  // sorting is the one every table has: the Price column is numbers
  await page.locator(".studio-result th button", { hasText: "Price" }).click();
  assert.deepEqual(await page.locator(".studio-result tbody tr td:first-child").allTextContents(), ["Pen", "Pad", "Ink | blue"]);
});

test("the table downloads as CSV and as JSON with the column labels as keys", async t => {
  const page = await studio(t);
  await make(page);
  const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
  assert.equal(readFileSync(await csv.path(), "utf8"), "Product,Price,Rating\r\nPen,$2.50,4.5\r\nInk | blue,$7,4.1\r\nPad,$3,3.9\r\n");
  const [json] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  assert.equal(json.suggestedFilename(), "table.json");
  assert.deepEqual(JSON.parse(readFileSync(await json.path(), "utf8")), [{ Product: "Pen", Price: "$2.50", Rating: "4.5" }, { Product: "Ink | blue", Price: "$7", Rating: "4.1" }, { Product: "Pad", Price: "$3", Rating: "3.9" }]);
});

// Two columns may share a label and differ by their note ("Price: in dollars", "Price: in euros"); the JSON keeps both, the second under
// its label and its number, as the table and its CSV do
test("columns that share a label are both in the JSON, the repeated label numbered", async t => {
  const page = await studio(t);
  await make(page, { columns: "Name\nPrice: in dollars\nPrice: in euros", answer: '{"rows":[{"name":"Widget","price":"5","price_2":"6"},{"name":"Gadget","price":"7","price_2":"8"}]}' });
  const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
  assert.equal(readFileSync(await csv.path(), "utf8"), "Name,Price,Price\r\nWidget,5,6\r\nGadget,7,8\r\n");
  const [json] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  assert.deepEqual(JSON.parse(readFileSync(await json.path(), "utf8")), [{ Name: "Widget", Price: "5", "Price 2": "6" }, { Name: "Gadget", Price: "7", "Price 2": "8" }]);
});

// JSON's null is JSON, and no table: the answer is refused in words, not with a script error's text
test("a model that answers null is told apart from one that answers no rows", async t => {
  const page = await studio(t);
  await make(page, { answer: "null" });
  assert.equal(await page.locator("#err").textContent(), "The model did not answer with a JSON object.");
  assert.equal(await page.locator(".studio-result").count(), 0);
});

test("a server that refuses the JSON schema is asked again in words, once, and not again on the next table", async t => {
  const page = await studio(t);
  await page.evaluate(() => { testHold = true; });
  await page.locator("#studioColumns").fill(COLUMNS);
  await page.locator("#btnStudioMake").click();
  await page.waitForFunction(() => testRequests.length === 1);
  assert.ok(await page.evaluate(() => !!testRequests[0].body.response_format));
  await page.evaluate(() => testRequests[0].finish('{"error":{"message":"response_format type json_schema is not supported","code":"1210"}}', 400));
  await page.waitForFunction(() => testRequests.length === 2);
  assert.equal(await page.evaluate(() => testRequests[1].body.response_format), undefined);
  assert.ok((await page.evaluate(() => testRequests[1].body.messages.at(-1).content)).includes("Reply with only JSON that matches this schema"));
  // a fenced answer with a trailing comma, as a model without schema support often writes it
  await page.evaluate(() => testRequests[1].finish('Here you go:\n```json\n{"rows":[{"product":"Pen","price":"$2.50","rating":"4.5"},]}\n```'));
  await idle(page);
  assert.equal(await page.locator(".studio-result h2").textContent(), "Table · 1 row");
  assert.equal(await page.locator(".studio-result .hint").first().textContent(), "Made by test-model · model.test · cloud. This server does not take a JSON schema, so the model was asked for JSON in words.");
  assert.equal(await page.evaluate(() => testRequests.length), 2);
  await page.evaluate(() => { testHold = false; testAnswers.push('{"rows":[{"product":"Ink","price":"$7","rating":"4.1"}]}'); });
  await page.locator("#btnStudioMake").click();
  await idle(page);
  assert.equal(await page.evaluate(() => testRequests.length), 3, "one request: the refusal was remembered");
  assert.equal(await page.evaluate(() => testRequests[2].body.response_format), undefined);
  assert.equal(await page.locator(".studio-result").count(), 2, "the newest result is first");
  assert.equal(await page.locator(".studio-result h2").first().textContent(), "Table · 1 row");
});

test("a table can be saved to Notes as Markdown, and removed from Studio", async t => {
  const page = await studio(t);
  await make(page);
  await page.getByRole("button", { name: "Save to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
  assert.deepEqual([note.kind, note.title], ["note", "Table · 3 rows · Document 1"]);
  assert.equal(note.md, "| Product | Price | Rating |\n| --- | --- | --- |\n| Pen | $2.50 | 4.5 |\n| Ink \\| blue | $7 | 4.1 |\n| Pad | $3 | 3.9 |");
  await page.locator("#tabNotes").click();
  assert.deepEqual(await page.locator("#noteList .note-body th").allTextContents(), ["Product", "Price", "Rating"]);
  assert.equal(await page.locator("#noteList .note-body tbody tr").nth(1).locator("td").first().textContent(), "Ink | blue", "the pipe survives the round trip");
  await page.locator("#tabStudio").click();
  await page.getByRole("button", { name: "Remove" }).click();
  assert.equal(await page.locator(".studio-result").count(), 0);
});

test("columns that cannot make a table, and an answer with no rows, say what to do", async t => {
  const page = await studio(t);
  await page.locator("#studioColumns").fill("   \n  ");
  await page.locator("#btnStudioMake").click();
  assert.equal(await page.locator("#studioStatus").textContent(), "Name at least one column.");
  assert.equal(await page.evaluate(() => testRequests.length), 0);
  await make(page, { answer: '{"rows":[]}' });
  assert.match(await page.locator("#err").textContent(), /^No rows came back\. Try other columns, or say what one row is\.$/);
  assert.equal(await page.locator(".studio-result").count(), 0);
  await make(page, { answer: "I could not find a table in these sources." });
  assert.match(await page.locator("#err").textContent(), /^The model did not answer with JSON\.$/);
});

test("results belong to the workspace on screen: a new workspace starts empty", async t => {
  const page = await studio(t);
  await make(page);
  assert.equal(await page.locator(".studio-result").count(), 1);
  await page.evaluate(() => { newWorkspace(); });
  await page.locator("#tabStudio").click();
  assert.equal(await page.locator(".studio-result").count(), 0);
});

test("with the workspace open beside the conversation, Studio is the pane on the right", async t => {
  const page = await openPanel(t, { width: 1280, height: 800 });
  await page.goto(page.url() + "?expanded=1");
  await page.waitForFunction(() => document.getElementById("target").textContent.includes("Document 1"));
  await page.locator("#tabStudio").click();
  const boxes = await page.evaluate(() => ["out", "studioView"].map(id => document.getElementById(id).getBoundingClientRect()).map(r => [Math.round(r.left), Math.round(r.right)]));
  assert.ok(boxes[0][1] <= boxes[1][0] + 1, "conversation on the left, Studio on the right: " + JSON.stringify(boxes));
  assert.deepEqual(await page.evaluate(() => ["out", "sourceView", "notesView", "studioView"].map(id => !document.getElementById(id).hidden)), [true, false, false, true]);
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`Studio with a table passes axe at ${width}px in the ${theme} theme`, async t => {
  const page = await studio(t, { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(await violations(), [], "the empty Studio");
  await make(page);
  assert.deepEqual(await violations(), [], "Studio with a table");
});

test("without a model, Make says so and opens Settings", async t => {
  const page = await openPanel(t, { noModel: true });
  await page.locator("#tabStudio").click();
  await page.locator("#btnStudioMake").click();
  assert.equal(await page.locator("#err").textContent(), "Choose a model before making something.");
  assert.equal(await page.locator("#viewSettings").isVisible(), true);
  assert.equal(await page.evaluate(() => testRequests.length), 0);
});

test("Make waits while another request runs, and a result made after the workspace changed waits in its own workspace", async t => {
  const page = await studio(t);
  await page.evaluate(() => { testHold = true; });
  await page.locator("#studioColumns").fill(COLUMNS);
  await page.locator("#btnStudioMake").click();
  await page.waitForFunction(() => testRequests.length === 1);
  // a request is running: another Make says so and sends nothing
  await page.locator("#btnStudioMake").click();
  assert.equal(await page.locator("#studioStatus").textContent(), "Wait for the current request to finish, or stop it.");
  assert.equal(await page.evaluate(() => testRequests.length), 1);
  // the user starts a new workspace meanwhile; the answer comes in, and nothing is drawn or fails in the one on screen
  await page.evaluate(() => { newWorkspace(); });
  await page.evaluate(rows => testRequests[0].finish(rows), ROWS);
  await idle(page);
  assert.equal(await page.locator("#err").isVisible(), false);
  assert.equal(await page.locator(".studio-result").count(), 0);
  assert.equal(await page.evaluate(() => studioState().outputs.length), 0, "the new workspace has no results");
});
