"use strict";

let workspace = { id: null, sources: [] }, conversationTurns = [];
let historyDatabase, draftTimer, historyWrites = Promise.resolve();

async function prepareSource(source, signal) {
  if (source.text || source.image || source.prepared) return;
  let content;
  if (source.file) content = await readAttachment(source.file, signal);
  else if (source.kind === "capture") content = await capturePage(source.tabId, signal);
  else {
    const tab = await chrome.tabs.get(source.tabId);
    if (tab?.url !== source.url) throw new Error("The tab has changed. Add its current page as a new source.");
    content = await extract("auto", source.tabId, signal);
  }
  signal.throwIfAborted();
  if (!content.text.trim() && !content.image && !content.pdfBlob) throw new Error("No readable text in this source.");
  Object.assign(source, content, { id: source.id, ref: source.ref, prepared: true });
  delete source.file;
}

function sourceMessages(sources, budgets) {
  const text = sources.map((s, i) => {
    let head = `[${s.ref || "S1"}] ${s.title || "?"}\nType: ${s.kind}\nURL: ${s.url || "local file"}`;
    if (s.author || s.byline) head += `\nAuthor: ${s.author || s.byline}`;
    if (s.site) head += `\nSite: ${s.site}`;
    if (s.published) head += `\nPublished: ${s.published}`;
    if (s.kind === "video") head += `\nCaptions: ${s.langName}${s.asr ? " (auto-generated)" : ""}`;
    const note = contentNote(s, budgets[i]);
    return `${head}\n${sourceBody(s, budgets[i])}${note ? "\n[Source truncated: " + note + "]" : ""}`;
  }).join("\n\n---\n\n");
  return [
    { role: "system", content: `Answer the user's question in ${cfg.language} using the supplied sources. Cite evidence with [S1], [S2], etc. Compare evidence and identify disagreements or missing information. Previous answers may refer to earlier source selections or snapshots; use the currently supplied sources for present evidence. Use clean Markdown. Prefer concrete specifics — real numbers, names and short quotes — over generic phrasing.` + VISION_GUIDANCE + (cfg.custom ? "\n" + cfg.custom : "") },
    { role: "user", content: withImages(text || "Sources are attached to the question below.", sources) },
  ];
}

function sourceContext(sources = workspace.sources) {
  const ready = sources.filter(s => s.included !== false && ["ready", "loaded", "context"].includes(s.status));
  let remaining = Number(workspace.multi || sources.length > 1 ? cfg.workspaceChars : cfg.maxChars) || DEFAULTS.maxChars;
  const parts = new Map();
  for (const [i, source] of [...ready].sort((a, b) => a.text.length - b.text.length).entries()) {
    const part = source.text.slice(0, Math.floor(remaining / (ready.length - i)));
    parts.set(source.id, part); remaining -= part.length;
  }
  const total = ready.reduce((n, s) => n + s.text.length, 0), used = [...parts.values()].reduce((n, s) => n + s.length, 0);
  const summary = ready.filter(s => s.summary).map(s => `## [${s.ref}] ${s.title}\n\n${s.summary}`).join("\n\n");
  const messages = [
    ...sourceMessages(ready, ready.map(s => parts.get(s.id).length)),
    ...(summary ? [{ role: "assistant", content: summary }] : []),
    ...conversationTurns.flatMap(t => [{ role: "user", content: t.question }, { role: "assistant", content: t.answer }]),
  ];
  return { messages, ready, total, used, summary, imageCount: sourceImages(ready).length };
}

function historyDB() {
  if (!historyDatabase) historyDatabase = new Promise((resolve, reject) => {
    const request = indexedDB.open("knowledge-wizard", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("conversations", { keyPath: "id" });
      request.result.createObjectStore("history", { keyPath: "id" });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); historyDatabase = null; };
      resolve(request.result);
    };
    request.onerror = () => { historyDatabase = null; reject(request.error); };
    request.onblocked = () => { historyDatabase = null; reject(new Error("Close other Knowledge Wizard panels and retry.")); };
  });
  return historyDatabase;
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
    updated: Date.now(), model: cfg.model, messages: chatMessages, copyLog, turns: conversationTurns,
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
    if (workspace === owner) await chrome.storage.local.set({ lastWorkspaceId: owner.id });
  });
  try { await historyWrites; }
  catch (e) { if (workspace === owner) showError("Workspace could not be saved locally. Export a workspace file to keep a copy. " + e.message); }
}

async function renderHistory() {
  try {
    await historyWrites.catch(() => {});
    const entries = await storeHistory("getAll");
    const query = $("historySearch").value.trim().toLowerCase();
    const box = $("historyList");
    box.textContent = "";
    for (const item of entries.sort((a, b) => b.updated - a.updated).filter(x => (x.title + " " + x.model).toLowerCase().includes(query))) {
      const row = document.createElement("div");
      row.className = "history-item row";
      const open = document.createElement("button");
      open.className = "history-open";
      open.textContent = item.title;
      const detail = document.createElement("small");
      detail.textContent = `${new Date(item.updated).toLocaleString()} · ${item.count} source${item.count === 1 ? "" : "s"}`;
      open.appendChild(detail);
      open.addEventListener("click", () => restoreConversation(item.id));
      const remove = document.createElement("button");
      remove.className = "ghost history-delete";
      remove.textContent = "Delete";
      remove.setAttribute("aria-label", "Delete " + item.title);
      remove.addEventListener("click", async () => {
        try {
          await historyWrites.catch(() => {}); await storeHistory("delete", item.id);
          if (workspace.id === item.id) { clearTimeout(draftTimer); workspace.id = null; workspace.revision = 0; await chrome.storage.local.set({ lastWorkspaceId: "" }); }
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

async function restoreConversation(id, provided) {
  try {
    const entry = provided || await storeHistory("get", id);
    if (!entry) return;
    if (aborter) aborter.abort();
    aborter = null;
    setBusy(false);
    clearTimeout(draftTimer);
    workspace = { id: entry.id, sources: entry.sources, multi: entry.multi, nextRef: entry.nextRef, name: entry.name, revision: entry.revision || 0, draft: entry.draft || "", pageTabId: entry.pageTabId, lastUsage: entry.lastUsage };
    for (const source of workspace.sources) if (["reading", "waiting", "thinking", "writing"].includes(source.status)) source.status = "stopped";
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
    renderAttachments();
    showView("main");
    resizeComposer();
    selectReader("summary");
    if (conversationSource) showTarget(conversationSource);
    $("thread").textContent = "";
    renderInto($("sumBody"), conversationSource?.summary || "");
    if (workspace.multi) renderWorkspace();
    for (const turn of conversationTurns) {
      const q = document.createElement("div"), a = document.createElement("div"), copy = document.createElement("button");
      q.className = "chat-q"; q.textContent = turn.question;
      a.className = "markdown chat-a";
      copy.className = "ghost answer-copy"; copy.textContent = "Copy answer";
      copy.addEventListener("click", () => copyText(turn.answer, copy));
      $("thread").append(q, a, copy);
      renderInto(a, turn.answer);
    }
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

function selectReader(which) {
  const sources = which === "sources";
  $("out").hidden = sources;
  $("sourceView").hidden = !sources;
  if (EXPANDED && window.innerWidth >= 800) $("out").hidden = $("sourceView").hidden = false;
  $("jumpLatest").hidden = true;
  for (const [id, selected] of [["tabSummary", !sources], ["tabSources", sources]]) {
    $(id).setAttribute("aria-selected", String(selected));
    $(id).tabIndex = selected ? 0 : -1;
  }
  if (sources) {
    renderSources();
  }
}

function exportConversation() {
  const refs = workspace.sources.map(s => `- [${s.ref}] ${s.title}${s.url ? " — " + s.url : ""}${s.image ? ` · Image ${s.image.width} × ${s.image.height}${s.image.capturedAt ? "; captured " + s.image.capturedAt : ""} (pixels not embedded)` : ""}${contentNote(s, s.usedChars) ? " (" + contentNote(s, s.usedChars) + ")" : ""}`).join("\n");
  const text = `# ${workspace.sources[0]?.title || "Conversation"}\n\n${refs}\n\n${copyLog.join("\n\n---\n\n")}\n`;
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = (workspace.sources[0]?.title || "conversation").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 100) + ".md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function addTabSources(tabs) {
  if (aborter) return;
  workspace.id ||= crypto.randomUUID();
  workspace.multi = true;
  workspace.nextRef ||= workspace.sources.length;
  for (const tab of tabs) {
    if (workspace.sources.some(s => s.url === tab.url)) continue;
    if (isRestricted(tab.url)) { showError("This browser page cannot be added as a source."); continue; }
    workspace.sources.push({ id: crypto.randomUUID(), ref: "S" + ++workspace.nextRef, tabId: tab.id, title: tab.title, url: tab.url, kind: "article", text: "", status: "queued" });
  }
  renderWorkspace();
  selectReader("sources");
  await saveConversation();
}

function renderSources() {
  const selected = $("sourceSelect").value;
  $("sourceSelect").textContent = "";
  $("sourceList").textContent = "";
  const labels = { queued: "Queued", loaded: "Ready for questions", reading: "Reading…", waiting: "Waiting for model…", thinking: "Thinking…", writing: "Writing…", ready: "Ready", context: "Included with a question", stopped: "Stopped", error: "Needs retry" };
  for (const source of workspace.sources) {
    const card = document.createElement("div"), title = document.createElement("strong"), status = document.createElement("div"), actions = document.createElement("div");
    card.className = "source-card";
    title.textContent = `[${source.ref}] ${source.title}`;
    status.className = "source-status"; status.id = "status-" + source.id;
    status.dataset.status = source.status;
    status.setAttribute("role", "status");
    status.textContent = source.status === "thinking" && source.progress ? source.progress : labels[source.status] || "Extracted";
    if (source.error) status.textContent += " · " + source.error;
    const note = contentNote(source, source.usedChars ?? cfg.maxChars);
    if (note) { const hint = document.createElement("p"); hint.className = "hint"; hint.textContent = note; status.appendChild(hint); }
    actions.className = "row";
    const include = document.createElement("input"), includeLabel = document.createElement("label");
    include.type = "checkbox"; include.className = "source-include"; include.checked = source.included !== false; include.disabled = !!aborter;
    include.setAttribute("aria-label", "Use " + source.title + " as evidence");
    includeLabel.className = "source-toggle"; includeLabel.append(include, title);
    include.addEventListener("change", () => { source.included = include.checked; renderSources(); saveConversation(); });
    card.appendChild(includeLabel);
    if (["error", "stopped"].includes(source.status)) {
      const retry = document.createElement("button");
      retry.textContent = "Retry"; retry.className = "ghost"; retry.disabled = !!aborter;
      retry.addEventListener("click", () => runWorkspace(source.id)); actions.appendChild(retry);
    }
    const inspect = document.createElement("button"), remove = document.createElement("button");
    inspect.className = "ghost"; inspect.textContent = "Inspect"; inspect.disabled = !source.text && !source.image;
    inspect.addEventListener("click", () => inspectSource(source.ref));
    remove.className = "ghost"; remove.textContent = "Remove"; remove.disabled = !!aborter;
    remove.setAttribute("aria-label", "Remove " + source.title);
    remove.addEventListener("click", () => {
      workspace.sources = workspace.sources.filter(s => s.id !== source.id);
      if (!workspace.sources.length) { conversationTurns = []; $("thread").textContent = ""; }
      workspace.multi = true; renderWorkspace(); saveConversation();
    });
    actions.appendChild(inspect);
    if (["capture", "region"].includes(source.kind) && source.image) {
      const refresh = document.createElement("button"); refresh.className = "ghost recapture-source"; refresh.textContent = "Recapture"; refresh.disabled = !!aborter;
      refresh.onclick = () => refreshSource(source); actions.appendChild(refresh);
    }
    if (source.previous?.image) {
      const compare = document.createElement("input"), label = document.createElement("label"); compare.type = "checkbox"; compare.checked = !!source.compare; compare.disabled = !!aborter;
      label.className = "source-toggle"; label.append(compare, "Compare previous and current for the next question");
      compare.onchange = () => { source.compare = compare.checked; renderSources(); };
      card.appendChild(label);
      const times = document.createElement("p"); times.className = "hint";
      times.textContent = "Previous: " + new Date(source.previous.image.capturedAt).toLocaleString() + " · Current: " + new Date(source.image.capturedAt).toLocaleString(); card.appendChild(times);
    }
    if (source.pdfBlob || /\.pdf$/i.test(source.file?.name || "") || getPdfUrl(source.url)) {
      const pages = document.createElement("button"); pages.className = "ghost pdf-pages"; pages.textContent = "PDF pages"; pages.disabled = !!aborter;
      pages.onclick = () => openPdfPages(source); actions.appendChild(pages);
    }
    if (source.status !== "context") actions.appendChild(remove);
    card.append(status, actions); $("sourceList").appendChild(card);
    const option = document.createElement("option"); option.value = source.id; option.textContent = `[${source.ref}] ${source.title}`; $("sourceSelect").appendChild(option);
  }
  if (workspace.sources.some(s => s.id === selected)) $("sourceSelect").value = selected;
  const c = workspace.sources.find(s => s.id === $("sourceSelect").value) || workspace.sources[0];
  $("sourceSelectLabel").hidden = workspace.sources.length < 2;
  $("sourceMeta").textContent = c ? `${c.title} · ${c.text.length.toLocaleString()} extracted characters` : "Add pages or files, then summarize the sources together.";
  const preview = previewImage(c);
  $("snapshotLabel").hidden = !c?.previous?.image;
  $("snapshotSelect").value = c?.snapshotView || "current";
  if (preview) $("sourceMeta").textContent += ` · ${preview.width} × ${preview.height} px${preview.capturedAt ? " · Captured " + new Date(preview.capturedAt).toLocaleString() : ""}`;
  $("imagePreview").hidden = !preview;
  if (preview) { $("sourceImage").src = preview.url; $("sourceImage").alt = (c.title || "Source image") + (c.pageView ? " · page " + c.pageView : ""); }
  else $("sourceImage").removeAttribute("src");
  $("refreshCaptureLabel").hidden = workspace.multi || conversationSource?.kind !== "capture" || !chatMessages.length;
  $("compareCaptureLabel").hidden = $("refreshCaptureLabel").hidden || (!conversationSource?.previous && !$("refreshCapture").checked);
  $("compareCapture").checked = !!conversationSource?.compare;
  $("pdfPageLabel").hidden = !c?.pdfBlob; $("pdfPageSelect").textContent = "";
  if (c?.pdfBlob) for (let n = 0; n <= c.totalPages; n++) {
    const option = document.createElement("option"); option.value = n; option.textContent = n ? "Page " + n : "All extracted text"; $("pdfPageSelect").appendChild(option);
  }
  $("pdfPageSelect").value = c?.pageView || 0;
  $("sourceText").textContent = c?.pageView ? c.pages?.find(p => p.number === c.pageView)?.text || "No extracted text for this page." : c?.text || "";
  $("evidenceStatus").textContent = "";
  $("sourceDetails").hidden = !c?.text;
  if (!workspace.multi) $("workspaceBudget").textContent = "Page sources and files included in this conversation.";
  updateContextInfo();
  renderEvidence();
}

function renderWorkspace() {
  const out = $("out"), top = out.scrollTop, follow = out.scrollHeight - top - out.clientHeight < 80;
  const { ready, total, used, summary, imageCount, messages } = sourceContext();
  $("workspaceBudget").textContent = ready.length ? `Cross-source context: ${used.toLocaleString()} of ${total.toLocaleString()} characters across ${ready.length} sources${used < total ? " · text will be truncated" : ""}${imageCount ? ", plus " + imageCount + " images" : ""}. ${cfg.concurrency} summaries at a time.` : `Summarize up to ${cfg.concurrency} documents at a time. Add sources to begin.`;
  chatMessages = ready.length ? messages : [];
  copyLog = [...(summary ? [summary] : []), ...conversationTurns.flatMap(t => ["**Q: " + t.question + "**", t.answer])];
  $("sumBody").textContent = "";
  for (const source of workspace.sources) {
    const section = document.createElement("section"), title = document.createElement("h2"), answer = document.createElement("div");
    section.className = "source-summary"; title.textContent = `[${source.ref}] ${source.title}`;
    answer.id = "summary-" + source.id; answer.className = "markdown";
    section.append(title, answer); $("sumBody").appendChild(section);
    if (source.summary) {
      renderInto(answer, source.summary);
      const copy = document.createElement("button"); copy.className = "ghost answer-copy"; copy.textContent = "Copy summary";
      copy.addEventListener("click", () => copyText(source.summary, copy)); section.appendChild(copy);
    } else answer.textContent = source.error || (["context", "loaded"].includes(source.status) ? "Ready for questions." : source.status === "stopped" ? "Stopped. Ready to retry." : "Waiting to summarize…");
  }
  conversationSource = workspace.sources[0] || null;
  $("target").textContent = `Workspace · ${workspace.sources.length} source${workspace.sources.length === 1 ? "" : "s"}`;
  $("target").title = workspace.sources.map(s => s.title).join("\n");
  $("emptyState").hidden = !!workspace.sources.length;
  $("btnCopy").hidden = $("btnExport").hidden = !copyLog.length;
  $("copySummary").hidden = !summary;
  $("copySummary").textContent = "Copy all summaries";
  $("chatInput").placeholder = "Ask across these sources…";
  $("btnGo").textContent = "Summarize";
  $("contentNotice").hidden = true;
  out.scrollTop = follow ? out.scrollHeight : top;
  $("jumpLatest").hidden = follow || out.hidden;
  renderSources(); refreshTarget();
}

async function runWorkspace(onlyId) {
  if (aborter) return;
  if (!cfg.endpoint || !cfg.model) { showError("Choose a model before summarizing sources."); showView("settings"); return; }
  const queue = workspace.sources.filter(s => s.included !== false && ["queued", "loaded", "error", "stopped"].includes(s.status) && (!onlyId || s.id === onlyId));
  if (!queue.length) { selectReader("sources"); return; }
  const current = workspace, controller = aborter = new AbortController(), signal = controller.signal;
  hideError(); setBusy(true); renderWorkspace(); selectReader("summary");
  setPhase(`Summarizing ${queue.length} source${queue.length === 1 ? "" : "s"}…`);
  try {
    await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(1, Math.min(4, Number(cfg.concurrency) || 3))) }, async () => {
      while (queue.length && !signal.aborted) {
        const source = queue.shift(), startedAt = Date.now();
        source.status = "reading"; source.error = ""; renderSources();
        try {
          await prepareSource(source, signal);
          source.status = "waiting"; renderSources();
          await saveConversation(); signal.throwIfAborted();
          let budget = Number(cfg.maxChars) || DEFAULTS.maxChars;
          for (let attempt = 0; ; attempt++) {
            source.usedChars = Math.min(source.text.length, budget);
            const req = buildRequest(source, budget);
            try {
              source.summary = await streamChat(req.messages, req.max_tokens, $("summary-" + source.id), signal, phase => {
                const status = phase === "Writing…" ? "writing" : "thinking";
                if (source.status !== status) { source.status = status; source.progress = phase; renderSources(); }
                else if (source.progress !== phase) {
                  source.progress = phase;
                  const label = $("status-" + source.id)?.firstChild;
                  if (label) label.textContent = phase;
                }
              }, usage => { source.usage = usage; }, attempt ? Date.now() : startedAt);
              signal.throwIfAborted(); source.status = "ready"; break;
            } catch (e) {
              signal.throwIfAborted();
              if (attempt === 0 && e.status === 400 && /context|token|length|maximum/i.test(e.detail || "")) { budget = Math.floor(budget / 2); continue; }
              throw e;
            }
          }
        } catch (e) {
          if (workspace !== current) return;
          source.status = signal.aborted ? "stopped" : "error";
          source.error = signal.aborted ? "" : String(e.message || e);
        }
        if (workspace !== current) return;
        renderSources();
        await saveConversation();
      }
    }));
    if (workspace !== current) return;
    renderWorkspace();
    const ready = workspace.sources.filter(s => s.status === "ready").length;
    $("stats").textContent = `${ready} of ${workspace.sources.length} sources ready${signal.aborted ? " · stopped" : ""}`;
    await saveConversation();
  } finally {
    if (aborter === controller) { aborter = null; setBusy(false); }
  }
}
