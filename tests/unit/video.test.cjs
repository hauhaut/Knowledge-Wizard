const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const h = panel();
const call = expr => JSON.parse(JSON.stringify(h.run(expr) ?? null));

// Expected values below are worked out by hand from the arithmetic in the comments, not by running the code.
test("transcript paragraphs start under a heading when a chapter begins, and without chapters read as in 0.9.3", () => {
  const segs = [
    { start: 0, dur: 4, text: "Welcome." }, { start: 4, dur: 4, text: "Today we talk." },
    { start: 20, dur: 5, text: "Reasons first." }, { start: 25, dur: 5, text: "The old building is full." },
    { start: 130, dur: 5, text: "Counting next." },
  ];
  const chapters = [{ start: 0, title: "Intro" }, { start: 20, title: "Why Libraries Move" }, { start: 120, title: "Counting the Collection" }];
  // 4 follows 0+4 with no gap and 25 follows 20+5, so each pair is one paragraph; 130 is in the chapter that began at 120 (2:00)
  assert.equal(call(`groupSegs(${JSON.stringify(segs)}, ${JSON.stringify(chapters)})`),
    "## [0:00] Intro\n\n[0:00] Welcome. Today we talk.\n\n## [0:20] Why Libraries Move\n\n[0:20] Reasons first. The old building is full.\n\n## [2:00] Counting the Collection\n\n[2:10] Counting next.");
  assert.equal(call(`groupSegs(${JSON.stringify(segs)})`), "[0:00] Welcome. Today we talk.\n\n[0:20] Reasons first. The old building is full.\n\n[2:10] Counting next.");
});

test("a chapter boundary splits a paragraph even when the captions run on without a gap", () => {
  const segs = [{ start: 17, dur: 3, text: "end of intro" }, { start: 20, dur: 3, text: "start of next" }];
  assert.equal(call(`groupSegs(${JSON.stringify(segs)}, [{ start: 0, title: "A" }, { start: 20, title: "B" }])`), "## [0:00] A\n\n[0:17] end of intro\n\n## [0:20] B\n\n[0:20] start of next");
});

test("captions before the first chapter get no heading, and an hour-long chapter reads h:mm:ss", () => {
  const segs = [{ start: 1, dur: 2, text: "cold open" }, { start: 3700, dur: 2, text: "late" }];
  assert.equal(call(`groupSegs(${JSON.stringify(segs)}, [{ start: 10, title: "Main" }, { start: 3661, title: "Q&A" }])`), "[0:01] cold open\n\n## [1:01:01] Q&A\n\n[1:01:40] late");
});

// ytInitialPlayerResponse.storyboards of the invented talk of Hv3TqK9wR_e.player.json (3,588 s)
const SPEC = require("../fixtures/youtube/Hv3TqK9wR_e.player.json").storyboards.playerStoryboardSpecRenderer.spec;

test("storyboard levels follow width#height#count#cols#rows#interval#name#sigh", () => {
  const levels = call(`ytStoryboard(${JSON.stringify(SPEC)}, 3588)`);
  assert.deepEqual(levels.map(l => [l.width, l.height, l.count, l.cols, l.rows, l.interval]), [
    [48, 27, 100, 10, 10, 35.88], // interval 0 in the spec: the 100 frames are spread over the 3,588 s (3588 / 100)
    [80, 45, 360, 10, 10, 10], [160, 90, 360, 5, 5, 10], [320, 180, 360, 3, 3, 10],
  ]);
});

test("a time maps to its frame on the sheet: index = floor(t / interval), sheet = floor(index / (cols x rows)), then column and row", () => {
  const frame = (level, t) => call(`storyboardFrame(ytStoryboard(${JSON.stringify(SPEC)}, 3588)[${level}], ${t})`);
  // t = 1234 s. Level 1 (10 s): index 123 -> sheet 1, slot 23 -> column 3, row 2 -> x 3 x 80, y 2 x 45
  assert.deepEqual(frame(1, 1234), { url: "https://i.ytimg.com/sb/Hv3TqK9wR_e/storyboard3_L1/M1.jpg?sqp=-On7iRNHrmpOvReV2Yst9eK02ilqB-xwBtgD3exjB4==&sigh=rs$DT5n2Lk6ptj5ZW2AshIo0VTZr9_XiZ0PPR", x: 240, y: 90, at: 1230 });
  // Level 0 (35.88 s): index 34 (34 x 35.88 = 1219.9) -> the only sheet, "default", column 4, row 3
  assert.deepEqual(frame(0, 1234), { url: "https://i.ytimg.com/sb/Hv3TqK9wR_e/storyboard3_L0/default.jpg?sqp=-On7iRNHrmpOvReV2Yst9eK02ilqB-xwBtgD3exjB4==&sigh=rs$11ERs3sVneQrg8sfWIKhjBv_j_b4K8C0I0", x: 192, y: 81, at: 1219.92 });
  // Level 3 (3 x 3 per sheet): index 123 -> sheet 13, slot 6 -> column 0, row 2
  assert.deepEqual(frame(3, 1234), { url: "https://i.ytimg.com/sb/Hv3TqK9wR_e/storyboard3_L3/M13.jpg?sqp=-On7iRNHrmpOvReV2Yst9eK02ilqB-xwBtgD3exjB4==&sigh=rs$DoPlJa_QNkn0Fbzj2uzz3iiioimLMaJPIK", x: 0, y: 360, at: 1230 });
  // the last frame is index 359, and a time past the end stays on it: sheet 3, slot 59 -> column 9, row 5
  const last = frame(1, 9999);
  assert.deepEqual([last.url.includes("/M3.jpg?"), last.x, last.y, last.at], [true, 720, 225, 3590]);
});

test("a spec that is not a storyboard gives no levels", () => {
  assert.deepEqual(call('ytStoryboard("", 100)'), []);
  assert.deepEqual(call('ytStoryboard("https://i.ytimg.com/sb/x/storyboard3_L$L/$N.jpg|bad#spec", 100)'), []);
});

test("a storyboard is fetched only from YouTube's image hosts, whatever a saved workspace says", () => {
  const level = "|80#45#360#10#10#10000#M$M#rs$sig";
  for (const base of ["https://evil.test/sb/x/storyboard3_L$L/$N.jpg?sqp=1", "http://i.ytimg.com/sb/x/L$L/$N.jpg", "https://i.ytimg.com.evil.test/sb/x/L$L/$N.jpg", "https://i.ytimg.com/vi/x/L$L/$N.jpg", "http://192.0.2.1/sb/x/L$L/$N.jpg"]) assert.deepEqual(call(`ytStoryboard(${JSON.stringify(base + level)}, 100)`), [], base);
  for (const host of ["i.ytimg.com", "i9.ytimg.com"]) assert.equal(call(`ytStoryboard(${JSON.stringify(`https://${host}/sb/x/storyboard3_L$L/$N.jpg?sqp=1` + level)}, 3588)`).length, 1, host);
});

// What counts as a clock time in an answer: [m:ss] and [h:mm:ss] (seconds 00-59, and minutes 00-59 once there are hours), a range
// of two, optionally led by the source's reference. Every other bracket stays text.
const stamps = text => call(`Array.from(${JSON.stringify(text)}.matchAll(STAMPS), m => [m[0], m[1] || "", m[2]])`);

test("bracketed clock times are found with their reference and range end", () => {
  assert.deepEqual(stamps("at [12:34], then [1:02:03-1:03:10] and [S2 3:05]"), [["[12:34]", "", "12:34"], ["[1:02:03-1:03:10]", "", "1:02:03-1:03:10"], ["[S2 3:05]", "S2", "3:05"]]);
  assert.deepEqual(stamps("[0:00] [59:59] [125:30] [12:34:56]").map(m => m[2]), ["0:00", "59:59", "125:30", "12:34:56"]);
  assert.deepEqual(stamps("[12:34 – 13:10] [12:34—13:10] [S12, 1:02:03 - 1:03:00] [S3: 4:05]").map(m => [m[1], m[2]]), [["", "12:34 – 13:10"], ["", "12:34—13:10"], ["S12", "1:02:03 - 1:03:00"], ["S3", "4:05"]]);
});

test("several times in one bracket are found together, with the reference once, and the list must be clean", () => {
  // glm-5.3 wrote "[7:20, 5:18, 42:15]" in a real answer
  assert.deepEqual(stamps("[7:20, 5:18, 42:15] and [S3 1:00-2:00; 5:00] and [0:05,0:10]"), [["[7:20, 5:18, 42:15]", "", "7:20, 5:18, 42:15"], ["[S3 1:00-2:00; 5:00]", "S3", "1:00-2:00; 5:00"], ["[0:05,0:10]", "", "0:05,0:10"]]);
  for (const text of ["[1:00,]", "[,1:00]", "[1:00, S2]", "[1:00 2:00]", "[1:00, abc]", "[1:00, 2:5]", "[S1 p2, 1:00]"]) assert.deepEqual(stamps(text), [], text);
});

test("citations, ratios, one-digit seconds and unfinished brackets are not clock times", () => {
  for (const text of ["[S1 p2]", "[S1]", "[S1, S2]", "[1:5]", "[16:9]", "[0:60]", "[12:34:5]", "[1:2:03]", "[a:bc]", "12:34", "[12:34", "[1:00-2:00-3:00]", "[S1 p2:30]", "[:30]", "[1:000]"]) assert.deepEqual(stamps(text), [], text);
});

test("the model is told how to cite a moment of a video: [m:ss], and [S2 m:ss] once there are several", () => {
  const video = (ref, title) => ({ ref, title, kind: "video", url: "https://www.youtube.com/watch?v=" + ref, text: "[0:00] hi", langName: "English", media: { site: "youtube", videoId: ref, duration: 60 } });
  const head = sources => h.run(`sourceMessages(${JSON.stringify(sources)}, ${JSON.stringify(sources.map(() => 100))})[1].content`);
  assert.match(head([video("S1", "One")]), /Captions: English\nCite moments of this video as \[m:ss\]\./);
  const two = head([video("S1", "One"), video("S2", "Two")]);
  assert.match(two, /\[S1\] One[^]*Cite moments of this video as \[S1 m:ss\]\.[^]*\[S2\] Two[^]*Cite moments of this video as \[S2 m:ss\]\./);
  assert.doesNotMatch(head([{ ref: "S1", title: "Page", kind: "article", text: "x" }]), /Cite moments/);
});

test("a clock time is its seconds: each colon multiplies by 60", () => {
  // 12 x 60 + 34 = 754; (1 x 60 + 2) x 60 + 3 = 3723; 125 x 60 + 30 = 7530
  assert.deepEqual([["0:00", 0], ["12:34", 754], ["1:02:03", 3723], ["125:30", 7530], ["59:59", 3599]].map(([clock]) => call(`stampSeconds("${clock}")`)), [0, 754, 3723, 7530, 3599]);
});

test("key frames are taken in the middle of each chapter, or of twelve equal parts, and never more than twelve", () => {
  const times = (duration, chapters) => call(`frameTimes(${duration}, ${JSON.stringify(chapters)})`);
  assert.deepEqual(times(120, []), [5, 15, 25, 35, 45, 55, 65, 75, 85, 95, 105, 115], "twelve parts of 10 s");
  assert.deepEqual(times(100, [{ start: 0 }, { start: 20 }, { start: 60 }]), [10, 40, 80], "chapters 0-20, 20-60 and 60-100");
  assert.deepEqual(times(3588, []).slice(0, 2), [149.5, 448.5], "parts of 299 s");
  // 30 chapters of 10 s: the ones at index floor((i + 0.5) x 30 / 12) = 1, 3, 6, 8, 11, 13, 16, 18, 21, 23, 26, 28, each by its middle
  assert.deepEqual(times(300, Array.from({ length: 30 }, (_, i) => ({ start: i * 10 }))), [15, 35, 65, 85, 115, 135, 165, 185, 215, 235, 265, 285]);
});

// ---------- WebVTT and Vimeo ----------
const vtt = text => call(`parseVtt(${JSON.stringify(text)})`);

test("WebVTT cues come out as start, length and plain text, whatever surrounds them", () => {
  const text = "WEBVTT - a title\r\n\r\nSTYLE\r\n::cue { color: yellow }\r\n\r\nNOTE\r\na comment\r\n\r\nintro\r\n00:00.500 --> 00:01.900 align:start position:10%\r\nFirst line\r\nsecond &lt;line&gt;\r\n\r\n1:02:03.004 --> 1:02:05.000\r\n<v Ann>Late</v> one &nbsp;&amp; more\r\n\r\n00:09.000 --> 00:09.500\r\n<c.loud></c>\r\n";
  // 0.5 -> 1.9 is 1.4 s; 1 h 2 min 3.004 s = 3723.004 -> 3725 is 1.996 s; the last cue has no words and is dropped
  assert.deepEqual(vtt(text), [{ start: 0.5, dur: 1.4, text: "First line second <line>" }, { start: 3723.004, dur: 1.996, text: "Late one & more" }]);
  assert.deepEqual(vtt("not a vtt file"), []);
});

const VIMEO_VTT = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../fixtures/vimeo/en.vtt"), "utf8");
test("the English track of the sample Vimeo video has 14 cues, from 5.237 s to 50.646 s", () => {
  const cues = vtt(VIMEO_VTT);
  assert.equal(cues.length, 14);
  // 8.043 - 5.237 = 2.806 and 50.646 - 46.941 = 3.705; the <i> tags go and the two lines of a cue are joined
  assert.deepEqual(cues[0], { start: 5.237, dur: 2.806, text: "At the Eastfield Library, there's always one thing on our minds:" });
  assert.deepEqual(cues.at(-1), { start: 46.941, dur: 3.705, text: "Introducing the new Eastfield Library." });
  // every gap between cues is under the 3 s of a paragraph break and the whole is under 60 s, so the captions read as one paragraph from 0:05
  assert.match(call(`groupSegs(${JSON.stringify(cues)})`), /^\[0:05\] At the Eastfield Library, there's always one thing on our minds: how to make every visit[^]*Introducing the new Eastfield Library\.$/);
  assert.doesNotMatch(call(`groupSegs(${JSON.stringify(cues)})`), /\n/);
});

test("a Vimeo address names its video in every form Vimeo uses", () => {
  const id = url => call(`vimeoId(${JSON.stringify(url)})`);
  for (const url of ["https://vimeo.com/76979871", "https://www.vimeo.com/76979871?autoplay=1", "https://vimeo.com/channels/staffpicks/76979871", "https://vimeo.com/groups/shortfilms/videos/76979871#t=30s", "https://vimeo.com/76979871/abcdef1234", "https://player.vimeo.com/video/76979871?h=abc"]) assert.equal(id(url), "76979871", url);
  for (const url of ["https://vimeo.com/", "https://vimeo.com/user123", "https://vimeo.com/channels/staffpicks", "https://example.com/vimeo.com/76979871", "http://vimeo.com/76979871", "https://vimeo.com/123"]) assert.equal(id(url), "", url);
});

// ---------- the captions of a page's video ----------
// A page names its caption file itself, and the panel may read any address: it reads one on the internet, or on the page's own host,
// and never one on this machine or the network it is on for a page elsewhere, nor a local file
test("a page's caption track is fetched only from the internet or from the page's own host", async () => {
  const cases = [
    ["https://news.example/story", "https://cdn.example/subs/en.vtt", true],
    ["https://news.example/story", "http://192.168.1.1/router/status.vtt", false],
    ["https://news.example/story", "http://localhost:8080/subs.vtt", false],
    ["https://news.example/story", "file:///C:/Users/me/subs.vtt", false],
    ["http://nas.lan/videos/tides", "http://nas.lan/subs/tides.vtt", true],
    ["http://127.0.0.1:8080/videos/tides", "http://127.0.0.1:9000/subs/tides.vtt", true],
    ["http://nas.lan/videos/tides", "http://192.168.1.1/status.vtt", false],
  ];
  for (const [address, src, read] of cases) {
    const v = panel({ stored: { rememberHistory: false }, route: () => new Response("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHigh water at noon\n", { headers: { "content-type": "text/vtt" } }) });
    await v.run("loadCfg()");
    v.chrome.scripting.executeScript = async () => [{ result: { ok: true, duration: 10, tracks: [{ label: "English", lang: "en", kind: "subtitles", src, cues: null }] } }];
    const text = await v.run(`withVideoCaptions({ id: 202, url: ${JSON.stringify(address)}, title: "Tides" }, { kind: "article", url: ${JSON.stringify(address)}, title: "Tides", text: "Page text." }, new AbortController().signal).then(p => p.text)`);
    assert.deepEqual([v.other.map(o => o.url), text.includes("High water at noon")], [read ? [src] : [], read], src);
  }
});

// The page also decides where its caption file's server sends the panel next: a redirect from the internet to this machine or its network is
// not followed, as for any download (README: "never through a redirect to your own network"), and a track that cannot be fetched leaves
// the page readable without its captions
test("a caption track that redirects to this machine or network is not read, and one that cannot be fetched leaves the page readable", async () => {
  const CUES = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHigh water at noon\n";
  for (const [src, redirect, asked, read] of [
    ["https://cdn.example/subs/en.vtt", "http://192.168.1.1/router.vtt", ["https://cdn.example/subs/en.vtt"], false],
    ["https://cdn.example/subs/en.vtt", "http://127.0.0.1:8080/admin.vtt", ["https://cdn.example/subs/en.vtt"], false],
    ["https://cdn.example/subs/en.vtt", "https://cdn2.example/subs/en.vtt", ["https://cdn.example/subs/en.vtt", "https://cdn2.example/subs/en.vtt"], true],
    ["https://unreachable.example/en.vtt", null, ["https://unreachable.example/en.vtt"], false],
  ]) {
    const seen = [];
    const v = panel({ stored: { rememberHistory: false }, route: (url, options) => {
      seen.push(url);
      if (url.startsWith("https://unreachable")) throw new TypeError("Failed to fetch");
      if (url !== src) return new Response(CUES, { headers: { "content-type": "text/vtt" } });
      if (options.redirect === "manual") return new Response(null, { status: 302, headers: { location: redirect } });
      seen.push(redirect); return new Response(CUES, { headers: { "content-type": "text/vtt" } }); // fetch follows a redirect unless told not to
    } });
    await v.run("loadCfg()");
    v.chrome.scripting.executeScript = async () => [{ result: { ok: true, duration: 10, tracks: [{ label: "English", lang: "en", kind: "subtitles", src, cues: null }] } }];
    const page = `({ id: 202, url: "https://news.example/story", title: "Tides" }, { kind: "article", url: "https://news.example/story", title: "Tides", text: "Page text." }`;
    const text = await v.run(`withVideoCaptions${page}, new AbortController().signal).then(p => p.text, e => "failed: " + e.message)`);
    assert.deepEqual([seen, text.startsWith("Page text."), text.includes("High water at noon")], [asked, true, read], redirect || src);
    assert.equal(await v.run(`withVideoCaptions${page}, AbortSignal.abort()).then(() => "read", e => e.name)`), "AbortError", "Stop still stops it");
  }
});

// Research and digests send no cookies (extract.js fetchSource, automated); a Vimeo address read that way is no exception
test("a Vimeo video read by research or a digest asks for its details without cookies; one added by hand sends them", async () => {
  const config = { video: { id: 1234567, title: "Tides", duration: 60, owner: { name: "Sea" } }, request: { text_tracks: [{ lang: "en", label: "English", url: "/texttrack/1.vtt" }] } };
  for (const [automated, credentials] of [[true, "omit"], [false, "include"]]) {
    const v = panel({ stored: { rememberHistory: false }, route: url => /\/config$/.test(url) ? Response.json(config) : new Response("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHigh water\n") });
    await v.run("loadCfg()");
    assert.match(await v.run(`fetchSource("https://vimeo.com/1234567", new AbortController().signal, ${automated}).then(s => s.text)`), /High water/);
    assert.equal(v.other.find(o => o.url === "https://player.vimeo.com/video/1234567/config").options.credentials, credentials);
  }
});

// ---------- the transcript around a moment ----------
test("the transcript around a moment is the paragraphs that overlap 90 s before to 30 s after it, with their chapter headings", () => {
  // a paragraph runs from its start to the next one's, and at most 60 s (the length groupSegs gives them)
  const text = "# A talk\n\nSome page text.\n\n## [0:00] Intro\n\n[0:00] Zero.\n\n[1:00] One.\n\n[2:00] Two.\n\n## [3:00] Middle\n\n[3:00] Three.\n\n[4:00] Four.\n\n[5:00] Five.\n\n[6:00] Six.";
  const around = (at, source = text) => h.run(`transcriptWindow(${JSON.stringify(source)}, ${at})`);
  // 4:30 = 270 s: the window is 180-300 s. 3:00-4:00 and 4:00-5:00 overlap it; 2:00-3:00 ends where it starts and 5:00 starts where it ends
  assert.equal(around(270), "## [3:00] Middle\n\n[3:00] Three.\n\n[4:00] Four.");
  // 0:10: the window 0:00-0:40 (nothing before the start) holds only the first paragraph
  assert.equal(around(10), "## [0:00] Intro\n\n[0:00] Zero.");
  // 0:55: the window is up to 1:25, so 1:00 joins; 6:30 = 390 s: the window starts at 300, so 5:00 (ends 6:00) and 6:00 (the last one runs its 60 s) are in
  assert.equal(around(55), "## [0:00] Intro\n\n[0:00] Zero.\n\n[1:00] One.");
  assert.equal(around(390), "[5:00] Five.\n\n[6:00] Six.");
  // two paragraphs a long silence apart: nothing overlaps 5:00, so the nearest one (0:00-1:00 is 240 s away, 10:00-11:00 is 300 s) stands in
  assert.equal(around(300, "[0:00] Early.\n\n[10:00] Late."), "[0:00] Early.");
  assert.equal(around(30, "no timestamps here"), "");
});

// ---------- what a cited time names ----------
// A talk laid out as groupSegs lays a transcript out (the talk of tests/live/documents.cjs, shortened): each paragraph opens with its
// time, and a chapter's heading stands before the chapter's first paragraph.
const TALK = ["## [0:00] Introduction", "[0:00] Good morning, I led the rebuild of the signalling.", "[0:24] Today: what went well and what went badly.",
  "## [1:10] The old system", "[1:10] The old system had 1,140 relay boxes.", "[2:05] Faults took hours to find.",
  "## [3:30] The rebuild", "[3:30] A 300 metre test loop at the Edgeworth depot.", "[5:15] The replacement took 26 nights."].join("\n\n");
test("a cited time names the paragraph it falls in, with the heading of the chapter that paragraph opens, and a range all from its first to its last", () => {
  const said = (from, to = from, text = TALK) => h.run(`(span => span && ${JSON.stringify(text)}.slice(...span))(transcriptSpan({ text: ${JSON.stringify(text)} }, ${from}, ${to}))`);
  // 1:10 = 70 s and 1:30 = 90 s: the chapter that starts at 1:10 and its first paragraph, which run to the paragraph of 2:05
  assert.equal(said(70), "## [1:10] The old system\n\n[1:10] The old system had 1,140 relay boxes.\n\n");
  assert.equal(said(90), said(70));
  assert.equal(said(0), "## [0:00] Introduction\n\n[0:00] Good morning, I led the rebuild of the signalling.\n\n");
  assert.equal(said(30), "[0:24] Today: what went well and what went badly.\n\n");
  assert.equal(said(125), "[2:05] Faults took hours to find.\n\n");
  // past the last paragraph's start, the last paragraph, to the end of the text
  assert.equal(said(400), "[5:15] The replacement took 26 nights.");
  // 1:10-3:30: from the chapter at 1:10 to the end of the paragraph of 3:30
  assert.equal(said(70, 210), "## [1:10] The old system\n\n[1:10] The old system had 1,140 relay boxes.\n\n[2:05] Faults took hours to find.\n\n## [3:30] The rebuild\n\n[3:30] A 300 metre test loop at the Edgeworth depot.\n\n");
  // a chapter's heading a second before its first words, a time before the first paragraph, captions after a page's own text
  const late = "[0:03] Hello.\n\n## [0:45] Why\n\n[0:46] Crates travel.";
  assert.deepEqual([said(0, 0, late), said(45, 45, late)], ["[0:03] Hello.\n\n", "## [0:45] Why\n\n[0:46] Crates travel."]);
  assert.equal(said(31, 31, "# Harbour clip\n\nPage text.\n\n## Video captions (English)\n\n[0:00] Hi there.\n\n[0:30] Bye."), "[0:30] Bye.");
  assert.equal(said(10, 10, "no timestamps here"), null);
});

