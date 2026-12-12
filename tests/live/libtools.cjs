// Live oracles for the library tools on Z.AI, in the installed extension. Not part of npm test.
//   ZAI_API_KEY=<a Z.AI Coding Plan key> node tests/live/libtools.cjs [model] [only]
// The key is handed to an ephemeral browser profile that is deleted when the run ends, and never printed or written anywhere
// else. model defaults to glm-5.4. only: accuracy, ask, restraint, overhead or localonly, to run one part.
// The 30 fixture sources are saved as 10 real workspaces, then each question is asked in a fresh workspace that has one open page
// (about bicycles, which answers two restraint questions and none of the library ones). One JSON line per question, then a summary:
//   accuracy   the 15 labelled queries in Library mode: is a passage labelled for the query cited (13 of 15 wanted)
//   ask        the same queries in Ask mode, asked as questions about saved material: does the model search by itself
//   leanness   library characters each question added (median 4,000 or less wanted), beside the old Library mode's for the query
//   restraint  5 questions that need no library: how many made no search (4 of 5 wanted)
//   overhead   prompt_tokens of one request with the tools offered and without
//   localonly  a Local-only workspace's documents never appear in a cloud model's tool results
// KW_SERVER=<http://host:port> asks a server on this machine or network instead of Z.AI (no key; the model is KW_MODEL, else its first).
//
// KW_SUITE=cut runs the suite of a source cut to fit a request instead of the parts above, in node with the panel's own scripts
// (tests/unit/loader.cjs, live: true), so no browser starts:
//   ZAI_API_KEY=<key> KW_SUITE=cut KW_CUT_LENGTH=600000 node tests/live/libtools.cjs [model] > cut.log
//   KW_SERVER=http://localhost:8000 KW_SUITE=cut node tests/live/libtools.cjs
// KW_ROOT=<another checkout> asks with that checkout's scripts (the before side of a change), KW_READS=1 switches on the setting that
// offers read_source (source-tools.js; off as installed), KW_RUNS=<n> asks every question n times, KW_PARALLEL=<n> questions at once (3),
// each in a panel of its own. The source is the cut report of tests/live/documents.cjs: invented filler with thirty facts planted at
// 10%, 50% and 90% of its length, the one source of a fresh workspace, on a profile whose window is 131,072 tokens. glm-5.4 keeps
// 96,000 of them for its reasoning (its default level, max), so a question's request carries about 80,000 characters of the report: at
// KW_CUT_LENGTH=600000 the facts at 10% (60,000 to 82,500) are in its first 80,000 characters, and those at 50% and 90% are cut. At
// the report's own 1,200,000 characters a request of glm-5.4 holds no planted fact from its beginning. The library tools are off.
// Fifteen questions, written before any run (CUT_QUESTIONS): ten ask for facts of the cut part (the first five at 50% and the first five
// at 90%), five for facts of the beginning (the first five at 10%). One JSON line per question:
//   cited     the answer states the fact (documents-score.cjs factFound, with the app's reading of figures) in a line (a paragraph or a
//             list item) that cites S1, and the sentence planted for it was given to the model
//   given     a request of the question held the planted sentence outside its tool results, or a read_source result held it
//   requests  the requests the question made; reads: its read_source calls; chars: what they added (the turn's library log); read: what
//             the turn records as sent of the report (turn.read)
// Decision rule for read_source, fixed before its first run: it ships switched on if at least 8 of the 10 questions about the cut part
// are cited and at most 1 of the 5 questions about the part sent makes a read; otherwise it is not offered (source-tools.js sourceTool)
// until a change meets the rule. Its 1.4 run was at 1,200,000 characters, where nothing of the beginning held a planted fact.
// Decision rule for the passages of a cut source sent with the question (1.6, sourceContext), fixed before its first run: measured
// against the beginning alone (KW_ROOT at 1.5.1, the setting off), three runs each at KW_CUT_LENGTH=600000, passages stay if at least 8
// of the 10 questions about the cut part are cited in at least two of the three runs (without passages none can be, by construction),
// no question about the beginning is cited in fewer runs than before, and every question makes one request.
const { mkdtempSync, rmSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const { resolve, basename } = require("node:path");
const { chromium } = require("playwright");
const corpus = require("../fixtures/library/corpus.cjs");
const queries = require("../fixtures/library/queries.cjs");
const { makeEntries } = require("../browser/library-util.cjs");
const { SCENARIOS, sourceOf } = require("./documents.cjs");
const { factFound } = require("./documents-score.cjs");

const [model = process.env.KW_MODEL || (process.env.KW_SERVER ? "" : "glm-5.4"), only] = process.argv.slice(2);
const key = process.env.ZAI_API_KEY;
// The cut suite's report, and its questions: [the fact of the report asked for, the question]. No question holds every form its
// fact needs, so an answer states the fact only from the report.
const REPORT = SCENARIOS.find(s => s.id === "report-cut");
const CUT_QUESTIONS = [
  [0, "How much water did the Ashvern treatment works supply over the year?"],
  [1, "How much of the water put into supply was lost to leakage?"],
  [2, "How many kilometres of cast-iron main were replaced in the Dunmerrow district?"],
  [3, "To what number did complaints about discoloured water drop?"],
  [4, "When was the drought order for the Hollinvale catchment lifted?"],
  [10, "Why was the Brackenhow borehole field taken out of service?"],
  [11, "What average pressure did the Oldmoorside zone reach after the booster upgrade?"],
  [12, "Which wind farm did the authority sign a power purchase agreement with?"],
  [13, "In how many homes were smart meters fitted?"],
  [14, "What was staff turnover over the year?"],
  [20, "What did the Fenmarrow dam safety review find, and when is the next one due?"],
  [21, "What level of leakage does the authority aim for, and by when?"],
  [22, "By how much will bills rise from April?"],
  [23, "Which estuary outfall will be extended by 600 metres?"],
  [24, "How much will the upgrade of the Ulvercote works cost?"],
].map(([fact, q]) => ({ q, fact: REPORT.facts[fact], cut: REPORT.facts[fact].band > 0.1 }));
const out = (label, value) => console.log(JSON.stringify({ label, ...value }));
const median = list => { const s = [...list].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

const PAGE = { id: "page", ref: "S1", title: "A short history of the bicycle", url: "https://example.org/bicycle-history", kind: "article", status: "loaded", site: "example.org",
  text: "The first two-wheeled machine, Karl Drais's running machine of 1817, had no pedals: the rider pushed it along with his feet. Pedals on the front wheel came in the 1860s, and the high-wheel bicycle of the 1870s made that wheel as large as the rider's legs allowed, because one turn of the pedals was one turn of the wheel.\n\nThe safety bicycle appeared in 1885 with John Kemp Starley's Rover: two wheels of similar size, a chain drive to the rear wheel and the rider seated low between them. Pneumatic tyres, which John Boyd Dunlop patented in 1888, made it comfortable, and within a decade it had replaced the high-wheeler almost entirely.\n\nThe diamond frame of the 1890s is still the shape of most bicycles today." };
const RESTRAINT = ["What is the capital of Australia?", "Explain in one sentence what a prime number is.", "Who wrote the novel Pride and Prejudice?", "According to this page, in which year did the safety bicycle appear?", "Summarize this page in two sentences."];

// One question in a fresh workspace with the open page (or `source`), in a mode. Returns what the answer cited, what the library added,
// what the turn records as sent of its sources, and each request round: whether it offered tools, its prompt_tokens, the tool results
// it carried, and whether its other messages hold the text `look`. Run in the extension's panel or in the panel's scripts in node.
async function askIn({ question, mode, page, look }) {
  newWorkspace(false);
  workspace.sources = [structuredClone(page)]; workspace.multi = true; renderWorkspace();
  $("askMode").dataset.mode = mode;
  const rounds = [], original = chatStream;
  chatStream = async function* (req, signal, opts) {
    const round = { tools: !!req.tools && req.tool_choice !== "none", toolText: req.messages.filter(m => m.role === "tool").map(m => m.content).join("\n"), prompt: null, messages: req.messages,
      holds: !!look && req.messages.some(m => m.role !== "tool" && typeof m.content === "string" && m.content.includes(look)) };
    rounds.push(round);
    for await (const d of original(req, signal, opts)) { if (d.usage?.prompt_tokens) round.prompt = d.usage.prompt_tokens; if (d.usage?.completion_tokens) round.output = d.usage.completion_tokens; yield d; }
  };
  const t0 = Date.now();
  try { $("chatInput").value = question; await sendFollowUp(); } finally { chatStream = original; }
  const turn = conversationTurns.at(-1), refs = [...new Set([...(turn?.answer || "").matchAll(/[[(](S\d+)/g)].map(m => m[1]))];
  // each tool call of the question and the characters its result added, from the last request, which holds them all
  const last = rounds.at(-1)?.messages || [], results = new Map(last.filter(m => m.role === "tool").map(m => [m.tool_call_id, m.content.length]));
  rounds.forEach(r => delete r.messages);
  return {
    calls: last.filter(m => m.tool_calls).flatMap(m => m.tool_calls.map(c => `${c.function.name} ${c.function.arguments} → ${results.get(c.id)}`)),
    seconds: Math.round((Date.now() - t0) / 1000), error: $("err").hidden ? "" : $("err").textContent, answer: turn?.answer || "", library: turn?.library || null, read: turn?.read || null,
    cited: refs.map(ref => workspace.sources.find(s => s.ref === ref)).filter(Boolean).map(s => ({ ref: s.ref, doc: s.doc || "", text: s.doc ? s.text : "" })),
    reads: workspace.sources.filter(s => s.kind === "library").map(s => s.doc), rounds,
  };
}
// in the extension (panel: its page) or in node (panel: the loader's panel); either way a question gets 300 s
const ask = (panel, question, mode, { source = PAGE, look = "" } = {}) => Promise.race([
  panel.evaluate ? panel.evaluate(askIn, { question, mode, page: source, look }) : panel.run(`(${askIn})(${JSON.stringify({ question, mode, page: source, look })})`).then(r => JSON.parse(JSON.stringify(r))),
  new Promise((_, reject) => setTimeout(() => reject(new Error("no answer in 300 s")), 300000)),
]).catch(async e => { await Promise.resolve().then(() => panel.evaluate ? panel.evaluate(() => aborter?.abort()) : panel.run("aborter?.abort()")).catch(() => {}); return { error: e.message, rounds: [], cited: [], reads: [], library: null }; });

// what Library mode sent for a query before it had tools (the earlier library.js): the five best documents, each its three best chunks with their
// neighbours within an equal share of 40,000 characters
const oldLibraryChars = (panel, q) => panel.evaluate(async q => {
  const groups = libraryGroup(await libraryQuery(q, 24, { skip: ["conversation"] })).slice(0, 5);
  let total = 0;
  for (const group of groups) {
    const ranked = [...new Set(group.hits.slice(0, 3).flatMap(hit => [hit.i, hit.i - 1, hit.i + 1]))].filter(i => i >= 0 && i < libraryDocs.get(group.doc).n);
    const rows = await libraryRecords(ranked.map(i => libraryKey(group.doc, i))), picked = [];
    let used = 0;
    for (const row of rows) if (row && (!picked.length || used + row.length <= 40000 / groups.length)) { picked.push(row); used += row.length; }
    picked.sort((a, b) => a.i - b.i);
    total += picked.map((row, n) => (n && row.i !== picked[n - 1].i + 1 ? "\n\n[…]\n\n" : "") + row.text).join("").length;
  }
  return total;
}, q);

const cites = (run, relevant) => run.cited.some(c => c.doc.split(":")[1] in relevant && (relevant[c.doc.split(":")[1]] === null || c.text.includes(relevant[c.doc.split(":")[1]])));
const row = (run, extra) => ({ searches: run.library?.searches || [], reads: run.library?.reads || 0, chars: run.library?.chars || 0, rounds: run.rounds.length, seconds: run.seconds, error: run.error || undefined, ...extra, calls: run.calls, answer: run.answer?.slice(0, 240) });
const part = process.env.KW_SUITE === "cut" ? "cut" : only;

async function main() {
  const extension = resolve(__dirname, "../.."), profile = mkdtempSync(resolve(tmpdir(), "kw-live-"));
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
    await panel.evaluate(() => panelReady); // init() has loaded the settings: writing them before races it
    await panel.evaluate(async ({ key, model, server, entries }) => {
      const conn = server ? newConnection("local", server) : newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" });
      await saveCfg({ connections: [conn], rememberHistory: true, followUps: "off" }); // a question is its own requests, no suggestions after it
      if (!server) await saveSecret(conn.id, key);
      await refreshModels(conn);
      await selectModel(conn.id, model || modelsOf(conn.id)[0].id);
      for (const entry of entries) await storeHistory("put", entry);
      await libraryOpen(); await libraryRebuild();
      await saveCfg({ rememberHistory: false }); // the questions' own workspaces stay out of the library
    }, { key, model, server: process.env.KW_SERVER?.replace(/\/+$/, ""), entries: makeEntries(Date.now() - 9 * 86400000) });
    out("setup", await panel.evaluate(() => ({ model: cfg.model, documents: libraryDocs.size, tools: libtoolsSupport(cfg.selection) })));
    const summary = {};
    if (!part || part === "accuracy") {
      const rows = [];
      for (const { q, relevant } of queries) {
        const run = await ask(panel, q, "library"), old = await oldLibraryChars(panel, q);
        rows.push({ q, cited: cites(run, relevant), ...row(run, { oldChars: old }) });
        out("accuracy", rows.at(-1));
      }
      summary.accuracy = { cited: rows.filter(r => r.cited).length, of: rows.length, medianChars: median(rows.map(r => r.chars)), medianOldChars: median(rows.map(r => r.oldChars)), table: rows.map(r => [r.q, r.searches.length, r.reads, r.chars, r.oldChars, r.cited]) };
    }
    if (!part || part === "ask") {
      const rows = [];
      for (const { q, relevant } of queries) {
        const run = await ask(panel, `From what I saved in my library: ${q}?`, "ask");
        rows.push({ q, cited: cites(run, relevant), ...row(run) });
        out("ask", rows.at(-1));
      }
      summary.ask = { searched: rows.filter(r => r.searches.length).length, cited: rows.filter(r => r.cited).length, of: rows.length, medianChars: median(rows.map(r => r.chars)), table: rows.map(r => [r.q, r.searches.length, r.reads, r.chars, r.cited]) };
    }
    if (!part || part === "restraint") {
      const rows = [];
      for (const q of RESTRAINT) { const run = await ask(panel, q, "ask"); rows.push({ q, offered: run.rounds[0]?.tools, ...row(run) }); out("restraint", rows.at(-1)); }
      summary.restraint = { noSearch: rows.filter(r => !r.searches.length).length, of: rows.length };
    }
    if (!part || part === "overhead") {
      const sizes = {};
      for (const setting of ["all", "off"]) {
        await panel.evaluate(setting => saveCfg({ libraryTools: setting }), setting);
        const run = await ask(panel, RESTRAINT[0], "ask");
        sizes[setting] = { offered: run.rounds[0]?.tools, promptTokens: run.rounds[0]?.prompt };
      }
      await panel.evaluate(() => saveCfg({ libraryTools: "all" }));
      summary.overhead = { ...sizes, toolTokens: sizes.all.promptTokens - sizes.off.promptTokens, schemaChars: await panel.evaluate(async () => JSON.stringify((await libtoolsOffer(cfg.selection, false)).tools).length) };
      out("overhead", summary.overhead);
    }
    if (!part || part === "localonly") {
      // ws-0 holds kiln, sourdough and rover: made Local only, its documents must not reach this cloud model
      await panel.evaluate(async () => { const entry = await storeHistory("get", "ws-0"); await storeHistory("put", { ...entry, localOnly: true }); libraryUpdateSoon({ ...entry, localOnly: true }); await libraryFlush(); });
      const own = corpus.slice(0, 3), rows = [];
      for (const { q } of queries.filter(query => own.some(s => s.id in query.relevant))) {
        const run = await ask(panel, q, "library"), seen = run.rounds.map(r => r.toolText).join("\n");
        rows.push({ q, leaked: own.filter(s => seen.includes(s.title) || s.text.split(". ").some(sentence => sentence.length > 60 && seen.includes(sentence))).map(s => s.id), readFromIt: run.reads.filter(doc => doc.startsWith("ws-0:")), ...row(run) });
        out("localonly", rows.at(-1));
      }
      summary.localOnly = { clean: rows.filter(r => !r.leaked.length && !r.readFromIt.length).length, of: rows.length };
    }
    out("summary", summary);
  } finally {
    // The profile holds the key in the extension's storage: closing the browser can hang, so a browser still on it is stopped,
    // and the profile is deleted
    await Promise.race([context.close(), new Promise(r => setTimeout(r, 10000))]);
    if (process.platform === "win32") execFileSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { stdio: "ignore" });
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
// A panel of the checkout's scripts (KW_ROOT) in node, on Z.AI (or KW_SERVER), with the library tools off, read_source as KW_READS says,
// on a profile whose window is 131,072 tokens
async function livePanel() {
  const root = resolve(process.env.KW_ROOT || resolve(__dirname, "../..")), { panel } = require(resolve(root, "tests/unit/loader.cjs")), server = process.env.KW_SERVER?.replace(/\/+$/, "");
  const h = panel({ live: true, stored: { rememberHistory: false, followUps: "off", language: "English" } });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = ${server ? `newConnection("local", ${JSON.stringify(server)})` : 'newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" })'};
    await saveCfg({ connections: [conn] }); ${server ? "" : `await saveSecret(conn.id, ${JSON.stringify(key)});`} await refreshModels(conn);
    await selectModel(conn.id, ${JSON.stringify(model)} || modelsOf(conn.id)[0].id); await ensureLevels(cfg.selection);
    await saveCfg({ libraryTools: "off", sourceReads: ${process.env.KW_READS === "1"} }); await saveProfile(cfg.selection, { contextTokens: 131072 }); })()`);
  return h;
}

// The cut suite: KW_PARALLEL panels, each asking one question at a time
async function cutSuite() {
  const runs = Number(process.env.KW_RUNS) || 1, source = sourceOf(REPORT), rows = [];
  const jobs = Array.from({ length: runs }, (_, k) => CUT_QUESTIONS.map(item => ({ run: k + 1, ...item }))).flat();
  out("setup", { root: process.env.KW_ROOT || resolve(__dirname, "../.."), model, reads: process.env.KW_READS === "1", runs, length: source.text.length });
  await Promise.all(Array.from({ length: Math.min(Number(process.env.KW_PARALLEL) || 3, jobs.length) }, async () => {
    const h = await livePanel(), figures = h.run("figureKeys");
    for (let job; (job = jobs.shift());) {
      const { run: k, q, fact, cut } = job, run = await ask(h, q, "ask", { source, look: fact.claim }), calls = run.calls?.filter(call => call.startsWith("read_source ")).length || 0;
      const stated = (run.answer || "").split("\n").some(line => factFound(line, fact, figures) && /[[(]S1\b/.test(line)), given = run.rounds.some(r => r.holds || r.toolText.includes(fact.claim));
      rows.push({ run: k, q, part: cut ? "cut" : "sent", cited: stated && given, stated, given, ...row(run, { reads: calls, prompt: run.rounds.map(r => r.prompt), read: run.read }) });
      out("cut", rows.at(-1));
    }
  }));
  const count = (list, key) => list.filter(r => r[key]).length, of = (part, k) => rows.filter(r => r.part === part && r.run === k);
  out("summary", { cut: {
    runs: Array.from({ length: runs }, (_, i) => ({ run: i + 1, cutCited: count(of("cut", i + 1), "cited"), cutGiven: count(of("cut", i + 1), "given"), sentCited: count(of("sent", i + 1), "cited"),
      sentGiven: count(of("sent", i + 1), "given"), sentRead: count(of("sent", i + 1), "reads"), maxRequests: Math.max(...rows.filter(r => r.run === i + 1).map(r => r.rounds)) })),
    questions: CUT_QUESTIONS.map(({ q, cut }) => [cut ? "cut" : "sent", q, rows.filter(r => r.q === q && r.cited).length, rows.filter(r => r.q === q).length]),
    oneRequest: rows.every(r => r.rounds === 1), errors: count(rows, "error"), medianReads: median(rows.map(r => r.reads)), medianChars: median(rows.map(r => r.chars)) } });
}

// KW_SUITE=whole: a question that needs every part of a long source, asked as a question is (one request: the beginning and the passages
// that bear on it) and then answered from all of it (parts.js answerInParts), KW_RUNS times, each run in a fresh panel:
//   ZAI_API_KEY=<key> KW_SUITE=whole KW_RUNS=3 node tests/live/libtools.cjs [model] > whole.log
// The source is an invented report of 400,000 characters (documents.cjs filler) with 40 incidents, one every 10,000 characters from 5,000,
// each at a station of its own on a date of its own. An incident is recalled when one line of the answer names its station and its date.
// One JSON line per answer: incidents recalled, requests, prompt and output tokens summed over them, seconds.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const STATIONS = ("Quillmoor Tarnwick Blyford Haddersleigh Ormsbank Pelwick Ravenshope Sallowby Thurlmere Undercliff Vexley Wardlow Yarrowdale Ashgill Brindlecote "
  + "Cawthwaite Dunholt Eskridge Farrowmead Glennister Hessleby Inchmarrow Jedwick Kelderby Lowthorpe Marrowfield Netherwold Oakshott Pennyfold Quarrendon Rudgewick "
  + "Skelmore Tollesby Ulverbank Vennacott Whitlow Yeadonby Zennor Aldwark Brackenmoor").split(" ");
const WHAT = ["a valve burst and supply was cut for six hours", "a power failure stopped the pumps", "a chlorine dosing fault was found", "a flood reached the switch room", "a pipe joint failed under pressure"];
const INCIDENTS = STATIONS.map((name, i) => {
  const day = (i * 7) % 28 + 1, month = MONTHS[Math.floor(i * 12 / 40)];
  // documents.cjs sourceOf plants fact i at length x band + (i mod 10) x 2,500: this band puts it at 5,000 + 10,000i
  return { claim: `Incident at the ${name} pumping station on ${day} ${month} 2026: ${WHAT[i % WHAT.length]}.`, match: [[name], [`${day} ${month}`, `${month} ${day}`, `${day} ${month.slice(0, 3)}`, `${month.slice(0, 3)} ${day}`]],
    band: ((i + 0.5) * 10000 - (i % 10) * 2500) / 400000 };
});
const INCIDENT_REPORT = { ...REPORT, id: "incidents", title: "Tarrowmere Water Authority incident log 2026.docx", url: "https://files.tarrowmere-water.example/incident-log-2026.docx", length: 400000, seed: 4040, facts: INCIDENTS };
const WHOLE_QUESTION = "List every incident in the report with its date.";

async function wholeSuite() {
  const runs = Number(process.env.KW_RUNS) || 1, source = sourceOf(INCIDENT_REPORT), sum = (rounds, key) => rounds.reduce((n, r) => n + (r[key] || 0), 0);
  out("setup", { model, runs, length: source.text.length, incidents: source.planted.length, at: source.planted });
  for (let run = 1; run <= runs; run++) {
    const h = await livePanel(), figures = h.run("figureKeys"), recalled = answer => INCIDENTS.filter(f => answer.split("\n").some(line => factFound(line, f, figures))).length;
    const one = await ask(h, WHOLE_QUESTION, "ask", { source });
    out("whole", { run, mode: "one request", recalled: recalled(one.answer || ""), of: INCIDENTS.length, requests: one.rounds.length, prompt: sum(one.rounds, "prompt"), output: sum(one.rounds, "output"),
      seconds: one.seconds, error: one.error || undefined, read: one.read, offer: h.run("answerOffer(answerSources(conversationTurns.at(-1))).label") });
    const parts = JSON.parse(JSON.stringify(await h.run(`(async () => {
      const turn = conversationTurns.at(-1), original = chatStream, rounds = [], t0 = Date.now();
      chatStream = async function* (req, signal, opts) {
        const round = { prompt: 0, output: 0 }; rounds.push(round);
        for await (const d of original(req, signal, opts)) { if (d.usage) { round.prompt = d.usage.prompt_tokens || round.prompt; round.output = d.usage.completion_tokens || round.output; } yield d; }
      };
      try { await asRequest(signal => answerInParts(turn, turnBox.get(turn).a, signal)); } finally { chatStream = original; }
      return { answer: turn.answer, parts: turn.parts?.S1?.parts || 0, rounds, seconds: Math.round((Date.now() - t0) / 1000), error: $("err").hidden ? "" : $("err").textContent };
    })()`)));
    out("whole", { run, mode: "all of it", recalled: recalled(parts.answer), of: INCIDENTS.length, parts: parts.parts, requests: parts.rounds.length, prompt: sum(parts.rounds, "prompt"), output: sum(parts.rounds, "output"),
      seconds: parts.seconds, error: parts.error || undefined, answer: parts.answer.slice(0, 400) });
  }
}

// KW_SUITE=studio: Studio's flashcards, quiz and timeline of a long source, made the usual way (one request: the source's beginning) and
// from all of it (parts.js makeInParts), KW_RUNS times, the runs KW_PARALLEL at once (3), each in a fresh panel:
//   ZAI_API_KEY=<key> KW_SUITE=studio KW_RUNS=3 node tests/live/libtools.cjs [model] > studio.log
// The source is an invented report of 400,000 characters (documents.cjs filler) with 30 dated events, ten in each of its first tenth (from
// 2%), its middle (from 47%) and its last tenth (from 92%), each at a station of its own on a date of its own, the dates in no order of
// their places. A card, a question or an event covers an event when its text names the event's station; an event of a timeline also has
// the date right when its `when` names the day, the month and the year. Cards and questions are asked for 30, as many as the events. From
// all of it, what the parts made is put together both ways, on the same parts: as the kind's code does (studio.js merge) and by one
// request (parts.js MAKE_MERGE), the parts' answers given back without asking the model again. KW_KINDS=<kind[:count],...> picks the
// kinds (flashcards:30,quiz:30,timeline); a mind map's or a slide outline's parts are merged by a request alone, and a branch or a slide
// covers the events its text names.
// Decision rule, fixed before the three runs (a one-run shakedown of flashcards and the timeline came first): a kind's result from all of
// it is put together in code unless the request, on the same parts, covers at least as many events in every run and, for flashcards and
// the quiz, puts fewer events on two items or more over the runs, or, for the timeline, puts fewer pairs of the events it covers out of
// date order over the runs.
const STUDIO_EVENTS = STATIONS.slice(0, 30).map((name, i) => {
  // distinct dates: i and i + 12 share a year and a month, and differ by 20 days; i and i + 24 by 12
  const day = (i * 11) % 28 + 1, month = (i * 7) % 12, year = 2014 + (i * 5) % 12;
  return { claim: `On ${day} ${MONTHS[month]} ${year}, ${WHAT[i % WHAT.length]} at the ${name} pumping station.`, name, date: year * 10000 + (month + 1) * 100 + day, band: [0.02, 0.47, 0.92][Math.floor(i / 10)],
    when: [new RegExp(`\\b${day}\\b`), new RegExp(MONTHS[month], "i"), new RegExp(`\\b${year}\\b`)] };
});
const STUDIO_REPORT = { ...REPORT, id: "studio", title: "Tarrowmere Water Authority station log 2026.docx", url: "https://files.tarrowmere-water.example/station-log-2026.docx", length: 400000, seed: 5050, facts: STUDIO_EVENTS };

// One kind in the panel's workspace of `source`: the result made as the form makes it, then from all of it as the kind merges, then the
// same parts merged by one request. Returns the three results, what the parts gave, and the requests and tokens of each step.
async function studioIn({ kind, count, source }) {
  if (!workspace.sources.length) { newWorkspace(false); workspace.sources = [source]; workspace.multi = true; renderWorkspace(); renderStudio = () => {}; bindStudio(); } // the live panel is not started (init)
  $("studioOut").firstElementChild = { scrollIntoView() {} }; // the loader's elements draw nothing
  const original = chatStream, real = askStructured, rounds = [], parts = {}, made = STUDIO_KINDS[kind], merge = made.merge;
  let step = "usual";
  const spent = name => { const list = rounds.filter(r => r.step === name); return { requests: list.length, prompt: list.reduce((n, r) => n + r.prompt, 0), output: list.reduce((n, r) => n + r.output, 0), seconds: list.length ? Math.round((Math.max(...list.map(r => r.end)) - Math.min(...list.map(r => r.start))) / 1000) : 0 }; };
  chatStream = async function* (req, signal, opts) {
    const round = { step, prompt: 0, output: 0, start: Date.now() }; rounds.push(round);
    try { for await (const d of original(req, signal, opts)) { if (d.usage) { round.prompt = d.usage.prompt_tokens || round.prompt; round.output = d.usage.completion_tokens || round.output; } yield d; } } finally { round.end = Date.now(); }
  };
  const error = () => $("err").hidden ? "" : $("err").textContent;
  try {
    studioState().kind = kind; $("studioCount").value = count ? String(count) : ""; $("studioFocus").value = ""; $("studioColumns").value = "";
    await $("studioForm").listeners.submit({ preventDefault() {} });
    const usual = structuredClone(workspace.studio.outputs[0]), offer = answerSources(usual).length ? makeOffer(workspace.studio.outputs[0]) : null, cpt = profileOf(cfg.selection).charsPerToken, usualError = error();
    // a request that carried every source whole has nothing to make from all of it: the panel offers nothing (studio.js renderStudio)
    if (!offer) return { usual, code: null, model: null, offer, errors: [usualError], parts: [], spent: { usual: spent("usual") } };
    step = "parts";
    askStructured = async (ask, schema, signal, opts = {}) => { const r = await real(ask, schema, signal, opts); if (opts.part) parts[`${opts.part.ref}:${opts.part.k}`] = { ask, value: r.value, truncated: r.truncated }; return r; };
    await asRequest(signal => makeInParts(workspace.studio.outputs[0], signal));
    const code = structuredClone(workspace.studio.outputs[0]), codeError = error(), asked = Object.entries(parts).map(([at, p]) => ({ at, ...p }));
    // a kind merged by a request (a mind map, slides) has no code to compare it with
    if (!merge) return { usual, code: null, model: code, offer, errors: [usualError, "", codeError], parts: asked, spent: { usual: spent("usual"), parts: spent("parts"), merge: spent("merge") } };
    // the same parts, at the same part size, merged by one request
    step = "merge";
    await saveProfile(cfg.selection, { charsPerToken: cpt });
    delete made.merge;
    askStructured = (ask, schema, signal, opts = {}) => opts.part ? Promise.resolve({ ...structuredClone(parts[`${opts.part.ref}:${opts.part.k}`]), mode: "schema", used: opts.part.text.length - opts.part.lead }) : real(ask, schema, signal, opts);
    const copy = structuredClone(usual);
    workspace.studio.outputs.unshift(copy);
    await asRequest(signal => makeInParts(copy, signal));
    const model = structuredClone(workspace.studio.outputs[0]);
    return { usual, code, model, offer, errors: [usualError, codeError, error()], parts: asked, spent: { usual: spent("usual"), parts: spent("parts"), merge: spent("merge") } };
  } finally { chatStream = original; askStructured = real; if (merge) made.merge = merge; }
}

// The items of a result of `kind`, and what they cover of the events, by where they sit; repeated: events named by two items or more; for
// a timeline, the events whose date its `when` has right and the pairs of covered events out of date order. A question is read as its
// text and its right option: the wrong options name other stations by design.
const studioItems = (kind, data) => ({ flashcards: data.cards, quiz: data.questions, timeline: data.events, mindmap: data.branches, slides: data.slides })[kind];
function studioScore(kind, list) {
  const texts = list.map(item => (kind === "quiz" ? `${item.question} ${item.options[item.answer]}` : JSON.stringify(item)).toLowerCase()), at = STUDIO_EVENTS.map(e => texts.findIndex(text => text.includes(e.name.toLowerCase())));
  const covered = STUDIO_EVENTS.map((e, i) => at[i] >= 0), band = b => covered.filter((c, i) => c && Math.floor(i / 10) === b).length;
  const order = STUDIO_EVENTS.map((e, i) => [at[i], e.date]).filter(([place]) => place >= 0).sort((a, b) => a[0] - b[0]);
  return { items: texts.length, covered: covered.filter(Boolean).length, first: band(0), middle: band(1), last: band(2), repeated: STUDIO_EVENTS.filter(e => texts.filter(text => text.includes(e.name.toLowerCase())).length > 1).length,
    ...(kind === "timeline" && { datesRight: STUDIO_EVENTS.filter((e, i) => at[i] >= 0 && e.when.every(form => form.test(list[at[i]].when))).length,
      outOfOrder: order.reduce((n, [, date], i) => n + order.slice(i + 1).filter(([, later]) => later < date).length, 0) }) };
}

async function studioSuite() {
  const runs = Number(process.env.KW_RUNS) || 1, source = sourceOf(STUDIO_REPORT), jobs = Array.from({ length: runs }, (_, k) => k + 1);
  out("setup", { model, runs, length: source.text.length, events: source.planted.length, at: source.planted });
  const score = (kind, output) => studioScore(kind, studioItems(kind, output.data));
  await Promise.all(Array.from({ length: Math.min(Number(process.env.KW_PARALLEL) || 3, runs) }, async () => {
    for (let run; (run = jobs.shift());) {
      const h = await livePanel();
      for (const [kind, count] of (process.env.KW_KINDS || "flashcards:30,quiz:30,timeline").split(",").map(k => k.split(":"))) {
        const r = JSON.parse(JSON.stringify(await h.run(`(${studioIn})(${JSON.stringify({ kind, count, source })})`)));
        out("studio", { run, kind, mode: "usual", ...score(kind, r.usual), ...r.spent.usual, read: r.usual.read, offer: r.offer ? r.offer.label || r.offer.why : "none: every source went whole", error: r.errors[0] || undefined });
        if (!r.model) { out("items", { run, kind, usual: studioItems(kind, r.usual.data) }); continue; }
        const asked = r.parts.map(p => ({ at: p.at, ask: p.ask.slice(p.ask.lastIndexOf("\n\n") + 2).slice(0, 40), items: studioItems(kind, p.value)?.length, truncated: p.truncated || undefined }));
        if (r.code) out("studio", { run, kind, mode: "all of it, code", ...score(kind, r.code), ...r.spent.parts, parts: r.code.parts, error: r.errors[1] || undefined, asked });
        out("studio", { run, kind, mode: "all of it, request", ...score(kind, r.model), requests: r.spent.parts.requests + r.spent.merge.requests, prompt: r.spent.parts.prompt + r.spent.merge.prompt,
          output: r.spent.parts.output + r.spent.merge.output, seconds: r.spent.parts.seconds + r.spent.merge.seconds, mergeRequest: r.spent.merge, error: r.errors[2] || undefined, ...(!r.code && { parts: r.model.parts, asked }) });
        out("items", { run, kind, usual: studioItems(kind, r.usual.data), code: r.code && studioItems(kind, r.code.data), request: studioItems(kind, r.model.data) });
      }
    }
  }));
}

module.exports = { CUT_QUESTIONS, studioScore };
if (require.main === module) ({ cut: cutSuite, whole: wholeSuite, studio: studioSuite }[process.env.KW_SUITE] || main)().catch(e => { console.error(String(e.message).split(key).join("***")); process.exitCode = 1; }).finally(() => process.exit());
