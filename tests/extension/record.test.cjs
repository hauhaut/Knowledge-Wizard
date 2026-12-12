const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The real service worker and offscreen recorder in Chromium. Tab capture itself is allowed by Chrome only for a tab the user started the
// extension on (a toolbar click, the shortcut or a menu item), which a test cannot do. So most tests feed the recorder an audio stream of
// its own and check the worker's refusal of a tab that was not started; one runs the whole path on a real tab with Chromium's own
// --allowlisted-extension-id switch standing in for the user's start.
const VIDEO = readFileSync(resolve(__dirname, "../fixtures/media/colors.webm"));
const reply = readFileSync(resolve(__dirname, "../fixtures/media/whisper-cpp-jfk.verbose.json"));
const ATOM = readFileSync(resolve(__dirname, "../fixtures/feeds/leafcut-releases.atom"));
// 2.5 s of a 440 Hz tone at amplitude 0.5: 16 kHz mono PCM16, the sound of the tone page
const TONE = (() => {
  const frames = 40000, out = Buffer.alloc(44 + frames * 2);
  out.write("RIFF", 0); out.writeUInt32LE(out.length - 8, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) out.writeInt16LE(Math.round(16384 * Math.sin(2 * Math.PI * 440 * i / 16000)), 44 + i * 2);
  return out;
})();

// digest: a digest can run in the extension, reading /slow-feed, which the server answers when the test calls releaseFeed(); feedAsked
// settles once the digest has asked for it
async function launch(t, { capture = false, digest = false } = {}) {
  const feedAsked = Promise.withResolvers(), feedGate = Promise.withResolvers();
  const posts = [], site = createServer((req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/slow-feed") { feedAsked.resolve(); return feedGate.promise.then(() => { res.setHeader("Content-Type", "application/atom+xml; charset=utf-8"); res.end(ATOM); }); }
    if (path === "/v1/chat/completions") return req.on("data", () => {}).on("end", () => { res.setHeader("Content-Type", "text/event-stream"); res.end('data: {"choices":[{"delta":{"content":"Version 6 is out [S1]."}}]}\n\ndata: [DONE]\n\n'); });
    if (path === "/colors.webm") { res.writeHead(200, { "Content-Type": "video/webm", "Content-Length": VIDEO.length }); return res.end(VIDEO); }
    if (path === "/tone.wav") { res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": TONE.length }); return res.end(TONE); }
    if (path === "/v1/audio/transcriptions") {
      const body = []; // what the server is sent is kept: it is the audio that came out of the recorder
      return req.on("data", part => body.push(part)).on("end", () => { posts.push(Buffer.concat(body)); res.setHeader("Content-Type", "application/json"); res.end(reply); });
    }
    res.setHeader("Content-Type", "text/html");
    res.end(["/tone.html", "/quiet.html", "/loop.html"].includes(path) ? `<!doctype html><title>Tone</title><video id="v" src="/tone.wav" ${path === "/quiet.html" ? "muted" : ""} ${path === "/loop.html" ? "loop" : ""}></video>` : '<!doctype html><title>Colors</title><video id="v" src="/colors.webm" muted></video>');
  });
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const origin = `http://127.0.0.1:${site.address().port}`, extension = resolve(__dirname, "../..");
  // headless Chromium is silent by default (--mute-audio), which a recording of real sound must not be
  const open = allowed => started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", ignoreDefaultArgs: allowed ? ["--mute-audio"] : [], args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--autoplay-policy=no-user-gesture-required", ...(allowed ? [`--allowlisted-extension-id=${allowed}`] : [])] }));
  let context = await open();
  if (capture) { // the extension's id comes from the folder it is loaded from, so a first run tells it
    const first = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker"), id = new URL(first.url()).host;
    await context.close();
    context = await open(id);
  }
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(([endpoint, base, digest]) => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: digest, followUps: "off", audio: { preset: "", base, model: "whisper-test", language: "" } }), [origin, origin + "/v1", digest]);
  const id = new URL(worker.url()).host, panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  return { context, panel, origin, id, worker, posts, feedAsked: feedAsked.promise, releaseFeed: feedGate.resolve };
}
const ask = (panel, message) => panel.evaluate(message => chrome.runtime.sendMessage(message), message);

test("the recorder records a stream, and the panel reads the recording through the address it is given", async t => {
  const { context, panel, id } = await launch(t);
  const recorder = await context.newPage();
  await recorder.goto(`chrome-extension://${id}/src/background/offscreen.html`);
  // two seconds of a 440 Hz tone, as a MediaStream the way tab capture hands one over
  const began = Date.now();
  await recorder.evaluate(() => {
    const audio = new AudioContext(), tone = audio.createOscillator(), out = audio.createMediaStreamDestination();
    tone.frequency.value = 440; tone.connect(out); tone.start();
    startStream(out.stream);
  });
  await panel.waitForTimeout(2500);
  const stopped = await ask(panel, { target: "offscreen", op: "stop" });
  assert.match(stopped.url, /^blob:chrome-extension:\/\//);
  // from before it started to after it stopped, as this test saw it: a busy machine stretches both alike (6.85 s once, against a fixed 6)
  const ran = (Date.now() - began) / 1000;
  assert.ok(stopped.seconds >= 2 && stopped.seconds <= ran, `the recording lasted as long as it ran: ${stopped.seconds} of ${ran}`);
  const heard = await panel.evaluate(async url => {
    const bytes = await (await fetch(url)).arrayBuffer(), decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes), samples = decoded.getChannelData(0);
    let sum = 0; for (const x of samples) sum += x * x;
    return { seconds: decoded.duration, rms: Math.sqrt(sum / samples.length) };
  }, stopped.url);
  assert.ok(heard.seconds > 1.5 && heard.seconds < 4, "decoded length " + heard.seconds);
  assert.ok(heard.rms > 0.2, "the tone is in the recording: " + heard.rms);
  assert.match((await ask(panel, { target: "offscreen", op: "stop" })).error, /Nothing is being recorded/, "a second stop has nothing to stop");
});

test("a stream id that Chrome does not know is reported by the recorder, not swallowed", async t => {
  const { context, panel, id } = await launch(t);
  await (await context.newPage()).goto(`chrome-extension://${id}/src/background/offscreen.html`);
  const answer = await ask(panel, { target: "offscreen", op: "start", streamId: "not-a-stream" });
  assert.equal(typeof answer.error, "string");
});

test("a tab the extension was not started on is refused by Chrome, no recording document is made, and the panel says what to do", async t => {
  const { context, panel, origin } = await launch(t);
  const page = await context.newPage();
  await page.goto(origin + "/video.html");
  await page.waitForFunction(() => document.getElementById("v").readyState >= 1);
  const tabId = await panel.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, origin + "/video.html");
  const answer = await ask(panel, { cmd: "recorder", op: "start", tabId });
  assert.match(answer.error, /invoked|activeTab/i, "Chrome's own words, which the panel's hint is keyed on: " + answer.error);
  assert.equal((await panel.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }))).length, 0);
  assert.deepEqual(await ask(panel, { cmd: "recorder", op: "close" }), { ok: true }, "closing when there is no document is not an error");
  const message = await panel.evaluate(async tabId => transcribeTab(await chrome.tabs.get(tabId), 1, new AbortController().signal).then(() => "recorded", e => e.message), tabId);
  assert.equal(message, "Chrome records a tab only after you start the extension from it: right-click the page and choose “Transcribe this tab's audio”, or press the toolbar button on it, then try again.");
  assert.equal(await page.evaluate(() => [document.getElementById("v").currentTime, document.getElementById("v").paused]).then(a => a.join()), "0,true", "the video was not touched");
});

// The WAV inside a multipart body, and its loudness: the root of the mean square of its samples, 0..1
const wavOf = body => { const text = body.toString("latin1"), start = text.indexOf("\r\n\r\n", text.indexOf('name="file"')) + 4; return body.subarray(start, text.indexOf("\r\n--", start)); };
const loudness = wav => { let sum = 0; const n = (wav.length - 44) / 2; for (let i = 0; i < n; i++) sum += (wav.readInt16LE(44 + 2 * i) / 32768) ** 2; return Math.sqrt(sum / n); };

test("the sound of a real tab reaches the server through tab capture, the recorder and the panel, and a muted tab reaches it as silence", async t => {
  const { context, panel, origin, posts } = await launch(t, { capture: true });
  const record = async path => {
    const page = await context.newPage();
    await page.goto(origin + path);
    await page.waitForFunction(() => document.getElementById("v").readyState >= 1);
    posts.length = 0;
    const text = await panel.evaluate(async url => transcribeTab((await chrome.tabs.query({ url }))[0], 1, new AbortController().signal, [], 200).then(r => r.text, e => "failed: " + e.message), origin + path);
    await page.close();
    return { text, wav: wavOf(posts[0]) };
  };
  const tone = await record("/tone.html");
  assert.match(tone.text, /^\[0:00\] And so/, "recorded, sent and read back: " + tone.text);
  assert.deepEqual([tone.wav.toString("latin1", 0, 4), tone.wav.readUInt16LE(22), tone.wav.readUInt32LE(24)], ["RIFF", 1, 16000], "the format every server reads");
  // a 440 Hz tone of amplitude 0.5 has a loudness of 0.35; the quiet moments around it in the recording bring that to about 0.3
  assert.ok(loudness(tone.wav) > 0.2, "the tone is in what was recorded: " + loudness(tone.wav));
  const seconds = (tone.wav.length - 44) / 32000;
  assert.ok(seconds > 2 && seconds < 5, "about as long as the tone played, with a moment either side: " + seconds);
  const quiet = await record("/quiet.html");
  assert.ok(loudness(quiet.wav) < 0.005, "the same page muted records silence, so the check above tells sound from none: " + loudness(quiet.wav));
});

// A digest that is running keeps the shared document when the recorder lets go of it. Stop has to end the recording first: left on, it
// keeps the tab captured, and silent, until the digest is done.
test("Stop during a tab recording ends the recorder even when a running digest keeps the document open", async t => {
  const { context, panel, origin, worker, feedAsked, releaseFeed } = await launch(t, { capture: true, digest: true });
  const documents = () => worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }).then(c => c.length));
  await panel.evaluate(feed => saveCfg({ digests: [{ id: "d1", name: "Slow feed", urls: [feed], searches: [], every: 10080, at: "", prompt: "Summarize.", target: cfg.selection, localOnly: false, keep: 5, language: "English" }] }), origin + "/slow-feed");
  assert.deepEqual(await ask(panel, { cmd: "digest", op: "run", id: "d1" }), { ok: true });
  await feedAsked; // the digest is reading, in the document the recorder is about to share
  const page = await context.newPage();
  await page.goto(origin + "/tone.html");
  await page.waitForFunction(() => document.getElementById("v").readyState >= 1);
  const outcome = await panel.evaluate(async url => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1500);
    return transcribeTab((await chrome.tabs.query({ url }))[0], 1, stop.signal, [], 100).then(() => "finished", e => e.name);
  }, origin + "/tone.html");
  assert.equal(outcome, "AbortError");
  assert.equal(await documents(), 1, "the digest still has the document");
  const asked = await ask(panel, { target: "offscreen", op: "stop" });
  assert.match(String(asked.error), /Nothing is being recorded/, "Stop ended the recording; asked again, the recorder has nothing: " + JSON.stringify(asked));
  releaseFeed();
  for (let i = 0; i < 100 && await documents(); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(await documents(), 0, "the document goes with the digest");
});

// A recording a closed panel left on ends with it (the test below), and a start ends any recording still on all the same: the next one has
// its own sound only, of another tab as of the same one (Chrome gives no stream for a tab it captures).
test("a recording that a closed panel left on is over when the next one starts, of another tab or of the same one", async t => {
  const { context, panel, origin, id, posts } = await launch(t, { capture: true });
  const open = async path => { const page = await context.newPage(); await page.goto(origin + path); await page.waitForFunction(() => document.getElementById("v").readyState >= 1); return page; };
  const record = (from, path) => from.evaluate(async url => transcribeTab((await chrome.tabs.query({ url }))[0], 1, new AbortController().signal, [], 200).then(() => "recorded", e => "failed: " + e.message), origin + path);
  // a recording of the looping tone that its panel never ends: the panel is closed a second in, with its script and its Stop
  const abandon = async () => {
    const closing = await context.newPage(), page = await open("/loop.html");
    await closing.goto(`chrome-extension://${id}/src/panel/panel.html`);
    await closing.evaluate(() => panelReady);
    record(closing, "/loop.html").catch(() => {}); // not waited for: its page goes away under it
    await new Promise(r => setTimeout(r, 1000));
    await closing.close();
    return page;
  };
  const left = await abandon(), quiet = await open("/quiet.html");
  posts.length = 0;
  assert.equal(await record(panel, "/quiet.html"), "recorded", "another tab, a muted one, is recorded");
  assert.ok(loudness(wavOf(posts[0])) < 0.005, "and holds its silence, not the tone of the tab that was left: " + loudness(wavOf(posts[0])));
  await left.close(); await quiet.close();
  const again = await abandon();
  posts.length = 0;
  assert.equal(await record(panel, "/loop.html"), "recorded", "the same tab, whose recording was left on, is recorded again");
  assert.ok(loudness(wavOf(posts[0])) > 0.2, "with its tone: " + loudness(wavOf(posts[0])));
  await again.close();
});

// A panel that is closed while it records sends nothing, and Chrome may have stopped the worker by then. The recording page notices the
// panel's port drop: the recording ends, so Chrome captures the tab no more and it is heard again, the video plays at its own speed again,
// and the recording page is closed.
test("a recording whose panel is closed ends: the tab is no longer captured, its video plays at its own speed, and the recording page goes", async t => {
  const { context, panel, origin, id, worker } = await launch(t, { capture: true });
  const page = await context.newPage();
  await page.goto(origin + "/loop.html");
  await page.waitForFunction(() => document.getElementById("v").readyState >= 1);
  const tabId = await panel.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, origin + "/loop.html");
  // asked from the other panel, since the worker is stopped below
  const state = async () => ({ ...await panel.evaluate(async tabId => ({ captured: (await chrome.tabCapture.getCapturedTabs()).filter(c => c.tabId === tabId).map(c => c.status), documents: (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length }), tabId), rate: await page.evaluate(() => document.getElementById("v").playbackRate) });
  const until = async (check, what) => { let seen; for (let i = 0; i < 100 && !check(seen = await state()); i++) await new Promise(r => setTimeout(r, 100)); assert.ok(check(seen), what + ": " + JSON.stringify(seen)); return seen; };
  const closing = await context.newPage();
  await closing.goto(`chrome-extension://${id}/src/panel/panel.html`);
  await closing.evaluate(() => panelReady);
  closing.evaluate(async tabId => transcribeTab(await chrome.tabs.get(tabId), 2, new AbortController().signal, [], 200), tabId).catch(() => {}); // its page goes away under it
  const recording = await until(s => s.captured.includes("active") && s.rate === 2, "the tab is recorded at 2x");
  // Chrome stops an idle worker after 30 s, and every port to it with it: here it is stopped at once
  const cdp = await context.newCDPSession(page), { targetInfos } = await cdp.send("Target.getTargets");
  await cdp.send("Target.closeTarget", { targetId: targetInfos.find(info => info.type === "service_worker" && info.url.startsWith(`chrome-extension://${id}/`)).targetId });
  assert.equal(await worker.evaluate(() => "running").catch(() => "stopped"), "stopped");
  await closing.close();
  const after = await until(s => !s.captured.includes("active") && s.rate === 1 && s.documents === 0, "the recording ended with its panel");
  console.log("while recording:", JSON.stringify(recording), "· after the panel closed:", JSON.stringify(after));
  await page.close();
});
