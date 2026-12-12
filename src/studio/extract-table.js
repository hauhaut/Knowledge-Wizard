"use strict";

// ---------- structured output, and extraction to a table ----------
// A model's answer as JSON in the shape of a schema. The request carries the schema (opts.responseFormat, which the adapters send as
// the provider's JSON schema format), and the instruction names it too, since a server may take the parameter and ignore it. A server
// that refuses the parameter (a 400 or 422) is asked again with the instruction alone, and remembered for that model. Whatever comes
// back is read leniently by jsonRepair. Studio's generators and its table extraction both ask through askStructured.
const structuredRejected = new Set(); // targets whose server refused responseFormat

// The first JSON value in text, as far as it can be read: a code fence or prose around it is skipped, a comma before a closing bracket is
// ignored, and a value that was cut off (the length limit) is closed after its last whole entry, the entry that was unfinished left out.
// Text that is JSON as it stands is read at once. Otherwise each of the first JSON_STARTS brackets is tried as the start, in one pass
// over the text apiece, so text with thousands of brackets costs a bounded number of passes (8 KB of them had taken 37 s). where.at
// is set to the bracket the value read started at, for a caller that asks: past the text's first bracket, the value is what follows
// or lies inside something that was not JSON.
const JSON_STARTS = 64;
function jsonRepair(text, where) {
  try { return JSON.parse(text); } catch { /* not JSON as it stands: read it bracket by bracket below */ }
  let failure = "";
  for (let at = text.search(/[{[]/), tries = 0; at >= 0 && tries < JSON_STARTS; tries++) {
    // out is the value so far, one character per entry. closers[0..depth) are what the open brackets need; a closing bracket only lowers
    // depth, so the entries stay where they were. cut is the last place the value may stop: [its length in out, the brackets open there].
    // Nothing is pushed after the last cut (a push makes a new one), so its closers are still in place at the end.
    const out = [], closers = [];
    let depth = 0, string = false, done = false, cut = null;
    for (let i = at; i < text.length && !done; i++) {
      const c = text[i];
      if (string) { out.push(c); if (c === "\\") out.push(text[++i] ?? ""); else if (c === '"') string = false; continue; }
      if (c === "}" || c === "]") { while (/\s/.test(out.at(-1))) out.pop(); if (out.at(-1) === ",") out.pop(); }
      if (c === '"') string = true;
      else if (c === "{" || c === "[") closers[depth++] = c === "{" ? "}" : "]";
      else if (c === "}" || c === "]") done = !--depth;
      else if (c === "," && depth) cut = [out.length, depth];
      out.push(c);
      if (c === "{" || c === "[") cut = [out.length, depth];
    }
    // a value that stops after a quote or a closing bracket is whole (a number may be cut in the middle, so it is not trusted); else the last cut
    const close = n => closers.slice(0, n).reverse().join(""), whole = out.join("");
    const candidates = done ? [whole] : [...(!string && /["}\]]$/.test(whole.trimEnd()) ? [whole + close(depth)] : []), ...(cut ? [out.slice(0, cut[0]).join("") + close(cut[1])] : [])];
    for (const candidate of candidates) try { const value = JSON.parse(candidate); if (where) where.at = at; return value; } catch (e) { failure = e.message; } // not JSON: a { or [ further on may start it
    const next = text.slice(at + 1).search(/[{[]/);
    at = next < 0 ? -1 : at + 1 + next;
  }
  throw new Error("The model did not answer with JSON" + (failure ? ` (${failure})` : "."));
}

// Schemas in the strict form OpenAI's structured outputs want: every property required, none besides them, an object at the root
const schemaObject = properties => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const schemaArray = items => ({ type: "array", items });
const SCHEMA_STRING = { type: "string" };

// The columns typed one per line as "Label" or "Label: what to put there", with a key for each and the schema that asks for them
function tableSpec(text) {
  const keys = new Set(), columns = text.split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    const [label, ...note] = line.split(":"), base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "column";
    let key = base;
    for (let n = 2; keys.has(key); n++) key = base + "_" + n;
    keys.add(key);
    return { key, label: label.trim(), note: note.join(":").trim() };
  });
  if (!columns.length) throw new Error("Name at least one column.");
  if (columns.length > 12) throw new Error("A table has at most 12 columns.");
  return { columns, schema: schemaObject({ rows: schemaArray(schemaObject(Object.fromEntries(columns.map(c => [c.key, { type: "string", description: c.note ? `${c.label}: ${c.note}` : c.label }])))) }) };
}

// The header row, then one row of text per object the model gave, in the columns' order; what is not an object and a row with
// nothing in it (the stump of an answer that was cut off) are dropped
const extractCells = (rows, columns) => [columns.map(c => c.label), ...rows.filter(r => r && typeof r === "object").map(r => columns.map(c => String(r[c.key] ?? ""))).filter(cells => cells.some(Boolean))];

// Asks for JSON in the shape of schema about this workspace's sources (and the conversation so far) and returns
// { value, mode, truncated, via, read, used }: via says which model answered, mode is "schema" when the server took responseFormat and
// "instructed" when the words alone asked, and read what the request sent of each source it cut (budget.js, as turn.read).
// Nothing here needs deep reasoning, so thinking is off where the model can be asked to, else at its lowest level (GLM-5.3 cannot be
// switched off, and at its default level a table of six rows takes a minute). A Studio result made from all of the sources (parts.js
// makeInParts) asks the model `target` it was pressed for, about one `part` of a source alone (used: the characters of the source it
// carried), or about what the parts gave, which `parts` puts in place of the sources' text. The request leaves room in the window for
// its own answer and level, not for the chat's Length and level.
async function askStructured(ask, schema, signal, { maxTokens = 4000, target = cfg.selection, part, parts, onPhase = setPhase } = {}) {
  const info = levelInfo(target), level = info.off ? "off" : info.levels.includes("low") ? "low" : ""; // for every attempt
  const key = targetKey(target), instruction = `${ask}\n\nReply with only JSON that matches this schema, with no code fence and no other text:\n${JSON.stringify(schema)}`, prefs = { answer: maxTokens, level };
  let mode = structuredRejected.has(key) ? "instructed" : "schema", cut;
  for (;;) {
    let usage, read, used;
    try {
      // a source cut to fit goes as its beginning alone: Studio's asks are instructions about the sources, not questions for passages to bear on
      const build = part ? chars => { const req = partRequest(part, chars, instruction, maxTokens); used = req.used; return req; }
        : (chars, room) => { const req = turnRequest(instruction, chars, { room, question: "", parts, prefs }); read = req.read; return { ...req, max_tokens: maxTokens }; };
      const text = await streamFitted(build, part ? part.text.length : questionChars(instruction, [], prefs), document.createElement("div"), signal, onPhase, Date.now(), { target, level, onUsage: u => { usage = u; }, ...(mode === "schema" && { responseFormat: schema }) });
      // every schema asks for an object: null, a number or a string is JSON and no answer
      const value = jsonRepair(text);
      if (!value || typeof value !== "object") throw new Error("The model did not answer with a JSON object.");
      const answer = { value, mode, truncated: usage?.fin === "length", via: usage?.via, read, used };
      // Reasoning at the lowest level now and then runs past its headroom and cuts the answer off: on glm-5.4 a quiz of 30 came back
      // with 13 questions in 14,000 tokens, where two other runs wrote 31 and 29 in under 4,000. Such an answer is asked once more, as a
      // chat answer cut off can be continued; the second answer is kept, cut off or not, and the first when asking again fails. A part or
      // the merge of Make from all of it is not: its button said how many requests the run takes, and its result says it was cut off.
      if (!answer.truncated || cut || part || parts) return answer;
      cut = answer;
      onPhase("The answer was cut off at the length limit: asking once more…");
    } catch (e) {
      if (cut && !signal.aborted) return cut;
      // 400 and 422 are what servers answer to a parameter they do not know; a context overflow is for streamFitted to shrink
      if (mode !== "schema" || ![400, 422].includes(e.status) || e.overflow) throw e;
      structuredRejected.add(key);
      mode = "instructed";
    }
  }
}
