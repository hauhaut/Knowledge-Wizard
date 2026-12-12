const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path"), src = require("../src.cjs");
const vm = require("node:vm");

// background.js with and without the recording APIs (tabCapture and offscreen exist in Chrome and not in Firefox), against a chrome that
// records what it is asked to do. The documented flow: getMediaStreamId in the service worker, an offscreen document with the USER_MEDIA
// reason that records, and a stream id passed to it by message (developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture).
function worker({ apis = true, streamError = "", documents = 0 } = {}) {
  const log = [], listeners = { messages: [] };
  // Chrome captures a tab once: it gives no stream id for a tab while a recording of it is on, which ends with stop or discard
  let capturing = false;
  const chrome = {
    sidePanel: { open: async () => {}, setPanelBehavior: async () => {} },
    runtime: {
      onInstalled: { addListener: fn => { listeners.installed = fn; } }, onMessage: { addListener: fn => { listeners.messages.push(fn); } }, getURL: path => "chrome-extension://kw/" + path,
      sendMessage: async message => { log.push(["send", message]); capturing = message.op === "start"; return message.op === "stop" ? { url: "blob:chrome-extension://x/1", seconds: 3 } : { ok: true }; },
      getContexts: async query => { log.push(["contexts", query]); return Array.from({ length: documents }, () => ({})); },
      onStartup: { addListener() {} },
    },
    alarms: { onAlarm: { addListener() {} } }, notifications: { onClicked: { addListener() {} } }, // digests (tests/unit/digests.test.cjs)
    contextMenus: { create: item => log.push(["menu", item.id, item.contexts]), removeAll: async () => {}, onClicked: { addListener: fn => { listeners.clicked = fn; } } },
    storage: { session: { set: async value => { log.push(["pending", value.pending.mode]); } }, local: { get: async defaults => defaults }, onChanged: { addListener() {} } }, commands: { onCommand: { addListener() {} } }, tabs: { query: async () => [], onUpdated: { addListener() {} }, remove: async () => {} }, action: { onClicked: { addListener() {} } },
    scripting: { executeScript: async options => { log.push(["script", options]); return [{}]; } },
    ...(apis && {
      tabCapture: { getMediaStreamId: async options => { log.push(["stream", options]); if (streamError) throw new Error(streamError); if (capturing) throw new Error("Cannot capture a tab with an active stream."); return "stream-1"; } },
      offscreen: { createDocument: async options => { log.push(["create", options]); }, closeDocument: async () => { log.push(["closeDocument"]); if (!documents) throw new Error("No current offscreen document."); } },
    }),
  };
  // history.js (highlights) and prompts.js (the prompts' menu items) are out of scope here: the worker imports them in the browser;
  // the install-time highlight sync is a no-op and the library holds no prompts
  vm.runInNewContext(readFileSync(src("background.js"), "utf8"), { chrome, Date, syncHighlightScripts: async () => {}, promptLibrary: () => [], sitePattern: () => null }, { filename: "background.js" });
  // Chrome gives each message to every onMessage listener; the one that returns true answers later. The panel sends them.
  const deliver = (message, respond) => listeners.messages.map(fn => fn(message, { url: "chrome-extension://kw/src/panel/panel.html" }, respond)).filter(answer => answer === true).length;
  const ask = message => new Promise(resolve => { assert.equal(deliver(message, resolve), 1, "exactly one listener answers, later"); });
  return { log, listeners, ask, deliver };
}
const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(setImmediate);

test("Chrome gets a menu item that transcribes the tab's audio, and clicking it asks the panel to record that tab", async () => {
  const { log, listeners } = worker();
  listeners.installed();
  await tick();
  assert.deepEqual(plain(log.filter(entry => entry[0] === "menu").at(-1)), ["menu", "record-tab", ["page", "video", "audio"]]);
  log.length = 0;
  listeners.clicked({ menuItemId: "record-tab" }, { id: 9, windowId: 2 });
  await tick();
  assert.deepEqual(plain(log).map(([kind, value]) => kind === "send" ? [kind, { ...value, t: typeof value.t }] : [kind, value]), [["pending", "record"], ["send", { cmd: "summarize", mode: "record", tabId: 9, windowId: 2, t: "number" }]]);
});

test("without tabCapture and offscreen (Firefox) there is no item, and the recorder messages are not listened for", async () => {
  const { log, listeners, deliver } = worker({ apis: false });
  listeners.installed();
  await tick();
  assert.deepEqual(plain(log.filter(entry => entry[0] === "menu").map(entry => entry[1])), ["sum-page", "sum-selection", "add-links", "highlight"]);
  assert.equal(deliver({ cmd: "recorder", op: "start", tabId: 9 }, () => {}), 0, "no listener answers a recorder message");
});

test("start ends a recording that is still on, gets the stream id for the tab, creates the recording document once, then tells it to record", async () => {
  const first = worker();
  assert.deepEqual(plain(await first.ask({ cmd: "recorder", op: "start", tabId: 4 })), { ok: true });
  assert.deepEqual(plain(first.log), [
    ["send", { target: "offscreen", op: "discard" }],
    ["stream", { targetTabId: 4 }], ["contexts", { contextTypes: ["OFFSCREEN_DOCUMENT"] }],
    ["create", { url: "src/background/offscreen.html", reasons: ["USER_MEDIA"], justification: "Record the audio of a tab so it can be transcribed" }],
    ["send", { target: "offscreen", op: "start", streamId: "stream-1" }],
  ]);
  const again = worker({ documents: 1 });
  await again.ask({ cmd: "recorder", op: "start", tabId: 4 });
  assert.equal(again.log.some(entry => entry[0] === "create"), false, "the document that is open is reused");
});

// A panel that is closed while it records sends nothing, and Chrome keeps the tab captured: the recording of the same tab, started again
// from a new panel, gets no stream id until that one is over (checked in Chrome: "Cannot capture a tab with an active stream.")
test("a second start of a tab whose recording was left on works, because the worker ends the recording first", async () => {
  const w = worker({ documents: 1 });
  assert.deepEqual(plain(await w.ask({ cmd: "recorder", op: "start", tabId: 4 })), { ok: true });
  assert.deepEqual(plain(await w.ask({ cmd: "recorder", op: "start", tabId: 4 })), { ok: true }, "no panel stopped the first recording");
  assert.deepEqual(plain(w.log.filter(entry => entry[0] === "send").map(entry => entry[1].op)), ["discard", "start", "discard", "start"]);
});

test("when Chrome refuses the stream, no document is created and the panel gets the reason", async () => {
  const refused = worker({ streamError: "Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured." });
  assert.deepEqual(plain(await refused.ask({ cmd: "recorder", op: "start", tabId: 4 })), { error: "Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured." });
  assert.deepEqual(plain(refused.log.map(entry => entry[0] === "send" ? entry[1].op : entry[0])), ["discard", "stream"], "a recording that was on ended, and nothing was made or started after the refusal");
});

test("stop passes the recording's address on, and close removes the document, whether or not one is open", async () => {
  const open = worker({ documents: 1 });
  assert.deepEqual(plain(await open.ask({ cmd: "recorder", op: "stop" })), { url: "blob:chrome-extension://x/1", seconds: 3 });
  assert.deepEqual(plain(open.log), [["send", { target: "offscreen", op: "stop" }]]);
  assert.deepEqual(plain(await open.ask({ cmd: "recorder", op: "close" })), { ok: true });
  const none = worker();
  assert.deepEqual(plain(await none.ask({ cmd: "recorder", op: "close" })), { ok: true }, "closing nothing is not an error");
});

// The recording document sends close itself when the panel that recorded went away (offscreen.js): the video that panel played, from the
// start and maybe twice as fast, is put back as the panel's Stop puts it back (player.js injVideo restore), and the document goes
test("close from a recording whose panel went away puts its video back in its tab, then lets the document go", async () => {
  const w = worker({ documents: 1 }), state = { ok: true, at: 5, duration: 60, paused: false, ended: false, rate: 1, scroll: [0, 120] };
  assert.deepEqual(plain(await w.ask({ cmd: "recorder", op: "close", video: { tabId: 7, state } })), { ok: true });
  const [script] = w.log.filter(entry => entry[0] === "script").map(entry => entry[1]);
  assert.deepEqual(plain({ target: script.target, args: script.args }), { target: { tabId: 7 }, args: [state] });
  assert.deepEqual(plain(w.log.filter(entry => entry[0] !== "script")), [["send", { target: "offscreen", op: "release", what: "recorder" }], ["closeDocument"]]);
  // in the page: the video that plays, twice as fast and 26 s on, goes back to 5 s at its own speed and plays on, and the page scrolls back
  const video = { paused: false, playbackRate: 2, currentTime: 31, clientWidth: 640, clientHeight: 360, play() { this.played = true; } }, page = {};
  vm.runInNewContext(`(${script.func})(...args)`, { args: [state], document: { querySelectorAll: () => [video] }, scrollTo: (x, y) => { page.scrolled = [x, y]; } });
  assert.deepEqual([video.playbackRate, video.currentTime, video.played, page.scrolled], [1, 5, true, [0, 120]]);
});

test("messages that are not for the recorder are left to the other listeners", () => {
  const { deliver } = worker();
  assert.equal(deliver({ cmd: "summarize" }, () => {}), 0);
  assert.equal(deliver({ target: "offscreen", op: "stop" }, () => {}), 0);
});

test("Chrome's manifest asks for offscreen and tabCapture, Firefox's does not", () => {
  const manifest = name => JSON.parse(readFileSync(resolve(__dirname, "../..", name), "utf8").replace(/^\uFEFF/, ""));
  assert.deepEqual(["offscreen", "tabCapture"].filter(p => manifest("manifest.json").permissions.includes(p)), ["offscreen", "tabCapture"]);
  assert.deepEqual(["offscreen", "tabCapture"].filter(p => manifest("manifest.firefox.json").permissions.includes(p)), []);
});
