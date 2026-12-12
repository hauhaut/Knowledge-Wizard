"use strict";

// ---------- library ----------
// Everything the user has saved, searchable: the text of every source of a saved workspace, each workspace's summaries and
// answers, every note and every highlight. Each is a document, cut into chunks of about 1,500 characters. The chunks (their
// text, and where in the document they came from) live in the library store. MiniSearch ranks them, and its index is a cache of
// that store, saved in libraryIndex: a missing or out-of-date cache is rebuilt, from the chunks when they are intact and from
// the saved workspaces when not. Documents are named "<workspace>:<source>", "<workspace>:chat", "note:<id>", "highlight:<id>".
const LIBRARY_CHUNK = 1500;
const LIBRARY_VERSION = 2; // changes with the chunking, the engine options or what counts as private (2: libraryFlag): an index made under other rules is rebuilt
const LIBRARY_SKIP = new Set(["library", "notes"]); // views into the library itself: indexing them would store the same passages again
const LIBRARY_SLICE = 2000; // index terms saved per slice: about 12 ms of work each for a library of 1,000 sources (perf-library.cjs)
const LIBRARY_STOP = new Set(("a about after all also am an and any are as at be because been before being between both but by can could did do does " +
  "for from had has have he her his how i if in into is it its just me more most my no nor not of on or our out over she should so some such than that the " +
  "their them then there these they this those to too under up us was we were what when where which who whom why will with would you your").split(" "));

// Words as the index keeps them: lower case, no accents, no stop words, and without plural and -ing/-ed endings, so that a query
// for "feeding starters" finds "feed a starter". Indexed text and queries both pass through here.
const LIBRARY_ENDING = /ies$|(?<=ss|x|z|ch|sh)es$|(?<![su])s$|ing$|ed$/;
function libraryTerm(word) {
  let term = word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  if (LIBRARY_STOP.has(term)) return null;
  for (let more = true; more && term.length > 4;) {
    const next = term.replace(LIBRARY_ENDING, ending => (ending === "ies" ? "y" : ""));
    more = next !== term; term = next;
  }
  return term;
}
const LIBRARY_ENGINE = {
  idField: "key", fields: ["title", "text"], storeFields: ["doc", "at", "length"], processTerm: libraryTerm,
  // a typo in a long word still finds it; shorter words stay exact, where one letter away is usually another word (witness, fitness)
  searchOptions: { boost: { title: 2 }, prefix: term => term.length > 3, fuzzy: term => (term.length > 7 ? 1 : false) },
};

let libraryIndex, libraryDocs = new Map(), libraryRev = 0, libraryReady = null, libraryDirty = false, libraryQueue = Promise.resolve();
let libraryTimer, libraryPersistTimer;
// workspace id -> whether it is Local only, as last saved. Kept in libraryIndex as "ws:<id>" and not removed with the workspace,
// so its notes stay as private as it was (libraryPrivate)
let libraryFlags = new Map();
const libraryPending = new Map();
const libraryStatus = { phase: "", done: 0, total: 0, error: "", listener: null };
const libraryNote = patch => { Object.assign(libraryStatus, patch); libraryStatus.listener?.(); };
const libraryLock = job => (libraryQueue = libraryQueue.catch(() => {}).then(job));
const libraryYield = () => new Promise(resolve => setTimeout(resolve)); // the panel takes input between the slices of a long job
const libraryKey = (doc, i) => doc + "#" + String(i).padStart(4, "0");
const libraryHost = url => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
// summary: the first line of a source's saved summary (consumed by: libtools.js search hits)
const libraryMeta = d => ({ workspaceId: d.workspaceId, sourceId: d.sourceId, kind: d.kind, title: d.title, url: d.url, site: d.site, saved: d.saved, content: d.content, sig: d.sig, summary: d.summary });

// The index, ready to search. libraryRev counts changes to the library store; the saved index says which count it was made at.
// Loading and indexing yield to the panel as they go (libraryPersist), and the index is in place only once it is whole. The side
// panel and an expanded tab each keep an index: one whose count another view has moved on since is made again from the store.
async function libraryOpen() {
  libraryReady ||= (async () => {
    await loadScript("../../vendor/minisearch.js");
    const [main, rev] = await dbRun("libraryIndex", "readonly", s => [s.get("main"), s.get("rev")]);
    if (rev?.v !== LIBRARY_VERSION) await libraryRebuild();
    else if (main?.n === rev.n && main.parts) {
      // MiniSearch.loadJS, a saved slice per task: loadJS in one go held the panel 0.4 s for 1,000 sources, and loadJSAsync, which
      // waits a timer turn after every thousand terms, took 3.8 s to finish
      const index = MiniSearch.loadJS({ ...JSON.parse(main.head), index: [] }, LIBRARY_ENGINE);
      for (const part of main.parts) {
        await libraryYield();
        for (const [term, data] of JSON.parse(part)) index._index.set(term, new Map(Object.entries(data).map(([field, docs]) => [parseInt(field, 10), new Map(Object.entries(docs).map(([id, n]) => [parseInt(id, 10), n]))])));
      }
      libraryIndex = index; libraryDocs = new Map(main.docs); libraryRev = rev.n;
      libraryFlags = new Map((await dbRun("libraryIndex", "readonly", s => s.getAll(IDBKeyRange.bound("ws:", "ws:\uffff")))).map(r => [r.id.slice(3), r.localOnly]));
    } else await libraryFromStore(); // out of date (the panel closed before it was saved), or saved whole by an earlier version
    // workspaces indexed before their Local-only choice was kept here: read once from their saved entries
    for (const id of new Set([...libraryDocs.values()].map(d => d.workspaceId).filter(id => id && !libraryFlags.has(id)))) {
      const entry = await storeHistory("get", id);
      if (entry) await libraryFlag(entry);
    }
    await libraryLock(librarySyncExtras);
  })().catch(e => { libraryReady = null; throw e; });
  await libraryReady;
  // checked again under the lock: a change this view is making moves the count before this view's index has it
  const counted = () => dbRun("libraryIndex", "readonly", s => s.get("rev")).then(rev => rev?.n === libraryRev);
  if (!await counted()) await libraryLock(async () => { if (!await counted()) await libraryFromStore(); });
}

// This view's index and Local-only flags made again from the chunk store, as of one moment, and saved soon after
async function libraryFromStore() {
  const [chunks, rev, flags] = await dbRun(["library", "libraryIndex"], "readonly", (store, meta) => [store.getAll(), meta.get("rev"), meta.getAll(IDBKeyRange.bound("ws:", "ws:\uffff"))]);
  const index = new MiniSearch(LIBRARY_ENGINE), docs = new Map();
  await index.addAllAsync(chunks, { chunkSize: 100 });
  for (const c of chunks) (docs.get(c.doc) || docs.set(c.doc, { ...libraryMeta(c), n: 0 }).get(c.doc)).n++;
  libraryIndex = index; libraryDocs = docs; libraryRev = rev.n; libraryFlags = new Map(flags.map(r => [r.id.slice(3), r.localOnly]));
  libraryVectors = null; libraryDirty = true;
  libraryPersistSoon();
}

// Counts one change to the library, in the transaction that makes it. current(false): another view changed the library since this
// view last read it, so this view's index is missing that change.
function libraryBump(meta, current) {
  const rev = meta.get("rev");
  rev.onsuccess = () => {
    current((rev.result?.n || 0) === libraryRev);
    meta.put({ id: "rev", n: (libraryRev = (rev.result?.n || 0) + 1), v: rev.result ? rev.result.v : LIBRARY_VERSION });
  };
}

// Removes the documents named in removed and adds those in added ({ doc, text, ...libraryMeta }): chunks first, then the index.
// A chunk is at most LIBRARY_CHUNK characters and the chunks tile the text. It ends at the last paragraph break of its window if
// that is past a third of the window, else at the last line break, sentence end or space past it, else it is cut short.
async function libraryWrite(removed, added) {
  const keys = removed.flatMap(doc => Array.from({ length: libraryDocs.get(doc).n }, (_, i) => libraryKey(doc, i)));
  const parts = added.map(d => {
    const chunks = [];
    for (let at = 0; at < d.text.length;) {
      let end = Math.min(at + LIBRARY_CHUNK, d.text.length);
      if (end < d.text.length) {
        const window = d.text.slice(at, end);
        const cut = [/\n\s*\n/g, /\n/g, /[.!?]["')\]]?\s/g, /\s/g].map(pattern => { let last = -1; for (const m of window.matchAll(pattern)) last = m.index + m[0].length; return last; }).find(last => last > LIBRARY_CHUNK / 3);
        if (cut) end = at + cut;
      }
      chunks.push({ at, length: end - at });
      at = end;
    }
    return [d, chunks];
  });
  const records = parts.flatMap(([d, chunks]) => chunks.map((c, i) => ({ key: libraryKey(d.doc, i), doc: d.doc, i, at: c.at, length: c.length, text: d.text.slice(c.at, c.at + c.length), ...libraryMeta(d) })));
  if (!keys.length && !records.length) return;
  let current;
  await dbRun(["library", "libraryIndex"], "readwrite", (chunks, meta) => {
    keys.forEach(key => chunks.delete(key));
    removed.forEach(doc => meta.delete("vec:" + doc)); // vectors made from text that is gone
    records.forEach(record => chunks.put(record));
    libraryBump(meta, ok => (current = ok));
  });
  if (!current) return libraryFromStore(); // the store has this change and another view's
  keys.forEach(key => libraryIndex.has(key) && libraryIndex.discard(key));
  removed.forEach(doc => libraryDocs.delete(doc));
  if (removed.length) libraryVectors = null; // read again from the store at the next query
  libraryIndex.addAll(records);
  for (const [d, chunks] of parts) libraryDocs.set(d.doc, { ...libraryMeta(d), n: chunks.length });
  libraryDirty = true;
}

// Brings what the library holds for one owner (have: [doc, meta] pairs) in line with what it has now (want: documents)
async function libraryReconcile(have, want) {
  for (const d of want) { d.content = fnv(d.text) + "." + d.text.length; d.sig = d.content + "." + fnv([d.title, d.url, d.kind, d.site, ...(d.summary ? [d.summary] : [])].join("\0")); }
  const wanted = new Map(want.map(d => [d.doc, d]));
  await libraryWrite(have.filter(([doc, h]) => wanted.get(doc)?.sig !== h.sig).map(([doc]) => doc), want.filter(d => libraryDocs.get(d.doc)?.sig !== d.sig));
}

// The documents of one saved workspace: each source with text, and one for what was said about them
async function libraryUpdateEntry(entry) {
  const said = [...entry.sources.filter(s => s.summary).map(s => `## [${s.ref}] ${s.title}\n\n${s.summary}`), ...(entry.turns || []).map(t => `**Q: ${t.question}**\n\n${t.answer}`)];
  const want = entry.sources.filter(s => s.text?.trim() && !LIBRARY_SKIP.has(s.kind)).map(s => ({ doc: entry.id + ":" + s.id, workspaceId: entry.id, sourceId: s.id, kind: s.kind || "article",
    title: s.title || s.name || "Untitled", url: s.url || "", site: s.site || libraryHost(s.url), text: s.text, saved: entry.updated,
    summary: s.summary?.split("\n").map(line => line.replace(/\*\*|^[#>\s-]+/g, "").trim()).find(Boolean)?.slice(0, 200) }));
  if (said.length) want.push({ doc: entry.id + ":chat", workspaceId: entry.id, sourceId: "", kind: "conversation", title: entry.title, url: "", site: "", text: said.join("\n\n"), saved: entry.updated });
  await libraryFlag(entry);
  await libraryReconcile([...libraryDocs].filter(([doc]) => doc.startsWith(entry.id + ":")), want);
}

// Records whether a saved workspace is Local only, when that changed: by its switch, or because it holds what one saved (its
// answers made from it, llm.js holdsPrivate), so neither reaches a cloud model through the library. The change is counted, so
// that another open view reads the flags again before its next search.
async function libraryFlag(entry) {
  const local = !!entry.localOnly || !!entry.heldPrivate || holdsPrivate(entry.sources, entry.turns);
  if (libraryFlags.get(entry.id) === local) return;
  libraryFlags.set(entry.id, local);
  let current;
  await dbRun("libraryIndex", "readwrite", s => { s.put({ id: "ws:" + entry.id, localOnly: local }); libraryBump(s, ok => (current = ok)); });
  if (!current) return libraryFromStore();
  libraryDirty = true; // the saved index is made at the new count
  libraryPersistSoon();
}

// Notes and highlights are saved apart from any workspace; the library follows them
async function librarySyncExtras() {
  const [notes, highlights] = await dbRun(["notes", "highlights"], "readonly", (n, h) => [n.getAll(), h.getAll()]);
  await libraryReconcile([...libraryDocs].filter(([doc]) => /^(note|highlight):/.test(doc)), [
    ...notes.map(n => ({ doc: "note:" + n.id, workspaceId: n.workspaceId || "", sourceId: "", kind: "note", title: n.title, url: n.url || "", site: libraryHost(n.url), text: n.md, saved: n.updated })),
    ...highlights.map(h => ({ doc: "highlight:" + h.id, workspaceId: "", sourceId: "", kind: "highlight", title: h.title || h.url, url: h.url, site: libraryHost(h.url), text: h.selector.exact, saved: h.created })),
  ]);
}

// What changed in a note or highlight is searchable as soon as this has run
async function libraryAfterChange() {
  await libraryOpen();
  await libraryLock(librarySyncExtras);
  libraryPersistSoon();
}

// A saved conversation reaches the library a moment after it is saved, so typing in a draft does not re-read the sources
function libraryUpdateSoon(entry) {
  libraryPending.set(entry.id, entry);
  clearTimeout(libraryTimer);
  libraryTimer = setTimeout(() => libraryFlush().catch(e => libraryNote({ error: e.message })), 1500);
}

// Adds what is waiting. Flushes run one after another and each returns when its own is done, so a search that flushes first sees
// every conversation saved before it.
let libraryFlushing = Promise.resolve();
function libraryFlush() {
  clearTimeout(libraryTimer);
  const entries = [...libraryPending.values()];
  libraryPending.clear();
  return (libraryFlushing = libraryFlushing.catch(() => {}).then(async () => {
    if (!entries.length) { await libraryQueue.catch(() => {}); return; } // a rebuild or a forget that is running finishes first
    await libraryOpen();
    await libraryLock(async () => { for (const entry of entries) await libraryUpdateEntry(entry); });
    libraryPersistSoon();
    if (cfg.libraryEmbeddings && libraryEmbedConnection()) libraryEmbedMissing().catch(e => libraryNote({ error: "Could not embed what was saved: " + e.message }));
  }));
}

// A deleted workspace's update that is still waiting goes with it, and one already under way finishes before its documents are removed
const libraryForget = async workspaceId => {
  libraryPending.delete(workspaceId);
  await libraryFlushing.catch(() => {});
  await libraryOpen(); await libraryLock(() => libraryReconcile([...libraryDocs].filter(([doc]) => doc.startsWith(workspaceId + ":")), [])); libraryPersistSoon();
};

// soon after the last change: a panel closed before the index is saved indexes the whole library again at its next start
function libraryPersistSoon() {
  clearTimeout(libraryPersistTimer);
  libraryPersistTimer = setTimeout(() => libraryPersist().catch(e => libraryNote({ error: e.message })), 5000);
}
// when the panel is hidden: update the library and save the index (best effort; there is nobody left to tell if it fails, and the next start rebuilds)
window.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") libraryFlush().then(libraryPersist).catch(() => {}); });

// Saves the index as MiniSearch's toJSON writes it (serialization version 2): a head, and the terms in slices of LIBRARY_SLICE
// made one task at a time. toJSON and JSON.stringify of a library of 1,000 sources held the panel 0.67 s in one go. Under the lock
// no document is added or discarded half way; the terms are listed before the first slice because a search removes a discarded
// document's entries as it meets them, and the walk over MiniSearch's tree would not survive a branch going.
function libraryPersist() {
  clearTimeout(libraryPersistTimer);
  return libraryLock(async () => {
    if (!libraryDirty || !libraryIndex) return;
    libraryDirty = false;
    const ix = libraryIndex, n = libraryRev, docs = [...libraryDocs], terms = [...ix._index], parts = [];
    const head = JSON.stringify({ documentCount: ix._documentCount, nextId: ix._nextId, documentIds: Object.fromEntries(ix._documentIds), fieldIds: ix._fieldIds,
      fieldLength: Object.fromEntries(ix._fieldLength), averageFieldLength: ix._avgFieldLength, storedFields: Object.fromEntries(ix._storedFields), dirtCount: ix._dirtCount, serializationVersion: 2 });
    for (let i = 0; i < terms.length; i += LIBRARY_SLICE) {
      await libraryYield();
      parts.push(JSON.stringify(terms.slice(i, i + LIBRARY_SLICE).map(([term, fields]) => [term, Object.fromEntries([...fields].map(([id, freqs]) => [id, Object.fromEntries(freqs)]))])));
    }
    // saved only while no other view has changed the library since: an index that misses a change must not pass for current
    await dbRun("libraryIndex", "readwrite", s => { const rev = s.get("rev"); rev.onsuccess = () => { if (rev.result?.n === n) s.put({ id: "main", n, head, parts, docs }); }; });
  });
}

// Drops the library and the index and makes both again from the saved workspaces, notes and highlights, then saves the index
function libraryRebuild() {
  return libraryLock(async () => {
    await loadScript("../../vendor/minisearch.js");
    libraryIndex = new MiniSearch(LIBRARY_ENGINE); libraryDocs = new Map(); libraryRev = 0; libraryFlags = new Map();
    await dbRun(["library", "libraryIndex"], "readwrite", (chunks, meta) => { chunks.clear(); meta.clear(); meta.put({ id: "rev", n: 0, v: 0 }); }); // v 0: not usable if this stops half way
    const ids = (await storeHistory("getAll")).map(e => e.id);
    libraryNote({ phase: "Indexing", done: 0, total: ids.length, error: "" });
    for (const id of ids) {
      const entry = await storeHistory("get", id); // deleted since the list was read: nothing to index
      if (entry) await libraryUpdateEntry(entry);
      libraryNote({ done: libraryStatus.done + 1 });
    }
    await librarySyncExtras();
    // usable from now on; the count stays as stored, which a write from another view during the rebuild may have moved on
    await dbRun("libraryIndex", "readwrite", s => { const rev = s.get("rev"); rev.onsuccess = () => s.put({ ...rev.result, v: LIBRARY_VERSION }); });
    libraryDirty = true;
    libraryNote({ phase: "" });
  }).then(libraryPersist);
}

// Which document stands for each text that was saved more than once: the newest copy among those `visible` lets through. Map of content -> doc.
function libraryNewest(visible = () => true) {
  const newest = new Map();
  for (const [doc, d] of libraryDocs) if (visible(d) && !(libraryDocs.get(newest.get(d.content))?.saved >= d.saved)) newest.set(d.content, doc);
  return newest;
}

// A document that may not reach a model on another network: its workspace (a note's too) is Local only, or the library never saw
// that workspace saved and cannot tell (fail closed). Highlights belong to no workspace.
const libraryPrivate = d => !!d.workspaceId && libraryFlags.get(d.workspaceId) !== false;

// A copy saved before 1.5.1 of a Google Docs, Sheets or Slides editor's address that holds the editor's own page, its menus, not the
// document, which a read that got no export read (sites-google.js googleShell tells such a copy). Such a copy is read again from its
// address where that can be done, and elsewhere the reader is told it has to be.
const LIBRARY_SHELL_NOTE = "This saved copy holds the Google editor's menus, not the document, which has to be read again from its address.";

// Whether a document passes the narrowing options of libraryQuery: kinds, skip, sites, since; cloud leaves out private documents,
// and not the sources and answers of one workspace (its notes stay)
const libraryPasses = (d, { kinds, skip, sites, since, cloud, not }) => (!kinds || kinds.includes(d.kind)) && !skip?.includes(d.kind) && (!sites || sites.includes(d.site)) && (!since || d.saved >= since)
  && !(cloud && libraryPrivate(d)) && !(not && d.workspaceId === not && d.kind !== "note");

// The chunks that best answer text, best first, as [{ key, workspaceId, sourceId, title, at, length, score, ... }].
// opts narrows by kinds, sites (host names) and since (a time), leaves out whole kinds with skip, and wants at least minTerms of
// the query's words in a chunk; cloud and not as libraryPasses. Identical text that was saved more than once counts once, as the
// newest copy the query may see.
async function libraryQuery(text, k = 8, opts = {}) {
  await libraryFlush();
  await libraryOpen(); // a rebuild replaces libraryIndex, so the instance is read after this, never kept from an earlier open
  const newest = libraryNewest(d => !(opts.cloud && libraryPrivate(d))), counts = doc => newest.get(libraryDocs.get(doc).content) === doc && libraryPasses(libraryDocs.get(doc), opts);
  let found = libraryIndex.search(text, { filter: r => counts(r.doc) && r.queryTerms.length >= (opts.minTerms || 1) });
  // with embeddings on, the vector ranking joins in (library-embed.js); a server that does not answer leaves the word ranking as it was
  if (cfg.libraryEmbeddings && libraryEmbedConnection() && !opts.minTerms) {
    try { found = await libraryFuse(text, found, counts); if (libraryStatus.error) libraryNote({ error: "" }); }
    catch (e) { libraryNote({ error: "Embeddings are not available, so words alone ranked this: " + e.message }); }
  }
  // at and length say where the chunk sits in its source, for a caller that quotes it in place
  return found.slice(0, k).map(r => ({ key: r.id, doc: r.doc, i: Number(r.id.slice(-4)), at: r.at, length: r.length, score: r.score, ...libraryMeta(libraryDocs.get(r.doc)) }));
}

// Hits grouped by document, the best document first: [{ doc, title, url, kind, site, saved, workspaceId, sourceId, score, hits }]
function libraryGroup(hits) {
  const groups = new Map();
  for (const h of hits) (groups.get(h.doc) || groups.set(h.doc, { ...h, hits: [] }).get(h.doc)).hits.push(h);
  return [...groups.values()];
}

// The stored chunks for these keys, in order (undefined for one that is gone)
const libraryRecords = keys => dbRun("library", "readonly", store => keys.map(key => store.get(key)));
