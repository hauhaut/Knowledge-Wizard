"use strict";

// ---------- library view ----------
// Search over everything saved with kind, site and date filters; the notices that say how many saved sources relate to the tab in
// front of the user and whether its page changed since it was saved; and the marked passages that History search shows too.
const LIBRARY_KINDS = { article: "Page", pdf: "PDF", video: "Video", file: "File", document: "Document", spreadsheet: "Spreadsheet", slides: "Slides", book: "Book", image: "Image", capture: "Screenshot", region: "Focus area", selection: "Selection", conversation: "Conversation", note: "Note", highlight: "Highlight" };
const libraryKindName = kind => LIBRARY_KINDS[kind] || kind;
const libraryWords = /[\p{L}\p{N}]+/gu;
const libraryTerms = text => new Set([...text.matchAll(libraryWords)].map(m => libraryTerm(m[0])).filter(Boolean));

// Appends a passage of text to el with the words of the query marked. It starts a little before the stretch of the text that holds
// the most different words of the query.
function libraryMark(el, text, terms, width = 280) {
  const flat = text.replace(/^#{1,6}\s+|\*\*/gm, "").replace(/\s+/g, " "), isHit = m => terms.has(libraryTerm(m[0])), hits = [...flat.matchAll(libraryWords)].filter(isHit);
  const covered = at => new Set(hits.filter(m => m.index >= at && m.index < at + width - 40).map(m => libraryTerm(m[0]))).size;
  const best = hits.reduce((top, m) => (covered(m.index) > covered(top) ? m.index : top), hits[0]?.index ?? 0);
  const from = flat.lastIndexOf(" ", Math.max(0, best - 40)) + 1, part = flat.slice(from, from + width);
  let last = 0;
  if (from) el.append("…");
  for (const m of part.matchAll(libraryWords)) {
    if (!isHit(m)) continue;
    const mark = document.createElement("mark");
    mark.textContent = m[0];
    el.append(part.slice(last, m.index), mark);
    last = m.index + m[0].length;
  }
  el.append(part.slice(last) + (from + width < flat.length ? "…" : ""));
}

let libraryRun = 0, libraryRelatedState = null, libraryRelatedTimer, libraryTyping, pageChangedShown = null;
const samePage = (a, b) => a.split("#")[0] === b.split("#")[0];

// The saved sources that share at least two words with a tab's title and address, apart from that page itself
const libraryRelatedGroups = async ({ query, url }, opts) => libraryGroup(await libraryQuery(query, 60, { ...opts, minTerms: 2, skip: ["conversation"] })).filter(g => !g.url || !samePage(g.url, url));

// Called whenever the active tab may have changed: says how many saved sources relate to it, from its title and address alone.
// The library loads a moment later so that starting the panel does not wait for it. Fail open: the notice is a courtesy, and a
// library that cannot be read only leaves it out.
function libraryRelatedSoon(tab) {
  clearTimeout(libraryRelatedTimer);
  $("pageChanged").hidden = true; // it spoke of the page before
  libraryRelatedTimer = setTimeout(async () => {
    const url = /^https?:\/\//.test(tab.url || "") && !isRestricted(tab.url) && new URL(tab.url);
    try {
      const state = url && { query: [tab.title, url.hostname.replace(/^www\.|\.\w+$/g, ""), url.pathname].join(" "), url: tab.url };
      const found = state ? await libraryRelatedGroups(state) : [];
      if (activeTab?.url !== tab.url) return; // the tab changed while the library was read
      if (state) libraryRelatedState = state;
      $("libraryRelated").hidden = !found.length;
      $("libraryRelatedText").textContent = `${found.length} related in your library`;
    } catch { $("libraryRelated").hidden = true; }
    try {
      const changed = url && await pageChanges(tab);
      if (activeTab?.url !== tab.url || !changed) return;
      pageChangedShown = changed;
      $("pageChangedText").textContent = `Changed since you saved it on ${new Date(changed.saved).toLocaleDateString()}: ${plural(changed.changes.length, "change")}, ` +
        `${plural(changed.added, "word")} added, ${changed.removed.toLocaleString()} removed`;
      $("pageChanged").hidden = false;
    } catch { /* fail open, as above: a page that cannot be read now has no notice */ }
  }, 1200);
}

// The changes to the tab's page since the newest copy of it the library holds, or null when there is no copy or no change. The page is
// read as Summarize reads it; a PDF or a video is left out, since reading one means downloading it.
async function pageChanges(tab) {
  if (getPdfUrl(tab.url) || isYT(tab.url) || vimeoId(tab.url)) return null;
  await libraryOpen();
  const [doc, saved] = [...libraryDocs].filter(([, d]) => d.kind === "article" && d.url && samePage(d.url, tab.url)).sort((x, y) => y[1].saved - x[1].saved)[0] || [];
  if (!doc) return null;
  const page = await extract("page", tab.id);
  if (!page.text || fnv(page.text) + "." + page.text.length === saved.content) return null; // the library's own content key (library.js libraryReconcile)
  await loadScript("../../vendor/diff.min.js");
  const older = await redlineSource("library:" + doc), newer = { title: page.title || tab.title, url: tab.url, text: page.text }, diff = redlineDiff(older, newer);
  return diff.changes.length ? { older, newer, saved: saved.saved, ...diff } : null;
}

function libraryItem(group, passage, terms) {
  const item = document.createElement("li"), head = document.createElement("div"), title = document.createElement("h2"), badge = document.createElement("span"), meta = document.createElement("p"), snippet = document.createElement("p"), actions = document.createElement("div");
  item.className = "library-item"; head.className = "library-head"; title.className = "library-title"; badge.className = "badge"; meta.className = "hint library-meta"; snippet.className = "library-snippet"; actions.className = "row library-actions";
  title.textContent = group.title;
  badge.textContent = libraryKindName(group.kind);
  meta.textContent = [group.site, new Date(group.saved).toLocaleDateString(), group.hits.length > 1 && `${group.hits.length} matching passages`].filter(Boolean).join(" · ");
  libraryMark(snippet, passage, terms);
  head.append(title, badge);
  const add = actionButton("Add to workspace", () => libraryAddToWorkspace(group.doc));
  add.setAttribute("aria-label", `Add ${group.title} to workspace`);
  actions.append(add);
  if (group.workspaceId) actions.append(actionButton("Open conversation", () => restoreConversation(group.workspaceId)));
  if (group.kind === "highlight") {
    const remove = actionButton("Delete", async () => {
      const id = group.doc.slice("highlight:".length);
      try {
        await dbRun("highlights", "readwrite", store => store.delete(id));
        await syncHighlightScripts();
        for (const tab of await chrome.tabs.query({ url: highlightPattern(group.url) })) chrome.tabs.sendMessage(tab.id, { cmd: "kwRemoveHighlight", id }).catch(() => {}); // an open page unmarks it; the others never marked it
        await libraryAfterChange();
        renderLibrary();
      } catch (e) { showError("Could not delete the highlight: " + e.message); }
    });
    remove.setAttribute("aria-label", "Delete highlight: " + group.title);
    actions.append(remove);
  }
  if (/^https?:\/\//.test(group.url)) {
    const link = document.createElement("a");
    link.href = group.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = "Open page"; link.className = "library-link";
    actions.append(link);
  }
  item.append(head, meta, snippet, actions);
  return item;
}

async function renderLibrary() {
  const run = ++libraryRun, text = $("librarySearch").value.trim(), related = libraryRelatedState?.query === text ? libraryRelatedState : null;
  try {
    await libraryOpen();
    if (run !== libraryRun) return;
    // the kinds and sites the saved documents have, keeping the choice made
    const count = key => { const n = new Map(); for (const d of libraryDocs.values()) if (d[key]) n.set(d[key], (n.get(d[key]) || 0) + 1); return [...n]; };
    for (const [select, values, label] of [[$("libraryKind"), count("kind").map(([kind]) => kind).sort(), libraryKindName], [$("librarySite"), count("site").sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([site]) => site).slice(0, 40), site => site]]) {
      const chosen = select.value;
      select.replaceChildren(select.options[0], ...values.map(value => new Option(label(value), value)));
      select.value = chosen;
    }
    const days = Number($("libraryDate").value), kind = $("libraryKind").value, site = $("librarySite").value;
    const opts = { kinds: kind && [kind], sites: site && [site], since: days && Date.now() - days * 86400000 }, newest = libraryNewest();
    const groups = (related ? await libraryRelatedGroups(related, opts) : text ? libraryGroup(await libraryQuery(text, 80, opts))
      : [...libraryDocs].filter(([doc, d]) => newest.get(d.content) === doc && libraryPasses(d, opts)).sort((a, b) => b[1].saved - a[1].saved).map(([doc, d]) => ({ doc, ...d, hits: [{ key: libraryKey(doc, 0) }] }))).slice(0, 40);
    const passages = new Map((await libraryRecords(groups.map(g => g.hits[0].key))).filter(Boolean).map(chunk => [chunk.key, chunk.text]));
    if (run !== libraryRun) return;
    const terms = libraryTerms(text);
    $("libraryList").replaceChildren(...groups.map(g => libraryItem(g, passages.get(g.hits[0].key) || "", terms)));
    $("libraryStatus").textContent = libraryStatus.error || (text ? `${groups.length} match${groups.length === 1 ? "" : "es"}` : `${libraryDocs.size} saved item${libraryDocs.size === 1 ? "" : "s"}`);
    $("libraryEmpty").hidden = !!groups.length;
    $("libraryEmpty").textContent = libraryDocs.size ? "No matches. Try other words or loosen a filter." : "Nothing saved yet. Pages, answers, notes and highlights you save appear here.";
  } catch (e) { showError("Could not search the library: " + e.message); }
}

// The whole saved text of a document as a source of the workspace in front of the user; one a Local-only workspace saved stays
// private there (llm.js holdsPrivate). A copy that holds a Google editor's menus (sites-google.js googleShell) is its address instead, which
// the workspace reads as it reads an address added by hand.
async function libraryAddToWorkspace(doc) {
  const saved = libraryDocs.get(doc);
  if (aborter) return;
  if (!saved) { showError("That item is no longer in the library."); return; }
  try {
    const keys = Array.from({ length: saved.n }, (_, i) => libraryKey(doc, i)), text = (await libraryRecords(keys)).map(chunk => chunk.text).join(""), again = googleShell(saved.url, text);
    workspace.id ||= crypto.randomUUID(); workspace.multi = true; workspace.nextRef ||= workspace.sources.length;
    const ref = "S" + ++workspace.nextRef, own = libraryPrivate(saved) && { private: true };
    workspace.sources.push(again ? { id: crypto.randomUUID(), ref, title: saved.title, url: saved.url, kind: "article", text: "", status: "queued", ...own }
      : { id: crypto.randomUUID(), ref, title: saved.title, url: saved.url, kind: saved.kind, site: saved.site, text, totalChars: text.length, status: "loaded", prepared: true, ...own });
    showView("main"); renderWorkspace(); selectReader("sources");
    await saveConversation();
    if (again) $("stats").textContent = LIBRARY_SHELL_NOTE;
  } catch (e) { showError("Could not add that item to the workspace: " + e.message); }
}

// The composer's Ask | Library switch: which one is on is kept in #askMode's data-mode, which the question provider reads
for (const button of document.querySelectorAll("#askMode button")) button.addEventListener("click", () => {
  $("askMode").dataset.mode = button.dataset.mode;
  for (const other of document.querySelectorAll("#askMode button")) other.setAttribute("aria-pressed", String(other === button));
  $("libraryModeHint").hidden = button.dataset.mode !== "library";
});
$("btnLibrary").addEventListener("click", () => showView("library"));
$("btnLibraryBack").addEventListener("click", () => showView("main"));
$("librarySearch").addEventListener("input", () => { clearTimeout(libraryTyping); libraryTyping = setTimeout(renderLibrary, 150); });
for (const id of ["libraryKind", "librarySite", "libraryDate"]) $(id).addEventListener("change", renderLibrary);
$("btnRelated").addEventListener("click", () => { $("librarySearch").value = libraryRelatedState.query; showView("library"); });
// the comparison opens where Compare versions shows one (redline.js), with Explain changes
$("btnPageChanged").addEventListener("click", () => {
  redlineShown = pageChangedShown;
  showView("main"); selectReader("sources"); renderRedline();
  $("redlineTitle").focus();
});
$("btnRebuildLibrary").addEventListener("click", async () => {
  $("btnRebuildLibrary").disabled = true;
  try { await libraryOpen(); await libraryRebuild(); }
  catch (e) { showError("Could not rebuild the library: " + e.message); }
  $("btnRebuildLibrary").disabled = false;
  renderLibrary();
});
libraryStatus.listener = () => { if (libraryStatus.phase) $("libraryStatus").textContent = `${libraryStatus.phase} ${libraryStatus.done} of ${libraryStatus.total} saved conversations…`; };
