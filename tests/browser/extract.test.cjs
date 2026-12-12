const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPage } = require("./harness.cjs");

const root = resolve(__dirname, "../.."), src = require("../src.cjs");
const LEGACY = readFileSync(resolve(root, "tests/fixtures/legacy-injpage.txt"), "utf8");

// The extractor runs in a plain page with the same scripts the extension injects into a tab, and extract.js after what the panel
// loads before it
async function openFixture(t, file) {
  const page = await openPage(t, "/tests/fixtures/pages/" + file);
  for (const script of ["vendor/Readability.js", "vendor/turndown.js", "vendor/turndown-plugin-gfm.js", "sites.js", "sites-google.js", "office.js", "extract.js"]) await page.addScriptTag({ path: src(script) });
  await page.addScriptTag({ content: LEGACY });
  return page;
}
const extract = (page, selectionOnly = false, maxChars = 1e6) => page.evaluate(([s, m]) => injPage(s, m), [selectionOnly, maxChars]);
const legacy = (page, selectionOnly = false, maxChars = 1e6) => page.evaluate(([s, m]) => legacyInjPage(s, m), [selectionOnly, maxChars]);
const has = (text, want) => want instanceof RegExp ? want.test(text) : text.includes(want);

// Expected strings are written from the fixture pages as a reader sees them, before the extractor ran on them.
const corpus = [
  ["news.html", {
    meta: { title: "Council approves Riverside tram line, work starts in March", site: "The Daily Ledger", byline: "Maria Okafor", published: "2026-03-02" },
    present: [
      "Councillors voted 11 to 4 on Monday night to approve the Riverside tram line",
      "The line will have **fourteen stops** and is expected to carry 38,000 passengers a day by 2031, according to a [feasibility study](https://ledger.example/docs/riverside-feasibility.pdf) published in January.",
      /^## What it will cost$/m, /^## Objections from residents$/m,
      "The total budget is £412 million, of which £260 million comes from the regional transport fund.",
      /^-\s+Length: 9\.4 km$/m, /^-\s+Peak frequency: every 4 minutes$/m,
      "> “This is the first time in forty years that a new rail line has been funded in this city,” said Councillor Priya Raman.",
      "argued that the *noise assessment* was out of date",
      "Construction will be phased to keep the Albert Bridge open to traffic throughout",
    ],
    absent: ["Most read", "Mayor opens refurbished Corn Exchange", "Sign up to our morning newsletter", "Advertisement", "tramfan42", "Privacy policy", "All rights reserved", "We use cookies", "Share on Facebook", "Comments (3)", "Nobody asked us about the parking", "Subscribe"],
  }],
  ["docs.html", {
    meta: { title: "Retries · Quill HTTP docs", site: "Quill HTTP docs" },
    present: [
      /^## Options$/m, /^## Example$/m, /^### Keyboard shortcuts in the playground$/m,
      "| Option | Type | Default | Description |\n| --- | --- | --- | --- |",
      "| `limit` | number | `2` | Maximum number of retry attempts. |",
      "| `statusCodes` | number\\[\\] \\| null | `[408, 429, 503]` | Retry only on these status codes. Use `null` to retry on any error. |",
      "| `backoff` | function | *exponential* | Returns the delay in milliseconds. It receives the attempt count. |",
      "```js\nimport quill from \"quill-http\";\n\nconst api = quill.create({\n  retry: { limit: 4, methods: [\"GET\"] },\n});\n\nawait api.get(\"/users\");\n```",
      "The delay between attempts is `0.3 * 2 ** (attempt - 1)` seconds by default.",
      "Retries are disabled for requests with a streaming body.",
      "| Run the request | Ctrl+Enter |\n| --- | --- |\n| Format the body | Shift+Alt+F |",
      "| Toggle the console | Ctrl+\\` |",
    ],
    absent: ["Getting started", "On this page", "« Installation", "Timeouts »", "Streaming bodies", "Search docs", "released under the MIT licence", "API reference"],
  }],
  ["forum.html", {
    meta: { title: "Best way to pass auth headers through a reverse proxy?" },
    present: [
      "I run a small Nextcloud instance behind nginx",
      "location /grafana/ {\n    proxy_pass http://127.0.0.1:3000/;\n    proxy_set_header X-WEBAUTH-USER $remote_user;\n}",
      "$remote\\_user is only set when nginx itself performs basic authentication.",
      "Is there a supported way to ask Nextcloud who the user is before the request is proxied?",
      "Use the `auth_request` module.",
      "auth_request_set $user $upstream_http_x_user;",
      "marking this topic as resolved",
    ],
    absent: ["Quick Reply", "Similar topics", "Who is online", "Delete cookies", "Traefik forward auth with Authelia", "Board index", "Register"],
  }],
  ["boilerplate.html", {
    meta: { title: "Voltra Trek review: a heavy e-bike with an honest range", site: "GearBeat" },
    present: [
      "The Voltra Trek weighs 21.4 kg and its removable battery gives a real-world range of 78 km on mixed terrain",
      "Torque builds smoothly up to 25 km/h, and the cut-off is gentle rather than abrupt.",
      "At £1,899 the Trek is not cheap",
    ],
    absent: ["Smartphones", "Flagship phones", "Gaming laptops", "Black Friday deals", "Trending now", "Recommended for you", "Eight cargo bikes", "Follow us on", "Latest deals", "Affiliate disclosure", "Manage cookie", "Accept all", "Share on Facebook", "Join 400,000 readers"],
  }],
  // CC BY-SA snapshot of a real article; the attribution is the comment at the top of the file
  ["wikipedia-markdown.html", {
    meta: { title: "Markdown - Wikipedia", site: "Wikimedia Foundation, Inc.", published: "2005-08-09" },
    present: [
      /^\*\*Markdown\*\* is a \[lightweight markup language\]\(https:\/\/en\.wikipedia\.org\/wiki\/Lightweight_markup_language[^)]*\) for creating \[formatted text\]/m,
      ...["History", "Rise and divergence", "CommonMark", "Variants", "Examples", "Implementations", "See also", "References"].map(h => new RegExp(`^## ${h}$`, "m")),
      'Gruber created the Markdown language in 2004 with Swartz as his "sounding board".',
      "| Text using Markdown syntax | Corresponding HTML produced by a Markdown processor | Text viewed in a browser |\n| --- | --- | --- |",
      "Paragraphs are separated by a blank line.",
      "`text/markdown`",
    ],
    absent: ["Jump to content", "Main menu", "Create account", "Log in", "Donate", "[edit]", "\\[edit\\]", "Edit section", "Cookie statement", "Code of Conduct"],
  }],
];

for (const [file, { meta, present, absent }] of corpus) test(`${file} becomes Markdown without the page around it`, async t => {
  const page = await openFixture(t, file);
  const result = await extract(page);
  assert.equal(result.kind, "article");
  for (const [key, value] of Object.entries(meta)) assert.equal(result[key], value, key);
  assert.equal(result.totalChars, result.text.length);
  for (const want of present) assert.ok(has(result.text, want), "missing " + want + "\n" + result.text.slice(0, 1500));
  for (const gone of absent) assert.ok(!result.text.includes(gone), "unexpected " + gone);
});

test("markup the browser hides from readers stays out: footnote markers, permalinks, empty links, images without words", async t => {
  const { text } = await extract(await openFixture(t, "edge-cases.html"));
  assert.ok(text.includes("follow many sentences and sometimes a bracketed tag appears in the middle of a clause."));
  assert.ok(text.includes("Readers can jump to the details from here, and each heading carries a permalink."));
  assert.match(text, /^## Details$/m);
  for (const gone of ["[1]", "\\[1\\]", "note 2", "¶", "](#details)", "photo-large", "data:image"]) assert.ok(!text.includes(gone), "unexpected " + gone);
  assert.doesNotMatch(text, /\[\]\(/);
  assert.ok(text.includes("A linked decoration without alt text must not leave an empty link behind"));
  assert.ok(text.includes("[image: Latency chart]"));
});

test("math, preformatted text, tables, strikethrough and task lists convert to GitHub-flavoured Markdown", async t => {
  const { text } = await extract(await openFixture(t, "edge-cases.html"));
  assert.ok(text.includes("The identity $e^{i\\pi}+1=0$ is often quoted"));
  assert.ok(text.includes("\n\n$$\\int_0^1 x\\,dx=\\tfrac12$$\n\n"));
  assert.ok(text.includes("```\nplain preformatted text\n  with indentation\nand *stars* and _underscores_\n```"));
  assert.ok(text.includes("| Case | Cell | Note |\n| --- | --- | --- |\n| break | line one line two | the cell holds two lines |\n| pipe | a \\| b | a vertical bar in a cell |"));
  assert.ok(text.includes("| link | [reference page](https://example.test/ref) | links keep their address |"));
  assert.ok(text.includes("~old wording~"));
  assert.match(text, /^-\s+\[x\] Convert the tables$/m);
  assert.match(text, /^-\s+\[ \] Review the footnotes$/m);
});

test("elements the stylesheet lays out as blocks stay on their own lines, as innerText has them", async t => {
  const page = await openFixture(t, "dashboard.html");
  const [now, before] = [await extract(page), await legacy(page)];
  for (const tile of [
    ["Orders today", "1,284", "+4.2% vs yesterday"], ["Open tickets", "37", "6 fewer since morning"], ["Average first reply", "12 min", "target 15 min"], ["Refund rate", "1.8%", "up 0.2 points"],
    ["Warehouse backlog", "412 parcels", "oldest 19 hours"], ["Failed payments", "23", "9 retried successfully"], ["API p95 latency", "310 ms", "budget 400 ms"], ["Active couriers", "58", "4 offline"],
  ]) for (const result of [before, now]) assert.ok(result.text.includes(tile.join("\n")), tile[0] + " in " + result.text);
});

test("content the stylesheet hides is not extracted, as innerText leaves it out", async t => {
  const page = await openFixture(t, "news.html");
  assert.ok(!(await extract(page)).text.includes("Print-only tracking pixel notice"));
  assert.ok(!(await legacy(page)).text.includes("Print-only tracking pixel notice"));
});

for (const [name, outcome] of [["finds no article", "none"], ["finds 199 characters", "short"], ["throws", "throws"]]) test(`the 0.9.3 extractor answers unchanged when Readability ${name}`, async t => {
  const page = await openFixture(t, "news.html");
  await page.evaluate(outcome => {
    window.Readability = class {
      parse() {
        if (outcome === "none") return null;
        if (outcome === "short") return { title: "t", textContent: "x".repeat(199), content: document.createElement("div") };
        throw new Error("parser failure");
      }
    };
  }, outcome);
  const [now, before] = await Promise.all([extract(page), legacy(page)]);
  assert.equal(before.kind, "article");
  for (const key of ["kind", "text", "totalChars", "title", "site", "byline", "published"]) assert.equal(now[key], before[key], key);
});

test("Readability's answer is used from 200 characters", async t => {
  const page = await openFixture(t, "news.html");
  await page.evaluate(() => {
    window.Readability = class { parse() { const content = document.createElement("div"); content.innerHTML = "<p>Stub body</p>"; return { title: "t", textContent: "x".repeat(200), content }; } };
  });
  assert.equal((await extract(page)).text, "Stub body");
});

test("a page too large for Readability to parse safely goes straight to the 0.9.3 extractor", async t => {
  const page = await openFixture(t, "news.html");
  await page.evaluate(() => document.body.append(...Array.from({ length: 100001 }, () => document.createElement("i"))));
  const [now, before] = await Promise.all([extract(page), legacy(page)]);
  assert.equal(now.text, before.text);
});

test("selections are returned as plain text exactly as before", async t => {
  const page = await openFixture(t, "news.html");
  await page.evaluate(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector(".story-body")); getSelection().removeAllRanges(); getSelection().addRange(range); });
  for (const selectionOnly of [false, true]) assert.deepEqual(await extract(page, selectionOnly), await legacy(page, selectionOnly));
  assert.equal((await extract(page, true)).kind, "selection");
  await page.evaluate(() => getSelection().removeAllRanges());
  assert.deepEqual(await extract(page, true), { error: "nothing is selected on the page" });
});

test("the character limit applies to the Markdown while totalChars reports its full length", async t => {
  const page = await openFixture(t, "wikipedia-markdown.html");
  const [whole, cut] = [await extract(page), await extract(page, false, 1000)];
  assert.equal(cut.text.length, 1000);
  assert.equal(cut.text, whole.text.slice(0, 1000));
  assert.equal(cut.totalChars, whole.text.length);
  assert.ok(whole.text.length > 30000);
});

test("pages shorter than 200 characters report that nothing readable was found", async t => {
  const page = await openFixture(t, "news.html");
  await page.evaluate(() => { document.body.innerHTML = "<main><p>Meeting moved to 3pm.</p></main>"; });
  assert.deepEqual(await extract(page), { error: "could not find readable text on this page" });
  assert.deepEqual(await legacy(page), { error: "could not find readable text on this page" });
});

// extractFromDocument cuts at the limit it is given and reports the full length, as injPage does
test("extractFromDocument reports totalChars and cuts the Markdown at the limit it is given", async t => {
  const page = await openFixture(t, "wikipedia-markdown.html");
  const [whole, cut] = await page.evaluate(() => [extractFromDocument(document, location.href), extractFromDocument(document, location.href, 1000)]);
  assert.ok(whole.text.length > 30000);
  assert.equal(whole.totalChars, whole.text.length);
  assert.deepEqual([cut.text, cut.totalChars], [whole.text.slice(0, 1000), whole.text.length]);
});

// The extension injects PAGE_SCRIPTS (extract.js) into a tab that may already hold them from an earlier read
test("the scripts the extension injects into a page can be injected into it again", async t => {
  const page = await openFixture(t, "news.html");
  for (const script of ["vendor/Readability.js", "vendor/turndown.js", "vendor/turndown-plugin-gfm.js", "sites.js", "sites-google.js"]) await page.addScriptTag({ path: src(script) });
  assert.equal((await extract(page)).title, "Council approves Riverside tram line, work starts in March");
  assert.equal(await page.evaluate(() => sitePoints(2)), "2 points");
});
