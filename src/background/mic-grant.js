"use strict";

// Chrome's side panel cannot show the microphone prompt, so the panel opens this page in a tab, where the prompt works. The permission
// belongs to the extension's origin, so once it is given the panel records without asking. The tab asks as soon as it opens, and the
// button asks again after a dismissed prompt. When it is given, the panel is told and the tab closes itself.
async function grant() {
  const status = document.getElementById("grantStatus");
  status.textContent = "";
  try {
    (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(track => track.stop()); // only the permission is wanted
    await chrome.runtime.sendMessage({ cmd: "micGranted" }).catch(() => {}); // no panel may be listening: it asks nothing of this page
    status.textContent = "The microphone is allowed. You can close this tab.";
    chrome.tabs.remove((await chrome.tabs.getCurrent()).id);
  } catch (e) {
    status.textContent = e.name === "NotAllowedError" ? "The microphone is blocked for Knowledge Wizard. Allow it in the browser's site permissions for this page, then press the button again."
      : e.name === "NotFoundError" ? "No microphone was found." : e.message;
  }
}
document.getElementById("btnGrant").addEventListener("click", grant);
grant();
