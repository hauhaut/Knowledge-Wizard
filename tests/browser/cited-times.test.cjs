// A time cited from a recording or a video ([S1 1:10], [10:20], [S1 9:00, 12:00]) is a citation of its transcript: checked against
// what the transcript says at that time, counted in the footer, and, where nothing can play it, opening that part of the transcript in
// Sources; a time that plays its video still plays it. The transcript is the talk of tests/live/documents.cjs, whose answer in a live
// run cited [S1 1:10] nine times; the marks are worked by hand from it in the comments.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const TALK = `## [0:00] Introduction

[0:00] Good morning. I am Rosalind Achterberg, and for three years I led the rebuild of the signalling on the Tollard tram network.

[0:24] Today I want to tell you what went well, what went badly, and what we would do differently.

## [1:10] The old system

[1:10] The old system had 1,140 relay boxes along the line, some of them from the nineteen sixties.

[2:05] Faults took hours to find, because nobody had a full drawing of how the boxes were wired.

## [3:30] The rebuild

[3:30] We built a 300 metre test loop at the Edgeworth depot and ran every new component there for a month before it went near a passenger.

[5:15] The replacement itself took 26 nights. We worked only between midnight and five in the morning, so the trams ran every day.

[7:40] The cutover to the new control room happened on 9 September.

## [9:00] Results

[9:00] In the first six months after the cutover, delays caused by signalling fell by 41.5 percent.

[10:20] The project came in at 18.4 million, under its budget of 19 million.

## [12:00] What went wrong

[12:00] We had one serious failure: a frozen point heater in the second week of December stopped the trams on the river section for an afternoon.

## [14:30] What comes next

[14:30] The same system goes onto the Brannock line in 2028.`;
// what the transcript says at the time a paragraph opens with: from the heading of the chapter it opens, if it opens one, to the end of
// the paragraph and the blank line after it
const at = time => {
  const heading = TALK.indexOf(`## [${time}]`), paragraph = TALK.indexOf(`\n[${time}] `) + 1, end = TALK.indexOf("\n\n", paragraph);
  return TALK.slice(heading >= 0 ? heading : paragraph, end < 0 ? TALK.length : end + 2);
};
// a recording transcribed from a file, which nothing can play (16 minutes), and the talk as a video with an address
const RECORDING = { id: "rec", ref: "S1", kind: "audio", title: "Tollard keynote", status: "loaded", prepared: true, text: TALK, media: { site: "file", duration: 960 }, transcript: { engine: "localhost:8000", model: "whisper-1", local: true } };
const VIDEO = { ...RECORDING, id: "vid", kind: "video", url: "https://www.youtube.com/watch?v=tollard1", media: { site: "youtube", videoId: "tollard1", duration: 960 }, transcript: undefined };

// the answer `markdown` to a question over `sources`, sent whole or within a workspace limit of `chars`, once its citations are checked
async function ask(page, markdown, sources, chars = 1000000) {
  return page.evaluate(async ({ markdown, sources, chars }) => {
    await saveCfg({ workspaceChars: chars });
    testAnswers.push(markdown);
    newWorkspace(false); workspace.sources = sources; renderWorkspace(); selectReader("summary");
    document.getElementById("chatInput").value = "What does the talk say?"; await sendFollowUp();
    const last = [...document.querySelectorAll(".chat-a")].at(-1), cited = () => [...last.querySelectorAll(".citation")].filter(b => b.kwCite);
    while (cited().some(b => !b.kwChecked)) await new Promise(r => setTimeout(r, 10));
    return { cites: cited().map(b => [b.textContent, b.dataset.check || null, b.getAttribute("aria-label")]), summary: last.querySelector(".cite-summary")?.textContent,
      chips: last.querySelectorAll("button.timestamp").length, items: [...last.querySelectorAll("li")].map(li => li.textContent), read: [...last.querySelectorAll(".answer-read")].map(e => e.textContent) };
  }, { markdown, sources, chars });
}
const MATCHED = "Its words and figures are in the cited text";

test("a time in a citation of a recording is a citation of its transcript there, checked and counted, and one it does not have stays text", async t => {
  const page = await openPanel(t);
  const answer = await ask(page, [
    // 1:10: the chapter "The old system" and its first paragraph: old, system, 1,140, relay, boxes
    "- The old system had 1,140 relay boxes [S1 1:10]",
    // a bare time, the workspace's one recording: 10:20 holds project, came, 18.4 and million
    "- The project came in at 18.4 million [10:20]",
    // 12:00 is the frozen point heater: none of delays, fell, 41.5, percent, cutover
    "- Delays fell by 41.5 percent after the cutover [S1 12:00]",
    // 9:00 holds delays, fell, 41.5 and percent
    "- Delays fell by 41.5 percent [S1 9:00, 12:00]",
    // 3:30 to 5:15: the test loop, and "for a month"
    "- The test loop ran for a month [S1 3:30-5:15]",
    // past the end of the 16 minutes, and a source that is not in the workspace
    "- The same system goes onto the Brannock line in 2028 [S1 20:00]",
    "- The trams ran every day [S2 5:15]",
  ].join("\n"), [RECORDING]);
  assert.deepEqual(answer.cites, [["[S1 1:10]", "matched", `Inspect Tollard keynote, 1:10. ${MATCHED}`], ["[10:20]", "matched", `Inspect Tollard keynote, 10:20. ${MATCHED}`],
    ["[S1 12:00]", "unmatched", "Inspect Tollard keynote, 12:00. Few of its words are in the cited text: 41.5"], ["[S1 9:00, 12:00]", "matched", `Inspect Tollard keynote, 9:00 and 12:00. ${MATCHED}`],
    ["[S1 3:30-5:15]", "matched", `Inspect Tollard keynote, 3:30–5:15. ${MATCHED}`]]);
  assert.equal(answer.summary, "Citations: ✓ 4 match · ✗ 1 not found");
  assert.equal(answer.chips, 0, "nothing plays a recording that has no address");
  assert.deepEqual(answer.items.slice(5), ["The same system goes onto the Brannock line in 2028 [S1 20:00]", "The trams ran every day [S2 5:15]"]);
  // what each was checked against
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".chat-a .citation")].filter(b => b.kwCite).map(b => quoteText(b.kwCite.source, b.kwCite.page))),
    [at("1:10"), at("10:20"), at("12:00"), at("9:00") + "\n\n" + at("12:00"), at("3:30") + at("5:15")]);
});

// A workspace limit that ends where "We worked only" starts carries the talk to the middle of 5:15: "[5:15] The replacement itself took
// 26 nights. " and nothing of 7:40, 9:00 or 12:00.
test("a moment the request did not carry is ✗ not sent, and one it cut is checked against what it carried", async t => {
  const page = await openPanel(t), cut = TALK.indexOf("We worked only");
  const answer = await ask(page, [
    "- The old system had 1,140 relay boxes [S1 1:10]",
    "- The replacement took 26 nights [S1 5:15]",
    // trams, ran, every, day: in 5:15 past the cut
    "- The trams ran every day [S1 5:15]",
    "- The cutover happened on 9 September [S1 7:40]",
    "- Delays fell by 41.5 percent [S1 9:00, 12:00]",
  ].join("\n"), [RECORDING], cut);
  assert.deepEqual(answer.cites.map(c => c.slice(1)), [["matched", `Inspect Tollard keynote, 1:10. ${MATCHED}`], ["matched", `Inspect Tollard keynote, 5:15. ${MATCHED}`],
    ["unmatched", "Inspect Tollard keynote, 5:15. Few of its words are in the cited text"], ["unsent moment", "Inspect Tollard keynote, 7:40. The cited moment was not sent to the model"],
    ["unsent moments", "Inspect Tollard keynote, 9:00 and 12:00. The cited moments were not sent to the model"]]);
  assert.deepEqual([answer.summary, answer.read], ["Citations: ✓ 2 match · ✗ 3 not found", [`[S1] Read: characters 1–${cut.toLocaleString("en-US")} of ${TALK.length.toLocaleString("en-US")}`]]);
  await page.locator(".chat-a .citation").nth(3).hover();
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-verdict")?.textContent === "✗ The cited moment was not sent to the model · [S1 7:40] Tollard keynote");
  assert.equal(await page.locator("#quotePreview .quote-passage").textContent(), "The cited text is not in what the model was sent of the source. Select the citation to read it in Sources.");
});

test("its preview shows the moment that holds the passage, and it opens Sources at that moment", async t => {
  const page = await openPanel(t);
  await ask(page, "- Delays fell by 41.5 percent [S1 9:00, 12:00]\n- The bridge was repainted in May [S1 12:00]", [RECORDING]);
  const citation = i => page.locator(".chat-a .citation").nth(i);
  await citation(0).hover();
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-verdict")?.textContent === "✓ Its words and figures are in the cited text · [S1 9:00] Tollard keynote");
  // the related passage is the line of 9:00, shown within that moment: none of the heater of 12:00
  assert.equal(await page.locator("#quotePreview mark").textContent(), "[9:00] In the first six months after the cutover, delays caused by signalling fell by 41.5 percent.");
  assert.doesNotMatch(await page.locator("#quotePreview .quote-passage").textContent(), /heater/);
  const open = async i => { await page.locator("#tabSummary").click(); await citation(i).click(); await page.locator("#evidenceTitle").waitFor(); return page.evaluate(() => [$("evidenceTitle").textContent, $("sourceText").textContent, $("evidencePassage").querySelector("mark")?.textContent ?? null]); };
  assert.deepEqual(await open(0), ["[S1] Tollard keynote · 9:00", at("9:00"), "[9:00] In the first six months after the cutover, delays caused by signalling fell by 41.5 percent."]);
  // bridge, repainted, may: in no moment; the citation opens the moment it names
  assert.deepEqual(await open(1), ["[S1] Tollard keynote · 12:00", at("12:00"), null]);
  assert.equal(await page.locator("#passageKind").textContent(), "No matching passage");
});

test("a time that plays its video is checked too, and still plays it; with two recordings a bare time names neither", async t => {
  const page = await openPanel(t);
  const answer = await ask(page, "- The old system had 1,140 relay boxes [S1 1:10]\n- The trams ran every day [5:15]\n- Delays fell by 41.5 percent after the cutover [S1 12:00]", [VIDEO]);
  // 5:15: replacement, 26 nights, midnight to five, "so the trams ran every day"
  assert.deepEqual(answer.cites, [["S1 1:10", "matched", `Play “Tollard keynote” from 1:10. ${MATCHED}`], ["5:15", "matched", `Play “Tollard keynote” from 5:15. ${MATCHED}`],
    ["S1 12:00", "unmatched", "Play “Tollard keynote” from 12:00. Few of its words are in the cited text: 41.5"]]);
  assert.deepEqual([answer.chips, answer.summary], [3, "Citations: ✓ 2 match · ✗ 1 not found"]);
  const calls = await page.evaluate(async () => {
    const calls = [];
    testTabs.splice(0, testTabs.length, { id: 2, windowId: 11, active: false, title: "t", url: "https://www.youtube.com/watch?v=tollard1" });
    chrome.scripting.executeScript = async ({ target, func, args }) => { calls.push(["inject", target.tabId, func.name, args]); return [{ result: { ok: true } }]; };
    chrome.tabs.update = async (id, props) => { calls.push(["tab", id, props]); return testTabs.find(t => t.id === id); };
    chrome.windows = { update: async (id, props) => { calls.push(["window", id, props]); } };
    document.querySelector(".chat-a button.timestamp").click();
    await new Promise(resolve => setTimeout(resolve, 50));
    return calls;
  });
  assert.deepEqual(calls, [["inject", 2, "injVideo", ["seek", { at: 70 }]], ["tab", 2, { active: true }], ["window", 11, { focused: true }]]);
  assert.equal(await page.evaluate(() => $("sourceView").hidden), true, "a time that plays does not open Sources");
  // two recordings: a bare time plays the first it fits, and a time with its reference is that one's citation
  const two = await ask(page, "- The trams ran every day [5:15]\n- The trams ran every day, it says [S2 5:15]", [VIDEO, { ...VIDEO, id: "vid2", ref: "S2", url: "https://www.youtube.com/watch?v=tollard2", media: { ...VIDEO.media, videoId: "tollard2" } }]);
  assert.deepEqual([two.chips, two.cites.map(c => c.slice(0, 2))], [2, [["S2 5:15", "matched"]]]);
});

// The reasoning before an answer is not the answer: a time in it still plays where it can, as before, and is not one of its citations
test("a time in the model's reasoning is not a citation of the answer", async t => {
  const page = await openPanel(t);
  const reasoned = { chunks: [{ choices: [{ delta: { reasoning_content: "The delays are at [S1 9:00] and the relay boxes at [S1 1:10]." } }] }, { choices: [{ delta: { content: "- The old system had 1,140 relay boxes [S1 1:10]" } }] }] };
  for (const [source, chips] of [[RECORDING, 0], [VIDEO, 2]]) {
    const answer = await ask(page, reasoned, [source]);
    assert.deepEqual([answer.cites.map(c => c.slice(0, 2)), answer.summary], [[[source === VIDEO ? "S1 1:10" : "[S1 1:10]", "matched"]], "Citations: ✓ 1 match"]);
    assert.equal(await page.locator(".chat-a .thinking button.timestamp").count(), chips);
    assert.equal(await page.locator(".chat-a .thinking .citation").count(), 0);
  }
});

test("a copied or exported answer keeps each time as it was written, and a pinned answer lists the recording among its sources", async t => {
  const page = await openPanel(t);
  await ask(page, "- The old system had 1,140 relay boxes [S1 1:10]\n- Delays fell by 41.5 percent [S1 9:00, 12:00]", [RECORDING]);
  const html = await page.evaluate(() => exportClone(document.querySelector(".chat-a"), false));
  for (const form of ["[S1 1:10]", "[S1 9:00, 12:00]"]) assert.ok(html.includes(form), form);
  assert.doesNotMatch(html, /✓|✗|<button/);
  await page.locator(".chat-a .answer-tools").getByRole("button", { name: "Pin to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
  assert.ok(note.md.endsWith("[S1 9:00, 12:00]\n\n---\nSources:\n- [S1] Tollard keynote"), note.md);
});

for (const scheme of ["light", "dark"]) test(`the preview of a moment and the moment it opens pass accessibility checks in the ${scheme} theme`, async t => {
  const page = await openPanel(t, { width: 380, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await ask(page, "- The old system had 1,140 relay boxes [S1 1:10]", [RECORDING]);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const check = async name => {
    assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), [], name);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
  };
  await page.locator(".chat-a .citation").hover();
  await page.locator("#quotePreview .quote-verdict").waitFor();
  await check("preview");
  await page.locator("#tabSummary").click();
  await page.locator(".chat-a .citation").click();
  await page.locator("#evidencePreview").waitFor();
  await check("evidence");
});
