// Scores saved runs of the documents suite (tests/live/documents.cjs) with the app's own code, in one browser, as
// tests/live/citation-check.cjs does. Not part of npm test, and it calls no model.
//   KW_RUNS=<before.jsonl>[,<after.jsonl>] node --test tests/live/documents-score.cjs
//   KW_OUT=<file.json>  writes every answer's scores
// Per answer: the facts it states, the figures it gives that no source holds (checks.js markUnsourced), the marks of its citations
// (citeCheck; "unsent" counts when this checkout has that mark), the citations written in a form this checkout does not read as
// one, whether an answer from a cut source ends by saying what it does not cover, and its length, tokens and seconds. With two runs,
// the second against the first: facts paired by scenario, run and fact, the exact McNemar test on the discordant pairs, an interval
// by scenario (cluster bootstrap), the difference the sample can show, and the decision rules of documents.cjs.
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { SCENARIOS, sourceOf, random } = require("./documents.cjs");

// Whether an answer states a fact: every group of fact.match has one of its forms in the answer. A form with a letter is a phrase,
// found whole and in any case; a form of digits is a figure, found through figureKeys (the app's reading of figures: 41,200 and 41200
// are one), also when the answer scales it (4.8 million, 4.8M and 4.8 bn hold 4,800,000 and 4,800,000,000). The browser runs this
// function's own text, so it uses nothing outside it.
function factFound(answer, fact, figureKeys) {
  const text = answer.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").toLowerCase(), held = new Set();
  const scale = { thousand: 1e3, k: 1e3, million: 1e6, mn: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9 };
  for (const [, figure, unit] of text.matchAll(/(?<![\p{L}\p{N}][.-]?)(\d+(?:[.,]\d+)*)(?:\s?(thousand|million|billion|mn|bn|k|m|b)(?![\p{L}\p{N}]))?/gu))
    for (const key of figureKeys(figure)) { held.add(key); if (unit) held.add(String(Math.round(Number(key) * scale[unit]))); }
  const phrase = form => new RegExp(`(?<![\\p{L}\\p{N}])${form.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text);
  return fact.match.every(group => group.some(form => /^\d[\d.,]*$/.test(form) ? figureKeys(form).some(key => held.has(key)) : phrase(form)));
}

// Exact two-sided McNemar test on b and c discordant pairs: twice the Binomial(b + c, 1/2) tail at min(b, c), at most 1. Also the
// sign test, with b and c the pairs that went down and up.
function mcnemar(b, c) {
  const n = b + c;
  let tail = 0;
  for (let i = 0, log = -n * Math.LN2; i <= Math.min(b, c); log += Math.log((n - i) / (i + 1)), i++) tail += Math.exp(log);
  return Math.min(1, 2 * tail);
}
// The smaller side of the most even split of n discordant pairs that still gives p < 0.05, or -1 when no split does
const splitNeeded = n => { let k = -1; while (k + 1 <= n - k - 1 && mcnemar(k + 1, n - k - 1) < 0.05) k++; return k; };

// 95% interval of the recall difference (after - before) when whole scenarios are drawn again with replacement: the runs and facts
// of one scenario are not independent of each other. pairs: { cluster, before, after } with before and after 0 or 1.
function clusterBootstrap(pairs, draws = 10000, seed = 7) {
  const clusters = [...Map.groupBy(pairs, p => p.cluster).values()].map(list => list.reduce(([n, diff], p) => [n + 1, diff + p.after - p.before], [0, 0]));
  const next = random(seed), stats = [];
  for (let d = 0; d < draws; d++) {
    let n = 0, diff = 0;
    for (let i = 0; i < clusters.length; i++) { const [size, change] = clusters[Math.floor(next() * clusters.length)]; n += size; diff += change; }
    stats.push(diff / n);
  }
  stats.sort((a, b) => a - b);
  return [stats[Math.floor(0.025 * draws)], stats[Math.ceil(0.975 * draws) - 1]];
}

// The sentence a summary of a cut source ends with, saying what it does not cover: looked for in its last paragraph
const CUT_SENTENCE = /\b(?:does not|doesn't|did not|didn't|cannot|can't|could not|couldn't) (?:cover|include|address|reach|reflect|account for)\b|\bnot (?:been )?(?:supplied|provided|included|covered)\b|\b(?:was|were|is|are|been) (?:cut|truncated|left out|omitted)\b|\bonly (?:the first|part|a portion|an excerpt)\b/i;
const closes = answer => CUT_SENTENCE.test(answer.trim().split(/\n\s*\n/).at(-1));

// Citations as an answer writes them, by form: [S1], [S1 p3], [S1 s3], [S1 ch2], [S1 Sheet!B4:D9] or whole columns [S1 Sheet!D:E],
// and (S1) or (S1 p3). The unit letters are lower case, as the app reads them: [S1, S2] names two sources.
const CITATION = /\[S\d+(?:[\s,:]+([^\]\n]{1,80}))?\]|\(S\d+(?:\s+(p(?:age)?\.?\s*\d+))?\)/g;
const formOf = at => !at ? "source" : /^p(?:age)?\.?\s*\d+$/.test(at) ? "page" : /^s(?:lide)?\.?\s*\d+$/.test(at) ? "slide"
  : /^ch(?:apter)?\.?\s*\d+$/.test(at) ? "chapter" : /!\$?[A-Z]{1,3}(?:\$?\d+|\s*[:–-]\s*\$?[A-Z]{1,3}$)/.test(at) ? "cells" : "other";
const forms = text => [...text.replace(/```[\s\S]*?```/g, "").matchAll(CITATION)].map(m => formOf(m[1] || m[2]));

module.exports = { factFound, mcnemar, splitNeeded, clusterBootstrap, closes, forms };

if (require.main === module) {
  const { test } = require("node:test");
  const { openPanel } = require("../browser/harness.cjs");
  if (!process.env.KW_RUNS) {
    console.error("usage: KW_RUNS=<before.jsonl>[,<after.jsonl>] node --test tests/live/documents-score.cjs   (saved runs of KW_SUITE=documents node tests/live/quality.cjs; optional KW_OUT=<file.json>)");
    process.exit(1);
  }
  const files = process.env.KW_RUNS.split(","), runs = files.map(f => readFileSync(f, "utf8").trim().split("\n").map(line => JSON.parse(line)));
  const count = list => list.reduce((n, item) => ({ ...n, [item]: (n[item] || 0) + 1 }), {});
  const sum = (list, f) => list.reduce((n, item) => n + (f(item) || 0), 0), mean = (list, f) => list.length ? sum(list, f) / list.length : 0;
  const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : "-", points = x => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}`;
  const factsOf = Object.fromEntries(SCENARIOS.map(s => [s.id, s.facts]));
  const B1_TYPES = ["spreadsheet", "slides", "document", "paper", "thread", "video", "contract", "code", "capture"];

  test("documents suite scores", { timeout: 3600000 }, async t => {
    const page = await openPanel(t);
    await page.evaluate(`window.kwFactFound = ${factFound}`);
    const markOf = await page.evaluate(() => Object.fromEntries(Object.entries(CHECK_STATES).map(([state, [mark]]) => [state, mark])));
    const scored = runs.map(() => []);
    for (const s of SCENARIOS) {
      const answered = runs.map(records => records.filter(r => r.scenario === s.id && r.answer && !r.error));
      if (!answered.flat().length) continue;
      // one source in the page at a time; the checks' caches go with the one before
      await page.evaluate(source => { window.kwSource = source; citeChecks.clear(); sourceTerms.clear(); }, sourceOf(s));
      for (const [i, records] of answered.entries()) for (const r of records) {
        const got = await page.evaluate(async ({ answer, facts }) => {
          workspace.sources = [kwSource];
          const el = Object.assign(document.createElement("div"), { className: "markdown" });
          document.getElementById("thread").append(el);
          renderInto(el, answer, { final: true });
          while (citeCites(el).some(b => !b.kwChecked)) await new Promise(r => setTimeout(r, 10));
          const read = [...el.querySelectorAll("button.citation")].map(b => ({ text: b.textContent, state: b.dataset.check || "none" }));
          const unsourced = [...CSS.highlights.get("unsourced")].filter(r => el.contains(r.startContainer)).map(r => r.toString());
          el.remove();
          return { read, unsourced, found: facts.map(f => kwFactFound(answer, f, figureKeys)) };
        }, { answer: r.answer, facts: s.facts.map(f => ({ match: f.match })) });
        scored[i].push({ scenario: s.id, type: s.type, mode: r.mode, run: r.run, prompt: r.prompt, found: got.found, missed: s.facts.filter((f, k) => !got.found[k]).map(f => f.claim),
          unsourced: got.unsourced, states: count(got.read.map(b => b.state)), written: count(forms(r.answer)), read: count(got.read.flatMap(b => forms(b.text))),
          closes: r.sent < r.total ? closes(r.answer) : null, answerChars: r.answerChars, completion: r.completion, promptTokens: r.promptTokens, seconds: r.seconds, recited: r.recited });
      }
    }

    const marks = list => { const by = mark => sum(list, a => sum(Object.entries(a.states), ([state, n]) => markOf[state] === mark ? n : 0)), all = by("✓") + by("≈") + by("✗");
      return `✓ ${pct(by("✓"), all)} ≈ ${pct(by("≈"), all)} ✗ ${pct(by("✗"), all)} of ${all}${"unsent" in markOf ? ` (unsent ${sum(list, a => a.states.unsent)})` : ""}`; };
    const unread = list => Object.entries(list.reduce((n, a) => { for (const [form, k] of Object.entries(a.written)) n[form] = (n[form] || 0) + k - (a.read[form] || 0); return n; }, {})).filter(([, n]) => n > 0).map(([form, n]) => `${form} ${n}`).join(", ") || "none";
    for (const [i, list] of scored.entries()) {
      const left = runs[i].length - list.length;
      console.log(`\n${files[i]} · ${list.length} answers scored${left ? `, ${left} with an error or no answer left out` : ""} · ${"unsent" in markOf ? "" : "this checkout has no unsent mark: a citation of cells that were not sent counts as not read · "}checked by ${resolve(__dirname, "../..")}`);
      for (const group of [...Map.groupBy(list, a => a.scenario).values(), list]) {
        const cut = group.filter(a => a.closes !== null), facts = group.flatMap(a => a.found);
        console.log(`  ${(group === list ? "all" : group[0].scenario).padEnd(11)} facts ${`${facts.filter(Boolean).length}/${facts.length}`.padStart(7)} ${pct(facts.filter(Boolean).length, facts.length).padStart(4)} · in no source ${sum(group, a => a.unsourced.length)}` +
          ` · ${marks(group)} · not read as citations: ${unread(group)}${cut.length ? ` · ends saying what it does not cover ${cut.filter(a => a.closes).length}/${cut.length}` : ""}` +
          ` · ${Math.round(mean(group, a => a.answerChars))} chars, ${Math.round(mean(group, a => a.completion))} tokens, ${Math.round(mean(group, a => a.seconds))} s`);
      }
      for (const group of Map.groupBy(list.filter(a => a.type === "report"), a => a.scenario).values())
        console.log(`  ${group[0].scenario} by position: ${[0.1, 0.5, 0.9].map(band => { const found = group.flatMap(a => a.found.filter((f, k) => factsOf[a.scenario][k].band === band)); return `${band * 100}% ${found.filter(Boolean).length}/${found.length}`; }).join(" · ")}`);
    }

    if (scored.length === 2) {
      const key = a => [a.scenario, a.mode, a.run].join("|"), after = new Map(scored[1].map(a => [key(a), a]));
      const answers = scored[0].filter(a => after.has(key(a))).map(a => [a, after.get(key(a))]);
      const facts = answers.flatMap(([a, b]) => a.found.map((f, k) => ({ cluster: a.scenario, type: a.type, band: factsOf[a.scenario][k].band, before: +f, after: +b.found[k] })));
      const paired = list => { const b = list.filter(p => p.before > p.after).length, c = list.filter(p => p.after > p.before).length;
        return { b, c, p: mcnemar(b, c), k: splitNeeded(b + c), from: mean(list, p => p.before), to: mean(list, p => p.after), n: list.length }; };
      const power = ({ b, c, k, n }) => k < 0 ? `no split of ${b + c} discordant pairs reaches p < 0.05: this sample cannot show a difference`
        : `p < 0.05 needs a split of ${b + c - k}:${k} or wider of the ${b + c} discordant pairs, a net ${(100 * (b + c - 2 * k) / n).toFixed(1)} points of recall over ${n} facts`;
      const all = paired(facts), [lo, hi] = clusterBootstrap(facts);
      console.log(`\n${files[1]} against ${files[0]}: ${all.n} paired facts in ${answers.length} paired answers over ${new Set(facts.map(p => p.cluster)).size} scenarios`);
      console.log(`  recall ${pct(all.from, 1)} -> ${pct(all.to, 1)} (${points(all.to - all.from)} points) · lost ${all.b}, gained ${all.c} · exact McNemar p = ${all.p.toPrecision(3)} · 95% interval by scenario ${points(lo)} to ${points(hi)} points`);
      console.log(`  power: ${power(all)}. ${all.p < 0.05 ? `Recall ${all.c > all.b ? "rose" : "fell"}.` : "No difference shown: a smaller one than that is not excluded, so a flat result here is a statement about the sample's power, not about quality."}`);

      console.log("\n  A focus sentence per type (and the contract prompt): it stays unless recall falls (p < 0.05) or figures in no source rise");
      for (const type of B1_TYPES) {
        const pairs = facts.filter(p => p.type === type), pairedAnswers = answers.filter(([a]) => a.type === type);
        if (!pairs.length) continue;
        const r = paired(pairs), falls = r.b > r.c && r.p < 0.05, rise = sum(pairedAnswers, ([, b]) => b.unsourced.length) > sum(pairedAnswers, ([a]) => a.unsourced.length);
        console.log(`  ${type.padEnd(11)} recall ${pct(r.from, 1)} -> ${pct(r.to, 1)}, lost ${r.b} gained ${r.c}, p = ${r.p.toPrecision(3)} · in no source ${sum(pairedAnswers, ([a]) => a.unsourced.length)} -> ${sum(pairedAnswers, ([, b]) => b.unsourced.length)}` +
          ` · recited ${pct(mean(pairedAnswers, ([a]) => a.recited), 1)} -> ${pct(mean(pairedAnswers, ([, b]) => b.recited), 1)} · ${falls ? "drop: recall falls" : rise ? "drop: figures in no source rise" : `stays (${power(r)})`}`);
      }
      const b1 = answers.filter(([a]) => B1_TYPES.includes(a.type)), up = b1.filter(([a, b]) => b.recited > a.recited).length, down = b1.filter(([a, b]) => b.recited < a.recited).length;
      console.log(`  recited over these ${b1.length} paired answers: up ${up}, down ${down}, sign test p = ${mcnemar(down, up).toPrecision(3)} · ${up > down && mcnemar(down, up) < 0.05 ? "rises: the sentences are reworded before any is kept" : "does not rise"}`);

      const reports = SCENARIOS.filter(s => s.type === "report" && facts.some(p => p.cluster === s.id));
      if (reports.length) console.log("\n  Summaries in parts against one-shot, by where the facts sit:");
      for (const s of reports) {
        const at = band => paired(facts.filter(p => p.cluster === s.id && p.band === band)), [early, middle, late] = [0.1, 0.5, 0.9].map(at), cutPart = paired(facts.filter(p => p.cluster === s.id && p.band > 0.1));
        const fell = r => r.b > r.c && r.p < 0.05, rose = r => r.c > r.b && r.p < 0.05;
        console.log(`  ${s.id}: ${[early, middle, late].map((r, i) => `${[10, 50, 90][i]}% ${pct(r.from, 1)} -> ${pct(r.to, 1)} (lost ${r.b}, gained ${r.c}, p = ${r.p.toPrecision(3)})`).join(" · ")}` +
          (s.id === "report-cut" ? ` · ${rose(cutPart) && !fell(early) ? "parts stay" : "parts do not stay"}${late.to < middle.to ? " · recall at 90% below 50%: early parts weigh more" : ""}`
            : ` · ${rose(middle) && !fell(early) && !fell(late) ? "parts are offered for sources that fit" : "one-shot stays for sources that fit"}`));
      }
      const cut = answers.filter(([a, b]) => a.closes !== null || b.closes !== null);
      if (cut.length) console.log(`\n  Answers from a cut source that end saying what they do not cover: ${cut.filter(([a]) => a.closes).length}/${cut.length} -> ${cut.filter(([, b]) => b.closes).length}/${cut.length}`);
    }
    if (process.env.KW_OUT) writeFileSync(process.env.KW_OUT, JSON.stringify({ files, scored }, null, 1));
  });
}
