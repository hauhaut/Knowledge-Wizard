const { test } = require("node:test");
const assert = require("node:assert/strict");
const src = require("../src.cjs");
const { openPage, openPanel } = require("./harness.cjs");

// "Open on page" injects injHighlightPassage into the source tab with the pattern quotePattern builds from the matched passage
async function highlight(t, quote) {
  const page = await openPage(t, "/tests/fixtures/pages/highlight.html");
  await page.addScriptTag({ content: "const onRendered = () => {};" }); // evidence.js registers its citation pass with the renderer, which this page does not have
  await page.addScriptTag({ path: src("passages.js") });
  await page.addScriptTag({ path: src("evidence.js") });
  const found = await page.evaluate(quote => injHighlightPassage(quotePattern(quote)), quote);
  return { found, selected: await page.evaluate(() => getSelection().toString()) };
}
const flat = text => text.replace(/\s+/g, " ").trim();

for (const [name, quote, shown] of [
  ["bold, emphasis, links and code inside one paragraph", "The server supports 250000 tokens per request. Concurrent requests share the available cache and retry.limit stays at 4.", "The server supports 250000 tokens per request[1]. Concurrent requests share the available cache and retry.limit stays at 4."],
  ["the Markdown the model read, with its markup", "The server **supports 250000 tokens** per request. Concurrent requests *share* the [available cache](https://example.test/cache) and `retry.limit` stays at 4.", "The server supports 250000 tokens per request[1]. Concurrent requests share the available cache and retry.limit stays at 4."],
  ["a footnote marker between the quoted words", "per request. Concurrent requests share", "per request[1]. Concurrent requests share"],
  ["line breaks inside a paragraph", "First line of the poem second line of the poem third line.", "First line of the poem second line of the poem third line."],
  ["a heading that browsers lay out as its own block", "Intro text A small heading Tail text after the heading", "Intro text A small heading Tail text after the heading"],
  ["spans the stylesheet lays out as blocks", "Orders today 1,284 +4.2% vs yesterday", "Orders today 1,284 +4.2% vs yesterday"],
  ["list items", "first list item second list item", "first list item second list item"],
  ["table cells", "Alice 42", "Alice 42"],
]) test("Open on page selects a passage across " + name, async t => {
  const { found, selected } = await highlight(t, quote);
  assert.equal(found, true);
  assert.equal(flat(selected), shown);
});

test("Open on page does not select text the page hides or text it does not contain", async t => {
  assert.equal((await highlight(t, "The hidden sentence is not visible.")).found, false);
  assert.equal((await highlight(t, "A sentence nobody wrote")).found, false);
});

test("Open on page selects the first occurrence of a repeated sentence", async t => {
  const { selected } = await highlight(t, "The same sentence appears once");
  assert.equal(selected, "The same sentence appears once");
});

test("a citation of Markdown text hands the page the plain words, not the link addresses or marks", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    workspace.sources = [{ id: "s", ref: "S1", title: "Doc", url: testTabs[0].url, status: "loaded", kind: "article",
      text: "Intro.\n\nThe server **supports 250000 tokens** per request, see the [retry guide](https://docs.example/a/very/long/path/" + "x".repeat(300) + " \"Retries\") for the details.\n\n" + "Later words. ".repeat(40) }];
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), "“The server supports 250000 tokens per request, see the retry guide for the details.” [S1]");
  });
  await page.locator(".citation").click();
  assert.equal(await page.locator("#passageKind").textContent(), "Matched passage");
  assert.equal(await page.locator("#evidencePassage mark").textContent(), "The server **supports 250000 tokens** per request, see the [retry guide](https://docs.example/a/very/long/path/" + "x".repeat(300) + " \"Retries\") for the details.");
  assert.equal(await page.evaluate(() => evidenceMatch.anchor), "The server supports 250000 tokens per request, see the retry guide for the details.");
});
