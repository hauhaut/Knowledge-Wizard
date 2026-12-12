"use strict";

// ---------- speech ----------
// Reading an answer aloud and playing an audio overview share one player. It speaks units of text (a sentence, or a turn of a
// conversation) one after another, with the browser's speechSynthesis or with a server that has an OpenAI-style /v1/audio/speech route.
// cfg.speech = { engine: "browser" | "server", preset, rate, browserVoices: [A, B], base, model, voices: [A, B] }; the server's key is
// secrets.speech.apiKey. A unit is { text, voice: 0 | 1 } (the host who speaks it), plus what its caller keeps with it.
//
// Presets use the names each project documents: the OpenAI API reference (audio/speech: models tts-1, tts-1-hd and gpt-4o-mini-tts, voices
// including alloy and onyx), the Kokoro-FastAPI README (port 8880, model kokoro, voices af_bella and af_sky; am_michael is in Kokoro's voice
// list) and speaches' docs/usage/text-to-speech.md (port 8000, model speaches-ai/Kokoro-82M-v1.0-ONNX, voice af_heart).
const VOICE_PRESETS = {
  openai: { name: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini-tts", voices: ["alloy", "onyx"] },
  kokoro: { name: "Kokoro-FastAPI (local)", base: "http://localhost:8880/v1", model: "kokoro", voices: ["af_bella", "am_michael"] },
  speaches: { name: "speaches (local)", base: "http://localhost:8000/v1", model: "speaches-ai/Kokoro-82M-v1.0-ONNX", voices: ["af_heart", "am_michael"] },
};
// A unit is at most this many characters: a browser's online voices stop partway through a long utterance, and a server answers sooner
const VOICE_MAX = 280, CLIP_TIMEOUT_MS = 2 * 60 * 1000;

// [{ start, end }]: where each sentence is in `text`, a sentence longer than `max` cut after the last comma, semicolon or colon in the
// second half of the stretch that fits, else at its last space. With `group`, neighbours are joined while they fit in `max`.
function voiceSentences(text, max = VOICE_MAX, group = false) {
  const spans = [];
  for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)) {
    let start = index + segment.length - segment.trimStart().length;
    const end = index + segment.trimEnd().length;
    while (end - start > max) {
      const window = text.slice(start, start + max), clause = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": ")), space = window.lastIndexOf(" ");
      const cut = start + (clause >= max / 2 ? clause + 1 : space > 0 ? space : max);
      spans.push({ start, end: cut });
      for (start = cut; /\s/.test(text[start]); start++);
    }
    if (end > start) spans.push({ start, end });
  }
  return group ? spans.reduce((joined, span) => { const last = joined.at(-1); last && span.end - last.start <= max ? last.end = span.end : joined.push({ ...span }); return joined; }, []) : spans;
}

// What a listener hears of some text: citations (evidence.js) and timestamps (player.js, with their reference, ranges and lists of them)
// are for the eye, and the gaps they leave are closed. The space before one is taken from where it starts, so a long run of spaces is
// looked through once.
const VOICE_MARKS = new RegExp(String.raw`(?<!\s)\s*(?:${CITATION_MARK.source}|${STAMPS.source})`, "g");
const voiceSpoken = text => text.replace(VOICE_MARKS, "").replace(/\s+/g, " ").replace(/\s+([.,;:!?])/g, "$1").replace(/[,;:](?=[.!?])/g, "").trim();

// ---------- where the text is spoken ----------
// The engine a unit goes to. The browser's voices are chosen here: the voice named in Settings or the browser's default for the first host,
// and for the second the one named, else the next voice of the same language that runs on this computer, else the first host's voice at
// a lower pitch. A server needs an endpoint, a model and a voice. A local-only workspace speaks only through what stays on the
// machine or network: a voice that is not local to the browser sends its text to its provider. So does a conversation that holds what
// a Local-only workspace saved (llm.js holdsPrivate), whose answers were made from it.
function voiceTarget() {
  const { engine, rate, browserVoices, base, model, voices } = cfg.speech, localOnly = workspace.localOnly || workspace.heldPrivate || holdsPrivate(workspace.sources, conversationTurns);
  if (engine === "server") {
    if (!base || !model) throw new Error("A speech server is not set up. Choose an endpoint and model in Settings → Audio.");
    if (!voices[0]) throw new Error("The speech server needs a voice. Enter one in Settings → Audio.");
    const local = isLocalBase(base), host = new URL(base).host;
    if (localOnly && !local) throw new Error(`This workspace is local only, and the speech server ${host} is not on this machine or network.`);
    return { engine, url: base.replace(/\/+$/, "") + "/audio/speech", model, names: [voices[0], voices[1] || voices[0]], key: secretOf("speech", local), local, host, rate: Number(rate) || 1 };
  }
  if (!globalThis.speechSynthesis) throw new Error("This browser cannot speak. Choose a speech server in Settings → Audio.");
  const all = speechSynthesis.getVoices(), named = browserVoices.map(name => all.find(v => v.name === name));
  const first = named[0] || all.find(v => v.default), language = v => v?.lang.split("-")[0];
  const second = named[1] || all.find(v => v !== first && v.localService && language(v) === language(first)) || first, online = [first, second].find(v => v && !v.localService);
  // no first voice (an empty list, or voices of which none is the default and none is chosen) leaves it to the browser to pick one: unknown
  if (localOnly && (online || !first)) throw new Error(online
    ? `This workspace is local only, and the voice “${online.name}” is an online voice. Choose a voice that runs on this computer in Settings → Audio.`
    : all.length ? "This workspace is local only, and this browser has no default voice, so it cannot tell whether speech stays on this computer. Choose a voice that runs on this computer in Settings → Audio."
      : "This workspace is local only, and this browser lists no voices, so it cannot tell whether speech stays on this computer.");
  return { engine, voices: [first, second], pitch: [1, second === first ? 0.8 : 1], rate: Number(rate) || 1 };
}

// Where the text of the voices `used` goes, for the line that says so before and while it is spoken
function voiceLabel(target, used = [0, 1]) {
  if (target.engine === "server") return `${target.host} (${target.local ? "on this machine or network" : "over the internet"})`;
  const picked = [...new Set(used.map(i => target.voices[i]))].filter(Boolean), online = picked.some(v => !v.localService);
  return (picked.map(v => v.name).join(" and ") || "the browser's default voice") + (online ? " (online: the browser sends the text to its provider)" : "");
}

// The audio of one unit from a speech server, kept in `clips` so that a unit asked for again is not sent twice (a failed request is
// forgotten): POST /audio/speech { model, input, voice, response_format }, answered with the audio
function voiceClip(unit, target, signal, clips) {
  const key = [target.url, target.model, target.names[unit.voice], unit.text].join("\0");
  if (!clips.has(key)) clips.set(key, (async () => {
    let res;
    try {
      res = await fetch(target.url, { method: "POST", headers: { "Content-Type": "application/json", ...bearer(target.key) }, signal: AbortSignal.any([AbortSignal.timeout(CLIP_TIMEOUT_MS), signal]),
        body: JSON.stringify({ model: target.model, input: unit.text, voice: target.names[unit.voice], response_format: "mp3" }) });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new Error(e.name === "TimeoutError" ? `${target.host} did not answer within 2 minutes.` : `Cannot reach the speech server ${target.host} (${e.message})`);
    }
    if (!res.ok) { const detail = redactSecrets(await res.text().catch(() => ""), "speech").trim().slice(0, 300); throw Object.assign(new Error(`${target.host} answered ${res.status}${detail ? ": " + detail : ""}`), { status: res.status }); }
    return new Blob([await res.arrayBuffer()], { type: res.headers.get("content-type")?.split(";")[0] || "audio/mpeg" });
  })().catch(e => { clips.delete(key); throw e; }));
  return clips.get(key);
}

// ---------- the player ----------
let voiceCurrent = null;

// Speaks `units` from index `from`, one at a time, and returns the player { done, target, pause, resume, jump, stop }. done resolves with
// "ended" or "stopped" and rejects when the engine fails. onUnit(i) is called as unit i starts. Only one player runs: a new one stops the
// one before it. `clips` holds what a server sent, so a player that starts again over the same units asks for nothing twice; a server's
// next two units are asked for while one plays.
function voicePlay(units, { from = 0, clips = new Map(), onUnit } = {}) {
  const target = voiceTarget(), abort = new AbortController();
  voiceCurrent?.stop();
  let at = from, output = null, paused = false, moves = 0;
  const clip = i => units[i] && voiceClip(units[i], target, abort.signal, clips);
  const run = async () => {
    try {
      while (at < units.length && !abort.signal.aborted) {
        const i = at, move = moves, unit = units[i], end = Promise.withResolvers();
        onUnit?.(i);
        if (target.engine === "server") {
          const mine = clip(i);
          clip(i + 1)?.catch(() => {}); clip(i + 2)?.catch(() => {});
          const url = URL.createObjectURL(await mine);
          if (move !== moves || abort.signal.aborted) { URL.revokeObjectURL(url); continue; } // jumped or stopped while the clip came
          const sound = new Audio(url);
          sound.playbackRate = target.rate;
          sound.onended = end.resolve;
          sound.onerror = () => end.reject(new Error(`The browser could not play what ${target.host} sent.`));
          output = { ended: end.promise, pause: () => sound.pause(), resume: () => sound.play().catch(end.reject), cancel: () => { sound.pause(); end.resolve(); }, release: () => URL.revokeObjectURL(url) };
          if (!paused) output.resume();
        } else {
          const voice = target.voices[unit.voice], utterance = new SpeechSynthesisUtterance(unit.text);
          Object.assign(utterance, { rate: target.rate, pitch: target.pitch[unit.voice], ...(voice && { voice, lang: voice.lang }) });
          utterance.onend = end.resolve;
          utterance.onerror = e => ["canceled", "interrupted"].includes(e.error) ? end.resolve() : end.reject(new Error(`The browser could not speak this (${e.error}).`));
          // the utterance is kept in `output`: a browser may drop one nothing refers to before it has finished
          output = { utterance, ended: end.promise, pause: () => speechSynthesis.pause(), resume: () => speechSynthesis.resume(), cancel: () => { speechSynthesis.cancel(); end.resolve(); } };
          speechSynthesis.speak(utterance);
          if (paused) output.pause();
        }
        try { await output.ended; } finally { output.release?.(); output = null; }
        if (move === moves) at++;
      }
      return abort.signal.aborted ? "stopped" : "ended";
    } catch (e) {
      if (abort.signal.aborted) return "stopped"; // a clip that was on its way when the player was stopped
      abort.abort();
      throw e;
    } finally { if (voiceCurrent === session) voiceCurrent = null; }
  };
  const session = voiceCurrent = {
    target,
    pause() { paused = true; output?.pause(); },
    resume() { paused = false; output?.resume(); },
    jump(i) { at = i; moves++; paused = false; output?.cancel(); },
    stop() { abort.abort(); output?.cancel(); },
  };
  session.done = run();
  return session;
}

// ---------- reading an answer ----------
// The units of a rendered answer: each sentence with the range of text it covers (for the highlight), and a line for each block that is
// not prose. The renderer's own controls (the reasoning block, button bars, the contents list) and citation and timestamp buttons are
// not read; an inline formula is the word "formula".
const VOICE_SKIP = ".toc, .thinking, .code-head, .table-tools, .table-chart, .diagram-actions, button, svg, input, sup.fn-ref, [hidden], [aria-hidden=true]";
const VOICE_BLOCK = /^(p|li|h[1-6]|blockquote|ul|ol|div|section|details|summary|figure|figcaption|dl|dt|dd|hr)$/;
const VOICE_OMITTED = { code: "Code block omitted.", table: "Table omitted.", diagram: "Diagram omitted.", formula: "Formula omitted." };

function voicePlan(root) {
  const units = [], parts = [];
  let text = "";
  const add = (node, spoken, whole) => { parts.push({ node, from: text.length, to: text.length + spoken.length, whole }); text += spoken; };
  const flush = () => {
    for (const { start, end } of voiceSentences(text)) {
      const spoken = voiceSpoken(text.slice(start, end)), first = parts.find(p => p.to > start), last = parts.findLast(p => p.from < end), range = document.createRange();
      if (!spoken) continue;
      first.whole ? range.setStartBefore(first.node) : range.setStart(first.node, start - first.from);
      last.whole ? range.setEndAfter(last.node) : range.setEnd(last.node, end - last.from);
      units.push({ text: spoken, voice: 0, range });
    }
    parts.length = 0; text = "";
  };
  const omit = (node, kind) => { flush(); const range = document.createRange(); range.selectNode(node); units.push({ text: VOICE_OMITTED[kind], voice: 0, range }); };
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { add(child, child.data); continue; }
      if (child.nodeType !== 1 || child.kwChrome || child.matches(VOICE_SKIP)) continue;
      if (child.matches(".math-display")) omit(child, "formula");
      else if (child.matches(".math")) add(child, "formula", true);
      else if (child.matches(".code-block, pre")) omit(child, { mermaid: "diagram", csv: "table", tsv: "table" }[child.dataset.lang] || "code");
      else if (child.matches(".table-block, table")) omit(child, "table");
      else if (child.matches(".diagram-view")) omit(child, "diagram");
      else if (child.localName === "br") add(child, "\n", true);
      else if (VOICE_BLOCK.test(child.localName)) { flush(); walk(child); flush(); }
      else walk(child);
    }
  };
  walk(root);
  flush();
  return units;
}

// The sentence being read is marked with the CSS Custom Highlight API (Chrome 105, Firefox 140), which leaves the answer's DOM alone;
// without it the block around the sentence is marked. The conversation scrolls to keep the sentence in view.
function voiceMark(range) {
  const marks = globalThis.CSS?.highlights;
  document.querySelector(".reading")?.classList.remove("reading");
  if (marks) range ? marks.set("kw-reading", new Highlight(range)) : marks.delete("kw-reading");
  else if (range) (range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer).closest("p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, table")?.classList.add("reading");
  if (!range) return;
  const view = $("out").getBoundingClientRect(), line = range.getBoundingClientRect();
  if (line.top < view.top + 24 || line.bottom > view.bottom - 24) $("out").scrollTop += line.top - view.top - view.height / 3;
}

// Read aloud sits in its own row after the renderer's bar and the conversation's controls (turns.js), which it leaves alone. The one
// button reads, then pauses and resumes; Stop shows while an answer is being read.
let voiceReading = null; // { el, session, paused }

function voiceSync() {
  for (const row of document.querySelectorAll(".answer-voice")) {
    const [play, stop] = row.children, mine = voiceReading?.el === row.parentElement;
    labelOf(play).textContent = !mine ? "Read aloud" : voiceReading.paused ? "Resume" : "Pause";
    stop.hidden = !mine;
  }
}

function voiceRead(el) {
  if (voiceReading?.el === el) {
    voiceReading.paused = !voiceReading.paused;
    voiceReading.paused ? voiceReading.session.pause() : voiceReading.session.resume();
    return voiceSync();
  }
  try {
    const units = voicePlan(el), session = voicePlay(units, { onUnit: i => voiceMark(units[i].range) });
    voiceReading = { el, session, paused: false };
    $("stats").textContent = "Reading aloud with " + voiceLabel(session.target, [0]);
    session.done.catch(e => showError(e.message)).finally(() => { if (voiceReading?.session === session) { voiceReading = null; voiceMark(null); voiceSync(); } });
  } catch (e) { showError(e.message); }
  voiceSync();
}

onRendered((el, { final }) => {
  if (!final || !el.closest("#out")) return;
  if (voiceReading?.el === el) voiceReading.session.stop(); // its text was drawn again
  const row = Object.assign(document.createElement("div"), { className: "answer-voice kw-chrome", kwChrome: "end" });
  row.append(actionButton("Read aloud", () => voiceRead(el), "ghost voice-play icon-speaker"), Object.assign(actionButton("Stop", () => voiceReading?.session.stop(), "ghost voice-stop"), { hidden: true }));
  el.append(row);
});

// ---------- Settings: Audio, speech ----------
function renderSpeech() {
  const { engine, preset, rate, browserVoices, base, model, voices } = cfg.speech, saved = !!secrets.speech?.apiKey, installed = globalThis.speechSynthesis?.getVoices() || [];
  const put = (id, value) => { if (document.activeElement !== $(id)) $(id).value = value; }; // the field being typed in is not rewritten by the save of the one before it
  $("speechEngine").value = engine; $("speechBrowser").hidden = engine !== "browser"; $("speechServer").hidden = engine !== "server";
  for (const i of [0, 1]) {
    $("speechVoice" + i).textContent = "";
    $("speechVoice" + i).append(...[["", i ? "Automatic" : "Browser default"], ...installed.map(v => [v.name, `${v.name} (${v.lang})${v.localService ? "" : " · online"}`])].map(([value, textContent]) => connEl("option", { value, textContent })));
    $("speechVoice" + i).value = browserVoices[i];
    put("speechName" + i, voices[i]);
  }
  $("speechPreset").value = preset; put("speechBase", base); put("speechModel", model); $("speechRate").value = String(rate);
  put("speechKey", ""); $("speechKey").placeholder = saved ? "Saved. Type to replace." : "API key";
  $("btnSpeechKeyClear").hidden = !saved;
  try { $("speechPrivacy").textContent = `Speech is made by ${voiceLabel(voiceTarget())}.`; } catch (e) { $("speechPrivacy").textContent = e.message; } // not set up, or not allowed in a local-only workspace
}

function bindSpeech() {
  $("speechPreset").append(...[["", "Custom"], ...Object.entries(VOICE_PRESETS).map(([id, p]) => [id, p.name])].map(([value, textContent]) => connEl("option", { value, textContent })));
  const save = patch => saveCfg({ speech: { ...cfg.speech, ...patch } }).then(renderSpeech);
  $("speechEngine").addEventListener("change", () => save({ engine: $("speechEngine").value }));
  $("speechRate").addEventListener("change", () => save({ rate: Number($("speechRate").value) }));
  $("speechModel").addEventListener("change", () => save({ preset: "", model: $("speechModel").value.trim() }));
  $("speechPreset").addEventListener("change", () => { const p = VOICE_PRESETS[$("speechPreset").value]; save(p ? { preset: $("speechPreset").value, base: p.base, model: p.model, voices: p.voices } : { preset: "" }); });
  $("speechBase").addEventListener("change", () => {
    const typed = $("speechBase").value.trim().replace(/\/+$/, "");
    if (typed && !(/^https?:\/\//.test(typed) && URL.canParse(typed))) { $("speechStatus").textContent = "Enter an address that starts with http:// or https://, such as http://localhost:8880/v1"; return; }
    $("speechStatus").textContent = "";
    save({ preset: "", base: typed && (new URL(typed).pathname === "/" ? typed + "/v1" : typed) }); // every OpenAI-style server serves under /v1
  });
  for (const i of [0, 1]) {
    $("speechVoice" + i).addEventListener("change", () => save({ browserVoices: cfg.speech.browserVoices.with(i, $("speechVoice" + i).value) }));
    $("speechName" + i).addEventListener("change", () => save({ preset: "", voices: cfg.speech.voices.with(i, $("speechName" + i).value.trim()) }));
  }
  // a window with no secrets database (Firefox, private) refuses both: the reason is shown, as the panel shows it when it opens
  $("btnSpeechKey").addEventListener("click", () => { if ($("speechKey").value.trim()) saveSecret("speech", $("speechKey").value.trim()).then(renderSpeech, e => showError(e.message)); });
  $("btnSpeechKeyClear").addEventListener("click", () => setSecrets(Object.fromEntries(Object.entries(secrets).filter(([id]) => id !== "speech"))).then(renderSpeech, e => showError(e.message)));
  // both hosts speak one line each, which shows that the engine, the voices and the key work
  $("btnSpeechTest").addEventListener("click", async () => {
    $("speechStatus").textContent = "Speaking…";
    try {
      const session = voicePlay([{ text: "This is the first voice.", voice: 0 }, { text: "And this is the second.", voice: 1 }]);
      await session.done;
      $("speechStatus").textContent = "Spoke with " + voiceLabel(session.target) + ".";
    } catch (e) { $("speechStatus").textContent = e.message; }
  });
  globalThis.speechSynthesis?.addEventListener("voiceschanged", renderSpeech); // a browser lists its voices after the page has loaded
  renderSpeech();
}
