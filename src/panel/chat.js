"use strict";

// ---------- prompt ----------
function contentNote(c, budget) {
  const used = Math.min(c.text.length, budget), total = c.totalChars ?? c.text.length;
  const notes = [];
  if (used < total) notes.push(`using ${used.toLocaleString()} of ${total.toLocaleString()} extracted characters`);
  if (c.pagesRead < c.totalPages) notes.push(`read ${c.pagesRead} of ${c.totalPages} PDF pages`);
  return notes.join("; ");
}

// What was read of a source, for the person: under its summary, under an answer that read it in part, and in an export. Worked out
// from what its reader recorded and from usedChars, the characters of its text the request carried (all of them when unset). A summary
// made in parts (partsRead, parts.js) read all of the text, part by part; usedChars is then what the parts carried together, less
// than the text only where a part had to be cut to fit the model's window. lookedUp: what the model read of the rest (source-tools.js).
function readLine(c) {
  const used = Math.min(c.text.length, c.partsRead ? Infinity : c.usedChars ?? Infinity), total = c.totalChars ?? c.text.length, n = x => x.toLocaleString(), read = [];
  const parts = c.partsRead ? `, in ${plural(c.partsRead, "part")}${c.usedChars < c.text.length ? `; ${n(c.text.length - c.usedChars)} of their characters left out to fit the model's window` : ""}` : "";
  const pages = c.pages?.filter(p => p.text && p.start < used) || [];
  if (c.sheets?.length) {
    const sent = c.sheets.filter(s => s.start < used), hidden = sent.filter(s => s.hidden).length;
    read.push([`${sent.length < c.sheets.length ? sent.length + " of " : ""}${plural(c.sheets.length, "sheet")}${hidden ? ` (${hidden} hidden)` : ""}${parts}`,
      ...sent.map(s => s.end > used ? `“${s.name}” in part` : s.sentRows < s.rows ? `“${s.name}”: ${n(s.sentRows)} of ${n(s.rows)} rows sent, statistics over all rows` : "")].filter(Boolean).join("; "));
  } else if (pages.length) {
    // the last page sent: the last one read when the request carried every page's text whole (sourceBody: what it leaves out is then
    // the blank lines before pages without text), else the last that starts before the cut; in part when its text goes on
    const unit = { s: "slide", ch: "chapter" }[c.pageUnit] || "page", whole = !c.pages.some(p => p.text && p.start + p.text.length > used), cut = pages.at(-1);
    const last = whole ? c.pagesRead ?? c.pages.at(-1).number : cut.number, partial = whole ? total > c.text.length : cut.start + cut.text.length > used;
    const first = c.pages[0].number, of = c.totalPages ?? c.pages.at(-1).number, sent = c.pages.filter(p => p.number <= last), hidden = sent.filter(p => p.hidden).length;
    const range = first === 1 && last === of && !partial ? (of === 1 ? `its one ${unit}` : `all ${of} ${unit}s`) : first === last ? `${unit} ${first} of ${of}` : `${unit}s ${first}–${last} of ${of}`;
    read.push(range + (hidden ? ` (${hidden} hidden)` : "") + (sent.some(p => p.notes) ? " and their speaker notes" : "") + parts + (partial ? `; ${unit} ${last} in part` : ""));
  } else if (c.text) read.push((!used || c.pages?.length ? `none of its ${n(total)} characters` : used < total ? `characters 1–${n(used)} of ${n(total)}` : `all ${n(total)} characters`) + parts); // a source of pages none of whose text the cut reaches went without any
  const pictures = c.pageImages?.map(p => p.number) || [];
  if (pictures.length) read.push(`${pictures.length === 1 ? "page" : "pages"} ${pictures.join(", ")} as ${pictures.length === 1 ? "an image" : "images"}`);
  else if (c.tiles?.length) read.push(plural(c.tiles.length, "screenshot"));
  else if (c.image) read.push("the image");
  const date = c.published || c.modified;
  return read.length ? `Read: ${read.join(" and ")}${c.lookedUp?.length ? "; also " + c.lookedUp.join(", ") : ""}${date ? " · dated " + date : ""}` : "";
}

// What a summary of each type of source attends to: the word after "Summarize the supplied", and one sentence after the shape.
// Each entry stands alone: without it, a source of that type is summarized as any other of its kind.
const SUMMARY_FOCUS = {
  spreadsheet: ["spreadsheet", "Say what the workbook is for and what each sheet holds, then the totals, extremes and trends its figures show. Copy figures exactly as the cells show them and cite cells as [S1 Sheet!B4]; take whole-column figures from the column statistics."],
  slides: ["slide deck", "Follow the deck's order, give each slide's point once, and add what the speaker notes say that the slides do not. Cite slides as [S1 s3]."],
  document: ["document", "Follow the document's sections, and say what its comments and tracked changes ask for or change, if it has any."],
  book: ["book", "Give the book's argument or story chapter by chapter, citing chapters as [S1 ch3]."],
  thread: ["thread", "Give the opening post's question or claim, the main positions in the replies with the support each has (points where shown), and what the thread settles, if anything."],
  paper: ["paper", "Give the question, the method, the main results with their numbers, and the limitations the authors state."],
  code: ["code file", "Say what the code does, its main parts, inputs and outputs, and anything that looks unfinished or risky."],
  capture: ["page capture", "Name each panel, chart or table, its values with units and the time shown, and say which values are unreadable."],
  video: ["video", "Anchor each key point with its [m:ss] timestamp from the transcript."],
  audio: ["audio", "Anchor each key point with its [m:ss] timestamp from the transcript."],
};

// more: a sentence that follows the instruction (a summary made from the notes of the source's parts, parts.js)
function buildRequest(c, contentBudget, more = "") {
  if (c.pdfBlob && !c.text && !c.pageImages?.length) throw new Error(PDF_IMAGE_HINT);
  // the answer budget is answerTokens() (Length); reasoning gets the level's headroom on top in streamChat. "Bullets as a rule" keeps a
  // summary of plain prose plain: asked only for "the form the content has", a local model drew a card for an essay 3 times in 3
  // (tests/live/quality.cjs), and never with the rule.
  const shapes = {
    short: "a sharp 4-6 sentence summary: lead with the core conclusion, then the most striking specifics — real numbers, named examples or standout quotes, never generic statements",
    medium: "a one-line TL;DR, then the 6-9 key points, then a one-line verdict. Give the key points the form the content has: bullets as a rule, and a drawing or a table where it is mostly figures, steps, dated events or a comparison. Make every point concrete: use the actual numbers, names and standout quotes from the content instead of vague summaries",
    detailed: "a TL;DR, sectioned key points covering every major topic (with a drawing or a table where a section is mostly figures, steps, dated events or a comparison), notable quotes and numbers, and a final takeaway",
  };
  const shape = shapes[cfg.length] || shapes.medium;
  // The source's type: its kind when its reader knows what it is, else where it came from, by the site its reader named or by its
  // address (the addresses sites.js reads). Never a guess from its text.
  const url = URL.canParse(c.url) ? new URL(c.url) : null, path = url?.pathname.split("/").filter(Boolean) || [], github = c.site === "GitHub" || url?.hostname === "github.com";
  const type = ["spreadsheet", "slides", "document", "book", "capture", "video", "audio"].includes(c.kind) ? c.kind : c.kind === "region" ? "capture"
    : ["Reddit", "Hacker News"].includes(c.site) || [redditThread, hackerNewsItem].includes(siteAdapter(c.url)) || (github && /^(issues|pull)$/.test(path[2]) && /^\d+$/.test(path[3])) ? "thread"
    : /^arxiv(\.org)?$/i.test(c.site) || (url?.hostname === "arxiv.org" && /^\/(abs|pdf|html)\/./.test(url.pathname)) ? "paper"
    : github && path[2] === "blob" && path.length > 4 ? "code" : "";
  const ref = c.ref || "S1", [label, focus] = SUMMARY_FOCUS[type] || [c.kind], note = contentNote(c, contentBudget);
  let extra = focus ? " " + focus.replaceAll("[S1 ", `[${ref} `) : "";
  if ((c.kind === "video" || c.kind === "audio") && c.lang && c.lang.split("-")[0].toLowerCase() !== (cfg.captionLang || "en"))
    extra += ` The captions are not in ${cfg.language}: translate everything, including quotes, into ${cfg.language}.`;
  // a source that was cut: the summary says what it leaves out, so it does not read as a summary of the whole
  if (note) extra += ` Only part of the source was supplied (${note}): end with one sentence saying what the summary does not cover.`;
  const messages = sourceMessages([{ ...c, ref }], [contentBudget]);
  const instruction = `Summarize the supplied ${label}. Produce ${shape}.${extra}${more}`;
  // Keep the source before task-specific instructions so follow-ups can reuse it.
  if (typeof messages[1].content === "string") messages[1].content += "\n\n" + instruction;
  else messages[1].content.push({ type: "text", text: instruction });
  return { max_tokens: answerTokens(), messages };
}

// ---------- summarize & follow-up chat ----------
// where the last answer came from: the bare model on this network, the connection (and provider) for hosted routes
const answerLabel = () => workspace.lastUsage?.via ? viaLabel(workspace.lastUsage.via) : cfg.model;

function setPhase(text) {
  if ($("phase").textContent !== text) $("phase").textContent = text;
}

function setBusy(b) {
  if (b) followUpAborter?.abort(); // a request of the panel's own takes the server from the suggestions (turns.js)
  $("btnGo").hidden = b;
  $("btnStop").hidden = !b;
  $("btnGo").disabled = b;
  $("btnSend").disabled = b || !!workspace.pendingAttachments;
  $("btnAttach").disabled = b;
  $("chip").disabled = b;
  for (const input of document.querySelectorAll('.model input')) input.disabled = b;
  $("btnScan").disabled = $("btnCheck").disabled = b;
  for (const button of document.querySelectorAll(".turn-action")) button.disabled = b;
  $("compareCapture").disabled = b;
  for (const id of ["gear", "btnCurrentTab", "btnCapture", "btnTabs", "btnSourceFiles", "btnAddUrls", "btnPageLinks", "fullPage", "btnAddTabs", "btnNewWorkspace", "inputMode", "refreshCapture", "btnFocusArea", "btnWorkspaceMenu", "btnOpenTab", "btnExpand", "btnImportWorkspace"]) $(id).disabled = b;
  clearInterval(progressTimer);
  if (b) {
    const started = Date.now();
    $("elapsed").textContent = "0s";
    progressTimer = setInterval(() => { $("elapsed").textContent = Math.floor((Date.now() - started) / 1000) + "s"; }, 1000);
  } else { setPhase(""); $("elapsed").textContent = ""; }
  renderSources();
}

async function summarize(mode, tabId) {
  if (aborter) aborter.abort();
  if (!cfg.endpoint || !cfg.model) {
    showError("Choose a model: enter your server in Connection, then select Find models.");
    showView("settings");
    return;
  }
  const t0 = Date.now(), target = cfg.selection; // whatever another view picks meanwhile
  chatMessages = [];
  copyLog = [];
  conversationSource = null;
  $("refreshCapture").checked = false;
  $("refreshCaptureLabel").hidden = true;
  $("inputMode").value = mode === "visual" ? "visual" : "auto";
  $("visionHint").hidden = mode !== "visual";
  workspace = { id: crypto.randomUUID(), sources: [], localOnly: workspace.localOnly }; // a new summary keeps the privacy choice
  $("workspaceName").value = $("workspaceInstructions").value = "";
  $("chatInput").placeholder = "Ask about this source…";
  conversationTurns = [];
  selectReader("summary");
  $("btnExport").hidden = true;
  $("newPage").hidden = true;
  $("emptyState").hidden = true;
  $("copySummary").hidden = true;
  $("jumpLatest").hidden = true;
  $("sumBody").textContent = "";
  $("thread").textContent = "";
  $("chatRow").hidden = false;
  $("btnCopy").hidden = true;
  $("contentNotice").hidden = true;
  $("stats").textContent = "";
  hideError();
  setBusy(true);
  const controller = aborter = new AbortController();
  const signal = controller.signal;
  try {
    setPhase("Reading source…");
    const sourceTabId = tabId ?? (await currentTab())?.id;
    const content = mode === "visual" ? await capturePage(sourceTabId, signal) : await extract(mode, sourceTabId, signal);
    signal.throwIfAborted(); if (!content.text?.trim() && !content.image && !content.pdfBlob) throw new Error("No readable text in this source."); // as a workspace source (workspace.js prepareSource): a model given a title alone could write a summary of its own
    conversationSource = { ...content, id: crypto.randomUUID(), ref: "S1", tabId: sourceTabId, status: "waiting" };
    workspace.sources = [conversationSource];
    await saveConversation(); signal.throwIfAborted();
    showTarget(content);
    renderSources();
    setPhase("Waiting for model…");
    const chars = summaryChars(content);
    $("stats").textContent = `sending ${Math.min(content.text.length, chars).toLocaleString()} chars${content.image ? " + page image" : ""} to ${cfg.model}${isLocalBase(cfg.endpoint) ? "" : " (cloud)"}…`;
    let req;
    const summary = await streamFitted(budget => {
      req = buildRequest(content, budget);
      conversationSource.usedChars = Math.min(content.text.length, budget);
      const note = contentNote(content, budget);
      $("contentNotice").textContent = note ? "Source truncated: " + note : "";
      $("contentNotice").hidden = !note;
      return { ...req, used: conversationSource.usedChars };
    }, chars, $("sumBody"), signal, setPhase, t0, { target });
    signal.throwIfAborted();
    chatMessages = req.messages.concat({ role: "assistant", content: summary });
    copyLog = [summary];
    conversationSource.summary = summary;
    conversationSource.summaryOf = summaryCovers(conversationSource); // the text it covered whole, if it did (workspace.js sourceContext)
    conversationSource.status = "ready";
    suggestFollowUps($("sumBody"));
    $("copySummary").hidden = false;
    $("copySummary").textContent = "Copy summary";
    $("stats").textContent = `${summary.length.toLocaleString()} chars · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${answerLabel()}`;
    $("btnCopy").hidden = false;
    $("chatRow").hidden = false;
    $("btnExport").hidden = false;
    renderSources();
    await saveConversation();
    signal.throwIfAborted();
    refreshTarget();
  } catch (e) {
    if (aborter !== controller) return;
    if (e.name !== "AbortError") showError(String(e.message || e));
    $("stats").textContent = e.name === "AbortError" ? "Stopped" : "Summary failed. You can retry.";
    if (conversationSource) { conversationSource.status = e.name === "AbortError" ? "stopped" : "error"; conversationSource.error = e.name === "AbortError" ? "" : e.message; await saveConversation(); }
  } finally {
    if (aborter === controller) {
      aborter = null;
      setBusy(false);
    }
  }
}

// Providers that add material to one question register here: async (question, signal, target) => [{ name, text, kind, image?, url? }].
// Their items join the question as [S#] sources the way attachments do, but are not kept for the next question.
const questionSources = [];

// prefs: { length, thinking } for this question alone, from the prompt it came from (commands.js); the turn keeps them for Regenerate and Continue
async function sendFollowUp(prefs = null) {
  const q = $("chatInput").value.trim();
  if (!q || aborter || workspace.pendingAttachments) return;
  if (!cfg.endpoint || !cfg.model) { showError("Choose a model before asking a question."); showView("settings"); return; }
  const t0 = Date.now(), target = cfg.selection; // for every step of the question, whatever another view picks meanwhile
  $("chatInput").value = "";
  resizeComposer();
  workspace.draft = q;
  selectReader("summary");
  hideError();
  const turn = { question: attachments.length ? `${q}  📎 ${attachments.map((a) => a.name).join(", ")}` : q, ask: q, answer: "", ...(prefs && { prefs }) };
  const { a: aEl } = appendTurn(turn);
  $("emptyState").hidden = true; // the welcome goes with the first question, before research waits for its searches to be approved
  $("out").scrollTop = $("out").scrollHeight;
  setBusy(true);
  setPhase("Preparing question…");
  const controller = aborter = new AbortController();
  const includedFiles = [];
  // the library's share of this question (libtools.js): what the model reads becomes [S#] sources, added after the answer
  const library = { question: q, turn, files: includedFiles, sources: [] };
  try {
    workspace.id ||= crypto.randomUUID();
    // a provider that fails fails the question: the others stop with it (a research plan under way), and only that failure is shown
    const extra = (await Promise.all(questionSources.map(provide => provide(q, controller.signal, target).catch(e => { controller.abort(); throw e; })))).flat();
    controller.signal.throwIfAborted();
    const material = [...attachments, ...extra];
    if (extra.length) { turn.question = `${q}  📎 ${material.map(a => a.name).join(", ")}`; drawQuestion(turn); }
    // library passages answered one earlier question each and are off by default, so only the workspace's own sources count here.
    // Library mode answers from the library, which a model that searches reads itself (libtools.js): no source needs to be on, and
    // the open page is not read for it
    const own = workspace.sources.filter(s => s.kind !== "library"), fromLibrary = $("askMode").dataset.mode === "library";
    if (!fromLibrary && own.length && !own.some(s => s.included !== false) && !material.length) throw new Error("Include a source or attach material before asking this question.");
    if (!fromLibrary && !workspace.sources.length && !material.length && !chatMessages.length) {
      const tab = await currentTab();
      controller.signal.throwIfAborted();
      if (!tab) throw new Error("Open a page or attach a source first.");
      workspace.sources.push({ id: crypto.randomUUID(), ref: "S1", tabId: tab.id, title: tab.title, url: tab.url,
        kind: $("inputMode").value === "visual" ? "capture" : "article", text: "", status: "queued" });
    }
    const queue = workspace.sources.filter(s => s.included !== false && !["ready", "loaded", "context"].includes(s.status));
    if (queue.length) {
      setPhase("Reading sources…");
      // their cards say what was read, or what could not be, while the answer is written and not only once it ends
      try {
        await Promise.all(Array.from({ length: Math.min(queue.length, Number(cfg.concurrency) || 3) }, async () => {
          while (queue.length) {
            controller.signal.throwIfAborted();
            const source = queue.shift(); source.status = "reading";
            try { await prepareSource(source, controller.signal); source.status = "loaded"; source.error = ""; }
            catch (e) { source.status = controller.signal.aborted ? "stopped" : "error"; source.error = e.message; throw e; }
          }
        }));
      } finally { renderSources(); }
      controller.signal.throwIfAborted();
    }
    conversationSource = workspace.sources[0] || null;
    if ([...workspace.sources.filter(s => s.included !== false), ...material].some(s => s.pdfBlob && !s.text && !s.pageImages?.length)) throw new Error(PDF_IMAGE_HINT);
    if (conversationSource && !workspace.multi) showTarget(conversationSource);
    await saveConversation();
    controller.signal.throwIfAborted();
    let capture;
    if ($("refreshCapture").checked && !workspace.multi && conversationSource?.kind === "capture") {
      setPhase("Refreshing page image…");
      capture = await recaptureSource(conversationSource, controller.signal);
      controller.signal.throwIfAborted();
      turn.question += " · Page refreshed " + new Date(capture.image.capturedAt).toLocaleTimeString();
      drawQuestion(turn);
    }
    if (workspace.sources.some(s => s.compare && !(s === conversationSource && capture ? capture.previous : s.previous)?.image)) throw new Error("Recapture this source before comparing snapshots.");
    const sources = capture ? workspace.sources.map(s => s === conversationSource ? { ...s, ...capture } : s) : workspace.sources;
    // The request within `chars` characters of text: the attached material first (up to the character limit), the sources get what is left
    let request;
    const build = (chars, room) => {
      let content = q, used = 0;
      const read = {}; // the attached files sent in part, as sourceContext gives the sources sent in part
      includedFiles.length = 0;
      for (const a of material) {
        const ref = "S" + ((workspace.nextRef || workspace.sources.length) + includedFiles.length + 1), sent = sourcePassages(a, q, Math.max(0, Math.min(Number(cfg.maxChars) || DEFAULTS.maxChars, chars) - used));
        const part = sourceText({ ...a, ref }, sent), note = contentNote(a, sentChars(sent));
        used += part.length;
        if (note) read[ref] = sent;
        // library passages serve this question only, as a model's library reads do: kept for their citations, switched off for the
        // questions after it unless the user switches them on in Sources
        includedFiles.push({ ...a, id: crypto.randomUUID(), ref, title: a.name, kind: a.kind || "file", status: "context", usedChars: sentChars(sent), ...(a.kind === "library" && { included: false }) });
        content += `\n\n--- attached file [${ref}]: ${a.name}${note ? " (truncated: " + note + ")" : ""} ---\n${part}`;
      }
      const { left } = conversationFit(q.length, material, room, prefs);
      const history = sources.length ? sourceContext(sources, Math.max(0, chars - used), left, sourceTool(target), q) : { messages: chatMessages.length ? chatMessages : sourceContext([], undefined, left).messages, used: 0 };
      library.cut = history.cut; // what read_source may read (source-tools.js)
      return request = { messages: [...history.messages, { role: "user", content: withImages(content, includedFiles) }], max_tokens: answerTokens(prefs?.length), used: used + history.used, left: history.left, kept: history.kept, read: { ...history.read, ...read }, whole: history.whole };
    };
    setPhase("Waiting for model…");
    const answer = await streamFitted(build, questionChars(q, material, prefs), aEl, controller.signal, setPhase, t0, { target, thinking: prefs?.thinking, library, ...(material.some(m => m.private) && { localOnly: true }) }); // material from a Local-only workspace keeps this question local
    controller.signal.throwIfAborted();
    if (capture) Object.assign(conversationSource, capture, { usedChars: Math.min(capture.text.length, Number(cfg.maxChars) || DEFAULTS.maxChars) });
    workspace.nextRef = (workspace.nextRef || workspace.sources.length) + includedFiles.length + library.sources.length;
    workspace.sources.push(...includedFiles, ...library.sources); // after the answer: their [S#] become citations when it is drawn again
    const upFront = includedFiles.filter(f => f.kind === "library");
    if (upFront.length) { const log = libtoolsLog(upFront); turn.library = turn.library?.cut ? { ...log, cut: turn.library.cut, chars: log.chars + turn.library.chars } : log; } // passages sent up front: Continue and Regenerate send them again, beside what was read of cut sources
    // an answer made where a Local-only workspace's material is stays local after that material goes, and so does its workspace (llm.js holdsPrivate)
    if (turn.private || holdsPrivate(workspace.sources, conversationTurns)) turn.private = workspace.heldPrivate = true;
    commitTurn(turn, answer, aEl);
    workspace.sources.forEach(s => { s.compare = false; });
    conversationSource ||= workspace.sources[0];
    renderSources();
    attachments = [];
    workspace.draft = $("chatInput").value;
    renderAttachments();
    $("stats").textContent = `${answer.length.toLocaleString()} chars · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${answerLabel()}`;
    await saveConversation();
  } catch (e) {
    if (aborter !== controller) return;
    turnBox.get(turn).box.remove();
    if (!$("chatInput").value.trim()) { $("chatInput").value = q; resizeComposer(); } // a draft typed meanwhile stays
    if (e.name !== "AbortError") showError(String(e.message || e));
  } finally {
    if (aborter === controller) {
      aborter = null;
      setBusy(false);
    }
  }
}

async function addFiles(files) {
  if (aborter) return;
  const recordings = [...files].filter(f => isMedia(f.type, f.name));
  if (recordings.length) addMediaFiles(recordings);
  files = [...files].filter(f => !recordings.includes(f));
  if (!files.length) return;
  const owner = workspace;
  owner.pendingAttachments = (owner.pendingAttachments || 0) + 1;
  $("btnSend").disabled = true;
  $("stats").textContent = "Reading attachments…";
  try {
    for (const f of files) {
      if (workspace !== owner) return;
      try {
        const parsed = await readAttachment(f);
        if (workspace !== owner) return;
        const text = parsed.text.trim();
        if (!text && !parsed.image && !parsed.pdfBlob) throw new Error(f.name + ": file is empty");
        attachments.push({ ...parsed, name: f.name, text });
      } catch (e) {
        if (workspace === owner) showError(String(e.message || e));
      }
      renderAttachments();
    }
  } finally {
    owner.pendingAttachments--;
    if (workspace === owner) {
      $("btnSend").disabled = !!aborter || !!owner.pendingAttachments;
      $("stats").textContent = owner.pendingAttachments ? "Reading attachments…" : "Attachments ready";
      await saveConversation();
    }
  }
}

function renderAttachments() {
  const box = $("attachList");
  box.textContent = "";
  box.hidden = !attachments.length;
  let remaining = Math.min(Number(cfg.maxChars) || DEFAULTS.maxChars, questionChars($("chatInput").value, attachments));
  attachments.forEach((a, i) => {
    const chip = document.createElement("span");
    chip.className = "attach-chip";
    if (a.image) {
      const preview = document.createElement("button"), img = document.createElement("img");
      preview.className = "attach-preview"; preview.setAttribute("aria-label", "Preview " + a.name);
      img.src = a.image.url; img.alt = ""; preview.appendChild(img);
      preview.addEventListener("click", () => openFocusArea(a)); chip.appendChild(preview);
    }
    if (a.pdfBlob) { const pages = document.createElement("button"); pages.textContent = "Pages"; pages.onclick = () => openPdfPages(a); chip.appendChild(pages); }
    if (a.region) { const refresh = document.createElement("button"); refresh.textContent = "Recapture"; refresh.disabled = !!aborter; refresh.onclick = () => refreshSource(a); chip.appendChild(refresh); }
    const label = document.createElement("span");
    const note = contentNote(a, remaining);
    remaining -= Math.min(remaining, a.text.length);
    label.textContent = `📎 ${a.name} · ${a.image ? a.image.width + " × " + a.image.height + " px" : (a.text.length / 1000).toFixed(1) + "k chars"}${note ? " · " + note : ""}`;
    const x = document.createElement("button");
    x.textContent = "×";
    x.title = "Remove " + a.name;
    x.setAttribute("aria-label", x.title);
    label.title = label.textContent;
    x.addEventListener("click", () => { attachments.splice(i, 1); renderAttachments(); saveConversation(); });
    chip.append(label, x);
    box.appendChild(chip);
  });
  updateContextInfo();
}

// Local only: a workspace's questions go only to models on this machine or network (chatStream enforces it with opts.localOnly,
// which streamChat takes from the workspace). The switch lives in the workspace menu.
$("localOnly").addEventListener("change", () => { workspace.localOnly = $("localOnly").checked; updateContextInfo(); saveConversation(); });
$("workspaceMenu").addEventListener("beforetoggle", () => { $("localOnly").checked = !!workspace.localOnly; });
