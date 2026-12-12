// The clip at the README's top, and the clips of its tour that came after the first five: a workbook's cells cited and checked, charts and
// cards that answer back, a long PDF read to its end, and a diagram zoomed. Recorded as clips.cjs records its own; make-media.cjs loads
// this file after it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { WIDE, CHUNKS, idle, settle, answers, checked, ask, budgetBook, reportPdf } = require("./panel.cjs");
const { SLIM, record, glide, offsetIn, follow } = require("./clips.cjs");
const demo = require("./demo.cjs");

// a question typed into the composer and sent, as the first clips do it
const asks = async (page, point, text) => {
  await point("#chatInput");
  await page.click("#chatInput");
  await page.keyboard.type(text, { delay: 34 });
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
};

// The README's first picture, in one take: a workbook and a page in the workspace, a question across both, the answer drawn while it
// streams, a cited cell with its value, a quote the page words otherwise, and the passage behind it. The memo's tab is the one in front.
// The sources are read before the take starts, as the first question reads them (chat.js sendFollowUp), so that their cards say from
// its first frame what was read and what was sent.
test("clip: the hero, a workbook and a page asked together", t => record(t, "hero", { ...WIDE, active: demo.MEMO_TAB.id, gif: 880, pace: { pause: 700, step: 30, size: 4 } }, async (page, { say, point, move }) => {
  await page.locator("#workspaceFiles").setInputFiles(budgetBook());
  await page.evaluate(async tab => {
    testTabs.push(tab);
    await addTabSources([tab]);
    for (const source of workspace.sources) { await prepareSource(source, new AbortController().signal); source.status = "loaded"; }
    renderWorkspace();
  }, demo.MEMO_TAB);
  await answers(page, CHUNKS(demo.HERO, { prompt_tokens: 2480, completion_tokens: 262 }));
  await glide(page, await offsetIn(page, ".add-sources", { pane: "#sourceView" }), { pane: "#sourceView", ms: 1 });
  assert.match(await page.locator(".source-card .source-status").first().textContent(), /35 of 200,000 rows sent, statistics over all/);
  await say("Ask across a workbook and a page");
  await page.waitForTimeout(2200); // the clip keeps about 1.4 s of it: record cuts in 0.3 s after the caption, by a clock started before the page was made
  await point(".source-card .source-status .hint", 500, true);
  await page.waitForTimeout(1200);
  await asks(page, point, demo.HERO_QUESTION);
  await say("The answer draws what it found");
  await move(1000, 170);
  await follow(page);
  await idle(page);
  await settle(page);
  await checked(page);
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 3 match · ≈ 1 partly");
  await say("Every citation is checked against its source");
  await page.waitForTimeout(1200);
  // a citation is pointed at by its lower left corner, which leaves its words and its mark to read
  const on = async cite => { const box = await cite.boundingBox(); await move(box.x + 9, box.y + box.height - 6); };
  const cell = page.locator(".chat-a button.citation", { hasText: "Summary!F3" }), loose = page.locator('.chat-a button.citation[data-check="related"]');
  await on(cell);
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-passage")?.textContent === "F3 = 19.2M");
  await page.waitForTimeout(1500);
  await on(loose);
  await page.waitForFunction(() => document.querySelector("#quotePreview mark")?.textContent === "Schools take a little over two fifths of the budget, the largest share by far.");
  await say("A claim the source does not carry is marked");
  await page.waitForTimeout(1500);
  await say("One click opens the evidence");
  await page.waitForTimeout(600);
  await page.mouse.down(); // where the pointer is: a locator's click would take it to the citation's middle first
  await page.mouse.up();
  await page.locator("#evidencePassage mark").waitFor();
  await point("#evidencePassage mark", 500, true);
  await page.waitForTimeout(2000);
}));

test("clip: a workbook's cells, cited and checked", t => record(t, "files-cells", { width: 1280, height: 800, expanded: true, gif: 880, pace: { pause: 900, step: 16, size: 6 } }, async (page, { say, point }) => {
  await answers(page, CHUNKS(demo.CELLS, { prompt_tokens: 2210, completion_tokens: 240 }));
  // the pane of sources from its buttons down: the workbook's card comes under them
  const buttons = async ms => glide(page, await offsetIn(page, ".add-sources", { pane: "#sourceView" }), { pane: "#sourceView", ms });
  await buttons(1);
  await say("Ask a workbook of 200,000 rows");
  await page.waitForTimeout(1400);
  await say("1. Add the file: it is read in your browser");
  await point("#btnSourceFiles");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("#btnSourceFiles")]);
  await chooser.setFiles(budgetBook());
  await page.locator(".source-card").waitFor();
  await buttons(300);
  await page.waitForTimeout(1300);
  await say("2. Ask. The answer cites the cells it used");
  await asks(page, point, demo.CELLS_QUESTION);
  await follow(page);
  await idle(page);
  await settle(page);
  await checked(page);
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 4 match · ✗ 1 not found · 1 figure in no source");
  await glide(page, "end", { ms: 500 });
  await buttons(300);
  await page.waitForTimeout(1200);
  await say("3. The model got 35 rows, and statistics over all");
  await point(".source-card .source-status .hint", 500, true);
  assert.match(await page.locator(".source-card .source-status").textContent(), /3 sheets \(1 hidden\) · “Transactions”: 35 of 200,000 rows sent, statistics over all/);
  await page.waitForTimeout(1500);
  await say("4. Hover a citation to see the cells it names");
  const cited = page.locator(".chat-a button.citation");
  await point(cited.first());
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-passage")?.textContent === "F3 = 19.2M");
  await page.waitForTimeout(1500);
  await say("5. A cell the model was never sent gets a cross");
  await point(cited.last());
  await page.waitForFunction(() => /not sent/.test(document.querySelector("#quotePreview .quote-verdict")?.textContent));
  await page.waitForTimeout(1500);
  await say("6. A click opens the sheet at the cell's row");
  await point(cited.first(), 500);
  await cited.first().click();
  await page.locator("#evidencePassage mark").waitFor();
  await point("#evidencePassage mark", 500, true);
  await page.waitForTimeout(2000);
}));

test("clip: a line chart read out, a matrix sorted, a tree opened", t => record(t, "charts", { ...WIDE, active: 5, gif: 880, pace: { pause: 700, step: 14, size: 16 } }, async (page, { say, point, move }) => {
  await answers(page, CHUNKS(demo.CHARTS, { prompt_tokens: 1310, completion_tokens: 702 }));
  const to = async target => { await glide(page, await offsetIn(page, target, { pad: 10 }), { ms: 700 }); await page.waitForTimeout(300); };
  await say("Ask for the figures and the answer draws them");
  await page.waitForTimeout(1500);
  await asks(page, point, demo.CHARTS_QUESTION);
  await move(1000, 170);
  await follow(page);
  await idle(page);
  await settle(page);
  await checked(page);
  assert.equal(await page.locator(".chat-a .visual").count(), 3);
  await page.waitForTimeout(900);
  await say("Move along a line to read each quarter's values");
  await to(".chat-a .vis-chart"); // the legend, the plot and its labels: the card is taller than the pane
  const plot = await page.locator(".chat-a .vis-chart-plot svg").boundingBox();
  await move(plot.x + plot.width * 0.12, plot.y + plot.height * 0.5);
  await page.waitForTimeout(500);
  await move(plot.x + plot.width * 0.97, plot.y + plot.height * 0.42, 2800);
  assert.equal(await page.locator(".chat-a .vis-chart-at").textContent(), "Q4 2026");
  await page.waitForTimeout(900);
  await say("Hide a series in the legend, and the axis rescales");
  const key = page.locator(".chat-a .vis-chart-key", { hasText: "Cedar 14" });
  await point(key);
  await key.click();
  await page.waitForTimeout(1400);
  await key.click();
  await page.waitForTimeout(1200);
  await say("Sort a matrix by any of its columns");
  await to(".chat-a .visual:has(select)"); // the card with the sort control: a chart's table of values is a matrix too
  // the list of a select opens in a window of its own, which a recording does not hold: the click is drawn, and the order chosen
  const sort = page.locator(".chat-a select"), at = await sort.boundingBox();
  await point(sort);
  await page.waitForTimeout(500);
  await page.evaluate(([x, y]) => document.dispatchEvent(new MouseEvent("mousedown", { clientX: x, clientY: y })), [at.x + at.width / 2, at.y + at.height / 2]);
  await sort.selectOption({ label: "Cedar 16: high to low" });
  assert.equal(await page.locator(".chat-a .visual:has(select) tbody th").first().textContent(), "North America");
  await page.waitForTimeout(1500);
  await say("Open a branch of a tree, then ask about it");
  await to(".chat-a .visual:has([role=tree])");
  const battery = page.locator(".chat-a").getByRole("treeitem", { name: "Battery", exact: true }).nth(1).locator(":scope > .vis-limb");
  await point(battery);
  await battery.click();
  await page.waitForTimeout(1400);
  const about = page.getByRole("button", { name: "Ask about “Battery”" });
  await point(about);
  await about.click();
  assert.equal(await page.locator("#chatInput").inputValue(), "Tell me more about “Battery” (in “Cedar 14”).");
  await point("#chatInput", 600, true);
  await page.waitForTimeout(2000);
}));

test("clip: a long PDF read to its end, in parts", t => record(t, "summarize-all", { ...SLIM, gif: 380, pace: { pause: 500, step: 14, size: 6 } }, async (page, { say, point, move }) => {
  await page.evaluate(() => saveCfg({ maxChars: 2000 }));
  await page.locator("#workspaceFiles").setInputFiles(reportPdf());
  await answers(page, CHUNKS(demo.REPORT_CUT, { prompt_tokens: 640, completion_tokens: 71 }));
  await page.evaluate(() => runWorkspace());
  await idle(page);
  await checked(page);
  const read = page.locator(".source-summary .answer-read"), all = page.getByRole("button", { name: "Summarize all of it (about 4 more requests)" });
  assert.equal(await read.textContent(), "Read: pages 1–4 of 8; page 4 in part");
  // The summary's last lines and what stands under them, not the empty end of the pane. "Jump to latest", which the panel then offers
  // while the parts are read, would stand over those lines: left out, as in the stills.
  await glide(page, await offsetIn(page, ".source-summary .answer-info", { pad: 124 }), { ms: 1 });
  await page.addStyleTag({ content: "#jumpLatest { display: none; }" });
  await say("A summary says how much of the PDF it read");
  await page.waitForTimeout(900);
  await point(read, 420, true);
  await page.waitForTimeout(1500);
  await say("The button says what reading all of it takes");
  await point(all);
  await page.waitForTimeout(1400);
  // each request waits to be answered, so that the parts count up at a pace a reader can follow
  const before = await page.evaluate(() => { testHold = true; return testRequests.length; });
  await all.click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  await say("It reads the whole PDF in three parts");
  const count = await page.locator("#phase").boundingBox(); // the panel's last line: the pointer goes beside it
  await move(count.x + count.width + 12, count.y, 500);
  for (const [k, notes] of demo.REPORT_NOTES.entries()) {
    await page.waitForTimeout(1300);
    await page.evaluate(([n, notes]) => testRequests[n].finish(notes), [before + k, notes]);
  }
  await page.waitForFunction(n => testRequests.length === n + 4, before);
  await say("Then it writes the summary from its notes");
  await page.waitForTimeout(1300);
  await page.evaluate(([n, summary]) => testRequests[n].finish(summary), [before + 3, CHUNKS(demo.REPORT_WHOLE, { prompt_tokens: 410, completion_tokens: 88 })]);
  await follow(page);
  await idle(page);
  await checked(page);
  assert.equal(await read.textContent(), "Read: all 8 pages, in 3 parts");
  // from the line that cites page 7 down to the line that says what was read
  await glide(page, await offsetIn(page, ".source-summary p button.citation:nth-of-type(3)", { pad: 40 }), { ms: 400 });
  await say("Now it has read all 8 pages");
  await point(read, 420, true);
  await page.waitForTimeout(1500);
  await say("And its citations are checked against the PDF");
  await point('.source-summary button.citation:has-text("p7")');
  await page.locator("#quotePreview").waitFor();
  await page.waitForTimeout(2000);
}));

// 860x624: the README shows it at half that beside a picture of the wide panel, 430 px wide and 312 high
test("clip: a diagram opened larger and zoomed", t => record(t, "zoom", { width: 860, height: 624, big: true, gif: 860, pace: { pause: 200, step: 4, size: 60 } }, async (page, { say, point, move }) => {
  await page.locator("#workspaceFiles").setInputFiles(reportPdf());
  await answers(page, CHUNKS(demo.METHOD, { prompt_tokens: 1460, completion_tokens: 402 }));
  await ask(page, demo.METHOD_QUESTION);
  await checked(page);
  await glide(page, await offsetIn(page, ".chat-a .diagram"), { ms: 1 });
  await say("A flowchart of 27 boxes, too tall for the panel");
  await page.waitForTimeout(1300);
  const larger = page.getByRole("button", { name: "View larger" });
  await glide(page, await offsetIn(page, ".chat-a .diagram-actions", { pad: 70 }), { ms: 1600 }); // down the drawing to the buttons under it
  await point(larger);
  await larger.click();
  await page.locator("#diagramStage svg").waitFor();
  await say("View larger opens it whole");
  await page.waitForTimeout(1600);
  await say("Ctrl and the wheel zoom in where the pointer is");
  const label = await page.locator("#diagramStage svg text", { hasText: "200 nits" }).first().boundingBox();
  await move(label.x + label.width / 2, label.y + label.height / 2, 600);
  await page.waitForTimeout(500);
  // seven notches of 1.25: 477%, where the smallest label is as large as the panel's own text when the README shows the clip at half size
  await page.keyboard.down("Control");
  for (let notch = 0; notch < 7; notch++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(280); }
  await page.keyboard.up("Control");
  assert.equal((await page.locator("#diagramZoom").textContent()).replace(/\s+/g, " ").trim(), "Zoom 477%");
  await page.waitForTimeout(1500);
  await say("Drag to move around the drawing");
  const stage = await page.locator("#diagramStage").boundingBox(), from = [stage.x + stage.width * 0.7, stage.y + stage.height * 0.7];
  await move(...from);
  await page.mouse.down();
  await move(from[0] - 260, from[1] - 150, 1100);
  await page.mouse.up();
  await page.waitForTimeout(1300);
  await say("Fit shows all of it again");
  await point("#btnZoomFit");
  await page.click("#btnZoomFit");
  await page.waitForTimeout(2200);
}));
