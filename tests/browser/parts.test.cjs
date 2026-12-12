// Summarize all of it, pressed under the summary of a PDF its reader cut, with scripted model answers. The PDF is built here: eight
// pages of ten lines of 57 characters, which the PDF reader gives back with a line break between lines, 579 characters a page (a
// line has to fit the page's width: text past its edge is not read). With a character limit of 2,000 the first read stops after
// page 4 (579 x 4 + 6 = 2,322 characters), the summary carries 2,000 of them, and a part takes 1,800: three pages (1,743 with their
// blank lines) and not four (2,324). So the button counts about 2,322 / 4 x 8 = 4,644 characters, 3 parts and 4 requests, and the
// parts are pages 1-3, 4-6 and 7-8. The harness's model server, model.test, is not on this machine or network: a hosted connection,
// whose requests the button says are billed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel, visualPdf } = require("./harness.cjs");

const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const FACT = "The tide at Kelder rises 4.6 metres twice a day.";
const TEXTS = Array.from({ length: 8 }, (_, p) => Array.from({ length: 10 }, (_, i) => p === 6 && i === 0 ? FACT + " " + exactly(57 - FACT.length - 1, "Tide")
  : exactly(57, `Page ${p + 1} line ${i + 1} of the survey`)).join("\n"));
const PDF = visualPdf(TEXTS.map(text => `BT /F1 10 Tf 12 TL 40 740 Td ${text.split("\n").map(line => `(${line}) Tj T*`).join(" ")} ET`));
const NOTES = ["- The survey opens with the harbour's history [S1 p1]", "- Dredging moved 12,000 tonnes [S1 p5]", "- The tide at Kelder rises 4.6 metres [S1 p7]"];
const FINAL = "The tide at Kelder rises 4.6 metres [S1 p7].";

// the PDF as a workspace source, summarized once with the character limit of 2,000
async function cutSummary(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(() => saveCfg({ maxChars: 2000 }));
  await page.locator("#workspaceFiles").setInputFiles({ name: "survey.pdf", mimeType: "application/pdf", buffer: PDF });
  await page.evaluate(() => { testAnswers.push("A summary of the first pages [S1 p2]."); return runWorkspace(); });
  await idle(page);
  return page;
}
const phase = page => page.locator("#phase").textContent();
const axeViolations = async page => {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
};

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1240, "light"], [1240, "dark"]]) test(`Summarize all of it on a cut PDF at ${width}px in the ${scheme} theme: the cost, the progress, the summary, its citation and the line`, async t => {
  const page = await cutSummary(t, { width, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  // the reader kept pages 1 to 4, as laid out above
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].pagesRead, workspace.sources[0].totalPages, workspace.sources[0].totalChars]), [4, 8, 2322]);
  // the reader stops inside page 4: 2,000 - (579 x 3 + 2 x 2) - 2 = 257 of its characters are kept
  assert.deepEqual(await page.evaluate(() => workspace.sources[0].pages.map(p => p.text)), [...TEXTS.slice(0, 3), TEXTS[3].slice(0, 257)]);
  const footer = page.locator(".source-summary .answer-info"), button = footer.getByRole("button", { name: "Summarize all of it (about 4 more requests to model.test, each billed)" });
  assert.equal(await footer.locator(".answer-read").textContent(), "Read: pages 1–4 of 8; page 4 in part");
  await button.waitFor();
  const box = await button.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) { await button.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/button-${width}-${scheme}.png` }); }

  await page.evaluate(() => { testHold = true; });
  const before = await page.evaluate(() => testRequests.length);
  await button.click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  assert.equal(await phase(page), "Part 1 of 3…");
  assert.equal(await page.locator("#btnStop").isVisible(), true);
  // the PDF was read again whole, and each part carries its own pages
  assert.deepEqual(await page.evaluate(() => workspace.sources[0].pages.map(p => p.text)), TEXTS);
  const parts = await page.evaluate(n => testRequests.slice(n).map(r => r.body.messages[1].content), before);
  assert.deepEqual(parts.map(content => [...content.matchAll(/\[S1 p(\d+)\]\n/g)].map(m => Number(m[1]))), [[1, 2, 3], [4, 5, 6], [7, 8]]);
  assert.ok(parts[2].endsWith("This is part 3 of 3 of [S1] (pages 7–8). Write the notes a summary of the whole source will be made from: every claim, figure, name and date this part gives, one line each, each with its citation as the text gives it ([S1 p7]). No introduction, no conclusion, no drawing."));
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/progress-${width}-${scheme}.png` });
  for (const k of [0, 1]) await page.evaluate(([n, k, notes]) => testRequests[n + k].finish(notes), [before, k, NOTES[k]]);
  await page.waitForFunction(() => document.getElementById("phase").textContent === "Part 3 of 3…");
  await page.evaluate(([n, notes]) => testRequests[n + 2].finish(notes), [before, NOTES[2]]);
  await page.waitForFunction(n => testRequests.length === n + 4, before);
  assert.equal(await phase(page), "Combining the notes of 3 parts…");
  const combine = await page.evaluate(n => testRequests[n + 3].body.messages[1].content, before);
  assert.ok(combine.includes(`Notes on the 3 parts of [S1] survey.pdf, in order:\n\n### Part 1: pages 1–3\n\n${NOTES[0]}\n\n### Part 2: pages 4–6\n\n${NOTES[1]}\n\n### Part 3: pages 7–8\n\n${NOTES[2]}\n\nSummarize the supplied pdf. Produce `), combine.slice(0, 600));
  await page.evaluate(([n, text]) => testRequests[n + 3].finish(text), [before, FINAL]);
  await idle(page);

  // the summary replaces the cut one; its citation of page 7 is checked against the PDF's own page 7
  const summary = page.locator(".source-summary .markdown").first();
  assert.equal((await summary.locator("p").first().textContent()).trim(), FINAL);
  const cite = summary.locator("button.citation");
  await page.waitForFunction(() => document.querySelector(".source-summary button.citation")?.dataset.check);
  assert.deepEqual([await cite.textContent(), await cite.getAttribute("data-check")], ["[S1 p7]", "matched"]);
  assert.equal(await footer.locator(".answer-read").textContent(), "Read: all 8 pages, in 3 parts");
  assert.equal(await footer.getByRole("button", { name: /Summarize all of it/ }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) { await footer.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/done-${width}-${scheme}.png` }); }
});

test("a press after another model was picked starts nothing and shows that model's cost; what it reads survives a reload", async t => {
  const page = await cutSummary(t);
  const before = await page.evaluate(() => testRequests.length);
  // another model with its own character limit (the default, 1,000,000): the whole PDF fits one part, so it is one summary request
  await page.evaluate(async () => { await selectModel(cfg.selection.connectionId, "other-model"); });
  await page.getByRole("button", { name: "Summarize all of it (about 4 more requests to model.test, each billed)" }).click();
  await idle(page);
  assert.equal(await page.evaluate(() => testRequests.length), before);
  assert.equal(await page.locator("#stats").textContent(), "Not started: the line under the summary now says what reading all of it takes.");
  await page.evaluate(final => { testAnswers.push(final); }, FINAL);
  await page.getByRole("button", { name: "Summarize all of it (about 1 more request to model.test, each billed)" }).click();
  await idle(page);
  const sent = await page.evaluate(n => testRequests.slice(n).map(r => [r.body.model, r.body.messages[1].content]), before);
  assert.deepEqual(sent.map(([model, content]) => [model, [...content.matchAll(/\[S1 p(\d+)\]\n/g)].length, /This is part/.test(content)]), [["other-model", 8, false]]);
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".source-summary .answer-read"));
  assert.equal(await page.locator(".source-summary .answer-read").textContent(), "Read: all 8 pages");
  assert.equal(await page.locator(".source-summary .answer-info").getByRole("button", { name: /Summarize all of it/ }).count(), 0);
});
