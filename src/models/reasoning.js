"use strict";

// ---------- reasoning levels ----------
// A model's levels are { levels: ids from lightest to deepest, off: whether thinking can be turned off, def: the level the
// server applies when nothing is sent (or null) }. Local servers are probed, the user can pick a preset for servers that
// cannot be, and the level the user picks is saved in the model's profile.
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const UNKNOWN_EFFORT = "__kw_unknown__"; // no template names this, so its render is what unknown values fall back to
const NO_LEVELS = { levels: [], off: false, def: null };
const PRESETS = {
  glm: { levels: ["low", "high", "max"], off: true, def: null },
  qwen: { levels: ["on"], off: true, def: null },
  gptoss: { levels: ["low", "medium", "high"], off: false, def: null },
};
// tokens added to the answer limit while the model thinks, by level (measured reasoning is a third of these)
const HEADROOM = { off: 0, none: 0, minimal: 8000, low: 8000, medium: 32000, high: 32000, xhigh: 96000, max: 96000 };
const levelLabel = level => ({ xhigh: "Extra high" })[level] || level[0].toUpperCase() + level.slice(1);

// Finds the engine and the reasoning levels of a local model once; the profile keeps the answer until "Check again".
// The levels come from the chat template itself (vLLM renders it through POST /tokenize + /detokenize, llama.cpp through
// POST /apply-template): what does it render for each effort? A level counts when its render is its own, or when it shares
// the fallback render that unknown values get but the render names it ("Reasoning Effort: Max" names max, not medium).
// Values that merely collapse onto another level are dropped, so medium never shows when it means Max. Off exists when
// enable_thinking:false renders differently from the default, and the default level is the one that renders like it.
const probing = new Map(); // in-flight probes by target, so selecting a model and opening the panel do not both probe
function ensureLevels(t) {
  const conn = connectionOf(t.connectionId), key = targetKey(t);
  if (conn?.kind !== "local" || cfg.profiles[key]?.probe) return Promise.resolve();
  if (!probing.has(key)) probing.set(key, probeModel(conn, t.model).finally(() => probing.delete(key)));
  return probing.get(key);
}

async function probeModel(conn, model) {
  const t = { connectionId: conn.id, model };
  const engine = conn.engine ?? (await detectEngine(conn.base, secretOf(conn.id))).engine;
  let probe = NO_LEVELS, learned = {};
  if (engine === "ollama") {
    // Ollama docs: POST /api/show gives model_info (<architecture>.context_length), capabilities and thinking { values, default }
    const show = await fetchJson(conn.base + "/api/show", { method: "POST", headers: { "Content-Type": "application/json", ...bearer(secretOf(conn.id)) }, body: JSON.stringify({ model }) });
    const values = show?.thinking?.values ?? [], named = values.filter(v => typeof v === "string"), fallback = show?.thinking?.default;
    if (values.some(v => v !== false)) probe = { levels: named.length ? named : ["on"], off: values.includes(false), def: typeof fallback === "string" ? fallback : fallback === true ? "on" : fallback === false ? "off" : null };
    const ctx = Object.entries(show?.model_info || {}).find(([key]) => key.endsWith(".context_length"))?.[1];
    learned = { ...(ctx && { ctx }), ...(show?.capabilities && { vision: show.capabilities.includes("vision") }) };
  }
  if (engine === "lmstudio") {
    // LM Studio REST v1 (lmstudio-ai/docs 2_rest/list.md): GET /api/v1/models gives capabilities.reasoning { allowed_options
    // from off, on, low, medium, high; default }; llm-responses.js sends a chosen one through /v1/responses
    const r = (await fetchJson(conn.base + "/api/v1/models", { headers: bearer(secretOf(conn.id)) }))?.models?.find(m => m.key === model)?.capabilities?.reasoning;
    if (r) probe = { levels: ["on", "low", "medium", "high"].filter(o => r.allowed_options.includes(o)), off: r.allowed_options.includes("off"), def: r.default || null };
  }
  if (engine === "vllm" || engine === "llamacpp") {
    const headers = { "Content-Type": "application/json", ...bearer(secretOf(conn.id)) }, messages = [{ role: "user", content: "hi" }];
    const post = (path, body) => fetchJson(conn.base + path, { method: "POST", headers, body: JSON.stringify(body) });
    const render = engine === "llamacpp" ? async chat_template_kwargs => (await post("/apply-template", { messages, chat_template_kwargs }))?.prompt ?? null : async chat_template_kwargs => {
      const tokens = (await post("/tokenize", { model, messages, add_generation_prompt: true, chat_template_kwargs }))?.tokens;
      return tokens ? (await post("/detokenize", { model, tokens }))?.prompt ?? null : null;
    };
    const values = [...EFFORTS, UNKNOWN_EFFORT];
    const [plain, off, ...rendered] = await Promise.all([render(), render({ enable_thinking: false }), ...values.map(reasoning_effort => render({ reasoning_effort }))]);
    const efforts = Object.fromEntries(values.map((effort, i) => [effort, rendered[i]])), names = (effort, text) => new RegExp("\\b" + effort + "\\b", "i").test(text);
    if (plain != null) {
      const levels = EFFORTS.filter(effort => {
        const text = efforts[effort], same = EFFORTS.filter(other => efforts[other] === text);
        if (effort === "none" || text == null) return false;
        return (text !== efforts[UNKNOWN_EFFORT] && same.length === 1) || (names(effort, text) && same.filter(other => names(other, text)).length === 1);
      });
      probe = { levels, off: off != null && off !== plain, def: levels.find(effort => efforts[effort] === plain) ?? null };
    }
  }
  if (!connectionOf(conn.id)) return; // removed while probing
  const known = Object.keys(learned).length && catalogEntry(t);
  const profile = { ...cfg.profiles[targetKey(t)], probe };
  // what the engine reports joins the model's catalog entry; contextWindow() reads it from there
  await saveCfg({
    connections: cfg.connections.map(c => c.id === conn.id ? { ...c, engine } : c), profiles: { ...cfg.profiles, [targetKey(t)]: profile },
    ...(known && { catalogs: { ...cfg.catalogs, [conn.id]: catalogWith(conn.id, modelsOf(conn.id).map(m => m.id === model ? { ...m, ...learned } : m), cfg.catalogs[conn.id]?.at) } }),
  });
}

// Levels from the best source: the probe of a local server, the catalog's reasoning description (OpenRouter), a preset.
// A catalog lists efforts highest first, "none" means reasoning can be off, mandatory hides Off, and a model that names no
// efforts is a plain on/off switch whose default comes from default_enabled.
function levelInfo(t) {
  const p = profileOf(t), r = catalogEntry(t)?.reasoning;
  if (p.probe?.levels.length || p.probe?.off) return p.probe;
  if (r) {
    const efforts = (r.efforts || []).filter(effort => effort !== "none").reverse(), toggle = !efforts.length && !r.mandatory;
    const def = r.enabled === false || r.def === "none" ? "off" : efforts.length ? (r.def && r.def !== "none" ? r.def : null) : toggle && r.enabled ? "on" : null;
    return { levels: toggle ? ["on"] : efforts, off: !r.mandatory && (toggle || r.efforts.includes("none")), def };
  }
  return PRESETS[p.preset] || NO_LEVELS;
}

// The level a request sends: opts.level, else opts.thinking ("off", "on"; "auto" keeps the saved choice), else the saved
// level. "" sends nothing and the server decides. A level the model does not offer is never sent.
function resolveLevel(t, opts = {}) {
  const info = levelInfo(t), saved = profileOf(t).level || "";
  let wanted = saved;
  if (opts.thinking === "off") wanted = "off";
  else if (opts.thinking === "on" && (!saved || saved === "off")) wanted = info.levels.includes("on") ? "on" : "";
  if (opts.level !== undefined) wanted = opts.level;
  // asked for no thinking on a model that cannot stop: its least effort (GLM-5.x on Z.AI thinks at every level)
  if (wanted === "off" && !info.off) wanted = EFFORTS.find(effort => info.levels.includes(effort)) || "";
  return (wanted === "off" ? info.off : info.levels.includes(wanted)) ? wanted : "";
}

// Default uses the value of the level the server applies; levels nobody measured get 32,000
function reasoningHeadroom(t, opts = {}) {
  if (!t) return 32000;
  const level = resolveLevel(t, opts) || levelInfo(t).def || "default";
  return profileOf(t).headroom?.[level] ?? HEADROOM[level] ?? 32000;
}

function renderReasoning() {
  const sel = cfg.selection, info = sel ? levelInfo(sel) : NO_LEVELS, p = sel ? profileOf(sel) : {};
  const options = [["", "Default" + (info.def ? ` (${levelLabel(info.def)})` : "")], ...(info.off ? [["off", "Off"]] : []), ...info.levels.map(level => [level, levelLabel(level)])];
  const select = $("thinkLevel");
  select.textContent = "";
  for (const [value, label] of options) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  }
  select.value = options.some(([value]) => value === p.level) ? p.level : "";
  $("thinkWrap").hidden = options.length < 2;
  $("levelPreset").value = p.preset || "";
  $("levelInfo").textContent = !sel ? "Select a model first." : p.probe?.levels.length || p.probe?.off
    ? `Found by asking the server: ${[...(info.off ? ["Off"] : []), ...info.levels.map(levelLabel)].join(", ")}${info.def ? `. Default: ${levelLabel(info.def)}` : ""}.`
    : "This server does not report reasoning levels. If you know them, choose a preset.";
  const box = $("headroomFields");
  box.textContent = "";
  for (const level of sel ? [...info.levels, "default"] : []) {
    const label = document.createElement("label"), input = document.createElement("input");
    label.className = "field";
    label.append(`${levelLabel(level)} headroom (tokens)`, input);
    input.type = "number"; input.min = 0; input.step = 1000;
    input.value = p.headroom?.[level] ?? HEADROOM[level] ?? 32000;
    input.addEventListener("change", () => saveProfile(sel, { headroom: { ...p.headroom, [level]: Math.max(0, Math.floor(Number(input.value) || 0)) } }));
    box.appendChild(label);
  }
}

function bindReasoning() {
  $("thinkLevel").addEventListener("change", () => saveProfile(cfg.selection, { level: $("thinkLevel").value }));
  $("levelPreset").addEventListener("change", () => saveProfile(cfg.selection, { preset: $("levelPreset").value, level: "" }));
  $("btnRecheckLevels").addEventListener("click", async () => {
    const sel = cfg.selection, key = sel && targetKey(sel);
    if (!sel) return;
    await probing.get(key); // let a probe that is still running finish, so its answer cannot overwrite this one
    await saveCfg({ connections: cfg.connections.map(c => c.id === sel.connectionId ? { ...c, engine: undefined } : c), profiles: { ...cfg.profiles, [key]: { ...cfg.profiles[key], probe: undefined } } });
    await ensureLevels(sel);
  });
  if (cfg.selection) ensureLevels(cfg.selection);
}
