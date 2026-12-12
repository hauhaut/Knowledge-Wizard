"use strict";

// ---------- settings ----------
// The context assumed for a model whose window nothing reports (editable in Advanced): 262k, the low end of the 262k–1M
// windows the defaults are sized for; a smaller window is learned from its first refusal
const CONTEXT_FLOOR = 262144;
const DEFAULTS = {
  host: "localhost",
  language: "English",
  captionLang: "en",
  audio: { preset: "", base: "", model: "", language: "" },
  speech: { engine: "browser", preset: "", rate: 1, browserVoices: ["", ""], base: "", model: "", voices: ["", ""] },
  length: "medium",
  maxChars: 1000000,
  pdfMaxPages: 0,
  temperature: "",
  custom: "",
  rememberHistory: true,
  keepReasoning: false,
  showReasoning: false, // the reasoning open while the model thinks (stream.js thinkingBlock); folded under one line when off
  followUps: "local", // questions suggested after an answer (turns.js suggestFollowUps): "local" with models on this machine or network, "always", "off"
  concurrency: 3,
  workspaceChars: 1000000,
  contextFallback: CONTEXT_FLOOR,
  cfgVersion: 0,
  connections: [],
  selection: null,
  fallbacks: [],
  allowCloudFallback: false,
  favorites: [],
  recents: [],
  catalogs: {},
  profiles: {},
  libraryEmbeddings: false, embeddingConnection: "", embeddingModel: "",
  prompts: [], // what the user changed or made in the prompt library (prompts.js); the background script reads it too
  // Models can search my library: "all", "local" or "off"; and the library text one question may add
  libraryTools: "all", libraryToolChars: 160000, // windows are 262k–1M, so the ceiling is high; reads stay small
  // Let the model read more of a cut source (source-tools.js). Off: measured on glm-5.4, the tool answered 9 of 10 questions about the
  // cut part, and was also called for 5 of 5 questions whose answer was in the part sent (tests/live/libtools.cjs, KW_SUITE=cut).
  sourceReads: false,
  ...APPEARANCE_DEFAULTS,
};
// 0.9.3 reads these keys too, and a rollback must find them as 0.9.3 left them, so 1.0 keeps its values under its own
// names. language, captionLang, length, custom and rememberHistory mean the same in both versions and stay shared.
const STORED_AS = { host: "scanHosts", maxChars: "selectedMaxChars", pdfMaxPages: "selectedPdfMaxPages", temperature: "selectedTemperature", concurrency: "selectedConcurrency", workspaceChars: "selectedWorkspaceChars", profiles: "modelProfiles" };
const storedName = key => STORED_AS[key] || key;
// What 0.9.3 stored: read once to upgrade, then never written (its apiKey goes once no connection holds that key)
const LEGACY = { endpoint: "", model: "", apiKey: "", servers: [], ...Object.fromEntries(Object.keys(STORED_AS).map(key => [key, DEFAULTS[key]])) };
const $ = (id) => document.getElementById(id);
const IS_FIREFOX = location.protocol === "moz-extension:";
const EXPANDED = new URL(location.href).searchParams.has("expanded");
const FILE_HINT = IS_FIREFOX
  ? "enable 'Access your data for file URLs' in about:addons → Knowledge Wizard → Permissions, reload the tab"
  : "enable 'Allow access to file URLs' on the Knowledge Wizard card in chrome://extensions";

// cfg.model, cfg.endpoint and cfg.contextTokens are views of the selected model, not stored keys
const SELECTION_VIEW = {
  model: { get() { return this.selection?.model || ""; } },
  endpoint: { get() { return this.connections.find(c => c.id === this.selection?.connectionId)?.base || ""; } },
  contextTokens: { get() { return this.selection ? contextWindow(this.selection).tokens : Number(this.contextFallback) || CONTEXT_FLOOR; } },
};
let cfg = Object.defineProperties({ ...DEFAULTS }, SELECTION_VIEW);
let secrets = {}, legacyApiKey = "", secretsWrites = 0;

// 0.9.3 stored one flat server list with a global key; 1.0 stores connections, a selection and per-connection secrets.
// The upgrade runs once (cfgVersion); it only reads 0.9.3's keys, so running it again gives the same. Secrets live in their own
// database (history.js kwSecretsRead). Fail closed when it cannot be read: secretOf refuses hosted requests with its error, setSecrets
// never writes over keys it could not read, and the upgrade waits, since without its secrets pruneLegacyKey would drop 0.9.3's key.
async function loadCfg() {
  const stored = await chrome.storage.local.get({ ...Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [storedName(key), value])), ...LEGACY });
  try { secrets = await kwSecretsRead(); } catch (e) { secretsError = e; }
  if (stored.cfgVersion < 1 && !secretsError) {
    const profileBases = Object.keys(stored.profiles).map(key => JSON.parse(key)[0]);
    const connections = [...new Set([...stored.servers.map(s => s.base), stored.endpoint, ...profileBases].filter(Boolean))].map(base => newConnection("local", base));
    const idOf = base => connections.find(c => c.base === base).id;
    // 0.9.3 wrote a context size into every profile it created: the ctx its server list held for the model, else its
    // 1,000,000 default (profilePatch in the 0.9.3 sources). Those are the server's numbers, not the user's.
    const automatic = (base, model) => [1000000, stored.servers.find(s => s.base === base)?.models.find(m => m.id === model)?.ctx];
    Object.assign(stored, {
      cfgVersion: 1, connections,
      selection: stored.endpoint && stored.model ? { connectionId: idOf(stored.endpoint), model: stored.model } : null,
      catalogs: Object.fromEntries(stored.servers.map(s => [idOf(s.base), catalogWith(idOf(s.base), s.models, 0)])),
      modelProfiles: Object.fromEntries(Object.entries(stored.profiles).map(([key, { contextTokens, ...profile }]) => {
        const [base, model] = JSON.parse(key);
        return [targetKey({ connectionId: idOf(base), model }), contextTokens == null || automatic(base, model).includes(contextTokens) ? profile : { ...profile, contextTokens }];
      })),
      ...Object.fromEntries(Object.entries(STORED_AS).filter(([key]) => key !== "profiles").map(([key, own]) => [own, stored[key]])),
    });
    secrets = { ...secrets, ...(stored.apiKey && Object.fromEntries(connections.map(c => [c.id, { apiKey: stored.apiKey }]))) };
    await kwSecretsWrite(secrets); // first: an upgrade that stops before cfgVersion is saved runs again, to the same ids (connections.js fnv)
    await chrome.storage.local.set(Object.fromEntries(["cfgVersion", "connections", "selection", "catalogs", ...Object.values(STORED_AS)].map(k => [k, stored[k]])));
  }
  // 1.2 has no Claude subscription route: Anthropic answers its requests 401 when they carry a page's Origin and 429 when they do
  // not (asked on 2026-12-03). What 1.1 saved for it goes: the connection, its tokens first, and everything that points at it.
  const gone = stored.connections.filter(c => c.kind === "claude").map(c => c.id);
  if ((gone.length || "claude" in stored.signIns) && !secretsError) {
    const kept = list => list.filter(t => !gone.includes(t.connectionId)), without = (all, owned) => Object.fromEntries(Object.entries(all).filter(([key]) => !owned(key)));
    Object.assign(stored, {
      connections: stored.connections.filter(c => !gone.includes(c.id)), selection: gone.includes(stored.selection?.connectionId) ? null : stored.selection,
      fallbacks: kept(stored.fallbacks), favorites: kept(stored.favorites), recents: kept(stored.recents), catalogs: without(stored.catalogs, id => gone.includes(id)),
      modelProfiles: without(stored.modelProfiles, key => gone.includes(JSON.parse(key)[0])), signIns: without(stored.signIns, kind => kind === "claude"),
    });
    secrets = without(secrets, id => gone.includes(id));
    await kwSecretsWrite(Object.fromEntries(gone.map(id => [id, undefined])));
    await chrome.storage.local.set(Object.fromEntries(["connections", "selection", "fallbacks", "favorites", "recents", "catalogs", "modelProfiles", "signIns"].map(k => [k, stored[k]])));
  }
  legacyApiKey = stored.apiKey;
  cfg = Object.defineProperties(Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, stored[storedName(k)]])), SELECTION_VIEW);
  if (secretsError) return;
  // Another view, or the worker, saved or renewed secrets, or this view did: read them again (the message holds none), so that a
  // save here never writes back a pair that was replaced. The last read settles on what the database holds.
  new BroadcastChannel(SECRETS_DB).onmessage = async () => { secrets = await kwSecretsRead(); };
  await pruneLegacyKey();
}

async function saveCfg(patch) {
  patch = profilePatch(patch);
  const flights = Object.keys(patch).map(key => [key, cfgFlights[key] ??= { base: cfg[key], sent: [] }]);
  for (const [key, flight] of flights) flight.sent.push(patch[key]);
  Object.assign(cfg, patch);
  for (const key of Object.keys(patch)) cfgWritten[key] = ++cfgWrites;
  const write = chrome.storage.local.set(Object.fromEntries(Object.entries(patch).map(([key, value]) => [storedName(key), value])));
  cfgLanded = cfgLanded.then(() => write).catch(() => {});
  try { await write; }
  finally { for (const [key, flight] of flights) { flight.sent.splice(flight.sent.indexOf(patch[key]), 1); if (!flight.sent.length) delete cfgFlights[key]; } }
  const replaced = flights.filter(([, flight]) => !flight.sent.length && flight.passed !== undefined);
  if (replaced.length) {
    const stored = await chrome.storage.local.get(Object.fromEntries(replaced.map(([key]) => [storedName(key), DEFAULTS[key]])));
    const merged = replaced.filter(([key]) => cfgSame(stored[storedName(key)], patch[key])).map(([key, flight]) => [key, cfgMerged(flight.base, patch[key], flight.passed)]);
    const changed = merged.filter(([key, value]) => !cfgSame(value, patch[key]));
    if (changed.length) await saveCfg(Object.fromEntries(changed));
  }
  renderChip();
  renderProfile();
  $("saveStatus").textContent = "Saved";
}

// What this view changed from base to mine, applied to what another view stored. Lists of records (connections, fallbacks, favorites)
// keep the records the other view added and drop the ones it removed; maps (catalogs, profiles) are merged entry by entry; anything
// else that both changed, a model selection among them, is this view's.
function cfgMerged(base, mine, stored) {
  const record = v => !!v && typeof v === "object" && !Array.isArray(v), map = v => record(v) && !("connectionId" in v);
  if (cfgSame(base, stored) || cfgSame(mine, stored)) return mine;
  if (cfgSame(base, mine)) return stored;
  if (map(base) && map(mine) && map(stored)) {
    const out = { ...stored };
    for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) { const value = cfgMerged(base[key], mine[key], stored[key]); if (value === undefined) delete out[key]; else out[key] = value; }
    return out;
  }
  if (![base, mine, stored].every(list => Array.isArray(list) && list.every(record))) return mine;
  const key = item => item.id ?? cfgText(item), find = (list, item) => list.find(other => key(other) === key(item));
  return [...mine.flatMap(item => { const was = find(base, item), now = find(stored, item); return was && !now ? [] : [was ? cfgMerged(was, item, now) : item]; }),
    ...stored.filter(item => !find(base, item) && !find(mine, item))];
}

// Every view keeps cfg in step with storage, so that a save here never writes back what another view, or the worker, replaced: a
// change is read again once this view's own saves have landed, and a key this view has saved again since is left to that save.
// Saves land in the order they are made and every view hears each one in that order, so another view's save of a setting heard while
// one of this view's is on its way landed before it and was replaced by it: once this view's have landed, and storage still holds the
// last of them, what the other view changed is added to it (saveCfg). Two views that add a fallback at the same moment both keep theirs.
let cfgWrites = 0, cfgLanded = Promise.resolve();
const cfgWritten = {}; // key -> the number of this view's last save of it
const cfgFlights = {}; // key -> this view's saves of it on their way: { base: what it held before them, sent: their values, passed: another view's save heard meanwhile }
// A value as text, the same whatever order its objects' keys stand in: the browser hands a stored object back with its keys in
// alphabetical order, in a read and in the change it reports, so a view knows its own save, and two records as one, only by this
const cfgText = value => JSON.stringify(value, (name, held) => held && typeof held === "object" && !Array.isArray(held) ? Object.fromEntries(Object.keys(held).sort().map(key => [key, held[key]])) : held);
const cfgSame = (x, y) => cfgText(x) === cfgText(y);
chrome.storage.onChanged.addListener((changes, area) => {
  const keys = Object.keys(DEFAULTS).filter(key => storedName(key) in changes), at = cfgWrites;
  if (area !== "local" || !keys.length) return;
  for (const key of keys) {
    const flight = cfgFlights[key], value = changes[storedName(key)].newValue;
    if (flight && !flight.sent.some(sent => cfgSame(sent, value))) flight.passed = value;
  }
  cfgLanded.then(() => chrome.storage.local.get(Object.fromEntries(keys.map(key => [storedName(key), DEFAULTS[key]])))).then(stored => {
    const fresh = keys.filter(key => !(cfgWritten[key] > at) && !cfgSame(cfg[key], stored[storedName(key)]));
    if (!fresh.length) return;
    for (const key of fresh) { cfg[key] = stored[storedName(key)]; fillSetting(key); }
    renderChip();
    renderProfile();
    const any = list => fresh.some(key => list.includes(key));
    if (!$("viewSettings").hidden && any(["connections", "catalogs", "selection", "fallbacks", "signIns"])) renderServers();
    if (!$("viewSettings").hidden && any(["connections", "embeddingConnection"])) renderEmbeddings(); // the servers offered for embeddings
    if (any(["connections", "selection"]) && (cfg.connections.length || cfg.selection)) $("firstFound").hidden = true; // a model was set up there
    // the rest of Settings, with the lines that say where audio and speech go; a key typed here and not saved yet stays
    const typed = ["audioKey", "speechKey"].map(id => [id, $(id).value]);
    if (any(["audio"])) renderAudio();
    if (any(["speech"])) renderSpeech();
    for (const [id, value] of typed) $(id).value = value;
    if (any(["search"])) renderSearch();
  });
});

// The fields that show a stored setting, by its key: filled when the panel opens, and when another view saves the setting
const SETTING_FIELDS = { host: "hosts", language: "outLang", captionLang: "capLang", custom: "custom", followUps: "followUps", length: "length", rememberHistory: "rememberHistory", allowCloudFallback: "allowCloudFallback", libraryTools: "libraryTools", libraryToolChars: "libraryToolChars", sourceReads: "sourceReads", showReasoning: "showReasoning",
  libraryEmbeddings: "embedOn", embeddingConnection: "embedConnection", embeddingModel: "embedModel" };
const fillSetting = key => { if (SETTING_FIELDS[key]) $(SETTING_FIELDS[key])[typeof cfg[key] === "boolean" ? "checked" : "value"] = cfg[key]; };

// API keys: secrets[connectionId] = { apiKey }. Removing or replacing a key here deletes it everywhere, 0.9.3's copy included.
// Only the entries where next differs from base (this view's copy, unless the caller read the database itself) are written, so
// a save in another view at the same moment keeps its own and a renewed sign-in is not written back over; a save that fails
// leaves this view's copy as it was.
async function setSecrets(next, base = secrets) {
  if (secretsError) throw secretsError; // the saved ones were never read, and next would replace them
  const write = ++secretsWrites, before = secrets;
  const changes = Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(next)])].filter(id => JSON.stringify(base[id]) !== JSON.stringify(next[id])).map(id => [id, next[id]]));
  secrets = next;
  try { await kwSecretsWrite(changes); } catch (e) { if (write === secretsWrites) secrets = before; throw e; }
  // a read for an earlier change, started before this write, may have answered meanwhile with what came before it: once a save
  // is done, this view holds it (a signed-out pair is not used again), unless a newer save here has started since
  if (write === secretsWrites) secrets = next;
  await pruneLegacyKey();
}
const saveSecret = (connectionId, apiKey) => setSecrets({ ...secrets, [connectionId]: { ...secrets[connectionId], apiKey } });

// 0.9.3's apiKey stays for a rollback while a saved connection still sends that key, and goes when none does
async function pruneLegacyKey() {
  if (!legacyApiKey || Object.values(secrets).some(s => s.apiKey === legacyApiKey)) return;
  legacyApiKey = "";
  await chrome.storage.local.remove("apiKey");
}

function renderChip() {
  const conn = connectionOf(cfg.selection?.connectionId);
  $("modelName").textContent = cfg.model ? cfg.model.split("/").pop() : "Choose a model";
  $("chip").title = conn ? `${conn.name} · ${cfg.model}` : "Choose a model";
  $("chipBadge").hidden = !conn;
  if (conn) { $("chipBadge").textContent = isLocalBase(conn.base) ? "local" : "cloud"; $("chipBadge").className = "badge" + (isLocalBase(conn.base) ? "" : " cloud"); }
  $("connectionStatus").textContent = conn ? `Selected: ${conn.name} · ${cfg.model}` : "Choose a server and model.";
  const issue = modelIssues().find(i => i.target === cfg.selection);
  $("modelNotice").hidden = !issue;
  if (issue) {
    $("modelNoticeText").textContent = `${issue.target.model} is ${issue.why}.`;
    $("btnReplaceModel").hidden = !issue.replacement;
    $("btnReplaceModel").textContent = issue.replacement ? "Use " + issue.replacement.model : "";
    $("btnReplaceModel").onclick = () => selectModel(issue.replacement.connectionId, issue.replacement.model);
  }
}

function bindSettings() {
  bindConnections();
  bindReasoning();
  renderProfile();
  // an empty field or "Use server value" removes the user's number, and the model follows its server again
  $("contextTokens").addEventListener("change", () => saveCfg({ contextTokens: $("contextTokens").value.trim() === "" ? null : Math.max(1024, Number($("contextTokens").value) || CONTEXT_FLOOR) }));
  $("btnContextReset").addEventListener("click", () => saveCfg({ contextTokens: null }));
  $("contextFallback").addEventListener("change", () => saveCfg({ contextFallback: Math.max(1024, Number($("contextFallback").value) || CONTEXT_FLOOR) }));
  $("btnVisionCheck").addEventListener("click", checkVision);
  for (const key in SETTING_FIELDS) fillSetting(key);
  $("maxChars").value = cfg.maxChars;
  $("pdfMaxPages").value = cfg.pdfMaxPages;
  $("temp").value = cfg.temperature;
  $("rememberHistory").addEventListener("change", () => saveCfg({ rememberHistory: $("rememberHistory").checked }));
  $("concurrency").value = cfg.concurrency;
  $("workspaceChars").value = cfg.workspaceChars;
  $("concurrency").addEventListener("change", () => saveCfg({ concurrency: Math.max(1, Math.min(4, Number($("concurrency").value))) }));
  $("workspaceChars").addEventListener("change", () => {
    saveCfg({ workspaceChars: Math.max(2000, Number($("workspaceChars").value) || DEFAULTS.workspaceChars) });
    if (workspace.multi) renderWorkspace();
  });
  $("hosts").addEventListener("change", () => saveCfg({ host: $("hosts").value }));
  $("outLang").addEventListener("change", () => saveCfg({ language: $("outLang").value.trim() || "English" }));
  $("capLang").addEventListener("change", () => saveCfg({ captionLang: $("capLang").value.trim().toLowerCase() || "en" }));
  $("maxChars").addEventListener("change", () => {
    saveCfg({ maxChars: Math.max(2000, Number($("maxChars").value) || DEFAULTS.maxChars) });
    renderAttachments();
  });
  $("pdfMaxPages").addEventListener("change", () => saveCfg({ pdfMaxPages: Math.max(0, Math.floor(Number($("pdfMaxPages").value) || 0)) }));
  $("temp").addEventListener("change", () => saveCfg({ temperature: $("temp").value.trim() }));
  $("custom").addEventListener("change", () => saveCfg({ custom: $("custom").value }));
  $("followUps").addEventListener("change", () => saveCfg({ followUps: $("followUps").value }));
  $("length").addEventListener("change", () => saveCfg({ length: $("length").value }));
}
