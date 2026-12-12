// Shared setup for tests/browser/*.test.cjs. Requiring this file registers before/after hooks that start
// a static server over the repository root and a browser for the requiring test file (node --test runs
// every file in its own process), then exposes:
//   openPanel(t, { width, height, noModel, omit, beforeLoad })  panel.html with simulated chrome.* APIs and a fake model;
//                                             omit lists script files to leave out, by path; beforeLoad(context) runs once the context exists,
//                                             before the panel loads. window.testSession is session storage, window.testCreatedTabs
//                                             the addresses chrome.tabs.create opened
//   visualPdf(streams)                        PDF fixture bytes, one content stream per page
//   origin                                    http://127.0.0.1:<port>, set once the server listens
// Set TEST_ARTIFACTS to a directory to get one screenshot per test; TEST_BROWSER_CHANNEL picks the browser.
// Two settings make the panel slow, to find a test that checks something before the panel has done it: TEST_CPU_THROTTLE=6 runs each
// panel's scripts six times slower, TEST_SLOW_HISTORY=300 makes every workspace save take 300 ms longer. The suite passes under both.
const { before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFile, mkdir } = require("node:fs/promises");
const { extname, isAbsolute, join, relative, resolve, sep } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

const ROOT = resolve(__dirname, "../..");
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".pdf": "application/pdf" };

let browser, server, origin;
before(async () => {
  server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      if (path === "/citation.pdf") {
        res.setHeader("Content-Type", "application/pdf");
        res.end(visualPdf(Array.from({ length: 16 }, (_, i) => `${i === 9 ? "0.1 0.6 0.9" : "0.8 0.2 0.1"} rg 0 0 612 792 re f 0 g BT /F1 18 Tf 40 740 Td (Evidence on page ${i + 1}) Tj ET`)));
        return;
      }
      const file = resolve(ROOT, "." + path), inside = relative(ROOT, file);
      if (inside.split(sep)[0] === ".." || isAbsolute(inside)) throw new Error("outside the repository");
      res.setHeader("Content-Type", TYPES[extname(file)] || "application/octet-stream");
      res.end(await readFile(file));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await started(() => chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || "chrome" }));
});

after(async () => { await browser?.close(); server?.close(); server?.closeAllConnections(); });

async function openPanel(t, options = {}) {
  const context = await browser.newContext({ locale: "en-US", viewport: { width: options.width || 380, height: options.height || 780 } });
  const page = await context.newPage();
  if (process.env.TEST_CPU_THROTTLE) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.TEST_CPU_THROTTLE) });
  t.after(async () => {
    if (process.env.TEST_ARTIFACTS) {
      await mkdir(process.env.TEST_ARTIFACTS, { recursive: true });
      await page.screenshot({ path: join(process.env.TEST_ARTIFACTS, t.name.replace(/[^a-z0-9]+/gi, "-") + ".png") });
    }
    await context.close();
  });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], "uncaught browser errors"));
  // Nothing leaves the test server: a request the page's own stand-ins do not answer fails as an unreachable host does, whatever
  // listens on this machine or answers on the internet (the local-only tests used to reach a model server on localhost:8000, the video
  // tests vimeo.com and ytimg.com). options.omit: script files left out of panel.html, as a build without them would be.
  await context.route(url => url.origin !== origin || (options.omit || []).includes(url.pathname.slice(1)), route => route.abort());
  await page.addInitScript(({ noModel }) => {
    window.testTabs = [1, 2, 3, 4, 5].map(id => ({ id, windowId: 10, active: id === 1, title: `Document ${id}`, url: `https://example.test/doc-${id}` }));
    window.testRequests = [];
    window.testAnswers = [];
    window.testModels = [{ id: "test-model", context_length: 1000000 }];
    window.testHold = false;
    window.testLayout = { width: 2400, height: 1200, scale: 1, scrollX: 0, scrollY: 0, documentWidth: 2400, documentHeight: 1200, anchors: [] };
    window.testCopied = "";
    window.testCreatedTabs = []; // urls passed to chrome.tabs.create
    const events = window.testEvents = {}, session = window.testSession = {}, changed = [];
    const notify = (area, patch) => { for (const fn of changed) fn(Object.fromEntries(Object.entries(patch).map(([key, newValue]) => [key, { newValue }])), area); };
    window.chrome = {
      storage: { local: {
        // followUps "off": the suggestions after an answer (turns.js) would add a request to every test that answers through a local
        // server; the tests of them choose a setting
        get: async defaults => ({ ...defaults, endpoint: noModel ? "" : "http://model.test", model: noModel ? "" : "test-model", followUps: "off", ...JSON.parse(localStorage.getItem("config") || "{}") }),
        set: async patch => { localStorage.setItem("config", JSON.stringify({ ...JSON.parse(localStorage.getItem("config") || "{}"), ...patch })); notify("local", patch); },
        remove: async keys => { const stored = JSON.parse(localStorage.getItem("config") || "{}"); for (const key of [keys].flat()) delete stored[key]; localStorage.setItem("config", JSON.stringify(stored)); },
      }, session: {
        get: async key => key in session ? { [key]: structuredClone(session[key]) } : {},
        set: async patch => { Object.assign(session, structuredClone(patch)); notify("session", patch); },
        remove: async key => { delete session[key]; notify("session", { [key]: undefined }); },
      }, onChanged: { addListener: fn => changed.push(fn) } },
      tabs: { query: async q => q.active ? testTabs.filter(t => t.active) : testTabs, get: async id => testTabs.find(t => t.id === id), create: async ({ url }) => { testCreatedTabs.push(url); return { id: 99, url }; },
        captureVisibleTab: async () => {
          const canvas = document.createElement("canvas"); canvas.width = 2400; canvas.height = 1200;
          const ctx = canvas.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 2400, 1200); ctx.fillStyle = "#000"; ctx.font = "24px sans-serif";
          ctx.fillText("Dashboard value: " + (window.testCaptureValue || "42"), 1800, 80);
          return canvas.toDataURL("image/png");
        },
        onActivated: { addListener: fn => events.activated = fn }, onUpdated: { addListener: fn => events.updated = fn } },
      scripting: { executeScript: async ({ target, func }) => [{ result: func.name === 'injCaptureLayout' ? structuredClone(testLayout) : { ...testTabs.find(t => t.id === target.tabId), kind: "article", text: `Source ${target.tabId} full text. `.repeat(100) } }] },
      runtime: { getURL: path => new URL(path, location.origin + "/").href, onMessage: { addListener: fn => { events.message = fn; (events.messages ||= []).push(fn); } }, onConnect: { addListener() {} } }, // message: the last listener; messages: all of them
      windows: { getCurrent: async () => ({ id: testTabs[0].windowId }) }, // the window the tabs are in
    };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.testCopied = text; } } });
    const realFetch = window.fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      if (String(url).endsWith("/v1/models")) return Response.json({ data: testModels });
      if (!String(url).endsWith("/v1/chat/completions")) return realFetch(url, options);
      options.signal?.throwIfAborted();
      return new Promise((resolve, reject) => {
        // an answer is text, or { chunks } to stream those chat completion chunks as they are (tool calls, for one)
        const request = { body: JSON.parse(options.body), signal: options.signal, finish(answer = "# Key findings\n\nA concrete summary.", status = 200) {
          const chunks = answer?.chunks || [{ choices: [{ delta: { content: answer } }] }];
          resolve(new Response(status === 200 ? chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join("") + 'data: [DONE]\n\n' : answer, { status }));
        } };
        options.signal?.addEventListener("abort", () => reject(options.signal.reason), { once: true });
        testRequests.push(request);
        if (!testHold) request.finish(testAnswers.shift());
      });
    };
  }, options);
  await options.beforeLoad?.(context);
  await page.goto(origin + "/src/panel/panel.html");
  await ready(page);
  await page.waitForFunction(() => document.getElementById("target").textContent.includes("Document 1"));
  // A reload is the panel closed and opened again by a person: what they did is stored by then, so the workspace saves in the queue
  // (history.js historyWrites) land first; unloading the page aborts the one that is running, and studio-keep.test.cjs's Remove test
  // came back with the removed result that way. The test then acts once init() is done, as after openPanel.
  const reload = page.reload.bind(page);
  page.reload = async reloadOptions => {
    await page.evaluate(() => historyWrites.catch(() => {}));
    const response = await reload(reloadOptions); await ready(page); await slowHistory(page); return response;
  };
  await slowHistory(page);
  return page;
}

// The panel has loaded its settings, bound its controls and restored its last workspace (panel.js panelReady). A test that acts
// sooner meets the default cfg and controls without handlers: panel.test.cjs's model profiles test failed that way in 3 of 4 full runs.
const ready = page => page.evaluate(() => panelReady);
// TEST_SLOW_HISTORY: every workspace save takes that many ms longer, so a test that counts on a save having landed fails every time
const slowHistory = page => process.env.TEST_SLOW_HISTORY ? page.evaluate(ms => { const real = storeHistory; storeHistory = async (action, value) => { if (action === "put") await new Promise(r => setTimeout(r, ms)); return real(action, value); }; }, Number(process.env.TEST_SLOW_HISTORY)) : null;

// A plain page on the static server, without the panel or simulated extension APIs
async function openPage(t, path, { width = 1280, height = 900, init } = {}) {
  const context = await browser.newContext({ locale: "en-US", viewport: { width, height } });
  t.after(() => context.close());
  if (init) await context.addInitScript(init); // runs in the page before it loads
  await context.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], "uncaught browser errors"));
  await page.goto(origin + path);
  return page;
}

function visualPdf(streams) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>"], kids = [];
  for (const stream of streams) {
    const id = objects.length + 1; kids.push(`${id} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${streams.length} /Kids [${kids.join(" ")}] >>`;
  let pdf = "%PDF-1.4\n"; const offsets = [];
  objects.forEach((object, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const start = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(n => String(n).padStart(10, "0") + " 00000 n \n").join("");
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
}

module.exports = { openPanel, openPage, visualPdf, get origin() { return origin; } };
