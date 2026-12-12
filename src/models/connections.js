"use strict";

// ---------- connections ----------
// A connection is one place requests can go. kind: "local" (a server found by discovery), "openai" (any hosted
// OpenAI-compatible API, with a preset), "openrouter", "zai". API keys live in `secrets`, keyed by connection id, never on the
// connection or in cfg. Model lists are cached in cfg.catalogs[connectionId] = { at, models, seen } (catalogWith).
const COMMON_PORTS = [8000, 30000, 1234, 11434, 8080, 5000];
const targetKey = t => JSON.stringify([t.connectionId, t.model]);
const connectionOf = id => cfg.connections.find(c => c.id === id);
const modelsOf = id => cfg.catalogs[id]?.models || [];
const catalogEntry = t => modelsOf(t.connectionId).find(m => m.id === t.model);
// The error that kept settings.js from reading the secrets. A request that would send a key then fails with it rather than go
// without one, unless the key is optional: a server found by discovery, or a speech or transcription server on this machine or
// network (media.js, voice.js), may need none and is asked without it.
let secretsError = null;
const secretOf = (id, optional = connectionOf(id)?.kind === "local") => { if (secretsError && !optional) throw secretsError; return secrets[id]?.apiKey || ""; };
const bearer = key => key ? { Authorization: "Bearer " + key } : {};
// JSON.stringify's replacer for a request to a model. Text is cut by counting UTF-16 code units, and a cut can leave the first half
// of an emoji or of a rare character at its end (a lone surrogate), which is no character: RFC 8259 section 8.2 calls what a
// receiver does with one unpredictable. It is sent as U+FFFD, one code unit too, so the count of what was sent stays right.
const wellFormed = (key, value) => typeof value === "string" ? value.toWellFormed() : value;
// A server's error text with every saved key and token taken out: a server may echo the request's headers, and the text is shown.
// The key of the connection the request went to (id) goes whatever its length, the others from 8 characters on; longest first, so
// that no part of a longer one is left
const redactSecrets = (text, id) => Object.entries(secrets).flatMap(([owner, s]) => [s?.apiKey, s?.access, s?.refresh].filter(value => value && (owner === id || value.length >= 8)))
  .sort((a, b) => b.length - a.length).reduce((out, value) => out.split(value).join("[key]"), text);
// each base answered GET /models with 401 or 403 on 2026-11-30 (Gemini's once a key is sent); the OpenAI API wants max_completion_tokens
const OPENAI_PRESETS = {
  openai: { name: "OpenAI", base: "https://api.openai.com/v1", maxField: "max_completion_tokens" },
  gemini: { name: "Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai" },
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com" },
  groq: { name: "Groq", base: "https://api.groq.com/openai/v1" },
  mistral: { name: "Mistral", base: "https://api.mistral.ai/v1" },
  xai: { name: "xAI", base: "https://api.x.ai/v1" },
  together: { name: "Together", base: "https://api.together.xyz/v1" },
  fireworks: { name: "Fireworks", base: "https://api.fireworks.ai/inference/v1" },
  cerebras: { name: "Cerebras", base: "https://api.cerebras.ai/v1" },
};

// FNV-1a: ids derive from kind and address, so panels that migrate at the same moment agree
const fnv = s => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return (h >>> 0).toString(16).padStart(8, "0"); };
function newConnection(kind, base, extra = {}) {
  return { id: `${kind}-${fnv(kind + base)}`, kind, name: new URL(base).host, base, ...extra };
}

// loopback, RFC 1918 (10/8, 172.16/12, 192.168/16), RFC 6598 (100.64/10), IPv6 loopback/ULA/link-local, .local, .ts.net, single-label names
function isLocalBase(base) {
  const host = new URL(base).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host.includes(":")) return host === "::1" || /^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host);
  const v4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return !host.includes(".") || host.endsWith(".local") || host.endsWith(".ts.net");
}

// Choosing a model also puts it first in the recent list (eight kept)
async function selectModel(connectionId, model) {
  const t = { connectionId, model };
  await saveCfg({ selection: t, recents: [t, ...cfg.recents.filter(r => targetKey(r) !== targetKey(t))].slice(0, 8) });
  ensureLevels(cfg.selection);
}

const toggleFavorite = t => saveCfg({ favorites: cfg.favorites.some(f => targetKey(f) === targetKey(t)) ? cfg.favorites.filter(f => targetKey(f) !== targetKey(t)) : [...cfg.favorites, t] });

// "model" for a server on this machine or network; a hosted answer names the connection and, for OpenRouter, the provider;
// an answer from a saved fallback says which model failed and why
function viaLabel(via) {
  const label = via.local ? via.model : `${via.model} · ${[connectionOf(via.connectionId)?.name, via.provider].filter(Boolean).join(" via ")} · cloud`;
  return via.fallback ? `${label} · fallback: ${via.fallback.from.model} failed (${via.fallback.reason})` : label;
}

// Saved models (the selection and the fallbacks) of a hosted connection that rotated away: missing from its list, or past the
// date the provider retires them. Each comes with a model to use in its place: on OpenRouter the free-or-paid model of the same
// kind with the largest context; elsewhere the successor the provider names, else the first listed model of the same line (the
// line of the saved model, or the one of the list's lines that its id names once it has left the list), else the first listed
// model. A model the provider keeps out of its own picker is never the one offered. The list of a server on this machine or network,
// found or added by hand, changes with what it has loaded, so Check connection says that instead.
function modelIssues() {
  const now = new Date().toISOString(), issues = [];
  for (const target of [cfg.selection, ...cfg.fallbacks].filter(Boolean)) {
    const conn = connectionOf(target.connectionId), models = modelsOf(target.connectionId), entry = models.find(m => m.id === target.model);
    if (!conn || conn.kind === "local" || isLocalBase(conn.base) || !models.length || (entry && !(entry.expires <= now))) continue;
    const free = target.model.endsWith(":free") || !!entry?.free, live = models.filter(m => m.id !== target.model && !(m.expires <= now)), offered = live.filter(m => !m.unlisted);
    const best = conn.kind === "openrouter" ? live.filter(m => !!m.free === free).sort((a, b) => (b.ctx || 0) - (a.ctx || 0))[0]
      : offered.find(m => m.id === entry?.successor) || offered.find(m => m.line && (entry ? m.line === entry.line : target.model.includes(m.line))) || offered[0];
    issues.push({ target, why: entry ? `retired on ${entry.expires.slice(0, 10)}` : "no longer listed", replacement: best && { connectionId: conn.id, model: best.id } });
  }
  return issues;
}

// A connection's model list as stored: { at, models, seen }. seen keeps the last window each model reported, so a server
// that is offline, or stops reporting one, still has a number. at defaults to now (a refresh); the 0.9.3 upgrade passes 0.
const catalogWith = (id, models, at = Date.now()) => ({ at, models, seen: { ...cfg.catalogs[id]?.seen, ...Object.fromEntries(models.filter(m => m.ctx > 0).map(m => [m.id, m.ctx])) } });

// A model's context window and where the number comes from: the user's own number, else what its server or catalog
// reports now, else the last window it reported, else the assumed minimum (cfg.contextFallback, 262,144 by default)
function contextWindow(t) {
  const catalog = cfg.catalogs[t.connectionId], typed = cfg.profiles[targetKey(t)]?.contextTokens;
  const now = catalog?.offline ? null : catalogEntry(t)?.ctx, seen = catalog?.seen?.[t.model];
  return typed ? { tokens: typed, origin: "user" } : now ? { tokens: now, origin: "server" } : seen ? { tokens: seen, origin: "seen" } : { tokens: Number(cfg.contextFallback) || CONTEXT_FLOOR, origin: "assumed" };
}

// What is known about a model. A value the user set in its profile wins over what discovery found.
// consumed by: the switcher's badges (connections-ui.js renderMenu); contextTokens is the window the budgets read as cfg.contextTokens
function modelInfo(t = cfg.selection) {
  const entry = catalogEntry(t), p = profileOf(t), r = entry?.reasoning, info = levelInfo(t);
  return {
    contextTokens: contextWindow(t).tokens,
    vision: p.visionCheck ? p.visionCheck.passed : entry?.vision ?? null,
    thinking: r ? (r.mandatory ? "always" : "toggle") : r === null ? "none" : info.off || info.levels.length ? "toggle" : null,
    local: !!connectionOf(t.connectionId) && isLocalBase(connectionOf(t.connectionId).base),
    free: !!entry?.free,
  };
}

// OpenRouter catalog entries KW lists: chat models whose output is text only (the Lyria music models list audio too) and that have a
// chat endpoint (:batch variants do not). Free: the :free variant, or zero prompt and completion price (openrouter/free, the router).
const orChatModel = m => m.architecture?.output_modalities?.join() === "text" && m.endpoints?.includes("/api/v1/chat/completions");
const orFreeModel = m => m.id.endsWith(":free") || (m.pricing?.prompt === "0" && m.pricing?.completion === "0");

// connection kind -> async conn => models, for APIs that list their models their own way (llm-anthropic.js, codex-sub.js)
const MODEL_LISTS = {};

// The models of a hosted connection, or null when they cannot be read. Prices are USD per million tokens.
async function listModels(conn) {
  if (MODEL_LISTS[conn.kind]) return MODEL_LISTS[conn.kind](conn);
  const key = secretOf(conn.id);
  const j = await fetchJson(conn.base + "/models", { headers: bearer(key), ms: 20000 });
  if (!Array.isArray(j?.data)) return null;
  // Z.AI lists ids and release dates: all of them are offered, newest first, each with its generation's facts
  if (conn.kind === "zai") return j.data.sort((a, b) => (b.created || 0) - (a.created || 0)).map(m => {
    const [major, minor = 0] = (m.id.match(/^glm-(\d+)(?:\.(\d+))?/) || []).slice(1).map(Number);
    const family = major > 5 || (major === 5 && minor >= 3) ? "always" : major === 5 && minor === 2 ? "effort" : major >= 4 ? "toggle" : null;
    return { id: m.id, owner: "z-ai", ctx: major >= 5 ? 1000000 : major === 4 ? 128000 : null, maxOut: major >= 5 ? 131072 : null, ...(family && { reasoning: ZAI_FAMILIES[family] }) };
  });
  if (conn.kind !== "openrouter") return j.data.map(m => ({ id: m.id, owner: m.owned_by || "", ctx: m.context_window || m.context_length || m.max_context_length || null }));
  const perMillion = price => +(Number(price) * 1e6).toPrecision(6);
  return j.data.filter(orChatModel).map(m => ({
    id: m.id, name: m.name, slug: m.canonical_slug || null, ctx: m.context_length || null, maxOut: m.top_provider?.max_completion_tokens || null,
    vision: m.architecture.input_modalities.includes("image"),
    free: orFreeModel(m),
    price: [perMillion(m.pricing?.prompt), perMillion(m.pricing?.completion)], expires: m.expiration_date || null,
    reasoning: m.reasoning ? { mandatory: !!m.reasoning.mandatory, enabled: m.reasoning.default_enabled, efforts: m.reasoning.supported_efforts, def: m.reasoning.default_effort } : null,
    ...(Array.isArray(m.supported_parameters) && { tools: m.supported_parameters.includes("tools") }), // consumed by: libtools.js libtoolsSupport
  }));
}

async function refreshModels(conn) {
  const found = conn.kind === "local" ? await discover(conn.base, secretOf(conn.id)) : { models: await listModels(conn) };
  // an unreachable server keeps its model list; offline makes its windows "last reported" until a refresh succeeds
  if (!found?.models) {
    if (cfg.catalogs[conn.id]) await saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { ...cfg.catalogs[conn.id], offline: true } } });
    return false;
  }
  // OpenRouter filters the catalog it sends with a key by the account's privacy and guardrail settings; the public one (GET
  // /models without auth, CORS-open) says how many chat models those settings hide. Information only.
  let hidden;
  if (conn.kind === "openrouter" && secretOf(conn.id)) {
    const listed = new Set(found.models.map(m => m.id)), pub = await fetchJson(conn.base + "/models", { ms: 20000 });
    const missing = Array.isArray(pub?.data) ? pub.data.filter(m => orChatModel(m) && !listed.has(m.id)) : null;
    if (missing) hidden = { count: missing.length, free: missing.filter(orFreeModel).length };
  }
  await saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { ...catalogWith(conn.id, found.models), ...(hidden && { hidden }) } }, ...(found.engine !== undefined && { connections: cfg.connections.map(c => c.id === conn.id ? { ...c, engine: found.engine } : c) }) });
  return true;
}

// One line about the key's account: OpenRouter's GET /key and /credits (docs: Limits), Z.AI's undocumented plan quota
// (unit 3 = hours, 5 = months, 6 = days; TIME_LIMIT counts web-search, reader and zread calls)
async function connectionStatusLine(conn) {
  const headers = bearer(secretOf(conn.id)), usd = n => "$" + n.toFixed(2);
  if (conn.kind === "zai") {
    const quota = (await fetchJson(new URL(conn.base).origin + "/api/monitor/usage/quota/limit", { headers }))?.data;
    if (!quota) return "Could not read the plan quota: the key was not accepted, or Z.AI is unreachable.";
    const per = l => `${l.number > 1 ? l.number + " " : ""}${{ 3: "hour", 5: "month", 6: "day" }[l.unit]}${l.number > 1 ? "s" : ""}`, tokens = quota.limits.find(l => l.type === "TOKENS_LIMIT"), tools = quota.limits.find(l => l.type === "TIME_LIMIT");
    return [`Plan ${quota.level}`, tokens && `token limit ${tokens.percentage}% used per ${per(tokens)}`, tools && `tool calls ${tools.currentValue.toLocaleString()} of ${tools.usage.toLocaleString()} used per ${per(tools)}`].filter(Boolean).join(" · ");
  }
  const [key, credits] = await Promise.all([fetchJson(conn.base + "/key", { headers }), fetchJson(conn.base + "/credits", { headers })]);
  if (!key && !credits) return "Could not read the key: it was not accepted, or the service is unreachable.";
  const k = key?.data, c = credits?.data, free = k?.free_model_daily_requests;
  return [c && `Credit left ${usd(c.total_credits - c.total_usage)}`, k?.limit != null && `key limit ${usd(k.limit_remaining)} of ${usd(k.limit)} left`, free && `${free.used} of ${free.limit} free-model requests used today`].filter(Boolean).join(" · ");
}

// Z.AI GLM generations, read from the id (glm-<major>.<minor>) since the list carries no such facts. docs.z.ai (GLM-5.3 page): 1M
// context, 128K output, thinking that cannot be disabled and reasoning_effort low, high or max (default max), which holds from 5.3
// on; OpenRouter describes glm-5.3-flashx-legal the same way. GLM-5.2 takes reasoning_effort and can disable thinking, earlier
// models can only disable it. The earlier 5.x models carry 5.3's window and output; 4.x is the low end of the documented range. A
// GLM newer than the docs describe is taken as the newest generation they do. Vision is not listed: the image check decides.
const ZAI_FAMILIES = {
  always: { mandatory: true, enabled: true, efforts: ["max", "high", "low"], def: "max" },
  effort: { mandatory: false, enabled: true, efforts: ["max", "high", "low", "none"], def: "max" },
  toggle: { mandatory: false, enabled: true },
};
// what the Add connection form offers; the Z.AI pay-as-you-go base is the one docs.z.ai shows for the general API
const HOSTED = {
  openrouter: { kind: "openrouter", name: "OpenRouter", base: "https://openrouter.ai/api/v1" },
  zai: { kind: "zai", name: "Z.AI Coding Plan", base: "https://api.z.ai/api/coding/paas/v4" },
  zaiapi: { kind: "zai", name: "Z.AI API (pay as you go)", base: "https://api.z.ai/api/paas/v4" },
  ...Object.fromEntries(Object.entries(OPENAI_PRESETS).map(([id, p]) => [id, { kind: "openai", preset: id, ...p }])),
};

// ---------- discovery ----------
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

// JSON from a URL within a deadline. Any failure (offline, non-2xx, not JSON) is null: callers treat it as "not offered". refused, when
// given, collects the URLs whose server turned the request away (401 or 403).
async function fetchJson(url, { ms = 2500, refused, ...options } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...options, signal: ctl.signal });
    if (r.status === 401 || r.status === 403) refused?.push(url);
    return r.ok ? parseJson(await r.text()) : null;
  } catch (e) {
    lastProbeErr = e;
    return null;
  } finally {
    clearTimeout(timer);
  }
}


// Each engine's identity endpoint from its own docs, checked in this order: LM Studio REST (/api/v0/models), Ollama
// (/api/version), llama.cpp server (/props), SGLang (/get_model_info), vLLM (/version). info is the matching response.
const ENGINES = [
  ["lmstudio", "/api/v0/models", j => Array.isArray(j.data) && j.data.some(m => "state" in m)],
  ["ollama", "/api/version", j => typeof j.version === "string"],
  ["llamacpp", "/props", j => "default_generation_settings" in j],
  ["sglang", "/get_model_info", j => "model_path" in j],
  ["vllm", "/version", j => typeof j.version === "string"],
];
async function detectEngine(base, key, refused) {
  const found = await Promise.all(ENGINES.map(([, path]) => fetchJson(base + path, { headers: bearer(key), ms: 2000, refused })));
  const hit = ENGINES.findIndex(([, , matches], i) => found[i] && matches(found[i]));
  return { engine: hit < 0 ? "" : ENGINES[hit][0], info: hit < 0 ? null : found[hit] };
}

// A local server's models plus what its own engine adds. LM Studio's REST list gives the context in use, image input (type vlm),
// tool use (capabilities "tool_use", LM Studio 0.3.16 changelog; v1's trained_for_tool_use) and which models are loaded (loaded
// ones first; embedding models are not chat models). llama.cpp's /props gives the running context and image support of the one
// model it serves. vLLM's /v1/models carries max_model_len.
// The server is asked without the key first, and again with it only when it turned a request away (401 or 403): a key typed for a host
// without a port goes to six ports, and what answers there without wanting one never sees it. keyed: it was asked with the key.
async function discover(base, key, sent = "") {
  const refused = [], list = await fetchJson(base + "/v1/models", { headers: bearer(sent), refused });
  const { engine, info } = list?.data?.length ? await detectEngine(base, sent, refused) : {};
  if (key && !sent && refused.length) return discover(base, key, key);
  if (!list?.data?.length) return null;
  let models = list.data.map(m => ({ id: m.id, owner: m.owned_by || "", ctx: m.max_model_len || m.context_length || null }));
  if (engine === "lmstudio") {
    const rest = new Map(info.data.map(m => [m.id, m]));
    models = models.filter(m => rest.get(m.id)?.type !== "embeddings").map(m => { const r = rest.get(m.id); return r ? { ...m, ctx: r.loaded_context_length || r.max_context_length || m.ctx, vision: r.type === "vlm", loaded: r.state === "loaded", ...(Array.isArray(r.capabilities) && { tools: r.capabilities.includes("tool_use") }) } : m; });
    models.sort((a, b) => !!b.loaded - !!a.loaded);
  } else if (engine === "llamacpp" && models.length === 1) {
    models = [{ ...models[0], ctx: info.default_generation_settings?.n_ctx || models[0].ctx, vision: !!info.modalities?.vision }];
  }
  return { base, models, engine, keyed: !!sent };
}
