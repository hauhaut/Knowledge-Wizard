const { test } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");

test("a tab without the extractor scripts gets them once, then is read again", async t => {
  const page = await openPanel(t);
  const { calls, result, files } = await page.evaluate(async () => {
    const calls = [];
    chrome.scripting.executeScript = async args => {
      calls.push(args.files ? "files" : args.func.name);
      if (args.files) return [{}];
      return [{ result: calls.length === 1 ? { needsScripts: true } : { kind: "article", text: "Markdown body" } }];
    };
    return { result: await readPage(7, false), calls, files: PAGE_SCRIPTS };
  });
  assert.deepEqual(calls, ["injPage", "files", "injPage"]);
  assert.equal(result.text, "Markdown body");
  assert.deepEqual(files, ["/vendor/Readability.js", "/vendor/turndown.js", "/vendor/turndown-plugin-gfm.js", "/src/sources/sites.js", "/src/sources/sites-google.js"]);
  for (const file of files) assert.ok(existsSync(resolve(__dirname, "../..", "." + file)), file + " ships with the extension");
});

test("a tab that already has them is read with one call", async t => {
  const page = await openPanel(t);
  const calls = await page.evaluate(async () => {
    const calls = [];
    chrome.scripting.executeScript = async args => { calls.push(Object.keys(args).sort().join()); return [{ result: { kind: "article", text: "Markdown body" } }]; };
    await readPage(7, true);
    return calls;
  });
  assert.deepEqual(calls, ["args,func,target"]);
});

test("a tab on a supported site is read through the site's interface and falls back to its page", async t => {
  const page = await openPanel(t);
  const runs = await page.evaluate(async () => {
    const calls = [], runs = [];
    let answer;
    pdfExtract = async (url, title) => ({ kind: "pdf", url, title, text: "pdf text" });
    chrome.scripting.executeScript = async ({ func }) => { calls.push(func.name); return [{ result: answer(func.name) }]; };
    const fromPage = { kind: "article", text: "Text of the page itself. ".repeat(20), totalChars: 500 };
    const answers = [
      ["https://news.ycombinator.com/item?id=1", "auto", name => name === "injSite" ? { kind: "article", text: "From the site", totalChars: 13 } : fromPage],
      ["https://arxiv.org/abs/2401.04088", "auto", name => name === "injSite" ? { pdfUrl: "https://arxiv.org/pdf/2401.04088" } : fromPage],
      ["https://news.ycombinator.com/item?id=1", "auto", name => name === "injSite" ? {} : fromPage],
      ["https://news.ycombinator.com/item?id=1", "selection", () => fromPage],
      ["https://example.test/article", "auto", () => fromPage],
    ];
    for (const [url, mode, reply] of answers) {
      testTabs[0].url = url; answer = reply; calls.length = 0;
      const result = await extract(mode, 1);
      runs.push({ calls: [...calls], text: result.text.slice(0, 13), via: result.fetchedVia });
    }
    return runs;
  });
  assert.deepEqual(runs, [
    { calls: ["injSite"], text: "From the site", via: "tab" },
    { calls: ["injSite"], text: "pdf text", via: "tab" },
    { calls: ["injSite", "injPage"], text: "Text of the p", via: "tab" },
    { calls: ["injPage"], text: "Text of the p", via: "tab" },
    { calls: ["injPage"], text: "Text of the p", via: "tab" },
  ]);
});
