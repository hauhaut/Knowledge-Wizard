const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel, openPage } = require("./harness.cjs");

// An invented talk, in the shape of a watch page's ytInitialPlayerResponse and ytInitialData (see "_source" in each file)
const player = require("../fixtures/youtube/Hv3TqK9wR_e.player.json"), data = require("../fixtures/youtube/Hv3TqK9wR_e.data.json");
const ID = "Hv3TqK9wR_e";

// The video's own description lists its chapters as "hh:mm:ss Title" lines. YouTube builds the chapter renderers from them, so they
// are an independent source for what the renderers must give.
const fromDescription = player.videoDetails.shortDescription.split("\n").flatMap(line => {
  const m = line.match(/^(\d\d):(\d\d):(\d\d) (.+)$/);
  return m ? [{ start: +m[1] * 3600 + +m[2] * 60 + +m[3], title: m[4] }] : [];
});

test("the description lists 21 chapters, from 0:00 to 59:07", () => {
  assert.equal(fromDescription.length, 21);
  assert.deepEqual([fromDescription[0], fromDescription.at(-1)], [{ start: 0, title: "Intro: Moving a Library Without Closing It" }, { start: 3547, title: "Outro" }]);
});

test("a fresh watch page gives its chapters, storyboard and length from ytInitialData", async t => {
  const page = await openPage(t, `/tests/fixtures/youtube/watch.html?v=${ID}`);
  const found = await page.evaluate(fixtures => { window.ytInitialPlayerResponse = fixtures.player; window.ytInitialData = fixtures.data; return injYtData(); }, { player, data });
  assert.deepEqual(found.chapters, fromDescription);
  assert.equal(found.duration, 3588);
  assert.equal(found.storyboard, player.storyboards.playerStoryboardSpecRenderer.spec);
  assert.deepEqual([found.ok, found.videoId, found.tracks.map(t => [t.lang, t.kind])], [true, ID, [["en", "asr"]]]);
});

test("chapters are found wherever YouTube puts them: the player bar alone, or the description panel alone", async t => {
  const page = await openPage(t, `/tests/fixtures/youtube/watch.html?v=${ID}`);
  const [bar, panel] = await page.evaluate(fixtures => {
    window.ytInitialPlayerResponse = fixtures.player;
    const only = keep => { window.ytInitialData = { playerOverlays: keep === "bar" ? fixtures.data.playerOverlays : undefined, engagementPanels: keep === "panel" ? fixtures.data.engagementPanels : [] }; return injYtData().chapters; };
    return [only("bar"), only("panel")];
  }, { player, data });
  assert.deepEqual(bar, fromDescription);
  assert.deepEqual(panel, fromDescription);
});

test("a video without chapters has none, and a page that navigated inside YouTube is read from its own address", async t => {
  const page = await openPage(t, `/tests/fixtures/youtube/watch.html?v=${ID}`);
  const none = await page.evaluate(fixtures => { window.ytInitialPlayerResponse = fixtures.player; window.ytInitialData = { contents: {} }; return injYtData().chapters; }, { player, data });
  assert.deepEqual(none, []);
  // injYtData finds a player response for another video: the page was reached by clicking through YouTube, so its globals are stale
  const stale = await page.evaluate(fixtures => { window.ytInitialPlayerResponse = { ...fixtures.player, videoDetails: { ...fixtures.player.videoDetails, videoId: "other" } }; return injYtData(); }, { player, data });
  assert.deepEqual(stale, { stale: true, vid: ID });
  await page.route("https://www.youtube.com/watch**", route => route.fulfill({
    status: 200, contentType: "text/html", headers: { "access-control-allow-origin": "*" },
    body: `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script><script>var ytInitialData = ${JSON.stringify(data)};</script>"INNERTUBE_CONTEXT_CLIENT_VERSION":"2.20261130.01.00"`,
  }));
  const fetched = await page.evaluate(vid => injYtWatch(vid), ID);
  assert.deepEqual(fetched.chapters, fromDescription);
  assert.deepEqual([fetched.duration, fetched.storyboard === player.storyboards.playerStoryboardSpecRenderer.spec], [3588, true]);
});

// YouTube shows one video at watch?v=ID, /shorts/ID, /embed/ID (the player other sites embed) and /live/ID, and youtu.be/ID links to
// it: each is read through the video's captions (README: "YouTube summaries use the video's captions"), not as a page around a player
test("Shorts, embedded and live YouTube players and youtu.be links are videos, read through their captions", async t => {
  const page = await openPanel(t);
  const videos = ["https://www.youtube.com/watch?v=abc", "https://www.youtube.com/watch?list=PL1&v=abc", "https://m.youtube.com/watch?v=abc", "https://www.youtube.com/shorts/abc", "https://youtube.com/shorts/abc?feature=share", "https://www.youtube.com/embed/abc?start=30", "https://www.youtube.com/live/abc", "https://youtu.be/abc?t=30"];
  const others = ["https://www.youtube.com/@harbourmaster", "https://www.youtube.com/results?search_query=tides", "https://example.test/watch?v=abc", "http://www.youtube.com/watch?v=abc"];
  const out = await page.evaluate(async ([videos, others]) => {
    extractVideo = async tab => ({ kind: "video", text: "captions", url: tab.url });
    const read = [];
    for (const url of videos.filter(url => !url.startsWith("https://youtu.be"))) { testTabs[0].url = url; read.push((await extract("auto", 1)).text); } // youtu.be redirects before a tab shows it
    return { videos: videos.map(isYT), others: others.map(isYT), read };
  }, [videos, others]);
  assert.deepEqual(out, { videos: videos.map(() => true), others: others.map(() => false), read: Array(7).fill("captions") });
});

test("the player data of a Shorts, embedded or live page names its video", async t => {
  const page = await openPage(t, `/tests/fixtures/youtube/watch.html?v=${ID}`);
  const origin = require("./harness.cjs").origin;
  await page.route(url => /^\/(shorts|embed|live)\//.test(url.pathname), route => route.fulfill({ contentType: "text/html", body: '<!doctype html><script src="/src/sources/youtube.js"></script>' }));
  for (const path of [`/shorts/${ID}`, `/embed/${ID}?start=30`, `/live/${ID}`]) {
    await page.goto(origin + path);
    const found = await page.evaluate(fixtures => { window.ytInitialPlayerResponse = fixtures.player; window.ytInitialData = fixtures.data; return injYtData(); }, { player, data });
    assert.deepEqual([found.ok, found.videoId, found.duration], [true, ID, 3588], path);
  }
});

test("a video's source carries its chapters as headings in the transcript, and what the player needs to seek and draw a timeline", async t => {
  const page = await openPanel(t);
  const source = await page.evaluate(async ({ player }) => {
    const spec = player.storyboards.playerStoryboardSpecRenderer.spec;
    const answers = {
      injYtData: { ok: true, videoId: "Hv3TqK9wR_e", title: "Moving a Library", author: "Foundry Lane Talks", duration: 3588, storyboard: spec, chapters: [{ start: 0, title: "Intro" }, { start: 45, title: "Why Libraries Move" }],
        tracks: [{ baseUrl: "https://example.test/t", lang: "en", kind: "asr", name: "English (auto-generated)" }], itCtx: null, itVer: "", tParams: "", potUrl: "" },
      injYtTranscript: { segs: [{ start: 1, dur: 4, text: "Hi everyone." }, { start: 46, dur: 4, text: "Crates travel in shelf order." }] },
    };
    chrome.scripting.executeScript = async ({ func }) => [{ result: answers[func.name] }];
    return extractVideo({ id: 1, url: "https://www.youtube.com/watch?v=Hv3TqK9wR_e" });
  }, { player });
  assert.equal(source.text, "## [0:00] Intro\n\n[0:01] Hi everyone.\n\n## [0:45] Why Libraries Move\n\n[0:46] Crates travel in shelf order.");
  assert.deepEqual(source.chapters, [{ start: 0, title: "Intro" }, { start: 45, title: "Why Libraries Move" }]);
  assert.deepEqual([source.media.site, source.media.videoId, source.media.duration, source.media.storyboard], ["youtube", "Hv3TqK9wR_e", 3588, player.storyboards.playerStoryboardSpecRenderer.spec]);
});

// ---------- timestamp chips ----------
const VIDEO = { id: "v1", ref: "S1", kind: "video", title: "Talk", url: "https://www.youtube.com/watch?v=abc", status: "ready", text: "[0:00] hi", media: { site: "youtube", videoId: "abc", duration: 4000 } };

// Renders `markdown` in the answer area of a panel whose workspace holds `sources`; returns the chips as [label, seconds, tag]
const chips = (page, markdown, sources = [VIDEO]) => page.evaluate(([markdown, sources]) => {
  workspace.sources = sources;
  const el = document.createElement("div"); document.body.append(el);
  renderMarkdown(el, markdown, { final: true });
  return [...el.querySelectorAll("button.timestamp")].map(b => [b.textContent, b.dataset.at, b.parentElement.tagName]);
}, [markdown, sources]);

test("clock times in an answer become buttons, and nothing else does", async t => {
  const page = await openPanel(t);
  assert.deepEqual(await chips(page, "Tokens at [12:34], the demo [1:02:03-1:03:10] and [S1 3:05].\n\n- bullet [0:05]"), [["12:34", "754", "P"], ["1:02:03–1:03:10", "3723", "P"], ["S1 3:05", "185", "P"], ["0:05", "5", "LI"]]);
  assert.deepEqual(await chips(page, "Cites [S1 p2] and [S1]; ratios [16:9] [1:5] [0:60]; code `[9:15]`\n\n```\n[8:15]\n```\n\n[link [3:10]](https://example.test)"), []);
});

test("several times in one bracket become one chip each, with the commas kept, and one that does not fit stays text", async t => {
  const page = await openPanel(t);
  const rendered = markdown => page.evaluate(([markdown, source]) => {
    workspace.sources = [source];
    const el = document.createElement("div"); document.body.append(el);
    renderMarkdown(el, markdown, { final: true });
    return [el.querySelector("p").textContent, [...el.querySelectorAll("button.timestamp")].map(b => [b.textContent, b.dataset.at])];
  }, [markdown, VIDEO]);
  // the video is 4,000 s = 66:40 long: 90:00 is past its end
  assert.deepEqual(await rendered("Key points [7:20, 5:18, 42:15] hold."), ["Key points 7:20, 5:18, 42:15 hold.", [["7:20", "440"], ["5:18", "318"], ["42:15", "2535"]]]);
  assert.deepEqual(await rendered("See [S1 1:00-2:00; 5:00]."), ["See S1 1:00–2:00; 5:00.", [["S1 1:00–2:00", "60"], ["5:00", "300"]]]);
  assert.deepEqual(await rendered("Maybe [1:00, 90:00] and [95:00, 99:00]."), ["Maybe 1:00, 90:00 and [95:00, 99:00].", [["1:00", "60"]]], "a bracket of times that all miss the video is left as written");
});

test("without a video among the sources a clock time stays text, and so does one past the end of the video", async t => {
  const page = await openPanel(t);
  assert.deepEqual(await chips(page, "At [12:34] the meeting started", [{ ...VIDEO, kind: "article", media: undefined }]), []);
  assert.deepEqual(await chips(page, "At [S2 12:34] it was cut", [VIDEO]), [], "S2 is not a video source");
  assert.deepEqual(await chips(page, "At [90:00] and [S1 66:41] but [66:40]"), [["66:40", "4000", "P"]], "the video is 4,000 s = 66:40 long");
});

test("with several videos a bare time goes to the first one it fits in, and a reference to the one named", async t => {
  const page = await openPanel(t);
  const short = { ...VIDEO, id: "v2", ref: "S2", title: "Short", media: { site: "youtube", videoId: "def", duration: 600 }, url: "https://www.youtube.com/watch?v=def" };
  const sources = [short, { ...VIDEO, ref: "S3" }];
  const targets = await page.evaluate(([markdown, sources]) => {
    workspace.sources = sources;
    const el = document.createElement("div"); document.body.append(el);
    renderMarkdown(el, markdown, { final: true });
    return [...el.querySelectorAll("button.timestamp")].map(b => [b.textContent, b.title]);
  }, ["[5:00] [20:00] [S3 5:00]", sources]);
  assert.deepEqual(targets.map(([label, title]) => [label, title.includes("Short") ? "Short" : "Talk"]), [["5:00", "Short"], ["20:00", "Talk"], ["S3 5:00", "Talk"]]);
});

// What a click does is checked through the browser APIs it calls
const clicks = (page, source, tabs, label = 0) => page.evaluate(async ([source, tabs, label]) => {
  const calls = [];
  workspace.sources = [source];
  testTabs.splice(0, testTabs.length, ...tabs);
  chrome.scripting.executeScript = async ({ target, func, args }) => { calls.push(["inject", target.tabId, func.name, args]); return [{ result: { ok: true } }]; };
  chrome.tabs.update = async (id, props) => { calls.push(["tab", id, props]); return testTabs.find(t => t.id === id); };
  chrome.tabs.create = async props => { calls.push(["open", props.url]); return { id: 99, windowId: 10 }; };
  chrome.windows = { update: async (id, props) => { calls.push(["window", id, props]); } };
  const el = document.createElement("div"); document.body.append(el);
  renderMarkdown(el, "Look at [12:34] and [20:00-21:00]", { final: true });
  el.querySelectorAll("button.timestamp")[label].click();
  await new Promise(resolve => setTimeout(resolve, 50));
  return calls;
}, [source, tabs, label]);
const tab = (id, url, windowId = 10) => ({ id, windowId, active: false, title: "t", url });

test("a chip moves the video in its tab to that time, plays it and brings the tab forward", async t => {
  const page = await openPanel(t);
  assert.deepEqual(await clicks(page, { ...VIDEO, tabId: 2 }, [tab(1, "https://example.test/a"), tab(2, "https://www.youtube.com/watch?v=abc&t=5s", 11)]),
    [["inject", 2, "injVideo", ["seek", { at: 754 }]], ["tab", 2, { active: true }], ["window", 11, { focused: true }]]);
  assert.deepEqual((await clicks(page, { ...VIDEO, tabId: 2 }, [tab(2, "https://www.youtube.com/watch?v=abc")], 1))[0], ["inject", 2, "injVideo", ["seek", { at: 1200 }]], "a range starts at its first time");
});

test("a chip finds the video in another tab when the source's own tab shows something else", async t => {
  const page = await openPanel(t);
  const calls = await clicks(page, { ...VIDEO, tabId: 1 }, [tab(1, "https://www.youtube.com/watch?v=other"), tab(3, "https://www.youtube.com/watch?v=abc")]);
  assert.deepEqual(calls.map(c => c.slice(0, 2)), [["inject", 3], ["tab", 3], ["window", 10]]);
});

test("a chip opens the video at that time when no tab shows it", async t => {
  const page = await openPanel(t);
  assert.deepEqual(await clicks(page, { ...VIDEO, tabId: 1 }, [tab(1, "https://example.test/a")]), [["open", "https://www.youtube.com/watch?v=abc&t=754s"]]);
  const vimeo = { ...VIDEO, url: "https://vimeo.com/76979871", media: { site: "vimeo", videoId: "76979871", duration: 4000 } };
  assert.deepEqual(await clicks(page, vimeo, []), [["open", "https://vimeo.com/76979871#t=754s"]]);
  const audio = { ...VIDEO, url: "https://example.test/talk.mp3#old", media: { site: "url", duration: 4000 } };
  assert.deepEqual(await clicks(page, audio, []), [["open", "https://example.test/talk.mp3#t=754"]]);
});

test("a chip plays a YouTube video in a tab that shows it as Shorts or embedded", async t => {
  const page = await openPanel(t);
  for (const url of ["https://www.youtube.com/shorts/abc", "https://www.youtube.com/embed/abc"]) {
    assert.deepEqual((await clicks(page, { ...VIDEO, tabId: 2 }, [tab(1, "https://example.test/a"), tab(2, url)]))[0], ["inject", 2, "injVideo", ["seek", { at: 754 }]], url);
  }
});

// README: a time "plays the video from there, in its tab if it is open, else in a new tab at that time". A page's own video takes no
// time from the page's address (#t= there is not a media fragment of the video), so the new tab's video is moved once the page has loaded
test("a chip opens the page of a video in a page and plays it from that time once the page has loaded", async t => {
  const page = await openPanel(t);
  const calls = await page.evaluate(async () => {
    const calls = [];
    let loading = 2;
    workspace.sources = [{ id: "v2", ref: "S1", kind: "video", title: "Harbour clip", url: "https://news.example/harbour#comments", status: "ready", text: "[0:00] hi", media: { site: "html5", duration: 4000 } }];
    chrome.tabs.create = async props => { calls.push(["open", props.url]); return { id: 99, windowId: 10 }; };
    chrome.tabs.get = async id => id === 99 ? { id, url: "https://news.example/harbour", status: loading-- > 0 ? "loading" : "complete" } : testTabs.find(t => t.id === id);
    chrome.scripting.executeScript = async ({ target, func, args }) => { calls.push(["inject", target.tabId, func.name, args]); return [{ result: { ok: true } }]; };
    const el = document.createElement("div"); document.body.append(el);
    renderMarkdown(el, "Look at [12:34]", { final: true });
    el.querySelector("button.timestamp").click();
    await new Promise(resolve => setTimeout(resolve, 1500));
    return calls;
  });
  assert.deepEqual(calls, [["open", "https://news.example/harbour"], ["inject", 99, "injVideo", ["seek", { at: 754 }]]]);
  assert.equal(await page.locator("#err").isVisible(), false);
});

test("a tab with no video on it is not used", async t => {
  const page = await openPanel(t);
  const calls = await page.evaluate(async source => {
    const calls = [];
    workspace.sources = [source];
    testTabs[1].url = "https://www.youtube.com/watch?v=abc";
    chrome.scripting.executeScript = async ({ target, func }) => { calls.push(["inject", target.tabId, func.name]); return [{ result: { error: "there is no video on this page" } }]; };
    chrome.tabs.update = async (id, props) => { calls.push(["tab", id]); };
    chrome.tabs.create = async props => { calls.push(["open", props.url]); return { id: 99, windowId: 10 }; };
    const el = document.createElement("div"); document.body.append(el);
    renderMarkdown(el, "At [12:34]", { final: true });
    el.querySelector("button.timestamp").click();
    await new Promise(resolve => setTimeout(resolve, 50));
    return calls;
  }, { ...VIDEO, tabId: 2 });
  assert.deepEqual(calls.map(c => c[0]), ["inject", "open"]);
});

test("a copied or exported answer keeps the time as text", async t => {
  const page = await openPanel(t);
  const html = await page.evaluate(async source => {
    workspace.sources = [source];
    const el = document.createElement("div"); document.body.append(el);
    renderMarkdown(el, "At [12:34] he starts", { final: true });
    return exportClone(el, false);
  }, VIDEO);
  assert.match(html, /At 12:34 he starts/);
  assert.doesNotMatch(html, /<button/);
});

// ---------- the video block of a source: timeline of chapter frames ----------
const SPEC = player.storyboards.playerStoryboardSpecRenderer.spec;
const TALK = { ...VIDEO, ref: "S1", title: "Moving a Library", chapters: [{ start: 0, title: "Intro" }, { start: 45, title: "Why Libraries Move" }, { start: 192, title: "Counting the Collection" }], media: { site: "youtube", videoId: "abc", duration: 3588, storyboard: SPEC } };
// a 1x1 PNG stands in for a storyboard sheet; where the frames sit on a real one is worked out from the spec
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const sheetRequests = async page => { const urls = []; await page.route("https://i.ytimg.com/**", route => { urls.push(route.request().url()); route.fulfill({ contentType: "image/png", body: PIXEL }); }); return urls; };

test("a video's source shows its chapters as a timeline of frames from the storyboard, and a frame plays from there", async t => {
  const page = await openPanel(t);
  const urls = await sheetRequests(page);
  await page.evaluate(source => { workspace.sources = [source]; renderWorkspace(); selectReader("sources"); }, TALK);
  const frames = page.locator("#sourceList .timeline .frame");
  assert.deepEqual(await frames.evaluateAll(buttons => buttons.map(b => [b.querySelector(".when").textContent, b.querySelector(".what").textContent])), [["0:00", "Intro"], ["0:45", "Why Libraries Move"], ["3:12", "Counting the Collection"]]);
  // level 1 (80 x 45, a frame every 10 s, 10 x 10 per sheet) shown 100 px wide, so every length is 1.25 times the sheet's:
  // t = 0 -> frame 0; t = 45 -> frame 4, column 4; t = 192 -> frame 19, column 9, row 1 -> x 720, y 45 on the sheet
  const thumbs = await frames.evaluateAll(buttons => buttons.map(b => { const s = getComputedStyle(b.querySelector(".thumb")); return [s.width, s.height, s.backgroundSize, s.backgroundPosition]; }));
  assert.deepEqual(thumbs, [["100px", "56.25px", "1000px 562.5px", "0px 0px"], ["100px", "56.25px", "1000px 562.5px", "-400px 0px"], ["100px", "56.25px", "1000px 562.5px", "-900px -56.25px"]]);
  await frames.first().scrollIntoViewIfNeeded(); // a sheet is fetched once a frame on it is in view
  await page.waitForFunction(() => [...document.querySelectorAll(".timeline .thumb")].every(t => getComputedStyle(t).backgroundImage.startsWith("url(")));
  assert.deepEqual(urls, ["https://i.ytimg.com/sb/Hv3TqK9wR_e/storyboard3_L1/M0.jpg?sqp=-On7iRNHrmpOvReV2Yst9eK02ilqB-xwBtgD3exjB4==&sigh=rs$DT5n2Lk6ptj5ZW2AshIo0VTZr9_XiZ0PPR"], "one sheet holds all three frames and is fetched once");
  const calls = await page.evaluate(async () => {
    const calls = [];
    testTabs[1].url = "https://www.youtube.com/watch?v=abc"; workspace.sources[0].tabId = 2;
    chrome.scripting.executeScript = async ({ target, func, args }) => { calls.push([target.tabId, func.name, args]); return [{ result: { ok: true } }]; };
    chrome.tabs.update = async () => {}; chrome.windows = { update: async () => {} };
    document.querySelectorAll(".timeline .frame")[2].click();
    await new Promise(resolve => setTimeout(resolve, 50));
    return calls;
  });
  assert.deepEqual(calls, [[2, "injVideo", ["seek", { at: 192 }]]]);
});

// A workspace file names its videos' storyboards: one of a few KB, with many chapters on sheets of one frame each, made the panel fetch
// hundreds of sheets as it opened. A sheet is fetched when a frame on it comes into view.
test("an imported file that names hundreds of storyboard sheets fetches none until Sources shows them, then only those in view", async t => {
  const page = await openPanel(t);
  const urls = await sheetRequests(page);
  const sheet = i => `https://i.ytimg.com/sb/x${i}/$M/$L/$N.jpg?sqp=|64#36#100000000#1#1#1000#name#sigh`; // one frame a sheet
  const file = JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { turns: [], copyLog: [], sources: Array.from({ length: 10 }, (_, i) => ({ ref: "S" + (i + 1), title: "V" + i, text: "[0:00] hi",
    url: "https://www.youtube.com/watch?v=x" + i, kind: "video", status: "ready", chapters: Array.from({ length: 30 }, (_, c) => ({ start: c, title: "c" + c })), media: { site: "youtube", videoId: "x" + i, duration: 100000, storyboard: sheet(i) } })) } });
  await page.evaluate(file => { selectReader("summary"); return importWorkspace(file); }, file);
  await page.waitForTimeout(500);
  assert.equal(await page.locator("#sourceList .thumb").count(), 300);
  assert.equal(urls.length, 0, "nothing is fetched while Sources is closed");
  await page.locator("#tabSources").click();
  await page.locator("#sourceList .timeline").first().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => [...document.querySelectorAll("#sourceList .thumb")].some(t => getComputedStyle(t).backgroundImage.startsWith("url(")));
  assert.ok(urls.length < 50, urls.length + " sheets fetched for what is in view");
});

test("a video without a storyboard still lists its chapters, one without chapters shows twelve evenly spaced frames, and a page has no timeline", async t => {
  const page = await openPanel(t);
  await sheetRequests(page);
  const labels = source => page.evaluate(source => { workspace.sources = [source]; renderWorkspace(); selectReader("sources"); return [...document.querySelectorAll("#sourceList .timeline .frame")].map(b => [b.querySelector(".when").textContent, b.querySelector(".what").textContent, !!b.querySelector(".thumb")]); }, source);
  assert.deepEqual(await labels({ ...TALK, media: { ...TALK.media, storyboard: "" } }), [["0:00", "Intro", false], ["0:45", "Why Libraries Move", false], ["3:12", "Counting the Collection", false]]);
  // 3,588 s in twelve parts of 299 s: the middle of each, 299 x (i + 0.5) = 149.5, 448.5, ... 3438.5, rounded down: 2:29, 7:28, ... 57:18
  const even = await labels({ ...TALK, chapters: [] });
  assert.deepEqual([even.length, even[0][0], even[1][0], even[11][0], even.every(f => f[2])], [12, "2:29", "7:28", "57:18", true]);
  assert.deepEqual(await labels({ id: "p", ref: "S1", kind: "article", title: "Page", text: "x", status: "ready" }), []);
});

// ---------- capture key frames ----------
const DOT = "data:image/png;base64," + PIXEL.toString("base64");

test("Capture key frames pauses and moves the video through twelve moments, attaches what it saw to the next question and restores the video", async t => {
  const page = await openPanel(t);
  const { calls, names, attached } = await page.evaluate(async ([source, dot]) => {
    const calls = [];
    workspace.sources = [source]; testTabs[1].url = source.url;
    chrome.scripting.executeScript = async ({ target, func, args }) => {
      calls.push([func.name, ...args]);
      const [op, options] = args;
      return [{ result: op === "state" ? { ok: true, at: 31.5, duration: 120, paused: false, rate: 1, scroll: [0, 40] } : op === "frame" ? { ok: true, at: options.at, image: { url: dot, width: 1, height: 1 } } : { ok: true } }];
    };
    renderWorkspace(); selectReader("sources");
    document.querySelector("#sourceList .video-tools .keyframes").click();
    await new Promise(resolve => { const timer = setInterval(() => { if (!aborter) { clearInterval(timer); resolve(); } }, 20); });
    return { calls, names: attachments.map(a => a.name), attached: attachments.map(a => [a.kind, a.text, a.image.width]) };
  }, [{ ...VIDEO, title: "Talk", chapters: [], media: { site: "youtube", videoId: "abc", duration: 120 } }, DOT]);
  assert.deepEqual(calls[0], ["injVideo", "state", {}], "one look at the player, then the frames");
  assert.deepEqual(calls.slice(1, -1).map(c => [c[1], c[2].at, c[2].width]), [5, 15, 25, 35, 45, 55, 65, 75, 85, 95, 105, 115].map(at => ["frame", at, 1280]), "twelve parts of the 120 s the source knows");
  assert.deepEqual(calls.at(-1), ["injVideo", "restore", { ok: true, at: 31.5, duration: 120, paused: false, rate: 1, scroll: [0, 40] }], "the video goes back to where it was, playing");
  assert.deepEqual(names.slice(0, 3), ["Talk · 0:05", "Talk · 0:15", "Talk · 0:25"]);
  assert.equal(names.length, 12);
  assert.deepEqual(attached[0], ["image", "", 1]);
  assert.equal(await page.locator("#attachList .attach-chip").count(), 12, "the frames are in the composer, ready to send");
  assert.equal(await page.locator("#err").isVisible(), false);
});

// A frame the page cannot draw (its video comes from another origin) is a screenshot of the window, cropped to the video: taken only while
// the window shows the video's tab, as a page capture is (vision.js capturePage), or it would be a piece of whatever tab is in front
test("a key frame is never a screenshot of another tab: a tab switch before or during the capture fails it", async t => {
  const page = await openPanel(t);
  const take = when => page.evaluate(async when => {
    chrome.scripting.executeScript = async ({ args }) => [{ result: args[0] === "state" ? { ok: true, at: 3, duration: 120, paused: true, rate: 1, scroll: [0, 0] }
      : args[0] === "frame" ? { ok: true, at: 3, tainted: true, viewport: 1200, rect: { x: 10, y: 10, width: 320, height: 180 } } : { ok: true } }];
    const front = id => testTabs.forEach(tab => { tab.active = tab.id === id; }), screenshot = window.realCapture ||= chrome.tabs.captureVisibleTab;
    front(1);
    let shots = 0;
    // "before": the user goes back to the first tab as soon as the video's is brought forward; "during": while the screenshot is taken
    chrome.tabs.update = async (id, props) => { if (props.active) front(when === "before" ? 1 : id); return testTabs.find(tab => tab.id === id); };
    chrome.tabs.captureVisibleTab = async (...args) => { shots++; if (when === "during") front(1); return screenshot(...args); };
    try { return { frames: (await captureFrames(testTabs[1], [3], new AbortController().signal)).length, shots }; }
    catch (e) { return { error: e.message, shots }; }
  }, when);
  const changed = "The active tab or page changed. Keep the source tab visible and retry the capture.";
  assert.deepEqual(await take("before"), { error: changed, shots: 0 });
  assert.deepEqual(await take("during"), { error: changed, shots: 1 });
  assert.deepEqual(await take("never"), { frames: 1, shots: 1 });
});

test("without the video open in a tab, or without a length, there are no key frames and the reason is shown", async t => {
  const page = await openPanel(t);
  const run1 = source => page.evaluate(async source => {
    workspace.sources = [source]; renderWorkspace(); selectReader("sources");
    document.querySelector("#sourceList .video-tools .keyframes").click();
    await new Promise(resolve => { const timer = setInterval(() => { if (!aborter) { clearInterval(timer); resolve(); } }, 20); });
    return [attachments.length, document.getElementById("err").textContent];
  }, source);
  assert.deepEqual(await run1({ ...VIDEO, chapters: [] }), [0, "Open the video in a tab, then capture its frames."]);
  await page.evaluate(() => { testTabs[1].url = "https://www.youtube.com/watch?v=abc"; });
  assert.deepEqual(await run1({ ...VIDEO, chapters: [], media: { ...VIDEO.media, duration: 0 } }), [0, "This video has no known length (a live stream?), so there are no moments to choose."]);
});

// ---------- Vimeo ----------
const vimeoConfig = require("../fixtures/vimeo/76979871.config.json");
const vimeoVtt = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../fixtures/vimeo/en.vtt"), "utf8");
const routeVimeo = async (page, { config = vimeoConfig, status = 200 } = {}) => {
  const seen = [];
  await page.route("https://player.vimeo.com/video/*/config", route => { seen.push(route.request().url()); route.fulfill({ status, contentType: "application/json", body: JSON.stringify(config) }); });
  await page.route("https://captions.vimeo.com/**", route => { seen.push(route.request().url()); route.fulfill({ contentType: "text/vtt", body: vimeoVtt }); });
  return seen;
};

test("a Vimeo video is read from the player's configuration and its English track, without a tab", async t => {
  const page = await openPanel(t);
  const seen = await routeVimeo(page);
  const source = await page.evaluate(() => fetchSource("https://vimeo.com/76979871", new AbortController().signal));
  assert.deepEqual(seen, ["https://player.vimeo.com/video/76979871/config", vimeoConfig.request.text_tracks.find(t => t.lang === "en").url]);
  assert.deepEqual([source.kind, source.title, source.author, source.lang, source.langName, source.asr, source.available, source.fetchedVia], ["video", "Welcome to the New Foundry Lane Library", "Eastfield Library", "en", "English", false, ["de", "es", "en", "fr"], "fetch"]);
  assert.deepEqual(source.media, { site: "vimeo", videoId: "76979871", duration: 62 });
  assert.match(source.text, /^\[0:05\] At the Eastfield Library, there's always one thing on our minds: how to make every visit feel easy/);
  assert.equal(source.totalChars, source.text.length);
});

test("Vimeo's track follows the caption language setting, falls back to the first, and a video without any says so", async t => {
  const page = await openPanel(t);
  await routeVimeo(page);
  const lang = await page.evaluate(async () => { cfg.captionLang = "fr"; return (await fetchSource("https://vimeo.com/76979871", new AbortController().signal)).lang; });
  assert.equal(lang, "fr");
  const first = await page.evaluate(async () => { cfg.captionLang = "ja"; return (await fetchSource("https://vimeo.com/76979871", new AbortController().signal)).lang; });
  assert.equal(first, "de", "no Japanese track: the first listed");
  await page.unroute("https://player.vimeo.com/video/*/config");
  await routeVimeo(page, { config: { ...vimeoConfig, request: { text_tracks: [] } } });
  assert.equal(await page.evaluate(() => fetchSource("https://vimeo.com/76979871", new AbortController().signal).then(() => "read", e => e.message)), "This Vimeo video has no captions.");
  await page.unroute("https://player.vimeo.com/video/*/config");
  await routeVimeo(page, { status: 403 });
  assert.equal(await page.evaluate(() => fetchSource("https://vimeo.com/76979871", new AbortController().signal).then(() => "read", e => e.message)), "Vimeo did not return this video's details (403).");
});

test("a tab on a Vimeo page is read through the same configuration", async t => {
  const page = await openPanel(t);
  await routeVimeo(page);
  const source = await page.evaluate(() => { testTabs[0].url = "https://vimeo.com/channels/staffpicks/76979871"; return extract("auto", 1); });
  assert.deepEqual([source.media.videoId, source.fetchedVia, source.text.startsWith("[0:05] At the Eastfield Library")], ["76979871", "tab", true]);
});
