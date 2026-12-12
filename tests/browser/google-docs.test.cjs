// Google Docs (sites-google.js googleDoc): a document is read from its export, in its tab with the user's session and by address, each of
// its tabs on its own, and a file opened in Docs without converting it (Office editing, ?rtpof=true) from that file on Drive. The editor
// draws the document in a canvas, so its page holds only the editor's own menus, toolbar and tab outline
// (tests/fixtures/pages/gdoc-editor.html): no read, no capture of a Doc, Sheet or deck, and no library copy an earlier version saved of
// that page ends with it as the text, and a read that gets no export says why. Google's answers are recorded; nothing leaves the test server.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openSites, serve, source, download, sent, googlePanel, route, add, summarize, googleTab, bridgedPanel } = require("./sites-util.cjs");
const { calls, ask, requests, toolText } = require("./libtools-util.cjs");
const office = require("../fixtures/office/make-office.cjs");

// An invented meeting's notes as the Markdown export gives them, named in Content-Disposition as Google names an export: the ASCII name
// without its spaces, and the UTF-8 one whole (sites.test.cjs reads a Docs export of that shape)
const DOC = "https://docs.google.com/document/d/1WeeklySync_x-9", EDIT = DOC + "/edit?tab=t.0", MD = DOC + "/export?format=md", TXT = DOC + "/export?format=txt";
const NOTES = "# Weekly sync\n\nMar 18, 2026\n\n## Summary\n\nThe Larch Lane gauge readings move to the new logger by 19 December; Tamsin checks the first week of data.\n\n" +
  "## Transcript\n\n**Tamsin Quell:** The logger is in place, and the readings start on Monday.";
const EXPORT = { body: NOTES, headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": "attachment; filename=\"Weeklysync.md\"; filename*=UTF-8''Weekly%20sync.md" } };
const HTML = { "content-type": "text/html; charset=utf-8" };
// what Google answers in place of a file: a sign-in page (Google Accounts' ServiceLogin, back to the export after), and a page of Docs' own
const SIGN_IN = "https://accounts.google.com/ServiceLogin?service=wise&passive=1209600&continue=" + encodeURIComponent(MD);
const SIGN_IN_PAGE = { body: "<!doctype html><title>Google Docs: Sign-in</title><p>Sign in to continue to Google Docs</p>", headers: HTML };
const ACCESS_PAGE = { body: "<!doctype html><title>Google Docs: You need access</title><p>Request access, or switch to an account with access.</p>", headers: HTML };
const unread = why => `Google Docs gave no text of this document (${why}). Open it with an account that may download it and use Summarize, or download it as Word (.docx) and add the file.`;
const SHELL_WORDS = ["Spelling and grammar check", "Document tabs"]; // the editor's own words, which never reach a source or the model
// The editor's page as Google serves it, which lists the document's tabs, cut to the script the read looks at and made by hand:
// DOCS_modelChunk = {"chunk":[…]}, as OpenTabs' Google Docs plugin parses it (get_document_text.js), holding the text ("is") and the
// ops that name the tabs in the shape tools/sync.py of dynastyaion.github.io reads them from a Doc's page (TAB_RE, ROOT_RE, 2026-09-29):
// the first tab, t.0, made when a second one is added ("mkch"), then each tab added ("ac": its ID, its name, its place)
const PAGE = DOC + "/edit", TID = "t.6uknkm3xl1vz", tabExport = (format, id) => `${DOC}/export?format=${format}&tab=${id}`;
const editor = ops => ({ body: `<!doctype html><title>Weekly sync - Google Docs</title><script nonce="k">DOCS_modelChunk = {"chunk":[{"ty":"is","ibi":1,"s":"Weekly sync\\n"}${ops}]}; DOCS_modelChunkLoadStart = new Date().getTime();</script>`, headers: HTML });
const TABS = editor(`,{"ty":"mkch","d":[[1,"Notes"]]},{"ty":"ac","d":["${TID}",[1,"Transcript"],[0,1]]}`), ONE_TAB = editor(',{"ty":"mkch","d":[[1,"Tab 1"]]}');
// each tab's Markdown export, named as the document's is, and the two together under their names in the tab order, written out by hand
const exported = body => ({ ...EXPORT, body });
const NOTES_TAB = "# Weekly sync\n\nMar 18, 2026\n\n## Summary\n\nThe Larch Lane gauge readings move to the new logger by 19 December; Tamsin checks the first week of data.";
const TRANSCRIPT_TAB = "**Tamsin Quell:** The logger is in place, and the readings start on Monday.\n\n**Ivo Brandt:** The first week of readings goes to Tamsin on the 19th.";
const BOTH = "# Notes\n\n# Weekly sync\n\nMar 18, 2026\n\n## Summary\n\nThe Larch Lane gauge readings move to the new logger by 19 December; Tamsin checks the first week of data.\n\n" +
  "# Transcript\n\n**Tamsin Quell:** The logger is in place, and the readings start on Monday.\n\n**Ivo Brandt:** The first week of readings goes to Tamsin on the 19th.";
const TWO_TABS = { [PAGE]: TABS, [tabExport("md", "t.0")]: exported(NOTES_TAB), [tabExport("md", TID)]: exported(TRANSCRIPT_TAB) };
const PART = "only part of the document may have been read: its tabs could not be read one by one";

test("in its tab, a Google Doc whose export is refused, or answered by a page in its place, says why and leaves nothing to read", async t => {
  const page = await openSites(t);
  for (const [answer, why] of [[{ status: 403, body: "denied" }, "docs.google.com answered 403"],
    [{ url: SIGN_IN, ...SIGN_IN_PAGE }, "accounts.google.com answered with a page in place of the file"],
    [ACCESS_PAGE, "docs.google.com answered with a page in place of the file"],
    [{ fail: true }, "its export led to a page the tab may not read"]]) {
    await serve(page, { [MD]: answer, [TXT]: answer });
    assert.deepEqual(await source(page, EDIT), { error: unread(why) }, why);
    assert.deepEqual(await page.evaluate(() => fetched.map(f => f.url)), [PAGE, MD, TXT], why);
  }
  // a Markdown export answered by a page: the plain text one is the document
  await serve(page, { [PAGE]: ONE_TAB, [MD]: ACCESS_PAGE, [TXT]: { body: "\uFEFFWeekly sync\r\nThe logger is in place.\r\n", headers: { "content-type": "text/plain; charset=utf-8" } } });
  assert.deepEqual(await source(page, DOC + "/edit"), { kind: "article", url: DOC + "/edit", title: "Google Doc", site: "Google Docs", text: "Weekly sync\nThe logger is in place." });
  // a document published to the web (/d/e/…) has no export, and its page, which the server writes, is read
  await serve(page, {});
  assert.equal(await source(page, "https://docs.google.com/document/d/e/2PACX-1vT_x/pub"), null);
});

test("in its tab, each tab of a Google Doc is read from its own export, under its name in the tab order, and a Doc of one tab as before", async t => {
  const page = await openSites(t), doc = text => ({ kind: "article", url: EDIT, title: "Weekly sync", site: "Google Docs", text });
  // one tab, named (as a Doc made since tabs came is) or not: the document's export, as before
  for (const one of [ONE_TAB, editor("")]) {
    await serve(page, { [PAGE]: one, [MD]: EXPORT });
    assert.deepEqual(await source(page, EDIT), doc(NOTES));
    assert.deepEqual(await page.evaluate(() => fetched.map(f => [f.url, f.credentials])), [[PAGE, "include"], [MD, "include"]]);
  }
  await serve(page, TWO_TABS);
  assert.deepEqual(await source(page, EDIT), { ...doc(BOTH), readNotes: ["2 tabs"] });
  assert.deepEqual(await page.evaluate(() => fetched.map(f => [f.url, f.credentials])), [[PAGE, "include"], [tabExport("md", "t.0"), "include"], [tabExport("md", TID), "include"]]);
  // a tab Google gives no export of (its name escaped in the page, as JSON escapes it): the other is read, and the notes say only part of
  // the document was; the first tab refused is the document's refusal, and the other is not asked for
  const quoted = editor(`,{"ty":"mkch","d":[[1,"Notes"]]},{"ty":"ac","d":["${TID}",[1,"Q\\u0026A \\"live\\""],[0,1]]}`);
  await serve(page, { ...TWO_TABS, [PAGE]: quoted, [tabExport("md", TID)]: { status: 403 }, [tabExport("txt", TID)]: { status: 403 } });
  assert.deepEqual(await source(page, EDIT), { ...doc("# Notes\n\n" + NOTES_TAB), readNotes: ["only part of the document was read: Google Docs gave no text of the tab “Q&A \"live\"” (docs.google.com answered 403)"] });
  await serve(page, { ...TWO_TABS, [tabExport("md", "t.0")]: { status: 403 }, [tabExport("txt", "t.0")]: { status: 403 } });
  assert.deepEqual(await source(page, EDIT), { error: unread("docs.google.com answered 403") });
  assert.deepEqual(await page.evaluate(() => fetched.map(f => f.url)), [PAGE, tabExport("md", "t.0"), tabExport("txt", "t.0")]);
  // a page that lists no tabs (no model in it), or the same text for every tab: the document's export, which may hold only part of it
  for (const routes of [{ [PAGE]: ACCESS_PAGE, [MD]: EXPORT }, { [PAGE]: TABS, [tabExport("md", "t.0")]: EXPORT, [tabExport("md", TID)]: EXPORT }]) {
    await serve(page, routes);
    assert.deepEqual(await source(page, EDIT), { ...doc(NOTES), readNotes: [PART] });
  }
});

// The tab of the Doc and the panel bridged to it: sites-util.cjs googleTab (the editor's page, tests/fixtures/pages/gdoc-editor.html) and bridgedPanel
const modelSaw = page => page.evaluate(words => testRequests.some(r => words.some(word => JSON.stringify(r.body.messages).includes(word))), SHELL_WORDS);

test("Summarize on a Google Doc with tabs, open at its second, reads every tab in the tab, each under its name in the tab order", async t => {
  const tab = await googleTab(t, DOC + "/edit?tab=" + TID, TWO_TABS);
  const page = await bridgedPanel(t, tab, DOC + "/edit?tab=" + TID);
  const read = await summarize(page);
  assert.deepEqual([read.title, read.site, read.url, read.text, read.readNotes, read.via], ["Weekly sync", "Google Docs", DOC + "/edit?tab=" + TID, BOTH, ["2 tabs"], "tab"]);
  assert.deepEqual(tab.asked, [PAGE, tabExport("md", "t.0"), tabExport("md", TID)]);
});

test("a Google Doc with tabs added by address, on a second account, is read tab by tab with the session, and its page only lists the tabs", async t => {
  const U1 = "https://docs.google.com/document/u/1/d/1WeeklySync_x-9", address = U1 + "/edit?tab=t.0", md = id => `${U1}/export?format=md&tab=${id}`;
  const page = await googlePanel(t, { [U1 + "/edit"]: TABS, [md("t.0")]: exported(NOTES_TAB), [md(TID)]: exported(TRANSCRIPT_TAB) });
  assert.deepEqual(await add(page, address), { kind: "article", format: null, title: "Weekly sync", site: "Google Docs", url: address, text: BOTH, readNotes: ["2 tabs"], via: "fetch" });
  assert.deepEqual(await sent(page), [[U1 + "/edit", "include"], [md("t.0"), "include"], [md(TID), "include"]]);
});

test("Summarize, or a tab source, on a Google Doc its tab gets no export of fails with why, and the editor's menus, toolbar and tabs never reach the model", async t => {
  for (const [routes, why] of [[{ [MD]: { status: 401 }, [TXT]: { status: 401 } }, "docs.google.com answered 401 Unauthorized"],
    [{ [MD]: { location: SIGN_IN }, [TXT]: { location: SIGN_IN }, [SIGN_IN]: SIGN_IN_PAGE }, "its export led to a page the tab may not read"],
    [{ [MD]: ACCESS_PAGE, [TXT]: ACCESS_PAGE }, "docs.google.com answered with a page in place of the file"]]) {
    const tab = await googleTab(t, EDIT, routes), page = await bridgedPanel(t, tab, EDIT);
    assert.deepEqual(await summarize(page), { error: unread(why) }, why);
    // beside another source in a workspace: that one is summarized, and the Doc's card says why
    await page.evaluate(async () => { await addTabSources([testTabs[0], testTabs[1]]); await runWorkspace(); });
    assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.ref, s.status, s.error])), [["S1", "error", unread(why)], ["S2", "ready", ""]], why);
    assert.equal(await modelSaw(page), false, why);
  }
});

// A Doc of pictures alone: its Markdown export holds only the pictures, which the read leaves out, so the document's text is empty
test("a Google Doc whose export holds no text is read as empty, in its tab and by address, and the editor's page is not read in its place", async t => {
  const pictures = { [PAGE]: ONE_TAB, [MD]: exported("![][image1]\n\n[image1]: <data:image/png;base64,iVBORw0KGgo=>") };
  const tab = await googleTab(t, EDIT, pictures), page = await bridgedPanel(t, tab, EDIT, pictures);
  assert.deepEqual(await summarize(page), { kind: "article", format: null, title: "Weekly sync", site: "Google Docs", url: EDIT, text: "", readNotes: undefined, via: "tab" });
  // Summarize says there is no text, and asks the model nothing: given a title alone, a model could write a summary of its own
  await page.evaluate(() => window.summarize("auto", 1));
  assert.deepEqual(await page.evaluate(() => [document.getElementById("err").textContent, testRequests.length]), ["No readable text in this source.", 0]);
  // as a tab source and by address: no readable text, and the panel's own read is the document, with no tab opened for it
  await page.evaluate(async () => { await addTabSources([testTabs[0]]); await addAddresses("https://docs.google.com/document/d/1WeeklySync_x-9/edit?usp=sharing"); await runWorkspace(); });
  assert.deepEqual(await page.evaluate(() => [workspace.sources.map(s => [s.status, s.error]), testCreatedTabs]), [[["error", "No readable text in this source."], ["error", "No readable text in this source."]], []]);
  assert.equal(await modelSaw(page), false);
});

// Visible page + text and Capture page: the screenshot, and beside it what the editor's export gives, read as Summarize reads it
const SHOT = "the screenshot is what was read: Google gave no text of it";
test("a capture of a Google Doc, Sheet or deck carries the text its export gives, else none and says the screenshot is what was read, never the editor's menus", async t => {
  const SHEET = "https://docs.google.com/spreadsheets/d/1BudgetSheet_x-9", DECK = "https://docs.google.com/presentation/d/1Deck-x";
  const deck = { body: readFileSync(resolve(__dirname, "../fixtures/office/deck.pptx")), headers: { "content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "content-disposition": 'attachment; filename="Footbridge works.pptx"' } };
  for (const [address, routes, text, readNotes] of [[EDIT, TWO_TABS, BOTH, ["2 tabs"]], [EDIT, { [MD]: { status: 403 }, [TXT]: { status: 403 } }, "", [SHOT]],
    [SHEET + "/edit#gid=0", { [SHEET + "/export?format=xlsx"]: ACCESS_PAGE }, "", [SHOT]], [DECK + "/edit#slide=id.p", { [DECK + "/export/pptx"]: deck }, "Deck from ppt/presentation.xml", ["Google Slides", "exported as PowerPoint"]]]) {
    const tab = await googleTab(t, address, routes), page = await bridgedPanel(t, tab, address);
    const shot = await page.evaluate(() => capturePage(1, new AbortController().signal).then(c => ({ kind: c.kind, text: c.text, readNotes: c.readNotes, width: c.image.width })));
    assert.deepEqual(shot, { kind: "capture", text, readNotes, width: 2400 }, address);
  }
  // Visible page + text on the Doc whose export is refused: the model gets the screenshot, and none of the editor's words
  const tab = await googleTab(t, EDIT, { [MD]: { status: 403 }, [TXT]: { status: 403 } }), page = await bridgedPanel(t, tab, EDIT);
  await page.evaluate(() => summarize("visual", 1));
  assert.deepEqual(await page.evaluate(() => testRequests.map(r => JSON.stringify(r.body.messages).includes('"image_url"'))), [true]);
  assert.equal(await modelSaw(page), false);
});

test("a Google Doc added by address that the panel gets no export of is read in a tab, whose page asks for it, and the editor's page only lists its tabs", async t => {
  for (const [address, refused] of [[EDIT, { status: 401 }], [EDIT, { url: SIGN_IN, ...SIGN_IN_PAGE }], ["https://docs.google.com/document/u/1/d/1WeeklySync_x-9/edit?usp=sharing", { status: 401 }]]) {
    const [editPage, md, txt] = ["edit", "export?format=md", "export?format=txt"].map(end => address.replace(/edit.*/, end));
    const tab = await googleTab(t, address, { [editPage]: ONE_TAB, [md]: EXPORT });
    const page = await bridgedPanel(t, tab, address, { [editPage]: refused, [md]: refused, [txt]: refused });
    const read = await add(page, address);
    assert.deepEqual([read.kind, read.title, read.site, read.url, read.text, read.readNotes, read.via], ["article", "Weekly sync", "Google Docs", address, NOTES, undefined, "background-tab"], address);
    assert.deepEqual(await sent(page), [[editPage, "include"], [md, "include"], [txt, "include"]], "the panel asks for the tabs and the export");
    assert.deepEqual([tab.asked, await page.evaluate(() => [testCreatedTabs, testRemovedTabs])], [[editPage, md], [[address], [99]]], "the tab asks for them, and is closed");
  }
});

test("a Google Doc added by address that neither the panel nor its tab gets an export of fails with the tab's reason", async t => {
  const tab = await googleTab(t, EDIT, { [MD]: { status: 403 }, [TXT]: { status: 403 } });
  const page = await bridgedPanel(t, tab, EDIT, { [MD]: { status: 401 }, [TXT]: { status: 401 }, [EDIT]: { status: 403 } });
  assert.deepEqual(await add(page, EDIT), { error: unread("docs.google.com answered 403 Forbidden") });
  assert.deepEqual(await page.evaluate(() => [testCreatedTabs, testRemovedTabs]), [[EDIT], [99]]);
  // read when the workspace reads it, the source says the same
  await page.evaluate(async url => { await addAddresses(url); await runWorkspace(); }, EDIT);
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.status, s.error])), [["error", unread("docs.google.com answered 403 Forbidden")]]);
  assert.equal(await modelSaw(page), false);
});

test("research and digests read a Google Doc without the session: a sign-in page in its export's place is no document, and the read says why without a tab", async t => {
  const page = await googlePanel(t, { [MD]: { url: SIGN_IN, ...SIGN_IN_PAGE }, [TXT]: { url: SIGN_IN, ...SIGN_IN_PAGE } });
  assert.deepEqual(await add(page, EDIT, true), { error: unread("accounts.google.com answered with a page in place of the file") });
  assert.deepEqual(await sent(page), [[PAGE, "omit"], [MD, "omit"], [TXT, "omit"]]);
  await route(page, TWO_TABS);
  assert.equal((await add(page, EDIT, true)).text, BOTH, "a document anyone with the link may read is read, every tab of it");
  assert.deepEqual(await sent(page), [[PAGE, "omit"], [tabExport("md", "t.0"), "omit"], [tabExport("md", TID), "omit"]]);
  assert.deepEqual(await page.evaluate(() => testCreatedTabs), []);
});

// A Word file opened in Docs keeps its ID on Drive, and Drive's download of it (uc?export=download, as for a Drive file) is the file
test("a Word file opened in Docs without converting it is read from its file on Drive, in its tab and by address", async t => {
  const OFFICE = DOC + "/edit?usp=drive_link&ouid=1&rtpof=true&sd=true", UC = "https://drive.google.com/uc?export=download&id=1WeeklySync_x-9";
  const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document", memo = readFileSync(resolve(__dirname, "../fixtures/office/memo.docx"));
  const notes = ["Google Docs", "the file as uploaded to Drive"], tab = await openSites(t);
  await serve(tab, { [UC]: download(memo, DOCX, "memo.docx") });
  assert.deepEqual(await source(tab, OFFICE), { fileUrl: `data:${DOCX};base64,${memo.toString("base64")}`, title: "memo.docx", site: "Google Docs", readNotes: notes });
  await serve(tab, { [UC]: { url: "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent(UC), ...SIGN_IN_PAGE } });
  assert.deepEqual(await source(tab, OFFICE), { error: unread("Drive gave no download of the file") });
  assert.deepEqual(await tab.evaluate(() => fetched.map(f => [f.url, f.credentials])), [[UC, "include"]], "the Docs export is not asked for");
  const page = await googlePanel(t, { [UC]: download(memo, DOCX, "memo.docx") });
  assert.deepEqual(await add(page, OFFICE), { kind: "document", format: "docx", title: office.MEMO.title, site: "Google Docs", url: OFFICE, text: office.MEMO.markdown, via: "fetch",
    readNotes: [...notes, "2 comments", "4 tracked changes (text shown accepted)", "1 image not read", "1 chart not read", "numbered lists shown as bullets", "equations shown as plain text", "headers and footers skipped"] });
  assert.deepEqual(await sent(page), [[UC, "include"]]);
});

// A workspace an earlier version saved, which the library holds: the Doc as the page read of its editor gave it then (readPage on the
// fixture, where every read that got no export ended), another Doc read from its export, and a page. Returns the first.
const SHELL_NOTE = "This saved copy holds the Google editor's menus, not the document, which has to be read again from its address.";
const OTHER = "https://docs.google.com/document/d/1Handover_x-9/edit", HANDOVER = "# Gauge handover\n\nThe Larch Lane gauges pass to Ivo Brandt on 19 December.";
const LOGGER = "The logger on Larch Lane records the river level every fifteen minutes and keeps 90 days of readings.";
async function savedBefore(page) {
  const shell = await page.evaluate(() => readPage(1, false));
  assert.ok(shell.text.startsWith("Weekly sync - 2026/03/18 14:30 GMT - Notes by Gemini\n\nFile\n\nEdit\n\nView\n\nInsert\n\nFormat"), shell.text.slice(0, 120));
  await page.evaluate(async sources => { await libraryOpen(); await libraryLock(() => libraryUpdateEntry({ id: "ws-old", title: "Weekly sync", updated: Date.parse("2026-12-10T08:00:00Z"), sources })); },
    [{ id: "shell", ...shell }, { id: "doc", kind: "article", title: "Gauge handover", url: OTHER, site: "Google Docs", text: HANDOVER }, { id: "page", kind: "article", title: "Larch Lane logger", url: "https://example.test/logger", text: LOGGER }]);
  return shell;
}

test("a library copy of a Google Doc that holds its editor's menus is read again from its address when added to a workspace, and other copies are added as saved", async t => {
  const tab = await googleTab(t, EDIT, TWO_TABS), page = await bridgedPanel(t, tab, EDIT, TWO_TABS);
  await savedBefore(page);
  await page.evaluate(() => libraryAddToWorkspace("ws-old:shell"));
  assert.deepEqual(await page.evaluate(() => [workspace.sources.map(s => [s.ref, s.kind, s.status, s.url, s.text]), $("stats").textContent]), [[["S1", "article", "queued", EDIT, ""]], SHELL_NOTE]);
  await page.evaluate(async () => { await libraryAddToWorkspace("ws-old:doc"); await libraryAddToWorkspace("ws-old:page"); });
  assert.deepEqual(await page.evaluate(() => workspace.sources.slice(1).map(s => [s.ref, s.status, s.text])), [["S2", "loaded", HANDOVER], ["S3", "loaded", LOGGER]]);
  await page.evaluate(() => runWorkspace());
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.status, s.text, s.fetchedVia ?? null])), [["ready", BOTH, "fetch"], ["ready", HANDOVER, null], ["ready", LOGGER, null]]);
  assert.equal(await modelSaw(page), false);
});

test("a model's search and read of that copy, Library mode, an @ mention and Compare versions say it has to be read again or read it, and its menus never reach the model", async t => {
  const tab = await googleTab(t, EDIT, TWO_TABS), page = await bridgedPanel(t, tab, EDIT, TWO_TABS), lastUser = () => page.evaluate(() => testRequests.at(-1).body.messages.at(-1).content);
  const shell = await savedBefore(page);
  await page.evaluate(() => { workspace.sources = [{ id: "own", ref: "S1", title: "Gauge 4", url: "", kind: "file", status: "loaded", text: "Gauge 4 reads 1.2 m on 10 December." }]; renderWorkspace(); });
  await ask(page, "what did the Gemini notes say?", [calls(["search_library", { query: "Gemini notes" }]), calls(["read_library", { id: "d1", focus: "decisions" }]), "It has to be read again."]);
  const [hits, read] = toolText((await requests(page)).at(-1));
  assert.deepEqual(JSON.parse(hits), { id: "d1", title: shell.title, kind: "page", site: "Google Docs", saved: "2026-12-10", snippet: SHELL_NOTE });
  assert.equal(read, `[S2] ${shell.title} (Google Docs), saved 2026-12-10\n${SHELL_NOTE}\n(Cite as [S2].)`);
  // Library mode with a model that takes no tools: the passage sent up front says the same
  await page.evaluate(() => { libtoolsLearn(cfg.selection, false); document.querySelector('#askMode [data-mode="library"]').click(); });
  await ask(page, "what did the Gemini notes say?", ["It has to be read again."]);
  assert.ok((await lastUser()).includes(`: ${shell.title} ---\n${SHELL_NOTE}`), await lastUser());
  // an @ mention of it reads the document again from its address
  await page.evaluate(title => { document.querySelector('#askMode [data-mode="ask"]').click(); mentionTokens.set("@Gemini", { type: "library", id: "ws-old:shell", title }); }, shell.title);
  await ask(page, "@Gemini what was decided?", ["The logger moves [S4]."]);
  assert.ok((await lastUser()).includes(`: Weekly sync ---\n${BOTH}`), await lastUser());
  // Compare versions with it says why it cannot
  assert.equal(await page.evaluate(() => redlineSource("library:ws-old:shell").then(() => "", e => e.message)), SHELL_NOTE);
  assert.equal(await modelSaw(page), false);
});

test("a conversation saved then with the Doc as a tab source and as a capture, opened again, reads the Doc again from its address and keeps the capture's screenshot alone", async t => {
  const tab = await googleTab(t, EDIT, TWO_TABS), page = await bridgedPanel(t, tab, EDIT, TWO_TABS), image = { url: "data:image/png;base64,iVBORw0KGgo=", width: 2400, height: 1200 };
  await page.evaluate(async image => {
    const shell = await readPage(1, false);
    await storeHistory("put", { id: "ws-old", title: "Weekly sync", updated: Date.parse("2026-12-10T08:00:00Z"), model: "test-model", multi: true, nextRef: 3, revision: 1, turns: [], messages: [], copyLog: [], attachments: [],
      sources: [{ ...shell, id: "doc", ref: "S1", tabId: 1, status: "ready", prepared: true, summary: "Menus and a toolbar." }, { ...shell, id: "shot", ref: "S2", tabId: 1, kind: "capture", image, status: "ready" },
        { id: "log", ref: "S3", title: "Gauge 4", url: "", kind: "file", status: "loaded", text: "Gauge 4 reads 1.2 m on 10 December." }] });
    await restoreConversation("ws-old");
  }, image);
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.ref, s.kind, s.status, s.text, s.readNotes ?? null, s.image?.width ?? null])),
    [["S1", "article", "queued", "", null, null], ["S2", "capture", "ready", "", [SHOT], 2400], ["S3", "file", "loaded", "Gauge 4 reads 1.2 m on 10 December.", null, null]]);
  await ask(page, "what was decided?", ["The logger moves [S1]."]);
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].status, workspace.sources[0].text, workspace.sources[0].fetchedVia]), ["loaded", BOTH, "fetch"]);
  assert.equal(await modelSaw(page), false);
});
