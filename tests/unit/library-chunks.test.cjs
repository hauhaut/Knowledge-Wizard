const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const corpus = require("../fixtures/library/corpus.cjs");

const h = panel();
// The chunk records libraryWrite stores for one document, with the database and the index stubbed out. The stub keeps the
// library's change count as a store would, so each write finds the count this view last saw (library.js libraryBump).
h.run("libraryIndex = { has: () => false, discard() {}, addAll() {} }");
let count = 0;
async function chunks(text) {
  const records = [];
  h.ctx.dbRun = async (names, mode, fn) => { fn({ delete() {}, put: record => records.push(record) }, { get: () => ({ result: { n: count }, set onsuccess(done) { done(); } }), put: rev => { count = rev.n; } }); };
  await h.ctx.libraryWrite([], [{ doc: "d", workspaceId: "w", sourceId: "s", kind: "article", title: "T", url: "", site: "", text, saved: 0, content: "c", sig: "g" }]);
  return records.map(r => ({ at: r.at, length: r.length, text: r.text }));
}
const lengths = async text => (await chunks(text)).map(c => c.length);
const term = word => h.ctx.libraryTerm(word);

// Expected cuts are worked out by hand from the rule: a chunk is at most 1,500 characters and ends at the last paragraph break of
// its window if that break is past 500 characters, else at the last line break, sentence end or space past 500, else at 1,500.
test("chunks end at paragraph breaks and tile the text", async () => {
  // five paragraphs of 598 characters and a blank line, 600 each. Window 0-1500 has breaks at 600 and 1200; window 1200-2700 at 1800 and 2400.
  assert.deepEqual(await lengths(("a".repeat(598) + "\n\n").repeat(5)), [1200, 1200, 600]);
});

test("a paragraph longer than a chunk is cut at a sentence end", async () => {
  // forty sentences of 100 characters, no line breaks: the 15th ends exactly at 1,500
  assert.deepEqual(await lengths(("x".repeat(98) + ". ").repeat(40)), [1500, 1500, 1000]);
});

test("text without any break is cut every 1,500 characters, and short or empty text is one chunk or none", async () => {
  assert.deepEqual(await lengths("a".repeat(3200)), [1500, 1500, 200]);
  assert.deepEqual(await chunks("short"), [{ at: 0, length: 5, text: "short" }]);
  assert.deepEqual(await chunks(""), []);
});

test("a break in the first third of the window is not used, and a line break past it ends the chunk", async () => {
  // 399 characters, a line break at 400, then 1,400 of "word ": the break is before the 500 floor, so the cut falls on the last space at 1,500
  const text = "b".repeat(399) + "\n" + "word ".repeat(280);
  assert.deepEqual((await lengths(text)).slice(0, 2), [1500, 300]);
  // lines of 800 characters: the break at 800 is past the floor and the next one is outside the window, so each chunk is one line
  assert.deepEqual(await lengths(("c".repeat(799) + "\n").repeat(3)), [800, 800, 800]);
});

test("every corpus text is tiled exactly, in pieces of 501 to 1,500 characters but the last", async () => {
  for (const { id, text } of corpus) {
    const parts = await chunks(text);
    assert.equal(parts.map(c => c.text).join(""), text, id);
    parts.forEach((c, i) => {
      assert.equal(c.at, i ? parts[i - 1].at + parts[i - 1].length : 0, id);
      assert.ok(c.length <= 1500 && (i === parts.length - 1 || c.length > 500), `${id} chunk ${i}: ${c.length}`);
    });
    assert.ok(parts.length >= 2, id);
  }
});

// libraryTerm runs on indexed words and on query words alike, so a word and its inflections must meet in one term
test("plurals and verb endings meet in one term, and stop words are dropped", () => {
  assert.equal(term("Kilns"), term("kiln"));
  assert.equal(term("feeding"), term("feeds"));
  assert.equal(term("processes"), term("process"));
  assert.equal(term("studies"), term("study"));
  assert.equal(term("devices"), term("device"));
  assert.equal(term("Café"), term("cafe"));
  assert.equal(term("class"), "class");
  assert.equal(term("the"), null);
  assert.equal(term("how"), null);
  assert.equal(term("250000"), "250000");
});
