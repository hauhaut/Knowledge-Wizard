const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const src = require("../src.cjs");
const vm = require("node:vm");
const { panel } = require("./loader.cjs");

// A shortcut or menu item: background.js opens the side panel (Firefox: the sidebar) of the window it was used in, stores the action in
// session storage for a panel that is still opening, and sends it to every open view. Here the real worker and real panels share one
// session storage; deliver(message) is where the worker's message goes. Chrome keeps one side panel per browser window, Firefox one
// sidebar per window, and each knows its window from chrome.windows.getCurrent().
const WORKER = { url: "chrome-extension://kw/src/background/background.js" };
const tick = async (n = 50) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

function worker(session, deliver) {
  const listeners = {}, on = name => ({ addListener: fn => { listeners[name] = fn; } }), none = { addListener() {} };
  const chrome = {
    sidePanel: { open: async () => {}, setPanelBehavior: async () => {} },
    runtime: { onInstalled: none, onStartup: none, onMessage: none, getURL: path => "chrome-extension://kw/" + path, sendMessage: async message => deliver(structuredClone(message)) },
    storage: { local: { get: async defaults => defaults }, session: { set: async patch => { Object.assign(session, structuredClone(patch)); } }, onChanged: none },
    contextMenus: { create() {}, removeAll: async () => {}, onClicked: on("menu") }, commands: { onCommand: on("command") },
    tabs: { query: async () => [], onUpdated: none }, action: { onClicked: none }, alarms: { onAlarm: none }, notifications: { onClicked: none },
  };
  // the highlights and the prompt library, which the worker imports in the browser, are not used by these actions
  vm.runInNewContext(readFileSync(src("background.js"), "utf8"), { chrome, Date, URL, syncHighlightScripts: async () => {}, promptLibrary: () => [], sitePattern: () => null }, { filename: "background.js" });
  return listeners;
}

// a side panel (the loader's page is not an expanded view) in browser window `windowId`; what it asks is stopped when the test ends
function view(t, session, windowId) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off" } });
  h.chrome.storage.session = { get: async key => key in session ? { [key]: structuredClone(session[key]) } : {}, remove: async key => { delete session[key]; } };
  h.chrome.runtime.getURL = path => "chrome-extension://kw/" + path;
  h.chrome.windows = { getCurrent: async () => ({ id: windowId, type: "normal" }) };
  t.after(() => h.run("aborter?.abort()"));
  return h;
}

test("side panels open in two browser windows: a shortcut pressed in one summarizes there, and the other keeps its workspace", async t => {
  const session = {}, win1 = view(t, session, 1), win2 = view(t, session, 2);
  await win1.run("init()"); await win2.run("init()");
  win2.run('workspace = { id: "work-in-window-2", multi: true, nextRef: 1, sources: [{ id: "a", ref: "S1", title: "Doc", status: "loaded", kind: "article", text: "Some text." }] }');
  const w = worker(session, message => { for (const h of [win1, win2]) h.events.message(message, WORKER, () => {}); });
  await w.command("summarize", { id: 101, windowId: 1 });
  await tick();
  assert.deepEqual([win1.calls.length, win2.calls.length, win2.run("workspace.id")], [1, 0, "work-in-window-2"]);
});

test("a panel that runs the stored action as it opens does not run it again when the worker's message for it arrives", async t => {
  const session = {}, outbox = [];
  const w = worker(session, message => outbox.push(message)); // the message is on its way while the panel opens
  await w.menu({ menuItemId: "sum-page" }, { id: 101, windowId: 1 });
  const h = view(t, session, 1), read = h.chrome.storage.session.get;
  // it arrives just after the panel has read the stored action
  h.chrome.storage.session.get = async key => { const stored = await read(key); if (key === "pending") setImmediate(() => { for (const message of outbox) h.events.message(message, WORKER, () => {}); }); return stored; };
  await h.run("init()"); await tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].signal.aborted, false, "the one request is not aborted by a second");
});

test("a panel opened in another window leaves the stored action to the panel of the window it was made in", async t => {
  const session = {}, w = worker(session, () => {}); // no panel is open yet: the message reaches nobody
  await w.menu({ menuItemId: "sum-page" }, { id: 101, windowId: 1 });
  const other = view(t, session, 2);
  await other.run("init()"); await tick();
  assert.deepEqual([other.calls.length, "pending" in session], [0, true]);
  const own = view(t, session, 1);
  await own.run("init()"); await tick();
  assert.deepEqual([own.calls.length, "pending" in session], [1, false]);
});
