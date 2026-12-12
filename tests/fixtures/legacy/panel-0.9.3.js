"use strict";

// ---------- settings ----------
const DEFAULTS = {
  host: "localhost",
  endpoint: "",
  model: "",
  apiKey: "",
  language: "English",
  captionLang: "en",
  length: "medium",
  maxChars: 1000000,
  pdfMaxPages: 0,
  temperature: "",
  custom: "",
  servers: [],
  rememberHistory: true,
  concurrency: 3,
  workspaceChars: 1000000,
  contextTokens: 1000000,
  profiles: {},
};
const COMMON_PORTS = [8000, 30000, 1234, 11434, 8080, 5000];
// reasoning models think inside max_tokens; this keeps the answer budget separate
const REASONING_HEADROOM = 20000;
const $ = (id) => document.getElementById(id);
const IS_FIREFOX = location.protocol === "moz-extension:";
const EXPANDED = new URL(location.href).searchParams.has("expanded");
const FILE_HINT = IS_FIREFOX
  ? "enable 'Access your data for file URLs' in about:addons → Knowledge Wizard → Permissions, reload the tab"
  : "enable 'Allow access to file URLs' on the Knowledge Wizard card in chrome://extensions";

let cfg = { ...DEFAULTS };
let aborter = null;
let chatMessages = [];
let copyLog = [];
let attachments = [];
let conversationSource = null, activeTab = null, returnFocus = null;
let progressTimer = null;
const streamOptionsByModel = new Map();

async function loadCfg() {
  cfg = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
}
async function saveCfg(patch) {
  patch = profilePatch(patch);
  Object.assign(cfg, patch);
  await chrome.storage.local.set(patch);
  renderChip();
  renderProfile();
  $("saveStatus").textContent = "Saved";
}

// ---------- server discovery ----------
function scanTargets(input) {
  const out = [];
  for (let h of input.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!/^https?:\/\//.test(h)) h = "http://" + h;
    let u;
    try { u = new URL(h); } catch { continue; }
    // URL.port drops explicit :80/:443, so also check the original authority.
    if (u.port || /^https?:\/\/[^/?#]*:\d+(?:[/?#]|$)/i.test(h)) out.push(u.origin);
    else COMMON_PORTS.forEach((p) => out.push(`${u.protocol}//${u.hostname}:${p}`));
  }
  return [...new Set(out)];
}

let lastProbeErr = null;

async function probe(base) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 2500);
  try {
    const r = await fetch(base + "/v1/models", { signal: ctl.signal, headers: authHeaders() });
    if (!r.ok) return null;
    const j = await r.json();
    const models = (j.data || []).map((m) => ({
      id: m.id,
      owner: m.owned_by || "",
      ctx: m.max_model_len || m.context_length || null,
    }));
    return models.length ? { base, models } : null;
  } catch (e) {
    lastProbeErr = e;
    return null;
  } finally {
    clearTimeout(to);
  }
}

async function scan() {
  const targets = scanTargets($("hosts").value);
  if (!targets.length) return setScanStatus("enter a host or IP first");
  setScanStatus(`probing ${targets.length} endpoint(s)…`);
  lastProbeErr = null;
  $("btnScan").disabled = true;
  const found = (await Promise.all(targets.map(probe))).filter(Boolean);
  await saveCfg({ host: $("hosts").value, servers: found });
  if (!found.length) {
    const detail = lastProbeErr ? ` (last probe error: ${lastProbeErr.message || lastProbeErr})` : "";
    let hint = "";
    if (IS_FIREFOX && !(await chrome.permissions.contains({ origins: ["http://*/*"] })))
      hint = " — or grant 'Access your data for all websites' in about:addons → Knowledge Wizard → Permissions (Firefox does not grant it on install)";
    setScanStatus("no OpenAI-compatible servers found — is it running and listening on 0.0.0.0?" + detail + hint);
  } else {
    const n = found.reduce((a, s) => a + s.models.length, 0);
    setScanStatus(`found ${found.length} server(s), ${n} model(s)`);
    if (found.length === 1 && found[0].models.length === 1) {
      await saveCfg({ endpoint: found[0].base, model: found[0].models[0].id });
    }
  }
  renderServers();
  $("btnScan").disabled = false;
}

function setScanStatus(t) { $("scanStatus").textContent = t; }

function renderServers() {
  const box = $("servers");
  box.textContent = "";
  const filter = $("modelFilter").value.trim().toLowerCase();
  for (const s of cfg.servers || []) {
    const models = s.models.filter(m => (s.base + " " + m.id).toLowerCase().includes(filter));
    if (!models.length) continue;
    const card = document.createElement("div");
    card.className = "server";
    const h = document.createElement("div");
    h.className = "server-head";
    h.textContent = s.base;
    card.appendChild(h);
    for (const m of models) {
      const label = document.createElement("label");
      label.className = "model";
      const r = document.createElement("input");
      r.type = "radio";
      r.name = "model";
      r.checked = cfg.endpoint === s.base && cfg.model === m.id;
      r.disabled = !!aborter;
      r.addEventListener("change", () => saveCfg({ endpoint: s.base, model: m.id }));
      const name = document.createElement("span");
      name.className = "model-name";
      name.textContent = m.id;
      const det = document.createElement("span");
      det.className = "model-det";
      det.textContent = [m.ctx ? `ctx ${m.ctx.toLocaleString()}` : "", m.owner].filter(Boolean).join(" · ");
      label.append(r, name, det);
      card.appendChild(label);
    }
    box.appendChild(card);
  }
}

// ---------- content extraction (injected functions: must be self-contained) ----------
function injPage(selectionOnly, maxChars) {
  try {
  if (document.contentType === "application/pdf") return { pdfUrl: location.href };
  const sel = String(getSelection() || "").trim();
  if (selectionOnly || sel.length >= 200) {
    if (sel.length >= (selectionOnly ? 1 : 200))
      return { kind: "selection", url: location.href, title: document.title, text: sel.slice(0, maxChars), totalChars: sel.length };
    if (selectionOnly) return { error: "nothing is selected on the page" };
  }
  const meta = (n) => document.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.content || "";
  let best = null, bestLen = 0;
  for (const el of document.querySelectorAll('article, main, [role="main"], [itemprop="articleBody"]')) {
    const L = (el.innerText || "").length;
    if (L > bestLen) { bestLen = L; best = el; }
  }
  const raw = bestLen > 800 ? best.innerText : document.body.innerText || "";
  const text = raw.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < 200) return { error: "could not find readable text on this page" };
  return {
    kind: "article",
    url: location.href,
    title: meta("og:title") || document.title,
    site: meta("og:site_name"),
    byline: meta("author") || meta("article:author"),
    published: (meta("article:published_time") || "").slice(0, 10),
    text: text.slice(0, maxChars),
    totalChars: text.length,
  };
  } catch (e) { return { error: "page read failed: " + e }; }
}

// MAIN world: pure reads only (no fetch — page extensions can wrap window.fetch)
function injYtData() {
  try {
    const vid = new URLSearchParams(location.search).get("v");
    if (!vid) return { error: "not a watch page" };
    const d = window.ytInitialPlayerResponse;
    const cfgGet = (k) =>
      (window.ytcfg && (window.ytcfg.get ? window.ytcfg.get(k) : window.ytcfg.data_ && window.ytcfg.data_[k])) || "";
    if (!d || (d.videoDetails && d.videoDetails.videoId !== vid)) return { stale: true, vid };
    const tracks = d?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    return {
      ok: true,
      videoId: vid,
      title: d.videoDetails?.title || document.title,
      author: d.videoDetails?.author || "",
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
    return {
      ok: true,
      videoId: vid,
      title: d.videoDetails?.title || "",
      author: d.videoDetails?.author || "",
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

function groupSegs(segs) {
  const GAP = 3, MAX = 60;
  const paras = [];
  let prevEnd = 0;
  for (const s of segs) {
    if (!paras.length || s.start - prevEnd > GAP || s.start - paras[paras.length - 1].start > MAX)
      paras.push({ start: s.start, parts: [] });
    paras[paras.length - 1].parts.push(s.text);
    prevEnd = s.start + (s.dur || 0);
  }
  return paras.map((p) => `[${stamp(p.start)}] ${p.parts.join(" ")}`).join("\n\n");
}

// ---------- extraction orchestration ----------
async function currentTab() {
  if (EXPANDED && (conversationSource?.tabId || workspace.pageTabId)) return chrome.tabs.get(conversationSource?.tabId || workspace.pageTabId);
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}
const isYT = (url) => /^https:\/\/(www|m)\.youtube\.com\/watch/.test(url || "");
const isRestricted = (url) => /^(chrome|edge|about|chrome-extension|moz-extension|view-source):|^https:\/\/chrome\.google\.com\/webstore/.test(url || "");

async function run(tabId, func, args, world) {
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args, ...(world ? { world } : {}) });
  } catch (e) {
    const m = String(e.message || e);
    if (/Cannot access/i.test(m))
      throw new Error("the browser does not let extensions read this tab (another extension's page or a special viewer) — for PDFs open the file's direct URL");
    throw new Error("cannot run in this tab: " + m);
  }
  if (!res || res.result == null) throw new Error("page script returned nothing — reload the tab and retry");
  return res.result;
}

function getPdfUrl(u) {
  try {
    // viewer extensions (e.g. Acrobat) wrap the original URL — unwrap BEFORE the
    // generic .pdf-path check, which would otherwise match the wrapper itself
    const wrap = (u || "").match(/^chrome-extension:\/\/[a-p]+\/(https?:\/\/.+\.pdf(?:[?#].*)?)$/i);
    if (wrap) return wrap[1];
    const url = new URL(u || "");
    for (const key of ["file", "pdfurl", "src", "url"]) {
      const v = url.searchParams.get(key);
      if (v && /\.pdf/i.test(v)) return v;
    }
    if (url.protocol !== "chrome-extension:" && /\.pdf($|[?#])/i.test(url.pathname)) return u;
  } catch { /* not a URL */ }
  return "";
}

async function pdfParse(buf, signal) {
  const pdfBlob = new Blob([buf], { type: "application/pdf" });
  const budget = Number(cfg.maxChars) || DEFAULTS.maxChars;
  const pageLimit = Number(cfg.pdfMaxPages) || 0;
  const pdfjs = await import(chrome.runtime.getURL("vendor/pdf.min.mjs"));
  pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("vendor/pdf.worker.min.mjs");
  signal?.throwIfAborted();
  const doc = await pdfjs.getDocument({ data: buf, isEvalSupported: false, disableFontFace: true }).promise;
  const maxPages = Math.min(doc.numPages, pageLimit || doc.numPages);
  const parts = [], pages = [];
  let chars = 0, pagesRead = 0;
  try {
    for (let p = 1; p <= maxPages && chars < budget; p++) {
      signal?.throwIfAborted();
      const content = await (await doc.getPage(p)).getTextContent();
      signal?.throwIfAborted();
      let line = "";
      const lines = [];
      for (const it of content.items) {
        line += it.str || "";
        if (it.hasEOL) { lines.push(line); line = ""; }
      }
      if (line) lines.push(line);
      const pageText = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      pages.push({ number: p, start: chars + (parts.length ? 2 : 0), text: pageText.slice(0, Math.max(0, budget - chars - (parts.length ? 2 : 0))) });
      if (pageText) {
        chars += pageText.length + (parts.length ? 2 : 0);
        parts.push(pageText);
      }
      pagesRead = p;
    }
    const text = parts.join("\n\n");
    return { text: text.slice(0, budget), totalChars: text.length, pagesRead, totalPages: doc.numPages, pages, pdfBlob };
  } finally {
    await doc.destroy();
  }
}

async function pdfExtract(url, title, signal) {
  let buf;
  try {
    buf = await (await fetch(url, { signal })).arrayBuffer();
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("could not download the PDF (" + (e.message || e) + ") — try opening its direct https:// URL; for local files " + FILE_HINT);
  }
  const parsed = await pdfParse(buf, signal);
  return { kind: "pdf", url, title: title || decodeURIComponent((url.split("/").pop() || "PDF").split("?")[0]), ...parsed };
}

async function readAttachment(file, signal) {
  if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
    const type = file.type || "image/" + file.name.split(".").pop().toLowerCase().replace("jpg", "jpeg");
    const image = await readImage(file.type ? file : new Blob([file], { type }));
    signal?.throwIfAborted();
    return { text: "", kind: "image", image };
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const parsed = await pdfParse(await file.arrayBuffer(), signal);
    return { ...parsed, kind: "pdf" };
  }
  const text = await file.text();
  if (text.slice(0, 2000).includes("\u0000")) throw new Error(file.name + ": looks binary — attach PDF or text-based files");
  return { text };
}

async function addFiles(files) {
  if (aborter) return;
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
  let remaining = Number(cfg.maxChars) || DEFAULTS.maxChars;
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

async function extract(mode, tabId, signal) {
  const tab = tabId == null ? await currentTab() : await chrome.tabs.get(tabId);
  signal?.throwIfAborted();
  if (!tab) throw new Error("no active tab");
  const pdfUrl = getPdfUrl(tab.url);
  if (pdfUrl && mode !== "selection") {
    $("stats").textContent = "downloading and parsing PDF…";
    return await pdfExtract(pdfUrl, tab.title, signal);
  }
  if (isRestricted(tab.url)) throw new Error("this page type cannot be read (browser-internal page)");
  if (isYT(tab.url) && mode !== "selection") {
    let d = await run(tab.id, injYtData, [], "MAIN");
    if (d.error) throw new Error(d.error);
    if (d.stale || !d.ok)
      d = await run(tab.id, injYtWatch, [d.vid || new URL(tab.url).searchParams.get("v")]);
    if (d.error) throw new Error(d.error);
    const want = (cfg.captionLang || "en").toLowerCase();
    const langBase = (c) => (c || "").split("-")[0].toLowerCase();
    const track =
      d.tracks.find((x) => langBase(x.lang) === want && x.kind !== "asr") ||
      d.tracks.find((x) => langBase(x.lang) === want) ||
      d.tracks.find((x) => x.kind !== "asr") ||
      d.tracks[0] || null;
    const tr = await run(tab.id, injYtTranscript, [track, d.videoId, d.itCtx || null, d.itVer || "", d.tParams || "", d.potUrl || ""]);
    if (tr.error) throw new Error(tr.error + (tr.detail ? ` (${tr.detail})` : ""));
    return {
      kind: "video",
      url: tab.url,
      title: d.title,
      author: d.author,
      lang: track ? track.lang : "unknown",
      langName: track ? track.name : "default track",
      asr: track ? track.kind === "asr" : false,
      available: d.tracks.map((x) => x.lang),
      text: groupSegs(tr.segs),
    };
  }
  let result;
  try {
    result = await run(tab.id, injPage, [mode === "selection", Number(cfg.maxChars) || DEFAULTS.maxChars]);
    signal?.throwIfAborted();
  } catch (e) {
    if (/Cannot access|read this tab|cannot run/i.test(String(e.message)) && (!tab.url || tab.url.startsWith("file:"))) {
      const allowed = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
      if (!allowed) throw new Error("this looks like a local file — " + FILE_HINT + ", then retry");
    }
    throw e;
  }
  if (result.pdfUrl) {
    $("stats").textContent = "downloading and parsing PDF…";
    return await pdfExtract(result.pdfUrl, tab.title, signal);
  }
  if (result.error) throw new Error(result.error);
  return result;
}

// ---------- prompt ----------
function contentNote(c, budget) {
  const used = Math.min(c.text.length, budget), total = c.totalChars ?? c.text.length;
  const notes = [];
  if (used < total) notes.push(`using ${used.toLocaleString()} of ${total.toLocaleString()} extracted characters`);
  if (c.pagesRead < c.totalPages) notes.push(`read ${c.pagesRead} of ${c.totalPages} PDF pages`);
  return notes.join("; ");
}

function buildRequest(c, contentBudget) {
  if (c.pdfBlob && !c.text && !c.pageImages?.length) throw new Error(PDF_IMAGE_HINT);
  // answer budgets; reasoning gets REASONING_HEADROOM on top in streamChat
  const shapes = {
    short: ["a sharp 4-6 sentence summary: lead with the core conclusion, then the most striking specifics — real numbers, named examples or standout quotes, never generic statements", 2500],
    medium: ["a one-line TL;DR, then 6-9 key-point bullets, then a one-line verdict. Make every bullet concrete: use the actual numbers, names and standout quotes from the content instead of vague summaries", 5000],
    detailed: ["a TL;DR, sectioned key points covering every major topic, notable quotes and numbers, and a final takeaway", 10000],
  };
  const [shape, maxTok] = shapes[cfg.length] || shapes.medium;
  let extra = "";
  if (c.kind === "video") {
    extra = " Anchor each key point with its [m:ss] timestamp from the transcript.";
    if ((c.lang || "").split("-")[0].toLowerCase() !== (cfg.captionLang || "en"))
      extra += ` The captions are not in ${cfg.language}: translate everything, including quotes, into ${cfg.language}.`;
  }
  const messages = sourceMessages([{ ...c, ref: c.ref || "S1" }], [contentBudget]);
  const instruction = `Summarize the supplied ${c.kind}. Produce ${shape}.${extra}`;
  // Keep the source before task-specific instructions so follow-ups can reuse it.
  if (typeof messages[1].content === "string") messages[1].content += "\n\n" + instruction;
  else messages[1].content.push({ type: "text", text: instruction });
  return { max_tokens: maxTok, messages };
}

// ---------- LLM client ----------
function authHeaders() {
  return cfg.apiKey ? { Authorization: "Bearer " + cfg.apiKey } : {};
}

async function* chatStream(req, signal) {
  // sampling params are omitted unless the user set one, so the server applies the
  // model's generation_config defaults (e.g. DeepSeek's recommended temp 1.0 / top_p 1.0)
  const key = JSON.stringify([cfg.endpoint, cfg.model]);
  const options = streamOptionsByModel.has(key) ? streamOptionsByModel.get(key) : { include_usage: true, continuous_usage_stats: true };
  const body = { model: cfg.model, stream: true, stream_options: options ? { ...options } : undefined, ...req };
  const t = String(cfg.temperature ?? "").trim();
  if (t !== "" && Number.isFinite(Number(t))) body.temperature = Number(t);
  let r, errorDetail;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      r = await fetch(cfg.endpoint + "/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(body),
      });
      if (r.ok) break;
      errorDetail = await r.text().catch(() => "");
      if (attempt === 2 || ![400, 422].includes(r.status) || !/stream_options|include_usage|continuous_usage_stats/i.test(errorDetail) || !body.stream_options) break;
      if (/continuous_usage_stats/i.test(errorDetail) && body.stream_options.continuous_usage_stats) delete body.stream_options.continuous_usage_stats;
      else delete body.stream_options;
      streamOptionsByModel.set(key, body.stream_options ? { ...body.stream_options } : null);
    }
  } catch (e) {
    if (e.name !== "TypeError") throw e;
    const granted = !IS_FIREFOX || (await chrome.permissions.contains({ origins: ["http://*/*"] }).catch(() => true));
    throw new Error(
      `cannot reach ${cfg.endpoint} (${e.message})` +
        (granted ? "" : " — grant 'Access your data for all websites' in about:addons → Knowledge Wizard → Permissions")
    );
  }
  if (!r.ok) {
    const detail = errorDetail || "";
    const hasImages = req.messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === "image_url"));
    const err = new Error(`${r.status}: ${detail.slice(0, 400) || r.statusText}` +
      (hasImages && [400, 415, 422].includes(r.status) ? " — This request includes images. Check that the selected model and server accept image input and this number of images." : ""));
    err.status = r.status;
    err.detail = detail;
    throw err;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const chunk = JSON.parse(data), ch = chunk.choices?.[0] || {};
        const delta = ch.delta || {};
        const reasoning = delta.reasoning_content || delta.reasoning;
        if (delta.content || reasoning || ch.finish_reason || chunk.usage)
          yield { c: delta.content, r: reasoning, fin: ch.finish_reason, usage: chunk.usage };
      } catch { /* keep-alive or partial line */ }
    }
  }
}

// ---------- markdown ----------
function mdToHtml(md) {
  return DOMPurify.sanitize(marked.parse(md), {
    ALLOWED_TAGS: ["p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "em", "del", "blockquote", "hr", "pre", "code", "a", "table", "thead", "tbody", "tr", "th", "td"],
    ALLOWED_ATTR: ["href", "title", "start"],
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  });
}

// ---------- summarize & follow-up chat ----------
function renderInto(el, md) {
  const out = $("out");
  const follow = out.scrollHeight - out.scrollTop - out.clientHeight < 80;
  const top = out.scrollTop;
  el.innerHTML = mdToHtml(md);
  renderCitations(el);
  el.querySelectorAll("a").forEach(a => {
    if (!/^https?:\/\//i.test(a.getAttribute("href") || "")) a.removeAttribute("href");
    else { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  });
  el.querySelectorAll("pre").forEach(pre => {
    const code = pre.querySelector("code")?.textContent ?? pre.textContent;
    const button = document.createElement("button");
    button.className = "ghost copy-code";
    button.textContent = "Copy code";
    button.addEventListener("click", () => copyText(code, button));
    pre.appendChild(button);
  });
  el.querySelectorAll("table").forEach(table => {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    wrap.tabIndex = 0;
    wrap.setAttribute("aria-label", "Scrollable table");
    table.replaceWith(wrap);
    wrap.appendChild(table);
  });
  out.scrollTop = follow ? out.scrollHeight : top;
  $("jumpLatest").hidden = follow;
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    const label = button.textContent;
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = label; }, 1200);
  } catch (e) { showError("Could not copy: " + e.message); }
}

function setPhase(text) {
  if ($("phase").textContent !== text) $("phase").textContent = text;
}

function setBusy(b) {
  $("btnGo").hidden = b;
  $("btnStop").hidden = !b;
  $("btnGo").disabled = b;
  $("btnSend").disabled = b || !!workspace.pendingAttachments;
  $("btnAttach").disabled = b;
  $("chip").disabled = b;
  for (const input of document.querySelectorAll('.model input')) input.disabled = b;
  $("btnScan").disabled = $("btnCheck").disabled = b;
  $("compareCapture").disabled = b;
  for (const id of ["gear", "btnCurrentTab", "btnCapture", "btnTabs", "btnSourceFiles", "btnAddTabs", "btnNewWorkspace", "inputMode", "refreshCapture", "btnFocusArea", "btnWorkspaceMenu", "btnOpenTab", "btnExpand", "btnImportWorkspace"]) $(id).disabled = b;
  clearInterval(progressTimer);
  if (b) {
    const started = Date.now();
    $("elapsed").textContent = "0s";
    progressTimer = setInterval(() => { $("elapsed").textContent = Math.floor((Date.now() - started) / 1000) + "s"; }, 1000);
  } else { setPhase(""); $("elapsed").textContent = ""; }
  renderSources();
}

async function streamChat(messages, maxTok, el, signal, onPhase = setPhase, onUsage, startedAt = Date.now()) {
  let text = "", reasonChars = 0, fin = "", frame = null, usage;
  const owner = workspace, model = cfg.model, requestedAt = Date.now();
  let firstTokenAt, firstAnswerAt;
  let reasonTokens, countedChars = 0;
  try {
    for await (const d of chatStream({ messages, max_tokens: maxTok + REASONING_HEADROOM }, signal)) {
      signal.throwIfAborted();
      if (d.c || d.r) firstTokenAt ??= Date.now();
      if (d.c) {
        firstAnswerAt ??= Date.now();
        onPhase("Writing…");
        text += d.c;
        if (frame === null) frame = requestAnimationFrame(() => {
          frame = null;
          if (!signal.aborted) renderInto(el, text);
        });
      }
      if (d.r) reasonChars += d.r.length;
      if (!text && reasonChars && (d.r || d.usage)) {
        const reported = [d.usage?.completion_tokens_details?.reasoning_tokens, d.usage?.reasoning_tokens, d.usage?.completion_tokens].find(n => Number.isFinite(n) && n > 0);
        if (reported !== undefined) { reasonTokens = reported; countedChars = reasonChars; }
        const estimated = reasonTokens === undefined || reasonChars > countedChars;
        const tokens = (reasonTokens || 0) + Math.ceil((reasonChars - countedChars) / 4);
        onPhase(`Thinking (${estimated ? "~" : ""}${tokens < 100 ? tokens : (tokens / 1000).toFixed(1) + "k"} tokens)…`);
      }
      if (d.fin) fin = d.fin;
      if (d.usage) usage = d.usage;
    }
    signal.throwIfAborted();
    if (!text) {
      if (reasonChars)
        throw new Error(
          `the model produced only hidden reasoning (${reasonChars.toLocaleString()} chars` +
            (fin === "length" ? `, hit max_tokens even with ${REASONING_HEADROOM.toLocaleString()} extra thinking headroom` : "") +
            ") — try again or use a non-reasoning model"
        );
      throw new Error("model returned nothing" + (fin ? ` (finish_reason: ${fin})` : ""));
    }
    renderInto(el, text);
    if (workspace === owner) {
      workspace.lastUsage = { model, at: new Date().toISOString(), input: Number.isFinite(usage?.prompt_tokens) ? usage.prompt_tokens : null, output: Number.isFinite(usage?.completion_tokens) ? usage.completion_tokens : null,
        timing: { preparationMs: requestedAt - startedAt, firstTokenMs: firstTokenAt - requestedAt, firstAnswerMs: firstAnswerAt - requestedAt, totalMs: Date.now() - startedAt } };
      onUsage?.(workspace.lastUsage); renderUsage();
    }
    return text;
  } finally {
    if (frame !== null) cancelAnimationFrame(frame);
  }
}

async function summarize(mode, tabId) {
  if (aborter) aborter.abort();
  if (!cfg.endpoint || !cfg.model) {
    showError("Choose a model: enter your server in Connection, then select Find models.");
    showView("settings");
    return;
  }
  const t0 = Date.now();
  chatMessages = [];
  copyLog = [];
  conversationSource = null;
  $("refreshCapture").checked = false;
  $("refreshCaptureLabel").hidden = true;
  $("inputMode").value = mode === "visual" ? "visual" : "auto";
  $("visionHint").hidden = mode !== "visual";
  workspace = { id: crypto.randomUUID(), sources: [] };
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
    signal.throwIfAborted();
    conversationSource = { ...content, id: crypto.randomUUID(), ref: "S1", tabId: sourceTabId, status: "waiting" };
    workspace.sources = [conversationSource];
    await saveConversation(); signal.throwIfAborted();
    showTarget(content);
    renderSources();
    setPhase("Waiting for model…");
    $("stats").textContent = `sending ${Math.min(content.text.length, cfg.maxChars).toLocaleString()} chars${content.image ? " + page image" : ""} to ${cfg.model}…`;
    let budget = Number(cfg.maxChars) || DEFAULTS.maxChars;
    let summary = "";
    for (let attempt = 0; ; attempt++) {
      const req = buildRequest(content, budget);
      conversationSource.usedChars = Math.min(content.text.length, budget);
      const note = contentNote(content, budget);
      $("contentNotice").textContent = note ? "Source truncated: " + note : "";
      $("contentNotice").hidden = !note;
      try {
        summary = await streamChat(req.messages, req.max_tokens, $("sumBody"), signal, setPhase, undefined, attempt ? Date.now() : t0);
        signal.throwIfAborted();
        chatMessages = req.messages.concat({ role: "assistant", content: summary });
        break;
      } catch (e) {
        signal.throwIfAborted();
        // context overflow: halve the content once and retry
        if (attempt === 0 && e.status === 400 && /context|token|length|maximum/i.test(e.detail || "")) {
          budget = Math.floor(budget / 2);
          $("stats").textContent = `context too small — retrying with ${budget.toLocaleString()} chars…`;
          continue;
        }
        throw e;
      }
    }
    copyLog = [summary];
    conversationSource.summary = summary;
    conversationSource.status = "ready";
    $("copySummary").hidden = false;
    $("copySummary").textContent = "Copy summary";
    $("stats").textContent = `${summary.length.toLocaleString()} chars · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${cfg.model}`;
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

async function sendFollowUp() {
  const q = $("chatInput").value.trim();
  if (!q || aborter || workspace.pendingAttachments) return;
  if (!cfg.endpoint || !cfg.model) { showError("Choose a model before asking a question."); showView("settings"); return; }
  const t0 = Date.now();
  $("chatInput").value = "";
  resizeComposer();
  workspace.draft = q;
  selectReader("summary");
  hideError();
  const qEl = document.createElement("div");
  qEl.className = "chat-q";
  qEl.textContent = attachments.length ? `${q}  📎 ${attachments.map((a) => a.name).join(", ")}` : q;
  const aEl = document.createElement("div");
  aEl.className = "chat-a markdown";
  $("thread").append(qEl, aEl);
  $("out").scrollTop = $("out").scrollHeight;
  setBusy(true);
  setPhase("Preparing question…");
  const controller = aborter = new AbortController();
  const includedFiles = [];
  try {
    workspace.id ||= crypto.randomUUID();
    if (workspace.sources.length && !workspace.sources.some(s => s.included !== false) && !attachments.length) throw new Error("Include a source or attach material before asking this question.");
    if (!workspace.sources.length && !attachments.length && !chatMessages.length) {
      const tab = await currentTab();
      controller.signal.throwIfAborted();
      if (!tab) throw new Error("Open a page or attach a source first.");
      workspace.sources.push({ id: crypto.randomUUID(), ref: "S1", tabId: tab.id, title: tab.title, url: tab.url,
        kind: $("inputMode").value === "visual" ? "capture" : "article", text: "", status: "queued" });
    }
    const queue = workspace.sources.filter(s => s.included !== false && !["ready", "loaded", "context"].includes(s.status));
    if (queue.length) {
      setPhase("Reading sources…");
      await Promise.all(Array.from({ length: Math.min(queue.length, Number(cfg.concurrency) || 3) }, async () => {
        while (queue.length) {
          controller.signal.throwIfAborted();
          const source = queue.shift(); source.status = "reading";
          try { await prepareSource(source, controller.signal); source.status = "loaded"; source.error = ""; }
          catch (e) { source.status = controller.signal.aborted ? "stopped" : "error"; source.error = e.message; throw e; }
        }
      }));
      controller.signal.throwIfAborted();
    }
    conversationSource = workspace.sources[0] || null;
    if ([...workspace.sources.filter(s => s.included !== false), ...attachments].some(s => s.pdfBlob && !s.text && !s.pageImages?.length)) throw new Error(PDF_IMAGE_HINT);
    if (conversationSource && !workspace.multi) showTarget(conversationSource);
    $("emptyState").hidden = true;
    await saveConversation();
    controller.signal.throwIfAborted();
    let content = q;
    if (attachments.length) {
      const budget = Number(cfg.maxChars) || DEFAULTS.maxChars;
      let used = 0;
      for (const a of attachments) {
        const ref = "S" + ((workspace.nextRef || workspace.sources.length) + includedFiles.length + 1);
        const part = sourceBody({ ...a, ref }, Math.max(0, budget - used));
        used += part.length;
        const note = contentNote(a, part.length);
        includedFiles.push({ ...a, id: crypto.randomUUID(), ref, title: a.name, kind: a.kind || "file", status: "context", usedChars: part.length });
        content += `\n\n--- attached file [${ref}]: ${a.name}${note ? " (truncated: " + note + ")" : ""} ---\n${part}`;
      }
    }
    let messages = workspace.sources.length ? sourceContext().messages : chatMessages.length ? chatMessages : sourceContext([]).messages, capture;
    if ($("refreshCapture").checked && !workspace.multi && conversationSource?.kind === "capture") {
      setPhase("Refreshing page image…");
      capture = await recaptureSource(conversationSource, controller.signal);
      controller.signal.throwIfAborted();
      messages = sourceContext(workspace.sources.map(s => s === conversationSource ? { ...s, ...capture } : s)).messages;
      qEl.textContent += " · Page refreshed " + new Date(capture.image.capturedAt).toLocaleTimeString();
    }
    if (workspace.sources.some(s => s.compare && !(s === conversationSource && capture ? capture.previous : s.previous)?.image)) throw new Error("Recapture this source before comparing snapshots.");
    content = withImages(content, includedFiles);
    messages = messages.concat({ role: "user", content });
    setPhase("Waiting for model…");
    const answer = await streamChat(messages, 5000, aEl, controller.signal, setPhase, undefined, t0);
    controller.signal.throwIfAborted();
    chatMessages = messages.concat({ role: "assistant", content: answer });
    if (capture) Object.assign(conversationSource, capture, { usedChars: Math.min(capture.text.length, Number(cfg.maxChars) || DEFAULTS.maxChars) });
    copyLog.push("**Q: " + qEl.textContent + "**", answer);
    conversationTurns.push({ question: qEl.textContent, content, answer });
    workspace.nextRef = (workspace.nextRef || workspace.sources.length) + includedFiles.length;
    workspace.sources.push(...includedFiles);
    renderInto(aEl, answer);
    workspace.sources.forEach(s => { s.compare = false; });
    conversationSource ||= workspace.sources[0];
    $("btnCopy").hidden = $("btnExport").hidden = false;
    renderSources();
    const copy = document.createElement("button");
    copy.className = "ghost answer-copy";
    copy.textContent = "Copy answer";
    copy.addEventListener("click", () => copyText(answer, copy));
    aEl.after(copy);
    attachments = [];
    workspace.draft = $("chatInput").value;
    renderAttachments();
    $("stats").textContent = `${answer.length.toLocaleString()} chars · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${cfg.model}`;
    await saveConversation();
  } catch (e) {
    if (aborter !== controller) return;
    qEl.remove();
    aEl.remove();
    $("chatInput").value = q;
    resizeComposer();
    if (e.name !== "AbortError") showError(String(e.message || e));
  } finally {
    if (aborter === controller) {
      aborter = null;
      setBusy(false);
    }
  }
}

// ---------- UI glue ----------
function showView(which) {
  if (which !== "main" && !$("viewMain").hidden) returnFocus = document.activeElement;
  $("viewMain").hidden = which !== "main";
  $("viewSettings").hidden = which !== "settings";
  $("viewHistory").hidden = which !== "history";
  if (which === "settings") { renderServers(); $("btnBack").focus(); }
  else if (which === "history") { renderHistory(); $("historySearch").focus(); }
  else if (returnFocus?.isConnected && returnFocus.checkVisibility()) returnFocus.focus();
}
function showError(msg) {
  $("err").textContent = msg;
  $("err").hidden = false;
}
function hideError() { $("err").hidden = true; }

function renderChip() {
  $("modelName").textContent = cfg.model ? cfg.model.split("/").pop() : "Choose a model";
  $("chip").title = cfg.endpoint ? `${cfg.endpoint} · ${cfg.model}` : "click to configure";
  $("connectionStatus").textContent = cfg.endpoint ? `Selected: ${cfg.endpoint} · ${cfg.model}` : "Choose a server and model.";
}

function resizeComposer() {
  const input = $("chatInput");
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
}

function showTarget(c) {
  $("target").textContent = c.title || c.url || "";
  $("target").title = c.url || "";
}

async function refreshTarget() {
  try {
    const tab = activeTab = await currentTab();
    if (!tab) return;
    if (workspace.sources.length) {
      const pdfUrl = getPdfUrl(tab.url).split("#")[0];
      $("newPage").hidden = workspace.sources.some(s => s.url === tab.url || (pdfUrl && getPdfUrl(s.url).split("#")[0] === pdfUrl));
      return;
    }
    const kind = isYT(tab.url) ? "video" : "article";
    showTarget({ kind, title: tab.title, url: tab.url });
  } catch { /* ignore */ }
}

function bindSettings() {
  renderProfile();
  $("contextTokens").addEventListener("change", () => saveCfg({ contextTokens: Math.max(1024, Number($("contextTokens").value) || DEFAULTS.contextTokens) }));
  $("btnVisionCheck").addEventListener("click", checkVision);
  $("hosts").value = cfg.host;
  $("apiKey").value = cfg.apiKey;
  $("outLang").value = cfg.language;
  $("capLang").value = cfg.captionLang;
  $("maxChars").value = cfg.maxChars;
  $("pdfMaxPages").value = cfg.pdfMaxPages;
  $("temp").value = cfg.temperature;
  $("custom").value = cfg.custom;
  $("length").value = cfg.length;
  $("rememberHistory").checked = cfg.rememberHistory;
  $("rememberHistory").addEventListener("change", () => saveCfg({ rememberHistory: $("rememberHistory").checked }));
  $("concurrency").value = cfg.concurrency;
  $("workspaceChars").value = cfg.workspaceChars;
  $("concurrency").addEventListener("change", () => saveCfg({ concurrency: Math.max(1, Math.min(4, Number($("concurrency").value))) }));
  $("workspaceChars").addEventListener("change", () => {
    saveCfg({ workspaceChars: Math.max(2000, Number($("workspaceChars").value) || DEFAULTS.workspaceChars) });
    if (workspace.multi) renderWorkspace();
  });
  $("btnScan").addEventListener("click", scan);
  $("modelFilter").addEventListener("input", renderServers);
  $("btnCheck").addEventListener("click", async () => {
    if (!cfg.endpoint) { $("connectionStatus").textContent = "Find models and select one first."; return; }
    $("btnCheck").disabled = true;
    $("connectionStatus").textContent = "Checking…";
    const found = await probe(cfg.endpoint);
    $("connectionStatus").textContent = found?.models.some(m => m.id === cfg.model) ? "Connected · selected model is available" : found ? "Server reached · selected model is no longer listed. Find models again." : "Cannot reach the server. Check the host, API key and server.";
    $("btnCheck").disabled = false;
  });
  $("hosts").addEventListener("change", () => saveCfg({ host: $("hosts").value }));
  $("apiKey").addEventListener("change", () => saveCfg({ apiKey: $("apiKey").value.trim() }));
  $("outLang").addEventListener("change", () => saveCfg({ language: $("outLang").value.trim() || "English" }));
  $("capLang").addEventListener("change", () => saveCfg({ captionLang: $("capLang").value.trim().toLowerCase() || "en" }));
  $("maxChars").addEventListener("change", () => {
    saveCfg({ maxChars: Math.max(2000, Number($("maxChars").value) || DEFAULTS.maxChars) });
    renderAttachments();
  });
  $("pdfMaxPages").addEventListener("change", () => saveCfg({ pdfMaxPages: Math.max(0, Math.floor(Number($("pdfMaxPages").value) || 0)) }));
  $("temp").addEventListener("change", () => saveCfg({ temperature: $("temp").value.trim() }));
  $("custom").addEventListener("change", () => saveCfg({ custom: $("custom").value }));
  $("length").addEventListener("change", () => saveCfg({ length: $("length").value }));
}

async function init() {
  await loadCfg();
  renderChip();
  bindSettings();
  renderServers();
  refreshTarget();
  $("btnGo").addEventListener("click", () => workspace.multi ? runWorkspace() : summarize($("inputMode").value, conversationSource?.tabId));
  $("btnNewPage").addEventListener("click", () => summarize($("inputMode").value, activeTab?.id));
  $("inputMode").addEventListener("change", () => { $("visionHint").hidden = $("inputMode").value !== "visual"; });
  $("btnCapture").addEventListener("click", async () => {
    if (aborter) return;
    const owner = workspace, controller = aborter = new AbortController();
    hideError(); setBusy(true); setPhase("Capturing visible page…");
    try {
      const source = await capturePage(null, controller.signal);
      controller.signal.throwIfAborted();
      if (workspace !== owner) return;
      workspace.id ||= crypto.randomUUID(); workspace.multi = true; workspace.nextRef ||= workspace.sources.length;
      workspace.sources.push({ ...source, id: crypto.randomUUID(), ref: "S" + ++workspace.nextRef, status: "queued" });
      renderWorkspace(); selectReader("sources");
      await saveConversation();
    } catch (e) { if (workspace === owner && e.name !== "AbortError") showError(e.message); }
    finally { if (aborter === controller) { aborter = null; setBusy(false); } }
  });
  $("btnStop").addEventListener("click", () => aborter && aborter.abort());
  $("btnCopy").addEventListener("click", () => copyText(copyLog.join("\n\n"), $("btnCopy")));
  $("copySummary").addEventListener("click", () => copyText(copyLog[0], $("copySummary")));
  $("btnExport").addEventListener("click", exportConversation);
  $("btnAddSources").addEventListener("click", () => { selectReader("sources"); $("tabSources").focus(); });
  $("btnCurrentTab").addEventListener("click", async () => {
    try { const tab = await currentTab(); if (tab) await addTabSources([tab]); }
    catch (e) { showError(e.message); }
  });
  $("btnTabs").addEventListener("click", async () => {
    try {
      const sourceWindow = EXPANDED ? (await currentTab())?.windowId : null;
      const tabs = await chrome.tabs.query(sourceWindow == null ? { currentWindow: true } : { windowId: sourceWindow });
      $("tabChoices").textContent = "";
      for (const tab of tabs.filter(t => !isRestricted(t.url) && !workspace.sources.some(s => s.url === t.url))) {
        const label = document.createElement("label"), check = document.createElement("input"), name = document.createElement("span");
        check.type = "checkbox"; check.value = tab.id;
        name.textContent = tab.title || tab.url;
        label.append(check, name);
        $("tabChoices").appendChild(label);
      }
      $("tabPicker").hidden = false;
      $("tabPicker").scrollIntoView({ block: "start" });
    } catch (e) { showError(e.message); }
  });
  $("btnAddTabs").addEventListener("click", async () => {
    try {
      const selected = [...$("tabChoices").querySelectorAll("input:checked")].map(x => Number(x.value));
      await addTabSources(await Promise.all(selected.map(id => chrome.tabs.get(id))));
      $("tabPicker").hidden = true;
    } catch (e) { showError(e.message); }
  });
  $("btnSourceFiles").addEventListener("click", () => $("workspaceFiles").click());
  $("workspaceFiles").addEventListener("change", () => {
    if (!aborter) {
      workspace.id ||= crypto.randomUUID(); workspace.multi = true;
      workspace.nextRef ||= workspace.sources.length;
      for (const file of $("workspaceFiles").files) workspace.sources.push({ id: crypto.randomUUID(), ref: "S" + ++workspace.nextRef, title: file.name, kind: "file", file, text: "", status: "queued" });
      renderWorkspace(); selectReader("sources");
      saveConversation();
    }
    $("workspaceFiles").value = "";
  });
  $("sourceSelect").addEventListener("change", () => { citedStatement = ""; $("sourceSearch").value = ""; renderSources(); });
  $("pdfPageSelect").addEventListener("change", () => {
    const source = workspace.sources.find(s => s.id === $("sourceSelect").value) || workspace.sources[0];
    if (source) { source.pageView = Number($("pdfPageSelect").value); renderSources(); }
  });
  $("btnFocusArea").addEventListener("click", openFocusArea);
  $("btnNewWorkspace").addEventListener("click", () => { saveConversation(); newWorkspace(); });
  $("btnExpand").addEventListener("click", () => openExpandedWorkspace());
  $("btnOpenTab").addEventListener("click", () => openExpandedWorkspace("tab"));
  $("workspaceMenu").addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    const button = $("btnWorkspaceMenu").getBoundingClientRect();
    $("workspaceMenu").style.top = button.bottom + 8 + "px";
    $("workspaceMenu").style.right = Math.max(12, window.innerWidth - button.right) + "px";
  });
  $("contextInfo").addEventListener("click", () => { selectReader("sources"); $("sourceList").scrollIntoView({ block: "start" }); });
  $("sourceSearch").addEventListener("input", () => { citedStatement = ""; findEvidence(); });
  $("sourceSearch").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); findEvidence(true); } });
  $("btnFindEvidence").addEventListener("click", () => findEvidence(true));
  $("btnOpenEvidence").addEventListener("click", openEvidencePage);
  $("btnHistory").addEventListener("click", () => showView("history"));
  $("workspaceName").addEventListener("input", () => { workspace.name = $("workspaceName").value; saveConversation(); });
  $("btnExportWorkspace").addEventListener("click", exportWorkspace);
  $("btnImportWorkspace").addEventListener("click", () => $("workspaceImport").click());
  $("workspaceImport").addEventListener("change", async () => {
    const file = $("workspaceImport").files[0]; $("workspaceImport").value = "";
    if (file) try { await importWorkspace(await file.text()); } catch (e) { showError("Could not import workspace: " + e.message); }
  });
  $("btnHistoryBack").addEventListener("click", () => showView("main"));
  $("historySearch").addEventListener("input", renderHistory);
  for (const [id, which] of [["tabSummary", "summary"], ["tabSources", "sources"]]) $(id).addEventListener("click", () => selectReader(which));
  $("readerTabs").addEventListener("keydown", e => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      const sources = e.key === "End" || (e.key !== "Home" && $("sourceView").hidden);
      selectReader(sources ? "sources" : "summary");
      $(sources ? "tabSources" : "tabSummary").focus();
    }
  });
  $("jumpLatest").addEventListener("click", () => { $("out").scrollTop = $("out").scrollHeight; $("jumpLatest").hidden = true; });
  $("out").addEventListener("scroll", () => { if ($("out").scrollHeight - $("out").scrollTop - $("out").clientHeight < 80) $("jumpLatest").hidden = true; });
  $("btnSend").addEventListener("click", sendFollowUp);
  $("snapshotSelect").addEventListener("change", () => {
    const source = workspace.sources.find(s => s.id === $("sourceSelect").value) || workspace.sources[0];
    if (source) { source.snapshotView = $("snapshotSelect").value; renderSources(); }
  });
  $("refreshCapture").addEventListener("change", renderSources);
  $("compareCapture").addEventListener("change", () => { if (conversationSource) conversationSource.compare = $("compareCapture").checked; updateContextInfo(); });
  $("chatInput").addEventListener("input", () => {
    resizeComposer();
    workspace.draft = $("chatInput").value; clearTimeout(draftTimer); draftTimer = setTimeout(saveConversation, 300);
  });
  window.addEventListener("resize", resizeComposer);
  $("chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendFollowUp(); }
  });
  $("chatInput").addEventListener("paste", e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  $("btnAttach").addEventListener("click", () => $("filePick").click());
  $("filePick").addEventListener("change", () => { addFiles($("filePick").files); $("filePick").value = ""; });
  document.body.addEventListener("dragover", (e) => { if (!$("chatRow").hidden) e.preventDefault(); });
  document.body.addEventListener("drop", (e) => {
    if (!$("chatRow").hidden && e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); }
  });
  $("gear").addEventListener("click", () => showView("settings"));
  $("chip").addEventListener("click", () => showView("settings"));
  $("btnBack").addEventListener("click", () => showView("main"));
  chrome.tabs.onActivated.addListener(refreshTarget);
  chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === "complete") refreshTarget(); });
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg?.cmd === "receiveWorkspace" && pendingHandoff?.token === msg.token && sender.url?.startsWith(chrome.runtime.getURL("panel.html"))) {
      respond(pendingHandoff.data); pendingHandoff = null; newWorkspace(false); $("stats").textContent = "Workspace moved to its new view."; return;
    }
    if (msg?.cmd === "summarize") { showView("main"); summarize(msg.mode, msg.tabId); }
  });
  if (EXPANDED) {
    document.body.classList.add("expanded");
    $("visionHint").textContent = "Captures the source page, opening it briefly when needed. Requires a model that accepts images.";
    window.addEventListener("resize", () => selectReader($("tabSources").getAttribute("aria-selected") === "true" ? "sources" : "summary"));
    selectReader("summary");
  }
  updateContextInfo();
  // action queued by background before the panel finished loading
  const { pending } = await chrome.storage.session.get("pending");
  const handoff = new URL(location.href).searchParams.get("handoff");
  if (handoff) {
    try {
      const data = await chrome.runtime.sendMessage({ cmd: "receiveWorkspace", token: handoff });
      if (!data) throw new Error("The original panel is no longer available. Reopen the saved workspace from History.");
      const entry = await portableValue(data, true); await restoreConversation(entry.id, entry);
      history.replaceState(null, "", chrome.runtime.getURL("panel.html") + "?expanded=1");
    } catch (e) { showError("Could not restore workspace: " + e.message); }
  } else if (pending && Date.now() - pending.t < 15000) {
    await chrome.storage.session.remove("pending");
    summarize(pending.mode, pending.tabId);
  } else if (cfg.rememberHistory) {
    const { lastWorkspaceId } = await chrome.storage.local.get({ lastWorkspaceId: "" });
    if (lastWorkspaceId) await restoreConversation(lastWorkspaceId);
  }
}

init();
