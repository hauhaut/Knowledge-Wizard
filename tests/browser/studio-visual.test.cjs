const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { openPanel } = require("./harness.cjs");

// What a model answers (hand-written): labels with the characters Mermaid's grammar cannot take in them, to be taken out
const MAP = JSON.stringify({ title: "Tides", branches: [
  { label: "Causes", children: [{ label: "Moon (gravity)", children: ["Pull", "Near side"] }, { label: "Sun", children: [] }] },
  { label: "Effects [local]", children: [{ label: "Range", children: ["Spring", "Neap"] }] },
] });
const TIMELINE = JSON.stringify({ title: "Tides: a history", events: [{ when: "1687", what: "Newton explains tides: gravity" }, { when: "1738", what: "Bernoulli models them" }, { when: "12:30", what: "Noon; #high" }] });
const SLIDES = JSON.stringify({ title: "Tides", slides: [
  { title: "Title", bullets: [], visual: "Photo of a bay" },
  { title: "Causes", bullets: ["Moon pull [S1]", "Sun pull"], visual: "Diagram of the three bodies" },
  { title: "Summary", bullets: ["Two high tides a day"], visual: "" },
] });
const idle = page => page.waitForFunction(() => !document.getElementById("btnSend").disabled && !document.getElementById("btnStop").offsetParent);
const open = async (t, kind, options) => {
  const page = await openPanel(t, options);
  await page.locator("#tabStudio").click();
  await page.locator("#studioKinds button", { hasText: kind }).click();
  return page;
};
const make = async (page, answer, focus = "") => {
  await page.evaluate(answer => { testAnswers.push(answer); }, answer);
  await page.locator("#studioFocus").fill(focus);
  await page.locator("#btnStudioMake").click();
  await idle(page);
};
const drawn = page => page.locator(".studio-result .diagram[data-state=ready] svg").first().waitFor({ timeout: 20000 });
const texts = page => page.locator(".studio-result .diagram svg").first().evaluate(svg => [...svg.querySelectorAll("text, tspan, p, span")].map(n => n.textContent.trim()).filter(Boolean));

test("the mind map has no count or columns, is asked for as a tree three levels deep, and is an outline that opens and closes", async t => {
  const page = await open(t, "Mind map");
  assert.deepEqual([await page.locator("#studioCountLabel").isVisible(), await page.locator("#studioColumnsLabel").isVisible()], [false, false]);
  await make(page, MAP, "the causes");
  const body = await page.evaluate(() => testRequests[0].body);
  const sent = body.messages.at(-1).content;
  assert.ok(sent.startsWith("Make a mind map of the sources: a title of one to four words, 4 to 7 branches"), sent.slice(0, 100));
  assert.ok(sent.includes("Focus on: the causes.\n\nReply with only JSON"));
  assert.deepEqual(body.response_format.json_schema.schema.properties.branches.items.properties.children.items.properties.children, { type: "array", items: { type: "string" } }, "no recursion: a schema every server takes");
  assert.equal(await page.locator(".studio-result h2").textContent(), "Mind map · Tides");
  // the outline: the title as its root, the branches, their children and their notes, as written (Mermaid's characters are no trouble here)
  const tree = page.locator(".studio-result [role=tree]");
  assert.equal(await page.locator(".studio-result .vis-tree-root").textContent(), "Tides");
  assert.deepEqual(await tree.locator("[role=treeitem]").evaluateAll(n => n.map(li => li.getAttribute("aria-level") + " " + li.querySelector(".vis-node-title").textContent)),
    ["1 Causes", "2 Moon (gravity)", "3 Pull", "3 Near side", "2 Sun", "1 Effects [local]", "2 Range", "3 Spring", "3 Neap"]);
  await tree.getByRole("treeitem", { name: "Causes" }).locator(":scope > .vis-limb").click();
  assert.equal(await tree.getByRole("treeitem", { name: "Causes" }).getAttribute("aria-expanded"), "false");
  // as a flashcard stays turned over, the outline is as it was left after a visit to another tab
  await page.locator("#tabSummary").click();
  await page.locator("#tabStudio").click();
  assert.deepEqual([await tree.getByRole("treeitem", { name: "Causes" }).getAttribute("aria-expanded"), await tree.locator("[aria-selected=true]").count()], ["false", 1]);
  // Mermaid's drawing is one press away, and back
  const swap = page.getByRole("button", { name: "Show as diagram" });
  assert.equal(await swap.getAttribute("aria-pressed"), "false");
  await swap.click();
  await drawn(page);
  assert.deepEqual([await swap.getAttribute("aria-pressed"), await tree.isVisible()], ["true", false]);
  const labels = await texts(page);
  for (const label of ["Tides", "Causes", "Moon gravity", "Pull", "Near side", "Sun", "Effects local", "Range", "Spring", "Neap"]) assert.ok(labels.includes(label), label + " in " + JSON.stringify(labels));
  assert.deepEqual(await page.locator(".studio-result .diagram-actions button").allTextContents(), ["View larger", "SVG", "PNG", "Show source"]);
  await page.getByRole("button", { name: "Show source" }).click();
  assert.equal(await page.locator(".studio-result pre").textContent(), "mindmap\n  root((Tides))\n    Causes\n      Moon gravity\n        Pull\n        Near side\n      Sun\n    Effects local\n      Range\n        Spring\n        Neap\n");
  await swap.click();
  assert.deepEqual([await swap.getAttribute("aria-pressed"), await tree.isVisible(), await page.locator(".studio-result .diagram").isVisible()], ["false", true, false]);
});

test("a node of the mind map is asked about in the conversation: the answer's tab opens with the question in the composer, not sent", async t => {
  const page = await open(t, "Mind map");
  await make(page, MAP);
  const sent = await page.evaluate(() => testRequests.length);
  await page.getByRole("treeitem", { name: "Range" }).locator(":scope > .vis-limb").click();
  await page.getByRole("button", { name: "Ask about “Range”" }).click();
  const got = await page.evaluate(() => ({ tab: document.getElementById("tabSummary").getAttribute("aria-selected"), studio: document.getElementById("studioView").hidden, value: document.getElementById("chatInput").value,
    focus: document.activeElement.id, sent: testRequests.length }));
  assert.deepEqual(got, { tab: "true", studio: true, value: "Tell me more about “Range” (in “Effects [local]”).", focus: "chatInput", sent });
});

test("the timeline is drawn with one event for each line, the colons that would split an event taken out", async t => {
  const page = await open(t, "Timeline");
  await make(page, TIMELINE);
  await drawn(page);
  assert.equal(await page.locator(".studio-result h2").textContent(), "Timeline · Tides: a history");
  // a long label wraps over several lines of the drawing, so the words are looked for in its text as a whole
  const text = (await page.locator(".studio-result .diagram svg").first().evaluate(svg => [...svg.querySelectorAll("text")].map(node => node.textContent).join(" "))).replace(/\s+/g, " ");
  for (const label of ["Tides a history", "1687", "Newton explains tides", "gravity", "1738", "Bernoulli models them", "12 30", "Noon high"]) assert.ok(text.includes(label), label + " in " + text);
  await page.getByRole("button", { name: "Show source" }).click();
  assert.equal(await page.locator(".studio-result pre").textContent(), "timeline\n    title Tides a history\n    1687 : Newton explains tides gravity\n    1738 : Bernoulli models them\n    12 30 : Noon high\n");
});

test("a diagram is saved to Notes as its Mermaid, and is drawn there", async t => {
  const page = await open(t, "Mind map");
  await make(page, MAP);
  await page.getByRole("button", { name: "Save to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
  assert.deepEqual([note.title, note.md.split("\n").slice(0, 4), note.md.endsWith("\n```")], ["Mind map · Tides · Document 1", ["```mermaid", "mindmap", "  root((Tides))", "    Causes"], true]);
  await page.locator("#tabNotes").click();
  await page.locator("#noteList .diagram[data-state=ready] svg").waitFor({ timeout: 20000 });
});

test("slides are an outline in Markdown: a heading and bullets for each slide, the visual to use, citations that open", async t => {
  const page = await open(t, "Slides");
  await make(page, SLIDES, "the board");
  const sent = await page.evaluate(() => testRequests[0].body.messages.at(-1).content);
  assert.ok(sent.startsWith("Turn the sources into a slide outline: a deck title, then 8 to 12 slides"), sent.slice(0, 90));
  assert.ok(sent.includes("Focus on: the board."));
  assert.equal(await page.locator(".studio-result h2").first().textContent(), "Slides · 3 slides");
  assert.equal(await page.locator(".studio-body h1").textContent(), "Tides");
  assert.deepEqual(await page.locator(".studio-body h2").allTextContents(), ["Title", "Causes", "Summary"]);
  assert.deepEqual(await page.locator(".studio-body li:visible").allTextContents(), ["Moon pull [S1]", "Sun pull", "Two high tides a day"], "the contents list the renderer adds is not shown");
  assert.deepEqual(await page.locator(".studio-body em").allTextContents(), ["Visual: Photo of a bay", "Visual: Diagram of the three bodies"]);
  await page.locator(".studio-body .citation").click();
  assert.equal(await page.locator("#sourceView").isVisible(), true);
  await page.locator("#tabStudio").click();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Markdown" }).click()]);
  assert.equal(file.suggestedFilename(), "slides.md");
  assert.equal(readFileSync(await file.path(), "utf8"), "# Tides\n\n## Title\n\n*Visual: Photo of a bay*\n\n## Causes\n\n- Moon pull [S1]\n- Sun pull\n\n*Visual: Diagram of the three bodies*\n\n## Summary\n\n- Two high tides a day\n");
});

test("an answer with nothing to draw says so", async t => {
  const page = await open(t, "Mind map");
  await make(page, '{"title":"T","branches":[]}');
  assert.equal(await page.locator("#err").textContent(), "No branches came back.");
  await page.locator("#studioKinds button", { hasText: "Timeline" }).click();
  await make(page, '{"title":"T","events":[{"when":"","what":"x"}]}');
  assert.equal(await page.locator("#err").textContent(), "No events came back.");
  await page.locator("#studioKinds button", { hasText: "Slides" }).click();
  await make(page, '{"title":"T","slides":[]}');
  assert.equal(await page.locator("#err").textContent(), "No slides came back.");
  assert.equal(await page.locator(".studio-result").count(), 0);
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`the mind map, timeline and slides pass axe at ${width}px in the ${theme} theme`, async t => {
  const page = await open(t, "Mind map", { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  await make(page, MAP);
  await page.locator("#studioKinds button", { hasText: "Timeline" }).click();
  await make(page, TIMELINE);
  await drawn(page);
  await page.locator("#studioKinds button", { hasText: "Slides" }).click();
  await make(page, SLIDES);
  assert.deepEqual(await violations(), [], "all three results on screen, the mind map as an outline");
  await page.getByRole("treeitem", { name: "Range" }).locator(":scope > .vis-limb").click();
  await page.getByRole("button", { name: "Show as diagram" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".studio-result .diagram[data-state=ready]").length === 2, null, { timeout: 20000 });
  assert.deepEqual(await violations(), [], "the mind map as Mermaid's drawing");
});
