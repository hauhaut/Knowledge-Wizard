// EPUB books with invented content for the book reader's tests, built with make-office.cjs's ZIP writer in the shapes book tools write:
// a package in a folder of its own, chapters with EPUB 3's and EPUB 2's document types, a navigation document beside an NCX, a cover
// that is an SVG page, obfuscated fonts, and chapters as real books have them: HTML's named characters (&nbsp;), unclosed <br> tags,
// footnotes, nested lists, a table without header cells, and a chapter that names remote resources in every way a page can. Every
// expected value in the tests comes from what is written here.
//   node tests/fixtures/office/make-books.cjs     writes saltmarsh.epub and keepers-epub2.epub next to this file
//   require("./make-books.cjs")                    the builders, for the hostile books the tests make in memory
const fs = require("node:fs"), path = require("node:path");
const { zip, esc } = require("./make-office.cjs");

const XHTML = "http://www.w3.org/1999/xhtml", OPS = "http://www.idpf.org/2007/ops", DECL = '<?xml version="1.0" encoding="UTF-8"?>\n';
const EPUB2_DOCTYPE = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">';
const container = opf => DECL + `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${opf}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
// a chapter: its body, under EPUB 3's document type unless another is given; head: more of its head; before: what precedes the root
const chapter = (title, body, { doctype = "<!DOCTYPE html>", head = "", before = "", root = "" } = {}) =>
  DECL + before + doctype + `\n<html xmlns="${XHTML}" xmlns:epub="${OPS}"${root}><head><title>${esc(title)}</title>${head}</head><body>${body}</body></html>`;
// font obfuscation of the fonts named, which is no DRM
const fontKeys = fonts => DECL + `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">` +
  fonts.map(f => `<enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><enc:CipherData><enc:CipherReference URI="${f}"/></enc:CipherData></enc:EncryptedData>`).join("") + "</encryption>";
// encryption of a chapter with AES, as a store's DRM writes it
const drmKeys = uri => DECL + `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#" xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><enc:EncryptedData>` +
  `<enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><ds:KeyInfo><ds:RetrievalMethod URI="#EK" Type="http://www.w3.org/2001/04/xmlenc#EncryptedKey"/></ds:KeyInfo>` +
  `<enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData></encryption>`;

// A book's entries. items: [{ id, href, type, properties, data }] (data: the part, written at its href beside the package); spine: the
// idrefs; toc: the NCX's id; parts: more entries; encryption: META-INF/encryption.xml
function bookParts({ opf = "OEBPS/content.opf", version = "3.0", title, creators = [], date, modified, items, spine, toc, parts = {}, encryption }) {
  const dir = opf.replace(/[^/]*$/, ""), out = { mimetype: { data: "application/epub+zip", stored: true }, "META-INF/container.xml": container(opf) };
  if (encryption) out["META-INF/encryption.xml"] = encryption;
  out[opf] = DECL + `<package xmlns="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">` +
    `<dc:identifier id="uid">urn:uuid:5c1f0e7a-0000-4000-8000-000000000001</dc:identifier><dc:title>${esc(title)}</dc:title>` + creators.map(c => `<dc:creator opf:role="aut">${esc(c)}</dc:creator>`).join("") +
    "<dc:language>en</dc:language>" + (date ? `<dc:date>${date}</dc:date>` : "") + (modified ? `<meta property="dcterms:modified">${modified}</meta>` : "") + "</metadata>" +
    `<manifest>${items.map(i => `<item id="${i.id}" href="${esc(i.href)}" media-type="${i.type}"${i.properties ? ` properties="${i.properties}"` : ""}/>`).join("")}</manifest>` +
    `<spine${toc ? ` toc="${toc}"` : ""}>${spine.map(id => `<itemref idref="${id}"/>`).join("")}</spine></package>`;
  for (const i of items) if (i.data != null) out[dir + decodeURIComponent(i.href)] = i.data;
  return Object.assign(out, parts);
}
const xhtml = (id, href, data, properties) => ({ id, href, type: "application/xhtml+xml", data, ...(properties && { properties }) });
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

// An NCX: [title, src, children]
const ncx = (title, points) => DECL + '<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd">\n' +
  `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="uid"/></head><docTitle><text>${esc(title)}</text></docTitle><navMap>` +
  (function list(ps) { return ps.map(([t, src, kids = []], i) => `<navPoint id="p${t.length}-${i}" playOrder="${i + 1}"><navLabel><text>${esc(t)}</text></navLabel><content src="${src}"/>${list(kids)}</navPoint>`).join(""); })(points) + "</navMap></ncx>";

// ---------- saltmarsh.epub: the main book ----------
const SALTMARSH = { title: "The Saltmarsh Light", creators: ["Ione Vashti", "Corran Tull"], date: "2019-04-02", modified: "2026-11-20T08:00:00Z" };

// Chapter 4 names a remote resource in every way a page can: an XML stylesheet, an external DTD and entity, xml:base and <base>,
// stylesheets, a preload, a refresh, @import, @font-face, background and style URLs, scripts, a picture with srcset and <source>, an
// object, a frame, an embed, SVG <image>, <use> and <feImage>, a video with its poster and track, a sound, a MathML glyph, a form with an
// image button, and a link. None of it may be requested.
const SIGNALS_HEAD = '<base href="http://base.remote.test/"/><link rel="stylesheet" href="http://style.remote.test/book.css"/><link rel="preload" href="http://preload.remote.test/font.woff2" as="font"/>' +
  '<meta http-equiv="refresh" content="0; url=http://refresh.remote.test/"/><style>@import url("http://style.remote.test/import.css"); @font-face { font-family: X; src: url(http://font.remote.test/x.woff); } body { background: url(http://bg.remote.test/bg.png) }</style>' +
  '<script src="http://script.remote.test/track.js"></script><script>fetch("http://beacon.remote.test/" + document.title)</script>';
const SIGNALS_BODY = '<h1>Signals</h1>\n<p style="background-image: url(http://inline.remote.test/p.png)">The station signalled to passing ships with flags by day and the lamp by night.</p>\n' +
  '<p><img src="http://img.remote.test/flags.png" srcset="http://img.remote.test/flags-2x.png 2x" alt="Signal flags drying on the gallery"/></p>\n' +
  '<p><picture><source srcset="http://img.remote.test/lamp.webp" type="image/webp"/><img src="http://img.remote.test/lamp.png" alt="The lamp at night"/></picture></p>\n' +
  '<object data="http://object.remote.test/chart.svg" type="image/svg+xml">A chart of signals</object>\n<iframe src="http://frame.remote.test/"></iframe>\n<embed src="http://embed.remote.test/x.swf"/>\n' +
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10"><image xlink:href="http://svg.remote.test/i.png" width="10" height="10"/><use href="http://svg.remote.test/s.svg#x"/><filter id="f"><feImage href="http://svg.remote.test/fe.png"/></filter></svg>\n' +
  '<video src="http://video.remote.test/v.mp4" poster="http://video.remote.test/poster.jpg"><track src="http://video.remote.test/t.vtt"/></video>\n<audio src="http://audio.remote.test/a.mp3"/>\n' +
  '<p><math xmlns="http://www.w3.org/1998/Math/MathML" alttext="d = 2.5 h"><mglyph src="http://math.remote.test/g.png"/><mi>d</mi></math></p>\n' +
  '<form action="http://form.remote.test/"><input type="image" src="http://input.remote.test/b.png" alt="Send"/></form>\n' +
  '<table background="http://table.remote.test/t.png">\n<tr>\n<th>Flag</th>\n<th>Meaning</th>\n</tr>\n<tr>\n<td>N</td>\n<td>No</td>\n</tr>\n</table>\n' +
  '<p>A declared entity: &local; and &remote;. See <a href="http://register.remote.test/signals">the signal register</a>.</p>\n';

function saltmarshParts() {
  const ch = n => `Text/ch${n}.xhtml`;
  const items = [
    { id: "cover", href: "cover.svg", type: "image/svg+xml", data: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="Images/cover.png" width="600" height="800"/></svg>' },
    xhtml("nav", "nav.xhtml", chapter("Contents", `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol><li><a href="${ch(1)}">The keeper arrives</a></li>` +
      `<li><a href="${ch(2)}">Lamp and lens</a><ol><li><a href="${ch(2)}#lens">The lens</a></li></ol></li><li><span>Part two</span><ol><li><a href="${ch(4)}">Signals</a></li><li><a href="${ch(5)}">Map of the coast</a></li></ol></li></ol></nav>` +
      `<nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="${ch(3)}">Start reading</a></li></ol></nav>`), "nav"),
    { id: "ncx", href: "toc.ncx", type: "application/x-dtbncx+xml", data: ncx(SALTMARSH.title, [["One", ch(1)], ["Two", ch(2)], ["Three", ch(3)], ["Four", ch(4)]]) },
    xhtml("c1", ch(1), chapter("The keeper arrives", '<section epub:type="chapter" id="c1"><h1>The keeper arrives</h1><p>Mara Quell came to Cape&nbsp;Fell on the supply boat in March&mdash;the only passenger.</p>' +
      '<p>The light stood <em>ninety feet</em> above the tide, and the <strong>old keeper</strong> met her at the jetty.<a epub:type="noteref" href="#n1">1</a></p>' +
      "<p>She wrote in her log:<br>Wind north-east, sea slight.<br>Lamp lit at dusk.</p>" +
      '<p>Read more about the station on <a href="https://lights.example/cape-fell">the register of lights</a>, or turn to <a href="ch4.xhtml#signals">the signals</a>.</p>' +
      '<aside epub:type="footnote" id="n1"><p>The jetty was rebuilt in 1902.</p></aside></section>', { head: '<link rel="stylesheet" type="text/css" href="../Styles/book.css"/>' })),
    xhtml("c2", ch(2), chapter("Lamp and lens", '<h1>Lamp and lens</h1><p>The lamp burned paraffin until 1921.</p><h2 id="lens">The lens</h2><p>A first-order Fresnel lens, made in Paris:</p>' +
      "<ul><li>Height: 2.6 metres</li><li>Panels: 16<ol><li>eight bullseye panels</li><li>eight prism panels</li></ol></li><li>Weight: 6 tonnes</li></ul>" +
      "<table><tr><td>Year</td><td>Keeper</td></tr><tr><td>1851</td><td>Abel Quell</td></tr><tr><td>1902</td><td>Mara Quell</td></tr></table>" +
      '<p><img src="../Images/lens.png" alt="The lens from the gallery"/> <img src="../Images/blank.png"/></p><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle r="4"/></svg>')),
    xhtml("c3", ch(3), chapter("Chapter three", '<div class="chapter"><h2 class="title">Winter storms</h2><p>In the winter of 1902 the sea broke the gallery glass twice.</p>' +
      "<blockquote><p>Glass replaced, lamp relit at 4 a.m.</p></blockquote><hr/><p>By spring the station had a new keeper&rsquo;s cottage.</p></div>", { doctype: EPUB2_DOCTYPE })),
    xhtml("c4", ch(4), chapter("Signals", SIGNALS_BODY, { head: SIGNALS_HEAD, before: '<?xml-stylesheet type="text/css" href="http://style.remote.test/pi.css"?>\n',
      doctype: '<!DOCTYPE html SYSTEM "http://dtd.remote.test/xhtml.dtd" [<!ENTITY remote SYSTEM "http://entity.remote.test/e.xml"><!ENTITY local "a declared entity">]>',
      root: ' xmlns:xlink="http://www.w3.org/1999/xlink" xml:base="http://base.remote.test/"' }), "remote-resources svg mathml scripted"),
    { id: "remote", href: "http://remote.test/extra.xhtml", type: "application/xhtml+xml" },
    xhtml("c5", ch(5), chapter("Map", '<p><img src="../Images/map.png" alt="Map of the Saltmarsh coast"/></p>')),
    { id: "css", href: "Styles/book.css", type: "text/css", data: "@font-face { font-family: Serif; src: url(../Fonts/serif.otf); } body { font-family: Serif }" },
    { id: "font", href: "Fonts/serif.otf", type: "font/otf", data: Buffer.from("obfuscated font bytes") },
    { id: "webfont", href: "http://fonts.remote.test/serif.woff2", type: "font/woff2" },
    { id: "coverimage", href: "Images/cover.png", type: "image/png", data: PNG, properties: "cover-image" },
    { id: "map", href: "Images/map.png", type: "image/png", data: PNG },
  ];
  return bookParts({ ...SALTMARSH, items, spine: ["cover", "c1", "c2", "c3", "c4", "remote", "c5"], toc: "ncx", encryption: fontKeys(["OEBPS/Fonts/serif.otf"]) });
}

// What saltmarsh.epub reads as, worked by hand from saltmarshParts and the rules of htmlToMarkdown (sites.js: Turndown with ATX
// headings, "-" bullets, "*" emphasis, its image and table rules). The spine's cover is an SVG page: counted, not read. Chapters 1, 2, 4
// and 5 take their titles from the navigation document's table of contents (its nested entry for the lens names a place in chapter 2, not
// a chapter; its "Part two" heading puts chapters 4 and 5 at level 2), not from the NCX's "One" to "Four", nor from the landmarks
// ("Start reading"); chapter 3 is in neither table and takes its first heading. &nbsp; is U+00A0, &mdash; and &rsquo; are — and ’ (the
// browser's own names); the unclosed <br> is a line break (two spaces and a new line); the note reference links into the chapter and
// stays its text, as does the link to chapter 4; the footnote stays where it is. The table's first row becomes its header. Of the
// pictures, those with a description are written as it, the one without and the two SVG drawings are counted. Chapter 4's entities
// &local; and &remote; are declared only in its document type, which is not read, so they stay as written; its object, frame and embed,
// its video and sound are counted. The remote spine item is not in the file.
const BR = "  \n"; // Turndown's line break
SALTMARSH.chapters = [
  ["The keeper arrives", `# The keeper arrives

Mara Quell came to Cape\u00a0Fell on the supply boat in March\u2014the only passenger.

The light stood *ninety feet* above the tide, and the **old keeper** met her at the jetty.1

She wrote in her log:${BR}Wind north-east, sea slight.${BR}Lamp lit at dusk.

Read more about the station on [the register of lights](https://lights.example/cape-fell), or turn to the signals.

The jetty was rebuilt in 1902.`],
  ["Lamp and lens", `# Lamp and lens

The lamp burned paraffin until 1921.

## The lens

A first-order Fresnel lens, made in Paris:

-   Height: 2.6 metres
-   Panels: 16
    1.  eight bullseye panels
    2.  eight prism panels
-   Weight: 6 tonnes

| Year | Keeper |
| --- | --- |
| 1851 | Abel Quell |
| 1902 | Mara Quell |

[image: The lens from the gallery]`],
  ["Winter storms", `## Winter storms

In the winter of 1902 the sea broke the gallery glass twice.

> Glass replaced, lamp relit at 4 a.m.

---

By spring the station had a new keeper\u2019s cottage.`],
  ["Signals", `# Signals

The station signalled to passing ships with flags by day and the lamp by night.

[image: Signal flags drying on the gallery]

[image: The lamp at night]

$d = 2.5 h$

| Flag | Meaning |
| --- | --- |
| N | No |

A declared entity: &local; and &remote;. See [the signal register](http://register.remote.test/signals).`],
  ["Map of the coast", "[image: Map of the Saltmarsh coast]"],
];
SALTMARSH.levels = [1, 1, 1, 2, 2];
SALTMARSH.readNotes = ["Book", "5 chapters", "3 images not read", "1 video not read", "1 sound not read", "3 embedded objects not read", "1 page in another format not read", "1 chapter missing from the file"];
// the pages a book's chapters make, as [title, Markdown] become them: "## Chapter n: Title", a blank line and the Markdown
function bookPages(chapters) {
  let at = 0;
  return chapters.map(([title, md], i) => {
    const text = `## Chapter ${i + 1}${title ? ": " + title : ""}${md ? "\n\n" + md : ""}`, page = { number: i + 1, start: at, text, ...(title && { title }) };
    at += text.length + 2;
    return page;
  });
}

// ---------- keepers-epub2.epub: an EPUB 2 book with an NCX and no navigation document ----------
// Its package sits at the root, its chapters in a folder with a space in its name (written %20 in the links); the NCX nests a section
// under the first chapter. The second chapter's NCX entry points into it with a fragment.
const KEEPERS = { title: "Keepers of the Fell", creators: ["Abel Quell"], date: "1903" };
function keepersParts() {
  const items = [
    { id: "ncx", href: "toc.ncx", type: "application/x-dtbncx+xml", data: ncx(KEEPERS.title, [["I. The first watch", "Chapters%20Old/one.html", [["The log", "Chapters%20Old/one.html#log"]]], ["II. The relief", "Chapters%20Old/two.html#start"]]) },
    xhtml("one", "Chapters%20Old/one.html", chapter("One", "<h3>I</h3><p>The first watch began at dusk.</p>", { doctype: EPUB2_DOCTYPE })),
    xhtml("two", "Chapters%20Old/two.html", chapter("Two", '<p id="start">The relief boat came on the ninth day.</p>', { doctype: EPUB2_DOCTYPE })),
  ];
  return bookParts({ ...KEEPERS, opf: "content.opf", version: "2.0", items, spine: ["one", "two"], toc: "ncx" });
}
KEEPERS.chapters = [["I. The first watch", "### I\n\nThe first watch began at dusk."], ["II. The relief", "The relief boat came on the ninth day."]];

module.exports = { bookParts, chapter, xhtml, ncx, fontKeys, drmKeys, container, saltmarshParts, keepersParts, bookPages, SALTMARSH, KEEPERS, EPUB2_DOCTYPE, DECL, XHTML, OPS, PNG };

if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, "saltmarsh.epub"), zip(saltmarshParts()));
  fs.writeFileSync(path.join(__dirname, "keepers-epub2.epub"), zip(keepersParts()));
  console.log("saltmarsh.epub, keepers-epub2.epub written");
}
