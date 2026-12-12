// How much memory a large download takes (extract.js readBody). README: "a recording up to 1 GB". A download is read in parts so that it
// can be cut at its cap; held as those parts and then joined into one copy, a recording of 1 GB took 2 GB and more at the peak. The
// measure is the process's peak resident size (getrusage), which only rises: this file holds this one test so nothing before it sets it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const MiB = 2 ** 20, SIZE = 256 * MiB;

test("a large recording downloaded by its address takes about one copy of itself in memory at the peak", async () => {
  let sent = 0;
  // 64 KiB parts of distinct bytes, as a browser hands a download over
  const body = new ReadableStream({ pull(c) { if (sent >= SIZE) return c.close(); c.enqueue(new Uint8Array(64 * 1024).fill(sent / 65536 & 255)); sent += 64 * 1024; } }, { highWaterMark: 0 });
  const h = panel({ stored: { rememberHistory: false }, route: url => Object.defineProperty(new Response(body, { headers: { "content-type": "video/webm" } }), "url", { value: url }) });
  await h.run("loadCfg()");
  let received;
  h.ctx.transcribeMedia = async blob => { received = blob; return { kind: "video", text: "words" }; }; // the browser's audio decoder, which node does not have
  const before = Math.max(process.resourceUsage().maxRSS * 1024, process.memoryUsage().rss);
  await h.run(`downloadSource("https://talks.example/keynote.webm", new AbortController().signal)`);
  const peak = process.resourceUsage().maxRSS * 1024 - before;
  assert.equal(received.size, SIZE, "the whole recording");
  assert.equal((await received.slice(SIZE - 1).bytes())[0], (SIZE - 65536) / 65536 & 255, "its last byte as sent");
  assert.ok(peak < 1.5 * SIZE, `peak ${Math.round(peak / MiB)} MiB for a ${SIZE / MiB} MiB recording`);
});
