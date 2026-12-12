const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

// Recording a tab's audio and transcribing it. Chrome's tab capture cannot be driven from a test (it is allowed only after the user starts
// the extension on the tab), so the service worker, the offscreen recorder and the page's player are played by stand-ins that answer as the
// real ones do; tests/extension/record.test.cjs runs the real recorder and worker.
const reply = require("../fixtures/media/whisper-cpp-jfk.verbose.json");
const ID = "Hv3TqK9wR_e";

// A and B are the chapters of the 22 s video. Recorded in 11 s (twice as fast), the three recorded segments at 0, 6.67 and 8 s are the video's
// at 0, 13.34 and 16 s: the second opens chapter B (from 10 s), its paragraph starts at 0:13, and the first ends at 13.34 s with no gap
const CHAPTERS = `[{ start: 0, title: "A" }, { start: 10, title: "B" }]`;
const DOUBLED = "## [0:00] A\n\n[0:00] And so, my fellow Americans, ask not what your country can\n\n## [0:10] B\n\n[0:13] do for you. Ask what you can do for your country.";
const steps = track => track.map(c => c.slice(0, 3).filter(x => typeof x === "string").join(":"));
const TAB = `const tab = { id: 1, url: "https://www.youtube.com/watch?v=${ID}", title: "A talk" };`;

// 11 s of silence as 16 kHz mono PCM16: the recording that the stand-in recorder hands back
const RECORDING = (() => {
  const frames = 11 * 16000, out = Buffer.alloc(44 + frames * 2);
  out.write("RIFF", 0); out.writeUInt32LE(out.length - 8, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(frames * 2, 40);
  return out.toString("base64");
})();

// The panel with an endpoint set up, Chrome's recording APIs present, and stand-ins for the worker and the player. `track` lists everything
// the panel asked of them. The player is at `at` in a video of `duration` seconds; once playing, it is `step` seconds further on at each look.
// `ports` lists what the panel did with its port to the recorder, each step with the length `track` had then.
async function setup(t, { duration = 22, at = 5, step = 11, hosted = false, audio = true, apis = true } = {}) {
  const page = await openPanel(t), posts = [];
  await page.route("http://127.0.0.1:9099/v1/audio/transcriptions", route => { posts.push(route.request().postDataBuffer()); route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(reply) }); });
  await page.evaluate(([duration, at, step, base64, audio, apis, hosted]) => {
    window.track = []; window.ports = [];
    chrome.runtime.connect = ({ name }) => { ports.push(["connect", name, track.length]); return { postMessage: message => ports.push(["post", message, track.length]), disconnect: () => ports.push(["disconnect", track.length]) }; };
    if (audio) cfg.audio = hosted ? { preset: "groq", base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", language: "" } : { preset: "", base: "http://127.0.0.1:9099/v1", model: "whisper-1", language: "" };
    if (apis) { chrome.offscreen = {}; chrome.tabCapture = {}; }
    chrome.runtime.sendMessage = async msg => {
      track.push(["message", msg.cmd, msg.op]);
      if (msg.op === "stop") return { url: URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: "audio/webm" })) };
      return window.recorderError && msg.op === "start" ? { error: window.recorderError } : { ok: true };
    };
    let clock = at, playing = false;
    chrome.scripting.executeScript = async ({ func, args }) => {
      if (func.name !== "injVideo") return [{ result: { error: "no recording" } }];
      const [op, options] = args, paused = op === "state" && !!window.paused?.(); // window.paused(): this look finds the video paused, where it was
      track.push(["player", op, options]);
      if (op === "seek") { clock = options.at; playing = true; }
      else if (op === "state" && playing && !paused) clock = Math.min(duration, clock + step); // each look finds the video further on
      return [{ result: op === "state" ? { ok: true, at: clock, duration: window.liveStream ? Infinity : duration, paused, rate: 1, ended: clock >= duration, scroll: [0, 0] } : { ok: true } }];
    };
  }, [duration, at, step, RECORDING, audio, apis, hosted]);
  return { page, posts };
}
const call = (page, expression) => page.evaluate(`(async () => { ${expression} })()`).catch(e => ({ failed: e.message }));

test("the tab is played once from the start at the chosen speed, recorded, and the transcript's times are the video's", async t => {
  const { page, posts } = await setup(t);
  const done = await call(page, `${TAB} const r = await transcribeTab(tab, 2, new AbortController().signal, ${CHAPTERS}, 10); return { text: r.text, transcript: r.transcript, duration: r.duration };`);
  assert.equal(done.text, DOUBLED);
  assert.deepEqual([done.transcript, done.duration], [{ engine: "127.0.0.1:9099", model: "whisper-1", local: true }, 22]);
  const track = await page.evaluate(() => track);
  assert.deepEqual(steps(track), ["player:state", "message:recorder:start", "player:seek", "player:state", "player:state", "message:recorder:stop", "message:recorder:close", "player:restore"]);
  assert.deepEqual(track.find(c => c[1] === "seek")[2], { at: 0, rate: 2 }, "from the start, twice as fast");
  assert.deepEqual(track.find(c => c[1] === "restore")[2], { ok: true, at: 5, duration: 22, paused: false, rate: 1, ended: false, scroll: [0, 0] }, "the video goes back to where it was");
  assert.equal(posts.length, 1);
  // a panel closed while it records leaves the recorder with the tab and how its video was, so that the recording ends and the video goes back
  assert.deepEqual(await page.evaluate(() => ports), [["connect", "recorder", 2], ["post", { tabId: 1, state: { ok: true, at: 5, duration: 22, paused: false, rate: 1, ended: false, scroll: [0, 0] } }, 2], ["disconnect", 8]],
    "held from the recorder's start to after the video is back");
});

test("the times are scaled by what was measured, not by the speed asked for", async t => {
  // asked for 1x, but 22 s of video were played in 11 s of sound: the scale is 2
  const fast = await setup(t, { step: 22 });
  assert.equal(await call(fast.page, `${TAB} return (await transcribeTab(tab, 1, new AbortController().signal, ${CHAPTERS}, 10)).text;`), DOUBLED);
  // asked for 2x, but the 11 s video played in its 11 s of sound: the scale is 1, so the second segment (6.67 s) stays in the first chapter
  const slow = await setup(t, { duration: 11, step: 11 });
  assert.equal(await call(slow.page, `${TAB} return (await transcribeTab(tab, 2, new AbortController().signal, ${CHAPTERS}, 10)).text;`), "## [0:00] A\n\n[0:00] And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country.");
});

test("Stop while recording ends the recording, closes the recorder and puts the video back", async t => {
  const { page } = await setup(t, { duration: 3600, step: 1 });
  const failed = await call(page, `${TAB} const stop = new AbortController(); setTimeout(() => stop.abort(), 80); try { await transcribeTab(tab, 1, stop.signal, [], 20); return "finished"; } catch (e) { return e.name; }`);
  assert.equal(failed, "AbortError");
  const track = await page.evaluate(() => track);
  assert.deepEqual(steps(track).filter(x => x.startsWith("message")), ["message:recorder:start", "message:recorder:stop", "message:recorder:close"], "the recorder is stopped before it is let go, since a digest may keep its document open; no transcription of a recording that was cancelled");
  assert.equal(track.at(-1)[1], "restore");
});

// A video that is paused and does not move (a page that refuses to start it, someone who paused it) records silence for as long as it is
// left, and the line says "Recording 0:00 of ..." the whole time: after a few looks that find it where it was, the recording ends with
// a message, the recorder stopped and the video put back. A pause that ends sooner is waited out, and so is a video that is playing but
// waits for data (it is not paused).
test("a paused video that does not move ends the recording with a message; a short pause and a video that buffers are waited for", async t => {
  const stuck = await setup(t, { duration: 3600, step: 1 });
  await stuck.page.evaluate(() => { window.paused = () => true; });
  const message = await call(stuck.page, `${TAB} const stop = new AbortController(); setTimeout(() => stop.abort(), 2000); try { await transcribeTab(tab, 1, stop.signal, [], 5); return "recorded"; } catch (e) { return e.name === "AbortError" ? "it went on until Stop" : e.message; }`);
  assert.equal(message, "The video is paused and does not move, so there is nothing to record. Play it in its tab, then try again.");
  const track = await stuck.page.evaluate(() => track);
  const looks = track.filter(c => c[1] === "state").length - 1; // the first look is the one before the recording starts
  assert.ok(looks >= 3 && looks <= 10, "a few looks, not one and not for ever: " + looks);
  assert.deepEqual(steps(track).slice(-3), ["message:recorder:stop", "message:recorder:close", "player:restore"], "the recorder is stopped and the video put back");
  assert.equal(stuck.posts.length, 0, "nothing of it was transcribed");

  // paused for the first three looks after the recording started, then it plays: recorded as if nothing happened
  const short = await setup(t);
  await short.page.evaluate(() => { let looks = 0; window.paused = () => ++looks >= 2 && looks <= 4; }); // look 1 is the one before the recording starts
  assert.equal(await call(short.page, `${TAB} return (await transcribeTab(tab, 1, new AbortController().signal, ${CHAPTERS}, 5)).text;`), DOUBLED);

  // playing, but not moving: waited for, for far longer than a few looks
  const buffering = await setup(t, { duration: 3600, step: 0 });
  const outcome = call(buffering.page, `${TAB} window.halt = new AbortController(); try { await transcribeTab(tab, 1, halt.signal, [], 5); return "recorded"; } catch (e) { return e.name === "AbortError" ? "went on until Stop" : e.message; }`);
  await buffering.page.waitForFunction(() => track.filter(c => c[1] === "state").length > 20); // far more looks than a few, and still looking
  await buffering.page.evaluate(() => halt.abort());
  assert.equal(await outcome, "went on until Stop");
});

test("when Chrome has not been told to allow the tab, the user is told how to, and nothing is moved", async t => {
  const { page } = await setup(t);
  await page.evaluate(() => { window.recorderError = "Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured."; });
  const failed = await call(page, `${TAB} try { await transcribeTab(tab, 1, new AbortController().signal, [], 10); } catch (e) { return e.message; }`);
  assert.equal(failed, "Chrome records a tab only after you start the extension from it: right-click the page and choose “Transcribe this tab's audio”, or press the toolbar button on it, then try again.");
  assert.deepEqual(steps(await page.evaluate(() => track)), ["player:state", "message:recorder:start", "message:recorder:close"], "it looked at the player and asked to record, then let the recorder go: a start that was refused holds nothing; the video is not touched");
});

test("nothing is recorded when there is no endpoint, from a hosted one in a local-only workspace, without a length or without Chrome's APIs", async t => {
  const attempt = page => call(page, `${TAB} try { await transcribeTab(tab, 1); } catch (e) { return e.message; }`);
  const none = await setup(t, { audio: false });
  assert.equal(await attempt(none.page), "Transcription is not set up. Choose an endpoint and model in Settings → Audio.");
  assert.equal((await none.page.evaluate(() => track)).length, 0);
  const hosted = await setup(t, { hosted: true });
  await hosted.page.evaluate(() => { workspace.localOnly = true; });
  assert.equal(await attempt(hosted.page), "This workspace is local only, and the transcription endpoint api.groq.com is not on this machine or network.");
  const live = await setup(t);
  await live.page.evaluate(() => { window.liveStream = true; });
  assert.match(await attempt(live.page), /no known length \(a live stream\?\)/);
  assert.deepEqual(steps(await live.page.evaluate(() => track)), ["player:state"], "only a look at the player");
  const firefox = await setup(t, { apis: false });
  assert.equal(await attempt(firefox.page), "Recording a tab's audio needs Chrome. Attach the file or add its direct address instead.");
});

// ---------- the offer when a video has no captions ----------
// What injYtData and injYtTranscript answer for a video that has none: the details of the video, and the failure of every caption route
const NO_CAPTIONS = `chrome.scripting.executeScript = ((player) => async (call) => {
  const { func } = call;
  if (func.name === "injYtData") return [{ result: { ok: true, videoId: "${ID}", title: "A talk", author: "Foundry Lane Talks", duration: 22, storyboard: "", chapters: ${CHAPTERS}, tracks: [], itCtx: null, itVer: "", tParams: "", potUrl: "" } }];
  if (func.name === "injYtTranscript") return [{ result: { error: "no transcript from any path (video may have no captions)", detail: "no caption track listed" } }];
  return player(call);
})(chrome.scripting.executeScript);`;
const offers = page => page.locator("#mediaOffers .offer");
const startRead = (page, expression = "") => page.evaluate(`${NO_CAPTIONS} window.controller = new AbortController(); window.reading = extractVideo({ id: 1, url: "https://www.youtube.com/watch?v=${ID}", title: "A talk" }, controller.signal).then(s => ({ ok: s }), e => ({ failed: e.name === "AbortError" ? "aborted" : e.message })); ${expression}; undefined`); // the promise stays in window.reading: evaluate must not wait for it
const outcome = page => page.evaluate(() => reading);

test("a video without captions offers to record and transcribe its audio, and says where the audio goes", async t => {
  const { page } = await setup(t);
  await startRead(page);
  await offers(page).waitFor();
  assert.equal(await offers(page).locator("p").textContent(), "No captions for “A talk”. Transcribe its audio instead? The video plays once, silently, while it is recorded. The audio stays on this network (127.0.0.1:9099).");
  assert.deepEqual(await offers(page).locator("button").allTextContents(), ["Transcribe", "At 2× speed", "Not now"]);
  await offers(page).getByRole("button", { name: "At 2× speed" }).click();
  const { ok: source } = await outcome(page);
  assert.equal(await offers(page).count(), 0, "the offer is gone once answered");
  assert.deepEqual([source.kind, source.title, source.author, source.chapters, source.media, source.transcript.model, source.available], ["video", "A talk", "Foundry Lane Talks", [{ start: 0, title: "A" }, { start: 10, title: "B" }], { site: "youtube", videoId: ID, duration: 22, storyboard: "" }, "whisper-1", []]);
  assert.equal(source.text, DOUBLED);
  assert.equal((await page.evaluate(() => track)).find(c => c[1] === "seek")[2].rate, 2);
});

test("saying no gives the failure the caption routes had, as before", async t => {
  const { page } = await setup(t);
  await startRead(page);
  await offers(page).getByRole("button", { name: "Not now" }).click();
  assert.deepEqual(await outcome(page), { failed: "no transcript from any path (video may have no captions) (no caption track listed)" });
  assert.equal(await offers(page).count(), 0);
  assert.equal((await page.evaluate(() => track)).length, 0, "nothing was recorded");
});

test("Stop withdraws the offer", async t => {
  const { page } = await setup(t);
  await startRead(page);
  await offers(page).waitFor();
  await page.evaluate(() => controller.abort());
  assert.deepEqual(await outcome(page), { failed: "aborted" });
  assert.equal(await offers(page).count(), 0);
});

test("in the pop-out layout the offers area takes no room until there is an offer, which then spans the source bar like any notice", async t => {
  const page = await openPanel(t, { width: 1280, height: 800 });
  await page.goto(page.url().split("?")[0] + "?expanded=1"); // the grid layout of the pop-out window
  await page.waitForFunction(() => document.getElementById("target").textContent.includes("Document 1"));
  await page.evaluate(() => { cfg.audio = { preset: "", base: "http://127.0.0.1:9099/v1", model: "whisper-1", language: "" }; chrome.offscreen = {}; chrome.tabCapture = {}; });
  const height = () => page.evaluate(() => document.querySelector(".source-bar").getBoundingClientRect().height);
  const withArea = await height();
  await page.evaluate(() => { document.getElementById("mediaOffers").style.display = "none"; });
  assert.equal(withArea, await height(), "an empty offers area is as good as absent");
  await page.evaluate(() => { document.getElementById("mediaOffers").style.display = ""; });
  const widths = await page.evaluate(() => {
    const note = document.getElementById("contentNotice"); note.textContent = "A notice"; note.hidden = false;
    const width = el => Math.round(el.getBoundingClientRect().width), notice = width(note);
    note.hidden = true;
    offerTranscription({ title: "A talk" }, "no captions", new AbortController().signal).catch(() => {});
    return [width(document.querySelector("#mediaOffers .offer")), notice, width(document.querySelector(".source-bar"))];
  });
  assert.equal(widths[0], widths[1], "as wide as the notice that spans the bar");
  assert.ok(widths[0] > 0.6 * widths[2], "and not squeezed into the first column");
});

test("without an endpoint the offer points to Settings, and a hosted endpoint is named as the internet", async t => {
  const none = await setup(t, { audio: false });
  await startRead(none.page);
  await offers(none.page).waitFor();
  assert.equal(await offers(none.page).locator("p").textContent(), "No captions for “A talk”. Transcription is not set up. Choose an endpoint and model in Settings → Audio.");
  assert.deepEqual(await offers(none.page).locator("button").allTextContents(), ["Open Audio settings", "Not now"]);
  await offers(none.page).getByRole("button", { name: "Open Audio settings" }).click();
  assert.match((await outcome(none.page)).failed, /^no transcript from any path/);
  assert.equal(await none.page.locator("#viewSettings").isVisible(), true);
  const hosted = await setup(t, { hosted: true });
  await startRead(hosted.page);
  await offers(hosted.page).waitFor();
  assert.match(await offers(hosted.page).locator("p").textContent(), /The audio goes over the internet to api\.groq\.com\.$/);
});

test("where the browser cannot record a tab there is no offer, and the failure says what to do instead", async t => {
  const { page } = await setup(t, { apis: false });
  await startRead(page);
  assert.equal((await outcome(page)).failed, "no transcript from any path (video may have no captions) (no caption track listed). This browser cannot record a tab's audio: attach the audio as a file or add its direct address instead.");
  assert.equal(await offers(page).count(), 0);
});

test("a page with a video, no readable text and no captions offers the same, and the recording becomes the page's source", async t => {
  const { page } = await setup(t);
  await page.evaluate(() => {
    const player = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async call => call.func.name === "injPage" ? [{ result: { error: "could not find readable text on this page", video: true } }] : call.func.name === "injVideo" && call.args[0] === "tracks" ? [{ result: { ok: true, duration: 22, tracks: [] } }] : player(call);
    testTabs[0].url = "https://example.test/lecture"; window.reading = extract("auto", 1, new AbortController().signal).then(s => ({ ok: s }), e => ({ failed: e.message }));
  });
  await offers(page).waitFor();
  assert.match(await offers(page).locator("p").textContent(), /^No captions for “Document 1”\./);
  await offers(page).getByRole("button", { name: "Transcribe" }).click();
  const { ok: source } = await outcome(page);
  assert.deepEqual([source.kind, source.title, source.url, source.media, source.text.startsWith("[0:00] And so")], ["video", "Document 1", "https://example.test/lecture", { site: "html5", duration: 22 }, true]);
  await page.evaluate(() => { window.reading = extract("auto", 1, new AbortController().signal).then(s => ({ ok: s }), e => ({ failed: e.message })); });
  await offers(page).waitFor();
  await offers(page).getByRole("button", { name: "Not now" }).click();
  assert.deepEqual(await outcome(page), { failed: "could not find readable text on this page" });
});

test("the context menu item reads the tab by listening: its source is the recording's transcript", async t => {
  const { page } = await setup(t);
  const source = await page.evaluate(async () => { testTabs[0].url = "https://www.youtube.com/watch?v=abc"; const s = await extract("record", 1, new AbortController().signal); return { kind: s.kind, title: s.title, media: s.media, transcript: s.transcript.model, text: s.text.slice(0, 13) }; });
  assert.deepEqual(source, { kind: "video", title: "Document 1", media: { site: "youtube", videoId: "abc", duration: 22 }, transcript: "whisper-1", text: "[0:00] And so" });
});
