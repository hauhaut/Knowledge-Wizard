// The scoring of tests/live/documents-score.cjs (fact matcher, exact McNemar test, cluster bootstrap, closing sentence, citation
// forms) and the sources of tests/live/documents.cjs. Expected values are worked by hand in the comments, or by exact integer
// arithmetic here, never taken from the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const { factFound, mcnemar, splitNeeded, clusterBootstrap, closes, forms } = require("../live/documents-score.cjs");
const { SCENARIOS, sourceOf } = require("../live/documents.cjs");

const figureKeys = panel().run("figureKeys"); // the app's own reading of figures (passages.js)
const holds = (answer, ...match) => factFound(answer, { match: match.map(group => [group].flat()) }, figureKeys);

test("a fact holds when every group has one of its forms, figures read as the app reads them", () => {
  // 20.8 million = 20,800,000; 43.6% is the figure 43.6; a group without its form fails the fact
  assert.equal(holds("Schools get 20.8 million.", "Schools", ["20,800,000", "43.6"]), true);
  assert.equal(holds("**Schools** take 43.6% of it.", "Schools", ["20,800,000", "43.6"]), true);
  assert.equal(holds("Roads get 20.8 million.", "Schools", ["20,800,000", "43.6"]), false);
  // 47.7M, 47.7 m and 47700000 are 47,700,000; 47.7 bn is 47,700,000,000; 47,7 million is the decimal comma's 47.7 million
  assert.equal(holds("It totals 47.7M.", "47,700,000"), true);
  assert.equal(holds("It totals 47.7 m in all.", "47,700,000"), true);
  assert.equal(holds("It totals 47700000.", "47,700,000"), true);
  assert.equal(holds("It totals 47,7 million.", "47,700,000"), true);
  assert.equal(holds("It totals 47.7 bn.", "47,700,000"), false);
  // 3.1 million is 3,100,000, and 3,100 is not; 41.50 and 41.5 are one figure; 1.200 is 1,200 where a dot parts thousands
  assert.equal(holds("Q3 peaks at 3.1 million.", "3,100,000"), true);
  assert.equal(holds("Q3 peaks at 3,100.", "3,100,000"), false);
  assert.equal(holds("Delays fell 41.50 percent.", "41.5"), true);
  assert.equal(holds("They ordered 1.200 units.", "1,200"), true);
  // a figure inside a name is not one: Q3 is not 3
  assert.equal(holds("Q3 was the busiest.", "3"), false);
  // phrases: whole, in any case, across line breaks and bold, with code quotes taken off
  assert.equal(holds("The MILLBROOK bridge.", "Millbrook"), true);
  assert.equal(holds("Millbrook's bridge.", "Millbrook"), true);
  assert.equal(holds("The Millbrooks.", "Millbrook"), false);
  assert.equal(holds("The Corran\n   Bay is in dock.", "Corran Bay"), true);
  assert.equal(holds("Chunks are `8 * 1024 * 1024` bytes.", ["8 MiB", "8 * 1024 * 1024"]), true);
  assert.equal(holds("It retries while the status is < 500.", ["below 500", "< 500"]), true);
  assert.equal(holds("Ticket sales open on October 12.", ["12 October", "October 12"]), true);
});

test("exact McNemar p values", () => {
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} against ${expected}`);
  // n = 12, min 2: P(X <= 2) = (1 + 12 + 66) / 4096 = 79/4096, two-sided 158/4096
  near(mcnemar(2, 10), 158 / 4096);
  near(mcnemar(10, 2), 158 / 4096);
  // n = 5, min 0: 2 * 1/32
  near(mcnemar(0, 5), 0.0625);
  // n = 6, min 3: 2 * (1 + 6 + 15 + 20) / 64 = 84/64, capped at 1; no pairs: 1
  near(mcnemar(3, 3), 1);
  near(mcnemar(0, 0), 1);
  // n = 30: C(30, 0..9) = 1, 30, 435, 4060, 27405, 142506, 593775, 2035800, 5852925, 14307150, summing to 22964087; C(30, 10) = 30045015
  near(mcnemar(9, 21), 2 * 22964087 / 2 ** 30); // 0.04277
  near(mcnemar(10, 20), 2 * (22964087 + 30045015) / 2 ** 30); // 0.09874
});

test("the split a number of discordant pairs needs for p < 0.05", () => {
  // from the values above: 9:21 gives 0.0428 and 10:20 gives 0.0987, so 30 pairs need 21:9; 0:5 gives 0.0625, so 5 pairs never do;
  // 0:6 gives 2/64 and 1:5 gives 14/64, so 6 pairs need 6:0
  assert.equal(splitNeeded(30), 9);
  assert.equal(splitNeeded(5), -1);
  assert.equal(splitNeeded(6), 0);
  // 43 pairs, in exact integers: the tail at k is sum C(43, i) for i <= k over 2^43, and 2 * tail < 0.05 is 40 * sum < 2^43
  const choose = (n, k) => { let c = 1n; for (let i = 0n; i < k; i++) c = c * (n - i) / (i + 1n); return c; };
  const tail = k => { let s = 0n; for (let i = 0n; i <= k; i++) s += choose(43n, i); return s; };
  assert.ok(40n * tail(14n) < 2n ** 43n && 40n * tail(15n) >= 2n ** 43n, "29:14 is the most even split of 43 pairs at p < 0.05");
  assert.equal(splitNeeded(43), 14);
});

test("the interval by scenario", () => {
  // every scenario gains half its facts: every draw gives +0.5
  assert.deepEqual(clusterBootstrap([{ cluster: "a", before: 0, after: 1 }, { cluster: "a", before: 1, after: 1 }, { cluster: "b", before: 0, after: 1 }, { cluster: "b", before: 0, after: 0 }]), [0.5, 0.5]);
  // a: 4 facts, 3 before and 4 after (+1); b: 2 facts, 2 before and none after (-2). Two scenarios drawn: aa (1/4) gives 2/8 = 0.25,
  // bb (1/4) gives -4/4 = -1, ab and ba (1/2) give -1/6. A quarter of the draws at each end puts the 2.5% and 97.5% points at -1 and 0.25.
  const a = [[1, 1], [1, 1], [1, 1], [0, 1]].map(([before, after]) => ({ cluster: "a", before, after }));
  const b = [[1, 0], [1, 0]].map(([before, after]) => ({ cluster: "b", before, after }));
  assert.deepEqual(clusterBootstrap([...a, ...b]), [-1, 0.25]);
});

test("the closing sentence of a summary of a cut source, in its last paragraph", () => {
  assert.equal(closes("- Point [S1]\n\nThis summary does not cover the part of the report that was not supplied."), true);
  assert.equal(closes("- Point [S1]\n\nIt covers characters 1–271,448; the rest was cut."), true);
  assert.equal(closes("- Point [S1]\n\nVerdict: a solid year."), false);
  assert.equal(closes("This summary does not cover the end.\n\nVerdict: a solid year."), false);
});

test("citations by form", () => {
  assert.deepEqual(forms("A [S1], B [S1 p3], C [S1 s4], D (S1), E [S1 Summary!F3], F [S1 'Q3 sales'!B4:D9], G [S1 ch2], H [S1, S2]\n```\n[S1 p9]\n```"),
    ["source", "page", "slide", "source", "cells", "cells", "chapter", "other"]);
});

test("each fact is in its source, and its claim states it", () => {
  for (const s of SCENARIOS) {
    const { text } = sourceOf(s);
    for (const f of s.facts) {
      assert.equal(factFound(text, f, figureKeys), true, `${s.id}: "${f.claim}" is not in the source`);
      assert.equal(factFound(f.claim, f, figureKeys), true, `${s.id}: "${f.claim}" does not state its own fact`);
    }
  }
});

test("the long reports: the same text every time, each fact once at its stated place, no other figure", () => {
  for (const s of SCENARIOS.filter(s => s.length)) {
    const { text, planted } = sourceOf(s);
    assert.equal(sourceOf(s).text === text, true, "seeded: a second call gives the same text");
    assert.ok(Math.abs(text.length - s.length) < 2000, `${s.id} is ${text.length} characters`);
    s.facts.forEach((f, i) => {
      const stated = Math.floor(s.length * f.band) + (i % 10) * 2500; // the band's start, then every 2,500 characters
      assert.equal(text.indexOf(f.claim), planted[i]);
      assert.equal(text.indexOf(f.claim, planted[i] + 1), -1);
      assert.ok(planted[i] >= stated && planted[i] < stated + 1500 && text.slice(planted[i] - 2, planted[i]) === "\n\n", `${s.id} fact ${i} at ${planted[i]}, stated ${stated}`);
    });
    const filler = s.facts.reduce((t, f) => t.replace(f.claim, ""), text).replace(/^# .*\n/, "");
    assert.equal(/\d/.test(filler), false, "the filler holds no figure");
  }
});
