"use strict";

// ---------- Studio ----------
// Things made from the workspace's sources that are more than an answer: study material, visuals and extracted data. The model answers
// in JSON (askStructured, extract-table.js), each kind turns that into something to look at, practice with or keep. Results are kept with
// their workspace (workspace.studio, so History, export and import treat them as part of it, as they do workspace.overview), and the user
// saves one to Notes to keep it apart from the workspace.
// A kind: label; focus [what the Focus field means for it, its placeholder]; fields (which of columns and count the form shows); count
// (the default); maxTokens; request(values) -> { ask, schema, ... }; clean(value, request) -> data, throwing when the model gave nothing
// usable; restore(data) -> data, for the kinds whose saved data is not the shape of a model's answer (default: clean); title(data);
// show(output, host) draws it; markdown(output) is what Notes keeps; exports(output) -> [[label, () => { text, name }]]; merge(values)
// -> value, for the kinds whose result made from all of the sources in parts (parts.js makeInParts) is what the parts gave, put together
// in code; the others are merged by one more request.
const studioText = value => String(value ?? "").trim();
const studioList = value => Array.isArray(value) ? value : [];
// The items under `key` of what each part gave, in order, less any that repeats one before it (the same text, case and spacing aside)
const studioJoin = (values, key) => { const seen = new Set(); return values.flatMap(v => studioList(v?.[key])).filter(item => { const id = JSON.stringify(item).toLowerCase().replace(/\s+/g, " "); return !seen.has(id) && seen.add(id); }); };
// Events in the order of the dates they name: the year a `when` holds, and its month and day where it names them (14 March 2021, March
// 14, 2021, 2021-03-14); an event whose `when` holds no year stays after the one before it. The sort is stable: events of one date keep
// their order.
const MONTH_STEMS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function whenSorted(events) {
  let key = -1;
  return events.map(event => {
    const when = String(event?.when ?? ""), iso = /\b(\d{4})-(0[1-9]|1[0-2])(?:-(\d\d))?\b/.exec(when), year = iso?.[1] ?? /\b(\d{4})(?!\d)/.exec(when)?.[1];
    if (year) {
      const month = iso ? Number(iso[2]) : MONTH_STEMS.findIndex(stem => new RegExp(`\\b${stem}`, "i").test(when)) + 1;
      key = Number(year) * 10000 + month * 100 + Number(iso ? iso[3] || 0 : month ? /\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(when.replace(year, ""))?.[1] || 0 : 0);
    }
    return [key, event];
  }).sort((a, b) => a[0] - b[0]).map(([, event]) => event);
}
const mdTable = cells => cells.map((row, i) => `| ${row.map(text => String(text).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ")).join(" | ")} |` + (i ? "" : `\n|${row.map(() => " --- |").join("")}`)).join("\n");
const focusNote = v => v.focus ? ` Focus on: ${v.focus}.` : "";

// The Anki text file (manual, importing/text-files): the #separator and #html headers, then one line a card of two quoted fields, a quote
// inside a field doubled, a line break written <br>, and < > & as &lt; &gt; &amp;. What a card set was made from (`notes`, its Read
// lines) goes in lines that start with #, which Anki's importer passes over: its reader takes # as the comment mark, and a header key
// it does not know is ignored (rslib text/csv: import.rs, metadata.rs).
const ankiField = text => `"${String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\t/g, " ").replace(/\r?\n/g, "<br>").replace(/"/g, '""')}"`;
const ankiTsv = (cards, notes = []) => "#separator:tab\n#html:true\n" + notes.map(line => `#${line}\n`).join("") + cards.map(c => ankiField(c.front) + "\t" + ankiField(c.back)).join("\n") + "\n";

// Mermaid text: what its grammar uses for structure is taken out of a label (bad), and runs of spaces become one. In a mind map a bracket
// or a brace is a syntax error and a parenthesis makes a node shape; in a timeline a colon starts the next event and # or ; ends the line.
const mermaidText = (text, bad) => text.replace(bad, " ").replace(/%%/g, "%").replace(/\s+/g, " ").trim();
const MIND_BAD = /[()[\]{}"`<>]/g, TIME_BAD = /[:;#]/g;
function mindmapCode({ title, branches }) {
  const line = (indent, text) => { const label = mermaidText(text, MIND_BAD); return label ? [" ".repeat(indent) + label] : []; };
  return ["mindmap", `  root((${mermaidText(title, MIND_BAD) || "Topic"}))`, ...branches.flatMap(b => [...line(4, b.label), ...b.children.flatMap(c => [...line(6, c.label), ...c.children.flatMap(leaf => line(8, leaf))])])].join("\n");
}
const timelineCode = ({ title, events }) => ["timeline", ...(mermaidText(title, TIME_BAD) ? [`    title ${mermaidText(title, TIME_BAD)}`] : []), ...events.map(e => `    ${mermaidText(e.when, TIME_BAD)} : ${mermaidText(e.what, TIME_BAD)}`)].join("\n");
const slidesMarkdown = ({ title, slides }) => `# ${title}\n\n` + slides.map(s => [`## ${s.title}`, s.bullets.map(b => `- ${b}`).join("\n"), s.visual && `*Visual: ${s.visual}*`].filter(Boolean).join("\n\n")).join("\n\n");
const mermaidFence = code => "```mermaid\n" + code + "\n```";

const STUDIO_KINDS = {
  flashcards: {
    label: "Flashcards", focus: ["Focus", "a topic or section (optional)"], fields: ["count"], count: 12, maxTokens: 6000,
    request: v => ({ schema: schemaObject({ cards: schemaArray(schemaObject({ front: SCHEMA_STRING, back: SCHEMA_STRING, source: SCHEMA_STRING })) }),
      ask: `Make ${v.count || 12} study flashcards from the sources. Each card tests one fact: the front is a question or a term, the back a short answer of at most two sentences, and source the ref of the source it comes from, such as S1 (an empty string when it spans several).${focusNote(v)}` }),
    clean: value => {
      const cards = studioList(value.cards).filter(c => studioText(c?.front) && studioText(c?.back)).map(c => ({ front: studioText(c.front), back: studioText(c.back), source: studioText(c.source) }));
      if (!cards.length) throw new Error("No cards came back.");
      return { cards };
    },
    title: data => "Flashcards · " + plural(data.cards.length, "card"),
    // practice: a card at a time, the answer on request; "Again" puts a card at the back of the queue, "Got it" takes it out
    show: ({ data: { cards }, ui }, host) => {
      ui.queue ||= cards.map((_, i) => i);
      const draw = refocus => {
        host.textContent = "";
        if (!ui.queue.length) {
          host.append(connEl("p", { className: "hint", role: "status", textContent: `All ${cards.length} cards known${ui.again ? `, ${plural(ui.again, "card")} after another look` : ""}.` }),
            actionButton("Practice again", () => { Object.assign(ui, { queue: cards.map((_, i) => i), again: 0, flipped: false }); draw(true); }, "primary"));
        } else {
          const card = cards[ui.queue[0]], rate = known => () => { ui.flipped = false; if (known) ui.queue.shift(); else { ui.again = (ui.again || 0) + 1; ui.queue.push(ui.queue.shift()); } draw(true); };
          const front = connEl("div", { className: "flash-side markdown" }), back = connEl("div", { className: "flash-side flash-back markdown" });
          renderMarkdown(front, card.front);
          renderMarkdown(back, card.back);
          host.append(connEl("p", { className: "hint", textContent: `${cards.length - ui.queue.length} of ${cards.length} known · ${ui.queue.length} to go` }),
            connEl("div", { className: "flashcard", role: "group", ariaLabel: "Flashcard", ariaLive: "polite" }, connEl("span", { className: "eyebrow", textContent: "Front" }), front, ...(ui.flipped ? [connEl("span", { className: "eyebrow", textContent: "Back" }), back] : [])),
            connEl("div", { className: "row" }, ...(ui.flipped ? [actionButton("Again", rate(false)), actionButton("Got it", rate(true), "primary")] : [actionButton("Show answer", () => { ui.flipped = true; draw(true); }, "primary")])));
        }
        if (refocus) host.querySelector("button.primary")?.focus(); // the button that was pressed is gone
      };
      draw(false);
    },
    markdown: ({ data }) => mdTable([["Front", "Back", "Source"], ...data.cards.map(c => [c.front, c.back, c.source])]),
    merge: values => ({ cards: studioJoin(values, "cards") }),
    exports: output => [["Anki (TSV)", () => ({ text: ankiTsv(output.data.cards, turnReadLines(output)), name: "flashcards-anki.txt" })],
      ["CSV", () => ({ text: toCsv([["Front", "Back", "Source"], ...output.data.cards.map(c => [c.front, c.back, c.source])]), name: "flashcards.csv" })]],
  },
  quiz: {
    label: "Quiz", focus: ["Focus", "a topic or section (optional)"], fields: ["count"], count: 8, maxTokens: 6000,
    request: v => ({ schema: schemaObject({ questions: schemaArray(schemaObject({ question: SCHEMA_STRING, options: schemaArray(SCHEMA_STRING), answer: { type: "integer" }, explanation: SCHEMA_STRING })) }),
      ask: `Write a quiz of ${v.count || 8} multiple-choice questions from the sources, easy ones first. Each has four options, answer is the number (0 to 3) of the right one, and explanation is one or two sentences that say why, ending with the [S1] citation of the passage that supports it. The wrong options must be plausible and clearly wrong according to the sources.${focusNote(v)}` }),
    clean: value => {
      const questions = studioList(value.questions).flatMap(q => {
        // an empty option is left out, and the answer follows its option to its new place
        const kept = studioList(q?.options).map((option, i) => [studioText(option), i]).filter(([option]) => option), answer = kept.findIndex(([, i]) => i === Number(q?.answer));
        return studioText(q?.question) && kept.length >= 2 && answer >= 0 ? [{ question: studioText(q.question), options: kept.map(([option]) => option), answer, explanation: studioText(q.explanation) }] : [];
      });
      if (!questions.length) throw new Error("No questions came back.");
      return { questions };
    },
    title: data => "Quiz · " + plural(data.questions.length, "question"),
    // a question at a time, as a quiz card in an answer is worked (quizRun); an explanation is Markdown, its citation a button
    show: ({ id, data: { questions }, ui }, host) => quizRun(host, questions, ui, "quiz-" + id, (why, text) => { why.classList.add("markdown"); renderMarkdown(why, text); }),
    markdown: ({ data }) => data.questions.map((q, i) => `**${i + 1}. ${q.question}**\n\n${q.options.map((option, n) => `- ${quizLetter(n)}. ${option}`).join("\n")}\n\nAnswer: **${quizLetter(q.answer)}**.` + (q.explanation && " " + q.explanation)).join("\n\n"),
    merge: values => ({ questions: studioJoin(values, "questions") }),
  },
  mindmap: {
    label: "Mind map", focus: ["Focus", "a topic or section (optional)"], fields: [], maxTokens: 3000,
    request: v => ({ schema: schemaObject({ title: SCHEMA_STRING, branches: schemaArray(schemaObject({ label: SCHEMA_STRING, children: schemaArray(schemaObject({ label: SCHEMA_STRING, children: schemaArray(SCHEMA_STRING) })) })) }),
      ask: `Make a mind map of the sources: a title of one to four words, 4 to 7 branches, each with 2 to 4 children, and each child with up to 3 short notes. Every label is one to four plain words.${focusNote(v)}` }),
    clean: value => {
      const branches = studioList(value.branches).filter(b => studioText(b?.label)).map(b => ({ label: studioText(b.label), children: studioList(b.children).filter(c => studioText(c?.label)).map(c => ({ label: studioText(c.label), children: studioList(c.children).map(studioText).filter(Boolean) })) }));
      if (!branches.length) throw new Error("No branches came back.");
      return { title: studioText(value.title), branches };
    },
    title: data => "Mind map" + (data.title ? " · " + data.title : ""),
    // an outline that opens and closes, as a tree card is (visual-tree.js), and Mermaid's drawing in its place at a press; both are kept
    // with the result's practice (studioUi), so a visit to another tab finds the outline as it was left and the drawing drawn
    show: ({ data, ui }, host) => {
      ui.tree ||= visualCardEl(visualRead(JSON.stringify({ type: "tree", title: data.title, items: data.branches.map(b => ({ title: b.label, items: b.children.map(c => ({ title: c.label, items: c.children })) })) })).card, { live: true });
      ui.drawing ||= connEl("div");
      const { tree, drawing } = ui, swap = actionButton("Show as diagram", () => { ui.diagram = !ui.diagram; shown(); });
      const shown = () => {
        swap.setAttribute("aria-pressed", !!ui.diagram);
        tree.hidden = !!ui.diagram;
        drawing.hidden = !ui.diagram;
        if (ui.diagram && !drawing.firstChild) renderMarkdown(drawing, mermaidFence(mindmapCode(data)));
      };
      tree.setAttribute("aria-label", data.title || "Mind map");
      host.append(swap, tree, drawing);
      shown();
    },
    markdown: ({ data }) => mermaidFence(mindmapCode(data)),
  },
  timeline: {
    label: "Timeline", focus: ["Focus", "a period or topic (optional)"], fields: [], maxTokens: 3000,
    request: v => ({ schema: schemaObject({ title: SCHEMA_STRING, events: schemaArray(schemaObject({ when: SCHEMA_STRING, what: SCHEMA_STRING })) }),
      ask: `Build a timeline of the events in the sources, oldest first: a short title, and for each event when it happened (a year, a date or a phase, as the sources write it) and what happened, in one short sentence. Leave out events that have no date.${focusNote(v)}` }),
    clean: value => {
      const events = studioList(value.events).filter(e => studioText(e?.when) && studioText(e?.what)).map(e => ({ when: studioText(e.when), what: studioText(e.what) }));
      if (!events.length) throw new Error("No events came back.");
      return { title: studioText(value.title), events };
    },
    title: data => "Timeline" + (data.title ? " · " + data.title : ""),
    show: ({ data }, host) => renderMarkdown(host, mermaidFence(timelineCode(data))),
    markdown: ({ data }) => mermaidFence(timelineCode(data)),
    merge: values => ({ title: studioText(values[0]?.title), events: whenSorted(studioJoin(values, "events")) }),
  },
  slides: {
    label: "Slides", focus: ["Focus", "the audience or angle (optional)"], fields: [], maxTokens: 5000,
    request: v => ({ schema: schemaObject({ title: SCHEMA_STRING, slides: schemaArray(schemaObject({ title: SCHEMA_STRING, bullets: schemaArray(SCHEMA_STRING), visual: SCHEMA_STRING })) }),
      ask: `Turn the sources into a slide outline: a deck title, then 8 to 12 slides: a title slide, content slides with at most four short bullets (with the [S1] citation where a fact comes from a source), and a closing summary slide. For each slide, visual says what chart, diagram or image would carry it, or is empty.${focusNote(v)}` }),
    clean: value => {
      const slides = studioList(value.slides).filter(s => studioText(s?.title)).map(s => ({ title: studioText(s.title), bullets: studioList(s.bullets).map(studioText).filter(Boolean), visual: studioText(s.visual) }));
      if (!slides.length) throw new Error("No slides came back.");
      return { title: studioText(value.title) || "Slides", slides };
    },
    title: data => "Slides · " + plural(data.slides.length, "slide"),
    show: ({ data }, host) => renderMarkdown(host, slidesMarkdown(data)),
    markdown: ({ data }) => slidesMarkdown(data),
    exports: output => [["Markdown", () => ({ text: [slidesMarkdown(output.data), ...turnReadLines(output)].join("\n\n") + "\n", name: "slides.md" })]],
  },
  table: {
    label: "Table", focus: ["One row for each", "product, person, event…"], fields: ["columns"], maxTokens: 8000,
    request: v => {
      const spec = tableSpec(v.columns);
      return { spec, schema: spec.schema, ask: `Extract data from the sources into a table. The columns, in order: ${spec.columns.map(c => c.note ? `${c.label} (${c.note})` : c.label).join("; ")}. One row for each ${v.focus || "item the sources describe"}. Copy every value exactly as the sources give it, and use an empty string where they do not say.` };
    },
    clean: (value, { spec }) => {
      const cells = extractCells(studioList(value.rows), spec.columns);
      if (cells.length < 2) throw new Error("No rows came back. Try other columns, or say what one row is.");
      return { cells };
    },
    // a header row of a column or more and a row or more, each as long as the header, of text
    restore: data => {
      const cells = data?.cells;
      if (!Array.isArray(cells) || cells.length < 2 || !cells[0]?.length || cells.some(row => !Array.isArray(row) || row.length !== cells[0].length || row.some(cell => typeof cell !== "string"))) throw new Error("Not a table.");
      return { cells };
    },
    title: data => "Table · " + plural(data.cells.length - 1, "row"),
    show: ({ data }, host) => {
      const table = document.createElement("table"), head = table.createTHead().insertRow(), body = table.createTBody();
      for (const label of data.cells[0]) head.append(Object.assign(document.createElement("th"), { textContent: label }));
      for (const row of data.cells.slice(1)) { const tr = body.insertRow(); for (const cell of row) tr.insertCell().textContent = cell; }
      host.append(table);
      enhanceTable(table); // sort, copy, CSV and a chart where the numbers allow one
      // the JSON keys are the column labels; a label another column has already is numbered, as its key in the request is
      const keys = [];
      for (const label of data.cells[0]) { let key = label; for (let n = 2; keys.includes(key); n++) key = `${label} ${n}`; keys.push(key); }
      host.querySelector(".table-tools").append(actionButton("Download JSON", () => downloadBlob(new Blob([JSON.stringify(data.cells.slice(1).map(row => Object.fromEntries(row.map((cell, i) => [keys[i], cell]))), null, 2)], { type: "application/json" }), "table.json")));
    },
    markdown: ({ data }) => mdTable(data.cells),
    merge: values => ({ rows: studioJoin(values, "rows") }),
  },
};

// A quiz a question at a time: pick, check (the right answer and why), next; at the end the score with what was missed, and Try again.
// Studio's quiz and a quiz card in an answer both run here: questions [{ question, options, answer, explanation }], ui the run's state
// (the question on screen, the picks), name the radios' group, and explain(element, text) writes an explanation. After each step focus
// goes to the button that comes next, or to a new question's first option while Check answer waits for a pick, and a status line says
// the result to a screen reader. Nothing of a run is kept.
const quizLetter = n => String.fromCharCode(65 + n);
function quizRun(host, questions, ui, name, explain) {
  ui.picks ||= [];
  ui.i ??= 0;
  const stage = connEl("div", { className: "quiz-run" }), said = connEl("p", { className: "vis-sr", role: "status" });
  const why = (q, intro) => { const el = connEl("div", { className: "quiz-why" }); explain(el, `${intro} ${q.explanation}`.trim()); return el; };
  const draw = refocus => {
    stage.textContent = "";
    if (ui.i >= questions.length) {
      const score = `Score: ${questions.filter((q, i) => ui.picks[i] === q.answer).length} of ${questions.length}`;
      stage.append(connEl("p", { className: "quiz-score", textContent: score }));
      for (const [i, q] of questions.entries()) if (ui.picks[i] !== q.answer) stage.append(connEl("div", { className: "quiz-miss" }, connEl("strong", { textContent: `${i + 1}. ${q.question}` }), connEl("p", { className: "hint", textContent: `Your answer: ${q.options[ui.picks[i]] ?? "none"} · Right answer: ${q.options[q.answer]}` }), why(q, "")));
      stage.append(actionButton("Try again", () => { Object.assign(ui, { i: 0, picks: [], checked: false }); draw(true); }, "primary"));
      said.textContent = refocus ? score : "";
    } else {
      const q = questions[ui.i], picked = ui.picks[ui.i], check = actionButton("Check answer", () => { ui.checked = true; draw(true); }, "primary");
      const verdict = picked === q.answer ? "Correct." : `Not quite. The answer is ${quizLetter(q.answer)}.`, place = `Question ${ui.i + 1} of ${questions.length}`;
      const fieldset = connEl("fieldset", { className: "quiz-q", ariaLabel: `${place}: ${q.question}` }, connEl("legend", { textContent: place }), connEl("p", { className: "quiz-text", textContent: q.question }));
      q.options.forEach((option, n) => {
        const radio = connEl("input", { type: "radio", name, checked: picked === n, disabled: !!ui.checked });
        radio.addEventListener("change", () => { ui.picks[ui.i] = n; check.disabled = false; });
        const mark = ui.checked && n === q.answer ? "✓ Right answer" : ui.checked && n === picked ? "✗ Your answer" : "";
        fieldset.append(connEl("label", { className: "quiz-option" + (ui.checked && n === q.answer ? " right" : ui.checked && n === picked ? " wrong" : "") }, radio, connEl("span", { textContent: option }), ...(mark ? [connEl("strong", { className: "quiz-mark", textContent: mark })] : [])));
      });
      check.disabled = picked === undefined;
      stage.append(fieldset, ...(ui.checked ? [why(q, verdict), actionButton(ui.i + 1 < questions.length ? "Next question" : "See your score", () => { ui.i++; ui.checked = false; draw(true); }, "primary")] : [check]));
      said.textContent = refocus && ui.checked ? verdict : "";
    }
    if (refocus) (stage.querySelector("button.primary:enabled") ?? stage.querySelector("input")).focus(); // the button that was pressed is gone
  };
  host.append(stage, said);
  draw(false);
}

// A quiz in an answer, a card block (visuals.js reads it): in the panel Studio's quiz on its questions, each explanation text whose [S1]
// opens its source; anywhere else (an exported page, print, a card still streaming) each question with its options lettered and its
// answer in a closed disclosure, so the page still tests without script. The reader leaves out a question whose answer names no option;
// one whose answer could name two (two options of its words, or a letter that another option has for its words) is left out here.
const quizQuestions = b => b.items.filter(q => {
  const right = q.options[q.pick].toLowerCase(), letter = /^[a-f]$/.test(right) ? right.charCodeAt(0) - 97 : q.pick;
  return q.options.filter(option => option.toLowerCase() === right).length === 1 && (letter === q.pick || letter >= q.options.length);
}).map(q => ({ question: q.label, options: q.options, answer: q.pick, explanation: q.text }));
VISUAL_BLOCKS.quiz = {
  has: b => quizQuestions(b).length,
  draw: (b, { live }) => {
    const questions = quizQuestions(b), host = footEl("div", live ? "vis-quiz" : "vis-quiz-list"), answer = q => visualJoin(`${quizLetter(q.answer)}. ${q.options[q.answer]}`, q.explanation);
    if (live) quizRun(host, questions, {}, "quiz-" + crypto.randomUUID(), (why, text) => { why.append(footEl("p", "", text)); renderCitations(why); });
    // on paper, where a disclosure prints open, the answers stand together after the questions (visual-blocks.css)
    else host.append(...questions.map((q, n) => visualHold("div", "vis-quiz-q", footEl("p", "vis-row-title", `${n + 1}. ${q.question}`),
      visualHold("ul", "vis-quiz-options", ...q.options.map((option, k) => footEl("li", "", `${quizLetter(k)}. ${option}`))),
      visualHold("details", "vis-q", footEl("summary", "", "Answer"), footEl("p", "", answer(q))))),
    visualHold("div", "vis-quiz-key", footEl("p", "vis-row-title", "Answers"), visualHold("ul", "", ...questions.map((q, n) => footEl("li", "", `${n + 1}. ${answer(q)}`)))));
    return b.title ? visualHold("div", "vis-quiz-titled", footEl("p", "vis-row-title", b.title), host) : host;
  },
  md: b => [b.title && `**${b.title}**`, STUDIO_KINDS.quiz.markdown({ data: { questions: quizQuestions(b) } })].filter(Boolean).join("\n\n"),
};

// workspace.studio: { kind: the one chosen, outputs: [{ id, kind, title, data, mode, truncated, via, read?, values?, parts? }], newest first }.
// read: what its request sent of each source it cut, as an answer's turn.read, with values, what the form asked (focus, count, columns),
// for Make from all of it (parts.js makeInParts); parts: what a result made that way read of each source in parts, as turn.parts. What a
// result is shown with while it is practised (the card on screen, the options picked) is the panel's, and starts again with it: studioUi.
const studioState = () => workspace.studio ||= { kind: "flashcards", outputs: [] };
const studioUis = new WeakMap();
const studioUi = output => studioUis.get(output) || studioUis.set(output, {}).get(output);

function renderStudio() {
  const state = studioState(), kind = STUDIO_KINDS[state.kind];
  for (const button of $("studioKinds").querySelectorAll("[data-kind]")) button.setAttribute("aria-pressed", String(button.dataset.kind === state.kind));
  for (const field of ["columns", "count"]) $("studio" + field[0].toUpperCase() + field.slice(1) + "Label").hidden = !kind.fields.includes(field);
  $("studioCount").placeholder = kind.count || "";
  $("studioFocusText").textContent = kind.focus[0];
  $("studioFocus").placeholder = kind.focus[1];
  $("studioOut").textContent = "";
  for (const output of state.outputs) {
    const own = STUDIO_KINDS[output.kind], body = connEl("div", { className: "studio-body" }), read = turnReadLines(output);
    own.show({ ...output, ui: studioUi(output) }, body);
    // what it was made from where its request cut a source, as under an answer, and the offer to make it from all of the sources in parts:
    // the button says what that costs, and a press with another model selected meanwhile starts nothing and shows the new cost instead
    const offer = answerSources(output).length ? makeOffer(output) : null, more = offer?.label && actionButton(offer.label, () => asRequest(async signal => {
      if (makeOffer(output).label === offer.label && await makeInParts(output, signal, offer.requests)) return;
      renderStudio();
      $("studioStatus").textContent = "Not started: the line under the result's title now says what reading all of it takes.";
    }), "ghost turn-action");
    if (more) more.disabled = !!aborter; // as setBusy leaves it
    $("studioOut").append(connEl("section", { className: "studio-result", role: "region", ariaLabel: output.title }, connEl("h2", { textContent: output.title }),
      connEl("p", { className: "hint" }, `Made by ${output.via ? viaLabel(output.via) : "the model"}. ` + (output.mode === "schema" ? "The server's JSON schema was used." : "This server does not take a JSON schema, so the model was asked for JSON in words.") + (output.truncated ? " The answer was cut off at the length limit; the last items may be missing." : ""),
        ...read.flatMap(line => [connEl("br"), line]), ...(offer?.why ? [connEl("br"), offer.why] : [])),
      ...(more ? [connEl("div", { className: "studio-more" }, more)] : []),
      body, connEl("div", { className: "row studio-actions" },
        ...(own.exports?.(output) ?? []).map(([label, make]) => actionButton(label, () => { const file = make(); downloadBlob(new Blob([file.text], { type: "text/plain;charset=utf-8" }), file.name); })),
        actionButton("Save to notes", button => notePin({ kind: "note", title: `${output.title} · ${workspace.name || workspace.sources[0]?.title || "Studio"}`, md: [own.markdown(output), ...read].join("\n\n") }, button)),
        actionButton("Remove", () => { state.outputs.splice(state.outputs.indexOf(output), 1); renderStudio(); saveConversation(); }))));
  }
}

function bindStudio() {
  for (const [key, kind] of Object.entries(STUDIO_KINDS)) {
    const button = actionButton(kind.label, () => { studioState().kind = key; $("studioStatus").textContent = ""; renderStudio(); }, "studio-kind");
    button.dataset.kind = key;
    $("btnOverview").before(button); // the audio overview (overview.js) is the last of what Studio makes
  }
  $("studioForm").addEventListener("submit", async event => {
    event.preventDefault();
    const state = studioState(), owner = workspace, key = state.kind, kind = STUDIO_KINDS[key];
    if (aborter) { $("studioStatus").textContent = "Wait for the current request to finish, or stop it."; return; }
    // what the form asks, of the fields this kind shows
    const count = Number($("studioCount").value) > 0 ? Math.min(40, Math.floor(Number($("studioCount").value))) || 1 : undefined;
    const values = { focus: $("studioFocus").value.trim(), ...(kind.fields.includes("count") && count && { count }), ...(kind.fields.includes("columns") && { columns: $("studioColumns").value }) };
    let request;
    try { request = kind.request(values); }
    catch (e) { $("studioStatus").textContent = e.message; return; }
    $("studioStatus").textContent = "";
    if (!cfg.endpoint || !cfg.model) { showError("Choose a model before making something."); showView("settings"); return; }
    await asRequest(async signal => {
      // the page being read becomes S1, as the first question would make it, and sources not read yet are read now
      if (!workspace.sources.length) {
        const tab = await currentTab();
        if (!tab || isRestricted(tab.url)) throw new Error("Open a page or add a source first.");
        workspace.id ||= crypto.randomUUID();
        workspace.sources.push({ id: crypto.randomUUID(), ref: "S1", tabId: tab.id, title: tab.title, url: tab.url, kind: "article", text: "", status: "queued" });
      }
      if (!workspace.sources.some(s => s.included !== false)) throw new Error("Include a source first.");
      for (const source of workspace.sources.filter(s => s.included !== false && !["ready", "loaded", "context"].includes(s.status))) {
        signal.throwIfAborted();
        source.status = "reading";
        setPhase("Reading sources…");
        try { await prepareSource(source, signal); source.status = "loaded"; source.error = ""; }
        catch (e) { source.status = signal.aborted ? "stopped" : "error"; source.error = e.message; throw e; }
      }
      conversationSource ||= workspace.sources[0];
      setPhase(`Making ${kind.label.toLowerCase()}…`);
      const held = holdsPrivate(workspace.sources, conversationTurns); // made from private material (llm.js holdsPrivate)
      const { value, mode, truncated, via, read } = await askStructured(request.ask, request.schema, signal, { maxTokens: kind.maxTokens });
      const data = kind.clean(value, request);
      state.outputs.unshift({ id: crypto.randomUUID(), kind: key, title: kind.title(data), data, mode, truncated, via, ...(Object.keys(read).length && { read, values }) });
      if (held) owner.heldPrivate = true;
      if (workspace !== owner) return; // another workspace is on screen now: the result waits in this one
      renderStudio();
      $("studioStatus").textContent = `Made ${state.outputs[0].title}. It is below.`;
      $("studioOut").firstElementChild.scrollIntoView({ block: "start" });
      await saveConversation();
    });
  });
}
