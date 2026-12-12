const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");
const { openSites, serve, source } = require("./sites-util.cjs");

// tests/fixtures/api holds API responses: invented ones in the shape each site sends (Google Docs, Hacker News, Reddit) and the recorded
// GitHub answers named at their tests; tests/fixtures/pages holds pages.
const read = file => readFileSync(resolve(__dirname, "../fixtures", file), "utf8");
const json = file => JSON.parse(read(file));

const asked = page => page.evaluate(() => fetched.map(f => f.url));

test("each supported address picks its adapter and every other address none", async t => {
  const page = await openSites(t);
  const names = await page.evaluate(urls => urls.map(url => siteAdapter(url)?.name ?? null), [
    "https://docs.google.com/document/d/1hXkYhrHNKm5iG0nsjbnCdLB2KCKfKYuUPstBzCWmZzB/edit?usp=sharing", "https://docs.google.com/spreadsheets/d/abc/edit",
    "https://docs.google.com/document/u/1/d/abc/edit", "https://docs.google.com/spreadsheets/u/1/d/abc/edit#gid=12", "https://docs.google.com/presentation/d/abc/edit",
    "https://drive.google.com/file/d/abc/view?usp=sharing", "https://docs.google.com/spreadsheets/d/abc.evil/edit", "https://docs.google.com.evil.example/spreadsheets/d/abc/edit",
    "https://drive.google.com/open?id=abc",
    "https://www.reddit.com/r/testbench/comments/o0k3tz/plotkit_tlsonly_mode_needs_testers/", "https://old.reddit.com/r/testbench/comments/o0k3tz/", "https://www.reddit.com/r/testbench/",
    "https://news.ycombinator.com/item?id=33018544", "https://news.ycombinator.com/", "https://news.ycombinator.com/item?id=abc",
    "https://arxiv.org/abs/2401.04088", "https://arxiv.org/pdf/2401.04088v2.pdf", "https://arxiv.org/html/2401.04088", "https://arxiv.org/list/cs.CL/recent",
    "https://github.com/ferndale-labs/quillcut", "https://github.com/ferndale-labs/quillcut/tree/master", "https://github.com/ferndale-labs/quillcut/blob/master/package.json",
    "https://github.com/ferndale-labs/quillcut/issues/3", "https://github.com/features", "https://example.com/",
  ]);
  assert.deepEqual(names, ["googleDoc", "googleFile", "googleDoc", "googleFile", "googleFile", "googleFile", null, null, null, "redditThread", "redditThread", null, "hackerNewsItem", null, null, "arxivPaper", "arxivPaper", null, null, "githubRepo", "githubRepo", "githubFile", null, null, null]);
});

// Google Docs: export?format=md of an invented proposal document, and its txt export (with the byte order mark Google puts in front)
const DOC = "https://docs.google.com/document/d/1hXkYhrHNKm5iG0nsjbnCdLB2KCKfKYuUPstBzCWmZzB";
const exported = (format, body) => ({ [`${DOC}/export?format=${format}`]: { body, headers: { "content-disposition": `attachment; filename="AllotmentAllocationProposalProcess.${format}"; filename*=UTF-8''Allotment%20Allocation%20Proposal%20Process.${format}` } } });

test("a Google Doc is read from its Markdown export", async t => {
  const page = await openSites(t);
  await serve(page, exported("md", read("api/gdoc-go-packaging.md")));
  const doc = await source(page, DOC + "/edit?usp=sharing");
  assert.equal(doc.title, "Allotment Allocation Proposal Process");
  assert.equal(doc.site, "Google Docs");
  assert.equal(doc.kind, "article");
  assert.ok(doc.text.startsWith("# Allotment Allocation Proposal Process\n\n# Goal\n\nTo produce, have approved, and carry out a complete proposal which addresses the concern of plot allocation.\n\n# Process\n\n1. Identify neighbours"));
  assert.equal(doc.text, read("api/gdoc-go-packaging.md").replace(/\r\n/g, "\n").trim());
  assert.deepEqual(await asked(page), [DOC + "/edit", DOC + "/export?format=md"]); // its editor's page first, for the tabs it lists (google-docs.test.cjs)
});

test("a Google Doc falls back to plain text, without the byte order mark or carriage returns", async t => {
  const page = await openSites(t);
  await serve(page, { [DOC + "/export?format=md"]: { status: 403, body: "denied" }, ...exported("txt", read("api/gdoc-go-packaging.txt")) });
  const doc = await source(page, DOC + "/edit");
  assert.ok(doc.text.startsWith("Allotment Allocation Proposal Process\nGoal\nTo produce, have approved, and carry out a complete proposal"), JSON.stringify(doc.text.slice(0, 80)));
  assert.doesNotMatch(doc.text, /[\r\uFEFF]/);
  assert.equal(doc.title, "Allotment Allocation Proposal Process");
  assert.deepEqual(await asked(page), [DOC + "/edit", DOC + "/export?format=md", DOC + "/export?format=txt"]);
  // neither export: the read says why, and the editor's page, which holds none of the document, is not read (google-docs.test.cjs)
  await serve(page, {});
  assert.deepEqual(await source(page, DOC + "/edit"), { error: "Google Docs gave no text of this document (docs.google.com answered 404). Open it with an account that may download it and use Summarize, or download it as Word (.docx) and add the file." });
});

test("embedded images do not reach the text of a Google Doc", async t => {
  const page = await openSites(t);
  await serve(page, exported("md", read("api/gdoc-with-images.md")));
  const { text } = await source(page, DOC);
  assert.doesNotMatch(text, /data:image|\[image\d\]|!\[\]/);
  assert.ok(text.startsWith("**Brass Lantern synthesiser hardware notes**  \n**Written by Wren Ashdown during the development of Cadence 3**  \nVersion 2.1\n\n**Foreword**"));
  assert.ok(text.endsWith("Happy coding\\!"));
});

// Hacker News: an invented Algolia item, an "Ask HN" story with nine comments in the shape the API sends
const HN = "https://news.ycombinator.com/item?id=33018544", HN_API = "https://hn.algolia.com/api/v1/items/33018544";

test("a Hacker News item is the story followed by its comments as nested lists", async t => {
  const page = await openSites(t);
  await serve(page, { [HN_API]: { body: read("api/hn-ask-item.json") } });
  const item = await source(page, HN);
  assert.deepEqual([item.title, item.site, item.byline, item.published], ["Ask HN: Does anyone have a copy of the old Thornfield modular-synth wiki?", "Hacker News", "brindlemoss", "2022-09-21"]);
  assert.ok(item.text.startsWith("# Ask HN: Does anyone have a copy of the old Thornfield modular-synth wiki?\n\n87 points · brindlemoss · 2022-09-21\n\nHi HN folks,\n\nI was browsing Tamsin's blog \\[[http://blog.example/weblog/notes](http://blog.example/weblog/notes)\\] when I noticed the footer links out to [http://thornfield.example/](http://thornfield.example/) (last updated June 2009)."), item.text.slice(0, 500));
  assert.match(item.text, /\n\n## Comments\n\n- \*\*lanternwick\*\*: \[https:\/\/archive\.example\/web\/20120714025054\/http:\/\/thornfield\.e\.\.\.\]\(https:\/\/archive\.example\/web\/20120714025054\/http:\/\/thornfield\.example\/wiki\/index\)\n/);
  assert.match(item.text, /\n {2}- \*\*orrerycat\*\*: Wow, the old crowd documented more than I ever realised\./);
  assert.match(item.text, /\n {2}- \*\*fennelsprout\*\*: wait, they actually shipped the whole editor in the browser\?! How delightfully odd\.\n/);
  assert.match(item.text, /\n- \*\*tumbledown\*\*: Working backwards:\n\n {2}Here's a snapshot from August 2022: \[https:\/\/archive\.example\/web\/20220820224005\/http:\/\/thornfield\.e\.\.\.\]\(/);
  assert.match(item.text, /\n {2}- \*\*brindlemoss\*\*: I think that was my mistake - I kept searching under the old forum address, assuming that is where they would be mirrored\.\n\n {4}Thanks!\n/);
  assert.equal(item.text.match(/^ *- \*\*/gm).length, 9);
});

test("deleted Hacker News comments keep their replies in place, and a long thread stops at 200 comments", async t => {
  const page = await openSites(t);
  const deleted = json("api/hn-ask-item.json");
  Object.assign(deleted.children[0], { author: null, text: null });
  await serve(page, { [HN_API]: { body: JSON.stringify(deleted) } });
  assert.match((await source(page, HN)).text, /\n- \*\*\[deleted\]\*\*\n {2}- \*\*orrerycat\*\*: Wow, the old crowd/);
  const long = json("api/hn-ask-item.json");
  long.children = Array.from({ length: 300 }, (_, i) => ({ ...long.children[3], id: i, author: "user" + i, children: i ? [] : long.children[0].children }));
  await serve(page, { [HN_API]: { body: JSON.stringify(long) } });
  const { text } = await source(page, HN);
  assert.equal(text.match(/^- \*\*/gm).length, 200 - 3, "the replies of user0 count too");
  assert.ok(text.includes("- **user196**") && !text.includes("- **user197**"));
  assert.ok(text.endsWith("\n\n103 more comments are not shown."));
  await serve(page, {});
  assert.equal(await source(page, HN), null);
});

// Reddit: two invented threads in the shape .json?raw_json=1 returns
const REDDIT = "https://www.reddit.com/r/testbench/comments/o0k3tz/plotkit_tlsonly_mode_needs_testers";
const REDDIT_JSON = REDDIT + ".json?raw_json=1&limit=200&sort=top";

test("a Reddit thread is the post followed by its comments by score", async t => {
  const page = await openSites(t);
  await serve(page, { [REDDIT_JSON]: { body: read("api/reddit-thread-small.json") } });
  const thread = await source(page, REDDIT + "/");
  assert.deepEqual([thread.title, thread.site, thread.byline, thread.published], ["[PLOTKIT] TLS-only mode needs testers", "Reddit", "ridgeline_dev", "2021-06-14"]);
  assert.ok(thread.text.startsWith("# [PLOTKIT] TLS-only mode needs testers\n\nr/testbench · u/ridgeline_dev · 14 points · 2021-06-14\n\nPlotkit client developers,\n\nI have made a Plotkit branch"));
  assert.ok(thread.text.includes("\n\n    pip install git+git://git.example/plotkit/plotkit.git@next\n\n"));
  assert.ok(thread.text.includes("\n\n## Comments\n\n- **u/quill_and_ink** (1 point): Quick question: I remember reading about an issue where the certificate store was not getting picked up from the environment variables. Does this branch have that fix? Thanks\n  - **u/ridgeline_dev** (1 point): Yes it does. That fix is also on the main branch, we just haven't cut a release for it (and we probably won't until 3.0)."));
  assert.deepEqual(await asked(page), [REDDIT_JSON]);
});

test("Reddit comments are ordered by score at every level, stubs and deleted comments are handled, and the count is capped", async t => {
  const page = await openSites(t);
  const data = json("api/reddit-thread-more-stubs.json");
  const [first] = data[1].data.children;
  const comment = (author, score, body, replies = "") => ({ kind: "t1", data: { ...first.data, author, score, body, replies } });
  data[1].data.children = [comment("low", 2, "Low comment"), first, comment("[deleted]", 40, "[deleted]"), { kind: "more", data: { count: 9, children: [] } }];
  await serve(page, { [REDDIT_JSON]: { body: JSON.stringify(data) } });
  const { text, title } = await source(page, REDDIT);
  assert.equal(title, "Please be a good 'sync' citizen of the board");
  assert.deepEqual([...text.matchAll(/^- \*\*([^*]+)\*\*/gm)].map(m => m[1]), ["u/mossback_mod", "[deleted]", "u/low"]);
  assert.deepEqual([...text.matchAll(/^ {2}- \*\*([^*]+)\*\*/gm)].map(m => m[1]), ["u/birchwood_ben", "u/gravel_path"]);
  assert.match(text, /\n- \*\*\[deleted\]\*\* \(40 points\): \[deleted\]\n/);
  assert.match(text, /\n {4}- \*\*u\/mossback_mod\*\* \(2 points\): Sure, like I ever take advice from that clip\./);
  assert.doesNotMatch(text, /\d+ more comments/);
  data[1].data.children = Array.from({ length: 260 }, (_, i) => comment("user" + i, 1000 - i, "Comment " + i));
  await serve(page, { [REDDIT_JSON]: { body: JSON.stringify(data) } });
  const capped = (await source(page, REDDIT)).text;
  assert.equal(capped.match(/^- \*\*/gm).length, 200);
  assert.ok(capped.includes("- **u/user199**") && !capped.includes("- **u/user200**"));
  assert.ok(capped.endsWith("\n\n60 more comments are not shown."));
  await serve(page, { [REDDIT_JSON]: { status: 403, body: "blocked" } });
  assert.equal(await source(page, REDDIT), null);
});

// arXiv: the LaTeXML HTML version when there is one, else the PDF
const ARXIV_HTML = "https://arxiv.org/html/2401.99999v1";

test("an arXiv paper is read from its HTML version, with equations as TeX", async t => {
  const page = await openSites(t);
  await serve(page, { [ARXIV_HTML]: { body: read("pages/arxiv-ltx.html"), headers: { "content-type": "text/html; charset=utf-8" } } });
  const paper = await source(page, "https://arxiv.org/abs/2401.99999v1");
  assert.equal(paper.title, "Sparse Mixtures Are Cheap");
  assert.equal(paper.site, "arXiv", "named as the other adapters name their site");
  assert.deepEqual(await asked(page), [ARXIV_HTML]);
  for (const want of [
    "We show that a router that selects two experts per token matches a dense model",
    /^## 1 Introduction$/m,
    "Each layer holds $n$ experts and the output for an input $x$ is the gated sum",
    "\n\n$$y=\\sum_{i=0}^{n-1}G(x)_{i}E_{i}(x)$$\n\n",
    "Here $G(x)_{i}$ is the gate value of expert $i$.",
    "| Model | Compute |\n| --- | --- |\n| Dense | 1.00 |\n| Sparse, two of eight | 0.27 |",
    "[Section 2](https://arxiv.org/html/2401.99999v1/S2.html)",
  ]) assert.ok(want instanceof RegExp ? want.test(paper.text) : paper.text.includes(want), "missing " + want + "\n" + paper.text);
  assert.doesNotMatch(paper.text, /\| --- \| --- \| --- \|/, "equation tables are not tables");
  assert.ok(!paper.text.includes("Back to the abstract") && !paper.text.includes("Accessibility"));
});

test("an arXiv paper without an HTML version is its PDF", async t => {
  const page = await openSites(t);
  await serve(page, {});
  assert.deepEqual(await source(page, "https://arxiv.org/abs/2401.04088v2"), { pdfUrl: "https://arxiv.org/pdf/2401.04088v2" });
  assert.deepEqual(await source(page, "https://arxiv.org/pdf/hep-th/9901001.pdf"), { pdfUrl: "https://arxiv.org/pdf/hep-th/9901001" });
  assert.deepEqual(await asked(page), ["https://arxiv.org/html/2401.04088v2", "https://arxiv.org/html/hep-th/9901001"]);
});

// GitHub: ferndale-labs/quillcut, an invented repository, through the API
const API = "https://api.github.com/repos/ferndale-labs/quillcut", RAW = "https://raw.githubusercontent.com/ferndale-labs/quillcut";

test("a GitHub repository is its README and its file list", async t => {
  const page = await openSites(t);
  await serve(page, { [API + "/readme"]: { body: read("api/github-readme.md") }, [API + "/git/trees/HEAD?recursive=1"]: { body: read("api/github-tree.json") } });
  const repo = await source(page, "https://github.com/ferndale-labs/quillcut");
  assert.deepEqual([repo.title, repo.site], ["ferndale-labs/quillcut", "GitHub"]);
  assert.ok(repo.text.startsWith("# ferndale-labs/quillcut\n\n# quillcut\n\nA [Quillpad](https://quillpad.example/) plugin which cuts long notes into chunks that end on sentence boundaries."));
  assert.ok(repo.text.includes("\n\n## Files\n\n- .ci.yml\n- .gitignore\n- LICENSE\n- README.md\n- config/\n- config/bundle.browser.cjs.js\n"));
  assert.ok(repo.text.endsWith("- test/\n- test/index.html\n- test/quillcut-test.js"));
  assert.equal(repo.text.split("## Files")[1].match(/^- /gm).length, 22);
  assert.deepEqual(await page.evaluate(() => fetched.map(f => f.accept)), ["application/vnd.github.raw+json", undefined]);
  await serve(page, {});
  assert.equal(await source(page, "https://github.com/ferndale-labs/quillcut"), null);
});

test("a GitHub file is its raw text in a code block, and Markdown files stay Markdown", async t => {
  const page = await openSites(t);
  await serve(page, { [RAW + "/master/package.json"]: { body: read("api/github-package.json") }, [RAW + "/feature/x/README.md"]: { body: "# Notes\n\nplain words\n" } });
  const file = await source(page, "https://github.com/ferndale-labs/quillcut/blob/master/package.json");
  assert.equal(file.title, "ferndale-labs/quillcut/package.json");
  assert.equal(file.text, "# package.json\n\nferndale-labs/quillcut @ master\n\n```json\n" + read("api/github-package.json").replace(/\r\n/g, "\n").trim() + "\n```");
  const notes = await source(page, "https://github.com/ferndale-labs/quillcut/blob/feature/x/README.md");
  assert.ok(notes.text.endsWith("\n\n# Notes\n\nplain words"), notes.text);
  assert.deepEqual(await asked(page), [RAW + "/master/package.json", RAW + "/feature/x/README.md"], "the raw address is the same whatever the branch name holds");
});

test("every request carries the caller's abort signal", async t => {
  const page = await openSites(t);
  await serve(page, { [HN_API]: { body: read("api/hn-ask-item.json") } });
  await source(page, HN);
  assert.deepEqual(await page.evaluate(() => fetched.map(f => f.signalSeen)), [true]);
});

// Issue and pull request pages are read from their own markup
const extractPage = (page, url) => page.evaluate(url => extractFromDocument(document, url), url);

test("a GitHub issue is its title, body and comments with their authors", async t => {
  const { text, title } = await extractPage(await openSites(t, "github-issue.html"), "https://github.com/ferndale-labs/leafcut/issues/318");
  const heading = "node: terminating due to uncaught exception of type RangeError: Invalid array length Abort trap: 6 · Issue #318 · ferndale-labs/leafcut";
  assert.equal(title, heading);
  assert.equal(text, `# ${heading}\n\n` + [
    "**tamsin-r**:\n\nCrash while trimming some pages. It's easy to reproduce:\n\n```js\nfetch('https://example.test/page').then(r => r.text()).then(html => new Leafcut(new JSDOM(html).window.document).run())\n```\n\nNode v20 aborts with `RangeError` and no JavaScript stack.",
    "**oakley-dev**:\n\nI mean, it's hard to see how a pure JS library could be responsible for a native crash.",
    "**tamsin-r**:\n\nYes, you are right. I dug further this afternoon and found that the crash comes from Node itself.\n\n> Still, I would like to know why it runs on Node.js v19 but crashes on v20.",
  ].join("\n\n---\n\n"));
});

test("a GitHub pull request conversation keeps authors, dates and task lists", async t => {
  const { text } = await extractPage(await openSites(t, "github-pull.html"), "https://github.com/ferndale-labs/leafcut/pull/261");
  assert.ok(text.startsWith("# Treat mark, kbd and wbr as inline content (fixes #254) by tamsin-r · Pull Request #261 · ferndale-labs/leafcut\n\n**tamsin-r** · 2026-03-04:\n\nFixes [#254](https://github.com/ferndale-labs/leafcut/issues/254).\n\nINLINE\\_ELEMS already included B and I but not MARK, KBD, or WBR, so a heading wrapped in `<mark>` was split into separate paragraphs."), text);
  assert.match(text, /^-\s+\[x\] Add the elements$/m);
  assert.match(text, /^-\s+\[ \] Update the changelog$/m);
  assert.ok(text.endsWith("\n\n---\n\n**tamsin-r** · 2026-03-19:\n\nClosing this for now. Will reopen with the tests split out."));
  assert.doesNotMatch(text, /Reviewers|Labels|requested changes|Terms/);
});

// ---------- Jupyter notebooks ----------
test("an attached notebook reaches the model as its cells in order, without the picture's data", async t => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const notebook = { metadata: { language_info: { name: "python" } }, cells: [{ cell_type: "markdown", source: "# Tide gauge readings" },
    { cell_type: "code", source: "plt.plot(levels)", outputs: [{ output_type: "display_data", data: { "image/png": png, "text/plain": "<Figure size 640x480 with 1 Axes>" } }] },
    { cell_type: "code", source: "max(levels)", outputs: [{ output_type: "execute_result", data: { "text/plain": "1.5" } }] }] };
  const page = await openPanel(t);
  await page.evaluate(() => summarize("auto"));
  await page.locator("#filePick").setInputFiles({ name: "tides.ipynb", mimeType: "application/x-ipynb+json", buffer: Buffer.from(JSON.stringify(notebook)) });
  await page.waitForFunction(() => attachments.length === 1 && !workspace.pendingAttachments);
  await page.locator("#chatInput").fill("What is the highest level?");
  await page.evaluate(() => sendFollowUp());
  const requests = await page.evaluate(() => JSON.stringify(testRequests.map(r => r.body.messages)));
  const text = "# Tide gauge readings\n\n```python\nplt.plot(levels)\n```\n\n[image output]\n\n```python\nmax(levels)\n```\n\n```output\n1.5\n```";
  assert.ok(requests.includes(JSON.stringify(text).slice(1, -1)), requests.slice(0, 600));
  assert.ok(!requests.includes(png.slice(0, 20)) && !requests.includes("Figure size"));
});
