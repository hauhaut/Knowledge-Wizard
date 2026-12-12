const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

// Speech core: sentences, the voice a request goes to, and the player that speaks units one after another. Expected values are worked
// out by hand in the comments; the engines are fakes that record what the page asks of them.
const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const sentences = (h, ...args) => plain(h.run(`voiceSentences(${args.map(a => JSON.stringify(a)).join(", ")})`));

test("text is cut into sentences, each with its place in the text", () => {
  const h = panel();
  // "First one." is 10 characters (0-9), a space, "Second one!" 11 characters from 11, a space, "Third?" 6 from 23, a space, "Done" 4 from 30
  assert.deepEqual(sentences(h, "First one. Second one! Third? Done"), [{ start: 0, end: 10 }, { start: 11, end: 22 }, { start: 23, end: 29 }, { start: 30, end: 34 }]);
  assert.deepEqual(sentences(h, ""), []);
  assert.deepEqual(sentences(h, "  \n "), [], "nothing to say");
  // numbers and abbreviations with a lower-case word after them stay inside their sentence (UAX 29 sentence boundaries)
  assert.deepEqual(sentences(h, "It cost $3.50, e.g. a tea. Next."), [{ start: 0, end: 26 }, { start: 27, end: 32 }]);
});

test("a sentence longer than the limit is cut after the last comma in its second half, else at the last space", () => {
  const h = panel();
  // 47 characters. Limit 20: the window 0-19 is "alpha beta, gamma de", whose last ", " has its comma at 10 (>= 20 / 2), so the cut follows it (0-11). The next
  // window 12-31 is "gamma delta, epsilon", comma at 23 (11 into the window), cut 12-24. Then 25-44 is "epsilon zeta eta the" with no comma: its last
  // space is at 41, so 25-41. What is left, 42-47, is "theta".
  const text = "alpha beta, gamma delta, epsilon zeta eta theta";
  assert.equal(text.length, 47);
  assert.deepEqual(sentences(h, text, 20), [{ start: 0, end: 11 }, { start: 12, end: 24 }, { start: 25, end: 41 }, { start: 42, end: 47 }]);
  assert.deepEqual(sentences(h, "x".repeat(45), 20), [{ start: 0, end: 20 }, { start: 20, end: 40 }, { start: 40, end: 45 }], "no break at all: cut at the limit");
});

test("grouping joins neighbouring sentences while they fit the limit, for speakers that read a turn at a time", () => {
  const h = panel();
  // "First one. Second one!" is 0-22 (22 characters) and fits 25; adding " Third?" would make 29. "Third? Done" is 23-34 and fits.
  assert.deepEqual(sentences(h, "First one. Second one! Third? Done", 25, true), [{ start: 0, end: 22 }, { start: 23, end: 34 }]);
});

test("spoken text drops citations and timestamps, closes the gaps they leave and says nothing for what is left empty", () => {
  const h = panel();
  const say = text => h.run(`voiceSpoken(${JSON.stringify(text)})`);
  assert.equal(say("High tide comes twice a day [S1] ."), "High tide comes twice a day.");
  assert.equal(say("Two sources agree [S2 p4], [S3]."), "Two sources agree.", "a comma that only joined two citations goes with them");
  assert.equal(say("It happens at [1:23] and [1:02:03]."), "It happens at and.");
  assert.equal(say("  [S1]  "), "");
  assert.equal(say("array[0] stays"), "array[0] stays", "other brackets are words");
});

// a time with its source's reference is a citation of the transcript (player.js renderStamps), and a range or a list is times too
test("spoken text drops a time with its source's reference, a range and a list of times, as it drops a bare time", () => {
  const say = text => panel().run(`voiceSpoken(${JSON.stringify(text)})`);
  assert.equal(say("Tides turn at [S1 1:23] and [S2 3:05–4:10] or [7:20, 5:18]."), "Tides turn at and or.");
  assert.equal(say("Ratios [16:9] and [S1 p2] stay apart [S1 1:23]."), "Ratios [16:9] and stay apart.");
});

// ---------- which voice a request goes to ----------
const voices = [
  { name: "David", lang: "en-US", localService: true, default: true },
  { name: "Zira", lang: "en-US", localService: true },
  { name: "Google UK English", lang: "en-GB", localService: false },
  { name: "Hortense", lang: "fr-FR", localService: true },
];
const withVoices = (list = voices, speech = {}) => {
  const h = panel();
  h.ctx.speechSynthesis = { getVoices: () => list };
  h.run(`Object.assign(cfg.speech, ${JSON.stringify(speech)})`);
  return h;
};
const target = h => h.run("voiceTarget()");
const failure = (h, code = "voiceTarget()") => h.run(`(() => { try { ${code}; return "no error"; } catch (e) { return e.message; } })()`);

// the voices a target speaks with, by name (the target's arrays belong to the page's realm, so they are copied before they are compared)
const named = (speech, list = voices) => plain(target(withVoices(list, speech)).voices.map(v => v.name));

test("browser voices: the default voice and the next local voice of its language, or the same voice pitched lower", () => {
  const two = target(withVoices());
  assert.deepEqual(plain([two.engine, two.voices.map(v => v.name), two.pitch, two.rate]), ["browser", ["David", "Zira"], [1, 1], 1]);
  // Zira, named: the other host is the first other local voice of her language (David); a French voice is a different language, an online one is skipped
  assert.deepEqual(named({ browserVoices: ["Zira", ""] }), ["Zira", "David"]);
  assert.deepEqual(named({ browserVoices: ["Hortense", ""] }), ["Hortense", "Hortense"], "no other French voice: the same one");
  assert.deepEqual(plain(target(withVoices(voices, { browserVoices: ["Hortense", ""] })).pitch), [1, 0.8], "and the second host is told apart by a lower pitch");
  assert.deepEqual(named({ browserVoices: ["David", "Google UK English"] }), ["David", "Google UK English"], "a chosen second voice wins");
  assert.equal(target(withVoices(voices, { rate: 1.5 })).rate, 1.5);
});

test("a local-only workspace speaks only with voices that run on this computer", () => {
  const h = withVoices(voices, { browserVoices: ["David", "Google UK English"] });
  assert.equal(failure(h), "no error", "an online voice is fine in an ordinary workspace");
  h.run("workspace.localOnly = true");
  assert.equal(failure(h), "This workspace is local only, and the voice “Google UK English” is an online voice. Choose a voice that runs on this computer in Settings → Audio.");
  h.run('cfg.speech.browserVoices = ["David", ""]');
  assert.equal(failure(h), "no error");
  const none = withVoices([]);
  none.run("workspace.localOnly = true");
  assert.equal(failure(none), "This workspace is local only, and this browser lists no voices, so it cannot tell whether speech stays on this computer.");
  assert.equal(failure(panel()), "This browser cannot speak. Choose a speech server in Settings → Audio.", "no speechSynthesis at all");
});

// A browser that lists voices and flags none as its default speaks the first host in a voice of its own choosing, which may be an online
// one: where the speech goes is as unknown as with no voices at all, so the same refusal applies unless a voice is chosen in Settings.
test("a local-only workspace, or a conversation with private material, refuses a browser that names no default voice unless Settings names a voice that runs here", () => {
  const unflagged = [{ name: "Zira", lang: "en-US", localService: true }, { name: "Google UK English", lang: "en-GB", localService: false }];
  const REFUSED = "This workspace is local only, and this browser has no default voice, so it cannot tell whether speech stays on this computer. Choose a voice that runs on this computer in Settings → Audio.";
  const localOnly = (speech = {}) => { const h = withVoices(unflagged, speech); h.run("workspace.localOnly = true"); return h; };
  assert.equal(failure(localOnly()), REFUSED);
  assert.equal(failure(localOnly({ browserVoices: ["", "Zira"] })), REFUSED, "a voice chosen for the second host only leaves the first host's unknown");
  assert.equal(failure(localOnly({ browserVoices: ["Gone", ""] })), REFUSED, "so does a chosen voice that is no longer installed");
  assert.equal(failure(localOnly({ browserVoices: ["Zira", ""] })), "no error", "a voice chosen in Settings that runs on this computer is known");
  assert.equal(failure(localOnly({ browserVoices: ["Google UK English", ""] })), "This workspace is local only, and the voice “Google UK English” is an online voice. Choose a voice that runs on this computer in Settings → Audio.");
  const private_ = withVoices(unflagged);
  private_.run('conversationTurns.push({ question: "q", answer: "a", private: true })');
  assert.equal(failure(private_), REFUSED, "an answer made from private material is as local only as the workspace");
  assert.deepEqual(plain(target(withVoices(unflagged)).voices), [null, null], "an ordinary workspace is not refused: the browser picks the voices itself");
});

const server = (speech = {}) => {
  const h = panel();
  h.run(`Object.assign(cfg.speech, { engine: "server", base: "http://127.0.0.1:8880/v1/", model: "kokoro", voices: ["af_bella", "am_michael"] }, ${JSON.stringify(speech)})`);
  return h;
};

test("a speech server needs an endpoint, a model and a voice, and a local-only workspace refuses a hosted one", () => {
  assert.equal(failure(server({ base: "", model: "" })), "A speech server is not set up. Choose an endpoint and model in Settings → Audio.");
  assert.equal(failure(server({ voices: ["", ""] })), "The speech server needs a voice. Enter one in Settings → Audio.");
  const ok = server();
  ok.run('secrets.speech = { apiKey: "k-1" }');
  assert.deepEqual(plain(target(ok)), { engine: "server", url: "http://127.0.0.1:8880/v1/audio/speech", model: "kokoro", names: ["af_bella", "am_michael"], key: "k-1", local: true, host: "127.0.0.1:8880", rate: 1 });
  assert.deepEqual(plain(target(server({ voices: ["alloy", ""] })).names), ["alloy", "alloy"], "one voice speaks for both hosts");
  const hosted = server({ base: "https://api.openai.com/v1", model: "gpt-4o-mini-tts" });
  hosted.run("workspace.localOnly = true");
  assert.equal(failure(hosted), "This workspace is local only, and the speech server api.openai.com is not on this machine or network.");
});

test("the label for a voice says where the text goes", () => {
  const label = (speech, used) => panel().run(`voiceLabel(${JSON.stringify(speech)}${used ? ", " + JSON.stringify(used) : ""})`);
  assert.equal(label({ engine: "server", host: "127.0.0.1:8880", local: true }), "127.0.0.1:8880 (on this machine or network)");
  assert.equal(label({ engine: "server", host: "api.openai.com", local: false }), "api.openai.com (over the internet)");
  const two = { engine: "browser", voices: [{ name: "David", localService: true }, { name: "Zira", localService: true }] };
  assert.equal(label(two), "David and Zira");
  assert.equal(label(two, [0]), "David", "reading aloud uses the first voice only");
  assert.equal(label({ engine: "browser", voices: [{ name: "Google UK English", localService: false }, { name: "Zira", localService: true }] }, [0]), "Google UK English (online: the browser sends the text to its provider)");
  assert.equal(label({ engine: "browser", voices: [undefined, undefined] }), "the browser's default voice");
});

// ---------- the browser's engine ----------
// A speechSynthesis that records what is asked of it. speak() queues an utterance; the test ends the one that speaks with finish(), and
// cancel() ends every queued one with the error the specification gives for it (Web Speech API: "canceled").
const browser = (speech = {}) => {
  const log = [], waiting = [], h = panel();
  Object.assign(h.ctx, {
    speechSynthesis: {
      getVoices: () => voices,
      speak: u => { log.push(["speak", u.text, u.voice?.name, u.rate, u.pitch]); waiting.push(u); },
      cancel: () => { log.push(["cancel"]); for (const u of waiting.splice(0)) u.onerror?.({ error: "canceled" }); },
      pause: () => log.push(["pause"]), resume: () => log.push(["resume"]),
    },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  });
  h.run(`Object.assign(cfg.speech, ${JSON.stringify(speech)})`);
  return { h, log, waiting, finish: () => waiting.shift().onend({}) };
};
const UNITS = [{ text: "One.", voice: 0 }, { text: "Two.", voice: 1 }, { text: "Three.", voice: 0 }];
const play = (h, units = UNITS, options = "{}") => { h.ctx.units = units; return h.run(`(globalThis.seen ||= [], voicePlay(units, Object.assign({ onUnit: i => seen.push(i) }, ${options})))`); };

test("units are spoken one after another, each with its host's voice, and the player says which one it is on", async () => {
  const { h, log, finish } = browser({ rate: 1.25 });
  const session = play(h);
  await tick();
  assert.deepEqual(log, [["speak", "One.", "David", 1.25, 1]], "the second unit waits for the first");
  finish(); await tick();
  assert.deepEqual(log.at(-1), ["speak", "Two.", "Zira", 1.25, 1]);
  finish(); await tick(); finish();
  assert.equal(await session.done, "ended");
  assert.deepEqual(plain(h.run("seen")), [0, 1, 2]);
  assert.equal(h.run("voiceCurrent"), null, "nothing is playing after the end");
});

test("pause and resume go to the browser, and a unit that starts while paused stays silent until resumed", async () => {
  const { h, log, finish } = browser();
  const session = play(h);
  await tick();
  session.pause(); session.resume();
  assert.deepEqual(log.slice(-2), [["pause"], ["resume"]]);
  session.pause(); finish(); await tick();
  assert.deepEqual(log.slice(-2), [["speak", "Two.", "Zira", 1, 1], ["pause"]], "the next unit is queued and paused at once");
  session.resume();
  finish(); await tick(); finish();
  assert.equal(await session.done, "ended");
});

test("jump continues from another unit, stop ends the player, and a new player stops the one before it", async () => {
  const { h, log, finish } = browser();
  const session = play(h);
  await tick();
  session.jump(2); await tick();
  assert.deepEqual(log.slice(-2), [["cancel"], ["speak", "Three.", "David", 1, 1]], "the unit that was speaking is cut off, the one jumped to is spoken");
  session.jump(2); await tick();
  assert.deepEqual(log.slice(-1), [["speak", "Three.", "David", 1, 1]], "jumping to the unit that speaks starts it again");
  assert.deepEqual(plain(h.run("seen")), [0, 2, 2]);
  session.stop();
  assert.equal(await session.done, "stopped");
  assert.equal(h.run("voiceCurrent"), null);
  const before = log.length;
  await tick();
  assert.equal(log.length, before, "nothing is spoken after stop");
  const first = play(h), second = play(h);
  await tick();
  assert.equal(await first.done, "stopped", "starting a second player stops the first");
  second.stop(); await second.done;
});

test("a browser that cannot speak a unit ends the player with the reason, and a cut-off unit is not an error", async () => {
  const { h, waiting } = browser();
  const session = play(h);
  await tick();
  waiting.pop().onerror({ error: "synthesis-failed" });
  await assert.rejects(session.done, /The browser could not speak this \(synthesis-failed\)\./);
  assert.equal(h.run("voiceCurrent"), null);
  const again = play(h);
  await tick();
  waiting.pop().onerror({ error: "interrupted" });
  await tick();
  assert.deepEqual(plain(h.run("seen")), [0, 0, 1], "an interruption by the browser moves on to the next unit");
  again.stop(); await again.done;
});

test("a player that cannot be set up throws before anything is said", () => {
  const h = panel();
  assert.throws(() => play(h), /This browser cannot speak/);
});

// ---------- a speech server ----------
function fakeServer(h, { status = 200, type = "audio/mpeg" } = {}) {
  const requests = [], sounds = [];
  h.ctx.fetch = async (url, options) => {
    options.signal?.throwIfAborted();
    requests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return status === 200 ? new Response(new Uint8Array([0xff, 0xfb, requests.length]), { headers: { "content-type": type } }) : new Response("no voice", { status });
  };
  h.ctx.Audio = class { constructor(src) { this.src = src; this.log = []; sounds.push(this); } play() { this.log.push("play"); return Promise.resolve(); } pause() { this.log.push("pause"); } };
  return { requests, sounds, end: () => sounds.at(-1).onended() };
}

test("a server speaks each unit from a request in the OpenAI shape, asks for the next two while one plays, and plays at the chosen speed", async () => {
  const h = server({ rate: 1.5 }), { requests, sounds, end } = fakeServer(h);
  h.run('secrets.speech = { apiKey: "k-1" }');
  const four = [...UNITS, { text: "Four.", voice: 1 }];
  const session = play(h, four);
  await tick(); await tick();
  assert.deepEqual(requests.map(r => r.body.input), ["One.", "Two.", "Three."], "the unit and the two after it, in order");
  assert.deepEqual(plain(requests[0]), { url: "http://127.0.0.1:8880/v1/audio/speech", headers: { "Content-Type": "application/json", Authorization: "Bearer k-1" }, body: { model: "kokoro", input: "One.", voice: "af_bella", response_format: "mp3" } });
  assert.deepEqual(requests.map(r => r.body.voice), ["af_bella", "am_michael", "af_bella"], "each unit with its host's voice");
  assert.equal(sounds.length, 1);
  assert.deepEqual([sounds[0].log, sounds[0].playbackRate], [["play"], 1.5]);
  end(); await tick(); await tick();
  assert.equal(requests.length, 4, "the fourth is asked for when the second starts");
  assert.equal(sounds.length, 2);
  end(); await tick(); end(); await tick(); end();
  assert.equal(await session.done, "ended");
  assert.equal(requests.length, 4, "every unit was asked for once");
});

test("pause and resume act on the sound, jump and stop silence it, and a clip that was fetched is kept for the next player", async () => {
  const h = server(), { requests, sounds } = fakeServer(h);
  h.run("globalThis.clips = new Map()");
  const session = play(h, UNITS, "{ clips }");
  await tick(); await tick();
  session.pause(); session.resume();
  assert.deepEqual(sounds[0].log, ["play", "pause", "play"]);
  session.jump(2); await tick(); await tick();
  assert.equal(sounds[0].log.at(-1), "pause", "the sound that was playing is cut off");
  assert.equal(sounds.length, 2, "and the unit jumped to plays");
  session.stop(); await session.done;
  assert.equal(sounds[1].log.at(-1), "pause");
  const before = requests.length;
  const again = play(h, UNITS, "{ clips }");
  await tick(); await tick();
  assert.equal(requests.length, before, "the same units from the same cache need no request");
  again.stop(); await again.done;
});

test("a server that refuses a unit ends the player with what it said, and a failed clip is asked for again next time", async () => {
  const h = server(), { requests } = fakeServer(h, { status: 400 });
  h.run("globalThis.clips = new Map()");
  const session = play(h, UNITS, "{ clips }");
  await assert.rejects(session.done, /^Error: 127\.0\.0\.1:8880 answered 400: no voice$/);
  await tick();
  assert.equal(h.run("clips.size"), 0, "a refusal is not cached");
  h.ctx.fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(play(h).done, /Cannot reach the speech server 127\.0\.0\.1:8880 \(Failed to fetch\)/);
  assert.ok(requests.length >= 1);
});

// A server may repeat the request's headers in its refusal, and the reason is shown in the panel: the saved key is taken out first, and
// the cut at 300 characters comes after, so a key that straddles it does not leave its first half behind.
test("the reason a speech server gives for refusing a unit never carries the key it was sent with", async () => {
  const h = server();
  h.run('secrets.speech = { apiKey: "speech-key-0123456789" }');
  const refused = body => { h.ctx.fetch = async () => new Response(body, { status: 401 }); return play(h).done.then(() => "spoke", e => e.message); };
  assert.equal(await refused('{"error":"unauthorized: Bearer speech-key-0123456789"}'), '127.0.0.1:8880 answered 401: {"error":"unauthorized: Bearer [key]"}');
  assert.equal(await refused("x".repeat(290) + " speech-key-0123456789"), "127.0.0.1:8880 answered 401: " + "x".repeat(290) + " [key]");
});

test("a local-only workspace never sends text to a hosted speech server", () => {
  const h = server({ base: "https://api.openai.com/v1" });
  h.run("workspace.localOnly = true");
  const { requests } = fakeServer(h);
  assert.throws(() => play(h), /This workspace is local only, and the speech server api\.openai\.com is not on this machine or network\./);
  assert.equal(requests.length, 0);
});

test("the presets use the names each project documents", () => {
  const h = panel();
  // OpenAI API reference (audio/speech): models tts-1, tts-1-hd and gpt-4o-mini-tts; voices include alloy and onyx.
  // Kokoro-FastAPI README: base http://localhost:8880/v1, model "kokoro", voices af_bella and af_sky; am_michael is in Kokoro's voice list.
  // speaches docs/usage/text-to-speech.md: base http://localhost:8000/v1, model speaches-ai/Kokoro-82M-v1.0-ONNX, voice af_heart.
  assert.deepEqual(plain(h.run("VOICE_PRESETS")), {
    openai: { name: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini-tts", voices: ["alloy", "onyx"] },
    kokoro: { name: "Kokoro-FastAPI (local)", base: "http://localhost:8880/v1", model: "kokoro", voices: ["af_bella", "am_michael"] },
    speaches: { name: "speaches (local)", base: "http://localhost:8000/v1", model: "speaches-ai/Kokoro-82M-v1.0-ONNX", voices: ["af_heart", "am_michael"] },
  });
});
