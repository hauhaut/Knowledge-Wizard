const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFile, mkdir } = require("node:fs/promises");
const { join } = require("node:path");
const harness = require("./harness.cjs");
const { openPanel, visualPdf } = harness;

// a second saved server, without running discovery
const addServer = (page, base) => page.evaluate(async base => {
  const conn = newConnection("local", base);
  await saveCfg({ connections: [...cfg.connections, conn] });
  return conn.id;
}, base);

for (const mode of ["auto", "visual"]) test(`${mode} summaries retain the full source prefix on follow-up questions`, async t => {
  const page = await openPanel(t);
  const requests = await page.evaluate(async mode => {
    await saveCfg({ contextTokens: 2000000 }); // a window that holds the whole 1,000,000-character source, so nothing is cut to fit
    const execute = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async args => {
      const result = await execute(args);
      if (result[0].result.text) result[0].result.text = "Evidence from the document. ".repeat(40000).slice(0, 1000000);
      return result;
    };
    await summarize(mode, 1);
    for (const question of ["What supports this?", "Explain the conclusion."]) {
      document.getElementById("chatInput").value = question;
      await sendFollowUp();
    }
    return testRequests.map(r => r.body);
  }, mode);
  const [summary, first, second] = requests.map(r => r.messages);
  assert.deepEqual(summary[0], first[0], "the system message must not invalidate the document cache");
  if (mode === "auto") assert.ok(summary[1].content.startsWith(first[1].content), "summary instructions follow the reusable source text");
  else assert.deepEqual(summary[1].content.slice(0, first[1].content.length), first[1].content, "image parts and their labels also stay in the reusable prefix");
  assert.deepEqual(first.slice(0, 2), second.slice(0, 2));
  const text = typeof first[1].content === "string" ? first[1].content : first[1].content[0].text;
  assert.ok(text.includes("Evidence from the document. ".repeat(40000).slice(0, 1000000)), "keep the full configured source budget");
  assert.match(text, /\[S1\]/);
  assert.equal(requests[0].max_tokens, 5000 + 32000, "medium answer limit plus the 32,000 headroom of a server that does not report its levels");
});

test("request timing includes source preparation and survives reopening history", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    const now = Date.now, execute = chrome.scripting.executeScript, realFetch = fetch;
    window.testNow = 1000; Date.now = () => testNow;
    chrome.scripting.executeScript = async args => { testNow = 3000; return execute(args); };
    fetch = (...args) => { if (String(args[0]).endsWith("/v1/chat/completions")) testNow = 8000; return realFetch(...args); };
    try { await summarize("auto", 1); }
    finally { Date.now = now; chrome.scripting.executeScript = execute; fetch = realFetch; }
  });
  assert.deepEqual(await page.evaluate(() => workspace.lastUsage.timing), { preparationMs: 2000, firstTokenMs: 5000, firstAnswerMs: 5000, totalMs: 7000 });
  await page.reload();
  await page.waitForFunction(() => workspace.lastUsage?.timing);
  await page.locator("#tabSources").click();
  await page.locator(".context-details summary").click();
  assert.equal(await page.locator("#timingInfo").isVisible(), true);
  assert.match(await page.locator("#timingInfo").textContent(), /Preparation 2\.0s.*first token 5\.0s/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("model picker opens connection settings and Back restores keyboard focus", async t => {
  const page = await openPanel(t);
  await page.locator("#chip").click();
  assert.equal(await page.locator("#modelMenu").isVisible(), true);
  await page.getByRole("button", { name: "Connections and settings" }).click();
  assert.equal(await page.locator("#viewSettings").isVisible(), true);
  await page.locator("#btnBack").click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "chip");
});

test("History waits for the latest workspace name to finish saving", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await addTabSources(testTabs.slice(0, 1));
    const store = storeHistory;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    window.releaseHistoryWrite = release;
    storeHistory = async (action, value) => { if (action === "put") await pending; return store(action, value); };
  });
  await page.locator("#workspaceName").fill("Research report");
  await page.locator("#btnHistory").click();
  await page.evaluate(() => releaseHistoryWrite());
  await page.waitForFunction(() => document.getElementById("historyList").textContent.includes("Research report"), null, { timeout: 3000 });
});

test("connection picker finds, filters, selects and checks models", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => testModels.push({ id: "alternate-model", context_length: 250000 }));
  await page.locator("#gear").click();
  await page.locator("#hosts").fill("model.test:80");
  await page.locator("#btnScan").click();
  await page.locator(".model").first().waitFor();
  assert.equal(await page.locator(".model").count(), 2);
  await page.locator("#modelFilter").fill("alternate");
  assert.equal(await page.locator(".model").count(), 1);
  await page.locator('.model input[type="radio"]').check();
  await page.locator("#btnCheck").click();
  await page.waitForFunction(() => document.getElementById("connectionStatus").textContent.startsWith("Connected"));
  assert.equal(await page.evaluate(() => cfg.model), "alternate-model");
});

test("connection errors stay visible during first-time setup", async t => {
  const page = await openPanel(t, { noModel: true });
  await page.locator("#btnGo").click();
  assert.equal(await page.locator("#err").isVisible(), true);
  assert.equal(await page.locator("#err").getAttribute("role"), "alert");
});

test("stream updates preserve reading position and offer Jump to latest", async t => {
  const page = await openPanel(t);
  const top = await page.evaluate(() => {
    const out = document.getElementById("out");
    renderInto(document.getElementById("sumBody"), "A paragraph.\n\n".repeat(100));
    out.scrollTop = 60;
    renderInto(document.getElementById("sumBody"), "A paragraph.\n\n".repeat(110));
    return out.scrollTop;
  });
  assert.equal(top, 60);
  await page.locator("#jumpLatest").click();
  assert.ok(await page.evaluate(() => { const el = document.getElementById("out"); return el.scrollHeight - el.scrollTop - el.clientHeight < 2; }));
});

test("conversation source stays pinned when the active browser tab changes", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize("auto"));
  await page.evaluate(async () => { testTabs[0].active = false; testTabs[1].active = true; await refreshTarget(); });
  assert.match(await page.locator("#target").textContent(), /Document 1/);
  assert.equal(await page.locator("#newPage").isVisible(), true);
});

for (const width of [320, 380, 480]) test(`reader and attachment composer fit a ${width}px panel`, async t => {
  const page = await openPanel(t, { width });
  await page.evaluate(async () => {
    testAnswers.push("Paragraph with useful details.\n\n".repeat(100));
    await summarize("auto");
    await addFiles([new File(["extra context"], "quarterly_research_notes_".repeat(8) + ".txt")]);
  });
  const size = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
    composer: document.getElementById("chatRow").getBoundingClientRect().bottom }));
  assert.equal(size.width, width);
  assert.ok(size.height <= 780, `document height ${size.height}`);
  assert.ok(size.composer <= 780, `composer bottom ${size.composer}`);
});

test("Markdown renders links, fenced code and tables with copy controls", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    testAnswers.push("# Findings\n\n[Reference](https://example.test/reference)\n\n```js\nconst answer = 42;\n```\n\n| Item | Value |\n|---|---|\n| A | 42 |\n");
    await summarize("auto");
  });
  assert.equal(await page.locator("#sumBody a").count(), 1);
  assert.equal(await page.locator("#sumBody table").count(), 1);
  await page.locator("#sumBody .copy-code").click();
  assert.equal(await page.evaluate(() => testCopied), "const answer = 42;\n");
  await page.locator("#copySummary").click();
  assert.match(await page.evaluate(() => testCopied), /\| Item \| Value \|/);
});

test("source view shows the extracted text used by the conversation", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize("auto"));
  assert.equal(await page.locator("#tabSources").count(), 1);
  await page.locator("#tabSources").click();
  assert.match(await page.locator("#sourceText").textContent(), /Source 1 full text/);
  await page.locator("#tabSummary").click();
  assert.equal(await page.locator("#sumBody").isVisible(), true);
});

test("history survives reload, resumes full context and can be deleted", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize("auto"));
  assert.equal(await page.locator("#btnHistory").count(), 1);
  await page.reload();
  await page.locator("#btnHistory").click();
  await page.locator(".history-open").first().click();
  await page.locator("#chatRow").waitFor({ state: "visible" });
  assert.match(await page.locator("#sumBody").textContent(), /concrete summary/);
  await page.locator("#chatInput").fill("What supports that?");
  await page.evaluate(() => sendFollowUp());
  assert.match(await page.evaluate(() => testRequests.at(-1).body.messages[1].content), /Source 1 full text/);
  await page.locator("#btnHistory").click();
  await page.locator(".history-delete").click();
  await page.locator(".history-open").waitFor({ state: "detached" });
  assert.equal(await page.locator(".history-open").count(), 0);
});

// README, History: it deletes a workspace, and entries stay until you delete them. Deleting the open one, even while it answers, leaves
// nothing that a later answer or keystroke could save again.
test("deleting the open workspace from History, while it answers, starts a new one that nothing brings back", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize("auto"));
  await page.evaluate(() => { testHold = true; });
  await page.locator("#chatInput").fill("A private question");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 2);
  await page.locator("#btnHistory").click();
  await page.locator(".history-delete").click();
  await page.locator(".history-open").waitFor({ state: "detached" });
  await page.evaluate(() => testRequests[1].finish("A private answer."));
  await page.locator("#btnHistoryBack").click();
  await page.locator("#chatInput").fill("a draft typed afterwards");
  await page.waitForTimeout(600); // the draft is saved 300 ms after the last keystroke
  await page.evaluate(() => historyWrites);
  assert.deepEqual(await page.evaluate(() => storeHistory("getAll").then(all => all.map(e => e.title))), ["a draft typed afterwards"]);
  assert.deepEqual(await page.evaluate(() => [testRequests[1].signal.aborted, workspace.sources.length, conversationTurns.length, document.querySelectorAll("#thread .turn").length]), [true, 0, 0, 0]);
});

test("Markdown export contains source references and the conversation", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize("auto"));
  assert.equal(await page.locator("#btnExport").count(), 1);
  await page.locator("#btnWorkspaceMenu").click();
  const downloaded = page.waitForEvent("download");
  await page.locator("#btnExport").click();
  const download = await downloaded;
  const markdown = await readFile(await download.path(), "utf8");
  assert.match(markdown, /https:\/\/example.test\/doc-1/);
  assert.match(markdown, /A concrete summary/);
  assert.ok(download.suggestedFilename().endsWith(".md"));
});

test("disabling history stops future saves", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  assert.equal(await page.locator("#rememberHistory").count(), 1);
  await page.locator("#rememberHistory").uncheck();
  await page.locator("#btnBack").click();
  await page.evaluate(() => summarize("auto"));
  await page.locator("#btnHistory").click();
  assert.equal(await page.locator(".history-open").count(), 0);
});

test("workspace adds selected tabs through the Sources controls", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#btnAddSources").count(), 1);
  await page.locator("#btnAddSources").click();
  await page.locator("#btnTabs").click();
  await page.locator('#tabChoices input[value="1"]').check();
  await page.locator('#tabChoices input[value="2"]').check();
  await page.locator("#btnAddTabs").click();
  assert.equal(await page.locator(".source-card").count(), 2);
  await page.locator("#btnGo").click();
  await page.waitForFunction(() => document.getElementById("btnStop").hidden);
  assert.equal(await page.evaluate(() => workspace.sources.filter(s => s.status === "ready").length), 2, await page.evaluate(() => workspace.sources.map(s => s.error).join("; ")));
});

test("new page captures immediately enable their source controls", async t => {
  const page = await openPanel(t);
  await page.locator("#tabSources").click();
  await page.locator("#btnCapture").click();
  await page.waitForFunction(() => !aborter && workspace.sources.length === 1);
  assert.equal(await page.locator(".source-include").isEnabled(), true);
  assert.equal(await page.locator(".recapture-source").isEnabled(), true);
  assert.equal(await page.locator('.source-card button[aria-label^="Remove"]').isEnabled(), true);
  await page.locator('.source-card button[aria-label^="Remove"]').click();
  assert.equal(await page.locator(".source-card").count(), 0);
});

test("concurrent Thinking counters update independently without rebuilding source cards", async t => {
  const page = await openPanel(t, { width: 320 });
  await page.evaluate(async () => {
    await addTabSources(testTabs.slice(0, 3));
    const realFetch = fetch;
    window.thinkingStreams = [];
    fetch = async (url, options) => String(url).endsWith("/v1/chat/completions")
      ? new Response(new ReadableStream({ start(controller) { thinkingStreams.push(controller); } }))
      : realFetch(url, options);
    window.batch = runWorkspace();
  });
  await page.waitForFunction(() => thinkingStreams.length === 3);
  await page.evaluate(() => thinkingStreams.forEach((stream, i) => stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: "Thinking privately" } }], usage: { completion_tokens: (i + 1) * 100 } }) + '\n\n'))));
  await page.waitForFunction(() => [...document.querySelectorAll(".source-status")].every(el => el.textContent.includes(" tokens)")));
  assert.deepEqual(await page.locator(".source-status").allTextContents(), ["Thinking (0.1k tokens)…", "Thinking (0.2k tokens)…", "Thinking (0.3k tokens)…"]);
  await page.evaluate(() => {
    window.counterNode = document.querySelector(".source-status");
    thinkingStreams[0].enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"More reasoning"}}],"usage":{"completion_tokens":4700}}\n\n'));
  });
  await page.waitForFunction(() => document.querySelector(".source-status").textContent === "Thinking (4.7k tokens)…");
  assert.equal(await page.evaluate(() => counterNode === document.querySelector(".source-status")), true);
  await page.locator("#tabSources").click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.evaluate(() => renderSources());
  assert.equal(await page.locator(".source-status").first().textContent(), "Thinking (4.7k tokens)…");
  await page.evaluate(async () => {
    for (const stream of thinkingStreams) {
      stream.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Answer"}}]}\n\ndata: [DONE]\n\n'));
      stream.close();
    }
    await window.batch;
  });
  assert.deepEqual(await page.locator(".source-status").allTextContents(), ["Ready", "Ready", "Ready"]);
});

for (const concurrency of [3, 4]) test(`workspace limits model requests to ${concurrency} concurrent streams`, async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#btnAddSources").count(), 1);
  await page.evaluate(async concurrency => {
    cfg.concurrency = concurrency;
    await addTabSources(testTabs);
    testHold = true;
    window.batch = runWorkspace();
  }, concurrency);
  await page.waitForFunction(n => testRequests.length === n, concurrency);
  assert.equal(await page.evaluate(() => testRequests.length), concurrency);
  await page.evaluate(() => testRequests[0].finish());
  await page.waitForFunction(n => testRequests.length === n + 1, concurrency);
  await page.evaluate(async () => { testHold = false; testRequests.forEach(r => r.finish()); await window.batch; });
  assert.equal(await page.evaluate(() => workspace.sources.filter(s => s.status === "ready").length), 5);
});

test("Stop preserves queued documents and retry completes the workspace", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#btnAddSources").count(), 1);
  await page.evaluate(async () => { await addTabSources(testTabs); testHold = true; window.batch = runWorkspace(); });
  await page.waitForFunction(() => testRequests.length === 3);
  await page.locator("#btnStop").click();
  await page.evaluate(() => window.batch);
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => s.status)), ["stopped", "stopped", "stopped", "queued", "queued"]);
  assert.equal(await page.evaluate(() => testRequests.every(r => r.signal.aborted)), true);
  await page.evaluate(async () => { testHold = false; await runWorkspace(); });
  assert.equal(await page.evaluate(() => workspace.sources.every(s => s.status === "ready")), true);
});

test("one failed source leaves successful summaries intact and retries independently", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#btnAddSources").count(), 1);
  await page.evaluate(async () => { await addTabSources(testTabs.slice(0, 2)); testHold = true; window.batch = runWorkspace(); });
  await page.waitForFunction(() => testRequests.length === 2);
  await page.evaluate(async () => { testRequests[0].finish("Server busy", 503); testRequests[1].finish("Successful second source"); await window.batch; });
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => s.status)), ["error", "ready"]);
  await page.evaluate(async () => { testHold = false; await runWorkspace(workspace.sources[0].id); });
  assert.equal(await page.evaluate(() => testRequests.length), 3);
  assert.equal(await page.evaluate(() => workspace.sources[1].summary), "Successful second source");
});

test("questions across sources include each document and report the shared budget", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#btnAddSources").count(), 1);
  await page.evaluate(async () => { cfg.workspaceChars = 6000; await addTabSources(testTabs.slice(0, 4)); await runWorkspace(); });
  await page.locator("#chatInput").fill("Compare all four documents");
  await page.evaluate(() => sendFollowUp());
  const context = await page.evaluate(() => testRequests.at(-1).body.messages.map(m => m.content).join("\n"));
  for (let i = 1; i <= 4; i++) assert.match(context, new RegExp(`Source ${i} full text`));
  assert.match(context, /\[S4\]/);
  assert.match(context, /A concrete summary/);
  assert.match(await page.locator("#workspaceBudget").textContent(), /6,000 of/);
  await page.reload();
  await page.locator("#btnHistory").click();
  await page.locator(".history-open").first().click();
  await page.waitForFunction(() => workspace.sources.length === 4);
  assert.equal(await page.evaluate(() => conversationTurns.length), 1);
});

test("local files can start a workspace before any page summary", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#workspaceFiles").count(), 1);
  await page.locator("#workspaceFiles").setInputFiles([
    { name: "alpha.txt", mimeType: "text/plain", buffer: Buffer.from("Alpha document data. ".repeat(100)) },
    { name: "beta.md", mimeType: "text/markdown", buffer: Buffer.from("Beta document data. ".repeat(100)) },
  ]);
  await page.waitForFunction(() => workspace.sources.length === 2);
  await page.evaluate(() => runWorkspace());
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => s.status)), ["ready", "ready"]);
  assert.match(await page.evaluate(() => workspace.sources[1].text), /Beta document data/);
});

test("rebuilding workspace summaries preserves the reader's position", async t => {
  const page = await openPanel(t);
  const top = await page.evaluate(async () => {
    await addTabSources(testTabs.slice(0, 2));
    testAnswers.push("Details.\n\n".repeat(100), "More details.\n\n".repeat(100));
    await runWorkspace();
    document.getElementById("out").scrollTop = 120;
    renderWorkspace();
    return document.getElementById("out").scrollTop;
  });
  assert.equal(top, 120);
});

test("late attachment parsing cannot cross into a new workspace", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize("auto");
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    window.fileReading = addFiles([{ name: "old.txt", type: "text/plain", text: () => pending }]);
    document.getElementById("btnNewWorkspace").click();
    finish("Old context file");
    await window.fileReading;
  });
  assert.equal(await page.evaluate(() => attachments.length), 0);
});

test("attachment sources remain inspectable after a completed follow-up", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize("auto");
    await addFiles([new File(["Supporting document data"], "support.txt")]);
    document.getElementById("chatInput").value = "Use the attachment";
    await sendFollowUp();
    selectReader("sources");
  });
  assert.equal(await page.locator("#sourceSelect option").count(), 2);
  await page.locator("#sourceSelect").selectOption({ index: 1 });
  assert.match(await page.locator("#sourceText").textContent(), /Supporting document data/);
});

test("a single-page summary safely replaces an active document batch", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => { await addTabSources(testTabs); testHold = true; window.batch = runWorkspace(); });
  await page.waitForFunction(() => testRequests.length === 3);
  await page.evaluate(async () => { testHold = false; testAnswers.push("Replacement summary"); await summarize("auto", 5); await window.batch; });
  assert.equal(await page.evaluate(() => workspace.sources.length), 1);
  assert.match(await page.locator("#target").textContent(), /Document 5/);
  assert.match(await page.locator("#sumBody").textContent(), /Replacement summary/);
  assert.equal(await page.locator("#btnGo").isEnabled(), true);
});

test("plain preformatted text has a working copy action", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => renderInto(document.getElementById("sumBody"), "<pre>Plain preformatted text</pre>"));
  await page.locator(".copy-code").click();
  assert.equal(await page.evaluate(() => testCopied), "Plain preformatted text");
});

for (const view of ["main", "settings", "sources", "history"]) test(`${view} view passes automated accessibility checks`, async t => {
  const page = await openPanel(t);
  await page.evaluate(async view => {
    await addTabSources(testTabs.slice(0, 2)); await runWorkspace();
    if (view === "sources") selectReader("sources"); else showView(view);
  }, view);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target), help: v.help })));
  assert.deepEqual(violations, []);
});

test("workspace extracts a real 220-page PDF with bundled PDF.js", async t => {
  const page = await openPanel(t);
  const pages = 220, objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>"];
  const kids = [];
  for (let p = 1; p <= pages; p++) {
    const id = objects.length + 1;
    kids.push(`${id} 0 R`);
    const stream = `BT /F1 9 Tf 40 750 Td 11 TL (PAGE ${p}) Tj T*\n` + `(Document text ${"x".repeat(60)}) Tj T*\n`.repeat(45) + "ET";
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${pages} /Kids [${kids.join(" ")}] >>`;
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(n => String(n).padStart(10, "0") + " 00000 n \n").join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  await page.locator("#workspaceFiles").setInputFiles({ name: "long-document.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await page.waitForFunction(() => workspace.sources.length === 1);
  await page.evaluate(() => runWorkspace());
  const parsed = await page.evaluate(() => ({ status: workspace.sources[0].status, pages: workspace.sources[0].pagesRead, chars: workspace.sources[0].text.length, tail: workspace.sources[0].text.includes("PAGE 220") }));
  assert.equal(parsed.status, "ready");
  assert.equal(parsed.pages, 220);
  assert.ok(parsed.chars > 700000);
  assert.equal(parsed.tail, true);
});

test("visible-page mode sends full-resolution pixels even on a canvas-only page", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#inputMode").count(), 1);
  await page.evaluate(() => { chrome.scripting.executeScript = async () => [{ result: { error: "could not find readable text on this page" } }]; });
  await page.locator("#inputMode").selectOption("visual");
  await page.locator("#btnGo").click();
  await page.waitForFunction(() => !aborter && conversationSource?.status === "ready");
  const parts = await page.evaluate(() => testRequests[0].body.messages[1].content);
  assert.ok(parts.some(p => p.type === "image_url" && p.image_url.url.startsWith("data:image/png;base64,")));
  assert.deepEqual(await page.evaluate(() => [conversationSource.image.width, conversationSource.image.height]), [2400, 1200]);
  await page.locator("#tabSources").click();
  assert.equal(await page.locator("#sourceImage").isVisible(), true);
});

test("capture rejects a tab switch before any pixels are sent", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#inputMode").count(), 1);
  await page.evaluate(async () => {
    const capture = chrome.tabs.captureVisibleTab;
    chrome.tabs.captureVisibleTab = async () => { const image = await capture(); testTabs[0].active = false; testTabs[1].active = true; return image; };
    await summarize("visual", 1);
  });
  assert.equal(await page.evaluate(() => testRequests.length), 0);
  assert.match(await page.locator("#err").textContent(), /tab.*changed|active.*tab/i);
});

test("fresh follow-ups replace the old page image and retain the conversation", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#refreshCapture").count(), 1);
  await page.evaluate(async () => { await summarize("visual", 1); window.oldImage = conversationSource.image.url; testCaptureValue = "99"; });
  await page.locator("#refreshCapture").check();
  await page.locator("#chatInput").fill("What changed on the dashboard?");
  await page.evaluate(() => sendFollowUp());
  const result = await page.evaluate(() => {
    const messages = testRequests.at(-1).body.messages;
    return { images: messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === "image_url").map(p => p.image_url.url) : []), oldImage, summary: messages.some(m => m.role === "assistant") };
  });
  assert.equal(result.images.length, 1);
  assert.notEqual(result.images[0], result.oldImage);
  assert.equal(result.summary, true);
});

test("image attachments and pasted images reach the model and survive history", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize("auto");
    const png = await (await fetch(await chrome.tabs.captureVisibleTab())).blob();
    await addFiles([new File([png], "dashboard.png", { type: "image/png" })]);
  });
  assert.equal(await page.evaluate(() => attachments.length), 1);
  await page.locator("#chatInput").fill("Read the dashboard");
  await page.evaluate(() => sendFollowUp());
  assert.equal(await page.evaluate(() => testRequests.at(-1).body.messages.at(-1).content.filter(p => p.type === "image_url").length), 1);
  await page.reload(); await page.locator("#btnHistory").click(); await page.locator(".history-open").first().click();
  await page.locator("#chatRow").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => workspace.sources.filter(s => s.image).length), 1);
  await page.evaluate(async () => {
    const png = await (await fetch(await chrome.tabs.captureVisibleTab())).blob();
    const data = new DataTransfer(); data.items.add(new File([png], "pasted.png", { type: "image/png" }));
    document.getElementById("chatInput").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => attachments.length === 1);
});

test("focus area crops original pixels and attaches them to a follow-up", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize("visual", 1));
  await page.locator("#tabSources").click();
  await page.locator("#btnFocusArea").click();
  assert.equal(await page.locator("#focusDialog").count(), 1);
  await page.locator("#focusDialog").waitFor({ state: "visible" });
  for (const [id, value] of [["cropX", "1780"], ["cropY", "40"], ["cropWidth", "420"], ["cropHeight", "100"]]) await page.locator("#" + id).fill(value);
  await page.locator("#btnUseCrop").click();
  await page.waitForFunction(() => attachments.length === 1);
  const crop = await page.evaluate(async () => {
    const image = attachments[0].image;
    const bitmap = await createImageBitmap(await (await fetch(image.url)).blob());
    const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0); bitmap.close();
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    return { width: image.width, height: image.height, containsText: pixels.some((v, i) => i % 4 !== 3 && v < 100) };
  });
  assert.deepEqual(crop, { width: 420, height: 100, containsText: true });
  await page.locator("#chatInput").fill("Read this focused dashboard");
  await page.evaluate(() => sendFollowUp());
  assert.equal(await page.evaluate(() => testRequests.at(-1).body.messages.at(-1).content.filter(p => p.type === "image_url").length), 1);
});

test("image sources join a text workspace without consuming its text budget", async t => {
  const page = await openPanel(t);
  await page.locator("#tabSources").click();
  await page.locator("#btnCurrentTab").click();
  await page.locator("#btnCapture").click();
  await page.waitForFunction(() => workspace.sources.length === 2 && !aborter);
  await page.evaluate(() => runWorkspace());
  const result = await page.evaluate(() => ({ ready: workspace.sources.filter(s => s.status === "ready").length,
    imageCount: chatMessages[1].content.filter(p => p.type === "image_url").length,
    refs: chatMessages[1].content[0].text.includes("[S1]") && chatMessages[1].content[0].text.includes("[S2]") }));
  assert.deepEqual(result, { ready: 2, imageCount: 1, refs: true });
});

test("failed image follow-up preserves the draft, attachments and committed conversation", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize("visual", 1); window.savedMessages = JSON.stringify(chatMessages); window.savedImage = conversationSource.image.url;
    const png = await (await fetch(await chrome.tabs.captureVisibleTab())).blob();
    await addFiles([new File([png], "extra.png", { type: "image/png" })]); testHold = true; testCaptureValue = "99";
  });
  await page.locator("#refreshCapture").check();
  await page.locator("#chatInput").fill("Read both images");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => testRequests.length === 2);
  await page.evaluate(() => testRequests.at(-1).finish("image input is not supported", 400));
  await page.waitForFunction(() => !aborter);
  assert.equal(await page.locator("#chatInput").inputValue(), "Read both images");
  assert.deepEqual(await page.evaluate(() => [attachments.length, JSON.stringify(chatMessages) === savedMessages, conversationSource.image.url === savedImage]), [1, true, true]);
  assert.match(await page.locator("#err").textContent(), /selected model and server accept image input/);
});

test("repeated refreshes survive history and workspace conversion without old page images", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize("visual", 1); document.getElementById("refreshCapture").checked = true;
    for (const value of ["99", "123"]) {
      testCaptureValue = value; document.getElementById("chatInput").value = "Read the current value " + value; await sendFollowUp();
    }
  });
  await page.reload(); await page.locator("#btnHistory").click(); await page.locator(".history-open").first().click();
  await page.locator("#chatRow").waitFor({ state: "visible" });
  assert.equal(await page.locator("#refreshCapture").isVisible(), true);
  const result = await page.evaluate(async () => {
    await addTabSources([testTabs[1]]); await runWorkspace();
    const images = chatMessages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === "image_url").map(p => p.image_url.url) : []);
    return { images: images.length, latest: images[0] === conversationSource.image.url, turns: conversationTurns.length };
  });
  assert.deepEqual(result, { images: 1, latest: true, turns: 2 });
});

test("Stop discards a late screenshot without starting a model request", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    const capture = chrome.tabs.captureVisibleTab;
    chrome.tabs.captureVisibleTab = () => new Promise(resolve => { window.releaseCapture = async () => resolve(await capture()); });
    window.pendingCapture = summarize("visual", 1);
  });
  await page.waitForFunction(() => !!window.releaseCapture);
  await page.locator("#btnStop").click();
  await page.evaluate(async () => { await releaseCapture(); await pendingCapture; });
  assert.equal(await page.evaluate(() => testRequests.length), 0);
  assert.match(await page.locator("#stats").textContent(), /Stopped/);
});

test("a navigated source cannot be refreshed into the existing conversation", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize("visual", 1); testTabs[0].url = "https://example.test/another-page";
    document.getElementById("refreshCapture").checked = true; document.getElementById("chatInput").value = "Read it again";
    await sendFollowUp();
  });
  assert.equal(await page.evaluate(() => testRequests.length), 1);
  assert.match(await page.locator("#err").textContent(), /source tab changed/);
  assert.equal(await page.locator("#chatInput").inputValue(), "Read it again");
});

test("focus editor supports pointer selection and passes accessibility checks at 320px", async t => {
  const page = await openPanel(t, { width: 320 });
  await page.evaluate(() => summarize("visual", 1));
  await page.locator("#tabSources").click(); await page.locator("#btnFocusArea").click();
  await page.locator("#focusDialog").waitFor({ state: "visible" });
  const box = await page.locator("#focusCanvas").boundingBox();
  await page.mouse.move(box.x + box.width * .7, box.y + box.height * .1); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .95, box.y + box.height * .3); await page.mouse.up();
  assert.ok(Number(await page.locator("#cropWidth").inputValue()) > 500);
  if (process.env.TEST_ARTIFACTS) {
    await mkdir(process.env.TEST_ARTIFACTS, { recursive: true });
    await page.screenshot({ path: join(process.env.TEST_ARTIFACTS, "focus-dialog.png") });
  }
  assert.equal(await page.evaluate(() => document.getElementById("focusDialog").scrollWidth <= document.getElementById("focusDialog").clientWidth), true);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target), help: v.help })));
  assert.deepEqual(violations, []);
  await page.locator("#btnCancelCrop").click();
  assert.equal(await page.evaluate(() => attachments.length), 0);
});

test("pending image attachments can be previewed before sending", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize("auto");
    const png = await (await fetch(await chrome.tabs.captureVisibleTab())).blob();
    await addFiles([new File([png], "dashboard.png", { type: "image/png" })]);
  });
  assert.equal(await page.locator(".attach-preview").count(), 1);
  await page.locator(".attach-preview").click();
  await page.locator("#focusDialog").waitFor({ state: "visible" });
  assert.equal(await page.locator("#cropWidth").inputValue(), "2400");
  await page.locator("#btnCancelCrop").click();
  assert.equal(await page.evaluate(() => testRequests.length), 1);
});

test("cancelling while a focused image is encoding discards the result", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize("visual", 1));
  await page.locator("#tabSources").click(); await page.locator("#btnFocusArea").click();
  await page.locator("#focusDialog").waitFor({ state: "visible" });
  await page.evaluate(() => {
    const read = readImage;
    readImage = blob => new Promise(resolve => { window.releaseCrop = async () => resolve(await read(blob)); });
  });
  await page.locator("#btnUseCrop").click();
  await page.waitForFunction(() => !!window.releaseCrop);
  await page.locator("#btnCancelCrop").click();
  await page.evaluate(() => releaseCrop());
  await page.waitForFunction(() => !document.getElementById("btnUseCrop").disabled);
  assert.equal(await page.evaluate(() => attachments.length), 0);
});

test("a direct question reads the current page with one model request", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#chatRow").isVisible(), true);
  await page.locator("#chatInput").fill("Which numbers matter here?");
  await page.evaluate(() => sendFollowUp());
  assert.equal(await page.evaluate(() => testRequests.length), 1);
  const messages = await page.evaluate(() => testRequests[0].body.messages);
  assert.match(messages[1].content, /Source 1 full text/);
  assert.match(messages.at(-1).content, /Which numbers matter/);
  assert.equal(await page.evaluate(() => conversationTurns.length), 1);
});

test("a direct question can start from an image without reading the browser page", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    const png = await (await fetch(await chrome.tabs.captureVisibleTab())).blob();
    await addFiles([new File([png], "dashboard.png", { type: "image/png" })]);
    document.getElementById("chatInput").value = "Read the dashboard";
    await sendFollowUp();
  });
  assert.equal(await page.evaluate(() => testRequests.length), 1);
  assert.equal(await page.evaluate(() => workspace.sources.length), 1);
  assert.equal(await page.evaluate(() => workspace.sources[0].kind), "image");
});

test("unsummarized documents can answer one direct question together", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await addTabSources(testTabs.slice(0, 3));
    document.getElementById("chatInput").value = "Compare these documents";
    await sendFollowUp();
  });
  assert.equal(await page.evaluate(() => testRequests.length), 1);
  const content = await page.evaluate(() => testRequests[0].body.messages[1].content);
  for (const ref of ["S1", "S2", "S3"]) assert.ok(content.includes("[" + ref + "]"));
  assert.equal(await page.evaluate(() => workspace.sources.every(s => s.status === "loaded")), true);
});

test("drafts, queued files and attachments recover before any model answer", async t => {
  const page = await openPanel(t);
  await page.locator("#workspaceFiles").setInputFiles({ name: "queued.txt", mimeType: "text/plain", buffer: Buffer.from("Queued file contents") });
  await page.locator("#chatInput").fill("An unfinished question");
  await page.evaluate(async () => { await addFiles([new File(["Extra context"], "extra.txt")]); await saveConversation(); });
  assert.equal(await page.evaluate(async () => (await storeHistory("getAll")).length), 1);
  await page.reload();
  await page.waitForFunction(() => workspace.sources.length === 1);
  assert.equal(await page.locator("#chatInput").inputValue(), "An unfinished question");
  assert.equal(await page.evaluate(() => attachments.length), 1);
  assert.equal(await page.evaluate(() => workspace.sources[0].file.text()), "Queued file contents");
  assert.equal(await page.evaluate(() => testRequests.length), 0);
});

// A question reads the files that were waiting. Their cards say so at once, not only when the answer ends: until then a card that
// still read "Queued", with Inspect off, stood beside an answer that cited the file (seen while recording the README's clips,
// 2026-12-11).
test("a file read for a question shows as ready while the answer is being written", async t => {
  const page = await openPanel(t);
  await page.locator("#workspaceFiles").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("The quay was rebuilt in 1911.") });
  await page.waitForFunction(() => workspace.sources.length === 1);
  const card = page.locator(".source-card").first();
  assert.match(await card.textContent(), /Queued/);
  await page.evaluate(() => { testHold = true; document.getElementById("chatInput").value = "When was the quay rebuilt?"; sendFollowUp(); });
  await page.waitForFunction(() => testRequests.length === 1);
  assert.match(await card.textContent(), /Ready for questions/);
  // the Sources pane is behind the conversation in the narrow panel: the button is read where it stands, shown or not
  assert.equal(await card.locator("button", { hasText: "Inspect" }).evaluate(button => button.disabled), false);
  await page.evaluate(() => testRequests[0].finish("It was rebuilt in 1911 [S1]."));
  await page.waitForFunction(() => !aborter);
});

test("workspace export and import preserve image pixels and drafts without credentials", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#btnExportWorkspace").count(), 1);
  await page.evaluate(async () => { await summarize("visual", 1); await saveSecret(cfg.selection.connectionId, "private-test-key"); });
  await page.locator("#chatInput").fill("Continue later");
  await page.locator("#tabSources").click();
  await page.locator("#btnWorkspaceMenu").click();
  const downloaded = page.waitForEvent("download"); await page.locator("#btnExportWorkspace").click();
  const file = await downloaded; const data = await readFile(await file.path(), "utf8");
  assert.equal(data.includes("private-test-key"), false);
  const bundle = JSON.parse(data);
  assert.ok(bundle.workspace.sources[0].image.url.startsWith("data:image/png;base64,"));
  const previousId = await page.evaluate(() => workspace.id);
  await page.locator("#workspaceImport").setInputFiles({ name: "saved.kw.json", mimeType: "application/json", buffer: Buffer.from(data) });
  await page.waitForFunction(id => workspace.id !== id, previousId);
  assert.equal(await page.locator("#chatInput").inputValue(), "Continue later");
  assert.equal(await page.evaluate(() => workspace.sources[0].image.url), bundle.workspace.sources[0].image.url);
});

test("invalid workspace imports leave the current conversation intact", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#workspaceImport").count(), 1);
  await page.evaluate(() => summarize("auto"));
  const id = await page.evaluate(() => workspace.id);
  await page.locator("#workspaceImport").setInputFiles({ name: "bad.kw.json", mimeType: "application/json", buffer: Buffer.from('{"format":"knowledge-wizard","version":99,"workspace":{}}') });
  await page.locator("#err").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => workspace.id), id);
});

test("known source citations open matching evidence while unknown citations stay unlinked", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await addTabSources(testTabs.slice(0, 2)); testAnswers.push('“Source 2 full text.” [S2] and an unknown [S99].');
    document.getElementById("chatInput").value = "Quote the evidence"; await sendFollowUp();
  });
  assert.equal(await page.locator(".citation").count(), 1);
  await page.locator(".citation").click();
  assert.equal(await page.locator("#sourceSelect").inputValue(), await page.evaluate(() => workspace.sources[1].id));
  assert.equal(await page.locator("#sourceText mark").textContent(), "Source 2 full text.");
  assert.equal(await page.locator("#sourceDetails").getAttribute("open"), null);
  assert.equal(await page.locator("#evidencePassage mark").textContent(), "Source 2 full text.");
});

for (const width of [320, 1200]) test(`citation reveals a deep passage in readable context at ${width}px`, async t => {
  const page = await openPanel(t, { width, height: 780 });
  await page.evaluate(() => {
    workspace.sources = [{ id: "report", ref: "S1", title: "Capacity report", url: testTabs[0].url, status: "loaded", kind: "article",
      text: "Navigation and unrelated material.\n".repeat(250) + "The following limit applies to production deployments.\nThe server supports\n250000 tokens per request.\nConcurrent requests share the available cache.\n" + "Other sections.\n".repeat(100) }];
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), '“The server **supports 250000 tokens** per request.” [S1]');
  });
  await page.locator(".citation").click();
  assert.equal(await page.locator("#passageKind").textContent(), "Matched passage");
  assert.match(await page.locator("#evidencePassage").textContent(), /production deployments/);
  assert.match(await page.locator("#evidencePassage").textContent(), /Concurrent requests/);
  const mark = await page.locator("#evidencePassage mark").boundingBox(), view = await page.locator("#sourceView").boundingBox();
  assert.ok(mark.y >= view.y && mark.y + mark.height <= view.y + view.height, "highlight is visible without further scrolling");
  assert.equal(await page.locator("#sourceDetails").getAttribute("open"), null);
  assert.equal(await page.evaluate(() => document.activeElement.id), "evidencePreview");
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => v.id)), []);
});

test("paraphrased citations show related evidence and unmatched searches offer the original page", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    workspace.sources = [{ id: "report", ref: "S1", title: "Capacity report", url: testTabs[0].url, status: "loaded", kind: "article",
      text: "Home\nNavigation\nThe cache is shared by concurrent requests.\nCapacity supports 250000 tokens per request.\nEnd of report." }];
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), "Concurrent requests share the cache. [S1]");
  });
  await page.locator(".citation").click();
  assert.equal(await page.locator("#passageKind").textContent(), "Related passage");
  assert.equal(await page.locator("#evidencePassage mark").textContent(), "The cache is shared by concurrent requests.");
  assert.match(await page.locator("#evidenceMatchNote").textContent(), /Check this passage/);
  await page.locator("#sourceSearch").fill("250000 tokens");
  await page.locator("#sourceSearch").press("Enter");
  assert.equal(await page.locator("#passageKind").textContent(), "Matched passage");
  await page.locator("#sourceSearch").fill("An unrelated invented quotation");
  await page.locator("#btnFindEvidence").click();
  assert.equal(await page.locator("#evidencePassage mark").count(), 0);
  assert.equal(await page.locator("#sourceText mark").count(), 0, "stale highlights are cleared");
  assert.equal(await page.locator("#btnOpenEvidence").textContent(), "Open source page");
  assert.match(await page.locator("#evidenceMatchNote").textContent(), /open the original source/);
  await page.evaluate(() => newWorkspace());
  assert.equal(await page.locator("#sourceSearch").inputValue(), "");
});

test("repeated citations in one paragraph reveal the statement beside each reference", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    workspace.sources = [{ id: "report", ref: "S1", title: "Capacity report", status: "loaded", kind: "article",
      text: "The first statement describes capacity.\nThe second statement describes concurrency." }];
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), '“The first statement describes capacity.” [S1] “The second statement describes **concurrency**.” [S1]');
  });
  await page.locator(".citation").nth(1).click();
  assert.equal(await page.locator("#evidencePassage mark").textContent(), "The second statement describes concurrency.");
});

test("source inclusion controls change the next request without deleting material", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => { await addTabSources(testTabs.slice(0, 2)); await runWorkspace(); });
  await page.locator("#tabSources").click();
  assert.equal(await page.locator(".source-include").count(), 2);
  await page.locator(".source-include").nth(1).uncheck();
  await page.locator("#chatInput").fill("Use the included source"); await page.evaluate(() => sendFollowUp());
  const text = await page.evaluate(() => testRequests.at(-1).body.messages[1].content);
  assert.match(text, /Source 1 full text/); assert.doesNotMatch(text, /Source 2 full text/);
  assert.equal(await page.evaluate(() => workspace.sources.length), 2);
  assert.match(await page.locator("#contextInfo").textContent(), /1 source/);
});

test("expanded workspace shows conversation and evidence side by side", async t => {
  const page = await openPanel(t, { width: 1200 });
  await page.goto(harness.origin + "/src/panel/panel.html?expanded=1");
  await page.waitForFunction(() => cfg.model === "test-model");
  await page.evaluate(async () => { await addTabSources(testTabs.slice(0, 2)); await runWorkspace(); });
  assert.equal(await page.locator("#out").isVisible(), true);
  assert.equal(await page.locator("#sourceView").isVisible(), true);
  const left = await page.locator("#out").boundingBox(), right = await page.locator("#sourceView").boundingBox();
  assert.ok(right.x >= left.x + left.width - 1);
  const composer = await page.locator(".composer-area").boundingBox();
  assert.ok(composer.x + composer.width <= right.x + 1, "composer belongs to the conversation column");
  assert.ok(right.y + right.height >= composer.y + composer.height - 1, "evidence uses the full column height");
});

test("a short sidebar keeps the reader, source controls and composer reachable", async t => {
  const page = await openPanel(t, { width: 320, height: 600 });
  await page.evaluate(async () => { await addTabSources(testTabs.slice(0, 2)); await runWorkspace(); });
  const reader = await page.locator("#out").boundingBox();
  const composer = await page.locator(".composer-area").boundingBox();
  assert.ok(reader.height >= 120, "reader retains usable space at a short height");
  assert.ok(composer.y + composer.height <= 600);
  await page.locator("#tabSources").click();
  await page.locator(".source-include").nth(1).uncheck();
  await page.locator("#chatInput").fill("Compare the findings");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), true);
});

test("reading fonts load from bundled files without an external request", async t => {
  const page = await openPanel(t);
  const requests = [];
  page.on("request", request => requests.push(request.url()));
  await page.reload();
  const loaded = await page.evaluate(async () => {
    const faces = await Promise.all([
      document.fonts.load('400 14px "Source Sans 3"'),
      document.fonts.load('italic 400 14px "Source Sans 3"'),
      document.fonts.load('600 24px "Source Serif 4"')
    ]);
    return faces.every(group => group.length && group.every(face => face.status === "loaded"));
  });
  assert.equal(loaded, true);
  // the panel may ask the user's own model server what engine it is (once per model); nothing else leaves the extension
  assert.ok(requests.filter(url => !url.startsWith("http://model.test/")).every(url => url.startsWith(harness.origin + "/")), "UI assets stay local");
});

test("workspace launch options are keyboard accessible and dismiss with Escape", async t => {
  const page = await openPanel(t, { width: 320 });
  await page.locator("#btnWorkspaceMenu").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "btnOpenTab");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "btnExpand");
  const trigger = await page.locator("#btnWorkspaceMenu").boundingBox(), menu = await page.locator("#workspaceMenu").boundingBox();
  assert.ok(Math.abs(menu.x + menu.width - trigger.x - trigger.width) <= 1);
  assert.ok(Math.abs(menu.y - trigger.y - trigger.height - 8) <= 1);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => v.id)), []);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#workspaceMenu").isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), "btnWorkspaceMenu");
});

for (const width of [320, 380, 800, 1440]) test(`composer controls stay centered as messages grow at ${width}px`, async t => {
  const page = await openPanel(t, { width });
  if (width >= 800) await page.goto(harness.origin + "/src/panel/panel.html?expanded=1");
  await page.waitForFunction(() => cfg.model === "test-model");
  const initial = await page.locator("#chatInput").boundingBox();
  const centers = await page.evaluate(() => {
    const input = document.getElementById("chatInput"), box = input.getBoundingClientRect(), style = getComputedStyle(input);
    const textCenter = box.top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
    return ["btnAttach", "btnSend"].map(id => { const r = document.getElementById(id).getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - textCenter); });
  });
  assert.ok(centers.every(delta => delta <= 1), "buttons align with the empty input line");
  await page.locator("#chatInput").fill("First question\nMore detail\nA final point");
  const grown = await page.locator("#chatInput").boundingBox();
  assert.ok(grown.height > initial.height && grown.height <= 130);
  for (const id of ["btnAttach", "btnSend"]) {
    const button = await page.locator("#" + id).boundingBox();
    assert.ok(Math.abs(button.y + button.height / 2 - grown.y - grown.height / 2) <= 1);
  }
  await page.locator("#chatInput").fill("");
  assert.ok(Math.abs((await page.locator("#chatInput").boundingBox()).height - initial.height) <= 1, "returns to one line after clearing");
  if (process.env.TEST_ARTIFACTS) await page.locator(".composer-area").screenshot({ path: join(process.env.TEST_ARTIFACTS, `composer-${width}.png`) });
});

for (const outcome of ["success", "failure", "cancel", "user switch"]) test(`full-page capture respects browser focus after ${outcome}`, async t => {
  const page = await openPanel(t);
  await page.goto(harness.origin + "/src/panel/panel.html?expanded=1");
  await page.waitForFunction(() => cfg.model === "test-model");
  const result = await page.evaluate(async outcome => {
    testTabs.forEach(tab => { tab.active = false; });
    testTabs.push({ id: 99, windowId: 10, active: true, url: chrome.runtime.getURL("src/panel/panel.html") + "?expanded=1" });
    workspace.pageTabId = 1;
    chrome.tabs.update = async (id, patch) => { testTabs.forEach(tab => { tab.active = tab.id === id; }); return testTabs.find(tab => tab.id === id); };
    const capture = chrome.tabs.captureVisibleTab;
    chrome.tabs.captureVisibleTab = async () => {
      if (outcome === "failure") throw new Error("Capture failed");
      if (outcome === "cancel") throw new DOMException("Capture cancelled", "AbortError");
      if (outcome === "user switch") await chrome.tabs.update(2, { active: true });
      return capture();
    };
    let error;
    try { await capturePage(1); } catch (e) { error = e.message; }
    return { active: testTabs.find(tab => tab.active).id, error };
  }, outcome);
  assert.equal(result.active, outcome === "user switch" ? 2 : 99);
  assert.equal(!!result.error, outcome !== "success");
});

// background.js opens the side panel (Firefox: the sidebar) for a menu item or the shortcut, queues the action in session storage and
// sends it to every open view: the side panel runs it, so an expanded tab or window beside it keeps its conversation and asks nothing.
// An expanded view that opens while the action is still queued, and no side panel took it, runs it.
test("one menu or shortcut action runs in the side panel, not in an expanded view beside it", async t => {
  const page = await openPanel(t);
  await page.goto(harness.origin + "/src/panel/panel.html?expanded=1");
  await page.waitForFunction(() => cfg.model === "test-model");
  await page.evaluate(() => { workspace = { id: "expanded-work", sources: [{ id: "a", ref: "S1", title: "Doc", status: "loaded", kind: "article", text: "Some text." }], multi: true, nextRef: 1 }; renderWorkspace(); });
  await page.evaluate(() => testEvents.message({ cmd: "summarize", mode: "auto", tabId: 2 }, { url: chrome.runtime.getURL("src/background/background.js") }, () => {}));
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => [testRequests.length, workspace.id]), [0, "expanded-work"]);
  await page.addInitScript(() => { testSession.pending = { mode: "auto", tabId: 2, t: Date.now() }; });
  await page.goto(harness.origin + "/src/panel/panel.html?expanded=1");
  await page.waitForFunction(() => testRequests.length === 1);
  assert.match(await page.evaluate(() => testRequests[0].body.messages[1].content), /Source 2 full text/);
});

test("visual PDF pages include selected pixels and resolve page citations", async t => {
  const page = await openPanel(t);
  await page.locator("#workspaceFiles").setInputFiles({ name: "figures.pdf", mimeType: "application/pdf", buffer: visualPdf(["BT /F1 18 Tf 40 740 Td (Report heading) Tj ET", "0.1 0.6 0.9 rg 40 40 400 600 re f"]) });
  assert.equal(await page.locator(".pdf-pages").count(), 1);
  await page.locator(".pdf-pages").click();
  await page.locator('#pdfThumbnails input[value="2"]').waitFor();
  await page.locator('#pdfThumbnails input[value="2"]').check();
  await page.locator("#btnUsePdfPages").click();
  await page.waitForFunction(() => !aborter && workspace.sources[0].pageImages?.length === 1);
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].pageImages[0].image.width, workspace.sources[0].pageImages[0].image.height]), [1224, 1584]);
  await page.evaluate(() => testAnswers.push("The graphic is on [S1 p2]."));
  await page.locator("#chatInput").fill("Explain the graphic"); await page.evaluate(() => sendFollowUp());
  const content = await page.evaluate(() => testRequests.at(-1).body.messages[1].content);
  assert.equal(content.filter(p => p.type === "image_url").length, 1);
  assert.ok(content.some(p => p.type === "text" && p.text.includes("[S1 p2]")));
  await page.locator(".citation").click();
  assert.equal(await page.locator("#pdfPageSelect").inputValue(), "2");
  assert.equal(await page.locator("#sourceImage").isVisible(), true);
});

test("Open PDF page renders page 10 in its own reader instead of relying on an external viewer", async t => {
  const page = await openPanel(t);
  await page.evaluate(async origin => {
    const url = origin + "/citation.pdf", parsed = await pdfParse(await (await fetch(url)).arrayBuffer());
    workspace.sources = [{ ...parsed, id: "pdf", ref: "S1", title: "Cited report", kind: "pdf", status: "loaded", url: "chrome-extension://efaidnbmnnnibpcajpcglclefindmkaj/" + url }];
    chrome.tabs.create = async ({ url }) => { window.open(url); return { id: 77, windowId: 10 }; };
    chrome.windows = { update: async () => {} };
    renderWorkspace(); inspectSource("S1", 10);
  }, harness.origin);
  const opened = page.waitForEvent("popup");
  await page.locator("#btnOpenEvidence").click();
  const reader = await opened;
  assert.equal(new URL(reader.url()).pathname, "/src/sources/pdf-reader.html", "PDF citations use a controllable viewer");
  await reader.waitForFunction(() => document.getElementById("pdfSheet")?.dataset.page === "10");
  assert.match(await reader.locator("#pdfText").textContent(), /Evidence on page 10/);
  assert.deepEqual(await reader.locator("#pdfSheet canvas").evaluate(canvas => [...canvas.getContext("2d").getImageData(10, 10, 1, 1).data]), [26, 153, 230, 255]);
  await reader.locator("#pdfNext").click();
  await reader.waitForFunction(() => document.getElementById("pdfSheet").dataset.page === "11");
  assert.match(await reader.locator("#pdfText").textContent(), /Evidence on page 11/);
  await reader.reload();
  await reader.waitForFunction(() => document.getElementById("pdfSheet").dataset.page === "11");
  await reader.setViewportSize({ width: 380, height: 780 });
  await reader.locator("#pdfZoom").selectOption("1.5");
  await reader.waitForFunction(() => document.getElementById("pdfSheet").style.width === "918px");
  assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "zoom scrolls within the document, not the toolbar");
  await reader.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await reader.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.html) }))), []);
  if (process.env.TEST_ARTIFACTS) await reader.screenshot({ path: join(process.env.TEST_ARTIFACTS, "pdf-reader-narrow.png") });
  await reader.close();
});

test("PDF reader rejects unavailable pages and failed downloads without showing the cover as success", async t => {
  const page = await openPanel(t);
  await page.goto(harness.origin + "/src/sources/pdf-reader.html?" + new URLSearchParams({ url: harness.origin + "/citation.pdf", page: "99" }));
  await page.waitForFunction(() => document.getElementById("pdfStatus").textContent.startsWith("Choose a PDF page"));
  assert.equal(await page.locator("#pdfSheet").isVisible(), false);
  await page.locator("#pdfPage").fill("10"); await page.locator("#pdfPage").press("Enter");
  await page.waitForFunction(() => document.getElementById("pdfSheet").dataset.page === "10");
  await page.goto(harness.origin + "/src/sources/pdf-reader.html?" + new URLSearchParams({ url: harness.origin + "/missing.pdf", page: "10" }));
  await page.waitForFunction(() => document.getElementById("pdfStatus").textContent.startsWith("Could not open PDF"));
  assert.equal(await page.locator("#pdfSheet").isVisible(), false);
  assert.equal(await page.locator("#pdfOriginal").isVisible(), true);
});

test("opening another view of the same PDF does not suggest a different source", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { workspace.sources = [{ url: "https://example.test/report.pdf" }]; });
  for (const url of ["https://example.test/report.pdf#page=10", "chrome-extension://test/src/sources/pdf-reader.html?url=https%3A%2F%2Fexample.test%2Freport.pdf&page=10"]) {
    await page.evaluate(async url => { testTabs[0].url = url; await refreshTarget(); }, url);
    assert.equal(await page.locator("#newPage").isVisible(), false);
  }
});

test("a scanned PDF remains usable through explicit page-image selection", async t => {
  const page = await openPanel(t);
  await page.locator("#workspaceFiles").setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: visualPdf(["0.1 0.6 0.9 rg 40 40 400 600 re f"]) });
  await page.evaluate(() => runWorkspace());
  assert.equal(await page.evaluate(() => testRequests.length), 0);
  assert.match(await page.evaluate(() => workspace.sources[0].error), /choose.*PDF pages/i);
  await page.locator("#tabSources").click(); await page.locator(".pdf-pages").click();
  await page.locator('#pdfThumbnails input[value="1"]').waitFor(); await page.locator('#pdfThumbnails input[value="1"]').check();
  await page.locator("#btnUsePdfPages").click(); await page.waitForFunction(() => !aborter);
  await page.evaluate(() => runWorkspace());
  assert.equal(await page.evaluate(() => workspace.sources[0].status), "ready");
  assert.equal(await page.evaluate(() => testRequests.length), 1);
});

for (const width of [320, 380, 697]) test(`composer footer stays separated with long model names at ${width}px`, async t => {
  const page = await openPanel(t, { width });
  await page.evaluate(async () => {
    cfg.selection.model = 'deepseek-v4-flash-vision-exp-e46e16b-long-model-name';
    await summarize('visual', 1);
    document.getElementById('chatInput').style.height = '120px';
  });
  await page.locator('#chatInput').fill('A longer question\nwith several lines\nand a final detail');
  await page.locator('#chatInput').focus();
  const boxes = await page.evaluate(() => {
    const box = id => document.getElementById(id).getBoundingClientRect().toJSON();
    return { input: box('chatInput'), stats: box('footerStats'), width: document.documentElement.scrollWidth };
  });
  assert.ok(boxes.stats.top >= boxes.input.bottom + 8, JSON.stringify(boxes));
  assert.ok(boxes.stats.right <= width && boxes.width === width, JSON.stringify(boxes)); // the line is one line, clipped to its box
});

test('source tab checkboxes keep the same size beside wrapped titles', async t => {
  const page = await openPanel(t, { width: 320 });
  await page.evaluate(() => testTabs.forEach((tab, i) => tab.title = 'A research article title with detailed findings '.repeat(i + 1)));
  await page.locator('#tabSources').click(); await page.locator('#btnTabs').click();
  const boxes = await page.locator('#tabChoices input').evaluateAll(inputs => inputs.map(input => {
    const box = input.getBoundingClientRect(); return { width: box.width, height: box.height };
  }));
  assert.equal(boxes.length, 5);
  for (const box of boxes) assert.deepEqual(box, { width: 16, height: 16 });
  assert.ok(await page.evaluate(() => document.getElementById('tabPicker').getBoundingClientRect().top <= document.getElementById('sourceView').getBoundingClientRect().top + 20));
});

test('named focus regions recapture pixels and reject changed layouts', async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize('visual', 1));
  await page.locator('#tabSources').click(); await page.locator('#btnFocusArea').click();
  assert.equal(await page.locator('#focusName').count(), 1);
  await page.locator('#focusName').fill('Orders dashboard');
  for (const [id, value] of [['cropX', '1780'], ['cropY', '40'], ['cropWidth', '420'], ['cropHeight', '100']]) await page.locator('#' + id).fill(value);
  await page.locator('#btnUseCrop').click(); await page.waitForFunction(() => attachments.length === 1);
  const original = await page.evaluate(() => attachments[0].image.url);
  await page.evaluate(async () => { testCaptureValue = 99; await refreshSource(attachments[0]); });
  assert.notEqual(await page.evaluate(() => attachments[0].image.url), original);
  assert.equal(await page.evaluate(() => attachments[0].previous.image.url), original);
  assert.equal(await page.evaluate(() => attachments[0].name), 'Orders dashboard');
  const refreshed = await page.evaluate(() => attachments[0].image.url);
  await page.evaluate(async () => { testLayout.scrollY = 100; await refreshSource(attachments[0]); });
  assert.match(await page.locator('#err').textContent(), /layout|scroll|viewport/i);
  assert.equal(await page.evaluate(() => attachments[0].image.url), refreshed);
  await page.reload(); await page.waitForFunction(() => attachments.length === 1);
  assert.equal(await page.evaluate(() => attachments[0].region.x), 1780);
  assert.equal(await page.evaluate(() => attachments[0].previous.image.url), original);
});

test('capture comparison sends exactly two snapshots only when explicitly selected', async t => {
  const page = await openPanel(t);
  await page.evaluate(() => summarize('visual', 1));
  await page.locator('#refreshCapture').check();
  assert.equal(await page.locator('#compareCapture').count(), 1);
  await page.locator('#compareCapture').check();
  await page.evaluate(async () => { testCaptureValue = 99; document.getElementById('chatInput').value = 'Compare the two captures'; await sendFollowUp(); });
  const result = await page.evaluate(() => ({ messages: testRequests.at(-1).body.messages, previous: conversationSource.previous.image.url, current: conversationSource.image.url }));
  const images = result.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url') : []);
  assert.deepEqual(images.map(p => p.image_url.url), [result.previous, result.current]);
  assert.match(JSON.stringify(result.messages), /Previous snapshot/);
  assert.equal(await page.locator('#compareCapture').isChecked(), false);
  await page.locator('#tabSources').click(); await page.locator('#snapshotSelect').selectOption('previous');
  assert.equal(await page.locator('#sourceImage').getAttribute('src'), result.previous);
  await page.locator('#snapshotSelect').selectOption('current');
  assert.equal(await page.locator('#sourceImage').getAttribute('src'), result.current);
  await page.evaluate(async () => { testCaptureValue = 100; document.getElementById('chatInput').value = 'Read the latest'; await sendFollowUp(); });
  assert.equal(await page.evaluate(() => testRequests.at(-1).body.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url') : []).length), 1);
});

test('model profiles restore context capacity, concurrency and content budgets per endpoint', async t => {
  const page = await openPanel(t);
  const other = await addServer(page, 'http://another.test:30000');
  await page.evaluate(async other => {
    const first = cfg.selection;
    await saveCfg({ contextTokens: 1000000, concurrency: 4, maxChars: 2400000, workspaceChars: 3000000 });
    await selectModel(other, 'alternate');
    await saveCfg({ contextTokens: 250000, concurrency: 3, maxChars: 800000, workspaceChars: 900000 });
    await selectModel(first.connectionId, first.model);
  }, other);
  assert.deepEqual(await page.evaluate(() => [cfg.contextTokens, cfg.concurrency, cfg.maxChars, cfg.workspaceChars]), [1000000, 4, 2400000, 3000000]);
  await page.reload();
  await page.evaluate(other => selectModel(other, 'alternate'), other);
  assert.deepEqual(await page.evaluate(() => [cfg.contextTokens, cfg.concurrency, cfg.maxChars, cfg.workspaceChars]), [250000, 3, 800000, 900000]);
  assert.equal(await page.locator('#contextTokens').inputValue(), '250000');
});

test('vision check requires reading a randomized code supplied only in pixels', async t => {
  const page = await openPanel(t);
  await page.locator('#gear').click();
  await page.locator('#advancedSettings summary').click();
  assert.equal(await page.locator('#btnVisionCheck').count(), 1);
  await page.evaluate(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, ...args) { if (/^\d{6}$/.test(text)) window.testPixelCode = String(text); return fillText.call(this, text, ...args); };
    testAnswers.push('I can see images');
  });
  await page.locator('#btnVisionCheck').click();
  await page.waitForFunction(() => document.getElementById('visionStatus').textContent.includes('Not confirmed'));
  await page.evaluate(() => { testHold = true; });
  await page.locator('#btnVisionCheck').click();
  await page.waitForFunction(() => testRequests.length === 2);
  const request = await page.evaluate(() => ({ body: testRequests[1].body, code: testPixelCode }));
  assert.ok(request.body.max_tokens <= 1024);
  assert.ok(!JSON.stringify(request.body.messages.filter(m => typeof m.content === 'string')).includes(request.code));
  assert.ok(!request.body.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'text') : []).some(p => p.text.includes(request.code)));
  assert.ok(request.body.messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url')));
  await page.evaluate(() => testRequests[1].finish(testPixelCode));
  await page.waitForFunction(() => document.getElementById('visionStatus').textContent.includes('Passed'));
  await page.evaluate(other => selectModel(other, 'test-model'), await addServer(page, 'http://another.test'));
  assert.match(await page.locator('#visionStatus').textContent(), /Not checked/);
});

test('server token usage is distinct from the text-only context estimate', async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    const fetchModel = window.fetch;
    window.fetch = async (url, options) => String(url).endsWith('/v1/chat/completions') ? new Response('data: {"choices":[{"delta":{"content":"A concise answer"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":1234,"completion_tokens":56,"total_tokens":1290}}\n\ndata: [DONE]\n\n') : fetchModel(url, options);
  });
  await page.evaluate(() => summarize('auto'));
  assert.match(await page.locator('#tokenStats').textContent(), /1,234 input.*56 output/);
  await page.locator('#tabSources').click();
  // no window was ever discovered for test-model, so the default assumption of 262,144 is the capacity (modelInfo's last fallback)
  assert.match(await page.locator('#contextEstimate').textContent(), /Estimate.*text.*262,144/i);
  await page.reload(); await page.waitForFunction(() => workspace.sources.length === 1);
  assert.match(await page.locator('#tokenStats').textContent(), /1,234/);
});

test('new attachment citations use their assigned source and PDF page references', async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await summarize('auto');
    attachments = [{ kind: 'pdf', name: 'Evidence.pdf', text: 'Evidence quote', pages: [{ number: 1, start: 0, text: 'Evidence quote' }], totalPages: 1 }];
    testAnswers.push('The attachment says "Evidence quote" [S2 p1].');
    document.getElementById('chatInput').value = 'Quote the PDF'; await sendFollowUp();
  });
  assert.match(await page.evaluate(() => testRequests.at(-1).body.messages.at(-1).content), /\[S2 p1\]/);
  assert.equal(await page.locator('#thread .citation').count(), 1);
  await page.locator('#thread .citation').click();
  assert.equal(await page.locator('#sourceText mark').textContent(), 'Evidence quote');
});

test('unfinished single summaries and completed batch sources are saved before the remaining answers', async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { testHold = true; summarize('auto'); });
  await page.waitForFunction(() => testRequests.length === 1);
  assert.equal(await page.evaluate(async () => (await storeHistory('get', workspace.id))?.sources.length), 1);
  await page.locator('#btnStop').click();
  await page.waitForFunction(() => !aborter);
  await page.evaluate(async () => { newWorkspace(); await addTabSources(testTabs.slice(0, 2)); runWorkspace(); });
  await page.waitForFunction(() => testRequests.length === 3);
  await page.evaluate(() => testRequests[1].finish('Completed first document'));
  await page.waitForFunction(() => workspace.sources[0].status === 'ready');
  await page.evaluate(() => historyWrites);
  assert.equal(await page.evaluate(async () => (await storeHistory('get', workspace.id)).sources[0].summary), 'Completed first document');
  await page.reload(); await page.waitForFunction(() => workspace.sources.length === 2);
  assert.equal(await page.evaluate(() => workspace.sources[0].status), 'ready');
  assert.equal(await page.evaluate(() => workspace.sources[1].status), 'stopped');
});

test('starting a new workspace preserves the last typed draft without waiting for debounce', async t => {
  const page = await openPanel(t);
  const old = await page.evaluate(async () => {
    document.getElementById('chatInput').value = 'Keep this unfinished thought';
    document.getElementById('chatInput').dispatchEvent(new Event('input'));
    document.getElementById('btnNewWorkspace').click();
    await historyWrites;
    return (await storeHistory('getAll')).map(e => e.title);
  });
  assert.ok(old.includes('Keep this unfinished thought'));
});

test('portable PDF pages and previous captures round trip and reject remote image references', async t => {
  const page = await openPanel(t);
  const pdf = visualPdf(['BT /F1 12 Tf 40 740 Td (Portable page) Tj ET']);
  await page.locator('#workspaceFiles').setInputFiles({ name: 'portable.pdf', mimeType: 'application/pdf', buffer: pdf });
  await page.locator('.pdf-pages').click(); await page.locator('#pdfThumbnails input').waitFor();
  await page.locator('#pdfThumbnails input').check(); await page.locator('#btnUsePdfPages').click();
  await page.waitForFunction(() => !aborter);
  const packed = await page.evaluate(async () => {
    const capture = await capturePage(1, new AbortController().signal);
    workspace.sources[0].previous = { image: capture.image, text: 'previous' };
    return { format: 'knowledge-wizard', version: 1, workspace: await portableValue(workspaceSnapshot()) };
  });
  await page.evaluate(data => importWorkspace(JSON.stringify(data)), packed);
  assert.equal(await page.evaluate(() => workspace.sources[0].pdfBlob.size), pdf.length);
  assert.equal(await page.evaluate(() => workspace.sources[0].pageImages[0].image.width), 1224);
  for (const field of ['pageImages', 'previous']) {
    const bad = structuredClone(packed);
    (field === 'pageImages' ? bad.workspace.sources[0].pageImages[0] : bad.workspace.sources[0].previous).image.url = 'https://example.test/untrusted-image.png';
    const rejected = await page.evaluate(async data => { const before = workspace.id; try { await importWorkspace(JSON.stringify(data)); return false; } catch { return workspace.id === before; } }, bad);
    assert.equal(rejected, true, field);
  }
});

test('stale workspace writes cannot overwrite a newer revision', async t => {
  const page = await openPanel(t);
  const result = await page.evaluate(async () => {
    await summarize('auto');
    const stale = workspaceSnapshot(), latest = { ...workspaceSnapshot(), draft: 'Newer draft', expectedRevision: workspace.revision, revision: workspace.revision + 1 };
    await storeHistory('put', latest);
    workspace.draft = 'Stale draft'; await saveConversation();
    return { draft: (await storeHistory('get', workspace.id)).draft, message: document.getElementById('err').textContent, oldRevision: stale.revision };
  });
  assert.equal(result.draft, 'Newer draft'); assert.match(result.message, /another panel/);
});

test('source controls are usable immediately after a question finishes', async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => { await summarize('visual', 1); document.getElementById('chatInput').value = 'Read this capture'; await sendFollowUp(); });
  assert.equal(await page.locator('.source-include').isEnabled(), true);
  assert.equal(await page.locator('.recapture-source').isEnabled(), true);
});

test('imported captures reconnect to the uniquely matching visible source tab', async t => {
  const page = await openPanel(t);
  const result = await page.evaluate(async () => {
    await summarize('visual', 1);
    const bundle = { format: 'knowledge-wizard', version: 1, workspace: await portableValue(workspaceSnapshot()) };
    await importWorkspace(JSON.stringify(bundle));
    currentTab = async () => ({ id: 99, url: 'chrome-extension://test/src/panel/panel.html' });
    testCaptureValue = 321;
    await refreshSource(workspace.sources[0]);
    return { tabId: workspace.sources[0].tabId, error: document.getElementById('err').textContent };
  });
  assert.equal(result.tabId, 1, result.error);
});

test('cancelling an image check releases the model controls without saving a false result', async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { testHold = true; checkVision(); });
  await page.waitForFunction(() => testRequests.length === 1);
  await page.evaluate(() => checkVision()); await page.waitForFunction(() => !aborter);
  assert.equal(await page.locator('#chip').isEnabled(), true);
  assert.match(await page.locator('#visionStatus').textContent(), /cancelled/);
  assert.equal(await page.evaluate(() => cfg.profiles[targetKey(cfg.selection)]?.visionCheck), undefined);
});

test('history opt-out also excludes unfinished drafts and queued file bytes', async t => {
  const page = await openPanel(t);
  await page.evaluate(() => saveCfg({ rememberHistory: false }));
  await page.locator('#workspaceFiles').setInputFiles({ name: 'private.txt', mimeType: 'text/plain', buffer: Buffer.from('Private source') });
  await page.locator('#chatInput').fill('Private draft'); await page.evaluate(() => saveConversation());
  assert.equal(await page.evaluate(async () => (await storeHistory('getAll')).length), 0);
  await page.reload(); assert.equal(await page.evaluate(() => workspace.sources.length), 0);
  assert.equal(await page.locator('#chatInput').inputValue(), '');
});

for (const view of ['PDF page picker', 'model profile']) test(view + ' fits a narrow panel and passes accessibility checks', async t => {
  const page = await openPanel(t, { width: 320 });
  if (view === 'PDF page picker') {
    await page.locator('#workspaceFiles').setInputFiles({ name: 'figure.pdf', mimeType: 'application/pdf', buffer: visualPdf(['0.2 0.4 0.7 rg 40 100 500 500 re f']) });
    await page.locator('.pdf-pages').click(); await page.locator('#pdfThumbnails input').waitFor();
    assert.ok(await page.evaluate(() => document.querySelector('#pdfThumbnails input').getBoundingClientRect().bottom <= document.getElementById('pdfThumbnails').getBoundingClientRect().bottom));
  } else {
    await page.locator('#gear').click(); await page.locator('#advancedSettings summary').click(); await page.locator('#contextTokens').scrollIntoViewIfNeeded();
  }
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target), help: v.help })));
  assert.deepEqual(violations, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test("a workspace's instructions go to the model with its questions, come back with it, and a new workspace starts without them", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => addTabSources(testTabs.slice(0, 1)));
  await page.locator("#tabSources").click();
  await page.locator("#workspaceInstructions").fill("  Answer as a hardware reviewer.  ");
  const ask = () => page.evaluate(async () => { document.getElementById("chatInput").value = "Is it any good?"; await sendFollowUp(); return testRequests.at(-1).body.messages[0].content; });
  assert.match(await ask(), /\nAnswer as a hardware reviewer\.$/, "after everything else in the system message, trimmed");
  await page.reload();
  await page.waitForFunction(() => conversationTurns.length === 1);
  await page.locator("#tabSources").click();
  assert.equal(await page.locator("#workspaceInstructions").inputValue(), "Answer as a hardware reviewer.");
  await page.evaluate(() => newWorkspace());
  assert.equal(await page.locator("#workspaceInstructions").inputValue(), "");
  await page.evaluate(() => addTabSources(testTabs.slice(0, 1)));
  assert.doesNotMatch(await ask(), /hardware reviewer/);
});

test("a summary of a new page starts a workspace with an empty name and no instructions", async t => {
  const page = await openPanel(t);
  await page.locator("#tabSources").click();
  await page.locator("#workspaceName").fill("Old reading");
  await page.locator("#workspaceInstructions").fill("Be brief.");
  await page.evaluate(() => summarize());
  await page.locator("#tabSources").click();
  assert.deepEqual([await page.locator("#workspaceName").inputValue(), await page.locator("#workspaceInstructions").inputValue()], ["", ""]);
  assert.equal(await page.evaluate(() => workspace.instructions), undefined);
});

test("an imported workspace keeps its instructions, and says that it brought some", async t => {
  const page = await openPanel(t);
  const bundle = { format: "knowledge-wizard", version: 1, workspace: { turns: [], copyLog: [], instructions: "Always end with a joke.",
    sources: [{ ref: "S1", title: "A page", url: "https://news.example/story", kind: "article", text: "Text of the page. ".repeat(20), status: "loaded" }] } };
  await page.evaluate(bundle => importWorkspace(JSON.stringify(bundle)), bundle);
  assert.equal(await page.locator("#stats").textContent(), "This workspace came with instructions for the model: read them under Sources before you ask.");
  await page.locator("#tabSources").click();
  assert.equal(await page.locator("#workspaceInstructions").inputValue(), "Always end with a joke.");
});
