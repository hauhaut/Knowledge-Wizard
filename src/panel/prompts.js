"use strict";

// ---------- prompt library ----------
// A prompt is { id, name, trigger, template, placements, length, thinking, sites }:
//   trigger     what follows "/" in the composer: letters, digits and hyphens
//   template    the question, with {{selection}} {{page}} {{sources}} {{input}} {{language}} {{date}}
//   placements  where it is offered: chip (above the composer), slash (the / menu), and the right-click menu on a
//               selection, page, link or image
//   length      "" (the Length control decides), short, medium or detailed: the size of this prompt's answers
//   thinking    "" (the model's own level), off or on
//   sites       hosts, hosts with a path, or match patterns: the prompt is offered only on those pages (none: everywhere)
// BUILTIN_PROMPTS is the library as shipped. cfg.prompts keeps only what the user changed or made, and promptLibrary() lays it
// over the built-ins, so a built-in a later version adds shows up without touching what the user saved. The background script
// loads this file too (the context menus come from it): it touches no page, no cfg and no storage.
const PROMPT_PLACES = ["chip", "slash", "selection", "page", "link", "image"];
const PROMPT_FIELDS = ["id", "name", "trigger", "template", "placements", "length", "thinking", "sites"];
const PROMPT_FILE = "knowledge-wizard-prompts";
const PROMPT_MAX = 8000;

// [id, name, placements, length, template]; the id is also the trigger. A template ends in what the user adds (the text they
// selected, or typed) after "Focus:", so a prompt dropped into the composer has a place to type in.
const BUILTIN_PROMPTS = [
  ["visual", "Explain visually", "chip slash selection page link", "medium",
    "Explain {{sources}} visually. Draw what they hold in the form that fits it best, and add a second or third drawing only for something the first cannot show. Put one sentence under each saying what to notice. Cite sources as [S1].\n\nFocus: {{selection}} {{input}}"],
  ["simple", "Explain simply", "chip slash selection image", "",
    "Explain {{sources}} in plain language for someone new to the topic: short sentences, no jargon (define any term you must use), one everyday analogy, and a three-point recap at the end. Cite sources as [S1].\n\nFocus: {{selection}} {{input}}"],
  ["takeaways", "Key takeaways", "chip slash page link", "short",
    "List the key takeaways of {{sources}}: the 5 to 7 points a busy reader must not miss, most important first, each one sentence with the concrete number, name or quote behind it and a [S1] citation. End with one line starting \"So what:\" that says why it matters.\n\nFocus: {{selection}} {{input}}"],
  // a paper or a contract cannot be told from where it came from, so the person names it; the sentences are those a summary of a
  // paper from arXiv adds (chat.js SUMMARY_FOCUS) and those a contract review needs
  ["paper", "Summarize a paper", "slash", "",
    "Summarize the paper in {{sources}}. Give the question, the method, the main results with their numbers, and the limitations the authors state. Cite sources as [S1].\n\nFocus: {{selection}} {{input}}"],
  ["contract", "Review a contract", "slash", "",
    "Review the contract in {{sources}}. List the parties, the term, what each party must do and pay, termination, liability limits, renewal and notice dates, and anything unusual, each with its citation. Do not give legal advice.\n\nFocus: {{selection}} {{input}}"],
  ["critique", "Critique", "slash", "",
    "Critique {{sources}} like a skeptical reviewer: what is claimed, what evidence supports it, what is missing or weakly supported, which assumptions or biases show, and what would change the conclusion. End with a reliability rating (low, medium or high) and the reason. Cite sources as [S1].\n\nFocus: {{selection}} {{input}}"],
  ["steelman", "Steelman", "slash", "",
    "Steelman the position {{sources}} take, or the position named under Focus if there is one: state the strongest version of the argument with the best evidence the sources offer, then the two strongest objections and how a defender would answer each. Cite sources as [S1].\n\nFocus: {{selection}} {{input}}"],
  ["factcheck", "Fact-check claims", "slash selection", "",
    "Fact-check the claims in {{sources}} (only those named under Focus, if any). Use a table with the columns Claim, What the sources say, Verdict (supported, partly supported, unsupported, contradicted or unverifiable) and Citation. Judge only by the supplied sources, and mark anything they do not settle as unverifiable rather than guessing.\n\nFocus: {{selection}} {{input}}"],
  ["actions", "Action items", "slash page", "",
    "Pull the action items out of {{sources}} as a task list (`- [ ] task`, with the owner and the due date when they are given), then list the decisions still needed and the open questions. Give each item the [S1] citation of the sentence it comes from. If there are none, say so.\n\nFocus: {{selection}} {{input}}"],
  ["translate", "Translate", "slash selection", "",
    "Translate the text under \"Text\" into the language under \"Language\", keeping its meaning, tone and formatting (headings, lists, tables). If Text is empty, translate the first source. If Language is empty, use {{language}}. Reply with the translation only.\n\nLanguage: {{input}}\nText: {{selection}}"],
  ["rewrite", "Rewrite", "slash selection", "",
    "Rewrite the text under \"Text\" so it is clearer and tighter without changing its meaning or its facts. Keep the language it is written in. Follow the instruction under \"Style\" if there is one (for example more formal, shorter, friendlier). Reply with the rewrite, then one line saying what you changed.\n\nStyle: {{input}}\nText: {{selection}}"],
  ["compare", "Compare as table", "slash", "",
    "Compare {{sources}} in a Markdown table: one column per source (headed with its name and [S#]), one row per aspect that tells them apart (pick 6 to 10), short cells holding the concrete number or fact, and a last row \"Verdict\". Add two sentences after the table on the biggest difference.\n\nFocus: {{selection}} {{input}}"],
  ["timeline", "Timeline", "slash", "",
    "Build a timeline of the events in {{sources}}, oldest first: each event with its date, a title of a few words and one sentence with its [S1] citation, marked good or bad where it clearly helped or hurt. Draw it as a timeline, or as a gantt chart when the events have lengths. List undated events after it.\n\nFocus: {{selection}} {{input}}"],
  ["faq", "FAQ", "slash", "",
    "Write an FAQ for {{sources}}: the 8 to 10 questions a reader would really ask, from basic to advanced. Give each as a bold question followed by a two to three sentence answer drawn from the sources, with a [S1] citation.\n\nFocus: {{selection}} {{input}}"],
  ["glossary", "Glossary", "slash", "",
    "Make a glossary of the terms in {{sources}} that a newcomer needs: a table with Term, Plain definition (one sentence, from the sources) and Citation, in alphabetical order, at most 20 terms.\n\nFocus: {{selection}} {{input}}"],
  ["briefing", "Briefing doc", "slash", "",
    "Write a briefing document on {{sources}}, dated {{date}}, no longer than a page: Bottom line (two sentences), Background, Key findings (bullets, each with a [S1] citation), Risks and open questions, Recommended next steps.\n\nFocus: {{selection}} {{input}}"],
  ["study", "Study guide", "slash", "detailed",
    "Write a study guide for {{sources}}: Learning goals (3 to 5), Key concepts (a one-line definition each), a concept map (one root, 3 to 6 branches), ten review questions each followed by its answer inside a <details> block, and Common mistakes. Cite sources as [S1].\n\nFocus: {{selection}} {{input}}"],
  ["proscons", "Pros and cons", "slash", "",
    "Weigh the pros and cons of what {{sources}} describe in a card: concrete points on each side with their [S1] citations, then a verdict that says for whom it is a good idea and for whom it is not.\n\nFocus: {{selection}} {{input}}"],
  ["slides", "Slide outline", "slash", "",
    "Turn {{sources}} into a slide outline: a title slide, then 8 to 12 slides, then a summary slide. For each slide write a \"## \" heading as its title, at most four short bullets (with [S1] citations where a fact comes from a source), and a line starting \"Visual:\" that suggests a chart, diagram or image.\n\nFocus: {{selection}} {{input}}"],
  ["flashcards", "Flashcards", "slash", "",
    "Make 12 study flashcards from {{sources}} as a ```csv fence and nothing else. The first row is Front,Back,Source; then one card per row: a question or term on the front, a short answer on the back, and the [S1] reference as Source. Quote any field that contains a comma.\n\nFocus: {{selection}} {{input}}"],
  ["quiz", "Quiz", "slash", "",
    "Write a quiz of 8 multiple-choice questions on {{sources}} as a quiz card, easy ones first and hard ones last: four options each, the words of the right option as its answer, and a one-sentence explanation ending with its [S1] citation.\n\nFocus: {{selection}} {{input}}"],
  ["mindmap", "Mind map", "slash", "",
    "Draw a mind map of {{sources}} as a ```mermaid fence in mindmap syntax: one root of one to four words, 4 to 7 branches, at most three levels, every label one to four plain words (no parentheses, colons or quotes). After the fence list each branch with a one-line explanation and a [S1] citation.\n\nFocus: {{selection}} {{input}}"],
  ["extract", "Extract data", "slash", "",
    "Extract the data points in {{sources}} into one Markdown table. Use the columns named under Focus if there are any; otherwise choose the ones that fit (for example Name, Value, Unit, Date). One row per item, values exactly as written, and a Source column with the [S1] citation. Say how many rows you found.\n\nFocus: {{selection}} {{input}}"],
].map(([id, name, places, length, template]) => ({ id, name, trigger: id, template, placements: places.split(" "), length, thinking: "", sites: [] }));

// A site is a host (example.com, *.example.com), a host with a path (github.com/*/issues/*) or a match pattern. The result is the
// match pattern the browser takes for documentUrlPatterns, or null. A bare host is any web scheme and any path on exactly that host.
function sitePattern(text) {
  const t = String(text).trim();
  if (/^(\*|https?|file):\/\//.test(t)) return /^(\*|https?):\/\/(\*|(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*)\/\S*$/i.test(t) ? t : null;
  const m = /^((?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*)(\/\S*)?$/i.exec(t);
  return m ? `*://${m[1]}${m[2] || "/*"}` : null;
}

// Whether a page address matches any of the sites, as the browser's match patterns do (*.host is the host and its subdomains)
function siteMatches(sites, url) {
  if (!URL.canParse(url)) return false;
  const u = new URL(url), glob = text => new RegExp("^" + text.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
  return sites.some(site => {
    const [, scheme, host, path] = /^([^:]+):\/\/([^/]+)(\/.*)$/.exec(sitePattern(site));
    return (scheme === "*" ? /^https?:$/.test(u.protocol) : u.protocol === scheme + ":")
      && (host === "*" || (host.startsWith("*.") ? u.hostname === host.slice(2) || u.hostname.endsWith(host.slice(1)) : u.hostname === host))
      && glob(path).test(u.pathname + u.search);
  });
}

// { prompt } in the form the library keeps, or { error } saying what is wrong with raw (the editor's fields, an imported file)
function checkPrompt(raw) {
  if (!raw || typeof raw !== "object") return { error: "A prompt must be an object." };
  const name = String(raw.name ?? "").trim().slice(0, 60), template = String(raw.template ?? "").trim();
  if (!name) return { error: "A prompt needs a name." };
  if (!template) return { error: `“${name}” needs a template.` };
  if (template.length > PROMPT_MAX) return { error: `“${name}” is longer than ${PROMPT_MAX.toLocaleString("en-US")} characters.` };
  const trigger = String(raw.trigger ?? "").trim().replace(/^\/+/, "").toLowerCase();
  if (trigger && !/^[a-z0-9-]{1,24}$/.test(trigger)) return { error: `“${name}”: a trigger is up to 24 letters, digits or hyphens.` };
  const sites = [].concat(raw.sites ?? []).map(s => String(s).trim()).filter(Boolean), bad = sites.find(s => !sitePattern(s));
  if (bad) return { error: `“${name}”: “${bad}” is not a site. Use a host such as example.com or *.example.com.` };
  const pick = (value, allowed) => allowed.includes(value) ? value : "";
  return { prompt: {
    id: /^[a-z0-9-]{1,40}$/.test(String(raw.id ?? "")) ? raw.id : "p-" + crypto.randomUUID().slice(0, 8), name, trigger, template,
    placements: PROMPT_PLACES.filter(place => [].concat(raw.placements ?? []).includes(place)), length: pick(raw.length, ["short", "medium", "detailed"]), thinking: pick(raw.thinking, ["off", "on"]), sites } };
}

// The built-ins with what the user stored laid over them (by id), then the user's own prompts. A stored record that no
// longer checks out is left out, so the built-in shows instead.
function promptLibrary(stored = []) {
  const mine = new Map(stored.map(raw => checkPrompt(raw).prompt).filter(Boolean).map(p => [p.id, p]));
  return [...BUILTIN_PROMPTS.map(p => ({ ...(mine.get(p.id) ?? p), builtin: true })), ...[...mine.values()].filter(p => !BUILTIN_PROMPTS.some(b => b.id === p.id))];
}

// What to keep in cfg.prompts for this library: its prompts that differ from the built-ins, and the user's own
const promptRecord = p => Object.fromEntries(PROMPT_FIELDS.map(key => [key, p[key]]));
function promptsToStore(library) {
  const shipped = new Map(BUILTIN_PROMPTS.map(p => [p.id, JSON.stringify(promptRecord(p))]));
  return library.map(promptRecord).filter(p => shipped.get(p.id) !== JSON.stringify(p));
}

const promptsHere = (library, url) => library.filter(p => !p.sites.length || (!!url && siteMatches(p.sites, url)));
const triggerFree = (library, trigger, id) => !library.some(p => p.id !== id && p.trigger === trigger);

// The template with its placeholders filled in one pass (a value is never read as a placeholder), and where the caret goes: after
// the input. A template without {{input}} takes what was typed after a blank line. An unknown name stays as written.
function expandTemplate(template, values) {
  let text = "", at = 0, caret = null;
  for (const m of template.matchAll(/\{\{(\w+)\}\}/g)) {
    text += template.slice(at, m.index);
    if (m[1] === "input") caret ??= text.length + values.input.length;
    text += Object.hasOwn(values, m[1]) ? values[m[1]] : m[0];
    at = m.index + m[0].length;
  }
  text += template.slice(at);
  if (caret === null && values.input) text += "\n\n" + values.input;
  return { text, caret: caret ?? text.length };
}

const exportPrompts = library => JSON.stringify({ format: PROMPT_FILE, version: 1, prompts: library.map(promptRecord) }, null, 2);

// A prompt file merged into the library: a prompt replaces the one with its id, else it is added after the others, and a trigger
// another prompt has gets a number. Returns { library, imported, skipped: [reasons] }, or { error }.
function importPrompts(text, library) {
  let file;
  try { file = JSON.parse(text); } catch { return { error: "This is not a prompt file: it is not JSON." }; } // the boundary: a file the user chose
  if (file?.format !== PROMPT_FILE || file.version !== 1 || !Array.isArray(file.prompts)) return { error: "This is not a Knowledge Wizard prompt file." };
  const next = [...library], skipped = [];
  for (const raw of file.prompts) {
    const { prompt, error } = checkPrompt(raw);
    if (error) { skipped.push(error); continue; }
    const at = next.findIndex(p => p.id === prompt.id);
    let trigger = prompt.trigger;
    for (let n = 2; trigger && !triggerFree(next, trigger, prompt.id); n++) trigger = prompt.trigger.slice(0, 22) + "-" + n;
    const merged = { ...prompt, trigger, ...(at >= 0 && next[at].builtin && { builtin: true }) };
    if (at >= 0) next[at] = merged; else next.push(merged);
  }
  return { library: next, imported: file.prompts.length - skipped.length, skipped };
}
