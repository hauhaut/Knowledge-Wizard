// background.js records the loopback address a sign-in redirects to (the full address, query included,
// reaches tabs.onUpdated although nothing listens there) and closes that tab.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const src = require("../src.cjs");
const vm = require("node:vm");

function background(session = {}) {
  const removed = [], listeners = {};
  const chrome = {
    runtime: { onInstalled: { addListener() {} }, onMessage: { addListener() {} }, sendMessage: async () => {}, onStartup: { addListener() {} } },
    alarms: { onAlarm: { addListener() {} } }, notifications: { onClicked: { addListener() {} } }, // digests (tests/unit/digests.test.cjs)
    contextMenus: { create() {}, onClicked: { addListener() {} } },
    sidePanel: { open: async () => {}, setPanelBehavior: async () => {} },
    commands: { onCommand: { addListener() {} } },
    action: { onClicked: { addListener() {} } },
    storage: { session: { get: async key => key in session ? { [key]: structuredClone(session[key]) } : {}, set: async patch => { Object.assign(session, structuredClone(patch)); } }, local: {}, onChanged: { addListener() {} } },
    tabs: { onUpdated: { addListener: fn => { listeners.updated = fn; } }, remove: async id => { removed.push(id); } },
  };
  vm.runInNewContext(readFileSync(src("background.js"), "utf8"), { chrome, Date, URL, syncHighlightScripts: async () => {} }, { filename: "background.js" });
  return { session, removed, update: (tabId, info) => listeners.updated(tabId, info, { id: tabId }) };
}
const LOGIN = { kind: "codex", verifier: "v", state: "s", redirect: "http://localhost:1455/auth/callback" };

test("the redirect of the waiting sign-in is recorded with its query and its tab is closed", async () => {
  const bg = background({ oauthLogin: LOGIN });
  // the fixture's Codex-shaped address
  await bg.update(31, { url: "http://localhost:1455/auth/callback?code=CODEXCODE&state=s" });
  assert.deepEqual(bg.session.oauthLogin, { ...LOGIN, url: "http://localhost:1455/auth/callback?code=CODEXCODE&state=s" });
  assert.deepEqual(bg.removed, [31]);
});

// RFC 6749 §10.12: the state ties a redirect to the request that started it. A page can open the loopback address itself, with an
// attacker's code or an error text; what it opens is not the waiting sign-in's, so it is neither recorded nor closed.
test("a page that opens the callback address with a query of its own changes nothing: only the waiting sign-in's state is recorded", async () => {
  const bg = background({ oauthLogin: LOGIN });
  for (const url of ["http://localhost:1455/auth/callback?code=ATTACKER", "http://localhost:1455/auth/callback?code=ATTACKER&state=guess", "http://localhost:1455/auth/callback?error=access_denied&error_description=Visit%20evil.test"])
    await bg.update(35, { url });
  assert.deepEqual([bg.session.oauthLogin, bg.removed], [LOGIN, []]);
  await bg.update(36, { url: "http://localhost:1455/auth/callback?code=REAL&state=s" });
  assert.deepEqual([bg.session.oauthLogin.url, bg.removed], ["http://localhost:1455/auth/callback?code=REAL&state=s", [36]]);
});

test("a later redirect replaces the recorded one, so a stale tab cannot block the sign-in", async () => {
  const bg = background({ oauthLogin: { ...LOGIN, url: "http://localhost:1455/auth/callback?code=OLD&state=old" } });
  await bg.update(32, { url: "http://localhost:1455/auth/callback?code=NEW&state=s" });
  assert.equal(bg.session.oauthLogin.url, "http://localhost:1455/auth/callback?code=NEW&state=s");
});

test("other addresses, other ports and updates without an address are left alone", async () => {
  const bg = background({ oauthLogin: LOGIN });
  for (const info of [{ status: "complete" }, { url: "https://example.com/?code=x" }, { url: "http://localhost:1456/auth/callback?code=x" }, { url: "http://localhost:1455/auth/callbackx?code=x" }, { url: "http://localhost:1455/" }])
    await bg.update(33, info);
  assert.deepEqual(bg.session.oauthLogin, LOGIN);
  assert.deepEqual(bg.removed, []);
});

test("without a waiting sign-in nothing is recorded", async () => {
  const bg = background();
  await bg.update(34, { url: "http://localhost:1455/auth/callback?code=x&state=s" });
  assert.deepEqual([bg.session, bg.removed], [{}, []]);
});
