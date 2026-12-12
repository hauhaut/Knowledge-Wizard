const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const src = require("../src.cjs");
const vm = require("node:vm");

// offscreen.js, the tab recorder, in a page that has MediaRecorder and getUserMedia as the tests below make them. Every recorder that is
// made is kept, so a test can deliver chunks as a tab's audio arrives, and a recorder that was stopped can be asked what it still sends.
// sent: what the document sends the worker; revoked: the recording addresses it let go; connect(): a panel's port to it, which the
// panel posts to and drops.
function offscreen() {
  const recorders = [], listeners = [], connects = [], sent = [], revoked = [];
  let blobs = 0;
  class MediaRecorder {
    constructor(stream) { this.stream = stream; this.state = "inactive"; this.ondataavailable = null; this.onstop = null; recorders.push(this); }
    start() { this.state = "recording"; }
    stop() { if (this.state !== "recording") throw new Error("The MediaRecorder is not recording"); this.state = "inactive"; queueMicrotask(() => this.onstop?.()); }
  }
  const stream = () => { const tracks = [{ stopped: false, stop() { this.stopped = true; } }]; return { tracks, getTracks: () => tracks }; };
  const chrome = { runtime: { getURL: path => "chrome-extension://kw/" + path, onMessage: { addListener: fn => listeners.push(fn) }, onConnect: { addListener: fn => connects.push(fn) }, sendMessage: async message => { sent.push(message); } } };
  const navigator = { mediaDevices: { getUserMedia: async () => stream() } };
  const context = vm.createContext({ chrome, navigator, MediaRecorder, Blob, URL: { createObjectURL: blob => { context.lastBlob = blob; return "blob:chrome-extension://kw/" + ++blobs; }, revokeObjectURL: url => revoked.push(url) }, console });
  vm.runInContext(readFileSync(src("offscreen.js"), "utf8"), context, { filename: "offscreen.js" });
  const message = m => new Promise(resolve => { let held = false; for (const fn of listeners) if (fn({ target: "offscreen", ...m }, { url: "chrome-extension://kw/src/background/background.js" }, resolve) === true) held = true; if (!held) resolve(undefined); });
  // the tab's audio: one chunk at a time, from the recorder number `n`. A recorder that was stopped gives its last chunk to nobody, as
  // the browser's does once its handler is gone: calling a missing handler is the browser not calling it.
  const chunk = (n, text) => recorders[n].ondataavailable?.({ data: new Blob([text]) });
  const connect = (name = "recorder", url = "chrome-extension://kw/src/panel/panel.html") => {
    const on = { message: [], disconnect: [] }, port = { name, sender: { url }, onMessage: { addListener: fn => on.message.push(fn) }, onDisconnect: { addListener: fn => on.disconnect.push(fn) } };
    for (const fn of connects) fn(port);
    return { post: message => on.message.forEach(fn => fn(structuredClone(message))), drop: () => on.disconnect.forEach(fn => fn(port)) };
  };
  return { recorders, message, chunk, context, connect, sent, revoked };
}
const json = value => JSON.stringify(value);

// A panel that is closed while it records never sends stop, and Chrome goes on capturing the tab: the recorder is still on when the next
// recording starts. The next one must hold only its own audio: chunks A1 A2 of the first tab, then B1 B2 of the second, then A3 from the old recorder.
test("a recording started while another is on ends the first: its recorder and tracks are stopped and its chunks stay out of the new recording", async () => {
  const o = offscreen();
  assert.equal(json(await o.message({ op: "start", streamId: "tab-A" })), json({ ok: true }));
  o.chunk(0, "A1 "); o.chunk(0, "A2 ");
  assert.equal(json(await o.message({ op: "start", streamId: "tab-B" })), json({ ok: true }));
  o.chunk(1, "B1 "); o.chunk(1, "B2 ");
  o.chunk(0, "A3 "); // tab A is still being captured by a recorder that was not stopped: here it is
  await o.message({ op: "stop" });
  assert.equal(await o.context.lastBlob.text(), "B1 B2 ");
  assert.deepEqual([o.recorders[0].state, o.recorders[0].stream.tracks[0].stopped], ["inactive", true], "the first tab is no longer captured");
  assert.deepEqual([o.recorders[1].state, o.recorders[1].stream.tracks[0].stopped], ["inactive", true], "and the second ended with its own stop");
});

test("start, stop, start, stop: each recording is its own, and the stop leaves nothing recording", async () => {
  const o = offscreen();
  await o.message({ op: "start", streamId: "tab-A" });
  o.chunk(0, "A1 ");
  assert.match((await o.message({ op: "stop" })).url, /^blob:/);
  assert.equal(await o.context.lastBlob.text(), "A1 ");
  await o.message({ op: "start", streamId: "tab-B" });
  o.chunk(1, "B1 ");
  await o.message({ op: "stop" });
  assert.equal(await o.context.lastBlob.text(), "B1 ");
  assert.match((await o.message({ op: "stop" })).error, /Nothing is being recorded/);
});

// What the worker asks for before it gets a stream id for a tab: Chrome refuses a tab it already captures, so a recording that was left
// on has to be over by then. With nothing on, it is not an error.
test("discard ends the recording that is on and drops it, and does nothing when none is on", async () => {
  const o = offscreen();
  assert.equal(json(await o.message({ op: "discard" })), json({ ok: true }), "nothing on");
  await o.message({ op: "start", streamId: "tab-A" });
  o.chunk(0, "A1 ");
  assert.equal(json(await o.message({ op: "discard" })), json({ ok: true }));
  assert.deepEqual([o.recorders[0].state, o.recorders[0].stream.tracks[0].stopped], ["inactive", true]);
  assert.match((await o.message({ op: "stop" })).error, /Nothing is being recorded/, "what it took is gone");
  await o.message({ op: "start", streamId: "tab-A" });
  o.chunk(1, "A2 ");
  await o.message({ op: "stop" });
  assert.equal(await o.context.lastBlob.text(), "A2 ", "and the next recording starts clean");
});

// A panel holds a port to the recorder while it records (media.js transcribeTab), and posts the tab and how its video was before. A panel
// that is closed, or whose page goes away, drops the port without a word: the recording ends there, so the tab is no longer captured and
// is heard again, and the worker is asked to put the video back and let the document go.
const VIDEO = { tabId: 7, state: { ok: true, at: 5, duration: 60, paused: false, ended: false, rate: 1, scroll: [0, 120] } };
test("a panel that goes away while it records ends the recording, and asks the worker to put the video back and close the document", async () => {
  const o = offscreen();
  await o.message({ op: "start", streamId: "tab-A" });
  const port = o.connect();
  port.post(VIDEO);
  o.chunk(0, "A1 ");
  port.drop();
  assert.deepEqual([o.recorders[0].state, o.recorders[0].stream.tracks[0].stopped], ["inactive", true], "the tab is no longer captured");
  assert.equal(json(o.sent), json([{ cmd: "recorder", op: "close", video: VIDEO }]));
  assert.match((await o.message({ op: "stop" })).error, /Nothing is being recorded/, "what it took is gone");
});

test("a panel closed after it stopped, before it read the recording, lets the recording go the same way", async () => {
  const o = offscreen();
  await o.message({ op: "start", streamId: "tab-A" });
  const port = o.connect();
  port.post(VIDEO);
  const { url } = await o.message({ op: "stop" });
  port.drop();
  assert.deepEqual([json(o.revoked), json(o.sent)], [json([url]), json([{ cmd: "recorder", op: "close", video: VIDEO }])]);
});

test("a panel that stopped, read and let go of its recording drops its port with nothing left to end", async () => {
  const o = offscreen();
  await o.message({ op: "start", streamId: "tab-A" });
  const port = o.connect();
  port.post(VIDEO);
  await o.message({ op: "stop" });
  await o.message({ op: "release", what: "recorder" });
  port.drop();
  assert.equal(json(o.sent), "[]");
});

test("the port of a recording that another start ended leaves the new recording on when it drops", async () => {
  const o = offscreen();
  await o.message({ op: "start", streamId: "tab-A" });
  const first = o.connect();
  await o.message({ op: "discard" }); // the worker ends what was left on before the next start
  await o.message({ op: "start", streamId: "tab-B" });
  o.connect();
  first.drop();
  assert.deepEqual([o.recorders[1].state, json(o.sent)], ["recording", "[]"]);
  o.chunk(1, "B1 ");
  await o.message({ op: "stop" });
  assert.equal(await o.context.lastBlob.text(), "B1 ");
});

test("ports by other names, or from outside the extension, are not the recorder's", async () => {
  const o = offscreen();
  await o.message({ op: "start", streamId: "tab-A" });
  o.connect("other").drop();
  o.connect("recorder", "https://evil.test/page").drop(); // a content script's port, which a page that took over its renderer could open
  assert.deepEqual([o.recorders[0].state, json(o.sent)], ["recording", "[]"]);
});

// The recording's address holds the whole recording in this document's memory, which a digest may keep open for a long time
test("the recording's address is let go once the panel has read it, and when the recording is discarded", async () => {
  const o = offscreen();
  await o.message({ op: "start", streamId: "tab-A" });
  const read = (await o.message({ op: "stop" })).url;
  assert.equal(json(o.revoked), "[]", "kept until the panel is done with it");
  await o.message({ op: "release", what: "recorder" }); // the panel read it and closes the recorder (background.js releaseRunner)
  assert.equal(json(o.revoked), json([read]));
  await o.message({ op: "start", streamId: "tab-A" });
  const left = (await o.message({ op: "stop" })).url;
  await o.message({ op: "discard" });
  assert.equal(json(o.revoked), json([read, left]));
  await o.message({ op: "release", what: "digest" });
  assert.equal(o.revoked.length, 2, "a digest's release leaves the recorder alone");
});
