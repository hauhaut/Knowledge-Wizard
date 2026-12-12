"use strict";

let aborter = null;
let chatMessages = [];
let copyLog = [];
let attachments = [];
let conversationSource = null, activeTab = null, returnFocus = null;
let progressTimer = null;

// ---------- UI glue ----------
function showView(which) {
  if (which !== "main" && !$("viewMain").hidden) returnFocus = document.activeElement;
  $("viewMain").hidden = which !== "main";
  $("viewSettings").hidden = which !== "settings";
  $("viewHistory").hidden = which !== "history";
  $("viewLibrary").hidden = which !== "library";
  if (which === "settings") { renderServers(); renderEmbeddings(); renderVault(); renderStorage(); $("btnBack").focus(); }
  else if (which === "history") { renderHistory(); $("historySearch").focus(); }
  else if (which === "library") { libraryAfterChange().catch(e => libraryNote({ error: e.message })).then(renderLibrary); $("librarySearch").focus(); }
  else if (returnFocus?.isConnected && returnFocus.checkVisibility()) returnFocus.focus();
}
function showError(msg) {
  $("err").textContent = msg;
  $("err").hidden = false;
}
function hideError() { $("err").hidden = true; }

function resizeComposer() {
  const input = $("chatInput");
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
}

function showTarget(c) {
  $("target").textContent = c.title || c.url || "";
  $("target").title = c.url || "";
}

async function refreshTarget() {
  try {
    const tab = activeTab = await currentTab();
    if (!tab) return;
    libraryRelatedSoon(tab);
    if (workspace.sources.length) {
      const pdfUrl = getPdfUrl(tab.url).split("#")[0];
      $("newPage").hidden = workspace.sources.some(s => s.url === tab.url || (pdfUrl && getPdfUrl(s.url).split("#")[0] === pdfUrl));
      return;
    }
    const kind = isYT(tab.url) ? "video" : "article";
    showTarget({ kind, title: tab.title, url: tab.url });
  } catch { /* ignore */ }
}

async function init() {
  await loadCfg();
  if (secretsError) showError(secretsError.message); // no key can be read, saved or removed in this window: said once, up front
  renderChip();
  bindSettings();
  bindIntake();
  bindVideo();
  bindCommands();
  bindStudio();
  bindAudio();
  bindSpeech();
  bindAppearance();
  renderServers();
  refreshTarget();
  $("btnGo").addEventListener("click", () => workspace.multi ? runWorkspace() : summarize($("inputMode").value, conversationSource?.tabId));
  $("btnNewPage").addEventListener("click", () => summarize($("inputMode").value, activeTab?.id));
  $("inputMode").addEventListener("change", () => { $("visionHint").hidden = $("inputMode").value !== "visual"; });
  $("btnCapture").addEventListener("click", async () => {
    if (aborter) return;
    const owner = workspace, controller = aborter = new AbortController();
    hideError(); setBusy(true); setPhase($("fullPage").checked ? "Capturing the full page…" : "Capturing visible page…");
    try {
      const source = await capturePage(null, controller.signal, $("fullPage").checked);
      controller.signal.throwIfAborted();
      if (workspace !== owner) return;
      workspace.id ||= crypto.randomUUID(); workspace.multi = true; workspace.nextRef ||= workspace.sources.length;
      workspace.sources.push({ ...source, id: crypto.randomUUID(), ref: "S" + ++workspace.nextRef, status: "queued" });
      renderWorkspace(); selectReader("sources");
      await saveConversation();
    } catch (e) { if (workspace === owner && e.name !== "AbortError") showError(e.message); }
    finally { if (aborter === controller) { aborter = null; setBusy(false); } }
  });
  $("btnStop").addEventListener("click", () => aborter && aborter.abort());
  $("btnCopy").addEventListener("click", () => copyText(visualMarkdown(copyLog.map(visualMarkdown).join("\n\n")), $("btnCopy")));
  $("copySummary").addEventListener("click", () => copyText(visualMarkdown(copyLog[0]), $("copySummary")));
  $("btnExport").addEventListener("click", exportConversation);
  $("btnAddSources").addEventListener("click", () => { selectReader("sources"); $("tabSources").focus(); });
  $("btnCurrentTab").addEventListener("click", async () => {
    try { const tab = await currentTab(); if (tab) await addTabSources([tab]); }
    catch (e) { showError(e.message); }
  });
  $("btnTabs").addEventListener("click", async () => {
    try {
      const sourceWindow = EXPANDED ? (await currentTab())?.windowId : null;
      const tabs = await chrome.tabs.query(sourceWindow == null ? { currentWindow: true } : { windowId: sourceWindow });
      $("tabChoices").textContent = "";
      for (const tab of tabs.filter(t => !isRestricted(t.url) && !workspace.sources.some(s => s.url === t.url))) {
        const label = document.createElement("label"), check = document.createElement("input"), name = document.createElement("span");
        check.type = "checkbox"; check.value = tab.id;
        name.textContent = tab.title || tab.url;
        label.append(check, name);
        $("tabChoices").appendChild(label);
      }
      $("tabPicker").hidden = false;
      $("tabPicker").scrollIntoView({ block: "start" });
    } catch (e) { showError(e.message); }
  });
  $("btnAddTabs").addEventListener("click", async () => {
    try {
      const selected = [...$("tabChoices").querySelectorAll("input:checked")].map(x => Number(x.value));
      await addTabSources(await Promise.all(selected.map(id => chrome.tabs.get(id))));
      $("tabPicker").hidden = true;
    } catch (e) { showError(e.message); }
  });
  $("btnSourceFiles").addEventListener("click", () => $("workspaceFiles").click());
  $("workspaceFiles").addEventListener("change", () => {
    if (!aborter) {
      workspace.id ||= crypto.randomUUID(); workspace.multi = true;
      workspace.nextRef ||= workspace.sources.length;
      for (const file of $("workspaceFiles").files) workspace.sources.push({ id: crypto.randomUUID(), ref: "S" + ++workspace.nextRef, title: file.name, kind: "file", file, text: "", status: "queued" });
      renderWorkspace(); selectReader("sources");
      saveConversation();
    }
    $("workspaceFiles").value = "";
  });
  $("sourceSelect").addEventListener("change", () => { citedStatement = ""; $("sourceSearch").value = ""; renderSources(); });
  $("pdfPageSelect").addEventListener("change", () => {
    const source = workspace.sources.find(s => s.id === $("sourceSelect").value) || workspace.sources[0];
    if (source) { source.pageView = Number($("pdfPageSelect").value); renderSources(); }
  });
  $("btnFocusArea").addEventListener("click", openFocusArea);
  $("btnNewWorkspace").addEventListener("click", () => { saveConversation(); newWorkspace(); });
  $("btnExpand").addEventListener("click", () => openExpandedWorkspace());
  $("btnOpenTab").addEventListener("click", () => openExpandedWorkspace("tab"));
  $("workspaceMenu").addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    const button = $("btnWorkspaceMenu").getBoundingClientRect();
    $("workspaceMenu").style.top = button.bottom + 8 + "px";
    $("workspaceMenu").style.right = Math.max(8, window.innerWidth - button.right) + "px";
  });
  $("contextInfo").addEventListener("click", () => { selectReader("sources"); $("sourceList").scrollIntoView({ block: "start" }); });
  $("sourceSearch").addEventListener("input", () => { citedStatement = ""; findEvidence(); });
  $("sourceSearch").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); findEvidence(true); } });
  $("btnFindEvidence").addEventListener("click", () => findEvidence(true));
  $("btnOpenEvidence").addEventListener("click", openEvidencePage);
  $("btnHistory").addEventListener("click", () => showView("history"));
  $("workspaceName").addEventListener("input", () => { workspace.name = $("workspaceName").value; saveConversation(); });
  $("workspaceInstructions").addEventListener("input", () => { workspace.instructions = $("workspaceInstructions").value.trim(); saveConversation(); });
  $("btnExportWorkspace").addEventListener("click", exportWorkspace);
  $("btnImportWorkspace").addEventListener("click", () => $("workspaceImport").click());
  $("workspaceImport").addEventListener("change", async () => {
    const file = $("workspaceImport").files[0]; $("workspaceImport").value = "";
    if (file) try { await importWorkspace(await file.text()); } catch (e) { showError("Could not import workspace: " + e.message); }
  });
  $("btnHistoryBack").addEventListener("click", () => showView("main"));
  $("historySearch").addEventListener("input", renderHistory);
  for (const [name, tab] of READER_TABS) $(tab).addEventListener("click", () => selectReader(name));
  $("readerTabs").addEventListener("keydown", e => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      const tabs = READER_TABS.filter(([, tab]) => $(tab).offsetParent), last = tabs.length - 1, at = tabs.findIndex(([name]) => name === readerSelected());
      const [name, tab] = tabs[e.key === "Home" ? 0 : e.key === "End" ? last : (at + (e.key === "ArrowRight" ? 1 : last)) % tabs.length];
      selectReader(name);
      $(tab).focus();
    }
  });
  $("jumpLatest").addEventListener("click", () => { $("out").scrollTop = $("out").scrollHeight; $("jumpLatest").hidden = true; });
  $("out").addEventListener("scroll", () => { if ($("out").scrollHeight - $("out").scrollTop - $("out").clientHeight < 80) $("jumpLatest").hidden = true; });
  $("btnSend").addEventListener("click", () => sendFollowUp()); // the click is not a prompt's settings (sendFollowUp takes those)
  $("snapshotSelect").addEventListener("change", () => {
    const source = workspace.sources.find(s => s.id === $("sourceSelect").value) || workspace.sources[0];
    if (source) { source.snapshotView = $("snapshotSelect").value; renderSources(); }
  });
  $("refreshCapture").addEventListener("change", renderSources);
  $("compareCapture").addEventListener("change", () => { if (conversationSource) conversationSource.compare = $("compareCapture").checked; updateContextInfo(); });
  $("chatInput").addEventListener("input", () => {
    resizeComposer();
    workspace.draft = $("chatInput").value; clearTimeout(draftTimer); draftTimer = setTimeout(saveConversation, 300);
  });
  window.addEventListener("resize", resizeComposer);
  // the status line is one line, and what does not fit is in its tooltip
  new MutationObserver(() => { $("footerStats").title = [$("stats").textContent, $("tokenStats").textContent].filter(Boolean).join(" · "); }).observe($("footerStats"), { childList: true, characterData: true, subtree: true });
  $("chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendFollowUp(); }
  });
  $("chatInput").addEventListener("paste", e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  $("btnAttach").addEventListener("click", () => $("filePick").click());
  $("filePick").addEventListener("change", () => { addFiles($("filePick").files); $("filePick").value = ""; });
  document.body.addEventListener("dragover", (e) => { if (!$("chatRow").hidden) e.preventDefault(); });
  document.body.addEventListener("drop", (e) => {
    if (!$("chatRow").hidden && e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); }
  });
  $("gear").addEventListener("click", () => showView("settings"));
  $("btnBack").addEventListener("click", () => showView("main"));
  chrome.tabs.onActivated.addListener(refreshTarget);
  chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === "complete") refreshTarget(); });
  // A shortcut or menu action from background.js, which stores it for a panel that is still opening and sends it to the open views: it
  // runs in the side panel (Firefox: the sidebar) of the browser window it was made in, once, whichever of the two this view sees first.
  // It is taken out of session storage too, so a panel opened within the next 15 seconds does not run it again.
  let actionRan = 0; // the time of the last action this view ran
  const takeAction = async action => {
    if (action.windowId != null && action.windowId !== (await chrome.windows.getCurrent()).id) return false;
    if (action.t <= actionRan) return false;
    actionRan = action.t; chrome.storage.session.remove("pending");
    showView("main"); startPending(action.mode, action.tabId, action.prompt);
    return true;
  };
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg?.cmd === "receiveWorkspace" && pendingHandoff?.token === msg.token && sender.url?.startsWith(chrome.runtime.getURL("src/panel/panel.html"))) {
      respond(pendingHandoff.data); pendingHandoff = null; newWorkspace(false); $("stats").textContent = "Workspace moved to its new view."; return;
    }
    // from background.js only: a content script's message may come from a page that took over its renderer, and this one reads any
    // tab, adds any address and sends a question (Chrome docs, messaging: "Content scripts are less trustworthy"). The side panel runs
    // it, not an expanded tab or window beside it.
    if (msg?.cmd === "summarize" && sender.url?.startsWith(chrome.runtime.getURL("")) && !EXPANDED) takeAction(msg);
  });
  if (EXPANDED) {
    document.body.classList.add("expanded");
    $("visionHint").textContent = "Captures the source page, opening it briefly when needed. Requires a model that accepts images.";
    window.addEventListener("resize", () => selectReader(readerSelected()));
    selectReader("summary");
  }
  updateContextInfo();
  firstOpenScan(); // not awaited: the panel is ready while the servers on this machine are looked for
  // action queued by background before the panel finished loading
  const { pending } = await chrome.storage.session.get("pending");
  const handoff = new URL(location.href).searchParams.get("handoff");
  if (handoff) {
    try {
      const data = await chrome.runtime.sendMessage({ cmd: "receiveWorkspace", token: handoff });
      if (!data) throw new Error("The original panel is no longer available. Reopen the saved workspace from History.");
      const entry = await portableValue(data, true); await restoreConversation(entry.id, entry);
      history.replaceState(null, "", chrome.runtime.getURL("src/panel/panel.html") + "?expanded=1");
    } catch (e) { showError("Could not restore workspace: " + e.message); }
  } else if (!(pending && Date.now() - pending.t < 15000 && await takeAction(pending)) && cfg.rememberHistory) {
    const { lastWorkspaceId } = await chrome.storage.local.get({ lastWorkspaceId: "" });
    if (lastWorkspaceId) await restoreConversation(lastWorkspaceId);
  }
}

// Settled once the settings are loaded, every control is bound and the last workspace is back. Until then cfg is the defaults and a
// click finds no handler, so whatever drives the panel from outside (the tests) waits for this before it acts.
const panelReady = init();
