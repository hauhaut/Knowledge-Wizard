"use strict";

// ---------- connections in Settings ----------
const connEl = (tag, props = {}, ...kids) => { const node = Object.assign(document.createElement(tag), props); node.append(...kids); return node; };
const FILTERS = [["free", "Free"], ["vision", "Vision"], ["reasoning", "Reasoning"]];
const cardView = {}; // per connection: which filters are on, how many models are listed (OpenRouter has hundreds), and what Refresh models found

async function scan() {
  const targets = scanTargets($("hosts").value), typedKey = $("apiKey").value.trim();
  if (!targets.length) return setScanStatus("enter a host or IP first");
  setScanStatus(`probing ${targets.length} endpoint(s)…`);
  lastProbeErr = null;
  $("btnScan").disabled = true;
  try {
    const found = (await Promise.all(targets.map(base => discover(base, typedKey || secretOf(knownLocal(base)?.id))))).filter(Boolean);
    const kept = await keepFound(found, typedKey, { host: $("hosts").value });
    $("apiKey").value = "";
    if (!found.length) {
      const detail = lastProbeErr ? ` (last probe error: ${lastProbeErr.message || lastProbeErr})` : "";
      let hint = "";
      if (IS_FIREFOX && !(await chrome.permissions.contains({ origins: ["http://*/*"] })))
        hint = " — or grant 'Access your data for all websites' in about:addons → Knowledge Wizard → Permissions (Firefox does not grant it on install)";
      setScanStatus("no OpenAI-compatible servers found — is it running and listening on 0.0.0.0?" + detail + hint);
    } else {
      const n = found.reduce((a, s) => a + s.models.length, 0);
      setScanStatus(`found ${found.length} server(s), ${n} model(s)${typedKey && !found.some(s => s.keyed) ? "; no server asked for a key, so it was not saved" : ""}`);
      if (!cfg.selection && found.length === 1 && found[0].models.length === 1) await selectModel(kept[0].id, found[0].models[0].id);
    }
    renderServers();
  } catch (e) { setScanStatus(e.message); } // the saved keys cannot be read here (a Firefox private window), so none can be kept or sent
  finally { $("btnScan").disabled = false; }
}

const knownLocal = base => cfg.connections.find(c => c.kind === "local" && c.base === base);
// The servers a scan found, kept as connections with their model lists (one kept before is updated in place), with `patch` in the same
// save; the key typed goes to the servers that asked for one (discover). Resolves with their connections, in the order found.
async function keepFound(found, typedKey = "", patch = {}) {
  const connections = [...cfg.connections], catalogs = { ...cfg.catalogs }, kept = [];
  for (const s of found) {
    const old = knownLocal(s.base), conn = { ...(old || newConnection("local", s.base)), engine: s.engine };
    if (old) connections[connections.findIndex(c => c.id === old.id)] = conn; else connections.push(conn);
    catalogs[conn.id] = catalogWith(conn.id, s.models);
    if (typedKey && s.keyed) await saveSecret(conn.id, typedKey);
    kept.push(conn);
  }
  await saveCfg({ ...patch, connections, catalogs });
  return kept;
}

// Each time the panel opens with nothing set up, it looks for model servers on this machine (the scan of localhost that Settings runs,
// which reads their model lists only) and offers what it found in the welcome. Nothing is kept until the offer is taken: a server removed
// in Settings is only offered again, and a test's own setup is not raced.
async function firstOpenScan() {
  if (cfg.connections.length || cfg.selection) return;
  const found = (await Promise.all(scanTargets("localhost").map(base => discover(base)))).filter(Boolean);
  const { connections, selection } = await chrome.storage.local.get({ connections: [], selection: null });
  if (!found.length || connections.length || selection) return; // nothing found, or something was set up meanwhile, here or in another view
  const models = found.flatMap(s => s.models), names = { lmstudio: "LM Studio", ollama: "Ollama", llamacpp: "llama.cpp", sglang: "SGLang", vllm: "vLLM" };
  const where = found.map(s => `${names[s.engine] || "a model server"} on ${new URL(s.base).host}`).join(", "), box = $("firstFound");
  const take = async () => {
    const kept = await keepFound(found);
    renderServers();
    if (models.length > 1) { box.hidden = true; $("chip").click(); return; }
    await selectModel(kept[0].id, models[0].id);
    box.textContent = `Connected to ${models[0].id}. The model button at the top changes it.`;
  };
  box.textContent = "";
  box.append(models.length === 1 ? `Found ${models[0].id} on this machine: ${where}. ` : `Found ${plural(models.length, "model")} on this machine: ${where}. `,
    actionButton(models.length === 1 ? "Use it" : "Choose a model", take, "primary"));
  box.hidden = false;
}

function setScanStatus(t) { $("scanStatus").textContent = t; }

// Models a picker offers: one its provider keeps out of its own picker (unlisted) only while it is the current selection
const connListed = (connectionId, m) => !m.unlisted || (cfg.selection?.connectionId === connectionId && cfg.model === m.id);

function renderServers() {
  const box = $("servers"), filter = $("modelFilter").value.trim().toLowerCase(), typing = document.activeElement?.dataset?.keyFor;
  box.textContent = "";
  for (const conn of cfg.connections) {
    const view = cardView[conn.id] ??= { limit: 60 }, filtered = conn.kind === "openrouter";
    const models = modelsOf(conn.id).filter(m => connListed(conn.id, m) && (conn.base + " " + m.id + " " + (m.name || "")).toLowerCase().includes(filter) && (!filtered || FILTERS.every(([k]) => !view[k] || m[k])));
    if (!models.length && (filter || FILTERS.some(([k]) => view[k]))) continue;
    const card = connEl("div", { className: "server" });
    const remove = connEl("button", { className: "ghost", textContent: "Remove", disabled: !!aborter });
    remove.dataset.remove = conn.id;
    remove.setAttribute("aria-label", "Remove " + conn.name);
    remove.addEventListener("click", async () => {
      const without = (all, owned) => Object.fromEntries(Object.entries(all).filter(([key]) => !owned(key)));
      // the key goes first: a connection whose key cannot be deleted stays listed, so no key is left behind that nothing shows
      try { await setSecrets(without(secrets, id => id === conn.id)); } catch (e) { showError(`Could not remove ${conn.name}. ${e.message}`); return; }
      if (cfg.selection?.connectionId === conn.id) await saveCfg({ selection: null });
      const kept = list => list.filter(t => t.connectionId !== conn.id);
      await saveCfg({ fallbacks: kept(cfg.fallbacks), favorites: kept(cfg.favorites), recents: kept(cfg.recents), connections: cfg.connections.filter(c => c.id !== conn.id), catalogs: without(cfg.catalogs, id => id === conn.id), profiles: without(cfg.profiles, key => JSON.parse(key)[0] === conn.id) });
      renderServers();
    });
    card.append(connEl("div", { className: "server-head row" }, connEl("div", { className: "server-title" }, connEl("strong", { textContent: conn.name }), connEl("span", { className: "badge" + (isLocalBase(conn.base) ? "" : " cloud"), textContent: isLocalBase(conn.base) ? "local" : "cloud" }), connEl("div", { className: "server-base", textContent: conn.base })), remove));
    if (conn.kind !== "local") {
      const line = connEl("p", { className: "hint", role: "status", textContent: view.note || "" }), check = connEl("button", { className: "ghost", textContent: conn.kind === "zai" ? "Check quota" : "Check key" }), refresh = connEl("button", { className: "ghost", textContent: "Refresh models" });
      // either can fail before asking anything, where the saved keys cannot be read: the line says so
      check.addEventListener("click", async () => { line.textContent = "Checking…"; line.textContent = await connectionStatusLine(conn).catch(e => e.message); });
      // the cards are built again with the new list, so what the refresh found is said on the next build, once
      refresh.addEventListener("click", async () => { refresh.disabled = true; view.note = await refreshModels(conn).then(ok => ok ? "Models updated." : "Could not read the model list.", e => e.message); renderServers(); });
      view.note = "";
      card.append(connEl("div", { className: "server-actions row" }, refresh, ...(conn.kind === "openrouter" || conn.kind === "zai" ? [check] : [])), line);
    }
    // a subscription signs in instead of holding a key
    if (OAUTH[conn.kind]) card.append(connEl("p", { className: "hint", textContent: `${oauthStatus(conn)}. Sign in and out under Sign in with a subscription.` }));
    else {
      const saved = !!secrets[conn.id]?.apiKey; // not secretOf, which refuses when the secrets could not be read
      // a key typed and not saved yet survives the cards being built again (another view's change does that), open and in focus as it was
      const keyInput = connEl("input", { type: "password", autocomplete: "off", placeholder: saved ? "Saved. Type to replace." : "API key", value: view.key || "" }), save = connEl("button", { className: "ghost", textContent: "Save key" }), clear = connEl("button", { className: "ghost", textContent: "Remove key", hidden: !saved });
      keyInput.setAttribute("aria-label", "API key for " + conn.name);
      keyInput.dataset.keyFor = conn.id;
      keyInput.addEventListener("input", () => { view.key = keyInput.value; });
      save.addEventListener("click", async () => { if (keyInput.value.trim()) await saveSecret(conn.id, keyInput.value.trim()).then(() => { view.key = ""; renderServers(); }, e => showError(`Could not save the key for ${conn.name}. ${e.message}`)); });
      clear.addEventListener("click", async () => { await setSecrets(Object.fromEntries(Object.entries(secrets).filter(([id]) => id !== conn.id))); renderServers(); });
      card.append(connEl("details", { className: "server-key", open: !!view.key }, connEl("summary", { textContent: saved ? "API key saved" : "No API key" }), connEl("div", { className: "row" }, keyInput, save, clear)));
      if (typing === conn.id) queueMicrotask(() => keyInput.focus());
    }
    if (filtered) {
      card.append(connEl("div", { className: "filters row" }, ...FILTERS.map(([k, label]) => {
        const box = connEl("input", { type: "checkbox", checked: !!view[k] });
        box.addEventListener("change", () => { view[k] = box.checked; renderServers(); });
        return connEl("label", { className: "filter" }, box, label);
      })));
      const pool = connEl("input", { type: "checkbox", checked: conn.freePool !== false });
      pool.addEventListener("change", () => saveCfg({ connections: cfg.connections.map(c => c.id === conn.id ? { ...c, freePool: pool.checked } : c) }));
      card.append(connEl("label", { className: "filter" }, pool, "When a free model is busy, let OpenRouter answer with another free model"));
      // a model blocked under one policy may pass the other, so switching clears every flag on the connection
      const zdr = connEl("input", { type: "checkbox", checked: !!conn.zdr });
      zdr.addEventListener("change", () => saveCfg({ connections: cfg.connections.map(c => c.id === conn.id ? { ...c, zdr: zdr.checked } : c),
        ...(cfg.catalogs[conn.id] && { catalogs: { ...cfg.catalogs, [conn.id]: { ...cfg.catalogs[conn.id], models: modelsOf(conn.id).map(m => ({ ...m, blocked: undefined })) } } }) }).then(renderServers));
      card.append(connEl("label", { className: "filter" }, zdr, "Zero data retention only: also rules out providers that keep temporary logs, and leaves fewer models"));
      const hidden = cfg.catalogs[conn.id]?.hidden;
      if (hidden?.count) card.append(connEl("p", { className: "hint", textContent: `${hidden.count} models (${hidden.free} free) are hidden by your OpenRouter account's privacy or guardrail settings.` }));
    }
    if (!models.length) card.append(connEl("p", { className: "hint", textContent: "No models listed yet. Select Find models or Refresh models." }));
    for (const m of models.slice(0, view.limit)) {
      const radio = connEl("input", { type: "radio", name: "model", checked: cfg.selection?.connectionId === conn.id && cfg.model === m.id, disabled: !!aborter });
      radio.addEventListener("change", async () => { await selectModel(conn.id, m.id); saveConversation(); });
      card.append(connEl("label", { className: "model" }, radio, connEl("span", { className: "model-name", textContent: m.id }), connEl("span", { className: "model-det", textContent: [m.ctx && `ctx ${m.ctx.toLocaleString()}`, m.owner, m.free ? "free" : m.price && `$${m.price[0]} in / $${m.price[1]} out per 1M`, m.vision && "vision", m.reasoning && (m.reasoning.mandatory ? "always thinks" : "reasoning"), m.loaded === false && "not loaded", m.expires && `retires ${m.expires.slice(0, 10)}`, m.blocked && "blocked by your privacy setting", m.about].filter(Boolean).join(" · ") })));
    }
    if (models.length > view.limit) {
      const more = connEl("button", { className: "ghost", textContent: `Show ${Math.min(60, models.length - view.limit)} more of ${models.length - view.limit}` });
      more.addEventListener("click", () => { view.limit += 60; renderServers(); });
      card.append(more);
    }
    box.appendChild(card);
  }
  renderFallbacks();
  renderSubscriptions();
}

// ---------- subscription sign-in (oauth.js; each route's file registers itself in OAUTH) ----------
const subscriptionNotes = {}; // kind -> the last sign-in message shown under that route
// "Signed in · account …1a2b" (the end of the account id tells two accounts apart), or "Not signed in"
const oauthStatus = conn => { const pair = conn && secrets[conn.id]; return pair?.refresh ? `Signed in${pair.accountId ? " · account …" + pair.accountId.slice(-4) : ""}` : "Not signed in"; };

// A sign-in finishes from background.js's capture or a pasted address; its outcome shows under its route
async function finishSignIn(kind, address) {
  try { if (await oauthFinish(address)) subscriptionNotes[kind] = ""; }
  catch (e) { subscriptionNotes[kind] = e.message; }
  renderServers();
}

// Each route behind its own switch with its risk. Turning a route off signs it out.
async function renderSubscriptions() {
  const list = $("subscriptionList");
  if (!list) return; // no route file is loaded, so there is no section
  const { oauthLogin } = await chrome.storage.session.get("oauthLogin");
  list.textContent = "";
  for (const [kind, p] of Object.entries(OAUTH)) {
    const conn = cfg.connections.find(c => c.kind === kind), allowed = !!cfg.signIns[kind], waiting = oauthLogin?.kind === kind;
    const allow = connEl("input", { type: "checkbox", checked: allowed });
    // the switch is saved first, so a sign-in finishing meanwhile finds it off; a sign-out that fails (a Firefox private window
    // has no extension database) says why
    allow.addEventListener("change", async () => {
      await saveCfg({ signIns: { ...cfg.signIns, [kind]: allow.checked } });
      if (!allow.checked && waiting) await chrome.storage.session.remove("oauthLogin");
      if (!allow.checked && conn) await oauthSignOut(conn).catch(e => showError(e.message));
      renderServers();
    });
    const block = connEl("div", { className: "subscription" }, connEl("label", { className: "checkbox-field" }, allow, `Allow ${p.name} sign-in`), connEl("p", { className: "hint", textContent: p.risk }));
    if (allowed) {
      const signIn = connEl("button", { className: "primary", textContent: `Sign in with ${p.label}` }), signOut = connEl("button", { className: "ghost", textContent: "Sign out", hidden: !conn || !secrets[conn.id] });
      signIn.addEventListener("click", () => { subscriptionNotes[kind] = ""; oauthStart(kind).catch(e => { subscriptionNotes[kind] = e.message; renderServers(); }); });
      signOut.addEventListener("click", async () => { await oauthSignOut(conn); renderServers(); });
      block.append(connEl("div", { className: "row server-actions" }, signIn, signOut),
        connEl("p", { className: "hint", role: "status", textContent: subscriptionNotes[kind] || (waiting ? "Finish signing in in the new tab. It closes by itself; if it stays open, copy its address and paste it below." : oauthStatus(conn) + ".") }));
    }
    if (allowed && waiting) {
      const address = connEl("input", { type: "text", autocomplete: "off", spellcheck: false, placeholder: p.redirect + "?code=…" }), done = connEl("button", { className: "ghost", textContent: "Finish sign-in" }), cancel = connEl("button", { className: "ghost", textContent: "Cancel" });
      address.setAttribute("aria-label", `Address of the ${p.label} sign-in tab`);
      done.addEventListener("click", () => { if (address.value.trim()) finishSignIn(kind, address.value); });
      cancel.addEventListener("click", () => chrome.storage.session.remove("oauthLogin"));
      block.append(connEl("div", { className: "row server-key" }, address, done, cancel));
    }
    list.append(block);
  }
}

// the saved fallback models in order, and the models that can still be added (OpenRouter only offers its free ones: those rotate)
function renderFallbacks() {
  const list = $("fallbackList"), add = $("fallbackAdd"), issues = modelIssues();
  list.textContent = "";
  add.textContent = "";
  cfg.fallbacks.forEach((f, i) => {
    const conn = connectionOf(f.connectionId), why = issues.find(issue => issue.target === f)?.why;
    const move = by => { const next = [...cfg.fallbacks]; [next[i], next[i + by]] = [next[i + by], next[i]]; saveCfg({ fallbacks: next }).then(renderFallbacks); };
    const button = (text, label, onclick, disabled = false) => connEl("button", { className: "ghost", textContent: text, disabled, onclick, ariaLabel: `${label} ${f.model}` });
    list.append(connEl("li", { className: "row" }, connEl("span", { textContent: `${f.model} · ${!conn ? "connection removed" : conn.name + (isLocalBase(conn.base) ? "" : " · cloud")}${why ? " · " + why : ""}` }),
      button("↑", "Move up", () => move(-1), i === 0), button("↓", "Move down", () => move(1), i === cfg.fallbacks.length - 1),
      button("Remove", "Remove", () => saveCfg({ fallbacks: cfg.fallbacks.filter(x => x !== f) }).then(renderFallbacks))));
  });
  for (const conn of cfg.connections) for (const m of modelsOf(conn.id).filter(m => connListed(conn.id, m))) {
    if ((conn.kind === "openrouter" && !m.free) || [cfg.selection, ...cfg.fallbacks].some(t => t && t.connectionId === conn.id && t.model === m.id)) continue;
    add.append(connEl("option", { value: JSON.stringify([conn.id, m.id]), textContent: `${m.id} · ${conn.name}` }));
  }
  $("btnAddFallback").disabled = !add.children.length;
}

// ---------- quick switch (the model chip's popover) ----------
// Recent and favorite models first, then each connection's models (a long catalog only through the search box)
function renderMenu() {
  const filter = $("menuFilter").value.trim().toLowerCase(), list = $("menuList");
  list.textContent = "";
  const everything = cfg.connections.flatMap(conn => modelsOf(conn.id).filter(m => connListed(conn.id, m)).map(entry => ({ connectionId: conn.id, model: entry.id, conn, entry })));
  const saved = targets => targets.map(t => everything.find(x => targetKey(x) === targetKey(t))).filter(Boolean);
  const row = x => {
    const info = modelInfo(x), starred = cfg.favorites.some(f => targetKey(f) === targetKey(x)), pick = connEl("button", { className: "menu-model" });
    const badges = [info.local ? "local" : "cloud", info.free && "free", info.vision && "vision", (info.thinking === "toggle" || info.thinking === "always") && "thinking", x.entry.loaded === false && "not loaded"].filter(Boolean);
    pick.append(connEl("span", { className: "menu-name", textContent: x.model }), connEl("span", { className: "menu-badges" }, ...badges.map(b => connEl("span", { className: "badge" + (b === "cloud" ? " cloud" : ""), textContent: b }))));
    if (cfg.selection && targetKey(x) === targetKey(cfg.selection)) pick.setAttribute("aria-current", "true");
    pick.addEventListener("click", async () => { $("modelMenu").hidePopover(); await selectModel(x.connectionId, x.model); saveConversation(); });
    const star = connEl("button", { className: "ghost menu-star", textContent: starred ? "★" : "☆" });
    star.setAttribute("aria-pressed", String(starred));
    star.setAttribute("aria-label", `${starred ? "Remove" : "Add"} ${x.model} ${starred ? "from" : "to"} favorites`);
    star.addEventListener("click", async () => { await toggleFavorite(x); renderMenu(); });
    return connEl("div", { className: "menu-row" }, pick, star);
  };
  const section = (title, rows) => { if (rows.length) list.append(connEl("h3", { className: "menu-title", textContent: title }), ...rows.map(row)); };
  if (filter) section("Matches", everything.filter(x => `${x.model} ${x.conn.name}`.toLowerCase().includes(filter)).slice(0, 50));
  else {
    section("Recent", saved(cfg.recents).slice(0, 5));
    section("Favorites", saved(cfg.favorites));
    for (const conn of cfg.connections) {
      const all = everything.filter(x => x.connectionId === conn.id);
      if (all.length <= 30) section(conn.name, all); else list.append(connEl("p", { className: "hint", textContent: `${conn.name} lists ${all.length} models. Type to search them.` }));
    }
  }
  if (!list.children.length) list.append(connEl("p", { className: "hint", textContent: filter ? "No model matches." : "No models yet. Open Connections to find a server or add a provider." }));
}

function bindConnections() {
  $("modelMenu").addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    $("modelMenu").style.top = $("chip").getBoundingClientRect().bottom + 6 + "px";
    $("menuFilter").value = "";
    renderMenu();
  });
  $("menuFilter").addEventListener("input", renderMenu);
  $("btnMenuSettings").addEventListener("click", () => { $("modelMenu").hidePopover(); $("chip").focus(); showView("settings"); });
  for (const [value, label] of [...Object.entries(HOSTED).map(([id, p]) => [id, p.name]), ["custom", "Other OpenAI-compatible"]]) $("hostedKind").appendChild(connEl("option", { value, textContent: label }));
  const fill = () => { $("hostedBase").value = HOSTED[$("hostedKind").value]?.base || ""; };
  $("hostedKind").addEventListener("change", fill);
  fill();
  $("btnAddHosted").addEventListener("click", async () => {
    const choice = $("hostedKind").value, base = $("hostedBase").value.trim().replace(/\/+$/, ""), key = $("hostedKey").value.trim(), status = text => { $("hostedStatus").textContent = text; };
    let url;
    try { url = new URL(base); } catch { return status("Enter the base URL, for example https://api.example.com/v1."); }
    if (!/^https?:$/.test(url.protocol)) return status("The base URL must start with http:// or https://.");
    const { kind, name, preset } = HOSTED[choice] || { kind: "openai", name: url.host };
    const conn = cfg.connections.find(c => c.kind === kind && c.base === base) || newConnection(kind, base, { name, ...(preset && { preset }) });
    if (!connectionOf(conn.id)) await saveCfg({ connections: [...cfg.connections, conn] });
    if (key) try { await saveSecret(conn.id, key); } catch (e) { status(`Added ${conn.name} without its key. ${e.message}`); return renderServers(); }
    $("hostedKey").value = "";
    status(`Reading ${conn.name}…`);
    const ok = await refreshModels(conn);
    status(ok ? `Added ${conn.name} · ${modelsOf(conn.id).filter(m => connListed(conn.id, m)).length} models` : `Added ${conn.name}, but its model list could not be read. Check the key and base URL.`);
    renderServers();
  });
  $("btnAddFallback").addEventListener("click", async () => {
    if (!$("fallbackAdd").value) return;
    const [connectionId, model] = JSON.parse($("fallbackAdd").value);
    await saveCfg({ fallbacks: [...cfg.fallbacks, { connectionId, model }] });
    renderFallbacks();
  });
  // subscription sign-in: a section only when a route file is loaded. background.js records the address a sign-in tab ends
  // on; the waiting sign-in finishes when that happens, or when a panel opens later.
  if (Object.keys(OAUTH).length) $("addHosted").after(connEl("details", { id: "subscriptions" }, connEl("summary", { textContent: "Sign in with a subscription" }),
    connEl("p", { className: "hint", textContent: "Use a subscription plan instead of an API key. Knowledge Wizard signs in on its own and never uses the sign-in of other apps. Its tokens stay in this browser." }),
    connEl("div", { id: "subscriptionList" })));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "session" || !("oauthLogin" in changes)) return;
    const login = changes.oauthLogin.newValue;
    if (login?.url) finishSignIn(login.kind, login.url); else renderSubscriptions();
  });
  chrome.storage.session.get("oauthLogin").then(({ oauthLogin }) => { if (oauthLogin?.url) finishSignIn(oauthLogin.kind, oauthLogin.url); });
  $("allowCloudFallback").addEventListener("change", () => saveCfg({ allowCloudFallback: $("allowCloudFallback").checked }));
  $("btnScan").addEventListener("click", scan);
  $("modelFilter").addEventListener("input", renderServers);
  $("btnCheck").addEventListener("click", async () => {
    const conn = connectionOf(cfg.selection?.connectionId);
    if (!conn) { $("connectionStatus").textContent = "Find models and select one first."; return; }
    $("btnCheck").disabled = true;
    $("connectionStatus").textContent = "Checking…";
    const reported = () => catalogEntry(cfg.selection)?.ctx, before = reported() ?? cfg.catalogs[conn.id]?.seen?.[cfg.model];
    const reached = await refreshModels(conn), after = reported(), typed = cfg.profiles[targetKey(cfg.selection)]?.contextTokens;
    $("connectionStatus").textContent = (modelsOf(conn.id).some(m => m.id === cfg.model) && reached ? "Connected · selected model is available" : reached ? "Server reached · selected model is no longer listed. Find models again." : "Cannot reach the server. Check the host, API key and server.") +
      (reached && before && after && after !== before ? ` · Context window now ${after.toLocaleString()} tokens (was ${before.toLocaleString()}).` +
        (typed ? ` Your setting of ${typed.toLocaleString()} tokens still applies.` : "") : "");
    $("btnCheck").disabled = false;
  });
  // models rotate, so a hosted list older than six hours is read again when the panel opens. fail open: a list that cannot be read
  // now stays as it was, and the next opening reads it
  for (const conn of cfg.connections) if (conn.kind !== "local" && Date.now() - (cfg.catalogs[conn.id]?.at || 0) > 6 * 3600e3) refreshModels(conn).catch(() => {});
}
