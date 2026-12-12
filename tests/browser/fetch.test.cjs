const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");

const fixture = file => readFileSync(resolve(__dirname, "../fixtures", file), "utf8");
const ARTICLE = "https://news.example/story";

// A panel whose fetch answers from window.fixtureRoutes (url -> { status, headers, body } or an Error to throw) and whose tabs are stubs
async function openFetchPanel(t, routes) {
  const page = await openPanel(t);
  await page.evaluate(routes => {
    window.fixtureRoutes = routes; window.fixtureAsked = []; window.fixtureTabLog = [];
    const model = window.fetch;
    window.fetch = async (url, init = {}) => {
      if (String(url).includes("model.test")) return model(url, init);
      fixtureAsked.push(String(url));
      init.signal?.throwIfAborted();
      const route = window.fixtureRoutes[String(url)];
      if (route instanceof Error) throw route;
      return route ? new Response(route.body, { status: route.status || 200, headers: route.headers }) : new Response("missing", { status: 404, statusText: "Not Found" });
    };
    // a tab that loads at once and is read by extract(); `window.fixtureTabReads` lists what extract() should throw or return, in order
    window.fixtureTabReads = [];
    chrome.tabs.create = async ({ url, active }) => { fixtureTabLog.push(["create", url, active]); return { id: 99, url, status: "complete" }; };
    chrome.tabs.get = async id => id === 99 ? { id, status: window.fixtureTabStatus || "complete", url: window.fixtureTabUrl } : testTabs.find(tab => tab.id === id);
    chrome.tabs.remove = async id => { fixtureTabLog.push(["remove", id]); };
    chrome.tabs.onUpdated = { addListener: fn => { window.fixtureTabUpdated = fn; }, removeListener: () => { window.fixtureTabUpdated = null; } };
    extract = async (mode, tabId) => {
      fixtureTabLog.push(["extract", mode, tabId]);
      const next = window.fixtureTabReads.shift();
      if (next instanceof Error) throw next;
      return next || { kind: "article", title: "From the tab", url: "https://news.example/story", text: "Text read in the tab. ".repeat(20), totalChars: 440 };
    };
  }, routes);
  return page;
}
const html = (body, type = "text/html; charset=utf-8") => ({ body, headers: { "content-type": type } });
const fetchSource = (page, url) => page.evaluate(url => fetchSource(url, new AbortController().signal).then(s => ({ ...s, pdfBlob: undefined })), url);

test("a page is downloaded and read as Markdown without opening a tab", async t => {
  const page = await openFetchPanel(t, { [ARTICLE]: html(fixture("pages/news.html")) });
  const source = await fetchSource(page, ARTICLE);
  assert.equal(source.fetchedVia, "fetch");
  assert.equal(source.title, "Council approves Riverside tram line, work starts in March");
  assert.ok(source.text.includes("The line will have **fourteen stops** and is expected to carry 38,000 passengers a day by 2031, according to a [feasibility study](https://ledger.example/docs/riverside-feasibility.pdf)"));
  assert.ok(!source.text.includes("Most read") && !source.text.includes("Sign up to our morning newsletter"));
  assert.equal(source.url, ARTICLE);
  assert.deepEqual(await page.evaluate(() => [fixtureAsked, fixtureTabLog]), [[ARTICLE], []]);
});

test("relative links resolve against the downloaded page and its base", async t => {
  const page = await openFetchPanel(t, { "https://docs.example/guide/retries": html("<!doctype html><title>Retries</title><base href='/v2/'><article><p>" + "Words about retries and their limits. ".repeat(10) + "See <a href='timeouts'>the timeouts page</a> and <a href='#top'>top</a>.</p></article>") });
  const { text } = await fetchSource(page, "https://docs.example/guide/retries");
  assert.ok(text.includes("[the timeouts page](https://docs.example/v2/timeouts)"), text);
  assert.ok(!text.includes("](#") && text.includes("and top."));
});

test("pages in other character sets are decoded by the header or the meta tag", async t => {
  const story = "<article><p>" + "Le café du coin sert un déjeuner complet à midi. ".repeat(8) + "</p></article>";
  const latin1 = page => ({ body: Uint8Array.from(Buffer.from(page, "latin1")), headers: { "content-type": "text/html" } });
  const page = await openFetchPanel(t, {
    "https://a.example/": { ...latin1("<!doctype html><title>t</title>" + story), headers: { "content-type": "text/html; charset=iso-8859-1" } },
    "https://b.example/": latin1("<!doctype html><meta charset=\"windows-1252\"><title>t</title>" + story),
    "https://c.example/": { body: Uint8Array.from(Buffer.from("<!doctype html><meta charset=\"no-such-charset\"><title>t</title>" + story, "utf8")), headers: { "content-type": "text/html" } },
  });
  for (const url of ["https://a.example/", "https://b.example/", "https://c.example/"]) assert.ok((await fetchSource(page, url)).text.startsWith("Le café du coin sert un déjeuner complet à midi. Le café"), url);
});

// A feed as a site that never moved to UTF-8 serves it, written out byte by byte in windows-1252 (the WHATWG index): é E9, ü FC, ñ F1, and
// the curly quotes 93 and 94. A "\xNN" in the string is the byte NN.
const feedBytes = (declaration, title = "Caf\xe9 \x93Ni\xf1o\x94") => Uint8Array.from(Buffer.from(`${declaration}<rss version="2.0"><channel><title>${title}</title><item><title>M\xfcller</title><guid>a</guid></item></channel></rss>`, "latin1"));
const declared = (encoding, quote = '"') => `<?xml version=${quote}1.0${quote} encoding=${quote}${encoding}${quote}?>\n`;

test("feeds in other character sets are decoded by the header or the XML declaration, the header first", async t => {
  const utf8 = Uint8Array.from(Buffer.from(declared("ISO-8859-1") + "<rss><channel><title>Café “Niño”</title></channel></rss>", "utf8")); // its declaration is wrong, and its header right
  const page = await openFetchPanel(t, {
    "https://a.example/feed": { body: feedBytes(declared("ISO-8859-1")), headers: { "content-type": "application/rss+xml; charset=ISO-8859-1" } },
    "https://b.example/feed": { body: feedBytes(declared("windows-1252")), headers: { "content-type": "application/rss+xml" } },
    "https://c.example/feed": { body: feedBytes(declared("iso-8859-1", "'").replace("?>", " standalone='yes'?>")), headers: { "content-type": "text/xml" } },
    "https://d.example/feed": { body: utf8, headers: { "content-type": "application/atom+xml; charset=\"utf-8\"" } },
    "https://e.example/feed": { body: Uint8Array.from(Buffer.from("<rss><channel><title>Café “Niño”</title></channel></rss>", "utf8")), headers: { "content-type": "application/rss+xml" } },
    "https://f.example/feed": { body: feedBytes(declared("no-such-charset"), "Cafe"), headers: { "content-type": "application/rss+xml" } },
  });
  for (const host of "abcde") {
    const { text } = await fetchSource(page, `https://${host}.example/feed`);
    assert.ok(text.includes("<title>Café “Niño”</title>"), host + ": " + text.slice(0, 160));
  }
  assert.ok((await fetchSource(page, "https://a.example/feed")).text.includes("<title>Müller</title>"));
  assert.ok((await fetchSource(page, "https://f.example/feed")).text.includes("<title>Cafe</title>"), "a character set the browser does not know reads as UTF-8");
});

// A feed is a feed whatever type its server gives it: a digest reads a downloaded file's text with its feed parser (digest-run.js),
// and a feed read as a web page is one item. An XHTML page that opens with an XML declaration is still a page.
test("a feed served as a web page or with no type is read as the feed it is, and an XHTML page stays a page", async t => {
  const bytes = text => Uint8Array.from(Buffer.from(text, "utf8"));
  const rss = '<?xml version="1.0" encoding="utf-8"?>\n<rss version="2.0"><channel><title>Tides</title><item><title>Spring tide</title><link>https://tides.example/1</link><guid>1</guid></item></channel></rss>';
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Tides</title><entry><id>t1</id><title>Neap tide</title></entry></feed>';
  const rdf = '<?xml version="1.0"?>\n<!-- generated -->\n<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel><title>Tides</title></channel><item><title>Ebb</title><link>https://tides.example/2</link></item></rdf:RDF>';
  const xhtml = '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Tide tables</title></head><body><article><p>' + "High water comes twice a day at the harbour. ".repeat(8) + "</p></article></body></html>";
  const page = await openFetchPanel(t, {
    "https://a.example/feed": html(rss), "https://b.example/feed": { body: bytes(atom), headers: {} }, "https://c.example/feed": html(rdf, "text/html"), "https://d.example/tides": html(xhtml),
  });
  for (const [url, body] of [["https://a.example/feed", rss], ["https://b.example/feed", atom], ["https://c.example/feed", rdf]]) {
    const source = await fetchSource(page, url);
    assert.deepEqual([source.kind, source.text], ["file", body], url);
  }
  const tides = await fetchSource(page, "https://d.example/tides");
  assert.equal(tides.kind, "article");
  assert.ok(tides.text.startsWith("High water comes twice a day at the harbour."), tides.text.slice(0, 80));
});

// The character set a body names for itself counts whatever the server calls it: a feed's XML declaration under text/html or no type,
// and a meta tag written with spaces around its = (HTML: attribute values may have spaces around the equals sign)
test("an XML declaration under a web page's type or none, and a meta charset with spaces, set the character set", async t => {
  const story = "<article><p>" + "Le café du coin sert un déjeuner complet à midi. ".repeat(8) + "</p></article>";
  const latin1 = (text, headers = { "content-type": "text/html" }) => ({ body: Uint8Array.from(Buffer.from(text, "latin1")), headers });
  const page = await openFetchPanel(t, {
    "https://a.example/": latin1('<!doctype html><meta charset = "windows-1252"><title>t</title>' + story),
    "https://b.example/": latin1("<!doctype html><meta http-equiv=\"Content-Type\" content=\"text/html; charset = windows-1252\"><title>t</title>" + story),
    "https://c.example/feed": { body: feedBytes(declared("ISO-8859-1")), headers: { "content-type": "text/html" } },
    "https://d.example/feed": { body: feedBytes(declared("windows-1252")), headers: {} },
  });
  for (const url of ["https://a.example/", "https://b.example/"]) assert.ok((await fetchSource(page, url)).text.startsWith("Le café du coin sert un déjeuner complet à midi. Le café"), url);
  for (const url of ["https://c.example/feed", "https://d.example/feed"]) assert.ok((await fetchSource(page, url)).text.includes("<title>Café “Niño”</title>"), url);
});

test("text, Markdown and JSON addresses are sources of their own text, and a CSV address is read as a table", async t => {
  const page = await openFetchPanel(t, {
    "https://x.example/notes/today.md": html("# Notes\n\nplain words ".repeat(5), "text/markdown; charset=utf-8"),
    "https://x.example/data.json": html('{"orders": 42}', "application/json"),
    "https://x.example/table.csv": html("a,b\n1,2\n", "text/csv"),
  });
  const note = await fetchSource(page, "https://x.example/notes/today.md");
  assert.deepEqual([note.kind, note.title, note.fetchedVia, note.text.startsWith("# Notes")], ["file", "today.md", "fetch", true]);
  assert.equal((await fetchSource(page, "https://x.example/data.json")).text, '{"orders": 42}');
  // the spreadsheet digest of a CSV: row 1 is the header, both of its cells text
  assert.equal((await fetchSource(page, "https://x.example/table.csv")).text, "CSV table.csv · separated by ,\n\n## Sheet “table” · A1:B2 · 1 row · sent in full\n| Row | A: a | B: b |\n|---|---|---|\n| 2 | 1 | 2 |");
});

test("PDF addresses go through the PDF reader and images become image sources", async t => {
  const page = await openFetchPanel(t, { "https://x.example/paper": html("%PDF-1.4", "application/pdf"), "https://x.example/pack.zip": html("PK", "application/zip") });
  await page.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = 4; canvas.height = 3;
    fixtureRoutes["https://x.example/chart.png"] = { body: Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), c => c.charCodeAt(0)), headers: { "content-type": "image/png" } };
    window.fixturePdfs = [];
    pdfExtract = async (url, title) => { fixturePdfs.push(url); return { kind: "pdf", url, title: title || "paper", text: "pdf text", totalChars: 8 }; };
  });
  assert.deepEqual(await page.evaluate(async () => { const s = await fetchSource("https://x.example/paper", new AbortController().signal); return [s.kind, s.fetchedVia, fixturePdfs]; }), ["pdf", "fetch", ["https://x.example/paper"]]);
  assert.deepEqual(await page.evaluate(async () => { const s = await fetchSource("https://x.example/doc.pdf", new AbortController().signal); return [s.kind, fixturePdfs.at(-1), fixtureAsked.includes("https://x.example/doc.pdf")]; }), ["pdf", "https://x.example/doc.pdf", false]);
  const image = await page.evaluate(async () => { const s = await fetchSource("https://x.example/chart.png", new AbortController().signal); return { kind: s.kind, text: s.text, width: s.image.width, height: s.image.height, title: s.title }; });
  assert.deepEqual(image, { kind: "image", text: "", width: 4, height: 3, title: "chart.png" });
  await assert.rejects(fetchSource(page, "https://x.example/pack.zip"), /Cannot read application\/zip/);
});

test("pages the server refuses, or that have no readable text, are read in a background tab that is closed afterwards", async t => {
  const page = await openFetchPanel(t, {
    "https://x.example/blocked": { status: 403, body: "denied" }, "https://x.example/limited": { status: 429, body: "slow down" }, "https://x.example/down": { status: 503, body: "busy" },
    "https://x.example/shell": html("<!doctype html><title>App</title><div id=root></div><script>render()</script>"),
  });
  for (const path of ["blocked", "limited", "down", "shell"]) {
    await page.evaluate(() => { fixtureTabLog.length = 0; });
    const source = await fetchSource(page, "https://x.example/" + path);
    assert.equal(source.fetchedVia, "background-tab", path);
    assert.equal(source.title, "From the tab");
    assert.deepEqual(await page.evaluate(() => fixtureTabLog), [["create", "https://x.example/" + path, false], ["extract", "auto", 99], ["remove", 99]], path);
  }
});

test("a background tab is waited for until it has loaded and retried while the page renders", async t => {
  const page = await openFetchPanel(t, { "https://x.example/slow": { status: 403, body: "denied" } });
  const result = await page.evaluate(async () => {
    window.fixtureTabStatus = "loading";
    window.fixtureTabReads = [new Error("could not find readable text on this page"), new Error("could not find readable text on this page")];
    const started = fetchSource("https://x.example/slow", new AbortController().signal);
    await new Promise(resolve => setTimeout(resolve, 100));
    const before = fixtureTabLog.map(entry => entry[0]);
    window.fixtureTabStatus = "complete"; fixtureTabUpdated(99, { status: "complete" }, { id: 99, status: "complete" });
    const source = await started;
    return { before, after: fixtureTabLog.map(entry => entry[0]), via: source.fetchedVia, listenerRemoved: window.fixtureTabUpdated === null };
  });
  assert.deepEqual(result.before, ["create"], "nothing is read before the tab has loaded");
  assert.deepEqual(result.after, ["create", "extract", "extract", "extract", "remove"]);
  assert.deepEqual([result.via, result.listenerRemoved], ["background-tab", true]);
});

test("the empty first page that Firefox calls complete is not the loaded page", async t => {
  const page = await openFetchPanel(t, { "https://x.example/slow": { status: 403, body: "denied" } });
  const result = await page.evaluate(async () => {
    window.fixtureTabUrl = "about:blank";
    const started = fetchSource("https://x.example/slow", new AbortController().signal);
    await new Promise(resolve => setTimeout(resolve, 100));
    const blank = fixtureTabLog.map(entry => entry[0]);
    window.fixtureTabUrl = "https://x.example/slow";
    fixtureTabUpdated(99, { status: "complete" }, { id: 99, status: "complete", url: "https://x.example/slow" });
    await started;
    return { blank, loaded: fixtureTabLog.map(entry => entry[0]) };
  });
  assert.deepEqual(result, { blank: ["create"], loaded: ["create", "extract", "remove"] });
});

test("a tab that shows the browser's error page is reported as a page that could not be loaded, and closed", async t => {
  const page = await openFetchPanel(t, { "https://x.example/down": { status: 503, body: "busy" } });
  for (const shown of ["cannot run in this tab: Frame with ID 0 is showing error page", "this page type cannot be read (browser-internal page)"]) {
    await page.evaluate(shown => { fixtureTabLog.length = 0; window.fixtureTabReads = [new Error(shown)]; }, shown);
    await assert.rejects(fetchSource(page, "https://x.example/down"), /The page could not be loaded\./, shown);
    assert.deepEqual(await page.evaluate(() => fixtureTabLog.map(entry => entry[0])), ["create", "extract", "remove"], shown);
  }
});

test("stopping while a background tab loads closes it", async t => {
  const page = await openFetchPanel(t, { "https://x.example/slow": { status: 403, body: "denied" } });
  const outcome = await page.evaluate(async () => {
    window.fixtureTabStatus = "loading";
    const controller = new AbortController(), started = fetchSource("https://x.example/slow", controller.signal).catch(e => e.name);
    await new Promise(resolve => setTimeout(resolve, 100));
    controller.abort();
    return { result: await started, log: fixtureTabLog.map(entry => entry[0]) };
  });
  assert.deepEqual(outcome, { result: "AbortError", log: ["create", "remove"] });
});

test("errors that a tab cannot fix are reported without opening one", async t => {
  const page = await openFetchPanel(t, { "https://x.example/gone": { status: 404, body: "no such page" }, "https://x.example/offline": new TypeError("Failed to fetch") });
  await assert.rejects(fetchSource(page, "https://x.example/gone"), /x\.example answered 404/);
  await assert.rejects(fetchSource(page, "https://x.example/offline"), /Could not reach x\.example: Failed to fetch/);
  await assert.rejects(fetchSource(page, "file:///etc/passwd"), /Only http and https addresses/);
  await assert.rejects(fetchSource(page, "javascript:alert(1)"), /Only http and https addresses/);
  await assert.rejects(fetchSource(page, "not a url"), /Only http and https addresses/);
  assert.deepEqual(await page.evaluate(() => fixtureTabLog), []);
});

test("a YouTube address goes straight to a tab, where the player lives", async t => {
  const page = await openFetchPanel(t, {});
  const source = await fetchSource(page, "https://www.youtube.com/watch?v=abc123");
  assert.equal(source.fetchedVia, "background-tab");
  assert.deepEqual(await page.evaluate(() => [fixtureAsked, fixtureTabLog.map(entry => entry[0])]), [[], ["create", "extract", "remove"]]);
});

test("a source that was added by address is fetched when the workspace reads it", async t => {
  const page = await openFetchPanel(t, { [ARTICLE]: html(fixture("pages/news.html")) });
  const state = await page.evaluate(async url => {
    workspace.sources = [{ id: "s", ref: "S1", url, title: url, kind: "article", text: "", status: "queued" }];
    await prepareSource(workspace.sources[0], new AbortController().signal);
    const [source] = workspace.sources;
    return { title: source.title, via: source.fetchedVia, prepared: source.prepared, read: source.text.includes("Councillors voted 11 to 4 on Monday night"), id: source.id, ref: source.ref };
  }, ARTICLE);
  assert.deepEqual(state, { title: "Council approves Riverside tram line, work starts in March", via: "fetch", prepared: true, read: true, id: "s", ref: "S1" });
});

// A source is cut at the character limit like a tab read (injPage), and totalChars keeps its full length
test("downloaded and tab-read sources are cut at the character limit and report their full length", async t => {
  const page = await openFetchPanel(t, {
    "https://files.example/notes.txt": html("abcdefghij".repeat(500), "text/plain"),
    [ARTICLE]: html(fixture("pages/news.html")),
    "https://x.example/blocked": { status: 403, body: "denied" },
  });
  const plainText = await fetchSource(page, "https://files.example/notes.txt");
  const whole = await fetchSource(page, ARTICLE);
  await page.evaluate(() => { cfg.maxChars = 2000; });
  const cut = await fetchSource(page, "https://files.example/notes.txt");
  assert.deepEqual([plainText.text.length, plainText.totalChars], [5000, 5000]);
  assert.deepEqual([cut.kind, cut.text, cut.totalChars], ["file", "abcdefghij".repeat(200), 5000]);
  await page.evaluate(() => { cfg.maxChars = 500; });
  const article = await fetchSource(page, ARTICLE);
  assert.ok(whole.text.length > 500, "the article is longer than the limit");
  assert.deepEqual([article.text, article.totalChars, whole.totalChars], [whole.text.slice(0, 500), whole.text.length, whole.text.length]);
  await page.evaluate(() => { cfg.maxChars = 200; });
  const tab = await fetchSource(page, "https://x.example/blocked"); // the stub tab read below returns 440 characters
  assert.deepEqual([tab.fetchedVia, tab.text, tab.totalChars], ["background-tab", "Text read in the tab. ".repeat(20).slice(0, 200), 440]);
});
