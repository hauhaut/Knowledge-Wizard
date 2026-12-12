// Opening and driving the real panel for the showcase (make-media.cjs for the stills, clips.cjs for the recordings). tests/browser/harness.cjs
// opens it with simulated chrome.* APIs and a scripted model; the pages, library and answers are made up (demo.cjs).
const assert = require("node:assert/strict");
const { mkdirSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { chromium } = require("playwright");

// openPanel makes its own context, and the pixel ratio, colour scheme and video are options of the context: they go in here
const contextOptions = {};
const launch = chromium.launch.bind(chromium);
chromium.launch = async options => {
  const browser = await launch(options), makeContext = browser.newContext.bind(browser);
  browser.newContext = options => makeContext({ ...options, ...contextOptions });
  return browser;
};
const harness = require("../browser/harness.cjs");
const { installTools } = require("../browser/render-util.cjs");
const { calls } = require("../browser/libtools-util.cjs");
const { zip } = require("../fixtures/office/make-office.cjs");
const sheets = require("../fixtures/office/make-sheets.cjs");
const demo = require("./demo.cjs");

const OUT = resolve(process.env.SHOWCASE_OUT || join(__dirname, "../../assets/showcase"));
mkdirSync(OUT, { recursive: true });

// the side panel drawn out wide in the dark theme, about 1,240px (tests/browser/design.test.cjs SIZES), and at its narrowest
// common width, at two device pixels per pixel so that its pictures stay sharp when a page shows them smaller
const WIDE = { width: 1240, height: 900, theme: "dark" };
const NARROW = { width: 380, height: 800, scale: 2 };

const CHUNKS = (text, usage = { prompt_tokens: 6240, completion_tokens: 520 }) => ({ chunks: [
  { choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage }] });
const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
const settle = async page => { await page.evaluate(installTools); await page.evaluate(() => settle()); };
const answers = (page, ...list) => page.evaluate(list => testAnswers.push(...list), list);
// every citation on screen has the mark of its check
const checked = page => page.waitForFunction(() => [...document.querySelectorAll(".citation")].filter(b => b.kwCite).every(b => b.kwChecked));
const ask = async (page, text) => { await page.fill("#chatInput", text); await page.keyboard.press("Enter"); await idle(page); await settle(page); };
// what a still should not carry: the "jump to latest" button over the answer, a focus ring left by opening Settings, the "Saved" of the last change
const shot = async (page, name, options) => {
  await page.evaluate(() => { $("jumpLatest").hidden = true; $("saveStatus").textContent = ""; if (document.activeElement?.id === "btnBack") document.activeElement.blur(); });
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(OUT, name + ".png"), ...options });
};
// Scrolls one pane, never the page, so that the nth element matching `target` sits `pad` pixels below the pane's top
const scrollTo = (page, pane, target, { pad = 12, nth = 0 } = {}) => page.evaluate(([pane, target, pad, nth]) => {
  const box = document.querySelector(pane), el = [...document.querySelectorAll(target)].at(nth);
  box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - pad;
}, [pane, target, pad, nth]);

// The model's answer arrives a few characters at a time after a moment of thinking, as a server sends it (the footer's time is then a real one)
function pacedModel({ pause, step, size }) {
  const model = window.fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), encoder = new TextEncoder();
  window.fetch = async (url, init) => {
    const reply = await model(url, init);
    if (!String(url).endsWith("/chat/completions") || !reply.ok) return reply;
    const events = (await reply.text()).split("\n\n").filter(Boolean);
    return new Response(new ReadableStream({ async start(out) {
      await sleep(pause);
      for (const event of events) {
        const data = event.slice(5).trim(), chunk = data === "[DONE]" ? null : JSON.parse(data), text = chunk?.choices?.[0]?.delta?.content;
        for (const part of text ? text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) : [null]) {
          out.enqueue(encoder.encode(part === null ? event + "\n\n" : "data: " + JSON.stringify({ ...chunk, choices: [{ ...chunk.choices[0], delta: { ...chunk.choices[0].delta, content: part } }] }) + "\n\n"));
          if (part !== null) await sleep(step);
        }
      }
      out.close();
    } }), { status: 200, headers: reply.headers });
  };
}

// A panel as a browser would show it: width x height CSS pixels (expanded: the workspace in a tab), light or dark, scale device pixels per pixel,
// `active` the tab in front. The model is "demo-model" on localhost, which the page never reaches: only the panel's own files are served, and
// everything else is refused. history keeps the demo's own pages out of the library unless the library is the point. video: a directory to
// record into, at the panel's device pixels.
async function open(t, { width = 380, height = 800, expanded = false, theme = "light", scale = 1, video, active = 1, history = false, pace = { pause: 900, step: 4, size: 40 } } = {}) {
  for (const key of Object.keys(contextOptions)) delete contextOptions[key];
  Object.assign(contextOptions, { colorScheme: theme, deviceScaleFactor: scale, ...(video && { recordVideo: { dir: video, size: { width: width * scale, height: height * scale } } }) });
  const page = await harness.openPanel(t, { width, height, beforeLoad: async context => {
    await context.route("**/*", route => route.request().url().startsWith(harness.origin) ? route.continue() : route.abort());
    if (expanded) await context.route(url => url.pathname === "/src/panel/panel.html" && !url.search, route => route.fulfill({ status: 302, headers: { location: "/src/panel/panel.html?expanded=1" } }));
    await context.addInitScript(() => { if (!localStorage.getItem("config")) localStorage.setItem("config", JSON.stringify({ endpoint: "http://localhost:8000", model: "demo-model" })); });
  } });
  await page.evaluate(async ({ tabs, pages, active, history }) => {
    testTabs.splice(0, testTabs.length, ...tabs);
    testTabs.forEach(tab => { tab.active = tab.id === active; });
    // the pages of the tabs read as the demo's text
    const read = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async options => {
      const reply = await read(options), page = pages[options.target?.tabId];
      if (page && reply[0]?.result?.kind === "article") reply[0].result = { kind: "article", ...page, totalChars: page.text.length };
      return reply;
    };
    await saveProfile(cfg.selection, { preset: "glm" }); // a server that reports no reasoning levels: the Think control shows the GLM ones
    await saveCfg({ rememberHistory: history });
    await refreshTarget();
  }, { tabs: demo.TABS, pages: demo.PAGES, active, history });
  await page.evaluate(pacedModel, pace);
  await page.evaluate(installTools);
  return page;
}

// The model's rounds for the library question, while testHold keeps each request open: search twice, read the two hits that bear on the
// question (by the ids the search returned), answer. A recording holds each round for `pause` after calling before(n), so that it can say
// what happens while the panel shows it.
async function libraryRounds(page, { pause = 0, before } = {}) {
  const round = async (n, reply) => {
    await page.waitForFunction(n => testRequests.length > n, n);
    const body = await page.evaluate(n => testRequests[n].body, n);
    await before?.(n);
    await page.waitForTimeout(pause);
    await page.evaluate(([n, answer]) => testRequests[n].finish(answer), [n, await reply(body)]);
  };
  await round(0, () => calls(...demo.LIBRARY_QUERIES.map(query => ["search_library", { query }])));
  await round(1, body => {
    const hits = body.messages.filter(m => m.role === "tool").flatMap(m => m.content.split("\n")).map(line => JSON.parse(line));
    const id = pattern => hits.find(hit => pattern.test(hit.title))?.id;
    assert.ok(id(/field notes/) && id(/battery tests/), "the search finds the field notes and the methods paper: " + JSON.stringify(hits.map(h => h.title)));
    return calls(["read_library", { id: id(/field notes/), focus: "battery test runtime" }], ["read_library", { id: id(/battery tests/), focus: "browsing against video loop" }]);
  });
  await round(2, () => CHUNKS(demo.LIBRARY_ANSWER, { prompt_tokens: 3410, completion_tokens: 214 }));
}

// Research's web: a SearXNG on localhost:8888 that answers the demo's searches, and the result pages it links to
const researchWeb = page => page.evaluate(({ search, pages }) => {
  const model = window.fetch;
  window.fetch = async (url, init = {}) => {
    const address = new URL(String(url), location.href);
    if (String(url).endsWith("/v1/chat/completions") || address.host === location.host) return model(url, init);
    if (address.host === "localhost:8888") return Response.json({ results: (search[address.searchParams.get("q")] || []).map(([url, title, content]) => ({ url, title, content })) });
    return new Response(pages[address.host] || "", { headers: { "content-type": "text/html; charset=utf-8" } });
  };
  return saveCfg({ search: { backend: "searxng", searxng: "http://localhost:8888" } });
}, { search: demo.RESEARCH_SEARCH, pages: demo.RESEARCH_PAGES });

// Files to add as sources. The workbook is the spreadsheet tests' "Department budget 2026" (tests/fixtures/office/make-sheets.cjs): a Summary
// sheet, 200,000 transactions and a hidden sheet. The PDF is the demo's report, a page of text each (as tests/browser/parts.test.cjs writes its own).
const budgetBook = () => ({ name: "budget.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: zip(sheets.budget(200000)) });
const reportPdf = () => ({ name: demo.REPORT_NAME, mimeType: "application/pdf", buffer: harness.visualPdf(demo.REPORT.map(text => `BT /F1 10 Tf 12 TL 40 740 Td ${text.split("\n").map(line => `(${line}) Tj T*`).join(" ")} ET`)) });

module.exports = { OUT, WIDE, NARROW, CHUNKS, idle, settle, answers, checked, ask, shot, scrollTo, open, libraryRounds, researchWeb, budgetBook, reportPdf };
