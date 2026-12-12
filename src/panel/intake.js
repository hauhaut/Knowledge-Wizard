"use strict";

// ---------- intake: web addresses, links on a page, dropped links ----------
// Adds the web addresses found in `text` as queued sources; they are downloaded when the workspace reads them.
// Returns how many addresses the text held.
async function addAddresses(text) {
  const found = [...new Set((text.match(/https?:\/\/[^\s<>"'`]+/gi) || []).map(url => url.replace(/[.,;:!?]+$/, "")).filter(url => URL.canParse(url)).map(url => new URL(url).href))];
  const before = workspace.sources.length;
  await addTabSources(found.map(url => ({ url, title: url })));
  const added = workspace.sources.length - before, skipped = found.length - added;
  if (found.length) $("stats").textContent = `Added ${added} source${added === 1 ? "" : "s"}${skipped ? `; ${skipped} ${skipped === 1 ? "was" : "were"} already in the workspace` : ""}.`;
  return found.length;
}

// A tab's links as checkboxes: filtered by words, selected across filters, then added
let pickerLinks = [], pickerShown = [], pickerSelected = new Set();
function renderLinkPicker() {
  const words = $("linkFilter").value.trim().toLowerCase();
  pickerShown = pickerLinks.filter(link => (link.text + " " + link.url).toLowerCase().includes(words)).slice(0, 300);
  $("linkChoices").textContent = "";
  for (const link of pickerShown) {
    const label = document.createElement("label"), check = document.createElement("input"), name = document.createElement("span"), where = document.createElement("span"), address = new URL(link.url);
    check.type = "checkbox"; check.value = link.url; check.checked = pickerSelected.has(link.url);
    check.addEventListener("change", () => { check.checked ? pickerSelected.add(link.url) : pickerSelected.delete(link.url); renderPickerStatus(); });
    name.textContent = link.text; where.className = "hint"; where.textContent = address.host + (address.pathname === "/" ? "" : address.pathname);
    label.append(check, name, where); $("linkChoices").appendChild(label);
  }
  renderPickerStatus();
}
const renderPickerStatus = () => { $("linkStatus").textContent = `${pickerShown.length} of ${pickerLinks.length} links shown · ${pickerSelected.size} selected`; };

async function addSelectionLinks(tabId) {
  try {
    if (!workspace.sources.length && cfg.rememberHistory) {
      const { lastWorkspaceId } = await chrome.storage.local.get({ lastWorkspaceId: "" });
      if (lastWorkspaceId) await restoreConversation(lastWorkspaceId);
    }
    // A page can hide a link in what is selected, and an address added here is read with the user's cookies: a page on the internet
    // adds none on this machine or a private network, as it may name no PDF there (getPdfUrl). Its address is read before its links,
    // so a page that moves on to a private address meanwhile is still the one that gave them.
    const page = (await chrome.tabs.get(tabId)).url, local = /^https?:/i.test(page) && privateAddress(page);
    const links = await run(tabId, injLinks, [true]), kept = links.filter(link => local || !privateAddress(link.url)), left = links.length - kept.length;
    const found = await addAddresses(kept.map(link => link.url).join("\n"));
    if (left) $("stats").textContent = `${found ? $("stats").textContent + " " : ""}Left out ${left} link${left === 1 ? "" : "s"} to this machine or a private network.`;
    else if (!found) $("stats").textContent = "No links in the selection.";
  } catch (e) { showError(e.message); }
}

// What the background script hands over after a context-menu click or the keyboard shortcut; prompt is what a prompt's menu item
// was clicked on (commands.js)
const startPending = (mode, tabId, prompt) => mode === "links" ? addSelectionLinks(tabId) : mode === "prompt" ? runMenuPrompt(tabId, prompt) : summarize(mode, tabId);

function bindIntake() {
  const forms = { urls: $("urlForm"), links: $("linkPicker") };
  const show = which => { for (const [name, form] of Object.entries(forms)) form.hidden = name !== which; forms[which]?.scrollIntoView({ block: "start" }); };
  $("btnAddUrls").addEventListener("click", () => { show("urls"); $("urlList").focus(); });
  $("btnCancelUrls").addEventListener("click", () => { show(); $("btnAddUrls").focus(); });
  $("urlForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (aborter) return;
    if (!(await addAddresses($("urlList").value))) { $("urlStatus").textContent = "No web addresses found. Paste addresses that start with http:// or https://."; return; }
    $("urlList").value = ""; $("urlStatus").textContent = ""; show(); $("btnAddUrls").focus();
  });
  $("btnPageLinks").addEventListener("click", async () => {
    try {
      pickerLinks = (await run((await currentTab()).id, injLinks, [false])).filter(link => !workspace.sources.some(source => source.url === link.url));
      pickerSelected = new Set(); $("linkFilter").value = "";
      show("links"); renderLinkPicker(); $("linkFilter").focus();
    } catch (e) { showError(e.message); }
  });
  $("linkFilter").addEventListener("input", renderLinkPicker);
  $("btnSelectShown").addEventListener("click", () => { for (const link of pickerShown) pickerSelected.add(link.url); renderLinkPicker(); });
  $("btnCancelLinks").addEventListener("click", () => { show(); $("btnPageLinks").focus(); });
  $("btnAddLinks").addEventListener("click", async () => {
    if (!aborter && await addAddresses([...pickerSelected].join("\n"))) { show(); $("btnPageLinks").focus(); }
  });
  // links and bookmarks dragged from the browser; the composer and other fields keep their own drops
  const linkDrag = event => event.dataTransfer?.types.includes("text/uri-list") && !event.target.closest("textarea, input");
  document.body.addEventListener("dragover", event => { if (linkDrag(event)) event.preventDefault(); });
  document.body.addEventListener("drop", event => {
    if (!linkDrag(event)) return;
    event.preventDefault();
    if (!aborter) addAddresses(event.dataTransfer.getData("text/uri-list").split(/\r?\n/).filter(line => line && !line.startsWith("#")).join("\n"));
  });
}
