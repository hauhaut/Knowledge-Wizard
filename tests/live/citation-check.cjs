// How the citation check (checks.js citeCheck) marks real answers. Not part of npm test, and it calls no model: it replays answers that
// tests/live/quality.cjs saved, in one browser, against the scenario source each was written from, and prints how many citations get
// each mark and how many figures are marked as in no source.
//   KW_RUNS=<a.jsonl,b.jsonl> node --test tests/live/citation-check.cjs
//   KW_RUNS=<a.jsonl,b.jsonl>  the saved runs: JSON lines of answers that tests/live/quality.cjs wrote (required)
//   KW_SHIFT=<n>               checks each answer against the source of the scenario n places on instead: what a wrong source looks like
//   KW_OUT=<file.json>         writes every citation with its mark, words and figures
// The rates beside SHARED_MIN in checks.js come from this with KW_SHIFT unset and KW_SHIFT=3.
const { test } = require("node:test");
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("../browser/harness.cjs");

if (!process.env.KW_RUNS) {
  console.error("usage: KW_RUNS=<a.jsonl,b.jsonl> node --test tests/live/citation-check.cjs   (saved runs of tests/live/quality.cjs; optional KW_SHIFT=<n>, KW_OUT=<file.json>)");
  process.exit(1);
}
const live = readFileSync(resolve(__dirname, "quality.cjs"), "utf8"), from = live.indexOf("const SCENARIOS = [");
const SCENARIOS = eval(live.slice(from + "const SCENARIOS = ".length, live.indexOf("\n].filter(", from) + 2));
const runs = process.env.KW_RUNS.split(",");
const answers = runs.flatMap(f => readFileSync(f, "utf8").trim().split("\n").map(line => JSON.parse(line))).filter(r => r.answer && !r.error);

test("citation marks over saved answers", { timeout: 1800000 }, async t => {
  const page = await openPanel(t), out = [];
  for (const r of answers) {
    const at = SCENARIOS.findIndex(s => s[0] === r.scenario);
    if (at < 0) continue;
    const [id, title, , , paragraphs] = SCENARIOS[(at + Number(process.env.KW_SHIFT || 0)) % SCENARIOS.length];
    out.push({ scenario: r.scenario, mode: r.mode, ...await page.evaluate(async ({ id, title, text, answer }) => {
      workspace.sources = [{ id: "s-" + id, ref: "S1", title, kind: "article", text, status: "loaded" }];
      const el = Object.assign(document.createElement("div"), { className: "markdown" });
      document.getElementById("thread").append(el);
      renderInto(el, answer, { final: true });
      while (citeCites(el).some(b => !b.kwChecked)) await new Promise(r => setTimeout(r, 10));
      const marks = citeCites(el).map(b => ({ mark: b.dataset.check || "none", statement: b.kwCite.quote || b.kwCite.statement, ...b.kwCheck, match: undefined }));
      const unsourced = [...CSS.highlights.get("unsourced")].filter(r => el.contains(r.startContainer)).map(r => r.toString());
      el.remove();
      return { marks, unsourced };
    }, { id, title, text: `# ${title}\n\n${paragraphs.join("\n\n")}`, answer: r.answer }) });
  }
  const all = out.flatMap(o => o.marks), statements = all.filter(m => ["matched", "figures", "unmatched"].includes(m.mark));
  const share = mark => (100 * statements.filter(m => m.mark === mark).length / statements.length).toFixed(1) + "%";
  console.log(`${out.length} answers · ${all.length} citations · quotes: ${["found", "related", "missing"].map(m => `${m} ${all.filter(c => c.mark === m).length}`).join(", ")}` +
    ` · ${statements.length} statements: ✓ ${share("matched")}, ≈ ${share("figures")}, ✗ ${share("unmatched")} · not checked ${all.filter(m => m.mark === "none").length}` +
    ` · figures in no source ${out.reduce((n, o) => n + o.unsourced.length, 0)}`);
  if (process.env.KW_OUT) writeFileSync(process.env.KW_OUT, JSON.stringify(out, null, 1));
});
