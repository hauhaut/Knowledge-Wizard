const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

// Transcription through the real WebAudio decoder against a fake endpoint that answers with whisper.cpp's recorded reply
const reply = require("../fixtures/media/whisper-cpp-jfk.verbose.json");
const silence = require("../fixtures/media/whisper-cpp-silence.verbose.json"); // what it answers for 3 s of nothing

// A PCM16 WAV file of constant sound at `level` (-1..1): `seconds` of it at `rate` Hz, interleaved over `channels`
function wav({ seconds, rate = 16000, channels = 1, level = 0.5 }) {
  const frames = seconds * rate, out = Buffer.alloc(44 + frames * channels * 2);
  out.write("RIFF", 0); out.writeUInt32LE(out.length - 8, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * channels * 2, 28); out.writeUInt16LE(channels * 2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(frames * channels * 2, 40);
  for (let i = 0; i < frames * channels; i++) out.writeInt16LE(Math.round(level * 32767), 44 + i * 2);
  return out;
}
// The WAV inside a multipart body: from the end of the part's headers to the next boundary
function filePart(body) {
  const text = body.toString("latin1"), start = text.indexOf("\r\n\r\n", text.indexOf('name="file"')) + 4;
  return body.subarray(start, text.indexOf("\r\n--", start));
}

// A download sends cookies (credentials: include), which a cross-origin answer must allow by naming the page's origin
const cors = page => ({ "access-control-allow-origin": new URL(page.url()).origin, "access-control-allow-credentials": "true" });

async function setup(t, { status = 200, delay = 0 } = {}) {
  const page = await openPanel(t), posts = [];
  await page.route("http://127.0.0.1:9099/v1/audio/transcriptions", async route => {
    posts.push(route.request().postDataBuffer());
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: status === 200 ? JSON.stringify(reply) : "model not loaded" }).catch(() => {});
  });
  await page.evaluate(() => { cfg.audio = { preset: "", base: "http://127.0.0.1:9099/v1", model: "whisper-1", language: "" }; });
  return { page, posts };
}
// the bytes become a File in the page, as window.file (a File cannot travel between the test and the page)
const media = (page, bytes, name, type) => page.evaluate(([base64, name, type]) => { window.file = new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], name, { type }); }, [bytes.toString("base64"), name, type]);

test("the browser's decoder turns a 44.1 kHz stereo file into 16 kHz mono, and the server gets exactly that", async t => {
  const { page, posts } = await setup(t);
  const bytes = wav({ seconds: 2, rate: 44100, channels: 2, level: 0.5 });
  await media(page, bytes, "stereo.wav", "audio/wav");
  await page.evaluate(async () => { window.transcribed = await transcribeBlob(file, new AbortController().signal); });
  const sent = filePart(posts[0]);
  // 16 kHz, one channel, 2 s: 32,000 samples = 64,000 bytes; a constant 0.5 comes out as 0.5 x 32767 = 16383.5 (the resampler may be a step off at the ends)
  assert.deepEqual([sent.toString("latin1", 0, 4), sent.readUInt16LE(22), sent.readUInt32LE(24), sent.readUInt32LE(40)], ["RIFF", 1, 16000, 64000]);
  assert.ok(Math.abs(sent.readInt16LE(44 + 2 * 16000) - 16383.5) < 40, "the middle of the file is the level it had: " + sent.readInt16LE(44 + 2 * 16000));
  assert.equal(await page.evaluate(() => transcribed.duration), 2);
});

test("a long file goes in chunks that the server gets in order, each at most the limit, with segment times moved by the chunk's start", async t => {
  const { page, posts } = await setup(t);
  const bytes = wav({ seconds: 25 });
  await media(page, bytes, "long.wav", "audio/wav");
  const done = await page.evaluate(async () => { const r = await transcribeBlob(file, new AbortController().signal, undefined, 320044); return { starts: r.segs.map(s => s.start), duration: r.duration }; });
  assert.deepEqual(posts.map(p => filePart(p).length), [320044, 320044, 160044], "10 s, 10 s and 5 s of 16 kHz mono 16-bit sound, each with its 44-byte header");
  assert.deepEqual(done.starts, [0, 6.67, 8, 10, 16.67, 18, 20, 26.67, 28]);
  assert.equal(done.duration, 25);
});

test("whisper.cpp's [BLANK_AUDIO] for silence is no transcript: a silent file has no speech, and silence between speech leaves only the speech", async t => {
  const { page } = await setup(t);
  const answer = body => page.route("http://127.0.0.1:9099/v1/audio/transcriptions", route => route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) }));
  await media(page, wav({ seconds: 3, level: 0 }), "quiet.wav", "audio/wav");
  await answer(silence);
  assert.equal(await page.evaluate(() => transcribeMedia(file, { title: "quiet.wav" }, new AbortController().signal).then(() => "transcribed", e => e.message)), "No speech was found in this audio.");
  await answer({ ...reply, segments: [...silence.segments, ...reply.segments.map(s => ({ ...s, start: s.start + 3, end: s.end + 3 }))] });
  assert.deepEqual(await page.evaluate(async () => (await transcribeBlob(file, new AbortController().signal)).segs.map(s => [s.start, s.text])),
    [[3, "And so, my fellow Americans, ask not what your country can"], [9.67, "do for you."], [11, "Ask what you can do for your country."]]);
});

test("an attached recording is a source that is transcribed when the question is asked, and the model reads the transcript", async t => {
  const { page, posts } = await setup(t);
  await media(page, wav({ seconds: 11 }), "speech.mp3", "audio/mpeg");
  await page.evaluate(() => addFiles([file]));
  assert.deepEqual(await page.evaluate(() => [attachments.length, workspace.sources.map(s => [s.ref, s.title, s.status])]), [0, [["S1", "speech.mp3", "queued"]]]);
  assert.match(await page.locator("#stats").textContent(), /^speech\.mp3 added as a source\. It is transcribed when you ask/);
  assert.equal(posts.length, 0, "nothing is read until a question or a summary asks for it");
  await page.locator("#chatInput").fill("What is asked of the listener?");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 1);
  const prompt = await page.evaluate(() => testRequests[0].body.messages[1].content);
  assert.match(prompt, /\[S1\] speech\.mp3\nType: audio\nURL: local file\nTranscript: speech-to-text by whisper-1\nCite moments of this audio as \[m:ss\]\.\n\[0:00\] And so, my fellow Americans, ask not what your country can do for you\. Ask what you can do for your country\./);
  await page.waitForFunction(() => !aborter);
  assert.deepEqual(await page.evaluate(() => { const s = workspace.sources[0]; return [s.status, s.kind, s.media, s.transcript]; }), ["loaded", "audio", { site: "file", duration: 11 }, { engine: "127.0.0.1:9099", model: "whisper-1", local: true }]);
  assert.equal(posts.length, 1);
});

test("a video file added with Files is transcribed from its soundtrack and read as a video", async t => {
  const { page } = await setup(t);
  await media(page, wav({ seconds: 11 }), "lecture.mp4", "video/mp4");
  const source = await page.evaluate(() => readAttachment(file, new AbortController().signal));
  assert.deepEqual([source.kind, source.title, source.media.site, "url" in source], ["video", "lecture.mp4", "file", false]);
  assert.match(source.text, /^\[0:00\] And so, my fellow Americans/);
});

test("an address of a recording is downloaded and transcribed, by its type or by its name, and other addresses are read as before", async t => {
  const { page, posts } = await setup(t);
  const bytes = wav({ seconds: 11 });
  for (const [url, type] of [["https://media.test/talk.mp3", "audio/mpeg"], ["https://media.test/clip.WAV?token=1", "application/octet-stream"], ["https://media.test/stream", "video/mp4"]])
    await page.route(url, route => route.fulfill({ contentType: type, headers: cors(page), body: bytes }));
  const sources = await page.evaluate(async () => {
    const out = [];
    for (const url of ["https://media.test/talk.mp3", "https://media.test/clip.WAV?token=1", "https://media.test/stream"]) { const s = await fetchSource(url, new AbortController().signal); out.push([s.kind, s.title, s.url, s.media.site, s.fetchedVia, s.text.slice(0, 12)]); }
    return out;
  });
  assert.deepEqual(sources, [
    ["audio", "talk.mp3", "https://media.test/talk.mp3", "url", "fetch", "[0:00] And s"],
    ["audio", "clip.WAV", "https://media.test/clip.WAV?token=1", "url", "fetch", "[0:00] And s"],
    ["video", "stream", "https://media.test/stream", "url", "fetch", "[0:00] And s"],
  ]);
  assert.equal(posts.length, 3);
});

test("a tab that shows a recording by its own address is transcribed too", async t => {
  const { page } = await setup(t);
  await page.route("https://media.test/talk.mp3", route => route.fulfill({ contentType: "audio/mpeg", headers: cors(page), body: wav({ seconds: 11 }) }));
  const source = await page.evaluate(() => {
    chrome.scripting.executeScript = async ({ func }) => [{ result: func.name === "injPage" ? { mediaUrl: "https://media.test/talk.mp3" } : {} }];
    return extract("auto", 1);
  });
  assert.deepEqual([source.kind, source.url, source.fetchedVia, source.media.site], ["audio", "https://media.test/talk.mp3", "tab", "url"]);
});

test("a recording that cannot be transcribed says why on its source, and can be tried again", async t => {
  const { page } = await setup(t, { status: 500 });
  await media(page, wav({ seconds: 3 }), "speech.wav", "audio/wav");
  await page.evaluate(() => addFiles([file]));
  await page.evaluate(() => runWorkspace());
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].status, workspace.sources[0].error]), ["error", "127.0.0.1:9099 answered 500: model not loaded"]);
  await page.evaluate(() => { cfg.audio.base = ""; });
  await page.evaluate(() => runWorkspace());
  assert.equal(await page.evaluate(() => workspace.sources[0].error), "Transcription is not set up. Choose an endpoint and model in Settings → Audio.");
});

test("Stop ends a transcription that is under way and leaves the source ready to retry", async t => {
  const { page } = await setup(t, { delay: 3000 });
  await media(page, wav({ seconds: 3 }), "speech.wav", "audio/wav");
  await page.evaluate(() => addFiles([file]));
  const running = page.evaluate(() => runWorkspace());
  await page.waitForFunction(() => /Transcribing 0:00 of 0:03/.test(document.getElementById("phase").textContent));
  assert.match(await page.locator("#phase").textContent(), /^Transcribing 0:00 of 0:03 · audio stays on this network…$/);
  await page.locator("#btnStop").click();
  await running;
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].status, workspace.sources[0].error]), ["stopped", ""]);
});

test("a transcribed source says who transcribed it and whether the audio left the network", async t => {
  const { page } = await setup(t);
  const notes = await page.evaluate(() => {
    const base = { id: "a", ref: "S1", kind: "audio", title: "talk.mp3", text: "[0:00] hi", status: "ready", media: { site: "file", duration: 5 } };
    workspace.sources = [{ ...base, transcript: { engine: "127.0.0.1:9099", model: "whisper-1", local: true } },
      { ...base, id: "b", ref: "S2", url: "https://example.test/talk.mp3", media: { site: "url", duration: 5 }, transcript: { engine: "api.groq.com", model: "whisper-large-v3-turbo", local: false } }];
    renderWorkspace(); selectReader("sources");
    return [...document.querySelectorAll("#sourceList .video-tools .hint")].map(p => p.textContent);
  });
  assert.deepEqual(notes, ["Transcribed by whisper-1 at 127.0.0.1:9099 · the audio stayed on this network", "Transcribed by whisper-large-v3-turbo at api.groq.com · the audio was sent over the internet"]);
  assert.equal(await page.locator("#sourceList .keyframes").count(), 0, "audio has no picture to take frames from, from a file or from an address");
});
