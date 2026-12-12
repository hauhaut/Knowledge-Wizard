const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { storedSecrets } = require("./secrets-util.cjs");

// The server at `origin` wants the key typed below: it turns away a request without it, as a server started with an API key does, and
// Find models then sends the key and keeps it for that server (connections.js discover)
const wantsKey = (page, origin) => page.evaluate(origin => {
  const fetch = window.fetch;
  window.fetch = (url, options = {}) => String(url).startsWith(origin + "/") && options.headers?.Authorization !== "Bearer typed-secret-key" ? Promise.resolve(new Response("", { status: 401 })) : fetch(url, options);
}, origin);

test("Find models adds one connection per server, keeps existing ones and stores the key as a secret", async t => {
  const page = await openPanel(t);
  await wantsKey(page, "http://another.test:30000");
  await page.locator("#gear").click();
  await page.locator("#hosts").fill("another.test:30000");
  await page.locator("#apiKey").fill("typed-secret-key");
  await page.locator("#btnScan").click();
  await page.waitForFunction(() => cfg.connections.length === 2);
  assert.deepEqual(await page.evaluate(() => cfg.connections.map(c => [c.kind, c.base])), [["local", "http://model.test"], ["local", "http://another.test:30000"]]);
  assert.equal(await page.locator("#apiKey").inputValue(), "", "the key is never rendered after saving");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("config"))), secrets = await page.evaluate(storedSecrets);
  const added = stored.connections[1];
  assert.equal(secrets[added.id].apiKey, "typed-secret-key");
  assert.equal(secrets[stored.connections[0].id], undefined, "only servers found with this key receive it");
  assert.ok(!JSON.stringify(stored).includes("typed-secret-key"), "no key in storage.local");
  assert.equal(await page.locator(".server").count(), 2);
});

test("removing a connection clears its models, key and profiles, and the selection that pointed at it", async t => {
  const page = await openPanel(t);
  await wantsKey(page, "http://model.test");
  await page.locator("#gear").click();
  await page.locator("#apiKey").fill("typed-secret-key");
  await page.locator("#hosts").fill("model.test:80");
  await page.locator("#btnScan").click();
  await page.locator(".server .model").first().waitFor();
  assert.equal(Object.keys(await page.evaluate(storedSecrets)).length, 1, "the key was saved");
  await page.locator('.server button[data-remove]').click();
  await page.waitForFunction(() => cfg.connections.length === 0);
  assert.deepEqual(await page.evaluate(() => [cfg.selection, cfg.model, Object.keys(cfg.catalogs), Object.keys(cfg.profiles), Object.keys(secrets)]), [null, "", [], [], []]);
  assert.deepEqual(await page.evaluate(storedSecrets), {}, "and the secrets database no longer holds it");
  assert.equal(await page.locator("#modelName").textContent(), "Choose a model");
  assert.equal(await page.locator(".server").count(), 0);
});

test("a connection whose key cannot be deleted stays, with the selection that points at it, and the panel says why", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  await page.locator(".server button[data-remove]").waitFor();
  const before = await page.evaluate(() => { secretsError = new Error("The API keys and sign-ins saved in Knowledge Wizard cannot be reached here."); return [cfg.connections.length, cfg.selection]; });
  await page.locator(".server button[data-remove]").first().click();
  await page.locator("#err").waitFor();
  assert.match(await page.locator("#err").textContent(), /^Could not remove .+\. The API keys and sign-ins saved in Knowledge Wizard cannot be reached here\.$/);
  assert.deepEqual(await page.evaluate(() => [cfg.connections.length, cfg.selection]), before);
});

test("a server without listed models still shows its card so it can be removed", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  assert.equal(await page.locator(".server").count(), 1);
  assert.match(await page.locator(".server").textContent(), /model\.test/);
  await page.locator("#modelFilter").fill("nothing matches this");
  assert.equal(await page.locator(".server").count(), 0);
});

// First open (connections-ui.js firstOpenScan): with nothing set up, the panel reads the model lists of the common ports on localhost.
// window.testLocal answers per address: { "http://localhost:1234": [models], … }; every other address refuses, as a closed port does.
async function firstOpen(t, servers) {
  return openPanel(t, { noModel: true, beforeLoad: context => context.addInitScript(servers => {
    window.testLocal = servers;
    window.testLocalAsked = 0;
    const local = url => Object.keys(testLocal).find(base => String(url).startsWith(base + "/"));
    const before = window.fetch;
    let wrapped;
    // the harness sets its fetch before or after this script (Playwright does not order context and page init scripts): whatever it
    // sets, or has set, is wrapped so that localhost is this test's
    Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: harness => {
      wrapped = async (url, options) => {
        if (!String(url).startsWith("http://localhost")) return harness(url, options);
        if (String(url).endsWith("/v1/models")) testLocalAsked++;
        const base = local(url);
        if (!base) throw new TypeError("Failed to fetch");
        return String(url).endsWith("/v1/models") ? Response.json({ data: testLocal[base] }) : new Response("", { status: 404 });
      };
    } });
    window.fetch = before;
  }, servers) });
}

test("on first open the one model on this machine is offered, and taking the offer connects it", async t => {
  const page = await firstOpen(t, { "http://localhost:1234": [{ id: "qwen-local" }] });
  await page.locator("#firstFound").waitFor();
  assert.equal(await page.locator("#firstFound").textContent(), "Found qwen-local on this machine: a model server on localhost:1234. Use it");
  assert.deepEqual(await page.evaluate(() => [cfg.connections.length, cfg.selection]), [0, null], "nothing is kept before the offer is taken");
  await page.locator("#firstFound button").click();
  await page.waitForFunction(() => document.getElementById("modelName").textContent === "qwen-local");
  assert.equal(await page.locator("#firstFound").textContent(), "Connected to qwen-local. The model button at the top changes it.");
  assert.deepEqual(await page.evaluate(() => cfg.connections.map(c => c.base)), ["http://localhost:1234"]);
});

test("on first open several models are offered with the model menu, and nothing found leaves the welcome as it was", async t => {
  const page = await firstOpen(t, { "http://localhost:1234": [{ id: "a" }, { id: "b" }], "http://localhost:11434": [{ id: "c" }] });
  await page.locator("#firstFound").waitFor();
  assert.equal(await page.locator("#firstFound").textContent(), "Found 3 models on this machine: a model server on localhost:1234, a model server on localhost:11434. Choose a model");
  await page.locator("#firstFound button").click();
  await page.locator("#modelMenu").waitFor();
  assert.equal(await page.evaluate(() => cfg.connections.length), 2);
  assert.equal(await page.locator("#firstFound").isVisible(), false);
  const none = await firstOpen(t, {});
  await none.waitForFunction(() => testLocalAsked === 6); // the six common ports, all refused
  await none.evaluate(() => new Promise(resolve => setTimeout(resolve)));
  assert.equal(await none.locator("#firstFound").isVisible(), false);
});
