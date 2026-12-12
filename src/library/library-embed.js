"use strict";

// ---------- library: embeddings ----------
// Optional, and off by default: the chunks of the library are turned into vectors by an embeddings endpoint (POST /v1/embeddings), and
// a query's chunks are ranked by fusing the word ranking with the ranking by angle to the query's vector (reciprocal rank
// fusion, 1 / (60 + rank)). Only a connection on this machine or network can be chosen, so the text of what the user saved never
// goes to a hosted service, and workspaces marked local-only are covered by the same rule. The vectors are kept in the
// libraryIndex store as "vec:<document>" records and are dropped when the model changes or the document does.
const LIBRARY_RRF = 60;
const libraryVectorKeys = () => IDBKeyRange.bound("vec:", "vec:\uffff");
let libraryVectors = null, libraryEmbedding = null; // Map(chunk key -> unit vector) for the model in use; the embedding run that is going

const libraryEmbedConnection = () => { const conn = connectionOf(cfg.embeddingConnection); return conn && isLocalBase(conn.base) ? conn : null; };
const libraryUnit = vector => { const length = Math.hypot(...vector) || 1; return Float32Array.from(vector, x => x / length); };

// Vectors for texts, in the order given, 16 to a request
async function libraryEmbed(texts) {
  const conn = libraryEmbedConnection();
  if (!conn || !cfg.embeddingModel) throw new Error("choose a connection on this machine or network and a model first");
  const vectors = [];
  for (let i = 0; i < texts.length; i += 16) {
    const r = await fetch(conn.base + (conn.kind === "local" ? "/v1" : "") + "/embeddings", { method: "POST", headers: { "Content-Type": "application/json", ...bearer(secretOf(conn.id)) }, body: JSON.stringify({ model: cfg.embeddingModel, input: texts.slice(i, i + 16) }, wellFormed) });
    if (!r.ok) throw new Error(`${r.status}: ${redactSecrets(await r.text(), conn.id).slice(0, 200)}`);
    vectors.push(...(await r.json()).data.sort((a, b) => a.index - b.index).map(item => libraryUnit(item.embedding)));
  }
  return vectors;
}

// Embeds the documents that have no vectors yet; one run at a time. progress(done, total) is called after each document.
function libraryEmbedMissing(progress) {
  libraryEmbedding ||= (async () => {
    await libraryOpen();
    const have = new Set((await dbRun("libraryIndex", "readonly", store => store.getAllKeys(libraryVectorKeys()))).map(key => key.slice(4)));
    const missing = [...libraryDocs].filter(([doc]) => !have.has(doc));
    for (const [done, [doc, saved]] of missing.entries()) {
      const rows = await libraryRecords(Array.from({ length: saved.n }, (_, i) => libraryKey(doc, i)));
      const vectors = await libraryEmbed(rows.map(row => row.text));
      await dbRun("libraryIndex", "readwrite", store => store.put({ id: "vec:" + doc, model: cfg.embeddingModel, vectors }));
      vectors.forEach((vector, i) => libraryVectors?.set(libraryKey(doc, i), vector));
      progress?.(done + 1, missing.length);
    }
    return missing.length;
  })().finally(() => { libraryEmbedding = null; });
  return libraryEmbedding;
}

async function libraryDropVectors() {
  libraryVectors = null;
  await dbRun("libraryIndex", "readwrite", store => store.delete(libraryVectorKeys()));
}

// The word ranking (lexical: search results, best first) fused with the vector ranking of the chunks that allowed(document) accepts
async function libraryFuse(text, lexical, allowed) {
  const [query] = await libraryEmbed([text]);
  if (!libraryVectors) {
    libraryVectors = new Map();
    for (const record of await dbRun("libraryIndex", "readonly", store => store.getAll(libraryVectorKeys()))) if (record.model === cfg.embeddingModel) record.vectors.forEach((vector, i) => libraryVectors.set(libraryKey(record.id.slice(4), i), vector));
  }
  const closest = [...libraryVectors].filter(([key, vector]) => vector.length === query.length && allowed(key.slice(0, key.lastIndexOf("#")))).map(([key, vector]) => [key, vector.reduce((sum, x, i) => sum + x * query[i], 0)]);
  const scores = new Map();
  for (const ranked of [lexical.slice(0, 50).map(r => r.id), closest.sort((a, b) => b[1] - a[1]).slice(0, 50).map(([key]) => key)]) ranked.forEach((key, i) => scores.set(key, (scores.get(key) || 0) + 1 / (LIBRARY_RRF + i + 1)));
  return [...scores].sort((a, b) => b[1] - a[1]).map(([key, score]) => ({ id: key, score, ...libraryIndex.getStoredFields(key) }));
}

// ---------- settings ----------
function renderEmbeddings() {
  const local = cfg.connections.filter(conn => isLocalBase(conn.base));
  $("embedConnection").replaceChildren(...local.map(conn => new Option(conn.name, conn.id)));
  $("embedConnection").value = cfg.embeddingConnection;
  $("embedModel").value = cfg.embeddingModel;
  $("embedOn").checked = cfg.libraryEmbeddings;
  $("embedStatus").textContent = local.length ? "" : "No connection on this machine or network yet. Add a server under Connections.";
}

// The connection or model changed: vectors made by another model cannot be compared with the new ones
const embedChanged = patch => saveCfg(patch).then(libraryDropVectors);
const embedRun = () => libraryEmbedMissing((done, total) => { $("embedStatus").textContent = `Embedded ${done} of ${total} items.`; })
  .then(n => { if (!n) $("embedStatus").textContent = "Every item has vectors."; }, e => { $("embedStatus").textContent = "Could not embed: " + e.message; });

$("embedConnection").addEventListener("change", () => embedChanged({ embeddingConnection: $("embedConnection").value }));
$("embedModel").addEventListener("change", () => embedChanged({ embeddingModel: $("embedModel").value.trim() }));
$("embedOn").addEventListener("change", async () => { await saveCfg({ libraryEmbeddings: $("embedOn").checked }); if ($("embedOn").checked) embedRun(); });
$("btnEmbedAll").addEventListener("click", embedRun);
