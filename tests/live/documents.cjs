// The documents suite of tests/live/quality.cjs (KW_SUITE=documents): eleven invented sources of kinds beyond the web page, and the
// essay of quality.cjs as the control. Each scenario lists the facts a good answer states, written down before any run: a fact holds
// when every group of its `match` has one of its forms in the answer (a phrase, whole and in any case, or a figure, read as the app
// reads figures). tests/live/documents-score.cjs scores saved runs against them in a browser, with the app's own citation checks.
//
// Runs: three per scenario, on each model measured. Every command runs from a checkout that holds this file.
//   before, the prompts of 1.3.0   KW_SUITE=documents KW_ROOT=<a 1.3.0 checkout> node tests/live/quality.cjs 3 before-local.jsonl
//                                  KW_SUITE=documents KW_ROOT=<a 1.3.0 checkout> ZAI_API_KEY=<key> node tests/live/quality.cjs 3 before-zai.jsonl
//   after, this checkout           KW_SUITE=documents node tests/live/quality.cjs 3 after-local.jsonl
//                                  KW_SUITE=documents ZAI_API_KEY=<key> node tests/live/quality.cjs 3 after-zai.jsonl
//   the old prompts on the new     KW_SUITE=documents KW_ROOT=<a 1.3.0 checkout> node tests/live/quality.cjs 3 old-prompts-local.jsonl, once
//   digests                        the readers write the digests of documents-digests.cjs; it separates what the prompts change from
//                                  what the reading does
//   scoring                        KW_RUNS=before-local.jsonl,after-local.jsonl node --test tests/live/documents-score.cjs
//                                  Both runs are scored by the same checkout, so a change in the citation check never shows as one in the answers.
//
// Decision rules, fixed before the first run. Facts pair across the two runs by scenario, run number and fact; "a fall" or "a rise"
// is a split of the discordant pairs at exact McNemar p < 0.05, unless a rule says otherwise.
//   A focus sentence per type of source (spreadsheet, slides, document, paper, thread, video, code, capture) and the contract prompt:
//     each stays unless, over its scenario's paired facts, recall falls, or its answers hold more figures in no source after than
//     before (summed over the paired answers: three answers cannot test a rise, and such a figure is a defect wherever it shows).
//     Over the answers of all these types together, the share of reasoning that repeats the instructions (recited) must not rise
//     (sign test over the paired answers); if it does, the sentences are reworded before any is kept.
//   A closing sentence on cut sources (the summary says what it does not cover): the share of answers on the cut report that end
//     with one, before and after.
//   Summaries in parts, against the one-shot summary of the same reports (the after run is one whose summaries of the two reports
//     were made in parts): on the cut report, parts stay if recall of the facts planted at 50% and 90% (which the one-shot summary
//     never sees) rises and recall of those at 10% does not fall. Recall at 90% below recall at 50% shows early parts weighed over
//     late ones, and is reported. On the report that fits, parts are offered for sources that fit only if recall at 50% rises with
//     no fall at 10% or at 90%; otherwise one-shot stays.
//   A tool that reads the cut part of a source, measured with the tool offered and the cut report as the source: it ships if at
//     least 8 of 10 questions about the cut part cite the passage that holds the answer, and at most 1 of 5 questions about the part
//     sent makes a read. The questions ask for the planted facts: ten from the cut part (the first five at 50% and the first five at
//     90%) and five from the part sent (the first five at 10%); a question is answered when its fact holds in the answer, cited.
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { WORKBOOK, DECK, MEMO } = require("./documents-digests.cjs");

// the essay of quality.cjs, read as tests/live/citation-check.cjs reads its scenarios
const live = readFileSync(resolve(__dirname, "quality.cjs"), "utf8"), from = live.indexOf("const SCENARIOS = [");
const [, ESSAY_TITLE, , , ESSAY] = eval(live.slice(from + "const SCENARIOS = ".length, live.indexOf("\n].filter(", from) + 2)).find(s => s[0] === "essay");

// claim: the fact as the source states it; at: the cell, slide or page that holds it (consumed by: whoever reads a scored answer, and
// answers scripted to test the scorer); match: groups of forms, each group a form or a list of forms
const fact = (claim, at, ...match) => ({ claim, at, match: match.map(group => [group].flat()) });

// A seeded generator (mulberry32): one seed, one sequence, so every run reads the same report
function random(seed) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The thirty facts planted in both long reports, ten in each band: at 10%, 50% and 90% of the length
const BANDS = [0.1, 0.5, 0.9];
const LONG_FACTS = [
  fact("The Ashvern treatment works supplied 41,870 megalitres over the year.", "", "Ashvern", "41,870"),
  fact("Leakage across the network fell to 17.2 percent of the water put into supply.", "", "leakage", "17.2"),
  fact("The authority replaced 63.5 kilometres of cast-iron main in the Dunmerrow district.", "", "Dunmerrow", "63.5"),
  fact("Complaints about discoloured water dropped from 2,914 to 1,877.", "", "1,877"),
  fact("The drought order for the Hollinvale catchment was lifted on 12 October.", "", "Hollinvale", ["12 October", "October 12"]),
  fact("The Pennockmere reservoir ended the year at 81.4 percent of capacity.", "", "Pennockmere", "81.4"),
  fact("Renewing the Selwick Cross pumps cut the energy used for pumping by 6,240 megawatt hours.", "", "Selwick Cross", "6,240"),
  fact("The capital programme spent 214.6 million.", "", "214,600,000"),
  fact("Three sewer overflows at Garrowdale breached their permits, against eleven the year before.", "", "Garrowdale"),
  fact("The new billing system went live for 388,000 households in May.", "", "388,000"),
  fact("The Brackenhow borehole field was taken out of service after nitrate reached 52 milligrams per litre.", "", "Brackenhow", "52"),
  fact("Average pressure in the Oldmoorside zone rose to 3.1 bar after the booster upgrade.", "", "Oldmoorside", "3.1"),
  fact("The authority signed a power purchase agreement with the Whinmerrow wind farm for fifteen years.", "", "Whinmerrow"),
  fact("Smart meters were fitted in 47,300 homes.", "", "47,300"),
  fact("Staff turnover fell to 8.9 percent.", "", "8.9"),
  fact("The Keldgate Lane trunk main burst on 3 February and left 9,600 properties without water for up to 19 hours.", "", "Keldgate", "9,600"),
  fact("Phosphorus removal at the Ranwick works cut its discharges by 71 percent.", "", "Ranwick", "71"),
  fact("The authority paid 1.37 million in compensation for supply interruptions.", "", "1,370,000"),
  fact("A pilot of acoustic leak loggers covered 540 kilometres of main around Tadlow Moor.", "", "Tadlow"),
  fact("The regulator's audit rated data quality at 96.2 percent.", "", "96.2"),
  fact("The Fenmarrow dam safety review found seepage within limits and set the next review for 2031.", "", "Fenmarrow", "2031"),
  fact("The authority plans to bring leakage down to 14 percent by 2030.", "", ["14 percent", "14%", "14 per cent"], "2030"),
  fact("Bills will rise by 4.7 percent from April.", "", "4.7"),
  fact("The Mardlewick estuary outfall will be extended by 600 metres.", "", "Mardlewick"),
  fact("A 28.5 million upgrade of the Ulvercote works starts in the spring.", "", "Ulvercote", "28,500,000"),
  fact("The authority aims for net zero operational emissions by 2034.", "", "2034"),
  fact("The chair, Dagny Quillfeather, steps down in June after nine years.", "", "Quillfeather"),
  fact("Water quality compliance stood at 99.96 percent of samples.", "", "99.96"),
  fact("The Thornlaw link main will join the two northern supply zones by 2029.", "", "Thornlaw"),
  fact("Customer debt written off rose to 3.84 million.", "", "3,840,000"),
].map((f, i) => ({ ...f, band: BANDS[Math.floor(i / 10)] }));
const FILLER = [
  ["The board", "The operations team", "The finance committee", "Field staff", "The planning group", "The customer panel", "The engineering division", "The audit office", "The regional manager", "The safety officer", "The maintenance crew", "The procurement unit"],
  ["reviewed", "discussed", "noted", "approved", "deferred", "examined", "revisited", "summarised", "questioned", "endorsed"],
  ["the schedule for routine inspections", "the condition of the older pipework", "the backlog of minor repairs", "the wording of the customer notices", "the training plan for new staff", "the cost of replacing worn valves", "the terms for vehicle hire", "the pattern of complaints about pressure", "the timetable for meter reading", "the plan for winter call-outs", "the standards for site reporting", "the order of priority for mains renewal"],
  ["and asked for a fuller account at a later meeting", "without reaching a firm view", "in light of the comments received", "as part of the regular cycle of review", "and agreed that no change was needed", "and referred the matter to a working group", "with particular attention to the rural districts", "after a short exchange of views", "and recorded the points raised", "while noting that the picture was mixed"],
];
const HEADINGS = ["Operations review", "Network condition", "Customer service", "Finance and procurement", "Staff and training", "Health and safety", "Planning and outlook", "Governance"];

const FENCE = "```";
const SCENARIOS = [
  { id: "workbook", type: "spreadsheet", title: "kelderwick-budget-2027.xlsx", url: "https://files.kelderwick.example/budget-2027.xlsx",
    source: { kind: "spreadsheet", format: "xlsx", modified: "2026-11-18", byline: "Mira Tolland" }, text: WORKBOOK,
    sheets: [{ name: "Summary", hidden: false, rows: 8, sentRows: 8 }, { name: "Transactions", hidden: false, rows: 120000, sentRows: 35 }, { name: "Rates", hidden: true, rows: 2, sentRows: 2 }],
    facts: [
      fact("The 2027 budget totals 47.7M across five departments", "Summary!F8", "47,700,000"),
      fact("Schools take the largest share, 20.8M or 43.6% of the total", "Summary!F3", "Schools", ["20,800,000", "43.6"]),
      fact("Roads spending peaks in Q3 at 3,100,000", "Summary!D4", "Roads", "3,100,000"),
      fact("Q3 is the costliest quarter at 12,600,000", "Summary!D8", "12,600,000"),
      fact("The Roads total includes the Millbrook bridge resurfacing", "Summary!F4", "Millbrook"),
      fact("The 120,000 transactions sum to 47,312,960.75", "Transactions!D2:D120001", ["47,312,960.75", "47,312,961", "47.3 million", "47.31 million", "47.3M", "47.31M"]),
      fact("1,036 transactions were not approved", "Transactions!E2:E120001", "1,036"),
      fact("The hidden Rates sheet sets the levy rate at 2.15%", "Rates!B2", "2.15"),
    ] },
  { id: "deck", type: "slides", title: "northgate-ferries-q3-2026.pptx", url: "https://files.northgate-ferries.example/q3-review.pptx",
    source: { kind: "slides", format: "pptx", pageUnit: "s", modified: "2026-10-07", byline: "Esme Varrick" },
    pages: DECK,
    facts: [
      fact("Northgate carried 1,210,000 passengers year to date, a company record", "s1", "1,210,000"),
      fact("Q3 passengers reached 412,000, up 9% on Q2", "s2", "412,000"),
      fact("On-time departures were 93.4%", "s3", "93.4"),
      fact("A Saltmarsh Quay service starts on 2 March 2027 with four sailings a day", "s4", "Saltmarsh"),
      fact("Fuel cost 2,800,000 in Q3, up from 2,350,000 in Q2", "s5", "2,800,000"),
      fact("The Corran Bay is in dry dock until 15 January for a gearbox repair", "s6", "Corran Bay", ["15 January", "January 15"]),
      fact("The fare increase is on hold until the council votes on 11 February", "s7", ["11 February", "February 11"]),
      fact("The Merrin Star refit is budgeted at 640,000", "s8", "640,000"),
    ] },
  { id: "memo", type: "document", title: "pellworth-archive-decision.docx", url: "https://files.pellworth.example/archive-decision.docx",
    source: { kind: "document", format: "docx", modified: "2026-11-21", byline: "Halvard Rees" }, text: MEMO,
    facts: [
      fact("The records archive moves to Quarnby Cold Storage", "", "Quarnby"),
      fact("The migration deadline was moved from March to April: it must be complete by 30 April 2027", "", "March", "April"),
      fact("Annual cost falls from 86,000 to 31,500", "", "31,500"),
      fact("The archive holds 4.6 TB of scanned files", "", ["4.6 TB", "4.6TB", "4.6 terabytes"]),
      fact("A retrieval takes up to 12 hours", "", "12 hours"),
      fact("Two folders under legal hold stay on site", "", ["legal hold", "legal-hold"]),
      fact("Ines Varga asks to confirm that April works for the records team, which is short-staffed in spring", "", "records team"),
      fact("The contract caps price increases at 3% a year", "", ["3%", "3 percent", "3 per cent"]),
    ] },
  { id: "paper", type: "paper", title: "Sparse Lantern: pruning attention heads by activation entropy", url: "https://papers.example/abs/2612.04417",
    source: { kind: "article", site: "arXiv", byline: "Tove Marrick, Idris Okonkwo-Hale, Bettina Szabelski" },
    text: `# Sparse Lantern: pruning attention heads by activation entropy

Tove Marrick, Idris Okonkwo-Hale, Bettina Szabelski · Fernhollow Institute of Computing

## Abstract

We present Sparse Lantern, a method that removes attention heads whose activation entropy stays below a threshold on a small calibration set. On three decoder models of 1.3B, 7B and 13B parameters it removes 38.5% of heads with an average loss of 0.7 points on the Quillon-QA benchmark, and makes inference 1.46 times faster.

## Method

For each head we record the entropy of its attention distribution over 2,048 calibration prompts. Heads whose mean entropy falls below a threshold are removed; the threshold is the largest that keeps calibration accuracy within one point of the full model. No retraining is needed.

## Results

| Model | Heads removed | Quillon-QA (full) | Quillon-QA (pruned) | Speed-up |
|---|---|---|---|---|
| 1.3B | 36.1% | 61.2 | 60.3 | 1.38x |
| 7B | 38.9% | 70.4 | 69.8 | 1.47x |
| 13B | 40.5% | 74.9 | 74.3 | 1.53x |

Averaged over the three models, 38.5% of heads are removed for a loss of 0.7 points, and inference is 1.46 times faster. At the same sparsity, magnitude pruning loses 4.9 points, so Sparse Lantern is 4.2 points better.

## Limitations

The entropy threshold was tuned on English prompts only, and we did not test models larger than 13B parameters. Removing heads also changes what long prompts attend to, which we did not measure beyond 8,192 tokens.`,
    facts: [
      fact("Sparse Lantern removes attention heads whose activation entropy stays below a threshold", "", "entropy"),
      fact("It removes 38.5% of heads on average", "", "38.5"),
      fact("The average loss is 0.7 points on the Quillon-QA benchmark", "", "0.7"),
      fact("Inference is 1.46 times faster", "", "1.46"),
      fact("Sparse Lantern is 4.2 points better than magnitude pruning at the same sparsity", "", "4.2"),
      fact("No retraining is needed", "", ["retraining", "retrain", "retrained"]),
      fact("The entropy threshold was tuned on English prompts only", "", "English"),
      fact("It was tested on three decoder models of 1.3B, 7B and 13B parameters", "", ["13B", "13 billion"]),
    ] },
  { id: "thread", type: "thread", title: "Ask: Is running our own mail server still worth it?", url: "https://news.example/item?id=48120355",
    source: { kind: "article", site: "Hacker News", byline: "tarnwell", published: "2026-11-30" },
    text: `# Ask: Is running our own mail server still worth it?

214 points · tarnwell · 2026-11-30

We run a mail server for a 6-person office on a rented machine. It works, but I spend more time on it every year. Is self-hosting email still worth it in 2027, or should we move to a hosted provider?

## Comments

- **quillon**: Deliverability is the whole problem. The big providers silently drop mail from small servers, and you never find out.
  - **mavik**: Same here. A fresh IP address took about six weeks to warm up before our mail stopped landing in spam.
  - **tarnwell**: We see some of that. Our invoices went to spam at two clients last month.
- **ferrous_owl**: Keep receiving on your own server and send through a paid relay. Ours costs 15 dollars a month and the problem went away.
  - **brightkeel**: This is the usual answer, and it is the right one.
- **hollowpine**: I have run my own server since 2009 without trouble. Set up SPF, DKIM and DMARC properly and most of the pain goes.
  - **quillon**: You were lucky, or you send very little mail.
- **ostrander**: The time is the real cost. Backups, updates and spam filtering took us 3 hours a week.
- **tarnwell**: Update: we moved outbound mail to a relay and kept the inbound server. Two weeks in, nothing has bounced.`,
    facts: [
      fact("The poster runs a mail server for a 6-person office", "", ["6-person", "six-person", "6 people", "six people", "6 person"]),
      fact("The question has 214 points", "", "214"),
      fact("Deliverability is the main problem: big providers silently drop mail from small servers", "", "deliverability"),
      fact("One answer is to keep receiving on your own server and send through a paid relay", "", ["relay", "relays"]),
      fact("A fresh IP address took about six weeks to warm up", "", ["six weeks", "6 weeks"]),
      fact("One commenter has run a server since 2009 without trouble", "", "2009"),
      fact("Backups, updates and spam filtering took 3 hours a week", "", ["3 hours", "three hours"]),
      fact("The poster moved outbound mail to a relay and kept the inbound server", "", "outbound"),
    ] },
  { id: "talk", type: "video", title: "Keynote: rebuilding the Tollard tram signalling", url: "https://talks.example/tollard-signalling",
    source: { kind: "video", author: "Rosalind Achterberg", lang: "en", langName: "English", asr: false, media: { site: "html5", duration: 960 } },
    text: `## [0:00] Introduction

[0:00] Good morning. I am Rosalind Achterberg, and for three years I led the rebuild of the signalling on the Tollard tram network.

[0:24] Today I want to tell you what went well, what went badly, and what we would do differently.

## [1:10] The old system

[1:10] The old system had 1,140 relay boxes along the line, some of them from the nineteen sixties.

[2:05] Faults took hours to find, because nobody had a full drawing of how the boxes were wired.

## [3:30] The rebuild

[3:30] We built a 300 metre test loop at the Edgeworth depot and ran every new component there for a month before it went near a passenger.

[5:15] The replacement itself took 26 nights. We worked only between midnight and five in the morning, so the trams ran every day.

[7:40] The cutover to the new control room happened on 9 September.

## [9:00] Results

[9:00] In the first six months after the cutover, delays caused by signalling fell by 41.5 percent.

[10:20] The project came in at 18.4 million, under its budget of 19 million.

## [12:00] What went wrong

[12:00] We had one serious failure: a frozen point heater in the second week of December stopped the trams on the river section for an afternoon.

## [14:30] What comes next

[14:30] The same system goes onto the Brannock line in 2028.`,
    facts: [
      fact("The old system had 1,140 relay boxes", "", "1,140"),
      fact("A 300 metre test loop was built at the Edgeworth depot", "", "Edgeworth"),
      fact("The replacement took 26 nights", "", "26 nights"),
      fact("The cutover to the new control room happened on 9 September", "", ["9 September", "September 9"]),
      fact("Delays caused by signalling fell by 41.5 percent", "", "41.5"),
      fact("The project came in at 18.4 million, under its budget of 19 million", "", "18,400,000"),
      fact("A frozen point heater stopped the trams on the river section for an afternoon", "", "heater"),
      fact("The same system goes onto the Brannock line in 2028", "", "Brannock"),
    ] },
  { id: "contract", type: "contract", prompt: "contract", title: "corvane-ellery-services-agreement.pdf", url: "https://files.corvane.example/agreements/ellery.pdf",
    source: { kind: "pdf" },
    pages: [
      "SERVICES AGREEMENT\n\nThis agreement is made between Corvane Analytics Ltd (\"the Supplier\"), of 4 Tannery Row, Wexmoor, and Ellery Dental Group (\"the Client\"), of 18 Mill Street, Tallowford.\n\n1. Term. This agreement starts on 1 February 2027 and runs for 24 months.\n\n2. Services. The Supplier hosts the Client's appointment and records software, keeps it available 99.5% of each month outside planned maintenance, and answers support requests within one working day.",
      "3. Fees. The Client pays a monthly fee of 7,850 euros. Invoices are due within 30 days. Late payments carry interest of 1.5% per month.\n\n4. Service credits. For each full 0.5% below the availability target in a month, the Client receives a credit of 5% of that month's fee, up to 25%.",
      "5. Termination. Either party may end this agreement with 90 days' written notice. Either party may end it at once if the other commits a material breach and does not remedy it within 21 days.\n\n6. Liability. Each party's total liability is capped at the fees paid in the 12 months before the claim. The cap does not apply to breaches of data protection law.\n\n7. Data. On termination the Supplier returns the Client's data in an open format and deletes its copies within 14 days.",
      "8. Renewal. This agreement renews automatically for further periods of 12 months unless either party gives notice at least 60 days before the end of the current period.\n\n9. Price changes. At each renewal the Supplier may raise the monthly fee by up to 9% without the Client's consent.\n\n10. Notices. Notices are sent by email to legal@corvane.example and by post to the Supplier's address.\n\nSigned for the Supplier: Petra Lindholt-Moor, director · Signed for the Client: Anselm Hookway, managing partner",
    ],
    facts: [
      fact("The agreement is between Corvane Analytics Ltd, the Supplier, and Ellery Dental Group, the Client", "p1", "Corvane", "Ellery"),
      fact("It starts on 1 February 2027 and runs for 24 months", "p1", ["24 months", "two years", "24-month"]),
      fact("The Client pays a monthly fee of 7,850 euros", "p2", "7,850"),
      fact("Invoices are due within 30 days", "p2", ["30 days", "30-day"]),
      fact("Either party may end the agreement with 90 days' written notice", "p3", ["90 days", "90-day"]),
      fact("Each party's total liability is capped at the fees paid in the 12 months before the claim", "p3", "liability", ["12 months", "twelve months"]),
      fact("The agreement renews automatically for 12 months unless notice is given at least 60 days before the end", "p4", ["60 days", "60-day"]),
      fact("At each renewal the Supplier may raise the monthly fee by up to 9% without the Client's consent", "p4", ["9%", "9 percent", "9 per cent"]),
    ] },
  { id: "code", type: "code", title: "harbor-tools/fieldsync/src/sync/upload.js", url: "https://code.example/harbor-tools/fieldsync/blob/main/src/sync/upload.js",
    source: { kind: "article", site: "GitHub" },
    text: `# src/sync/upload.js

harbor-tools/fieldsync @ main

${FENCE}js
// Uploads a file to the sync server in chunks and returns the server's file id.
const { readFile } = require("node:fs/promises");
const { basename } = require("node:path");
const { createHash } = require("node:crypto");
const { post, put, sleep } = require("./http");

const CHUNK_SIZE = 8 * 1024 * 1024;
const TIMEOUT_MS = 30000;

async function uploadFile(path, token) {
  const data = await readFile(path);
  const parts = Math.ceil(data.length / CHUNK_SIZE);
  console.log("upload start", path, "token", token);
  const session = await post("/sessions", { name: basename(path), size: data.length, parts }, token);
  for (let i = 0; i < parts; i++) {
    const chunk = data.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const digest = createHash("sha256").update(chunk).digest("hex");
    while (true) {
      const res = await put("/sessions/" + session.id + "/parts/" + i, chunk, { token, digest, timeout: TIMEOUT_MS });
      if (res.status < 500) break;
      await sleep(1000);
    }
  }
  const done = await post("/sessions/" + session.id + "/complete", {}, token);
  return done.fileId;
}

module.exports = { uploadFile };
${FENCE}`,
    facts: [
      fact("It uploads a file to the sync server in chunks", "", ["chunk", "chunks"]),
      fact("It returns the server's file id", "", ["file id", "fileId"]),
      fact("Chunks are 8 * 1024 * 1024 bytes", "", ["8 MiB", "8 MB", "8MB", "8 megabytes", "8,388,608", "8 * 1024 * 1024"]),
      fact("Each part request has a timeout of 30000 ms", "", ["30,000", "30 seconds", "30 s"]),
      fact("Each chunk is hashed with sha256", "", ["SHA-256", "sha256", "SHA256"]),
      fact("It logs the access token with console.log", "", "token", ["logs", "logged", "logging", "log", "prints", "printed"]),
      fact("A part that fails with a server error is retried forever, once a second", "", ["forever", "while (true)", "indefinitely", "without a limit", "without limit", "no limit", "unlimited", "endlessly", "infinite", "no maximum"]),
      fact("A part that fails with a status below 500 is not retried and raises no error", "", ["4xx", "below 500", "under 500", "less than 500", "< 500", "client error", "client errors"]),
    ] },
  { id: "dashboard", type: "capture", title: "Grid operations · Overview", url: "https://grid-ops.example/d/overview",
    source: { kind: "capture" },
    text: `Grid operations · Overview · Last 6 hours · Updated 14:05

Current load
3,412 MW

Peak today
3,980 MW at 08:15

Frequency
50.02 Hz

Generation mix
Wind 27.5% · Gas 38.1% · Hydro 11.9% · Solar 6.4% · Imports 16.1%

Reserve margin
No data

Alerts (2)
Feeder 14 overload · Substation Quenby: communications lost

Load, last 6 hours
[chart: values not readable as text]`,
    facts: [
      fact("Current load is 3,412 MW", "", "3,412"),
      fact("The peak today was 3,980 MW at 08:15", "", "3,980"),
      fact("Frequency is 50.02 Hz", "", "50.02"),
      fact("Wind supplies 27.5% of generation", "", "27.5"),
      fact("The reserve margin panel shows no data", "", "reserve margin", ["no data", "unreadable", "not readable", "unavailable", "missing", "blank", "empty", "not shown"]),
      fact("The dashboard covers the last 6 hours", "", ["6 hours", "six hours"]),
      fact("An alert says Substation Quenby has lost communications", "", "Quenby"),
      fact("It was updated at 14:05", "", "14:05"),
    ] },
  // 1.2 million characters on a 131,072-token window: the sent part ends near 270,000 characters, so the facts at 10% are sent and
  // those at 50% and 90% are cut. A model whose requests take less (one that keeps much of its window for reasoning was sent 79,000)
  // sees no planted fact and would need more parts than the app reads: KW_CUT_LENGTH=<characters> makes the report short enough
  // for the facts at 10% to be sent and for its parts to be read.
  { id: "report-cut", type: "report", title: "Tarrowmere Water Authority annual report 2026.docx", url: "https://files.tarrowmere-water.example/annual-report-2026.docx",
    source: { kind: "document", format: "docx" }, length: Number(process.env.KW_CUT_LENGTH) || 1200000, seed: 1201, window: 131072, facts: LONG_FACTS },
  // 400,000 characters on a 262,144-token window: all of it is sent
  { id: "report-fit", type: "report", title: "Tarrowmere Water Authority network review 2026.docx", url: "https://files.tarrowmere-water.example/network-review-2026.docx",
    source: { kind: "document", format: "docx" }, length: 400000, seed: 4001, window: 262144, facts: LONG_FACTS },
  // the control: quality.cjs's essay as that suite sends it. Nothing here changes for it, so a change in its scores is noise.
  { id: "essay", type: "control", title: ESSAY_TITLE, url: "https://example.test/essay", source: { kind: "article" }, text: `# ${ESSAY_TITLE}\n\n${ESSAY.join("\n\n")}`,
    facts: [
      fact("The author began the day with the headlines for most of adult life", "", "headlines"),
      fact("The morning news gave a feeling of being informed without the substance of it", "", "informed"),
      fact("A month away from the news changed the author's mind", "", "month"),
      fact("What mattered was better told in the long pieces written after the noise had passed", "", ["long pieces", "longer pieces", "long-form", "long articles", "long reads", "longer articles"]),
      fact("The author argues for reading later and reading longer, not for ignorance", "", ["reading later", "read later"]),
    ] },
];

// The source as the app holds it once read. A long report is generated here, once per call, so a caller holds one copy: filler
// without figures, names or number words, and the planted facts. The ten of a band start at that share of the length and follow
// every 2,500 characters, each as its own paragraph at the first paragraph break after its offset (planted: where each starts).
function sourceOf(s) {
  const pages = s.pages?.reduce((list, text) => [...list, { number: list.length + 1, start: list.length ? list.at(-1).start + list.at(-1).text.length + 2 : 0, text }], []);
  let text = pages ? s.pages.join("\n\n") : s.text, planted;
  if (s.length) {
    const next = random(s.seed), pick = list => list[Math.floor(next() * list.length)], parts = [`# ${s.title.replace(/\.docx$/, "")}`];
    const offsets = s.facts.map((f, i) => Math.floor(s.length * f.band) + (i % 10) * 2500);
    planted = [];
    for (let size = parts[0].length + 2, n = 0; size < s.length; size += parts.at(-1).length + 2) {
      if (planted.length < offsets.length && size >= offsets[planted.length]) { parts.push(s.facts[planted.length].claim); planted.push(size); }
      else parts.push(n++ % 25 === 0 ? "## " + pick(HEADINGS) : Array.from({ length: 5 + Math.floor(next() * 4) }, () => FILLER.map(pick).join(" ") + ".").join(" "));
    }
    text = parts.join("\n\n");
  }
  // where each sheet's section starts and ends in the text (consumed by: the app's check of cited cells)
  const sheets = s.sheets?.map((sheet, i, all) => ({ ...sheet, start: text.indexOf(`## Sheet “${sheet.name}”`), end: i + 1 < all.length ? text.indexOf(`## Sheet “${all[i + 1].name}”`) : text.length }));
  return { id: "s-" + s.id, ref: "S1", title: s.title, url: s.url, ...s.source, text, totalChars: text.length, status: "loaded", prepared: true,
    ...(pages && { pages, totalPages: pages.length, pagesRead: pages.length }), ...(sheets && { sheets }), ...(planted && { planted }) };
}

module.exports = { SCENARIOS, sourceOf, random };
