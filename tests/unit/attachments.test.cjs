// Attached files (extract.js readAttachment). A file is as large as the user's disk allows, and reading one whole takes that much memory:
// each kind is read up to the size a download of that kind is (README: "A page or text file is read up to 32 MB, a PDF up to 256 MB, an
// image up to 32 MB and a recording up to 1 GB"). A text file past its size gives its beginning and says so; the others, which cannot be
// read in part, are refused before a byte of them is read.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const MiB = 2 ** 20;
// a file of `size` bytes of which nothing may be read whole: reading it whole throws
const huge = (name, type, size, head = "") => ({ name, type, size, text: async () => { throw new Error("read whole"); }, arrayBuffer: async () => { throw new Error("read whole"); },
  stream: () => { throw new Error("read whole"); }, slice: (from, to) => { huge.sliced.push([name, from, to]); return new Blob([head]); } });
huge.sliced = [];

test("an attached PDF, image or recording past the size a download of its kind is read to is refused before it is read", async () => {
  const h = panel({ stored: { rememberHistory: false } });
  await h.run("loadCfg()");
  for (const [name, type, mib, message] of [
    ["scans.pdf", "application/pdf", 300, "scans.pdf is 300 MB; Knowledge Wizard reads PDFs up to 256 MB."],
    ["poster.png", "image/png", 40, "poster.png is 40 MB; Knowledge Wizard reads images up to 32 MB."],
    ["lecture.mp4", "video/mp4", 1500, "lecture.mp4 is 1500 MB; Knowledge Wizard reads recordings up to 1024 MB."],
  ]) {
    h.ctx.file = huge(name, type, mib * MiB);
    assert.equal(await h.run(`readAttachment(file, new AbortController().signal).then(() => "read", e => e.message)`), message);
  }
});

test("an attached text file past 32 MB gives its first 32 MB and says how much of it that is", async () => {
  const h = panel({ stored: { rememberHistory: false } });
  await h.run("loadCfg()");
  huge.sliced.length = 0;
  h.ctx.file = huge("server.log", "text/plain", 2048 * MiB, "first line\nsecond line\n");
  const got = JSON.parse(await h.run(`readAttachment(file, new AbortController().signal).then(s => JSON.stringify({ text: s.text, notes: s.readNotes }), e => JSON.stringify({ error: e.message }))`));
  assert.deepEqual(got, { text: "first line\nsecond line\n", notes: ["only the first 32 MB of 2048 MB read"] });
  assert.deepEqual(huge.sliced.at(-1), ["server.log", 0, 32 * MiB], "the beginning only");
});

test("a text file within the size is read whole, with no note", async () => {
  const h = panel({ stored: { rememberHistory: false } });
  await h.run("loadCfg()");
  h.ctx.file = new File(["notes"], "notes.txt");
  assert.deepEqual(JSON.parse(await h.run(`readAttachment(file, new AbortController().signal).then(JSON.stringify)`)), { text: "notes" });
});
