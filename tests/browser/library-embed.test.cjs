const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const corpus = require("../fixtures/library/corpus.cjs");
const { DAY, makeEntries, seed, ask } = require("./library-util.cjs");

// A mock /v1/embeddings whose vectors are chosen by hand, so that what the model "means" is known. Every chunk of a source gets
// its source's vector plus its position in the last dimension (which tells chunks of one source apart); a query gets the vector
// listed for it. The sources that are not listed get [i/1000, 0, 1], so that every chunk has a different distance from [1, 0, 0].
const BASE = { gdpr: [1, 0, 0], tornado: [0.8, 0.6, 0], hurricane: [0.6, 0.8, 0] };
const QUERY = { "bookkeeping obligations": [1, 0, 0, 0], "wind speed": [1, 0, 0, 0] };
const vector = (id, text) => [...(BASE[id] || [corpus.findIndex(s => s.id === id) / 1000, 0, 1]), corpus.find(s => s.id === id).text.indexOf(text) / 1e6];
const cosine = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));

async function setup(t) {
  const page = await openPanel(t);
  await seed(page, makeEntries(Date.now() - 9 * DAY));
  const ids = await page.evaluate(async () => {
    const local = newConnection("local", "http://embed.local:8000"), cloud = newConnection("openai", "https://api.openai.com/v1", { preset: "openai" });
    await saveCfg({ connections: [...cfg.connections, local, cloud] });
    return { local: local.id, cloud: cloud.id };
  });
  await page.evaluate(({ base, query, texts }) => {
    window.embedRequests = []; window.embedDown = false;
    const real = window.fetch, owner = id => Object.keys(texts).find(k => texts[k].includes(id));
    window.fetch = async (url, options = {}) => {
      if (String(url) !== "http://embed.local:8000/v1/embeddings") return real(url, options);
      const body = JSON.parse(options.body);
      embedRequests.push({ headers: options.headers, body });
      if (embedDown) return new Response("down", { status: 500 });
      return Response.json({ data: body.input.map((text, index) => {
        if (query[text]) return { index, embedding: query[text] };
        const id = owner(text);
        return { index, embedding: [...(base[id] || [Object.keys(texts).indexOf(id) / 1000, 0, 1]), texts[id].indexOf(text) / 1e6] };
      }).reverse() }); // out of order on purpose: each carries its index
    };
  }, { base: BASE, query: QUERY, texts: Object.fromEntries(corpus.map(s => [s.id, s.text])) });
  return { page, ids };
}
const configure = async (page, ids) => {
  await page.locator("#gear").click();
  await page.locator("#embedConnection").selectOption(ids.local);
  await page.locator("#embedModel").fill("mock-embed");
  await page.locator("#embedModel").dispatchEvent("change");
  await page.locator("#embedOn").check();
  await page.waitForFunction(() => /^Embedded 30 of 30/.test(document.getElementById("embedStatus").textContent));
  await page.locator("#btnBack").click();
};
const chunkVectors = async page => (await page.evaluate(() => dbRun("library", "readonly", s => s.getAll()))).map(c => [c.key, vector(c.doc.split(":")[1], c.text)]);

test("embeddings are off by default and nothing is sent anywhere until they are turned on", async t => {
  const { page } = await setup(t);
  await ask(page, "wind speed");
  assert.deepEqual(await page.evaluate(() => embedRequests.length), 0);
  assert.equal(await page.evaluate(() => [cfg.libraryEmbeddings, cfg.embeddingConnection, cfg.embeddingModel]).then(String), "false,,");
});

test("only connections on this machine or network can be chosen, and turning it on embeds the library in batches", async t => {
  const { page, ids } = await setup(t);
  await page.locator("#gear").click();
  assert.deepEqual(await page.locator("#embedConnection option").evaluateAll(o => o.map(x => x.value)), [ids.local]);
  await configure(page, ids);
  const requests = await page.evaluate(() => embedRequests);
  const chunks = await page.evaluate(() => dbRun("library", "readonly", s => s.count()));
  assert.ok(requests.every(r => r.body.model === "mock-embed" && r.body.input.length <= 16 && r.body.input.every(x => typeof x === "string" && x.length <= 1500)));
  assert.equal(requests.reduce((n, r) => n + r.body.input.length, 0), chunks);
  assert.deepEqual(requests[0].headers, { "Content-Type": "application/json" }, "no key was configured, so none is sent");
  assert.equal(await page.evaluate(() => dbRun("libraryIndex", "readonly", s => s.getAllKeys(IDBKeyRange.bound("vec:", "vec:\uffff"))).then(k => k.length)), 30);
});

test("a query with no word in common finds what the vectors say is closest", async t => {
  const { page, ids } = await setup(t);
  assert.deepEqual(await ask(page, "bookkeeping obligations"), [], "words alone find nothing");
  await configure(page, ids);
  const docs = [...new Set((await ask(page, "bookkeeping obligations", 40)).map(h => h.sourceId))];
  assert.deepEqual(docs.slice(0, 3), ["gdpr", "tornado", "hurricane"], "ordered by the angle to [1, 0, 0, 0]");
});

test("hybrid ranking fuses the word ranking and the vector ranking by reciprocal rank, 1 / (60 + rank)", async t => {
  const { page, ids } = await setup(t);
  const lexical = (await ask(page, "wind speed", 50)).map(h => h.key);
  await configure(page, ids);
  const vectors = await chunkVectors(page), q = QUERY["wind speed"];
  const vectorRank = vectors.map(([key, v]) => [key, cosine(q, v)]).sort((a, b) => b[1] - a[1]).slice(0, 50).map(([key]) => key);
  const score = new Map();
  for (const list of [lexical.slice(0, 50), vectorRank]) list.forEach((key, i) => score.set(key, (score.get(key) || 0) + 1 / (60 + i + 1)));
  const expected = [...score].sort((a, b) => b[1] - a[1]);
  assert.ok(expected[7][1] > expected[8][1], "no tie at the cut");
  const hybrid = await ask(page, "wind speed", 8);
  assert.deepEqual(hybrid.map(h => h.key), expected.slice(0, 8).map(([key]) => key));
  hybrid.forEach((h, i) => assert.ok(Math.abs(h.score - expected[i][1]) < 1e-12, `${h.key}: ${h.score} vs ${expected[i][1]}`));
  assert.notDeepEqual(hybrid.map(h => h.key), lexical.slice(0, 8), "the vectors changed the order the words gave");
});

test("when the embeddings server is down the words still answer, and the library says so", async t => {
  const { page, ids } = await setup(t);
  const lexical = (await ask(page, "wind speed", 8)).map(h => h.key);
  await configure(page, ids);
  await page.evaluate(() => { embedDown = true; });
  assert.deepEqual((await ask(page, "wind speed", 8)).map(h => h.key), lexical);
  assert.match(await page.evaluate(() => libraryStatus.error), /^Embeddings are not available, so words alone ranked this: 500: down/);
});

test("changing the model drops the vectors, and a saved conversation is embedded when it is saved", async t => {
  const { page, ids } = await setup(t);
  await configure(page, ids);
  await page.locator("#gear").click();
  await page.locator("#embedModel").fill("other-model");
  await page.locator("#embedModel").dispatchEvent("change");
  await page.waitForFunction(() => dbRun("libraryIndex", "readonly", s => s.getAllKeys(IDBKeyRange.bound("vec:", "vec:\uffff"))).then(k => k.length === 0), null, { timeout: 5000 });
  await page.locator("#btnEmbedAll").click();
  await page.waitForFunction(() => /^Embedded 30 of 30/.test(document.getElementById("embedStatus").textContent));
  assert.equal(await page.evaluate(() => embedRequests.at(-1).body.model), "other-model");
  await page.locator("#btnBack").click();
  await page.evaluate(async () => {
    workspace.id = "w9"; workspace.sources = [{ id: "n", ref: "S1", title: "Quokkas", kind: "article", text: "Quokkas live on Rottnest Island.", status: "ready" }];
    await saveConversation(); await libraryFlush();
  });
  await page.waitForFunction(() => dbRun("libraryIndex", "readonly", s => s.get("vec:w9:n")).then(Boolean), null, { timeout: 8000 });
});
