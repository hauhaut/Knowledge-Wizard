"use strict";

// ---------- the video block of a source ----------
// Storyboard sheets are fetched once each (an extension page may read i.ytimg.com) and shown through blob addresses. A sheet is fetched
// when a frame on it first comes into view, since a workspace file can name hundreds; every frame on it is then shown.
const sheets = new Map();
const toolsOf = new WeakMap();
let sheetsInView;

// One frame of the storyboard as an element `width` px wide: the sheet is its background, moved so that the frame shows.
// The level whose frames are nearest 100 px wide is used. Null when the video has no storyboard.
function storyboardThumb(media, at, width = 100) {
  const levels = ytStoryboard(media.storyboard, media.duration);
  if (!levels.length) return null;
  const level = levels.reduce((best, next) => Math.abs(next.width - 100) < Math.abs(best.width - 100) ? next : best);
  const frame = storyboardFrame(level, at), scale = width / level.width;
  const thumb = connEl("span", { className: "thumb" });
  thumb.setAttribute("aria-hidden", "true");
  Object.assign(thumb.style, { width: width + "px", height: level.height * scale + "px", backgroundSize: `${level.cols * level.width * scale}px ${level.rows * level.height * scale}px`, backgroundPosition: `${-frame.x * scale}px ${-frame.y * scale}px` });
  thumb.dataset.sheet = frame.url;
  (sheetsInView ||= new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      sheetsInView.unobserve(target);
      const url = target.dataset.sheet;
      if (!sheets.has(url)) sheets.set(url, fetch(url).then(r => r.blob()).then(blob => URL.createObjectURL(blob)).catch(() => { sheets.delete(url); return ""; }));
      sheets.get(url).then(blob => { if (blob) for (const shown of document.querySelectorAll(`.thumb[data-sheet="${CSS.escape(url)}"]`)) shown.style.backgroundImage = `url("${blob}")`; });
    }
  })).observe(thumb);
  return thumb;
}

// What a video source adds to its card in Sources: its chapters, or twelve evenly spaced moments, as frames to play from,
// and the key frames button
function videoTools(source) {
  if (!toolsOf.has(source)) {
    const { media, chapters = [] } = source;
    const moments = chapters.length > 1 ? chapters : media.storyboard && media.duration ? Array.from({ length: 12 }, (_, i) => ({ start: Math.floor(media.duration * (i + 0.5) / 12) })) : [];
    const box = connEl("div", { className: "video-tools" });
    if (source.transcript) box.append(connEl("p", { className: "hint", textContent: `Transcribed by ${source.transcript.model} at ${source.transcript.engine} · ${source.transcript.local ? "the audio stayed on this network" : "the audio was sent over the internet"}` }));
    if (moments.length) box.append(connEl("ul", { className: "timeline", ariaLabel: "Timeline" }, ...moments.map(moment => {
      const button = connEl("button", { className: "frame", title: `Play from ${stamp(moment.start)}` }, storyboardThumb(media, moment.start) || "", connEl("span", { className: "when", textContent: stamp(moment.start) }), connEl("span", { className: "what", textContent: moment.title || "" }));
      button.addEventListener("click", () => seekSource(source, moment.start));
      return connEl("li", {}, button);
    })));
    if (source.kind === "video" && /^https?:/.test(source.url || "")) {
      const frames = connEl("button", { className: "ghost keyframes", textContent: "Capture key frames", title: "Takes up to 12 frames from the video and attaches them to your next question" });
      frames.addEventListener("click", async () => { // frames taken now join the next question as image attachments
        if (aborter) return;
        const controller = aborter = new AbortController(), owner = workspace;
        setBusy(true); hideError();
        try {
          const tab = await videoTab(source);
          if (!tab) throw new Error("Open the video in a tab, then capture its frames.");
          if (!media.duration) throw new Error("This video has no known length (a live stream?), so there are no moments to choose.");
          const shots = await captureFrames(tab, frameTimes(media.duration, chapters), controller.signal, (i, n) => setPhase(`Capturing frame ${i + 1} of ${n}…`));
          if (workspace !== owner) return;
          attachments.push(...shots.map(f => ({ kind: "image", name: `${source.title} · ${stamp(f.at)}`, text: "", image: f.image })));
          renderAttachments(); selectReader("summary"); $("chatInput").focus();
          await saveConversation();
        } catch (e) { if (e.name !== "AbortError" && workspace === owner) showError(e.message); }
        finally { if (aborter === controller) { aborter = null; setBusy(false); } }
      });
      box.append(connEl("div", { className: "row" }, frames));
    }
    toolsOf.set(source, box);
  }
  return toolsOf.get(source);
}

// ---------- ask about the moment you are watching ----------
// The part of a transcript around a moment: the paragraphs that overlap 90 s before it to 30 s after it, each with the chapter
// heading it opens. A paragraph runs from its start to the next one's, and at most PARAGRAPH_SECONDS. If none overlaps, the nearest.
function transcriptWindow(text, at, before = 90, after = 30) {
  const paragraphs = [];
  let heading = "";
  for (const block of text.split(/\n{2,}/)) {
    const start = /^\[(\d+(?::\d\d){1,2})\]/.exec(block);
    if (/^## \[/.test(block)) heading = block;
    else if (start) { paragraphs.push({ start: stampSeconds(start[1]), text: heading ? heading + "\n\n" + block : block }); heading = ""; }
  }
  paragraphs.forEach((p, i) => { p.end = Math.min(paragraphs[i + 1]?.start ?? Infinity, p.start + PARAGRAPH_SECONDS); });
  const inside = paragraphs.filter(p => p.start < at + after && p.end > at - before), away = p => Math.max(p.start - at, at - p.end, 0);
  return (inside.length ? inside : paragraphs.length ? [paragraphs.reduce((best, p) => away(p) < away(best) ? p : best)] : []).map(p => p.text).join("\n\n");
}

// What a source's transcript says from `from` to `to` seconds, as a citation of those times names it (player.js renderStamps): [start,
// end) of its text, from the paragraph `from` falls in to the end of the one `to` falls in. A paragraph opens with its time and runs to
// where the next one starts; a chapter's heading stands before the chapter's first paragraph and is part of it, so the chapter's own
// time falls in that paragraph, as a time before the first paragraph falls in the first. null for a text without times. The
// paragraphs are read once per text of a source.
const transcriptMarks = new WeakMap();
function transcriptSpan(source, from, to) {
  if (transcriptMarks.get(source)?.text !== source.text) {
    const units = [];
    for (const m of source.text.matchAll(new RegExp(String.raw`^(## )?\[(${CLOCK})\]`, "gm")))
      if (!m[1] && units.at(-1)?.heading) units.at(-1).heading = false; // the first paragraph of the chapter whose heading is before it
      else units.push({ at: stampSeconds(m[2]), start: m.index, heading: !!m[1] });
    transcriptMarks.set(source, { text: source.text, units });
  }
  const { units } = transcriptMarks.get(source);
  if (!units.length) return null;
  const first = Math.max(0, units.findLastIndex(u => u.at <= from)), last = Math.max(first, units.findLastIndex(u => u.at <= to));
  return [units[first].start, units[last + 1]?.start ?? source.text.length];
}

// The moment the user pointed at: { tabId, url, title, at, frame? }. It goes with the next question and is then cleared.
let atMoment = null;

function renderMoment() {
  $("btnMoment").setAttribute("aria-pressed", String(!!atMoment));
  $("momentLabel").textContent = atMoment ? "At " + stamp(atMoment.at) : "At this moment";
  $("momentFrameLabel").hidden = $("btnMomentClear").hidden = !atMoment;
  $("momentFrame").checked = !!atMoment?.frame;
  const known = atMoment && workspace.sources.find(s => s.media?.storyboard && showsVideo(s, atMoment.url)), thumb = known && storyboardThumb(known.media, atMoment.at, 64);
  $("momentThumb").textContent = "";
  if (thumb) $("momentThumb").append(thumb);
  $("momentThumb").hidden = !thumb;
}

// The row shows on a tab with a video the panel can read: a YouTube or Vimeo page, or the page of a video in the workspace
async function refreshMoment() {
  const tab = await currentTab().catch(() => null);
  const shows = !!tab && (isYT(tab.url) || !!vimeoId(tab.url) || workspace.sources.some(s => s.media && showsVideo(s, tab.url)));
  if (!shows) atMoment = null;
  $("momentRow").hidden = !shows;
  renderMoment();
}

// Reads where the video is now, with its frame when asked; the time and the frame are of the same instant
async function grabMoment(withFrame) {
  if (aborter) return;
  try {
    const tab = await currentTab(), state = await run(tab.id, injVideo, ["state", {}]);
    if (state.error) throw new Error(state.error);
    const [shot] = withFrame ? await captureFrames(tab, [null], new AbortController().signal) : [];
    atMoment = { tabId: tab.id, url: tab.url, title: tab.title, at: shot?.at ?? state.at, frame: shot?.image };
  } catch (e) { showError("Could not read the video: " + e.message); }
  renderMoment();
}

function bindVideo() {
  // The transcript around the moment (and its frame) joins this question as a source. The video's own source supplies the
  // transcript, or the page is read now: the user asked for this moment.
  questionSources.push(async (question, signal) => {
    if (!atMoment) return [];
    const moment = atMoment, { tabId, url, title, at, frame } = moment;
    atMoment = null; renderMoment();
    let source = workspace.sources.find(s => s.media && showsVideo(s, url));
    try { source ||= await extract("auto", tabId, signal); }
    catch (e) { atMoment = moment; renderMoment(); throw e; } // the question does not go out, so the moment stays for the next try
    const chapter = (source.chapters || []).findLast(c => c.start <= at);
    return [{ name: `${source.title || title} · at ${stamp(at)}`, kind: "video", url, tabId, media: source.media, lang: source.lang, langName: source.langName, asr: source.asr, chapters: source.chapters,
      text: `Playing at ${stamp(at)}${chapter ? ` (chapter “${chapter.title}”)` : ""}.\n\n${transcriptWindow(source.text, at)}`, ...(frame && { image: frame }) }];
  });
  $("btnMoment").addEventListener("click", () => grabMoment($("momentFrame").checked));
  $("momentFrame").addEventListener("change", () => grabMoment($("momentFrame").checked));
  $("btnMomentClear").addEventListener("click", () => { atMoment = null; renderMoment(); $("chatInput").focus(); });
  chrome.tabs.onActivated.addListener(refreshMoment);
  chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === "complete") refreshMoment(); });
  refreshMoment();
}
