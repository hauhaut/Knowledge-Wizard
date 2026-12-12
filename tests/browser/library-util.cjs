// Shared by the library tests: the thirty fixture sources as ten saved workspaces, and helpers that fill and ask the library.
const corpus = require("../fixtures/library/corpus.cjs");

const DAY = 86400000;
// Ten workspaces of three sources, in the shape saveConversation stores them; workspace n was last saved at base + n days
const makeEntries = base => Array.from({ length: 10 }, (_, n) => {
  const group = corpus.slice(n * 3, n * 3 + 3);
  return { id: "ws-" + n, title: group[0].title, updated: base + n * DAY, model: "m", count: 3, revision: 1,
    sources: group.map((s, i) => ({ id: s.id, ref: "S" + (i + 1), title: s.title, url: s.url, kind: s.kind, site: s.site, text: s.text, status: "ready" })),
    turns: [], messages: [], copyLog: [], attachments: [] };
});

const seed = (page, list) => page.evaluate(async list => { for (const entry of list) await storeHistory("put", entry); await libraryOpen(); await libraryRebuild(); }, list);
const ask = (page, text, k = 50, opts) => page.evaluate(([text, k, opts]) => libraryQuery(text, k, opts), [text, k, opts]);
const sources = hits => [...new Set(hits.map(h => h.sourceId))];

module.exports = { DAY, makeEntries, seed, ask, sources };
