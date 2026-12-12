"use strict";

// ---------- dictation ----------
// The microphone button records with MediaRecorder. The second press sends the recording through media.js's transcribeBlob to the endpoint in
// Settings → Audio, and the words land in the composer at the caret. Escape in the composer discards a recording or cancels a transcription.
// Chrome's side panel cannot show the microphone prompt, so a refusal there opens mic-grant.html in a tab, which asks once: the permission
// belongs to the extension's origin, and the panel can record from then on.
let dictation = null; // { state: "starting" | "recording" | "stopping" | "transcribing", recorder, stream, chunks, abort, timer }
const dictationNote = text => { $("dictationStatus").textContent = text; };

function dictationShow() {
  const state = dictation?.state;
  $("btnMic").setAttribute("aria-pressed", String(state === "recording"));
  $("btnMic").title = state === "recording" ? "Stop and transcribe" : state === "transcribing" ? "Cancel the transcription" : "Dictate with your microphone";
}

async function dictationToggle() {
  if (dictation?.state === "transcribing") return dictation.abort.abort();
  if (dictation?.state === "recording") return dictationStop(true);
  if (dictation) return;
  hideError();
  dictation = { state: "starting", abort: new AbortController() };
  let stream;
  try {
    audioTarget(); // before anything is recorded: nothing is set up, or a local-only workspace would send the audio away
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream), started = Date.now(), chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    // it stopped by itself, as when the microphone goes away: what it recorded is transcribed, unless a press has stopped the dictation already
    recorder.onstop = () => { if (dictation?.state === "recording") dictationStop(true); };
    const tell = () => dictationNote(`Recording ${stamp((Date.now() - started) / 1000)}. Press the microphone to transcribe it, Escape to discard it.`);
    Object.assign(dictation, { state: "recording", recorder, stream, chunks, timer: setInterval(tell, 1000) });
    recorder.start();
    tell();
  } catch (e) {
    dictation = null;
    stream?.getTracks().forEach(track => track.stop()); // the recorder could not be made: the microphone is not left open
    if (e.name === "NotAllowedError" && !IS_FIREFOX) {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/background/mic-grant.html") });
      dictationNote("Allow the microphone in the tab that opened, then press the microphone again.");
    } else showError(e.name === "NotAllowedError" ? "The microphone is blocked for Knowledge Wizard. Allow it in the browser's site permissions, then try again."
      : e.name === "NotFoundError" ? "No microphone was found." : e.message);
  }
  dictationShow();
}

// Ends the recording. With `transcribe`, the audio goes to the endpoint and the words into the composer; without, it is thrown away. A
// recorder that has stopped already (the microphone went away) has nothing left to wait for.
async function dictationStop(transcribe) {
  const run = dictation;
  run.state = "stopping"; // a press while the recorder stops does nothing
  const stopped = run.recorder.state === "inactive" ? null : new Promise(resolve => { run.recorder.onstop = resolve; });
  clearInterval(run.timer);
  if (stopped) run.recorder.stop();
  run.stream.getTracks().forEach(track => track.stop());
  await stopped;
  if (!transcribe) { dictation = null; dictationNote(""); return dictationShow(); }
  run.state = "transcribing";
  dictationNote("Transcribing… press the microphone to cancel.");
  dictationShow();
  try {
    const { segs } = await transcribeBlob(new Blob(run.chunks, { type: run.recorder.mimeType }), run.abort.signal, transcribing), text = segs.map(seg => seg.text).join(" ");
    if (!text) dictationNote("No speech was heard.");
    else {
      const input = $("chatInput"), start = input.selectionStart, end = input.selectionEnd;
      input.setRangeText((start && !/\s$/.test(input.value.slice(0, start)) ? " " : "") + text + (/^\S/.test(input.value.slice(end)) ? " " : ""), start, end, "end");
      input.dispatchEvent(new Event("input", { bubbles: true })); // the composer grows and the draft is kept, as for typing
      input.focus();
      dictationNote("");
    }
  } catch (e) {
    dictationNote("");
    if (e.name !== "AbortError") showError(e.message);
  } finally {
    dictation = null;
    setPhase("");
    dictationShow();
  }
}

$("btnMic").hidden = !(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
$("btnMic").addEventListener("click", dictationToggle);
$("chatRow").addEventListener("keydown", event => {
  if (event.key !== "Escape" || !dictation) return;
  if (dictation.state === "recording") dictationStop(false);
  else if (dictation.state === "transcribing") dictation.abort.abort();
});
chrome.runtime.onMessage.addListener(message => { if (message?.cmd === "micGranted") dictationNote("The microphone is allowed. Press the microphone to dictate."); });
