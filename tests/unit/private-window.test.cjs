const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel, brokenExtension } = require("./loader.cjs");

// Firefox gives an extension no database in a private window, so its keys can be neither read nor saved there: setSecrets refuses with a
// message that says so, and the panel shows it once when it opens. The buttons that save or remove the transcription, speech and search
// keys let that refusal go unread: the click did nothing visible. Each says it again where the user acted.
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };
const CLOUD = { id: "cloud-1", kind: "openai", name: "Cloud", base: "https://api.openai.com/v1" };
const SAID = /^The API keys and sign-ins saved in Knowledge Wizard cannot be reached here \(Firefox keeps no extension database in private windows: use a normal window\), so nothing that needs one is sent\.$/;

async function inPrivateWindow() {
  const h = panel({ stored: { cfgVersion: 1, rememberHistory: false, followUps: "off", connections: [CLOUD], selection: { connectionId: "cloud-1", model: "gpt-test" } }, extension: brokenExtension() });
  h.chrome.extension = { inIncognitoContext: true };
  await h.run("loadCfg()"); await h.run("init()");
  return h;
}

test("saving or removing the transcription, speech and search keys in a window with no secrets database says why, and keeps what was typed", { timeout: 20000 }, async () => {
  const h = await inPrivateWindow();
  assert.match(h.node("err").textContent, SAID, "said once when the panel opened");
  for (const [field, save, clear] of [["audioKey", "btnAudioKey", "btnAudioKeyClear"], ["speechKey", "btnSpeechKey", "btnSpeechKeyClear"], ["braveKey", "btnBraveKey", "btnBraveKeyClear"]]) {
    for (const button of [save, clear]) {
      h.node("err").textContent = "";
      h.node(field).value = "typed-in-a-private-window";
      h.node(button).click();
      await tick();
      assert.match(h.node("err").textContent, SAID, `${button} says it again`);
      assert.equal(h.node(field).value, "typed-in-a-private-window", `${button} leaves the typed key where it was`);
    }
  }
});

test("in a normal window the same buttons save and remove the keys, and say nothing", { timeout: 20000 }, async () => {
  const h = panel({ stored: { cfgVersion: 1, rememberHistory: false, followUps: "off", connections: [CLOUD], selection: { connectionId: "cloud-1", model: "gpt-test" } } });
  await h.run("loadCfg()"); await h.run("init()");
  for (const [id, field, save, clear] of [["audio", "audioKey", "btnAudioKey", "btnAudioKeyClear"], ["speech", "speechKey", "btnSpeechKey", "btnSpeechKeyClear"], ["search-brave", "braveKey", "btnBraveKey", "btnBraveKeyClear"]]) {
    h.node(field).value = "typed-key-0123456789";
    h.node(save).click();
    await tick(20);
    assert.equal((await h.secrets())[id]?.apiKey, "typed-key-0123456789", `${save} saved it`);
    h.node(clear).click();
    await tick(20);
    assert.equal((await h.secrets())[id], undefined, `${clear} removed it`);
  }
  assert.equal(h.node("err").textContent, "");
});

// Unticking "Allow … sign-in" signs the route out. In a private window the sign-out cannot reach the database, and the switch is saved
// off all the same, with the reason shown
test("switching a sign-in route off in a window with no secrets database saves the switch and says why the sign-out failed", { timeout: 20000 }, async () => {
  const h = panel({ stored: { cfgVersion: 1, rememberHistory: false, followUps: "off", signIns: { codex: true }, connections: [CLOUD, { id: "codex-1", kind: "codex", name: "ChatGPT (Codex)", base: "https://chatgpt.com/backend-api/codex" }] }, extension: brokenExtension() });
  h.chrome.extension = { inIncognitoContext: true };
  await h.run("loadCfg()"); await h.run("init()");
  await h.run("renderSubscriptions()");
  h.node("err").textContent = "";
  const find = el => el?.type === "checkbox" ? el : (el?.children || []).map(find).find(Boolean);
  const allow = find(h.node("subscriptionList"));
  allow.checked = false;
  await allow.listeners.change();
  assert.deepEqual(h.store.signIns, { codex: false });
  assert.match(h.node("err").textContent, SAID);
});
