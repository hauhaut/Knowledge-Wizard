const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const h = panel();
const call = expr => JSON.parse(JSON.stringify(h.run(expr) ?? null));
const bytes = async blob => [...new Uint8Array(await blob.arrayBuffer())];

// Expected values below are worked out by hand from the formats and the arithmetic in the comments.
test("a WAV file is a 44-byte RIFF header and 16-bit little-endian samples at 16 kHz, mono", async () => {
  // samples 0, 0.25, -0.25, 1 -> 0, round(0.25 x 32767 = 8191.75) = 8192 = 0x2000, -8192 = 0xE000, 32767 = 0x7FFF; 8 bytes of data, so
  // the RIFF size is 36 + 8 = 44 = 0x2C and the data size 8; 16000 = 0x3E80, byte rate 16000 x 2 = 32000 = 0x7D00
  const wav = await bytes(h.run("wavFile(new Float32Array([0, 0.25, -0.25, 1]))"));
  const ascii = (...codes) => codes.map(c => c.charCodeAt(0));
  assert.deepEqual(wav, [
    ...ascii(..."RIFF"), 0x2C, 0, 0, 0, ...ascii(..."WAVE"), ...ascii(..."fmt "), 16, 0, 0, 0, 1, 0, 1, 0, 0x80, 0x3E, 0, 0, 0x00, 0x7D, 0, 0, 2, 0, 16, 0,
    ...ascii(..."data"), 8, 0, 0, 0, 0x00, 0x00, 0x00, 0x20, 0x00, 0xE0, 0xFF, 0x7F,
  ]);
  assert.equal(wav.length, 52);
  const clipped = await bytes(h.run("wavFile(new Float32Array([2, -2]))"));
  assert.deepEqual(clipped.slice(44), [0xFF, 0x7F, 0x01, 0x80], "louder than full scale is held at +-32767 (0x7FFF, 0x8001)");
});

// A chunk is whole seconds and at most maxBytes as a WAV file: 44 + 2 x 16000 x seconds
const plan = async expr => {
  const chunks = h.run(expr), out = [];
  for (const c of chunks) out.push([c.start, c.samples.length / 16000, (await h.run("wavFile")(c.samples).arrayBuffer()).byteLength]);
  return out;
};

test("audio is cut into chunks of whole seconds that fit the upload limit: 24 MB is 749 s", async () => {
  // (24,000,000 - 44) / 2 = 11,999,978 samples = 749.998 s, so 749 s: 749 x 32,000 + 44 = 23,968,044 bytes. 750 s = 749 + 1: the second chunk is
  // 32,000 + 44 = 32,044 bytes (a recording of 2,000 s would be 749 + 749 + 502 s)
  assert.deepEqual(await plan("splitSamples(new Float32Array(750 * 16000).fill(0.5))"), [[0, 749, 23968044], [749, 1, 32044]]);
  assert.deepEqual(await plan("splitSamples(new Float32Array(30 * 16000).fill(0.5))"), [[0, 30, 960044]], "a short file is one chunk");
});

test("a chunk ends where the sound is quietest near its end, so no word is cut in two", async () => {
  // 10 s chunks (44 + 320,000 = 320,044 bytes). 25 s of constant sound: nothing is quieter than anything else, so the cuts stay at 10 and 20 s.
  const dc = "const s = new Float32Array(25 * 16000).fill(0.5);";
  assert.deepEqual(await plan(`(() => { ${dc} return splitSamples(s, 320044); })()`), [[0, 10, 320044], [10, 10, 320044], [20, 5, 160044]]);
  // with silence from 8.0 s to 9.0 s the first cut moves into it. Candidate cuts are the multiples of 0.1 s in the last half of the chunk
  // and score the 0.5 s around them; the last with no sound at all is 8.7 s (8.45-8.95 s is silent, 8.8 s would reach 9.05 s). The next chunk
  // then runs 8.7 -> 18.7 s (constant sound: its end stays), and the last is 25 - 18.7 = 6.3 s: 139,200 / 160,000 / 100,800 samples
  assert.deepEqual(await plan(`(() => { ${dc} s.fill(0, 8 * 16000, 9 * 16000); return splitSamples(s, 320044); })()`), [[0, 8.7, 278444], [8.7, 10, 320044], [18.7, 6.3, 201644]]);
});

test("a cut stays inside its search window however the sound changes (it ended in an endless loop when each step found something quieter)", async () => {
  // a ramp from silence to full level over 25 s: the quietest point of a window is always its first. 10 s chunks have the window 5-10 s, so
  // the cuts are 5, 10 and 15 s (windows 5-10, 10-15 and 15-20 s from the cut before), and the rest from 15 s on is the last chunk
  const ramp = "const s = new Float32Array(25 * 16000); for (let i = 0; i < s.length; i++) s[i] = i / s.length;";
  assert.deepEqual(await plan(`(() => { ${ramp} return splitSamples(s, 320044); })()`), [[0, 5, 160044], [5, 5, 160044], [10, 5, 160044], [15, 10, 320044]]);
});

// ---------- the request and the reply ----------
const reply = require("../fixtures/media/whisper-cpp-jfk.verbose.json");
const answer = body => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const setup = (config = { base: "http://127.0.0.1:9099/v1", model: "whisper-1", language: "" }) => {
  const sent = [], t = panel({ route: (url, options) => { sent.push({ url, options }); return answer(reply); } });
  t.run(`cfg.audio = ${JSON.stringify(config)}`);
  t.run("decodeSamples = async blob => new Float32Array(blob.samples)");
  return { t, sent };
};

test("each chunk is posted as multipart audio.wav with the model and verbose_json, and the key as a bearer token", async () => {
  const { t, sent } = setup({ base: "http://127.0.0.1:9099/v1/", model: "whisper-1", language: "en" });
  t.run('secrets.audio = { apiKey: "k-123" }');
  await t.run("transcribeBlob({ samples: 5 * 16000 }, new AbortController().signal)");
  const [{ url, options }] = sent;
  assert.equal(url, "http://127.0.0.1:9099/v1/audio/transcriptions");
  assert.equal(options.method, "POST");
  assert.equal(options.headers.Authorization, "Bearer k-123");
  const form = options.body;
  assert.deepEqual([form.get("model"), form.get("response_format"), form.get("language")], ["whisper-1", "verbose_json", "en"]);
  assert.deepEqual([form.get("file").name, form.get("file").type, form.get("file").size], ["audio.wav", "audio/wav", 44 + 2 * 5 * 16000]);
});

test("no key and no language sends neither", async () => {
  const { t, sent } = setup();
  await t.run("transcribeBlob({ samples: 16000 }, new AbortController().signal)");
  assert.equal(sent[0].options.headers.Authorization, undefined);
  assert.equal(sent[0].options.body.has("language"), false);
});

test("segment times are the chunk's start plus the server's, in seconds, and the words are trimmed", async () => {
  // Three 10 s chunks, each answered with whisper.cpp's recorded reply for an 11 s clip: segments 0-6.67, 6.67-8 and 8-11 s. Chunk
  // starts are 0, 10 and 20 s, so the second chunk's segments start at 10, 16.67 and 18 s and the third's at 20, 26.67 and 28 s.
  const { t, sent } = setup();
  const done = await t.run("transcribeBlob({ samples: 25 * 16000 }, new AbortController().signal, undefined, 320044)");
  assert.equal(sent.length, 3);
  const segs = JSON.parse(JSON.stringify(done.segs));
  assert.deepEqual(segs.map(s => [s.start, s.dur]), [[0, 6.67], [6.67, 1.33], [8, 3], [10, 6.67], [16.67, 1.33], [18, 3], [20, 6.67], [26.67, 1.33], [28, 3]]);
  assert.deepEqual(segs.slice(0, 3).map(s => s.text), ["And so, my fellow Americans, ask not what your country can", "do for you.", "Ask what you can do for your country."]);
  assert.equal(done.duration, 25);
  assert.equal(done.language, "english");
});

test("a reply without segments is one segment that spans its chunk", async () => {
  const { t } = setup();
  t.ctx.fetch = async () => answer({ text: " Just words. " });
  const done = await t.run("transcribeBlob({ samples: 12 * 16000 }, new AbortController().signal)");
  assert.deepEqual(JSON.parse(JSON.stringify(done.segs)), [{ start: 0, dur: 12, text: "Just words." }]);
});

test("a chunk that the server turns away stops the transcription with the server's reason", async () => {
  const { t } = setup();
  t.ctx.fetch = async () => new Response("file too large", { status: 413 });
  assert.equal(await t.run("transcribeBlob({ samples: 16000 }, new AbortController().signal).then(() => 'done', e => e.message)"), "127.0.0.1:9099 answered 413: file too large");
  t.ctx.fetch = async () => { throw new TypeError("Failed to fetch"); };
  assert.equal(await t.run("transcribeBlob({ samples: 16000 }, new AbortController().signal).then(() => 'done', e => e.message)"), "Cannot reach the transcription endpoint 127.0.0.1:9099 (Failed to fetch)");
});

// A server may repeat the request's headers in its refusal, and the reason is shown in the panel: the saved key is taken out first, and
// the cut at 300 characters comes after, so a key that straddles it does not leave its first half behind.
test("the reason a server gives for refusing a chunk never carries the key it was sent with", async () => {
  const { t } = setup();
  t.run('secrets.audio = { apiKey: "whisper-key-0123456789" }');
  const refuse = body => { t.ctx.fetch = async () => new Response(body, { status: 401 }); return t.run("transcribeBlob({ samples: 16000 }, new AbortController().signal).then(() => 'done', e => e.message)"); };
  assert.equal(await refuse('{"error":"unauthorized: Bearer whisper-key-0123456789"}'), '127.0.0.1:9099 answered 401: {"error":"unauthorized: Bearer [key]"}');
  assert.equal(await refuse("x".repeat(290) + " whisper-key-0123456789"), "127.0.0.1:9099 answered 401: " + "x".repeat(290) + " [key]");
});

test("nothing is sent without an endpoint, or from a local-only workspace to a hosted one", async () => {
  const unset = setup({ base: "", model: "", language: "" });
  assert.equal(await unset.t.run("transcribeBlob({ samples: 16000 }, new AbortController().signal).then(() => 'done', e => e.message)"), "Transcription is not set up. Choose an endpoint and model in Settings → Audio.");
  const hosted = setup({ base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", language: "" });
  hosted.t.run("workspace.localOnly = true");
  assert.equal(await hosted.t.run("transcribeBlob({ samples: 16000 }, new AbortController().signal).then(() => 'done', e => e.message)"), "This workspace is local only, and the transcription endpoint api.groq.com is not on this machine or network.");
  assert.equal(hosted.sent.length, 0);
});

test("the source of a transcribed file says who transcribed it, and its text reads like captions", async () => {
  const { t } = setup();
  const source = JSON.parse(JSON.stringify(await t.run('transcribeMedia({ samples: 5 * 16000, type: "audio/mpeg" }, { title: "talk.mp3" }, new AbortController().signal)')));
  // one 5 s chunk, answered with the three recorded segments: they run on without a gap, so they are one paragraph from 0:00
  assert.equal(source.text, "[0:00] And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country.");
  assert.deepEqual([source.kind, source.title, source.media, source.transcript, source.totalChars === source.text.length, "url" in source], ["audio", "talk.mp3", { site: "file", duration: 5 }, { engine: "127.0.0.1:9099", model: "whisper-1", local: true }, true, false]);
});
