const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const vm = require("node:vm");

const src = require("../src.cjs");
const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));

// background.js against a chrome that keeps the menu items it is given the way the browser does: create adds one (an id used twice
// is an error, as in Chrome), removeAll empties the list, and a storage change reaches the listener the script registered
function background(stored = {}) {
  const items = [], listeners = {}, log = { opened: [], pending: [], sent: [], removeAll: 0 };
  const chrome = {
    sidePanel: { open: async options => { log.opened.push(options); }, setPanelBehavior: async () => {} },
    runtime: { onInstalled: { addListener: fn => { listeners.installed = fn; } }, onMessage: { addListener() {} }, sendMessage: async message => { log.sent.push(message); }, onStartup: { addListener() {} } },
    // digests schedule alarms in the same worker; tests/unit/digests.test.cjs covers them
    alarms: { onAlarm: { addListener() {} } }, notifications: { onClicked: { addListener() {} } },
    contextMenus: {
      create: item => { if (items.some(i => i.id === item.id)) throw new Error("Cannot create item with duplicate id " + item.id); items.push(item); },
      removeAll: async () => { log.removeAll++; await tick(); items.length = 0; },
      onClicked: { addListener: fn => { listeners.clicked = fn; } },
    },
    storage: { session: { set: async value => { log.pending.push(value.pending); } }, local: { get: async defaults => ({ ...defaults, ...stored }) }, onChanged: { addListener: fn => { const before = listeners.changed; listeners.changed = before ? (...args) => { before(...args); fn(...args); } : fn; } } }, // Chrome calls every listener: the worker has one for prompts and one for digests
    commands: { onCommand: { addListener() {} } },
    tabs: { query: async () => [{ id: 7 }], onUpdated: { addListener() {} } },
    action: { onClicked: { addListener() {} }, setBadgeText() {} },
    scripting: { getRegisteredContentScripts: async () => [] },
  };
  const sandbox = vm.createContext({ chrome, Date, crypto: require("node:crypto").webcrypto, setTimeout, URL });
  sandbox.importScripts = (...files) => files.forEach(file => vm.runInContext(readFileSync(resolve(dirname(src("background.js")), file), "utf8"), sandbox, { filename: file }));
  vm.runInContext(readFileSync(src("background.js"), "utf8"), sandbox, { filename: "background.js" });
  sandbox.dbRun = async () => [];
  return { items, listeners, log, stored };
}
const fixed = ["sum-page", "sum-selection", "add-links", "highlight"];
const promptItems = items => plain(items.filter(i => i.id.startsWith("prompt:")).map(i => [i.id, i.title, i.contexts, i.documentUrlPatterns ?? null]));

test("installing builds the fixed items, then one item for each prompt that has a right-click place, in the library's order", async () => {
  const { items, listeners } = background();
  listeners.installed();
  await tick(); await tick();
  assert.deepEqual(items.filter(i => !i.id.startsWith("prompt:")).map(i => i.id), fixed);
  // the shipped placements: Explain visually on selected text, pages and links; Explain simply on text and images; Key takeaways on
  // pages and links; Fact-check, Translate and Rewrite on text; Action items on pages. A page is the page and its frames.
  assert.deepEqual(promptItems(items), [
    ["prompt:visual", "Explain visually", ["selection", "page", "frame", "link"], null],
    ["prompt:simple", "Explain simply", ["selection", "image"], null],
    ["prompt:takeaways", "Key takeaways", ["page", "frame", "link"], null],
    ["prompt:factcheck", "Fact-check claims", ["selection"], null],
    ["prompt:actions", "Action items", ["page", "frame"], null],
    ["prompt:translate", "Translate", ["selection"], null],
    ["prompt:rewrite", "Rewrite", ["selection"], null],
  ]);
  assert.deepEqual(items.map(i => i.id).filter((id, at, all) => all.indexOf(id) !== at), [], "no id twice");
});

test("a change to the stored prompts rebuilds the menus: a renamed built-in, a prompt of the user's with sites, one that leaves the menu", async () => {
  const { items, listeners, stored, log } = background();
  listeners.installed();
  await tick(); await tick();
  stored.prompts = [
    { id: "visual", name: "See it", trigger: "visual", template: "Draw it.", placements: ["slash", "link"], sites: [] },
    { id: "simple", name: "Explain simply", trigger: "simple", template: "x", placements: ["chip", "slash"], sites: [] }, // no right-click place: gone from the menu
    { id: "p-1", name: "Cite it", trigger: "cite", template: "Cite {{selection}}.", placements: ["selection", "page"], sites: ["*.wikipedia.org", "github.com/*/issues/*"] },
  ];
  listeners.changed({ prompts: { newValue: stored.prompts } }, "local");
  await tick(); await tick(); await tick();
  assert.equal(log.removeAll, 2);
  assert.deepEqual(items.filter(i => !i.id.startsWith("prompt:")).map(i => i.id), fixed, "the fixed items come back");
  assert.deepEqual(promptItems(items).map(i => i[0]), ["prompt:visual", "prompt:takeaways", "prompt:factcheck", "prompt:actions", "prompt:translate", "prompt:rewrite", "prompt:p-1"]);
  assert.deepEqual(promptItems(items)[0], ["prompt:visual", "See it", ["link"], null]);
  assert.deepEqual(promptItems(items).at(-1), ["prompt:p-1", "Cite it", ["selection", "page", "frame"], ["*://*.wikipedia.org/*", "*://github.com/*/issues/*"]]);
});

test("other storage changes leave the menus alone, and changes that come together are built one after another without a duplicate", async () => {
  const { items, listeners, stored, log } = background();
  listeners.installed();
  await tick(); await tick();
  listeners.changed({ secrets: { newValue: {} } }, "local");
  listeners.changed({ prompts: { newValue: [] } }, "sync");
  await tick();
  assert.equal(log.removeAll, 1, "only the install built them");
  stored.prompts = [{ id: "p-1", name: "One", trigger: "one", template: "x", placements: ["selection"], sites: [] }];
  for (let i = 0; i < 3; i++) listeners.changed({ prompts: { newValue: stored.prompts } }, "local");
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(log.removeAll, 4);
  assert.deepEqual(items.map(i => i.id).filter((id, at, all) => all.indexOf(id) !== at), []);
  assert.equal(items.filter(i => i.id === "prompt:p-1").length, 1);
});

test("a stored prompt that is not valid is left out, so a hand-edited store cannot break the menus", async () => {
  const { items, listeners } = background({ prompts: [{ id: "p-1", name: "Bad site", template: "x", placements: ["selection"], sites: ["http://example.com:8080/*"] }, { id: "p-2", name: "Fine", template: "x", placements: ["selection"], sites: ["example.com"] }, "nonsense"] });
  listeners.installed();
  await tick(); await tick();
  assert.deepEqual(promptItems(items).filter(i => i[0].startsWith("prompt:p-")), [["prompt:p-2", "Fine", ["selection"], ["*://example.com/*"]]]);
});

test("a prompt's menu item opens the panel with the prompt and what was clicked, and the fixed items are not touched", async () => {
  const { listeners, log } = background();
  listeners.clicked({ menuItemId: "prompt:translate", selectionText: "tidal range", linkUrl: undefined, srcUrl: undefined }, { id: 5, windowId: 3 });
  await tick();
  const { opened, pending, sent } = plain(log);
  assert.deepEqual(opened, [{ tabId: 5 }]);
  assert.deepEqual({ ...pending[0], t: typeof pending[0].t }, { mode: "prompt", tabId: 5, windowId: 3, t: "number", prompt: { id: "translate", selection: "tidal range" } });
  assert.deepEqual(sent, [{ cmd: "summarize", mode: "prompt", tabId: 5, windowId: 3, t: pending[0].t, prompt: { id: "translate", selection: "tidal range" } }]);
  listeners.clicked({ menuItemId: "prompt:visual", linkUrl: "https://example.test/a", srcUrl: "https://example.test/a.png" }, { id: 6 });
  await tick();
  assert.deepEqual(plain(log).sent.at(-1).prompt, { id: "visual", link: "https://example.test/a", image: "https://example.test/a.png" });
  listeners.clicked({ menuItemId: "sum-page" }, { id: 5, windowId: 3 });
  await tick();
  assert.deepEqual(plain(log).sent.at(-1), { cmd: "summarize", mode: "auto", tabId: 5, windowId: 3, t: plain(log).pending.at(-1).t });
});
