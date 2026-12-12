// A question over a source too long for its request, in the panel with scripted model answers: the request carries the source's
// beginning and the passages of the rest that bear on the question, the answer's footer says so, its citations of a passage's page are
// checked against what was sent of that page, and the Markdown export and a restored conversation say what the answer read. The survey
// is the one of tests/unit/cut-passages.test.cjs, where every number below is worked out: 40 pages of 1,000 characters; with a limit of
// 20,000 the question about the Kelder tide gauge carries pages 1 to 14 (886 characters of page 14) and pages 25-27 and 31-33.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const FACTS = { 3: "The Kelder tide gauge was installed in 1911.", 26: "The tide gauge at Kelder read 4.62 metres on 3 March.", 32: "Kelder tide records show the highest reading in 1953." };
const P = Array.from({ length: 40 }, (_, i) => FACTS[i + 1] ? FACTS[i + 1] + " " + exactly(1000 - FACTS[i + 1].length - 1, `Survey page ${i + 1} line`) : exactly(1000, `Survey page ${i + 1} line`));
const SURVEY = { id: "survey", ref: "S1", title: "Tide survey", url: "https://example.test/survey.pdf", kind: "pdf", status: "loaded", prepared: true, text: P.join("\n\n"), totalChars: 40078,
  pages: P.map((text, i) => ({ number: i + 1, start: i * 1002, text })), pagesRead: 40, totalPages: 40 };
const READ = "[S1] Read: pages 1–14 of 40; page 14 in part; also 2 passages on the question";
// page 26 was sent in a passage; page 20 was not sent at all
const ANSWER = "- The gauge at Kelder read 4.62 metres on 3 March [S1 p26]\n- The gauge was installed in 1911 [S1 p20]";

const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
async function ask(page, answer, question = "What did the Kelder tide gauge read?") {
  await page.evaluate(answer => testAnswers.push(answer), answer);
  await page.locator("#chatInput").fill(question);
  await page.locator("#btnSend").click();
  await idle(page);
  await page.waitForFunction(() => [...document.querySelectorAll(".chat-a .citation")].every(b => b.kwChecked));
}
const marks = page => page.evaluate(() => [...[...document.querySelectorAll(".chat-a")].at(-1).querySelectorAll(".citation")].map(b => [b.textContent, b.dataset.check]));
const axeViolations = async page => {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page.evaluate(async () => (await axe.run(document.querySelector(".chat-a"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(" ")}`));
};
async function withSurvey(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(async survey => { await saveCfg({ workspaceChars: 20000, maxChars: 20000, rememberHistory: true }); newWorkspace(false); workspace.sources = [survey]; renderWorkspace(); await saveConversation(); }, SURVEY);
  return page;
}

for (const [width, scheme] of [[380, "light"], [1240, "dark"]]) test(`at ${width}px in the ${scheme} theme: one request carries the passages, the footer says so, and the citations are checked against what was sent`, async t => {
  const page = await withSurvey(t, { width, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await ask(page, ANSWER);
  const requests = await page.evaluate(() => testRequests.map(r => r.body));
  assert.equal(requests.length, 1);
  const sent = requests[0].messages[1].content;
  assert.ok(sent.includes(`[S1 p14]\n${P[13].slice(0, 886)}\n\n[Passages of S1 from past this point that bear on the question, each under its place in the source]\n\n[S1 p25]\n${P[24]}`), sent.slice(13000, 13400));
  assert.equal(await page.locator(".chat-a .answer-read").textContent(), READ);
  assert.deepEqual(await marks(page), [["[S1 p26]", "matched"], ["[S1 p20]", "unsent page"]]);
  const line = page.locator(".chat-a .answer-read"), box = await line.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no horizontal scroll");
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) { await line.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/passages-${width}-${scheme}.png` }); }
});

test("the Markdown export puts each answer's Read line under it, and a reload keeps the line and the checks", async t => {
  const page = await withSurvey(t);
  await ask(page, ANSWER);
  const [download] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => exportConversation())]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  assert.ok(text.includes(`**Q: What did the Kelder tide gauge read?**\n\n---\n\n${ANSWER}\n\n${READ}\n`), text.slice(-600));
  await page.evaluate(async () => { await historyWrites; });
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".chat-a .answer-read"));
  await page.waitForFunction(() => [...document.querySelectorAll(".chat-a .citation")].every(b => b.kwChecked));
  assert.equal(await page.locator(".chat-a .answer-read").textContent(), READ);
  assert.deepEqual(await marks(page), [["[S1 p26]", "matched"], ["[S1 p20]", "unsent page"]]);
});

// 2,300 characters from the start, as 1.5 kept them: pages 1 and 2 and the first 296 characters of page 3, which hold its fact
test("a conversation saved by 1.5, whose turn kept the characters sent from the start, is restored with its Read line and its checks", async t => {
  const page = await openPanel(t);
  await page.evaluate(async survey => {
    await saveCfg({ rememberHistory: true });
    await storeHistory("put", { id: "old", title: "Tide survey", updated: Date.now(), model: cfg.model, sources: [survey], multi: true, nextRef: 1, copyLog: ["**Q: Tide?**", "Installed in 1911 [S1 p3]. It read 4.62 metres [S1 p26]."],
      turns: [{ question: "Tide?", answer: "Installed in 1911 [S1 p3]. It read 4.62 metres [S1 p26].", read: { S1: 2300 } }], messages: [], draft: "", attachments: [], inputMode: "auto" });
    await restoreConversation("old");
  }, SURVEY);
  await page.waitForFunction(() => [...document.querySelectorAll(".chat-a .citation")].every(b => b.kwChecked) && document.querySelector(".chat-a .answer-read"));
  assert.equal(await page.locator(".chat-a .answer-read").textContent(), "[S1] Read: pages 1–3 of 40; page 3 in part");
  assert.deepEqual(await marks(page), [["[S1 p3]", "matched"], ["[S1 p26]", "unsent page"]]);
});
