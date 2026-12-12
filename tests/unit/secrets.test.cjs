// Where the API keys and sign-in tokens live (history.js kwSecretsRead/kwSecretsWrite, settings.js): the extension's own IndexedDB
// database "knowledge-wizard-secrets", which content scripts cannot open (they get the page's), instead of storage.local, which
// Firefox lets them read. What is stored is read with IndexedDB itself (tests/browser/secrets-util.cjs), never
// with the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel, brokenExtension, viewOf } = require("./loader.cjs");

const plain = value => JSON.parse(JSON.stringify(value));
const until = async (check, what) => { for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail("never: " + what); };
const PAIR = { access: "access-1", refresh: "refresh-1", expires: 2000000000000, accountId: "acct-1a2b" };
// what an earlier 1.0 build left in storage.local: a hosted key, a sign-in pair, and a server that still sends 0.9.3's key
const EARLIER = { "openrouter-1": { apiKey: "sk-or-earlier" }, "codex-2": PAIR, "local-3": { apiKey: "sk-legacy-093" } };
const SERVER = { id: "local-3", kind: "local", name: "localhost:8000", base: "http://localhost:8000" };

test("the keys an earlier build kept in storage.local move into the database: copied, read back, then removed there; 0.9.3's key stays", { timeout: 20000 }, async () => {
  const h = panel({ stored: { cfgVersion: 1, connections: [SERVER], apiKey: "sk-legacy-093", secrets: EARLIER } });
  await h.run("loadCfg()");
  assert.deepEqual(plain(await h.secrets()), EARLIER);
  assert.equal("secrets" in h.store, false, "storage.local holds them no more");
  assert.deepEqual(plain(h.run("secrets")), EARLIER);
  // the rollback rule: 0.9.3 reads apiKey, and a connection still sends it
  assert.equal(h.store.apiKey, "sk-legacy-093");
  // loading again, here and in another view, changes nothing
  const before = JSON.stringify(h.store);
  await h.run("loadCfg()");
  const other = viewOf(h);
  await other.run("loadCfg()");
  assert.deepEqual(plain(await h.secrets()), EARLIER);
  assert.deepEqual(plain(other.run("secrets")), EARLIER);
  assert.equal(JSON.stringify(h.store), before);
});

test("a move that stopped before removing the old copy leaves the database alone the next time: what it holds is newer", { timeout: 20000 }, async () => {
  const h = panel({ stored: { cfgVersion: 1, secrets: EARLIER } });
  await h.run("loadCfg()");
  await h.run('saveSecret("zai-4", "sk-zai-later")');
  h.store.secrets = EARLIER; // as if the browser had stopped between the copy and the removal
  const next = viewOf(h);
  await next.run("loadCfg()");
  assert.deepEqual(plain(await h.secrets()), { ...EARLIER, "zai-4": { apiKey: "sk-zai-later" } });
  assert.equal("secrets" in h.store, false);
  assert.equal(next.run('secrets["zai-4"].apiKey'), "sk-zai-later");
});

test("a key saved or removed in one view reaches the other views; the message that tells them carries no key", { timeout: 20000 }, async () => {
  const a = panel({ stored: { cfgVersion: 1 } }), b = viewOf(a);
  await a.run("loadCfg()");
  await b.run("loadCfg()");
  const heard = [], ear = new a.extension.BroadcastChannel("knowledge-wizard-secrets"); // where any page of the extension can listen
  ear.onmessage = event => heard.push(event.data);
  await a.run('saveSecret("openrouter-1", "sk-or-typed")');
  await until(() => b.run('secrets["openrouter-1"]?.apiKey') === "sk-or-typed", "the other view has the key");
  await b.run('setSecrets(Object.fromEntries(Object.entries(secrets).filter(([id]) => id !== "openrouter-1")))');
  await until(() => !a.run('"openrouter-1" in secrets'), "the removal reached the first view");
  assert.deepEqual(plain(await a.secrets()), {});
  ear.close();
  assert.ok(heard.length >= 2, "each save was announced");
  assert.ok(!JSON.stringify(heard).includes("sk-or-typed"));
});

test("a save made while this view reads another view's save keeps this view's copy equal to the database", { timeout: 20000 }, async () => {
  const a = panel({ stored: { cfgVersion: 1 } }), b = viewOf(a);
  await a.run("loadCfg()");
  await b.run("loadCfg()");
  // b saves as soon as it hears of a's save, so its own save starts while it reads a's
  b.run('const once = new BroadcastChannel("knowledge-wizard-secrets"); once.onmessage = () => { once.close(); saveSecret("speech", "sk-speech-b"); }');
  await a.run('saveSecret("audio", "sk-audio-a")');
  await until(async () => JSON.stringify(plain(await a.secrets())) === JSON.stringify(plain(b.run("secrets"))) && b.run('secrets.speech?.apiKey') === "sk-speech-b", "b's copy settles on the database");
  await until(async () => JSON.stringify(plain(a.run("secrets"))) === JSON.stringify(plain(await a.secrets())), "a's copy settles on the database");
});

test("once a save is done, this view's copy holds it, even when its read for an earlier save answers in between", { timeout: 20000 }, async () => {
  const a = panel({ stored: { cfgVersion: 1 } });
  await a.run("loadCfg()");
  // the second save starts once a has heard of its first (a page hears its own saves too), so the read for the first is on its way
  a.run(`globalThis.second = new Promise(done => { const once = new BroadcastChannel("knowledge-wizard-secrets");
    once.onmessage = () => { once.close(); done(saveSecret("speech", "sk-speech").then(() => JSON.stringify(secrets))); }; })`);
  await a.run('saveSecret("audio", "sk-audio")');
  assert.deepEqual(JSON.parse(await a.run("second")), { audio: { apiKey: "sk-audio" }, speech: { apiKey: "sk-speech" } });
});

test("two views saving at the same moment keep both saves, and a renewal is not written back over by a view that removes another key", { timeout: 20000 }, async () => {
  const a = panel({ stored: { cfgVersion: 1 } }), b = viewOf(a);
  await a.run(`loadCfg().then(() => setSecrets({ "codex-2": ${JSON.stringify(PAIR)}, "openrouter-1": { apiKey: "sk-or" } }))`);
  await b.run("loadCfg()");
  // neither view has heard of the other's save when it makes its own
  await Promise.all([a.run('saveSecret("audio", "sk-audio-a")'), b.run('saveSecret("speech", "sk-speech-b")')]);
  assert.deepEqual(Object.keys(plain(await a.secrets())).sort(), ["audio", "codex-2", "openrouter-1", "speech"]);
  // b renews the sign-in while a, holding the old pair, removes another key
  const renewed = { ...PAIR, access: "access-2", refresh: "refresh-2" };
  await Promise.all([b.run(`oauthSave({ id: "codex-2" }, ${JSON.stringify(renewed)})`), a.run('setSecrets(Object.fromEntries(Object.entries(secrets).filter(([id]) => id !== "openrouter-1")))')]);
  const stored = plain(await a.secrets());
  assert.equal(stored["codex-2"].refresh, "refresh-2", "the renewed pair stays");
  assert.equal("openrouter-1" in stored, false);
});

test("a save that cannot be written leaves this view's copy as it was, so a later save does not drop the key", { timeout: 20000 }, async () => {
  const a = panel({ stored: { cfgVersion: 1 } });
  await a.run('loadCfg().then(() => setSecrets({ "one": { apiKey: "sk-one" } }))');
  a.run('globalThis.kwKeep = kwSecretsWrite; kwSecretsWrite = async () => { throw new Error("The disk is full."); }');
  assert.equal(await a.run('setSecrets({}).then(() => "removed", e => e.message)'), "The disk is full.");
  assert.deepEqual(plain(a.run("secrets")), { one: { apiKey: "sk-one" } });
  a.run("kwSecretsWrite = globalThis.kwKeep");
  await a.run('saveSecret("two", "sk-two")');
  assert.deepEqual(Object.keys(plain(await a.secrets())).sort(), ["one", "two"]);
});

test("when the database cannot be opened, nothing that needs a key is sent, the keys stay where they were, and no key is written anywhere", { timeout: 20000 }, async () => {
  const HOSTED = { id: "openrouter-1", kind: "openrouter", name: "OpenRouter", base: "https://openrouter.ai/api/v1" };
  const h = panel({ stored: { cfgVersion: 1, connections: [HOSTED, SERVER], selection: { connectionId: "openrouter-1", model: "m" }, rememberHistory: false, secrets: EARLIER }, extension: brokenExtension() });
  await h.run("loadCfg()"); // the panel still loads
  const ask = target => h.run(`(async () => { try { for await (const d of chatStream({ messages: [{ role: "user", content: "Q" }], max_tokens: 50 }, new AbortController().signal, { noFallback: true, target: ${JSON.stringify(target)} })) {} return "sent"; } catch (e) { return e.message; } })()`);
  assert.match(await ask({ connectionId: "openrouter-1", model: "m" }), /^The API keys and sign-ins saved in Knowledge Wizard cannot be reached here \(A mutation operation was attempted on a database that did not allow mutations\.\), so nothing that needs one is sent\.$/);
  assert.equal(h.calls.length, 0, "the hosted request was never made");
  // a server found by discovery may need no key: it is asked without one
  const local = ask({ connectionId: "local-3", model: "m" });
  await until(() => h.calls.length === 1, "the server on this machine was asked");
  assert.equal(h.calls[0].headers.Authorization, undefined);
  h.calls[0].reject(new DOMException("stop", "AbortError"));
  await local;
  // the same for transcription: a server on this network is asked without a key, a hosted one is not asked
  assert.equal(h.run('cfg.audio = { base: "http://localhost:9000/v1", model: "whisper", language: "" }; audioTarget().key'), "");
  assert.throws(() => h.run('cfg.audio = { base: "https://api.openai.com/v1", model: "whisper-1", language: "" }; audioTarget()'), /cannot be reached here/);
  // saving is refused, so the unread keys are never replaced by the one typed
  assert.match(await h.run('saveSecret("zai-4", "sk-typed").then(() => "saved", e => e.message)'), /cannot be reached here/);
  assert.equal(JSON.stringify(h.store).includes("sk-typed"), false);
  assert.deepEqual(h.store.secrets, EARLIER, "the earlier build's copy stays until it can be moved");
  // in a Firefox private window, the message says why
  const inPrivate = panel({ stored: { cfgVersion: 1, connections: [HOSTED] }, extension: brokenExtension() });
  inPrivate.chrome.extension = { inIncognitoContext: true };
  await inPrivate.run("loadCfg()");
  assert.match(await inPrivate.run('saveSecret("zai-4", "k").catch(e => e.message)'), /\(Firefox keeps no extension database in private windows: use a normal window\)/);
});

// README, troubleshooting: in a Firefox private window keys "cannot be reached here". Each control that needs them says so where it was
// used and stays usable: Find models with a key typed, a hosted card's Check key, Refresh models and Save key, and Add connection
test("where the keys cannot be read, Find models, Check key, Refresh models, Save key and Add connection say why and stay usable", { timeout: 20000 }, async () => {
  const HOSTED = { id: "openrouter-1", kind: "openrouter", name: "OpenRouter", base: "https://openrouter.ai/api/v1" }, unreachable = /cannot be reached here/;
  const h = panel({ stored: { cfgVersion: 1, rememberHistory: false, followUps: "off", connections: [HOSTED], catalogs: { [HOSTED.id]: { at: Date.now(), models: [{ id: "m" }] } } }, extension: brokenExtension(),
    route: (url, { headers }) => /\/v1\/models$/.test(url) ? (headers?.Authorization ? Response.json({ data: [{ id: "m" }] }) : new Response("", { status: 401 })) : new Response("", { status: 404 }) }); // servers that want the key
  await h.run("init()");
  h.node("hosts").value = "localhost"; h.node("apiKey").value = "typed-in-private-window";
  await h.node("btnScan").click()?.catch(() => {});
  assert.deepEqual([h.node("scanStatus").textContent.match(unreachable)?.[0], h.node("btnScan").disabled], ["cannot be reached here", false], h.node("scanStatus").textContent);
  const card = () => h.node("servers").children.at(-1); // the hosted connection's card, as last drawn
  const [refresh, check] = card().children[1].children;
  await check.click()?.catch(() => {});
  assert.match(card().children[2].textContent, unreachable, "Check key");
  await refresh.click()?.catch(() => {});
  assert.deepEqual([card().children[2].textContent.match(unreachable)?.[0], card().children[1].children[0].disabled], ["cannot be reached here", false], "Refresh models");
  const [keyInput, save] = card().children[3].children[1].children;
  keyInput.value = "sk-typed";
  h.node("err").textContent = ""; h.run("hideError()"); // said once when the panel opened
  await save.click()?.catch(() => {});
  assert.deepEqual([h.node("err").textContent.match(unreachable)?.[0], h.node("err").hidden], ["cannot be reached here", false], "Save key");
  h.node("hostedKind").value = "custom"; h.node("hostedBase").value = "https://api.example.test/v1"; h.node("hostedKey").value = "sk-typed";
  await h.node("btnAddHosted").click()?.catch(() => {});
  assert.match(h.node("hostedStatus").textContent, unreachable, "Add connection");
});

test("a 0.9.3 configuration is not upgraded while the database cannot be opened, so its key is never dropped", { timeout: 20000 }, async () => {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "m", apiKey: "sk-legacy-093", servers: [{ base: "http://localhost:8000", models: [{ id: "m" }] }] }, extension: brokenExtension() });
  await h.run("loadCfg()");
  assert.equal(h.store.cfgVersion, undefined);
  assert.equal(h.store.apiKey, "sk-legacy-093");
  assert.equal("secrets" in h.store, false);
});

// 1.2 has no Claude subscription route (settings.js loadCfg): what 1.1 saved for one goes when the panel opens, and nothing else does
test("a Claude subscription connection saved by 1.1 is removed with its tokens and everything that pointed at it", { timeout: 20000 }, async () => {
  const CLAUDE = { id: "claude-9", kind: "claude", name: "Claude subscription", base: "https://api.anthropic.com/v1" }, KEPT = { id: "openrouter-1", kind: "openrouter", name: "OpenRouter", base: "https://openrouter.ai/api/v1" };
  const mine = model => ({ connectionId: "claude-9", model }), theirs = { connectionId: "openrouter-1", model: "vendor/m:free" };
  const h = panel({ stored: {
    cfgVersion: 1, rememberHistory: false, connections: [KEPT, CLAUDE], selection: mine("claude-sonnet-5-5"), fallbacks: [mine("claude-haiku-5-5"), theirs], favorites: [theirs, mine("claude-opus-5-5")], recents: [mine("claude-sonnet-5-5"), theirs],
    catalogs: { "claude-9": { at: 1, models: [{ id: "claude-sonnet-5-5" }] }, "openrouter-1": { at: 1, models: [{ id: "vendor/m:free", free: true }] } },
    modelProfiles: { [JSON.stringify(["claude-9", "claude-sonnet-5-5"])]: { level: "high" }, [JSON.stringify(["openrouter-1", "vendor/m:free"])]: { level: "low" } },
    signIns: { codex: true, claude: true }, secrets: { "claude-9": { ...PAIR, access: "sk-ant-oat-1", refresh: "sk-ant-ort-1" }, "openrouter-1": { apiKey: "sk-or-kept" }, "codex-2": PAIR },
  } });
  await h.run("loadCfg()");
  assert.deepEqual(plain(await h.secrets()), { "openrouter-1": { apiKey: "sk-or-kept" }, "codex-2": PAIR }, "the tokens are gone from the database");
  assert.ok(!JSON.stringify(h.store).includes("claude"), "nothing in storage.local names it: " + JSON.stringify(h.store).match(/.{0,40}claude.{0,40}/)?.[0]);
  assert.deepEqual(plain([h.store.connections, h.store.selection, h.store.fallbacks, h.store.favorites, h.store.recents, h.store.signIns]), [[KEPT], null, [theirs], [theirs], [theirs], { codex: true }]);
  assert.deepEqual(Object.keys(h.store.catalogs), ["openrouter-1"]);
  assert.deepEqual(plain(h.store.modelProfiles), { [JSON.stringify(["openrouter-1", "vendor/m:free"])]: { level: "low" } });
  assert.deepEqual(plain(h.run("[cfg.connections.map(c => c.id), cfg.selection, Object.keys(secrets).sort()]")), [["openrouter-1"], null, ["codex-2", "openrouter-1"]]);
  // a panel without such a connection writes nothing
  const clean = panel({ stored: { cfgVersion: 1, connections: [KEPT], signIns: { codex: true } } }), before = JSON.stringify(clean.store);
  await clean.run("loadCfg()");
  assert.equal(JSON.stringify(clean.store), before);
});
