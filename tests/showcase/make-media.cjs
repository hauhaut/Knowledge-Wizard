// Regenerates the README's pictures in assets/showcase/ from the real panel (panel.cjs opens it with simulated extension APIs and a scripted
// model; the pages, library and answers are made up, demo.cjs), then its clips (clips.cjs). Not part of `npm test`.
//   FFMPEG=/path/to/ffmpeg node tests/showcase/make-media.cjs               everything
//   node --test-name-pattern="library" tests/showcase/make-media.cjs        the pieces whose test name matches, here or in clips.cjs
//   SHOWCASE_OUT=some/dir node tests/showcase/make-media.cjs                write somewhere else, to look before replacing
// The clips need an ffmpeg with libx264 and the gif encoder: set FFMPEG to one, or put it on PATH. (The ffmpeg that Playwright ships
// encodes VP8 only.)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { WIDE, NARROW, CHUNKS, idle, answers, ask, shot, scrollTo, open } = require("./panel.cjs");
const demo = require("./demo.cjs");

// A picture of the narrow panel for the guide: THUMB pixels of it from `pad` above the top of `target`, or with a
// shorter target in the middle, and not into the composer unless what it shows lies over it. The panel is made taller than NARROW for these.
const THUMB = 440, TALL = { ...NARROW, height: 1000 };
const thumb = async (page, name, target, { pad, over = false } = {}) => {
  const [top, height, floor] = await page.locator(target).first().evaluate(el => [el.getBoundingClientRect().top, el.getBoundingClientRect().height, $("chatRow").closest(".composer-area").getBoundingClientRect().top]);
  const y = Math.max(0, Math.min(over ? TALL.height - THUMB : floor - THUMB, top - (pad ?? Math.max(12, (THUMB - height) / 2))));
  await shot(page, name, { clip: { x: 0, y, width: TALL.width, height: THUMB } });
};

// ---------- the side panel drawn out wide: 1,240 px, dark ----------
test("wide: a pros and cons card", async t => {
  const page = await open(t, WIDE);
  await page.evaluate(() => addTabSources(testTabs.slice(0, 2)));
  await answers(page, CHUNKS(demo.PROS_CONS, { prompt_tokens: 2210, completion_tokens: 388 }));
  await ask(page, "/proscons for writing on the road");
  assert.equal(await page.locator(".chat-a .visual").count(), 1);
  await scrollTo(page, "#out", ".turn", { pad: 16, nth: -1 });
  await shot(page, "wide-pros-cons");
});

test("wide: the audio overview", async t => {
  const page = await open(t, { ...WIDE, history: true });
  await page.evaluate(() => addTabSources(testTabs.slice(0, 2)));
  await page.locator("#tabStudio").click();
  await answers(page, demo.OVERVIEW);
  await page.locator("#btnOverview").click();
  await page.locator("#btnOverviewMake").click();
  await page.locator("#overviewTranscript li").first().waitFor();
  await idle(page);
  await shot(page, "wide-audio-overview");
});

// ---------- the narrow panel, one thing at a time ----------
test("narrow: a Local only workspace", async t => {
  const page = await open(t, TALL);
  await page.evaluate(() => addTabSources(testTabs.slice(0, 2)));
  await page.locator("#btnWorkspaceMenu").click();
  await page.locator("#localOnly").check();
  await thumb(page, "thumb-local", "#localOnly", { pad: THUMB - 110, over: true }); // the menu's lower half: Local only, its note and the theme
});

// ---------- Settings ----------
test("settings: the OpenRouter and Z.AI cards", async t => {
  const page = await open(t, { width: 1280, height: 800, expanded: true });
  await page.evaluate(async () => {
    const local = newConnection("local", "http://localhost:8000", { engine: "vllm" }), studio = newConnection("local", "http://localhost:1234", { engine: "lmstudio" });
    const router = newConnection("openrouter", "https://openrouter.ai/api/v1", { name: "OpenRouter" }), zai = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" });
    const free = (id, ctx, extra = {}) => ({ id, name: id, ctx, free: true, price: [0, 0], ...extra });
    const catalogs = {
      [local.id]: catalogWith(local.id, [{ id: "demo-vision-35b", owner: "vllm", ctx: 262144, vision: true }, { id: "demo-model", owner: "vllm", ctx: 262144 }]),
      [studio.id]: catalogWith(studio.id, [{ id: "demo-vision-35b", owner: "organization_owner", ctx: 262144, vision: true, loaded: true }, { id: "demo-small-12b", owner: "organization_owner", ctx: 131072, loaded: false }]),
      [router.id]: { ...catalogWith(router.id, [
        free("google/gemma-4-31b-it:free", 262144, { vision: true }), free("nvidia/nemotron-3.5-super-vl:free", 1000000, { vision: true, reasoning: { mandatory: false, enabled: true, efforts: ["high", "medium", "low"], def: "medium" } }),
        free("openrouter/free", 200000, { vision: true })]), hidden: { count: 187, free: 24 } },
      [zai.id]: catalogWith(zai.id, ["glm-5.4", "glm-5.3-flash"].map(id => ({ id, owner: "z-ai", ctx: 1000000, maxOut: 131072, reasoning: ZAI_FAMILIES.always }))),
    };
    await saveSecret(router.id, "demo-not-a-key");
    await saveSecret(zai.id, "demo-not-a-key");
    await saveCfg({ connections: [local, studio, router, zai], catalogs, selection: { connectionId: local.id, model: "demo-vision-35b" }, fallbacks: [{ connectionId: zai.id, model: "glm-5.3-flash" }] });
    showView("settings");
  });
  await page.locator("#set-connections .server:has(.filters)").first().waitFor();
  await scrollTo(page, "#settingsBody", ".server:has(.filters)", { pad: 6 });
  await shot(page, "connections-cards");
});

require("./clips.cjs");
require("./clips-tour.cjs");
require("./loops.cjs");
