"use strict";

// ---------- prompts in the composer ----------
// The prompt library (prompts.js) reaches the question box three ways: chips above it, "/" at the start of a question, and the
// right-click menus (background.js). "@" adds a tab, a source or a saved document to one question. The / and @ menus
// are ARIA comboboxes, the editable kind with a listbox (APG): focus stays in the question box, which names the highlighted option in
// aria-activedescendant, and Escape closes the list. The box is a textarea, which ARIA does not let carry the combobox role, so the
// role sits on the wrapper that holds it (the ARIA 1.1 form).
const cmdMenu = { items: [], at: 0, from: 0, run: 0, url: "" };
let cmdPrefs = null, cmdPrefsFor = "";   // the length and thinking of the prompt in the box, for the question it sends, and the start of its text
const mentionTokens = new Map();   // "@Title" as written in the box -> what it stands for
const commandLibrary = () => promptLibrary(cfg.prompts);

// The prompt, filled in, takes the place of what is in the question box; the caret waits where the user's own words go. The page is
// asked for its selection only when the template uses {{selection}}. The selection (or the one a right-click handed over) joins the
// question as an attached source, which {{selection}} names: inside the question it would read as the user's own words. For the same
// reason {{page}} names the page (or the link a right-click handed over) as a source of the question, by its [S#] and address, never by
// its title: the page becomes one, as a right-click on it makes it.
async function insertPrompt(prompt, input = "", { tab = null, selection, page } = {}) {
  tab ||= await currentTab();
  // fail open: a page the browser keeps scripts out of has no selection to offer
  if (selection === undefined && tab && prompt.template.includes("{{selection}}")) {
    const read = await run(tab.id, () => String(getSelection()), []).catch(() => "");
    selection = typeof read === "string" ? read.trim() : "";
  }
  const pageSource = !page && tab && prompt.template.includes("{{page}}");
  // an empty workspace still reads the page around it, as sendFollowUp does for a question that brings nothing of its own
  if ((selection || pageSource) && !workspace.sources.length && !chatMessages.length) workspace.sources.push({ id: crypto.randomUUID(), ref: "S1", tabId: tab.id, title: tab.title, url: tab.url, kind: "article", text: "", status: "queued" });
  else if (pageSource && !workspace.sources.some(s => s.url === tab.url)) await addTabSources([tab]);
  if (selection) {
    if (!attachments.some(a => a.kind === "selection" && a.text === selection)) attachments.push({ name: "Selected text", text: selection, kind: "selection", url: tab.url });
    renderAttachments();
  }
  const box = $("chatInput"), sources = workspace.sources.filter(s => s.included !== false), named = sources.slice(0, 8).map(s => `[${s.ref}] ${(s.title || s.name || "").slice(0, 50)}`);
  const address = page || tab?.url, ref = workspace.sources.find(s => s.url === address)?.ref;
  const values = {
    language: cfg.language, date: new Date().toLocaleDateString("sv-SE"), // Sweden writes dates as yyyy-mm-dd
    selection: selection ? "the selected text (attached)" : "",
    page: address ? `the page ${ref ? `[${ref}] ` : ""}(${address})` : "this page",
    sources: "the sources" + (named.length ? ` (${named.join(", ")}${sources.length > 8 ? `, and ${sources.length - 8} more` : ""})` : ""),
  };
  const { text, caret } = expandTemplate(prompt.template, { ...values, input }), bare = expandTemplate(prompt.template, { ...values, input: "" });
  box.value = text;
  box.focus();
  box.setSelectionRange(caret, caret);
  box.blur(); // a textarea scrolls to its caret when focus comes back to it, and the prompt is longer than the box
  box.focus();
  cmdPrefsFor = text.slice(0, 40);
  // what the box holds from here on is this prompt's text: the template around the place the words go (head, tail), under the name the thread shows it by
  cmdPrefs = { ...(prompt.length && { length: prompt.length }), ...(prompt.thinking && { thinking: prompt.thinking }), label: prompt.trigger ? "/" + prompt.trigger : prompt.name, head: bare.text.slice(0, bare.caret), tail: bare.text.slice(bare.caret) };
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

// Sends what is in the box with the length and thinking of the prompt it came from, and the words the user added to its template (what
// is between the template's head and tail) for the thread to show; a question that comes back unsent keeps them. Text written over the
// template is no longer the prompt's, and shows as it is.
async function sendPrompted() {
  const { label, head, tail, ...prefs } = cmdPrefs, state = cmdPrefs, text = $("chatInput").value.trim(), start = head.trimStart(), end = tail.trimEnd();
  const fits = text.startsWith(start) && text.endsWith(end) && text.length >= start.length + end.length;
  cmdPrefs = null;
  await sendFollowUp({ ...prefs, ...(fits && { shown: { label, words: text.slice(start.length, text.length - end.length).trim() } }) });
  if ($("chatInput").value.trim()) cmdPrefs = state;
}

// "/trigger some words" typed in full and sent goes out as the prompt with those words as its input. The box's own handler sends
// anything else, so this takes over only for a prompt or a prompt's settings.
function cmdSend(event) {
  const typed = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec($("chatInput").value.trim());
  const prompt = typed && commandLibrary().find(p => p.trigger === typed[1].toLowerCase() && p.placements.includes("slash"));
  if (!prompt && !cmdPrefs) return;
  event.preventDefault();
  event.stopPropagation();
  if (aborter) return;
  (async () => { if (prompt) await insertPrompt(prompt, typed[2] ?? ""); await sendPrompted(); })().catch(e => showError(String(e.message || e)));
}

// A right-click on a page, a selection, a link or an image (background.js): the prompt goes out in this workspace, about that thing.
// It is sent at once, so what the page handed over (its selected text) goes as an attached source, never inside the question where
// it would read as the user's own words
async function runMenuPrompt(tabId, { id, selection, link, image }) {
  const prompt = commandLibrary().find(p => p.id === id), tab = await chrome.tabs.get(tabId);
  if (!prompt) return showError("That prompt is no longer in your library.");
  if (aborter) return showError("Wait for the current answer to finish, then use the prompt again.");
  const target = image || link;
  if (target) await addTabSources([{ url: target, title: target }]);   // read when the question goes out
  else if (!selection && workspace.sources.length) await addTabSources([tab]);   // an empty workspace reads the page on its own
  await insertPrompt(prompt, "", { tab, selection: selection || "", page: target });
  await sendPrompted();
}

// ---------- the / and @ menus ----------
// Opens the list for the / or @ the caret follows. For /: the prompt whose trigger is what was typed, then those whose trigger starts with
// it, then those whose name contains it. For @: open tabs, then this workspace's sources, then saved documents (once there are two letters to search with).
// Choosing a mention writes its @Title into the question and remembers what it stands for; the provider below turns it into a source
// when the question is sent.
async function cmdUpdate() {
  const box = $("chatInput"), before = box.value.slice(0, box.selectionStart), run = ++cmdMenu.run;
  // the query after @ may hold spaces (a title does) but not end in one: a title chosen from the list ends the mention with its own space
  const slash = /^\/([a-z0-9-]*)$/i.exec(before), mention = !slash && /(?:^|\s)@((?:[^@\n]{0,40}[^@\s])?)$/.exec(before);
  if (!slash && !mention) return cmdClose();
  let groups = [];
  if (slash) {
    const q = slash[1].toLowerCase(), rank = p => p.trigger === q ? -1 : p.trigger.startsWith(q) ? 0 : p.name.toLowerCase().includes(q) || p.trigger.includes(q) ? 1 : 2;
    groups = [{ items: promptsHere(commandLibrary(), cmdMenu.url).filter(p => p.trigger && p.placements.includes("slash") && rank(p) < 2).sort((a, b) => rank(a) - rank(b))
      .map(p => ({ label: p.name, hint: "/" + p.trigger, choose: () => insertPrompt(p, box.value.slice(box.selectionStart).trim()) })) }];
  } else {
    const q = mention[1].toLowerCase(), has = text => !q || (text || "").toLowerCase().includes(q), title = text => text.replace(/\s+/g, " ").trim().slice(0, 48);
    const tabs = (await chrome.tabs.query(EXPANDED ? { windowId: (await currentTab())?.windowId } : { currentWindow: true }))
      .filter(t => !isRestricted(t.url) && !workspace.sources.some(s => s.url === t.url) && (has(t.title) || has(t.url))).slice(0, 8)
      .map(t => ({ label: title(t.title || t.url), hint: new URL(t.url).host, entry: { type: "tab", id: t.id, title: title(t.title || t.url) } }));
    const sources = workspace.sources.filter(s => has(s.title) || has(s.ref)).slice(0, 8)
      .map(s => ({ label: `${s.ref} · ${title(s.title || s.name || "")}`, hint: s.included === false ? "switched off" : "in this workspace", token: "@" + s.ref, entry: { type: "source", id: s.id, title: s.ref } }));
    groups = [{ label: "Open tabs", items: tabs }, { label: "In this workspace", items: sources }];
    if (q.length >= 2) {
      await new Promise(resolve => setTimeout(resolve, 150)); // a letter at a time does not search the library each time
      if (run === cmdMenu.run) groups.push({ label: "Library", items: libraryGroup(await libraryQuery(q, 24, { skip: ["conversation"], cloud: libraryCloud(cfg.selection, workspace.localOnly) })).slice(0, 6)
        .map(g => ({ label: title(g.title), hint: [g.kind, g.site].filter(Boolean).join(" · "), entry: { type: "library", id: g.doc, title: title(g.title) } })) });
    }
    groups = groups.filter(g => g.items.length);
  }
  if (run !== cmdMenu.run) return; // typed on while this was looked up
  cmdMenu.from = slash ? 0 : before.length - mention[1].length - 1;
  if (!groups.some(g => g.items.length)) return cmdClose();
  let i = 0;
  cmdMenu.items = groups.flatMap(g => g.items);
  $("commandList").replaceChildren(...groups.map(group => {
    const options = group.items.map(item => {
      const option = connEl("div", { id: "cmd-" + i, className: "command-option", role: "option", ariaSelected: "false" }, connEl("span", { className: "command-label", textContent: item.label }), connEl("span", { className: "command-hint", textContent: item.hint }));
      option.dataset.i = i++;
      return option;
    });
    return group.label ? connEl("div", { role: "group", ariaLabel: group.label }, connEl("div", { className: "command-group", ariaHidden: "true", textContent: group.label }), ...options) : options;
  }).flat());
  $("commandList").hidden = false;
  $("chatCombo").setAttribute("aria-expanded", "true");
  $("commandStatus").textContent = `${cmdMenu.items.length} suggestion${cmdMenu.items.length === 1 ? "" : "s"}. Arrow keys choose, Enter accepts, Escape closes.`;
  cmdHighlight(0);
}

function cmdHighlight(at) {
  cmdMenu.at = at;
  $("commandList").querySelectorAll("[role=option]").forEach((option, i) => option.setAttribute("aria-selected", String(i === at)));
  $("chatInput").setAttribute("aria-activedescendant", "cmd-" + at);
  $("cmd-" + at).scrollIntoView({ block: "nearest" });
}

function cmdClose() {
  cmdMenu.run++;
  cmdMenu.items = [];
  $("commandList").hidden = true;
  $("chatCombo").setAttribute("aria-expanded", "false");
  $("chatInput").removeAttribute("aria-activedescendant");
  $("commandStatus").textContent = "";
}

async function cmdChoose(item) {
  const box = $("chatInput");
  cmdClose();
  if (!item.entry) return item.choose();
  // @Title: a title another mention already has says what kind it is
  let token = item.token || "@" + item.entry.title;
  if (mentionTokens.has(token) && mentionTokens.get(token).id !== item.entry.id) token += ` (${item.entry.type})`;
  mentionTokens.set(token, item.entry);
  box.setRangeText(token + " ", cmdMenu.from, box.selectionStart, "end");
  box.focus();
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

// ---------- @ mentions in a question ----------
// A source of this workspace that is switched off is switched on (it is then read and cited like the others); an open tab that is
// not a source, and a saved document, join this question only.
questionSources.push(async (question, signal) => {
  let rest = question;
  const used = [];
  // longest first, so "@Doc 2" is not also read as "@Doc"
  for (const [token, entry] of [...mentionTokens].sort((a, b) => b[0].length - a[0].length)) if (rest.includes(token)) { used.push(entry); rest = rest.split(token).join(" "); }
  return (await Promise.all(used.map(async ({ type, id, title }) => {
    if (type === "library") {
      const doc = libraryDocs.get(id);
      if (!doc) throw new Error(`“${title}” is no longer in your library.`);
      // saved in a Local-only workspace: it may go only to a model on this machine or network, and this question is kept local
      const local = libraryPrivate(doc);
      if (local && libraryCloud(cfg.selection, workspace.localOnly)) throw new Error(`“${title}” was saved in a Local-only workspace, so it goes only to local models. Choose a local model, or turn off cloud fallback, to use it.`);
      // the passages that match the question first, with their neighbours, then the rest from the start, up to what Library mode sends
      const near = new Set((await libraryQuery(question, 60)).filter(h => h.doc === id).flatMap(h => [h.i - 1, h.i, h.i + 1]));
      const order = Array.from({ length: doc.n }, (_, i) => i).sort((a, b) => near.has(b) - near.has(a) || a - b);
      const picked = [];
      let size = 0;
      for (const row of (await libraryRecords(order.map(i => libraryKey(id, i)))).filter(Boolean)) if (!picked.length || size + row.length <= LIBTOOLS_ONESHOT) { picked.push(row); size += row.length; }
      picked.sort((a, b) => a.i - b.i);
      const text = picked.map((row, n) => (n && row.i !== picked[n - 1].i + 1 ? "\n\n[…]\n\n" : "") + row.text).join("");
      // a copy that holds a Google editor's menus (sites-google.js googleShell): the document is read again from its address
      if (googleShell(doc.url, text)) { const read = await fetchSource(doc.url, signal); return [{ ...read, name: read.title || title, ...(local && { private: true }) }]; }
      return [{ name: doc.title, kind: "library", url: doc.url, doc: id, ...(local && { private: true }), text }];
    }
    let source = type === "source" ? workspace.sources.find(s => s.id === id) : null;
    if (type === "tab") {
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (!tab) throw new Error(`“${title}” is no longer open. Take its @ mention out of the question, or open the page again.`);
      source = workspace.sources.find(s => s.url === tab.url);
      if (!source) { const content = await extract("auto", tab.id, signal); return [{ ...content, name: content.title || tab.title }]; }
    }
    if (!source) throw new Error(`The source ${title} is no longer in this workspace.`);
    if (source.included === false) { source.included = true; renderSources(); }
    return [];
  }))).flat();
});

// ---------- chips ----------
async function renderChips() {
  const tab = await currentTab().catch(() => null);
  cmdMenu.url = tab?.url || "";
  const chips = promptsHere(commandLibrary(), cmdMenu.url).filter(p => p.placements.includes("chip"));
  $("promptChips").textContent = "";
  $("promptChips").append(...chips.map(p => Object.assign(actionButton(p.name, () => insertPrompt(p, $("chatInput").value.trim()), "prompt-chip"), { title: p.template.slice(0, 200) })));
  $("promptChips").hidden = !chips.length;
}

// ---------- Settings: Prompts ----------
const PLACE_LABELS = { chip: "Chip above the composer", slash: "/ menu", selection: "Right-click on selected text", page: "Right-click on a page", link: "Right-click on a link", image: "Right-click on an image" };

// One <details> per prompt in the library: its fields, saved when one changes
function renderPromptSettings(open) {
  $("promptList").textContent = "";
  $("promptList").append(...commandLibrary().map(p => {
    const field = (label, control) => connEl("label", { className: "field" }, label, control);
    const name = connEl("input", { value: p.name, maxLength: 60 }), trigger = connEl("input", { value: p.trigger, placeholder: "for example summary", maxLength: 24, spellcheck: false, autocomplete: "off" });
    const template = connEl("textarea", { value: p.template, rows: 9, spellcheck: false });
    const places = PROMPT_PLACES.map(place => connEl("label", { className: "checkbox-field" }, connEl("input", { type: "checkbox", value: place, checked: p.placements.includes(place) }), PLACE_LABELS[place]));
    const select = (options, value) => Object.assign(connEl("select", {}, ...options.map(([v, text]) => connEl("option", { value: v, textContent: text }))), { value });
    const length = select([["", "Use the Length control"], ["short", "Short"], ["medium", "Medium"], ["detailed", "Detailed"]], p.length), thinking = select([["", "The model's own level"], ["off", "Off"], ["on", "On"]], p.thinking);
    const sites = connEl("textarea", { value: p.sites.join("\n"), rows: 2, spellcheck: false, placeholder: "example.com\n*.wikipedia.org" });
    const shown = connEl("span", { className: "hint", textContent: p.trigger ? " /" + p.trigger : "" }), head = connEl("summary", {}, p.name, shown);
    // a built-in left out of the stored list is the built-in again; one of your own is gone, after a second click
    const reset = actionButton(p.builtin ? "Reset to the built-in" : "Delete", async button => {
      if (!p.builtin && !button.dataset.confirm) { button.dataset.confirm = "1"; button.textContent = "Confirm delete"; return; }
      await saveCfg({ prompts: promptsToStore(commandLibrary().filter(o => o.id !== p.id)) });
      renderPromptSettings();
      renderChips();
    }, p.builtin ? "ghost" : "ghost danger-text");
    reset.disabled = p.builtin && !promptsToStore([p]).length;
    const box = connEl("details", { className: "prompt-edit", open: p.id === open }, head, field("Name", name), field("Slash trigger (letters, digits, hyphens)", trigger), field("Template", template),
      connEl("fieldset", { className: "prompt-places" }, connEl("legend", { textContent: "Offer it" }), ...places),
      field("Answer length", length), field("Thinking", thinking), field("Only on these sites (one per line, empty for everywhere)", sites), connEl("div", { className: "row" }, reset));
    box.addEventListener("change", async () => {
      const next = { ...p, name: name.value, trigger: trigger.value, template: template.value, placements: places.filter(l => l.firstChild.checked).map(l => l.firstChild.value), length: length.value, thinking: thinking.value, sites: sites.value.split("\n") };
      const { prompt, error } = checkPrompt(next), clash = prompt?.trigger && !triggerFree(commandLibrary(), prompt.trigger, p.id) && commandLibrary().find(o => o.trigger === prompt.trigger);
      $("promptStatus").textContent = error || (clash ? `“/${prompt.trigger}” is already the trigger of “${clash.name}”.` : `Saved “${prompt.name}”.`);
      if (error || clash) return;
      await saveCfg({ prompts: promptsToStore(commandLibrary().map(o => o.id === p.id ? prompt : o)) });
      Object.assign(p, prompt);
      head.firstChild.data = prompt.name;
      shown.textContent = prompt.trigger ? " /" + prompt.trigger : "";
      reset.disabled = p.builtin && !promptsToStore([p]).length;
      renderChips();
    });
    return box;
  }));
}

function bindCommands() {
  const box = $("chatInput");
  renderPromptSettings();
  renderChips();
  box.addEventListener("input", () => { if (!box.value.startsWith(cmdPrefsFor)) cmdPrefs = null; cmdUpdate(); }); // a question written over the prompt is not the prompt's
  box.addEventListener("click", cmdUpdate);
  box.addEventListener("keyup", event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) cmdUpdate(); });
  box.addEventListener("blur", cmdClose);
  // capture phase: these run before the box's and the Send button's own handlers (panel.js), whatever order they were added in
  $("chatRow").addEventListener("keydown", event => {
    if (event.target !== box || event.isComposing) return;
    const n = cmdMenu.items.length, open = !$("commandList").hidden && n;
    if (open && ["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); cmdHighlight((cmdMenu.at + (event.key === "ArrowDown" ? 1 : n - 1)) % n); }
    else if (open && ["Enter", "Tab"].includes(event.key) && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); cmdChoose(cmdMenu.items[cmdMenu.at]); }
    else if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cmdClose(); }
    else if (event.key === "Enter" && !event.shiftKey) cmdSend(event);
  }, true);
  $("chatRow").addEventListener("click", event => { if (event.target.closest("#btnSend")) cmdSend(event); }, true);
  $("commandList").addEventListener("mousedown", event => event.preventDefault()); // the box keeps focus
  $("commandList").addEventListener("click", event => { const option = event.target.closest("[role=option]"); if (option) cmdChoose(cmdMenu.items[option.dataset.i]); });
  chrome.tabs.onActivated.addListener(renderChips);
  chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === "complete") renderChips(); });
  $("btnAddPrompt").addEventListener("click", async () => {
    const id = "p-" + crypto.randomUUID().slice(0, 8), mine = { id, name: "New prompt", trigger: "", template: "Answer using {{sources}}.\n\nFocus: {{selection}} {{input}}", placements: ["slash"], length: "", thinking: "", sites: [] };
    await saveCfg({ prompts: promptsToStore([...commandLibrary(), mine]) });
    renderPromptSettings(id);
    $("promptList").querySelector("details[open] input").focus();
  });
  $("btnExportPrompts").addEventListener("click", () => downloadBlob(new Blob([exportPrompts(commandLibrary())], { type: "application/json" }), "knowledge-wizard-prompts.json"));
  $("btnImportPrompts").addEventListener("click", () => $("promptImport").click());
  $("promptImport").addEventListener("change", async () => {
    const file = $("promptImport").files[0];
    $("promptImport").value = "";
    if (!file) return;
    const result = importPrompts(await file.text(), commandLibrary());
    if (result.error) { $("promptStatus").textContent = result.error; return; }
    await saveCfg({ prompts: promptsToStore(result.library) });
    renderPromptSettings();
    renderChips();
    $("promptStatus").textContent = `Imported ${result.imported} prompt${result.imported === 1 ? "" : "s"}.` + (result.skipped.length ? ` Skipped ${result.skipped.length}: ${result.skipped.join(" ")}` : "");
  });
}
