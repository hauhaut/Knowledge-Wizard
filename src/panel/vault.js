"use strict";

// ---------- vault ----------
// A workspace as a Markdown note a notes app can open: <title>.md with YAML frontmatter, its summaries, conversation and notes, and
// its images and files under attachments/. Chrome writes into a folder the user chose (File System Access: the handle is kept in the
// handles store, and the browser's permission for it is asked for again when it has been dropped). Firefox cannot write to a
// folder, so it downloads the note, or a zip of the same files when there are attachments.
const vaultSupported = () => "showDirectoryPicker" in window;
const vaultName = text => text.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 100) || "Workspace";
const vaultSlug = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "file";

// The files of a snapshot of a workspace: [{ path, data }], the note first. name is what the note is called.
async function vaultFiles(entry, name) {
  const notes = (await dbRun("notes", "readonly", store => store.index("workspaceId").getAll(entry.id))).sort((a, b) => a.created - b.created);
  const folder = `attachments/${name}/`, files = [], links = [], quote = JSON.stringify;
  const attach = async (file, data, label, embed) => {
    files.push({ path: folder + file, data: typeof data === "string" ? await (await fetch(data)).blob() : data });
    const link = encodeURI(folder + file).replace(/[()]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    // the label is a source's title, from the page it was read from: text, not HTML or a link of its own. Its & < > are written as
    // character references, which are text to a Markdown reader and where it reads raw HTML alike (a backslash is not, there)
    links.push(`- ${embed ? "!" : ""}[${label.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`).replace(/[\\[\]]/g, "\\$&")}](${link})`);
  };
  // a picture is named after its source's title, cut, and then the part that tells the pictures of one source apart
  const picture = (url, ref, title, part = "") => {
    const type = url.match(/^data:image\/(\w+)/)[1];
    return attach(`${ref}-${vaultSlug(title)}${part && "-" + vaultSlug(part)}.${type === "jpeg" ? "jpg" : type}`, url, part ? `${title} ${part}` : title, true);
  };
  for (const s of entry.sources) {
    if (s.image) await picture(s.image.url, s.ref, s.title);
    if (s.previous?.image) await picture(s.previous.image.url, s.ref, s.title, "previous");
    for (const [i, tile] of (s.tiles || []).entries()) await picture(tile.url, s.ref, s.title, `screen ${i + 1}`);
    for (const page of s.pageImages || []) await picture(page.image.url, s.ref, s.title, `page ${page.number}`);
    if (s.pdfBlob) await attach(`${s.ref}-${vaultSlug(s.title.replace(/\.pdf$/i, ""))}.pdf`, s.pdfBlob, s.title, false);
    if (s.file) await attach(`${s.ref}-${vaultName(s.file.name)}`, s.file, s.file.name, false);
  }
  const section = (title, items) => (items.length ? `## ${title}\n\n${items.join("\n\n")}\n\n` : "");
  // the YAML frontmatter; the text of the workspace, with visual cards (visuals.js) as the Markdown they read as and nothing the panel
  // would not draw; then the links to the files written beside the note. Each title, question and text is closed where it ends (a
  // fence or raw HTML it leaves open takes nothing of what follows it) before they are read as the one note they become.
  const note = ([
    "---", `title: ${quote(entry.title)}`, `workspace: ${quote(entry.id)}`, `updated: ${new Date(entry.updated).toISOString()}`, `model: ${quote(entry.model || "")}`,
    ...(entry.sources.length ? ["sources:", ...entry.sources.flatMap(s => [`  - ref: ${s.ref}`, `    title: ${quote(s.title || "")}`, `    url: ${quote(s.url || "")}`, `    kind: ${quote(s.kind || "")}`])] : ["sources: []"]),
    "---", "",
  ].join("\n") + "\n" + visualMarkdown([visualMarkdown(`# ${entry.title}`), "",
    section("Sources", [entry.sources.map(s => visualMarkdown(`- [${s.ref}] ${/^https?:\/\//.test(s.url || "") ? `[${s.title}](${s.url})` : s.title} · ${s.kind}`)).join("\n")].filter(Boolean)) +
    section("Summaries", entry.sources.filter(s => s.summary).map(s => `${visualMarkdown(`### [${s.ref}] ${s.title}`)}\n\n${visualMarkdown(s.summary)}`)) +
    section("Conversation", entry.turns.map(t => `${visualMarkdown(`**Q: ${t.question}**`)}\n\n${visualMarkdown(t.answer)}`)) +
    section("Notes", notes.map(n => `${visualMarkdown(`### ${NOTE_KINDS[n.kind]}: ${n.title}`)}\n\n${visualMarkdown(n.md)}`)),
  ].join("\n")) + section("Attachments", [links.join("\n")].filter(Boolean))).replace(/\n+$/, "\n");
  return [{ path: name + ".md", data: note }, ...files];
}

// The folder the user chose, asking for one the first time
async function vaultChoose() {
  const handle = await showDirectoryPicker({ id: "kw-vault", mode: "readwrite" });
  await dbRun("handles", "readwrite", store => store.put({ id: "vault", handle }));
  renderVault();
  return handle;
}

// A zip with the files stored as they are: images and PDFs are compressed already (APPNOTE.TXT: local file header, central
// directory, end of central directory; version 20, flag 0x0800 for UTF-8 names, method 0)
async function vaultZip(files) {
  const encoder = new TextEncoder(), parts = [], central = [], now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  // a record is its signature and fields [offset, value, width in bytes (2 unless given)]
  const record = (size, signature, fields) => {
    const view = new DataView(new ArrayBuffer(size));
    view.setUint32(0, signature, true);
    for (const [at, value, width = 2] of fields) (width === 4 ? view.setUint32 : view.setUint16).call(view, at, value, true);
    return view.buffer;
  };
  let offset = 0;
  for (const { path, data } of files) {
    const bytes = typeof data === "string" ? encoder.encode(data) : new Uint8Array(await data.arrayBuffer()), name = encoder.encode(path);
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xFFFFFFFF) >>> 0;
    parts.push(record(30, 0x04034b50, [[4, 20], [6, 0x0800], [10, time], [12, date], [14, crc, 4], [18, bytes.length, 4], [22, bytes.length, 4], [26, name.length]]), name, bytes);
    central.push(record(46, 0x02014b50, [[4, 20], [6, 20], [8, 0x0800], [12, time], [14, date], [16, crc, 4], [20, bytes.length, 4], [24, bytes.length, 4], [28, name.length], [42, offset, 4]]), name);
    offset += 30 + name.length + bytes.length;
  }
  const size = central.reduce((n, part) => n + part.byteLength, 0);
  return new Blob([...parts, ...central, record(22, 0x06054b50, [[8, files.length], [10, files.length], [12, size, 4], [16, offset, 4]])], { type: "application/zip" });
}

async function vaultSave() {
  try {
    workspace.id ||= crypto.randomUUID();
    const entry = workspaceSnapshot();
    let name = vaultName(entry.title), folder;
    if (vaultSupported()) {
      folder = (await dbRun("handles", "readonly", store => store.get("vault")))?.handle || await vaultChoose();
      const mode = { mode: "readwrite" };
      if (await folder.queryPermission(mode) !== "granted" && await folder.requestPermission(mode) !== "granted") throw new Error("Permission to write to the vault folder was not granted.");
      // another workspace's note of the same name is left alone; this workspace's own note is replaced
      const own = async candidate => {
        try { return (await (await (await folder.getFileHandle(candidate + ".md")).getFile()).text()).includes(`\nworkspace: ${JSON.stringify(entry.id)}\n`); }
        catch (e) { if (e.name === "NotFoundError") return true; throw e; }
      };
      for (let n = 2; !(await own(name)); n++) name = `${vaultName(entry.title)} (${n})`;
    }
    const files = await vaultFiles(entry, name), attachments = files.length - 1;
    if (!folder) {
      downloadBlob(attachments ? await vaultZip(files) : new Blob([files[0].data], { type: "text/markdown;charset=utf-8" }), name + (attachments ? ".zip" : ".md"));
      $("stats").textContent = `Downloaded ${name}${attachments ? ".zip. Unzip it into your notes folder" : ".md"}.`;
      return;
    }
    for (const { path, data } of files) {
      let dir = folder;
      const parts = path.split("/");
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const out = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable();
      await out.write(data);
      await out.close();
    }
    $("stats").textContent = `Saved "${name}.md"${attachments ? ` and ${attachments} attachment${attachments === 1 ? "" : "s"}` : ""} to ${folder.name}.`;
  } catch (e) {
    if (e.name !== "AbortError") showError("Could not save to the vault: " + e.message);
  }
}

async function renderVault() {
  try {
    const handle = vaultSupported() && (await dbRun("handles", "readonly", store => store.get("vault")))?.handle;
    $("vaultInfo").textContent = !vaultSupported() ? "This browser cannot write to a folder, so Save to vault downloads a Markdown file, or a zip when the workspace has images or files."
      : handle ? `Notes are saved in the folder ${handle.name}.` : "No folder chosen. Choose the folder of your notes app, such as an Obsidian vault, and Save to vault in the workspace menu writes there.";
    $("btnVaultChoose").disabled = !vaultSupported();
    $("btnVaultForget").disabled = !handle;
  } catch (e) { $("vaultInfo").textContent = "Could not read the saved folder: " + e.message; }
}

$("btnSaveVault").addEventListener("click", vaultSave);
$("btnVaultChoose").addEventListener("click", () => vaultChoose().catch(e => { if (e.name !== "AbortError") showError("Could not choose the folder: " + e.message); }));
$("btnVaultForget").addEventListener("click", async () => {
  try { await dbRun("handles", "readwrite", store => store.delete("vault")); }
  catch (e) { showError("Could not forget the folder: " + e.message); }
  renderVault();
});
