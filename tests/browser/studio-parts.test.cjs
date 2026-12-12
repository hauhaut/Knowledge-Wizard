// A Studio result made from a PDF its reader cut, and Make from all of it, with scripted model answers. The PDF is the one of
// tests/browser/parts.test.cjs: eight pages of ten lines of 57 characters, 579 characters a page with its line breaks. With a character
// limit of 2,000 the reader stops after page 4 (2,322 characters read, 2,000 kept: 257 of page 4's), so Studio's request carries pages 1-4
// and says so. A part takes 1,800: three pages (1,743 with their blank lines) and not four, so the button counts about 2,322 / 4 x 8 =
// 4,644 characters, 3 parts, and the run reads the whole PDF again as pages 1-3, 4-6 and 7-8: three requests, and one more where the kind's
// result is merged by a request (a mind map). The harness's model server, model.test, is not on this machine or network: a hosted
// connection, whose requests the button says are billed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { openPanel, visualPdf } = require("./harness.cjs");

const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const FACT = "The tide at Kelder rises 4.6 metres twice a day.";
const TEXTS = Array.from({ length: 8 }, (_, p) => Array.from({ length: 10 }, (_, i) => p === 6 && i === 0 ? FACT + " " + exactly(57 - FACT.length - 1, "Tide")
  : exactly(57, `Page ${p + 1} line ${i + 1} of the survey`)).join("\n"));
const PDF = visualPdf(TEXTS.map(text => `BT /F1 10 Tf 12 TL 40 740 Td ${text.split("\n").map(line => `(${line}) Tj T*`).join(" ")} ET`));
const MADE = "Made by test-model · model.test · cloud. The server's JSON schema was used.", READ = "[S1] Read: pages 1–4 of 8; page 4 in part", ALL = "[S1] Read: all 8 pages, in 3 parts";
// what the model answers (hand-written): the result from the first pages, each part's share, and for a mind map the merge of them
const TIMELINE = '{"title":"Kelder tides","events":[{"when":"1911","what":"The gauge is installed"}]}';
const PART_EVENTS = ['{"title":"Kelder tides","events":[{"when":"1911","what":"The gauge is installed"},{"when":"3 March 2024","what":"It reads 4.62 metres"}]}',
  '{"title":"Harbour","events":[{"when":"12 June 1953","what":"The highest reading"}]}', '{"title":"","events":[{"when":"January 1953","what":"The storm surge"}]}'];
const MAP = '{"title":"Kelder","branches":[{"label":"Gauge","children":[{"label":"Installed","children":["1911"]}]}]}';
const PART_MAPS = ['{"title":"Gauge","branches":[{"label":"Gauge","children":[{"label":"Installed","children":["1911"]}]}]}', '{"title":"Dredging","branches":[{"label":"Dredging","children":[]}]}',
  '{"title":"Tides","branches":[{"label":"Tides","children":[{"label":"Range","children":["4.6 metres"]}]}]}'];
const MERGED = '{"title":"Kelder survey","branches":[{"label":"Gauge","children":[{"label":"Installed","children":["1911"]}]},{"label":"Tides","children":[{"label":"Range","children":["4.6 metres"]}]}]}';
const CARDS = '{"cards":[{"front":"How high does the tide rise at Kelder?","back":"4.6 metres [S1 p7]","source":"S1"}]}';

// the PDF as a workspace source, and a Studio result of `kind` made from what its reader kept
async function made(t, kind, answer, options) {
  const page = await openPanel(t, options);
  await page.evaluate(() => saveCfg({ maxChars: 2000 }));
  await page.locator("#workspaceFiles").setInputFiles({ name: "survey.pdf", mimeType: "application/pdf", buffer: PDF });
  await page.locator("#tabStudio").click();
  await page.locator("#studioKinds button", { hasText: kind }).click();
  await page.evaluate(answer => { testAnswers.push(answer); }, answer);
  await page.locator("#btnStudioMake").click();
  await idle(page);
  return page;
}
const result = page => page.locator(".studio-result").first();
const hint = page => result(page).locator(":scope > .hint").evaluate(p => p.innerText);
const phase = page => page.locator("#phase").textContent();
const sent = (page, n) => page.evaluate(n => testRequests.slice(n).map(r => r.body.messages[1].content), n);
const axeViolations = async page => {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
};

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1240, "light"], [1240, "dark"]]) test(`Make from all of it on a cut PDF at ${width}px in the ${scheme} theme: the line, the cost, the parts and the timeline they make`, async t => {
  const page = await made(t, "Timeline", TIMELINE, { width, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].pagesRead, workspace.sources[0].totalPages, workspace.sources[0].totalChars]), [4, 8, 2322]);
  assert.equal(await hint(page), `${MADE}\n${READ}`);
  const button = result(page).getByRole("button", { name: "Make from all of it (about 3 more requests to model.test, each billed)" });
  await button.waitFor();
  const box = await button.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/studio-button-${width}-${scheme}.png` });

  await page.evaluate(() => { testHold = true; });
  const before = await page.evaluate(() => testRequests.length);
  await button.click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  assert.equal(await phase(page), "Part 1 of 3…");
  assert.equal(await page.locator("#btnStop").isVisible(), true);
  // the PDF was read again whole, and each part carries its own pages and asks for its events alone
  assert.deepEqual(await page.evaluate(() => workspace.sources[0].pages.map(p => p.text)), TEXTS);
  const parts = await sent(page, before);
  assert.deepEqual(parts.map(content => [...content.matchAll(/\[S1 p(\d+)\]\n/g)].map(m => Number(m[1]))), [[1, 2, 3], [4, 5, 6], [7, 8]]);
  assert.ok(parts[2].includes("\n\nThis is part 3 of 3 of [S1] (pages 7–8). The sources are read in 3 requests, a part in each, and what they give is put together into one result: make this part's share of it from this part alone.\n\nBuild a timeline of the events in the sources, oldest first"), parts[2].slice(-900));
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/studio-progress-${width}-${scheme}.png` });
  for (const k of [0, 1, 2]) await page.evaluate(([n, k, events]) => testRequests[n + k].finish(events), [before, k, PART_EVENTS[k]]);
  await idle(page);
  assert.equal(await page.evaluate(n => testRequests.length - n, before), 3, "the events are put together in code");

  // the timeline of all of it in place of the first: the events of every part in date order, and the line says what it read
  assert.equal(await page.locator(".studio-result").count(), 1);
  assert.equal(await result(page).locator("h2").textContent(), "Timeline · Kelder tides");
  assert.deepEqual(await page.evaluate(() => workspace.studio.outputs[0].data.events.map(e => e.when)), ["1911", "January 1953", "12 June 1953", "3 March 2024"]);
  assert.equal(await hint(page), `${MADE}\n${ALL}`);
  assert.equal(await result(page).getByRole("button", { name: /Make from all of it/ }).count(), 0);
  await result(page).locator(".diagram[data-state=ready] svg").waitFor({ timeout: 20000 });
  assert.equal(await page.locator("#studioStatus").textContent(), "Made Timeline · Kelder tides from all of the sources.");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) { await result(page).scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/studio-done-${width}-${scheme}.png` }); }
});

test("a mind map from all of it is merged by one request from what the parts made; its notes copy and a reload keep the line", async t => {
  const page = await made(t, "Mind map", MAP);
  await page.evaluate(() => { testHold = true; });
  const before = await page.evaluate(() => testRequests.length);
  await result(page).getByRole("button", { name: "Make from all of it (about 4 more requests to model.test, each billed)" }).click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  for (const k of [0, 1, 2]) await page.evaluate(([n, k, map]) => testRequests[n + k].finish(map), [before, k, PART_MAPS[k]]);
  await page.waitForFunction(n => testRequests.length === n + 4, before);
  assert.equal(await phase(page), "Making the mind map from 3 parts…");
  const [merge] = await sent(page, before + 3);
  assert.ok(merge.endsWith(`Made from [S1] survey.pdf, part by part:\n\n### Part 1: pages 1–3\n\n${PART_MAPS[0]}\n\n### Part 2: pages 4–6\n\n${PART_MAPS[1]}\n\n### Part 3: pages 7–8\n\n${PART_MAPS[2]}`), merge.slice(-600));
  assert.ok((await page.evaluate(n => testRequests[n].body.messages.at(-1).content, before + 3)).startsWith("The sources are given as what was made from each of their parts, in order. Make one result of the whole from them"));
  await page.evaluate(([n, map]) => testRequests[n].finish(map), [before + 3, MERGED]);
  await idle(page);
  assert.equal(await result(page).locator("h2").textContent(), "Mind map · Kelder survey");
  assert.equal(await hint(page), `${MADE}\n${ALL}`);
  await result(page).getByRole("button", { name: "Save to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
  assert.equal(note.md, "```mermaid\nmindmap\n  root((Kelder survey))\n    Gauge\n      Installed\n        1911\n    Tides\n      Range\n        4.6 metres\n```\n\n" + ALL);
  await page.reload();
  await page.waitForFunction(() => workspace.studio?.outputs.length === 1);
  await page.locator("#tabStudio").click();
  assert.equal(await hint(page), `${MADE}\n${ALL}`);
});

test("flashcards from the first pages: their notes copy and Anki file keep the line, a reload keeps the offer, and Stop keeps the cards", async t => {
  const page = await made(t, "Flashcards", CARDS);
  assert.equal(await hint(page), `${MADE}\n${READ}`);
  await result(page).getByRole("button", { name: "Save to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
  assert.equal(note.md, `| Front | Back | Source |\n| --- | --- | --- |\n| How high does the tide rise at Kelder? | 4.6 metres [S1 p7] | S1 |\n\n${READ}`);
  const [anki] = await Promise.all([page.waitForEvent("download"), result(page).getByRole("button", { name: "Anki (TSV)" }).click()]);
  assert.equal(readFileSync(await anki.path(), "utf8"), `#separator:tab\n#html:true\n#${READ}\n"How high does the tide rise at Kelder?"\t"4.6 metres [S1 p7]"\n`);
  await page.reload();
  await page.waitForFunction(() => workspace.studio?.outputs.length === 1);
  await page.locator("#tabStudio").click();
  assert.equal(await hint(page), `${MADE}\n${READ}`);
  const button = result(page).getByRole("button", { name: /^Make from all of it \(about [34] more requests to model\.test, each billed\)$/ });
  await page.evaluate(() => { testHold = true; });
  const before = await page.evaluate(() => testRequests.length);
  await button.click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  // each part asks for its share of the twelve cards: read again whole, the PDF holds 8 x 579 + 7 x 2 = 4,646 characters, of which pages
  // 1-3 and 4-6 hold 1,743 each (12 x 1,743 / 4,646 = 4.50 cards) and pages 7-8 1,160 (2.996). Rounded down that is 4, 4 and 2; the two
  // cards left go to the largest remainders, pages 7-8's and then the first of the two equal ones: 5, 4 and 3
  assert.deepEqual((await sent(page, before)).map(content => /Make (\d+) study flashcards/.exec(content)?.[1]), ["5", "4", "3"]);
  await page.locator("#btnStop").click();
  await idle(page);
  assert.equal(await page.locator("#err").isVisible(), false);
  assert.equal(await page.evaluate(n => testRequests.length - n, before), 3, "nothing after Stop");
  assert.equal(await result(page).locator("h2").textContent(), "Flashcards · 1 card");
  assert.equal(await hint(page), `${MADE}\n${READ}`);
});

test("a press after another model was picked starts nothing and shows that model's cost", async t => {
  const page = await made(t, "Timeline", TIMELINE);
  const before = await page.evaluate(() => testRequests.length);
  // another model with its own character limit (the default, 1,000,000): the whole PDF fits one part, so it is one request
  await page.evaluate(async () => { await selectModel(cfg.selection.connectionId, "other-model"); });
  await result(page).getByRole("button", { name: "Make from all of it (about 3 more requests to model.test, each billed)" }).click();
  await idle(page);
  assert.equal(await page.evaluate(() => testRequests.length), before);
  assert.equal(await page.locator("#studioStatus").textContent(), "Not started: the line under the result's title now says what reading all of it takes.");
  await page.evaluate(events => { testAnswers.push(events); }, PART_EVENTS[0]);
  await result(page).getByRole("button", { name: "Make from all of it (about 1 more request to model.test, each billed)" }).click();
  await idle(page);
  const requests = await page.evaluate(n => testRequests.slice(n).map(r => [r.body.model, r.body.messages[1].content]), before);
  // one request with all eight pages and the kind's own ask, as a result of one part needs no other
  assert.deepEqual(requests.map(([model, content]) => [model, [...content.matchAll(/\[S1 p(\d+)\]\n/g)].length, /This is part/.test(content), content.includes("\n\nBuild a timeline of the events in the sources")]), [["other-model", 8, false, true]]);
  assert.equal(await hint(page), MADE.replace("test-model", "other-model"), "made by the model picked, and read whole in one part: no line");
  assert.equal(await result(page).getByRole("button", { name: /Make from all of it/ }).count(), 0);
});
