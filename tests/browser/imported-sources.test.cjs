// The sources a workspace file brings (portable.js importWorkspace). A file comes from anyone: README "a file cannot make your browser visit
// pages unasked: a PDF in the file is read from the file's own copy, and a capture that came without its picture waits unticked".
const { test } = require("node:test");
const assert = require("node:assert/strict");
const harness = require("./harness.cjs");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const img = { url: PNG, width: 1, height: 1 };
const PDF = { blob: "data:application/pdf;base64," + Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"), type: "application/pdf" };
// every field that could lead the panel to an address or a tab: addresses on the internet, on the network and on this machine, tab ids,
// captures and regions without their picture, PDFs with and without their own copy, text or none, ticked or not
const sources = [
  { ref: "S1", kind: "capture", title: "capture no picture, tab 1", url: "https://example.test/doc-1", text: "", tabId: 1, included: true, status: "queued" },
  { ref: "S2", kind: "capture", title: "capture with text, no picture", url: "https://example.test/doc-1", text: "Captured text. ".repeat(20), tabId: 1, status: "loaded" },
  { ref: "S3", kind: "region", title: "region no picture", url: "https://example.test/doc-1", text: "", tabId: 1, region: { x: 0, y: 0, width: 10, height: 10, captureWidth: 100, captureHeight: 100 }, layout: {}, status: "queued" },
  { ref: "S4", kind: "pdf", title: "pdf with text, no file", url: "https://bank.example/statement.pdf", text: "Report text. ".repeat(20), totalPages: 2, status: "loaded" },
  { ref: "S5", kind: "pdf", title: "pdf no text, no file", url: "https://intranet.example/q3.pdf", text: "", status: "queued", included: true },
  { ref: "S6", kind: "article", title: "page no text, prepared", url: "http://10.0.0.7/admin/status", text: "", prepared: true, status: "queued" },
  { ref: "S7", kind: "article", title: "page with text", url: "https://example.test/doc-2", text: "Page text. ".repeat(30), status: "queued", tabId: 2 },
  { ref: "S8", kind: "pdf", title: "pdf with its own file", url: "https://bank.example/other.pdf", text: "", pdfBlob: PDF, status: "queued" },
  { ref: "S9", kind: "video", title: "video", url: "https://www.youtube.com/watch?v=abcdefghijk", text: "[0:01] words ".repeat(20), status: "loaded",
    media: { site: "youtube", videoId: "abcdefghijk", duration: 100, storyboard: "https://i.ytimg.com/sb/abcdefghijk/storyboard3_L$L/$N.jpg|48#27#100#10#10#0#M$M#s" } },
  { ref: "S10", kind: "capture", title: "capture with picture and previous", url: "https://example.test/doc-3", text: "Shot text. ".repeat(20), image: img, previous: { image: img, text: "old" }, compare: true, tabId: 3, status: "loaded" },
  { ref: "S11", kind: "article", title: "page error status", url: "https://mail.example/inbox", text: "", status: "error", doc: "doc-1" },
  { ref: "S12", kind: "pdf", title: "local pdf with text", url: "file:///C:/Reports/q3.pdf", text: "Local report text. ".repeat(20), status: "loaded" },
];
const attachments = [{ name: "attached capture", kind: "capture", url: "https://example.test/doc-1", text: "", tabId: 1, region: { x: 0, y: 0, width: 1, height: 1, captureWidth: 1, captureHeight: 1 } }];

// What the panel asks for outside the test server and the model, every screenshot, every script run in a tab and every tab opened
const watch = page => page.evaluate(origin => {
  window.probe = { fetched: [], shots: 0, scripted: [] };
  const realFetch = window.fetch, shot = chrome.tabs.captureVisibleTab, exec = chrome.scripting.executeScript;
  window.fetch = (url, options) => { const u = String(url instanceof Request ? url.url : url); if (!u.startsWith(origin) && !/^(data|blob):/.test(u) && !u.startsWith("http://model.test")) probe.fetched.push(u); return realFetch(url, options); };
  chrome.tabs.captureVisibleTab = (...a) => { probe.shots++; return shot(...a); };
  chrome.scripting.executeScript = o => { probe.scripted.push(o.target.tabId + ":" + (o.func?.name || o.files)); return exec(o); };
}, harness.origin);
const seen = page => page.evaluate(() => ({ fetched: probe.fetched, shots: probe.shots, scripted: probe.scripted, opened: testCreatedTabs }));
const nothing = { fetched: [], shots: 0, scripted: [], opened: [] };

test("an imported file makes the panel visit, photograph, script or open nothing until an address is ticked, PDF pages included", async t => {
  const page = await harness.openPanel(t);
  await watch(page);
  await page.evaluate(file => importWorkspace(file), JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { multi: true, sources, attachments, turns: [], copyLog: [] } }));
  assert.deepEqual(await seen(page), nothing, "import");
  await page.locator("#tabSources").click();
  // PDF pages is offered where it reads the file's own copy, never where it would download the address
  assert.deepEqual(await page.locator(".source-card:has(.pdf-pages) strong").allTextContents(), ["[S8] pdf with its own file"]);
  await page.evaluate(async () => { $("chatInput").value = "What do these say?"; await sendFollowUp(); await runWorkspace(); });
  assert.deepEqual(await seen(page), nothing, "a question and Summarize");
  const refused = {};
  for (const ref of ["S4", "S5", "S8", "S12"]) refused[ref] = await page.evaluate(async ref => {
    hideError(); openPdfPages(workspace.sources.find(s => s.ref === ref));
    for (let i = 0; i < 100 && !document.getElementById("pdfDialog").open && document.getElementById("err").hidden; i++) await new Promise(r => setTimeout(r, 50));
    document.getElementById("pdfDialog").close();
    for (let i = 0; i < 100 && aborter; i++) await new Promise(r => setTimeout(r, 50));
    return document.getElementById("err").textContent;
  }, ref);
  assert.deepEqual(await seen(page), nothing, "PDF pages on every source with a PDF");
  assert.deepEqual(refused, {
    S4: "Could not read PDF pages: This source came from a workspace file without its PDF.",
    S5: "Could not read PDF pages: Tick this source first.",
    S8: "Could not read PDF pages: Invalid PDF structure.", // the file's own copy, read: this one is no real PDF
    S12: "Could not read PDF pages: This source came from a workspace file without its PDF.",
  });
  await page.reload();
  await watch(page);
  await page.locator("#tabSources").click();
  assert.deepEqual(await seen(page), nothing, "a restart");
  // the control: ticked, an address is downloaded when the sources are read
  await page.evaluate(async () => { workspace.sources.find(s => s.ref === "S5").included = true; await runWorkspace(); });
  assert.deepEqual((await seen(page)).fetched, ["https://intranet.example/q3.pdf"]);
});

// A local file's address in a workspace file is the sender's: an export carries a file's bytes, so an honest file loses nothing, and the
// built-in reader would read whatever file the address names on this machine. Open on page and Open PDF page do not open it; they open a
// web address from a file, and a local file of the user's own.
test("Open on page and Open PDF page never open the local-file address of a source from a workspace file", async t => {
  const page = await harness.openPanel(t);
  const pdf = (ref, url) => ({ ref, kind: "pdf", title: "Report " + ref, url, text: "Revenue rose by four percent. ".repeat(10), totalPages: 1, pages: [{ number: 1, start: 0, text: "Revenue rose by four percent." }], status: "loaded" });
  await page.evaluate(file => importWorkspace(file), JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { multi: true, turns: [], copyLog: [],
    sources: [pdf("S1", "file:///C:/Users/me/Documents/payroll.pdf"), pdf("S2", "https://reports.example/q3.pdf")] } }));
  const open = (ref, pageView, imported = true) => page.evaluate(async ([ref, pageView, imported]) => {
    const source = workspace.sources.find(s => s.ref === ref);
    source.pageView = pageView; if (!imported) delete source.imported;
    testCreatedTabs.length = 0; $("sourceSelect").value = source.id; renderSources();
    const shown = !$("btnOpenEvidence").hidden;
    await openEvidencePage();
    return { shown, opened: testCreatedTabs.map(url => decodeURIComponent(url).replace(/^.*pdf-reader\.html\?url=/, "reader: ")) };
  }, [ref, pageView, imported]);
  await page.locator("#tabSources").click();
  for (const pageView of [0, 1]) assert.deepEqual(await open("S1", pageView), { shown: false, opened: [] }, "a local file named by the workspace file");
  assert.deepEqual((await open("S2", 1)).opened.map(url => url.split("&")[0]), ["reader: https://reports.example/q3.pdf"], "a web address");
  assert.deepEqual((await open("S1", 1, false)).opened.map(url => url.split("&")[0]), ["reader: file:///C:/Users/me/Documents/payroll.pdf"], "a local file of the user's own");
});
