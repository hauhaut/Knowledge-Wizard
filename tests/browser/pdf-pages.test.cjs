// Sources → PDF pages (pdf-vision.js openPdfPages) on a PDF whose file the storage cleanup removed: the cleanup keeps a workspace's text
// ("Their text, summaries and answers stay") and drops its files, so the PDF is downloaded again from its address, or the panel says
// plainly why it cannot be.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const harness = require("./harness.cjs");

const cleaned = url => ({ id: "p", ref: "S1", kind: "pdf", title: "Citation", url, text: "Evidence on page 1", totalPages: 16, pages: [{ number: 1, start: 0, text: "Evidence on page 1" }], status: "loaded" });
const show = (page, source) => page.evaluate(source => { workspace.id = "w"; workspace.multi = true; workspace.sources = [source]; renderWorkspace(); selectReader("sources"); }, source);

test("PDF pages on a PDF whose file was cleaned up downloads it again from its address", async t => {
  const page = await harness.openPanel(t);
  await show(page, cleaned(harness.origin + "/citation.pdf")); // the harness serves a 16-page PDF there
  await page.locator(".pdf-pages").click();
  await page.locator('#pdfThumbnails input[value="1"]').waitFor();
  assert.equal(await page.locator("#pdfPageStatus").textContent(), "Citation · pages 1–12 of 16");
  assert.equal(await page.evaluate(() => workspace.sources[0].pdfBlob.size > 0), true);
  assert.equal(await page.locator("#err").isVisible(), false);
});

// The download again sends the user's cookies where Summarize sends them for a tab at the source's address: not to the PDF a viewer page
// names on another site, nor to another site a redirect leads to; the PDF the address shows itself keeps them
test("PDF pages downloads a cleaned-up PDF with the cookies Summarize sends for a tab at that address", async t => {
  const page = await harness.openPanel(t);
  const seen = await page.evaluate(async origin => {
    const seen = [], real = window.fetch;
    window.fetch = async (url, options = {}) => {
      if (!String(url).includes(".example/")) return real(url, options);
      seen.push([String(url), options.credentials]);
      return String(url) === "https://papers.example/moved.pdf" ? new Response(null, { status: 302, headers: { location: "https://cdn.example/tides.pdf" } }) : real(origin + "/citation.pdf");
    };
    for (const url of ["https://viewer.example/web/viewer.html?file=https%3A%2F%2Fpapers.example%2Ftides.pdf", "https://papers.example/tides.pdf", "https://papers.example/moved.pdf"]) {
      const source = { id: url, ref: "S1", kind: "pdf", title: "Tides", url, text: "Evidence on page 1", status: "loaded" };
      workspace.id = "w"; workspace.multi = true; workspace.sources = [source]; renderWorkspace();
      document.getElementById("pdfThumbnails").textContent = "";
      openPdfPages(source);
      for (let i = 0; i < 100 && !document.querySelector("#pdfThumbnails img"); i++) await new Promise(r => setTimeout(r, 50));
      document.getElementById("pdfDialog").close();
      for (let i = 0; i < 100 && aborter; i++) await new Promise(r => setTimeout(r, 50));
    }
    return seen;
  }, harness.origin);
  assert.deepEqual(seen, [["https://papers.example/tides.pdf", "omit"], ["https://papers.example/tides.pdf", "include"], ["https://papers.example/moved.pdf", "include"], ["https://cdn.example/tides.pdf", "omit"]]);
});

// Summarize keeps the PDF's own address as the source's, not the page that named it. A PDF that a page on another site named was read
// without the user's cookies for its site, and stays so when PDF pages downloads it again: the source remembers how it was read.
test("a PDF that another site's page named is downloaded again without the user's cookies, as it was first read", async t => {
  const page = await harness.openPanel(t), pdf = "https://papers.example/tides.pdf";
  const got = await page.evaluate(async ([origin, pdf]) => {
    const seen = [], real = window.fetch;
    window.fetch = async (url, options = {}) => {
      if (!String(url).includes(".example/")) return real(url, options);
      seen.push([String(url), options.credentials]);
      return real(origin + "/citation.pdf");
    };
    const signal = new AbortController().signal;
    const named = await pdfExtract(pdf, "Tides", signal, "include", "https://viewer.example/web/viewer.html?file=" + encodeURIComponent(pdf));
    const own = await pdfExtract(pdf, "Tides", signal, "include", pdf);
    for (const read of [named, own]) {
      const source = { ...read, id: "p", ref: "S1", status: "loaded", pdfBlob: undefined }; // the storage cleanup removed the file
      workspace.id = "w"; workspace.multi = true; workspace.sources = [source]; renderWorkspace();
      document.getElementById("pdfThumbnails").textContent = "";
      openPdfPages(source);
      for (let i = 0; i < 100 && !document.querySelector("#pdfThumbnails img"); i++) await new Promise(r => setTimeout(r, 50));
      document.getElementById("pdfDialog").close();
      for (let i = 0; i < 100 && aborter; i++) await new Promise(r => setTimeout(r, 50));
    }
    return seen;
  }, [harness.origin, pdf]);
  assert.deepEqual(got, [[pdf, "omit"], [pdf, "include"], [pdf, "omit"], [pdf, "include"]], "read for the viewer page, read for itself, then each downloaded again as it was read");
});

test("a cleaned-up local PDF the browser cannot read says how to let it, instead of a script error", async t => {
  const page = await harness.openPanel(t);
  await show(page, cleaned("file:///C:/Reports/citation.pdf")); // a page of the test server may not read local files, as without file access
  await page.locator(".pdf-pages").click();
  await page.waitForFunction(() => !aborter && !document.getElementById("err").hidden);
  assert.match(await page.locator("#err").textContent(), /^Could not read PDF pages: could not download the PDF \(.+\) — .*Allow access to file URLs/);
});
