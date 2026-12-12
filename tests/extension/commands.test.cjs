const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// Prompts in the installed extension: the context menus the browser itself accepts and rebuilds, a menu click reaching the panel, and
// the / and @ lists under the extension's content security policy. Two public-style pages are served by the test.
const PAGE = title => `<!doctype html><title>${title}</title><article><h1>${title}</h1>${`<p>${title} is a short article for the prompt checks. Tides rise and fall twice a day because of the Moon's pull on the oceans.</p>`.repeat(8)}</article>`;

async function installed(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("Content-Type", "text/event-stream");
      res.end('data: {"choices":[{"delta":{"content":"Answer."}}]}\n\ndata: [DONE]\n\n');
    } else if (req.url.startsWith("/v1/models")) res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    else { res.setHeader("Content-Type", "text/html"); res.end(PAGE(req.url === "/moon" ? "Moon phases" : "Tides")); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), origin);
  const tides = await context.newPage();
  await tides.goto(origin + "/tides");
  const moon = await context.newPage();
  await moon.goto(origin + "/moon");
  const panel = await context.newPage(), problems = [];
  panel.on("pageerror", e => problems.push("pageerror: " + e.message));
  panel.on("console", m => { if (m.type() === "error") problems.push("console: " + m.text()); });
  await panel.addInitScript(() => document.addEventListener("securitypolicyviolation", e => (window.violations ||= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await panel.waitForFunction(() => document.querySelectorAll("#promptChips button").length > 0); // the chips are drawn once the active tab is known
  return { context, worker, panel, tides, moon, requests, problems };
}

test("the context menus are built from the library, rebuilt when it changes, and every item is one the browser accepts", async t => {
  const { worker } = await installed(t);
  // the worker's own record of what the browser said to each create call (a duplicate id or a bad pattern would be an error here)
  await worker.evaluate(() => {
    globalThis.menuLog = [];
    const real = chrome.contextMenus.create.bind(chrome.contextMenus);
    chrome.contextMenus.create = (item, callback) => real(item, () => { menuLog.push({ id: item.id, contexts: item.contexts, patterns: item.documentUrlPatterns, error: chrome.runtime.lastError?.message || null }); callback?.(); });
  });
  await worker.evaluate(() => rebuildMenus());
  await worker.evaluate(() => rebuildMenus()); // the second one starts by removing the first one's items
  const first = await worker.evaluate(() => menuLog.splice(0));
  assert.deepEqual(first.filter(m => m.error), [], "no error from the browser, though the same ids were built twice");
  const ids = first.map(m => m.id);
  assert.equal(ids.length, 2 * (ids.length / 2));
  assert.deepEqual(ids.slice(0, ids.length / 2), ids.slice(ids.length / 2), "the same items each time");
  assert.deepEqual(ids.slice(0, 5), ["sum-page", "sum-selection", "add-links", "highlight", "record-tab"], "the fixed items come first, and keep their ids");
  assert.deepEqual(ids.slice(5, ids.length / 2), ["prompt:visual", "prompt:simple", "prompt:takeaways", "prompt:factcheck", "prompt:actions", "prompt:translate", "prompt:rewrite"]);
  // the library changes: a prompt of the user's, tied to sites, on links and images
  await worker.evaluate(() => chrome.storage.local.set({ prompts: [{ id: "p-wiki", name: "Wiki facts", trigger: "wiki", template: "List the facts.", placements: ["link", "image", "selection"], sites: ["*.wikipedia.org", "example.com/docs/*"] }] }));
  await worker.evaluate(() => menuLog.length = 0);
  await worker.evaluate(() => rebuildMenus());
  const after = await worker.evaluate(() => menuLog.splice(0));
  assert.deepEqual(after.filter(m => m.error), []);
  const wiki = after.find(m => m.id === "prompt:p-wiki");
  assert.deepEqual([wiki.contexts, wiki.patterns], [["selection", "link", "image"], ["*://*.wikipedia.org/*", "*://example.com/docs/*"]]);
});

test("a prompt's menu item, clicked in the browser, makes the panel send the prompt about what was clicked", async t => {
  const { worker, panel, tides, requests, problems } = await installed(t);
  await tides.bringToFront();
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
  // what background.js hands the panel after a click on a prompt's item (the click handler itself is covered in tests/unit/menus.test.cjs)
  await worker.evaluate(id => trigger({ id }, "prompt", { id: "translate", selection: "tidal range" }), tabId);
  await panel.waitForFunction(() => document.querySelector(".chat-a")?.textContent.includes("Answer."), null, { timeout: 15000 });
  assert.equal(requests.length, 1);
  const sent = requests[0].messages.map(m => typeof m.content === "string" ? m.content : "").join("\n");
  assert.ok(sent.includes("Translate the text under \"Text\""));
  assert.ok(sent.includes("\n\nLanguage: \nText: the selected text (attached)\n\n--- attached file [S2]: Selected text ---\ntidal range"), "the selection is a source, not part of the question");
  assert.ok(sent.includes("Tides rise and fall twice a day"), "the page that was clicked in is the source");
  assert.deepEqual(problems, []);
});

test("the / and @ lists, chips and Prompts settings work under the extension's content security policy", async t => {
  const { panel, moon, tides, requests, problems } = await installed(t);
  await tides.bringToFront();
  const box = panel.locator("#chatInput");
  assert.deepEqual(await panel.locator("#promptChips button").allTextContents(), ["Explain visually", "Explain simply", "Key takeaways"]);
  await box.click();
  await panel.keyboard.type("/");
  await panel.locator("#commandList [role=option]").first().waitFor();
  assert.equal(await panel.locator("#commandList [role=option]").count(), 23);
  assert.equal(await panel.locator("#chatCombo").getAttribute("aria-expanded"), "true");
  await panel.keyboard.press("Escape");
  await box.fill("");
  await panel.keyboard.type("@Moon");
  await panel.locator("#commandList [role=option]").first().waitFor();
  assert.deepEqual(await panel.locator("#commandList .command-label").allTextContents(), ["Moon phases"]);
  await panel.keyboard.press("Enter");
  await panel.keyboard.type("how does it differ from the tide page?");
  await panel.keyboard.press("Enter");
  await panel.waitForFunction(() => document.querySelector(".chat-a")?.textContent.includes("Answer."), null, { timeout: 15000 });
  const sent = requests[0].messages.at(-1).content;
  assert.ok(sent.startsWith("@Moon phases how does it differ from the tide page?\n\n--- attached file [S1]: Moon phases ---\n"), sent.slice(0, 120));
  await panel.locator("#gear").click();
  assert.equal(await panel.locator("#promptList details.prompt-edit").count(), 23);
  assert.deepEqual(await panel.evaluate(() => window.violations || []), [], "no content security policy violation");
  assert.deepEqual(problems, []);
  await moon.close();
});
