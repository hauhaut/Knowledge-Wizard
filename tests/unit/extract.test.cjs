const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = async (n = 50) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

// The PDF a tab shows. A page can put any address in its own query, so a value there is read only where it reaches no further than
// the page does: a public page names public http(s) PDFs, a page on this machine or network names PDFs on its own host, and the
// extension's own reader names the local files the user opened in it. Viewer extensions that wrap the address keep working, and so
// does a page whose own path is the PDF. A value counts as a PDF by its path; ".pdf" in its query or fragment does not.
const PAGES = [
  ["https://attacker.example/?url=file:///C:/Users/OWNER/Documents/private.pdf", ""],
  ["https://attacker.example/?src=file:///C:/Users/OWNER/Documents/private.pdf", ""],
  ["https://attacker.example/?url=http://192.168.1.1/router/status.pdf", ""],
  ["https://attacker.example/?pdfurl=http://127.0.0.1:11434/api/tags%23x.pdf", ""],
  ["https://attacker.example/?url=https%3A%2F%2Fpayroll.corp%2Fsalaries.pdf", ""],
  ["https://attacker.example/?file=https%3A%2F%2Fcdn.example%2Fget.php%3Fname%3Dx.pdf", ""],
  ["https://attacker.example/view?file=//attacker.example/x.pdf", ""],
  ["https://viewer.example/web/viewer.html?file=https%3A%2F%2Fpapers.example%2Ftides.pdf", "https://papers.example/tides.pdf"],
  ["http://nas.lan/viewer?file=http://nas.lan/scans/tides.pdf", "http://nas.lan/scans/tides.pdf"],
  ["http://nas.lan:5000/viewer?file=http://nas.lan/scans/tides.pdf", "http://nas.lan/scans/tides.pdf"],
  ["http://nas.lan/viewer?file=http://192.168.1.1/status.pdf", ""],
  ["http://nas.lan/viewer?file=file:///C:/private.pdf", ""],
  ["chrome-extension://efaidnbmnnnibpcajpcglclefindmkaj/https://papers.example/tides.pdf", "https://papers.example/tides.pdf"],
  ["chrome-extension://otherviewer/web/viewer.html?file=https%3A%2F%2Fpapers.example%2Ftides.pdf", "https://papers.example/tides.pdf"],
  ["chrome-extension://otherviewer/web/viewer.html?file=file%3A%2F%2F%2FC%3A%2Fprivate.pdf", ""],
  ["chrome-extension://kw/src/sources/pdf-reader.html?url=file%3A%2F%2F%2FC%3A%2FUsers%2Fme%2Ftides.pdf&page=2&title=Tides", "file:///C:/Users/me/tides.pdf"],
  ["chrome-extension://kw/src/sources/pdf-reader.html?url=http%3A%2F%2Fnas.lan%2Ftides.pdf&page=1", "http://nas.lan/tides.pdf"],
  ["https://papers.example/tides.pdf", "https://papers.example/tides.pdf"],
  ["https://papers.example/tides.pdf?download=1", "https://papers.example/tides.pdf?download=1"],
  ["file:///C:/Users/me/tides.pdf", "file:///C:/Users/me/tides.pdf"],
  ["https://papers.example/tides", ""],
];

test("a PDF named in a page's address is read only where the page itself could reach it", () => {
  const h = panel();
  h.chrome.runtime.getURL = path => "chrome-extension://kw/" + path;
  assert.deepEqual(PAGES.map(([url]) => [url, h.run(`getPdfUrl(${JSON.stringify(url)})`)]), PAGES);
});

test("Summarize on a page whose address names a local or network PDF reads the page, and nothing at that address", async () => {
  for (const named of ["file:///C:/Users/OWNER/Documents/private.pdf", "http://192.168.1.1/router/status.pdf"]) {
    const h = panel({ route: () => new Response("%PDF-1.4\n%%EOF", { headers: { "content-type": "application/pdf" } }) });
    await h.run("init()");
    const page = "https://attacker.example/landing?url=" + named;
    h.chrome.tabs.get = async id => ({ id, url: page, title: "A recipe page", windowId: 1 });
    const done = h.run(`summarize("auto", 202)`);
    for (let i = 0; i < 200 && !h.calls.length; i++) await tick(1);
    h.run("aborter?.abort()"); await done;
    assert.deepEqual(h.other.filter(o => o.url === named), [], named);
    assert.equal(h.run("workspace.sources[0].kind"), "article", "the page itself was read");
    assert.match(JSON.stringify(h.calls[0]?.body.messages), /page text page text/);
  }
});

// A viewer page may name a public PDF on another site, and it is read, but without the reader's cookies for that site: naming an
// address must not lend a page the reader's session there. A PDF on the page's own host, and one the tab shows itself, keep it.
test("a PDF named by a page of another site is read without the user's cookies; the page's own keeps them", async () => {
  for (const [page, pdf, credentials] of [
    ["https://viewer.example/web/viewer.html?file=https%3A%2F%2Fpapers.example%2Ftides.pdf", "https://papers.example/tides.pdf", "omit"],
    ["https://papers.example/viewer?file=https%3A%2F%2Fpapers.example%2Ftides.pdf", "https://papers.example/tides.pdf", "include"],
    ["https://papers.example/tides.pdf", "https://papers.example/tides.pdf", "include"],
  ]) {
    const h = panel({ route: () => new Response("%PDF-1.4\n%%EOF", { headers: { "content-type": "application/pdf" } }) });
    await h.run("init()");
    h.chrome.tabs.get = async id => ({ id, url: page, title: "Tides", windowId: 1 });
    await h.run(`extract("auto", 202, new AbortController().signal).catch(() => {})`); // the stand-in is no real PDF: only the request counts
    assert.deepEqual(h.other.filter(o => o.url === pdf).map(o => o.options.credentials), [credentials], page);
  }
});

// The cookies are decided for each address the download reaches, not for the first: a PDF on the page's own host whose server answers the
// panel with a redirect to another site reaches that site without the user's session there, as a PDF the page names there directly does.
// A tab that shows a local file has no web host of its own. The PDF a tab shows itself, a viewer extension's included, and one on the
// page's own host that stays there, keep the cookies.
test("each address a tab's PDF download reaches gets the user's cookies only on the tab's own host", async () => {
  const BANK = "https://bank.example/statement.pdf", ATTACKER = "https://attacker.example";
  for (const [page, hops, document] of [
    [`${ATTACKER}/landing?url=${ATTACKER}/r.pdf`, [[`${ATTACKER}/r.pdf`, "include"], [BANK, "omit"]]],
    [`${ATTACKER}/doc.pdf`, [[`${ATTACKER}/doc.pdf`, "include"], [BANK, "omit"]]],
    [`${ATTACKER}/download?id=5`, [[`${ATTACKER}/download?id=5`, "include"], [BANK, "omit"]], true], // the tab's document is the PDF
    [`file:///C:/Users/me/evil.html?url=${BANK}`, [[BANK, "omit"]]],
    [BANK, [[BANK, "include"]]],
    ["https://bank.example/statement-2026.pdf", [["https://bank.example/statement-2026.pdf", "include"], [BANK, "include"]]],
    [`chrome-extension://efaidnbmnnnibpcajpcglclefindmkaj/${BANK}`, [[BANK, "include"]]],
  ]) {
    const moved = hops.length > 1 && hops[0][0];
    const h = panel({ route: url => url === moved ? new Response(null, { status: 302, headers: { location: BANK } }) : new Response("%PDF-1.4\n%%EOF", { headers: { "content-type": "application/pdf" } }) });
    await h.run("init()");
    h.chrome.runtime.getURL = path => "chrome-extension://kw/" + path;
    h.chrome.tabs.get = async id => ({ id, url: page, title: "Statement", windowId: 1 });
    if (document) h.chrome.scripting.executeScript = async () => [{ result: { pdfUrl: page } }];
    await h.run(`extract("auto", 202, new AbortController().signal).catch(() => {})`); // the stand-in is no real PDF: only the requests count
    assert.deepEqual(h.other.filter(o => /(bank|attacker)\.example/.test(o.url)).map(o => [o.url, o.options.credentials]), hops, page);
  }
});

// A tab that shows a recording by its own address is downloaded for transcription as a tab's PDF is: the user's cookies go only to the
// tab's own host at every redirect, and no redirect leads from the internet to this machine or its network (README: "never through a
// redirect to your own network")
test("a recording a tab shows is downloaded with the user's cookies only on the tab's own host, and never through a redirect to this network", async () => {
  const CLIP = "https://videos.example/clip.webm";
  for (const [to, hops, outcome] of [
    [null, [[CLIP, "include"]], "words"],
    ["https://cdn.videos.example/clip.webm", [[CLIP, "include"], ["https://cdn.videos.example/clip.webm", "omit"]], "words"],
    ["https://bank.example/statement", [[CLIP, "include"], ["https://bank.example/statement", "omit"]], "words"],
    ["http://192.168.1.1/admin", [[CLIP, "include"]], "it redirects to 192.168.1.1, which is on this machine or a private network"],
  ]) {
    const seen = [], media = url => Object.defineProperty(new Response("webm", { headers: { "content-type": "video/webm" } }), "url", { value: url });
    const h = panel({ route: (url, options) => {
      seen.push([url, options.credentials]);
      if (url !== CLIP || !to) return media(url);
      if (options.redirect === "manual") return new Response(null, { status: 302, headers: { location: to } });
      seen.push([to, options.credentials]); return media(to); // fetch follows a redirect unless told not to, with the same credentials
    } });
    await h.run("init()");
    h.chrome.tabs.get = async id => ({ id, url: CLIP, title: "Clip", windowId: 1 });
    h.chrome.scripting.executeScript = async () => [{ result: { mediaUrl: CLIP } }];
    h.ctx.transcribeMedia = async () => ({ kind: "video", text: "words" }); // the browser's audio decoder, which node does not have
    const got = await h.run(`extract("auto", 202, new AbortController().signal).then(s => s.text, e => e.message)`);
    assert.deepEqual([seen.filter(([url]) => !url.includes("localhost")), got], [hops, outcome], to || CLIP);
  }
});

// one second of silence as a 16 kHz mono WAV file
const wav = () => {
  const out = new DataView(new ArrayBuffer(44 + 32000)), text = (at, s) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); out.setUint32(4, 36 + 32000, true); text(8, "WAVEfmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, 16000, true); out.setUint32(28, 32000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); text(36, "data"); out.setUint32(40, 32000, true);
  return out.buffer;
};

// Research and digests read what nobody picked by hand, so a recording among their results is not posted to the transcription server
// (a hosted, billed one if that is what is set); a recording's address the user adds is transcribed (README: "You can also attach a
// recording or add its direct address").
test("an automated read of a recording is unreadable and sends nothing to transcription; an address added by hand is transcribed", async () => {
  for (const [url, type] of [["https://podcast.example/episode", "audio/mpeg"], ["https://cdn.example/clip.mp4", "application/octet-stream"], ["https://cdn.example/clip.mp4", "video/mp4"]]) {
    const h = panel({ stored: { rememberHistory: false, audio: { preset: "", base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" } }, route: address => {
      if (/\/audio\/transcriptions$/.test(address)) return Response.json({ language: "en", segments: [{ start: 0, end: 1, text: "words from the recording" }] });
      return Object.defineProperty(new Response(wav(), { headers: { "content-type": type } }), "url", { value: address });
    } });
    await h.run("loadCfg()");
    h.ctx.decodeSamples = async () => new Float32Array(16000); // the browser's audio decoder, which node does not have
    const posts = () => h.other.filter(o => o.options.method === "POST").map(o => o.url);
    assert.match(await h.run(`fetchSource(${JSON.stringify(url)}, AbortSignal.timeout(5000), true).then(p => p.text, e => "unreadable: " + e.message)`), /^unreadable: /, url);
    assert.deepEqual(posts(), [], url);
    assert.match(await h.run(`fetchSource(${JSON.stringify(url)}, AbortSignal.timeout(5000)).then(p => p.text, e => e.message)`), /words from the recording/);
    assert.deepEqual(posts(), ["https://api.groq.com/openai/v1/audio/transcriptions"]);
  }
});
