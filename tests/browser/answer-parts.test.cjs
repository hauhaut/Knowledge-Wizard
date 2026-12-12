// Answer from all of it, pressed under an answer whose request cut a source, with scripted model answers. The survey is the one of
// tests/unit/answer-parts.test.cjs, where every number below is worked out: 40 pages of 1,000 characters; with a limit of 20,000 a
// question carries part of it and a part takes 18,000, so the parts are pages 1-17, 18-34 and 35-40, and the run is 3 + 1 requests.
// The harness's model server, model.test, is not on this machine or network: a hosted connection, whose requests the button says are billed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const FACTS = { 3: "The Kelder tide gauge was installed in 1911.", 26: "The tide gauge at Kelder read 4.62 metres on 3 March.", 32: "Kelder tide records show the highest reading in 1953." };
const P = Array.from({ length: 40 }, (_, i) => FACTS[i + 1] ? FACTS[i + 1] + " " + exactly(1000 - FACTS[i + 1].length - 1, `Survey page ${i + 1} line`) : exactly(1000, `Survey page ${i + 1} line`));
const SURVEY = { id: "survey", ref: "S1", title: "Tide survey", url: "https://example.test/survey.pdf", kind: "pdf", status: "loaded", prepared: true, text: P.join("\n\n"), totalChars: 40078,
  pages: P.map((text, i) => ({ number: i + 1, start: i * 1002, text })), pagesRead: 40, totalPages: 40 };
const QUESTION = "List every reading of the Kelder tide gauge.";
const NOTES = ["- Installed in 1911 [S1 p3]", "- Read 4.62 metres on 3 March [S1 p26]\n- Highest reading in 1953 [S1 p32]", "Nothing on this."];
const FINAL = "- Installed in 1911 [S1 p3]\n- Read 4.62 metres on 3 March [S1 p26]\n- The highest reading was in 1953 [S1 p32]";
const BUTTON = "Answer from all of it (4 more requests to model.test, each billed)";

const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
const phase = page => page.locator("#phase").textContent();
const checked = page => page.waitForFunction(() => [...document.querySelectorAll(".chat-a .citation")].every(b => b.kwChecked));
const marks = page => page.evaluate(() => [...document.querySelectorAll(".chat-a .citation")].map(b => [b.textContent, b.dataset.check]));
const axeViolations = async page => {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page.evaluate(async () => (await axe.run(document.querySelector(".chat-a"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(" ")}`));
};
// the survey as the workspace's one source, and the question, answered from its beginning and passages
async function asked(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(async survey => { await saveCfg({ workspaceChars: 20000, maxChars: 20000, rememberHistory: true }); newWorkspace(false); workspace.sources = [survey]; renderWorkspace(); await saveConversation(); }, SURVEY);
  await page.evaluate(() => testAnswers.push("It read 4.62 metres on 3 March [S1 p26]."));
  await page.locator("#chatInput").fill(QUESTION);
  await page.locator("#btnSend").click();
  await idle(page);
  await checked(page);
  return page;
}

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1240, "light"], [1240, "dark"]]) test(`Answer from all of it at ${width}px in the ${scheme} theme: the cost, the progress, the answer, its citations and the line`, async t => {
  const page = await asked(t, { width, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  const footer = page.locator(".chat-a .answer-info"), button = footer.getByRole("button", { name: BUTTON });
  assert.equal(await footer.locator(".answer-read").textContent(), "[S1] Read: pages 1–14 of 40; page 14 in part; also 2 passages on the question");
  await button.waitFor();
  const box = await button.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) { await button.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/answer-button-${width}-${scheme}.png` }); }

  await page.evaluate(() => { testHold = true; });
  const before = await page.evaluate(() => testRequests.length);
  await button.click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  assert.equal(await phase(page), "Part 1 of 3…");
  assert.equal(await page.locator("#btnStop").isVisible(), true);
  const parts = await page.evaluate(n => testRequests.slice(n).map(r => r.body.messages[1].content), before);
  assert.deepEqual(parts.map(content => [...content.matchAll(/\[S1 p(\d+)\]\n/g)].map(m => Number(m[1]))), [Array.from({ length: 17 }, (_, i) => i + 1), Array.from({ length: 17 }, (_, i) => i + 18), [35, 36, 37, 38, 39, 40]]);
  assert.ok(parts[2].endsWith(`(pages 35–40). Write the notes an answer to the question below will be made from: everything this part says that bears on it, one line each, each with its citation as the text gives it ([S1 p35]). If it says nothing that bears on it, write only: Nothing on this. No introduction, no conclusion, no drawing.\n\nQuestion: ${QUESTION}`), parts[2].slice(-400));
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/answer-progress-${width}-${scheme}.png` });
  for (const k of [0, 1, 2]) await page.evaluate(([n, k, notes]) => testRequests[n + k].finish(notes), [before, k, NOTES[k]]);
  await page.waitForFunction(n => testRequests.length === n + 4, before);
  assert.equal(await phase(page), "Answering from the notes of 3 parts…");
  const last = await page.evaluate(n => testRequests[n + 3].body.messages.slice(1).map(m => m.content), before);
  assert.deepEqual(last.slice(-1), [QUESTION]);
  assert.ok(last[0].includes("Notes on the 3 parts of [S1] Tide survey that bear on the question, in order. They stand for all of its text; keep their citations.\n\n### Part 1: pages 1–17\n\n- Installed in 1911 [S1 p3]"), last[0].slice(0, 400));
  await page.evaluate(([n, text]) => testRequests[n + 3].finish(text), [before, FINAL]);
  await idle(page);
  await checked(page);

  // the answer replaces the one from the beginning and passages; its citations are checked against the survey's own pages
  assert.equal(await page.locator(".chat-a").count(), 1);
  assert.deepEqual(await marks(page), [["[S1 p3]", "matched"], ["[S1 p26]", "matched"], ["[S1 p32]", "matched"]]);
  assert.equal(await footer.locator(".answer-read").textContent(), "[S1] Read: all 40 pages, in 3 parts");
  assert.equal(await footer.getByRole("button", { name: /Answer from all of it/ }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(await axeViolations(page), []);
  if (process.env.TEST_SHOTS) { await footer.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/answer-done-${width}-${scheme}.png` }); }
});

test("Stop during the parts keeps the answer it had, and what a run made survives a reload", async t => {
  const page = await asked(t);
  await page.evaluate(() => { testHold = true; });
  const before = await page.evaluate(() => testRequests.length);
  await page.locator(".chat-a .answer-info").getByRole("button", { name: BUTTON }).click();
  await page.waitForFunction(n => testRequests.length === n + 3, before);
  await page.locator("#btnStop").click();
  await idle(page);
  assert.equal(await page.locator("#err").isVisible(), false);
  assert.equal(await page.locator(".chat-a p").first().textContent(), "It read 4.62 metres on 3 March [S1 p26].");
  assert.equal(await page.evaluate(n => testRequests.length - n, before), 3, "no answer request after Stop");
  // a run that ends: the answer from the notes, kept with its parts through a reload
  await page.evaluate(() => { testHold = false; });
  await page.evaluate(([notes, final]) => testAnswers.push(...notes, final), [NOTES, FINAL]);
  await page.locator(".chat-a .answer-info").getByRole("button", { name: BUTTON }).click();
  await idle(page);
  await page.evaluate(async () => { await historyWrites; });
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".chat-a .answer-read"));
  await checked(page);
  assert.equal(await page.locator(".chat-a .answer-read").textContent(), "[S1] Read: all 40 pages, in 3 parts");
  assert.deepEqual(await marks(page), [["[S1 p3]", "matched"], ["[S1 p26]", "matched"], ["[S1 p32]", "matched"]]);
  assert.equal(await page.locator(".chat-a .answer-info").getByRole("button", { name: /Answer from all of it/ }).count(), 0);
});
