"use strict";

// ---------- audio settings ----------
// Transcription goes to any server with an OpenAI-style /audio/transcriptions route: vLLM and speaches serve it, Groq and OpenAI host
// it. cfg.audio = { preset, base, model, language }; the key is secrets.audio.apiKey. Model names are the ones each project's docs use.
const AUDIO_PRESETS = {
  vllm: { name: "vLLM Whisper (local)", base: "http://localhost:8000/v1", model: "openai/whisper-large-v3-turbo" },
  speaches: { name: "speaches (local)", base: "http://localhost:8000/v1", model: "Systran/faster-whisper-small" },
  groq: { name: "Groq", base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" },
  openai: { name: "OpenAI", base: "https://api.openai.com/v1", model: "whisper-1" },
};

// Where audio goes: { url, model, language, key, local, host }. Throws when nothing is set up, or when a local-only workspace
// would send audio to a hosted endpoint.
function audioTarget() {
  const { base, model, language } = cfg.audio;
  if (!base || !model) throw new Error("Transcription is not set up. Choose an endpoint and model in Settings → Audio.");
  const local = isLocalBase(base), host = new URL(base).host;
  if (workspace.localOnly && !local) throw new Error(`This workspace is local only, and the transcription endpoint ${host} is not on this machine or network.`);
  return { url: base.replace(/\/+$/, "") + "/audio/transcriptions", model, language, key: secretOf("audio", local), local, host };
}

// ---------- audio to chunks ----------
// Servers take one file per request (OpenAI and Groq refuse over 25 MB), so the audio goes as 16 kHz mono 16-bit WAV, the
// smallest format every server reads, in chunks of whole seconds that stay under 24 MB: 749 s.
const WAV_RATE = 16000, CHUNK_BYTES = 24e6, SNAP_SECONDS = 20, CHUNK_TIMEOUT_MS = 30 * 60 * 1000;

// Audio and video by their names too, for servers that call a file octet-stream or text
const AUDIO_EXT = "mp3|m4a|aac|wav|ogg|oga|opus|flac|mpga", MEDIA_EXT = AUDIO_EXT + "|mp4|m4v|mov|webm|mkv";
const AUDIO_NAME = new RegExp(`\\.(${AUDIO_EXT})(?:$|[?#])`, "i"), MEDIA_NAME = new RegExp(`\\.(${MEDIA_EXT})(?:$|[?#])`, "i");
const isMedia = (type, name) => /^(audio|video)\//.test(type) || MEDIA_NAME.test(name);

// Mono samples at 16 kHz. The browser decodes any audio or video file it can play and resamples to the context's rate.
async function decodeSamples(blob) {
  let audio;
  try { audio = await new OfflineAudioContext(1, 1, WAV_RATE).decodeAudioData(await blob.arrayBuffer()); }
  catch (e) { throw new Error(`The browser could not decode the audio of this file${e.message ? " (" + e.message + ")" : ""}. A recording of several hours may not fit in memory: split it first.`); }
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] += data[i] / audio.numberOfChannels;
  }
  return mono;
}

// Samples in -1..1 -> a WAV file: 44-byte RIFF header, then 16-bit little-endian samples, held at +-32767
function wavFile(samples) {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, string) => { for (let i = 0; i < string.length; i++) out.setUint8(at + i, string.charCodeAt(i)); };
  text(0, "RIFF"); out.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVEfmt ");
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, WAV_RATE, true); out.setUint32(28, WAV_RATE * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  text(36, "data"); out.setUint32(40, samples.length * 2, true);
  const pcm = new Int16Array(out.buffer, 44, samples.length); // little-endian on every platform a browser runs on
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  return new Blob([out], { type: "audio/wav" });
}

// [{ start (s), samples }]: chunks of whole seconds that are at most maxBytes as a WAV file. A chunk that is not the last one ends where the
// sound is quietest in the last half of its final SNAP_SECONDS (candidates are the multiples of 0.1 s, each scored by the energy of the 0.5 s
// around it, the latest of equals wins), so a word is not cut in two.
function splitSamples(samples, maxBytes = CHUNK_BYTES) {
  const whole = Math.floor((maxBytes - 44) / 2 / WAV_RATE) * WAV_RATE, step = WAV_RATE / 10, half = WAV_RATE / 4, chunks = [];
  const energy = at => { let sum = 0; for (let i = Math.max(0, at - half); i < Math.min(samples.length, at + half); i++) sum += samples[i] * samples[i]; return sum; };
  for (let from = 0; from < samples.length;) {
    const end = from + whole, floor = end - Math.min(SNAP_SECONDS * WAV_RATE, whole / 2);
    let to = Math.min(end, samples.length), best = Infinity;
    if (end < samples.length) for (let at = end; at >= floor; at -= step) { const sum = energy(at); if (sum < best) { best = sum; to = at; } }
    chunks.push({ start: from / WAV_RATE, samples: samples.subarray(from, to) });
    from = to;
  }
  return chunks;
}

// ---------- the endpoint ----------
// whisper.cpp answers a stretch of silence (a muted tab, a quiet chunk) with a segment of this text: it is not speech
const BLANK_AUDIO = /^\[\s*BLANK[_ ]AUDIO\s*\]$/i;

// One chunk: POST /audio/transcriptions, multipart, answered as verbose_json { language, segments: [{ start, end, text }], text }
async function transcribeChunk(wav, target, signal) {
  const form = new FormData();
  form.append("file", wav, "audio.wav"); form.append("model", target.model); form.append("response_format", "verbose_json");
  if (target.language) form.append("language", target.language);
  let res;
  try { res = await fetch(target.url, { method: "POST", body: form, headers: bearer(target.key), signal: AbortSignal.any([AbortSignal.timeout(CHUNK_TIMEOUT_MS), ...(signal ? [signal] : [])]) }); }
  catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(e.name === "TimeoutError" ? `${target.host} did not answer within 30 minutes.` : `Cannot reach the transcription endpoint ${target.host} (${e.message})`);
  }
  if (!res.ok) { const detail = redactSecrets(await res.text().catch(() => ""), "audio").trim().slice(0, 300); throw Object.assign(new Error(`${target.host} answered ${res.status}${detail ? ": " + detail : ""}`), { status: res.status }); }
  return res.json();
}

// The words of an audio or video file with their times: { segs: [{ start, dur, text }], duration, language, target }. The file is decoded
// before anything is sent, so one the browser cannot read fails first. onProgress(seconds done, seconds in all, target).
async function transcribeBlob(blob, signal, onProgress, maxBytes = CHUNK_BYTES) {
  const target = audioTarget(), samples = await decodeSamples(blob), chunks = splitSamples(samples, maxBytes), segs = [], round = x => Math.round(x * 1000) / 1000;
  let language = "";
  for (const chunk of chunks) {
    signal?.throwIfAborted();
    onProgress?.(chunk.start, samples.length / WAV_RATE, target);
    const reply = await transcribeChunk(wavFile(chunk.samples), target, signal);
    language ||= reply.language || "";
    // a server that sends no segments gives its words as one that spans the chunk
    const parts = reply.segments?.length ? reply.segments : String(reply.text || "").trim() ? [{ start: 0, end: chunk.samples.length / WAV_RATE, text: reply.text }] : [];
    for (const part of parts) {
      const text = String(part.text || "").replace(/\s+/g, " ").trim();
      if (text && !BLANK_AUDIO.test(text)) segs.push({ start: round(chunk.start + part.start), dur: round(part.end - part.start), text });
    }
  }
  return { segs, duration: samples.length / WAV_RATE, language, target };
}

// What the phase line says while chunks are sent: how far along, and where the audio goes
const transcribing = (at, total, target) => setPhase(`Transcribing ${stamp(at)} of ${stamp(total)} · ${target.local ? "audio stays on this network" : "audio sent to " + target.host}…`);

// An audio or video file (or its download) as a source: captions-like text, media { site, duration } and who transcribed it
async function transcribeMedia(blob, { title, url = "" }, signal) {
  const done = await transcribeBlob(blob, signal, transcribing);
  if (!done.segs.length) throw new Error("No speech was found in this audio.");
  const text = groupSegs(done.segs), audioOnly = /^audio\//.test(blob.type) || AUDIO_NAME.test(title + url);
  return { kind: audioOnly ? "audio" : "video", title, ...(url && { url }), text, totalChars: text.length, media: { site: url ? "url" : "file", duration: Math.round(done.duration * 10) / 10 },
    transcript: { engine: done.target.host, model: done.target.model, local: done.target.local } };
}

// A response that carries an audio or video file, downloaded here and transcribed
async function transcribeResponse(res, signal) {
  if (!res.ok) throw new Error(`${new URL(res.url).host} answered ${res.status} ${res.statusText}`.trim());
  setPhase("Downloading the recording…");
  const blob = new Blob([await readBody(res, MEDIA_BYTES, "recording")], { type: res.headers.get("content-type") || "" }); // bounded, as every download is (extract.js)
  return transcribeMedia(blob, { title: decodeURIComponent(new URL(res.url).pathname.split("/").pop() || new URL(res.url).host), url: res.url }, signal);
}

// Audio and video attached to a question become sources that are transcribed when the question is asked, where Stop works
function addMediaFiles(files) {
  workspace.id ||= crypto.randomUUID(); workspace.multi = true; workspace.nextRef ||= workspace.sources.length;
  for (const file of files) workspace.sources.push({ id: crypto.randomUUID(), ref: "S" + ++workspace.nextRef, title: file.name, kind: "file", file, text: "", status: "queued" });
  renderWorkspace(); saveConversation();
  $("stats").textContent = `${files.length === 1 ? files[0].name : files.length + " recordings"} added as a source. It is transcribed when you ask a question or summarize.`;
}

// ---------- tab audio ----------
// Tab audio needs the offscreen and tabCapture APIs, which only Chrome has
const recordsTabs = () => !!(chrome.offscreen && chrome.tabCapture);

// The audio of the video in a tab, recorded while the video plays once from the start, `rate` times as fast, then transcribed: { text,
// totalChars, transcript, duration }. The service worker (background.js) gets the stream from tabCapture and keeps the offscreen document
// that records it. The recording is shorter than the video at 2x, so its times are scaled by what was measured: the video's span over the
// recording's length. pollMs is how often the player is looked at; a video that stays paused where it was for STALLED_LOOKS looks in a row
// ends the recording with a message, since the tab would only be recorded in silence.
const STALLED_LOOKS = 5;
async function transcribeTab(tab, rate, signal, chapters = [], pollMs = 1000) {
  if (!recordsTabs()) throw new Error("Recording a tab's audio needs Chrome. Attach the file or add its direct address instead.");
  audioTarget(); // before an hour of recording: nothing is set up, or a local-only workspace would send the audio away
  const saved = await run(tab.id, injVideo, ["state", {}]);
  if (saved.error) throw new Error(saved.error);
  if (!Number.isFinite(saved.duration)) throw new Error("This video has no known length (a live stream?), so it cannot be recorded to the end.");
  const started = await chrome.runtime.sendMessage({ cmd: "recorder", op: "start", tabId: tab.id });
  if (started?.error) {
    await chrome.runtime.sendMessage({ cmd: "recorder", op: "close" }).catch(() => {}); // a start that was refused holds nothing: the document goes unless a digest runs in it
    throw new Error(/invoked|activeTab/i.test(started.error) ? "Chrome records a tab only after you start the extension from it: right-click the page and choose “Transcribe this tab's audio”, or press the toolbar button on it, then try again." : started.error);
  }
  // held while this panel records: if the panel is closed or its page goes away, the recorder ends the recording and the video is put
  // back (offscreen.js)
  const holder = chrome.runtime.connect({ name: "recorder" });
  holder.postMessage({ tabId: tab.id, state: saved });
  let reached = saved, recording, still = 0;
  try {
    await run(tab.id, injVideo, ["seek", { at: 0, rate }]);
    do {
      await new Promise(resolve => setTimeout(resolve, pollMs)); signal?.throwIfAborted();
      const before = reached.at;
      reached = await run(tab.id, injVideo, ["state", {}]);
      still = reached.paused && reached.at === before ? still + 1 : 0; // a video that waits for data is playing, not paused
      if (still >= STALLED_LOOKS) throw new Error("The video is paused and does not move, so there is nothing to record. Play it in its tab, then try again.");
      setPhase(`Recording ${stamp(reached.at)} of ${stamp(saved.duration)}${rate > 1 ? " at " + rate + "×" : ""} · the tab is silent while it records…`);
    } while (!reached.ended && reached.at < saved.duration - 0.3);
    const stopped = await chrome.runtime.sendMessage({ cmd: "recorder", op: "stop" });
    if (stopped?.error) throw new Error(stopped.error);
    recording = new Blob([await (await fetch(stopped.url)).arrayBuffer()], { type: "audio/webm" });
  } finally {
    if (!recording) await chrome.runtime.sendMessage({ cmd: "recorder", op: "stop" }).catch(() => {}); // Stop or a failure while it records: it ends here, because the document stays open for a digest that runs in it
    await chrome.runtime.sendMessage({ cmd: "recorder", op: "close" }).catch(() => {}); // the worker may be gone
    await run(tab.id, injVideo, ["restore", saved]).catch(() => {}); // the page may be gone
    holder.disconnect();
  }
  const done = await transcribeBlob(recording, signal, transcribing), scale = reached.at / done.duration, round = x => Math.round(x * 1000) / 1000;
  if (!done.segs.length) throw new Error("No speech was found in the recording.");
  const text = groupSegs(done.segs.map(s => ({ ...s, start: round(s.start * scale), dur: round(s.dur * scale) })), chapters);
  return { text, totalChars: text.length, transcript: { engine: done.target.host, model: done.target.model, local: done.target.local }, duration: saved.duration };
}

// A video without captions: asks whether to record its audio and transcribe that. Resolves with the speed to play it at (1 or 2) and
// rejects with `reason` when the user says no, when the settings cannot do it (the offer says why), or when the browser cannot.
function offerTranscription(tab, reason, signal) {
  if (!recordsTabs()) return Promise.reject(new Error(`${reason}. This browser cannot record a tab's audio: attach the audio as a file or add its direct address instead.`));
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let target = null, problem = "";
    try { target = audioTarget(); } catch (e) { problem = e.message; } // not set up, or hosted for a local-only workspace: the offer says so
    const box = connEl("div", { className: "notice offer" });
    const leave = () => { box.remove(); signal?.removeEventListener("abort", withdraw); };
    const answer = rate => { leave(); resolve(rate); };
    const decline = () => { leave(); reject(new Error(reason)); };
    const withdraw = () => { leave(); reject(signal.reason); };
    signal?.addEventListener("abort", withdraw, { once: true });
    const question = target
      ? `Transcribe its audio instead? The video plays once, silently, while it is recorded. ${target.local ? `The audio stays on this network (${target.host}).` : `The audio goes over the internet to ${target.host}.`}`
      : problem;
    const go = target ? [actionButton("Transcribe", () => answer(1), "primary"), Object.assign(actionButton("At 2× speed", () => answer(2)), { title: "Plays twice as fast: done in half the time, a little less accurate" })]
      : [actionButton("Open Audio settings", () => { showView("settings"); decline(); })];
    box.append(connEl("p", { textContent: `No captions for “${tab.title}”. ${question}` }), connEl("div", { className: "row" }, ...go, actionButton("Not now", decline)));
    $("mediaOffers").append(box);
  });
}

// ---------- Settings: Audio ----------

function renderAudio() {
  const { preset, base, model, language } = cfg.audio, saved = !!secrets.audio?.apiKey;
  $("audioPreset").value = preset; $("audioBase").value = base; $("audioModel").value = model; $("audioLang").value = language;
  $("audioKey").value = ""; $("audioKey").placeholder = saved ? "Saved. Type to replace." : "API key";
  $("btnAudioKeyClear").hidden = !saved;
  const ready = base && URL.canParse(base);
  $("audioPrivacy").textContent = !ready ? "" : isLocalBase(base) ? `Audio goes to ${new URL(base).host}, on this machine or network.` : `Audio goes over the internet to ${new URL(base).host}. A local-only workspace refuses to send it.`;
  $("audioTabNote").hidden = recordsTabs();
}

function bindAudio() {
  $("audioPreset").append(...[["", "Custom"], ...Object.entries(AUDIO_PRESETS).map(([id, p]) => [id, p.name])].map(([value, textContent]) => connEl("option", { value, textContent })));
  $("audioTabNote").textContent = "Recording a tab's audio needs Chrome, which Firefox does not offer. Attach the file or add its direct address instead.";
  const save = patch => saveCfg({ audio: { ...cfg.audio, ...patch } }).then(renderAudio);
  $("audioPreset").addEventListener("change", () => { const preset = AUDIO_PRESETS[$("audioPreset").value]; save(preset ? { preset: $("audioPreset").value, base: preset.base, model: preset.model } : { preset: "" }); });
  $("audioBase").addEventListener("change", () => {
    const typed = $("audioBase").value.trim().replace(/\/+$/, "");
    if (typed && !(/^https?:\/\//.test(typed) && URL.canParse(typed))) { $("audioStatus").textContent = "Enter an address that starts with http:// or https://, such as http://localhost:8000/v1"; return; }
    $("audioStatus").textContent = "";
    save({ preset: "", base: typed && (new URL(typed).pathname === "/" ? typed + "/v1" : typed) }); // every OpenAI-style server serves under /v1
  });
  $("audioModel").addEventListener("change", () => save({ preset: "", model: $("audioModel").value.trim() }));
  $("audioLang").addEventListener("change", () => save({ language: $("audioLang").value.trim().toLowerCase() }));
  // a window with no secrets database (Firefox, private) refuses both: the reason is shown, as the panel shows it when it opens
  $("btnAudioKey").addEventListener("click", () => { if ($("audioKey").value.trim()) saveSecret("audio", $("audioKey").value.trim()).then(renderAudio, e => showError(e.message)); });
  $("btnAudioKeyClear").addEventListener("click", () => setSecrets(Object.fromEntries(Object.entries(secrets).filter(([id]) => id !== "audio"))).then(renderAudio, e => showError(e.message)));
  // one second of silence shows that the endpoint, model and key work, and sends nothing of the user's
  $("btnAudioCheck").addEventListener("click", async () => {
    $("audioStatus").textContent = "Testing…";
    const started = Date.now();
    try {
      const target = audioTarget();
      await transcribeChunk(wavFile(new Float32Array(WAV_RATE)), target, new AbortController().signal);
      $("audioStatus").textContent = `${target.host} answered in ${((Date.now() - started) / 1000).toFixed(1)} s.`;
    } catch (e) { $("audioStatus").textContent = e.message; }
  });
  renderAudio();
}
