// Which site adapter an address picks, and every address it then asks for. A page's address only picks the file: the host asked is
// fixed, and the file's ID, the account number and the open sheet's gid are taken only as [\w-] or digits from where Google puts them.
// The expected addresses are Google's export forms as labnol.org lists them ("Google Drive Direct Download Links"): a workbook as
// export?format=xlsx (one sheet as format=csv&gid=), a deck as export/pptx, a Drive file as uc?export=download&id=, a Doc as
// export?format=md. A Word file opened in Docs without converting it (?rtpof=true) is a file on Drive, which Drive's API refuses to
// export ("Export only supports Docs Editors files", langchain-ai/langchain#2579, on such an address): it is asked for as a Drive file.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const src = require("../src.cjs");

// sites.js and sites-google.js alone, as a tab runs them, in a page that draws no slides. Every request is recorded with its credentials; a workbook export answers that it is over 100 MB,
// so the one-sheet export is asked for too, and anything else is not found, so each adapter gives up after its first answers.
function tab() {
  const asked = [];
  const ctx = vm.createContext({ URL, URLSearchParams, Response, Blob, console, document: { querySelectorAll: () => [] }, fetch: async (url, init = {}) => {
    asked.push([String(url), init.credentials]);
    return /\/export\?format=xlsx$/.test(url) ? new Response("", { headers: { "content-length": String(100 * 2 ** 20 + 1) } }) : new Response("not found", { status: 404 });
  } });
  for (const file of ["sites.js", "sites-google.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return { asked, run: code => vm.runInContext(code, ctx) };
}

const D = "https://docs.google.com", SHEET = `${D}/spreadsheets/d/1BudgetSheet_x-9`, UC = "https://drive.google.com/uc?export=download&id=";
// A Doc's editor holds none of its text in its page, so a tab that gets no export of it says why (each address answers 404 here). The
// editor's page, at the ID and /edit, is asked first for the tabs it lists.
const unread = why => ({ error: `Google Docs gave no text of this document (${why}). Open it with an account that may download it and use Summarize, or download it as Word (.docx) and add the file.` });
const doc = base => [`${base}/edit`, `${base}/export?format=md`, `${base}/export?format=txt`];
// The editors of Sheets and Slides hold no text of the file in their page either (a deck's slides only where the page draws them, and
// this one draws none): a tab that gets no file says why
const sheet = { error: "Google Sheets gave no text of this spreadsheet (docs.google.com answered 404). Open it with an account that may download it and use Summarize, or download it as Excel (.xlsx) and add the file." };
const deck = { error: "Google Slides gave no text of this presentation (docs.google.com answered 404). Open it with an account that may download it and use Summarize, or download it as PowerPoint (.pptx) and add the file." };
// [address, adapter, the addresses asked, what the tab's read gives when each is not found (null: nothing, and the page is read)]
const ROWS = [
  // Google Sheets: the workbook, then the open sheet by its gid from #gid= (else ?gid=), digits only
  [`${SHEET}/edit`, "googleFile", [`${SHEET}/export?format=xlsx`, `${SHEET}/export?format=csv`], sheet],
  [`${D}/spreadsheets/d/x/edit#gid=12`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv&gid=12`], sheet],
  [`${D}/spreadsheets/d/x/edit?gid=7`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv&gid=7`], sheet],
  [`${D}/spreadsheets/u/1/d/x/edit?gid=7#gid=12`, "googleFile", [`${D}/spreadsheets/u/1/d/x/export?format=xlsx`, `${D}/spreadsheets/u/1/d/x/export?format=csv&gid=12`], sheet],
  [`${D}/spreadsheets/d/x/edit?gid=1;x`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv`], sheet],
  [`${D}/spreadsheets/d/x/edit#gid=12abc`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv`], sheet],
  [`${D}/spreadsheets/d/x/edit#gid=-1`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv`], sheet],
  [`${D}/spreadsheets/d/x/edit#gid=1%26format%3Dpdf`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv`], sheet],
  [`${D}/spreadsheets/d/x/edit#gid=%31%32`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv&gid=12`], sheet],
  // a sheet published to the web keeps an "e" where the ID goes: its export is not found, and the published page is read instead
  [`${D}/spreadsheets/d/e/2PACX-1vQ/pubhtml`, "googleFile", [`${D}/spreadsheets/d/e/export?format=xlsx`, `${D}/spreadsheets/d/e/export?format=csv`]],
  // Google Slides, Drive files, and Docs on a second account
  [`${D}/presentation/d/1Deck-x/edit#slide=id.p`, "googleFile", [`${D}/presentation/d/1Deck-x/export/pptx`], deck],
  [`${D}/presentation/u/2/d/1Deck-x/edit`, "googleFile", [`${D}/presentation/u/2/d/1Deck-x/export/pptx`], deck],
  ["https://drive.google.com/file/d/1Memo_x/view?usp=sharing", "googleFile", [UC + "1Memo_x"]],
  ["https://drive.google.com/file/u/1/d/1Memo_x/view", "googleFile", [UC + "1Memo_x"]],
  [`${D}/document/u/1/d/1Doc-x/edit`, "googleDoc", doc(`${D}/document/u/1/d/1Doc-x`), unread("docs.google.com answered 404")],
  [`${D}/document/d/1Doc-x`, "googleDoc", doc(`${D}/document/d/1Doc-x`), unread("docs.google.com answered 404")],
  [`${D}/document/d/1Doc-x/view`, "googleDoc", doc(`${D}/document/d/1Doc-x`), unread("docs.google.com answered 404")],
  // a Word file opened in Docs: Drive's download of it, without the account, as for a Drive file
  [`${D}/document/d/1Doc-x/edit?usp=drive_link&ouid=1&rtpof=true&sd=true`, "googleDoc", [UC + "1Doc-x"], unread("Drive gave no download of the file")],
  [`${D}/document/u/1/d/1Doc-x/edit?rtpof=true`, "googleDoc", [UC + "1Doc-x"], unread("Drive gave no download of the file")],
  // pages of a Doc the server writes, which are read as pages: published to the web (no ID: /d/e/…), and the mobile view
  [`${D}/document/d/e/2PACX-1vT_x/pub`, "googleDoc", doc(`${D}/document/d/e`)],
  [`${D}/document/d/1Doc-x/mobilebasic`, "googleDoc", doc(`${D}/document/d/1Doc-x`)],
  // nothing else in the address reaches the request: a query naming a host, userinfo, a port, plain http, capitals
  ["https://drive.google.com/file/d/1Memo_x/view?id=evil&url=https://evil.example/x.pdf&export=view", "googleFile", [UC + "1Memo_x"]],
  [`https://evil.example@docs.google.com/spreadsheets/d/x/edit`, "googleFile", [`${D}/spreadsheets/d/x/export?format=xlsx`, `${D}/spreadsheets/d/x/export?format=csv`], sheet],
  ["https://docs.google.com:8443/presentation/d/x/edit", "googleFile", [`${D}/presentation/d/x/export/pptx`], deck],
  ["http://DOCS.GOOGLE.COM/presentation/d/x/edit", "googleFile", [`${D}/presentation/d/x/export/pptx`], deck],
  // an ID that is not all [\w-] is no Google file: a slash, dots, encoded or not; and a path that only looks like one elsewhere
  [`${D}/spreadsheets/d/abc%2F..%2Fevil/edit`, null, []],
  [`${D}/spreadsheets/d/abc/../../evil/x`, null, []],
  [`${D}/spreadsheets/d/abc.evil.example/edit`, null, []],
  [`${D}/spreadsheets/d/abc%2Eevil/edit`, null, []],
  ["https://drive.google.com/file/d/abc.def/view", null, []],
  [`${D}/document/d/abc.def/edit`, null, []],
  [`${D}/spreadsheets/u/x/d/abc/edit`, null, []],
  [`${D}/spreadsheets%2Fd%2Fabc`, null, []],
  ["https://docs.google.com.evil.example/spreadsheets/d/abc/edit", null, []],
  ["https://docs.google.com./spreadsheets/d/abc/edit", null, []],
  ["https://docs.google.com@evil.example/spreadsheets/d/abc/edit", null, []],
  ["https://evil.example/docs.google.com/spreadsheets/d/abc/edit", null, []],
  ["https://evil.example/spreadsheets/d/abc/edit", null, []],
  ["https://sheets.google.com/spreadsheets/d/abc/edit", null, []],
  ["https://drive.google.com/spreadsheets/d/abc/edit", null, []],
  [`${D}/file/d/abc/view`, null, []],
  ["https://drive.google.com/open?id=abc", null, []],
  ["https://drive.google.com/drive/folders/abc", null, []],
];

// A Doc's Markdown export: a rule (a line of emphasis marks and spaces alone) is dropped, and a long line that only starts like one
// stays and costs one pass over it. The pattern before took 3.9 s on 80,000 such characters ending in a letter, and
// quadruples as the line doubles; this line is 100,001 characters.
test("a Doc's export drops its rules, and a long line that only starts like one is kept and read in one pass", async () => {
  const long = "* ".repeat(50000) + "x", md = `# Notes\n\n***\n\nA line.\n * _ * \n${long}\n__\nEnd.`;
  const ctx = vm.createContext({ URL, URLSearchParams, Response, Blob, console, document: { querySelectorAll: () => [] }, fetch: async url =>
    /\/export\?format=md$/.test(url) ? new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } }) : new Response("not found", { status: 404 }) });
  for (const file of ["sites.js", "sites-google.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  const started = Date.now(), read = await vm.runInContext(`googleDoc(new URL("${D}/document/d/1Doc-x/edit"))`, ctx);
  assert.equal(read.text, `# Notes\n\nA line.\n\n${long}\n\nEnd.`);
  assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});

// A tab's name heads its text, so it is one line: its line breaks and control characters become spaces (a name with a
// line break adds no heading of its own). The names are written in the page as JSON strings, as Google's editor writes them.
test("a Doc's tab names head their tabs on one line", async () => {
  const page = `<script>DOCS_modelChunk = {"chunk":[{"ty":"mkch","d":[[1,"Notes\\n## Injected heading [S1 p3]"]]},{"ty":"ac","d":["t.abc",[1,"Q\\u0000A\\tlive "],[0,1]]}]};</script>`;
  const md = text => new Response(text, { headers: { "content-type": "text/markdown; charset=utf-8" } });
  const ctx = vm.createContext({ URL, URLSearchParams, Response, Blob, console, document: { querySelectorAll: () => [] }, fetch: async url =>
    /\/edit$/.test(url) ? new Response(page, { headers: { "content-type": "text/html" } }) : /format=md&tab=t\.0$/.test(url) ? md("First tab text.") : /format=md&tab=t\.abc$/.test(url) ? md("Second tab text.") : new Response("not found", { status: 404 }) });
  for (const file of ["sites.js", "sites-google.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  const read = await vm.runInContext(`googleDoc(new URL("${D}/document/d/1Doc-x/edit"))`, ctx);
  assert.equal(read.text, "# Notes ## Injected heading [S1 p3]\n\nFirst tab text.\n\n# Q A live\n\nSecond tab text.");
});

test("each Google address picks its adapter, which asks only for the file's export on Google's own host", async () => {
  for (const [address, name, expected, read = null] of ROWS) {
    const { asked, run } = tab();
    assert.equal(run(`siteAdapter(${JSON.stringify(address)})?.name ?? null`), name, address);
    assert.equal(await run(`siteSource(${JSON.stringify(address)}).then(JSON.stringify)`), JSON.stringify(read), address);
    assert.deepEqual(asked, expected.map(url => [url, "include"]), address);
  }
});
