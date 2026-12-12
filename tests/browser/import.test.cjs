// Workspace files from anyone (portable.js importWorkspace): what a file says is checked before anything of it is shown, so that no file
// can freeze the panel or leave a workspace that cannot be saved.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const PDF = { blob: "data:application/pdf;base64,JVBERi0xLjQK", name: "report.pdf", type: "application/pdf" };
const importing = (page, text) => page.evaluate(text => importWorkspace(text).then(() => "imported", e => e.message), text);

// A file of a few hundred bytes said its PDF had a million pages, and the panel built a million page options at every start. Real PDFs run
// to thousands of pages (one of 3,000 is real); the page list names the pages the panel has text or a picture of.
test("a page count no PDF has is refused, and the page list holds the pages that were read", async t => {
  const page = await openPanel(t);
  const file = (totalPages, pages) => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { turns: [], copyLog: [],
    sources: [{ ref: "S1", title: "Report", kind: "pdf", text: "Page one.\n\nPage two.", pdfBlob: PDF, totalPages, pages, status: "loaded" }] } });
  assert.equal(await importing(page, file(200000, [])), "Invalid PDF page count.");
  assert.equal(await importing(page, file(3000, [{ number: 1, start: 0, text: "Page one." }, { number: 2, start: 11, text: "Page two." }])), "imported");
  await page.locator("#tabSources").click();
  assert.deepEqual(await page.locator("#pdfPageSelect option").allTextContents(), ["All extracted text", "Page 1", "Page 2"]);
});

// A workspace nests about ten deep; a file of about 1,300 levels imported and then every save and export failed, the browser's database
// refusing it
test("a file nested deeper than a workspace nests is refused before anything is shown, and saving goes on", async t => {
  const page = await openPanel(t);
  const file = extra => '{"format":"knowledge-wizard","version":1,"workspace":{"sources":[{"ref":"S1","title":"T","text":"text","kind":"article","status":"ready","extra":' + extra + '}],"turns":[{"question":"q","answer":"a [S1]."}],"copyLog":["a"]}}';
  await page.evaluate(() => summarize("auto", 1));
  const before = await page.evaluate(() => [workspace.id, workspace.sources.length]);
  for (const deep of ['{"a":'.repeat(1300) + "0" + "}".repeat(1300), "[".repeat(1800) + "0" + "]".repeat(1800)]) {
    assert.equal(await importing(page, file(deep)), "Invalid workspace file: nested too deeply.");
    assert.deepEqual(await page.evaluate(() => [workspace.id, workspace.sources.length]), before);
  }
  const saved = await page.evaluate(async () => { await saveConversation(); return (await storeHistory("get", workspace.id))?.sources.length; });
  assert.equal(saved, 1);
  assert.equal(await page.locator("#err").isVisible(), false);
});
