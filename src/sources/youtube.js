"use strict";

// ---------- content extraction (injected functions: must be self-contained) ----------
// MAIN world: pure reads only (no fetch — page extensions can wrap window.fetch)
function injYtData() {
  try {
    const vid = new URLSearchParams(location.search).get("v") || location.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1]; // as extract.js ytId
    if (!vid) return { error: "not a watch page" };
    const d = window.ytInitialPlayerResponse;
    const cfgGet = (k) =>
      (window.ytcfg && (window.ytcfg.get ? window.ytcfg.get(k) : window.ytcfg.data_ && window.ytcfg.data_[k])) || "";
    if (!d || (d.videoDetails && d.videoDetails.videoId !== vid)) return { stale: true, vid };
    const tracks = d?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    // chapters sit at several places in ytInitialData (player bar markers, description panel): collect every renderer, once per start time
    const chapters = [], seen = new Set();
    (function walk(o, depth) {
      if (!o || typeof o !== "object" || depth > 40) return;
      const c = o.chapterRenderer || o.macroMarkersListItemRenderer;
      const start = c && (c.timeRangeStartMillis != null ? c.timeRangeStartMillis / 1000 : c.onTap?.watchEndpoint?.startTimeSeconds);
      const title = c && (c.title?.simpleText || (c.title?.runs || []).map((r) => r.text).join("")).trim();
      if (title && start != null && !seen.has(start)) { seen.add(start); chapters.push({ start, title }); }
      for (const key in o) walk(o[key], depth + 1);
    })(window.ytInitialData, 0);
    return {
      ok: true,
      videoId: vid,
      title: d.videoDetails?.title || document.title,
      author: d.videoDetails?.author || "",
      duration: Number(d.videoDetails?.lengthSeconds) || 0,
      storyboard: d.storyboards?.playerStoryboardSpecRenderer?.spec || "",
      chapters: chapters.sort((a, b) => a.start - b.start),
      tracks: tracks.map((t) => ({
        baseUrl: t.baseUrl, lang: t.languageCode, kind: t.kind || "",
        name: t.name?.simpleText || (t.name?.runs || []).map((r) => r.text).join("") || t.languageCode,
      })),
      itCtx: cfgGet("INNERTUBE_CONTEXT") || null,
      itVer: cfgGet("INNERTUBE_CONTEXT_CLIENT_VERSION") || "2.20260101.00.00",
      tParams: (JSON.stringify(window.ytInitialData || {}).match(/"getTranscriptEndpoint":\{"params":"([^"]+)"/) || [, ""])[1],
      potUrl: (performance.getEntriesByType("resource") || []).map((e) => e.name).filter((u) => u.includes("/api/timedtext")).pop() || "",
    };
  } catch (e) {
    return { error: "reading player data failed: " + e };
  }
}

// isolated world: SPA navigation left stale data — re-fetch the watch page (same-origin, clean fetch)
async function injYtWatch(vid) {
  try {
    const r = await fetch("https://www.youtube.com/watch?v=" + vid);
    const html = await r.text();
    const scan = (at) => {
      const s = html.indexOf("{", at);
      let depth = 0, j = s, instr = false, esc = false;
      for (; j < html.length; j++) {
        const c = html[j];
        if (instr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') instr = false; }
        else if (c === '"') instr = true;
        else if (c === "{") depth++;
        else if (c === "}") { depth--; if (!depth) break; }
      }
      return JSON.parse(html.slice(s, j + 1));
    };
    const at = html.indexOf("ytInitialPlayerResponse = ");
    if (at < 0) return { error: "player data not in watch page (consent wall?) — reload the tab and retry" };
    const d = scan(at);
    let itCtx = null;
    const ctxAt = html.indexOf('"INNERTUBE_CONTEXT":');
    try { itCtx = ctxAt >= 0 ? scan(ctxAt) : null; } catch { itCtx = null; }
    const tracks = d?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const vm = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/);
    // same chapter collection as injYtData: an injected function cannot call another, so the walk is repeated here
    let data = null;
    const dataAt = html.indexOf("ytInitialData = ");
    try { data = dataAt >= 0 ? scan(dataAt) : null; } catch { data = null; }
    const chapters = [], seen = new Set();
    (function walk(o, depth) {
      if (!o || typeof o !== "object" || depth > 40) return;
      const c = o.chapterRenderer || o.macroMarkersListItemRenderer;
      const start = c && (c.timeRangeStartMillis != null ? c.timeRangeStartMillis / 1000 : c.onTap?.watchEndpoint?.startTimeSeconds);
      const title = c && (c.title?.simpleText || (c.title?.runs || []).map((r) => r.text).join("")).trim();
      if (title && start != null && !seen.has(start)) { seen.add(start); chapters.push({ start, title }); }
      for (const key in o) walk(o[key], depth + 1);
    })(data, 0);
    return {
      ok: true,
      videoId: vid,
      title: d.videoDetails?.title || "",
      author: d.videoDetails?.author || "",
      duration: Number(d.videoDetails?.lengthSeconds) || 0,
      storyboard: d.storyboards?.playerStoryboardSpecRenderer?.spec || "",
      chapters: chapters.sort((a, b) => a.start - b.start),
      tracks: tracks.map((t) => ({
        baseUrl: t.baseUrl, lang: t.languageCode, kind: t.kind || "",
        name: t.name?.simpleText || (t.name?.runs || []).map((r) => r.text).join("") || t.languageCode,
      })),
      itCtx,
      itVer: vm ? vm[1] : "2.20260101.00.00",
      tParams: (html.match(/"getTranscriptEndpoint":\{"params":"([^"]+)"/) || [, ""])[1],
      potUrl: "",
    };
  } catch (e) {
    return { error: "fetching watch page failed: " + e };
  }
}

// isolated world, three tiers: caption track -> the player's own caption-session URL
// (has a valid PO token once CC was toggled) -> the transcript-panel API
async function injYtTranscript(track, videoId, itCtx, itVer, tParams, potUrl) {
  const parse3 = (txt) => {
    const j = JSON.parse(txt), out = [];
    for (const ev of j.events || []) {
      const t = (ev.segs || []).map((s) => s.utf8).join("").replace(/\s+/g, " ").trim();
      if (t) out.push({ start: ev.tStartMs / 1000, dur: (ev.dDurationMs || 0) / 1000, text: t });
    }
    return out;
  };
  const notes = [];
  const tryUrl = async (url, label, init) => {
    try {
      const r = await fetch(url, init || {});
      const txt = r.ok ? await r.text() : "";
      if (!txt.trim()) { notes.push(label + ": " + (r.ok ? "empty body (PO-token gating)" : "HTTP " + r.status)); return null; }
      const segs = parse3(txt);
      if (segs.length) return segs;
      notes.push(label + ": no segments");
    } catch (e) { notes.push(label + ": " + e); }
    return null;
  };
  const tip = " — tip: turn captions (CC) on in the player for a moment, then retry";
  try {
    let segs = null;
    if (track && track.baseUrl) segs = await tryUrl(track.baseUrl + "&fmt=json3", "captions");
    else notes.push("no caption track listed");
    if (!segs) {
      // app-client player API: its caption URLs are not PO-token gated (this is what
      // most transcript extensions rely on) — anonymous on purpose
      try {
        const pr = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
          method: "POST",
          credentials: "omit",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            context: { client: { clientName: "IOS", clientVersion: "20.10.4", deviceModel: "iPhone16,2", hl: "en", gl: "US" } },
            videoId, contentCheckOk: true, racyCheckOk: true,
          }),
        });
        if (pr.ok) {
          const pj = await pr.json();
          const ts = pj?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
          const want = track && track.lang ? track.lang.split("-")[0].toLowerCase() : "";
          const t2 =
            ts.find((x) => (x.languageCode || "").split("-")[0].toLowerCase() === want && x.kind !== "asr") ||
            ts.find((x) => (x.languageCode || "").split("-")[0].toLowerCase() === want) ||
            ts[0];
          if (t2) segs = await tryUrl(t2.baseUrl + "&fmt=json3", "app client", { credentials: "omit" });
          else notes.push("app client: no tracks");
        } else notes.push("app client: HTTP " + pr.status);
      } catch (e) { notes.push("app client: " + e); }
    }
    if (!segs && potUrl) {
      const u = /[?&]fmt=/.test(potUrl) ? potUrl.replace(/([?&])fmt=[^&]*/, "$1fmt=json3") : potUrl + "&fmt=json3";
      segs = await tryUrl(u, "player caption session");
    }
    if (segs) return { segs, source: "timedtext" };
    const ctx = itCtx || { client: { clientName: "WEB", clientVersion: itVer || "2.20260101.00.00" } };
    const headers = { "Content-Type": "application/json" };
    if (ctx.client && ctx.client.visitorData) headers["X-Goog-Visitor-Id"] = ctx.client.visitorData;
    // youtubei rejects cookied requests without SAPISID auth — sign like the real client does
    const sap = document.cookie.match(/(?:^|;\s*)(?:__Secure-3P)?SAPISID=([^;]+)/);
    if (sap) {
      const ts = Math.floor(Date.now() / 1000);
      const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(ts + " " + sap[1] + " https://www.youtube.com"));
      headers["Authorization"] = "SAPISIDHASH " + ts + "_" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      headers["X-Origin"] = "https://www.youtube.com";
    }
    const r2 = await fetch("https://www.youtube.com/youtubei/v1/get_transcript?prettyPrint=false", {
      method: "POST",
      headers,
      body: JSON.stringify({ context: ctx, params: tParams || btoa("\n\x0b" + videoId) }),
    });
    if (!r2.ok) return { error: "transcript panel API: HTTP " + r2.status, detail: notes.join("; ") + tip };
    const j2 = await r2.json();
    const out = [];
    const panel = j2?.actions?.[0]?.updateEngagementPanelAction?.content?.transcriptRenderer;
    const list = panel?.content?.transcriptSearchPanelRenderer?.body?.transcriptSegmentListRenderer?.initialSegments;
    if (list) {
      for (const it of list) {
        const s = it.transcriptSegmentRenderer;
        if (!s) continue;
        const text = (s.snippet?.runs || []).map((x) => x.text).join(" ").replace(/\s+/g, " ").trim();
        if (text) out.push({ start: Number(s.startMs) / 1000, dur: (Number(s.endMs) - Number(s.startMs)) / 1000 || 0, text });
      }
    } else {
      for (const g of panel?.body?.transcriptBodyRenderer?.cueGroups || []) {
        for (const c of g.transcriptCueGroupRenderer?.cues || []) {
          const q = c.transcriptCueRenderer;
          const text = (q?.cue?.simpleText || "").replace(/\s+/g, " ").trim();
          if (text) out.push({ start: Number(q.startOffsetMs) / 1000, dur: Number(q.durationMs) / 1000 || 0, text });
        }
      }
    }
    if (!out.length) return { error: "no transcript from any path (video may have no captions)", detail: notes.join("; ") + tip };
    return { segs: out, source: "transcript-panel" };
  } catch (e) {
    return { error: "transcript fetch failed: " + e, detail: notes.join("; ") };
  }
}

// ---------- transcript formatting ----------
function stamp(sec) {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  const h = Math.floor(m / 60);
  return h ? `${h}:${String(m % 60).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

// Paragraphs of captions that run on (gap up to 3 s, at most PARAGRAPH_SECONDS long). A paragraph that opens a chapter gets that
// chapter's heading, and a chapter boundary always starts a new paragraph. chapters: [{ start, title }] by start time.
const PARAGRAPH_SECONDS = 60;
function groupSegs(segs, chapters = []) {
  const GAP = 3, MAX = PARAGRAPH_SECONDS;
  const paras = [];
  let prevEnd = 0;
  for (const s of segs) {
    const chapter = chapters.findLastIndex((c) => c.start <= s.start), last = paras[paras.length - 1];
    if (!last || chapter !== last.chapter || s.start - prevEnd > GAP || s.start - last.start > MAX)
      paras.push({ start: s.start, chapter, heading: chapter >= 0 && chapter !== last?.chapter ? chapters[chapter] : null, parts: [] });
    paras[paras.length - 1].parts.push(s.text);
    prevEnd = s.start + (s.dur || 0);
  }
  return paras.map((p) => (p.heading ? `## [${stamp(p.heading.start)}] ${p.heading.title}\n\n` : "") + `[${stamp(p.start)}] ${p.parts.join(" ")}`).join("\n\n");
}

// ---------- storyboards ----------
// ytInitialPlayerResponse.storyboards.playerStoryboardSpecRenderer.spec is "<url template>|<level>|<level>…"; a level is
// width#height#count#cols#rows#interval ms#name#sigh. In the template $L is the level number, $N the level's name and $M, inside the
// name, the sheet number (the same reading as yt-dlp's youtube extractor). Interval 0 spreads the frames over the whole video.
function ytStoryboard(spec, duration) {
  const [base, ...levels] = String(spec || "").split("|");
  if (!/^https:\/\/i\d?\.ytimg\.com\/sb\//.test(base)) return []; // a workspace file must not make the panel fetch from anywhere else
  return levels.flatMap((raw, level) => {
    const [width, height, count, cols, rows, interval, name, sigh] = raw.split("#");
    if (raw.split("#").length !== 8 || ![width, height, count, cols, rows].every((n) => Number(n) > 0)) return [];
    return [{ width: +width, height: +height, count: +count, cols: +cols, rows: +rows, interval: Number(interval) / 1000 || duration / count, sigh,
      url: base.replace("$L", () => level).replace("$N", () => name) }];
  });
}

// the sheet a time falls on, and where its frame sits in that sheet
function storyboardFrame(level, seconds) {
  const index = Math.min(level.count - 1, Math.max(0, Math.floor(seconds / level.interval))), per = level.cols * level.rows, slot = index % per;
  return { url: level.url.replace("$M", () => Math.floor(index / per)) + "&sigh=" + level.sigh, x: (slot % level.cols) * level.width, y: Math.floor(slot / level.cols) * level.height, at: Math.round(index * level.interval * 1000) / 1000 };
}

async function extractVideo(tab, signal) {
  let d = await run(tab.id, injYtData, [], "MAIN");
  if (d.error) throw new Error(d.error);
  if (d.stale || !d.ok)
    d = await run(tab.id, injYtWatch, [d.vid || ytId(tab.url)]);
  if (d.error) throw new Error(d.error);
  const want = (cfg.captionLang || "en").toLowerCase();
  const langBase = (c) => (c || "").split("-")[0].toLowerCase();
  const track =
    d.tracks.find((x) => langBase(x.lang) === want && x.kind !== "asr") ||
    d.tracks.find((x) => langBase(x.lang) === want) ||
    d.tracks.find((x) => x.kind !== "asr") ||
    d.tracks[0] || null;
  const tr = await run(tab.id, injYtTranscript, [track, d.videoId, d.itCtx || null, d.itVer || "", d.tParams || "", d.potUrl || ""]);
  const head = { kind: "video", url: tab.url, title: d.title, author: d.author, available: d.tracks.map((x) => x.lang), chapters: d.chapters,
    media: { site: "youtube", videoId: d.videoId, duration: d.duration, storyboard: d.storyboard } };
  if (tr.error) { // no captions from any route: offer to record the audio and transcribe that
    const rate = await offerTranscription(tab, tr.error + (tr.detail ? ` (${tr.detail})` : ""), signal);
    const { duration, ...recorded } = await transcribeTab(tab, rate, signal, d.chapters);
    return { ...head, media: { ...head.media, duration: d.duration || duration }, ...recorded };
  }
  return { ...head, lang: track ? track.lang : "unknown", langName: track ? track.name : "default track", asr: track ? track.kind === "asr" : false, text: groupSegs(tr.segs, d.chapters) };
}
