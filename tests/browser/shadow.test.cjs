// Pages that keep their text in open shadow roots (web components). The page as Readability is given it (sites.js extractFromDocument)
// and the plain text injPage falls back to show what the page shows: a root's own text and the page's nodes where its slots show them,
// each once, in reading order. Hidden content, styles and scripts in a root stay out as they do outside one, no code of the page runs, a
// closed root stays unread, and hostile shapes end at their bounds. Each expected text is written from the page's source; where the
// browser can say it too, the same page written out without shadow roots is read alongside, and its innerText is the oracle.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPage } = require("./harness.cjs");

const src = require("../src.cjs");
const SCRIPTS = ["vendor/Readability.js", "vendor/turndown.js", "vendor/turndown-plugin-gfm.js", "sites.js", "sites-google.js", "office.js", "extract.js"];

// A page whose body is `html`; `script` (its own code, such as its components) runs first, then the scripts a tab read injects
async function openShadow(t, html, script = "") {
  const page = await openPage(t, "/tests/fixtures/pages/highlight.html");
  await page.evaluate(html => { document.title = "Port authority notes"; document.body.innerHTML = html; }, html);
  if (script) await page.addScriptTag({ content: script });
  for (const file of SCRIPTS) await page.addScriptTag({ path: src(file) });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page;
}
// The text of the page Readability is given
const given = page => page.evaluate(() => {
  const real = Readability;
  let doc;
  window.Readability = class { constructor(d) { doc = d; } parse() { return null; } };
  try { extractFromDocument(document, location.href); } finally { window.Readability = real; }
  return doc.body.textContent;
});
// injPage's answer, and its answer when Readability finds no article (its plain text)
const read = page => page.evaluate(() => injPage(false, 1e6));
const fallback = page => page.evaluate(() => {
  const real = Readability;
  window.Readability = class { parse() { return null; } };
  try { return injPage(false, 1e6); } finally { window.Readability = real; }
});

// The page of the design's prototype: light text, an open root, and a node the root shows in its slot
test("the prototype page: the page Readability is given and the page's text hold its light text, its root's text and its slotted text, once each, in reading order", async t => {
  const page = await openShadow(t, '<p>light text</p><div id="host"><span slot="s">slotted text</span></div>',
    'document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = \'<p>shadow text</p><slot name="s"></slot>\';');
  assert.equal(await given(page), "light textshadow textslotted text");
  const text = await page.evaluate(() => pageText(document.body));
  // the same page without its root, as the browser shows it: the root's paragraph, then the slotted span in the host
  const shown = await page.evaluate(() => { document.body.innerHTML = "<p>light text</p><div><p>shadow text</p><span>slotted text</span></div>"; return document.body.innerText; });
  assert.equal(text, "light text\n\nshadow text\n\nslotted text");
  assert.equal(text, shown);
});

// A page of web components. gauge-card shows its name in a heading, its other children, a nested gauge-level that shows the card's
// time slot in its own "when" slot (so a node is passed through two slots, or the card's fallback is), and its "checked" slot. Hidden:
// a paragraph by class and a slotted child by ::slotted, both in the card's style; a child for a slot the card does not have; a script
// in the root, which innerHTML never runs; and a closed root.
const COMPONENTS = `
window.built = 0;
customElements.define("gauge-card", class extends HTMLElement {
  constructor() {
    super(); built++;
    this.attachShadow({ mode: "open" }).innerHTML = '<style>.internal { display: none } ::slotted(.draft) { display: none }</style>'
      + '<h3><slot name="name">Unnamed gauge</slot></h3><slot></slot>'
      + '<gauge-level><slot name="time" slot="when">a time not yet posted</slot></gauge-level>'
      + '<p class="internal">Service code 4471, for the harbour staff only.</p>'
      + '<script>document.title = "a script in a shadow root ran"</script>'
      + '<p><slot name="checked">No calibration on record.</slot></p>';
  }
});
customElements.define("gauge-level", class extends HTMLElement {
  constructor() { super(); built++; this.attachShadow({ mode: "open" }).innerHTML = '<p>High water at <slot name="when">an unknown time</slot>.</p>'; }
});
customElements.define("staff-note", class extends HTMLElement {
  constructor() { super(); built++; this.attachShadow({ mode: "closed" }).innerHTML = "<p>Closed root text for the harbour staff.</p>"; }
});`;
const INTRO = "<h1>Tide gauges on the harbour</h1><p>The harbour keeps two tide gauges, and this page lists what each of them read this morning, as the harbour office posts it.</p>";
const LARCH = "Readings are taken every six minutes and sent to the harbour office by radio.", QUAY = "The quay gauge sits in a stilling well beside the ferry ramp, out of the swell.";
const BOTH = "<p>Both gauges are checked against the benchmark on the harbour wall once a year.</p>";
const GAUGES = `<article>${INTRO}
  <gauge-card>
    <span slot="name">Larch Lane gauge</span>
    <p>${LARCH}</p>
    <p class="draft">Draft reading of 9.99 m, not yet checked.</p>
    <time slot="time">06:12</time>
    <em slot="checked">Calibrated in March 2026.</em>
    <p slot="unknown">A paragraph for a slot the card does not have, which the page never shows.</p>
  </gauge-card>
  <gauge-card>
    <span slot="name">Quay Street gauge</span>
    <p>${QUAY}</p>
  </gauge-card>
  <staff-note></staff-note>${BOTH}</article>`;
// The same page written out by hand as the browser shows it, without shadow roots
const GAUGES_SHOWN = `<article>${INTRO}
  <gauge-card><h3><span>Larch Lane gauge</span></h3><p>${LARCH}</p><gauge-level><p>High water at <time>06:12</time>.</p></gauge-level><p><em>Calibrated in March 2026.</em></p></gauge-card>
  <gauge-card><h3><span>Quay Street gauge</span></h3><p>${QUAY}</p><gauge-level><p>High water at a time not yet posted.</p></gauge-level><p>No calibration on record.</p></gauge-card>
  <staff-note></staff-note>${BOTH}</article>`;
// Readability writes the article's h1 as h2; Turndown writes ATX headings and * for emphasis (sites.js htmlToMarkdown)
const GAUGES_MARKDOWN = [
  "## Tide gauges on the harbour",
  "The harbour keeps two tide gauges, and this page lists what each of them read this morning, as the harbour office posts it.",
  "### Larch Lane gauge", LARCH, "High water at 06:12.", "*Calibrated in March 2026.*",
  "### Quay Street gauge", QUAY, "High water at a time not yet posted.", "No calibration on record.",
  "Both gauges are checked against the benchmark on the harbour wall once a year.",
].join("\n\n");
// innerText's blocks: an h1, h3 or p stands apart by a blank line from each paragraph next to it
const GAUGES_TEXT = GAUGES_MARKDOWN.replace(/^#+ |\*/gm, "");

test("a page of web components with nested roots and named slots reads as the page shows it, as Markdown and as plain text", async t => {
  const page = await openShadow(t, GAUGES, COMPONENTS), light = await openShadow(t, GAUGES_SHOWN);
  for (const [label, tab] of [["components", page], ["written out", light]]) {
    const article = await read(tab);
    assert.deepEqual([article.title, article.text], ["Port authority notes", GAUGES_MARKDOWN], label);
    assert.equal((await fallback(tab)).text, GAUGES_TEXT, label);
  }
  assert.deepEqual(await page.evaluate(() => [built, document.title]), [5, "Port authority notes"], "reading the page built no component and ran none of its scripts");
});

// The saved pages with a small root put into every paragraph, list item, cell and heading (300 at most), each showing a word, its host's
// own text through a slot, and a hidden span: the text is the browser's own innerText of the same page with each root's content written
// into a host without a root. (The pages with MathML are left out: MathML elements have no innerText, and the browser's text of them
// carries the italic letters it draws.)
test("saved pages with roots throughout read as the browser shows the same pages written out without roots", async t => {
  for (const file of ["news.html", "docs.html", "forum.html", "boilerplate.html", "github-issue.html", "github-pull.html", "links.html", "highlight.html", "injection.html", "wikipedia-markdown.html"]) {
    const page = await openPage(t, "/tests/fixtures/pages/" + file);
    await page.addScriptTag({ path: src("sites.js") });
    await page.addScriptTag({ path: src("sites-google.js") });
    const [hosts, text, shown] = await page.evaluate(() => {
      const hosts = [...document.body.querySelectorAll("p, li, td, th, h1, h2, h3, dd, blockquote, figcaption")].slice(0, 300).map((place, i) => {
        const host = place.appendChild(document.createElement("x-mark"));
        host.append(" (own text " + i + ")");
        host.attachShadow({ mode: "open" }).innerHTML = "<b>marked " + i + "</b> <slot></slot><span style='display:none'>hidden</span>";
        return host;
      });
      const text = pageText(document.body);
      hosts.forEach((host, i) => host.replaceWith(Object.assign(document.createElement("x-mark"), { innerHTML: "<b>marked " + i + "</b>  (own text " + i + ")" })));
      return [hosts.length, text, document.body.innerText];
    });
    assert.ok(hosts > 0, file);
    assert.equal(text, shown, file);
  }
});

// Each host shows its root's paragraph, then its own text through the root's slot
test("open roots past 10,000 are not read, their hosts keep their own children, and the read goes on", async t => {
  const page = await openShadow(t, "<main></main>", `
    const main = document.querySelector("main");
    for (let i = 1; i <= 10001; i++) {
      const host = main.appendChild(document.createElement("x-gauge"));
      host.textContent = "own children " + i + ". ";
      host.attachShadow({ mode: "open" }).innerHTML = "<p>Reading number " + i + " of the harbour gauges.</p><slot></slot>";
    }`);
  const clone = await given(page);
  assert.equal(clone.match(/Reading number/g).length, 10000);
  assert.ok(clone.endsWith("Reading number 10000 of the harbour gauges.own children 10000. own children 10001. "), clone.slice(-120));
  const text = await page.evaluate(() => pageText(document.body));
  assert.equal(text.match(/Reading number/g).length, 10000);
  assert.ok(text.endsWith("Reading number 10000 of the harbour gauges.\n\nown children 10000. own children 10001."), text.slice(-120));
  assert.ok((await read(page)).text.includes("Reading number 10000 of"));
});

test("a root of a million elements is not read, and neither its size nor a long chain of slots holds the read up", async t => {
  const page = await openShadow(t, '<main><p>The gauge log follows.</p><x-chain><p>Chained reading: high water at 06:12.</p></x-chain><x-log><p slot="head">Log of the Larch Lane gauge, kept by the harbour office.</p></x-log></main>', `
    // 2,000 roots each passing their host's children on through a slot to the next one inside
    let host = document.querySelector("x-chain");
    for (let i = 0; i < 2000; i++) { const next = host.attachShadow({ mode: "open" }).appendChild(document.createElement("x-chain")); next.append(document.createElement("slot")); host = next; }
    host.attachShadow({ mode: "open" }).append(document.createElement("slot"));
    document.querySelector("x-log").attachShadow({ mode: "open" }).innerHTML = '<slot name="head"></slot>' + "<i>tick </i>".repeat(1000000);`);
  const started = Date.now(), clone = await given(page), text = await page.evaluate(() => pageText(document.body)), ms = Date.now() - started;
  t.diagnostic(`the page Readability is given and the page's text in ${ms} ms`);
  for (const [label, got] of [["clone", clone], ["text", text]]) {
    assert.ok(!got.includes("tick"), label);
    assert.equal(got.match(/Log of the Larch Lane gauge/g)?.length, 1, label + ": the host keeps its own children");
    assert.equal(got.match(/Chained reading/g)?.length, 1, label + ": the chain shows its node once");
  }
  assert.ok(ms < 20000, `${ms} ms`);
});
