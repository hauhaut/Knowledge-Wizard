// read_source in the panel, with scripted model answers. The PDF is built here: twelve pages of ten lines of 57 characters, which the
// PDF reader gives back as 579 characters a page with a blank line between pages, and an outline of its own. With a character limit of
// 2,000 the reader stops inside page 4 (579 x 3 + 2 x 2 = 1,741 characters, then 257 of page 4) and keeps the PDF's file; a question
// carries all 2,000 characters, and pages 5 to 12 are read from the file when the model asks. Page 9 says what the tide gauge read.
// The workspace's limit is 2,000 too, so the PDF stays cut once all its 12 pages (6,970 characters) are read.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { outlinedPdf } = require("./outline-util.cjs");

const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const FACT = "The tide gauge at Kelder read 4.62 metres on 3 March.";
const TEXTS = Array.from({ length: 12 }, (_, p) => Array.from({ length: 10 }, (_, i) => p === 8 && i === 0 ? FACT + " " + exactly(57 - FACT.length - 1, "Tide")
  : exactly(57, `Page ${p + 1} line ${i + 1} of the survey`)).join("\n"));
const PDF = outlinedPdf(TEXTS.map(text => `BT /F1 10 Tf 12 TL 40 740 Td ${text.split("\n").map(line => `(${line}) Tj T*`).join(" ")} ET`),
  [["Introduction", 1], ["Methods", 4], ["Results", 7, [["Tides", 9]]], ["Appendix", 12]]);
const LINE = "Outline: 1 Introduction (p1) · 2 Methods (p4) · 3 Results (p7) · 4 Tides (p9) · 5 Appendix (p12); supplied above: pages 1–4 of 12; page 4 in part.";
// Tides is pages 9 to 11: the next entry of its level or above is the appendix on page 12
const TIDES = `[S1] survey.pdf, “Tides”, pages 9–11 (cut from the request above)\n[S1 p9]\n${TEXTS[8]}\n\n[S1 p10]\n${TEXTS[9]}\n\n[S1 p11]\n${TEXTS[10]}`;
const ANSWER = "The gauge at Kelder read 4.62 metres on 3 March [S1 p9].";
const CONTINUE = "Your previous answer was cut off at the length limit. Continue it exactly where it stopped. Do not repeat anything already written and do not add a preface.";

const calls = (...list) => ({ chunks: [{ choices: [{ delta: { tool_calls: list.map(([name, args], index) => ({ index, id: `call_${name}_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) }, finish_reason: "tool_calls" }] }] });
const cut = text => ({ chunks: [{ choices: [{ delta: { content: text }, finish_reason: "length" }] }] });
const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
const requests = page => page.evaluate(() => testRequests.map(r => r.body));
const toolText = body => body.messages.filter(m => m.role === "tool").map(m => m.content);

// the PDF as the workspace's one source, read with the character limit of 2,000, in a workspace that is kept
async function withPdf(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(() => saveCfg({ maxChars: 2000, workspaceChars: 2000, rememberHistory: true, sourceReads: true }));
  await page.locator("#workspaceFiles").setInputFiles({ name: "survey.pdf", mimeType: "application/pdf", buffer: PDF });
  return page;
}
async function ask(page, question, answers) {
  await page.evaluate(answers => testAnswers.push(...answers), answers);
  await page.locator("#chatInput").fill(question);
  await page.locator("#btnSend").click();
  await idle(page);
  assert.equal(await page.locator("#err").isVisible(), false, await page.locator("#err").textContent());
}
const axeViolations = async page => {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page.evaluate(async () => (await axe.run(document.querySelector(".chat-a"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(" ")}`));
};

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1240, "light"], [1240, "dark"]]) test(`at ${width}px in the ${scheme} theme: the model reads the cut pages of a PDF from its file, cites one, and the footer says what was read`, async t => {
  const page = await withPdf(t, { width, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await ask(page, "What did the tide gauge at Kelder read?", [calls(["read_source", { ref: "S1", part: "Tides" }]), ANSWER]);
  const [first, second] = await requests(page);
  assert.deepEqual(first.tools.map(tool => tool.function.name), ["read_source"]);
  // the request carries what the reader kept, and the line after it
  assert.ok(first.messages[1].content.endsWith(`[Source truncated: using 2,000 of 2,322 extracted characters; read 4 of 12 PDF pages]\n${LINE}`), first.messages[1].content.slice(-300));
  // pages 9 to 11 were read from the PDF's file, under their markers
  assert.deepEqual(toolText(second), [TIDES]);
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].pagesRead, workspace.sources[0].pages.map(p => p.text)]), [12, TEXTS]);
  // the citation of page 9 is checked against page 9 of the PDF
  const cite = page.locator(".chat-a button.citation").first();
  await page.waitForFunction(() => document.querySelector(".chat-a button.citation")?.dataset.check);
  assert.deepEqual([await cite.textContent(), await cite.getAttribute("data-check")], ["[S1 p9]", "matched"]);
  // the footer: what was read of the rest, and what the source gave the question
  const log = page.locator(".chat-a .library-log"), read = page.locator(".chat-a .answer-read");
  assert.equal(await log.textContent(), `Read [S1] “Tides”, pages 9–11 · ${TIDES.length.toLocaleString()} characters`);
  assert.equal(await read.textContent(), "[S1] Read: pages 1–4 of 12; page 4 in part; also “Tides”, pages 9–11");
  for (const line of [log, read]) { const box = await line.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box)); }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no horizontal scroll");
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) { await log.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/answer-${width}-${scheme}.png` }); }
  // the log's [S1] opens the source at the page read
  await log.locator("button.citation").click();
  assert.equal(await page.evaluate(() => workspace.sources[0].pageView), 9);
  // restored from history, the answer, its reads and the pages read are back
  await page.evaluate(async () => { await historyWrites; await restoreConversation(workspace.id); });
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].pagesRead, workspace.sources[0].pages[8].text.startsWith("The tide gauge")]), [12, true]);
  assert.equal(await page.locator(".chat-a .library-log").textContent(), `Read [S1] “Tides”, pages 9–11 · ${TIDES.length.toLocaleString()} characters`);
  assert.equal(await page.locator(".chat-a .answer-read").textContent(), "[S1] Read: pages 1–4 of 12; page 4 in part; also “Tides”, pages 9–11");
});

test("Continue gives the model what its answer read again, where it was read; Regenerate lets it read anew", async t => {
  const page = await withPdf(t);
  await ask(page, "What did the tide gauge at Kelder read?", [calls(["read_source", { ref: "S1", part: "Tides" }]), cut("The gauge at Kelder read 4.62 metres [S1 p9] and")]);
  const log = await page.locator(".chat-a .library-log").textContent();
  await page.evaluate(() => testAnswers.push("on 3 March [S1 p9]."));
  await page.locator(".chat-a").first().getByRole("button", { name: "Continue" }).click();
  await idle(page);
  const resumed = (await requests(page))[2], at = resumed.messages.findIndex(m => m.role === "user" && m.content === "What did the tide gauge at Kelder read?");
  assert.deepEqual(resumed.tools.map(tool => tool.function.name), ["read_source"]);
  // the question, the read as its call and result, the answer so far, the request to go on
  assert.deepEqual(resumed.messages.slice(at + 1).map(m => [m.role, m.tool_calls?.map(c => [c.function.name, JSON.parse(c.function.arguments)]) ?? m.content]), [
    ["assistant", [["read_source", { ref: "S1", part: "“Tides”, pages 9–11" }]]], ["tool", TIDES], ["assistant", "The gauge at Kelder read 4.62 metres [S1 p9] "], ["user", CONTINUE]]);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "The gauge at Kelder read 4.62 metres [S1 p9] on 3 March [S1 p9].");
  assert.equal(await page.locator(".chat-a .library-log").textContent(), log, "no new reads, so the log is as it was");
  // Regenerate: nothing read before is sent up front; the model reads what it wants, and the log is the new answer's
  await page.evaluate(([read, answer]) => testAnswers.push(read, answer), [calls(["read_source", { ref: "S1", focus: "Kelder tide gauge" }]), "It read 4.62 metres [S1 p9]."]);
  await page.locator(".chat-a").first().getByRole("button", { name: "Regenerate" }).click();
  await idle(page);
  const [again, after] = (await requests(page)).slice(3);
  assert.ok(!again.messages.some(m => m.role === "tool" || m.tool_calls), "nothing read before comes back unasked");
  assert.ok(again.messages[1].content.endsWith(`[Source truncated: using 2,000 of 6,970 extracted characters]\n${LINE}`), again.messages[1].content.slice(-300));
  const focused = toolText(after)[0];
  assert.ok(focused.startsWith("[S1] survey.pdf, passages on “Kelder tide gauge” (cut from the request above)\n[S1 p") && focused.includes(FACT), focused.slice(0, 200));
  assert.equal(await page.locator(".chat-a .library-log").textContent(), `Read [S1] passages on “Kelder tide gauge” · ${focused.length.toLocaleString()} characters`);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "It read 4.62 metres [S1 p9].");
});

test("a focus finds what the PDF's later pages say: they are read from its file first", async t => {
  const page = await withPdf(t);
  await ask(page, "What did the tide gauge at Kelder read?", [calls(["read_source", { ref: "S1", focus: "Kelder tide gauge" }]), ANSWER]);
  const result = toolText((await requests(page))[1])[0];
  assert.ok(result.startsWith("[S1] survey.pdf, passages on “Kelder tide gauge” (cut from the request above)\n[S1 p") && result.includes(`[S1 p9]\n${FACT}`), result.slice(0, 300));
  assert.equal(await page.evaluate(() => workspace.sources[0].pagesRead), 12);
});

test("Stop while the PDF's pages are being read ends the question and leaves the source as it was", async t => {
  const page = await withPdf(t);
  // read the source first, then hold the next read of the PDF at its start
  await page.evaluate(async () => { await prepareSource(workspace.sources[0], new AbortController().signal); workspace.sources[0].status = "loaded"; });
  await page.evaluate(() => { const real = pdfParse; window.testGate = Promise.withResolvers(); pdfParse = async (...args) => { window.testReading = true; await testGate.promise; return real(...args); }; });
  await page.evaluate(read => testAnswers.push(read), calls(["read_source", { ref: "S1", part: "Tides" }]));
  await page.locator("#chatInput").fill("What did the tide gauge at Kelder read?");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => window.testReading);
  assert.equal(await page.locator("#phase").textContent(), "Reading pages 9–11 of “survey.pdf” from its PDF…");
  await page.locator("#btnStop").click();
  await page.evaluate(() => testGate.resolve());
  await idle(page);
  assert.equal(await page.locator("#err").isVisible(), false);
  assert.equal(await page.locator("#chatInput").inputValue(), "What did the tide gauge at Kelder read?", "the question is back in the composer");
  assert.equal(await page.evaluate(() => testRequests.length), 1, "nothing more was sent");
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].pagesRead, conversationTurns.length]), [4, 0]);
});

test("a cut source is read further only once its box in Settings is ticked", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => saveCfg({ maxChars: 2000, workspaceChars: 2000 }));
  await page.locator("#workspaceFiles").setInputFiles({ name: "survey.pdf", mimeType: "application/pdf", buffer: PDF });
  await ask(page, "What did the tide gauge at Kelder read?", ["The pages supplied do not say."]);
  assert.equal("tools" in (await requests(page))[0], false, "off as installed");
  await page.locator("#gear").click();
  await page.locator("#advancedSettings summary").click();
  assert.equal(await page.locator("#sourceReads").isChecked(), false);
  await page.locator("#sourceReads").check();
  await page.waitForFunction(() => cfg.sourceReads === true);
  await page.evaluate(() => showView("main"));
  await ask(page, "And at Kelder, in the cut pages?", [calls(["read_source", { ref: "S1", part: "Tides" }]), ANSWER]);
  assert.deepEqual((await requests(page))[1].tools.map(tool => tool.function.name), ["read_source"]);
});
