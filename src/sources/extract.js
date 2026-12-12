"use strict";

// ---------- content extraction (injected functions: must be self-contained) ----------
// Needs PAGE_SCRIPTS in the page: sites.js turns it into Markdown with Readability and Turndown.
// Without an article of at least 200 characters it reads the page as 0.9.3 did, and also what open shadow roots show (sites.js pageText).
function injPage(selectionOnly, maxChars) {
  try {
  if (document.contentType === "application/pdf") return { pdfUrl: location.href };
  if (/^(audio|video)\//.test(document.contentType)) return { mediaUrl: location.href }; // a recording opened by its own address
  const sel = String(getSelection() || "").trim();
  if (selectionOnly || sel.length >= 200) {
    if (sel.length >= (selectionOnly ? 1 : 200))
      return { kind: "selection", url: location.href, title: document.title, text: sel.slice(0, maxChars), totalChars: sel.length };
    if (selectionOnly) return { error: "nothing is selected on the page" };
  }
  if (typeof extractFromDocument !== "function") return { needsScripts: true };
  const page = extractFromDocument(document, location.href, maxChars);
  if (document.querySelector("video")) page.video = true; // extract() then looks for the video's captions
  if (page.text) return page;
  let best = "";
  for (const el of document.querySelectorAll('article, main, [role="main"], [itemprop="articleBody"]')) {
    const text = pageText(el);
    if (text.length > best.length) best = text;
  }
  const raw = best.length > 800 ? best : pageText(document.body);
  const text = raw.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < 200) return { error: "could not find readable text on this page", ...(page.video && { video: true }) };
  return { ...page, text: text.slice(0, maxChars), totalChars: text.length };
  } catch (e) { return { error: "page read failed: " + e }; }
}

// Web links on the page, or inside the selection: [{ url, text }], each address once and without its fragment
function injLinks(selectionOnly) {
  const selection = getSelection(), links = new Map();
  const scopes = selectionOnly ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneContents()) : [document];
  for (const scope of scopes) for (const a of scope.querySelectorAll("a[href]")) {
    const url = a.href.split("#")[0];
    if (!/^https?:/.test(url) || url === location.href.split("#")[0] || links.has(url)) continue;
    links.set(url, (a.textContent.trim() || a.querySelector("img[alt]")?.alt || a.title || url).replace(/\s+/g, " "));
  }
  return [...links].map(([url, text]) => ({ url, text }));
}

// ---------- extraction orchestration ----------
async function currentTab() {
  if (EXPANDED && (conversationSource?.tabId || workspace.pageTabId)) return chrome.tabs.get(conversationSource?.tabId || workspace.pageTabId);
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}
// A YouTube video's id from its address: a watch page, Shorts, the embedded or live player, or a youtu.be link
const ytId = url => /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]+)/.exec(url || "")?.[1] || "";
const isYT = url => !!ytId(url);
const isRestricted = (url) => /^(chrome|edge|about|chrome-extension|moz-extension|view-source):|^https:\/\/chrome\.google\.com\/webstore/.test(url || "");

async function run(tabId, func, args, world) {
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args, ...(world ? { world } : {}) });
  } catch (e) {
    const m = String(e.message || e);
    if (/Cannot access/i.test(m))
      throw new Error("the browser does not let extensions read this tab (another extension's page or a special viewer) — for PDFs open the file's direct URL");
    throw new Error("cannot run in this tab: " + m);
  }
  if (!res || res.result == null) throw new Error("page script returned nothing — reload the tab and retry");
  return res.result;
}

// Page text for a tab. The injected functions ask for PAGE_SCRIPTS the first time a page needs them; the scripts then
// stay in the tab's isolated world until it navigates. Each path is from the extension's folder, with the slash: Firefox resolves a
// path without one against the page that calls, and the panel is two folders down.
const PAGE_SCRIPTS = ["/vendor/Readability.js", "/vendor/turndown.js", "/vendor/turndown-plugin-gfm.js", "/src/sources/sites.js", "/src/sources/sites-google.js"];
async function runWithScripts(tabId, func, args) {
  const result = await run(tabId, func, args);
  if (!result.needsScripts) return result;
  await chrome.scripting.executeScript({ target: { tabId }, files: PAGE_SCRIPTS });
  return run(tabId, func, args);
}
const readPage = (tabId, selectionOnly) => runWithScripts(tabId, injPage, [selectionOnly, Number(cfg.maxChars) || DEFAULTS.maxChars]);

// Same origin as the tab and signed in as the user: ask the site's own interface for the page
async function injSite(maxChars) {
  if (typeof siteSource !== "function") return { needsScripts: true };
  const site = await siteSource(location.href);
  return site?.text ? { ...site, text: site.text.slice(0, maxChars), totalChars: site.text.length } : site || {};
}

// The PDF a tab shows. A viewer that names it in its query is taken at its word only where that reaches no further than the page
// itself: any page may name a public http(s) PDF, a page on this machine or network one on its own host, and the extension's own
// reader the local files the user opened in it. A value is a PDF by its path, not by ".pdf" in its query or fragment.
function getPdfUrl(u) {
  try {
    // viewer extensions (e.g. Acrobat) wrap the original URL — unwrap BEFORE the
    // generic .pdf-path check, which would otherwise match the wrapper itself
    const wrap = (u || "").match(/^chrome-extension:\/\/[a-p]+\/(https?:\/\/.+\.pdf(?:[?#].*)?)$/i);
    if (wrap) return wrap[1];
    const url = new URL(u || ""), web = /^https?:$/.test(url.protocol), local = web && privateAddress(u);
    const reader = !web && u.split(/[?#]/)[0] === chrome.runtime.getURL("src/sources/pdf-reader.html");
    for (const key of ["file", "pdfurl", "src", "url"]) {
      const v = url.searchParams.get(key), pdf = URL.canParse(v) && new URL(v);
      if (!pdf || !/\.pdf$/i.test(pdf.pathname)) continue;
      if (reader ? /^(https?|file):$/.test(pdf.protocol) : /^https?:$/.test(pdf.protocol) && (!privateAddress(v) || local && pdf.hostname === url.hostname)) return v;
    }
    if (url.protocol !== "chrome-extension:" && /\.pdf($|[?#])/i.test(url.pathname)) return u;
  } catch { /* not a URL */ }
  return "";
}

// max: the characters to read in place of the character limit, and no page limit (a summary of all of it, in parts: parts.js)
async function pdfParse(buf, signal, max) {
  const pdfBlob = new Blob([buf], { type: "application/pdf" });
  const budget = max ?? (Number(cfg.maxChars) || DEFAULTS.maxChars);
  const pageLimit = max ? 0 : Number(cfg.pdfMaxPages) || 0;
  const pdfjs = await import(chrome.runtime.getURL("vendor/pdf.min.mjs"));
  pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("vendor/pdf.worker.min.mjs");
  signal?.throwIfAborted();
  const doc = await pdfjs.getDocument({ data: buf, isEvalSupported: false, disableFontFace: true }).promise;
  const maxPages = Math.min(doc.numPages, pageLimit || doc.numPages);
  const parts = [], pages = [];
  let chars = 0, pagesRead = 0;
  try {
    for (let p = 1; p <= maxPages && chars < budget; p++) {
      signal?.throwIfAborted();
      const content = await (await doc.getPage(p)).getTextContent();
      signal?.throwIfAborted();
      let line = "";
      const lines = [];
      for (const it of content.items) {
        line += it.str || "";
        if (it.hasEOL) { lines.push(line); line = ""; }
      }
      if (line) lines.push(line);
      const pageText = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      pages.push({ number: p, start: chars + (parts.length ? 2 : 0), text: pageText.slice(0, Math.max(0, budget - chars - (parts.length ? 2 : 0))) });
      if (pageText) {
        chars += pageText.length + (parts.length ? 2 : 0);
        parts.push(pageText);
      }
      pagesRead = p;
    }
    // its own outline, each entry at its page: at most 500 entries, 4 levels deep, titles of 200 characters. An entry whose destination
    // cannot be found is left out, and an outline that cannot be read leaves the PDF without one, never unread.
    const outline = [], walk = async (items, level) => {
      for (const item of items || []) {
        if (outline.length >= 500 || level > 4) return;
        signal?.throwIfAborted();
        try {
          const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest, title = String(item.title || "").replace(/\s+/g, " ").trim().slice(0, 200);
          const page = !Array.isArray(dest) ? 0 : Number.isInteger(dest[0]) ? dest[0] + 1 : dest[0] && typeof dest[0] === "object" ? await doc.getPageIndex(dest[0]) + 1 : 0;
          if (title && page >= 1 && page <= doc.numPages) outline.push({ title, level, page, at: pages[page - 1]?.start ?? chars });
        } catch (e) { if (signal?.aborted) throw e; }
        await walk(item.items, level + 1);
      }
    };
    try { await walk(await doc.getOutline(), 1); } catch (e) { if (signal?.aborted) throw e; }
    const text = parts.join("\n\n");
    return { text: text.slice(0, budget), totalChars: text.length, pagesRead, totalPages: doc.numPages, pages, pdfBlob, ...outline.length && { outline } };
  } finally {
    await doc.destroy();
  }
}

async function pdfExtract(url, title, signal, credentials = "include", page) {
  let res;
  try {
    res = await fetchChecked(url, { signal, credentials, page });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("could not download the PDF (" + (e.message || e) + ") — try opening its direct https:// URL; for local files " + FILE_HINT);
  }
  const parsed = await pdfParse(await (await readBody(res, PDF_BYTES, "PDF")).arrayBuffer(), signal);
  // signedOut: read for a page on another host, so without the user's cookies for its own; a later download of it is made the same way (pdf-vision.js)
  return { kind: "pdf", url, title: title || decodeURIComponent((url.split("/").pop() || "PDF").split("?")[0]), ...parsed, ...(page && pageHost(page, url) !== new URL(url).hostname && { signedOut: true }) };
}

// A file is read up to the size a download of its kind is. A recording, an image or a PDF cannot be read in part, so one past its size is
// refused before a byte of it is read; a text file gives its beginning and says so.
async function readAttachment(file, signal) {
  const mb = bytes => Math.ceil(bytes / 2 ** 20), within = (cap, kinds) => { if (file.size > cap) throw new Error(`${file.name} is ${mb(file.size)} MB; Knowledge Wizard reads ${kinds} up to ${mb(cap)} MB.`); };
  if (isMedia(file.type, file.name)) { within(MEDIA_BYTES, "recordings"); return transcribeMedia(file, { title: file.name }, signal); }
  if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
    within(IMAGE_BYTES, "images");
    const type = file.type || "image/" + file.name.split(".").pop().toLowerCase().replace("jpg", "jpeg");
    const image = await readImage(file.type ? file : new Blob([file], { type }));
    signal?.throwIfAborted();
    return { text: "", kind: "image", image };
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    within(PDF_BYTES, "PDFs");
    const parsed = await pdfParse(await file.arrayBuffer(), signal);
    return { ...parsed, kind: "pdf" };
  }
  const read = await readDocumentFile(file, file.name, signal);
  if (read) return read;
  const cut = file.size > PAGE_BYTES, text = await (cut ? file.slice(0, PAGE_BYTES) : file).text();
  if (text.slice(0, 2000).includes("\u0000")) throw new Error(file.name + ": looks binary — attach PDF or text-based files");
  return { text, ...(cut && { readNotes: [`only the first ${mb(PAGE_BYTES)} MB of ${mb(file.size)} MB read`] }) };
}

async function extract(mode, tabId, signal) {
  const tab = tabId == null ? await currentTab() : await chrome.tabs.get(tabId);
  signal?.throwIfAborted();
  if (!tab) throw new Error("no active tab");
  const viaTab = source => ({ ...source, fetchedVia: "tab" });
  const pdfUrl = getPdfUrl(tab.url);
  if (pdfUrl && mode !== "selection") {
    $("stats").textContent = "downloading and parsing PDF…";
    return viaTab(await pdfExtract(pdfUrl, tab.title, signal, "include", tab.url));
  }
  if (isRestricted(tab.url)) throw new Error("this page type cannot be read (browser-internal page)");
  if (mode === "record") { // the tab's audio, from its menu item
    const { duration, ...recorded } = await transcribeTab(tab, 1, signal);
    return viaTab({ kind: "video", url: tab.url, title: tab.title, ...recorded, media: { site: isYT(tab.url) ? "youtube" : "html5", ...(isYT(tab.url) && { videoId: ytId(tab.url) }), duration } });
  }
  if (isYT(tab.url) && mode !== "selection") return viaTab(await extractVideo(tab, signal));
  if (vimeoId(tab.url) && mode !== "selection") return viaTab(await vimeoSource(tab.url, signal));
  let result;
  try {
    const site = mode !== "selection" && siteAdapter(tab.url) ? await runWithScripts(tab.id, injSite, [Number(cfg.maxChars) || DEFAULTS.maxChars]) : {};
    signal?.throwIfAborted();
    if (site.error) throw new Error(site.error); // the site says why it has nothing to give, which its page would not say either
    result = site.text != null || site.pdfUrl || site.fileUrl || mode === "export" ? site : await readPage(tab.id, mode === "selection"); // the site's text even when empty (a Doc of pictures); "export": never the page
    signal?.throwIfAborted();
    // a page read of a Google editor that holds its menus, not the file (sites-google.js googleShell), as one does when its adapter failed
    if (result !== site && mode !== "selection" && googleShell(tab.url, result.text)) throw new Error(googleUnread(tab.url, "its page shows only the editor's menus"));
    if (result.video && mode !== "selection") result = await withVideoCaptions(tab, result, signal);
  } catch (e) {
    if (/Cannot access|read this tab|cannot run/i.test(String(e.message)) && (!tab.url || tab.url.startsWith("file:"))) {
      const allowed = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
      if (!allowed) throw new Error("this looks like a local file — " + FILE_HINT + ", then retry");
    }
    throw e;
  }
  if (result.pdfUrl) {
    $("stats").textContent = "downloading and parsing PDF…";
    return viaTab(await pdfExtract(result.pdfUrl, tab.title, signal, "include", tab.url));
  }
  if (result.fileUrl) {
    $("stats").textContent = "downloading and reading the file…";
    return viaTab(await fileExtract(result, tab.url, signal, "include"));
  }
  if (result.mediaUrl) return viaTab(await transcribeResponse(await fetchChecked(result.mediaUrl, { signal, credentials: "include", page: tab.url }), signal));
  if (result.error) throw new Error(result.error);
  return viaTab(result);
}

// ---------- sources without a tab ----------
// A web address as a source: the site's own interface, else the downloaded page, else a background tab. The
// text is cut at the character limit as a tab read is (injPage), and totalChars keeps the length before the cut.
// automated: a read nobody asked for by hand (research, digests). It sends no cookies and never opens a tab, which would carry
// them and follow redirects where nothing can check them; a page the user added keeps both, which is how
// signed-in pages are read.
async function fetchSource(url, signal, automated = false) {
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) throw new Error("Only http and https addresses can be added as sources: " + url);
  const downloaded = isYT(url) ? null : vimeoId(url) ? await vimeoSource(url, signal, automated) : await downloadSource(url, signal, automated);
  if (!downloaded && automated) throw new Error("the page shows its text only in a browser tab, which is opened only for an address you add yourself");
  const source = downloaded ? { ...downloaded, fetchedVia: "fetch" } : { ...await readInBackgroundTab(url, signal), fetchedVia: "background-tab" };
  return { ...source, text: source.text.slice(0, Number(cfg.maxChars) || DEFAULTS.maxChars), totalChars: source.totalChars ?? source.text.length };
}

// A download that follows redirects itself, so that each address is checked before anything is sent to it: an
// address on the public internet never leads to one on this machine or a private network (privateAddress). fetch hides a
// redirect's target from extension pages too (redirect "manual" answers an opaqueredirect, fixture-verified in Chromium and
// Firefox), so webRequest reads its Location as the answer arrives (onHeadersReceived; Firefox fires no onBeforeRedirect for a
// redirect that is not followed); the offscreen document has no webRequest and asks the worker (background.js redirectTarget).
// A target that stays hidden is refused.
// page: the address of the tab the download is for. The cookies then go, hop by hop, only to that page's own host, so neither a PDF the
// page names nor a redirect lends it the user's session on another site. A viewer extension's page, or this extension's reader, shows
// the PDF itself, whose host is then the page's; a local file has no web host.
const pageHost = (page, url) => new URL(/^(https?|file):/i.test(page) ? page : url).hostname;
async function fetchChecked(url, { signal, credentials = "omit", page } = {}) {
  const start = url, own = page && pageHost(page, url);
  for (let hops = 0; hops <= 10; hops++) {
    const want = new URL(url);
    want.hash = "";
    const seen = Promise.withResolvers(), watch = d => {
      const to = d.statusCode >= 300 && d.statusCode < 400 && d.responseHeaders.find(h => h.name.toLowerCase() === "location")?.value;
      if (to && d.url === want.href && (d.initiator ?? d.originUrl ?? "").startsWith(location.origin)) seen.resolve(new URL(to, d.url).href);
    };
    chrome.webRequest?.onHeadersReceived.addListener(watch, { urls: ["<all_urls>"], types: ["xmlhttprequest"] }, ["responseHeaders"]);
    let next;
    try {
      const res = await fetch(url, { signal, credentials: page && new URL(url).hostname !== own ? "omit" : credentials, redirect: "manual" });
      if (res.type !== "opaqueredirect" && !(res.status >= 300 && res.status < 400)) return res;
      next = res.headers.get("location") ? new URL(res.headers.get("location"), url).href
        : chrome.webRequest ? await Promise.race([seen.promise, new Promise(resolve => setTimeout(resolve, 2000))]) // the event can come just after the answer
        : (await chrome.runtime.sendMessage({ cmd: "redirectTarget", url: want.href }))?.url;
    } finally { chrome.webRequest?.onHeadersReceived.removeListener(watch); }
    if (!next || !/^https?:\/\//i.test(next)) throw new Error("it redirects to an address the browser does not show");
    if (privateAddress(next) && !privateAddress(start)) throw new Error(`it redirects to ${new URL(next).host}, which is on this machine or a private network`);
    url = next;
  }
  throw new Error("it redirects more than 10 times");
}

// How much of a download is read, by kind, since a server can send without end: a page or a text file up to PAGE_BYTES (its text is cut
// at the character budget after), a PDF, an image, a recording or an Office file (OFFICE_BYTES, the size readDocumentFile reads),
// which cannot be read in part, whole or not at all. An automated read (research, digests) also ends after READ_TIMEOUT_MS.
const PAGE_BYTES = 32 * 2 ** 20, PDF_BYTES = 256 * 2 ** 20, IMAGE_BYTES = 32 * 2 ** 20, MEDIA_BYTES = 1024 * 2 ** 20, OFFICE_BYTES = 100 * 2 ** 20, READ_TIMEOUT_MS = 60000;
// Downloads read as a document (readDocumentFile) by their type or name: Office, OpenDocument, EPUB, ZIP, a server's "some bytes", CSV
const OFFICE_TYPES = /^application\/(vnd\.openxmlformats-officedocument\.|vnd\.ms-(excel|word|powerpoint)|msword|vnd\.oasis\.opendocument\.|epub\+zip|(x-)?zip|x-zip-compressed|octet-stream)|^text\/(csv|tab-separated-values)$/;
const OFFICE_FILE_NAMES = /\.(docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|ppsx|potx|odt|ods|odp|epub|zip|doc|xls|ppt|csv|tsv)$/i;
OFFICE_READERS.ipynb = async doc => ({ kind: "document", ...notebookMarkdown(await doc.blob.text(), doc.name) }); // a Jupyter notebook as Markdown (sites.js)

// A file a site adapter names ({ fileUrl, format, title, site, readNotes }), such as a document's export: downloaded with the read's own
// credentials and read as an attached file is. The adapter builds the address itself, for its site's own hosts, so the cookies follow it
// as they follow the site's own redirects (an export is often served from a sister host). A tab hands back the file it downloaded as a
// data: address, whose path is the file's bytes and never its name. The source keeps the address it was asked for, and the adapter's
// notes come before the reader's.
async function fileExtract({ fileUrl, format, title, site, readNotes }, url, signal, credentials) {
  const res = await fetchChecked(fileUrl, { signal, credentials });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`${new URL(fileUrl).host} answered ${res.status} ${res.statusText}`.trim()); }
  const name = title || (/^data:/i.test(fileUrl) ? site : decodeURIComponent(new URL(res.url || fileUrl).pathname.split("/").pop())) || "file";
  // an export sent on to Google's sign-in page, which a tab cannot follow and leaves to this download, is no file: it says why, as the
  // tab does when the page comes in the file's place (sites-google.js googleUnread)
  if (new URL(res.url || fileUrl).hostname === "accounts.google.com") {
    await res.body?.cancel();
    const why = "accounts.google.com answered with a page in place of the file";
    throw new Error(GOOGLE_EDITOR.test(new URL(url).pathname) ? googleUnread(url, why) : `${name}: ${why}. Open it with an account that may download it, or download it and add the file.`);
  }
  const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase(), pdf = type === "application/pdf" || /\.pdf$/i.test(name);
  const body = await readBody(res, pdf ? PDF_BYTES : OFFICE_BYTES, pdf ? "PDF" : "file");
  const read = pdf ? { kind: "pdf", title: name, ...await pdfParse(await body.arrayBuffer(), signal) } : await readDocumentFile(new Blob([body], { type }), name, signal);
  if (!read) throw new Error(`${name} is not a file Knowledge Wizard reads.`);
  return { ...read, url, ...(format && { format }), ...(title && { title }), ...(site && { site }), readNotes: [...(readNotes || []), ...(read.readNotes || [])] };
}

// A response's body as a Blob, at most `cap` bytes of it. Past the cap a page keeps what was read; a file of `kind` is refused, at once
// when the server gives its length. What arrives goes into the Blob every 16 MB, which takes the bytes out of the page's memory, so a
// large download is never held twice there (as its parts and as one copy of them).
async function readBody(res, cap, kind) {
  const tooLarge = () => new Error(`The ${kind} is larger than ${cap / 2 ** 20} MB, more than can be read here.`);
  if (kind && Number(res.headers.get("content-length")) > cap) { await res.body?.cancel(); throw tooLarge(); }
  const reader = res.body?.getReader();
  let body = new Blob(), parts = [], held = 0, size = 0;
  try {
    while (reader && size <= cap) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); size += value.length; held += value.length;
      if (held >= 2 ** 24) { body = new Blob([body, ...parts]); parts = []; held = 0; }
    }
  } finally { reader?.cancel().catch(() => {}); } // what the server has not sent yet stays unsent
  if (kind && size > cap) throw tooLarge();
  return new Blob([body, ...parts]).slice(0, cap);
}

// null when the server turns the download away or the page has no readable text without a browser: a tab does better
async function downloadSource(url, signal, automated = false) {
  const credentials = automated ? "omit" : "include", host = new URL(url).host, caller = signal, timeout = automated ? AbortSignal.timeout(READ_TIMEOUT_MS) : null;
  if (timeout) signal = AbortSignal.any([caller, timeout]);
  try {
    const site = await siteSource(url, signal, automated ? "omit" : undefined);
    if (site?.pdfUrl) return await pdfExtract(site.pdfUrl, "", signal, credentials);
    if (site?.fileUrl) return await fileExtract(site, url, signal, credentials);
    if (site?.text != null || site?.pdfBlob) return site; // a PDF without text (a scan) is read from its pages; empty text is the site's read
    // a Google editor's page holds none of the file as served (sites-google.js): a tab is read, whose page asks for the export
    if (siteAdapter(url) && GOOGLE_EDITOR.test(new URL(url).pathname)) return null;
    if (getPdfUrl(url)) return await pdfExtract(url, "", signal, credentials);
    let res;
    try { res = await fetchChecked(url, { signal, credentials }); }
    catch (e) { throw e.name === "TypeError" ? new Error(`Could not reach ${host}: ${e.message}`) : e; } // a refused redirect says why itself
    if ([401, 403, 407, 429, 451].includes(res.status) || res.status >= 500) return null;
    if (!res.ok) throw new Error(`${host} answered ${res.status} ${res.statusText}`.trim());
    const final = res.url || url, contentType = res.headers.get("content-type") || "", type = contentType.split(";")[0].trim().toLowerCase();
    const name = decodeURIComponent(new URL(final).pathname.split("/").pop() || host);
    if (type === "application/pdf") { await res.body?.cancel(); return await pdfExtract(final, "", signal, credentials); }
    if (type.startsWith("image/")) return { kind: "image", url: final, title: name, text: "", image: await readImage(new Blob([await readBody(res, IMAGE_BYTES, "image")], { type })) };
    if (isMedia(type, final) && automated) { await res.body?.cancel(); throw new Error("it is a recording, which is transcribed only when you add it yourself"); }
    if (isMedia(type, final)) {
      setPhase("Downloading the recording…");
      return await transcribeMedia(new Blob([await readBody(res, MEDIA_BYTES, "recording")], { type }), { title: name, url: final }, signal);
    }
    const office = OFFICE_TYPES.test(type) || OFFICE_FILE_NAMES.test(name);
    if (type && !office && !/html/.test(type) && !/^text\/|json|xml/.test(type)) throw new Error(`Cannot read ${type} files.`);
    const body = await readBody(res, office ? OFFICE_BYTES : PAGE_BYTES, office ? "file" : undefined);
    // An Office file or any other archive is read as a document, or refused, and never decoded as text, whatever type it came with:
    // OOXML types end in "xml", and a server may call one text/plain
    if (office || type !== "text/html") {
      const read = await readDocumentFile(new Blob([body], { type }), name, signal);
      if (read) return { ...read, url: final };
      if (type && !/html|^text\/|json|xml/.test(type)) throw new Error(`Cannot read ${type} files.`);
    }
    // The body as text in the character set it names: the Content-Type's charset, else the encoding of the XML declaration that opens a
    // feed (RFC 7303: the header is authoritative), whatever type the server gave it, else the charset of an HTML page's meta tag (spaces
    // may stand around its =); UTF-8 when it names none or one the browser does not know. "iso-8859-1" is windows-1252 to TextDecoder,
    // as it is to the browsers that wrote the pages.
    const bytes = new Uint8Array(await body.arrayBuffer()), head = new TextDecoder().decode(bytes.subarray(0, 2048)), html = !type || type === "text/html";
    const label = contentType.match(/charset=["']?([\w.:-]+)/i)?.[1] || head.match(/^\s*<\?xml\s[^>]*?\bencoding\s*=\s*["']([\w.:-]+)["']/i)?.[1]
      || (html && head.match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i)?.[1]) || "utf-8";
    let text;
    try { text = new TextDecoder(label).decode(bytes); } catch { text = new TextDecoder().decode(bytes); }
    // a feed is a file whatever type its server gives it, so that a digest's feed parser reads it: a feed's root element, or an XML
    // declaration on anything but an XHTML page, opens it. The declaration, comments and doctype before the root are passed one at a time:
    // a single pattern for all of them tries every way they can be split, which a server's body can make take days.
    let rest = text.slice(0, 4096), item;
    while ((item = /^\s*(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)/i.exec(rest))) rest = rest.slice(item[0].length);
    const root = /^\s*<([\w:.-]+)/.exec(rest)?.[1].toLowerCase();
    if ((type && !/html/.test(type)) || ["rss", "feed", "rdf:rdf"].includes(root) || (/^\s*<\?xml\s/i.test(text) && root !== "html"))
      return { kind: "file", url: final, title: name, text: text.replace(/\r\n?/g, "\n").trim() };
    const page = extractFromDocument(parsePageHtml(text, final), final);
    return page.text.length >= 200 ? page : null;
  } catch (e) { throw timeout?.aborted && !caller.aborted ? new Error(`${host} did not finish sending within a minute.`) : e; }
}

// The browser loads the page itself (sign-in, scripts, challenge pages) in a tab nobody looks at, reads it and closes it
async function readInBackgroundTab(url, signal) {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await new Promise((resolve, reject) => {
      const finish = (settle, value) => { chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); signal?.removeEventListener("abort", abort); settle(value); };
      const loaded = current => current.status === "complete" && current.url !== "about:blank"; // Firefox calls the empty first page complete
      const listener = (id, info, current) => { if (id === tab.id && loaded(current)) finish(resolve); };
      const abort = () => finish(reject, signal.reason);
      const timer = setTimeout(() => finish(reject, new Error("The page took too long to load.")), 30000);
      chrome.tabs.onUpdated.addListener(listener);
      signal?.addEventListener("abort", abort, { once: true });
      chrome.tabs.get(tab.id).then(current => { if (loaded(current)) finish(resolve); }).catch(e => finish(reject, e));
    });
    // script-rendered pages need a moment after the load event
    for (let attempt = 0; ; attempt++) {
      try { return await extract("auto", tab.id, signal); }
      catch (e) {
        if (/error page|browser-internal/.test(e.message)) throw new Error("The page could not be loaded."); // the browser's own error page: Chrome refuses scripts, Firefox shows about:neterror
        if (attempt >= 4 || !/readable text/.test(e.message)) throw e;
        await new Promise(resolve => setTimeout(resolve, 700)); signal?.throwIfAborted();
      }
    }
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {}); // the user may have closed it already
  }
}
