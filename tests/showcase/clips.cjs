// The README's clips, each an MP4 and a GIF in assets/showcase/: the real panel recorded while a script drives it (panel.cjs), with a caption
// bar and a pointer drawn into the page, since a recording has neither. make-media.cjs loads this file, so it makes them with the stills.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, mkdtempSync, rmSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { delimiter, join } = require("node:path");
const { OUT, WIDE, NARROW, CHUNKS, idle, settle, answers, open, libraryRounds, researchWeb } = require("./panel.cjs");
const { seed } = require("../browser/library-util.cjs");
const demo = require("./demo.cjs");

// Playwright records a page at one device pixel per pixel whatever its pixel ratio (a larger video gets the same picture in its corner),
// so the narrow panel is recorded at its own size
const SLIM = { ...NARROW, scale: 1 };

// The panel sits under a caption bar, which holds two lines in a narrow panel; a loop has none (bar: false), and a clip the README shows
// at half its size has the bar and the pointer half as large again (big). They are drawn in a popover over the whole page, shown again
// whenever the panel opens a menu, a preview or a dialog: those go to the top layer, over anything that is not there after them.
function overlay({ bar: shown = true, big = false } = {}) {
  const narrow = innerWidth < 600, k = big ? 1.5 : 1, bar = shown ? (narrow ? 52 : 56) * k : 0, style = document.createElement("style");
  style.textContent = `html.kw-bar body { margin-top: ${bar}px; height: calc(100dvh - ${bar}px); }
    html.kw-bar #diagramDialog[open] { margin-top: ${bar + 12}px; height: calc(100dvh - ${bar + 24}px); }
    #kw-over { position: fixed; inset: 0; width: auto; height: auto; margin: 0; border: 0; padding: 0; overflow: visible; background: none; pointer-events: none; }
    #kw-caption { position: fixed; inset: 0 0 auto 0; height: ${bar}px; display: ${shown ? "flex" : "none"}; align-items: center; padding: 0 ${narrow ? 14 : 28 * k}px; color: #fff; background: #285b46; font: 600 ${(narrow ? 16 : 22) * k}px/1.2 "Source Serif 4", Georgia, serif; }
    #kw-cursor { position: fixed; left: 0; top: 0; width: ${24 * k}px; height: ${24 * k}px; display: none; filter: drop-shadow(0 1px 2px #0004); }
    #kw-ring { position: fixed; width: 36px; height: 36px; margin: -18px 0 0 -18px; border: 3px solid #8cc5a4; border-radius: 50%; opacity: 0; }
    @keyframes kw-ring { from { transform: scale(.3); opacity: .9; } to { transform: scale(1.5); opacity: 0; } }`;
  const over = Object.assign(document.createElement("div"), { id: "kw-over", popover: "manual" }), caption = Object.assign(document.createElement("div"), { id: "kw-caption" });
  const cursor = document.createElementNS("http://www.w3.org/2000/svg", "svg"), ring = Object.assign(document.createElement("div"), { id: "kw-ring" });
  cursor.id = "kw-cursor"; cursor.setAttribute("viewBox", "0 0 24 24");
  cursor.innerHTML = '<path d="M4 3l.2 17 4.4-4.2 3 6.8 3-1.3-3-6.7 6.2-.2z" fill="#fff" stroke="#24362f" stroke-width="1.5" stroke-linejoin="round"/>';
  document.head.append(style);
  document.documentElement.classList.add("kw-bar");
  over.append(caption, cursor, ring);
  document.documentElement.append(over);
  over.showPopover();
  document.addEventListener("toggle", e => { if (e.target !== over && e.newState === "open") { over.hidePopover(); over.showPopover(); } }, true);
  document.addEventListener("mousemove", e => { cursor.style.display = "block"; cursor.style.transform = `translate(${e.clientX - 4 * k}px, ${e.clientY - 3 * k}px)`; }, true);
  document.addEventListener("mousedown", e => { Object.assign(ring.style, { left: e.clientX + "px", top: e.clientY + "px", animation: "none" }); void ring.offsetWidth; ring.style.animation = "kw-ring .5s ease-out"; }, true);
}

// The theme's tones (panel.css and theme.css accent and danger, render.css and theme.css warning and note; light, then dark) and each blended
// halfway into its card's surface, then the dark theme's fourth and fifth chart colours (theme.css). A GIF palette chosen by counting pixels
// has no room for a check mark's green or a cross's red, so the icons that say pass, fail or warn turn grey, and the last of a bar's five
// parts, a strip a few pixels high, took the colour of the second; these are written into the palette's last places.
const TONES = ["285b46", "a13d2d", "8f5000", "1d5fa6", "8cc5a4", "eb9a88", "e0a35a", "7ab0e8", "8fa99b", "cc9a8f", "c3a378", "8aabcb", "5a7864", "8a6256", "84673f", "516d86", "d08fd4", "cdbc6a"];

// Scrolls a pane to `top` ("end" for its bottom) over `ms`, eased, as a reader would; a jump would read as a cut
const glide = (page, top, { pane = "#out", ms = 1000 } = {}) => page.evaluate(([pane, top, ms]) => new Promise(resolve => {
  const box = document.querySelector(pane), from = box.scrollTop, start = performance.now();
  const step = now => {
    const k = Math.min(1, (now - start) / ms), to = top === "end" ? box.scrollHeight - box.clientHeight : top;
    box.scrollTop = from + (to - from) * (1 - (1 - k) ** 3);
    if (k < 1) requestAnimationFrame(step); else resolve();
  };
  requestAnimationFrame(step);
}), [pane, top, ms]);
// where `target` sits in a pane's scroll, `pad` pixels below the pane's top
const offsetIn = (page, target, { pane = "#out", pad = 12 } = {}) => page.evaluate(([pane, target, pad]) => {
  const box = document.querySelector(pane), el = document.querySelector(target);
  return box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - pad;
}, [pane, target, pad]);
// While an answer streams, keeps its end in view as a reader scrolling along would. The panel follows a reader who is at the end by itself,
// but a drawing that appears after its fence closes moves the end away, and the panel then keeps the reading position (render.js renderInto).
const follow = page => page.evaluate(() => new Promise(resolve => {
  const out = $("out");
  const step = () => {
    const gap = out.scrollHeight - out.clientHeight - out.scrollTop;
    if (gap > 1) out.scrollTop += Math.max(1, gap * 0.14);
    if (aborter || gap > 1) requestAnimationFrame(step); else resolve();
  };
  requestAnimationFrame(step);
}));

// Records one clip, `name`.mp4 and `name`.gif, in a panel opened with `options`; gif is the GIF's width. script(page, { say, point, move })
// drives it: say sets the caption, and the clip starts at the first one (the recording starts when the page is made); move takes the pointer
// to a place over `ms`, eased, as a hand does, and point to the middle of an element, or under it. The GIF is made from the MP4: the recording's own
// compression noise counts as change in every frame (3.9 MB from the WebM, 2.6 MB from the MP4 for the 1.0 walkthrough). Its size follows
// how much moves, which differs from run to run, so it is made smaller until it is under about 3 MB.
// loop: a GIF alone for the README's list of what the panel does, `loop` pixels high and without a caption. It starts at frame(target, pad),
// which puts its top `pad` pixels above `target` (or at `target` pixels from the top, given a number), and its last moments dissolve into
// its first frame, so that it starts again without a jump.
async function record(t, name, { gif: gifWidth, loop, big, ...options }, script) {
  const dir = mkdtempSync(join(tmpdir(), "kw-showcase-")), started = Date.now(), width = (options.width || 380) * (options.scale || 1);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const page = await open(t, { ...options, video: dir });
  await page.evaluate(overlay, { bar: !loop, big });
  let trim, top = 0;
  const begin = () => { trim ??= (Date.now() - started) / 1000 + 0.3; }; // once what the clip opens on is on screen
  // A caption comes a moment after what was done before it: Chrome's screencast sends a frame and no other until that one is acknowledged,
  // and what was painted meanwhile is sent with the next change. A caption set right behind a scroll showed only once the pointer moved.
  const say = async text => { await page.waitForTimeout(100); await page.evaluate(text => { document.getElementById("kw-caption").textContent = text; }, text); begin(); };
  const frame = async (target, pad = 12) => { top = typeof target === "number" ? target : Math.max(0, Math.round((await page.locator(target).first().boundingBox()).y - pad)); begin(); };
  let at = { x: width / 2, y: (options.height || 800) / 2 };
  const move = async (x, y, ms = 420) => {
    const from = at, steps = Math.max(2, Math.round(ms / 18));
    for (let i = 1; i <= steps; i++) {
      const k = i / steps, eased = k * k * (3 - 2 * k);
      await page.mouse.move(from.x + (x - from.x) * eased, from.y + (y - from.y) * eased);
      await page.waitForTimeout(12);
    }
    at = { x, y };
  };
  // under: the pointer's tip just below the element, for a line of text it should not cover
  const point = async (target, ms, under = false) => {
    const box = await (typeof target === "string" ? page.locator(target).first() : target).boundingBox();
    await move(box.x + box.width / 2, under ? box.y + box.height + 2 : box.y + box.height / 2, ms);
    await page.waitForTimeout(240);
  };
  await script(page, { say, point, move, frame });
  await page.context().close();
  const webm = await page.video().path(), seconds = (Date.now() - started) / 1000 - trim - 0.2, fade = 0.4;
  const ffmpeg = process.env.FFMPEG || (process.env.PATH || "").split(delimiter).map(dir => join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg")).find(existsSync);
  if (!ffmpeg) throw new Error("The MP4 and GIF need an ffmpeg with libx264 and the gif encoder. Playwright's own build encodes VP8 only: put another on PATH or set FFMPEG.");
  const encode = (args, file) => { execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args, file]); return statSync(file).size; };
  const film = join(loop ? dir : OUT, name + ".mp4"), picture = join(OUT, name + ".gif");
  // a loop: its first frame held for 0.6 s after the recording's end, which fades into it over the 0.4 s before
  const shape = loop ? `crop=${width}:${loop}:0:${top},split[a][b];[b]trim=end_frame=1,loop=14:1,setpts=N/25/TB[first];[a][first]xfade=duration=${fade}:offset=${(seconds - fade).toFixed(2)}` : `scale=${width}:-2:flags=lanczos`;
  const mp4 = encode(["-ss", trim.toFixed(2), "-i", webm, "-t", seconds.toFixed(2), "-vf", `fps=25,${shape},format=yuv420p`, "-c:v", "libx264", "-preset", "slow", "-crf", loop ? "16" : "23", "-movflags", "+faststart", "-an"], film);
  let gif, made;
  for (const [colors, shrink] of [[64, 1], [48, loop ? 1 : 0.95], [32, loop ? 1 : 0.9]]) {
    const at = colors - TONES.length, tones = TONES.map((tone, i) => `drawbox=x=${(at + i) % 16}:y=${Math.floor((at + i) / 16)}:w=1:h=1:color=0x${tone}@1:t=fill`).join(","), across = Math.round(gifWidth * shrink / 2) * 2;
    gif = encode(["-i", film, "-vf", `fps=10,scale=${across}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=${at}:stats_mode=diff,format=rgba,${tones}[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`], picture);
    made = `${(gif / 1e6).toFixed(2)} MB at ${across} px in ${colors} colours`;
    if (gif < (loop ? 1.15e6 : 2.8e6)) break;
  }
  console.log(`${name}: ${(seconds + (loop ? 0.2 : 0)).toFixed(1)} s, ${loop ? "" : `mp4 ${(mp4 / 1e6).toFixed(2)} MB, `}gif ${made}`);
  assert.ok(loop ? gif < 1.2e6 : mp4 < 3e6 && gif < 3e6, "each file stays under about 3 MB, a loop under about 1.2 MB");
}

test("clip: a visual answer in the wide side panel", t => record(t, "visual-answer", { ...WIDE, gif: 880, pace: { pause: 700, step: 16, size: 7 } }, async (page, { say, point, move }) => {
  // the two pages summarized at the Short length, one at a time so that each gets its own summary, and the conversation at its end
  await page.evaluate(async () => { await saveCfg({ concurrency: 1 }); await addTabSources(testTabs.slice(0, 2)); });
  await page.selectOption("#length", "short");
  await answers(page, ...demo.SUMMARIES.map(text => CHUNKS(text, { prompt_tokens: 1480, completion_tokens: 132 })), CHUNKS(demo.EXPLAINED, { prompt_tokens: 2104, completion_tokens: 611 }));
  await page.click("#btnGo");
  await idle(page);
  await settle(page);
  await glide(page, "end", { ms: 1 });
  await move(700, 140);
  await say("Explain visually: one click asks for a diagram and cards");
  await page.waitForTimeout(1600);
  const chip = page.locator("#promptChips button", { hasText: "Explain visually" });
  await point(chip);
  await chip.click();
  await page.waitForTimeout(500);
  await page.keyboard.type("battery life", { delay: 45 });
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
  await say("The answer draws itself as it streams");
  await move(700, 140);
  await follow(page);
  await idle(page);
  await settle(page);
  assert.equal(await page.locator(".chat-a .visual").count(), 2);
  await page.waitForTimeout(1200);
  await say("Drawings and cards take the width; text keeps its measure");
  await glide(page, await offsetIn(page, ".chat-a .code-block"), { ms: 1600 });
  await page.waitForTimeout(1800);
  await glide(page, await offsetIn(page, ".chat-a .visual"), { ms: 1400 });
  await page.waitForTimeout(2000);
}));

test("clip: compare two pages and check the citations", t => record(t, "compare-sources", { width: 1280, height: 800, expanded: true, gif: 880, pace: { pause: 800, step: 14, size: 9 } }, async (page, { say, point }) => {
  await answers(page, CHUNKS(demo.CHECKED, { prompt_tokens: 1843, completion_tokens: 402 }));
  await say("Compare two pages and check what the answer quotes");
  await page.waitForTimeout(1800);
  await say("1. Add the open tabs as sources");
  await point("#btnTabs");
  await page.click("#btnTabs");
  await page.waitForTimeout(600);
  for (const label of ["Cedar 14 · Specifications", "Cedar 14 · A week of field notes"]) {
    await point(page.locator("#tabChoices label", { hasText: label }));
    await page.locator("#tabChoices label", { hasText: label }).click();
    await page.waitForTimeout(250);
  }
  await point("#btnAddTabs");
  await page.click("#btnAddTabs");
  await page.waitForTimeout(1000);
  await say("2. Ask across both");
  await point("#chatInput");
  await page.click("#chatInput");
  await page.keyboard.type("How does the battery claim compare with the test?", { delay: 34 });
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
  await idle(page);
  await settle(page);
  assert.equal(await page.locator(".cite-summary").last().textContent(), "Citations: ✓ 5 match · ≈ 1 partly");
  await page.waitForTimeout(1000);
  await say("3. Each citation is checked against its source");
  await glide(page, "end", { ms: 700 });
  await point('.chat-a button.citation[data-check="related"]');
  await page.locator("#quotePreview").waitFor();
  await page.waitForTimeout(2800);
  await say("4. A citation opens the passage it points to");
  const found = page.locator('.chat-a button.citation[data-check="found"]').nth(1);
  await point(found, 260);
  await found.click();
  await page.locator("#evidencePassage mark").waitFor();
  await page.waitForTimeout(1500);
  await point("#btnOpenEvidence");
  await page.waitForTimeout(2000);
}));

test("clip: the model searches the library", t => record(t, "library", { ...SLIM, history: true, gif: 380, pace: { pause: 500, step: 14, size: 6 } }, async (page, { say, point }) => {
  await seed(page, demo.libraryEntries(Date.now()));
  await page.evaluate(() => { testHold = true; });
  await say("Ask about something you saved weeks ago");
  await page.waitForTimeout(1200);
  await point("#chatInput");
  await page.click("#chatInput");
  await page.keyboard.type(demo.LIBRARY_QUESTION, { delay: 34 });
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  // A request comes after the panel has done what the last one asked, which its status line under the composer says, smaller:
  // "Searching your library for …", then "Reading … from your library"
  await libraryRounds(page, { pause: 1500, before: n => n && say(["1. The model searches your library", "2. It reads only the passages that fit"][n - 1]) });
  await idle(page);
  await settle(page);
  await say("3. The log under the answer says what it read");
  await glide(page, "end", { ms: 600 });
  await point(".library-log");
  await page.waitForTimeout(2200);
  await say("4. Each reference opens its passage");
  const ref = page.locator(".library-log button.citation").last();
  await point(ref, 260);
  await ref.click();
  await page.locator("#evidencePassage mark").waitFor();
  await page.waitForTimeout(2600);
}));

test("clip: research waits for the searches to be approved", t => record(t, "research", { ...SLIM, theme: "dark", active: 5, gif: 380, pace: { pause: 600, step: 14, size: 8 } }, async (page, { say, point }) => {
  await researchWeb(page);
  // a planning request for each round (the second finds nothing more to look for), then the answer
  await answers(page, JSON.stringify({ queries: demo.RESEARCH_QUERIES }), JSON.stringify({ queries: [] }), CHUNKS(demo.RESEARCH_ANSWER, { prompt_tokens: 2975, completion_tokens: 233 }));
  await say("Research: the model proposes the searches");
  await page.waitForTimeout(1000);
  await point('#askMode [data-mode="research"]');
  await page.click('#askMode [data-mode="research"]');
  await point("#chatInput");
  await page.click("#chatInput");
  await page.keyboard.type(demo.RESEARCH_QUESTION, { delay: 30 });
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.locator(".research-ask form").waitFor();
  await say("Nothing is sent until you press Search");
  await page.waitForTimeout(800);
  await point(".research-ask .research-query");
  await page.waitForTimeout(1600);
  await point('.research-ask button[type="submit"]');
  await page.click('.research-ask button[type="submit"]');
  await say("It reads the results and answers with citations");
  await follow(page);
  await idle(page);
  await settle(page);
  assert.match(await page.locator(".research-log summary").textContent(), /^Research · 2 searches · 3 pages read$/);
  await page.waitForTimeout(1200);
  await glide(page, await offsetIn(page, ".research-log", { pad: 8 }), { ms: 1200 });
  await page.waitForTimeout(2400);
}));

test("clip: Studio, a mind map and flashcards", t => record(t, "studio", { ...WIDE, gif: 880 }, async (page, { say, point, move }) => {
  await page.evaluate(() => addTabSources(testTabs.slice(0, 2)));
  await answers(page, demo.MINDMAP, demo.CARDS);
  await page.locator("#tabStudio").click();
  await say("Studio makes study material from your sources");
  await page.waitForTimeout(1200);
  await point('#studioKinds [data-kind="mindmap"]');
  await page.click('#studioKinds [data-kind="mindmap"]');
  await point("#btnStudioMake");
  await page.click("#btnStudioMake");
  await move(1000, 250);
  // the outline first, then the same map as a drawing
  await page.locator(".studio-result .visual").waitFor();
  await idle(page);
  await glide(page, await offsetIn(page, ".studio-result", { pane: "#studioView" }), { pane: "#studioView", ms: 1200 });
  await page.waitForTimeout(1800);
  await point('.studio-result button:has-text("Show as diagram")');
  await page.click('.studio-result button:has-text("Show as diagram")');
  await page.locator('.studio-result svg[aria-roledescription="mindmap"]').waitFor();
  await page.waitForTimeout(2200);
  await say("Flashcards to practice, one card at a time");
  await glide(page, 0, { pane: "#studioView", ms: 800 });
  await point('#studioKinds [data-kind="flashcards"]');
  await page.click('#studioKinds [data-kind="flashcards"]');
  await point("#btnStudioMake");
  await page.click("#btnStudioMake");
  await page.locator(".flashcard").waitFor();
  await idle(page);
  await glide(page, await offsetIn(page, ".studio-result", { pane: "#studioView" }), { pane: "#studioView", ms: 800 });
  const press = async label => { const button = page.locator(".studio-body button", { hasText: label }).first(); await point(button, 300); await button.click(); await page.waitForTimeout(1300); };
  await press("Show answer");
  await press("Got it");
  await press("Show answer");
  await page.waitForTimeout(800);
}));

module.exports = { SLIM, record, glide, offsetIn, follow };
