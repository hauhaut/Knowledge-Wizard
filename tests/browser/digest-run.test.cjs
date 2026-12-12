const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

// What a digest run (digest-run.js, in offscreen.html) reads, keeps and reports, with the harness's simulated APIs and model. The feeds
// are made up; every expected number is worked out from the rule it tests, in the comment above each test.
const MODEL = { id: "local-model", kind: "local", name: "model.test", base: "http://model.test" };
const LAN_MODEL = { id: "lan-model", kind: "local", name: "127.0.0.1:9", base: "http://127.0.0.1:9" };
const env = () => ({ connections: [MODEL, LAN_MODEL], catalogs: {}, profiles: {}, search: { backend: "searxng", searxng: "https://searx.test" }, secrets: {} });
const digest = extra => ({ id: "d1", name: "News", urls: [], searches: [], every: 1440, at: "07:00", prompt: "Summarize what is new.", target: { connectionId: "local-model", model: "test-model" }, localOnly: false, keep: 10, language: "English", ...extra });

// an RSS 2.0 feed of n stories on `site`: each with a link that carries `token`, a description, and a guid unless `guid` is false; with
// `older`, after them the one story it listed before those, story 0
const rss = (n, { site = "busy", token = "a", guid = true, text = "says that the launch moved to March", older = false } = {}) => '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>News from ' + site + '</title><link>https://' + site + '.test/</link><description>News</description>' +
  Array.from({ length: n }, (_, i) => i + 1).concat(older ? [0] : []).map(k => `<item><title>Story ${site} ${k}</title><link>https://${site}.test/${k}?token=${token}</link>${guid ? `<guid isPermaLink="false">${site}-${k}</guid>` : ""}<description>Item ${k} ${text}.</description></item>`).join("") + "</channel></rss>";

// offscreen.html with the harness's APIs and model. window.routes: address -> { body, type }; window.sent: what the run sends the worker
async function runner(t) {
  const page = await openPanel(t);
  await page.goto(new URL("/src/background/offscreen.html", page.url()).href);
  await page.waitForFunction(() => typeof runDigest === "function");
  await page.evaluate(() => {
    window.routes = {}; window.sent = [];
    chrome.runtime.sendMessage = async message => { sent.push(message); return { ok: true }; };
    const model = window.fetch;
    window.fetch = async (url, init = {}) => {
      url = String(url);
      if (url.startsWith("http://model.test") || url.startsWith("http://127.0.0.1:9/")) return model(url, init);
      const route = routes[url];
      return route ? new Response(route.body, { headers: { "content-type": route.type || "text/html" } }) : new Response("missing", { status: 404, statusText: "Not Found" });
    };
  });
  return page;
}
const feeds = (page, list) => page.evaluate(list => { for (const [url, body] of Object.entries(list)) routes[url] = { body, type: "application/rss+xml" }; for (let i = 0; i < 12; i++) testAnswers.push("Digest [S1]."); }, list);
const run = (page, d, state = {}) => page.evaluate(([d, state, e]) => runDigest(d, state, e).catch(error => ({ error: error.message })), [d, state, env()]);
// the items marked seen: a feed item is marked by its id and by the hash of its text (hash:...), which are not counted, nor is the
// empty mark that opens each input's marks
const seenIds = (result, input) => (input ? [result.seen[input]] : Object.values(result.seen || {})).flat().filter(id => id && !id.startsWith("hash:"));
// the stories the model was given, by the address each came from
const given = page => page.evaluate(() => { const c = testRequests.at(-1).body.messages[1].content; return { from: [...c.matchAll(/^From: (.*)$/gm)].map(m => m[1]), titles: [...c.matchAll(/^\[S\d+\] (.*)$/gm)].map(m => m[1]), tail: c.slice(-200) }; });

// An address on the user's network is read because the user typed it; what it said must not reach a cloud model afterwards through
// the workspace the digest saves or the library, so that workspace is Local only and its sources are private. A public address is not.
test("a digest that read an address on the user's network saves a Local only workspace with private sources", async t => {
  const page = await runner(t);
  await page.evaluate(() => { routes["http://192.168.1.20/status"] = { body: "<!doctype html><title>Intranet status</title><article><h1>Intranet status</h1>" + "<p>The build server is up and the nightly backup finished.</p>".repeat(6) + "</article>" }; routes["https://pages.test/status"] = { body: "<!doctype html><title>Public status</title><article><h1>Public status</h1>" + "<p>All systems are working normally today.</p>".repeat(6) + "</article>" }; testAnswers.push("The build is up [S1].", "All fine [S1]."); });
  const inside = await run(page, digest({ urls: ["http://192.168.1.20/status", "https://pages.test/status"], target: { connectionId: "lan-model", model: "test-model" } }));
  const savedInside = await page.evaluate(id => storeHistory("get", id), inside.last.workspaceId);
  assert.deepEqual([savedInside.localOnly, savedInside.sources.length, savedInside.sources.every(s => s.private === true)], [true, 2, true]);
  const outside = await run(page, digest({ urls: ["https://pages.test/status"] }));
  const savedOutside = await page.evaluate(id => storeHistory("get", id), outside.last.workspaceId);
  assert.deepEqual([savedOutside.localOnly, savedOutside.sources.some(s => s.private)], [false, false], "a public address keeps the digest's own setting");
});

// 25 new stories on a feed the digest has read before (it listed one older story then, which it still lists), and a budget of 20 a run.
// A feed lists its newest first, and what it lists last drops out of it first: the 20 listed last are summarized, the 5 newest are left,
// and only the 20 are marked seen besides the older story, so the next run reports the 5, which the feed still lists. The digest says
// how many did not fit, and promises the next run only those still listed then. Nothing is left the run after.
const LEFT_FIVE = "Not in this digest: 5 more new items. The next run includes the ones still listed then.";
test("a busy feed: twenty stories are summarized, the rest are reported next time, and the digest says how many did not fit", async t => {
  const page = await runner(t);
  await feeds(page, { "https://busy.test/feed": rss(0, { older: true }) });
  const d = digest({ urls: ["https://busy.test/feed"] }), quiet = await run(page, d);
  assert.equal(quiet.last.items, 1);
  await feeds(page, { "https://busy.test/feed": rss(25, { older: true }) });
  const first = await run(page, d, { seen: quiet.seen });
  assert.deepEqual([first.last.items, first.last.left, seenIds(first).length], [20, 5, 21], "20 summarized, 5 left, only the 20 and the older story marked seen");
  const asked = await given(page);
  assert.deepEqual(asked.titles, Array.from({ length: 20 }, (_, i) => "Story busy " + (i + 6)), "the twenty listed last, in the feed's order");
  assert.ok(asked.tail.includes(LEFT_FIVE), "the model is told, so that it does not call the list complete");
  const saved = await page.evaluate(id => storeHistory("get", id), first.last.workspaceId);
  assert.ok(saved.turns[0].answer.endsWith("\n\n" + LEFT_FIVE), saved.turns[0].answer);
  assert.ok(saved.copyLog[1].endsWith(LEFT_FIVE), "the copied conversation says it too");
  const second = await run(page, d, { seen: first.seen });
  assert.deepEqual([second.last.items, second.last.left], [5, 0]);
  assert.deepEqual((await given(page)).titles, [1, 2, 3, 4, 5].map(n => "Story busy " + n), "the five that were left");
  assert.equal((await run(page, d, { seen: second.seen })).last.items, 0, "and then nothing is new");
});

// The same 25 stories on a feed read for the first time: they were there before the digest's first run. Its newest 20, the first 20 it
// lists, are summarized; the 5 it lists last are known from then on and not left, and the digest says that a feed or search read for
// the first time starts from its newest items. The next run has nothing new.
const FIRST_READ = "A feed or search read for the first time starts from its newest items.";
test("a feed read for the first time gives its newest stories; the older ones it lists are known from then on, not left", async t => {
  const page = await runner(t), d = digest({ urls: ["https://busy.test/feed"] });
  await feeds(page, { "https://busy.test/feed": rss(25) });
  const first = await run(page, d);
  assert.deepEqual([first.last.items, first.last.left, seenIds(first).length], [20, 0, 25]);
  const asked = await given(page);
  assert.deepEqual(asked.titles, Array.from({ length: 20 }, (_, i) => "Story busy " + (i + 1)));
  assert.ok(asked.tail.endsWith(FIRST_READ + "\n\nSummarize what is new."), asked.tail);
  const saved = await page.evaluate(id => storeHistory("get", id), first.last.workspaceId);
  assert.ok(saved.turns[0].answer.endsWith("\n\n" + FIRST_READ), saved.turns[0].answer);
  assert.equal((await run(page, d, { seen: first.seen })).last.items, 0);
});

// A feed whose stories each have a date (story n on n November), listed out of order: 13 to 25, then 1 to 12. Read for the first time,
// its newest by date are taken, 6 to 25, and 1 to 5 are known from then on. Read before (it listed story 0, of 31 October, then, and
// still lists it), all 25 are new and the oldest by date are taken first, 1 to 20, and 21 to 25 are left for the next run.
test("a feed whose stories all have dates gives its newest on a first read and its oldest new ones after, in whatever order it lists them", async t => {
  const page = await runner(t), url = "https://dated.test/feed", d = digest({ urls: [url] }), later = digest({ id: "d2", urls: [url] });
  const story = n => `<item><title>Story dated ${n}</title><link>https://dated.test/${n}</link><guid isPermaLink="false">dated-${n}</guid><pubDate>${new Date(Date.UTC(2026, 10, n, 9)).toUTCString()}</pubDate><description>Item ${n}.</description></item>`;
  const dated = stories => `<?xml version="1.0"?><rss version="2.0"><channel><title>Dated</title>${stories.map(story).join("")}</channel></rss>`;
  const order = [...Array.from({ length: 13 }, (_, i) => i + 13), ...Array.from({ length: 12 }, (_, i) => i + 1)], number = title => Number(title.split(" ").at(-1));
  const numbers = async () => (await given(page)).titles.map(number).sort((a, b) => a - b);
  await feeds(page, { [url]: dated(order) });
  const fresh = await run(page, d);
  assert.deepEqual(await numbers(), Array.from({ length: 20 }, (_, i) => i + 6));
  assert.equal((await run(page, d, { seen: fresh.seen })).last.items, 0);
  await feeds(page, { [url]: dated([0]) });
  const quiet = await run(page, later);
  await feeds(page, { [url]: dated([...order, 0]) });
  const first = await run(page, later, { seen: quiet.seen });
  assert.deepEqual(await numbers(), Array.from({ length: 20 }, (_, i) => i + 1));
  await run(page, later, { seen: first.seen });
  assert.deepEqual(await numbers(), [21, 22, 23, 24, 25]);
});

// Equal shares of 20, on feeds read before (each listed one older story then, which it still lists): a quiet feed with 3 new stories uses
// 3 and the busy one gets the 17 that are left, so 8 are left; each keeps the marks of those and of its older story. Twelve feeds with 2
// new stories each: floor(20 / 12) = 1 each, and the 8 that remain go one each to the first 8, so every feed is heard and 4 are left.
// Read for the first time, the quiet feed lists 4 stories (its 3 and the older one) and uses 4, the busy one gets 16, and none is left:
// all 4 and all 26 are known from then on.
test("the twenty are shared among the inputs: a busy feed leaves room for a quiet one, and every input of a long list is heard", async t => {
  const page = await runner(t), urls = Array.from({ length: 12 }, (_, i) => `https://multi.test/${i + 1}/feed`), BUSY = "https://busy.test/feed", QUIET = "https://quiet.test/feed";
  const list = on => { const list = { [BUSY]: rss(on ? 25 : 0, { older: true }), [QUIET]: rss(on ? 3 : 0, { site: "quiet", older: true }) }; urls.forEach((url, i) => { list[url] = rss(on ? 2 : 0, { site: "multi" + (i + 1), older: true }); }); return list; };
  const pair = digest({ id: "d2", urls: [BUSY, QUIET] }), twelve = digest({ id: "d3", urls });
  await feeds(page, list(false));
  const before = [await run(page, pair), await run(page, twelve)];
  await feeds(page, list(true));
  const two = await run(page, pair, { seen: before[0].seen });
  assert.deepEqual([two.last.items, two.last.left, seenIds(two, QUIET).length, seenIds(two, BUSY).length], [20, 8, 4, 18]);
  const many = await run(page, twelve, { seen: before[1].seen });
  assert.deepEqual([many.last.items, many.last.left], [20, 4]);
  const asked = await given(page);
  assert.deepEqual(urls.map(u => asked.from.filter(from => from === u).length), [2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1], "every feed has a story in the digest, the first eight two");
  const next = await run(page, twelve, { seen: many.seen });
  assert.deepEqual([next.last.items, next.last.left], [4, 0], "the second story of the last four feeds");
  assert.deepEqual((await given(page)).from, urls.slice(8));
  const fresh = await run(page, digest({ id: "d4", urls: [BUSY, QUIET] }));
  assert.deepEqual([fresh.last.items, fresh.last.left, seenIds(fresh, QUIET).length, seenIds(fresh, BUSY).length], [20, 0, 4, 26]);
});

// a feed that has published `n` posts, one a day (post k dated 2025-01-01 + k days), and lists its newest `listed`, newest first
const blog = (n, listed) => '<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title><link>https://blog.test/</link><description>Posts</description>' + Array.from({ length: Math.min(n, listed) }, (_, i) => n - i).map(k =>
  `<item><title>Post ${k}</title><link>https://blog.test/${k}</link><guid>g${k}</guid><pubDate>${new Date(Date.UTC(2025, 0, 1) + k * 86400000).toUTCString()}</pubDate><description>Post ${k} text.</description></item>`).join("") + "</channel></rss>";
// one run a day for `days` days on a blog that publishes a post a day: the post numbers each run reported, lowest first, and the runs' results
async function blogDays(page, published, listed, days, state = {}) {
  const posts = [], results = [];
  for (let day = 1; day <= days; day++) {
    await feeds(page, { "https://blog.test/feed": blog(published + day - 1, listed) });
    const result = await run(page, digest({ urls: ["https://blog.test/feed"] }), state);
    posts.push(result.last.items ? (await given(page)).titles.map(title => Number(title.split(" ")[1])).sort((a, b) => a - b) : []);
    results.push(result); state = { seen: result.seen };
  }
  return { posts, results };
}
const from = (first, count) => Array.from({ length: count }, (_, i) => first + i);

// What a feed lists when the digest first reads it was there before the digest's first run: the first run reports its newest 20, and
// each later run only what was posted since. A post stays known for as long as the feed lists it, however long the list: 300 listed,
// day 1 reports 281-300, day 2 post 301, day 3 post 302; 600 listed (more than the marks kept of posts no longer listed), 581-600, 601, 602.
test("a long feed: the first run gives its newest posts, and each later run only what was posted since", async t => {
  const page = await runner(t);
  for (const listed of [300, 600]) {
    const { posts, results } = await blogDays(page, listed, listed, 3);
    assert.deepEqual(posts, [from(listed - 19, 20), [listed + 1], [listed + 2]], `${listed} listed`);
    assert.deepEqual(results.map(r => r.last.left || 0), [0, 0, 0]);
  }
});

// A feed last read by 1.3.0, which marked every item it listed, newest first, and kept 500: of a feed that listed 600 posts, the guids of
// posts 600 down to 101. On the update the feed lists 602: what it lists after the newest post 1.3.0 knew (600) is new since, 601 and 602,
// and 1 to 100, which 1.3.0 had let go, are known without being reported. No sentence about a first read; the next day only 603 is new.
// Marks that know nothing the feed lists make its first read: of 300 posts, the newest 20 (281 to 300) and the first-read sentence.
test("a feed marked by 1.3.0 gives only what was posted since, and its first read when those marks know nothing it lists", async t => {
  const page = await runner(t), marked = { "https://blog.test/feed": from(101, 500).reverse().map(k => "g" + k) };
  const { posts, results } = await blogDays(page, 602, 602, 2, { seen: marked });
  assert.deepEqual(posts, [[601, 602], [603]]);
  assert.deepEqual(results.map(r => r.last.left || 0), [0, 0]);
  assert.equal((await page.evaluate(id => storeHistory("get", id), results[0].last.workspaceId)).turns[0].answer, "Digest [S1].", "no note");
  const other = await blogDays(page, 300, 300, 1, { seen: { "https://blog.test/feed": ["https://blog.test/feed?item=1"] } });
  assert.deepEqual([other.posts, other.results[0].last.left], [[from(281, 20)], 0]);
  assert.ok((await given(page)).tail.endsWith(FIRST_READ + "\n\nSummarize what is new."));
});

// An address counts as a feed from the first time it lists posts, and that read is the feed's first. One whose first answer was a
// readable page (one item, the page), a feed cut off in the middle (not a feed: one item, the file) or a feed without posts (nothing),
// then lists its 300 posts: the newest 20, 281 to 300, are reported, the rest are known and not left, and the digest says why it
// starts there. The next day only post 301 is new.
const MOVING = "<!doctype html><html><head><title>Blog is moving</title></head><body><main><h1>We are moving</h1>" + "<p>The blog is moving to a new home this week. Posts, comments and the archive stay where they are, and the feed will be back once the move is done. Thank you for reading and for your patience while we finish.</p>".repeat(2) + "</main></body></html>";
const serve = (page, url, body, type = "application/rss+xml") => page.evaluate(([url, body, type]) => { routes[url] = { body, type }; testAnswers.push("Digest [S1]."); }, [url, body, type]);
test("an address whose first answer is a page, a feed cut off or a feed without posts starts from its newest posts once it lists them", async t => {
  const page = await runner(t), url = "https://blog.test/feed";
  for (const [body, type, items] of [[MOVING, "text/html", 1], [blog(300, 300).slice(0, 5000), undefined, 1], [blog(0, 300), undefined, 0]]) {
    await serve(page, url, body, type);
    const before = await run(page, digest({ urls: [url] }));
    assert.equal(before.last.items, items);
    const { posts, results } = await blogDays(page, 300, 300, 2, { seen: before.seen });
    assert.deepEqual([posts, results.map(r => r.last.left)], [[from(281, 20), [301]], [0, 0]], type || body.slice(-40));
    assert.ok((await page.evaluate(id => storeHistory("get", id), results[0].last.workspaceId)).turns[0].answer.endsWith("\n\n" + FIRST_READ));
  }
});

// Once an address has listed its posts, a page in their place, or a feed cut off, is not its feed: the address is listed under the
// digest as not read, with why, and its marks stay as they were, so the feed's return reports only what was posted since. A 600-post
// feed read on day 1, a page on days 2 and 3, a feed cut off on day 4, then the feed with post 601 (it lists 600 of 601): only 601.
test("a feed that gives a page or a feed cut off for some runs reports only what is new when it is back", async t => {
  const page = await runner(t), url = "https://blog.test/feed", d = digest({ urls: [url] });
  await serve(page, url, blog(600, 600));
  let state = { seen: (await run(page, d)).seen };
  for (const [body, type] of [[MOVING, "text/html"], [MOVING, "text/html"], [blog(600, 600).slice(0, 5000)]]) {
    await serve(page, url, body, type);
    const result = await run(page, d, state);
    assert.deepEqual(result.last, { ok: false, error: "No input could be read.", failures: [{ input: url, error: "it did not answer with its feed this time" }] });
    state = { seen: result.seen || state.seen }; // the worker keeps the marks it has when a run gives none (background.js finishDigest)
  }
  await serve(page, url, blog(601, 600));
  const back = await run(page, d, state);
  assert.deepEqual([back.last.items, back.last.left, (await given(page)).titles], [1, 0, ["Post 601"]]);
});

// A feed whose list shrinks for a run or two and grows back knows what it listed before: the marks of what it no longer lists are kept,
// newest first, at least as many as it listed at its previous read and as it kept before. 600 posts (581 to 600 on day 1), nothing
// listed on day 2, its newest 10 on day 3, then all 600 and post 601: only 601. While it lists nothing, all 1200 marks of the 600 (an id
// and a hash each) are kept. 520 posts, nothing for a run, then all 520 and post 521: only 521.
test("a feed that lists less for a run or two knows its posts when it lists them again", async t => {
  const page = await runner(t), url = "https://blog.test/feed";
  for (const [published, shrunk] of [[600, [0, 10]], [520, [0]]]) {
    const d = digest({ id: "d" + published, urls: [url] });
    await feeds(page, { [url]: blog(published, published) });
    let result = await run(page, d);
    for (const listed of shrunk) {
      await feeds(page, { [url]: blog(published, listed) });
      result = await run(page, d, { seen: result.seen });
      assert.equal(result.last.items, 0);
      if (!listed) assert.equal(result.seen[url].filter(Boolean).length, 2 * published);
    }
    await feeds(page, { [url]: blog(published + 1, published + 1) });
    result = await run(page, d, { seen: result.seen });
    assert.deepEqual([result.last.left, (await given(page)).titles], [0, [`Post ${published + 1}`]]);
  }
});

// A feed that lists one post twice, and two stories under one guid, has one item each: the first of them in its list. Post 6 and its
// namesake 6b have no date and share guid g6; post 7 is listed twice. After posts 1 to 5, the next run reports 6 and 7, once each.
test("a post a feed lists twice, or two stories under one guid, is one item: the first in the list", async t => {
  const page = await runner(t), url = "https://blog.test/feed", d = digest({ urls: [url] }), post = n => blog(n, 1).match(/<item>.*<\/item>/)[0];
  await feeds(page, { [url]: blog(5, 5) });
  const first = await run(page, d);
  await feeds(page, { [url]: blog(5, 5).replace("<item>", `<item><title>Post 6</title><guid>g6</guid><description>Six.</description></item><item><title>Post 6b</title><guid>g6</guid><description>Another story under the same guid.</description></item>${post(7)}${post(7)}<item>`) });
  const second = await run(page, d, { seen: first.seen });
  assert.deepEqual((await given(page)).titles, ["Post 6", "Post 7"]);
  assert.equal((await run(page, d, { seen: second.seen })).last.items, 0);
});

// A feed that lists more than the 5000 items a digest reads of one feed: its newest 5000 are read, and the run says so beside the feed's
// address, in the list under the digest in Settings. A feed that lists its newest 5010 posts, read for the first time: 4991 to 5010 are
// reported, and the marks kept are those of the 5000 newest (11 to 5010); the next day only post 5011 is new.
test("a feed that lists more than five thousand items is read as its newest five thousand, and the run says so", async t => {
  const page = await runner(t), { posts, results } = await blogDays(page, 5010, 5010, 2);
  assert.deepEqual(posts, [from(4991, 20), [5011]]);
  assert.deepEqual(results.map(r => r.last.failures), [1, 2].map(() => [{ input: "https://blog.test/feed", error: "it lists 5010 items, and a digest reads only its newest 5000" }]));
  assert.equal(seenIds(results[0]).length, 5000);
});

// XML allows & only as the start of an entity. Feeds in the wild have bare ones in links (&utm=1) and titles; one such feed was one
// item ("not a feed") instead of its stories. Inside CDATA an & is just text and must stay as written.
test("a feed with bare ampersands is read story by story, and what is in CDATA is left as written", async t => {
  const page = await runner(t);
  const xml = '<?xml version="1.0"?><rss version="2.0"><channel><title>Shop news</title>'
    + '<item><title>Salt & pepper</title><link>https://shop.test/a?x=1&y=2</link><guid>a</guid><description>Save 10% &amp; more &#8211; today</description></item>'
    + '<item><title><![CDATA[Fish & chips &amp; peas]]></title><link>https://shop.test/b</link><guid>b</guid><description>Two for one.</description></item></channel></rss>';
  const items = await page.evaluate(xml => digestFeed(xml, "https://shop.test/")?.map(i => ({ id: i.id, title: i.title, url: i.url })), xml);
  assert.deepEqual(items, [
    { id: "a", title: "Salt & pepper", url: "https://shop.test/a?x=1&y=2" },
    { id: "b", title: "Fish & chips &amp; peas", url: "https://shop.test/b" }, // CDATA is text: its &amp; is five characters
  ]);
  assert.equal(await page.evaluate(() => digestFeed("<!doctype html><title>Not a feed &</title><p>Hello & bye</p>", "https://x.test/")), null, "a page is still not a feed");
});

// XML knows five named entities; feeds in the wild use HTML's too (&nbsp;, &mdash;), and one of them made a whole feed one item, the
// file. Each is the character HTML gives it (WHATWG named character references: nbsp U+00A0, mdash U+2014, AMP &); a name HTML does not
// know is text. A feed with one in its first answer is read story by story then (281 to 300), so the next day only post 301 is new.
test("a feed with HTML's named entities such as &nbsp; is read story by story", async t => {
  const page = await runner(t), url = "https://blog.test/feed", d = digest({ urls: [url] });
  const xml = '<?xml version="1.0"?><rss version="2.0"><channel><title>Shop</title><item><title>Fish&nbsp;&amp; chips &mdash; &foo; &#8211; &AMP;</title><guid>a</guid></item></channel></rss>';
  assert.deepEqual(await page.evaluate(xml => digestFeed(xml, "https://shop.test/")?.map(i => i.title), xml), ["Fish\u00a0& chips \u2014 &foo; \u2013 &"]);
  await feeds(page, { [url]: blog(300, 300).replace("<title>Post 300</title>", "<title>Post&nbsp;300</title>") });
  const first = await run(page, d);
  assert.deepEqual([first.last.items, (await given(page)).titles.slice(0, 2)], [20, ["Post\u00a0300", "Post 299"]]);
  await feeds(page, { [url]: blog(301, 301) });
  await run(page, d, { seen: first.seen });
  assert.deepEqual((await given(page)).titles, ["Post 301"]);
});

// A feed whose items have no ids and whose links change from one fetch to the next (a token in the link) lists the same stories each
// time, as one whose ids are renamed does: they are not new again. A story whose text changed is.
test("a story seen before under another id or link, with the same title and text, is not new again; one whose text changed is", async t => {
  const page = await runner(t);
  const d = digest({ urls: ["https://busy.test/feed"] }), ids = digest({ id: "d2", urls: ["https://ids.test/feed"] });
  await feeds(page, { "https://busy.test/feed": rss(3, { guid: false, token: "day1" }), "https://ids.test/feed": rss(3, { site: "ids" }) });
  const first = await run(page, d), a = await run(page, ids);
  assert.deepEqual([first.last.items, a.last.items], [3, 3]);
  await feeds(page, { "https://busy.test/feed": rss(3, { guid: false, token: "day2" }), // the same three stories, every link with a new token
    "https://ids.test/feed": rss(3, { site: "ids" }).replace(/<guid[^>]*>ids-(\d)<\/guid>/g, '<guid isPermaLink="false">renamed-$1</guid>').replace("Item 2 says", "Item 2 now says") });
  assert.equal((await run(page, d, { seen: first.seen })).last.items, 0, "new links, same stories");
  const b = await run(page, ids, { seen: a.seen });
  assert.equal(b.last.items, 1, "new ids, and one story that says something else");
  assert.deepEqual((await given(page)).titles, ["Story ids 2"]);
});

// A status feed's notice: the same title and text each time, with a guid and its link, or a link that is not a web address
const status = (date, { guid, link = `https://status.test/${guid}` }) => `<item><title>Scheduled maintenance</title><link>${link}</link>${guid ? `<guid isPermaLink="false">${guid}</guid>` : ""}<pubDate>${date}</pubDate><description>Maintenance window tonight</description></item>`;
const statusFeed = items => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Status</title><link>https://status.test/</link><description>Status</description>${items.join("")}</channel></rss>`;
const DEC_1 = "Tue, 01 Dec 2026 09:00:00 GMT", DEC_8 = "Tue, 08 Dec 2026 09:00:00 GMT";

// The same notice a week later, under a new guid and date, is news. The first one posted again under a new guid, with its date, is not.
test("a notice repeated under a new id on a new date is new; a story posted again under a new id with its own date is not", async t => {
  const page = await runner(t), d = digest({ urls: ["https://status.test/feed"] });
  await feeds(page, { "https://status.test/feed": statusFeed([status(DEC_1, { guid: "n-1" })]) });
  const one = await run(page, d);
  await feeds(page, { "https://status.test/feed": statusFeed([status(DEC_8, { guid: "n-2" }), status(DEC_1, { guid: "n-1" })]) });
  const two = await run(page, d, { seen: one.seen });
  assert.equal(two.last.items, 1, "the notice of 8 December");
  await feeds(page, { "https://status.test/feed": statusFeed([status(DEC_1, { guid: "n-1-again" }), status(DEC_8, { guid: "n-2" })]) });
  assert.equal((await run(page, d, { seen: two.seen })).last.items, 0, "the notice of 1 December under another guid");
});

// What 1.3.0 stored as seen: a story's guid, else its web address, else "hash:" and the 32-bit FNV-1a hash of its title and text (the
// text as Markdown, which for this description is the description). The stories it saw stay old. A notice it knew by that hash, one
// without a guid whose link is not a web address, is known by its date from then on, so the same notice on a later date is new.
const fnv1a = text => { let h = 0x811c9dc5; for (const byte of Buffer.from(text, "utf8")) h = Math.imul(h ^ byte, 0x01000193); return (h >>> 0).toString(16).padStart(8, "0"); };
test("what 1.3.0 marked as seen is not new again, and a notice it knew by its text alone is new on a later date", async t => {
  const page = await runner(t), d = digest({ urls: ["https://status.test/feed", "https://quiet.test/feed", "https://links.test/feed"] }), mail = date => status(date, { link: "mailto:ops@status.test" });
  await feeds(page, { "https://status.test/feed": statusFeed([mail(DEC_1)]), "https://quiet.test/feed": rss(3, { site: "quiet" }), "https://links.test/feed": rss(2, { site: "links", guid: false }) });
  const saved = { "https://status.test/feed": ["hash:" + fnv1a("Scheduled maintenance" + "Maintenance window tonight")], "https://quiet.test/feed": ["quiet-1", "quiet-2", "quiet-3"],
    "https://links.test/feed": ["https://links.test/1?token=a", "https://links.test/2?token=a"] };
  const after = await run(page, d, { seen: saved });
  assert.equal(after.last.items, 0);
  await feeds(page, { "https://status.test/feed": statusFeed([mail(DEC_8), mail(DEC_1)]) });
  const next = await run(page, d, { seen: after.seen });
  assert.equal(next.last.items, 1, "the notice of 8 December");
  assert.match(await page.evaluate(() => testRequests.at(-1).body.messages[1].content), /^Published: 2026-12-08$/m, "and it is that one");
});

// A notice without a link and without a guid is known by its title, text and date, as a story without an id and without a web address
// is: each such notice of a feed is its own item. One that comes next is new; the same notice again on a later date is new.
const plain = (date, title = "Scheduled maintenance", text = "Maintenance window tonight") => `<item><title>${title}</title><pubDate>${date}</pubDate><description>${text}</description></item>`;
test("notices without a link or an id are each their own item: the next one is new, and so is the same notice on a later date", async t => {
  const page = await runner(t), d = digest({ urls: ["https://status.test/feed"] }), closed = plain(DEC_8, "Office closed", "The office is closed on Friday");
  await feeds(page, { "https://status.test/feed": statusFeed([plain(DEC_1)]) });
  const one = await run(page, d);
  await feeds(page, { "https://status.test/feed": statusFeed([closed, plain(DEC_1)]) });
  const two = await run(page, d, { seen: one.seen });
  assert.equal(two.last.items, 1, "the notice of 8 December");
  assert.deepEqual((await given(page)).titles, ["Office closed"]);
  await feeds(page, { "https://status.test/feed": statusFeed([plain("Tue, 15 Dec 2026 09:00:00 GMT"), closed, plain(DEC_1)]) });
  const three = await run(page, d, { seen: two.seen });
  assert.equal(three.last.items, 1, "the maintenance notice of 15 December");
  assert.match(await page.evaluate(() => testRequests.at(-1).body.messages[1].content), /^Published: 2026-12-15$/m);
});

// Earlier versions knew such a notice by its link, which was the feed's own address, so their marks for a feed hold that address: the
// notices it lists when the update first reads it were seen, and are not new. A notice that comes after is.
test("what earlier versions marked for notices without a link or an id keeps the ones listed then old, and the next one is new", async t => {
  const page = await runner(t), d = digest({ urls: ["https://status.test/feed"] }), closed = plain(DEC_8, "Office closed", "The office is closed on Friday");
  await feeds(page, { "https://status.test/feed": statusFeed([closed, plain(DEC_1)]) });
  const after = await run(page, d, { seen: { "https://status.test/feed": ["https://status.test/feed"] } });
  assert.equal(after.last.items, 0);
  await feeds(page, { "https://status.test/feed": statusFeed([plain("Tue, 15 Dec 2026 09:00:00 GMT"), closed, plain(DEC_1)]) });
  assert.equal((await run(page, d, { seen: after.seen })).last.items, 1, "the maintenance notice of 15 December");
});

// The run hands the worker the model lists it changed, one connection each: the worker merges them into what storage holds then, so
// a list another view refreshed while the run was on is not put back
test("a run reports the model lists it changed, only those", async t => {
  const page = await runner(t);
  const reported = await page.evaluate(async () => {
    cfg = { catalogs: { a: { models: [{ id: "m" }] }, b: { models: [{ id: "n" }] } } };
    await saveCfg({ catalogs: { ...cfg.catalogs, a: { models: [{ id: "m", blocked: "deny" }] } } });
    return sent;
  });
  assert.deepEqual(reported, [{ cmd: "digest", op: "catalogs", catalogs: { a: { models: [{ id: "m", blocked: "deny" }] } } }]);
});

// A start the browser refuses (the tab is gone, Chrome says no) is not a recording: nothing is held, so a digest that finishes may let
// the document go. Only a start that is on holds it, until the recorder releases it.
test("a recorder start the document refuses holds nothing", async t => {
  const page = await runner(t);
  const ask = message => page.evaluate(message => Promise.all(testEvents.messages.map(fn => new Promise(resolve => { const keep = fn(message, { url: chrome.runtime.getURL("src/background/background.js") }, resolve); if (!keep) resolve(undefined); }))).then(a => a.find(x => x !== undefined)), message);
  await page.evaluate(() => { Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => { throw new DOMException("Error starting tab capture", "NotReadableError"); } } }); });
  assert.deepEqual(await ask({ target: "offscreen", op: "release", what: "digest" }), { busy: false });
  assert.equal(typeof (await ask({ target: "offscreen", op: "start", streamId: "a-stream-whose-tab-is-gone" }))?.error, "string", "the document refuses the start");
  assert.deepEqual(await ask({ target: "offscreen", op: "release", what: "digest" }), { busy: false }, "nothing is recording: a digest may close the document");
});
