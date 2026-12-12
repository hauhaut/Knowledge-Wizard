const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The real service worker, offscreen document, alarms, notifications and IndexedDB in Chromium. The digest reads a feed from a local
// server (an address typed by hand, so the private-network rule lets it through) and is summarized by a fake model on the same server,
// which answers when `gate` lets it.
const ATOM = readFileSync(resolve(__dirname, "../fixtures/feeds/leafcut-releases.atom"));

async function launch(t) {
  const asked = [];
  let gate = Promise.resolve(), open = () => {};
  const site = createServer(async (req, res) => {
    if (req.url === "/feed.atom") { res.setHeader("Content-Type", "application/atom+xml; charset=utf-8"); return res.end(ATOM); }
    if (req.url === "/v1/chat/completions") {
      const body = []; for await (const part of req) body.push(part);
      asked.push(JSON.parse(Buffer.concat(body)));
      await gate;
      res.setHeader("Content-Type", "text/event-stream");
      return res.end('data: {"choices":[{"delta":{"content":"Version 6 is out [S1]."}}]}\n\ndata: [DONE]\n\n');
    }
    res.writeHead(404).end();
  });
  await new Promise(r => site.listen(0, "127.0.0.1", r));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const origin = `http://127.0.0.1:${site.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: true, followUps: "off" }), origin);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  const id = await panel.evaluate(async feed => {
    await saveCfg({ digests: [{ id: "d1", name: "leafcut releases", urls: [feed], searches: [], every: 1440, at: "07:00", prompt: "Summarize.", target: cfg.selection, localOnly: true, keep: 5, language: "English" }] });
    return "d1";
  }, origin + "/feed.atom");
  const hold = () => { gate = new Promise(r => { open = r; }); };
  return { context, worker, panel, id, asked, hold, release: () => open() };
}
const documents = worker => worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }).then(c => c.length));
// the stored outcome of the digest's last run, once there is one
async function outcome(panel, id) {
  for (let i = 0; i < 300; i++) {
    const last = await panel.evaluate(async id => (await chrome.storage.local.get("digest:" + id))["digest:" + id]?.last, id);
    if (last) return last;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error("the digest did not finish");
}

test("Run now in the extension: the offscreen document reads the feed, the model summarizes it, History has it, a notification says so, and the document goes", async t => {
  const { worker, panel, id, asked } = await launch(t);
  // asked again until the alarm is there: waitForFunction ends on the first call of an async function, whatever it resolves with
  for (let i = 0; !(await panel.evaluate(async () => (await chrome.alarms.getAll()).some(a => a.name === "kw-digest:d1:1440:07:00"))); i++) {
    assert.ok(i < 100, "the digest's alarm was never set");
    await new Promise(r => setTimeout(r, 100));
  }
  // a digest at 07:00 has one alarm, for the next 07:00 on the clock, that does not repeat: the one after it is made when it fires
  const alarm = await panel.evaluate(async () => { const a = (await chrome.alarms.getAll()).find(a => a.name === "kw-digest:d1:1440:07:00"), at = new Date(a.scheduledTime); return { repeats: a.periodInMinutes ?? null, time: [at.getHours(), at.getMinutes(), at.getSeconds()], ahead: a.scheduledTime - Date.now() }; });
  assert.deepEqual([alarm.repeats, alarm.time], [null, [7, 0, 0]]);
  assert.ok(alarm.ahead > 0 && alarm.ahead <= 25 * 3600000, "the next 07:00, within a day (and an hour for a clock change): " + alarm.ahead);
  assert.deepEqual(await panel.evaluate(id => chrome.runtime.sendMessage({ cmd: "digest", op: "run", id }), id), { ok: true });
  const last = await outcome(panel, id);
  assert.deepEqual([last.ok, last.items, last.failures], [true, 10, []]);
  assert.ok(asked[0].messages[1].content.startsWith("[S1] v6.0.0\nFrom: http://127.0.0.1:"), asked[0].messages[1].content.slice(0, 80));
  const saved = await panel.evaluate(id => storeHistory("get", id), last.workspaceId);
  assert.deepEqual([saved.sources.length, saved.turns[0].answer, saved.localOnly], [10, "Version 6 is out [S1].", true]);
  await worker.evaluate(() => new Promise(resolve => { const wait = async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length ? setTimeout(wait, 100) : resolve(); wait(); }));
  assert.equal(await documents(worker), 0, "closed once the digest was done");
  assert.ok(Object.keys(await worker.evaluate(() => chrome.notifications.getAll())).includes("kw-digest:" + last.workspaceId));
  // a second run finds nothing new and asks the model nothing
  await panel.evaluate(id => chrome.runtime.sendMessage({ cmd: "digest", op: "run", id }), id);
  let again;
  for (let i = 0; i < 300 && !(again?.at > last.at); i++) { again = await outcome(panel, id); await new Promise(r => setTimeout(r, 100)); }
  assert.deepEqual([again.ok, again.items], [true, 0]);
  assert.equal(asked.length, 1);
});

test("a digest's alarm fires in the extension: the digest runs, and the next alarm is for the next 07:00 on the clock", async t => {
  const { panel, id } = await launch(t);
  const alarm = () => panel.evaluate(async () => { const a = (await chrome.alarms.getAll()).find(a => a.name === "kw-digest:d1:1440:07:00"); return a && { repeats: a.periodInMinutes ?? null, at: [new Date(a.scheduledTime).getHours(), new Date(a.scheduledTime).getMinutes()], ahead: a.scheduledTime - Date.now() }; });
  for (let i = 0; !(await alarm()); i++) { assert.ok(i < 100, "the digest's alarm was never set"); await new Promise(r => setTimeout(r, 100)); }
  // the alarm is replaced by one with the same name that fires in a moment
  await panel.evaluate(() => chrome.alarms.create("kw-digest:d1:1440:07:00", { when: Date.now() + 1500 }));
  assert.equal((await outcome(panel, id)).ok, true, "the alarm ran the digest");
  let next;
  for (let i = 0; i < 50 && !((next = await alarm())?.ahead > 60000); i++) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual([next?.repeats, next?.at], [null, [7, 0]], "and made the next one: not repeating, at 07:00 on the clock");
});

test("the recorder and a digest share the one offscreen document: whichever finishes last closes it", async t => {
  const { worker, panel, id, hold, release, asked } = await launch(t);
  // the recorder lets go while a digest runs: the document stays until the digest is done
  hold();
  await panel.evaluate(id => chrome.runtime.sendMessage({ cmd: "digest", op: "run", id }), id);
  for (let i = 0; !asked.length && i < 100; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(await documents(worker), 1);
  assert.deepEqual(await panel.evaluate(() => chrome.runtime.sendMessage({ cmd: "recorder", op: "close" })), { ok: true });
  assert.equal(await documents(worker), 1, "the running digest kept it");
  release();
  await outcome(panel, id);
  await worker.evaluate(() => new Promise(resolve => { const wait = async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length ? setTimeout(wait, 100) : resolve(); wait(); }));
  assert.equal(await documents(worker), 0);

  // a recording starts while a digest runs and Chrome refuses it (this stream id is made up): nothing records, so the document goes with the digest
  await panel.evaluate(id => chrome.storage.local.remove("digest:" + id), id);
  hold();
  asked.length = 0;
  await panel.evaluate(id => chrome.runtime.sendMessage({ cmd: "digest", op: "run", id }), id);
  for (let i = 0; !asked.length && i < 100; i++) await new Promise(r => setTimeout(r, 100));
  const started = await panel.evaluate(() => chrome.runtime.sendMessage({ target: "offscreen", op: "start", streamId: "not-a-stream" }));
  assert.equal(typeof started.error, "string", "offscreen.js answered the start (this stream id is made up)");
  release();
  await outcome(panel, id);
  for (let i = 0; i < 50 && await documents(worker); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(await documents(worker), 0, "a start that was refused held nothing");
});
