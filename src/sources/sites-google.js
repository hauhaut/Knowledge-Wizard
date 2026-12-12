"use strict";

// Google Docs, Sheets, Slides and Drive files: the site adapters that read them (siteAdapter in sites.js picks one by address).
// Function declarations and var only, as in sites.js: it is injected into pages with it, and injecting it again must not throw.

// A download's own name: Content-Disposition's filename* (UTF-8), else its filename
function siteFileName(res) {
  const header = res.headers.get("content-disposition") || "";
  try { return decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(header)?.[1] || "") || /filename="([^"]*)"/i.exec(header)?.[1] || ""; } catch { return ""; }
}

// A Google Doc, read from its export: Markdown, else plain text. An answer is the export only when it is a file from Google's export hosts:
// a page in its place (a sign-in page, an account chooser, a request for access) answers 200 too, as HTML or from accounts.google.com.
// A file opened in Docs without converting it (Office editing, ?rtpof=true) is a file on Drive, which Drive's API refuses to export
// ("Export only supports Docs Editors files"): Drive's download of it is read instead, as a Drive file's is (googleFile).
// The editors of Docs, Sheets and Slides (an address that ends at the ID, /edit or /view) draw the file themselves: Docs a document in a
// canvas (Google Workspace Updates, 2021-05-11), Sheets its grid in one, Slides its slides in SVG. Their page holds the editor's menus,
// toolbar and tabs, and of the file at most a deck's slides: when no text can be had, the tab, research and digests say why, and a read
// the user asked for by address goes on in a tab, whose page asks for the export itself (extract.js downloadSource). Any other page of a
// document (published to the web, the mobile view) is written by the server and is read as a page.
var GOOGLE_EDITOR = /^\/(document|spreadsheets|presentation)\/(u\/\d+\/)?d\/[\w-]+(\/(edit|view))?\/?$/;
// What a read of an editor's page gives in place of the file (a copy an earlier version saved, a page read in a tab that got no file):
// at an editor's address, the menu bar, File, Edit, View, Insert and Format with nothing but white space between them (the three
// editors' first menus in their keyboard shortcuts help, in English), or what the page says without scripts. An export holds neither.
function googleShell(url, text) {
  return !!siteAdapter(url) && GOOGLE_EDITOR.test(new URL(url).pathname) && /File\s*Edit\s*View\s*Insert\s*Format|JavaScript isn.t enabled in your browser, so this file can.t be opened/.test(text);
}
// Why Google gave no text of the Doc, Sheet or deck at url, and what to do instead
function googleUnread(url, why) {
  const [site, file, format] = { document: ["Docs", "document", "Word (.docx)"], spreadsheets: ["Sheets", "spreadsheet", "Excel (.xlsx)"],
    presentation: ["Slides", "presentation", "PowerPoint (.pptx)"] }[GOOGLE_FILE.exec(new URL(url).pathname)[1]];
  return `Google ${site} gave no text of this ${file} (${why}). Open it with an account that may download it and use Summarize, or download it as ${format} and add the file.`;
}
// A document with tabs is exported tab by tab (tab=<ID>, the parameter Google's editor adds to its address, which exports one tab: a
// PDF in J. Poehnelt's "Exporting individual tabs from Google Docs as PDFs", Google Workspace Developers, 2025; Google documents neither
// it nor what an export without it holds of a document with tabs), and its source holds each tab under its name, in the tab order.
// The tabs are listed in the editor's page, in its model (DOCS_modelChunk): the first tab, t.0, made when a second one is added
// ({"ty":"mkch","d":[[1,"<name>"]]}), then each one added ({"ty":"ac","d":["t.<ID>",[1,"<name>"],[<place>]]}), as tools/sync.py of
// dynastyaion.github.io reads them from a Doc's page (2026-09-29). A page that lists none (no model in it: a sign-in page, another
// layout), or exports that give every tab the same text, leave the document's export, whose notes say it may be only part of it.
var GOOGLE_DOC_FIRST_TAB = /\{"ty":"mkch","d":\[\[1,"((?:[^"\\]|\\.)*)"\]\]\}/, GOOGLE_DOC_TAB = /\{"ty":"ac","d":\["(t\.[a-z0-9]+)",\[1,"((?:[^"\\]|\\.)*)"\],\[[\d,]*\]\]\}/g;

async function googleDoc(url, signal, credentials) {
  const [, , account = "", id] = GOOGLE_FILE.exec(url.pathname), panel = typeof readDocumentFile === "function", base = `https://docs.google.com/document/${account}d/${id}`;
  const unread = why => {
    const text = googleUnread(url, why);
    if (!GOOGLE_EDITOR.test(url.pathname) || (panel && credentials !== "omit")) return null;
    if (panel) throw Object.assign(new Error(text), { site: true });
    return { error: text };
  };
  if (url.searchParams.get("rtpof") === "true") return await googleFile(url, signal, credentials) ?? unread("Drive gave no download of the file");
  // [[ID, name]] in the tab order, [] for a document of one tab, null when its page lists none. A name heads its tab's text, so it is
  // one line: its line breaks and control characters are spaces
  let tabs = null, title = "";
  try {
    const res = await fetch(base + "/edit", { signal, credentials: credentials ?? "include" }), page = res.ok ? await res.text() : "";
    if (!res.ok) res.body?.cancel();
    const first = GOOGLE_DOC_FIRST_TAB.exec(page), added = [...page.matchAll(GOOGLE_DOC_TAB)].map(m => [m[1], m[2]]);
    if (page.includes("DOCS_modelChunk")) tabs = !added.length ? [] : first && [...new Map([["t.0", first[1]], ...added])].map(([tab, name]) => [tab, JSON.parse(`"${name}"`).replace(/[\s\x00-\x1f\x7f]+/g, " ").trim()]);
  } catch (e) { if (e.name === "AbortError") throw e; } // a page the tab may not read, or a name that is no JSON string: no tabs listed
  // a tab's text (the document's when tab is ""): Markdown, else plain text; else why neither came
  const read = async tab => {
    let why = "";
    for (const format of ["md", "txt"]) {
      const asked = `${base}/export?format=${format}${tab && "&tab=" + tab}`;
      let res;
      try { res = await fetch(asked, { signal, credentials: credentials ?? "include" }); }
      catch (e) { if (panel || e.name === "AbortError") throw e; why ||= "its export led to a page the tab may not read"; continue; } // a redirect CORS hides
      const host = new URL(res.url || asked).hostname, type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!res.ok || type === "text/html" || !/^(docs\.google|[\w-]+\.googleusercontent)\.com$/.test(host)) {
        res.body?.cancel();
        why ||= res.ok ? `${host} answered with a page in place of the file` : `${host} answered ${res.status} ${res.statusText}`.trim();
        continue;
      }
      title ||= siteFileName(res).replace(/\.(md|txt)$/, "");
      // the Markdown export appends every image as a base64 data URI: only the words are wanted. A line of emphasis marks and spaces alone
      // (a rule) goes too: the first mark is the first character after the spaces, so a long line that is not one fails in one pass
      return { text: (await res.text()).replace(/\r\n?/g, "\n").replace(/^\[image\d+\]: <data:[^>]*>$/gm, "").replace(/!\[\]\[image\d+\]/g, "").replace(/^ *[*_][*_ ]*$/gm, "").replace(/\n{3,}/g, "\n\n").trim() };
    }
    return { why };
  };
  const reads = [];
  for (const [tab] of tabs?.length ? tabs : [[""]]) {
    reads.push(await read(tab));
    if (reads[0].why) return unread(reads[0].why); // the first tab's refusal is the document's: the others are not asked for
  }
  const lost = tabs?.filter((_, i) => reads[i].why).map(([, name]) => `“${name}”`), same = reads.length > 1 && reads.every(r => r.text === reads[0].text);
  const text = !tabs?.length || same ? reads[0].text : tabs.flatMap(([, name], i) => reads[i].why ? [] : [`# ${name}\n\n${reads[i].text}`]).join("\n\n");
  const note = !tabs || same ? "only part of the document may have been read: its tabs could not be read one by one"
    : lost.length ? `only part of the document was read: Google Docs gave no text of the tab${lost.length > 1 ? "s" : ""} ${lost.join(", ")} (${reads.find(r => r.why).why})` : tabs.length && `${tabs.length} tabs`;
  return { kind: "article", url: url.href, title: title || "Google Doc", site: "Google Docs", text, ...(note && { readNotes: [note] }) };
}

// Google Sheets, Slides and Drive files, read from the file Google exports: a workbook as Excel (past GOOGLE_FILE_MAX, the open sheet
// as CSV), a deck as PowerPoint, a Drive file, and a file opened in Docs without converting it (googleDoc), as it was uploaded. The
// address is built from the page's: a fixed host, the file's ID, the account number and the open sheet's gid (digits only); nothing else
// an address holds reaches a request.
// In the panel (an address added by hand, research, digests) the download is the checked one, hop by hop, with the read's credentials,
// and the file is read here; a refusal or a sign-in page leaves the address to the caller, which reads it in a tab or skips it (an
// editor's page is never downloaded: extract.js downloadSource), and downloads any other page.
// In a tab it is the page's own request, signed in as the user, and the file goes back to the panel as a data: address, which the
// panel reads as any file a site names (extract.js fileExtract), a PDF included. An answer the page may not read, one from outside
// Google's hosts and one too large for the panel are left to the panel's own checked download, which says what went wrong, and a Drive
// file that gives the tab none leaves its page to be read. A Sheet or deck that gives the tab no file says why, as a Doc does: the
// editor's page holds its menus, and of a Sheet nothing else, its grid being drawn in a canvas. A deck's page draws its slides in SVG,
// and when a page came in place of the file (not when the session may not have it), they are read from there: a thumbnail of the
// filmstrip a slide, a group whose id holds "paragraph" a paragraph of it, its runs <text> elements, a lone space among them, as Read
// Aloud's js/content/google-slides.js reads them (and Ladybird #12497 describes the runs).
var GOOGLE_HOSTS = /(^|\.)(google|googleusercontent)\.com$/, GOOGLE_FILE_MAX = 100 * 2 ** 20; // as large a file as the panel reads

async function googleFile(url, signal, credentials) {
  const [, app, account = "", id] = GOOGLE_FILE.exec(url.pathname), base = `https://docs.google.com/${app}/${account}d/${id}`, panel = typeof readDocumentFile === "function";
  const gid = [url.hash, url.search].map(part => new URLSearchParams(part.slice(1)).get("gid")).find(value => value != null);
  const { address, format, site, notes } = {
    spreadsheets: { address: base + "/export?format=xlsx", format: "gsheets", site: "Google Sheets", notes: ["Google Sheets", "exported as Excel"] },
    presentation: { address: base + "/export/pptx", format: "gslides", site: "Google Slides", notes: ["Google Slides", "exported as PowerPoint"] },
    file: { address: `https://drive.google.com/uc?export=download&id=${id}`, site: "Google Drive", notes: [] },
    document: { address: `https://drive.google.com/uc?export=download&id=${id}`, site: "Google Docs", notes: ["Google Docs", "the file as uploaded to Drive"] },
  }[app];
  const message = text => Object.assign(new Error(text), { site: true }), named = { ...(format && { format }), title: site, site, readNotes: notes };
  // The file at `asked`: null when this read gets none (refused, a sign-in page), and why in `why`, undefined when the tab may not take
  // it. Its bytes are read to GOOGLE_FILE_MAX; past that, `more`, and the rest is not downloaded.
  let why = "";
  const get = async asked => {
    let res;
    try { res = panel ? await fetchChecked(asked, { signal, credentials: credentials ?? "include" }) : await fetch(asked, { signal, credentials: "include" }); }
    catch (e) { if (panel || e.name === "AbortError") throw e; return undefined; } // a redirect to a host that does not let the page read it
    const host = new URL(res.url || asked).hostname, type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase(), length = Number(res.headers.get("content-length")) || 0;
    if (!panel && !GOOGLE_HOSTS.test(host)) { res.body?.cancel(); return undefined; }
    if (!res.ok || type === "text/html") {
      res.body?.cancel();
      why = res.ok ? `${host} answered with a page in place of the file` : `${host} answered ${res.status} ${res.statusText}`.trim();
      // a page in place of the file (a sign-in page, or Drive asking to confirm a file too large for its virus scan), or in a tab, an
      // export the session may not have. The panel throws the message; a tab gives it back, and the read stops there.
      const refused = res.ok ? app === "file" && host !== "accounts.google.com" && "Drive asks to confirm the download of this large file. Download it and add the file."
        : !panel && (res.status === 401 || res.status === 403) && why;
      if (refused && panel) throw message(refused);
      return refused ? { error: refused } : null;
    }
    const name = siteFileName(res) || site, parts = [], reader = res.body.getReader();
    let size = 0, more = length > GOOGLE_FILE_MAX;
    while (!more) { const { done, value } = await reader.read(); if (done) break; parts.push(value); more = (size += value.length) > GOOGLE_FILE_MAX; }
    reader.cancel().catch(() => {});
    return { type, length, name, more, blob: new Blob(parts, { type }).slice(0, GOOGLE_FILE_MAX, type) };
  };
  let got = await get(address);
  if (got?.more && app === "spreadsheets") {
    notes[1] = "only the open sheet, as CSV: the workbook export is over 100 MB";
    got = await get(base + "/export?format=csv" + (/^\d+$/.test(gid) ? "&gid=" + gid : ""));
    if (got?.more) { // the sheet's rows to the last whole one in its first 100 MB
      const tail = new Uint8Array(await got.blob.slice(-(2 ** 20)).arrayBuffer());
      Object.assign(got, { more: false, blob: got.blob.slice(0, got.blob.size - tail.length + tail.lastIndexOf(10) + 1, got.type) });
      notes.push("rows past the first 100 MB not read");
    }
  }
  if (got === undefined) return app === "file" ? null : { fileUrl: address, ...named }; // a Drive file's kind shows only in its answer
  // in its tab, a Sheet or deck that gives no file: why, or a deck's slides as its page draws them (above)
  if (!panel && app !== "document" && GOOGLE_EDITOR.test(url.pathname) && (!got || got.error)) {
    const slides = got || app !== "presentation" ? [] : [...document.querySelectorAll(".punch-filmstrip-thumbnail")]
      .map(slide => [...slide.querySelectorAll('[id*="paragraph"]')].map(p => [...p.querySelectorAll("text")].map(run => run.textContent).join("").trim()).filter(Boolean));
    if (!slides.some(paragraphs => paragraphs.length)) return { error: googleUnread(url, why) };
    return { kind: "article", url: url.href, title: document.title, site, text: slides.map((paragraphs, i) => [`## Slide ${i + 1}`, ...paragraphs].join("\n\n")).join("\n\n"),
      readNotes: [site, `read from its page, not the file (${why})`, `${slides.length} slide${slides.length === 1 ? "" : "s"}`] };
  }
  if (!got || got.error) return got;
  const { type, length, name, more, blob } = got, pdf = type === "application/pdf" || /\.pdf$/i.test(name);
  if (more && pdf) return { pdfUrl: address };
  if (more) {
    if (!panel) return { fileUrl: address, ...named };
    throw message(`${name} is ${length ? Math.ceil(length / 2 ** 20) : "more than 100"} MB; Knowledge Wizard reads files up to 100 MB.`);
  }
  const drive = app === "file" || app === "document", title = drive ? name : name.replace(/\.(xlsx|pptx|csv)$/i, "");
  if (panel) {
    let read;
    try {
      read = pdf ? { kind: "pdf", ...await pdfParse(await blob.arrayBuffer(), signal) } : await readDocumentFile(blob, name, signal);
      const text = !read && drive && await blob.text();
      if (!read && (!text || text.slice(0, 2000).includes("\u0000"))) throw message(`${name} is not a file Knowledge Wizard reads.`);
      read ||= { kind: "file", text: text.replace(/\r\n?/g, "\n").trim() };
    } catch (e) { throw Object.assign(e, { site: true }); } // the file itself says why it cannot be read
    // a file of another kind than the export asked for (a Word file where a workbook was) keeps its own format, and is no export
    const other = { spreadsheets: "spreadsheet", presentation: "slides" }[app], own = other && read.kind !== other;
    return { ...read, url: url.href, ...named, ...(own && { format: read.format }), title: drive ? read.title || name : title, readNotes: [...(own ? notes.slice(0, 1) : notes), ...(read.readNotes || [])] };
  }
  // in the tab, text is read as it is; any other file goes back to the panel as it came, a PDF too, which may hold no NUL to tell it from text
  if (drive && !pdf && !/\.(csv|tsv|tab|ipynb)$/i.test(name) && !/^text\/(csv|tab-separated-values)$/.test(type)) {
    const text = await blob.text();
    if (!text.slice(0, 2000).includes("\u0000")) return { kind: "file", url: url.href, title, site, text: text.replace(/\r\n?/g, "\n").trim() };
  }
  const fileUrl = await new Promise((resolve, reject) => Object.assign(new FileReader(), { onload: e => resolve(e.target.result), onerror: e => reject(e.target.error) }).readAsDataURL(blob));
  return { fileUrl, ...named, title };
}
