"use strict";

// ---------- Office documents: Word, Excel and PowerPoint files, and others in a ZIP ----------
// readDocumentFile(blob, name, signal) turns a file into a source, returns null when it is none of the formats here (the caller
// then reads it as before), or throws a message for the user. Everything is read from the bytes in memory: nothing is fetched,
// and a link to another file or address (an external relationship) is never followed.
//
// Besides the fields of every source, one of these carries:
//   kind        "document", "spreadsheet", "slides" or "book"
//   format      xlsx xlsm csv tsv ods docx docm odt html ipynb rtf pptx odp epub gsheets gslides
//   text        Markdown, overview before detail, at most READ_MAX_CHARS characters
//   totalChars  the length of everything the reader produced
//   title       the file's own title (its document properties), else its name
//   byline      its author (document properties)
//   modified    YYYY-MM-DD, when it was last saved (document properties)
//   pages       [{ number, start, text, title? }]: slides or chapters, as a PDF's pages
//   pageUnit    "s" for slides, "ch" for chapters; absent for a PDF's pages
//   totalPages  the number of slides or chapters
//   sheets      [{ name, hidden, rows, sentRows, start, end }]: each sheet, and where its section of text starts and ends
//   outline     [{ title, level, page?, at }]: headings, and where each starts in text
//   readNotes   phrases for the user: what was counted, cut, skipped or left unread
// An imported workspace carries only text and numbers in them (portable.js).
//
// A format reader is registered under its format: OFFICE_READERS.docx = async doc => fields (kind and text at least). doc is the
// opened file: { name, format, blob, signal, main, properties: { title, byline, modified }, part(path), bytes(path, partial),
// scan(path, on, partial), rels(path) }. main is the package's main part. scan reads a part with xmlScan and returns false when the
// file has no such part; partial ({}) reads a part up to OFFICE_PART_MAX and sets partial.cut instead of refusing it. rels(path)
// maps each relationship id of a part to { type, target, external }. OFFICE_READERS.chart(doc, part), once registered, gives a chart
// part as Markdown to the readers that meet one. A format detected with no reader registered gets a message, never its bytes as text.
const OFFICE_FILE_MAX = 100 * 2 ** 20, OFFICE_PARTS_MAX = 10000, OFFICE_PART_MAX = 256 * 2 ** 20, OFFICE_UNPACKED_MAX = 512 * 2 ** 20;
// a part may unpack to a little more than the directory says; a part that unpacks to far more is not what its file claims
const OFFICE_PART_SLACK = 64 * 2 ** 10, XML_TAG_MAX = 64 * 2 ** 10, XML_DEPTH_MAX = 256, OFFICE_TIME_MS = 30000, READ_MAX_CHARS = 8000000;
// The page gets a turn after OFFICE_SLICE_MS of work. Unpacked data is decoded at most OFFICE_CHUNK at a time; the inflater gets at
// most OFFICE_INFLATE_SLICE at a time, which deflate expands at most 1,032 times, to about 4 MB, a few ms of work.
const OFFICE_SLICE_MS = 25, OFFICE_CHUNK = 2 ** 20, OFFICE_INFLATE_SLICE = 4 * 2 ** 10;
const OFFICE_READERS = {};
const OFFICE_NAMES = { docx: "a Word document", docm: "a Word document", xlsx: "an Excel workbook", xlsm: "an Excel workbook", pptx: "a PowerPoint presentation",
  odt: "an OpenDocument text", ods: "an OpenDocument spreadsheet", odp: "an OpenDocument presentation", epub: "an EPUB book" };
const REL_NS = /^http:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships$/;
// a message for the user; anything else that goes wrong while reading means the file is damaged
const officeError = message => Object.assign(new Error(message), { office: true });

// ---------- XML ----------
const XML_TOKEN = /<(\/?)(?:([A-Za-z_][\w.-]*):)?([A-Za-z_][\w.-]*)((?:\s+[^\s=>\/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE/y;
const XML_ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const XML_ROOT = Object.assign(Object.create(null), { xml: "http://www.w3.org/XML/1998/namespace" });

// a reference to what is no character in XML (a NUL, half of a surrogate pair, a number past #x10FFFF) stays as written
const XML_CHAR = /^[\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]$/u;
const xmlDecode = s => s.indexOf("&") < 0 ? s : s.replace(/&(#[xX][\da-fA-F]+|#\d+|\w+);/g, (m, e) => {
  if (e[0] !== "#") return XML_ENTITY[e] ?? m;
  const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1), char = code <= 0x10ffff ? String.fromCodePoint(code) : "";
  return XML_CHAR.test(char) ? char : m;
});

// An attribute of the element that open() was given: the one in namespace `ns` (a RegExp of its URI) when asked, else an unprefixed
// one or one in the element's own namespace. <p:sldId id="256" r:id="rId3"/> has both an id and a relationship id.
function xmlAttr(a, local, ns) {
  a.list ||= Array.from(a.raw.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), ([, qname, double, single]) => {
    const colon = qname.indexOf(":");
    return [colon < 0 ? "" : qname.slice(0, colon), qname.slice(colon + 1), double ?? single];
  });
  for (const [prefix, name, value] of a.list)
    if (name === local && prefix !== "xmlns" && (ns ? ns.test(a.scope[prefix] ?? "") : !prefix || a.scope[prefix] === a.scope[a.prefix])) return xmlDecode(value);
  return null;
}

// A task boundary, so the panel paints and takes input. A message, because timers in a page out of view run once a second at most.
const officeYield = () => new Promise(resolve => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(null);
});

// Reads XML from `chunks` (bytes, as they unpack) and calls on.open(name, a), on.close(name) and on.text(text) with local names; a
// is what xmlAttr reads. A tag, a reference or a character cut between chunks waits for the next one. It refuses a document type
// (Office parts never have one, and its entities are how a small file grows without end), a tag longer than XML_TAG_MAX and nesting
// deeper than XML_DEPTH_MAX. partial.cut, set while unpacking, means the part ends early on purpose.
async function xmlScan(chunks, on, partial) {
  let decoder = null, first = new Uint8Array(0), rest = "", depth = 0, slice = performance.now(), tokens = 0;
  const scopes = [XML_ROOT];
  const pause = async () => { if (performance.now() - slice > OFFICE_SLICE_MS) { await officeYield(); slice = performance.now(); } };
  async function feed(s, end) {
    let at = 0;
    for (let lt; (lt = s.indexOf("<", at)) >= 0;) {
      if (lt > at) on.text?.(xmlDecode(s.slice(at, lt)));
      at = lt;
      XML_TOKEN.lastIndex = lt;
      const m = XML_TOKEN.exec(s);
      if (!m) { // a tag that goes on in the next chunk
        if (s.length - lt > XML_TAG_MAX || (end && !partial?.cut)) throw new Error("malformed XML");
        return end ? "" : s.slice(lt);
      }
      if (m[0] === "<!DOCTYPE") throw new Error("document type");
      at = XML_TOKEN.lastIndex;
      if (m[6] !== undefined) on.text?.(m[6]);
      else if (m[3] && m[1]) {
        if (--depth < 0) throw new Error("malformed XML");
        scopes.pop(); on.close?.(m[3]);
      } else if (m[3]) {
        if (++depth > XML_DEPTH_MAX) throw new Error("nested too deeply");
        let scope = scopes.at(-1);
        if (m[4].includes("xmlns")) {
          scope = Object.create(scope);
          for (const [, prefix, double, single] of m[4].matchAll(/(?:^|\s)xmlns(?::([\w.-]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) scope[prefix || ""] = xmlDecode(double ?? single);
        }
        on.open?.(m[3], { raw: m[4], prefix: m[2] || "", scope });
        if (m[5]) { depth--; on.close?.(m[3]); } else scopes.push(scope);
      }
      if (++tokens % 64 === 0) await pause();
    }
    // text to the end of the chunk waits for the next one, unless there is a lot of it: then all but a cut reference goes now
    if (!end && s.length - at <= XML_TAG_MAX) return s.slice(at);
    const amp = end ? -1 : s.lastIndexOf("&"), keep = amp >= at && s.indexOf(";", amp) < 0 ? amp : s.length;
    if (keep > at) on.text?.(xmlDecode(s.slice(at, keep)));
    return s.slice(keep);
  }
  for await (let bytes of chunks) {
    if (!decoder) { // UTF-8, or UTF-16 by its byte order mark, which needs the first two bytes
      const joined = new Uint8Array(first.length + bytes.length);
      joined.set(first); joined.set(bytes, first.length);
      if (joined.length < 2) { first = joined; continue; }
      bytes = joined;
      decoder = new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8");
    }
    rest = await feed(rest + decoder.decode(bytes, { stream: true }), false);
    await pause();
  }
  await feed(rest + (decoder ? decoder.decode() : new TextDecoder().decode(first)), true);
  if (depth && !partial?.cut) throw new Error("the XML ends inside an element");
}

// the target of the first relationship of this type that stays inside the file
const officeRel = (rels, type) => [...rels.values()].find(r => r.type === type && !r.external)?.target;
// A link's address as a Markdown link takes it: a web or mail address, its parentheses and spaces written %28, %29 and %20, which
// would end the link and start another; "" for any other address, whose text then stays plain
const officeLink = url => /^(https?|mailto):/i.test(url) ? url.replace(/[()]|\s/g, c => ({ "(": "%28", ")": "%29" })[c] || encodeURIComponent(c)) : "";

// ---------- the file ----------
async function readDocumentFile(blob, name, signal) {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const zip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4;
  const cfb = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((b, i) => head[i] === b);
  const ext = /\.(\w+)$/.exec(name)?.[1].toLowerCase();
  // a text format is read here only once its reader is registered; until then the caller's present path reads it. An HTML file is read
  // here only when attached: a page downloaded from an address is read with that address (extract.js).
  const plain = !zip && !cfb && ({ csv: "csv", tsv: "tsv", tab: "tsv", ipynb: "ipynb", html: "html", htm: "html", fodt: "fodt", fods: "fods", fodp: "fodp" }[ext] || { "text/csv": "csv", "text/tab-separated-values": "tsv", "text/html": "html" }[blob.type]);
  if (!zip && !cfb && (!OFFICE_READERS[plain] || (plain === "html" && !(blob instanceof File)))) return null;
  if (blob.size > OFFICE_FILE_MAX) throw new Error(`${name} is ${Math.ceil(blob.size / 2 ** 20)} MB; Knowledge Wizard reads files up to 100 MB.`);
  const deadline = performance.now() + OFFICE_TIME_MS, locked = `${name} is password-protected. Open it, remove the password, and add it again.`;
  const doc = { name, blob, signal, format: plain || null, main: null, properties: {}, unpacked: 0, entries: new Map(),
    part: path => doc.entries.get(path.toLowerCase()),
    check() {
      signal?.throwIfAborted();
      if (performance.now() > deadline) throw officeError(`Reading ${name} took longer than 30 s and was stopped.`);
    },
    // a part's bytes as they unpack, in slices of at most OFFICE_CHUNK
    async *bytes(path, partial) {
      const e = doc.part(path);
      if (e.flags & 1) throw officeError(locked);
      if (e.method !== 0 && e.method !== 8) throw officeError(`${name} uses a compression the browser cannot unpack.`);
      if (e.size > OFFICE_PART_MAX && !partial) throw officeError(`${name} has a part that unpacks to more than 256 MB.`);
      const local = new DataView(await blob.slice(e.offset, e.offset + 30).arrayBuffer());
      if (local.byteLength < 30 || local.getUint32(0, true) !== 0x04034b50) throw new Error("damaged part");
      const start = e.offset + 30 + local.getUint16(26, true) + local.getUint16(28, true); // this header's own name and extra field
      if (start + e.compressed > blob.size) throw new Error("part past the end");
      let stream = blob.slice(start, start + e.compressed).stream();
      if (e.method === 8) {
        // fed to the inflater a slice at a time, each when the last one's output has been read: a whole chunk of a highly compressed
        // part unpacks to tens of megabytes in one go, and kept the page busy for 170 ms
        const source = stream.getReader(), inflate = new DecompressionStream("deflate-raw"), writer = inflate.writable.getWriter();
        (async () => {
          for (let read; !(read = await source.read()).done;)
            for (let at = 0; at < read.value.length; at += OFFICE_INFLATE_SLICE) { await writer.ready; writer.write(read.value.subarray(at, at + OFFICE_INFLATE_SLICE)).catch(() => {}); }
          await writer.close();
        })().catch(() => source.cancel().catch(() => {})); // the reading below has stopped, and says why
        stream = inflate.readable;
      }
      const reader = stream.getReader(), limit = partial ? OFFICE_PART_MAX : Math.min(e.size + OFFICE_PART_SLACK, OFFICE_PART_MAX);
      let size = 0;
      try {
        for (;;) {
          doc.check();
          let { done, value } = await reader.read();
          if (done) return;
          size += value.length; doc.unpacked += value.length;
          if (doc.unpacked > OFFICE_UNPACKED_MAX) throw officeError(`${name} unpacks to more than 512 MB.`);
          if (size > limit) {
            if (!partial) throw size > e.size + OFFICE_PART_SLACK ? new Error("longer than declared") : officeError(`${name} has a part that unpacks to more than 256 MB.`);
            partial.cut = true;
            value = value.subarray(0, value.length - (size - limit));
          }
          for (let at = 0; at < value.length; at += OFFICE_CHUNK) yield value.subarray(at, at + OFFICE_CHUNK);
          if (partial?.cut) return;
        }
      } finally { reader.cancel().catch(() => {}); }
    },
    async scan(path, on, partial) {
      if (!path || !doc.part(path)) return false;
      await xmlScan(doc.bytes(path, partial), on, partial);
      return true;
    },
    async rels(path) {
      const dir = path.slice(0, path.lastIndexOf("/") + 1), out = new Map();
      await doc.scan(`${dir}_rels/${path.slice(dir.length)}.rels`, { open(tag, a) {
        if (tag !== "Relationship") return;
        const target = xmlAttr(a, "Target") || "", type = (xmlAttr(a, "Type") || "").split("/").pop();
        if (/^external$/i.test(xmlAttr(a, "TargetMode") || "")) return out.set(xmlAttr(a, "Id"), { type, target, external: true });
        let parts;
        try { parts = decodeURIComponent(target.split("#")[0]).split("/"); } catch { return; } // a target that is no part name
        const resolved = target.startsWith("/") ? [] : dir.split("/").filter(Boolean);
        for (const p of parts) p === ".." ? resolved.pop() : p && p !== "." && resolved.push(p);
        out.set(xmlAttr(a, "Id"), { type, target: resolved.join("/") });
      } });
      return out;
    },
  };
  try {
    if (cfb) {
      // A compound file: an Office file of 1997–2003, or a newer one encrypted with a password, which keeps its package in a stream
      // named EncryptedPackage. The directory's chain of sectors is followed through the allocation table, whose sectors the
      // header lists (the first 109) and a chain of sectors lists after. Each directory entry is [name, left, right, child]; the
      // streams at the top of the file are the tree under the root entry's child, and name its program (an embedded object keeps
      // its own streams further down: a Word file can hold a Workbook).
      const read = async (at, length) => { const b = await blob.slice(at, at + length).arrayBuffer(); if (b.byteLength < length) throw new Error("short"); return new DataView(b); };
      const header = await read(0, 512), shift = header.getUint16(30, true), size = 2 ** shift, per = size / 4;
      if (shift !== 9 && shift !== 12) throw new Error("sector size");
      const sector = s => read((s + 1) * size, size);
      const fatSector = async n => {
        if (n < 109) return header.getInt32(76 + 4 * n, true);
        let s = header.getInt32(68, true);
        for (n -= 109; n >= per - 1; n -= per - 1) s = (await sector(s)).getInt32(size - 4, true);
        return (await sector(s)).getInt32(4 * n, true);
      };
      const entries = [], top = new Set(), seen = new Set();
      for (let s = header.getInt32(48, true), hops = 0; s >= 0 && hops < 4096; hops++) {
        const d = await sector(s);
        for (let at = 0; at < size; at += 128) {
          const length = d.getUint16(at + 64, true);
          entries.push([length >= 2 && length <= 64 ? new TextDecoder("utf-16le").decode(new Uint8Array(d.buffer, at, length - 2)).toLowerCase() : "", d.getInt32(at + 68, true), d.getInt32(at + 72, true), d.getInt32(at + 76, true)]);
        }
        s = (await read((await fatSector(Math.floor(s / per)) + 1) * size + (s % per) * 4, 4)).getInt32(0, true);
      }
      for (const todo = [entries[0]?.[3]]; todo.length;) {
        const i = todo.pop();
        if (!(i >= 0 && i < entries.length) || seen.has(i)) continue;
        seen.add(i); top.add(entries[i][0]); todo.push(entries[i][1], entries[i][2]);
      }
      const program = top.has("worddocument") ? ["a Word", "docx"] : top.has("workbook") || top.has("book") ? ["an Excel", "xlsx"] : top.has("powerpoint document") ? ["a PowerPoint", "pptx"] : null;
      throw officeError(top.has("encryptedpackage") ? locked : program ? `${name} is ${program[0]} 97–2003 file, which Knowledge Wizard does not read. Save it as .${program[1]} and add it again.`
        : `${name} is an Office file of a kind Knowledge Wizard does not read.`);
    }
    if (zip) {
      // the end record, in the last 64 KB (its comment may fill them), then the directory it points to; ZIP64 has 64-bit values
      const tailSize = Math.min(blob.size, 65557), tail = new DataView(await blob.slice(blob.size - tailSize).arrayBuffer());
      let end = -1;
      for (let i = tailSize - 22; i >= 0 && end < 0; i--) if (tail.getUint32(i, true) === 0x06054b50) end = i;
      if (end < 0) throw new Error("no end record");
      let count = tail.getUint16(end + 10, true), size = tail.getUint32(end + 12, true), offset = tail.getUint32(end + 16, true);
      if (end >= 20 && tail.getUint32(end - 20, true) === 0x07064b50) {
        const at = Number(tail.getBigUint64(end - 12, true)), z = new DataView(await blob.slice(at, at + 56).arrayBuffer());
        if (z.byteLength < 56 || z.getUint32(0, true) !== 0x06064b50) throw new Error("damaged ZIP64 end record");
        [count, size, offset] = [32, 40, 48].map(o => Number(z.getBigUint64(o, true)));
      }
      if (count > OFFICE_PARTS_MAX) throw officeError(`${name} holds ${count.toLocaleString("en-US")} parts, more than 10,000.`);
      if (offset + size > blob.size) throw new Error("directory past the end");
      const cd = new DataView(await blob.slice(offset, offset + size).arrayBuffer()), utf8 = new TextDecoder();
      for (let p = 0, n = 0; n < count; n++) {
        if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) throw new Error("damaged directory");
        const nameLength = cd.getUint16(p + 28, true), extra = p + 46 + nameLength, extraEnd = extra + cd.getUint16(p + 30, true), next = extraEnd + cd.getUint16(p + 32, true);
        if (next > cd.byteLength) throw new Error("damaged directory");
        const e = { flags: cd.getUint16(p + 8, true), method: cd.getUint16(p + 10, true), compressed: cd.getUint32(p + 20, true), size: cd.getUint32(p + 24, true), offset: cd.getUint32(p + 42, true) };
        for (let x = extra; x + 4 <= extraEnd; x += 4 + cd.getUint16(x + 2, true)) if (cd.getUint16(x, true) === 1) { // ZIP64: the values that did not fit, in this order
          let q = x + 4;
          for (const key of ["size", "compressed", "offset"]) if (e[key] === 0xffffffff) { e[key] = Number(cd.getBigUint64(q, true)); q += 8; }
        }
        doc.entries.set(utf8.decode(new Uint8Array(cd.buffer, p + 46, nameLength)).toLowerCase(), e);
        p = next;
      }
      // EPUB and OpenDocument name themselves in a first part called mimetype; an Office package names its main part and that
      // part's content type
      let mime = "";
      if (doc.part("mimetype")) for await (const b of doc.bytes("mimetype")) if ((mime += utf8.decode(b.subarray(0, 100))).length >= 100) break;
      const odf = /^application\/vnd\.oasis\.opendocument\.(text|spreadsheet|presentation)$/.exec(mime.trim())?.[1];
      if (mime.trim() === "application/epub+zip") doc.format = "epub";
      else if (odf) doc.format = { text: "odt", spreadsheet: "ods", presentation: "odp" }[odf];
      else {
        const pkg = await doc.rels("");
        doc.main = officeRel(pkg, "officeDocument");
        if (!doc.main || !doc.part(doc.main)) throw officeError(`${name} is a ZIP archive. Unzip it and add the files inside.`);
        let type = "", byExtension = "";
        const mainExt = doc.main.split(".").pop().toLowerCase();
        await doc.scan("[Content_Types].xml", { open(tag, a) {
          let part = "";
          try { part = decodeURIComponent(xmlAttr(a, "PartName") || "").replace(/^\//, "").toLowerCase(); } catch { /* no part name */ }
          if (tag === "Override" && part === doc.main.toLowerCase()) type = xmlAttr(a, "ContentType") || "";
          if (tag === "Default" && (xmlAttr(a, "Extension") || "").toLowerCase() === mainExt) byExtension = xmlAttr(a, "ContentType") || "";
        } });
        const m = /^application\/vnd\.(?:openxmlformats-officedocument\.(wordprocessingml|spreadsheetml|presentationml)\.\w+|ms-(word|excel|powerpoint)\.\w+\.macroEnabled\w*)\.main\+xml$/i.exec(type || byExtension);
        if (!m) throw officeError(`${name} is an Office file of a kind Knowledge Wizard does not read.`);
        doc.format = { wordprocessingml: "docx", word: "docm", spreadsheetml: "xlsx", excel: "xlsm", presentationml: "pptx", powerpoint: "pptx" }[(m[1] || m[2]).toLowerCase()];
        doc.core = officeRel(pkg, "core-properties");
      }
    }
    const reader = OFFICE_READERS[doc.format];
    if (!reader) throw officeError(`${name} is ${OFFICE_NAMES[doc.format]}, which Knowledge Wizard does not read.`);
    // the document properties: its title, its author and when it was last saved
    const core = {};
    let field = null;
    await doc.scan(doc.core, {
      open(tag) { field = ["title", "creator", "modified"].includes(tag) ? tag : null; if (field) core[field] = ""; },
      text(t) { if (field) core[field] += t; },
      close() { field = null; },
    });
    const title = core.title?.replace(/\s+/g, " ").trim(), byline = core.creator?.replace(/\s+/g, " ").trim(), modified = /^\d{4}-\d{2}-\d{2}/.exec(core.modified?.trim() || "")?.[0];
    doc.properties = { ...(title && { title }), ...(byline && { byline }), ...(modified && { modified }) };
    // whatever its reader made, a file's text is cut at READ_MAX_CHARS, and a note says so once
    const fields = await reader(doc), over = fields.text.length > READ_MAX_CHARS && `text past ${READ_MAX_CHARS.toLocaleString("en-US")} characters not read`;
    // its pages (slides, chapters) and its outline are cut with it: each page kept is a stretch of the text, the last one as far as the text goes
    const cut = over && { text: fields.text.slice(0, READ_MAX_CHARS), readNotes: [...(fields.readNotes || []).filter(note => note !== over), over],
      ...(fields.pages && { pages: fields.pages.filter(p => p.start < READ_MAX_CHARS).map(p => p.start + p.text.length > READ_MAX_CHARS ? { ...p, text: p.text.slice(0, READ_MAX_CHARS - p.start) } : p) }),
      ...(fields.outline && { outline: fields.outline.filter(entry => !(entry.at >= READ_MAX_CHARS)) }) };
    return { title: name, ...doc.properties, format: doc.format, ...fields, ...cut, totalChars: fields.totalChars ?? fields.text.length };
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw e.office ? e : new Error(`${name} is not a well-formed Office file.`);
  }
}

// ---------- an attached HTML file ----------
// Read as a page is (sites.js), under an address that leads nowhere (.invalid), so that a relative link or picture in it points
// nowhere either; a document made by DOMParser runs no script and loads nothing. A page in which no article is found is read as the
// text of its body, without its scripts and styles. Its character set is the one its byte order mark or meta tag names, else UTF-8.
OFFICE_READERS.html = async doc => {
  const bytes = new Uint8Array(await doc.blob.arrayBuffer()), head = new TextDecoder().decode(bytes.subarray(0, 2048));
  const label = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] || "utf-8";
  let html;
  try { html = new TextDecoder(label).decode(bytes); } catch { html = new TextDecoder().decode(bytes); } // a character set the browser does not know
  const address = "https://file.invalid/" + encodeURIComponent(doc.name), page = parsePageHtml(html, address);
  const { title, site, byline, published, text: article } = extractFromDocument(page, address);
  for (const el of page.querySelectorAll("script, style, noscript, template")) el.remove();
  const text = article || (page.body?.textContent || "").replace(/\s+/g, " ").trim();
  return { kind: "article", text: text.slice(0, READ_MAX_CHARS), totalChars: text.length, ...(title && { title }), ...(site && { site }), ...(byline && { byline }), ...(published && { published }),
    readNotes: [article ? "HTML file read as a page" : "HTML file read as plain text", text.length > READ_MAX_CHARS && `text past ${READ_MAX_CHARS.toLocaleString("en-US")} characters not read`].filter(Boolean) };
};
