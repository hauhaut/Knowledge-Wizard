"use strict";

// ---------- notes ----------
// Pinned answers, selections and passages, and notes written here. They are saved apart from any workspace (store "notes", each
// with the workspace it was made in), rendered as Markdown, searchable in the library, and sent with a question when the workspace
// is set to include them.
const NOTE_KINDS = { answer: "Answer", selection: "Selection", passage: "Passage", note: "Note" };
let notesRun = 0, notesShownFor = null, noteSelection = null;

async function noteSave(note) {
  note.updated = Date.now();
  await dbRun("notes", "readwrite", store => store.put(note));
  libraryAfterChange().catch(e => libraryNote({ error: e.message }));
  renderNotes();
}

// A new note in the workspace in front of the user; the button that asked says "Pinned" for a moment
async function notePin(fields, button) {
  try {
    if (button) flashLabel(button, "Pinned");
    workspace.id ||= crypto.randomUUID();
    if (holdsPrivate(workspace.sources, conversationTurns)) workspace.heldPrivate = true; // a note may quote private material (llm.js holdsPrivate)
    await noteSave({ id: crypto.randomUUID(), workspaceId: workspace.id, created: Date.now(), url: "", ...fields });
  } catch (e) { showError("Could not save the note: " + e.message); }
}

function noteItem(note) {
  const item = document.createElement("li"), head = document.createElement("div"), badge = document.createElement("span"), meta = document.createElement("span"), body = document.createElement("div"), actions = document.createElement("div");
  item.className = "note"; head.className = "note-head row"; badge.className = "badge"; meta.className = "hint"; body.className = "markdown note-body"; actions.className = "row note-actions";
  badge.textContent = NOTE_KINDS[note.kind];
  meta.textContent = [new Date(note.updated).toLocaleString(), note.kind === "note" ? "" : note.title].filter(Boolean).join(" · ");
  renderMarkdown(body, note.md, { final: true });
  // [S1] in a note of another workspace is not this workspace's S1
  if (note.workspaceId !== workspace.id) for (const citation of body.querySelectorAll("button.citation")) citation.replaceWith(citation.textContent);
  const edit = actionButton("Edit", () => {
    const area = document.createElement("textarea");
    area.value = note.md; area.rows = 6; area.setAttribute("aria-label", "Edit note");
    body.replaceChildren(area);
    actions.replaceChildren(actionButton("Save", () => noteSave({ ...note, md: area.value }).catch(e => showError("Could not save the note: " + e.message)), "primary"), actionButton("Cancel", renderNotes));
    area.focus();
  });
  const remove = actionButton("Delete", async () => {
    try { await dbRun("notes", "readwrite", store => store.delete(note.id)); libraryAfterChange().catch(e => libraryNote({ error: e.message })); renderNotes(); }
    catch (e) { showError("Could not delete the note: " + e.message); }
  });
  edit.setAttribute("aria-label", "Edit note: " + note.title); remove.setAttribute("aria-label", "Delete note: " + note.title);
  actions.append(edit, actionButton("Copy", button => copyText(visualMarkdown(note.md), button)), remove);
  if (note.workspaceId && note.workspaceId !== workspace.id) actions.append(actionButton("Open conversation", () => restoreConversation(note.workspaceId)));
  if (/^https?:\/\//.test(note.url)) {
    const link = document.createElement("a");
    link.href = note.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = "Open page"; link.className = "library-link";
    actions.append(link);
  }
  head.append(badge, meta);
  item.append(head, body, actions);
  return item;
}

async function renderNotes() {
  const run = ++notesRun, all = $("notesScope").value === "all";
  notesShownFor = workspace.id;
  $("notesInclude").checked = !!workspace.includeNotes;
  try {
    const notes = (await dbRun("notes", "readonly", store => (all ? store.getAll() : workspace.id ? store.index("workspaceId").getAll(workspace.id) : []))).sort((a, b) => b.created - a.created);
    if (run !== notesRun) return;
    $("noteList").replaceChildren(...notes.map(noteItem));
    $("noteEmpty").hidden = !!notes.length;
    $("noteEmpty").textContent = all ? "No notes yet." : "No notes in this workspace yet. Pin an answer, a selection or a passage, or write one above.";
  } catch (e) { showError("Could not load notes: " + e.message); }
}

// Answers get a Pin button in the bar every final render adds to its element (export.js)
onRendered((el, { final }) => {
  if (!final || !el.closest("#out")) return;
  el.querySelector(":scope > .answer-tools")?.append(actionButton("Pin to notes", button => {
    const q = el.closest(".turn")?.querySelector(".chat-q").textContent.replace(/\s+📎.*$/, "") ?? "";
    const cited = [...new Set([...el.querySelectorAll("button.citation")].map(b => b.kwCite?.source).filter(Boolean))]; // a time of a recording included (player.js)
    const footer = cited.length ? `\n\n---\nSources:\n${cited.map(s => `- [${s.ref}] ${s.title}${/^https?:\/\//.test(s.url || "") ? " — " + s.url : ""}`).join("\n")}` : "";
    notePin({ kind: "answer", title: q || workspace.sources[0]?.title || "Answer", md: (q ? `**Q: ${q}**\n\n` : "") + el.kwMd + footer }, button);
  }, "ghost icon-pin"));
});

$("noteForm").addEventListener("submit", async event => {
  event.preventDefault();
  const md = $("noteInput").value.trim();
  if (!md) return;
  $("noteInput").value = "";
  await notePin({ kind: "note", md, title: md.split("\n")[0].replace(/[#*_`>]/g, "").trim().slice(0, 80) });
});

// What is selected in the conversation or the evidence pane is kept as the pin button's text, since the selection does not survive
// a change of tab
const noteCapture = from => () => {
  const text = String(getSelection()).trim();
  noteSelection = text ? { text, source: from === "sourceView" ? workspace.sources.find(s => s.id === $("sourceSelect").value) : null } : null;
  $("btnPinSelection").disabled = !noteSelection;
  $("noteSelectionHint").textContent = noteSelection ? `Selected: “${text.slice(0, 80)}${text.length > 80 ? "…" : ""}”` : "Select text in the conversation or the evidence pane, then pin it here.";
};
for (const id of ["out", "sourceView"]) for (const event of ["pointerup", "keyup"]) $(id).addEventListener(event, noteCapture(id));

$("btnPinSelection").addEventListener("click", () => {
  const { text, source } = noteSelection;
  notePin({ kind: "selection", title: text.split("\n")[0].slice(0, 80), url: source?.url || "", md: text.split("\n").map(line => "> " + line).join("\n") + (source ? `\n>\n> — [${source.ref}] ${source.title}` : "") }, $("btnPinSelection"));
});

$("btnPinPassage").addEventListener("click", () => {
  const passage = $("evidencePassage").textContent.trim(), source = evidenceMatch?.source;
  if (!passage || !source) { $("evidenceStatus").textContent = "Search for a passage or choose a citation first."; return; }
  notePin({ kind: "passage", title: source.title, url: source.url || "", md: `> ${passage.replace(/\n/g, "\n> ")}\n>\n> — [${source.ref}] ${source.title}${evidenceMatch.page ? ", " + partName(source, evidenceMatch.page, true) : ""}` }, $("btnPinPassage"));
});

// Keep highlight, offered once Open on page has selected a passage: the tab it did that in (evidence.js sets it)
let keepHighlightTab = null;
$("btnKeepHighlight").addEventListener("click", async () => {
  try {
    await highlightSelection(keepHighlightTab);
    libraryAfterChange().catch(e => libraryNote({ error: e.message }));
    $("btnKeepHighlight").hidden = true;
    $("evidenceStatus").textContent = "Highlight kept. The passage is marked whenever you open that page.";
  } catch (e) { $("evidenceStatus").textContent = "Could not keep the highlight: " + e.message; }
});

$("notesScope").addEventListener("change", renderNotes);
$("notesInclude").addEventListener("change", () => { workspace.includeNotes = $("notesInclude").checked; saveConversation(); });

// A question source (chat.js): with Include notes in context on, this workspace's notes go with the question as one source, unless the
// workspace already holds those notes from an earlier question. The copies of other versions of the notes stay, switched off, and so do
// all of them while the switch is off.
questionSources.push(async () => {
  const text = workspace.includeNotes && workspace.id ? (await dbRun("notes", "readonly", store => store.index("workspaceId").getAll(workspace.id))).sort((a, b) => a.created - b.created).map(note => note.md).join("\n\n---\n\n") : "";
  const held = text && workspace.sources.find(s => s.kind === "notes" && s.text === text);
  for (const s of workspace.sources) if (s.kind === "notes") s.included = s === held;
  return !text || held ? [] : [{ name: "Notes", text, kind: "notes", ...(workspace.heldPrivate && { private: true }) }];
});
