// Shared by the voice tests (browser and real extension): a speechSynthesis that records what is asked of it, WAV bytes for a speech
// server's answers, and the text the page has marked as being read. Not a test file.

// Runs in the page, before it loads (context.addInitScript). Replaces speechSynthesis with a recorder: window.speechLog holds each text
// spoken and "pause", "resume" or "cancel", window.speechVoiceLog the name of the voice each text was given; speechFinish() ends the
// utterance that is speaking, as the browser does when it is done. cancel() ends every queued utterance with the error the Web Speech
// specification gives for it ("canceled"). window.speechVoices is the list getVoices() returns: two voices that run on this computer and
// one that does not.
function fakeSpeech() {
  const log = window.speechLog = [], queue = [], synth = new EventTarget();
  window.speechVoiceLog = [];
  window.speechVoices = [{ name: "David", lang: "en-US", localService: true, default: true }, { name: "Zira", lang: "en-US", localService: true }, { name: "Google UK English", lang: "en-GB", localService: false }];
  Object.assign(synth, {
    getVoices: () => window.speechVoices,
    speak: u => { log.push(u.text); window.speechVoiceLog.push(u.voice?.name); queue.push(u); },
    cancel: () => { log.push("cancel"); for (const u of queue.splice(0)) u.onerror?.({ error: "canceled" }); },
    pause: () => log.push("pause"), resume: () => log.push("resume"),
  });
  window.speechFinish = () => queue.shift().onend({});
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
}

// Runs in the page, before it loads. getUserMedia answers with the stream of a 440 Hz oscillator: a real MediaStream that a real
// MediaRecorder records. window.micError = { name, message } makes it fail the way a browser does; micCalls counts the calls, micStream
// is the last stream given out.
function fakeMicrophone() {
  window.micCalls = 0;
  navigator.mediaDevices.getUserMedia = async constraints => {
    window.micCalls++; window.micConstraints = constraints;
    if (window.micError) throw new DOMException(window.micError.message, window.micError.name);
    const context = new AudioContext(), source = context.createOscillator(), out = context.createMediaStreamDestination();
    source.connect(out); source.start();
    return window.micStream = out.stream;
  };
}

// A mono 16-bit WAV file of a 440 Hz tone: what a speech server sends back in the tests
function wav(seconds = 0.2, rate = 8000) {
  const frames = Math.round(seconds * rate), out = Buffer.alloc(44 + frames * 2);
  out.write("RIFF", 0); out.writeUInt32LE(out.length - 8, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) out.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 3000), 44 + i * 2);
  return out;
}

// The text the page is marking as being read, one entry per marked range (CSS Custom Highlight API)
const marked = page => page.evaluate(() => [...(CSS.highlights.get("kw-reading") || [])].map(range => range.toString()));

module.exports = { fakeSpeech, fakeMicrophone, wav, marked };
