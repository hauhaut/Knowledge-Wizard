"use strict";

// ---------- the video on a page ----------
// Injected into a tab. The page's main video is the one that plays, else the largest; op says what to do with it:
//   seek { at, rate? } move to a time (and a speed) and play
//   state             where it is: { at, duration, paused, ended, rate, scroll }
//   restore state     put it back as `state` found it
//   frame { at?, width }  the picture now, or at a time (paused there), as a JPEG at most `width` wide; for a video that
//                     another origin serves, the canvas is tainted and the frame's place on screen comes back instead
async function injVideo(op, args) {
  const video = [...document.querySelectorAll("video, audio")].sort((a, b) => !b.paused - !a.paused || b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!video) return { error: "there is no video on this page" };
  const play = () => video.play()?.catch(() => {}); // a page that has never had a click may refuse to autoplay; the video has moved all the same
  if (op === "seek") { if (args.rate) video.playbackRate = args.rate; video.currentTime = args.at; play(); }
  if (op === "state") return { ok: true, at: video.currentTime, duration: video.duration, paused: video.paused, ended: video.ended, rate: video.playbackRate, scroll: [scrollX, scrollY] };
  if (op === "restore") {
    video.playbackRate = args.rate; video.currentTime = args.at; scrollTo(args.scroll[0], args.scroll[1]);
    if (!args.paused) play();
  }
  if (op === "frame") {
    // a hidden tab paints no animation frames, so every wait has a limit
    const until = (target, event, ms) => new Promise((resolve) => { target.addEventListener(event, resolve, { once: true }); setTimeout(resolve, ms); });
    if (args.at != null && Math.abs(video.currentTime - args.at) > 0.01) { video.pause(); const seeked = until(video, "seeked", 15000); video.currentTime = args.at; await seeked; }
    // a streamed video fetches the part it is moved to: its picture is there once it has the current frame (HAVE_CURRENT_DATA, 2)
    for (let waited = 0; (video.readyState < 2 || !video.videoWidth) && waited < 20000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); setTimeout(resolve, 400); });
    if (!video.videoWidth) return { error: "the video has no picture to capture yet" };
    const width = Math.min(video.videoWidth, args.width), height = Math.round(video.videoHeight * width / video.videoWidth), canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    canvas.getContext("2d").drawImage(video, 0, 0, width, height);
    let url = "";
    try { url = canvas.toDataURL("image/jpeg", 0.85); } catch (e) { if (e.name !== "SecurityError") throw e; } // tainted: a screenshot is cropped instead
    if (url) return { ok: true, at: video.currentTime, image: { url, width, height } };
    let box = video.getBoundingClientRect();
    if (box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth) { video.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); box = video.getBoundingClientRect(); }
    // the picture is letterboxed inside the element when it is not shaped like it
    const fit = getComputedStyle(video).objectFit === "contain" ? Math.min(box.width / video.videoWidth, box.height / video.videoHeight) : 0;
    const w = fit ? video.videoWidth * fit : box.width, h = fit ? video.videoHeight * fit : box.height;
    return { ok: true, at: video.currentTime, tainted: true, viewport: innerWidth, rect: { x: box.x + (box.width - w) / 2, y: box.y + (box.height - h) / 2, width: w, height: h } };
  }
  if (op === "tracks") {
    const tracks = [];
    for (const track of [...video.textTracks].filter((t) => /^(subtitles|captions)$/.test(t.kind))) {
      const element = [...video.querySelectorAll("track")].find((el) => el.track === track), mode = track.mode;
      if (mode === "disabled") track.mode = "hidden"; // a disabled track loads no cues
      for (let waited = 0; track.readyState < 2 && waited < 3000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50)); // 0 none, 1 loading, 2 loaded, 3 failed
      const cues = track.readyState === 2 && track.cues ? [...track.cues].map((c) => [c.startTime, c.endTime, c.getCueAsHTML?.().textContent ?? c.text ?? ""]) : null;
      track.mode = mode;
      tracks.push({ label: track.label, lang: track.language, kind: track.kind, src: element?.src || "", cues: cues?.length ? cues : null });
    }
    return { ok: true, duration: video.duration, tracks };
  }
  return { ok: true };
}

// ---------- timestamp chips ----------
// [m:ss] and [h:mm:ss] (seconds 00-59, and minutes 00-59 once there are hours), as a range of two, several in one bracket, and with the
// reference of the source they belong to: [12:34], [1:02:03-1:03:10], [7:20, 5:18], [S2 3:05]. Everything else in brackets, such as
// [S1 p2] or [16:9], stays text.
const CLOCK = String.raw`\d{1,2}:[0-5]\d:[0-5]\d|\d{1,3}:[0-5]\d`;
const SPAN = String.raw`(?:${CLOCK})(?:\s*[-–—]\s*(?:${CLOCK}))?`; // one time, or a range
const STAMPS = new RegExp(String.raw`\[(?:(S[1-9]\d*)[\s,:]+)?(${SPAN}(?:\s*[,;]\s*${SPAN})*)\]`, "g");
const PART = new RegExp(String.raw`(${CLOCK})(?:\s*[-–—]\s*(${CLOCK}))?`, "g");
const stampSeconds = clock => clock.split(":").reduce((total, part) => total * 60 + Number(part), 0);

// A time in an answer plays the video it came from. Sources that are videos and can be opened again: those with a page address. A time
// of a source with a transcript (a video or a recording) is also a citation of what the transcript says then (transcriptSpan), which
// checks.js checks as any other: a time with the source's reference, or a bare one where the workspace has one such source. A time of
// one that cannot play (a file, a recording without an address) is that citation alone, the bracket as written, and opens that part of
// the transcript in Sources.
function renderStamps(element) {
  const media = workspace.sources.filter(s => s.media), videos = media.filter(s => /^https?:/.test(s.url || ""));
  if (!media.length) return;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes = [];
  for (let node; (node = walker.nextNode());) if (!node.parentElement.closest("a,button,code,pre,svg,.vis-partial")) nodes.push(node);
  const fits = (s, at) => !s.media.duration || at <= s.media.duration; // a time past the end of a recording is not one of its
  for (const node of nodes) {
    const found = [...node.textContent.matchAll(STAMPS)];
    if (!found.length) continue;
    const fragment = document.createDocumentFragment(), answer = !node.parentElement.closest(".thinking,.answer-info"); let offset = 0; // the model's reasoning cites nothing
    for (const match of found) {
      const [text, ref, list] = match, parts = document.createDocumentFragment(), cited = answer && (ref ? media.find(s => s.ref === ref) : media.length === 1 && media[0]);
      fragment.append(node.textContent.slice(offset, match.index)); offset = match.index + text.length;
      // the part of the cited source's transcript a time names, null where it has no times
      const moment = (from, to) => { const span = transcriptSpan(cited, stampSeconds(from), stampSeconds(to || from)); return span && { time: from + (to ? "–" + to : ""), start: span[0], end: span[1] }; };
      if (cited && !videos.includes(cited)) {
        const moments = Array.from(list.matchAll(PART), ([, from, to]) => fits(cited, stampSeconds(from)) && moment(from, to));
        if (!moments.every(Boolean)) { fragment.append(text); continue; }
        const button = Object.assign(document.createElement("button"), { className: "citation", textContent: text });
        button.kwPart = { source: cited, page: moments.length > 1 ? moments : moments[0] };
        fragment.append(button);
        continue;
      }
      let cut = 0, chips = 0;
      for (const item of list.matchAll(PART)) {
        const [label, from, to] = item, at = stampSeconds(from);
        parts.append(list.slice(cut, item.index)); cut = item.index + label.length;
        // a bare time belongs to the first video it fits in
        const source = ref ? videos.find(s => s.ref === ref && fits(s, at)) : videos.find(s => fits(s, at));
        if (!source) { parts.append(label); continue; }
        const chip = document.createElement("button");
        chip.className = "timestamp"; chip.dataset.at = at;
        chip.textContent = (ref && !chips ? ref + " " : "") + from + (to ? "–" + to : ""); // the reference is shown on the first of a list
        chips++;
        chip.title = `Play “${source.title}” from ${from}`;
        chip.setAttribute("aria-label", chip.title);
        chip.addEventListener("click", () => seekSource(source, at));
        const part = source === cited && moment(from, to);
        if (part) { chip.classList.add("citation"); chip.kwPart = { source, page: part }; }
        parts.append(chip);
      }
      fragment.append(chips ? parts : text); // with no chip the bracket stays as written
    }
    fragment.append(node.textContent.slice(offset)); node.replaceWith(fragment);
  }
}
// streamed frames only add blocks; a final render revisits everything because sources gain their [S#] after streaming
onRendered((el, { final, fresh }) => (final ? [el] : fresh).forEach(renderStamps));

// Whether a page address shows the video of a source
function showsVideo(source, url) {
  if (!URL.canParse(url || "") || !source.url) return false;
  const { site, videoId } = source.media, here = new URL(url);
  if (site === "youtube") return ytId(url) === videoId;
  if (site === "vimeo") return /(^|\.)vimeo\.com$/.test(here.hostname) && here.pathname.split("/").includes(videoId);
  return here.href.split("#")[0] === source.url.split("#")[0];
}

// The open tab that shows a source's video, its own tab first
async function videoTab(source) {
  return (await chrome.tabs.query({})).sort((a, b) => (b.id === source.tabId) - (a.id === source.tabId)).find(tab => showsVideo(source, tab.url));
}

// Plays the video from `at` seconds: in the tab that shows it, which comes forward, else in a new tab at that time
async function seekSource(source, at) {
  try {
    const tab = await videoTab(source), moved = tab && await run(tab.id, injVideo, ["seek", { at }]).catch(() => ({ error: true }));
    if (moved && !moved.error) {
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return;
    }
    const { site, videoId } = source.media, t = Math.floor(at);
    if (site !== "html5") {
      await chrome.tabs.create({ url: site === "youtube" ? `https://www.youtube.com/watch?v=${videoId}&t=${t}s` : site === "vimeo" ? `https://vimeo.com/${videoId}#t=${t}s` : source.url.split("#")[0] + "#t=" + t });
      return;
    }
    // a video in a page takes no time from the page's address: it is moved there once the new tab has loaded the page
    const opened = await chrome.tabs.create({ url: source.url.split("#")[0] });
    for (let tries = 0; tries < 40; tries++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      const shown = await chrome.tabs.get(opened.id).catch(() => null);
      if (!shown) return; // closed meanwhile
      if (shown.status === "complete" && !(await run(opened.id, injVideo, ["seek", { at }]).catch(() => ({ error: true }))).error) return;
    }
    throw new Error("the page did not show its video");
  } catch (e) { showError(`Could not play from ${stamp(at)}: ${e.message}`); }
}

// ---------- key frames ----------
const KEY_FRAMES = 12;

// The middle of each chapter, or of twelve equal parts of the video; with more than twelve chapters, twelve spread over them
function frameTimes(duration, chapters) {
  const parts = chapters.length > 1 ? chapters.map((c, i) => [c.start, chapters[i + 1]?.start ?? duration]) : Array.from({ length: KEY_FRAMES }, (_, i) => [duration * i / KEY_FRAMES, duration * (i + 1) / KEY_FRAMES]);
  const picked = parts.length > KEY_FRAMES ? Array.from({ length: KEY_FRAMES }, (_, i) => parts[Math.floor((i + 0.5) * parts.length / KEY_FRAMES)]) : parts;
  return picked.map(([from, to]) => Math.round((from + to) * 5) / 10);
}

// Frames of the video in a tab at the given times, as [{ at, image }]: pause, seek, capture each, then put the video back as it was.
// A time of null is the frame that shows now, which leaves the video alone.
async function captureFrames(tab, times, signal, onProgress) {
  const saved = await run(tab.id, injVideo, ["state", {}]);
  if (saved.error) throw new Error(saved.error);
  const [shown] = await chrome.tabs.query({ active: true, windowId: tab.windowId }), frames = [];
  try {
    for (const [i, at] of times.entries()) {
      signal?.throwIfAborted(); onProgress?.(i, times.length);
      const shot = await run(tab.id, injVideo, ["frame", { at, width: 1280 }]);
      if (shot.error) throw new Error(shot.error);
      let image = shot.image && { ...shot.image, capturedAt: new Date().toISOString() };
      if (!image) {
        // the page could not draw it (the video comes from another origin): the tab is brought forward, screenshot and cropped to where
        // the picture is. The browser allows two captures a second (CAPTURE_GAP_MS in vision.js).
        await chrome.tabs.update(tab.id, { active: true });
        await new Promise(resolve => setTimeout(resolve, Math.max(0, lastCaptureAt + CAPTURE_GAP_MS - Date.now())));
        await checkShown(tab, signal); // another tab in front would be what the screenshot shows
        const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        lastCaptureAt = Date.now();
        await checkShown(tab, signal);
        const bitmap = await createImageBitmap(await (await fetch(url, { signal })).blob()), scale = bitmap.width / shot.viewport;
        try {
          const x = Math.max(0, Math.round(shot.rect.x * scale)), y = Math.max(0, Math.round(shot.rect.y * scale));
          image = await cropPixels(bitmap, { x, y, width: Math.min(bitmap.width - x, Math.round(shot.rect.width * scale)), height: Math.min(bitmap.height - y, Math.round(shot.rect.height * scale)) }, new Date().toISOString());
        } finally { bitmap.close(); }
      }
      frames.push({ at: shot.at, image });
    }
  } finally {
    if (times.some(at => at != null)) await run(tab.id, injVideo, ["restore", saved]).catch(() => {}); // the page may be gone
    if (shown && shown.id !== tab.id && (await chrome.tabs.get(tab.id).catch(() => null))?.active) await chrome.tabs.update(shown.id, { active: true });
  }
  return frames;
}

// ---------- captions of a page's video ----------
// WebVTT: blocks separated by blank lines, each an optional identifier, "start --> end settings" and the text lines. The header and
// the NOTE, STYLE and REGION blocks have no times. Cue text keeps no tags, and the entities WebVTT allows are decoded.
const VTT_TIMING = /((?:\d+:)?\d+:\d+[.,]\d+)\s+-->\s+((?:\d+:)?\d+:\d+[.,]\d+)/;
function parseVtt(text) {
  const seconds = clock => { const [, h = 0, m, s, fraction] = /(?:(\d+):)?(\d+):(\d+)[.,](\d+)/.exec(clock); return Math.round((h * 3600 + m * 60 + Number(s) + Number("0." + fraction)) * 1000) / 1000; };
  return text.replace(/\r\n?/g, "\n").split(/\n\s*\n/).flatMap(block => {
    const lines = block.split("\n"), at = lines.findIndex(line => VTT_TIMING.test(line));
    if (at < 0) return [];
    const [, from, to] = VTT_TIMING.exec(lines[at]);
    const words = lines.slice(at + 1).join(" ").replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name) => ({ amp: "&", lt: "<", gt: ">", nbsp: " " })[name] ?? "").replace(/\s+/g, " ").trim();
    return words ? [{ start: seconds(from), dur: Math.round((seconds(to) - seconds(from)) * 1000) / 1000, text: words }] : [];
  });
}

// A page that has a video with captions: the captions join the page's text, or are all of it when the page has none. They are the cues
// the page holds, else the track file, which an extension page may read from any origin: so only one on the internet, or on the page's
// own host (any port of it), is read, through no redirect from the internet to this machine or its network, and a page cannot point the
// panel there. A track that cannot be fetched leaves the page as it was.
async function withVideoCaptions(tab, page, signal) {
  const found = await run(tab.id, injVideo, ["tracks", {}]).catch(e => { if (e.name === "AbortError") throw e; return { error: e.message }; }); // a video that cannot be read leaves the page as it was
  const tracks = found.error ? [] : found.tracks, want = (cfg.captionLang || "en").toLowerCase(), track = tracks.find(t => t.lang.split("-")[0].toLowerCase() === want) || tracks[0];
  const file = /^https?:\/\//i.test(track?.src || "") && URL.canParse(track.src) && new URL(track.src);
  const readable = file && (!privateAddress(file.href) || (URL.canParse(tab.url) && file.hostname === new URL(tab.url).hostname));
  const segs = !track ? [] : track.cues ? track.cues.map(([start, end, text]) => ({ start, dur: end - start, text: text.replace(/\s+/g, " ").trim() })).filter(s => s.text)
    : readable ? parseVtt(await fetchChecked(file.href, { signal }).then(res => readBody(res, PAGE_BYTES)).then(body => body.text()).catch(e => { if (e.name === "AbortError") throw e; return ""; })) : []; // no more of it than of a page
  if (!segs.length) {
    if (!page.error) return page;
    // a video and nothing to read: offer to listen to it
    const { duration, ...recorded } = await transcribeTab(tab, await offerTranscription(tab, page.error, signal), signal);
    return { kind: "video", url: tab.url, title: tab.title, ...recorded, media: { site: "html5", duration } };
  }
  const { error, ...rest } = page, label = track.label || track.lang || "captions", transcript = groupSegs(segs);
  const text = error ? transcript : `${page.text}\n\n## Video captions (${label})\n\n${transcript}`;
  return { ...rest, ...(error && { kind: "video", title: tab.title, url: tab.url }), lang: track.lang, langName: label, text: text.slice(0, Number(cfg.maxChars) || DEFAULTS.maxChars), totalChars: text.length,
    media: { site: "html5", duration: Number.isFinite(found.duration) ? found.duration : 0 } };
}

// ---------- Vimeo ----------
// The video an address names: vimeo.com/ID, a channel or group path to it, an unlisted link, or its player page
const VIMEO = /^https:\/\/(?:www\.)?vimeo\.com\/(?:[\w-]+\/)*(\d{4,})(?:[/?#]|$)|^https:\/\/player\.vimeo\.com\/video\/(\d+)/;
const vimeoId = url => { const m = VIMEO.exec(url || ""); return m ? m[1] || m[2] : ""; };

// A Vimeo video's captions from the player's own configuration, so no tab is needed; an automated read sends no cookies
async function vimeoSource(url, signal, automated = false) {
  const res = await fetch(`https://player.vimeo.com/video/${vimeoId(url)}/config`, { signal, credentials: automated ? "omit" : "include" });
  if (!res.ok) throw new Error(`Vimeo did not return this video's details (${res.status}).`);
  const { video, request } = await res.json(), tracks = request?.text_tracks || [], want = (cfg.captionLang || "en").toLowerCase();
  const track = tracks.find(t => t.lang.split("-")[0].toLowerCase() === want) || tracks[0];
  if (!track) throw new Error("This Vimeo video has no captions.");
  const segs = parseVtt(await (await fetch(new URL(track.url, "https://player.vimeo.com").href, { signal })).text());
  if (!segs.length) throw new Error("The captions of this Vimeo video are empty.");
  return { kind: "video", url, title: video.title, author: video.owner?.name || "", lang: track.lang, langName: track.label || track.lang, asr: /auto|asr|generated/i.test(track.provenance || ""),
    available: tracks.map(t => t.lang), text: groupSegs(segs), chapters: [], media: { site: "vimeo", videoId: String(video.id), duration: video.duration || 0 } };
}
