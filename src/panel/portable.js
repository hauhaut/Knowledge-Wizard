"use strict";

// A workspace nests about ten deep (a Studio mind map's leaves; a turn's usage, via, fallback and model): a file nested past
// PORTABLE_DEPTH is not one, and one of about 1,300 levels imports and then breaks every save (the browser's database refuses it).
// Real PDFs run to thousands of pages, never to PDF_MAX_PAGES.
const PORTABLE_DEPTH = 100, PDF_MAX_PAGES = 100000;

async function portableValue(value, unpack = false, depth = 0) {
  if (depth > PORTABLE_DEPTH) throw new Error("Invalid workspace file: nested too deeply.");
  if (!unpack && value instanceof Blob) {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsDataURL(value);
    });
    return { blob: data, name: value.name, type: value.type };
  }
  if (unpack && value && typeof value.blob === "string") {
    if (!/^data:[\w.+/-]*;base64,[a-zA-Z0-9+/=]*$/.test(value.blob)) throw new Error("Invalid file data.");
    const blob = await (await fetch(value.blob)).blob();
    return value.name ? new File([blob], String(value.name), { type: value.type || blob.type }) : blob;
  }
  if (Array.isArray(value)) return Promise.all(value.map(v => portableValue(v, unpack, depth + 1)));
  if (value && typeof value === "object") {
    const entries = [];
    for (const [key, child] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Invalid workspace key.");
      entries.push([key, await portableValue(child, unpack, depth + 1)]);
    }
    return Object.fromEntries(entries);
  }
  return value;
}

async function exportWorkspace() {
  try {
    const data = await portableValue(workspaceSnapshot());
    const url = URL.createObjectURL(new Blob([JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: data })], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url;
    link.download = (data.title || "workspace").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 90) + ".kw.json";
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) { showError("Could not export workspace: " + e.message); }
}

async function importWorkspace(text) {
  if (aborter) throw new Error("Stop the current request before importing.");
  const bundle = JSON.parse(text);
  if (bundle.format !== "knowledge-wizard" || bundle.version !== 1 || !Array.isArray(bundle.workspace?.sources)) throw new Error("Unsupported workspace file or version.");
  const entry = await portableValue(bundle.workspace, true), refs = new Set();
  let unread = 0;
  if (entry.attachments && !Array.isArray(entry.attachments)) throw new Error("Invalid attachments.");
  if (entry.sources.some(s => !s?.ref)) throw new Error("Missing source reference.");
  for (const source of [...entry.sources, ...(entry.attachments || [])]) {
    if (!source || typeof source.text !== "string" || typeof (source.title || source.name) !== "string") throw new Error("Invalid source.");
    // what is drawn from them at every start: a summary or reasoning of another type, or chapters that are not a list, would break it
    const record = v => v == null || (typeof v === "object" && !Array.isArray(v));
    if ([source.summary, source.reasoning].some(v => v != null && typeof v !== "string") || !record(source.media) || !record(source.transcript)
      || (source.chapters != null && (!Array.isArray(source.chapters) || !source.chapters.every(c => Number.isFinite(c?.start) && typeof c.title === "string")))) throw new Error("Invalid source.");
    // a summary made in parts: its footer counts the parts, and Continue carries on from their notes (parts.js)
    if ((source.partsRead ?? source.partsNotes) != null && !(Number.isInteger(source.partsRead) && source.partsRead >= 2 && source.partsRead <= MAX_PARTS && typeof source.partsNotes === "string")) throw new Error("Invalid source.");
    if (source.ref && (!/^S[1-9]\d*$/.test(source.ref) || refs.has(source.ref))) throw new Error("Invalid or duplicate source reference.");
    if (source.ref) refs.add(source.ref);
    if (source.pageImages && (!Array.isArray(source.pageImages) || source.pageImages.some(p => !Number.isInteger(p?.number) || p.number < 1 || !p.image || (source.totalPages && p.number > source.totalPages)))) throw new Error("Invalid PDF page images.");
    if (source.pages && (!Array.isArray(source.pages) || source.pages.length > PDF_MAX_PAGES || source.pages.some(p => !Number.isInteger(p?.number) || p.number < 1 || !Number.isInteger(p.start) || p.start < 0 || typeof p.text !== "string"))) throw new Error("Invalid PDF page text.");
    // what documents, workbooks and slide decks add: text and numbers of the forms their readers write (office.js)
    const count = n => Number.isInteger(n) && n >= 0, list = (v, ok) => v == null || (Array.isArray(v) && v.every(ok));
    if ((source.format != null && !/^(xlsx|xlsm|csv|tsv|ods|docx|docm|odt|html|ipynb|rtf|pptx|odp|epub|gsheets|gslides)$/.test(source.format)) || (source.pageUnit != null && !["s", "ch"].includes(source.pageUnit))
      || [source.byline, source.author, source.published, source.site].some(said => said != null && typeof said !== "string")
      || (source.modified != null && !/^\d{4}-\d{2}-\d{2}$/.test(source.modified)) || !list(source.readNotes, n => typeof n === "string") || !list(source.pages, p => (p.title == null || typeof p.title === "string") && [p.hidden, p.notes].every(flag => flag == null || flag === true))
      || !list(source.outline, o => typeof o?.title === "string" && count(o.level) && count(o.at) && (o.page == null || count(o.page)))
      || !list(source.sheets, s => typeof s?.name === "string" && typeof s.hidden === "boolean" && [s.rows, s.sentRows, s.start, s.end].every(count) && (s.header == null || count(s.header)))) throw new Error("Invalid document details.");
    // the screens of a full-page capture, and of the previous capture it is compared with
    if ([source, source.previous].some(s => s?.tiles && (!Array.isArray(s.tiles) || s.tiles.length > MAX_TILES || !Number.isInteger(s.tilesTotal) || s.tilesTotal < s.tiles.length))) throw new Error("Invalid screenshots.");
    // an earlier capture is shown and compared beside a current picture
    if (source.previous && !source.image && !source.pageImages?.length) throw new Error("Invalid source image.");
    for (const image of [source.image, source.previous?.image, ...(source.pageImages || []).map(p => p.image), ...(source.tiles || []), ...(source.previous?.tiles || [])].filter(Boolean)) {
      if (!/^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(image.url) || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 || image.height <= 0) throw new Error("Invalid source image.");
    }
    if ((source.pdfBlob && !(source.pdfBlob instanceof Blob)) || (source.file && !(source.file instanceof File))) throw new Error("Invalid source file.");
    if (source.totalPages != null && (!Number.isInteger(source.totalPages) || source.totalPages < 1 || source.totalPages > PDF_MAX_PAGES)) throw new Error("Invalid PDF page count.");
    if (source.region) {
      const r = source.region;
      if (![r.x, r.y, r.width, r.height, r.captureWidth, r.captureHeight].every(Number.isInteger) || r.x < 0 || r.y < 0 || r.width < 1 || r.height < 1 || r.x + r.width > r.captureWidth || r.y + r.height > r.captureHeight) throw new Error("Invalid focus region.");
    }
    if (source.url && !/^https?:\/\/|^file:\/\//.test(source.url)) throw new Error("Invalid source URL.");
    if (source.kind != null && !/^[a-z]{1,20}$/.test(source.kind)) throw new Error("Invalid source kind."); // a word the panel and the vault note print as it is
    // a file must not make the browser visit addresses, or capture a tab, unasked
    if ((source.url && !source.text && !source.image && !source.pdfBlob && !source.file) || (source.kind === "capture" && !source.image && entry.sources.includes(source))) { source.included = false; unread++; }
    delete source.tabId;
    source.imported = true; // its address is the file's word: PDF pages does not download it, and a local file's is never opened
    source.compare = false; source.snapshotView = "current";
    source.id = crypto.randomUUID();
  }
  // stretches [start, end) of a source's text, at least one; [[0, 0]] is the read of a source a request had no room for (source-tools.js
  // sourcePassages with a share of 0)
  const rangesOk = list => Array.isArray(list) && list.length > 0 && list.every(x => Array.isArray(x) && x.length === 2 && x.every(Number.isInteger) && 0 <= x[0] && x[0] <= x[1]);
  // what each answer's request sent of the sources it sent in part, which its footer and its citation checks read: the stretches, or
  // (1.5 and before) the characters from the start
  const readOk = read => read == null || (typeof read === "object" && !Array.isArray(read) && Object.entries(read).every(([ref, r]) => /^S[1-9]\d*$/.test(ref) && ((Number.isInteger(r) && r >= 0) || rangesOk(r))));
  // an answer made from all of a source read in parts (parts.js): its parts, the characters they carried and the notes Continue goes on
  // from; a Studio result made so keeps no notes
  const partsOk = (parts, notes = true) => parts == null || (typeof parts === "object" && !Array.isArray(parts) && Object.entries(parts).every(([ref, p]) => /^S[1-9]\d*$/.test(ref)
    && Number.isInteger(p?.parts) && p.parts >= 1 && p.parts <= MAX_PARTS && Number.isInteger(p.chars) && p.chars >= 0 && (!notes || typeof p.notes === "string")));
  // a turn's prefs are its prompt's (commands.js); the answer tokens and level a request may leave room for are a Studio request's own
  // (budget.js conversationFit), never a turn's, so a file that gives a turn them is no conversation the panel wrote
  const prefsOk = p => p == null || (typeof p === "object" && !Array.isArray(p) && !("answer" in p) && !("level" in p));
  // the sources an answer's request cut whose summary of all of it went with it (workspace.js sourceContext)
  const wholeOk = w => w == null || (Array.isArray(w) && w.every(ref => typeof ref === "string" && /^S[1-9]\d*$/.test(ref)));
  if (!Array.isArray(entry.turns) || entry.turns.some(t => typeof t.question !== "string" || typeof t.answer !== "string" || (t.ask != null && typeof t.ask !== "string") || (t.left != null && !(Number.isInteger(t.left) && t.left > 0)) || !readOk(t.read) || !partsOk(t.parts) || !prefsOk(t.prefs) || !wholeOk(t.whole))) throw new Error("Invalid conversation.");
  // the step log of an answer that used the library: Continue reads its refs and the footer prints the rest; what it read of cut sources
  // (source-tools.js) is given again by Continue from its stretches of text
  const cutOk = r => /^S[1-9]\d*$/.test(r?.ref) && typeof r.label === "string" && rangesOk(r.ranges);
  const logOk = l => l == null || (typeof l === "object" && Array.isArray(l.searches) && l.searches.every(q => typeof q === "string") && Number.isInteger(l.reads) && Number.isInteger(l.chars) && Array.isArray(l.refs) && l.refs.every(ref => /^S[1-9]\d*$/.test(ref))
    && (l.cut == null || (Array.isArray(l.cut) && l.cut.every(cutOk))));
  if (!entry.turns.every(t => logOk(t.library))) throw new Error("Invalid library log.");
  if (!Array.isArray(entry.copyLog) || entry.copyLog.some(t => typeof t !== "string")) throw new Error("Invalid conversation text.");
  if (entry.overview && !Array.isArray(entry.overview.turns)) throw new Error("Invalid audio overview."); // its turns are read as text and checked again when it is opened
  const lastUsage = entry.lastUsage;
  if (lastUsage && (typeof lastUsage.model !== "string" || [lastUsage.input, lastUsage.output].some(n => n != null && (!Number.isFinite(n) || n < 0)))) throw new Error("Invalid token usage.");
  // the answer footer prints the usage kept on each turn and summary: how it ended, what it cost, which model and connection answered
  const viaOk = via => via == null || (typeof via === "object" && typeof via.model === "string" && (!via.fallback || typeof via.fallback.from?.model === "string"));
  const usageOk = u => u == null || (typeof u === "object" && [u.input, u.output, u.cost].every(n => n == null || (Number.isFinite(n) && n >= 0)) && (u.fin == null || typeof u.fin === "string") && viaOk(u.via));
  if (![lastUsage, ...entry.turns.map(t => t.usage), ...entry.sources.map(s => s.usage)].every(usageOk)) throw new Error("Invalid token usage.");
  // Studio results are drawn from their data, so each is read again by the kind that made it: its restore (or clean) keeps what it can use
  // and refuses what leaves nothing. Titles are made from the data, and the state of practice is the panel's, so neither is taken from the file.
  if (entry.studio != null) {
    const { kind, outputs } = entry.studio, known = name => typeof name === "string" && Object.hasOwn(STUDIO_KINDS, name);
    if (!Array.isArray(outputs) || outputs.some(o => !known(o?.kind) || !viaOk(o.via))) throw new Error("Invalid Studio results.");
    try {
      entry.studio = { kind: known(kind) ? kind : "flashcards", outputs: outputs.map(o => {
        const made = STUDIO_KINDS[o.kind], data = (made.restore || made.clean)(o.data);
        // what its request read of the sources it cut, with the form's values that Make from all of it asks with again (its request
        // must be one the kind can make), and what a result made from all of them read in parts (parts.js makeInParts)
        const values = o.values, valuesOk = values && typeof values === "object" && typeof values.focus === "string" && (values.count == null || (Number.isInteger(values.count) && values.count >= 1 && values.count <= 40))
          && (values.columns == null || typeof values.columns === "string");
        if (!readOk(o.read) || (o.read != null && !(valuesOk && made.request(values))) || !partsOk(o.parts, false)) throw new Error("Invalid Studio results.");
        return { id: crypto.randomUUID(), kind: o.kind, title: made.title(data), data, mode: o.mode === "schema" ? "schema" : "instructed", truncated: !!o.truncated, via: o.via ?? undefined,
          ...(o.read != null && { read: o.read, values: { focus: values.focus, ...(values.count != null && { count: values.count }), ...(values.columns != null && { columns: values.columns }) } }), ...(o.parts != null && { parts: o.parts }) };
      }) };
    } catch { throw new Error("Invalid Studio results."); }
  }
  const restored = { id: crypto.randomUUID(), sources: entry.sources, attachments: entry.attachments || [], turns: entry.turns, copyLog: entry.copyLog,
    name: typeof entry.name === "string" ? entry.name : "", draft: typeof entry.draft === "string" ? entry.draft : "",
    model: typeof entry.model === "string" ? entry.model : "", multi: !!entry.multi, nextRef: Math.max(0, ...entry.sources.map(s => Number(s.ref.slice(1)))),
    inputMode: entry.inputMode === "visual" ? "visual" : "auto", lastUsage, localOnly: !!entry.localOnly, heldPrivate: entry.heldPrivate === true, overview: entry.overview, studio: entry.studio, messages: [],
    instructions: typeof entry.instructions === "string" ? entry.instructions.trim() : "" };
  await restoreConversation(restored.id, restored);
  chatMessages = sourceContext().messages;
  await saveConversation();
  // a file from someone else can carry instructions the model will follow as the user's, and a conversation it will take as its own
  // answers: say so where they can be read
  const notes = [unread && `${unread} imported address${unread === 1 ? " is" : "es are"} not downloaded yet. Tick the ones you trust, then Summarize.`,
    restored.instructions && "This workspace came with instructions for the model: read them under Sources before you ask.",
    // a source's summary goes to the model as its own earlier answer too
    (restored.turns.length || restored.sources.some(s => s.summary)) && "This workspace came with an earlier conversation, which the model takes as its own answers: read it before you ask."].filter(Boolean);
  if (notes.length) $("stats").textContent = notes.join(" ");
}
