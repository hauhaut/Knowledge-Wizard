const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

// The "At" chip: ask about the moment of the video you are watching.
const DOT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const TEXT = "## [0:00] Intro\n\n[0:00] Zero.\n\n[1:00] One.\n\n[2:00] Two.\n\n## [3:00] Middle\n\n[3:00] Three.\n\n[4:00] Four.\n\n[5:00] Five.";
const WATCHED = { id: "v1", ref: "S1", kind: "video", title: "Talk", url: "https://www.youtube.com/watch?v=abc", status: "ready", text: TEXT, langName: "English", asr: false, lang: "en",
  chapters: [{ start: 0, title: "Intro" }, { start: 180, title: "Middle" }], media: { site: "youtube", videoId: "abc", duration: 400 } };

// The player of the tab shows the video at `at` seconds. calls collects what the panel asked of it.
const player = (page, at) => page.evaluate(([at, dot]) => {
  window.calls = [];
  chrome.scripting.executeScript = async ({ func, args }) => {
    window.calls.push([func.name, ...args]);
    const op = args[0];
    return [{ result: op === "state" ? { ok: true, at, duration: 400, paused: true, rate: 1, scroll: [0, 0] } : op === "frame" ? { ok: true, at, image: { url: dot, width: 1, height: 1 } } : { ok: true } }];
  };
}, [at, DOT]);
const watching = (page, source = WATCHED) => page.evaluate(async source => { testTabs[0].url = source.url; await refreshMoment(); }, source);

test("the At chip shows on a video page and on the page of a video in the workspace, and nowhere else", async t => {
  const page = await openPanel(t);
  const row = () => page.evaluate(async () => { await refreshMoment(); return !document.getElementById("momentRow").hidden; });
  assert.equal(await row(), false, "an ordinary page");
  await page.evaluate(() => { testTabs[0].url = "https://www.youtube.com/watch?v=abc"; });
  assert.equal(await row(), true, "YouTube");
  await page.evaluate(() => { testTabs[0].url = "https://vimeo.com/76979871"; });
  assert.equal(await row(), true, "Vimeo");
  await page.evaluate(() => { testTabs[0].url = "https://example.test/lecture"; workspace.sources = [{ id: "h", ref: "S1", kind: "article", title: "Lecture", url: "https://example.test/lecture", text: "x", status: "ready", media: { site: "html5", duration: 60 } }]; });
  assert.equal(await row(), true, "a page whose video is a source");
  await page.evaluate(() => { workspace.sources = []; });
  assert.equal(await row(), false);
});

test("clicking At reads the time and shows it, clearing forgets it, and leaving the video's tab forgets it too", async t => {
  const page = await openPanel(t);
  await watching(page);
  await player(page, 754.6);
  await page.locator("#btnMoment").click();
  await page.waitForFunction(() => atMoment);
  assert.deepEqual(await page.evaluate(() => [document.getElementById("momentLabel").textContent, document.getElementById("btnMoment").getAttribute("aria-pressed"), !document.getElementById("btnMomentClear").hidden, !document.getElementById("momentFrameLabel").hidden, atMoment.at, atMoment.frame]),
    ["At 12:34", "true", true, true, 754.6, undefined]);
  await page.locator("#btnMomentClear").click();
  assert.deepEqual(await page.evaluate(() => [atMoment, document.getElementById("momentLabel").textContent, document.getElementById("btnMoment").getAttribute("aria-pressed")]), [null, "At this moment", "false"]);
  await page.locator("#btnMoment").click();
  await page.waitForFunction(() => atMoment);
  await page.evaluate(async () => { testTabs[0].url = "https://example.test/else"; await refreshMoment(); });
  assert.deepEqual(await page.evaluate(() => [atMoment, document.getElementById("momentRow").hidden]), [null, true]);
});

test("the chip's frame is the picture now and its time is that picture's, and the video is left alone", async t => {
  const page = await openPanel(t);
  await watching(page);
  await player(page, 31.2);
  await page.locator("#btnMoment").click();
  await page.waitForFunction(() => atMoment);
  await page.locator("#momentFrame").check();
  await page.waitForFunction(() => atMoment.frame);
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.filter(c => c[1] === "frame"), [["injVideo", "frame", { at: null, width: 1280 }]], "no time given: the frame that shows");
  assert.equal(calls.some(c => c[1] === "restore"), false, "nothing was moved, so nothing is put back");
  assert.deepEqual(await page.evaluate(() => [atMoment.at, atMoment.frame.width, document.getElementById("momentFrame").checked]), [31.2, 1, true]);
  await page.locator("#momentFrame").uncheck();
  await page.waitForFunction(() => !atMoment.frame);
});

test("a question asked at a moment carries the transcript around it, the chapter it is in and the frame, and the moment is used up", async t => {
  const page = await openPanel(t);
  await page.evaluate(source => { workspace.sources = [source]; workspace.id = "w"; chatMessages = [{ role: "assistant", content: "hi" }]; }, WATCHED);
  await watching(page);
  await player(page, 270);
  await page.locator("#btnMoment").click();
  await page.waitForFunction(() => atMoment);
  await page.locator("#momentFrame").check();
  await page.waitForFunction(() => atMoment.frame);
  await page.locator("#chatInput").fill("What does he mean here?");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 1);
  const last = await page.evaluate(() => testRequests[0].body.messages.at(-1).content);
  // 4:30: the window is 3:00-5:00, so the paragraphs at 3:00 (under its chapter heading) and 4:00; the chapter at 4:30 is "Middle", from 3:00
  assert.equal(last[0].text, "What does he mean here?\n\n--- attached file [S2]: Talk · at 4:30 ---\nPlaying at 4:30 (chapter “Middle”).\n\n## [3:00] Middle\n\n[3:00] Three.\n\n[4:00] Four.");
  assert.deepEqual(last.slice(1).map(p => p.type === "text" ? p.text.replace(/captured .*$/, "captured") : p.type), ["Image [S2] Talk · at 4:30: 1 × 1 pixels; captured", "image_url"]);
  await page.waitForFunction(() => !aborter);
  assert.deepEqual(await page.evaluate(() => [atMoment, workspace.sources.map(s => [s.ref, s.status, !!s.media, s.kind]), document.getElementById("momentLabel").textContent]), [null, [["S1", "ready", true, "video"], ["S2", "context", true, "video"]], "At this moment"]);
  await page.locator("#chatInput").fill("And in general?");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 2);
  assert.equal(await page.evaluate(() => JSON.stringify(testRequests[1].body.messages.at(-1).content).includes("attached file")), false, "the next question is asked as usual");
});

test("with no source yet, the page is read for the question and the answer's times play that video", async t => {
  const page = await openPanel(t);
  await page.evaluate(source => { window.reads = 0; window.extract = async () => { window.reads++; return { ...source, fetchedVia: "tab" }; }; }, WATCHED);
  await watching(page);
  await player(page, 10);
  await page.locator("#btnMoment").click();
  await page.waitForFunction(() => atMoment);
  await page.locator("#chatInput").fill("What is said now?");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 1);
  const content = await page.evaluate(() => testRequests[0].body.messages.at(-1).content);
  assert.equal(content, "What is said now?\n\n--- attached file [S1]: Talk · at 0:10 ---\nPlaying at 0:10 (chapter “Intro”).\n\n## [0:00] Intro\n\n[0:00] Zero.", "only the window is sent: the page was never added as a source");
  await page.waitForFunction(() => !aborter);
  assert.deepEqual(await page.evaluate(() => [window.reads, workspace.sources.map(s => [s.ref, s.status])]), [1, [["S1", "context"]]]);
  const chip = await page.evaluate(() => { const el = document.createElement("div"); document.body.append(el); renderMarkdown(el, "He says it at [0:05].", { final: true }); return el.querySelector("button.timestamp")?.dataset.at; });
  assert.equal(chip, "5", "the moment's source can be played from");
});

test("when the page cannot be read for the question, the moment stays for the next try", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { window.extract = async () => { throw new Error("no captions here"); }; });
  await watching(page);
  await player(page, 10);
  await page.locator("#btnMoment").click();
  await page.waitForFunction(() => atMoment);
  await page.locator("#chatInput").fill("What is said now?");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => document.getElementById("err").textContent === "no captions here");
  assert.deepEqual(await page.evaluate(() => [atMoment?.at, document.getElementById("momentLabel").textContent, document.getElementById("chatInput").value]), [10, "At 0:10", "What is said now?"]);
});
