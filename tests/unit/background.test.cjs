const { test } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const vm = require("node:vm");

const src = require("../src.cjs");
// background.js against a chrome that records what it is asked to do. importScripts loads history.js into the same context, as the
// service worker does; its database is replaced by a list of highlights. registered and rows: the content scripts the browser kept and the highlights saved before the worker starts.
// open: the tabs open, which a query by address matches as match patterns do (an asterisk is any run of characters)
function background({ results = [], registered = [], rows = [], open = [] } = {}) {
  const log = { menus: [], opened: [], stored: [], sent: [], badges: [], registered: [], updated: [], unregistered: [], scripts: [], tabMessages: [] }, listeners = {};
  const chrome = {
    sidePanel: { open: async options => { log.opened.push(options); }, setPanelBehavior: async () => {} },
    runtime: { onInstalled: { addListener: fn => { listeners.installed = fn; } }, onMessage: { addListener: fn => { listeners.message ??= fn; } }, sendMessage: async message => { log.sent.push(message); }, onStartup: { addListener() {} } },
    contextMenus: { create: item => log.menus.push(item), removeAll: async () => { log.menus.length = 0; }, onClicked: { addListener: fn => { listeners.clicked = fn; } } },
    storage: { session: { set: async value => { log.stored.push(value); } }, local: { get: async defaults => defaults }, onChanged: { addListener() {} } },
    // digests (tests/unit/digests.test.cjs covers them)
    alarms: { onAlarm: { addListener() {} } }, notifications: { onClicked: { addListener() {} } },
    commands: { onCommand: { addListener: fn => { listeners.command = fn; } } },
    tabs: { query: async ({ url } = {}) => url ? open.filter(tab => [url].flat().some(pattern => new RegExp("^" + pattern.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$").test(tab.url))) : [{ id: 7 }],
      sendMessage: async (...args) => { log.tabMessages.push(args); }, onUpdated: { addListener() {} } },
    action: { onClicked: { addListener() {} }, setBadgeText: options => log.badges.push(options) },
    scripting: {
      executeScript: async options => { log.scripts.push(options); return [{ result: options.files ? undefined : results.shift() }]; },
      getRegisteredContentScripts: async () => registered.slice(),
      registerContentScripts: async scripts => { log.registered.push(scripts); registered.push(...scripts); },
      updateContentScripts: async scripts => { log.updated.push(scripts); },
      unregisterContentScripts: async options => { log.unregistered.push(options); registered.length = 0; },
    },
  };
  const sandbox = vm.createContext({ chrome, Date, crypto: require("node:crypto").webcrypto, setTimeout, URL });
  const dbRun = async (names, mode, fn) => {
    const store = { put: row => { rows.push(row); }, getAll: () => ({ result: rows.slice() }), index: () => ({ getAll: url => ({ result: rows.filter(r => r.url === url) }) }) };
    const out = fn(store);
    return Array.isArray(out) ? out.map(r => r.result) : out?.result;
  };
  // the database is replaced as soon as history.js is in: the worker reads the highlights while its own script still runs
  sandbox.importScripts = (...files) => { files.forEach(file => vm.runInContext(readFileSync(resolve(dirname(src("background.js")), file), "utf8"), sandbox, { filename: file })); sandbox.dbRun = dbRun; };
  vm.runInContext(readFileSync(src("background.js"), "utf8"), sandbox, { filename: "background.js" });
  return { log, listeners, rows };
}
const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value)); // objects made inside the vm have their own prototypes

test("installing adds the summarize items, the one that adds the selection's links and Highlight, and then the prompts' items", async () => {
  const { log, listeners } = background();
  listeners.installed();
  await tick();
  assert.deepEqual(plain(log.menus.filter(m => !m.id.startsWith("prompt:")).map(m => [m.id, m.title, m.contexts])), [
    ["sum-page", "Summarize this page", ["page", "frame"]],
    ["sum-selection", "Summarize selection", ["selection"]],
    ["add-links", "Add links in selection to workspace", ["selection"]],
    ["highlight", "Highlight", ["selection"]],
  ]);
});

// the action carries the tab's window and its time: the panel of that window runs it, once (tests/unit/actions.test.cjs)
for (const [item, mode] of [["sum-page", "auto"], ["sum-selection", "selection"], ["add-links", "links"]]) test(`the ${item} menu item opens the panel with the ${mode} action for the tab it was clicked in`, async () => {
  const { log, listeners } = background();
  listeners.clicked({ menuItemId: item }, { id: 5, windowId: 3 });
  await tick();
  const { opened, stored, sent } = plain(log);
  assert.deepEqual(opened, [{ tabId: 5 }]);
  assert.equal(stored.length, 1);
  assert.deepEqual({ ...stored[0].pending, t: typeof stored[0].pending.t }, { mode, tabId: 5, windowId: 3, t: "number" });
  assert.deepEqual(sent, [{ cmd: "summarize", mode, tabId: 5, windowId: 3, t: stored[0].pending.t }]);
});

const quote = (url, exact = "supports 250000 tokens") => ({ selector: { type: "TextQuoteSelector", exact, prefix: "The server ", suffix: " per request." }, url, title: "Capacity report" });

test("Highlight saves the selection as a text quote with its address, registers the content script for that address, and shows it on the page", async () => {
  const { log, listeners, rows } = background({ results: [quote("https://example.test/a/b?x=1")] });
  listeners.clicked({ menuItemId: "highlight", frameId: 0 }, { id: 5, title: "Capacity report" });
  await tick(); await tick();
  assert.deepEqual(plain(log.scripts), [{ target: { tabId: 5, frameIds: [0] }, files: ["/src/background/highlights.js"] }, { target: { tabId: 5, frameIds: [0] } }], "the file is injected, then the selection is read in the same world");
  assert.equal(typeof log.scripts[1].func, "function");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].url, rows[0].title, typeof rows[0].id, typeof rows[0].created], ["https://example.test/a/b?x=1", "Capacity report", "string", "number"]);
  assert.deepEqual(plain(rows[0].selector), { type: "TextQuoteSelector", exact: "supports 250000 tokens", prefix: "The server ", suffix: " per request." });
  // the pattern holds the path; any query string matches its asterisk
  assert.deepEqual(plain(log.registered), [[{ id: "kw-highlights", matches: ["https://example.test/a/b*"], js: ["/src/background/highlights.js"], runAt: "document_idle", allFrames: true }]]);
  assert.deepEqual(plain(log.tabMessages), [[5, { cmd: "kwApplyHighlight", highlight: plain(rows[0]) }, { frameId: 0 }]]);
  assert.deepEqual(log.opened, [], "the side panel stays closed");
});

test("a second highlight updates the one registration with every address, and a frame's highlight is read from that frame", async () => {
  const { log, listeners } = background({ results: [quote("https://example.test/a"), quote("http://other.test:8080/page", "second")] });
  listeners.clicked({ menuItemId: "highlight" }, { id: 5 });
  await tick(); await tick();
  listeners.clicked({ menuItemId: "highlight", frameId: 3 }, { id: 5 });
  await tick(); await tick();
  assert.equal(log.registered.length, 1);
  assert.deepEqual(plain(log.updated.map(([s]) => s.matches)), [["https://example.test/a*", "http://other.test/page*"]]);
  assert.deepEqual(plain(log.scripts.map(s => s.target.frameIds)), [[0], [0], [3], [3]]);
});

test("nothing selected saves nothing, registers nothing and marks the toolbar button for a moment", async () => {
  const { log, listeners, rows } = background({ results: [null] });
  listeners.clicked({ menuItemId: "highlight", frameId: 0 }, { id: 5 });
  await tick(); await tick();
  assert.deepEqual([rows.length, log.registered.length, plain(log.badges)], [0, 0, [{ tabId: 5, text: "!" }]]);
});

test("a page that has highlights is given them by address, and the content script is registered again after an update", async () => {
  const { log, listeners, rows } = background();
  rows.push({ id: "a", url: "https://example.test/a", selector: quote("").selector }, { id: "b", url: "https://example.test/other", selector: quote("").selector });
  let answer;
  // the address is the one the browser gives as the content script's sender (tests/unit/security.test.cjs: never the message's)
  assert.equal(listeners.message({ cmd: "kwHighlights", url: "https://example.test/a" }, { url: "https://example.test/a#section" }, value => { answer = value; }), true);
  await tick();
  assert.deepEqual(plain(answer).map(h => h.id), ["a"]);
  assert.equal(listeners.message({ cmd: "somethingElse" }, {}, () => {}), undefined);
  listeners.installed();
  await tick(); await tick();
  assert.deepEqual(plain(log.registered.map(([s]) => s.matches)), [["https://example.test/a*", "https://example.test/other*"]]);
});

// Up to 1.4.2 highlights.js was in the extension's folder. The browser keeps a registration, with its path, across sessions
// (scripting.RegisteredContentScript persistAcrossSessions, true by default) and drops it on an update, and the update that moved the
// worker's script brought the new worker no onInstalled in Chromium 153: the worker writes the registration whenever it starts.
const KEPT = { id: "kw-highlights", matches: ["https://example.test/a*"], js: ["highlights.js"], runAt: "document_idle", allFrames: true };
for (const [what, registered, did] of [["a registration kept from 1.4.2, which names highlights.js where it was then, gets the path of today", [KEPT], "updated"], ["the registration an update dropped is made again", [], "registered"]]) test(`when the worker starts, ${what}`, async () => {
  const { log, listeners } = background({ registered, rows: [{ id: "a", url: "https://example.test/a", selector: quote("").selector }] });
  await tick(); await tick();
  assert.deepEqual(plain(log[did]), [[{ ...KEPT, js: ["/src/background/highlights.js"] }]], "with no event: nothing was dispatched to the worker");
  assert.deepEqual([log.registered.length + log.updated.length, log.unregistered.length, typeof listeners.installed], [1, 0, "function"]);
  assert.ok(existsSync(resolve(__dirname, "../..", "." + log[did][0][0].js[0])), "the file is there, from the extension's folder");
});

// A page that loaded before the registration applied never runs it: one the browser restored or opened as it started, or one loaded
// while an update had dropped it. Once the worker has written the registration, the tabs open at a highlighted address are given the
// script; no other tab is.
test("when the worker starts, the tabs already open at a highlighted address are given highlights.js, and no other", async () => {
  const open = [{ id: 7, url: "https://example.test/a?x=1" }, { id: 8, url: "https://example.test/other" }, { id: 9, url: "https://example.test/" }];
  const { log } = background({ registered: [KEPT], rows: [{ id: "a", url: "https://example.test/a", selector: quote("").selector }], open });
  await tick(); await tick();
  assert.deepEqual(plain(log.scripts), [{ target: { tabId: 7 }, files: ["/src/background/highlights.js"] }]);
});
