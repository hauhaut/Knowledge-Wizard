// Produces tests/fixtures/config-0.9.3.json with the real 0.9.3 panel, so the migration test upgrades what
// 0.9.3 itself stored instead of a hand-written config.
//   git archive <the 0.9.3 release commit> | tar -x -C <dir>
//   node tests/fixtures/capture-config-093.cjs <dir> > tests/fixtures/config-0.9.3.json
// The fake servers below answer /v1/models only; everything else comes from the 0.9.3 settings UI.
const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const { extname, resolve } = require("node:path");
const { chromium } = require("playwright");

const root = resolve(process.argv[2]);
const TYPES = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const SERVERS = {
  "http://localhost:8000": [{ id: "moa-5.3-flash", owned_by: "vllm", max_model_len: 131072 }, { id: "qwen3-32b", owned_by: "vllm", max_model_len: 40960 }],
  "http://localhost:1234": [{ id: "olwen-4-12b-it", owned_by: "organization_owner", context_length: 262144 }],
};

(async () => {
  const server = createServer(async (req, res) => {
    try { res.setHeader("Content-Type", TYPES[extname(req.url)] || "text/html"); res.end(await readFile(resolve(root, "." + new URL(req.url, "http://x").pathname))); } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || "chrome" });
  const page = await (await browser.newContext({ viewport: { width: 380, height: 780 } })).newPage();
  await page.addInitScript(servers => {
    const tab = { id: 1, windowId: 10, active: true, title: "Document 1", url: "https://example.test/doc-1" };
    window.chrome = {
      storage: { local: { get: async defaults => ({ ...defaults, ...JSON.parse(localStorage.getItem("config") || "{}") }),
        set: async patch => localStorage.setItem("config", JSON.stringify({ ...JSON.parse(localStorage.getItem("config") || "{}"), ...patch })) }, session: { get: async () => ({}), remove: async () => {} } },
      tabs: { query: async () => [tab], get: async () => tab, onActivated: { addListener() {} }, onUpdated: { addListener() {} } },
      scripting: { executeScript: async () => [{ result: { ...tab, kind: "article", text: "text" } }] },
      runtime: { getURL: path => new URL(path, location.href).href, onMessage: { addListener() {} } },
    };
    const realFetch = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      const base = String(url).replace(/\/v1\/models$/, "");
      return String(url).endsWith("/v1/models") ? (servers[base] ? Response.json({ data: servers[base] }) : new Response("", { status: 404 })) : realFetch(url, options);
    };
  }, SERVERS);
  await page.goto(`http://127.0.0.1:${server.address().port}/panel.html`);
  await page.waitForFunction(() => document.getElementById("target").textContent.includes("Document 1"));

  await page.locator("#gear").click();
  await page.locator("#hosts").fill("localhost:8000, localhost:1234");
  await page.locator("#btnScan").click();
  await page.locator(".model").nth(2).waitFor();
  await page.locator("#apiKey").fill("fixture-key-not-a-secret");
  await page.locator("#apiKey").dispatchEvent("change");
  await page.locator("#outLang").fill("German"); await page.locator("#outLang").dispatchEvent("change");
  await page.locator("#custom").fill("Prefer metric units."); await page.locator("#custom").dispatchEvent("change");
  await page.locator("#length").evaluate(el => { el.value = "detailed"; el.dispatchEvent(new Event("change")); });
  await page.locator("#advancedSettings summary").click();
  const edit = (id, value) => page.locator("#" + id).evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event("change")); }, String(value));
  const pick = name => page.locator(".model", { hasText: name }).locator('input[type="radio"]').check();
  await pick("moa-5.3-flash");
  await edit("contextTokens", 131072); await edit("maxChars", 400000); await edit("concurrency", 2); await edit("temp", "0.6");
  await pick("olwen-4-12b-it");
  await edit("contextTokens", 200000); await edit("maxChars", 800000); await edit("pdfMaxPages", 40);
  await pick("moa-5.3-flash");
  process.stdout.write(JSON.stringify(await page.evaluate(() => JSON.parse(localStorage.getItem("config"))), null, 2) + "\n");
  await browser.close(); server.close();
})();
