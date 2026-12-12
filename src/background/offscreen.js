"use strict";

// Records the audio of a tab so it can be transcribed. This document is created by the service worker (background.js) for as long as a
// recording is wanted. start gets the stream the worker obtained from tabCapture, stop answers with a blob address that the panel reads
// (the panel and this document are the same origin), and the worker closes the document afterwards. recordings counts the starts;
// recordingUrl is the address of a stopped recording, let go once the panel has read it or the recording is discarded.
let recorder = null, parts = [], tracks = [], recordingSince = 0, recordings = 0, recordingUrl = "";
// A recording holds this document, so that no digest closes it, from the moment a start comes in until the recorder releases it: the
// panel reads the recording here after it stops. digest-run.js sets it, clears it on the recorder's release and answers whether the
// document may go; a start the browser refuses clears it here, since nothing records.
let recorderHeld = false;

// Ends a recording that is still on and drops what it took, its address included. One still on when the next starts ends first: its
// chunks must not join the next recording, and the browser does not capture a tab again until it is over.
function discardRecording() {
  if (recorder) { recorder.ondataavailable = recorder.onstop = null; if (recorder.state !== "inactive") recorder.stop(); }
  tracks.forEach(track => track.stop());
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recorder = null; parts = []; tracks = []; recordingUrl = "";
}

// Begins recording a MediaStream of audio, after the one that was on, if any
function startStream(stream) {
  discardRecording();
  recordings++; tracks = stream.getTracks(); recordingSince = Date.now();
  recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
  recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
  recorder.start(1000);
}

// Ends the recording: { url, seconds } with the recording as a blob address
function stopRecording() {
  return new Promise((resolve, reject) => {
    if (!recorder) return reject(new Error("Nothing is being recorded."));
    recorder.onstop = () => {
      tracks.forEach(track => track.stop());
      const blob = new Blob(parts, { type: "audio/webm" });
      recorder = null; parts = []; recordingUrl = URL.createObjectURL(blob);
      resolve({ url: recordingUrl, seconds: (Date.now() - recordingSince) / 1000 });
    };
    recorder.stop();
  });
}

// the worker only: content scripts' messages reach this document too, and may come from a page that took over its renderer
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== "offscreen" || !sender.url?.startsWith(chrome.runtime.getURL(""))) return;
  const done = work => { work.then(respond, error => respond({ error: error.message })); return true; };
  if (message.op === "start") return done(navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: message.streamId } } }).then(stream => { startStream(stream); return { ok: true }; }).catch(error => { recorderHeld = false; throw error; }));
  if (message.op === "stop") return done(stopRecording());
  if (message.op === "discard") { discardRecording(); respond({ ok: true }); }
  if (message.op === "release" && message.what === "recorder") discardRecording(); // the panel has read the recording, or gave up (digest-run.js answers)
});

// The panel holds a port to this document while it records (media.js transcribeTab) and posts the tab and its video's state from before.
// A panel that is closed, or whose page goes away, drops the port without a word, and the worker that could notice may have been stopped
// by then: the recording it left on ends here, so the tab is no longer captured and is heard again, and the worker is asked to put the
// video back and let this document go. A recording started since is another panel's; one that was stopped and read has nothing left.
// Only the extension's own pages: a content script's port could come from a page that took over its renderer.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "recorder" || !port.sender?.url?.startsWith(chrome.runtime.getURL(""))) return;
  const own = recordings;
  let video = null;
  port.onMessage.addListener(message => { video = message; });
  port.onDisconnect.addListener(() => {
    if (own !== recordings || (!recorder && !recordingUrl)) return;
    discardRecording();
    chrome.runtime.sendMessage({ cmd: "recorder", op: "close", video }).catch(() => {}); // nothing more to do here: the recording is over
  });
});
