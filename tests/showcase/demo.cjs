// Everything the showcase shows is made up: the tabs, their pages, the library, the searches and every answer the scripted model gives.
// "Cedar 14" is a laptop that does not exist, and the *.example addresses cannot resolve.
const FENCE = "`".repeat(3);

const TABS = [
  [1, "Cedar 14 · Specifications", "https://cedar.example/cedar-14/specifications"],
  [2, "Cedar 14 · A week of field notes", "https://fieldnotes.example/cedar-14-a-week-in"],
  [3, "Harbor tide tables · November", "https://harbor.example/tides/november"],
  [4, "Sourdough starter guide", "https://crumb.example/guides/starter"],
  [5, "Quarterly planning draft", "https://docs.example/d/quarterly-planning"],
].map(([id, title, url]) => ({ id, windowId: 10, active: id === 1, title, url }));

const SPECS = `# Cedar 14: specifications

A 14-inch laptop for writing, research and light photo work.

## Battery

- 72 Wh battery with 65 W USB-C charging (0 to 50% in 35 minutes).
- Up to 14 hours of local video playback (150 nits, Wi-Fi off, 1080p file).
- Standby: up to 18 days.

## Display

- 14-inch 2.8K matte IPS panel at 120 Hz.
- 400 nits peak brightness, 100% sRGB.

## Design and ports

- 1.24 kg, 15.9 mm thick, aluminium lid.
- Two USB-C ports (one Thunderbolt 4), one USB-A, HDMI 2.1 and a 3.5 mm audio jack.
- No SD card reader.

## Memory and storage

- 16 GB LPDDR5X, soldered to the board.
- 512 GB or 1 TB NVMe SSD (M.2 2280), replaceable.

## Price and warranty

- From $1,149. Two-year limited warranty and 30-day returns.
`;

const NOTES = `# Cedar 14: a week of field notes

I used the Cedar 14 as my only machine for a week of writing, research and video calls.

## Battery

The laptop lasted 9 hours 40 minutes in our browser test at 200 nits, with Wi-Fi on and a page reload every minute. On a normal workday with two video calls it needed a top-up around 4 pm. Charging from 10% to 80% took 52 minutes with the supplied 65 W brick.

## Screen

The matte 2.8K panel is easy to read in daylight. At 200 nits it was comfortable indoors; I needed about 320 nits next to a window.

## Keyboard and trackpad

The keyboard is the best part: 1.4 mm of travel and quiet. The trackpad is large and the click is firm.

## Noise and heat

The fans stay silent in light use. Under a sustained export they reach 38 dB, and the palm rests stay under 36 °C.

## Annoyances

- Memory is soldered, so 16 GB is what you get. The SSD is easy to reach under eight screws.
- There is no SD card reader.
- The webcam is sharp in daylight and soft in dim rooms.

## Verdict

Recommended for writers and researchers who work with Wi-Fi on. The 14-hour figure comes from a different test: plan on about 9 to 10 hours of real browsing.
`;

// The fifth tab's page, a planning draft with the range's figures; the Cedar 16 has no value before it launched
const QUARTERS = ["Q1 2025", "Q2 2025", "Q3 2025", "Q4 2025", "Q1 2026", "Q2 2026", "Q3 2026", "Q4 2026"];
const SHIPPED = { "Cedar 13": [42, 44, 41, 47, 43, 40, 38, 41], "Cedar 14": [31, 36, 44, 58, 52, 61, 67, 79], "Cedar 16": [null, null, 9, 18, 21, 24, 30, 37] };
const REGIONS = [["Asia Pacific", 36, 51, 21], ["Europe", 58, 96, 38], ["Latin America", 12, 15, 5], ["Middle East and Africa", 7, 9, 3], ["North America", 49, 88, 45]];
const RANGE = [
  ["Cedar 13", ["54 Wh", "11 hours of browsing"], ["13.3-inch 2.5K", "60 Hz"], ["Two USB-C", "3.5 mm jack"]],
  ["Cedar 14", ["72 Wh", "9 hours 40 minutes of browsing"], ["14-inch 2.8K", "120 Hz"], ["Two USB-C, one USB-A", "HDMI 2.1"]],
  ["Cedar 16", ["99 Wh", "8 hours of browsing"], ["16-inch 3.2K", "120 Hz"], ["Three USB-C", "HDMI 2.1", "SD card reader"]],
];
const models = Object.keys(SHIPPED), each = values => models.map((model, k) => `${model} ${values[k]}`).filter(text => !text.endsWith("null")).join(", ");
const PLAN = `# Cedar laptops: quarterly planning draft

Draft for the first planning review of 2027. Units are laptops shipped, in thousands.

## Units shipped by quarter

${QUARTERS.map((quarter, i) => `- ${quarter}: ${each(models.map(model => SHIPPED[model][i]))}.`).join("\n")}

The Cedar 16 launched in Q3 2025. The Cedar 14 passed the Cedar 13 in Q3 2025 and has led since.

## Units by region in 2026

${REGIONS.map(([region, ...units]) => `- ${region}: ${each(units)}.`).join("\n")}

Europe is the largest region for the Cedar 13 and the Cedar 14. The Cedar 16 sells best in North America.

## The range

${RANGE.map(([model, battery, display, ports]) => `- ${model}: ${battery.join(" battery, ")}. Display: ${display.join(" at ")}. Ports: ${ports.join(", ")}.`).join("\n")}
`;

// A memo that goes with the workbook of "Department budget 2026" (budgetBook in panel.cjs), in a tab that is not one of TABS: the clips
// that list the open tabs keep their five, and the hero opens on this one. Each statement is a paragraph of its own: a quote the page words
// otherwise is shown with the line that shares most of its words.
const MEMO_TAB = { id: 6, windowId: 10, active: true, title: "Budget 2026 · Finance committee memo", url: "https://council.example/memos/budget-2026" };
const MEMO = ["# Budget 2026: memo to the finance committee", "For the committee's December meeting. The figures are in the workbook “Department budget 2026”.", "## Where the money goes",
  "The draft budget for 2026 is 45.1 million across five departments.", "Schools take a little over two fifths of the budget, the largest share by far.", "Roads come second with 9.6 million, which includes the bridge levy.",
  "## What the committee is asked", "Approve the draft as it stands. Admin stays under a tenth of the total."].join("\n\n") + "\n";

// what the page of a tab reads as, by tab id
const PAGES = {
  1: { title: TABS[0].title, url: TABS[0].url, site: "cedar.example", text: SPECS },
  2: { title: TABS[1].title, url: TABS[1].url, site: "fieldnotes.example", text: NOTES },
  5: { title: TABS[4].title, url: TABS[4].url, site: "docs.example", text: PLAN },
  6: { title: MEMO_TAB.title, url: MEMO_TAB.url, site: "council.example", text: MEMO },
};

// ---------- answers ----------
// The quotes are sentences of SPECS and NOTES, but for one the model got wrong: the field notes say 10% to 80% took 52 minutes, not
// "under an hour", so the panel's quote check finds only a related passage for it
const CHECKED = `## The battery claim needs context

| Source | Runtime | Test conditions |
| --- | --- | --- |
| Specification sheet [S1] | Up to 14 hours | Local video, 150 nits, Wi-Fi off |
| Field notes [S2] | 9 hours 40 minutes | Browser test, 200 nits, Wi-Fi on |

The sheet promises “Up to 14 hours of local video playback” [S1]. The review measured less: “The laptop lasted 9 hours 40 minutes in our browser test at 200 nits” [S2], and “charging from 10% to 80% takes under an hour” [S2].

**Plan on the browser result.** The reviewer's own advice is to “plan on about 9 to 10 hours of real browsing” [S2].`;

// what each source of the workspace summarizes to at the Short length (chat.js buildRequest: 4-6 sentences, citing the source's own ref)
const SUMMARIES = [
  "The Cedar 14 is a 1.24 kg, 14-inch laptop for writing, research and light photo work [S1]. Its 72 Wh battery is rated for **up to 14 hours of local video playback** at 150 nits with Wi-Fi off [S1]. It charges over 65 W USB-C, 0 to 50% in 35 minutes [S1]. The 16 GB of memory is soldered to the board, the SSD can be replaced, and there is no SD card reader [S1].",
  "After a week as the reviewer's only machine, the battery lasted **9 hours 40 minutes** in a browser test at 200 nits with Wi-Fi on [S2]. Charging from 10% to 80% took 52 minutes [S2]. The keyboard is the best part, and the fans stay silent in light use [S2]. The verdict recommends it for writers and researchers, and to plan on about 9 to 10 hours of real browsing [S2].",
];

// what the "Explain visually" chip (prompts.js, visual) asks for: a Mermaid diagram, then a card of the key facts, a sentence under each
const card = data => `${FENCE}visual\n${JSON.stringify(data)}\n${FENCE}`;
const EXPLAINED = `## Battery life: one laptop, two tests

${FENCE}mermaid
flowchart TD
  A[Battery claim] --> B[Spec sheet]
  A --> C[Field notes]
  B --> D[Local video at 150 nits]
  C --> E[Browsing at 200 nits]
  D --> F[14 h]
  E --> G[9 h 40 min]
${FENCE}

The two figures measure different work, so they do not contradict each other [S1] [S2].

${card({ title: "Battery life", subtitle: "The same 72 Wh battery, two workloads", blocks: [
  { type: "bars", items: [{ label: "Spec sheet: local video, Wi-Fi off", value: "14 h", tone: "neutral" }, { label: "Field notes: browsing, Wi-Fi on", value: "9.7 h", tone: "good" }, { label: "The reviewer's advice for a workday", value: "9–10 h", tone: "info" }] },
  { type: "stats", items: [{ label: "Charge, 10 to 80%", value: "52 min", text: "65 W brick [S2]" }, { label: "Weight", value: "1.24 kg", text: "Aluminium lid [S1]" }, { label: "Fans under load", value: "38 dB", text: "Palm rests under 36 °C [S2]" }] }] })}

Plan on the browsing figure for research and writing [S2].

${card({ title: "Claims against the field test", subtitle: "What the spec sheet states, and what a week of use found", blocks: [
  { type: "matrix", columns: ["Spec sheet", "Field notes"], rows: [
    { label: "14-hour battery", cells: ["yes", "partial"] }, { label: "65 W fast charging", cells: ["yes", "yes"] }, { label: "Replaceable SSD", cells: ["yes", "yes"] },
    { label: "Upgradeable memory", cells: ["no", "no"] }, { label: "SD card reader", cells: ["no", "no"] }] },
  { type: "caption", text: "Partial: 9 h 40 min of browsing, not 14 h [S2]." }] })}

Only the battery figure needs context; the rest of the sheet held up in the field notes [S2].`;

// what the "Pros and cons" prompt (prompts.js, proscons) asks for: the points on each side in a card, then a verdict; here with who it suits
const PROS_CONS = `## Who the Cedar 14 suits

${card({ title: "Cedar 14 after a week", subtitle: "Pros and cons from the spec sheet and the field notes", blocks: [
  { type: "proscons", pros: ["Keyboard with 1.4 mm of travel, and quiet [S2]", "Matte 2.8K screen, easy to read in daylight [S2]", "1.24 kg and 15.9 mm thick [S1]", "10% to 80% in 52 minutes [S2]"],
    cons: ["16 GB of memory, soldered [S1]", "No SD card reader [S1]", "About 9 to 10 hours of browsing, not 14 [S2]", "Webcam soft in dim rooms [S2]"] },
  { type: "header", icon: "users", title: "Writers and researchers", text: "Work with Wi-Fi on and want a light machine [S2]", badge: "Good fit", tone: "good" },
  { type: "header", icon: "monitor", title: "Photo work from SD cards", text: "Needs a card adapter, and the memory cannot grow [S1]", badge: "Check first", tone: "warn" }] })}

**Verdict:** a good writing laptop if you plan on 9 to 10 hours away from a charger [S2].`;

const CARDS = JSON.stringify({ cards: [
  { front: "How long did the field test run on one charge?", back: "9 hours 40 minutes, browsing at 200 nits with Wi-Fi on [S2]", source: "S2" },
  { front: "What does the 14-hour figure measure?", back: "Local video playback at 150 nits with Wi-Fi off [S1]", source: "S1" },
  { front: "Can the memory be upgraded?", back: "No. The 16 GB of LPDDR5X is soldered; the SSD is replaceable [S1]", source: "S1" },
  { front: "How fast does the supplied brick charge it?", back: "10% to 80% in 52 minutes [S2]", source: "S2" },
  { front: "Which ports does it have?", back: "Two USB-C (one Thunderbolt 4), one USB-A, HDMI 2.1 and a 3.5 mm jack [S1]", source: "S1" },
  { front: "How loud are the fans under load?", back: "38 dB in a sustained export; silent in light use [S2]", source: "S2" },
  { front: "What does the reviewer say to expect from real browsing?", back: "About 9 to 10 hours [S2]", source: "S2" },
  { front: "What is missing?", back: "An SD card reader [S1] [S2]", source: "" },
] });

// Studio's mind map (studio.js mindmap): branches, children and short notes, every label a few plain words
const MINDMAP = JSON.stringify({ title: "Cedar 14", branches: [
  { label: "Battery", children: [{ label: "Spec sheet", children: ["14 h of video"] }, { label: "Field notes", children: ["9 h 40 min browsing"] }] },
  { label: "Charging", children: [{ label: "65 W USB-C", children: [] }, { label: "10 to 80% in 52 min", children: [] }] },
  { label: "Design", children: [{ label: "1.24 kg", children: [] }, { label: "Matte 2.8K screen", children: [] }, { label: "Quiet keyboard", children: [] }] },
  { label: "Limits", children: [{ label: "Soldered memory", children: [] }, { label: "No SD reader", children: [] }] },
  { label: "Ports", children: [{ label: "Thunderbolt 4", children: [] }, { label: "HDMI 2.1", children: [] }] },
] });

// the audio overview's script (overview.js): two hosts, a chapter title where a chapter starts, citations in the words
const OVERVIEW = JSON.stringify({ title: "Cedar 14: the battery question", turns: [
  { host: "A", chapter: "The claim", text: "The spec sheet promises up to 14 hours, and that is the number people remember [S1]." },
  { host: "B", chapter: "", text: "It comes from a light test, though: local video at 150 nits with Wi-Fi off [S1]." },
  { host: "A", chapter: "The field test", text: "The review ran a browser test at 200 nits with Wi-Fi on and got 9 hours 40 minutes [S2]." },
  { host: "B", chapter: "", text: "On a workday with two video calls, it needed a top-up around 4 pm [S2]." },
  { host: "A", chapter: "What to plan on", text: "So the reviewer's advice is to plan on about 9 to 10 hours of real browsing [S2]." },
  { host: "B", chapter: "", text: "And charging is quick: 10 to 80 percent took 52 minutes with the supplied brick [S2]." },
] });

// ---------- the library ----------
const METHODS = `# How laptop battery tests are run

Runtime figures depend on the workload, the screen brightness and the radios. Two tests give the numbers that most spec sheets and reviews quote.

## The video loop

A local 1080p file plays on repeat with the screen at 150 nits, Wi-Fi and Bluetooth off, and the keyboard idle. It is the lightest realistic load, so it gives the longest runtime. Manufacturers usually quote this figure.

## The browsing script

A script loads a fixed list of web pages, one every 60 seconds, with Wi-Fi on and the screen at 200 nits. Runtime is measured from full charge until the laptop shuts down. Reviewers favor it because it looks like a working day.

## Why the numbers differ

A browsing run commonly lands 25 to 40 percent below the video loop on the same laptop. Compare runtimes only when brightness, radios and workload match.
`;

const RETURNS = `# Cedar 14: returns and warranty

You can return a Cedar 14 within 30 days of delivery if it is in its original condition. Refunds go back to the original payment method within 7 business days.

The limited warranty covers defects for two years. Batteries are covered for one year or 300 charge cycles, whichever comes first.
`;

const TIDES = `# Harbor tide tables: November

High water at the harbor mouth falls about 50 minutes later each day. Spring tides on the 4th and 19th reach 4.2 m; neap tides on the 12th and 27th stay near 2.1 m.
`;

const STARTER = `# A sourdough starter in seven days

Feed the starter once a day with equal weights of flour and water. At room temperature it doubles within six hours by day five, and a hydration of 100 percent is the usual place to start.
`;

// saved workspaces, in the shape saveConversation stores them; entry n was last saved ages[n] days before now
const LIBRARY = [
  ["ws-notes", "Cedar 14 · A week of field notes", "article", "fieldnotes.example", "https://fieldnotes.example/cedar-14-a-week-in", NOTES, 12],
  ["ws-methods", "How laptop battery tests are run", "pdf", "benchlab.example", "https://benchlab.example/papers/battery-tests.pdf", METHODS, 31],
  ["ws-returns", "Cedar 14: returns and warranty", "article", "cedar.example", "https://cedar.example/cedar-14/returns", RETURNS, 9],
  ["ws-tides", "Harbor tide tables · November", "article", "harbor.example", "https://harbor.example/tides/november", TIDES, 20],
  ["ws-starter", "A sourdough starter in seven days", "article", "crumb.example", "https://crumb.example/guides/starter", STARTER, 45],
];
const libraryEntries = now => LIBRARY.map(([id, title, kind, site, url, text, days]) => ({ id, title, updated: now - days * 86400000, model: "demo-model", count: 1, revision: 1,
  sources: [{ id: id + "-s", ref: "S1", title, url, kind, site, text, status: "ready" }], turns: [], messages: [], copyLog: [], attachments: [] }));

const LIBRARY_QUESTION = "Did I save anything that tests the 14-hour claim?";
const LIBRARY_QUERIES = ["laptop battery runtime test", "battery test video loop browsing"];
const LIBRARY_ANSWER = "Yes, two of them. Your field notes measured **9 h 40 min** of browsing [S2], against the sheet's 14 h of video [S1]. A methods paper puts the usual gap at 25 to 40 percent [S3].";

// ---------- research ----------
const RESEARCH_QUESTION = "How long do 14-inch laptops last in real browsing tests?";
const RESEARCH_QUERIES = ["14-inch laptop battery life browsing test", "laptop battery video loop versus web browsing"];
const RESEARCH_SEARCH = {
  "14-inch laptop battery life browsing test": [["https://roundup.example/14-inch-laptops", "Fourteen 14-inch laptops, tested", "Median browsing runtime of fourteen laptops."], ["https://benchlab.example/battery-methods", "How we measure laptop battery life", "Video loop and browsing script, explained."]],
  "laptop battery video loop versus web browsing": [["https://wirelab.example/browsing-vs-video", "Browsing against video: why runtimes differ", "Seven to ten hours of browsing against twelve to fourteen of video."], ["https://roundup.example/14-inch-laptops", "Fourteen 14-inch laptops, tested", "Median browsing runtime of fourteen laptops."]],
};
const paragraphs = (...lines) => lines.map(line => `<p>${line}</p>`).join("");
const RESEARCH_PAGES = {
  "roundup.example": `<!doctype html><title>Fourteen 14-inch laptops, tested</title><article><h1>Fourteen 14-inch laptops, tested</h1>${paragraphs("We ran the same browsing script on every laptop, with the screen at 200 nits and Wi-Fi on.", "The median runtime was 9 hours 20 minutes. The best laptop lasted 11 hours 5 minutes and the worst 6 hours 40 minutes.", "Spec-sheet figures were on average 38 percent higher than what we measured.", "Brightness mattered most: every 50 nits added to the screen cost about 40 minutes of runtime.", "Two laptops in the group ship with a 99 Wh battery and still finished below ten hours.", "We kept the room at 21 °C, set the display to a fixed 200 nits and disabled adaptive brightness and keyboard backlights.", "Every laptop ran its vendor's balanced power profile, and background syncing was switched off before the first run.", "The three slowest laptops all spent most of their draw on the display: their panels were the brightest and the highest resolution in the group.", "Standby losses were small. Overnight, the group lost between 2 and 6 percent of charge with the lid closed.", "Heavier laptops did not last longer. The 1.1 kg model with a 52 Wh battery finished fourth, ahead of two machines that weigh almost twice as much and carry larger batteries.", "Processor efficiency explains most of that. The newest chips in the group idled at under two watts on the browsing script, and the oldest at nearly five.", "Operating systems differ too. The same hardware lasted about 12 percent longer under the lighter of the two systems we tried, with identical brightness and radios.", "We did not test gaming, video editing or long video calls. Those loads can halve the numbers in the table, and they belong in a separate comparison.", "Each laptop's full result sheet, including the three individual runs, is linked from the table at the top of this page.")}</article>`,
  "benchlab.example": `<!doctype html><title>How we measure laptop battery life</title><article><h1>How we measure laptop battery life</h1>${paragraphs("A video loop plays a local file at 150 nits with the radios off. It gives the longest runtime and is what manufacturers quote.", "A browsing script loads a page a minute with Wi-Fi on. On the same laptop it lands 25 to 40 percent below the video loop.", "We report both numbers for every laptop, because a single figure hides the workload behind it.", "Runtime is measured from a full charge to shutdown, and each laptop is tested three times.", "The browsing script cycles through news, mail, a video call page and a long document, so it touches the network, the display and the processor.", "We discard a run when background updates start, and we repeat it. The reported figure is the median of the remaining runs.", "Both tests start at 100 percent and stop at the first shutdown, not at the low-battery warning, so the numbers include the last few percent.", "Charging is outside both tests. We time it separately, from empty to 80 percent, with the supplied adapter.", "Our reference video is a ten-minute clip in a loop, encoded the way most streaming services encode it, so the decoder does the same work as in everyday playback.", "The reference pages are archived copies served from a local machine, which keeps network speed out of the measurement and makes runs repeatable from one week to the next.", "We publish the scripts together with the results. A reader who disagrees with a choice, such as the 60 second interval, can change it and run the test again.", "Where a laptop turns off Wi-Fi to save power in the video test, we turn it off in the browsing test too only if the manufacturer's own battery profile does so.", "Brightness is set with a light meter at the center of the panel, not from the slider, because two laptops with the same slider setting can differ by 40 nits.")}</article>`,
  "wirelab.example": `<!doctype html><title>Browsing against video: why runtimes differ</title><article><h1>Browsing against video: why runtimes differ</h1>${paragraphs("Across the laptops we tested, browsing runs lasted 7 to 10 hours, and video loops 12 to 14 hours.", "Wi-Fi and a brighter screen account for most of the difference. Plan on the browsing number for a working day.", "Video playback is decoded by dedicated hardware and barely wakes the processor; a web page keeps it busy.", "A laptop that is rated for 14 hours of video should be expected to last about nine in an office.", "Radios matter as well: with Wi-Fi on and a page reload every minute, the wireless chip wakes the system about sixty times an hour.", "Screen brightness is the other large factor. Going from 150 to 250 nits cost the laptops in our group between 15 and 30 percent of their runtime.", "None of this makes a spec-sheet number false. It is a measurement of a lighter job than most people do all day.", "When you compare two laptops, compare them under the same test, and prefer figures that say what the screen and the radios were doing.", "Ask for the brightness in nits, not as a percentage. A percentage of one panel's range tells you nothing about another panel.", "A third factor is the refresh rate. Panels that run at 120 Hz all day use about eight percent more energy than the same panel at 60 Hz, and most laptops fall back to 60 Hz only on battery saver.", "Charging habits matter more than most buyers expect: keeping a battery between 20 and 80 percent preserves capacity, while full discharges every day wear it faster.", "Reviewers who publish only one runtime are usually publishing the longest one they measured. Treat a single number as a ceiling.", "If a laptop's page offers no test conditions at all, assume the video loop.")}</article>`,
};
const RESEARCH_ANSWER = `## Real browsing runs well below the video figure

Across the three pages read, browsing tests on 14-inch laptops land between 7 and 11 hours.

| Source | Test | Result |
| --- | --- | --- |
| Roundup [S1] | Browsing script, 14 laptops | Median 9 h 20 min |
| Benchlab [S2] | Browsing against video loop | 25 to 40% lower |
| Wirelab [S3] | Browsing against video loop | 7 to 10 h against 12 to 14 h |

A spec-sheet figure is a ceiling, so plan on the browsing number [S1] [S3].`;

// ---------- a workbook ----------
// The answer to a question about tests/fixtures/office/make-sheets.cjs budget(200000), "Department budget 2026": the figures are the
// Summary sheet's own (budgetDigest), the sum is the Amount column's statistic, and the last statement cites row 40,000, one of the
// 199,965 rows the model was not sent, which the check marks as not found
const CELLS_QUESTION = "Which department has the largest budget?";
const CELLS = `## Schools, with 19.2M of 45.1M

${card({ title: "Department budget 2026", subtitle: "Year totals from the Summary sheet", blocks: [
  { type: "bars", items: [{ label: "Schools", value: "19.2M", tone: "good" }, { label: "Roads", value: "9.6M" }, { label: "Health", value: "7.2M" }, { label: "Parks", value: "4.8M" }, { label: "Admin", value: "4.3M" }] }] })}

- Schools total 19.2M, the largest of the five departments [S1 Summary!F3].
- The total is 45.1M [S1 Summary!F8], and the Schools share is 42.6% [S1 Summary!B9].
- The 200,000 amounts sum to 9,999,975,000 [S1 Transactions!C2:C200001].
- The largest single payment is in row 40,000 [S1 Transactions!C40000].`;
// the workbook's summary, short enough to stand whole in a loop
const CELLS_SUMMARY = "A budget for 2026 by department, with the year's payments.\n\n- Schools total 19.2M, the largest of the five departments [S1 Summary!F3].\n- The 200,000 amounts sum to 9,999,975,000 [S1 Transactions!C2:C200001].";
// The answer about the workbook and the memo (MEMO) together: the card's totals and the cells cited are the Summary sheet's, and the card
// works the shares out itself. The memo is quoted as saying “almost half” where it says “a little over two fifths”, so the quote check
// finds only the related paragraph.
const HERO_QUESTION = "Where does the money go, and is the memo right about schools?";
const HERO = `## Schools take the most: 19.2M of 45.1M

${card({ title: "Where the 2026 budget goes", subtitle: "Year totals by department, from the Summary sheet", blocks: [
  { type: "stacked", items: [{ label: "Schools", value: "19.2M" }, { label: "Roads", value: "9.6M" }, { label: "Health", value: "7.2M" }, { label: "Parks", value: "4.8M" }, { label: "Admin", value: "4.3M" }] }] })}

- The memo overstates the share: “Schools take almost half of the budget” [S2].
- The sheet puts Schools at 19.2M of the 45.1M total [S1 Summary!F3] [S1 Summary!F8], a share of 42.6% [S1 Summary!B9].`;

// ---------- charts, a matrix and a tree ----------
// the answer that draws the planning draft (PLAN): a line of three series, a matrix of numbers to sort, and a tree of 31 nodes, which
// starts with each model's parts closed
const CHARTS_QUESTION = "How is each Cedar selling, and where?";
const CHARTS = `## The Cedar 14 leads, and the gap is growing

${card({ title: "Units shipped by quarter", subtitle: "Thousands of laptops", blocks: [
  { type: "line", y: "Units (thousands)", labels: QUARTERS, series: models.map(label => ({ label, values: SHIPPED[label] })) },
  { type: "caption", text: "The Cedar 16 launched in Q3 2025 [S1]." }] })}

The Cedar 14 passed the Cedar 13 in Q3 2025 and has led since [S1].

${card({ title: "Units by region in 2026", subtitle: "Thousands of laptops", blocks: [{ type: "matrix", columns: models, rows: REGIONS }] })}

Europe is the largest region for the Cedar 13 and the Cedar 14, and the Cedar 16 sells best in North America [S1].

${card({ title: "What sets the three apart", blocks: [{ type: "tree", title: "Cedar laptops", items: RANGE.map(([title, ...parts]) => ({ title, items: ["Battery", "Display", "Ports"].map((part, k) => ({ title: part, items: parts[k] })) })) }] })}`;

// ---------- a PDF too long for one request ----------
// A report of eight pages, each about 500 characters as the PDF reader gives it back (lines of at most 57 characters with a line break
// between them; tests/browser/parts.test.cjs works the same sizes out): with a character limit of 2,000 the first read stops inside
// page 4 (the first four pages hold 2,064), and all of it takes three parts of at most 1,800, pages 1-3, 4-6 and 7-8. Page 7 holds what the cut summary cannot know. Plain ASCII without
// brackets or backslashes, since the lines are written into the PDF as they are.
const REPORT = [
  "Cedar 14 battery report. Benchlab, twelve months of use. This report follows one Cedar 14 laptop from its first charge to its three hundredth. It covers runtime in two tests, standby drain, charging speed and the wear of the 72 Wh battery over a year. The laptop was bought in a shop and was not supplied by its maker. All tests ran at 21 degrees with the screen set by a light meter. Pages 2 to 4 give the method and the runtime, pages 5 and 6 standby and charging, page 7 the wear, and page 8 what we recommend.",
  "Method. The video test plays a local 1080p file in a loop at 150 nits with Wi-Fi and Bluetooth off. The browsing test loads a fixed list of pages, one every 60 seconds, at 200 nits with Wi-Fi on. Both start at a full charge and end when the laptop shuts down, so the last few percent count. A run is thrown out and repeated when a background update starts. The power profile is the balanced one the laptop ships with. Adaptive brightness and the keyboard backlight are off. Each figure is the median of three runs.",
  "Video loop. New, the Cedar 14 played video for 13 hours 52 minutes, within a few minutes of the 14 hours on its spec sheet. The three runs were 13:41, 13:52 and 14:03. Power draw settled at 5.1 watts after the first ten minutes. Turning Wi-Fi on cost 38 minutes. Raising the screen to 200 nits cost another 55 minutes. The video figure is a fair one for the test it describes, and it is the longest runtime this laptop will give. It is the number to compare with other spec sheets, and with nothing else.",
  "Browsing. New, the laptop lasted 9 hours 44 minutes in the browsing test, 30 percent below the video loop. The three runs were 9:31, 9:44 and 9:58. Power draw averaged 7.3 watts, with peaks of 19 watts on pages that play video by themselves. A workday with two one-hour video calls ended at 7 hours 10 minutes. With the screen at 320 nits beside a window the browsing run fell to 8 hours 5 minutes. For planning a day away from a charger, the browsing figure is the one to use, and it is the one the rest of this report quotes.",
  "Standby. With the lid closed the laptop lost 3 percent of its charge overnight, and 11 percent over a weekend of 62 hours. After 14 days in a drawer it still held 41 percent, which fits the 18 days of standby on the spec sheet. One setting matters: with wake on network left on, the overnight loss rose to 9 percent. We left it off for every other test. The laptop never woke in a bag during the year, and it never arrived warm. Standby drain did not change as the battery aged.",
  "Charging. The supplied 65 watt adapter took the battery from empty to 50 percent in 34 minutes and to 80 percent in 58 minutes. A full charge took 1 hour 49 minutes, because the last fifth is slow by design. A 30 watt phone charger works and needs 3 hours 20 minutes. A 100 watt adapter is no faster than the supplied one. The laptop charges from either USB-C port. It stayed under 34 degrees on the palm rests while charging, and the adapter itself reached 48 degrees.",
  "Wear. After 300 full charge cycles the battery held 91 percent of its design capacity: 65.5 of 72 Wh. The browsing runtime fell with it, from 9 hours 44 minutes to 8 hours 51 minutes. Most of the loss came early: 4 percent in the first 50 cycles, then about 1 percent for every 50 after that. A second Cedar 14, kept at the 80 percent charge limit, held 96 percent after the same 300 cycles. The warranty replaces a battery that drops under 80 percent within one year.",
  "What we recommend. Plan on 9 to 10 hours of browsing when the laptop is new, and on about 9 hours after a year of daily charging. Turn on the 80 percent charge limit if the laptop spends most days on a desk. Leave wake on network off. Carry the supplied adapter when time matters: half an hour gives half a charge. Read the 14 hours on the spec sheet as a video figure. Nothing in a year of use suggests a fault, and the battery wore more slowly than most we have tested.",
].map(page => page.match(/\S(?:.{0,55}\S)?(?= |$)/g).join("\n"));
const REPORT_NAME = "cedar-14-battery-report.pdf";
// the summary of the 2,000 characters the first request carries (pages 1 to 3 and the start of page 4), then the notes of the three
// parts and the summary made from them
const REPORT_CUT = "Benchlab followed one Cedar 14 for twelve months [S1 p1]. New, it played video for **13 hours 52 minutes** [S1 p3] and lasted **9 hours 44 minutes** in the browsing test [S1 p4]. Both tests run from a full charge until the laptop shuts down [S1 p2].";
const REPORT_NOTES = ["- One Cedar 14 followed for twelve months [S1 p1]\n- Video loop: 13 hours 52 minutes [S1 p3]", "- Browsing test: 9 hours 44 minutes [S1 p4]\n- Empty to 50 percent in 34 minutes [S1 p6]",
  "- 91 percent of design capacity after 300 full charge cycles [S1 p7]\n- Turn on the 80 percent charge limit [S1 p8]"];
const REPORT_WHOLE = "Benchlab followed one Cedar 14 for twelve months [S1 p1]. New, it lasted **9 hours 44 minutes** in the browsing test [S1 p4]. After 300 full charge cycles the battery held **91 percent** of its design capacity [S1 p7]. For a laptop that spends most days on a desk, the report says to turn on the 80 percent charge limit [S1 p8].";

// ---------- a diagram to zoom into ----------
// how the report's tests run (REPORT, page 2 and pages 5 and 6): 27 boxes, too many to read at the width of an answer
const METHOD_QUESTION = "Draw how the tests were run";
const METHOD = `## Four tests, three clean runs each

${FENCE}mermaid
flowchart TD
  start[Laptop bought in a shop] --> profile[Set the balanced power profile]
  profile --> meter[Set the screen with a light meter]
  meter --> V0[Video loop] --> V1[150 nits, Wi-Fi off] --> V2[Play a 1080p file on repeat] --> V3[Log the power draw] --> V4[Stop at shutdown]
  meter --> B0[Browsing test] --> B1[200 nits, Wi-Fi on] --> B2[Load a page every 60 seconds] --> B3[Log the power draw] --> B4[Stop at shutdown]
  meter --> S0[Standby] --> S1[Close the lid at full charge] --> S2[Read the charge after a night] --> S3[Read it after a weekend] --> S4[Read it after 14 days]
  meter --> C0[Charging] --> C1[Drain the battery] --> C2[Plug in the 65 watt adapter] --> C3[Time 50 and 80 percent] --> C4[Time the full charge]
  V4 --> check{Three clean runs?}
  B4 --> check
  S4 --> check
  C4 --> check
  check -->|no| again[Repeat the run] --> check
  check -->|yes| median[Take the median] --> report[Publish with the test conditions]
${FENCE}

A run is thrown out and repeated when a background update starts, and each figure is the median of three runs [S1 p2].`;

// ---------- the loops of the README's list ----------
// a card of figures and a line of two series, small enough to stand whole in 460 px of a 380 px panel (SHIPPED's last four quarters)
const LOOP_CARD = `${card({ title: "Cedar 14 against Cedar 13", subtitle: "Units shipped in 2026, thousands", blocks: [
  { type: "stats", items: [{ label: "Cedar 14", value: "259K" }, { label: "Cedar 13", value: "162K" }] },
  { type: "line", labels: QUARTERS.slice(4).map(quarter => quarter.slice(0, 2)), series: models.slice(0, 2).reverse().map(label => ({ label, values: SHIPPED[label].slice(4) })) }] })}

The Cedar 14 has led since Q3 2025 [S1].`;
// one quote its source words otherwise (52 minutes, not "under an hour"), one that is in its source, and one no source holds
const LOOP_CHECKED = "The review says “charging from 10% to 80% takes under an hour” [S2]. The sheet promises “0 to 50% in 35 minutes” [S1], and the review calls the charger “the fastest in its class” [S2].";
const HOSTED = { kind: "openai", base: "https://api.cloud.example/v1", name: "Example Cloud" };

module.exports = { TABS, MEMO_TAB, PAGES, HERO_QUESTION, HERO, CHECKED, SUMMARIES, EXPLAINED, PROS_CONS, CARDS, MINDMAP, OVERVIEW, libraryEntries, LIBRARY_QUESTION, LIBRARY_QUERIES,
  LIBRARY_ANSWER, RESEARCH_QUESTION, RESEARCH_QUERIES, RESEARCH_SEARCH, RESEARCH_PAGES, RESEARCH_ANSWER, CELLS_QUESTION, CELLS, CELLS_SUMMARY, CHARTS_QUESTION, CHARTS,
  REPORT, REPORT_NAME, REPORT_CUT, REPORT_NOTES, REPORT_WHOLE, METHOD_QUESTION, METHOD, LOOP_CARD, LOOP_CHECKED, HOSTED };
