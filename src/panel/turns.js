"use strict";

// ---------- answers and the records behind them ----------
// An answer is a summary (its record is the source it summarizes) or the answer to a follow-up question (its record is the turn,
// which the answer element carries as kwTurn): { question, ask, answer, usage, reasoning? }. question is what the thread shows, with the
// names of attached files; ask is what was typed. usage is the last request's { via, fin, input, output, cost }, fin telling how it ended.
// recordOf is null for anything else rendered with renderInto.
const recordOf = el => (el.kwTurn ?? (el === $("sumBody") ? !workspace.multi && conversationSource : workspace.sources.find(s => el.id === "summary-" + s.id))) || null;
const askOf = turn => turn.ask ?? turn.question;
const CONTINUE = "Your previous answer was cut off at the length limit. Continue it exactly where it stopped. Do not repeat anything already written and do not add a preface.";
const continuation = partial => [{ role: "assistant", content: partial }, { role: "user", content: CONTINUE }];
const turnBox = new WeakMap(); // turn -> { box, q, a }: its place in the thread, its question and the element its answer streams into

// One question in the thread, and the element its answer streams into
function appendTurn(turn) {
  const box = document.createElement("div"), q = document.createElement("div"), a = document.createElement("div");
  box.className = "turn"; q.className = "chat-q";
  a.className = "chat-a markdown"; a.kwTurn = turn;
  box.append(q, a);
  $("thread").append(box);
  turnBox.set(turn, { box, q, a });
  drawQuestion(turn);
  return { a };
}

// The question as the thread shows it. A prompt's template, filled in, runs to paragraphs, so a question that came from one shows
// "/trigger · the words typed" (prefs.shown, made when it was sent) with the text that was sent behind a disclosure; the turn keeps that text.
function drawQuestion(turn) {
  const { box, q } = turnBox.get(turn), { shown } = turn.prefs || {}, ask = askOf(turn);
  box.querySelector(".q-prompt")?.remove();
  q.textContent = shown ? "" : turn.question;
  if (!shown) return;
  q.append(footEl("span", "q-trigger", String(shown.label)), (shown.words ? " · " + shown.words : "") + (turn.question.startsWith(ask) ? turn.question.slice(ask.length) : ""));
  const prompt = footEl("details", "q-prompt");
  prompt.append(footEl("summary", "", "Full prompt"), footEl("pre", "", ask));
  q.after(prompt);
}

// The Markdown log of the conversation, which Copy all and Export write: the summaries, then each question with its answer
function syncLog() {
  const { summary } = sourceContext(), head = workspace.multi ? summary : conversationSource?.summary;
  copyLog = [...(head ? [head] : []), ...conversationTurns.flatMap(t => ["**Q: " + t.question + "**", t.answer])];
}

// Records a finished answer to `turn` in the context, the log and the screen
function commitTurn(turn, answer, el) {
  turn.answer = answer;
  if (!conversationTurns.includes(turn)) conversationTurns.push(turn);
  syncLog();
  chatMessages = sourceContext().messages;
  renderInto(el, answer, { final: true });
  refreshFooters();
  $("btnCopy").hidden = $("btnExport").hidden = false;
  suggestFollowUps(el);
}

// ---------- the footer under an answer ----------
const footEl = (tag, className = "", text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
// the summary's too: its suggested questions go once the conversation has a turn
const refreshFooters = () => [$("sumBody"), ...$("thread").querySelectorAll(".chat-a")].forEach(el => answerFooter(el));
// The answer as it was, after a request that was to replace or extend it ended without an answer
const restoreAnswer = (el, text) => { [...el.children].filter(c => c.kwChrome === "start").forEach(c => c.remove()); renderInto(el, text, { final: true }); };

// What an answer read of each source its request sent in part (turn.read, kept by streamFitted: its beginning and the passages that bore
// on the question), what the model read of the rest (source-tools.js), and of each source it was answered from all of, read in parts
// (turn.parts, parts.js): the Read lines of its footer and of the Markdown export. A Studio result keeps both records too (studio.js).
function turnReadLines(turn) {
  const line = (ref, fields) => { const s = workspace.sources.find(s => s.ref === ref), text = s && readLine({ ...s, partsRead: 0, lookedUp: [], ...fields }); return text && `[${ref}] ${text}`; };
  return [...Object.entries(turn.read || {}).map(([ref, read]) => {
    const sent = readStretches(read), passages = sent.length - 1;
    return line(ref, { usedChars: sent[0][1], lookedUp: [...passages ? [plural(passages, "passage") + " on the question"] : [], ...turn.library?.cut?.filter(r => r.ref === ref).map(r => r.label) || [],
      ...turn.whole?.includes(ref) ? ["its summary of all of it"] : []] });
  }), ...Object.entries(turn.parts || {}).map(([ref, p]) => line(ref, { usedChars: p.chars, partsRead: p.parts > 1 ? p.parts : 0 }))].filter(Boolean);
}

// Where an answer came from and what it used, how it ended, and what can be done with it. Three pieces of chrome at the end of the answer
// element: the info lines, the bar the renderer adds (export.js: copy as rich text; other features add their buttons to it, so it is left
// alone), and a row of this conversation's controls. All of it is built again with every render, and by refreshFooters.
function answerFooter(el) {
  el.kwInfo?.remove();
  el.kwActions?.remove();
  el.kwFollowUps?.remove();
  const rec = recordOf(el), turn = el.kwTurn, u = rec?.usage;
  if (!rec || !el.kwMd) return;
  const bar = [...el.children].find(c => c.kwChrome === "end" && /\banswer-tools\b/.test(c.className));
  const info = footEl("div", "answer-info"), actions = footEl("div", "answer-actions");
  info.kwChrome = actions.kwChrome = "end";
  const last = turn && turn === conversationTurns.at(-1), cut = ["length", "stalled"].includes(u?.fin);
  // buttons that change the conversation are off while a request runs (setBusy)
  const act = (label, run, className = "ghost", into = actions) => { const button = actionButton(label, run, className + " turn-action"); button.disabled = !!aborter; into.append(button); };
  const meta = [u?.via && viaLabel(u.via), u && usageSummary(u)].filter(Boolean).join(" · ");
  if (meta) info.append(footEl("div", "answer-meta", meta));
  if (turn?.left) info.append(footEl("div", "answer-meta", `${plural(turn.left, "earlier turn")} left out of this question`)); // budget.js: the window had no room for them
  // what was read: of a summary's source always, of an answer's sources those it read in part
  for (const line of (turn ? turnReadLines(turn) : [readLine(rec)]).filter(Boolean)) info.append(footEl("div", "answer-meta answer-read", line));
  // a summary of a cut source, and the last answer whose request cut one, can be made from all of it read in parts (parts.js), when
  // asked: the button says what that costs, and a press with another model selected meanwhile, or a PDF that turns out longer than
  // counted, starts nothing and shows the new cost instead
  const offerParts = (offer, now, run, what) => offer.why ? info.append(footEl("div", "answer-meta answer-parts", offer.why)) : act(offer.label, () => asRequest(async signal => {
    if (now().label === offer.label && await run(signal, offer.requests)) return;
    answerFooter(el);
    $("stats").textContent = `Not started: the line under the ${what} now says what reading all of it takes.`;
  }), "ghost", info);
  if (!turn && !rec.partsRead && contentNote(rec, rec.usedChars)) offerParts(partsOffer(rec), () => partsOffer(rec), (signal, n) => summarizeInParts(rec, el, signal, n), "summary");
  if (last && answerSources(turn).length) offerParts(answerOffer(answerSources(turn)), () => answerOffer(answerSources(turn)), (signal, n) => answerInParts(turn, el, signal, n), "answer");
  const checks = citeSummary(el);
  if (checks) info.append(checks);
  if (cut) {
    const notice = footEl("div", "answer-cut", u.fin === "length" ? "Stopped at the answer limit." : "Stopped: the model stopped sending data.");
    if (!turn || last) act("Continue", () => continueAnswer(el), "ghost", notice);
    info.append(notice);
  }
  if (turn) actions.append(actionButton("Copy answer", button => copyText(visualMarkdown(turn.answer), button), "ghost icon-copy"));
  if (last) {
    act("Regenerate", regenerateLast, "ghost icon-refresh");
    // the question goes back to the composer, its answer out of the conversation; a prompt that was in the composer goes with its settings
    act("Edit question", () => { $("chatInput").value = workspace.draft = askOf(turn); cmdPrefs = null; resizeComposer(); deleteTurn(turn); $("chatInput").focus(); }, "ghost icon-edit");
  }
  if (turn) act("Delete", button => {
    if (button.dataset.confirm) return deleteTurn(turn);
    button.dataset.confirm = "1"; labelOf(button).textContent = "Confirm delete";
    setTimeout(() => { delete button.dataset.confirm; labelOf(button).textContent = "Delete"; }, 3000);
  }, "ghost danger-text icon-trash");
  if (info.children.length) bar ? bar.before(info) : el.append(info);
  if (actions.children.length) bar ? bar.after(actions) : el.append(actions);
  el.kwInfo = info;
  el.kwActions = actions;
  // the questions suggested under the latest answer (suggestFollowUps); a click asks one
  const suggested = followUps.get(rec);
  if (suggested && (turn ? last : !conversationTurns.length)) {
    const box = el.kwFollowUps = footEl("div", "follow-ups");
    box.kwChrome = "end";
    box.setAttribute("role", "group"); box.setAttribute("aria-label", "Suggested follow-up questions");
    // focus goes to the composer, as after a typed question: the chip goes with the answer it followed
    for (const question of suggested) act(question, () => { $("chatInput").value = question; $("chatInput").focus(); sendFollowUp(); }, "prompt-chip", box);
    el.append(box);
  }
}

// ---------- follow-up questions ----------
// After an answer, three questions the sources can answer next, under it. The request is the answer's own context with the ask in place
// of a question, so a server that caches prompt prefixes (vLLM, llama.cpp) reads little more than the ask. It runs at the model's lowest
// reasoning level, cfg.followUps says for which models, and any request the panel starts stops it (setBusy). The questions are kept in
// memory, not in history, and shown under the latest answer only.
const FOLLOW_UP_ASK = "Suggest three follow-up questions I could ask next: ones the sources supplied can answer and this conversation has not answered yet. " +
  'Write each as I would type it, in the language of the conversation, in at most 14 words. Reply with only JSON in the form {"questions": ["…"]}.';
const FOLLOW_UP_SCHEMA = { type: "object", properties: { questions: { type: "array", items: { type: "string" } } }, required: ["questions"], additionalProperties: false };
const followUps = new WeakMap(); // answer record -> the questions suggested under it
let followUpAborter = null;

async function suggestFollowUps(el) {
  followUpAborter?.abort();
  const rec = recordOf(el), target = cfg.selection, owner = workspace;
  if (followUps.delete(rec) && el.isConnected) answerFooter(el); // the questions of the answer this one replaced (Regenerate keeps the turn)
  if (!rec || !target || cfg.followUps === "off" || (cfg.followUps !== "always" && !modelInfo(target).local) || ["length", "stalled"].includes(rec.usage?.fin)) return;
  const controller = followUpAborter = new AbortController(), info = levelInfo(target), level = info.off ? "off" : info.levels[0] ?? "";
  // private library passages in the conversation keep this request where their answers went
  const localOnly = !!workspace.localOnly || !!workspace.heldPrivate || holdsPrivate(workspace.sources, conversationTurns);
  // a cut source carries the passages of the last question, as that answer's request did
  const { messages } = turnRequest(FOLLOW_UP_ASK, questionChars(FOLLOW_UP_ASK, []), { question: conversationTurns.length ? askOf(conversationTurns.at(-1)) : "" });
  let text = "";
  try {
    for (let schema = !structuredRejected.has(targetKey(target)); ; schema = false) try {
      text = "";
      for await (const d of chatStream({ messages, max_tokens: 400 + reasoningHeadroom(target, { level }) }, controller.signal, { target, localOnly, level, noFallback: true, ...(schema && { responseFormat: FOLLOW_UP_SCHEMA }) })) text += d.c || "";
      break;
    } catch (e) {
      // 400 or 422 is a server that does not take response_format; any other failure leaves the answer without suggestions (fail open)
      if (!schema || controller.signal.aborted || ![400, 422].includes(e.status)) return;
      structuredRejected.add(targetKey(target));
    }
  } finally { if (followUpAborter === controller) followUpAborter = null; }
  if (controller.signal.aborted || workspace !== owner) return;
  let found;
  try { found = jsonRepair(text)?.questions; } catch { return; } // the boundary: text a model wrote; an answer without JSON suggests nothing
  const seen = new Set(conversationTurns.map(t => askOf(t).toLowerCase()));
  const questions = (Array.isArray(found) ? found : []).map(q => String(q).replace(/\s+/g, " ").trim())
    .filter(q => q.length >= 6 && q.length <= 200 && !seen.has(q.toLowerCase()) && seen.add(q.toLowerCase())).slice(0, 3);
  if (!questions.length) return;
  followUps.set(rec, questions);
  if (el.isConnected) answerFooter(el);
}

// An answer is rendered again whenever the panel redraws (a restored conversation, a rebuilt workspace). Its reasoning block goes when
// the render is for another record, and comes back from the record when the conversation kept it.
onRendered((el, { final }) => {
  if (!final) return;
  const rec = recordOf(el);
  let block = [...el.children].find(c => c.kwChrome === "start");
  if (block && block.kwOwner !== rec) { block.remove(); block = null; }
  if (!block && rec?.reasoning) thinkingBlock(el, rec, rec.reasoning);
  answerFooter(el);
});

// ---------- what the footer's buttons do ----------
// Runs task(signal) as the one request in flight: Stop aborts it, the controls are off meanwhile, a failure is shown
async function asRequest(task) {
  const controller = aborter = new AbortController();
  if ($("thread").contains(document.activeElement)) $("out").focus({ preventScroll: true }); // the button that had focus is about to be replaced
  setBusy(true);
  hideError();
  try { await task(controller.signal); }
  catch (e) { if (aborter === controller && e.name !== "AbortError") showError(String(e.message || e)); }
  finally { if (aborter === controller) { aborter = null; setBusy(false); } }
}

// The request that asks `ask` of the sources and the turns so far, carrying on from `partial` when there is one, with source text limited to
// `chars` and the turns to `room` characters (by default what the window leaves them: budget.js conversationFit). `reads` are library
// passages the question already read: sources of this request, though they are switched off for the questions after it. `tool`: the request
// offers read_source, and its `cut` names what that may read (source-tools.js). `question`: what a cut source's passages bear on (the ask).
// `parts`: the sources the answer is made from all of, read in parts (turn.parts, parts.js), go as their notes in place of their text,
// which the request cuts part by part where they need more room than it has, and which its `read` never counts (workspace.js sourceContext).
function turnRequest(ask, chars, { partial = "", prefs = null, room, reads = [], tool = false, question = ask, parts } = {}) {
  const sources = reads.length || parts ? workspace.sources.map(s => parts?.[s.ref] ? { ...s, text: parts[s.ref].notes, readInParts: true, pages: undefined, totalChars: undefined, pagesRead: undefined, totalPages: undefined }
    : reads.includes(s) ? { ...s, included: true } : s) : undefined;
  const history = sourceContext(sources, chars, conversationFit(ask.length + partial.length, reads, room, prefs).left, tool, question);
  return { messages: [...history.messages, { role: "user", content: ask }, ...(partial ? continuation(partial) : [])], max_tokens: answerTokens(prefs?.length), used: history.used, left: history.left, kept: history.kept, read: history.read, whole: history.whole, cut: history.cut };
}

// The answer to a turn's question from the sources and the turns before it, streamed into `el`: what Regenerate and Continue ask. The library
// tools are offered as for a new question, and what they read joins the workspace with the answer. `partial` is the answer so far when
// carrying on. `keep` is the library log of the answer being carried on (or of one made from passages sent up front): its passages go with
// the question as sources of this request, the searches and reads that follow add to its log and to its budget, and a private one keeps the
// request on this machine or network.
async function streamTurn(turn, el, signal, t0, { partial = "", keep } = {}) {
  const reads = libraryReads(keep), ask = askOf(turn), library = { question: ask, turn, files: reads, prior: keep, sources: [] };
  const answer = await streamFitted((chars, room) => {
    const req = turnRequest(ask, chars, { partial, prefs: turn.prefs, room, reads, tool: sourceTool(cfg.selection), parts: turn.parts });
    library.cut = req.cut; // what read_source may read
    return req;
  }, questionChars(ask + partial, reads, turn.prefs), el, signal, setPhase, t0,
    { prefix: partial, thinking: turn.prefs?.thinking, library, ...(reads.some(r => r.private) && { localOnly: true }) });
  workspace.nextRef = (workspace.nextRef || workspace.sources.length) + library.sources.length;
  workspace.sources.push(...library.sources);
  if (turn.private || holdsPrivate(workspace.sources, conversationTurns)) turn.private = workspace.heldPrivate = true; // as for a new question (chat.js sendFollowUp)
  return answer;
}

// Carries a cut-off answer on. The model is shown the answer without its last word, which may be cut in two, and the instruction to
// continue; it writes on from there, and what it writes is joined to what was shown. A turn is taken out of the context for the
// request, which carries it, and put back whatever the outcome; so is its library log, which a failed request may have added to.
async function continueAnswer(el) {
  const rec = recordOf(el), turn = el.kwTurn;
  if (aborter || !rec) return;
  const before = turn ? turn.answer : rec.summary, shown = before.replace(/\S+$/, ""), t0 = Date.now(), log = turn?.library;
  if (turn) conversationTurns.pop();
  await asRequest(async signal => {
    try {
      // a summary made in parts carries on from the notes it was made from (parts.js)
      const joined = turn ? await streamTurn(turn, el, signal, t0, { partial: shown, keep: log }) : await streamFitted(chars => {
        const req = rec.partsRead ? partsRequest(rec, chars) : { ...buildRequest(rec, chars), used: rec.usedChars = Math.min(rec.text.length, chars) };
        return { messages: [...req.messages, ...continuation(shown)], max_tokens: req.max_tokens, used: req.used };
      }, Math.max(MIN_BUDGET, summaryChars(rec) - shown.length), el, signal, setPhase, t0, { prefix: shown });
      if (turn) commitTurn(turn, joined, el);
      // a summary carried on in less room than all of its text is no longer one of all of it (workspace.js summaryCovers)
      else { rec.summary = joined; if (!summaryCovers(rec)) rec.summaryOf = null; syncLog(); chatMessages = sourceContext().messages; renderInto(el, joined, { final: true }); }
      $("stats").textContent = `${joined.length.toLocaleString()} chars · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${answerLabel()}`;
      await saveConversation();
    } catch (e) {
      // Stop or a failure; a request that another workspace replaced leaves that one's conversation alone
      if (aborter?.signal === signal) {
        if (turn) { conversationTurns.push(turn); if (log) turn.library = log; else delete turn.library; }
        restoreAnswer(el, before);
      }
      throw e;
    }
  });
}

// Asks the last question again with the same sources and turns before it, and replaces its answer. The model searches the library and
// reads cut sources again, as for a new question; only passages that were sent up front (no searches in its log) are sent again.
async function regenerateLast() {
  const turn = conversationTurns.at(-1);
  if (aborter || !turn) return;
  const { a } = turnBox.get(turn), before = turn.answer, t0 = Date.now(), log = turn.library, keep = log?.searches.length || !log?.refs.length ? undefined : log.cut ? libtoolsLog(libraryReads(log)) : log;
  conversationTurns.pop();
  if (!keep) delete turn.library;
  await asRequest(async signal => {
    try {
      commitTurn(turn, await streamTurn(turn, a, signal, t0, { keep }), a);
      $("stats").textContent = `${turn.answer.length.toLocaleString()} chars · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${answerLabel()}`;
      await saveConversation();
    } catch (e) {
      if (aborter?.signal === signal) { // as in continueAnswer
        conversationTurns.push(turn);
        if (log) turn.library = log; else delete turn.library;
        restoreAnswer(a, before);
      }
      throw e;
    }
  });
}

// Takes a turn out of the context, the log and the screen. The sources it brought stay.
function deleteTurn(turn) {
  const i = conversationTurns.indexOf(turn);
  if (i < 0 || aborter) return;
  conversationTurns.splice(i, 1);
  if (turnBox.get(turn).box.contains(document.activeElement)) $("out").focus({ preventScroll: true });
  turnBox.get(turn).box.remove();
  syncLog();
  chatMessages = sourceContext().messages;
  $("btnCopy").hidden = $("btnExport").hidden = !copyLog.length;
  refreshFooters();
  updateContextInfo();
  saveConversation();
}

$("keepReasoning").addEventListener("change", () => saveCfg({ keepReasoning: $("keepReasoning").checked }));
