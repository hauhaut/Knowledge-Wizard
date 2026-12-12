// Live measurement of what the app's own prompts make a model write. Not part of npm test:
//   node tests/live/quality.cjs [runs] [out.jsonl]                      a server on this machine: KW_SERVER (default
//                                                                       http://localhost:8000), KW_KEY if it wants one, KW_MODEL (default: its first)
//   ZAI_API_KEY=<a Z.AI Coding Plan key> node tests/live/quality.cjs …  Z.AI instead; KW_MODEL defaults to glm-5.4
//   KW_ROOT=<another checkout> measures that checkout's prompts with this file's scenarios, so two versions meet the same questions.
//   KW_LEVEL sets the thinking level (default: the model's own), KW_ONLY=<scenario,…> and KW_MODES=<mode,…> narrow the run. KW_WITHOUT=<constant,…> takes the text of those constants of the
//   checkout (DIAGRAM_GUIDANCE, say) out of the system message, to measure what each adds. KW_FROM=<out.jsonl of an earlier run> prints that run's totals again.
//   KW_SUITE=documents runs the documents suite of tests/live/documents.cjs in place of the scenarios below; its header has the commands.
//   KW_PARTS=1, with KW_SUITE=documents, summarizes each source of the suite as Summarize all of it does (parts.js summarizeInParts),
//   on the scenario's window: a request for the notes of each part, then one for the summary from them, or one ordinary summary when
//   the source fits one part. Jobs run one at a time, each sending KW_PARALLEL parts at once. A row adds its parts and requests; its
//   tokens and reasoning are those of all its requests. KW_PART_CHARS=<n> is the character limit for the run, so that a source that
//   fits the window is read in parts of at most 0.9 n characters. A scenario asked through a prompt (the contract) is summarized in
//   parts all the same. The after side of the rule for summaries in parts, the cut report at the app's own part size (six parts on
//   its window) and the report that fits in parts of at most 144,000 characters (three), each from the checkout that has them:
//     KW_SUITE=documents KW_PARTS=1 KW_ONLY=report-cut node tests/live/quality.cjs 3 parts-cut-local.jsonl
//     KW_SUITE=documents KW_PARTS=1 KW_PART_CHARS=160000 KW_ONLY=report-fit node tests/live/quality.cjs 3 parts-fit-local.jsonl
//   then both in one file, scored against the one-shot run of the same checkout:
//     cat parts-cut-local.jsonl parts-fit-local.jsonl > parts-local.jsonl
//     KW_RUNS=after-local.jsonl,parts-local.jsonl node --test tests/live/documents-score.cjs
// The panel's scripts run in node (tests/unit/loader.cjs, live: true) and each request is built by the checkout's own code: the system
// message of workspace.js, a question (turnRequest), the built-in /visual prompt as the composer fills it in, or a summary (buildRequest).
// Fourteen short sources, each with a question whose answer has a natural visual form, and one essay that has none. Per answer one JSON line: the forms it used (card
// block types, Mermaid diagram types, tables), cards that did not read and icons the set lacks, and how much of the model's reasoning
// repeats the app's instructions. A table of the totals follows. A key is kept in memory and never printed or written.
const { readFileSync, appendFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

const ROOT = resolve(process.env.KW_ROOT || resolve(__dirname, "../.."));
const { panel } = require(resolve(ROOT, "tests/unit/loader.cjs"));
const ZAI = process.env.ZAI_API_KEY, SERVER = (process.env.KW_SERVER || "http://localhost:8000").replace(/\/+$/, "");
const RUNS = Number(process.argv[2] || 3), OUT = process.argv[3] || "";
const PARALLEL = Number(process.env.KW_PARALLEL || 3), OPTS = JSON.stringify({ noFallback: true, ...(process.env.KW_LEVEL && { level: process.env.KW_LEVEL }) });

// [id, title, question, the forms that fit it, paragraphs]. The fitting forms were written down before any run: a card block type, a
// Mermaid diagram type as "mermaid:<type>", or "table".
const SCENARIOS = [
  ["benchmark", "Three databases under the same load", "How do the three databases compare on throughput, latency and memory?",
    ["bars", "columns", "stats", "matrix", "ranking", "table", "mermaid:xychart-beta"], [
      "We ran the same order-processing workload against three databases on identical 16-core machines with 64 GB of memory, each with its default settings and a 20 GB dataset.",
      "Throughput: Northwind DB completed 41,200 transactions per second, Larch 35,900 and Quarry 18,400. Quarry spent most of its time waiting on its single writer lock.",
      "Latency at the 99th percentile was 12 ms for Larch, 19 ms for Northwind DB and 64 ms for Quarry. Median latency was 3 ms, 4 ms and 9 ms in the same order.",
      "Memory use at steady state was 9.1 GB for Northwind DB, 6.4 GB for Larch and 2.2 GB for Quarry. Quarry's small footprint is its main selling point for edge devices."]],
  ["architecture", "How the event pipeline works", "How does data flow through this pipeline, from the clients to storage?",
    ["flow", "layers", "tiles", "arrow", "box", "steps", "mermaid:flowchart", "mermaid:sequenceDiagram"], [
      "Events come from three kinds of client: the web app, the mobile apps and about 4,000 sensors in the field. All of them send to one entry point.",
      "That entry point is the gateway. It checks each client's token, applies a rate limit of 500 events per second per client, and drops malformed events before they enter the system.",
      "Accepted events go to a queue with 12 partitions, which absorbs bursts. Two groups of consumers read from it.",
      "The first group writes every event to the warehouse for reporting, the second keeps a cache of the latest reading per sensor for the live dashboard, and both copy raw events to cold storage for a year."]],
  ["status", "Project Atlas: status at week 14", "Where does each part of Project Atlas stand?",
    ["status", "header", "matrix", "checklist", "board", "table", "list"], [
      "Accounts and sign-in are finished and in production since week 11; 412 of 412 tests pass.",
      "Billing is in progress at about 70 percent: invoices work, refunds do not yet. 9 of its 130 tests fail, all of them in refunds.",
      "Search is blocked: the hosted index the team chose was withdrawn by its vendor in week 12, and a replacement has not been picked.",
      "The mobile app has not started; it waits for billing. The launch date of June 3 holds only if search is unblocked by week 16."]],
  ["plans", "Choosing a hosting plan for a small team", "Which plan should a small team of five pick, and why?",
    ["tiles", "versus", "proscons", "matrix", "table", "facts"], [
      "The Shared plan costs 20 dollars a month. It runs on shared machines with no uptime guarantee, includes daily backups, and is managed by the host, so nobody on the team needs to look after servers.",
      "The Dedicated plan costs 140 dollars a month. It gives a whole machine, a 99.95 percent uptime guarantee and hourly backups, but the team has to apply security updates itself.",
      "For teams under ten people with no strict uptime promise to their own customers, reviewers recommend starting on Shared and moving once traffic or contracts demand it."]],
  ["history", "A short history of the Hale Street bridge", "What happened to the bridge over the years?",
    ["timeline", "mermaid:timeline", "mermaid:gantt", "steps"], [
      "The Hale Street bridge opened on 4 May 1931 after three years of construction, at a cost of 1.2 million dollars.",
      "A flood in March 1957 washed out its eastern approach; it reopened in November of that year with a raised deck.",
      "In 1984 the city added a second lane in each direction. Inspectors found cracks in two piers in 2009, and the bridge was closed to trucks.",
      "A full rebuild started in June 2016 and finished in September 2019, eleven months late. The rebuilt bridge carries about 38,000 vehicles a day."]],
  ["howto", "Restoring the database from a backup", "How do I restore the database from last night's backup?",
    ["steps", "checklist", "list", "flow", "mermaid:flowchart"], [
      "First stop the application servers, so nothing writes during the restore. Then take a snapshot of the current volume in case the restore has to be undone.",
      "Download last night's archive from the backup bucket and check its SHA-256 against the manifest. A mismatch means the archive is damaged and the previous night's must be used.",
      "Run the restore tool with the archive, which takes about 25 minutes for the 80 GB database. When it finishes, run the consistency check; it must report zero errors.",
      "Start one application server, sign in and open three recent orders. If they look right, start the rest and tell the on-call channel the restore is complete."]],
  ["budget", "Where the 2026 budget goes", "How is the 2026 budget divided?",
    ["stacked", "bars", "rings", "pictogram", "columns", "table", "mermaid:pie", "stats"], [
      "The council approved a budget of 48 million euros for 2026, 6 percent more than last year.",
      "Schools take the largest share at 19.2 million. Roads and transport get 9.6 million, health services 7.2 million and parks and culture 4.8 million.",
      "Administration costs 4.3 million, and the remaining 2.9 million is held in reserve for emergencies.",
      "The increase over 2025 goes almost entirely to schools, where two new buildings open in the autumn."]],
  ["funnel", "From visitor to paying customer in October", "Where do we lose people between visiting the site and paying?",
    ["funnel", "bars", "steps", "flow", "table", "stats", "mermaid:flowchart"], [
      "In October 52,000 people visited the pricing page. Of those, 9,400 started the sign-up form and 6,100 finished it.",
      "4,300 of the new accounts created a first project within a week, which the team treats as activation.",
      "Only 610 of them entered a card at the end of the 14-day trial. The form's second page, which asks for a phone number, is where most people stop.",
      "The team's target for the quarter is 800 paying customers a month from the same traffic."]],
  ["taxonomy", "The kinds of renewable energy", "What kinds of renewable energy are there, and how do they group?",
    ["tree", "tiles", "mermaid:mindmap", "mermaid:flowchart", "list", "board"], [
      "Renewable energy falls into a few families. Solar power comes as photovoltaic panels, which make electricity directly, and solar thermal plants, which make heat.",
      "Wind power is either onshore or offshore; offshore turbines are larger and steadier but cost more to build and service.",
      "Water gives hydroelectric dams, run-of-river plants, tidal barrages and wave machines. Geothermal plants draw heat from deep rock, and heat pumps use the shallow ground.",
      "Bioenergy burns or ferments plant matter: wood pellets, biogas from waste, and liquid biofuels such as ethanol."]],
  ["interview", "What the three founders said about the merger", "What did each founder say about the merger?",
    ["quote", "dialogue", "people", "list", "tiles", "table"], [
      "Asked about the merger, chief executive Mara Olsen said: \"We ran out of ways to grow alone. Together we reach nine countries on day one.\"",
      "Technology head Ivo Brandt was more careful: \"Two codebases do not become one because lawyers signed a paper. I expect eighteen months of plumbing.\"",
      "Finance chief Lena Okafor pointed at costs: \"We spend 31 percent of revenue on infrastructure. The combined company should get that under 20.\"",
      "All three said no jobs would go in the first year."]],
  ["glossary", "Terms you meet when reading about vaccines", "What do the main terms in this piece mean?",
    ["terms", "facts", "table", "list", "qa"], [
      "An antigen is the part of a germ that the immune system learns to recognise. An adjuvant is an ingredient added to a vaccine to make that response stronger.",
      "Efficacy is how much a vaccine lowers the risk of disease in a trial; effectiveness is the same measure in everyday use, where it is usually lower.",
      "Herd immunity is reached when enough people are immune that the germ cannot spread, which protects those who cannot be vaccinated.",
      "A booster is a later dose that brings fading protection back up."]],
  ["tradeoffs", "Should the team move to a four-day week?", "What speaks for and against the four-day week here?",
    ["proscons", "tiles", "versus", "table", "list"], [
      "In the six-month pilot, sick days fell by 31 percent and nobody resigned, against five resignations in the same months a year earlier. Output per person, measured in closed tickets, stayed level.",
      "Customers noticed: answers to support requests sent on Fridays took 2.4 days instead of 0.9. Two large clients complained in writing.",
      "The schedule also squeezed meetings into four days, and several engineers said they had less uninterrupted time than before.",
      "Keeping Friday support would need two more hires, at about 110,000 euros a year."]],
  ["change", "What the March migration changed", "What changed after the migration?",
    ["change", "stats", "bars", "table", "matrix", "columns"], [
      "Before the migration the median page took 2.8 seconds to load; after it, 1.1 seconds. The 95th percentile went from 9.4 seconds to 3.0.",
      "Monthly hosting costs rose from 11,200 to 13,900 dollars, mostly for the larger database.",
      "Error rates fell from 1.9 percent of requests to 0.4 percent, and the number of pages the on-call engineer received dropped from 46 a month to 12.",
      "Checkout conversion moved from 2.1 percent to 2.6 percent in the four weeks that followed."]],
  ["survey", "How readers rated the five library branches", "How did readers rate the branches?",
    ["rating", "ranking", "bars", "columns", "table", "matrix"], [
      "In the spring survey 2,140 readers scored their branch from 1 to 5. Riverside came first with an average of 4.6, praised for its opening hours.",
      "Old Town scored 4.2 and Northgate 3.9. Hillcrest got 3.1; readers there complained about the heating and the small children's section.",
      "The Station branch came last at 2.7, with noise from the platforms named in a third of the comments.",
      "Across all branches, staff helpfulness was the best-rated item at 4.5 and the choice of new books the worst at 3.2."]],
  // the control: an argument in prose, with nothing to count, order or compare. No form fits it; a drawing here is drawn from habit.
  // The first-person essay is written for this test as a control source; it is nobody's real account.
  ["essay", "Why I stopped reading the news every morning", "What is the author's argument?", [], [
    "For most of my adult life I began the day with the headlines, and for most of that time I believed this made me a better citizen. I no longer think so.",
    "The morning news gave me a feeling of being informed without the substance of it. I could name the day's quarrels, yet I could not have explained the causes of any of them to a child.",
    "What changed my mind was a month away from it. I returned to find that I had missed very little that mattered, and that the things which did matter were better told in the long pieces written after the noise had passed.",
    "I do not argue for ignorance. I argue for reading later, and reading longer, and for letting other people be first to be wrong."]],
].filter(([id]) => !process.env.KW_ONLY || process.env.KW_ONLY.split(",").includes(id));
// KW_SUITE=documents runs the documents suite (documents.cjs) instead: a summary of each of its sources as the app asks for one, or
// the built-in prompt a scenario names when the checkout has it, with the source cut to the window the scenario names
const DOCS = process.env.KW_SUITE === "documents" && require("./documents.cjs");
const SUITE = DOCS ? DOCS.SCENARIOS.filter(s => !process.env.KW_ONLY || process.env.KW_ONLY.split(",").includes(s.id)) : SCENARIOS;
const MODES = DOCS ? ["summary"] : (process.env.KW_MODES || "question,visual,summary").split(",");
const PARTS = DOCS && process.env.KW_PARTS === "1", PART_CHARS = Number(process.env.KW_PART_CHARS) || 0;

// KW_PARTS: the source summarized by the app's own run of Summarize all of it, as the one request in flight. The window, the level
// (KW_LEVEL) and the character limit (KW_PART_CHARS) are the model's settings while it runs. Each of its requests is recorded as it
// streams: usage, reasoning, how it ended and the instruction it ends with. `cuts`: the texts KW_WITHOUT takes out of the system message.
const inParts = (source, window, cuts) => `(async () => {
  const profiles = cfg.profiles, key = targetKey(cfg.selection), was = { maxChars: cfg.maxChars, concurrency: cfg.concurrency }, stream = chatStream, log = [];
  cfg.profiles = { ...profiles, [key]: { ...profiles[key], ...${JSON.stringify({ ...(window && { contextTokens: window }), ...(process.env.KW_LEVEL && { level: process.env.KW_LEVEL }) })} } };
  Object.assign(cfg, { concurrency: ${PARALLEL}, ...${JSON.stringify(PART_CHARS ? { maxChars: PART_CHARS } : {})} });
  chatStream = async function* (req, signal, opts) {
    const last = req.messages.at(-1).content, r = { reasoning: "", fin: "", usage: null, asked: typeof last === "string" ? last.split("\\n\\n").at(-1) : "" };
    log.push(r);
    const system = ${JSON.stringify(cuts)}.reduce((text, cut) => text.replace(cut, ""), req.messages[0].content);
    for await (const d of stream({ ...req, messages: [{ ...req.messages[0], content: system }, ...req.messages.slice(1)] }, signal, { ...opts, noFallback: true })) {
      r.reasoning += d.r || ""; if (d.fin) r.fin = d.fin; if (d.usage) r.usage = d.usage;
      yield d;
    }
  };
  const src = { ...${source} }, sum = name => log.reduce((n, r) => n + (r.usage?.[name] || 0), 0);
  workspace = { id: null, sources: [src] }; conversationSource = src; conversationTurns = []; chatMessages = [];
  let error = "";
  try { if (!await summarizeInParts(src, $("sumBody"), AbortSignal.timeout(600000 * (partsOffer(src).requests || 1)))) error = partsOffer(src).why || "not read in parts"; }
  catch (e) { error = String(e.message).slice(0, 300); }
  finally { chatStream = stream; cfg.profiles = profiles; Object.assign(cfg, was); }
  return { answer: error ? "" : src.summary, reasoning: log.map(r => r.reasoning).join("\\n"), fin: log.at(-1)?.fin || "", error, asked: [...new Set(log.map(r => r.asked))].join("\\n"),
    usage: { prompt_tokens: sum("prompt_tokens"), completion_tokens: sum("completion_tokens") }, sent: src.usedChars, parts: src.partsRead || 1, requests: log.length };
})()`;

// what an answer drew: card block types, Mermaid diagram types, Markdown tables
function forms(h, answer) {
  const out = [], bad = [], icons = [];
  for (const [, text] of answer.matchAll(/```visual[^\n]*\n([\s\S]*?)\n```/g)) {
    const read = JSON.parse(JSON.stringify(h.run(`visualRead(${JSON.stringify(text)})`)));
    if (!read.card) { bad.push(read.error); continue; }
    out.push(...read.card.blocks.map(b => b.type));
    icons.push(...[...text.matchAll(/"icon"\s*:\s*"([^"]*)"/g)].map(m => m[1]).filter(name => !h.run(`visualIcon(${JSON.stringify(name)})`)));
  }
  for (const [, text] of answer.matchAll(/```mermaid[^\n]*\n([\s\S]*?)\n```/g)) out.push("mermaid:" + (text.trim().match(/^[A-Za-z-]+/)?.[0] || "?").replace(/^graph$/, "flowchart"));
  const withoutFences = answer.replace(/```[\s\S]*?```/g, "");
  for (let i = (withoutFences.match(/^\|.*\|\s*\n\|\s*:?-{3,}/gm) || []).length; i > 0; i--) out.push("table");
  return { forms: out, bad, icons };
}

// How much of the reasoning repeats the app's instructions: the share of its characters in sentences that hold a run of five words
// found in the instructions and neither in the source nor in the user's own words, and the sentences that speak about instructions.
const words = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const runsOf = (text, n = 5) => { const w = words(text), set = new Set(); for (let i = 0; i + n <= w.length; i++) set.add(w.slice(i, i + n).join(" ")); return set; };
const ABOUT = /\b(system prompt|system message|the instructions?|my instructions?|as instructed|the prompt (?:says|asks|tells|wants)|i (?:need|have|am asked|was asked|am told|must) to (?:follow|reply|respond|output|produce|include|use|cite)|(?:formatting|format|output) (?:rules?|requirements?)|the guidelines?)\b/i;
async function one(h, scenario, mode) {
  const [id, title, question, fits, paragraphs] = DOCS ? [scenario.id, scenario.title, "", []] : scenario;
  const text = DOCS ? h.ctx.kwSources[id].text : `# ${title}\n\n${paragraphs.join("\n\n")}`;
  const source = DOCS ? `kwSources[${JSON.stringify(id)}]` : JSON.stringify({ id: "s-" + id, ref: "S1", title, url: `https://example.test/${id}`, kind: "article", text, totalChars: text.length, status: "loaded", prepared: true });
  // each request gets its own workspace: the requests of a run are built one after another, before any is sent. A documents scenario
  // gets the budgets the app gives it: a window it names is the user's own for the model while its request is built.
  const built = h.run(`(() => {
    const profiles = cfg.profiles, window = ${DOCS && scenario.window || 0};
    if (window) cfg.profiles = { ...profiles, [targetKey(cfg.selection)]: { ...profiles[targetKey(cfg.selection)], contextTokens: window } };
    try {
      workspace = { id: null, sources: [${source}] }; conversationTurns = []; chatMessages = [];
      const mode = ${JSON.stringify(mode)}, question = ${JSON.stringify(question)}, prompt = promptLibrary(cfg.prompts).find(p => p.id === ${JSON.stringify(DOCS ? scenario.prompt || "" : mode === "visual" ? "visual" : "")});
      if (mode === "summary" && !prompt) { const budget = ${DOCS ? "summaryChars(workspace.sources[0])" : "1e6"}, req = buildRequest(workspace.sources[0], budget); return { req, asked: req.messages.at(-1).content.split("\\n\\n").at(-1), own: "", sent: Math.min(workspace.sources[0].text.length, budget) }; }
      const ask = prompt ? expandTemplate(prompt.template, { language: cfg.language, date: "2026-12-03", selection: "", page: "this page", sources: "the sources ([S1] " + workspace.sources[0].title.slice(0, 50) + ")", input: "" }).text.trim() : question;
      const prefs = prompt?.length ? { length: prompt.length } : null, req = turnRequest(ask, ${DOCS ? "questionChars(ask, [], prefs)" : "1e6"}, { prefs });
      return { req: { messages: req.messages, max_tokens: req.max_tokens }, asked: ask, own: prompt ? "" : question, prompt: prompt?.id, sent: req.used };
    } finally { cfg.profiles = profiles; }
  })()`);
  const { req, asked, own, prompt, sent } = JSON.parse(JSON.stringify(built)), started = Date.now();
  const cuts = (process.env.KW_WITHOUT || "").split(",").filter(Boolean).map(name => h.run(name));
  for (const cut of cuts) req.messages[0].content = req.messages[0].content.replace(cut, "");
  const system = req.messages[0].content;
  const got = JSON.parse(JSON.stringify(await h.run(PARTS ? inParts(source, scenario.window, cuts) : `(async () => {
    const out = { answer: "", reasoning: "", fin: "", usage: null, error: "" }, req = ${JSON.stringify(req)};
    try { for await (const d of chatStream({ ...req, max_tokens: req.max_tokens + reasoningHeadroom(cfg.selection, ${OPTS}) }, AbortSignal.timeout(600000), ${OPTS})) { out.answer += d.c || ""; out.reasoning += d.r || ""; if (d.fin) out.fin = d.fin; if (d.usage) out.usage = d.usage; } }
    catch (e) { out.error = String(e.message).slice(0, 300); }
    return out;
  })()`)));
  const drawn = forms(h, got.answer), given = runsOf(system + "\n" + (mode === "question" ? "" : got.asked ?? asked)), mine = runsOf(text + "\n" + own);
  const sentences = got.reasoning.split(/(?<=[.!?:;])\s+|\n+/).filter(s => s.trim());
  const recited = sentences.filter(s => [...runsOf(s)].some(run => given.has(run) && !mine.has(run))).reduce((n, s) => n + s.length, 0);
  const said = { share: got.reasoning.length ? recited / got.reasoning.length : 0, about: sentences.filter(s => ABOUT.test(s)).length, sentences: sentences.length };
  return { scenario: id, mode, seconds: Math.round((Date.now() - started) / 1000), fin: got.fin, error: got.error, answerChars: got.answer.length, reasoningChars: got.reasoning.length,
    forms: drawn.forms, fit: drawn.forms.some(f => fits.includes(f)), badCards: drawn.bad, unknownIcons: drawn.icons, recited: +said.share.toFixed(3), about: said.about, sentences: said.sentences,
    completion: got.usage?.completion_tokens ?? null, ...(DOCS && { prompt: prompt || "", sent: got.sent ?? sent, total: text.length, promptTokens: got.usage?.prompt_tokens ?? null }),
    ...(PARTS && { parts: got.parts, requests: got.requests }), answer: got.answer, reasoning: got.reasoning };
}

// The totals per mode: how many answers drew anything, how many of those drew a form that fits, how many different forms were used and
// how often the most common set of forms came back, cards that did not read, icons the set lacks, and the reasoning that repeats instructions
function totals(results, head) {
  const fitsOf = Object.fromEntries(SUITE.map(s => DOCS ? [s.id, []] : [s[0], s[3]]));
  const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0, pct = n => (n * 100).toFixed(0) + "%";
  console.log(`${head} · ${SUITE.length} scenarios${DOCS ? " · scores: tests/live/documents-score.cjs" : ""}`);
  for (const mode of MODES) {
    const rows = results.filter(r => r.mode === mode && !r.error), drew = rows.filter(r => r.forms.length), counts = {}, sets = {};
    for (const r of rows) { for (const f of new Set(r.forms)) counts[f] = (counts[f] || 0) + 1; const key = [...new Set(r.forms)].sort().join("+") || "(none)"; sets[key] = (sets[key] || 0) + 1; }
    const top = Object.entries(sets).sort((a, b) => b[1] - a[1])[0] || ["", 0];
    console.log(`\n[${mode}] answers ${rows.length} (errors ${results.filter(r => r.mode === mode && r.error).length}) · drew a visual ${pct(drew.length / (rows.length || 1))} · of those, a fitting form ${pct(drew.filter(r => r.fit).length / (drew.length || 1))}`);
    console.log(`  distinct forms ${Object.keys(counts).length} · most common set "${top[0]}" in ${pct(top[1] / (rows.length || 1))} of answers · cards that did not read ${rows.reduce((n, r) => n + r.badCards.length, 0)} · unknown icons ${rows.reduce((n, r) => n + r.unknownIcons.length, 0)} [${[...new Set(rows.flatMap(r => r.unknownIcons))].join(", ")}]`);
    // forms that carry content and are not among the ones written down as fitting their scenario (captions, notes and plain text frame any card)
    const carrying = rows.flatMap(r => r.forms.filter(f => !["caption", "text", "divider", "note"].includes(f)).map(f => fitsOf[r.scenario].includes(f)));
    console.log(`  forms that carry content: ${carrying.length}, of them outside the fitting set ${pct(carrying.filter(fit => !fit).length / (carrying.length || 1))}`);
    console.log(`  forms: ${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} ${n}`).join(", ")}`);
    console.log(`  reasoning: ${Math.round(mean(rows.map(r => r.reasoningChars)))} chars on average · repeats the instructions ${pct(mean(rows.map(r => r.recited)))} · sentences about instructions ${mean(rows.map(r => r.about)).toFixed(1)} per answer · answer ${Math.round(mean(rows.map(r => r.answerChars)))} chars · ${Math.round(mean(rows.map(r => r.seconds)))} s`);
  }
}

(async () => {
  if (process.env.KW_FROM) return totals(readFileSync(process.env.KW_FROM, "utf8").trim().split("\n").map(line => JSON.parse(line)), "from " + process.env.KW_FROM);
  // a server on this machine is found as 0.9.3 saved one, with the first model it lists unless one is named; Z.AI is a connection with its key
  const MODEL = process.env.KW_MODEL || (ZAI ? "glm-5.4" : (await (await fetch(SERVER + "/v1/models", { headers: process.env.KW_KEY ? { Authorization: "Bearer " + process.env.KW_KEY } : {} })).json()).data[0].id);
  const h = panel({ live: true, stored: { rememberHistory: false, language: "English", ...(!ZAI && { endpoint: SERVER, model: MODEL, apiKey: process.env.KW_KEY || "" }) } });
  await h.run("loadCfg()");
  if (ZAI) await h.run(`(async () => { const conn = newConnection("zai", HOSTED.zai.base, { name: HOSTED.zai.name }); await saveCfg({ connections: [...cfg.connections, conn] });
    await saveSecret(conn.id, ${JSON.stringify(ZAI)}); await refreshModels(conn); await selectModel(conn.id, ${JSON.stringify(MODEL)}); })()`);
  await h.run("ensureLevels(cfg.selection)");
  // the documents suite's sources go into the panel's context once; every request of a scenario reads that one copy
  if (DOCS) { h.run("var kwSources = {}"); for (const s of SUITE) h.ctx.kwSources[s.id] = h.run("JSON.parse")(JSON.stringify(DOCS.sourceOf(s))); }
  const jobs = [], results = [];
  for (let run = 1; run <= RUNS; run++) for (const s of SUITE) for (const mode of MODES) jobs.push({ s, mode, run });
  if (OUT) writeFileSync(OUT, "");
  let next = 0;
  // a run in parts holds the panel's one workspace while it runs: its jobs go one at a time, and its parts KW_PARALLEL at once
  await Promise.all(Array.from({ length: PARTS ? 1 : PARALLEL }, async () => {
    while (next < jobs.length) {
      const { s, mode, run } = jobs[next++], r = { run, ...await one(h, s, mode) };
      results.push(r);
      if (OUT) appendFileSync(OUT, JSON.stringify(r) + "\n");
      console.error(`${results.length}/${jobs.length} ${r.scenario} ${mode} #${run}: ${r.seconds}s ${r.error || r.forms.join(",") || "no visual"} · recited ${(r.recited * 100).toFixed(0)}%${PARTS ? ` · ${r.parts} parts, ${r.requests} requests` : ""}`);
    }
  }));
  totals(results, `root ${ROOT} · model ${MODEL} · level ${process.env.KW_LEVEL || "default"} of ${JSON.stringify(h.run("levelInfo(cfg.selection)"))} · ${RUNS} run(s)`);
})().catch(e => { console.error(String(e.stack || e)); process.exitCode = 1; });
