"use strict";

const PROFILE_FIELDS = { concurrency: "concurrency", maxChars: "maxChars", workspaceChars: "workspaceChars", pdfMaxPages: "pdfMaxPages", temp: "temperature" };
let visionProbe;

// the selected model's profile fields live flat on cfg; every other target reads its saved profile
const profileOf = t => ({ ...cfg.profiles[targetKey(t)], ...(cfg.selection && targetKey(t) === targetKey(cfg.selection) ? Object.fromEntries(Object.values(PROFILE_FIELDS).map(k => [k, cfg[k]])) : {}) });

const saveProfile = (t, patch) => saveCfg({ profiles: { ...cfg.profiles, [targetKey(t)]: { ...cfg.profiles[targetKey(t)], ...patch } } });

function profilePatch(patch) {
  const profiles = { ...(patch.profiles ?? cfg.profiles) }, values = Object.values(PROFILE_FIELDS);
  const next = patch.selection === undefined ? cfg.selection : patch.selection;
  const current = cfg.selection && targetKey(cfg.selection), nextKey = next && targetKey(next);
  if (current) profiles[current] = { ...profiles[current], ...Object.fromEntries(values.map(k => [k, cfg[k]])) };
  if (current !== nextKey) {
    // a field the next model never saved starts from the defaults, or, when no model was selected, from what was set meanwhile
    const saved = Object.fromEntries(values.filter(k => profiles[nextKey]?.[k] !== undefined).map(k => [k, profiles[nextKey][k]]));
    patch = { ...Object.fromEntries(values.map(k => [k, current ? DEFAULTS[k] : cfg[k]])), ...saved, ...patch };
  }
  if (nextKey) profiles[nextKey] = { ...profiles[nextKey], ...Object.fromEntries(values.map(k => [k, patch[k] ?? cfg[k]])) };
  // a context window is saved only when the user types one (modelInfo then prefers it to what discovery found); null removes it and the server's number counts again
  if ("contextTokens" in patch) {
    const { contextTokens, ...rest } = patch;
    patch = rest;
    if (nextKey) {
      profiles[nextKey] = { ...profiles[nextKey], contextTokens };
      if (contextTokens == null) delete profiles[nextKey].contextTokens;
    }
  }
  return { ...patch, profiles };
}

function renderProfile() {
  for (const [id, key] of Object.entries(PROFILE_FIELDS)) $(id).value = cfg[key];
  const conn = connectionOf(cfg.selection?.connectionId), ctx = cfg.selection && contextWindow(cfg.selection);
  $("contextTokens").value = ctx ? ctx.tokens : "";
  $("contextTokens").disabled = !ctx;
  $("contextOrigin").textContent = ctx ? { user: "Set by you.", server: "Reported by the server.", seen: "Last reported by the server.", assumed: "Assumed minimum: the server does not report one." }[ctx.origin] : "";
  $("btnContextReset").hidden = ctx?.origin !== "user";
  $("contextFallback").value = cfg.contextFallback;
  $("stallSeconds").value = (cfg.selection && profileOf(cfg.selection).stallSeconds) || "";
  $("keepReasoning").checked = cfg.keepReasoning;
  $("profileInfo").textContent = conn ? "Settings for " + cfg.model + " at " + conn.name : "Select a model to save its settings separately.";
  const check = cfg.selection && cfg.profiles?.[targetKey(cfg.selection)]?.visionCheck;
  $("visionStatus").textContent = check ? `${check.passed ? "Passed" : "Not confirmed"} · ${new Date(check.at).toLocaleString()}${check.note ? " · " + check.note : ""}` : "Not checked. Model names do not confirm image support.";
  renderReasoning();
  updateContextInfo();
}

// "1,234 input · 56 output tokens · $0.0021" for a request's usage, empty when the server did not count
const usageSummary = u => u.input != null && u.output != null ? `${u.input.toLocaleString()} input · ${u.output.toLocaleString()} output tokens${u.cost != null ? ` · $${u.cost >= 0.01 ? u.cost.toFixed(2) : u.cost.toPrecision(2)}` : ""}` : "";

function renderUsage() {
  const last = workspace.lastUsage;
  $("tokenStats").textContent = last && usageSummary(last) ? "Server: " + usageSummary(last) : "";
  $("tokenStats").hidden = !$("tokenStats").textContent;
  $("usageInfo").textContent = last ? `${last.model} · Last completed request: ${$("tokenStats").textContent || "the server did not report token usage."}` : "Token usage appears here when the server reports it.";
  const timing = last?.timing;
  $("timingInfo").hidden = !timing || ![timing.preparationMs, timing.firstTokenMs, timing.firstAnswerMs, timing.totalMs].every(n => Number.isFinite(n) && n >= 0);
  $("timingInfo").textContent = $("timingInfo").hidden ? "" : `Preparation ${(timing.preparationMs / 1000).toFixed(1)}s · request to first token ${(timing.firstTokenMs / 1000).toFixed(1)}s · request to first answer ${(timing.firstAnswerMs / 1000).toFixed(1)}s · total ${(timing.totalMs / 1000).toFixed(1)}s. The first-token wait includes transfer, server queueing and prompt processing; reasoning counts as a token. First answer is the start of visible answer text.`;
  const chars = messageChars(sourceContext().messages) + Math.min(Number(cfg.maxChars) || DEFAULTS.maxChars, attachments.reduce((n, a) => n + a.text.length, 0)) + $("chatInput").value.length;
  const cpt = charsPerToken(), estimate = Math.ceil(chars / cpt), capacity = cfg.contextTokens, measured = cfg.selection && profileOf(cfg.selection).charsPerToken;
  $("contextEstimate").textContent = `Estimate: ~${estimate.toLocaleString()} text tokens (characters ÷ ${cpt.toFixed(1)}, ${measured ? "measured on this model" : "assumed until a request is measured"}). ` +
    `Configured capacity: ${capacity.toLocaleString()} tokens, which leaves room for about ${questionChars($("chatInput").value, attachments).toLocaleString()} characters of source text beside the answer and reasoning. Image tokens, chat formatting and generation are additional.` +
    (estimate + reasoningHeadroom(cfg.selection) + answerTokens() > capacity ? " This estimate leaves insufficient room for the answer and reasoning; adjust the profile or source selection." : "") +
    (workspace.sources.some(s => s.status === "queued" || s.status === "reading") ? " Unread sources are not yet counted." : "");
}

async function checkVision() {
  if (visionProbe) { visionProbe.abort(); return; }
  if (aborter || !cfg.selection) { $("visionStatus").textContent = "Select a model and finish the current request first."; return; }
  const key = targetKey(cfg.selection), controller = visionProbe = aborter = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("The image check timed out.", "TimeoutError")), 120000);
  setBusy(true); $("btnVisionCheck").textContent = "Cancel image check"; $("visionStatus").textContent = "Reading a random code from a small image…";
  let result;
  try {
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
    const canvas = document.createElement("canvas"); canvas.width = 360; canvas.height = 100;
    const ctx = canvas.getContext("2d"); ctx.fillStyle = "white"; ctx.fillRect(0, 0, 360, 100); ctx.fillStyle = "black"; ctx.font = "bold 60px monospace"; ctx.fillText(code, 60, 72);
    const messages = [{ role: "user", content: withImages("Read the six-digit code in this image. Reply with only the code.", [{ title: "Image reading check", image: { url: canvas.toDataURL("image/png"), width: 360, height: 100 } }]) }];
    let answer = "";
    for await (const part of chatStream({ messages, max_tokens: 1024 }, controller.signal, { noFallback: true })) { controller.signal.throwIfAborted(); if (part.c) answer += part.c; }
    controller.signal.throwIfAborted();
    result = { passed: answer.trim() === code, at: new Date().toISOString(), note: answer.trim() === code ? "Read the code correctly. This checks one small image." : "The response did not match the image. Image support or reading accuracy is unconfirmed." };
  } catch (e) { if (e.name !== "AbortError") result = { passed: false, at: new Date().toISOString(), note: e.message }; }
  finally {
    clearTimeout(timer); visionProbe = null;
    if (aborter === controller) { aborter = null; setBusy(false); }
    $("btnVisionCheck").textContent = "Check image reading";
  }
  if (result) await saveProfile(cfg.selection, { visionCheck: result });
  else $("visionStatus").textContent = "Image check cancelled. Previous result unchanged.";
}
