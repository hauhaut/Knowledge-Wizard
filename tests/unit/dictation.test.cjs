const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

// dictation.js with a recorder whose state and stop event the test controls, and a transcription that counts its requests.
function dictating() {
  const h = panel();
  h.ctx.MediaRecorder = class { constructor(stream) { this.stream = stream; this.state = "inactive"; this.mimeType = "audio/webm"; } start() { this.state = "recording"; } stop() { this.state = "inactive"; } };
  h.ctx.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
  h.run('cfg.audio = { preset: "", base: "http://localhost:8000/v1", model: "whisper-test", language: "" }; globalThis.sent = 0; transcribeBlob = async () => { sent++; return { segs: [] }; };');
  return h;
}

// When the microphone goes away the recorder stops by itself: its state says so at once, and its stop event comes a moment later. A press in
// between stops the dictation; the event that follows must not stop it again and send the same recording twice.
test("a press between a recorder's stopping by itself and its stop event is one stop: the recording is transcribed once", async () => {
  const h = dictating();
  await h.run("dictationToggle()");
  const run = h.run("dictation");
  assert.equal(run.state, "recording");
  run.recorder.state = "inactive";
  const pressed = h.run("dictationToggle()");
  await Promise.resolve(); // the press goes on to transcribe before the event task runs
  run.recorder.onstop?.();
  await pressed;
  assert.equal(h.run("sent"), 1);
  assert.equal(h.run("dictation"), null, "and the dictation is over");
});

// A double click on the microphone: the first press stops the recorder and waits for its stop event, the second comes before that event
test("a second press while the recording is stopping does nothing: the recording is transcribed once", async () => {
  const h = dictating();
  await h.run("dictationToggle()");
  const run = h.run("dictation");
  const first = h.run("dictationToggle()"), second = h.run("dictationToggle()");
  await Promise.resolve();
  run.recorder.onstop?.(); // the stop event
  await Promise.all([first, second]);
  for (let i = 0; i < 6 && h.run("dictation"); i++) await new Promise(setImmediate);
  assert.deepEqual([h.run("sent"), h.run("dictation")], [1, null]);
});

test("a recorder that stops by itself is transcribed without a press, once", async () => {
  const h = dictating();
  await h.run("dictationToggle()");
  const run = h.run("dictation");
  run.recorder.state = "inactive";
  run.recorder.onstop();
  for (let i = 0; i < 6 && h.run("dictation"); i++) await new Promise(setImmediate);
  assert.deepEqual([h.run("sent"), h.run("dictation")], [1, null]);
});
