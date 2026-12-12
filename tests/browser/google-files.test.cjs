// Google Sheets, Slides and Drive files (sites-google.js googleFile): the address each asks for, with which credentials, in a tab and in the
// panel; what it hands back or reads; and what it does on each refusal, page in place of a file, size and redirect.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { visualPdf } = require("./harness.cjs");
const { openSites, serve, source, download, sent, googlePanel, route, add, summarize, googleTab, bridgedPanel } = require("./sites-util.cjs");
const office = require("../fixtures/office/make-office.cjs");

// Each is asked for as the file Google exports. The files served are the Office fixtures (tests/fixtures/office); the types are the
// formats' registered ones, and Content-Disposition names the file in both forms, as the Docs export in sites.test.cjs does and as
// gdown (the Drive downloader) reads it (sites-util.cjs download). What a workbook or deck reads as is the readers' business: where a read
// is needed here, a stand-in reader says what it was given (sites-util.cjs googlePanel).
const OFFICE_FIXTURES = resolve(__dirname, "../fixtures/office"), fixture = name => readFileSync(resolve(OFFICE_FIXTURES, name));
const TYPES = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
const dataUrl = (type, bytes) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
const OVER = { "content-length": String(100 * 2 ** 20 + 1) }; // a file of 100 MiB and one byte
const SHEET = "https://docs.google.com/spreadsheets/d/1BudgetSheet_x-9", XLSX = SHEET + "/export?format=xlsx", CSV = SHEET + "/export?format=csv&gid=12";
const DECK = "https://docs.google.com/presentation/d/1Deck-x", PPTX = DECK + "/export/pptx";
const DRIVE = "https://drive.google.com/file/d/1Memo_x/view?usp=sharing", UC = "https://drive.google.com/uc?export=download&id=1Memo_x";
const USERCONTENT = "https://drive.usercontent.google.com/download?id=1Memo_x&export=download", SIGN_IN = "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent(XLSX);
const HTML = { "content-type": "text/html; charset=utf-8" };
const CONFIRM = '<!doctype html><title>Google Drive - Virus scan warning</title><form id="download-form" action="https://drive.usercontent.google.com/download"><input type="hidden" name="confirm" value="t"></form>';
const SHEETS_NOTES = ["Google Sheets", "exported as Excel"], SLIDES_NOTES = ["Google Slides", "exported as PowerPoint"], CSV_NOTE = "only the open sheet, as CSV: the workbook export is over 100 MB";
// What the read says of a Sheet or deck its tab gets no file of, as it says of a Doc (google-docs.test.cjs)
const sheetUnread = why => `Google Sheets gave no text of this spreadsheet (${why}). Open it with an account that may download it and use Summarize, or download it as Excel (.xlsx) and add the file.`;
const deckUnread = why => `Google Slides gave no text of this presentation (${why}). Open it with an account that may download it and use Summarize, or download it as PowerPoint (.pptx) and add the file.`;

// In the tab (sites.js and sites-google.js alone, as extract() injects them): the page's own request, signed in as the user; the bytes go back to the panel
test("a Google Sheet or deck in its tab is exported with the user's session, and the file goes to the panel as it came", async t => {
  const page = await openSites(t), budget = fixture("budget.xlsx"), deck = fixture("deck.pptx");
  await serve(page, { [XLSX]: download(budget, TYPES.xlsx, "Budget 2026.xlsx"), [PPTX]: download(deck, TYPES.pptx, "Footbridge works.pptx") });
  assert.deepEqual(await source(page, SHEET + "/edit#gid=12"), { fileUrl: dataUrl(TYPES.xlsx, budget), format: "gsheets", title: "Budget 2026", site: "Google Sheets", readNotes: SHEETS_NOTES });
  assert.deepEqual(await source(page, DECK + "/edit#slide=id.p"), { fileUrl: dataUrl(TYPES.pptx, deck), format: "gslides", title: "Footbridge works", site: "Google Slides", readNotes: SLIDES_NOTES });
  assert.deepEqual(await sent(page), [[XLSX, "include"], [PPTX, "include"]]);
});

// a PDF of one page that says "High water 06:12", in plain ASCII, so no NUL in its first 2,000 characters makes it look binary
const TIDES_PDF = visualPdf(["BT /F1 18 Tf 40 740 Td (High water 06:12) Tj ET"]);

test("a Drive file in its tab is downloaded with the user's session: text as it is, any other file, a PDF too, as it came", async t => {
  const page = await openSites(t), memo = fixture("memo.docx"), csv = "Gauge,High water\nLarch Lane,06:12\n";
  await serve(page, { [UC]: download(memo, TYPES.docx, "memo.docx") });
  assert.deepEqual(await source(page, DRIVE), { fileUrl: dataUrl(TYPES.docx, memo), title: "memo.docx", site: "Google Drive", readNotes: [] });
  await serve(page, { [UC]: download(TIDES_PDF, "application/pdf", "tides.pdf") });
  assert.deepEqual(await source(page, DRIVE), { fileUrl: dataUrl("application/pdf", TIDES_PDF), title: "tides.pdf", site: "Google Drive", readNotes: [] });
  await serve(page, { [UC]: download(Buffer.from("Tide table\r\nHigh water 06:12\r\n"), "text/plain", "tides.txt") });
  assert.deepEqual(await source(page, DRIVE), { kind: "file", url: DRIVE, title: "tides.txt", site: "Google Drive", text: "Tide table\nHigh water 06:12" });
  await serve(page, { [UC]: download(Buffer.from(csv), "text/csv", "tides.csv") });
  assert.deepEqual(await source(page, DRIVE), { fileUrl: dataUrl("text/csv", csv), title: "tides.csv", site: "Google Drive", readNotes: [] });
  assert.deepEqual(await sent(page), [[UC, "include"]]);
});

// The panel's message for Drive's question, which the panel's own download gets for the same file
const CONFIRM_MESSAGE = "Drive asks to confirm the download of this large file. Download it and add the file.";

// A sign-in page in place of a Sheet's export used to leave the page to be read: the editor's page, whose grid is drawn in a canvas,
// holds only the editor's menus (tests/fixtures/pages/gsheet-editor.html), which then became the Sheet's text. Now a Sheet or deck that
// gives its tab no file says why and what to do, as a Doc does, an export the session may not have too, and a deck is read from the
// slides its page draws when it draws them (below; this page draws none). A Drive file's page is Drive's viewer, still read as a page.
test("in its tab, a Sheet or deck that gives no file says why and what to do, Drive's question about a large file gives its message, and a Drive file answered by a sign-in page leaves its page to be read", async t => {
  const page = await openSites(t), signIn = { url: SIGN_IN, body: "<!doctype html><title>Sign in</title>", headers: HTML }, why = "accounts.google.com answered with a page in place of the file";
  for (const [address, routes, answer] of [[SHEET + "/edit", { [XLSX]: { status: 403, body: "denied" } }, { error: sheetUnread("docs.google.com answered 403") }],
    [DECK + "/edit", { [PPTX]: { status: 401, body: "sign in" } }, { error: deckUnread("docs.google.com answered 401") }],
    [SHEET + "/edit", { [XLSX]: signIn }, { error: sheetUnread(why) }], [DECK + "/edit", { [PPTX]: signIn }, { error: deckUnread(why) }],
    [DRIVE, { [UC]: { url: USERCONTENT, body: CONFIRM, headers: HTML } }, { error: CONFIRM_MESSAGE }], [DRIVE, { [UC]: signIn }, null]]) {
    await serve(page, routes);
    assert.deepEqual(await source(page, address), answer, address);
    assert.deepEqual(await sent(page), [[Object.keys(routes)[0], "include"]], "asked once, and nothing a page answered is followed");
  }
  // a published sheet (/d/e/…) has no export: its page is read
  await serve(page, {});
  assert.equal(await source(page, "https://docs.google.com/spreadsheets/d/e/2PACX-1vT_x/pubhtml"), null);
});

test("in its tab, a workbook over 100 MB is read as its open sheet in CSV, and a larger deck or file is left to the panel, which says so", async t => {
  const page = await openSites(t), csv = "Department,Total\nBridges,4000000\n";
  await serve(page, { [XLSX]: { body: "", headers: { "content-type": TYPES.xlsx, ...OVER } }, [CSV]: download(Buffer.from(csv), "text/csv", "Budget 2026.csv") });
  assert.deepEqual(await source(page, SHEET + "/edit#gid=12"), { fileUrl: dataUrl("text/csv", csv), format: "gsheets", title: "Budget 2026", site: "Google Sheets", readNotes: ["Google Sheets", CSV_NOTE] });
  assert.deepEqual(await sent(page), [[XLSX, "include"], [CSV, "include"]]);
  await serve(page, { [PPTX]: { body: "", headers: { "content-type": TYPES.pptx, ...OVER } }, [UC]: { body: "", headers: { "content-type": "application/zip", ...OVER } } });
  assert.deepEqual(await source(page, DECK + "/edit"), { fileUrl: PPTX, format: "gslides", title: "Google Slides", site: "Google Slides", readNotes: SLIDES_NOTES });
  assert.deepEqual(await source(page, DRIVE), { fileUrl: UC, title: "Google Drive", site: "Google Drive", readNotes: [] });
  // a PDF that large goes to the panel's PDF reader, which reads PDFs up to 256 MB
  await serve(page, { [UC]: { body: "", headers: { "content-type": "application/pdf", ...OVER } } });
  assert.deepEqual(await source(page, DRIVE), { pdfUrl: UC });
});

test("in its tab, an export Google serves from its other host is used, and one from anywhere else, or one the page may not read, goes to the panel's checked download", async t => {
  const page = await openSites(t), budget = fixture("budget.xlsx");
  await serve(page, { [XLSX]: { ...download(budget, TYPES.xlsx, "Budget 2026.xlsx"), url: "https://doc-0s-8c-docs.googleusercontent.com/export/budget" } });
  assert.equal((await source(page, SHEET + "/edit")).fileUrl, dataUrl(TYPES.xlsx, budget));
  const panel = { fileUrl: XLSX, format: "gsheets", title: "Google Sheets", site: "Google Sheets", readNotes: SHEETS_NOTES };
  await serve(page, { [XLSX]: { ...download(budget, TYPES.xlsx, "Budget 2026.xlsx"), url: "https://files.example.net/budget.xlsx" } });
  assert.deepEqual(await source(page, SHEET + "/edit"), panel);
  await serve(page, { [XLSX]: { fail: true } });
  assert.deepEqual(await source(page, SHEET + "/edit"), panel);
  // a Drive file's kind is known only from its answer, so the page is read as it is
  await serve(page, { [UC]: { fail: true } });
  assert.equal(await source(page, DRIVE), null);
});

// In the panel (Add URL, research and digests, and the address of a tab read there): sites-util.cjs googlePanel
test("a Google Sheet or deck added by address is downloaded with the session, by research and digests without it, and read as a workbook or deck", async t => {
  const page = await googlePanel(t, { [XLSX]: download(fixture("budget.xlsx"), TYPES.xlsx, "Budget 2026.xlsx"), [PPTX]: download(fixture("deck.pptx"), TYPES.pptx, "Footbridge works.pptx") });
  const sheet = { kind: "spreadsheet", format: "gsheets", title: "Budget 2026", site: "Google Sheets", url: SHEET + "/edit", text: "Sheets: Summary", readNotes: [...SHEETS_NOTES, "1 sheet"], via: "fetch" };
  assert.deepEqual(await add(page, SHEET + "/edit"), sheet);
  assert.deepEqual(await add(page, SHEET + "/edit", true), sheet);
  assert.deepEqual(await add(page, DECK + "/edit", true), { kind: "slides", format: "gslides", title: "Footbridge works", site: "Google Slides", url: DECK + "/edit", text: "Deck from ppt/presentation.xml", readNotes: SLIDES_NOTES, via: "fetch" });
  assert.deepEqual(await sent(page), [[XLSX, "include"], [XLSX, "omit"], [PPTX, "omit"]]);
  // a Word file answered where the workbook was asked for is read as what it is: from Google Sheets, and no export to Excel
  await route(page, { [XLSX]: download(fixture("memo.docx"), TYPES.docx, "Budget 2026.docx") });
  const memo = await add(page, SHEET + "/edit");
  assert.deepEqual([memo.kind, memo.format, memo.site, memo.readNotes.slice(0, 2), memo.text], ["document", "docx", "Google Sheets", ["Google Sheets", "2 comments"], office.MEMO.markdown]);
  // with no reader for workbooks, the workbook's own message, and nothing else is asked
  await route(page, { [XLSX]: download(fixture("budget.xlsx"), TYPES.xlsx, "Budget 2026.xlsx") });
  await page.evaluate(() => { delete OFFICE_READERS.xlsx; });
  assert.deepEqual(await add(page, SHEET + "/edit"), { error: "Budget 2026.xlsx is an Excel workbook, which Knowledge Wizard does not read." });
  assert.deepEqual(await sent(page), [[XLSX, "include"]]);
});

test("by address, a file the read may not have is skipped, a sign-in page is no file, and Drive's question about a large file gets its message", async t => {
  const page = await googlePanel(t, { [XLSX]: { status: 403, body: "denied" }, [SHEET + "/edit"]: { status: 403, body: "denied" } });
  assert.deepEqual(await add(page, SHEET + "/edit", true), { error: "the page shows its text only in a browser tab, which is opened only for an address you add yourself" });
  // the editor's page holds none of the file, so it is not downloaded (the read used to ask for it, as it no longer did for a Doc's)
  assert.deepEqual(await sent(page), [[XLSX, "omit"]]);
  await route(page, { [XLSX]: { location: SIGN_IN }, [SIGN_IN]: { body: "<!doctype html><title>Sign in</title><p>Use your Google Account</p>", headers: HTML } });
  assert.equal(await page.evaluate(url => siteSource(url, new AbortController().signal), SHEET + "/edit"), null);
  assert.deepEqual(await sent(page), [[XLSX, "include"], [SIGN_IN, "include"]]);
  await route(page, { [UC]: { location: USERCONTENT }, [USERCONTENT]: { body: CONFIRM, headers: HTML } });
  assert.deepEqual(await add(page, DRIVE), { error: "Drive asks to confirm the download of this large file. Download it and add the file." });
  assert.deepEqual(await sent(page), [[UC, "include"], [USERCONTENT, "include"]], "the large file itself is not asked for");
  assert.deepEqual(await page.evaluate(() => testCreatedTabs), []);
});

// 101 parts of 1,048,572 bytes (87,381 rows of 12) arrive; the first 104,857,600 bytes (100 MiB) are kept, and the last whole row in
// them ends at 8,738,133 × 12 = 104,857,596 bytes
test("by address, a workbook over 100 MB is read as its open sheet in CSV, to its first 100 MB, and a larger deck or file is refused with its size", async t => {
  const page = await googlePanel(t, { [XLSX]: { body: "", headers: { "content-type": TYPES.xlsx, ...OVER } }, [CSV]: { chunks: 101, headers: { "content-type": "text/csv", "content-disposition": 'attachment; filename="Budget 2026.csv"' } } });
  assert.deepEqual(await add(page, SHEET + "/edit#gid=12"), { kind: "spreadsheet", format: "gsheets", title: "Budget 2026", site: "Google Sheets", url: SHEET + "/edit#gid=12",
    text: '104857596 bytes, ending "abcdefghi,x\\n"', readNotes: ["Google Sheets", CSV_NOTE, "rows past the first 100 MB not read"], via: "fetch" });
  assert.deepEqual(await sent(page), [[XLSX, "include"], [CSV, "include"]]);
  await route(page, { [PPTX]: { body: "", headers: { "content-type": TYPES.pptx, "content-disposition": 'attachment; filename="Footbridge works.pptx"', ...OVER } },
    [UC]: { chunks: 101, headers: { "content-type": TYPES.docx, "content-disposition": 'attachment; filename="memo.docx"' } } });
  assert.deepEqual(await add(page, DECK + "/edit"), { error: "Footbridge works.pptx is 101 MB; Knowledge Wizard reads files up to 100 MB." });
  assert.deepEqual(await add(page, DRIVE), { error: "memo.docx is more than 100 MB; Knowledge Wizard reads files up to 100 MB." });
});

test("a Drive file added by address is read by what it is: a Word document, a PDF, text, and anything else gets a message", async t => {
  const page = await googlePanel(t, { [UC]: download(fixture("memo.docx"), TYPES.docx, "memo.docx") });
  assert.deepEqual(await add(page, DRIVE), { kind: "document", format: "docx", title: office.MEMO.title, site: "Google Drive", url: DRIVE, text: office.MEMO.markdown,
    readNotes: ["2 comments", "4 tracked changes (text shown accepted)", "1 image not read", "1 chart not read", "numbered lists shown as bullets", "equations shown as plain text", "headers and footers skipped"], via: "fetch" });
  await route(page, { [UC]: download(visualPdf(["BT /F1 18 Tf 40 740 Td (High water 06:12) Tj ET", "BT /F1 18 Tf 40 740 Td (Low water 12:40) Tj ET"]), "application/pdf", "tides.pdf") });
  const pdf = await add(page, DRIVE);
  assert.deepEqual([pdf.kind, pdf.title, pdf.text, pdf.url, pdf.site], ["pdf", "tides.pdf", "High water 06:12\n\nLow water 12:40", DRIVE, "Google Drive"]);
  await route(page, { [UC]: download(Buffer.from("Tide table\r\nHigh water 06:12\r\n"), "text/plain; charset=utf-8", "tides.txt") });
  assert.deepEqual(await add(page, DRIVE, true), { kind: "file", format: null, title: "tides.txt", site: "Google Drive", url: DRIVE, text: "Tide table\nHigh water 06:12", readNotes: [], via: "fetch" });
  await route(page, { [UC]: download(Buffer.from("\u0001\u0002 gauge firmware \u0000\u0000"), "application/octet-stream", "gauge.bin") });
  assert.deepEqual(await add(page, DRIVE), { error: "gauge.bin is not a file Knowledge Wizard reads." });
});

// A scanned PDF: one page that only paints a rectangle, so it has no text for PDF.js to find
test("a scanned PDF on Drive added by address is a PDF source whose pages can be chosen, and its page is not read in a tab", async t => {
  const page = await googlePanel(t, { [UC]: download(visualPdf(["0.8 0.2 0.1 rg 40 40 500 700 re f"]), "application/pdf", "scan.pdf") });
  assert.deepEqual(await page.evaluate(url => fetchSource(url, new AbortController().signal).then(s => ({ kind: s.kind, title: s.title, site: s.site, url: s.url, text: s.text, pages: s.totalPages, pdf: s.pdfBlob instanceof Blob, via: s.fetchedVia }), e => ({ error: e.message })), DRIVE),
    { kind: "pdf", title: "scan.pdf", site: "Google Drive", url: DRIVE, text: "", pages: 1, pdf: true, via: "fetch" });
  assert.deepEqual(await sent(page), [[UC, "include"]], "the Drive page itself is not asked for");
  assert.deepEqual(await page.evaluate(() => testCreatedTabs), []);
});

test("by address, the export is followed through Google's other hosts and elsewhere on the internet, hop by hop, but never into this machine or network", async t => {
  const budget = download(fixture("budget.xlsx"), TYPES.xlsx, "Budget 2026.xlsx"), served = "https://doc-0s-8c-docs.googleusercontent.com/export/budget";
  const page = await googlePanel(t, { [XLSX]: { location: served }, [served]: budget });
  assert.equal((await add(page, SHEET + "/edit")).text, "Sheets: Summary");
  assert.deepEqual(await sent(page), [[XLSX, "include"], [served, "include"]]);
  await route(page, { [XLSX]: { location: "https://files.example.net/budget.xlsx" }, "https://files.example.net/budget.xlsx": budget });
  assert.equal((await add(page, SHEET + "/edit", true)).text, "Sheets: Summary");
  assert.deepEqual(await sent(page), [[XLSX, "omit"], ["https://files.example.net/budget.xlsx", "omit"]]);
  await route(page, { [XLSX]: { location: "http://192.168.0.10/budget.xlsx" }, "http://192.168.0.10/budget.xlsx": budget });
  assert.equal(await page.evaluate(url => siteSource(url, new AbortController().signal), SHEET + "/edit"), null);
  assert.deepEqual(await sent(page), [[XLSX, "include"]]);
});

// The whole read of a tab: the adapter runs in the tab and hands the file back, and the panel reads it without asking Google itself.
// handOver(tab page, panel page, address): what the adapter gave in the tab becomes the tab's answer to the panel.
async function handOver(tab, page, url) {
  const handed = await source(tab, url);
  await page.evaluate(([url, handed]) => { testTabs[0].url = url; chrome.scripting.executeScript = async () => [{ result: handed }]; }, [url, handed]);
}

test("Summarize on a Google Sheet reads the workbook the tab exported, its card says so as for the Sheet added by address, and the panel asks Google only for that one", async t => {
  const tab = await openSites(t);
  await serve(tab, { [XLSX]: download(fixture("budget.xlsx"), TYPES.xlsx, "Budget 2026.xlsx") });
  const page = await googlePanel(t, { [XLSX]: download(fixture("budget.xlsx"), TYPES.xlsx, "Budget 2026.xlsx") });
  await handOver(tab, page, SHEET + "/edit#gid=12");
  assert.deepEqual(await summarize(page),
    { kind: "spreadsheet", format: "gsheets", title: "Budget 2026", site: "Google Sheets", url: SHEET + "/edit#gid=12", text: "Sheets: Summary", readNotes: [...SHEETS_NOTES, "1 sheet"], via: "tab" });
  assert.deepEqual(await sent(page), []);
  // the same Sheet as two sources, from its tab and by its address: both cards carry the same line of what was read
  await page.evaluate(async url => { await addTabSources([testTabs[0]]); await addAddresses(url); await runWorkspace(); }, SHEET + "/edit");
  const cards = await page.locator(".source-card .source-status").evaluateAll(cards => cards.map(c => [c.dataset.status, [...c.querySelectorAll(".hint")].map(p => p.textContent)]));
  assert.deepEqual(cards, [["ready", ["Google Sheets · exported as Excel · 1 sheet"]], ["ready", ["Downloaded from its address", "Google Sheets · exported as Excel · 1 sheet"]]]);
  assert.deepEqual(await sent(page), [[XLSX, "include"]], "only the read by address asks Google");
});

test("Summarize on a Drive PDF reads the PDF the tab downloaded, with its pages for PDF pages", async t => {
  const tab = await openSites(t);
  await serve(tab, { [UC]: download(TIDES_PDF, "application/pdf", "tides.pdf") });
  const page = await googlePanel(t, {});
  await handOver(tab, page, DRIVE);
  assert.deepEqual(await summarize(page), { kind: "pdf", format: null, title: "tides.pdf", site: "Google Drive", url: DRIVE, text: "High water 06:12", readNotes: [], via: "tab" });
  assert.equal(await page.evaluate(() => extract("auto", 1).then(s => s.pdfBlob instanceof Blob && s.totalPages)), 1);
  assert.deepEqual(await sent(page), []);
});

test("a message from the site in the tab stops the read with it, and the page of the editor is not read in its place", async t => {
  const page = await googlePanel(t, {}), editor = "File Edit View Insert Format Data Tools Extensions Help ".repeat(10);
  for (const [url, error] of [[DRIVE, CONFIRM_MESSAGE], [SHEET + "/edit", "docs.google.com answered 403"]]) {
    await page.evaluate(([url, error, editor]) => {
      testTabs[0].url = url; window.ran = [];
      chrome.scripting.executeScript = async ({ func }) => { ran.push(func.name); return [{ result: func.name === "injSite" ? { error } : { kind: "article", url, title: "Budget 2026", text: editor } }]; };
    }, [url, error, editor]);
    assert.deepEqual(await summarize(page), { error }, url);
    assert.deepEqual(await page.evaluate(() => ran), ["injSite"]);
  }
  // a site that gives nothing (its adapter failed in the tab): the page is read, and a read that holds the editor's menus says why instead
  await page.evaluate(([url, editor]) => {
    testTabs[0].url = url; window.ran = [];
    chrome.scripting.executeScript = async ({ func }) => { ran.push(func.name); return [{ result: func.name === "injSite" ? {} : { kind: "article", url, title: "Budget 2026", text: editor } }]; };
  }, [SHEET + "/edit", editor]);
  assert.deepEqual(await summarize(page), { error: sheetUnread("its page shows only the editor's menus") });
  assert.deepEqual(await page.evaluate(() => ran), ["injSite", "injPage"]);
});

// The editor's page of a Sheet, whose grid is drawn in a canvas (tests/fixtures/pages/gsheet-editor.html), and of a deck, whose slides are
// drawn in SVG (gslides-editor.html), each in its own tab, its export answered by a page in its place (docs.google.com's here, which the
// tab may read). DECK_TEXT is that deck's slides as its filmstrip draws them, written out by hand: a thumbnail a slide, a paragraph its runs.
const IN_PLACE = { body: "<!doctype html><title>Google Sheets: Sign-in</title><p>Sign in to continue to Google Sheets</p>", headers: HTML }, IN_PLACE_WHY = "docs.google.com answered with a page in place of the file";
const DECK_TEXT = "## Slide 1\n\nFootbridge works\n\nLarch Lane, week 14\n\n## Slide 2\n\nWhere each part stands\n\nDeck: the new planks are in place.\n\n" +
  "Cables: the two corroded cables are replaced by 19 December.";
const DECK_PAGE_NOTES = ["Google Slides", `read from its page, not the file (${IN_PLACE_WHY})`, "2 slides"];
const EDITOR_WORDS = ["Search the menus", "Paint format"]; // the editor's own words, in both pages, which never reach the model
const modelSaw = (page, words = EDITOR_WORDS) => page.evaluate(words => testRequests.some(r => words.some(word => JSON.stringify(r.body.messages).includes(word))), words);
const editorPage = file => ({ body: readFileSync(resolve(__dirname, "../fixtures/pages", file), "utf8"), headers: HTML });

test("Summarize, or a tab source, on a Google Sheet its tab gets no file of fails with why, and the editor's menus never reach the model", async t => {
  const address = SHEET + "/edit#gid=0", tab = await googleTab(t, address, { [XLSX]: IN_PLACE }, "gsheet-editor.html"), page = await bridgedPanel(t, tab, address);
  assert.deepEqual(await summarize(page), { error: sheetUnread(IN_PLACE_WHY) });
  // beside another source in a workspace: that one is summarized, and the Sheet's card says why
  await page.evaluate(async () => { await addTabSources([testTabs[0], testTabs[1]]); await runWorkspace(); });
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.ref, s.status, s.error])), [["S1", "error", sheetUnread(IN_PLACE_WHY)], ["S2", "ready", ""]]);
  assert.equal(await modelSaw(page, [...EDITOR_WORDS, "Department"]), false);
});

test("Summarize, a tab source or a capture of a Google Slides deck its tab gets no file of reads the slides its page draws, and says they came from the page", async t => {
  const address = DECK + "/edit#slide=id.p", tab = await googleTab(t, address, { [PPTX]: IN_PLACE }, "gslides-editor.html"), page = await bridgedPanel(t, tab, address);
  assert.deepEqual(await summarize(page), { kind: "article", format: null, title: "Footbridge works - Google Slides", site: "Google Slides", url: address, text: DECK_TEXT, readNotes: DECK_PAGE_NOTES, via: "tab" });
  assert.deepEqual(await page.evaluate(() => capturePage(1, new AbortController().signal).then(c => [c.kind, c.text, c.readNotes])), ["capture", DECK_TEXT, DECK_PAGE_NOTES]);
  await page.evaluate(async () => { await addTabSources([testTabs[0]]); await runWorkspace(); });
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.status, s.text, s.readNotes])), [["ready", DECK_TEXT, DECK_PAGE_NOTES]]);
  assert.deepEqual([await modelSaw(page), await modelSaw(page, ["Where each part stands"])], [false, true], "the slides reach the model, the editor's words do not");
});

test("a Google Sheet or deck added by address that the panel gets no file of is read in a tab, its editor's page never downloaded, and research and digests skip it", async t => {
  for (const [address, file, routes, read] of [[SHEET + "/edit", "gsheet-editor.html", { [XLSX]: IN_PLACE }, { error: sheetUnread(IN_PLACE_WHY) }],
    [DECK + "/edit", "gslides-editor.html", { [PPTX]: IN_PLACE }, { kind: "article", format: null, title: "Footbridge works - Google Slides", site: "Google Slides", url: DECK + "/edit", text: DECK_TEXT, readNotes: DECK_PAGE_NOTES, via: "background-tab" }]]) {
    const tab = await googleTab(t, address, routes, file), page = await bridgedPanel(t, tab, address, { ...routes, [address]: editorPage(file) });
    assert.deepEqual(await add(page, address), read, address);
    assert.deepEqual(await sent(page), [[Object.keys(routes)[0], "include"]], "the editor's page is not downloaded");
    assert.deepEqual(await page.evaluate(() => [testCreatedTabs, testRemovedTabs]), [[address], [99]], "a tab is opened for it, and closed");
    await route(page, { ...routes, [address]: editorPage(file) });
    assert.deepEqual(await add(page, address, true), { error: "the page shows its text only in a browser tab, which is opened only for an address you add yourself" });
    assert.deepEqual(await sent(page), [[Object.keys(routes)[0], "omit"]]);
  }
});

// An export Google sends on to its sign-in page: in the tab the redirect is one the page may not read (the harness stands it in so), so
// the tab leaves the file to the panel, whose download follows it hop by hop to the sign-in page. That page is no file: the read says
// why, as when the page comes in the file's place, and does not call the Sheet "not a file Knowledge Wizard reads".
test("an export sent on to Google's sign-in page says why the file could not be read", async t => {
  const SIGN_IN = "https://accounts.google.com/ServiceLogin?continue=x", SIGN_IN_PAGE = { body: "<!doctype html><title>Sign in - Google Accounts</title><h1>Sign in</h1>", headers: HTML };
  for (const [address, exported, file, unread] of [[SHEET + "/edit", XLSX, "gsheet-editor.html", sheetUnread], [DECK + "/edit", PPTX, "gslides-editor.html", deckUnread]]) {
    const tab = await googleTab(t, address, { [exported]: { location: SIGN_IN } }, file), page = await bridgedPanel(t, tab, address, { [exported]: { location: SIGN_IN }, [SIGN_IN]: SIGN_IN_PAGE });
    assert.deepEqual(await summarize(page), { error: unread("accounts.google.com answered with a page in place of the file") }, address);
  }
});

// The tab hands back a file it got without a name as a data: address, which holds the file's bytes: about 5 MB of CSV rows here, whose
// base64 has no "/" in it
test("a file the tab hands back without a name is named after its site, not after the bytes of its data: address", async t => {
  const page = await googlePanel(t, {});
  const read = await page.evaluate(async () => {
    OFFICE_READERS.csv = async doc => ({ kind: "spreadsheet", text: doc.name.length > 100 ? `a name of ${doc.name.length} characters` : doc.name });
    const fileUrl = await new Promise(resolve => Object.assign(new FileReader(), { onload: e => resolve(e.target.result) }).readAsDataURL(new Blob(["abcdefghi,x\n".repeat(436907)], { type: "text/csv" })));
    testTabs[0].url = "https://docs.google.com/spreadsheets/d/1BudgetSheet_x-9/edit";
    chrome.scripting.executeScript = async () => [{ result: { fileUrl, format: "gsheets", site: "Google Sheets", readNotes: ["Google Sheets", "exported as Excel"] } }];
    return { size: fileUrl.length, text: (await extract("auto", 1)).text };
  });
  assert.ok(read.size > 6e6, "the data: address is over 6 million characters");
  assert.equal(read.text, "Google Sheets");
});
