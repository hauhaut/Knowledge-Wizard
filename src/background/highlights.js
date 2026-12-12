"use strict";

// Highlights on a page. A highlight is a W3C TextQuoteSelector (the quote, and the text just before and after it) for an address;
// this finds the quote again in the page's text and marks it, across inline elements. The background script registers this file for
// the addresses that have highlights and injects it when one is made. Function declarations and var only, so that injecting the
// file into a page that already has it does not throw. Names start with hl.

// The page's text as one string, with the text nodes it is made of and where each starts. A quote is anchored in this string and
// found again in it.
function hlStream() {
  const nodes = [], starts = [];
  let text = "";
  if (document.body) for (const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); walker.nextNode();) {
    if (walker.currentNode.parentElement.closest("script, style, noscript, template, textarea")) continue;
    nodes.push(walker.currentNode); starts.push(text.length); text += walker.currentNode.data;
  }
  return { nodes, starts, text };
}

// Where a boundary point of a range falls in the stream, or -1
function hlOffset(stream, node, offset) {
  if (node.nodeType === Node.TEXT_NODE) { const i = stream.nodes.indexOf(node); return i < 0 ? -1 : stream.starts[i] + offset; }
  const probe = document.createRange(); // an element boundary: the first text node that starts at or after it
  probe.setStart(node, offset); probe.collapse(true);
  const i = stream.nodes.findIndex(n => probe.comparePoint(n, 0) >= 0);
  return i < 0 ? stream.text.length : stream.starts[i];
}

// What is selected, as { selector, url, title }; null when nothing is selected or the page has no text to anchor in (a PDF viewer)
function hlCapture() {
  const selection = getSelection();
  if (!document.body || document.contentType === "application/pdf" || !selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0), stream = hlStream();
  let start = hlOffset(stream, range.startContainer, range.startOffset), end = hlOffset(stream, range.endContainer, range.endOffset);
  if (start < 0 || end < 0) return null;
  while (start < end && /\s/.test(stream.text[start])) start++;
  while (end > start && /\s/.test(stream.text[end - 1])) end--;
  if (end <= start || end - start > 5000) return null;
  return { selector: { type: "TextQuoteSelector", exact: stream.text.slice(start, end), prefix: stream.text.slice(Math.max(0, start - 32), start), suffix: stream.text.slice(end, end + 32) }, url: location.href.split("#")[0], title: document.title };
}

// Marks a highlight; false when the page does not hold its quote (yet). The quote is the occurrence whose surroundings match the
// selector best, tolerant of other white space; it is marked with one <mark> for the part in each text node, so that it can cross
// inline elements.
function hlApply(highlight) {
  if (document.querySelector(`mark[data-kw-highlight="${highlight.id}"]`)) return true;
  const { exact, prefix, suffix } = highlight.selector, stream = hlStream(), flat = s => s.replace(/\s+/g, " ");
  const pattern = new RegExp(exact.trim().split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "g");
  let best = null, score = -1;
  for (const m of stream.text.matchAll(pattern)) {
    const end = m.index + m[0].length;
    const found = (flat(stream.text.slice(Math.max(0, m.index - prefix.length - 8), m.index)).endsWith(flat(prefix)) ? 2 : 0) + (flat(stream.text.slice(end, end + suffix.length + 8)).startsWith(flat(suffix)) ? 1 : 0);
    if (found > score) { score = found; best = { start: m.index, end }; if (found === 3) break; }
  }
  if (!best) return false;
  stream.nodes.forEach((node, i) => {
    const from = Math.max(best.start, stream.starts[i]) - stream.starts[i], to = Math.min(best.end, stream.starts[i] + node.length) - stream.starts[i];
    if (to <= from) return;
    if (to < node.length) node.splitText(to);
    const piece = from > 0 ? node.splitText(from) : node, mark = document.createElement("mark");
    mark.className = "kw-highlight"; mark.dataset.kwHighlight = highlight.id;
    mark.style.background = "#f3df91"; mark.style.color = "#24362f"; // a page's own styles must not make it unreadable
    piece.replaceWith(mark);
    mark.append(piece);
  });
  return true;
}

function hlRemove(id) {
  for (const mark of document.querySelectorAll(`mark[data-kw-highlight="${id}"]`)) {
    const parent = mark.parentNode;
    mark.replaceWith(...mark.childNodes);
    parent.normalize();
  }
}

// Marks the highlights saved for this address. A page that fills itself in later gets a little time: the ones not found yet are
// tried again as it changes.
async function hlBoot() {
  const saved = await chrome.runtime.sendMessage({ cmd: "kwHighlights", url: location.href.split("#")[0] }).catch(() => []);
  let waiting = (saved || []).filter(highlight => !hlApply(highlight)), timer;
  if (!waiting.length) return;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => { waiting = waiting.filter(highlight => !hlApply(highlight)); if (!waiting.length) observer.disconnect(); }, 400);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  setTimeout(() => observer.disconnect(), 15000);
}

if (!globalThis.kwHighlightsLoaded) {
  globalThis.kwHighlightsLoaded = true;
  chrome.runtime.onMessage.addListener(message => {
    if (message?.cmd === "kwApplyHighlight") hlApply(message.highlight);
    if (message?.cmd === "kwRemoveHighlight") hlRemove(message.id);
  });
  hlBoot();
}
