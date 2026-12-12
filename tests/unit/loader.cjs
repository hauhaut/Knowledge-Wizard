// Loads panel.html's local scripts, in page order, into a node vm with mocked chrome.*, DOM and fetch.
// Not a test file: tests/unit/*.test.cjs require it. The final init() call is left to each test.
//   panel({ stored, route, live, extension })  stored: initial chrome.storage.local content (default: a 0.9.3 flat config)
//                             route(url, options): Response for any request that is not a chat completion
//                             live: true sends every request to the network (tests/live/providers.cjs)
//                             extension: the IndexedDB and BroadcastChannel of another view, to be one more view of its extension
//   returns { ctx, chrome, store, events, calls, other, node, run, paint, extension, secrets }
//   calls: pending chat completion requests ({ promise, resolve, reject, signal, url, headers, body })
//   events.storage: the chrome.storage.onChanged listeners the scripts registered
//   secrets(): what the extension's secrets database holds, read with IndexedDB itself (tests/browser/secrets-util.cjs)
const { readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const { randomUUID } = require("node:crypto");
const vm = require("node:vm");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const { storedSecrets } = require("../browser/secrets-util.cjs");

// What one extension's pages and worker share: IndexedDB (fake-indexeddb 6.2.8, all of IndexedDB in memory) and BroadcastChannel.
// Node's BroadcastChannel delivers to every other channel of the same name in the process, as a browser does within an origin, so
// the names get a prefix of this extension's own: the views of other tests never hear it. unref lets the test process end.
function newExtension() {
  const prefix = randomUUID() + ":";
  return { indexedDB: new IDBFactory(), IDBKeyRange, BroadcastChannel: class extends BroadcastChannel { constructor(name) { super(prefix + name); this.unref(); } } };
}

// An extension whose IndexedDB cannot be opened, as in a Firefox private window (Firefox 155: InvalidStateError, see
// firefox-security-smoke.py)
function brokenExtension() {
  return { ...newExtension(), indexedDB: { open() {
    const request = {};
    setImmediate(() => { request.error = new DOMException("A mutation operation was attempted on a database that did not allow mutations.", "InvalidStateError"); request.onerror(); });
    return request;
  } } };
}

// Numbers are written as en-US writes them whatever this machine's locale (Node takes it from LANG on Linux and macOS): by the panel's
// scripts, and by the tests that work out what the panel shows with toLocaleString(). The browser tests set it on their contexts.
const EN_US = 'Number.prototype.toLocaleString = (f => function (locales = "en-US", options) { return f.call(this, locales, options); })(Number.prototype.toLocaleString);';
vm.runInThisContext(EN_US);

const page = require("../src.cjs")("panel.html");
const scripts = [...readFileSync(page, "utf8").matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !src.includes("vendor/"));
const source = scripts.map(src => readFileSync(resolve(dirname(page), src), "utf8")).join("\n").replace(/\bconst panelReady = init\(\);\s*$/, "");
const article = { kind: "article", title: "Article", url: "https://example.test", text: "page text ".repeat(40) };

// followUps "off": the suggestions after an answer (turns.js) would be one more request to the local server of every test that answers
function panel({ stored = { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off" }, route, live, extension = newExtension() } = {}) {
  const nodes = new Map(), frames = new Map(), calls = [], other = [], events = {}, store = structuredClone(stored);
  let frameId = 0;
  const element = () => ({
    textContent: "", innerHTML: "", value: "", hidden: false, disabled: false, children: [], listeners: {}, dataset: {}, style: {}, scrollHeight: 38,
    classList: { add() {}, remove() {}, toggle() {} },
    append(...items) { this.children.push(...items); },
    prepend(...items) { this.children.unshift(...items); },
    replaceChildren(...items) { this.children = items; },
    contains() { return false; },
    before() {},
    appendChild(item) { this.append(item); },
    addEventListener(event, fn) { this.listeners[event] = fn; },
    click() { return this.listeners.click?.(); },
    focus() {}, remove() {}, after() {}, setAttribute() {}, removeAttribute() {}, querySelectorAll() { return []; }, closest() { return null; }, querySelector() { return null; },
  });
  const node = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const chrome = {
    storage: { local: {
      get: async keys => Object.fromEntries(Object.entries(keys).map(([k, fallback]) => [k, structuredClone(k in store ? store[k] : fallback)])),
      set: async patch => { Object.assign(store, structuredClone(patch)); },
      remove: async keys => { for (const k of [keys].flat()) delete store[k]; },
    }, session: { get: async () => ({}), remove: async () => {} },
    onChanged: { addListener: fn => (events.storage ||= []).push(fn) } },
    tabs: {
      query: async () => [{ id: 202, url: article.url, title: article.title }],
      get: async id => ({ id, url: article.url, title: article.title }),
      onActivated: { addListener() {} }, onUpdated: { addListener() {} },
    },
    runtime: { onMessage: { addListener(fn) { events.message = fn; } } },
    scripting: { executeScript: async () => [{ result: article }] },
  };
  const ctx = vm.createContext({
    console, URL, URLSearchParams, AbortController, AbortSignal, TextDecoder, TextEncoder, setTimeout, clearTimeout, setInterval, clearInterval,
    structuredClone, Blob, FormData, crypto: require("node:crypto").webcrypto, atob, btoa,
    Option: function (text, value) { return Object.assign(element(), { textContent: text, value }); }, // new Option(text, value), as a select's entry
    // Node's Web Locks are one per process, so panels made in one test share them as an extension's pages do
    navigator: { locks: navigator.locks },
    marked: require("../../vendor/marked.umd.js"),
    // Sanitization needs a real DOM and is covered by the browser tests. So is what other readers make of an export (visuals.js).
    DOMPurify: { sanitize: html => html }, micromarkLib: null,
    location: { protocol: "chrome-extension:", href: article.url }, chrome, ...extension,
    window: { addEventListener() {} },
    MutationObserver: class { observe() {} }, // libtools.js fills its settings when the view opens; no view opens here
    Highlight: class extends Set {}, CSS: { highlights: new Map() }, // checks.js marks figures without a citation; nothing is drawn here
    NodeFilter: { SHOW_TEXT: 4 },
    document: { getElementById: node, createElement: element, body: element(), querySelectorAll: () => [], createTreeWalker: () => ({ nextNode: () => null }) },
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    fetch: live ? (url, options) => fetch(url, options) : async (url, options = {}) => {
      options.signal?.throwIfAborted();
      if (!/\/chat\/completions$/.test(url)) { other.push({ url: String(url), options }); return route?.(String(url), options) ?? new Response("", { status: 404 }); }
      const request = Promise.withResolvers();
      options.signal?.addEventListener("abort", () => request.reject(options.signal.reason), { once: true });
      calls.push({ ...request, url: String(url), signal: options.signal, headers: options.headers, body: JSON.parse(options.body) });
      return request.promise;
    },
  });
  vm.runInContext(EN_US, ctx);
  vm.runInContext(source, ctx, { filename: "panel-scripts.js", importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  return { ctx, chrome, store, events, calls, other, node, run: code => vm.runInContext(code, ctx), paint() { for (const [id, fn] of frames) { frames.delete(id); fn(); } }, extension, secrets: () => storedSecrets(extension.indexedDB) };
}

// Another view of h's extension, as a second panel or the expanded tab is: its IndexedDB, BroadcastChannel and storage.local
function viewOf(h, extension = h.extension) {
  const view = panel({ stored: {}, extension });
  view.chrome.storage.local = h.chrome.storage.local;
  return view;
}

module.exports = { panel, article, newExtension, brokenExtension, viewOf };
