"use strict";

// ---------- audio overview ----------
// Two hosts talk through the workspace's sources like a short radio programme. The model writes the script as JSON turns (which host, a
// chapter title on the first turn of a chapter, the words with [S#] citations) and voice.js speaks each turn in its host's voice. The dialog
// holds the player, the chapters and a transcript whose turns and citations can be clicked. A script can be kept with the workspace
// (workspace.overview, so History, export and deleting the workspace treat it as part of it) and downloaded as text, or as one audio file
// when a speech server made the voices.
const OVERVIEW_TURNS = { short: 8, medium: 16, detailed: 28 }; // by the header's Length: about two, five and nine minutes of speech
const OVERVIEW_SCHEMA = {
  type: "object", additionalProperties: false, required: ["title", "turns"],
  properties: { title: { type: "string" }, turns: { type: "array", items: { type: "object", additionalProperties: false, required: ["host", "chapter", "text"],
    properties: { host: { type: "string", enum: ["A", "B"] }, chapter: { type: "string" }, text: { type: "string" } } } } },
};
const OVERVIEW_CITATION = new RegExp(String.raw`(?<!\s)\s*(?:${CITATION_MARK.source})`, "g"); // a citation (evidence.js) and the space before it

let overview = null;       // the script on screen: { title, turns, model, via, created, workspaceId }
let overviewPlayer = null; // while it plays: { session, units, paused }
let overviewTurn = 0;      // the turn the player is on, or starts from
const overviewClips = new Map(); // what a speech server sent, so that a turn played again is not asked for again
const overviewPlain = new Set(); // models whose server refused a response format: they are asked for JSON in words only
const overviewNote = (text, bad = false) => { $("overviewStatus").textContent = text; $("overviewStatus").dataset.bad = bad; };

// The script in the model's reply, or one that was kept: { title, turns: [{ host: "A" | "B", chapter, text }] }. The reply is read as
// every JSON answer is (extract-table.js jsonRepair): in a code fence or between words, or cut off at the length limit (its complete turns are kept). The hosts are whoever speaks first and second,
// whatever the model calls them. A citation of a source the workspace does not have is dropped, with the space before it.
function overviewFrom(input, refs) {
  let data = input;
  if (typeof input === "string") try { data = jsonRepair(input); } catch { data = null; } // the boundary: text a model wrote; no script is said below
  const names = [], turns = (Array.isArray(data?.turns) ? data.turns : []).map((turn, i) => {
    const who = String(turn?.host ?? (i % 2 ? "B" : "A")).trim().toUpperCase(), seat = names.includes(who) ? names.indexOf(who) : names.push(who) - 1;
    return { host: "AB"[seat % 2], chapter: String(turn?.chapter ?? "").trim(), text: String(turn?.text ?? "").replace(OVERVIEW_CITATION, cite => refs.includes(/S\d+/.exec(cite)[0]) ? cite : "").trim() };
  }).filter(turn => turn.text);
  if (!turns.length) throw new Error("The model did not write a script that could be read. Try again, or choose another model.");
  return { title: String(data.title ?? "").trim() || "Audio overview", turns };
}

// Where chapters start: the turns that carry a title, and the first turn under the script's own title when it has none
const overviewChapters = script => script.turns.flatMap((turn, at) => turn.chapter || !at ? [{ title: turn.chapter || script.title, turn: at }] : []);

// What the voices say: each turn as one unit, or several when it is long (sentences grouped up to the size of a unit), with its host's voice
const overviewUnits = script => script.turns.flatMap((turn, at) => {
  const spoken = voiceSpoken(turn.text);
  return voiceSentences(spoken, VOICE_MAX, true).map(({ start, end }) => ({ text: spoken.slice(start, end), voice: turn.host === "B" ? 1 : 0, turn: at }));
});

// ---------- the player ----------
function overviewShow() {
  const chapter = overviewChapters(overview).findLast(c => c.turn <= overviewTurn), mark = (node, on) => on ? node.setAttribute("aria-current", "true") : node.removeAttribute("aria-current");
  for (const item of $("overviewChapters").children) mark(item.firstChild, Number(item.dataset.turn) === chapter?.turn);
  for (const item of $("overviewTranscript").children) {
    const now = Number(item.dataset.turn) === overviewTurn;
    mark(item, now);
    if (now && overviewPlayer) item.scrollIntoView({ block: "nearest" });
  }
}

function overviewSync() {
  const unsaved = workspace.overview?.created !== overview.created;
  $("btnOverviewPlay").textContent = !overviewPlayer ? "Play" : overviewPlayer.paused ? "Resume" : "Pause";
  $("btnOverviewSave").setAttribute("aria-pressed", String(!unsaved));
  $("btnOverviewSave").disabled = !cfg.rememberHistory;
  $("btnOverviewSave").title = cfg.rememberHistory ? "" : "Turn on Save conversations locally in Settings to keep it";
  $("btnOverviewAudio").disabled = cfg.speech.engine !== "server";
  $("btnOverviewAudio").title = cfg.speech.engine === "server" ? "" : "A browser's voices cannot be saved as a file. Choose a speech server in Settings → Audio.";
  $("overviewMeta").textContent = [`Written by ${overview.via ? viaLabel(overview.via) : overview.model}`, `${overview.turns.length} turns`, unsaved ? "not kept yet" : "kept with this workspace"].join(" · ");
}

// Plays from `turn`, or jumps there when it is already playing. A turn that is only a citation has no words: it goes on with the next
// turn that has, and when none does, the script is at its end, as when it was played through.
function overviewGo(turn) {
  const units = overviewPlayer?.units ?? overviewUnits(overview), at = units.findIndex(u => u.turn >= turn);
  if (at < 0) { overviewTurn = 0; overviewPlayer?.session.stop(); return overviewShow(); }
  overviewTurn = turn;
  if (overviewPlayer) { overviewPlayer.paused = false; overviewPlayer.session.jump(at); return overviewSync(); }
  try {
    const session = voicePlay(units, { from: at, clips: overviewClips, onUnit: i => { overviewTurn = units[i].turn; overviewShow(); } });
    overviewPlayer = { session, units, paused: false };
    overviewNote("Voices: " + voiceLabel(session.target));
    session.done.then(result => { if (result === "ended") overviewTurn = 0; }, e => overviewNote(e.message, true)).finally(() => {
      if (overviewPlayer?.session === session) { overviewPlayer = null; overviewShow(); overviewSync(); }
    });
  } catch (e) { overviewNote(e.message, true); }
  overviewSync();
}

function overviewRender() {
  $("overviewMake").hidden = !!overview;
  $("overviewPlayer").hidden = !overview;
  const sources = workspace.sources.filter(s => s.included !== false).length;
  let voices;
  try { voices = "The voices are " + voiceLabel(voiceTarget()) + "."; } catch (e) { voices = e.message; } // not set up, or not allowed in a local-only workspace
  $("overviewIntro").textContent = `Two hosts talk through ${sources === 1 ? "the source" : "the " + sources + " sources"} in this workspace. The text of the sources goes to ${cfg.model} (${isLocalBase(cfg.endpoint) ? "on this machine or network" : "cloud"}). ${voices}`;
  if (!overview) return;
  $("overviewChapters").textContent = "";
  for (const chapter of overviewChapters(overview)) {
    const item = connEl("li", {}, actionButton(chapter.title, () => overviewGo(chapter.turn), "ghost"));
    item.dataset.turn = chapter.turn;
    $("overviewChapters").append(item);
  }
  $("overviewTranscript").textContent = "";
  const starts = new Map(overviewChapters(overview).map(c => [c.turn, c.title]));
  for (const [at, turn] of overview.turns.entries()) {
    const text = connEl("p", { className: "turn-text", textContent: turn.text });
    const item = connEl("li", { className: "overview-turn" }, ...(starts.has(at) ? [connEl("span", { className: "turn-chapter", textContent: starts.get(at) })] : []),
      actionButton(`Host ${turn.host}`, () => overviewGo(at), "ghost turn-who"), text);
    item.dataset.turn = at; item.dataset.host = turn.host;
    item.querySelector(".turn-who").setAttribute("aria-label", `Play from host ${turn.host}: ${turn.text.slice(0, 40)}`);
    renderCitations(text);
    item.addEventListener("click", event => { if (!event.target.closest("button")) overviewGo(at); });
    $("overviewTranscript").append(item);
  }
  overviewShow();
  overviewSync();
}

function overviewOpen() {
  if (overview && overview.workspaceId !== workspace.id) { overviewPlayer?.session.stop(); overview = null; overviewTurn = 0; overviewClips.clear(); }
  if (!overview && workspace.overview) {
    try { overview = { ...overviewFrom(workspace.overview, workspace.sources.map(s => s.ref)), model: workspace.overview.model, created: workspace.overview.created, workspaceId: workspace.id }; }
    catch (e) { overviewNote("The kept overview could not be read: " + e.message, true); }
  }
  overviewRender();
  if (!$("overviewDialog").open) $("overviewDialog").showModal();
  (overview ? $("btnOverviewPlay") : $("btnOverviewMake")).focus();
}

$("btnOverview").addEventListener("click", overviewOpen);
$("overviewDialog").addEventListener("close", () => overviewPlayer?.session.stop());
// a citation leaves the dialog to show its passage in the Sources tab (evidence.js opens it)
$("overviewDialog").addEventListener("click", event => { if (event.target.closest("button.citation")) $("overviewDialog").close(); }, true);
$("btnOverviewPlay").addEventListener("click", () => {
  if (!overviewPlayer) return overviewGo(overviewTurn);
  overviewPlayer.paused = !overviewPlayer.paused;
  overviewPlayer.paused ? overviewPlayer.session.pause() : overviewPlayer.session.resume();
  overviewSync();
});
$("btnOverviewPrev").addEventListener("click", () => overviewGo(Math.max(0, overviewTurn - 1)));
$("btnOverviewNext").addEventListener("click", () => overviewGo(Math.min(overview.turns.length - 1, overviewTurn + 1)));
$("btnOverviewAgain").addEventListener("click", () => { overviewPlayer?.session.stop(); overview = null; overviewTurn = 0; overviewNote(""); overviewRender(); $("btnOverviewMake").focus(); });
$("btnOverviewStop").addEventListener("click", () => aborter?.abort());

// ---------- writing the script ----------
$("btnOverviewMake").addEventListener("click", () => {
  if (aborter) return;
  asRequest(async signal => {
    $("btnOverviewMake").disabled = true; $("btnOverviewStop").hidden = false;
    const target = cfg.selection; // for every attempt, whatever another view picks meanwhile
    try {
      workspace.id ||= crypto.randomUUID();
      // sources that were added and not read yet are read first, as a question would
      for (const source of workspace.sources.filter(s => s.included !== false && !["ready", "loaded", "context"].includes(s.status))) {
        overviewNote(`Reading ${source.title}…`); source.status = "reading"; renderSources();
        try { await prepareSource(source, signal); source.status = "loaded"; source.error = ""; }
        catch (e) { source.status = signal.aborted ? "stopped" : "error"; source.error = e.message; throw e; }
      }
      renderSources();
      // a script needs no deep reasoning: thinking is off where the model allows it, else at the lightest level it offers (levels run lightest first)
      const turns = OVERVIEW_TURNS[cfg.length] ?? OVERVIEW_TURNS.medium, info = levelInfo(target), key = targetKey(target);
      const opts = { target, localOnly: workspace.localOnly, level: info.off ? "off" : info.levels[0] ?? "" };
      const system = `You write the script of an audio overview: a conversation between two hosts, A and B, who explain the supplied sources to a curious listener.
- Use only what the sources say, and add no facts of your own. End each statement taken from a source with its citation in square brackets, such as [S1] or [S2 p4], using only the source numbers given.
- Write for the ear: plain spoken sentences, no Markdown, lists, headings, links or emoji, and numbers as they are said aloud.
- A explains and leads. B asks what a listener would ask, reacts, and says so where the sources disagree or leave something open.
- Open with a one-sentence hook and end on the main takeaway.
- About ${turns} turns of two to four sentences each, in ${cfg.language}.
- Group the conversation into three to five chapters: the first turn of a chapter carries its short title in "chapter", every other turn leaves it empty.
Reply with JSON only: {"title": string, "turns": [{"host": "A" | "B", "chapter": string, "text": string}]}.`;
      // the sources take what the window leaves beside this request's own system message, ask, answer and level (budget.js fitChars), not
      // the chat's: no conversation goes with it
      const ask = "Write the script of the audio overview.", answer = turns * 160 + 600, headroom = reasoningHeadroom(target, opts);
      let text, via, refs, schema = !overviewPlain.has(key), chars = fitChars({ answer, headroom, images: sourceImages(readySources(workspace.sources)).length, history: system.length + ask.length });
      for (let retries = 0; ; retries++) {
        const ctx = sourceContext(undefined, chars); // its first two messages are the system prompt and the sources (workspace.js sourceMessages)
        if (!ctx.ready.length) throw new Error("Add a source to this workspace first: the overview is made from what the sources say.");
        const request = { messages: [{ role: "system", content: system }, ctx.messages[1], { role: "user", content: ask }], max_tokens: answer };
        text = ""; refs = ctx.ready.map(s => s.ref);
        try {
          for await (const d of chatStream({ ...request, max_tokens: answer + headroom }, signal, { ...opts, ...(schema && { responseFormat: OVERVIEW_SCHEMA }) })) {
            text += d.c || ""; via ??= d.via;
            overviewNote(`Writing the script with ${target.model}… ${(text.match(/"host"/g) || []).length} turns so far`);
          }
          break;
        } catch (e) {
          signal.throwIfAborted();
          if (retries < 2 && schema && [400, 422].includes(e.status) && /response_format|json_schema|schema/i.test(e.detail || "")) { overviewPlain.add(key); schema = false; }
          else if (retries < 2 && e.overflow) { ({ chars } = overflowChars(e.overflow, request, ctx.used, headroom)); learnWindow(target, e.overflow.limit); overviewNote("Too long for this model. Trying again with less of the sources…"); }
          else throw e;
        }
      }
      overview = { ...overviewFrom(text, refs), model: via?.model ?? target.model, via, created: Date.now(), workspaceId: workspace.id };
      if (holdsPrivate(workspace.sources, conversationTurns)) workspace.heldPrivate = true; // a script made from private material (llm.js holdsPrivate)
      overviewTurn = 0; overviewClips.clear();
      overviewNote("");
      overviewRender();
      $("btnOverviewPlay").focus();
    } catch (e) { overviewNote(e.name === "AbortError" ? "Stopped." : e.message, e.name !== "AbortError"); }
    finally { $("btnOverviewMake").disabled = false; $("btnOverviewStop").hidden = true; }
  });
});

// ---------- keeping and downloading ----------
const overviewFileName = () => (workspace.name || overview.title).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 90);

$("btnOverviewSave").addEventListener("click", async () => {
  if (workspace.overview?.created === overview.created) delete workspace.overview;
  else workspace.overview = { title: overview.title, turns: overview.turns, model: overview.model, created: overview.created };
  await saveConversation();
  overviewSync();
});

$("btnOverviewText").addEventListener("click", () => {
  const sources = workspace.sources.map(s => `- [${s.ref}] ${s.title}${/^https?:\/\//.test(s.url || "") ? " — " + s.url : ""}`).join("\n"), starts = new Map(overviewChapters(overview).map(c => [c.turn, c.title]));
  const lines = overview.turns.flatMap((turn, at) => [...(starts.has(at) ? [`## ${starts.get(at)}\n`] : []), `**Host ${turn.host}:** ${turn.text}\n`]);
  downloadBlob(new Blob([`# ${overview.title}\n\nSources:\n${sources}\n\n${lines.join("\n")}`], { type: "text/markdown;charset=utf-8" }), overviewFileName() + ".md");
});

// The turns as one file: MP3 clips and chained Ogg streams play back to back as they are; WAV clips each have a header, so the samples of
// all of them go under the first one's (RIFF chunks: "fmt " then "data", each an id, a little-endian size and the bytes)
$("btnOverviewAudio").addEventListener("click", () => asRequest(async signal => {
  try {
    const target = voiceTarget(), units = overviewUnits(overview), clips = [];
    for (const [at, unit] of units.entries()) { overviewNote(`Preparing the audio… ${at + 1} of ${units.length}`); clips.push(await voiceClip(unit, target, signal, overviewClips)); }
    const type = clips[0].type;
    let parts = clips;
    if (/wav/.test(type)) {
      const files = await Promise.all(clips.map(async clip => new Uint8Array(await clip.arrayBuffer())));
      const samples = bytes => { for (let at = 12; at + 8 <= bytes.length;) { const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(at + 4, true), tag = String.fromCharCode(...bytes.subarray(at, at + 4)); if (tag === "data") return [at + 8, at + 8 + Math.min(size || Infinity, bytes.length - at - 8)]; at += 8 + size + (size & 1); } };
      const spans = files.map(samples);
      if (spans.some(span => !span)) throw new Error(`${target.host} sent audio that is not a WAV file.`);
      const total = spans.reduce((n, [from, to]) => n + to - from, 0), head = files[0].slice(0, spans[0][0]), view = new DataView(head.buffer);
      view.setUint32(head.length - 4, total, true); view.setUint32(4, head.length - 8 + total, true);
      parts = [head, ...files.map((file, i) => file.subarray(...spans[i]))];
    }
    overviewNote("");
    downloadBlob(new Blob(parts, { type }), overviewFileName() + (/wav/.test(type) ? ".wav" : /ogg|opus/.test(type) ? ".ogg" : ".mp3"));
  } catch (e) { overviewNote(e.name === "AbortError" ? "Stopped." : e.message, e.name !== "AbortError"); }
}));
