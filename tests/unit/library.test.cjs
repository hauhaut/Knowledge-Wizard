// README, History: deleting a workspace removes it from the library too. A workspace is indexed a moment after each save, so a delete
// right after a save must not be undone by that update.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const LOCAL = { id: "local-1", kind: "local", name: "Local", base: "http://localhost:8000" };

test("a workspace deleted right after a save stays out of the library", async () => {
  const h = panel({ stored: { cfgVersion: 1, rememberHistory: true, followUps: "off", libraryTools: "off", connections: [LOCAL], selection: { connectionId: LOCAL.id, model: "m" }, catalogs: { [LOCAL.id]: { at: Date.now(), models: [{ id: "m" }] } } } });
  h.ctx.MiniSearch = require("../../vendor/minisearch.js");
  await h.run("init()");
  h.run("loadScript = async () => {}"); // the page's own <script> has loaded MiniSearch
  h.run('workspace = { id: "ws-del", multi: true, nextRef: 1, sources: [{ id: "s", ref: "S1", title: "Zebra kilns", url: "https://example.test/z", kind: "article", status: "loaded", text: "Zebra kiln firing notes. ".repeat(20) }] }; renderWorkspace()');
  await h.run("saveConversation()");
  // History → Delete on the open workspace (history.js renderHistory)
  await h.run('(async () => { leaveDeletedWorkspace(); await historyWrites.catch(() => {}); await storeHistory("delete", "ws-del"); await libraryForget("ws-del"); })()');
  await new Promise(resolve => setTimeout(resolve, 2000)); // past the moment the save's library update was due
  await h.run("libraryFlushing");
  const chunks = await h.run('dbRun("library", "readonly", s => s.getAll()).then(all => all.filter(c => c.workspaceId === "ws-del").map(c => c.doc))');
  assert.deepEqual(chunks, []);
});

// A copy an earlier version saved of a Google editor's address that holds the editor's own page, not the document (sites-google.js
// googleShell, which a page read in a tab is checked with too). SHELL is the text 1.5.0 read from tests/fixtures/pages/gdoc-editor.html
// in its tab; the menu bar on one line, or run together as inline boxes' text is, and
// the page Google serves without scripts are the other forms such a read could keep.
const SHELL = "Weekly sync - 2026/03/18 14:30 GMT - Notes by Gemini\n\nFile\n\nEdit\n\nView\n\nInsert\n\nFormat\n\nTools\n\nExtensions\n\nHelp\n\nSearch the menus\n\nUndo\n\nRedo\n\nPrint\n\n" +
  "Spelling and grammar check\n\nPaint format\n\n100%\n\nNormal text\n\nArial\n\nDecrease font size\n\n11\n\nIncrease font size\n\nBold\n\nItalic\n\nUnderline\n\nText color\n\nHighlight color\n\n" +
  "Insert link\n\nAdd comment\n\nInsert image\n\nAlign & indent\n\nLine & paragraph spacing\n\nChecklist\n\nBulleted list\n\nNumbered list\n\nClear formatting\n\nEditing";

test("a copy of a Google editor's address that holds the editor's menus is told from a document, and no other copy is", () => {
  const h = panel(), D = "https://docs.google.com", NOTES = "# Weekly sync\n\n## Summary\n\nThe Larch Lane gauge readings move to the new logger by 19 December.";
  for (const [url, text, shell] of [
    [`${D}/document/d/1WeeklySync_x-9/edit?tab=t.0`, SHELL, true], [`${D}/document/u/1/d/1WeeklySync_x-9`, SHELL, true],
    [`${D}/spreadsheets/d/1BudgetSheet_x-9/edit#gid=0`, "Budget 2026\nFile Edit View Insert Format Data Tools Extensions Help\nShare", true],
    [`${D}/presentation/d/1Deck-x/edit#slide=id.p`, "Footbridge worksFileEditViewInsertFormatSlideArrangeToolsExtensionsHelp", true],
    [`${D}/document/d/1WeeklySync_x-9/edit`, "JavaScript isn't enabled in your browser, so this file can't be opened. Enable and reload.", true],
    // the document, as its export gives it, also one that names the menus
    [`${D}/document/d/1WeeklySync_x-9/edit?tab=t.0`, NOTES, false],
    [`${D}/document/d/1WeeklySync_x-9/edit`, "Open the menus in turn: File, Edit, View, Insert and Format.\n\n* File\n* Edit\n* View\n* Insert\n* Format", false],
    // the same text from anywhere else: another site, and pages Google writes itself (published to the web, Drive's viewer)
    ["https://example.test/weekly-sync", SHELL, false], [`${D}/document/d/e/2PACX-1vT_x/pub`, SHELL, false], ["https://drive.google.com/file/d/1Memo_x/view", SHELL, false],
  ]) assert.equal(h.run(`googleShell(${JSON.stringify(url)}, ${JSON.stringify(text)})`), shell, `${url} ${text.slice(0, 30)}`);
});
