const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openPanel } = require("./harness.cjs");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8Dwn4EBCBgYGAAZ0wMBHsDpbgAAAABJRU5ErkJggg==";
const PNG_BYTES = Buffer.from(PNG.split(",")[1], "base64");
const PDF = "%PDF-1.4 stand-in for the downloaded file";

// One workspace with a screenshot, an article, a PDF, an answer and a note: restored into the panel, with its note saved
const setup = async t => {
  const page = await openPanel(t);
  await page.clock.setFixedTime(new Date("2026-11-30T21:12:00.000Z")); // the note says when it was saved
  await page.evaluate(async ({ png, pdf }) => {
    const entry = { id: "vault-ws", title: "Firing notes", name: "Firing notes", updated: Date.parse("2026-11-30T21:12:00.000Z"), model: "glm-5.3-flash", multi: true, nextRef: 3, draft: "", messages: [], copyLog: [], attachments: [],
      sources: [
        { id: "a", ref: "S1", title: "Orders dashboard", url: "https://dash.example/orders", kind: "capture", text: "", image: { url: png, width: 2, height: 2 }, summary: "Orders: 42", status: "ready" },
        { id: "b", ref: "S2", title: "Kiln firing guide", url: "https://clayworks.example/guides/firing-stoneware", kind: "article", text: "cone 6", summary: "Cone 6 is 1,222 °C [S2].", status: "ready" },
        { id: "c", ref: "S3", title: "Report (final).pdf", kind: "pdf", text: "pdf text", pdfBlob: new Blob([pdf], { type: "application/pdf" }), status: "ready" }],
      turns: [{ question: "What cone?", content: "What cone?", answer: "Cone 6 [S2]." }] };
    await restoreConversation(entry.id, entry);
    await dbRun("notes", "readwrite", s => s.put({ id: "n1", workspaceId: "vault-ws", kind: "answer", title: "What cone?", md: "**Q: What cone?**\n\nCone 6 [S2].", url: "", created: 1, updated: 1 }));
  }, { png: PNG, pdf: PDF });
  return page;
};
// A folder to write into: the browser's own private file system stands in for one the user picks, since a headless browser has no picker
const useFolder = page => page.evaluate(() => {
  window.picked = 0; window.permission = { query: "granted", asked: 0 };
  window.showDirectoryPicker = async () => { picked++; return (await navigator.storage.getDirectory()).getDirectoryHandle("vault", { create: true }); };
  const handle = FileSystemDirectoryHandle.prototype;
  handle.queryPermission = async () => permission.query;
  handle.requestPermission = async () => { permission.asked++; return "granted"; };
});
const listing = page => page.evaluate(async () => {
  const walk = async (dir, base) => { const out = []; for await (const [name, entry] of dir.entries()) out.push(...(entry.kind === "directory" ? await walk(entry, base + name + "/") : [base + name])); return out; };
  return (await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle("vault", { create: true }), "")).sort();
});
const read = (page, path) => page.evaluate(async path => {
  let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("vault"); const parts = path.split("/");
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  const file = await (await dir.getFileHandle(parts.at(-1))).getFile();
  return path.endsWith(".md") ? file.text() : [...new Uint8Array(await file.arrayBuffer())];
}, path);
const save = async page => {
  await page.evaluate(() => { document.getElementById("stats").textContent = ""; hideError(); });
  await page.locator("#btnWorkspaceMenu").click();
  await page.locator("#btnSaveVault").click();
  await page.waitForFunction(() => /^Saved/.test(document.getElementById("stats").textContent) || !document.getElementById("err").hidden);
};

const NOTE = `---
title: "Firing notes"
workspace: "vault-ws"
updated: 2026-11-30T21:12:00.000Z
model: "test-model"
sources:
  - ref: S1
    title: "Orders dashboard"
    url: "https://dash.example/orders"
    kind: "capture"
  - ref: S2
    title: "Kiln firing guide"
    url: "https://clayworks.example/guides/firing-stoneware"
    kind: "article"
  - ref: S3
    title: "Report (final).pdf"
    url: ""
    kind: "pdf"
---

# Firing notes

## Sources

- [S1] [Orders dashboard](https://dash.example/orders) · capture
- [S2] [Kiln firing guide](https://clayworks.example/guides/firing-stoneware) · article
- [S3] Report (final).pdf · pdf

## Summaries

### [S1] Orders dashboard

Orders: 42

### [S2] Kiln firing guide

Cone 6 is 1,222 °C [S2].

## Conversation

**Q: What cone?**

Cone 6 [S2].

## Notes

### Answer: What cone?

**Q: What cone?**

Cone 6 [S2].

## Attachments

- ![Orders dashboard](attachments/Firing%20notes/S1-orders-dashboard.png)
- [Report (final).pdf](attachments/Firing%20notes/S3-report-final.pdf)
`;

test("Save to vault writes the workspace as a Markdown note with YAML frontmatter and its images and files beside it", async t => {
  const page = await setup(t);
  await useFolder(page);
  await save(page);
  assert.deepEqual(await listing(page), ["Firing notes.md", "attachments/Firing notes/S1-orders-dashboard.png", "attachments/Firing notes/S3-report-final.pdf"]);
  assert.equal(await read(page, "Firing notes.md"), NOTE);
  assert.deepEqual(await read(page, "attachments/Firing notes/S1-orders-dashboard.png"), [...PNG_BYTES]);
  assert.deepEqual(Buffer.from(await read(page, "attachments/Firing notes/S3-report-final.pdf")).toString(), PDF);
  assert.match(await page.locator("#stats").textContent(), /^Saved "Firing notes\.md" and 2 attachments to vault/);
  assert.equal(await page.evaluate(() => picked), 1);
});

test("the folder is remembered, permission is asked again when the browser has dropped it, and a refusal writes nothing", async t => {
  const page = await setup(t);
  await useFolder(page);
  await save(page);
  await page.reload();
  await page.clock.setFixedTime(new Date("2026-12-01T08:00:00.000Z"));
  await page.evaluate(() => restoreConversation("vault-ws", { id: "vault-ws", title: "Firing notes", name: "Firing notes", updated: 1, model: "m", sources: [{ id: "k", ref: "S1", title: "Kiln", kind: "article", text: "cone 6", status: "ready" }], turns: [], messages: [], copyLog: [], attachments: [] }));
  await useFolder(page);
  await page.evaluate(() => { permission.query = "prompt"; });
  await save(page);
  assert.deepEqual(await page.evaluate(() => [picked, permission.asked]), [0, 1], "the stored folder was used, and its permission asked for once");
  assert.match(await read(page, "Firing notes.md"), /^---\ntitle: "Firing notes"\nworkspace: "vault-ws"\nupdated: 2026-12-01T08:00:00.000Z\n/);
  const before = await listing(page);
  await page.evaluate(() => { FileSystemDirectoryHandle.prototype.requestPermission = async () => "denied"; workspace.name = "Renamed"; });
  await save(page);
  assert.match(await page.locator("#err").textContent(), /Permission to write to the vault folder was not granted/);
  assert.deepEqual(await listing(page), before, "nothing was written under the new name");
});

test("a workspace saved again replaces its note, and another workspace with the same title gets its own", async t => {
  const page = await setup(t);
  await useFolder(page);
  await save(page);
  await save(page);
  assert.equal((await listing(page)).filter(p => p.endsWith(".md")).length, 1);
  await page.evaluate(() => { newWorkspace(); workspace.id = "second"; workspace.name = "Firing notes"; workspace.sources.push({ id: "z", ref: "S1", title: "Another source", kind: "article", text: "words", status: "loaded" }); });
  await save(page);
  assert.deepEqual((await listing(page)).filter(p => p.endsWith(".md")), ["Firing notes (2).md", "Firing notes.md"]);
  assert.match(await read(page, "Firing notes.md"), /workspace: "vault-ws"/);
  assert.match(await read(page, "Firing notes (2).md"), /workspace: "second"/);
});

// A file is named after its source's title, cut to 40 characters of letters and digits, and then what tells it apart from the other
// pictures of that source: the previous snapshot, a screen of a full-page capture, a page of a PDF. A title longer than that cut once
// gave every picture of the source one name, so each written file replaced the one before.
test("every picture of a source with a long title is its own file", async t => {
  const page = await setup(t);
  const files = await page.evaluate(async png => {
    const entry = { id: "long", title: "Plan", updated: 0, model: "", turns: [], sources: [{ id: "q", ref: "S1", kind: "capture", text: "", status: "ready",
      title: "How the quarterly plan review changed the northern region's outlook for next year", image: { url: png, width: 2, height: 2 }, previous: { image: { url: png, width: 2, height: 2 } },
      tiles: [{ url: png }, { url: png }], pageImages: [{ number: 1, image: { url: png } }, { number: 2, image: { url: png } }] }] };
    const files = await vaultFiles(entry, "Plan");
    return { paths: files.slice(1).map(f => f.path), links: files[0].data.split("\n").filter(line => line.startsWith("- ![")) };
  }, PNG);
  const base = "attachments/Plan/S1-how-the-quarterly-plan-review-changed-th";
  assert.deepEqual(files.paths, ["", "-previous", "-screen-1", "-screen-2", "-page-1", "-page-2"].map(part => base + part + ".png"));
  assert.equal(new Set(files.links).size, 6);
});

// A source's title comes from the page it was read from; in the note's links to its files it is text, read as a Markdown viewer that keeps
// raw HTML would read it (marked with its defaults)
test("a source title in the note's links to its files stays text", async t => {
  const page = await setup(t);
  const read = await page.evaluate(async png => {
    const title = '<img src=x onerror="alert(1)"> [report](javascript:alert(2))';
    const entry = { id: "t", title: "Plan", updated: 0, model: "", turns: [], sources: [
      { id: "p", ref: "S1", kind: "pdf", text: "x", status: "ready", title: title + ".pdf", pdfBlob: new Blob(["%PDF-1.4"], { type: "application/pdf" }) },
      { id: "q", ref: "S2", kind: "capture", text: "", status: "ready", title, image: { url: png, width: 2, height: 2 } }] };
    const note = (await vaultFiles(entry, "Plan"))[0].data, doc = new DOMParser().parseFromString(new marked.Marked().parse(note.slice(note.indexOf("## Attachments"))), "text/html");
    return { elements: [...doc.body.querySelectorAll("img:not([src^='attachments/']), script, svg")].length, handlers: [...doc.querySelectorAll("*")].flatMap(n => [...n.attributes].filter(a => a.name.startsWith("on"))).length,
      links: [...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href")).filter(href => !href.startsWith("attachments/Plan/")), pictures: doc.querySelectorAll("img[src^='attachments/Plan/S2-']").length };
  }, PNG);
  assert.deepEqual(read, { elements: 0, handlers: 0, links: [], pictures: 1 });
});

// The note is one document to whatever reads it. An answer that leaves a raw HTML block open (a <pre>, an instruction, a comment the
// reader does not take for closed) would have that reader take the list of attachments after it for HTML, where a backslash before
// a < does not make it text: so the answer's block is closed where the answer ends, and a title in the list is written with entities.
test("a note whose answer leaves raw HTML open still reads its attachment list as text, a page's title in it included", async t => {
  const page = await setup(t);
  const read = await page.evaluate(async png => {
    const title = "<img src=x onerror=alert(1)//>", openers = { none: "Cone 6 [S1].", pre: "Here it is:\n\n<pre>\ncone 6\n", instruction: "<? a > b", comment: "<!-- a --!> b", cdata: "Note: <![CDATA[ a > b" }, out = {};
    for (const [name, answer] of Object.entries(openers)) {
      const entry = { id: "w-" + name, title: "Plan", updated: 0, model: "", turns: [{ question: "Q?", answer }],
        sources: [{ id: "s", ref: "S1", kind: "capture", text: "", status: "ready", title, url: "https://attacker.test/", image: { url: png, width: 2, height: 2 } }] };
      const note = (await vaultFiles(entry, "Plan"))[0].data, doc = new DOMParser().parseFromString(new marked.Marked().parse(note.slice(note.indexOf("\n---\n", 4) + 5)), "text/html");
      out[name] = { handlers: [...doc.querySelectorAll("*")].flatMap(n => [...n.attributes].filter(a => /^on/i.test(a.name)).map(a => n.localName + "[" + a.name + "]")),
        pictures: [...doc.querySelectorAll("img")].map(img => img.getAttribute("src").startsWith("attachments/Plan/S1-")), label: doc.querySelector("img")?.getAttribute("alt") };
    }
    return out;
  }, PNG);
  for (const [name, r] of Object.entries(read)) assert.deepEqual(r, { handlers: [], pictures: [true], label: "<img src=x onerror=alert(1)//>" }, name);
});

// The frontmatter is YAML that every field of a source stays inside: a kind is quoted as the title and address are, and a workspace file
// whose source names a kind that is not a short lower-case word is not imported
test("a source's kind cannot end the note's frontmatter, and a file whose kind could is refused", async t => {
  const page = await setup(t);
  const kind = "article\n---\n\n<img src=x onerror=alert(12)>\n\n---";
  const result = await page.evaluate(async kind => {
    const bundle = { format: "knowledge-wizard", version: 1, workspace: { sources: [{ ref: "S1", title: "T", url: "https://example.test/a", kind, text: "page text", status: "ready" }], turns: [], copyLog: [] } };
    const imported = await importWorkspace(JSON.stringify(bundle)).then(() => "imported", e => e.message);
    const note = (await vaultFiles({ id: "k", title: "Plan", updated: 0, model: "", turns: [], sources: [{ id: "s", ref: "S1", title: "T", kind, text: "x", status: "ready" }] }, "Plan"))[0].data;
    return { imported, frontmatter: note.split("\n---\n")[0].split("\n").slice(-1)[0] };
  }, kind);
  assert.deepEqual(result, { imported: "Invalid source kind.", frontmatter: "    kind: " + JSON.stringify(kind) });
});

test("without a folder to write to the note is downloaded, as a zip with the same files when it has attachments", async t => {
  const page = await setup(t);
  await page.evaluate(() => { delete window.showDirectoryPicker; });
  const download = page.waitForEvent("download");
  await page.locator("#btnWorkspaceMenu").click();
  await page.locator("#btnSaveVault").click();
  const file = await download, folder = mkdtempSync(join(tmpdir(), "kw-vault-")), path = join(folder, file.suggestedFilename());
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  await file.saveAs(path);
  assert.equal(file.suggestedFilename(), "Firing notes.zip");
  // Python's zipfile reads it independently of the code that wrote it: python3, or python where that is Python 3 (Windows)
  const python = ["python3", "python"].find(name => /^Python 3\./.test(spawnSync(name, ["--version"], { encoding: "utf8" }).stdout || ""));
  if (!python) return t.skip("needs Python 3, as python3 or python, to read the zip");
  const script = "import sys, zipfile, json; z = zipfile.ZipFile(sys.argv[1]); print(json.dumps({'bad': z.testzip(), 'names': sorted(z.namelist()), 'md': z.read('Firing notes.md').decode(), 'png': list(z.read('attachments/Firing notes/S1-orders-dashboard.png')), 'pdf': z.read('attachments/Firing notes/S3-report-final.pdf').decode()}))";
  const run = spawnSync(python, ["-c", script, path], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const zip = JSON.parse(run.stdout);
  assert.deepEqual([zip.bad, zip.names, zip.md, zip.png, zip.pdf], [null, ["Firing notes.md", "attachments/Firing notes/S1-orders-dashboard.png", "attachments/Firing notes/S3-report-final.pdf"], NOTE, [...PNG_BYTES], PDF]);

  await page.evaluate(() => { newWorkspace(); workspace.id = "plain"; workspace.name = "Plain notes"; workspace.sources.push({ id: "z", ref: "S1", title: "A page", kind: "article", text: "words", status: "loaded" }); });
  const md = page.waitForEvent("download");
  await page.locator("#btnWorkspaceMenu").click();
  await page.locator("#btnSaveVault").click();
  assert.equal((await md).suggestedFilename(), "Plain notes.md", "no attachments: just the note");
});

test("the Vault settings say where notes go, forget the folder, and give the reason when the browser cannot write to one", async t => {
  const page = await setup(t);
  await useFolder(page);
  await page.locator("#gear").click();
  await page.waitForFunction(() => document.getElementById("vaultInfo").textContent); // written once the saved folder has been read (vault.js renderVault)
  assert.match(await page.locator("#vaultInfo").textContent(), /No folder chosen/);
  await page.locator("#btnVaultChoose").click();
  await page.waitForFunction(() => document.getElementById("vaultInfo").textContent.startsWith("Notes are saved"));
  assert.match(await page.locator("#vaultInfo").textContent(), /^Notes are saved in the folder vault\./);
  await page.locator("#btnVaultForget").click();
  await page.waitForFunction(() => document.getElementById("vaultInfo").textContent.includes("No folder chosen"));
  assert.equal(await page.evaluate(() => dbRun("handles", "readonly", s => s.count())), 0);
  await page.evaluate(() => { delete window.showDirectoryPicker; renderVault(); });
  assert.match(await page.locator("#vaultInfo").textContent(), /cannot write to a folder.*downloads/);
  assert.equal(await page.locator("#btnVaultChoose").isDisabled(), true);
});
