const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const vm = require("node:vm");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");

// offscreen.html's scripts (digest-run.js and what it loads, without the vendored ones) in a node vm. The digests here read searches only:
// SearXNG answers JSON, so no DOMParser is needed (tests/browser/digest-run.test.cjs reads feeds). results(query) is what the search lists
// now; the model is a stand-in that records which items each digest was given.
const page = require("../src.cjs")("offscreen.html");
const scripts = [...readFileSync(page, "utf8").matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !src.includes("vendor/"));
function runner(results) {
  const element = () => ({ style: {}, setAttribute() {}, append() {}, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null });
  const ctx = vm.createContext({
    console, URL, URLSearchParams, AbortController, AbortSignal, TextDecoder, TextEncoder, setTimeout, clearTimeout, setInterval, clearInterval, structuredClone, Blob, Response, Headers,
    crypto: require("node:crypto").webcrypto, atob, btoa, indexedDB: new IDBFactory(), IDBKeyRange, navigator: { locks: navigator.locks },
    location: { protocol: "chrome-extension:", href: "chrome-extension://kw/src/background/offscreen.html" }, document: { createElement: element, getElementById: () => null, body: element(), head: element() },
    chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} }, sendMessage: async () => ({ ok: true }), getURL: path => "chrome-extension://kw/" + path } },
    asked: [], notes: [],
    fetch: async (url, init = {}) => {
      url = String(url);
      if (url.startsWith("https://searx.test/search")) return Response.json({ results: results(new URL(url).searchParams.get("q")) });
      if (url.startsWith("http://localhost:8000/v1/chat/completions")) {
        const content = JSON.parse(init.body).messages[1].content;
        ctx.asked.push([...content.matchAll(/^\[S\d+\] (.*)$/gm)].map(m => m[1]));
        ctx.notes.push(content.split("\n\n").at(-2));
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Digest [S1]." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
      }
      return new Response("missing", { status: 404 });
    },
  });
  ctx.globalThis = ctx; ctx.self = ctx; ctx.window = ctx;
  vm.runInContext(scripts.map(src => readFileSync(resolve(dirname(page), src), "utf8")).join("\n"), ctx, { filename: "offscreen-scripts.js" });
  return ctx;
}

const MODEL = { id: "local-1", kind: "local", name: "Local", base: "http://localhost:8000" };
const env = { connections: [MODEL], catalogs: {}, profiles: {}, search: { backend: "searxng", searxng: "https://searx.test" }, secrets: {} };
const digest = searches => ({ id: "d1", name: "News", urls: [], searches, every: 1440, at: "07:00", prompt: "Summarize.", target: { connectionId: MODEL.id, model: "m" }, localOnly: false, keep: 10, language: "English" });
// a search that has found `newest` results so far, listing its newest `listed`, newest first
const listing = (newest, listed) => q => Array.from({ length: Math.min(listed, newest()) }, (_, i) => ({ title: `${q} result ${newest() - i}`, url: `https://news.test/${q}/${newest() - i}`, content: `Result ${newest() - i}.` }));
// one run a day for `days` days: the titles the digests were given, and how many new items each run said did not fit
async function daily(ctx, d, days, setDay, state = {}) {
  const left = [];
  for (let day = 1; day <= days; day++) {
    setDay(day);
    ctx.args = [d, state, env];
    const result = await vm.runInContext("runDigest(...args)", ctx);
    assert.notEqual(result.last.ok, false, result.last.error);
    state = { seen: result.seen };
    left.push(result.last.left || 0);
  }
  return { asked: ctx.asked.flat(), left };
}
const range = (q, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${q} result ${from + i}`);

// Four searches that list their newest ten. Day 1 is quiet: each has found 2 results, read for the first time, and both fit (8 of 20).
// Then a burst: on day 2 each has found 12, so 3 to 12 are new, forty in all, twice what a digest reports; after that five new a day
// each (17, 22, 27 found), twenty a day, what one digest reports. Each search gets 5 of the 20 places, and a later read takes the oldest
// new results first: day 2 reports 3-7 and leaves 8-12, day 3 reports 8-12 (13-17 left), day 4 13-17, day 5 18-22. By day 5 each lists
// 18 to 27, so 1 to 17 have dropped out, and every one of them was in a digest: 8 + 4 × 20 = 88 reported, none twice.
test("after a burst, results that did not fit are reported by the next runs before they drop out of their searches", async () => {
  let day = 1;
  const ctx = runner(listing(() => day === 1 ? 2 : 5 * day + 2, 10)), searches = ["a", "b", "c", "d"];
  const { asked, left } = await daily(ctx, digest(searches), 5, d => { day = d; });
  const reported = new Set(asked);
  assert.deepEqual(searches.flatMap(q => range(q, 1, 17)).filter(title => !reported.has(title)), []);
  assert.deepEqual([reported.size, asked.length], [88, 88], "none twice");
  assert.deepEqual(left, [0, 20, 20, 20, 20]);
});

// The same searches with the burst on the first day they are read: each lists results 10 down to 1, all there before the digest's first
// run. A search read for the first time gives its top results, in the order listed, as many as its share: 5 places each, results 10 to
// 6; 1 to 5 are known from then on and not reported, and none is counted as left. Days 2 to 4 (15, 20, 25 found) each bring the five
// new results 11-15, 16-20, 21-25 of each search: twenty a day, all reported. In all 6 to 25 of each, 80, none twice; 1 to 5 never.
test("a search read for the first time starts from its top results; what it listed before is not reported or counted as left", async () => {
  let day = 1;
  const ctx = runner(listing(() => 10 + 5 * (day - 1), 10)), searches = ["a", "b", "c", "d"];
  const { asked, left } = await daily(ctx, digest(searches), 4, d => { day = d; });
  assert.deepEqual(ctx.asked[0], searches.flatMap(q => range(q, 6, 10).reverse()), "day 1: the top five of each, in the order listed");
  assert.deepEqual([...asked].sort(), searches.flatMap(q => range(q, 6, 25)).sort(), "6 to 25 of each, none twice, 1 to 5 never");
  assert.deepEqual(left, [0, 0, 0, 0]);
});

// Ten searches with five new results a day each and their newest eight listed: fifty a day for a digest of twenty, so some drop out of
// their lists before any digest can take them. Day 1 is quiet: each has found one result, read for the first time, and all ten fit. Day 2
// has fifty new results (2 to 6 of each): twenty are reported, and thirty did not fit.
test("when more is new than a digest reports, its line says how many did not fit and does not promise them to the next run", async () => {
  let day = 1;
  const ctx = runner(listing(() => 5 * (day - 1) + 1, 8));
  const { left } = await daily(ctx, digest(Array.from({ length: 10 }, (_, i) => "topic" + i)), 2, d => { day = d; });
  assert.deepEqual(left, [0, 30]);
  assert.equal(ctx.notes[1], "Not in this digest: 30 more new items. The next run includes the ones still listed then.");
});

// Four searches that find nothing on day 1. A search that lists nothing has not been read: the first time it lists results is its first
// read. Day 2 each has found 10 and lists 10 to 1: its top 5 (10 to 6) take its 5 places, 1 to 5 are known from then on and not left, and
// the digest says why it starts there. Day 3 each has found 15 and lists 15 to 6: 11 to 15 are new, twenty in all, none left.
test("a search that lists nothing at first is read for the first time when it lists results", async () => {
  let day = 1;
  const ctx = runner(listing(() => day === 1 ? 0 : 5 * day, 10)), searches = ["a", "b", "c", "d"];
  const { left } = await daily(ctx, digest(searches), 3, d => { day = d; });
  assert.deepEqual(ctx.asked, [searches.flatMap(q => range(q, 6, 10).reverse()), searches.flatMap(q => range(q, 11, 15).reverse())]);
  assert.deepEqual(left, [0, 0, 0]);
  assert.equal(ctx.notes[0], "A feed or search read for the first time starts from its newest items.");
});

// The same ten searches read for the first time with five results each: two places each, so twenty are reported and thirty older ones
// are not. Those were there before the digest's first run, so none of them is counted as left; the digest says why it starts where it does.
test("a digest whose inputs are read for the first time says that they start from their newest items, and counts nothing as left", async () => {
  const ctx = runner(listing(() => 5, 8));
  const { left } = await daily(ctx, digest(Array.from({ length: 10 }, (_, i) => "topic" + i)), 1, () => {});
  assert.deepEqual([left, ctx.asked[0].length], [[0], 20]);
  assert.equal(ctx.notes[0], "A feed or search read for the first time starts from its newest items.");
});

// Four searches last read by 1.3.0, which marked every result it listed, its top result first: here each listed 5, 2 and 1 then. Now
// each has found 12 and lists 12 to 3 (ten at most). To 1.3.0 (digest-run.js of v1.3.0: every listed id it holds no mark of is new)
// all but 5 are new: 3, 4 and 6 to 12, nine each, thirty-six in all, taken oldest first: 3, 4, 6, 7 and 8 of each are reported and 9
// to 12 left, 16 in all. The next day each has found 17 and lists 17 to 8: 9 to 17 are new, 9 to 13 are reported, 14 to 17 left.
test("a search marked by 1.3.0 gives every result 1.3.0 held no mark of, oldest first, wherever it is listed", async () => {
  let day = 1;
  const searches = ["a", "b", "c", "d"], ctx = runner(listing(() => 5 * day + 7, 10));
  const marked = Object.fromEntries(searches.map(q => ["search:" + q, [5, 2, 1].map(n => `url:https://news.test/${q}/${n}`)]));
  const { left } = await daily(ctx, digest(searches), 2, d => { day = d; }, { seen: marked });
  assert.deepEqual(ctx.asked, [searches.flatMap(q => [...range(q, 6, 8).reverse(), ...range(q, 3, 4).reverse()]), searches.flatMap(q => range(q, 9, 13).reverse())]);
  assert.deepEqual(left, [16, 16]);
  assert.equal(ctx.notes[0], "Not in this digest: 16 more new items. The next run includes the ones still listed then.");
});

// 1.3.0 kept 500 marks: of a list longer than that it knew the first 500 and had forgotten the rest. Here the search lists a pinned
// result, then 602 down to 1; 1.3.0's 500 marks are the pinned one and 600 down to 102. 601 and 602 are new. 101 down to 1, listed
// below the last result it knew, are the ones it had forgotten: an archive, not news, though the pinned result it knew heads the list.
test("a search marked by 1.3.0 with all 500 of its marks reports what is new in a longer list and not what the marks had forgotten", async () => {
  const result = n => ({ title: `a result ${n}`, url: `https://news.test/a/${n}`, content: `Result ${n}.` }), down = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
  const ctx = runner(() => ["pinned", ...down(602, 1)].map(result));
  const marked = { "search:a": ["pinned", ...down(600, 102)].map(n => `url:https://news.test/a/${n}`) };
  assert.equal(marked["search:a"].length, 500);
  const { left } = await daily(ctx, digest(["a"]), 2, () => {}, { seen: marked });
  assert.deepEqual(ctx.asked, [["a result 602", "a result 601"]], "the second run has nothing new and asks no model");
  assert.deepEqual(left, [0, 0]);
});

// A result 1.3.0 knew may stand first in the list for good (a pinned post, a release whose notes were edited, a post given a new date).
// 1.3.0 knew the pinned one and 5 to 1; the search now lists the pinned one, then 7 to 1. Only what stands below the oldest result it
// knew could be something it had forgotten: 6 and 7, which it never listed, are new.
test("a search marked by 1.3.0 whose first result it already knew still reports the results listed since", async () => {
  const result = n => ({ title: `a result ${n}`, url: `https://news.test/a/${n}`, content: `Result ${n}.` });
  const ctx = runner(() => ["pinned", 7, 6, 5, 4, 3, 2, 1].map(result));
  const marked = { "search:a": ["pinned", 5, 4, 3, 2, 1].map(n => `url:https://news.test/a/${n}`) };
  const { left } = await daily(ctx, digest(["a"]), 2, () => {}, { seen: marked });
  assert.deepEqual(ctx.asked, [["a result 7", "a result 6"]], "the second run has nothing new and asks no model");
  assert.deepEqual(left, [0, 0]);
});
