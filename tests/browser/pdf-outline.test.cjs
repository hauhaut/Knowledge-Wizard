// A PDF's own outline (its bookmarks), read by pdfParse and resolved to page numbers. The PDFs are built here: twelve pages of ten lines of
// 57 characters, which the reader gives back as 579 characters a page with a blank line between pages, so page n starts at
// (n - 1) x 581. Their outlines are written in by hand with the titles, levels and pages expected below.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { outlinedPdf } = require("./outline-util.cjs");

const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const TEXTS = Array.from({ length: 12 }, (_, p) => Array.from({ length: 10 }, (_, i) => exactly(57, `Page ${p + 1} line ${i + 1} of the survey`)).join("\n"));
const LONG = "A heading of far more than two hundred characters ".repeat(6);

const STREAMS = TEXTS.map(text => `BT /F1 10 Tf 12 TL 40 740 Td ${text.split("\n").map(line => `(${line}) Tj T*`).join(" ")} ET`);
const OUTLINE = [
  ["Introduction", 1, [["Background", 2]]],
  ["Methods", "methods"],
  ["Results", 7, [["Tides", "tides", [["Deep", 10, [["Deeper", 10, [["Too deep", 10]]]]]]]]],
  ["Broken", "nowhere"],
  ["Missing page", "[999 0 R /Fit]"],
  ["   Spaced    title  ", 12],
  [LONG, 12],
];
const parse = (page, pdf, max) => page.evaluate(async ([bytes, max]) => {
  const { pdfBlob, ...read } = await pdfParse(new Uint8Array(bytes).buffer, new AbortController().signal, max ?? undefined);
  return read;
}, [[...pdf], max ?? null]);

test("a PDF's outline comes with its text: titles, levels and pages, at most four levels deep, entries without a page left out", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => saveCfg({ maxChars: 2000 }));
  const pdf = outlinedPdf(STREAMS, OUTLINE, { methods: 4, tides: 9 });
  // the character limit of 2,000 stops the reader in page 4, so a page past it has no place in the text: its entry is at the end of what
  // was read (579 x 4 + 3 x 2 = 2,322)
  const cut = await parse(page, pdf);
  assert.deepEqual([cut.pagesRead, cut.totalPages, cut.totalChars], [4, 12, 2322]);
  const at = n => n <= 4 ? (n - 1) * 581 : 2322;
  const expected = [["Introduction", 1, 1], ["Background", 2, 2], ["Methods", 1, 4], ["Results", 1, 7], ["Tides", 2, 9], ["Deep", 3, 10], ["Deeper", 4, 10], ["Spaced title", 1, 12], [LONG.slice(0, 200), 1, 12]];
  assert.deepEqual(cut.outline, expected.map(([title, level, n]) => ({ title, level, page: n, at: at(n) })));
  // read whole, every entry is at its page's start
  const whole = await parse(page, pdf, 100000);
  assert.deepEqual(whole.outline, expected.map(([title, level, n]) => ({ title, level, page: n, at: (n - 1) * 581 })));
  assert.equal(whole.text, TEXTS.join("\n\n"));
});

test("a PDF whose outline cannot be read is read all the same, without one; one without an outline has no field", async t => {
  const page = await openPanel(t);
  // the outline's root names a first entry that does not exist
  const broken = await parse(page, outlinedPdf(STREAMS, OUTLINE, {}, "<< /Type /Outlines /First 999 0 R /Count 3 >>"), 100000);
  assert.equal(broken.text, TEXTS.join("\n\n"));
  assert.equal(broken.outline, undefined);
  // every entry's destination is gone
  const lost = await parse(page, outlinedPdf(STREAMS, [["Nowhere", "nowhere"], ["Gone", "[999 0 R /Fit]"]], {}), 100000);
  assert.deepEqual([lost.text === TEXTS.join("\n\n"), lost.outline], [true, undefined]);
  const plain = await parse(page, outlinedPdf(STREAMS, [["Only", 1]], {}, "<< /Type /Outlines /Count 0 >>"), 100000);
  assert.deepEqual([plain.pagesRead, "outline" in plain], [12, false]);
});
