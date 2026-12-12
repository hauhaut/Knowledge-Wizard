"use strict";

// ---------- storage ----------
// What history, the library, notes and highlights take up, by type, and tools to give some of it back. Sizes are read from what is
// stored, so they cannot disagree with it: text counts as its length, a data URL as the text it is, a file as its size.
const storageSize = bytes => (bytes < 1024 ? bytes + " B" : bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KB" : bytes < 1073741824 ? (bytes / 1048576).toFixed(1) + " MB" : (bytes / 1073741824).toFixed(1) + " GB");
const storageBytes = value => (value instanceof Blob ? value.size : typeof value === "string" ? value.length : Array.isArray(value) ? value.reduce((n, v) => n + storageBytes(v), 0) : value && typeof value === "object" ? Object.values(value).reduce((n, v) => n + storageBytes(v), 0) : 8);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// What a saved workspace holds in images and files, including the images kept again in its saved prompt and the screens of a
// recaptured full page's previous capture
const storageSources = entry => [...entry.sources, ...(entry.attachments || [])];
const storageImages = entry => [...storageSources(entry).flatMap(s => [s.image, s.previous?.image, ...(s.tiles || []), ...(s.previous?.tiles || []), ...(s.pageImages || []).map(p => p.image)]).filter(Boolean).map(image => image.url),
  ...(entry.messages || []).flatMap(m => (Array.isArray(m.content) ? m.content.filter(part => part.type === "image_url").map(part => part.image_url.url) : []))];
const storageFiles = entry => storageSources(entry).flatMap(s => [s.pdfBlob, s.file]).filter(Boolean);
const storageReasoning = entry => [...(entry.turns || []).map(t => t.reasoning), ...(entry.sources || []).map(source => source.reasoning), ...(entry.messages || []).flatMap(m => [m.reasoning_content, m.reasoning])].filter(Boolean);

async function storageUsage() {
  const sizes = { images: 0, files: 0, text: 0, conversations: 0, reasoning: 0, library: 0, notes: 0 };
  for (const { id } of await storeHistory("getAll")) {
    const entry = await storeHistory("get", id), images = storageBytes(storageImages(entry)), files = storageBytes(storageFiles(entry)), reasoning = storageBytes(storageReasoning(entry));
    const text = storageSources(entry).reduce((n, s) => n + (s.text?.length || 0) + storageBytes(s.pages || []), 0);
    Object.assign(sizes, { images: sizes.images + images, files: sizes.files + files, text: sizes.text + text, reasoning: sizes.reasoning + reasoning, conversations: sizes.conversations + storageBytes(entry) - images - files - text - reasoning });
  }
  const [chunks, main, notes, highlights] = await dbRun(["library", "libraryIndex", "notes", "highlights"], "readonly", (a, b, c, d) => [a.getAll(), b.get("main"), c.getAll(), d.getAll()]);
  sizes.library = storageBytes(chunks.map(chunk => chunk.text)) + storageBytes([main?.head, main?.parts, main?.json].filter(Boolean)); // json: an index saved whole, before library.js saved it in slices
  sizes.notes = storageBytes(notes) + storageBytes(highlights);
  return sizes;
}

async function renderStorage() {
  try {
    const estimate = await navigator.storage?.estimate?.(), persisted = navigator.storage?.persisted && (await navigator.storage.persisted() || await navigator.storage.persist());
    $("storageSummary").textContent = estimate ? `Browser reports ${storageSize(estimate.usage)} used of ${storageSize(estimate.quota)}. Persistent storage: ${persisted ? "granted" : "not granted"}.` : "This browser does not report how much storage is used.";
  } catch (e) { $("storageSummary").textContent = "Could not read storage use: " + e.message; }
}

$("btnStorageUsage").addEventListener("click", async () => {
  $("btnStorageUsage").disabled = true;
  try {
    const usage = await storageUsage();
    $("storageTypes").replaceChildren(...[["Images", usage.images], ["Files", usage.files], ["Extracted text", usage.text], ["Conversations", usage.conversations], ["Saved reasoning", usage.reasoning], ["Library index", usage.library], ["Notes and highlights", usage.notes]].map(([label, bytes]) => {
      const row = document.createElement("li"), name = document.createElement("span"), size = document.createElement("span");
      name.textContent = label; size.textContent = storageSize(bytes);
      row.append(name, size);
      return row;
    }));
  } catch (e) { showError("Could not read storage use: " + e.message); }
  $("btnStorageUsage").disabled = false;
});

// A cleanup that rewrites a workspace takes out what strip removes and moves its revision, so a view that holds the old copy open is
// refused its next save (history.js storeHistory) instead of writing it back; this view, when the workspace is open here, goes on from
// the cleaned copy
async function storageRewrite(entry, strip) {
  strip(entry);
  const revision = (entry.revision || 0) + 1;
  await storeHistory("put", { ...entry, revision, expectedRevision: entry.revision || 0 });
  if (workspace.id === entry.id) { strip({ sources: workspace.sources, attachments, messages: chatMessages, turns: conversationTurns }); workspace.revision = revision; }
}

// Each cleanup says what it would do to which workspaces and waits for Confirm. old: only workspaces older than the chosen age.
const STORAGE_CLEANUPS = {
  btnCleanImages: { old: true, affects: e => storageImages(e).length + storageFiles(e).length > 0, frees: e => storageBytes(storageImages(e)) + storageBytes(storageFiles(e)),
    ask: (n, days) => `Remove images and files from ${plural(n, "workspace")} older than ${days} days?`, tail: " Their text, summaries and answers stay.", empty: days => `No workspace older than ${days} days holds images or files.`,
    apply: entry => storageRewrite(entry, e => {
      for (const s of storageSources(e)) for (const key of ["image", "previous", "tiles", "tilesTotal", "pageImages", "pdfBlob", "file"]) delete s[key];
      for (const m of e.messages || []) if (Array.isArray(m.content)) m.content = m.content.filter(part => part.type !== "image_url");
    }),
    done: n => `Removed images and files from ${plural(n, "workspace")}.` },
  btnCleanReasoning: { old: false, affects: e => storageReasoning(e).length > 0, frees: e => storageBytes(storageReasoning(e)),
    ask: n => `Remove saved reasoning from ${plural(n, "workspace")}?`, tail: " The answers stay.", empty: () => "No workspace holds saved reasoning.",
    apply: entry => storageRewrite(entry, e => {
      for (const t of e.turns || []) delete t.reasoning;
      for (const source of e.sources || []) delete source.reasoning;
      for (const m of e.messages || []) { delete m.reasoning_content; delete m.reasoning; }
    }),
    done: n => `Removed saved reasoning from ${plural(n, "workspace")}.` },
  btnCleanWorkspaces: { old: true, affects: () => true, frees: storageBytes,
    ask: (n, days) => `Delete ${plural(n, "workspace")} older than ${days} days?`, tail: " This cannot be undone.", empty: days => `No workspaces are older than ${days} days.`,
    apply: async entry => {
      if (workspace.id === entry.id) leaveDeletedWorkspace();
      await storeHistory("delete", entry.id);
      await libraryForget(entry.id);
    },
    done: n => `Deleted ${plural(n, "workspace")}.` },
};
let storagePlan = null;

for (const [id, cleanup] of Object.entries(STORAGE_CLEANUPS)) $(id).addEventListener("click", async () => {
  const days = Number($("cleanupAge").value), cutoff = Date.now() - days * 86400000, found = [];
  $("cleanupConfirm").hidden = true;
  $("cleanupStatus").textContent = "Reading saved workspaces…";
  try {
    for (const { id: workspaceId, updated } of await storeHistory("getAll")) {
      if (cleanup.old && updated >= cutoff) continue;
      const entry = await storeHistory("get", workspaceId);
      if (cleanup.affects(entry)) found.push(entry);
    }
    if (!found.length) { $("cleanupStatus").textContent = cleanup.empty(days); return; }
    $("cleanupStatus").textContent = `${cleanup.ask(found.length, days)} That frees about ${storageSize(found.reduce((n, e) => n + cleanup.frees(e), 0))}.${cleanup.tail}`;
    storagePlan = { found, cleanup, cutoff };
    $("cleanupConfirm").hidden = false;
    $("btnCleanupConfirm").focus();
  } catch (e) { $("cleanupStatus").textContent = ""; showError("Could not read the saved workspaces: " + e.message); }
});

$("btnCleanupConfirm").addEventListener("click", async () => {
  const { found, cleanup, cutoff } = storagePlan;
  $("cleanupConfirm").hidden = true;
  $("cleanupStatus").textContent = "Working…";
  let done = 0;
  try {
    // each workspace as it is stored now: one saved since the offer is cleaned as it is now, and left as it is when it no longer
    // qualifies or is saved again before the cleanup is written
    for (const { id } of found) {
      const entry = await storeHistory("get", id);
      if (!entry || (cleanup.old && entry.updated >= cutoff) || !cleanup.affects(entry)) continue;
      try { await cleanup.apply(entry); done++; } catch (e) { const now = await storeHistory("get", id); if (!now || now.revision === entry.revision) throw e; }
    }
    const left = found.length - done;
    $("cleanupStatus").textContent = cleanup.done(done) + (left ? ` ${plural(left, "workspace")} changed after you were asked and ${left === 1 ? "was" : "were"} left as ${left === 1 ? "it is" : "they are"}.` : "");
    renderStorage();
  } catch (e) { $("cleanupStatus").textContent = ""; showError("Could not finish the cleanup: " + e.message); }
});
$("btnCleanupCancel").addEventListener("click", () => { $("cleanupConfirm").hidden = true; $("cleanupStatus").textContent = ""; });
