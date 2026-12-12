// A citation that names several pages, slides or chapters ([S1 p1, p4], [S1 p1–p3], [S3 ch2–ch3]) is one citation, checked against
// all the parts it names; a page, slide or chapter the request did not carry is ✗ "not sent", and one the cut runs through is checked
// against what was sent of it. Expected marks are worked by hand in the comments from the sources below, laid out as pdfParse and
// the deck and book readers lay out theirs: each part's text, a blank line between.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const paged = (texts, fields) => { let at = 0; return { text: texts.join("\n\n"), pages: texts.map((text, i) => { const p = { number: i + 1, start: at, text }; at += text.length + 2; return p; }), totalPages: texts.length, status: "loaded", prepared: true, ...fields }; };
// pages at 0-55, 57-132, 134-203 and 205-281
const TIDES = paged(["Tides rise and fall twice a day along the harbour wall.", "The Sun pulls on the sea too. Its pull is about half as strong as the Moon.",
  "Spring tides follow the new and the full Moon, when the pulls add up.", "Neap tides follow the quarter Moons, when the pulls work against each other."],
{ id: "tides", ref: "S1", title: "Tides paper", kind: "pdf", url: "https://example.test/tides.pdf", pagesRead: 4 });
// slides at 0-46, 48-95 and 97-146
const DECK = paged(["## Slide 1: Plan\n\nShip the new ferry in March.", "## Slide 2: Costs\n\nFuel costs 2,350,000 a year.", "## Slide 3: Crew\n\nNine crew sail on each crossing."],
  { id: "deck", ref: "S2", title: "Ferry plan", kind: "slides", format: "pptx", pageUnit: "s" });
const BOOK = paged(["# Chapter 1: The light\n\nThe keeper climbs the tower at dusk and lights the lamp.", "# Chapter 2: The storm\n\nA storm drives the trawler Halcyon onto the north reef, and the keeper rows out with two lanterns.",
  "# Chapter 3: The rescue\n\nSeven fishermen are brought ashore before dawn."], { id: "book", ref: "S3", title: "The Rock Light", kind: "book", format: "epub", pageUnit: "ch" });

// the answer `markdown` to a question over `sources`, sent whole or within a workspace limit of `chars`, once its citations are checked
async function ask(page, markdown, sources = [TIDES, DECK, BOOK], chars = 1000000) {
  return page.evaluate(async ({ markdown, sources, chars }) => {
    await saveCfg({ workspaceChars: chars });
    testAnswers.push(markdown);
    newWorkspace(false); workspace.sources = sources; renderWorkspace(); selectReader("summary");
    document.getElementById("chatInput").value = "What do they say?"; await sendFollowUp();
    const last = [...document.querySelectorAll(".chat-a")].at(-1), cited = () => [...last.querySelectorAll(".citation")].filter(b => b.kwCite);
    while (cited().some(b => !b.kwChecked)) await new Promise(r => setTimeout(r, 10));
    return { cites: cited().map(b => [b.textContent, b.dataset.check || null, b.getAttribute("aria-label")]), info: [...last.querySelectorAll(".answer-read, .cite-summary")].map(e => e.textContent),
      read: conversationTurns.at(-1).read };
  }, { markdown, sources, chars });
}
const MATCHED = "Its words and figures are in the cited text", FEW = "Few of its words are in the cited text";

test("a citation of several pages, slides or chapters is one button, as written, checked against all the parts it names", async t => {
  const page = await openPanel(t);
  const { cites, info } = await ask(page, [
    // neap, tide, follow, quarter, moon: all on page 4
    "- Neap tides follow the quarter Moons [S1 p1, p4]",
    // tide, rise, twice, day on page 1, spring and add on page 3
    "- Tides rise twice a day, and spring tides add up [S1 p1–p3]",
    "- The Sun pulls on the sea [S1 pp. 2-3]",
    "- Ship the new ferry in March [S2 s1, s3]",
    // keeper, rows, two, lantern: chapter 2
    "- The keeper rows out with two lanterns [S3 ch2–ch3]",
    // lunch, served, roof, noon: on neither page
    "- Lunch is served on the roof at noon [S1 p1, p4]",
    "- Spring tides follow the full Moon (S1 p2, p3)",
  ].join("\n"));
  assert.deepEqual(cites, [
    ["[S1 p1, p4]", "matched", `Inspect Tides paper, pages 1 and 4. ${MATCHED}`], ["[S1 p1–p3]", "matched", `Inspect Tides paper, pages 1, 2 and 3. ${MATCHED}`],
    ["[S1 pp. 2-3]", "matched", `Inspect Tides paper, pages 2 and 3. ${MATCHED}`], ["[S2 s1, s3]", "matched", `Inspect Ferry plan, slides 1 and 3. ${MATCHED}`],
    ["[S3 ch2–ch3]", "matched", `Inspect The Rock Light, chapters 2 and 3. ${MATCHED}`], ["[S1 p1, p4]", "unmatched", `Inspect Tides paper, pages 1 and 4. ${FEW}`],
    ["(S1 p2, p3)", "matched", `Inspect Tides paper, pages 2 and 3. ${MATCHED}`]]);
  assert.deepEqual(info, ["Citations: ✓ 6 match · ✗ 1 not found"]);
});

test("its preview shows the passage of the part that holds it, and it opens that part, or the first it names", async t => {
  const page = await openPanel(t);
  await ask(page, ["- Neap tides follow the quarter Moons [S1 p1, p4]", "- Lunch is served on the roof at noon [S1 p1, p4]", "- The keeper rows out with two lanterns [S3 ch2–ch3]"].join("\n"));
  const citation = i => page.locator(".chat-a .citation").nth(i);
  await citation(0).hover();
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-verdict")?.textContent === "✓ Its words and figures are in the cited text · [S1 p4] Tides paper");
  // page 4 alone, not the end of page 1 before it in the text checked
  assert.deepEqual(await page.evaluate(() => [$("quotePreview").querySelector(".quote-passage").textContent, $("quotePreview").querySelector("mark").textContent]),
    [TIDES.pages[3].text, "Neap tides follow the quarter Moons"]);
  const open = async i => { await page.locator("#tabSummary").click(); await citation(i).click(); await page.locator("#evidenceTitle").waitFor(); return page.evaluate(() => [$("evidenceTitle").textContent, $("sourceText").textContent]); };
  assert.deepEqual(await open(0), ["[S1] Tides paper · Page 4", TIDES.pages[3].text]);
  assert.deepEqual(await open(1), ["[S1] Tides paper · Page 1", TIDES.pages[0].text]);
  assert.deepEqual(await open(2), ["[S3] The Rock Light · Chapter 2", BOOK.pages[1].text]);
});

test("a list or a range that names a part its source does not have, or in another unit, stays text, as a single such part does", async t => {
  const page = await openPanel(t);
  const forms = ["[S1 p4, p9]", "[S1 p3–p9]", "[S1 p0, p2]", "[S1 p3-p1]", "[S1 p1, s2]", "[S1 p1-2-3]", "[S2 s2, s8]", "[S2 p1, p2]", "[S3 ch2, ch4]", "[S9 p1, p2]"];
  await ask(page, forms.map(form => `- Not a citation ${form}`).join("\n"));
  assert.equal(await page.locator(".chat-a .citation").count(), 0);
  assert.deepEqual(await page.locator(".chat-a li").allTextContents(), forms.map(form => `Not a citation ${form}`));
});

// A workspace limit of 85 characters carries page 1 and the first 28 characters of page 2, "The Sun pulls on the sea too" (57-85);
// of the deck (97: where slide 3 starts) slides 1 and 2; of the book (where chapter 3 starts) chapters 1 and 2.
test("a page, slide or chapter the request did not carry is ✗ not sent, and one it cut is checked against what it carried", async t => {
  const page = await openPanel(t);
  const pdf = await ask(page, [
    "- Tides rise and fall twice a day [S1 p1]",
    "- The Sun pulls on the sea [S1 p2]",
    // half, strong, moon: on page 2, past the cut
    "- It is half as strong as the Moon [S1 p2]",
    "- Spring tides follow the new and the full Moon [S1 p3]",
    "- Neap tides follow the quarter Moons [S1 p3, p4]",
  ].join("\n"), [TIDES], 85);
  assert.deepEqual(pdf, { read: { S1: [[0, 85]] }, info: ["[S1] Read: pages 1–2 of 4; page 2 in part", "Citations: ✓ 2 match · ✗ 3 not found"], cites: [
    ["[S1 p1]", "matched", `Inspect Tides paper, page 1. ${MATCHED}`], ["[S1 p2]", "matched", `Inspect Tides paper, page 2. ${MATCHED}`], ["[S1 p2]", "unmatched", `Inspect Tides paper, page 2. ${FEW}`],
    ["[S1 p3]", "unsent page", "Inspect Tides paper, page 3. The cited page was not sent to the model"], ["[S1 p3, p4]", "unsent pages", "Inspect Tides paper, pages 3 and 4. The cited pages were not sent to the model"]] });
  const unsent = page.locator(".chat-a .citation").nth(3);
  assert.equal(await unsent.evaluate(b => getComputedStyle(b, "::after").content), '"✗"');
  await unsent.hover();
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-verdict")?.textContent === "✗ The cited page was not sent to the model · [S1 p3] Tides paper");
  assert.equal(await page.locator("#quotePreview .quote-passage").textContent(), "The cited text is not in what the model was sent of the source. Select the citation to read it in Sources.");
  // the cut part of page 2: what the request carried of it is the passage
  await page.locator(".chat-a .citation").nth(1).hover();
  await page.waitForFunction(() => document.querySelector("#quotePreview mark")?.textContent === "The Sun pulls on the sea");
  assert.equal(await page.locator("#quotePreview .quote-passage").textContent(), "The Sun pulls on the sea too");
  const deck = await ask(page, "- Fuel costs 2,350,000 a year [S2 s2]\n- Nine crew sail on each crossing [S2 s3]", [DECK], DECK.pages[2].start);
  assert.deepEqual(deck.cites.map(c => c.slice(1)), [["matched", `Inspect Ferry plan, slide 2. ${MATCHED}`], ["unsent slide", "Inspect Ferry plan, slide 3. The cited slide was not sent to the model"]]);
  assert.deepEqual(deck.info, ["[S2] Read: slides 1–2 of 3", "Citations: ✓ 1 match · ✗ 1 not found"]);
  // chapter 2 was sent and holds keeper, rows, two, lantern: a citation of chapters 2 and 3 is checked against what was sent of them
  const book = await ask(page, "- The keeper rows out with two lanterns [S3 ch2–ch3]\n- Seven fishermen are brought ashore before dawn [S3 ch3]", [BOOK], BOOK.pages[2].start);
  assert.deepEqual(book.cites.map(c => c.slice(1)), [["matched", `Inspect The Rock Light, chapters 2 and 3. ${MATCHED}`], ["unsent chapter", "Inspect The Rock Light, chapter 3. The cited chapter was not sent to the model"]]);
  assert.deepEqual(await page.evaluate(() => ["page", "pages", "slide", "slides", "chapter", "chapters"].map(unit => CHECK_STATES["unsent " + unit].join(" "))), [
    "✗ The cited page was not sent to the model", "✗ The cited pages were not sent to the model", "✗ The cited slide was not sent to the model",
    "✗ The cited slides were not sent to the model", "✗ The cited chapter was not sent to the model", "✗ The cited chapters were not sent to the model"]);
});

// A summary written from the first 85 characters of the PDF, and one made in parts, which read all of it (parts.js)
test("a summary's pages are checked against what its request carried, and those of one made in parts against all of them", async t => {
  const page = await openPanel(t);
  const marks = fields => page.evaluate(async ({ pdf, fields }) => {
    workspace = { id: "ws-summary", multi: true, sources: [{ ...pdf, ...fields, status: "ready", summary: "- Spring tides follow the new and the full Moon [S1 p3]\n- It is half as strong as the Moon [S1 p2]" }] };
    renderWorkspace();
    const cited = () => [...document.querySelectorAll("#sumBody .citation")];
    while (cited().some(b => !b.kwChecked)) await new Promise(r => setTimeout(r, 10));
    return cited().map(b => [b.textContent, b.dataset.check || null]);
  }, { pdf: TIDES, fields });
  assert.deepEqual(await marks({ usedChars: 85 }), [["[S1 p3]", "unsent page"], ["[S1 p2]", "unmatched"]]);
  assert.deepEqual(await marks({ usedChars: 85, partsRead: 2 }), [["[S1 p3]", "matched"], ["[S1 p2]", "matched"]]);
});

for (const scheme of ["light", "dark"]) test(`the preview of several pages and of a page not sent, and the page they open, pass accessibility checks in the ${scheme} theme`, async t => {
  const page = await openPanel(t, { width: 380, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await ask(page, "- Neap tides follow the quarter Moons [S1 p1, p4]\n- Spring tides follow the new and the full Moon [S1 p3]", [TIDES], 85);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const check = async name => {
    assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), [], name);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
  };
  for (const i of [0, 1]) {
    await page.locator(".chat-a .citation").nth(i).hover();
    await page.locator("#quotePreview .quote-verdict").waitFor();
    const box = await page.locator("#quotePreview").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 380, JSON.stringify(box));
    await check("preview " + i);
  }
  await page.locator("#tabSummary").click();
  await page.locator(".chat-a .citation").nth(1).click();
  await page.locator("#evidencePreview").waitFor();
  await check("evidence");
});
