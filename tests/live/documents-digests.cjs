// The workbook, the slide deck and the memo of the documents suite (tests/live/documents.cjs), each what its reader makes of a file
// built from the suite's facts: the workbook of kelderwick-budget-2027.xlsx (tests/fixtures/office/make-sheets.cjs; tests/unit/sheets.test.cjs
// reads it again), the deck and the memo of the files make-slides.cjs builds (ferryParts and pellworthParts; tests/unit/pptx.test.cjs reads
// them again). Each test fails when the text here is not its reader's own. The facts stay.
const TRANSACTIONS = `2 | 2027-01-04 | Schools | Fendale Paper Co | 1,240.00 | yes
3 | 2027-01-04 | Roads | Ridgeway Asphalt | 18,600.00 | yes
4 | 2027-01-04 | Health | Corley Medical Supply | 3,415.50 | yes
5 | 2027-01-05 | Parks | Hatchmere Landscaping | 2,980.00 | yes
6 | 2027-01-05 | Admin | Brightwell Office Systems | 412.75 | yes
7 | 2027-01-05 | Schools | Tamsin Catering | 6,720.00 | yes
8 | 2027-01-05 | Roads | Oakhurst Fuel | 1,108.40 | yes
9 | 2027-01-06 | Schools | Mallory Print Works | 865.00 | no
10 | 2027-01-06 | Health | Corley Medical Supply | 12.50 | yes
11 | 2027-01-06 | Roads | Ridgeway Asphalt | 24,310.00 | yes
12 | 2027-01-06 | Admin | Fendale Paper Co | 96.20 | yes
13 | 2027-01-07 | Schools | Tamsin Catering | 6,720.00 | yes
14 | 2027-01-07 | Parks | Oakhurst Fuel | 344.10 | yes
15 | 2027-01-07 | Health | Brightwell Office Systems | 1,875.00 | yes
16 | 2027-01-07 | Schools | Fendale Paper Co | 2,310.60 | yes
17 | 2027-01-08 | Roads | Ridgeway Asphalt | 9,950.00 | yes
18 | 2027-01-08 | Schools | Mallory Print Works | 1,422.00 | yes
19 | 2027-01-08 | Admin | Oakhurst Fuel | 205.35 | yes
20 | 2027-01-08 | Health | Corley Medical Supply | 7,060.80 | yes
21 | 2027-01-11 | Parks | Hatchmere Landscaping | 4,400.00 | no
22 | 2027-01-11 | Schools | Tamsin Catering | 6,720.00 | yes
23 | 2027-01-11 | Roads | Oakhurst Fuel | 1,276.90 | yes
24 | 2027-01-11 | Schools | Brightwell Office Systems | 3,199.00 | yes
25 | 2027-01-12 | Health | Corley Medical Supply | 512.40 | yes
26 | 2027-01-12 | Admin | Mallory Print Works | 640.00 | yes
27 | 2027-01-12 | Roads | Ridgeway Asphalt | 31,880.00 | yes
28 | 2027-01-12 | Schools | Fendale Paper Co | 778.25 | yes
29 | 2027-01-13 | Parks | Oakhurst Fuel | 290.00 | yes
30 | 2027-01-13 | Schools | Tamsin Catering | 6,720.00 | yes
31 | 2027-01-13 | Health | Brightwell Office Systems | 2,045.70 | yes
119997 | 2027-12-30 | Roads | Ridgeway Asphalt | 184,220.00 | yes
119998 | 2027-12-30 | Schools | Tamsin Catering | 6,720.00 | yes
119999 | 2027-12-30 | Admin | Brightwell Office Systems | 1,930.00 | yes
120000 | 2027-12-30 | Health | Corley Medical Supply | 4,318.60 | yes
120001 | 2027-12-30 | Parks | Hatchmere Landscaping | 3,050.00 | yes`.split("\n").map(row => `| ${row} |`).join("\n");

const WORKBOOK = `Workbook kelderwick-budget-2027.xlsx · 3 sheets (“Rates” hidden) · modified 2026-11-18 by Mira Tolland
Named ranges: LevyRate = Rates!$B$2

## Sheet “Summary” · A1:F9 · 8 rows · sent in full
Merged: A1:F1
| Row | A: Department | B: Q1 | C: Q2 | D: Q3 | E: Q4 | F: Total |
|---|---|---|---|---|---|---|
| 1 | Kelderwick 2027 budget by department |  |  |  |  |  |
| 3 | Schools | 5,100,000 | 5,250,000 | 5,050,000 | 5,400,000 | 20.8M |
| 4 | Roads | 2,400,000 | 2,900,000 | 3,100,000 | 2,200,000 | 10.6M |
| 5 | Health | 1,850,000 | 1,900,000 | 1,950,000 | 2,000,000 | 7.7M |
| 6 | Parks | 900,000 | 1,300,000 | 1,450,000 | 750,000 | 4.4M |
| 7 | Admin | 1,050,000 | 1,050,000 | 1,050,000 | 1,050,000 | 4.2M |
| 8 | Total | 11,300,000 | 12,400,000 | 12,600,000 | 11,400,000 | 47.7M |
| 9 | Schools share | 43.6% |  |  |  |  |
Formulas: F3:F7 = SUM(B3:E3), copied down · B8:F8 = SUM(B3:B7), copied right · B9 = F3/F8
Notes: F4 (Owen Lark): includes the Millbrook bridge resurfacing

## Sheet “Transactions” · A1:E120001 · 120,000 rows · 35 sent, statistics over all
Columns (computed by Knowledge Wizard over all 120,000 rows):
- A: Date: 120,000 values; dates 2027-01-04 to 2027-12-30
- B: Department: 120,000 values; 5 distinct: “Schools” 52,400, “Roads” 26,100, “Health” 19,800, “Parks” 11,300, “Admin” 10,400
- C: Supplier: 120,000 values; 2,318 distinct
- D: Amount: 120,000 numbers: min 12.5, max 184,220, sum 47,312,960.75, mean 394.27
- E: Approved: 120,000 values; 2 distinct: “yes” 118,964, “no” 1,036
| Row | A: Date | B: Department | C: Supplier | D: Amount | E: Approved |
|---|---|---|---|---|---|
${TRANSACTIONS}
[Rows 32–119,996 not sent. The statistics above cover them.]

## Sheet “Rates” · hidden · A1:B3 · 2 rows · sent in full
| Row | A: Name | B: Value |
|---|---|---|
| 2 | Levy rate | 2.15% |
| 3 | Reserve target | 1,500,000 |`;

// one entry per slide, in the deck's order: the slide reader's pages
const DECK = [
  "## Slide 1: Northgate Ferries · Q3 2026 review\n\nOperations and finance update for the board\n\nYear to date: 1,210,000 passengers, a company record\n\nSpeaker notes: Welcome everyone, and thank the crews first.",
  "## Slide 2: Ridership\n\n- Q3 passengers: 412,000\n- Up 9% on Q2\n- Busiest route: Harbour Mile to Fallow Point\n\nSpeaker notes: The summer timetable carried most of the growth.",
  "## Slide 3: Reliability\n\n- On-time departures: 93.4%\n- Cancellations: 61, most of them in the August storms\n\nSpeaker notes: Weather caused 44 of the 61 cancellations.",
  "## Slide 4: New route\n\n- Saltmarsh Quay service starts 2 March 2027\n- Four sailings a day\n- Vessel: the Merrin Star\n\nSpeaker notes: Ticket sales open in January.",
  "## Slide 5: Costs\n\n| Item | Q2 | Q3 |\n|---|---|---|\n| Fuel | 2,350,000 | 2,800,000 |\n| Crew | 3,100,000 | 3,150,000 |\n| Maintenance | 940,000 | 1,020,000 |\n\nSpeaker notes: Fuel is the line to watch.",
  "## Slide 6: Fleet\n\n- Five vessels in service\n- The Corran Bay is in dry dock until 15 January for a gearbox repair\n\nSpeaker notes: The repair is covered by the yard's warranty.",
  "## Slide 7: Fares\n\n- Fares unchanged since April 2025\n- Proposal: one fare band for island residents\n\nSpeaker notes: The fare increase is on hold until the council votes on 11 February; do not announce it before then.",
  "## Slide 8: Backup: refit budget (hidden)\n\n- Merrin Star refit: 640,000\n- Planned for the winter of 2027\n\nSpeaker notes: Only if asked.",
];

const MEMO = `Document notes: 1 comment, 1 tracked change: listed at the end.

# Decision memo: moving the Pellworth records archive to cold storage

From: Halvard Rees, operations director · To: the records committee · 2026-11-19

## Decision

The records archive moves from the basement servers to Quarnby Cold Storage. The migration must be complete by 30 April 2027, when the current storage contract ends.

## Why

- The archive holds 4.6 TB of scanned files and grows by about 300 GB a year.
- Annual cost falls from 86,000 to 31,500.
- The basement servers are out of warranty, and one of their disks failed in October.

## What changes for staff

Files that are rarely needed are retrieved on request; a retrieval takes up to 12 hours. Two folders under legal hold stay on site and are not migrated.

## Risks

| Risk | Mitigation |
|---|---|
| A file is needed urgently | Keep a local index and the legal-hold folders on site |
| The provider raises its prices | The contract caps increases at 3% a year |

## Comments

- On “30 April 2027”: Ines Varga, 2026-11-20: Can we confirm April works for the records team? They are short-staffed in spring.

## Tracked changes (the text above shows them accepted)

- Ines Varga, 2026-11-21: replaced “March” with “April” in “The records archive moves from the basement servers to Quarnby Cold Storage. The migration must be complete by 30 April 2027, when the current storage contract…”`;

module.exports = { WORKBOOK, DECK, MEMO };
