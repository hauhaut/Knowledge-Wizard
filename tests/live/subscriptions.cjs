// Live check of the ChatGPT subscription route from the real extension. Not part of npm test.
//   node tests/live/subscriptions.cjs [profile-dir]
// Opens Chromium with this extension and a persistent profile (default: <tmp>/kw-live-profile), so a sign-in made through
// Knowledge Wizard survives between runs. If the route is not signed in yet, the script allows it and presses Sign in:
// finish the sign-in in the tab that opens. Every request then goes from the panel page, so Origin and User-Agent are the
// browser's. One JSON line per check: status, events seen and usage. Tokens stay inside the extension and are never printed;
// the script never calls a token endpoint itself (the extension renews its own grant when it has to).
const { resolve, join } = require("node:path");
const { tmpdir } = require("node:os");
const { chromium } = require("playwright");

const [profile = join(tmpdir(), "kw-live-profile")] = process.argv.slice(2);
const out = (label, value) => console.log(JSON.stringify({ label, ...value }));

// one request through chatStream: what arrived, never the text itself
const ask = (panel, model, opts) => panel.evaluate(async ({ model, opts }) => {
  const conn = cfg.connections.find(c => c.kind === "codex"), r = { status: 200, textDeltas: 0, reasoningDeltas: 0, answerChars: 0, fin: null, usage: null, error: null };
  try {
    for await (const d of chatStream({ messages: [{ role: "user", content: "What is 17 times 23? Reply with just the number." }], max_tokens: 400 }, new AbortController().signal, { ...opts, noFallback: true, target: { connectionId: conn.id, model } })) {
      if (d.c) { r.textDeltas++; r.answerChars += d.c.length; }
      if (d.r) r.reasoningDeltas++;
      if (d.fin) r.fin = d.fin;
      if (d.usage) r.usage = d.usage;
    }
  } catch (e) { r.status = e.status ?? 0; r.error = String(e.message).slice(0, 200); }
  return r;
}, { model, opts });

// the plan's usage (GET wham/usage), the models the backend lists for the plan, then one small request to the first of
// them with reasoning low and summary auto; a 200 from chrome-extension:// also answers step 3
async function codex(panel) {
  out("usage", await panel.evaluate(async () => {
    const conn = cfg.connections.find(c => c.kind === "codex"), token = await oauthAccess(conn);
    const r = await fetch("https://chatgpt.com/backend-api/wham/usage", { headers: { Authorization: "Bearer " + token, "chatgpt-account-id": secrets[conn.id].accountId, originator: "knowledge-wizard" } });
    const body = r.ok ? await r.json() : null;
    return { status: r.status, planType: body?.plan_type ?? null, fields: body ? Object.keys(body) : [] }; // consumed by: whoever reads the printed line
  }));
  const listed = await panel.evaluate(async () => { const conn = cfg.connections.find(c => c.kind === "codex"); return { read: await refreshModels(conn), models: modelsOf(conn.id).map(m => m.id + (m.unlisted ? " (unlisted)" : "")) }; });
  out("models", listed);
  const model = listed.models.find(id => !id.endsWith(" (unlisted)"));
  out("responses, effort low", { model, ...await ask(panel, model, { level: "low" }) });
  out("responses, Default", { model, ...await ask(panel, model, {}) });
}

(async () => {
  const name = "ChatGPT (Codex)", label = "ChatGPT", extension = resolve(__dirname, "../..");
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: false, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
    await panel.evaluate(() => panelReady);
    const signedIn = () => { const conn = cfg.connections.find(c => c.kind === "codex"); return !!(conn && secrets[conn.id]?.refresh); };
    if (!await panel.evaluate(signedIn)) {
      await panel.locator("#gear").click();
      await panel.locator("#subscriptions summary").click();
      const route = panel.locator(".subscription", { hasText: name });
      await route.getByLabel(`Allow ${name} sign-in`).check();
      await route.getByRole("button", { name: `Sign in with ${label}` }).click();
      out("sign-in", { note: `Finish signing in to ${label} in the tab that opened. Waiting up to 10 minutes.` });
      await panel.waitForFunction(signedIn, null, { timeout: 600000, polling: 1000 });
    }
    out("signed in", { route: name, origin: "chrome-extension" });
    await codex(panel);
  } finally { await context.close(); }
})().catch(e => { console.error(String(e.message)); process.exitCode = 1; });
