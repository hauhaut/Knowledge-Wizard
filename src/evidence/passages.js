"use strict";

// Where a quote or a statement stands in a source, and the words and figures a source holds: what citation checks (checks.js) and
// the evidence view (evidence.js) look things up with.

// Markdown the extractor writes around words: emphasis, code and escapes, link and image syntax, footnote references. A link's address
// is read on its line up to the next bracket and for at most 2,000 characters, so each character of a source is read for one link at most.
const MD_MARKS = /\[\^[^\]\s]{1,20}\]|[*_~`\\]|!?\[|\](?:\((?:[^)"\\\n\]]|\\[^\n\]]|"(?:[^"\\\n\]]|\\[^\n\]])*"){0,2000}\))?/.source;
// What may sit inside or between the words of the source: those marks and the page's own footnote markers like [12]
const MD_GAP = /\[[^\]\n]{1,40}\]/.source + "|" + MD_MARKS;
const stripMarkdownMarks = text => text.replace(new RegExp(`(?:${MD_MARKS})+`, "g"), "");

// Regex source for a quote: its words in order (those of its first `chars` characters, one word at least), however the source marks them up
// or breaks the lines between them (a list number has at most nine digits)
function quotePattern(text, chars = Infinity) {
  const words = stripMarkdownMarks(text).trim().split(/\s+/u).filter(Boolean);
  let length = -1;
  const end = words.findIndex(word => (length += word.length + 1) > chars);
  return words.slice(0, end < 0 ? words.length : Math.max(1, end)).map(word => [...word].map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(`(?:${MD_GAP})*`)).join(`(?:\\s|[>|#+-]|\\d{1,9}\\.|${MD_GAP})+`);
}

// The words of `text` from `at` on, as the rest of a long quote is compared with the source: letters and digits (a figure with its points
// and commas), read past the marks around and inside them. A list number ("3." before a space) and the words of a footnote marker in
// brackets ([12], [citation needed], not a link's words) are optional: the source may have them where a quote leaves them out.
function* followingWords(text, at) {
  const marker = String.raw`\[(?=[^\]\n]{1,40}\](?!\())`;
  const token = new RegExp(`(${marker})|((?:(?!${marker})(?:${MD_MARKS}))+)|(\\d{1,9})\\.(?=\\s)|([\\p{L}\\p{N}]+(?:[.,][\\p{L}\\p{N}]+)*)`, "gu");
  let word = null, end = -1, aside = false;
  token.lastIndex = at;
  for (let m; (m = token.exec(text));) {
    if (m[1]) { aside = true; continue; }
    if (m[2]) { if (m.index === end) end += m[0].length; if (m[2].includes("]")) aside = false; continue; }
    // marks inside a word leave it one word
    if (word && m[4] && m.index === end && word.optional === aside) { word.text += m[4].toLowerCase(); end = word.end = token.lastIndex; continue; }
    if (word) yield word;
    word = { text: (m[3] || m[4]).toLowerCase(), optional: aside || !!m[3], end: token.lastIndex };
    end = word.end;
  }
  if (word) yield word;
}

// The words of a quote or statement that carry content: three letters or more, or a digit, and not one of the commonest words
const PASSAGE_STOP = new Set("the and that this with from for are was were have has had its their they which these those about into than then also not but can will would should could".split(" "));
const PASSAGE_WORD = /[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*/gu;
// thousands parted by a comma or a narrow space are one word: "250,000" is the 250000 of the source
const passageWords = text => text.toLowerCase().replace(/(\d)[,\u00a0\u2009\u202f](?=\d{3}(?!\d))/g, "$1").match(PASSAGE_WORD) || [];
const passageTerms = query => [...new Set(passageWords(query))].filter(word => (word.length > 2 || /\d/.test(word)) && !PASSAGE_STOP.has(word));

// A search compares the words of a quote at every place of the source where they start to match: a quote of 200 words against a million
// characters that repeat its opening held the panel for seconds, and one of a thousand made a pattern the browser refuses to build. So the
// words of a quote's first OPENING_CHARS characters find the places, its first QUERY_CHARS characters (cut between words) are compared at
// the first OPENING_PLACES of them, and where they match, the words of the rest with the words that follow, FOLLOWING_WORDS in all. A
// quote whose opening is in the source and its rest is not is a related passage.
const QUERY_CHARS = 300, OPENING_CHARS = 60, OPENING_PLACES = 20000, FOLLOWING_WORDS = 200000;
function findPassage(text, query) {
  query = query.trim();
  // one word longer than QUERY_CHARS is cut inside, but not inside a character
  let cut = query.length > QUERY_CHARS ? query.slice(0, QUERY_CHARS + 1).search(/\s\S*$/) : query.length;
  if (cut < 1) cut = QUERY_CHARS - /[\uD800-\uDBFF]/.test(query[QUERY_CHARS - 1]);
  const pattern = quotePattern(query.slice(0, cut)), rest = [...followingWords(query.slice(cut), 0)].map(word => word.text);
  if (!pattern) return null;
  let exact = null, head = null, budget = FOLLOWING_WORDS;
  try {
    const opening = new RegExp(quotePattern(query.slice(0, cut), OPENING_CHARS), "giu"), whole = new RegExp(pattern, "iuy");
    for (let places = 0, at; !exact && budget > 0 && places < OPENING_PLACES && (at = opening.exec(text)); places++) {
      whole.lastIndex = at.index;
      const start = whole.exec(text);
      opening.lastIndex = at.index + 1;
      if (!start) continue;
      head ??= start;
      let next = 0, end = whole.lastIndex;
      if (rest.length) for (const word of followingWords(text, end)) {
        if (--budget < 0) break;
        if (word.text === rest[next]) { end = word.end; if (++next === rest.length) break; } else if (!word.optional) break;
      }
      if (next === rest.length) exact = { at: start.index, length: end - start.index };
    }
  } catch { return null; } // a pattern the browser cannot build or run finds nothing
  if (exact) return { ...exact, related: false };
  if (head) return { at: head.index, length: head[0].length, related: true };
  const terms = passageTerms(query);
  if (terms.length < 2) return null;
  let best = null, score = 0;
  for (const line of text.matchAll(/[^\n]+/g)) for (let offset = 0; offset < line[0].length; offset += 600) {
    const chunk = line[0].slice(offset, offset + 900), words = new Set(passageWords(chunk));
    const hits = terms.filter(word => words.has(word)), value = hits.reduce((sum, word) => sum + (/\d/.test(word) ? 2 : 1), 0);
    if (hits.length >= Math.min(3, terms.length) && hits.length >= terms.length * .3 && value > score) {
      score = value; best = { at: line.index + offset, length: chunk.length, related: true };
    }
  }
  return best;
}

// Figures as a statement or a source writes them: 41,200 and 41200 are one figure, as are 1,5, 1.5 and 1.50. A figure is not part of
// a name such as S3, GPT-4 or v1.2.
const FIGURE = /(?<![\p{L}\p{N}][.-]?)\d+(?:[.,]\d+)*/gu;
const figureKey = text => {
  const key = text.replace(/,(?=\d{3}(?!\d))/g, "").replace(/,/g, ".");
  let end = key.length;
  if (key.includes(".")) while (key[end - 1] === "0") end--; // zeros after the point, counted back, as a figure of 40,000 of them is read
  return key.slice(0, end).replace(/\.$/, "");
};
// 1.200 is 1200 where a dot parts the thousands (German, Dutch, Italian…) and 1.2 elsewhere: a figure held either way is held
const figureKeys = text => /^\d{1,3}(?:\.\d{3})+$/.test(text) ? [figureKey(text), text.replace(/\./g, "")] : [figureKey(text)];
const NUMBER_WORDS = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
// the words of a statement or a source as the library indexes them (library.js libraryTerm: no endings, accents or stop words), so
// "measured" meets "measures"
const checkTerms = text => passageWords(text).map(libraryTerm).filter(Boolean);
const sourceTerms = new Map(); // per source, part and what was sent of it (evidence.js sentOf): { text, words, figures }, the words and figures that text holds
// Reads them a piece of TERMS_PIECE characters at a time and yields after each, so a caller can pause between them. A piece ends at a
// space before a character that is not a digit: no word or figure ("250 000" included) runs across it. The space is looked for in the
// next TERMS_SEEK characters, then any space, and text that has none there (Chinese, Japanese, a long code) is cut where they end.
const TERMS_PIECE = 200000, TERMS_SEEK = 1000;
function* readTerms(source, page, sent) {
  const key = source.id + "|" + JSON.stringify(page) + "|" + (sent || ""), text = quoteText(source, page, sent) || "";
  if (sourceTerms.get(key)?.text === text) return;
  const figures = new Set(), words = new Set();
  for (let at = 0; at < text.length; yield) {
    const after = text.slice(at + TERMS_PIECE, at + TERMS_PIECE + TERMS_SEEK), space = after.search(/\s(?=[^\s\d])/), any = space < 0 ? after.search(/\s/) : space;
    const end = Math.min(text.length, at + TERMS_PIECE + (any < 0 ? TERMS_SEEK : any + 1)), piece = text.slice(at, end);
    // "250 000" is one figure where a space parts the thousands, and its parts stay figures too
    for (const variant of [piece, piece.replace(/(\d)[ \u00a0\u2009\u202f](?=\d{3}(?!\d))/g, "$1")]) for (const m of variant.matchAll(FIGURE)) figureKeys(m[0]).forEach(key => figures.add(key));
    for (const m of piece.toLowerCase().matchAll(/\p{L}+/gu)) { const n = NUMBER_WORDS.indexOf(m[0]); if (n >= 0) figures.add(String(n)); }
    checkTerms(piece).forEach(word => words.add(word));
    at = end;
  }
  sourceTerms.set(key, { text, words, figures });
}
function termsOf(source, page, sent) {
  for (const _ of readTerms(source, page, sent));
  return sourceTerms.get(source.id + "|" + JSON.stringify(page) + "|" + (sent || ""));
}
