"use strict";

let historyDatabase, libraryDatabase, secretsDatabase, secretsMoved, draftTimer, historyWrites = Promise.resolve(), historyRun = 0;
const HISTORY_STORES = ["conversations", "history"];

// Opens an IndexedDB database at version 1. create makes its stores when the database is new; forget drops the cached connection.
function kwOpenDB(name, create, forget) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => create(request.result);
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); forget(); };
      resolve(request.result);
    };
    request.onerror = () => { forget(); reject(request.error); };
    request.onblocked = () => { forget(); reject(new Error("Close other Knowledge Wizard panels and retry.")); };
  });
}

// The saved conversations and their list stay in "knowledge-wizard" at version 1, exactly as 0.9.3 made it: a higher version would
// make 0.9.3's open(…, 1) fail with VersionError after a rollback. The library, notes, highlights and vault handle have their own
// database, so this one never changes shape.
function historyDB() {
  return historyDatabase ??= kwOpenDB("knowledge-wizard", db => { for (const name of HISTORY_STORES) db.createObjectStore(name, { keyPath: "id" }); }, () => { historyDatabase = null; });
}

function libraryDB() {
  return libraryDatabase ??= kwOpenDB("knowledge-wizard-library", db => {
    const chunks = db.createObjectStore("library", { keyPath: "key" });
    chunks.createIndex("doc", "doc");
    chunks.createIndex("workspaceId", "workspaceId");
    db.createObjectStore("libraryIndex", { keyPath: "id" });
    db.createObjectStore("notes", { keyPath: "id" }).createIndex("workspaceId", "workspaceId");
    db.createObjectStore("highlights", { keyPath: "id" }).createIndex("url", "url");
    db.createObjectStore("handles", { keyPath: "id" });
  }, () => { libraryDatabase = null; });
}

// the API keys and sign-in tokens have a database of their own (secrets, below)
function secretsDB() {
  return secretsDatabase ??= kwOpenDB(SECRETS_DB, db => db.createObjectStore("secrets"), () => { secretsDatabase = null; });
}

// One transaction over the named stores (a name, or a list), in the database that holds them. fn gets the stores in order and
// returns a request, a list of them, or nothing; the promise resolves with the result of each once the transaction has committed.
async function dbRun(names, mode, fn) {
  const list = [names].flat(), inHistory = list.filter(name => HISTORY_STORES.includes(name)).length;
  if (inHistory && inHistory < list.length) throw new Error("One transaction cannot span the history and library databases: " + list.join(", "));
  const db = await (inHistory ? historyDB() : list[0] === "secrets" ? secretsDB() : libraryDB());
  return new Promise((resolve, reject) => {
    const tx = db.transaction(list, mode), out = fn(...list.map(name => tx.objectStore(name)));
    tx.oncomplete = () => resolve(Array.isArray(out) ? out.map(request => request.result) : out?.result);
    tx.onabort = tx.onerror = () => reject(tx.error || new Error("Library storage failed"));
  });
}

// ---------- secrets ----------
// API keys and sign-in tokens, { [connection id, "audio", "speech" or "search-brave"]: { apiKey } or an OAuth pair }, as one record
// in a database of the extension's own origin. Content scripts get the page's IndexedDB, so they cannot open it; storage.local they
// can read in Firefox, which has no storage.local.setAccessLevel. kwSecretsRead and kwSecretsWrite are the
// only way to them. The panel and the worker load this file; the offscreen document is handed only what a digest uses.
const SECRETS_DB = "knowledge-wizard-secrets";

// The error says what it stops, whatever IndexedDB reported. Fail closed: what needs a key is not sent without it, and no key is
// kept anywhere else. Firefox gives an extension page in a private window no IndexedDB (InvalidStateError, Firefox 155).
const secretsRun = (mode, fn) => dbRun("secrets", mode, fn).catch(e => {
  throw new Error(`The API keys and sign-ins saved in Knowledge Wizard cannot be reached here (${chrome.extension?.inIncognitoContext ? "Firefox keeps no extension database in private windows: use a normal window" : e.message}), so nothing that needs one is sent.`);
});

async function kwSecretsRead() {
  await (secretsMoved ??= kwSecretsMove());
  return await secretsRun("readonly", store => store.get("secrets")) ?? {};
}

// Applies changes, { [id]: the new entry, or undefined to delete it }, to the record as stored, in one transaction: transactions
// on it run one at a time across pages, so two views saving at once keep both saves. Then tells the extension's pages, this one
// included, that they changed: the message holds no secret, and each page reads them again (settings.js loadCfg)
async function kwSecretsWrite(changes) {
  await (secretsMoved ??= kwSecretsMove());
  await secretsRun("readwrite", store => {
    const get = store.get("secrets");
    get.onsuccess = () => {
      const all = { ...get.result };
      for (const [id, entry] of Object.entries(changes)) if (entry === undefined) delete all[id]; else all[id] = entry;
      store.put(all, "secrets");
    };
  });
  const channel = new BroadcastChannel(SECRETS_DB);
  channel.postMessage("changed");
  channel.close();
}

// An earlier 1.0 build kept the secrets in storage.local. The first read or write in each page or worker copies them here, into an
// empty database only (a record here is newer: another page moved them first, or a save came after), reads the copy back, and then
// removes them from storage.local; a move that stopped half way runs again. 0.9.3's own key, apiKey, is not moved: 0.9.3 reads it
// after a rollback, and settings.js removes it once no connection holds it (pruneLegacyKey), so in a Firefox profile that ran 0.9.3
// a content script can read that one key until then.
// A rollback must find 0.9.3's keys as it left them: 0.9.3's loadCfg (in the 0.9.3 sources) reads apiKey from storage.local only.
async function kwSecretsMove() {
  const { secrets: earlier } = await chrome.storage.local.get({ secrets: null });
  if (!earlier) return;
  const before = await secretsRun("readwrite", store => { const get = store.get("secrets"); get.onsuccess = () => { if (get.result === undefined) store.put(earlier, "secrets"); }; return get; });
  const copy = await secretsRun("readonly", store => store.get("secrets"));
  if (copy === undefined || (before === undefined && JSON.stringify(copy) !== JSON.stringify(earlier))) throw new Error("The API keys and sign-ins an earlier version saved could not be moved to their new place, so nothing that needs one is sent. Reload Knowledge Wizard to try again.");
  await chrome.storage.local.remove("secrets");
}

// ---------- highlights ----------
// A highlight is { id, url, selector: { type: "TextQuoteSelector", exact, prefix, suffix }, title, created }. The panel and the
// background script both make them, so the code that does is here, where both load it (the background script imports this file).
// highlights.js, the content script, marks them on the page; it is registered only for the addresses that have one.
const HIGHLIGHT_SCRIPT = "kw-highlights";
const highlightPattern = url => { const u = new URL(url); return `${u.protocol}//${u.hostname}${u.pathname}*`; }; // a match pattern that holds the address, query and all

const saveHighlight = async fields => {
  const highlight = { id: crypto.randomUUID(), created: Date.now(), ...fields };
  await dbRun("highlights", "readwrite", store => store.put(highlight));
  return highlight;
};

// Registers highlights.js for exactly the addresses that have highlights, and for none when there are none; returns the registration
// written, if any. Its path is from the extension's folder, with the slash, here and where it is injected: the panel calls both too
// (PAGE_SCRIPTS in extract.js says why)
async function syncHighlightScripts() {
  const matches = [...new Set((await dbRun("highlights", "readonly", store => store.getAll())).filter(h => /^https?:\/\//.test(h.url)).map(h => highlightPattern(h.url)))];
  const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [HIGHLIGHT_SCRIPT] });
  if (!matches.length) { if (registered) await chrome.scripting.unregisterContentScripts({ ids: [HIGHLIGHT_SCRIPT] }); return; }
  const script = { id: HIGHLIGHT_SCRIPT, matches, js: ["/src/background/highlights.js"], runAt: "document_idle", allFrames: true };
  await (registered ? chrome.scripting.updateContentScripts([script]) : chrome.scripting.registerContentScripts([script]));
  return script;
}

// Saves what is selected in a tab (frame 0 is the page) as a highlight and shows it there. The context menu and Keep highlight both
// come here. Throws when nothing can be anchored.
async function highlightSelection(tabId, frameId = 0) {
  const target = { tabId, frameIds: [frameId] };
  await chrome.scripting.executeScript({ target, files: ["/src/background/highlights.js"] });
  const [{ result }] = await chrome.scripting.executeScript({ target, func: () => hlCapture() });
  if (!result) throw new Error("Nothing on this page is selected.");
  const saved = await saveHighlight({ url: result.url, selector: result.selector, title: result.title });
  await syncHighlightScripts();
  // saved either way: if the page cannot be reached now, the highlight shows the next time it loads
  chrome.tabs.sendMessage(tabId, { cmd: "kwApplyHighlight", highlight: saved }, { frameId }).catch(() => {});
  return saved;
}

async function storeHistory(action, value) {
  const db = await historyDB();
  return new Promise((resolve, reject) => {
    const read = action === "get" || action === "getAll";
    const tx = db.transaction(["conversations", "history"], read ? "readonly" : "readwrite");
    const records = tx.objectStore("conversations"), index = tx.objectStore("history");
    let request, failure;
    if (action === "getAll") request = index.getAll();
    else if (action === "get") request = records.get(value);
    else if (action === "put") {
      const check = records.get(value.id);
      check.onsuccess = () => {
        if (value.expectedRevision != null && (check.result?.revision || 0) !== value.expectedRevision) {
          failure = new Error("This workspace changed in another panel. Reopen it from History before saving more changes."); tx.abort(); return;
        }
        const entry = { ...value }; delete entry.expectedRevision;
        records.put(entry);
        index.put({ id: entry.id, title: entry.title, updated: entry.updated, count: entry.sources.length, model: entry.model });
      };
    } else { records[action](value); index[action](value); }
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("History storage failed"));
  });
}

function workspaceSnapshot() {
  return structuredClone({ ...workspace, title: workspace.name || workspace.sources[0]?.title || workspace.draft?.slice(0, 70) || "Workspace",
    updated: Date.now(), model: cfg.model, target: cfg.selection, messages: chatMessages, copyLog, turns: conversationTurns,
    draft: workspace.draft ?? $("chatInput").value, attachments, inputMode: $("inputMode").value });
}

async function saveConversation() {
  clearTimeout(draftTimer);
  if (!cfg.rememberHistory || !(workspace.sources.length || copyLog.length || attachments.length || workspace.draft)) return;
  workspace.id ||= crypto.randomUUID();
  const owner = workspace, entry = workspaceSnapshot();
  historyWrites = historyWrites.catch(() => {}).then(async () => {
    entry.expectedRevision = owner.revision || 0; entry.revision = entry.expectedRevision + 1;
    await storeHistory("put", entry); owner.revision = entry.revision;
    libraryUpdateSoon(entry);
    if (workspace === owner) await chrome.storage.local.set({ lastWorkspaceId: owner.id });
  });
  try { await historyWrites; }
  catch (e) { if (workspace === owner) showError("Workspace could not be saved locally. Export a workspace file to keep a copy. " + e.message); }
}

async function renderHistory() {
  try {
    await historyWrites.catch(() => {});
    const entries = await storeHistory("getAll");
    const query = $("historySearch").value.trim().toLowerCase(), run = ++historyRun;
    // Words from a conversation's sources, summaries and answers count as well as its title: its best matching passage by workspace.
    // fail open: a library that cannot be searched leaves the title search working
    const hits = new Map(), passages = new Map(), terms = libraryTerms(query);
    if (query) {
      for (const hit of await libraryQuery(query, 100).catch(() => [])) if (hit.workspaceId && !hits.has(hit.workspaceId)) hits.set(hit.workspaceId, hit);
      for (const chunk of await libraryRecords([...hits.values()].map(hit => hit.key)).catch(() => [])) if (chunk) passages.set(chunk.key, chunk.text);
    }
    if (run !== historyRun) return;
    const box = $("historyList");
    box.textContent = "";
    for (const item of entries.sort((a, b) => b.updated - a.updated).filter(x => (x.title + " " + x.model).toLowerCase().includes(query) || hits.has(x.id))) {
      const row = document.createElement("div");
      row.className = "history-item row";
      const open = document.createElement("button");
      open.className = "history-open";
      open.textContent = item.title;
      const detail = document.createElement("small");
      detail.textContent = `${new Date(item.updated).toLocaleString()} · ${item.count} source${item.count === 1 ? "" : "s"}`;
      open.appendChild(detail);
      if (passages.has(hits.get(item.id)?.key)) {
        const found = document.createElement("small");
        found.className = "history-snippet";
        libraryMark(found, passages.get(hits.get(item.id).key), terms);
        open.appendChild(found);
      }
      open.addEventListener("click", () => restoreConversation(item.id));
      const remove = document.createElement("button");
      remove.className = "ghost history-delete";
      remove.textContent = "Delete";
      remove.setAttribute("aria-label", "Delete " + item.title);
      remove.addEventListener("click", async () => {
        try {
          if (workspace.id === item.id) leaveDeletedWorkspace();
          await historyWrites.catch(() => {}); await storeHistory("delete", item.id); await libraryForget(item.id);
          await renderHistory();
        }
        catch (e) { showError(e.message); }
      });
      row.append(open, remove);
      box.appendChild(row);
    }
    $("historyEmpty").hidden = !!box.children.length;
  } catch (e) { showError("Could not load history: " + e.message); }
}

// The open workspace is being deleted (History, or a storage cleanup): its request stops and a new workspace takes its place, so no
// later answer or keystroke saves it again
function leaveDeletedWorkspace() {
  if (aborter) { aborter.abort(); aborter = null; setBusy(false); }
  newWorkspace();
}

async function restoreConversation(id, provided) {
  try {
    const entry = provided || await storeHistory("get", id);
    if (!entry) return;
    if (aborter) aborter.abort();
    followUpAborter?.abort();
    aborter = null;
    setBusy(false);
    clearTimeout(draftTimer);
    // each workspace remembers the model it was last used with
    if (entry.target && connectionOf(entry.target.connectionId) && targetKey(entry.target) !== targetKey(cfg.selection || {})) await selectModel(entry.target.connectionId, entry.target.model);
    // 1.3.0 marked no answer: those of a workspace that still holds a Local-only workspace's material are taken as made from it (llm.js holdsPrivate)
    if (entry.sources.some(s => s.private)) for (const turn of entry.turns || []) turn.private = true;
    const held = !!entry.heldPrivate || holdsPrivate(entry.sources, entry.turns);
    workspace = { id: entry.id, sources: entry.sources, multi: entry.multi, nextRef: entry.nextRef, name: entry.name, revision: entry.revision || 0, draft: entry.draft || "", pageTabId: entry.pageTabId, lastUsage: entry.lastUsage, includeNotes: entry.includeNotes, localOnly: !!entry.localOnly, instructions: entry.instructions || "", overview: entry.overview, studio: entry.studio, ...(held && { heldPrivate: true }) };
    for (const source of workspace.sources) if (["reading", "waiting", "thinking", "writing"].includes(source.status)) source.status = "stopped";
    // a source saved before 1.5.1 that holds a Google editor's menus (sites-google.js googleShell): a capture keeps its screenshot alone, as
    // one taken now does, and any other is its address again, which the workspace reads when it is used
    workspace.sources = workspace.sources.map(s => !googleShell(s.url, s.text || "") ? s : s.image ? { ...s, text: "", totalChars: 0, readNotes: [CAPTURE_SHOT_ONLY] }
      : { id: s.id, ref: s.ref, title: s.title, url: s.url, kind: "article", text: "", status: "queued", ...(s.private && { private: true }), ...(s.included === false && { included: false }) });
    conversationSource = workspace.sources[0];
    conversationTurns = entry.turns || [];
    chatMessages = entry.messages || [];
    copyLog = entry.copyLog || [];
    attachments = entry.attachments || [];
    $("refreshCapture").checked = false;
    $("inputMode").value = entry.inputMode || (conversationSource?.kind === "capture" ? "visual" : "auto");
    $("visionHint").hidden = $("inputMode").value !== "visual";
    $("chatInput").value = workspace.draft;
    $("workspaceName").value = workspace.name || "";
    $("workspaceInstructions").value = workspace.instructions;
    renderAttachments();
    showView("main");
    resizeComposer();
    selectReader("summary");
    if (conversationSource) showTarget(conversationSource);
    $("thread").textContent = "";
    renderInto($("sumBody"), conversationSource?.summary || "", { final: true });
    if (workspace.multi) renderWorkspace();
    for (const turn of conversationTurns) renderInto(appendTurn(turn).a, turn.answer, { final: true });
    $("emptyState").hidden = true;
    $("btnCopy").hidden = $("btnExport").hidden = !copyLog.length;
    $("copySummary").hidden = !workspace.sources.some(s => s.summary);
    $("copySummary").textContent = workspace.multi ? "Copy all summaries" : "Copy summary";
    const note = conversationSource ? contentNote(conversationSource, conversationSource.usedChars) : "";
    $("contentNotice").textContent = note ? "Source truncated: " + note : "";
    $("contentNotice").hidden = !note;
    $("stats").textContent = "Restored · " + entry.model;
    renderSources();
    $("chatInput").focus();
    hideError();
    refreshTarget();
  } catch (e) { showError("Could not restore conversation: " + e.message); }
}
