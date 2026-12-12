const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

// Two sources that both state the claim, and an answer that renders `markdown` over them
async function answer(t, markdown) {
  const page = await openPanel(t);
  await page.evaluate(markdown => {
    workspace.sources = [
      { id: "a", ref: "S1", title: "Annual report", url: testTabs[0].url, status: "loaded", kind: "article", text: "Intro.\nRevenue grew 12% in 2025 according to the filing.\nOutlook." },
      { id: "b", ref: "S2", title: "Press release", url: testTabs[1].url, status: "loaded", kind: "article", text: "Headline.\nRevenue grew 12% in 2025 per management.\nQuotes." },
    ];
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), markdown);
  }, markdown);
  return page;
}

// "[S1], [S2]" put "," in the search box and highlighted a comma: a fragment
// between two citations that has no letters or digits is punctuation, so the citation falls back to the statement before it.
for (const [name, between] of [["a comma", ", "], ["a semicolon", "; "], ["a dot between spaces", " · "], ["nothing", ""], ["and", " and "], ["or", " or "]])
  test(`a second citation after ${name} searches for the statement, not for the separator`, async t => {
    const page = await answer(t, `Revenue grew 12% in 2025 [S1]${between}[S2]`);
    assert.equal(await page.locator(".citation").count(), 2);
    await page.locator(".citation").nth(1).click();
    assert.equal(await page.locator("#sourceSearch").inputValue(), "Revenue grew 12% in 2025");
    assert.equal(await page.locator("#citedClaim").textContent(), "Revenue grew 12% in 2025");
    assert.equal(await page.locator("#passageKind").textContent(), "Matched passage");
    assert.equal(await page.locator("#evidencePassage mark").textContent(), "Revenue grew 12% in 2025");
    assert.equal(await page.locator("#sourceSelect").inputValue(), "b", "the second citation opens the second source");
  });

// glm-5.3-flash on Z.AI, in a live run (2026-12-01): the same prompt that asks for [S1] answered with (S1) in about one run
// of three. A parenthesized reference to a source in this workspace is the same citation; text that only looks like one is not.
test("a citation the model wrote in parentheses, (S1), becomes the same citation button", async t => {
  const page = await answer(t, "**Advertised (S1):** Revenue grew 12% in 2025 (S1). Management agrees (S2 p1) and (S3) is not a source.");
  assert.deepEqual(await page.locator(".citation").allTextContents(), ["(S1)", "(S1)"]);
  await page.locator(".citation").nth(1).click();
  assert.equal(await page.locator("#sourceSearch").inputValue(), "Revenue grew 12% in 2025");
  assert.equal(await page.locator("#sourceSelect").inputValue(), "a");
  assert.match(await page.locator("#sumBody").textContent(), /\(S2 p1\) and \(S3\) is not a source/, "page refs on a source without pages and unknown refs stay text");
});

test("a word between citations that is a real statement stays the statement", async t => {
  const page = await answer(t, "Revenue grew 12% in 2025 [S1] Press release says the same: revenue grew 12% [S2]");
  await page.locator(".citation").nth(1).click();
  assert.equal(await page.locator("#sourceSearch").inputValue(), "Press release says the same: revenue grew 12%");
});
