// Downloads of sources by address (extract.js downloadSource, pdfExtract). A server decides how much it sends and how long it takes, so
// a body is read through to a cap of its kind and an automated read (research, digests) ends after a time limit, while the pages,
// PDFs and recordings the README lists still read.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const MiB = 2 ** 20;
// A body of `chunks` mebibytes sent one at a time, as a server streams it, with a count of what the reader pulled
function stream(chunks, fill = 120) {
  const chunk = new Uint8Array(MiB).fill(fill), seen = { pulled: 0, cancelled: false };
  let left = chunks;
  return { seen, body: new ReadableStream({ pull(c) { if (!left--) return c.close(); seen.pulled += MiB; c.enqueue(chunk); }, cancel() { seen.cancelled = true; } }, { highWaterMark: 0 }) };
}
const served = (body, type, length) => (url, options) => Object.defineProperty(new Response(body, { headers: { "content-type": type, ...(length && { "content-length": String(length) }) } }), "url", { value: url });

// README: "The default text budget is 1,000,000 characters per source", cut after the download. A server that sends a hundred and more
// megabytes must not have them all held first.
test("a page that goes on sending is read only up to a cap, and its text is still cut at the character budget", async () => {
  for (const automated of [true, false]) {
    const { seen, body } = stream(120);
    const h = panel({ stored: { rememberHistory: false }, route: served(body, "text/plain") });
    await h.run("loadCfg()");
    const got = await h.run(`fetchSource("https://big.example/log.txt", new AbortController().signal, ${automated}).then(p => JSON.stringify({ kept: p.text.length, starts: p.text.slice(0, 3) }), e => e.message)`);
    assert.deepEqual(JSON.parse(got), { kept: 1000000, starts: "xxx" });
    assert.ok(seen.pulled < 100 * MiB, `pulled ${seen.pulled / MiB} MiB of 120`);
    assert.equal(seen.cancelled, true, "the rest is left unsent");
  }
});

// A page names its video's caption file, whose server sends what it likes: the file is read through the same cap as a page
test("a caption file that goes on sending is read only up to the cap of a page, and the page stays readable", async () => {
  const { seen, body } = stream(120);
  const h = panel({ stored: { rememberHistory: false }, route: served(body, "text/vtt") });
  await h.run("loadCfg()");
  h.chrome.scripting.executeScript = async () => [{ result: { ok: true, duration: 10, tracks: [{ label: "English", lang: "en", kind: "subtitles", src: "https://cdn.example/subs/en.vtt", cues: null }] } }];
  const text = await h.run(`withVideoCaptions({ id: 202, url: "https://news.example/story", title: "Tides" }, { kind: "article", url: "https://news.example/story", title: "Tides", text: "Page text." }, new AbortController().signal).then(p => p.text)`);
  assert.equal(text, "Page text.");
  assert.ok(seen.pulled < 100 * MiB, `pulled ${seen.pulled / MiB} MiB of 120`);
  assert.equal(seen.cancelled, true, "the rest is left unsent");
});

// A PDF, an image or a recording cannot be read in part: past a size no real one of its kind reaches, it is refused, before it is held
// whole when the server says its length, and once the cap is passed when it does not
test("a PDF, an image or a recording past its size cap is refused without being held whole", async () => {
  const declared = { "https://papers.example/huge.pdf": ["application/pdf", 300 * MiB], "https://img.example/huge.png": ["image/png", 300 * MiB], "https://talks.example/huge.mp3": ["audio/mpeg", 3000 * MiB] };
  for (const [url, [type, length]] of Object.entries(declared)) {
    const { seen, body } = stream(1);
    const h = panel({ stored: { rememberHistory: false }, route: served(body, type, length) });
    await h.run("loadCfg()");
    assert.match(await h.run(`fetchSource(${JSON.stringify(url)}, new AbortController().signal).then(() => "read", e => e.message)`), /larger than \d+ MB/, url);
    assert.equal(seen.pulled, 0, url + ": refused on its declared length");
  }
  const { seen, body } = stream(300);
  const h = panel({ stored: { rememberHistory: false }, route: served(body, "application/pdf") });
  await h.run("loadCfg()");
  assert.match(await h.run(`fetchSource("https://papers.example/endless.pdf", new AbortController().signal, true).then(() => "read", e => e.message)`), /larger than \d+ MB/);
  assert.ok(seen.pulled < 300 * MiB && seen.cancelled, "no length given: refused once past the cap");
});

// A feed is told from a page by its root element, after the XML declaration, comments and doctype that may stand before it. The server
// picks the body, and the panel cannot stop a check that runs on the page's thread: a few hundred bytes of such items once held it for
// 49 seconds (274 bytes) and would have for days (400). The feed fixtures still read as feeds and the page fixtures as pages.
test("telling a feed from a page is quick on a body built to slow it, and the fixtures read as before", async () => {
  const { readFileSync, readdirSync } = require("node:fs"), { resolve } = require("node:path");
  const read = async (body, type) => {
    const h = panel({ stored: { rememberHistory: false }, route: url => Object.defineProperty(new Response(body, { headers: { "content-type": type } }), "url", { value: url }) });
    h.run("parsePageHtml = () => ({}); extractFromDocument = () => ({ kind: 'article', text: 'x'.repeat(300) })"); // node has no HTML parser
    const started = performance.now(), kind = await h.run(`downloadSource("https://feeds.example/x", new AbortController().signal, true).then(s => s.kind)`);
    return { kind, ms: performance.now() - started };
  };
  const text = "<p>" + "Text of the page. ".repeat(40) + "</p>";
  for (const prolog of ["<?a?><!--b-->".repeat(20), "<?a?>".repeat(26), "<!--a-->".repeat(26), "<?a?><!--b-->".repeat(300), "<!DOCTYPE a>".repeat(300), "<!--" + "<?a?>".repeat(600)]) {
    const { kind, ms } = await read(prolog + "!" + text, "text/html");
    assert.equal(kind, "article", prolog.slice(0, 20));
    assert.ok(ms < 1000, `${prolog.length + 1} bytes before the page took ${Math.round(ms)} ms`);
  }
  const fixtures = resolve(__dirname, "../fixtures");
  for (const [folder, kind] of [["feeds", "file"], ["pages", "article"]]) for (const name of readdirSync(resolve(fixtures, folder))) {
    for (const type of ["text/html", ""]) assert.equal((await read(readFileSync(resolve(fixtures, folder, name), "utf8"), type)).kind, kind, `${name} as ${type || "no type"}`);
  }
});

// Research and digests wait for nobody: an automated read that gets no answer ends with a reason; a page the user adds waits until
// it comes or the user presses Stop
test("an automated read ends when the server keeps it waiting; a page added by hand is not timed", async () => {
  const limits = [];
  const h = panel({ stored: { rememberHistory: false }, route: (url, options) => new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason))) });
  await h.run("loadCfg()");
  h.ctx.AbortSignal = { any: signals => AbortSignal.any(signals), timeout: ms => { limits.push(ms); return AbortSignal.timeout(20); } }; // the limit, run short
  const ended = h.run(`fetchSource("https://slow.example/feed", new AbortController().signal, true).then(() => "read", e => e.message)`);
  assert.match(await Promise.race([ended, new Promise(resolve => setTimeout(() => resolve("still waiting"), 2000))]), /slow\.example/);
  assert.equal(limits.length, 1);
  const user = new AbortController(), waiting = h.run("fetchSource")("https://slow.example/page", user.signal).then(() => "read", e => e.name);
  assert.equal(await Promise.race([waiting, new Promise(resolve => setTimeout(() => resolve("still waiting"), 300))]), "still waiting");
  user.abort();
  assert.equal(await waiting, "AbortError", "until Stop");
  assert.equal(limits.length, 1, "no time limit for a page added by hand");
});
