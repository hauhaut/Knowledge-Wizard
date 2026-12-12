// EPUB books read from their bytes (epub.js, with office.js): the package, the reading order, chapter titles from the navigation
// document or the NCX, what each chapter hands to htmlToMarkdown, the metadata, DRM, and the hostile books. Node has no DOMParser and
// no Turndown, so the reader is given a stand-in whose "Markdown" is the markup it was handed: what these tests compare is exactly
// what Turndown would parse, which holds no address of a picture, style, script, frame or object. The Markdown itself is
// checked in tests/browser/books.test.cjs. Every expected value comes from what make-books.cjs or ebooklib was given, worked by hand
// below, or from the message the reader promises the user.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const office = require("../fixtures/office/make-office.cjs");
const books = require("../fixtures/office/make-books.cjs");

const src = require("../src.cjs"), FIXTURES = resolve(__dirname, "../fixtures/office");
// HTML's names for the characters these books use, as a browser's parser gives them (one <p> per name asked)
const NAMED = { nbsp: "\u00a0", mdash: "\u2014", rsquo: "\u2019" };
class DOMParser {
  parseFromString(html) {
    const names = [...html.matchAll(/<p>&(\w+);<\/p>/g)].map(m => m[1]);
    return { body: { children: names.map(n => ({ textContent: NAMED[n] ?? `&${n};` })) } };
  }
}

// the readers alone, with what a browser gives them and nothing that reaches a network: no fetch, no XMLHttpRequest, no Image
function reader() {
  const ctx = vm.createContext({ Blob, File, DecompressionStream, TextDecoder, TextEncoder, MessageChannel, performance, URL, console, DOMParser, htmlToMarkdown: html => html });
  for (const file of ["office.js", "sheet-digest.js", "epub.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return ctx;
}
const read = (bytes, name) => vm.runInContext("readDocumentFile", reader())(new Blob([bytes]), name).then(s => s && structuredClone(s));
const refused = (bytes, name) => read(bytes, name).then(() => "read", e => e.message);
const book = options => office.zip(books.bookParts(options));
const tiny = (title, body) => books.xhtml(title, `Text/${title}.xhtml`, books.chapter(title, body));

// What saltmarsh.epub's chapters hand to the parser, worked by hand from saltmarshParts: the body only (the head, with its title,
// stylesheets, scripts and refresh, is not read), each element without its attributes except a web link's href, a picture's alt, a
// list's start and a formula's alttext; HTML's named characters as the characters they name; empty elements as HTML writes them; a
// table's first row as header cells; drawings, objects, frames, embeds, video and sound left out with all they hold; the spaces between
// a table's rows and cells dropped, those between other elements kept; text escaped. Chapter 4's seven line breaks are those between
// the picture's paragraph and the formula's, around the six elements left out.
const HTML = [
  "<section><h1>The keeper arrives</h1><p>Mara Quell came to Cape\u00a0Fell on the supply boat in March\u2014the only passenger.</p><p>The light stood <em>ninety feet</em> above the tide, and the " +
    "<strong>old keeper</strong> met her at the jetty.<a>1</a></p><p>She wrote in her log:<br>Wind north-east, sea slight.<br>Lamp lit at dusk.</p><p>Read more about the station on " +
    '<a href="https://lights.example/cape-fell">the register of lights</a>, or turn to <a>the signals</a>.</p><aside><p>The jetty was rebuilt in 1902.</p></aside></section>',
  "<h1>Lamp and lens</h1><p>The lamp burned paraffin until 1921.</p><h2>The lens</h2><p>A first-order Fresnel lens, made in Paris:</p><ul><li>Height: 2.6 metres</li><li>Panels: 16<ol>" +
    "<li>eight bullseye panels</li><li>eight prism panels</li></ol></li><li>Weight: 6 tonnes</li></ul><table><tr><th>Year</th><th>Keeper</th></tr><tr><td>1851</td><td>Abel Quell</td></tr>" +
    '<tr><td>1902</td><td>Mara Quell</td></tr></table><p><img alt="The lens from the gallery"> <img></p>',
  "<div><h2>Winter storms</h2><p>In the winter of 1902 the sea broke the gallery glass twice.</p><blockquote><p>Glass replaced, lamp relit at 4 a.m.</p></blockquote><hr><p>By spring the station " +
    "had a new keeper\u2019s cottage.</p></div>",
  "<h1>Signals</h1>\n<p>The station signalled to passing ships with flags by day and the lamp by night.</p>\n<p><img alt=\"Signal flags drying on the gallery\"></p>\n" +
    '<p><picture><source><img alt="The lamp at night"></picture></p>' + "\n".repeat(7) + '<p><math alttext="d = 2.5 h"><mglyph></mglyph><mi>d</mi></math></p>\n<form><input></form>\n' +
    "<table><tr><th>Flag</th><th>Meaning</th></tr><tr><td>N</td><td>No</td></tr></table>\n<p>A declared entity: &amp;local; and &amp;remote;. See " +
    '<a href="http://register.remote.test/signals">the signal register</a>.</p>',
  '<p><img alt="Map of the Saltmarsh coast"></p>',
];

test("a book reads chapter by chapter in its reading order, titled from its table of contents, with its metadata", async () => {
  const source = await read(readFileSync(resolve(FIXTURES, "saltmarsh.epub")), "saltmarsh.epub");
  const pages = books.bookPages(books.SALTMARSH.chapters.map(([title], i) => [title, HTML[i]])), text = pages.map(p => p.text).join("\n\n");
  assert.equal(source.text, text);
  assert.deepEqual(source.pages, pages);
  assert.deepEqual(source.outline, pages.map((p, i) => ({ title: p.title, level: books.SALTMARSH.levels[i], page: p.number, at: p.start })));
  assert.deepEqual({ ...source, text: undefined, pages: undefined, outline: undefined }, {
    kind: "book", format: "epub", title: books.SALTMARSH.title, byline: "Ione Vashti, Corran Tull", published: "2019-04-02", modified: "2026-11-20", pageUnit: "ch", totalPages: 5,
    totalChars: text.length, readNotes: books.SALTMARSH.readNotes, text: undefined, pages: undefined, outline: undefined,
  });
  for (const absent of ["remote.test/", "src=", "style", "script", "One", "Start reading", "cover.png", "A chart of signals"])
    assert.ok(!source.text.replace("http://register.remote.test/signals", "").includes(absent), absent);
});

// EPUB 2: no navigation document, the NCX names the chapters (its nested entry and its fragment name places in them); the package at
// the root of the file and chapter files in a folder whose name has a space, written %20 in the package
test("an EPUB 2 book takes its chapter titles from its NCX", async () => {
  const source = await read(readFileSync(resolve(FIXTURES, "keepers-epub2.epub")), "keepers.epub");
  const pages = books.bookPages([["I. The first watch", "<h3>I</h3><p>The first watch began at dusk.</p>"], ["II. The relief", "<p>The relief boat came on the ninth day.</p>"]]);
  assert.deepEqual([source.text, source.pages, source.title, source.byline, source.published, source.modified, source.readNotes],
    [pages.map(p => p.text).join("\n\n"), pages, books.KEEPERS.title, "Abel Quell", "1903", undefined, ["Book", "2 chapters"]]);
});

// ebooklib writes its own way: its own package folder and ids, its own XHTML template (EPUB 3's document type, the markup indented), a
// navigation document and an NCX, a generator meta. The table of contents names each chapter by its title, which is not the heading
// inside it. The expected text is built from what the script was given.
test("a book from another writer reads the same way", async () => {
  const c = JSON.parse(readFileSync(resolve(FIXTURES, "harbour-ebooklib.json"), "utf8"));
  const source = await read(readFileSync(resolve(FIXTURES, "harbour-ebooklib.epub")), "harbour.epub");
  assert.deepEqual([source.title, source.byline, source.published, source.kind, source.pageUnit], [c.title, c.author, c.date, "book", "ch"]);
  assert.deepEqual(source.pages.map(p => p.title), c.chapters.map(ch => ch.title));
  c.chapters.forEach((ch, i) => { for (const p of ch.paragraphs) assert.ok(source.pages[i].text.includes(`<p>${p}</p>`), p); });
  assert.deepEqual(source.readNotes, ["Book", `${c.chapters.length} chapters`]);
});

// The bounds of the container hold for books; these are a book's own, each with its message or its note
test("hostile books are refused with their messages or read within their bounds", async () => {
  const opened = books.xhtml("c1", "Text/c1.xhtml", books.chapter("One", "<p>Open text.</p>"));
  // a store's DRM: a chapter encrypted with AES. Font obfuscation alone is read (saltmarsh.epub above).
  assert.equal(await refused(book({ title: "Locked", items: [opened], spine: ["c1"], encryption: books.drmKeys("OEBPS/Text/c1.xhtml") }), "locked.epub"), "locked.epub is protected by DRM, which Knowledge Wizard cannot read.");
  assert.equal(await refused(book({ title: "Fonts", items: [opened], spine: ["c1"], encryption: books.drmKeys("OEBPS/Fonts/a.ttf") }), "fonts.epub"), "read");
  // no package
  assert.equal(await refused(office.zip({ mimetype: { data: "application/epub+zip", stored: true }, "OEBPS/content.opf": "<package/>" }), "novel.epub"), "novel.epub is not a well-formed EPUB book.");
  // a chapter part of 600 MB of spaces, as the directory states it
  const bomb = await office.spaces(600, Buffer.from(books.chapter("Big", "<p>").replace("</body></html>", "")), Buffer.from("</p></body></html>"));
  assert.equal(await refused(book({ title: "Bomb", items: [{ id: "c1", href: "Text/c1.xhtml", type: "application/xhtml+xml" }], spine: ["c1"], parts: { "OEBPS/Text/c1.xhtml": { deflated: bomb } } }), "bomb.epub"),
    "bomb.epub has a part that unpacks to more than 256 MB.");

  // 2,001 chapters: the first 2,000 are read
  const many = Array.from({ length: 2001 }, (_, i) => tiny(`c${i}`, `<p>Chapter ${i}</p>`));
  const long = await read(book({ title: "Long", items: many, spine: many.map(i => i.id) }), "long.epub");
  assert.deepEqual([long.totalPages, long.pages.at(-1).text, long.readNotes], [2000, "## Chapter 2000\n\n<p>Chapter 1999</p>", ["Book", "2,000 chapters", "only the first 2,000 of 2,001 parts of the book read"]]);

  // a manifest that names one part 10,000 times, all in the spine: the part is read once
  const same = Array.from({ length: 10000 }, (_, i) => ({ id: `s${i}`, href: "Text/same.xhtml", type: "application/xhtml+xml" }));
  const once = await read(book({ title: "Same", items: same, spine: same.map(i => i.id), parts: { "OEBPS/Text/same.xhtml": books.chapter("Same", "<p>Read once.</p>") } }), "same.epub");
  assert.deepEqual([once.text, once.readNotes], ["## Chapter 1\n\n<p>Read once.</p>", ["Book", "1 chapter", "1,999 chapters listed twice, read once", "only the first 2,000 of 10,000 parts of the book read"]]);

  // spine items whose path climbs out of the book, or is an address: neither is in the file, and nothing above it is read in their stead
  const outside = await read(book({ title: "Out", items: [{ id: "up", href: "../../mimetype", type: "application/xhtml+xml" }, { id: "web", href: "https://remote.test/c.xhtml", type: "application/xhtml+xml" }, opened],
    spine: ["up", "web", "c1"] }), "out.epub");
  assert.deepEqual([outside.text, outside.readNotes], ["## Chapter 1\n\n<p>Open text.</p>", ["Book", "1 chapter", "2 chapters missing from the file"]]);

  // a document type that declares entities, each ten of the one before: the declaration is not read, so none of them grows
  const laughs = `<!DOCTYPE html [<!ENTITY lol "lol">${Array.from({ length: 9 }, (_, i) => `<!ENTITY lol${i + 1} "${`&lol${i || ""};`.repeat(10)}">`).join("")}]>`;
  const dtd = await read(book({ title: "Laughs", items: [books.xhtml("c1", "Text/c1.xhtml", books.chapter("Laughs", "<p>&lol9; &lol;</p>", { doctype: laughs }))], spine: ["c1"] }), "laughs.epub");
  assert.equal(dtd.text, "## Chapter 1\n\n<p>&amp;lol9; &amp;lol;</p>");

  // markup the scanner cannot read: one chapter is noted, the rest of the book is read
  const damaged = await read(book({ title: "Damaged", items: [tiny("bad", "<p>One</p></p></div>"), opened], spine: ["bad", "c1"] }), "damaged.epub");
  assert.deepEqual([damaged.text, damaged.readNotes], ["## Chapter 1\n\n[This chapter could not be read: its markup is damaged.]\n\n## Chapter 2\n\n<p>Open text.</p>", ["Book", "2 chapters", "1 chapter with damaged markup not read"]]);
});

// The text bound: a chapter of 8,400,000 characters of paragraphs is read to 8,000,000 and the book says so
test("a book is read to 8,000,000 characters", async () => {
  const p = `<p>${"word ".repeat(19)}word</p>`, n = Math.ceil(8400000 / p.length);
  const source = await read(book({ title: "Huge", items: [tiny("big", p.repeat(n)), tiny("after", "<p>Never read.</p>")], spine: ["big", "after"] }), "huge.epub");
  assert.ok(source.text.length <= 8000000 && source.text.length > 7900000, String(source.text.length));
  assert.ok(source.text.endsWith("</p>") && !source.text.includes("Never read"));
  assert.deepEqual(source.readNotes, ["Book", "1 chapter", "text past 8,000,000 characters not read"]);
});
