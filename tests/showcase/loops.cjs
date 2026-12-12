// The loops beside the README's list of what the panel does: a few seconds of the 380 px side panel each, a GIF alone, without a caption.
// record (clips.cjs) cuts each to HIGH pixels from where its script says frame(), and ends it on its first frame. The panel is made taller
// than that, so that an answer has room to grow without scrolling under the cut. Where a loop brings something to the top of the Sources
// pane, the panel is only as tall as lets the pane scroll that far: a pane taller than what stands under the thing cannot.
// make-media.cjs loads this file after the clips.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CHUNKS, idle, settle, answers, checked, ask, scrollTo, libraryRounds, researchWeb, budgetBook, reportPdf } = require("./panel.cjs");
const { SLIM, record, glide, offsetIn } = require("./clips.cjs");
const { seed } = require("../browser/library-util.cjs");
const demo = require("./demo.cjs");

const HIGH = 448, TALL = { ...SLIM, height: 1400, loop: HIGH, gif: 380 };
// A question sent, and the loop started where its answer will stand: the answer has its place from the first moment, still empty
const begins = async (page, frame, question) => {
  await page.fill("#chatInput", question);
  await page.keyboard.press("Enter");
  await page.locator(".chat-q").last().waitFor();
  await frame(Math.round(await page.locator(".chat-a").last().evaluate(el => el.getBoundingClientRect().top)) - 8);
};

test("loop: a card and a chart drawn while the answer streams", t => record(t, "loop-cards", { ...TALL, active: 5, pace: { pause: 600, step: 26, size: 3 } }, async (page, { frame }) => {
  await answers(page, CHUNKS(demo.LOOP_CARD, { prompt_tokens: 1310, completion_tokens: 162 }));
  await begins(page, frame, "How did the 14 do against the 13 this year?");
  await idle(page);
  await settle(page);
  await checked(page);
  await page.waitForTimeout(1900);
}));

test("loop: citations get their marks, and one shows its passage", t => record(t, "loop-citations", { ...TALL, pace: { pause: 600, step: 16, size: 5 } }, async (page, { frame, point, move }) => {
  await page.evaluate(() => addTabSources(testTabs.slice(0, 2)));
  await answers(page, CHUNKS(demo.LOOP_CHECKED, { prompt_tokens: 1843, completion_tokens: 96 }));
  await begins(page, frame, "What do the two pages say about charging?");
  await idle(page);
  await settle(page);
  await checked(page);
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 1 match · ≈ 1 partly · ✗ 1 not found");
  await page.waitForTimeout(1300);
  const partly = page.locator('.chat-a button.citation[data-check="related"]'), box = await partly.boundingBox();
  // in from the margin along the citation's own line: a pointer that crosses another citation shows that one's passage on its way
  await move(10, box.y + box.height / 2, 500);
  await point(partly, 300);
  await page.locator("#quotePreview").waitFor();
  await page.waitForTimeout(1700);
  await move(box.x + 60, box.y - 40);
  await page.waitForTimeout(500);
}));

test("loop: a workbook's card, and a cited cell with its value", t => record(t, "loop-files", { ...TALL, height: 1000, pace: { pause: 200, step: 4, size: 60 } }, async (page, { frame, point }) => {
  await page.locator("#workspaceFiles").setInputFiles(budgetBook());
  await answers(page, CHUNKS(demo.CELLS_SUMMARY, { prompt_tokens: 2140, completion_tokens: 88 }));
  await page.evaluate(() => runWorkspace());
  await idle(page);
  await checked(page);
  const card = async () => { await page.click("#tabSources"); await glide(page, await offsetIn(page, ".source-card", { pane: "#sourceView", pad: 10 }), { pane: "#sourceView", ms: 300 }); };
  await card();
  assert.match(await page.locator(".source-card .source-status").textContent(), /3 sheets \(1 hidden\) · “Transactions”: 35 of 200,000 rows sent, statistics over all/);
  await frame("#readerTabs", 6);
  await point(".source-card .source-status .hint", 420, true);
  await page.waitForTimeout(1400);
  await point("#tabSummary");
  await page.click("#tabSummary");
  await page.waitForTimeout(500);
  await point(".source-summary button.citation");
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-passage")?.textContent === "F3 = 19.2M");
  await page.waitForTimeout(1700);
  await point("#tabSources");
  await card();
  await page.waitForTimeout(500);
}));

test("loop: a long PDF read in parts, then the summary of all of it", t => record(t, "loop-parts", { ...SLIM, loop: HIGH, gif: 380, pace: { pause: 100, step: 14, size: 9 } }, async (page, { frame, point, move }) => {
  await page.evaluate(() => saveCfg({ maxChars: 2000 }));
  await page.locator("#workspaceFiles").setInputFiles(reportPdf());
  await answers(page, CHUNKS(demo.REPORT_CUT, { prompt_tokens: 640, completion_tokens: 71 }));
  await page.evaluate(() => runWorkspace());
  await idle(page);
  await checked(page);
  // the line that says what was read stands just over the composer, whose last line counts the parts
  const foot = async ms => glide(page, await page.evaluate(() => { const out = $("out"), info = document.querySelector(".source-summary .answer-info"); return out.scrollTop + info.getBoundingClientRect().bottom - out.getBoundingClientRect().bottom + 10; }), { ms });
  const all = page.getByRole("button", { name: "Summarize all of it (about 4 more requests)" }), read = page.locator(".source-summary .answer-read");
  // "Jump to latest", which the panel offers a reader who is not at the pane's end, would stand over these lines: left out, as in the stills
  await page.addStyleTag({ content: "#jumpLatest { display: none; }" });
  await foot(1);
  await point(all);
  await frame(SLIM.height - HIGH, 0);
  await page.waitForTimeout(700);
  const before = await page.evaluate(() => { testHold = true; return testRequests.length; });
  await all.click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  const count = await page.locator("#phase").boundingBox(); // the panel's last line: the pointer goes beside it
  await move(count.x + count.width + 12, count.y, 500);
  for (const [k, notes] of demo.REPORT_NOTES.entries()) {
    await page.waitForTimeout([400, 1000, 700][k]);
    await page.evaluate(([n, notes]) => testRequests[n].finish(notes), [before + k, notes]);
  }
  await page.waitForFunction(n => testRequests.length === n + 4, before);
  await page.waitForTimeout(600);
  await page.evaluate(([n, summary]) => testRequests[n].finish(summary), [before + 3, CHUNKS(demo.REPORT_WHOLE, { prompt_tokens: 410, completion_tokens: 88 })]);
  await idle(page);
  await checked(page);
  await foot(300);
  assert.equal(await read.textContent(), "Read: all 8 pages, in 3 parts");
  await point(read, 420, true);
  await page.waitForTimeout(1700);
}));

test("loop: the library log, and a reference that opens its passage", t => record(t, "loop-library", { ...TALL, height: 880, history: true, pace: { pause: 200, step: 4, size: 60 } }, async (page, { frame, point, move }) => {
  await seed(page, demo.libraryEntries(Date.now()));
  await page.evaluate(() => { testHold = true; });
  const asking = ask(page, demo.LIBRARY_QUESTION);
  await libraryRounds(page);
  await asking;
  await checked(page);
  await page.locator("#libraryRelated").waitFor(); // the notice of related saved pages moves everything under it
  await frame("#readerTabs", 6);
  await page.waitForTimeout(700);
  const ref = page.locator(".library-log button.citation").last();
  await point(ref);
  await page.waitForTimeout(500);
  await ref.click();
  await page.locator("#evidencePassage mark").waitFor();
  await page.waitForTimeout(700); // the panel brings the passage into view and draws the sources again; then all of its box is brought up
  await glide(page, await offsetIn(page, "#evidencePreview", { pane: "#sourceView", pad: 10 }), { pane: "#sourceView", ms: 400 });
  assert.ok(Math.abs(await offsetIn(page, "#evidencePreview", { pane: "#sourceView", pad: 10 }) - await page.evaluate(() => $("sourceView").scrollTop)) < 2, "the passage stands at the top of the pane");
  const pin = await page.locator("#btnPinPassage").boundingBox();
  await move(pin.x + pin.width + 30, pin.y + pin.height / 2); // beside the passage's buttons, off its words
  await page.waitForTimeout(1500);
  await point("#tabSummary");
  await page.click("#tabSummary");
  await page.waitForTimeout(700);
}));

test("loop: research waits for Search, then says what it does", t => record(t, "loop-research", { ...TALL, active: 5 }, async (page, { frame, point, move }) => {
  await researchWeb(page);
  await answers(page, JSON.stringify({ queries: demo.RESEARCH_QUERIES }));
  await page.click('#askMode [data-mode="research"]');
  await page.fill("#chatInput", demo.RESEARCH_QUESTION);
  await page.click("#btnSend");
  await page.locator(".research-ask form").waitFor();
  // The request after the searches waits, and the loop ends there: on the log of what was searched and read, open, which takes the
  // window's height without the question over it
  const before = await page.evaluate(() => { testHold = true; return testRequests.length; });
  const queries = page.locator(".research-ask .research-query"), query = await queries.first().boundingBox(), search = page.locator('.research-ask button[type="submit"]');
  await frame(".research-log", 8);
  for (const box of [query, await queries.nth(1).boundingBox()]) { // each search in turn, at its corner, clear of its words
    await move(box.x + box.width - 6, box.y + box.height - 8);
    await page.waitForTimeout(900);
  }
  await point(search);
  await search.click();
  await move(query.x + query.width + 16, query.y + query.height, 300); // beside the log, clear of its lines
  await page.waitForFunction(n => testRequests.length === n + 1, before);
  assert.match(await page.locator(".research-log").innerText(), /Read How we measure laptop battery life · benchlab\.example/);
  await page.waitForTimeout(2200);
}));

test("loop: a flashcard turned over and marked", t => record(t, "loop-studio", TALL, async (page, { frame, point }) => {
  await page.evaluate(() => addTabSources(testTabs.slice(0, 2)));
  await page.locator("#tabStudio").click();
  await answers(page, demo.CARDS);
  await page.locator('#studioKinds [data-kind="flashcards"]').click();
  await page.click("#btnStudioMake");
  await page.locator(".flashcard").waitFor();
  await idle(page);
  await scrollTo(page, "#studioView", ".studio-result", { pad: 8 });
  await frame(".studio-result", 8);
  await page.waitForTimeout(900);
  const button = label => page.locator(".studio-body button", { hasText: label }).first();
  await point(button("Show answer"));
  await button("Show answer").click();
  await point(button("Got it")); // on to the next button, off the answer that has taken the first one's place
  await page.waitForTimeout(1500);
  await button("Got it").click();
  await page.waitForTimeout(1800);
}));

// The loop is the panel from under its header: the Workspace menu, open, down to Local only and its note, then the panel behind it
test("loop: Local only ticked, and a hosted model refused", t => record(t, "loop-local", { ...SLIM, loop: HIGH, gif: 380 }, async (page, { frame, point, move }) => {
  await page.evaluate(async hosted => {
    const cloud = newConnection(hosted.kind, hosted.base, { name: hosted.name });
    await saveCfg({ connections: [...cfg.connections, cloud] });
    await selectModel(cloud.id, "demo-model");
  }, demo.HOSTED);
  await page.locator("#btnWorkspaceMenu").click();
  await frame("#workspaceMenu", 0);
  await page.waitForTimeout(500);
  const tick = await page.locator("#localOnly").boundingBox();
  await point("#localOnly");
  await page.locator("#localOnly").check();
  await move(tick.x + 150, tick.y + 4, 300); // off the tick, beside its label
  await page.waitForTimeout(1300);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await point("#btnGo");
  await page.click("#btnGo");
  await page.locator("#err").waitFor();
  assert.equal(await page.locator("#err").textContent(), "This workspace is local-only, and Example Cloud is not on this machine or network. Choose a local model.");
  await move(250, 300, 500); // clear of the message
  await page.waitForTimeout(2000);
}));
