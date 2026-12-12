"use strict";

// ---------- code ----------
// Fenced code gets a language label, wrap and copy controls, highlight.js (loaded on first use) and, once its answer is
// final, a collapsed view past 24 lines. csv and tsv fences become tables with a way back to the source, visual fences cards (visuals.js).
const EXTRA_GRAMMARS = { dockerfile: "dockerfile", docker: "dockerfile", powershell: "powershell", pwsh: "powershell", ps: "powershell", ps1: "powershell", latex: "latex", tex: "latex", nginx: "nginx" };
const COLLAPSE_LINES = 24;

async function highlight(block) {
  const lang = block.dataset.lang, code = block.querySelector("code");
  if (!lang || code.textContent.length > 200000) return;
  block.setAttribute("aria-busy", "true");
  try {
    if (!globalThis.hljs) await loadScript("../../vendor/highlight.min.js");
    if (!hljs.getLanguage(lang) && Object.hasOwn(EXTRA_GRAMMARS, lang)) await loadScript(`../../vendor/languages/${EXTRA_GRAMMARS[lang]}.min.js`);
    if (!hljs.getLanguage(lang)) return;
    code.innerHTML = DOMPurify.sanitize(hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value, { ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"] });
    code.classList.add("hljs");
  } finally { block.removeAttribute("aria-busy"); }
}

// RFC 4180 fields: quotes wrap fields that hold separators or line breaks, and a doubled quote is a literal one
function mountTable(block, separator) {
  const pre = block.querySelector("pre"), text = pre.textContent, rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += c; i++; } else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === separator) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  const data = rows.filter(r => r.some(Boolean));
  if (data.length < 2) return;
  const columns = Math.max(...data.map(r => r.length)), table = document.createElement("table");
  const head = table.createTHead(), body = table.createTBody();
  for (const [i, r] of data.entries()) {
    const tr = (i ? body : head).insertRow();
    for (let c = 0; c < columns; c++) {
      const cell = document.createElement(i ? "td" : "th");
      cell.textContent = r[c] ?? "";
      tr.append(cell);
    }
  }
  block.append(table);
  enhanceTable(table);
  const view = table.closest(".table-block");
  pre.hidden = true;
  block.querySelector(".code-wrap").before(actionButton("Show source", button => {
    const source = pre.hidden;
    pre.hidden = !source;
    view.hidden = source;
    button.textContent = source ? "Show table" : "Show source";
  }, "ghost code-view"));
}

function mountCode(pre) {
  const lang = (pre.dataset.lang || "").toLowerCase(), block = document.createElement("div"), head = document.createElement("div"), label = document.createElement("span");
  block.className = "code-block";
  block.dataset.lang = lang;
  head.className = "code-head";
  label.className = "code-lang";
  label.textContent = lang || "text";
  const wrap = actionButton("Wrap", button => button.setAttribute("aria-pressed", block.classList.toggle("wrap")), "ghost code-wrap");
  wrap.setAttribute("aria-pressed", "false");
  head.append(label, wrap, actionButton("Copy code", button => copyText(pre.querySelector("code")?.textContent ?? pre.textContent, button), "ghost copy-code"));
  replaceBlock(pre, block);
  pre.tabIndex = 0;
  block.append(head, pre);
  if (lang === "csv" || lang === "tsv") mountTable(block, lang === "csv" ? "," : "\t");
  else if (lang === "visual") mountVisual(block);
  else if (lang === "mermaid" && pre.dataset.closed === "1") {
    mountDiagram(block, pre.textContent.trim()).catch(error => {
      const note = document.createElement("p");
      note.className = "diagram-error";
      note.setAttribute("role", "alert");
      note.textContent = "The diagram could not be drawn: " + String(error.message || error).slice(0, 400);
      pre.hidden = false;
      pre.before(note);
    });
  } else highlight(block);
}

function collapse(block) {
  const pre = block.querySelector("pre"), lines = pre.textContent.split("\n").length - 1;
  if (lines <= COLLAPSE_LINES || pre.hidden || block.dataset.collapsible) return;
  block.dataset.collapsible = "1";
  pre.classList.add("collapsed");
  const more = actionButton(`Show all ${lines} lines`, button => {
    const open = !pre.classList.toggle("collapsed");
    button.setAttribute("aria-expanded", open);
    button.textContent = open ? "Show fewer lines" : `Show all ${lines} lines`;
  }, "ghost code-more");
  more.setAttribute("aria-expanded", "false");
  block.append(more);
}

onRendered((el, { final, fresh }) => {
  select(fresh, "pre").forEach(mountCode);
  if (final) el.querySelectorAll(".code-block").forEach(collapse);
});
