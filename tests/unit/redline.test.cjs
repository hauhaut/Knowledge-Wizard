const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { panel } = require("./loader.cjs");

const fixture = file => readFileSync(resolve(__dirname, "../fixtures/redline", file), "utf8");
const OLDER = fixture("statement-older.txt"), NEWER = fixture("statement-newer.txt");

// The changes from the older to the newer statement (the Federal Reserve's FOMC statements of 18 September and 7 November 2024,
// United States Government works in the public domain), marked by hand by reading the two texts side by side: each is the
// shortest stretch of words that differs, with the newer text's eight unchanged words on either side (fewer where another change or
// the end is nearer). The newer file breaks "securities and / agency debt" across two lines, which is no change.
const EXPECTED = [
  { old: "Job gains have slowed,", new: "Since earlier in the year, labor market conditions have generally eased,", before: "has continued to expand at a solid pace.", after: "and the unemployment rate has moved up but" },
  { old: "", new: "further", before: "moved up but remains low. Inflation has made", after: "progress toward the Committee's 2 percent objective but" },
  { old: "has gained greater confidence that inflation is moving sustainably toward 2 percent, and", new: "", before: "2 percent over the longer run. The Committee", after: "judges that the risks to achieving its employment" },
  { old: "light of the progress on inflation and the balance of risks,", new: "support of its goals,", before: "and inflation goals are roughly in balance. In", after: "the Committee decided to lower the target range" },
  { old: "1/2", new: "1/4", before: "target range for the federal funds rate by", after: "percentage point to" },
  { old: "4-3/4 to 5", new: "4-1/2 to 4-3/4", before: "percentage point to", after: "percent. The Committee will continue reducing its holdings" },
  { old: "debt.", new: "debt and agency mortgage-backed securities.", before: "reducing its holdings of Treasury securities and agency", after: "" },
];
// Words counted by hand per change, removed / added: 3/10, 0/1, 13/0, 10/3 ("of" is in both), 1/1, 2/2 ("to" is in both), 1/5
const REMOVED = 30, ADDED = 22;

function withDiff() {
  const h = panel();
  h.run(readFileSync(resolve(__dirname, "../../vendor/diff.min.js"), "utf8"));
  return h;
}
const compare = (h, older, newer) => JSON.parse(JSON.stringify(h.run(`(() => { const r = redlineDiff(${JSON.stringify(older)}, ${JSON.stringify(newer)}); return { ...r, parts: undefined }; })()`)));

test("the redline of two versions of a statement is the changes marked by hand, with the words around each", () => {
  const got = compare(withDiff(), { text: OLDER }, { text: NEWER });
  assert.deepEqual(got.changes.map(({ old, new: added, before, after }) => ({ old, new: added, before, after })), EXPECTED);
  assert.deepEqual([got.removed, got.added], [REMOVED, ADDED]);
  assert.ok(got.changes.every(c => c.page === undefined), "a text without pages has no page numbers");
});

test("the same text reflowed, or with other spacing, has no changes", () => {
  const got = compare(withDiff(), { text: OLDER }, { text: OLDER.replace(/ /g, "\n").replace(/\n\n/g, "   \t ") });
  assert.deepEqual([got.changes, got.added, got.removed], [[], 0, 0]);
});

// PDFs carry pages ({ number, start, text }, extract.js pdfParse): the newer version here has the statement's three paragraphs on
// pages 1-3, the older one has its second and third paragraph together on page 2
test("a PDF's changes name the page of the newer version they are on", () => {
  const pdf = paragraphs => { let at = 0; const pages = paragraphs.map((text, i) => { const page = { number: i + 1, start: at, text }; at += text.length + 2; return page; }); return { text: paragraphs.join("\n\n"), pages }; };
  const [o1, o2, o3] = OLDER.trim().split("\n\n"), newer = NEWER.trim().split("\n\n");
  const got = compare(withDiff(), pdf([o1, o2 + "\n\n" + o3]), pdf(newer));
  assert.deepEqual(got.changes.map(c => c.page), [1, 1, 2, 3, 3, 3, 3]);
  assert.deepEqual(got.changes.map(c => c.old), EXPECTED.map(c => c.old));
});
