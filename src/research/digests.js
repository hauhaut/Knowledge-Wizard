"use strict";

// ---------- digests ----------
// Settings → Digests: what a digest reads (addresses of feeds or pages, and searches), when, what it asks, its model (fixed when it is
// created, and never a subscription sign-in, which should not run unattended), whether it is local-only, and how many of its
// workspaces History keeps. background.js schedules and starts the runs, digest-run.js does them; the outcome of a digest's last
// run is in storage under "digest:<id>", and a run in progress in session storage under digestRuns.
DEFAULTS.digests = [];
const DIGEST_PROMPT = "Summarize what is new. Group related items, lead with what matters most, and cite each item you mention as [S1], [S2].";
let digestEditing = null; // the digest the form changes, or null while it makes a new one

const digestTargetLabel = t => { const conn = connectionOf(t.connectionId); return `${t.model} · ${conn?.name || "removed connection"}${conn && isLocalBase(conn.base) ? "" : " · cloud"}`; };

async function renderDigests() {
  const states = await chrome.storage.local.get(cfg.digests.map(d => "digest:" + d.id)), { digestRuns = {} } = await chrome.storage.session.get("digestRuns");
  $("digestEmpty").hidden = !!cfg.digests.length;
  $("digestList").replaceChildren(...cfg.digests.map(d => {
    const item = document.createElement("li"), head = document.createElement("div"), name = document.createElement("strong"), badge = document.createElement("span"), meta = document.createElement("p"), status = document.createElement("p"), actions = document.createElement("div");
    const last = states["digest:" + d.id]?.last, conn = connectionOf(d.target.connectionId), schedule = [...$("digestEvery").options].find(o => Number(o.value) === d.every)?.textContent + (d.at ? " at " + d.at : "");
    item.className = "digest"; head.className = "row digest-head"; badge.className = "badge" + (conn && isLocalBase(conn.base) ? "" : " cloud"); meta.className = "hint"; status.className = "digest-status"; actions.className = "row digest-actions";
    name.textContent = d.name; badge.textContent = d.localOnly ? "local only" : conn && isLocalBase(conn.base) ? "local" : "cloud";
    meta.textContent = [schedule, digestTargetLabel(d.target), [d.urls.length && `${d.urls.length} address${d.urls.length === 1 ? "" : "es"}`, d.searches.length && `${d.searches.length} search${d.searches.length === 1 ? "" : "es"}`].filter(Boolean).join(", "), `keeps ${d.keep}`].join(" · ");
    meta.title = [...d.urls, ...d.searches.map(q => `Search: ${q}`)].join("\n");
    status.setAttribute("role", "status");
    const when = last && new Date(last.at).toLocaleString();
    if (Date.now() - (digestRuns[d.id] || 0) < 15 * 60000) status.textContent = "Running…";
    else if (!last) status.textContent = "Not run yet.";
    else if (last.workspaceId) {
      status.append(`Last run ${when}: ${last.items} new item${last.items === 1 ? "" : "s"}${last.left ? `, ${last.left} more did not fit` : ""}. `);
      status.append(actionButton("Open", () => restoreConversation(last.workspaceId), "ghost digest-open"));
    } else status.textContent = last.ok ? `Last run ${when}: nothing new.` : `Last run ${when} failed: ${last.error}`;
    const failures = document.createElement("ul");
    failures.className = "digest-failures";
    failures.append(...(last?.failures || []).map(f => Object.assign(document.createElement("li"), { textContent: `${f.input}: ${f.error}` })));
    const remove = actionButton("Delete", async button => {
      if (!button.dataset.confirm) { button.dataset.confirm = "1"; button.textContent = "Confirm delete"; return; }
      await saveCfg({ digests: cfg.digests.filter(other => other.id !== d.id) });
      await chrome.storage.local.remove(["digest:" + d.id, "digest-next:" + d.id]);
      renderDigests();
    }, "ghost danger-text");
    actions.append(actionButton("Run now", async button => {
      button.disabled = true;
      const answer = await chrome.runtime.sendMessage({ cmd: "digest", op: "run", id: d.id }).catch(e => ({ error: e.message }));
      if (answer?.error) { status.textContent = answer.error; button.disabled = false; } else renderDigests();
    }), actionButton("Edit", () => digestForm(d)), remove);
    for (const button of actions.children) button.setAttribute("aria-label", `${button.textContent} ${d.name}`);
    head.append(name, badge);
    item.append(head, meta, status, ...(failures.children.length ? [failures] : []), actions);
    return item;
  }));
}

// The form, empty for a new digest or filled with one to change. A digest's model stays the one it was created with; a new one picks
// among the models the user selected, favorited, used or keeps as fallbacks.
function digestForm(d = null) {
  digestEditing = d;
  const models = [...new Map([cfg.selection, ...cfg.favorites, ...cfg.recents, ...cfg.fallbacks].filter(t => t && connectionOf(t.connectionId) && !OAUTH[connectionOf(t.connectionId).kind]).map(t => [targetKey(t), t])).values()];
  const target = d?.target || models[0];
  $("digestNew").open = true;
  $("digestFormTitle").textContent = d ? `Change ${d.name}` : "New digest";
  $("digestName").value = d?.name || "";
  $("digestUrls").value = d?.urls.join("\n") || "";
  $("digestSearches").value = d?.searches.join("\n") || "";
  $("digestEvery").value = d?.every || 1440;
  $("digestAt").value = d?.at || "07:00";
  $("digestModel").replaceChildren(...(d ? [d.target] : models).map(t => new Option(digestTargetLabel(t), targetKey(t))));
  $("digestModel").disabled = !!d;
  $("digestModelNote").textContent = d ? "A digest keeps the model it was created with. For another model, create a new digest." : models.length ? "" : "Choose a model first: the digest uses one you have selected, favorited or used.";
  $("digestLocal").checked = d ? !!d.localOnly : !!target && isLocalBase(connectionOf(target.connectionId).base); // strictest that the model allows
  $("digestPrompt").value = d?.prompt || DIGEST_PROMPT;
  $("digestKeep").value = d?.keep || 10;
  $("digestStatus").textContent = "";
  $("digestAtLabel").hidden = Number($("digestEvery").value) < 1440;
  $("digestName").focus();
}

$("digestEvery").addEventListener("change", () => { $("digestAtLabel").hidden = Number($("digestEvery").value) < 1440; });
$("digestModel").addEventListener("change", () => { $("digestLocal").checked = isLocalBase(connectionOf(JSON.parse($("digestModel").value)[0]).base); });
$("digestNew").addEventListener("toggle", () => { if ($("digestNew").open && !$("digestName").value && !digestEditing) digestForm(); });
$("btnDigestCancel").addEventListener("click", () => { digestEditing = null; $("digestNew").open = false; $("digestName").value = ""; }); // as a save does: the form fills again for a new digest when it opens
$("digestForm").addEventListener("submit", async event => {
  event.preventDefault();
  const lines = id => $(id).value.split("\n").map(line => line.trim()).filter(Boolean);
  const urls = lines("digestUrls"), searches = lines("digestSearches"), [connectionId, model] = JSON.parse($("digestModel").value || "[]");
  const target = digestEditing?.target || (connectionId && { connectionId, model }), conn = target && connectionOf(target.connectionId), local = !!conn && isLocalBase(conn.base);
  const wrong = urls.find(url => !/^https?:\/\//i.test(url) || !URL.canParse(url)), inside = urls.find(url => privateAddress(url));
  const problem = !$("digestName").value.trim() ? "Name the digest." : wrong ? `“${wrong}” is not a web address: start it with http:// or https://.` : !urls.length && !searches.length ? "Add an address or a search for the digest to read."
    : !conn ? "Choose a model for the digest." : $("digestLocal").checked && !local ? "A local-only digest needs a model on this machine or network."
    : inside && !local ? `${new URL(inside).host} is on your own network, and its pages go only to models on this machine or network: choose a local model.`
    : $("digestLocal").checked && searches.length && !searchIsLocal(cfg.search) ? "A local-only digest searches only through a SearXNG on this machine or network: choose one in Settings → Search, or remove the searches." : "";
  if (problem) { $("digestStatus").textContent = problem; return; }
  const every = Number($("digestEvery").value), digest = {
    id: digestEditing?.id || crypto.randomUUID(), name: $("digestName").value.trim(), urls, searches, every, at: every >= 1440 ? $("digestAt").value || "07:00" : "",
    prompt: $("digestPrompt").value.trim() || DIGEST_PROMPT, target, localOnly: $("digestLocal").checked, keep: Math.max(1, Math.min(100, Math.floor(Number($("digestKeep").value)) || 10)),
    language: digestEditing?.language || cfg.language,
  };
  // the worker reads the search settings from storage when the digest runs
  await saveCfg({ digests: digestEditing ? cfg.digests.map(d => d.id === digest.id ? digest : d) : [...cfg.digests, digest], ...(searches.length && { search: cfg.search }) });
  digestEditing = null;
  $("digestNew").open = false; $("digestName").value = "";
  renderDigests();
});
for (const id of ["gear", "btnMenuSettings"]) $(id).addEventListener("click", () => renderDigests().catch(e => { $("digestEmpty").hidden = false; $("digestEmpty").textContent = "Could not read the digests: " + e.message; }));
// a run that starts or ends while Settings is open
chrome.storage.onChanged.addListener((changes, area) => {
  if (Object.keys(changes).some(key => key.startsWith("digest:") || key === "digestRuns") && !$("viewSettings").hidden) renderDigests();
  if (area === "local" && Object.keys(changes).some(key => key.startsWith("digest:"))) digestLibrarySync().catch(e => libraryNote({ error: e.message }));
});

// History gains and loses Digest workspaces while the panel is closed; the library follows History (library.js indexes what the panel
// saves itself) when a digest finishes and before History or the Library is searched. Fail open: the library's Rebuild index reads
// every saved workspace again.
async function digestLibrarySync() {
  const saved = new Set((await storeHistory("getAll")).map(e => e.id).filter(id => id.startsWith("digest-")));
  await libraryOpen();
  const indexed = new Set([...libraryDocs.values()].map(d => d.workspaceId).filter(id => id?.startsWith("digest-")));
  for (const id of indexed) if (!saved.has(id)) await libraryForget(id);
  for (const id of saved) if (!indexed.has(id)) libraryUpdateSoon(await storeHistory("get", id));
}
for (const id of ["btnHistory", "btnLibrary"]) $(id).addEventListener("click", () => { if (cfg.rememberHistory && cfg.digests.length) digestLibrarySync().catch(e => libraryNote({ error: e.message })); });
