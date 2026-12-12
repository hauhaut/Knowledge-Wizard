// Subscription sign-in in Settings: off until allowed, the sign-in tab, finishing from a pasted or captured address, the
// signed-in card with the models the backend lists, a summary through the route, and signing out. The page's fetch plays the token
// endpoint and the backend; the model list is tests/fixtures/codex-models.json.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { storedSecrets } = require("./secrets-util.cjs");
const frames = require("../fixtures/responses-stream.cjs");
const listed = require("../fixtures/codex-models.json");

// OpenAI's token response: JWTs whose claims carry the account id
const jwt = claims => [{ alg: "RS256" }, claims].map(part => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".") + ".signature";
const TOKENS = { id_token: jwt({ exp: 2000000000, "https://api.openai.com/auth": { chatgpt_account_id: "acct-kw-1a2b" } }), access_token: jwt({ exp: 2000000000 }), refresh_token: "refresh-1" };

async function chatgpt(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(({ tokens, answer, listed }) => {
    const harness = window.fetch;
    window.tokenPosts = []; window.codexRequests = []; window.codexLists = 0; window.codexListed = listed;
    window.fetch = async (url, options = {}) => {
      if (url === "https://auth.openai.com/oauth/token") { tokenPosts.push(Object.fromEntries(new URLSearchParams(options.body))); return Response.json(tokens); }
      if (url === "https://chatgpt.com/backend-api/codex/models?client_version=99.0.0") { codexLists++; return Response.json(codexListed); }
      if (url !== "https://chatgpt.com/backend-api/codex/responses") return harness(url, options);
      codexRequests.push({ headers: options.headers, body: JSON.parse(options.body) });
      return new Response(answer, { headers: { "content-type": "text/event-stream" } });
    };
  }, { tokens: TOKENS, answer: frames.TEXT, listed });
  await page.locator("#gear").click();
  await page.locator("#subscriptions summary").click();
  return { page, route: page.locator(".subscription", { hasText: "ChatGPT" }) };
}
const allowAndStart = async route => {
  await route.getByLabel("Allow ChatGPT (Codex) sign-in").check();
  await route.getByRole("button", { name: "Sign in with ChatGPT" }).click();
};

test("ChatGPT sign-in is off until allowed, then finishes from the pasted address of the sign-in tab", async t => {
  const { page, route } = await chatgpt(t);
  assert.match(await route.textContent(), /Codex command-line app.*change or block it/);
  assert.equal(await route.getByRole("button", { name: "Sign in with ChatGPT" }).count(), 0, "nothing to click until the route is allowed");
  await allowAndStart(route);
  await page.waitForFunction(() => testCreatedTabs.length === 1);
  const authorize = new URL(await page.evaluate(() => testCreatedTabs[0]));
  assert.equal(authorize.origin + authorize.pathname, "https://auth.openai.com/oauth/authorize");
  await page.waitForFunction(() => /Finish signing in in the new tab/.test(document.querySelector(".subscription [role=status]").textContent));
  await route.getByLabel("Address of the ChatGPT sign-in tab").fill(`http://localhost:1455/auth/callback?code=PASTED&state=${authorize.searchParams.get("state")}`);
  await route.getByRole("button", { name: "Finish sign-in" }).click();
  await page.waitForFunction(() => document.querySelector(".subscription [role=status]")?.textContent === "Signed in · account …1a2b.");
  assert.deepEqual(await page.evaluate(() => tokenPosts.map(p => [p.grant_type, p.code])), [["authorization_code", "PASTED"]]);
  const card = page.locator(".server", { hasText: "ChatGPT (Codex)" });
  assert.match(await card.textContent(), /Signed in · account …1a2b\. Sign in and out under Sign in with a subscription/);
  assert.equal(await card.locator(".server-key").count(), 0, "no API key field for a subscription");
  // the eight models the backend's own picker shows, in its order; the four it hides (gpt-spare, two retiring, the checker) are not offered
  assert.deepEqual(await card.locator(".model-name").allTextContents(), ["gpt-9.2-quill", "gpt-9.2-atlas", "gpt-9.1-lens", "gpt-9.1-quill", "gpt-9-atlas", "gpt-9-quill", "gpt-9-pip", "gpt-8.6-pip"]);
  assert.equal(await card.locator(".model").first().locator(".model-det").textContent(), "ctx 500,000 · vision · always thinks · Quick everyday model for writing and code.");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("config")));
  assert.ok(!JSON.stringify(stored).includes("refresh-1"), "storage.local never holds the tokens");
  assert.equal((await page.evaluate(storedSecrets))[stored.connections.find(c => c.kind === "codex").id].refresh, "refresh-1", "the secrets database does");
});

test("a captured redirect finishes the sign-in without pasting, and a capture of another sign-in is refused", async t => {
  const { page, route } = await chatgpt(t);
  await allowAndStart(route);
  await page.waitForFunction(() => testSession.oauthLogin);
  // what background.js does when the tab reaches the loopback address
  await page.evaluate(() => chrome.storage.session.set({ oauthLogin: { ...testSession.oauthLogin, url: "http://localhost:1455/auth/callback?code=C&state=other" } }));
  await page.waitForFunction(() => /not from the sign-in that is waiting/.test(document.querySelector(".subscription [role=status]").textContent));
  await page.evaluate(() => chrome.storage.session.set({ oauthLogin: { ...testSession.oauthLogin, url: `http://localhost:1455/auth/callback?code=CAPTURED&state=${testSession.oauthLogin.state}` } }));
  await page.waitForFunction(() => document.querySelector(".subscription [role=status]")?.textContent === "Signed in · account …1a2b.");
  assert.deepEqual(await page.evaluate(() => tokenPosts.map(p => p.code)), ["CAPTURED"]);
});

// the harness captures the visible page as 2400 × 1200; Codex gets it at the size the Claude routes send, 1568 px long
test("a summary goes through the ChatGPT route with the account headers and a fitted image; signing out ends it", async t => {
  const { page, route } = await chatgpt(t);
  await allowAndStart(route);
  await page.waitForFunction(() => testSession.oauthLogin);
  await page.evaluate(() => chrome.storage.session.set({ oauthLogin: { ...testSession.oauthLogin, url: `http://localhost:1455/auth/callback?code=C&state=${testSession.oauthLogin.state}` } }));
  await page.waitForFunction(() => cfg.connections.some(c => c.kind === "codex" && modelsOf(c.id).length));
  await page.locator('.server .model:has-text("gpt-9-atlas") input').check();
  await page.locator("#btnBack").click();
  await page.evaluate(() => summarize("visual", 1));
  assert.equal(await page.locator("#err").isVisible(), false, await page.locator("#err").textContent());
  assert.equal(await page.locator("#sumBody p").first().textContent(), "ok");
  assert.match(await page.locator("#stats").textContent(), /gpt-9-atlas · ChatGPT \(Codex\) · cloud/);
  const sent = await page.evaluate(async () => {
    const { headers, body } = codexRequests[0], image = body.input[0].content.find(p => p.type === "input_image");
    const bitmap = await createImageBitmap(await (await fetch(image.image_url)).blob());
    return { account: headers["chatgpt-account-id"], auth: headers.Authorization.slice(0, 7), size: [bitmap.width, bitmap.height], cap: "max_output_tokens" in body };
  });
  assert.deepEqual(sent, { account: "acct-kw-1a2b", auth: "Bearer ", size: [1568, 784], cap: false });
  await page.locator("#gear").click();
  await route.getByRole("button", { name: "Sign out" }).click();
  await page.waitForFunction(() => document.querySelector(".subscription [role=status]")?.textContent === "Not signed in.");
  assert.deepEqual(await page.evaluate(storedSecrets), {}, "signing out deleted the pair from the secrets database");
});

test("turning the route off signs out and stops a waiting sign-in", async t => {
  const { page, route } = await chatgpt(t);
  await allowAndStart(route);
  await page.waitForFunction(() => testSession.oauthLogin);
  await route.getByLabel("Allow ChatGPT (Codex) sign-in").uncheck();
  await page.waitForFunction(() => !testSession.oauthLogin);
  assert.equal(await route.getByRole("button", { name: "Sign in with ChatGPT" }).count(), 0);
  assert.deepEqual(await page.evaluate(() => cfg.signIns), { codex: false });
});

// What the plan offers changes: Refresh models reads the backend's list again, and a selected model that has left it is said so,
// with the model the backend now lists first
test("Refresh models reads the plan's list again, and a selected model that left it is flagged with the first one listed", async t => {
  const { page, route } = await chatgpt(t);
  await allowAndStart(route);
  await page.waitForFunction(() => testSession.oauthLogin);
  await page.evaluate(() => chrome.storage.session.set({ oauthLogin: { ...testSession.oauthLogin, url: `http://localhost:1455/auth/callback?code=C&state=${testSession.oauthLogin.state}` } }));
  const card = page.locator(".server", { hasText: "ChatGPT (Codex)" });
  await card.locator('.model:has-text("gpt-9-pip") input').check();
  await page.evaluate(() => { codexListed = { models: codexListed.models.filter(m => m.slug !== "gpt-9-pip") }; });
  await card.getByRole("button", { name: "Refresh models" }).click();
  await page.waitForFunction(() => document.querySelector(".server [role=status]")?.textContent === "Models updated.");
  assert.equal(await page.evaluate(() => codexLists), 2, "once at sign-in, once now");
  assert.deepEqual(await page.locator(".server", { hasText: "ChatGPT (Codex)" }).locator(".model-name").allTextContents(), ["gpt-9.2-quill", "gpt-9.2-atlas", "gpt-9.1-lens", "gpt-9.1-quill", "gpt-9-atlas", "gpt-9-quill", "gpt-8.6-pip"]);
  await page.locator("#btnBack").click();
  assert.equal(await page.locator("#modelNoticeText").textContent(), "gpt-9-pip is no longer listed.");
  await page.getByRole("button", { name: "Use gpt-9.2-quill" }).click();
  await page.waitForFunction(() => cfg.model === "gpt-9.2-quill");
  assert.equal(await page.locator("#modelNotice").isVisible(), false);
});

// Policy: a shared build drops the route by leaving its file out, and the panel then offers no such sign-in
test("a build without the route's file offers no subscription sign-in, and the Anthropic API key stays", async t => {
  const page = await openPanel(t, { omit: ["src/models/codex-sub.js"] });
  await page.locator("#gear").click();
  assert.equal(await page.locator("#subscriptions").count(), 0);
  assert.equal(await page.locator("#hostedKind option[value=anthropic]").count(), 1);
});

for (const width of [320, 380]) test(`the subscription section fits a ${width}px panel and passes accessibility checks`, async t => {
  const { page, route } = await chatgpt(t, { width });
  await allowAndStart(route);
  await route.getByRole("button", { name: "Finish sign-in" }).waitFor();
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document.getElementById("subscriptions"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
});
