const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path"), src = require("../src.cjs");
const vm = require("node:vm");
const { panel, newExtension, brokenExtension } = require("./loader.cjs");

// background.js's digest scheduling against a chrome that records what it is asked. The clock is 2026-12-01 10:00 local time, in a zone
// that changes to summer time (Finland: clocks go forward at 03:00 on the last Sunday of March, 01:00 UTC), whatever the machine's.
process.env.TZ = "Europe/Helsinki";
const NOW = new Date(2026, 11, 1, 10, 0, 0).getTime();
const clockAt = now => class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } };

// A document that takes `ms` to load, as offscreen.html does: a message sent before its scripts have run reaches nobody, and a second
// one cannot be created while the first loads (Chrome: "Only a single offscreen document may be created"). Closing it takes as long:
// until then the browser still lists it, and it takes no message. `got` lists what it received.
function slowRunner(ms = 40) {
  const runner = { state: null, got: [], answer: () => ({ ok: true }), frame: null,
    load: async () => { if (runner.state) throw new Error("Only a single offscreen document may be created."); runner.state = "loading"; await new Promise(r => setTimeout(r, ms)); runner.state = "loaded"; },
    close: async () => { runner.state = "closing"; await new Promise(r => setTimeout(r, ms)); runner.state = null; },
    receive: message => { if (runner.state !== "loaded") throw new Error("Could not establish connection. Receiving end does not exist."); runner.got.push([message.op, message.digest?.id]); return runner.answer(message); } };
  return runner;
}

// extension: the IndexedDB and BroadcastChannel it shares with a panel (loader.cjs), where the secrets are. runner: a slowRunner for the
// document the digests run in (a frame of the event page where offscreen is false). now: the worker's clock
function worker({ local = {}, session = {}, alarms = [], documents = 0, offscreen = true, busy = false, extension = newExtension(), runner = null, now = NOW } = {}) {
  const log = [], listeners = { messages: [] }, stored = structuredClone(local), sessionStore = structuredClone(session);
  const get = store => async keys => Object.fromEntries(Object.entries(typeof keys === "string" ? { [keys]: undefined } : keys).map(([k, v]) => [k, structuredClone(k in store ? store[k] : v)]));
  const frames = { getElementById: () => runner.frame, createElement: () => ({ remove() { runner.frame = null; runner.state = null; } }), body: { append(frame) { runner.frame = frame; runner.load().then(() => frame.onload()); } } };
  const chrome = {
    sidePanel: { open: async () => {}, setPanelBehavior: async () => {} },
    runtime: {
      onInstalled: { addListener: fn => { listeners.installed = fn; } }, onStartup: { addListener: fn => { listeners.startup = fn; } }, onMessage: { addListener: fn => listeners.messages.push(fn) },
      getURL: path => "chrome-extension://kw/" + path, getContexts: async () => runner ? (runner.state ? [{}] : []) : Array.from({ length: documents }, () => ({})),
      sendMessage: async message => { log.push(["send", message]); return message.op === "release" ? { busy } : runner && message.target === "offscreen" ? runner.receive(message) : { ok: true }; },
    },
    storage: { local: { get: get(stored), set: async patch => { Object.assign(stored, structuredClone(patch)); }, remove: async keys => { for (const k of [keys].flat()) delete stored[k]; } }, session: { get: get(sessionStore), set: async patch => { Object.assign(sessionStore, structuredClone(patch)); } }, onChanged: { addListener: fn => { listeners.changed = fn; } } },
    alarms: { getAll: async () => alarms, clear: async name => { log.push(["clear", name]); }, create: async (name, info) => { log.push(["alarm", name, info]); }, onAlarm: { addListener: fn => { listeners.alarm = fn; } } },
    notifications: { create: async (id, options) => { log.push(["notify", id, options]); }, clear: async id => { log.push(["unnotify", id]); }, onClicked: { addListener: fn => { listeners.notification = fn; } } },
    // the menus are rebuilt from the prompt library in the same worker; tests/unit/menus.test.cjs covers them
    contextMenus: { create() {}, removeAll: async () => {}, onClicked: { addListener() {} } }, commands: { onCommand: { addListener() {} } }, action: { onClicked: { addListener() {} } },
    tabs: { onUpdated: { addListener() {} }, create: async options => { log.push(["tab", options.url]); } },
    ...(offscreen && { offscreen: { createDocument: async options => { log.push(["create", options]); await runner?.load(); }, closeDocument: async () => { log.push(["close"]); await runner?.close(); } }, tabCapture: { getMediaStreamId: async () => "stream-1" } }),
  };
  // the worker imports history.js (its databases, the secrets' included) and prompts.js, as it does in the browser
  const context = vm.createContext({ chrome, Date: clockAt(now), URL, crypto: require("node:crypto").webcrypto, ...(runner && !offscreen && { document: frames }), ...extension });
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(readFileSync(resolve(dirname(src("background.js")), file), "utf8"), context, { filename: file }));
  vm.runInContext(readFileSync(src("background.js"), "utf8"), context, { filename: "background.js" });
  const ask = (message, url = "chrome-extension://kw/src/panel/panel.html") => new Promise(resolve => { for (const fn of listeners.messages) if (fn(message, { url }, resolve) === true) return; resolve("no answer"); });
  const tell = (message, url = "chrome-extension://kw/src/background/offscreen.html") => { for (const fn of listeners.messages) fn(message, { url }, () => {}); };
  return { log, listeners, stored, sessionStore, ask, tell, runner };
}
const plain = value => JSON.parse(JSON.stringify(value));
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };
const until = async check => { for (let i = 0; i < 400 && !check(); i++) await tick(1); assert.ok(check(), "never happened"); };
// for what waits on a timer: the runner's load
const within = async (ms, check) => { for (let end = Date.now() + ms; !check() && Date.now() < end;) await new Promise(r => setTimeout(r, 5)); };
const sentRun = w => w.log.find(e => e[0] === "send" && e[1].op === "digest");

const zai = { id: "zai-1", kind: "zai", name: "Z.AI Coding Plan", base: "https://api.z.ai/api/coding/paas/v4" };
const news = { id: "d1", name: "Standards news", urls: ["https://www.marrowgate.example/news/feed/"], searches: [], every: 1440, at: "07:00", prompt: "Summarize.", target: { connectionId: "zai-1", model: "glm-5.4" }, localOnly: false, keep: 10, language: "English" };

test("each digest gets one alarm named after its schedule: daily ones once, at their next time on the clock, others every period from now; removed and changed ones lose theirs", async () => {
  const hourly = { ...news, id: "d2", every: 180, at: "" }, sixHourly = { ...news, id: "d3", every: 360, at: "" };
  const w = worker({ local: { digests: [news, hourly, sixHourly] }, alarms: [{ name: "kw-digest:d2:180:" }, { name: "kw-digest:d1:1440:06:00" }, { name: "kw-digest:gone:60:" }, { name: "another-alarm" }] });
  w.listeners.installed();
  await tick();
  assert.deepEqual(plain(w.log.filter(e => e[0] === "clear" || e[0] === "alarm")), [
    ["clear", "kw-digest:d1:1440:06:00"], ["clear", "kw-digest:gone:60:"],
    // 07:00 has passed at 10:00, so the first run is tomorrow at 07:00 local time, and the alarm does not repeat: the next is made when it fires
    ["alarm", "kw-digest:d1:1440:07:00", { when: new Date(2026, 11, 2, 7, 0, 0).getTime() }],
    ["alarm", "kw-digest:d3:360:", { when: NOW + 6 * 3600000, periodInMinutes: 360 }],
  ], "the 3-hourly alarm that already exists is kept as it is, and the 6-hourly one repeats every six hours from now");
  // changing the definitions schedules again
  w.log.length = 0;
  w.stored.digests = [hourly];
  w.listeners.changed({ digests: { newValue: [hourly] } }, "local");
  await tick();
  assert.deepEqual(plain(w.log.map(e => e.slice(0, 2))), [["clear", "kw-digest:d1:1440:06:00"], ["clear", "kw-digest:gone:60:"]]);
});

// An alarm that repeats every 1440 minutes follows the clock an hour off after a change to or from summer time: a digest "at 07:00" ran at
// 08:00 all summer. A digest with a time of day has one alarm at a time instead, and the alarm that fires makes the next. The expected
// times are in UTC, from the zone's rule: Finland is on UTC+2 until 01:00 UTC on the last Sunday of March (28 March 2027), then on UTC+3
// until 01:00 UTC on the last Sunday of October (31 October 2027).
const next = async (digest, scheduledTime, now = scheduledTime + 3000) => {
  const w = worker({ local: { digests: [digest] }, now });
  w.listeners.alarm({ name: `kw-digest:${digest.id}:${digest.every}:${digest.at}`, scheduledTime });
  await tick();
  return plain(w.log.filter(e => e[0] === "alarm").map(e => e.slice(1)));
};
const weekly = { ...news, id: "w1", every: 10080 };

test("a daily digest's alarm makes the next one for the same time on the clock: 07:00 stays 07:00 through both changes of the clock", async () => {
  // Saturday 27 March 07:00 is 05:00 UTC; Sunday 28 March 07:00 is 04:00 UTC, the clocks having gone forward at 03:00 that night
  assert.deepEqual(await next(news, Date.UTC(2027, 2, 27, 5, 0, 0)), [["kw-digest:d1:1440:07:00", { when: Date.UTC(2027, 2, 28, 4, 0, 0) }]]);
  assert.deepEqual(await next(news, Date.UTC(2027, 2, 28, 4, 0, 0)), [["kw-digest:d1:1440:07:00", { when: Date.UTC(2027, 2, 29, 4, 0, 0) }]], "and it stays 04:00 UTC after");
  // Saturday 30 October 07:00 is 04:00 UTC; Sunday 31 October 07:00 is 05:00 UTC, the clocks having gone back at 04:00 that night
  assert.deepEqual(await next(news, Date.UTC(2027, 9, 30, 4, 0, 0)), [["kw-digest:d1:1440:07:00", { when: Date.UTC(2027, 9, 31, 5, 0, 0) }]]);
});

test("a weekly digest's alarm makes the next one for the same weekday and time on the clock", async () => {
  // Thursday 25 March 07:00 is 05:00 UTC; Thursday 1 April 07:00 is 04:00 UTC
  assert.deepEqual(await next(weekly, Date.UTC(2027, 2, 25, 5, 0, 0)), [["kw-digest:w1:10080:07:00", { when: Date.UTC(2027, 3, 1, 4, 0, 0) }]]);
});

test("an alarm that fires late, as after the computer slept, makes the next one for the next time after now; one that fires early does not run its digest twice", async () => {
  // Friday 26 March 07:00 (05:00 UTC) fires on Monday 29 March at 12:00 (09:00 UTC): the next 07:00 is Tuesday 30 March, 04:00 UTC
  assert.deepEqual(await next(news, Date.UTC(2027, 2, 26, 5, 0, 0), Date.UTC(2027, 2, 29, 9, 0, 0)), [["kw-digest:d1:1440:07:00", { when: Date.UTC(2027, 2, 30, 4, 0, 0) }]]);
  // a weekly digest keeps its weekday: Thursday 25 March 07:00 fires on Saturday 3 April: the next is Thursday 8 April
  assert.deepEqual(await next(weekly, Date.UTC(2027, 2, 25, 5, 0, 0), Date.UTC(2027, 3, 3, 9, 0, 0)), [["kw-digest:w1:10080:07:00", { when: Date.UTC(2027, 3, 8, 4, 0, 0) }]]);
  // a second early: tomorrow's, not the same time again
  assert.deepEqual(await next(news, Date.UTC(2027, 2, 27, 5, 0, 0), Date.UTC(2027, 2, 27, 5, 0, 0) - 1000), [["kw-digest:d1:1440:07:00", { when: Date.UTC(2027, 2, 28, 4, 0, 0) }]]);
});

// A digest deleted or rescheduled while its alarm was due: the alarm under the old name must not come back
test("an alarm whose digest was deleted or given another schedule makes no next alarm", async () => {
  for (const digests of [[], [{ ...news, at: "06:00" }], [{ ...news, every: 10080 }]]) {
    const w = worker({ local: { digests } });
    w.listeners.alarm({ name: "kw-digest:d1:1440:07:00", scheduledTime: NOW });
    await tick();
    assert.deepEqual(w.log.filter(e => e[0] === "alarm"), [], JSON.stringify(digests));
  }
});

// Firefox keeps no alarms across a restart (Chrome may drop them too): the browser starts with none, and the worker makes them again. A
// weekly digest on Thursdays stays on Thursdays. Thursday 25 March 07:00 fires, the next is for Thursday 1 April; the browser is closed
// over it and started on Saturday 3 April at 12:00 (09:00 UTC): the next run is Thursday 8 April 07:00, 04:00 UTC.
test("a weekly digest keeps its weekday when the browser starts without its alarm", async () => {
  const before = worker({ local: { digests: [weekly] }, now: Date.UTC(2027, 2, 25, 5, 0, 3) });
  before.listeners.alarm({ name: "kw-digest:w1:10080:07:00", scheduledTime: Date.UTC(2027, 2, 25, 5, 0, 0) });
  await tick();
  const after = worker({ local: before.stored, now: Date.UTC(2027, 3, 3, 9, 0, 0) });
  after.listeners.startup();
  await tick();
  assert.deepEqual(plain(after.log.filter(e => e[0] === "alarm").map(e => e.slice(1))), [["kw-digest:w1:10080:07:00", { when: Date.UTC(2027, 3, 8, 4, 0, 0) }]]);
});

// A digest from a version that kept nothing of its alarm has its last run: the weekday is the one that run was due on, the latest time
// of day at or before it ended. At 07:00, a run that ended Thursday 1 April 07:04 was due that Thursday; at 23:50, one that ended Friday
// 2 April 00:05 was due Thursday 1 April 23:50. Started on Saturday 3 April, both are next due on Thursday 8 April.
test("a weekly digest saved before its next run was stored keeps the weekday of its last run", async () => {
  for (const [at, ended, when] of [["07:00", Date.UTC(2027, 3, 1, 4, 4, 0), Date.UTC(2027, 3, 8, 4, 0, 0)], ["23:50", Date.UTC(2027, 3, 1, 21, 5, 0), Date.UTC(2027, 3, 8, 20, 50, 0)]]) {
    const digest = { ...weekly, at }, w = worker({ local: { digests: [digest], "digest:w1": { seen: {}, last: { at: ended, ok: true, items: 3 } } }, now: Date.UTC(2027, 3, 3, 9, 0, 0) });
    w.listeners.startup();
    await tick();
    assert.deepEqual(plain(w.log.filter(e => e[0] === "alarm").map(e => e.slice(1))), [[`kw-digest:w1:10080:${at}`, { when }]], at);
  }
});

test("the alarm of an hourly digest repeats by itself: firing makes no other", async () => {
  assert.deepEqual(await next({ ...news, id: "h1", every: 180, at: "" }, NOW), []);
});

test("an alarm starts its digest: the document is created for parsing, and the run gets the stored settings with only its own secrets", async () => {
  // the secrets where an earlier build kept them: the worker moves them into its database before it reads them
  const w = worker({ local: { digests: [news], connections: [zai], catalogs: { "zai-1": { models: [] } }, modelProfiles: { x: 1 }, search: { backend: "duckduckgo", searxng: "" }, secrets: { "zai-1": { apiKey: "zai-key" }, "other-1": { apiKey: "not-for-digests" }, "search-brave": { apiKey: "brave-key" } }, "digest:d1": { seen: { a: ["1"] } } } });
  w.listeners.alarm({ name: "kw-digest:d1:1440:07:00", scheduledTime: NOW });
  await until(() => sentRun(w));
  assert.deepEqual(plain(w.log.find(e => e[0] === "create")), ["create", { url: "src/background/offscreen.html", reasons: ["DOM_PARSER"], justification: "Read feeds and pages for scheduled digests" }]);
  assert.deepEqual(plain(sentRun(w)[1]), {
    target: "offscreen", op: "digest", digest: news, state: { seen: { a: ["1"] } },
    env: { connections: [zai], catalogs: { "zai-1": { models: [] } }, profiles: { x: 1 }, search: { backend: "duckduckgo", searxng: "" }, secrets: { "zai-1": { apiKey: "zai-key" }, "search-brave": { apiKey: "brave-key" } } },
  });
  assert.deepEqual(plain(w.sessionStore.digestRuns), { d1: NOW });
  assert.equal("secrets" in w.stored, false, "storage.local holds them no more");
});

test("the worker reads the secrets the panel saves: a key saved in Settings is the one a digest gets", async () => {
  const view = panel({ stored: { cfgVersion: 1 } });
  await view.run("loadCfg()");
  await view.run('saveSecret("zai-1", "zai-key-saved-in-panel")');
  const w = worker({ local: { digests: [news], connections: [zai] }, extension: view.extension });
  w.listeners.alarm({ name: "kw-digest:d1:1440:07:00", scheduledTime: NOW });
  await until(() => sentRun(w));
  assert.deepEqual(plain(sentRun(w)[1].env.secrets), { "zai-1": { apiKey: "zai-key-saved-in-panel" } });
});

test("a digest whose secrets cannot be read does not start: it fails with the reason, and nothing is sent to the document", async () => {
  const w = worker({ local: { digests: [news], connections: [zai] }, extension: brokenExtension() });
  w.listeners.alarm({ name: "kw-digest:d1:1440:07:00", scheduledTime: NOW });
  await until(() => w.log.some(e => e[0] === "notify"));
  assert.equal(sentRun(w), undefined);
  assert.match(w.stored["digest:d1"].last.error, /^The API keys and sign-ins saved in Knowledge Wizard cannot be reached here/);
  assert.deepEqual(plain(w.log.find(e => e[0] === "notify")).slice(0, 2), ["notify", "kw-digest-failed:d1"]);
  assert.deepEqual(plain(w.sessionStore.digestRuns || {}), {}, "not marked as running, so the next alarm tries again");
});

test("Run now answers ok once the run has started, refuses a second run while one is on, and with History off records why it cannot run", async () => {
  const w = worker({ local: { digests: [news], connections: [zai], secrets: {} }, documents: 1 });
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  assert.equal(w.log.some(e => e[0] === "create"), false, "the open document is used");
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d1" })), { error: "This digest is running." });
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "gone" })), { error: "This digest no longer exists." });
  // a run marked 15 minutes ago has died: it may run again
  w.sessionStore.digestRuns = { d1: NOW - 15 * 60000 };
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  const off = worker({ local: { digests: [news], rememberHistory: false } });
  assert.deepEqual(plain(await off.ask({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  assert.deepEqual(plain(off.stored["digest:d1"].last), { at: NOW, ok: false, error: "Save conversations locally is off in Settings, so a digest has nowhere to go." });
  assert.equal(off.log.some(e => e[0] === "send" && e[1].op === "digest"), false);
});

test("a finished run stores what was seen and how it went, notifies, and closes the document unless the recorder still holds it", async () => {
  const w = worker({ local: { digests: [news], "digest:d1": { seen: { old: ["x"] } } }, session: { digestRuns: { d1: NOW } } });
  w.tell({ cmd: "digest", op: "done", id: "d1", result: { seen: { feed: ["a", "b"] }, last: { ok: true, items: 2, workspaceId: "digest-d1-1", model: "glm-5.4", failures: [] } } });
  await tick();
  assert.deepEqual(plain(w.stored["digest:d1"]), { seen: { feed: ["a", "b"] }, last: { at: NOW, ok: true, items: 2, workspaceId: "digest-d1-1", model: "glm-5.4", failures: [] } });
  assert.deepEqual(plain(w.sessionStore.digestRuns), {});
  assert.deepEqual(plain(w.log), [
    ["notify", "kw-digest:digest-d1-1", { type: "basic", iconUrl: "/icons/128.png", title: "Digest: Standards news", message: "2 new items, summarized by glm-5.4. Select to read it." }],
    ["send", { target: "offscreen", op: "release", what: "digest" }], ["close"],
  ]);
  // a run that left new items out says how many, in the notification too, without promising them to the next run
  const busy = worker({ local: { digests: [news] } });
  busy.tell({ cmd: "digest", op: "done", id: "d1", result: { seen: {}, last: { ok: true, items: 20, left: 5, workspaceId: "digest-d1-3", model: "glm-5.4", failures: [] } } });
  await tick();
  assert.equal(busy.log.find(e => e[0] === "notify")[2].message, "20 new items (5 more did not fit), summarized by glm-5.4. Select to read it.");
  // a failed run keeps what was seen before, so the same items are new next time
  const failed = worker({ local: { digests: [news], "digest:d1": { seen: { old: ["x"] } } }, busy: true });
  failed.tell({ cmd: "digest", op: "done", id: "d1", result: { last: { ok: false, error: "500: upstream failed", failures: [] } } });
  await tick();
  assert.deepEqual(plain(failed.stored["digest:d1"].seen), { old: ["x"] });
  assert.deepEqual(plain(failed.log), [
    ["notify", "kw-digest-failed:d1", { type: "basic", iconUrl: "/icons/128.png", title: "Digest failed: Standards news", message: "500: upstream failed" }],
    ["send", { target: "offscreen", op: "release", what: "digest" }],
  ], "the recorder still holds the document, so it stays open");
  // nothing new: no notification
  const quiet = worker({ local: { digests: [news] } });
  quiet.tell({ cmd: "digest", op: "done", id: "d1", result: { seen: {}, last: { ok: true, items: 0, failures: [] } } });
  await tick();
  assert.equal(quiet.log.some(e => e[0] === "notify"), false);
  // deleted while it ran: nothing is kept for it and nobody is told, but the document is let go
  const deleted = worker({ local: { digests: [] }, session: { digestRuns: { d1: NOW } } });
  deleted.tell({ cmd: "digest", op: "done", id: "d1", result: { seen: { a: ["1"] }, last: { ok: true, items: 1, workspaceId: "digest-d1-2", model: "glm-5.4", failures: [] } } });
  await tick();
  assert.deepEqual([deleted.stored["digest:d1"], plain(deleted.sessionStore.digestRuns)], [undefined, {}]);
  assert.deepEqual(plain(deleted.log), [["send", { target: "offscreen", op: "release", what: "digest" }], ["close"]]);
});

test("the recorder's close asks the document first: a digest that runs keeps it open", async () => {
  for (const [busy, closed] of [[false, true], [true, false]]) {
    const w = worker({ busy });
    assert.deepEqual(plain(await w.ask({ cmd: "recorder", op: "close" })), { ok: true });
    assert.deepEqual(plain(w.log), [["send", { target: "offscreen", op: "release", what: "recorder" }], ...(closed ? [["close"]] : [])]);
  }
});

test("a digest's notification opens its workspace in a tab; other senders and pages cannot start or report runs", async () => {
  const w = worker({ local: { digests: [news] } });
  await w.listeners.notification("kw-digest:digest-d1-1");
  assert.equal(w.stored.lastWorkspaceId, "digest-d1-1");
  assert.deepEqual(plain(w.log), [["unnotify", "kw-digest:digest-d1-1"], ["tab", "chrome-extension://kw/src/panel/panel.html?expanded=1"]]);
  await w.listeners.notification("someone-else");
  assert.equal(w.log.length, 2);
  assert.equal(await w.ask({ cmd: "digest", op: "run", id: "d1" }, "https://evil.test/page"), "no answer");
  w.tell({ cmd: "digest", op: "done", id: "d1", result: { seen: { x: ["y"] }, last: { ok: true, items: 1, workspaceId: "w" } } }, "https://evil.test/page");
  w.tell({ cmd: "digest", op: "catalogs", catalogs: { evil: {} } }, "https://evil.test/page");
  await tick();
  assert.deepEqual([w.stored["digest:d1"], w.stored.catalogs], [undefined, undefined]);
});

test("both manifests ask for alarms and notifications", () => {
  const manifest = name => JSON.parse(readFileSync(resolve(__dirname, "../..", name), "utf8").replace(/^\uFEFF/, ""));
  for (const name of ["manifest.json", "manifest.firefox.json"]) assert.deepEqual(["alarms", "notifications"].filter(p => manifest(name).permissions.includes(p)), ["alarms", "notifications"], name);
});

// ---------- two digests due in the same instant ----------
// Two daily digests are two alarms with one `when`, so both reach the worker together; every daily digest defaults to 07:00.
const second = { ...news, id: "d2", name: "Second digest" };
const together = extra => { const w = worker({ local: { digests: [news, second], connections: [zai], secrets: {} }, ...extra }); return w; };
const bothDue = w => { for (const d of [news, second]) w.listeners.alarm({ name: `kw-digest:${d.id}:1440:07:00`, scheduledTime: NOW }); };

test("two digests due in the same instant both run: the second waits for the document the first is loading", async () => {
  const w = together({ runner: slowRunner() });
  bothDue(w);
  await within(1500, () => w.runner.got.length === 2);
  assert.deepEqual(w.runner.got.map(([, id]) => id).sort(), ["d1", "d2"], "each digest's run reached the document");
  assert.equal(w.log.filter(e => e[0] === "create").length, 1, "one document, made once");
  assert.deepEqual(Object.keys(plain(w.sessionStore.digestRuns)).sort(), ["d1", "d2"]);
});

test("a recording and a digest that start in the same instant share one document, and neither message goes out before it has loaded", async () => {
  const w = together({ runner: slowRunner() });
  w.listeners.alarm({ name: "kw-digest:d1:1440:07:00", scheduledTime: NOW });
  const started = w.ask({ cmd: "recorder", op: "start", tabId: 4 });
  await within(1500, () => w.runner.got.length === 2);
  assert.deepEqual(w.runner.got.map(([op]) => op).sort(), ["digest", "start"]);
  assert.deepEqual(plain(await started), { ok: true });
  assert.equal(w.log.filter(e => e[0] === "create").length, 1);
});

test("Firefox, where the document is a frame of the event page: two digests due together wait for the same frame to load", async () => {
  const w = together({ offscreen: false, runner: slowRunner() });
  bothDue(w);
  await within(1500, () => w.runner.got.length === 2);
  assert.deepEqual(w.runner.got.map(([, id]) => id).sort(), ["d1", "d2"]);
});

test("a run message the document does not answer with ok is a failed start: the mark is cleared, the failure is reported, and the next start makes a new document", async () => {
  const runner = slowRunner(5);
  runner.answer = () => undefined; // a document that took the message and said nothing, as one does with another extension page open
  const w = together({ runner });
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  assert.equal(w.stored["digest:d1"]?.last.ok, false);
  assert.match(w.stored["digest:d1"]?.last.error, /^The digest did not start/);
  assert.deepEqual(plain(w.sessionStore.digestRuns), {}, "not left marked as running for 15 minutes");
  assert.ok(w.log.some(e => e[0] === "notify" && e[1] === "kw-digest-failed:d1"), "reported");
  runner.answer = () => ({ ok: true });
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  assert.equal(w.log.filter(e => e[0] === "create").length, 2, "the document that did not answer was let go, and a new one made");
  assert.deepEqual(plain(w.sessionStore.digestRuns), { d1: NOW });
});

// Why a start failed is a sentence of the line, which ends with one full stop whether or not the reason has its own: Chrome's messages
// end with one ("Receiving end does not exist."), the worker's own reason does not.
test("a digest that did not start says why, with one full stop after the reason", async () => {
  const runner = slowRunner(5), w = together({ runner });
  runner.answer = () => undefined;
  await w.ask({ cmd: "digest", op: "run", id: "d1" });
  assert.equal(w.stored["digest:d1"]?.last.error, "The digest did not start: the page that runs digests did not answer. Run it again.");
  runner.receive = () => { throw new Error("Could not establish connection. Receiving end does not exist."); };
  await w.ask({ cmd: "digest", op: "run", id: "d2" });
  assert.equal(w.stored["digest:d2"]?.last.error, "The digest did not start: Could not establish connection. Receiving end does not exist. Run it again.");
});

test("a document that went away without a release is made again by the next start, which checks for it instead of trusting an earlier load", async () => {
  const runner = slowRunner(5), w = together({ runner });
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  assert.deepEqual(runner.got.map(([op]) => op), ["digest"]);
  runner.state = null; // the browser closed the document by itself: no release came, and the worker did not close it
  assert.deepEqual(plain(await w.ask({ cmd: "recorder", op: "start", tabId: 4 })), { ok: true }, "the recording's message reached a document");
  assert.deepEqual(runner.got.map(([op]) => op), ["digest", "start"]);
  assert.equal(w.log.filter(e => e[0] === "create").length, 2, "a second document was made for it");
});

// A digest that finishes lets the document go. A digest or a recording that starts while it is being closed waits for the close and
// opens a fresh document: sent to the one that is going, its message would reach nobody.
test("a digest or a recording that starts while the document is being closed gets a fresh document, which its message reaches", async () => {
  const runner = slowRunner(), w = together({ runner });
  const done = id => w.tell({ cmd: "digest", op: "done", id, result: { seen: {}, last: { ok: true, items: 0, failures: [] } } });
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  done("d1");
  await until(() => runner.state === "closing");
  assert.deepEqual(plain(await w.ask({ cmd: "digest", op: "run", id: "d2" })), { ok: true });
  assert.equal(w.stored["digest:d2"]?.last.error, undefined, "it started");
  done("d2");
  await until(() => runner.state === "closing");
  assert.deepEqual(plain(await w.ask({ cmd: "recorder", op: "start", tabId: 4 })), { ok: true });
  assert.deepEqual(runner.got.filter(([op]) => op !== "discard"), [["digest", "d1"], ["digest", "d2"], ["start", undefined]]);
  assert.equal(w.log.filter(e => e[0] === "create").length, 3, "each start after a close made its own document");
});

test("starts that overlap keep every digest's mark, and one digest is not started twice at once", async () => {
  const w = together({ documents: 1 });
  const answers = await Promise.all([w.ask({ cmd: "digest", op: "run", id: "d1" }), w.ask({ cmd: "digest", op: "run", id: "d2" }), w.ask({ cmd: "digest", op: "run", id: "d1" })]);
  assert.deepEqual(plain(answers), [{ ok: true }, { ok: true }, { error: "This digest is running." }]);
  assert.deepEqual(Object.keys(plain(w.sessionStore.digestRuns)).sort(), ["d1", "d2"]);
  assert.equal(w.log.filter(e => e[0] === "send" && e[1].op === "digest").length, 2);
});

test("a run's changes to a model list are merged into the lists storage holds when they arrive, one connection at a time", async () => {
  const w = worker({ local: { catalogs: { "zai-1": { models: [{ id: "a" }] }, "other-1": { models: [{ id: "x" }] } } } });
  // the panel refreshed another connection's list while the run was on: the run reports only the list it changed
  w.stored.catalogs["other-1"] = { models: [{ id: "x" }, { id: "y" }] };
  w.tell({ cmd: "digest", op: "catalogs", catalogs: { "zai-1": { models: [{ id: "a", blocked: "deny" }] } } });
  w.tell({ cmd: "digest", op: "catalogs", catalogs: { "third-1": { models: [{ id: "z" }] } } });
  await tick(20);
  assert.deepEqual(plain(w.stored.catalogs), { "zai-1": { models: [{ id: "a", blocked: "deny" }] }, "other-1": { models: [{ id: "x" }, { id: "y" }] }, "third-1": { models: [{ id: "z" }] } });
});
