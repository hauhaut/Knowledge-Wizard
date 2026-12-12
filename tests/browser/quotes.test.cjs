// Citation checks: a quoted citation is marked ✓ found, ≈ related only or ✗ not found against the passage it names (the page it names,
// for [S1 p4]); one without a quote is checked by the statement before it, ✓ a passage shares its words and figures, ≈ it states a figure
// the source lacks, ✗ the source holds few of its words. Figures no source holds are marked. The answer's footer sums them up,
// and hovering or focusing a citation shows the passage. The sources are fixtures with known text.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const REPORT = "Home\nNavigation\nThe server supports 250000 tokens per request.\nThe cache is shared by concurrent requests.\nEnd of report.";
const SOURCES = [
  { id: "report", ref: "S1", title: "Capacity report", url: "https://example.test/report", status: "loaded", kind: "article", text: REPORT },
  { id: "memo", ref: "S2", title: "Lunch memo", status: "loaded", kind: "article", text: "Unrelated memo about lunch.\nNothing about capacity here." },
  { id: "paper", ref: "S3", title: "Tides paper", status: "loaded", kind: "pdf", totalPages: 3, text: "Page one is about tides.\n\nPage two is about the Sun.\n\nThe Moon pulls the oceans twice a day.",
    pages: [{ number: 1, start: 0, text: "Page one is about tides." }, { number: 2, start: 26, text: "Page two is about the Sun." }, { number: 3, start: 54, text: "The Moon pulls the oceans twice a day." }] },
];
const FOUND = "“The server supports 250000 tokens per request.” [S1]", RELATED = "“Concurrent requests share the cache.” [S1]", MISSING = "“Nobody ever wrote this sentence.” [S1]";

// the answer `markdown` rendered over the fixture sources, as the answer to a question so its footer is built too
async function answered(t, markdown, options) {
  const page = await openPanel(t, options);
  await page.evaluate(async ({ sources, markdown }) => {
    const harness = window.fetch;
    window.fetch = async (url, init = {}) => String(url).endsWith("/v1/chat/completions")
      ? new Response("data: " + JSON.stringify({ choices: [{ delta: { content: markdown }, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n") : harness(url, init);
    workspace.sources = sources; renderWorkspace(); selectReader("summary");
    document.getElementById("chatInput").value = "What does it say?"; await sendFollowUp();
  }, { sources: SOURCES, markdown });
  return page;
}
const marks = page => page.locator(".chat-a .citation").evaluateAll(buttons => buttons.map(b => b.dataset.check || null));

test("quoted citations are marked found, related only or not found, and one without a quote by the statement before it", async t => {
  const page = await answered(t, `${FOUND} ${RELATED} ${MISSING} Each request may carry 250,000 tokens [S1]. Up from March [S1].`);
  assert.deepEqual(await marks(page), ["found", "related", "missing", "matched", null], "the last statement has one word that carries content");
  const glyphs = await page.locator(".chat-a .citation").evaluateAll(b => b.map(x => getComputedStyle(x, "::after").content));
  assert.deepEqual(glyphs.slice(0, 4), ['"✓"', '"≈"', '"✗"', '"✓"']);
  assert.ok(["none", "normal"].includes(glyphs[4]), "no glyph on a citation that is not checked: " + glyphs[4]);
  assert.equal(await page.locator(".chat-a .citation").first().getAttribute("aria-label"), "Inspect Capacity report. Quote found");
  assert.equal(await page.locator(".chat-a .citation").nth(1).getAttribute("aria-label"), "Inspect Capacity report. Quote matched loosely: only a related passage");
  assert.equal(await page.locator(".chat-a .citation").nth(2).getAttribute("aria-label"), "Inspect Capacity report. Quote not found");
  assert.equal(await page.locator(".chat-a .citation").nth(3).getAttribute("aria-label"), "Inspect Capacity report. Its words and figures are in the cited text");
  assert.equal(await page.locator(".chat-a .citation").nth(4).getAttribute("aria-label"), "Inspect Capacity report");
});

test("the mark is a question about the cited source: the same quote can be found in one and missing in another", async t => {
  const page = await answered(t, "“The server supports 250000 tokens per request.” [S1], [S2]");
  assert.deepEqual(await marks(page), ["found", "missing"]);
});

test("a page citation checks that page only", async t => {
  const quote = "“The Moon pulls the oceans twice a day.”";
  const page = await answered(t, `${quote} [S3 p3] ${quote} [S3 p2] ${quote} [S3 p1]`);
  assert.deepEqual(await marks(page), ["found", "missing", "missing"], "the words are on page 3 only");
});

test("a source without text for the cited page is not marked either way", async t => {
  const page = await openPanel(t);
  await page.evaluate(async sources => {
    workspace.sources = [{ ...sources[2], pages: [{ number: 1, start: 0, text: "Page one is about tides." }], text: "Page one is about tides." }, { ...sources[0], id: "scan", ref: "S4", title: "Scan", text: "", image: { url: "data:image/png;base64,AA", width: 1, height: 1 }, kind: "capture" }];
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), "“The Moon pulls the oceans twice a day.” [S3 p3] “Anything quoted from the picture.” [S4]", { final: true });
  }, SOURCES);
  assert.deepEqual(await page.locator("#sumBody .citation").evaluateAll(b => b.map(x => x.dataset.check || null)), [null, null]);
});

test("the footer sums up the checks, and says it is still checking until they are done", async t => {
  const page = await answered(t, `${FOUND} ${FOUND} ${RELATED} ${MISSING}`);
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 2 match · ≈ 1 partly · ✗ 1 not found");
  assert.equal(await page.locator(".chat-a .cite-summary").getAttribute("aria-label"), "Citation check: 2 match their source, 1 match partly, 1 not found in their source");
  const plain = await answered(t, "A reply that cites nothing, with 250000 in it.");
  assert.equal(await plain.locator(".chat-a .cite-summary").count(), 0, "an answer without a citation is not checked, its figures included");
});

test("the summary comes back with the footer when a conversation is restored, and the marks with the citations", async t => {
  const page = await answered(t, `${FOUND} ${MISSING}`);
  await page.reload();
  await page.waitForFunction(() => conversationTurns.length === 1 && document.querySelector(".chat-a .answer-info"));
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 1 match · ✗ 1 not found");
  assert.deepEqual(await marks(page), ["found", "missing"]);
});

test("a statement is checked against the words and figures of what it cites, and the preview names a figure the source lacks", async t => {
  const page = await answered(t, "The server takes 250,000 tokens per request [S1]. The server takes 400,000 tokens per request [S1]. Lunch is served at noon on the roof [S1].");
  assert.deepEqual(await marks(page), ["matched", "figures", "unmatched"]);
  assert.equal(await page.locator(".chat-a .citation").nth(1).getAttribute("aria-label"), "Inspect Capacity report. Figures the cited text does not state: 400,000");
  await page.locator(".chat-a .citation").nth(1).hover();
  const preview = page.locator("#quotePreview");
  await preview.waitFor();
  assert.equal(await preview.locator(".quote-verdict").textContent(), "≈ Figures the cited text does not state: 400,000 · [S1] Capacity report");
  assert.match(await preview.locator("mark").textContent(), /^The server supports 250000 tokens per request\./, "the passage that shares its words");
  // moving off the citation closes its preview, which may lie over the next citation where the line wraps
  await page.locator(".chat-q").hover();
  await preview.waitFor({ state: "hidden" });
  await page.locator(".chat-a .citation").nth(2).hover();
  await page.waitForFunction(() => document.querySelector(".quote-verdict")?.textContent.startsWith("✗"));
  assert.match(await preview.locator(".quote-passage").textContent(), /^No one passage of this source holds most of the statement's words/);
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 1 match · ≈ 1 partly · ✗ 1 not found · 1 figure in no source", "400,000 is in no source either");
});

test("figures no source holds are marked, and one a source holds, a lone digit and a card's are not", async t => {
  const page = await answered(t, "The cache is shared [S1].\n\nThe limit stays at 250,000 tokens. Throughput rose 41% to 12,400 a second in 3 steps.\n\n- Memory fell to 9.1 GB\n- The server supports 250000 tokens per request [S1]\n\n```visual\n" +
    JSON.stringify({ blocks: [{ type: "stats", items: [{ label: "Users", value: "1,200" }] }] }) + "\n```");
  const marked = await page.evaluate(() => [...CSS.highlights.get("unsourced")].map(r => r.toString()));
  assert.deepEqual(marked, ["41", "12,400", "9.1"]);
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 2 match · 3 figures in no source");
  assert.equal(await page.locator(".chat-a .cite-summary").getAttribute("aria-label"), "Citation check: 2 match their source, 3 figures in no source");
  const decoration = await page.evaluate(() => getComputedStyle(document.querySelector(".chat-a p"), "::highlight(unsourced)").textDecorationStyle);
  assert.equal(decoration, "dotted");
  await page.evaluate(() => deleteTurn(conversationTurns[0]));
  assert.equal(await page.evaluate(() => { markUnsourced(document.createElement("div")); return [...CSS.highlights.get("unsourced")].length; }), 0, "the marks go with their answer");
});

test("hovering a citation shows the verdict and the passage with the quoted words marked, and moving away closes it", async t => {
  const page = await answered(t, `${FOUND} ${MISSING}`);
  const preview = page.locator("#quotePreview");
  await page.locator(".chat-a .citation").first().hover();
  await preview.waitFor();
  assert.equal(await preview.locator(".quote-verdict").textContent(), "✓ Quote found · [S1] Capacity report");
  assert.equal(await preview.locator("mark").textContent(), "The server supports 250000 tokens per request.");
  assert.match(await preview.locator(".quote-passage").textContent(), /^Home\s+Navigation\s+The server supports 250000 tokens per request\.\s+The cache is shared/);
  assert.equal(await page.locator(".chat-a .citation").first().getAttribute("aria-describedby"), "quotePreview");
  await page.locator(".chat-q").first().hover();
  await preview.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".chat-a .citation").first().getAttribute("aria-describedby"), null);
  await page.locator(".chat-a .citation").nth(1).hover();
  await preview.waitFor();
  assert.equal(await preview.locator(".quote-verdict").textContent(), "✗ Quote not found · [S1] Capacity report");
  assert.match(await preview.locator(".quote-passage").textContent(), /^No passage in this source has these words/);
});

test("focusing a citation with the keyboard shows the same preview, a related one marks the whole related passage, and Escape closes it", async t => {
  const page = await answered(t, `${RELATED}`);
  await page.locator(".chat-a .citation").focus();
  const preview = page.locator("#quotePreview");
  await preview.waitFor();
  assert.equal(await preview.locator(".quote-verdict").textContent(), "≈ Quote matched loosely: only a related passage · [S1] Capacity report");
  assert.match(await preview.locator("mark").textContent(), /^The cache is shared by concurrent requests\./);
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement.className), "citation", "focus stays on the citation");
});

test("the preview stays while the pointer is on it and opens inside the panel at every width", async t => {
  for (const width of [320, 380]) {
    const page = await answered(t, `${FOUND}`, { width });
    await page.locator(".chat-a .citation").hover();
    const preview = page.locator("#quotePreview");
    await preview.waitFor();
    const box = await preview.boundingBox(), citation = await page.locator(".chat-a .citation").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width, `${width}px: ${JSON.stringify(box)}`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(400);
    assert.equal(await preview.isVisible(), true, "the pointer moved onto the preview");
    assert.ok(box.y >= citation.y + citation.height || box.y + box.height <= citation.y, "it does not cover the citation");
  }
});

test("selecting a marked citation still opens the passage in Sources", async t => {
  const page = await answered(t, `${FOUND}`);
  await page.locator(".chat-a .citation").click();
  assert.equal(await page.locator("#passageKind").textContent(), "Matched passage");
  assert.equal(await page.locator("#evidencePassage mark").textContent(), "The server supports 250000 tokens per request.");
  assert.equal(await page.locator("#quotePreview").isVisible(), false, "the preview does not follow it");
});

test("the marks are not part of copied or exported text", async t => {
  const page = await answered(t, `${FOUND} ${MISSING}`);
  const html = await page.evaluate(async () => [await exportClone(conversationRoot(), true), await exportClone(document.querySelector(".chat-a"), false)]);
  for (const text of html) { assert.doesNotMatch(text, /✓|✗|≈|Quote|found/); assert.match(text, /\[S1\]/); }
});

test("a megabyte of source text is checked without freezing the panel", async t => {
  const page = await openPanel(t);
  const quotes = await page.evaluate(async () => {
    const text = Array.from({ length: 12000 }, (_, i) => `Sentence ${i} is about the water in section ${i % 97}, with **bold** words and a [link](https://x.example/${i}) in it.`).join("\n").slice(0, 1000000);
    workspace.sources = [{ id: "big", ref: "S1", title: "Big", status: "loaded", kind: "article", text }];
    renderWorkspace(); selectReader("summary");
    let longest = 0, last = performance.now();
    const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5);
    const md = Array.from({ length: 12 }, (_, i) => i % 3 === 2 ? `“Nobody ever wrote invented sentence number ${i} about the moon.” [S1]` : `“Sentence ${i * 700} is about the water in section ${(i * 700) % 97}, with bold words and a link in it.” [S1]`).join(" ");
    const started = performance.now();
    renderInto(document.getElementById("sumBody"), md, { final: true });
    while ([...document.querySelectorAll("#sumBody .citation")].some(b => !b.dataset.check)) await new Promise(r => setTimeout(r, 5));
    clearInterval(ticker);
    return { longest, total: performance.now() - started, marks: [...document.querySelectorAll("#sumBody .citation")].map(b => b.dataset.check) };
  });
  assert.equal(quotes.marks.length, 12);
  assert.deepEqual([...new Set(quotes.marks)].sort(), ["found", "missing"]);
  if (process.env.TEST_BUDGETS) assert.ok(quotes.longest < 500, `the panel went ${quotes.longest.toFixed(0)} ms without answering a timer; the checks took ${quotes.total.toFixed(0)} ms`);
});

// the marks of the citations in #sumBody once each is checked, the longest the panel went without answering a timer meanwhile, and the
// count of figures in no source
async function checkedIn(page, md) {
  return page.evaluate(async md => {
    const el = document.getElementById("sumBody");
    let longest = 0, last = performance.now();
    const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5);
    renderInto(el, md, { final: true });
    for (let i = 0; i < 1000 && [...el.querySelectorAll(".citation")].some(b => !b.kwChecked); i++) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 20));
    clearInterval(ticker);
    return { marks: [...el.querySelectorAll(".citation")].map(b => b.dataset.check || null), longest: Math.round(longest), unsourced: el.kwUnsourced };
  }, md);
}

// A quoted passage of a thousand words made a pattern the browser refuses to build: the check threw, and the citations after it were never
// checked. A quote is checked by its first 300 characters, and the check goes on.
test("a quote of a thousand words is marked not found, and the citations after it are checked", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { workspace.sources = [{ id: "r", ref: "S1", title: "Report", status: "loaded", kind: "article", text: "A short claim about the report.\nAnother claim with figures 42 and 99." }]; });
  const words = Array.from({ length: 1300 }, (_, i) => "word" + i).join(" ");
  const { marks } = await checkedIn(page, `A short claim about the report [S1].\n\nAs the report says, “${words}” [S1].\n\nAnother claim with figures 42 and 99 [S1].`);
  assert.deepEqual(marks, ["matched", "missing", "matched"]);
});

// A source of a million characters that repeats a quote's opening everywhere made one check take seconds, at import and at every start
test("a quote built to match a million-character source everywhere does not hold the panel", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { workspace.sources = [{ id: "a", ref: "S1", title: "Letters", status: "loaded", kind: "article", text: "a ".repeat(500000) }]; });
  // The gap is measured on the wall's clock, and the other test files' browsers and whatever else this machine runs only ever add to
  // it: three answers are checked, each quote ending in a letter of its own so none is answered from memory, and the limit is for the
  // one they disturbed least.
  const results = [];
  for (const end of "bcd") results.push(await checkedIn(page, Array.from({ length: 3 }, () => `“${"a ".repeat(149)}${end}” [S1]`).join(" ")));
  const longest = Math.min(...results.map(r => r.longest));
  for (const { marks, unsourced } of results) assert.deepEqual({ marks, unsourced }, { marks: ["missing", "missing", "missing"], unsourced: 0 });
  if (process.env.TEST_BUDGETS) assert.ok(longest < 500, `the longest gap of each answer: ${results.map(r => r.longest).join(", ")} ms`);
});

// A recapture keeps the source and, on a dashboard of fixed format, the length of its text: what was checked against the old text is
// checked again against the new one
test("after the cited text changes at the same length, citations are checked against the new text", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { workspace.sources = [{ id: "dash", ref: "S1", title: "Dashboard", status: "loaded", kind: "capture", text: "Dashboard value: 42. Temperature: 21 degrees. Status: running fine." }]; });
  const old = "The dashboard value is 42 [S1]. “Dashboard value: 42.” [S1]", now = "The dashboard value is 57 [S1]. “Dashboard value: 57.” [S1]";
  const before = await checkedIn(page, old);
  await page.evaluate(() => { workspace.sources[0].text = workspace.sources[0].text.replace("42", "57"); });
  const after = [await checkedIn(page, old), await checkedIn(page, now)];
  // the old answer names 42 twice, which the new text no longer holds
  assert.deepEqual([before, ...after].map(({ marks, unsourced }) => [marks, unsourced]), [[["matched", "found"], 0], [["figures", "missing"], 2], [["matched", "found"], 0]]);
});

// What markUnsourced looks for, the figures of every source, was read for all sources in one task: 20 million characters of sources held
// the panel for a second at the first cited answer. They are read a source at a time, and an answer whose citations name only pictures still
// gets its count of figures in no source in the footer.
test("the first cited answer over many large sources does not hold the panel, and its footer still counts the figures in no source", async t => {
  const page = await openPanel(t);
  // a picture, then 80 logs of 240,000 characters each
  await page.evaluate(() => {
    const text = "The kiln number 7 reaches cone 8 in about 3 hours and holds it for 20 minutes. ".repeat(3000);
    window.bigSources = () => [{ id: "shot", ref: "S1", title: "Chart", status: "loaded", kind: "capture", text: "", image: { url: "data:image/png;base64,AA", width: 1, height: 1 } },
      ...Array.from({ length: 80 }, (_, i) => ({ id: "log" + i, ref: "S" + (i + 2), title: "Log " + i, status: "loaded", kind: "article", text: text + i }))];
    workspace.sources = bigSources();
  });
  const first = await checkedIn(page, "The kiln reaches cone 8 in 3 hours with 12345 pieces [S2].");
  assert.deepEqual({ ...first, longest: first.longest < 400 }, { marks: ["figures"], longest: true, unsourced: 1 }, `longest ${first.longest} ms`);
  const answer = await page.evaluate(async () => {
    newWorkspace(false);
    workspace.sources = bigSources(); renderWorkspace(); selectReader("summary");
    const harness = window.fetch;
    window.fetch = async (url, init = {}) => String(url).endsWith("/v1/chat/completions")
      ? new Response("data: " + JSON.stringify({ choices: [{ delta: { content: "The chart shows 12345 units [S1]." }, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n") : harness(url, init);
    document.getElementById("chatInput").value = "What does the chart show?";
    await sendFollowUp();
    for (let i = 0; i < 400 && !document.querySelector(".chat-a .cite-summary:not([hidden])"); i++) await new Promise(r => setTimeout(r, 10));
    return document.querySelector(".chat-a .cite-summary")?.textContent ?? "no summary";
  });
  assert.equal(answer, "Citations: 1 figure in no source");
});

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1280, "light"], [1280, "dark"]]) test(`marked citations, the footer line and the preview fit ${width}px in the ${scheme} theme and pass accessibility checks`, async t => {
  const page = await answered(t, `Water rises twice a day. ${FOUND} The cache is shared. ${RELATED} An invented line. ${MISSING}`, { width, height: width === 380 ? 780 : 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await page.locator(".chat-a .citation").nth(1).hover();
  await page.locator("#quotePreview").waitFor();
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/quotes-${width}-${scheme}.png` });
});
