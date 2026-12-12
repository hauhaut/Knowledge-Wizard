const { test } = require("node:test");
const assert = require("node:assert/strict");
const corpus = require("../fixtures/library/corpus.cjs");
const queries = require("../fixtures/library/queries.cjs");

// The retrieval oracle is only worth something if its labels are right. These checks use nothing but the two fixture files.
test("the corpus is thirty distinct sources, each long enough to span several chunks", () => {
  assert.equal(corpus.length, 30);
  assert.equal(new Set(corpus.map(s => s.id)).size, 30);
  assert.equal(new Set(corpus.map(s => s.text)).size, 30);
  for (const s of corpus) assert.ok(s.text.length > 1600 && s.text.length < 4000, `${s.id}: ${s.text.length} characters`);
  assert.deepEqual([...new Set(corpus.map(s => s.kind))].sort(), ["article", "file", "pdf", "video"]);
});

test("the fifteen queries label sources that exist, and each answer phrase occurs in exactly its own source", () => {
  assert.equal(queries.length, 15);
  const ids = new Set(corpus.map(s => s.id));
  for (const { q, relevant } of queries) {
    assert.ok(Object.keys(relevant).length >= 1, q);
    for (const [id, phrase] of Object.entries(relevant)) {
      assert.ok(ids.has(id), `${q}: unknown source ${id}`);
      if (phrase === null) continue;
      assert.deepEqual(corpus.filter(s => s.text.includes(phrase)).map(s => s.id), [id], `${q}: "${phrase}"`);
    }
  }
});

test("some answers sit past the first 1,100 characters, so they are not in the first chunk of their source", () => {
  const late = queries.flatMap(({ relevant }) => Object.entries(relevant).filter(([, phrase]) => phrase).map(([id, phrase]) => corpus.find(s => s.id === id).text.indexOf(phrase)));
  assert.ok(late.filter(at => at > 1100).length >= 8, late.join());
});
