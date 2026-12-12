"use strict";

// Chrome's service worker loads the database and highlight code from history.js, and the prompt library from prompts.js, here;
// Firefox lists both before this file
if (typeof importScripts === "function") importScripts("../panel/history.js", "../panel/prompts.js");

// chrome uses the sidePanel API, firefox uses sidebarAction
const openPanel = (tabId) =>
  chrome.sidePanel ? chrome.sidePanel.open({ tabId }) : chrome.sidebarAction.open();

// Firefox has neither tabCapture nor offscreen documents
const canRecordTabs = !!(chrome.tabCapture && chrome.offscreen);

// Content scripts may read storage.local by default, and a page that took over its renderer could read it through them. None of this
// extension's needs it, so it is closed to them here (storage setAccessLevel). Chrome applies that to storage.local from version 140; the
// older versions this extension runs on leave it open, and Firefox has no setAccessLevel for it. That is why the API keys and sign-in
// tokens live in the extension's own IndexedDB instead (history.js secrets): what storage.local holds is settings, and 0.9.3's key until
// no connection sends it (settings.js pruneLegacyKey). storage.session is closed to content scripts by default.
// Fail open: content scripts never write or read storage themselves.
chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
// what this extension's pages and worker send, as opposed to its content scripts, whose sender is the page they run in
const fromExtension = sender => !!sender.url?.startsWith(chrome.runtime.getURL(""));

// The context menus: the fixed items, then one per prompt that has a right-click placement (prompts.js), on selected text, a page, a
// link or an image. Installing and any change to the library rebuild all of them, one rebuild after another; a rebuild that fails is
// reported where the worker's errors go, and the next one starts again from nothing.
const PROMPT_MENU = "prompt:", MENU_PLACES = { selection: ["selection"], page: ["page", "frame"], link: ["link"], image: ["image"] };
let menuRebuilds = Promise.resolve();
function rebuildMenus() {
  return menuRebuilds = menuRebuilds.catch(() => {}).then(async () => {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({ id: "sum-page", title: "Summarize this page", contexts: ["page", "frame"] });
    chrome.contextMenus.create({ id: "sum-selection", title: "Summarize selection", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "add-links", title: "Add links in selection to workspace", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "highlight", title: "Highlight", contexts: ["selection"] });
    if (canRecordTabs) chrome.contextMenus.create({ id: "record-tab", title: "Transcribe this tab's audio", contexts: ["page", "video", "audio"] });
    const { prompts } = await chrome.storage.local.get({ prompts: [] });
    for (const p of promptLibrary(prompts)) {
      const contexts = [...new Set(p.placements.flatMap(place => MENU_PLACES[place] ?? []))];
      if (contexts.length) chrome.contextMenus.create({ id: PROMPT_MENU + p.id, title: p.name, contexts, ...(p.sites.length && { documentUrlPatterns: p.sites.map(sitePattern) }) });
    }
  });
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes.prompts) rebuildMenus(); });

chrome.runtime.onInstalled.addListener(() => {
  rebuildMenus();
  if (chrome.sidePanel)
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  // an update drops the content scripts that were registered for highlights: register them again.
  // fail open: the next highlight made or removed registers them
  syncHighlightScripts().catch(() => {});
  // and Chrome drops alarms on an update. Fail open: the next start or change of the digests schedules them again
  syncDigestAlarms().catch(() => {});
});
// The registration is also written whenever this script starts. An update that moves the worker's script (1.4.2 had it, and
// highlights.js, in the extension's folder) drops the registration, and in the session after it Chromium 153 gave the new worker
// neither onInstalled nor onStartup: pages with highlights stayed unmarked until the browser was started once more.
// A page that loaded before the registration applied never runs it: one the browser restored or opened as it started, or one loaded
// while an update had dropped it. Once it is written, the tabs open at a highlighted address are given the script; a page that has it
// already is left as it was (highlights.js runs once in a page, and marks a highlight once).
// fail open, as above: a tab that cannot take the script (unloaded, an error page) is left alone
syncHighlightScripts().then(async script => {
  for (const tab of script ? await chrome.tabs.query({ url: script.matches }) : []) chrome.scripting.executeScript({ target: { tabId: tab.id }, files: script.js }).catch(() => {});
}).catch(() => {});

// firefox has no setPanelBehavior — toggle the sidebar on toolbar click
if (!chrome.sidePanel)
  chrome.action.onClicked.addListener((tab) => openPanel(tab.id).catch(() => {}));

// prompt: what a prompt's menu item was clicked on, for the panel to run (commands.js). The action is stored for a panel that is still
// opening and sent to the open ones, with its window and time: the panel of that window runs it, once (panel.js takeAction).
async function trigger(tab, mode, prompt) {
  if (!tab?.id) return;
  try { await openPanel(tab.id); } catch { /* already open or no gesture */ }
  const action = { mode, tabId: tab.id, windowId: tab.windowId, t: Date.now(), ...(prompt && { prompt }) };
  await chrome.storage.session.set({ pending: action });
  chrome.runtime.sendMessage({ cmd: "summarize", ...action }).catch(() => {});
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (String(info.menuItemId).startsWith(PROMPT_MENU)) {
    // an image beats a link it sits in, a link beats the selection around it
    trigger(tab, "prompt", { id: info.menuItemId.slice(PROMPT_MENU.length), selection: info.selectionText, link: info.linkUrl, image: info.srcUrl });
    return;
  }
  if (info.menuItemId === "highlight") {
    // nothing to show a message in, so a page that cannot be highlighted gets a mark on the toolbar button for a moment
    highlightSelection(tab.id, info.frameId).catch(() => {
      chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
      setTimeout(() => chrome.action.setBadgeText({ tabId: tab.id, text: "" }), 3000);
    });
    return;
  }
  trigger(tab, { "sum-selection": "selection", "add-links": "links", "record-tab": "record" }[info.menuItemId] || "auto");
});

// highlights.js, on a page that has highlights, asks for them: those of the address the browser says it runs on, never of an
// address the message names, which a page that took over its renderer could choose
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.cmd !== "kwHighlights" || !sender.url) return;
  dbRun("highlights", "readonly", store => store.index("url").getAll(sender.url.split("#")[0])).then(respond, () => respond([]));
  return true;
});

// Where a redirect leads, for the offscreen document's downloads (extract.js fetchChecked): fetch hides it, and that document has no
// webRequest. The address is asked for once more here, without cookies, with webRequest reading the answer's Location (the event can
// come just after the answer).
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.cmd !== "redirectTarget" || !fromExtension(sender)) return;
  const seen = Promise.withResolvers(), watch = d => {
    const to = d.statusCode >= 300 && d.statusCode < 400 && d.responseHeaders.find(h => h.name.toLowerCase() === "location")?.value;
    if (to && d.url === message.url) seen.resolve(new URL(to, d.url).href);
  };
  chrome.webRequest.onHeadersReceived.addListener(watch, { urls: ["<all_urls>"], tabId: -1 }, ["responseHeaders"]);
  fetch(message.url, { redirect: "manual", credentials: "omit" })
    .then(res => res.type === "opaqueredirect" ? Promise.race([seen.promise, new Promise(resolve => setTimeout(resolve, 2000))]) : null, () => null)
    .then(url => { chrome.webRequest.onHeadersReceived.removeListener(watch); respond({ url: url || null }); });
  return true;
});

// Subscription sign-in (oauth.js) ends on a fixed loopback address that nothing serves. The address, query included, still
// reaches tabs.onUpdated (verified in Chromium), so it is recorded for the panel, which checks
// its state again and exchanges the code, and the tab is closed. Only the waiting sign-in's own redirect, by its state: any page
// can open that address with a query of its own, which must neither replace the real one nor close a tab.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url?.startsWith("http://localhost:")) return;
  const { oauthLogin } = await chrome.storage.session.get("oauthLogin");
  if (!oauthLogin || !info.url.startsWith(oauthLogin.redirect + "?") || new URL(info.url).searchParams.get("state") !== oauthLogin.state) return;
  await chrome.storage.session.set({ oauthLogin: { ...oauthLogin, url: info.url } });
  chrome.tabs.remove(tabId).catch(() => {}); // the user may have closed it already
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "summarize") return;
  if (!tab) [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  trigger(tab, "auto");
});

// Tab audio (Chrome). The panel asks, here the stream id is obtained (tabCapture allows it only for a tab the user started the extension
// on: the toolbar button, the shortcut or a menu item), and the offscreen document that records is kept for as long as it is needed.
//   start { tabId }  the document is created and told to record     stop  it answers with the recording's address
//   close            the panel has read the recording, or gave up: the document goes
//   close { video }  sent by the document when the panel that recorded went away (offscreen.js): the video is put back first
// A start ends a recording that is still on first.
if (canRecordTabs) chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.cmd !== "recorder" || !fromExtension(sender)) return;
  (async () => {
    if (message.op === "close") {
      if (message.video) await chrome.scripting.executeScript({ target: { tabId: message.video.tabId }, func: restoreVideo, args: [message.video.state] }).catch(() => {}); // the tab may be gone
      await releaseRunner("recorder"); return { ok: true };
    }
    if (message.op === "stop") return chrome.runtime.sendMessage({ target: "offscreen", op: "stop" });
    // a recording still on (another panel's) ends first: Chrome gives no stream for a tab it captures
    await chrome.runtime.sendMessage({ target: "offscreen", op: "discard" }).catch(() => {}); // no document: nothing is on
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: message.tabId });
    return openRunner(["USER_MEDIA"], "Record the audio of a tab so it can be transcribed", { target: "offscreen", op: "start", streamId });
  })().then(respond, error => respond({ error: error.message }));
  return true;
});

// Injected into a tab: its video as it was before a recording, as player.js injVideo restore puts it back for the panel. That file cannot
// load in this worker, which has no panel to draw in.
function restoreVideo(state) {
  const video = [...document.querySelectorAll("video, audio")].sort((a, b) => !b.paused - !a.paused || b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!video) return;
  video.playbackRate = state.rate; video.currentTime = state.at; scrollTo(state.scroll[0], state.scroll[1]);
  if (!state.paused) video.play()?.catch(() => {}); // a page that has never had a click may refuse to play
}

// ---------- digests ----------
// digests.js keeps the definitions in storage ("digests"); each has an alarm whose name holds its schedule, so a changed schedule is a
// new alarm. A run happens in offscreen.html (digest-run.js), whose answer comes back as a message: what was seen is stored under
// "digest:<id>" with the outcome of the run, History has the new Digest workspace, and a notification opens it.
const DIGEST_ALARM = "kw-digest:", DIGEST_NEXT = "digest-next:", DIGEST_STALE = 15 * 60000; // a run still marked running after this long has died (digest-run.js stops at 15 minutes)
const alarmName = d => `${DIGEST_ALARM}${d.id}:${d.every}:${d.at || ""}`;

// The next time `at` ("07:00") shows on the local clock after `after`, counted from `from` in steps of `days` days
function nextAt(at, days, from, after) {
  const [hours, minutes] = at.split(":").map(Number), next = new Date(from);
  next.setHours(hours, minutes, 0, 0);
  while (next.getTime() <= after) { next.setDate(next.getDate() + days); next.setHours(hours, minutes, 0, 0); }
  return next.getTime();
}

// A daily or weekly digest's alarm: the next time `at` shows on the clock after `from` and now, in steps of `days` days from `from`.
// That time is stored too, under "digest-next:<id>": Firefox keeps no alarms across a restart, and Chrome may drop them, so the alarm
// made then steps on from it.
async function alarmAt(name, id, at, days, from) {
  const when = nextAt(at, days, from, Math.max(from, Date.now()));
  await chrome.alarms.create(name, { when });
  await chrome.storage.local.set({ [DIGEST_NEXT + id]: when });
}

// Each digest's alarm, its name holding the schedule. A daily or weekly digest runs at a time of day on the local clock, so its alarm
// is for the next such time and does not repeat: the one after it is made as it fires (onAlarm below), because an alarm that repeats
// every 1440 minutes comes an hour off the clock at each change to or from summer time. The others repeat every period, the first
// one a period from now.
async function syncDigestAlarms() {
  const { digests } = await chrome.storage.local.get({ digests: [] }), wanted = new Map(digests.map(d => [alarmName(d), d]));
  const have = (await chrome.alarms.getAll()).filter(a => a.name.startsWith(DIGEST_ALARM));
  for (const alarm of have) if (!wanted.has(alarm.name)) await chrome.alarms.clear(alarm.name);
  for (const [name, d] of wanted) {
    if (have.some(a => a.name === name)) continue;
    if (!d.at) { await chrome.alarms.create(name, { when: Date.now() + d.every * 60000, periodInMinutes: d.every }); continue; }
    // A weekly digest keeps its weekday: it steps on from the run stored with its last alarm, or, saved before that was stored, from
    // the time its last run was due (the latest time of day at or before that run ended). One that never ran is next due at its time.
    const { [DIGEST_NEXT + d.id]: next, ["digest:" + d.id]: { last } } = await chrome.storage.local.get({ [DIGEST_NEXT + d.id]: 0, ["digest:" + d.id]: {} });
    const due = next || last && nextAt(d.at, 1, last.at - 86400000, last.at - 86400000);
    await alarmAt(name, d.id, d.at, due ? d.every / 1440 : 1, due || Date.now());
  }
}

// The document digests run in is offscreen.html. In Chrome it is the extension's one offscreen document (offscreen API docs: one open
// at a time), shared with the tab recorder; a digest creates it with the DOM_PARSER reason unless the recorder already has it. Firefox
// has no offscreen documents, so it is a frame of this event page there. Whoever is done last closes it: each asks the document
// whether the other still needs it.
// A start opens the document and sends it its first message, and a release asks it and closes it, one after another: a start waits for
// the load before its message goes (sent to a document before its scripts have run, it reaches nobody), a start that comes while the
// document is being closed waits for the close and opens a fresh one, and a release asks only once the starts before it are in. Each
// start checks again whether the document is there: the browser may have closed it.
let runnerSteps = Promise.resolve();
const runnerStep = step => runnerSteps = runnerSteps.catch(() => {}).then(step);

// The document's answer to `message`, once the document is open
function openRunner(reasons, justification, message) {
  return runnerStep(async () => {
    if (!chrome.offscreen) {
      if (!document.getElementById("kw-runner")) await new Promise(resolve => document.body.append(Object.assign(document.createElement("iframe"), { id: "kw-runner", src: "src/background/offscreen.html", onload: resolve })));
    } else if (!(await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) await chrome.offscreen.createDocument({ url: "src/background/offscreen.html", reasons, justification });
    return chrome.runtime.sendMessage(message);
  });
}

function releaseRunner(what) {
  return runnerStep(async () => {
    const answer = await chrome.runtime.sendMessage({ target: "offscreen", op: "release", what }).catch(() => null); // no document: nothing to keep
    if (answer?.busy) return;
    if (chrome.offscreen) await chrome.offscreen.closeDocument().catch(() => {}); // no document is not an error
    else document.getElementById("kw-runner")?.remove();
  });
}

// Changes the digests that are running, as marked in session storage, one change after another: each reads what the one before wrote
let runMarks = Promise.resolve();
const markRuns = change => runMarks = runMarks.catch(() => {}).then(async () => {
  const { digestRuns = {} } = await chrome.storage.session.get("digestRuns"), result = change(digestRuns);
  await chrome.storage.session.set({ digestRuns });
  return result;
});

// Starts one run: { ok } once the document has it, { error } when it cannot start
async function startDigest(id) {
  const key = "digest:" + id, stored = await chrome.storage.local.get({ digests: [], connections: [], catalogs: {}, modelProfiles: {}, search: null, rememberHistory: true, [key]: {} });
  const digest = stored.digests.find(d => d.id === id);
  if (!digest) return { error: "This digest no longer exists." };
  if (!stored.rememberHistory) { await finishDigest(id, { last: { ok: false, error: "Save conversations locally is off in Settings, so a digest has nowhere to go." } }); return { ok: true }; }
  // the check and the mark are one step: two starts of one digest cannot both pass
  const free = await markRuns(runs => {
    const idle = Date.now() - (runs[id] || 0) >= DIGEST_STALE;
    if (idle) runs[id] = Date.now();
    return idle;
  });
  if (!free) return { error: "This digest is running." };
  let kept; // the secrets as saved (history.js); when they cannot be read the run fails with that, as a panel's request does
  try { kept = await kwSecretsRead(); } catch (e) { await finishDigest(id, { last: { ok: false, error: e.message } }); return { ok: true }; }
  try {
    // only the secrets this run uses: its model's connection, and the search key
    const secrets = Object.fromEntries([digest.target.connectionId, "search-brave"].filter(k => kept[k]).map(k => [k, kept[k]]));
    const answer = await openRunner(["DOM_PARSER"], "Read feeds and pages for scheduled digests", { target: "offscreen", op: "digest", digest, state: stored[key], env: { connections: stored.connections, catalogs: stored.catalogs, profiles: stored.modelProfiles, search: stored.search, secrets } });
    if (answer?.ok !== true) throw new Error("the page that runs digests did not answer");
  } catch (e) {
    await finishDigest(id, { last: { ok: false, error: `The digest did not start: ${e.message.replace(/\.?$/, ".")} Run it again.` } }); // Chrome's messages end with a full stop
  }
  return { ok: true };
}

async function finishDigest(id, result) {
  const key = "digest:" + id, { [key]: state, digests } = await chrome.storage.local.get({ [key]: {}, digests: [] });
  await markRuns(runs => { delete runs[id]; });
  if (!digests.some(d => d.id === id)) return releaseRunner("digest"); // deleted while it ran: nothing to keep for it
  await chrome.storage.local.set({ [key]: { seen: result.seen || state.seen || {}, last: { at: Date.now(), ...result.last } } });
  const name = digests.find(d => d.id === id)?.name || "Digest", last = result.last;
  if (last.workspaceId) await chrome.notifications.create("kw-digest:" + last.workspaceId, { type: "basic", iconUrl: "/icons/128.png", title: "Digest: " + name, message: `${last.items} new item${last.items === 1 ? "" : "s"}${last.left ? ` (${last.left} more did not fit)` : ""}, summarized by ${last.model}. Select to read it.` });
  else if (!last.ok) await chrome.notifications.create("kw-digest-failed:" + id, { type: "basic", iconUrl: "/icons/128.png", title: "Digest failed: " + name, message: last.error || "" });
  await releaseRunner("digest");
}

chrome.alarms.onAlarm.addListener(async alarm => {
  if (!alarm.name.startsWith(DIGEST_ALARM)) return;
  const [id, every, ...time] = alarm.name.slice(DIGEST_ALARM.length).split(":"), at = time.join(":"); // the time of day holds a colon
  // a daily or weekly digest's next alarm, while the digest still has this schedule: the same time of day on the clock, the same weekday
  // for a weekly one, after this alarm and now
  const { digests } = await chrome.storage.local.get({ digests: [] });
  if (at && digests.some(d => alarmName(d) === alarm.name)) await alarmAt(alarm.name, id, at, every / 1440, alarm.scheduledTime);
  startDigest(id);
});
chrome.runtime.onStartup.addListener(() => { syncDigestAlarms(); }); // Firefox keeps no alarms across a restart
chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes.digests) syncDigestAlarms(); });
// from extension pages only: the panel asks for a run now, the runner reports one done and keeps this worker awake while it runs
// and hands over the model lists it changed: those connections only, merged one run's changes after another's into what storage holds
let catalogWrites = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.cmd !== "digest" || !fromExtension(sender)) return;
  if (message.op === "run") { startDigest(message.id).then(respond, error => respond({ error: error.message })); return true; }
  if (message.op === "done") finishDigest(message.id, message.result);
  if (message.op === "catalogs") catalogWrites = catalogWrites.catch(() => {}).then(async () => {
    const { catalogs } = await chrome.storage.local.get({ catalogs: {} });
    await chrome.storage.local.set({ catalogs: { ...catalogs, ...message.catalogs } });
  });
});
// a digest's notification opens its workspace in a tab, which restores the last workspace; a failure's opens the panel's tab
chrome.notifications.onClicked.addListener(async id => {
  if (!id.startsWith("kw-digest")) return;
  chrome.notifications.clear(id);
  if (id.startsWith("kw-digest:")) await chrome.storage.local.set({ lastWorkspaceId: id.slice("kw-digest:".length) });
  await chrome.tabs.create({ url: chrome.runtime.getURL("src/panel/panel.html?expanded=1") });
});
