"use strict";

// ---------- visual cards ----------
// A closed ```visual fence holds one JSON object that the answer shows as a card, { title, subtitle, aside, blocks: [{ type, ... }] },
// in the shape VISUAL_GUIDANCE gives the model. visualRead() takes the fence leniently (jsonRepair), checks every block against
// VISUAL_BLOCKS (visual-blocks.js and the files that register a type after it) and cuts counts and lengths to size; each type then
// draws itself from that data alone, every string set as text. Icons are names from VISUAL_ICONS (Lucide, vendor/lucide) drawn as CSS
// masks and a bar's length, a marker's place and a ring's fill are classes of a whole percent (visualStyle). A chart may be SVG that KW
// draws from the numbers it read: its elements and attributes are the drawing code's own, every coordinate a number KW worked out, and a
// model's string appears in it only as the text of a text element, never in an attribute. So a card holds no markup, style, class or
// address from the model. A fence that does not read as a card stays code with a note saying why; while one streams, the blocks that
// read so far stand above a skeleton. visualMarkdown() (visual-markdown.js) writes the cards of a text as Markdown for the exports and the vault; a card on
// screen keeps its own in data-markdown, which a rich text copy carries in its place.
const VISUAL_ICONS = ["check", "x", "circle-check", "circle-x", "circle-alert", "triangle-alert", "info", "circle-help", "circle-minus", "clock", "cpu", "memory-stick",
  "microchip", "server", "database", "cloud", "globe", "network", "monitor", "code", "terminal", "git-branch", "package", "layers",
  "bug", "lock", "shield-check", "settings", "wrench", "zap", "gauge", "search", "flask-conical", "book-open", "file-text", "lightbulb",
  "brain", "archive", "users", "user", "building-2", "dollar-sign", "target", "flag", "trophy", "rocket", "calendar", "scale",
  "trending-up", "trending-down", "chart-column", "thumbs-up", "thumbs-down", "star", "arrow-down", "arrow-right", "smartphone", "activity", "sun", "wind",
  "waves", "flame", "leaf", "droplets", "euro", "coins", "banknote", "wallet", "landmark", "library", "school", "syringe",
  "camera", "bell", "phone", "radio", "funnel", "handshake", "crown", "feather", "download", "upload", "pause", "play",
  "refresh-cw", "volume-2", "circle-play", "circle-pause", "house", "heart", "mail", "map-pin", "truck", "shopping-cart", "graduation-cap", "stethoscope",
  "pill", "factory", "plane", "car", "key", "link", "eye", "message-circle", "pencil", "list-checks", "clipboard-list", "timer",
  "hourglass", "battery", "wifi", "thermometer", "briefcase", "gavel", "percent", "award", "heart-pulse", "tree-pine", "sprout", "recycle",
  "ship", "train-front", "bus", "bike", "fuel", "plug", "sun-moon", "moon", "snowflake", "cloud-rain", "mountain", "map",
  "compass", "newspaper", "megaphone", "mic", "video", "image", "music", "film", "gamepad-2", "utensils", "coffee", "shirt",
  "baby", "dna", "atom", "microscope", "telescope", "calculator", "ruler", "hammer", "scissors", "printer", "hard-drive", "router",
  "satellite-dish", "radar", "bot", "sparkles", "fingerprint", "key-round", "shield", "shield-alert", "eye-off", "ban", "circle-dot", "circle",
  "square", "triangle", "hexagon", "quote", "plus", "minus", "square-check", "repeat", "arrow-up", "arrow-left", "chevron-right", "external-link",
  "sunrise", "receipt", "ticket", "credit-card", "split", "history", "hash", "tag", "folder", "bookmark", "git-commit-horizontal",
  "calendar-off", "calendar-x", "calendar-clock", "phone-off", "search-x", "message-square", "mail-warning", "cloud-fog", "message-square-warning"];
// Lucide's earlier names for some of them, which models trained before the renames still write, and plain words models reach for
const VISUAL_ALIASES = { "alert-triangle": "triangle-alert", "alert-circle": "circle-alert", "check-circle": "circle-check", "check-circle-2": "circle-check", "x-circle": "circle-x", "help-circle": "circle-help",
  "minus-circle": "circle-minus", "bar-chart": "chart-column", "bar-chart-2": "chart-column", "bar-chart-3": "chart-column", cog: "settings", "play-circle": "circle-play",
  "pause-circle": "circle-pause", home: "house", filter: "funnel", refresh: "refresh-cw", "refresh-ccw": "refresh-cw", edit: "pencil",
  train: "train-front", tree: "tree-pine", "phone-call": "phone", volume: "volume-2", message: "message-circle", location: "map-pin",
  email: "mail", bank: "landmark", money: "banknote", cash: "banknote", fire: "flame", water: "droplets",
  bolt: "zap", lightning: "zap", robot: "bot", warning: "triangle-alert", warn: "triangle-alert", error: "circle-x",
  success: "circle-check", question: "circle-help", gear: "settings", team: "users", people: "users", document: "file-text",
  file: "file-text", book: "book-open", idea: "lightbulb", time: "clock", chart: "chart-column", building: "building-2",
  security: "shield-check", speed: "gauge", "git-commit": "git-commit-horizontal", commit: "git-commit-horizontal", "square-stack": "layers", stack: "layers",
  trees: "tree-pine", label: "tag", pen: "pencil", "circle-slash": "ban", "messages-square": "message-square", git: "git-branch", clipboard: "clipboard-list",
  // every other name under which lucide-static 1.85.0 ships the same drawing as an icon of the set (its files compared without their class)
  "building-complex": "building-2", "check-square-2": "square-check", "circle-exclamation-point": "circle-alert", "circle-question-mark": "circle-help", "clock-4": "clock",
  "eighth-notes": "music", "fingerprint-pattern": "fingerprint", "fork-knife": "utensils", "layers-3": "layers", "mail-alert": "mail-warning",
  "mail-exclamation-point": "mail-warning", "message-square-alert": "message-square-warning", "message-square-exclamation-point": "message-square-warning", "person-cycling": "bike", "rotate-ccw-clock": "history",
  "shield-exclamation-point": "shield-alert", "stars": "sparkles", "triangle-exclamation-point": "triangle-alert", "waves-horizontal": "waves" };
const VISUAL_FRAMES = ["circle", "square", "triangle", "hexagon", "octagon", "pentagon", "diamond", "badge"]; // in a Lucide name these frame what it is about ("circle-user", "badge-check")
// a state's icon, tone, the word read out with it and its mark in Markdown; a matrix cell may say yes, no, partial, true or false instead
const VISUAL_STATES = { pass: ["circle-check", "good", "passed", "✓"], fail: ["circle-x", "bad", "failed", "✗"], warn: ["triangle-alert", "warn", "warning", "⚠"],
  wait: ["clock", "neutral", "waiting", "○"], info: ["info", "info", "note", "ℹ"], skip: ["circle-minus", "neutral", "skipped", "–"] };
const VISUAL_SAYS = { yes: "pass", true: "pass", no: "fail", false: "fail", partial: "warn" };
const VISUAL_TONES = ["good", "bad", "warn", "info", "neutral"];
const VISUAL_TONE_STATE = { good: "pass", bad: "fail", warn: "warn", info: "info" }; // a toned event shows that state's icon and word
// what models call some blocks: a pie or a donut is the parts of one whole, a table rows by columns, a trend a line, a bubble chart a scatter
const VISUAL_TYPE_ALIASES = { pie: "stacked", donut: "stacked", table: "matrix", linechart: "line", "line-chart": "line", "line chart": "line", trend: "line",
  scatterplot: "scatter", "scatter-plot": "scatter", "scatter plot": "scatter", bubble: "scatter" };
const VISUAL_MAX = { blocks: 24, items: 40, points: 12, columns: 8, text: 300, short: 80, series: 8, nodes: 120, depth: 4, options: 6, questions: 12 };
// a label that reads as a time: a year, a month of one or a day (2024-03, 2024-03-15), a quarter or a half (Q1 2024, 2024 Q1, H1 2024),
// or an English month, whole or in three letters, with or without its year
const VISUAL_TIME = /^(?:\d{4}(?:-\d{2}){0,2}|Q[1-4]\s*\d{2,4}|\d{4}\s*Q[1-4]|H[12]\s*\d{4}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:[\s,-]*'?\d{2,4})?)$/i;
// The card format as the chat's system prompt gives it (workspace.js), every block under what it is for, so a model picks by content.
// A block's fields are listed after a colon, not in braces, and the shape shows the type as a field: "tiles {items:[…]}" read as a key
// holding the items to glm-5.3-flash. The shape names no block: with bars and a caption in it (1.1), a caption closed 24 of 42 answers.
const VISUAL_GUIDANCE = 'A ```visual fence draws a card from one JSON object of the shape {"title":"…","blocks":[{"type":"…","items":[{"label":"…","value":"…"}]}]}. ' +
  'Top level: title, subtitle, aside, blocks. Strings are plain text and may cite [S1]. A block is its "type" and that type\'s fields; an item is an object with the fields listed, or a plain string. ' +
  "Figures. stats: items [{label,value,text,from,tone}], from being the value before; bars or columns: max, items [{label,value,tone}], or labels and series [{label,values}] to compare several series; line, values over time: y (what and unit), labels (the times), series [{label,values}]; scatter, things placed by two measures: x, y (the measures' names), items [{label,x,y,tone}]; stacked, the parts of one whole: items [{label,value}]; " +
  "rings, each a share of max: max, items [{label,value,tone}]; change, before and after: items [{label,from,value,tone}]; range, from low to high: items [{label,from,to,value}]; " +
  "scale, where things sit between two poles: left, right, max, items [{label,value}]; ranking: items [{label,value,text,tone}]; rating: max, items [{label,value,tone}]; " +
  "pictogram, so many of max: max, items [{label,value}]; funnel, stages that shrink: items [{label,value}]; matrix, rows by columns: columns, rows [{label,cells}], cells numbers or states. " +
  "Write figures as the source gives them: the card works out shares, changes and conversions itself. " +
  "Steps and structure. steps: items [{title,text}]; flow, a chain, or cycle, a loop: items [{icon,title,text}]; tree: title, items [{title,text,items}], nested up to four deep; layers, a stack from the top: items [{icon,title,text}]; " +
  "pyramid: items [{title,text}]; tiles, parts side by side: branch (true hangs them from the block above), items [{icon,title,text,items,tone}]; box: title, text; arrow; " +
  "board, lanes of cards: items [{title,items}]; quadrant: x, y, items [{title,items}] for top left, top right, bottom left, bottom right; " +
  "venn: items [{title,items}], the middle of three being what both share; timeline: items [{date,title,text,tone}]. " +
  "Weighing. versus, two things aspect by aspect: columns [A,B], rows [{label,cells}]; proscons: pros, cons; status: items [{label,state}]; checklist: items [{label,done}]; " +
  "header: icon, title, text, badge, tone; highlight: value, text, tone; note: icon, title, text, tone. " +
  "Words. quote: items [{text,by}]; terms: items [{label,text}]; qa: items [{label,text}]; facts: items [{label,value}]; people: items [{name,role,text}]; dialogue: items [{speaker,text}]; " +
  "tags: items [{label,tone}]; list: items [{icon,title,text,tone}]; quiz, only when the reader asks to be tested: items [{question,options,answer,text}], answer being the right option's words; text; caption; divider. " +
  "state: pass, fail, warn, wait, info or skip. tone is the colour of what an item means to the reader, good, bad, warn, info or neutral, whichever way its figure moved: " +
  "give it to a change for the better or the worse and wherever the source judges, and leave it out where it does not. icon: a Lucide name, such as clock, users, server, leaf, coins, landmark or wrench. ";

// ---------- reading ----------
// a string or a number as one line of at most max characters; anything else is no text
function visualText(value, max = VISUAL_MAX.text) {
  const text = typeof value === "string" || Number.isFinite(value) ? String(value).replace(/\s+/g, " ").trim() : "";
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}
const visualList = (value, max = VISUAL_MAX.items) => (Array.isArray(value) ? value.slice(0, max) : []);
const visualKey = (value, table) => { const key = String(value ?? "").trim().toLowerCase(); return Object.hasOwn(table, key) ? key : ""; };
const visualAlias = name => (Object.hasOwn(VISUAL_ALIASES, name) ? VISUAL_ALIASES[name] : name);
// The icon of the set a name stands for: the name itself or its alias, with or without its numbers ("bar-chart-4"), else the icon of
// its subject, as Lucide builds a name from words. The subject is the first word, after any frame ("circle-user": user), read as
// its alias when that is one word ("home-plus": house). Its icon starts with it and has no word the name lacks, the one of most
// words and then the one the name goes on with ("arrow-up-right": arrow-up; "calendar-plus": calendar); else it is the subject's
// alias ("file-warning": file-text). A word that only says what happens to the subject picks nothing ("list-x" is no x, "door-open"
// no book-open): "" then, and the block draws its plain mark.
const visualIcon = name => {
  const key = String(name ?? "").trim().toLowerCase(), named = [key, key.split("-").filter(word => /\D/.test(word)).join("-")].map(visualAlias).find(icon => VISUAL_ICONS.includes(icon));
  if (named) return named;
  const all = key.split("-"), from = all.findIndex(word => !VISUAL_FRAMES.includes(word)), given = from < 0 ? all : all.slice(from);
  const words = given.map(word => (visualAlias(word).includes("-") ? word : visualAlias(word))), parts = icon => icon.split("-").filter(word => /\D/.test(word));
  const lead = icon => { const n = parts(icon).findIndex((part, i) => part !== words[i]); return n < 0 ? parts(icon).length : n; };
  const held = VISUAL_ICONS.filter(icon => parts(icon)[0] === words[0] && parts(icon).every(part => words.includes(part))).sort((a, b) => parts(b).length - parts(a).length || lead(b) - lead(a));
  return held[0] ?? (VISUAL_ICONS.includes(visualAlias(given[0])) ? visualAlias(given[0]) : "");
};
const visualState = value => visualKey(value, VISUAL_STATES) || VISUAL_SAYS[visualKey(value, VISUAL_SAYS)] || "";
const visualTone = value => (VISUAL_TONES.includes(value) ? value : "");
// a number from 10,000 up with the reader's digit grouping (glm-5.3-flash wrote throughput as 35900); a length is read from the number itself
const visualFigure = value => (Number.isFinite(value) && Math.abs(value) >= 1e4 ? value.toLocaleString() : value);

// The number a value states, for a bar's length, a point's place or a cell's shade: "14.5×" 14.5, "1,250 ms" 1250, "3.2K" 3200,
// "$2.1 billion" 2,100,000,000, "84–90%" the middle of its range, 87. A comma before the last one or two digits is a decimal one
// ("14,5"). A minus counts before the digits or before their currency sign, and a figure alone in parentheses is a loss. A date
// (2024-03-15, 2024-03) states no size. NaN when it states none.
const VISUAL_DATE = /^\s*(\d{4})-(0?[1-9]|1[0-2])(?:-(\d{1,2}))?(?![\d-])/;
const VISUAL_SCALE = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, t: 1e12, tn: 1e12, trillion: 1e12 };
function visualNumber(text) {
  const words = "[Tt]housand|[Mm]illion|[Bb]illion|[Tt]rillion|[bmt]n";
  const m = !VISUAL_DATE.test(text) && new RegExp(String.raw`([-−])?(?:\s?[$€£¥₹]\s?)?([-−])?(\d[\d,]*(?:\.\d+)?)(?:\s*[–—-]\s*(?:[$€£¥₹]\s?)?(\d[\d,]*(?:\.\d+)?))?(?:\s?(${words})(?!\p{L})|([kKMBT])(?!\p{L}))?`, "u").exec(text);
  const read = digits => Number(digits.replace(/,(?=\d{3}(?!\d))/g, "").replace(",", "."));
  const loss = new RegExp(String.raw`^\s*\(\s*[$€£¥₹]?\s?\d[\d,]*(?:\.\d+)?\s?(?:%|[kKMBT]|${words})?\s*\)\s*$`).test(text);
  return m ? (m[1] || m[2] || loss ? -1 : 1) * (read(m[3]) + read(m[4] ?? m[3])) / 2 * (VISUAL_SCALE[(m[5] || m[6] || "").toLowerCase()] ?? 1) : NaN;
}

// A value of a chart as [number, text]: a number up to 1e15 in size, or the number a string states (visualNumber) with the string as its
// text, cut to 80; anything else is a gap, NaN
const visualValue = given => {
  const number = Number.isFinite(given) && Math.abs(given) <= 1e15, text = typeof given === "string" ? visualText(given, VISUAL_MAX.short) : number ? visualText(visualFigure(given), VISUAL_MAX.short) : "";
  const num = number ? given : visualNumber(text);
  return [Math.abs(num) <= 1e15 ? num : NaN, text];
};
// a chart's positions and its series as a block gives them, under any of their names (Chart.js writes labels and datasets)
const visualChart = raw => [[raw.labels, raw.categories, raw.dates, raw.x].find(Array.isArray), raw.series ?? raw.datasets ?? raw.lines];

// columns that head rows: names, not the {label, value} items of the block of bar columns, with at least one row under them
const visualIsTable = raw => Array.isArray(raw.columns) && raw.columns.every(column => !column || typeof column !== "object") && Array.isArray(raw.rows) && raw.rows.length > 0;
// The type of a block written without one, from the fields only some types have: pros or cons; a table, which weighs two things when
// it has two columns; labels and series, a line when every label reads as a time, else bars; items, which are a scatter when they have
// an x and a y, bars when a max says what they are measured against, a fact sheet when some have a value (a sheet's values hold digits
// too: "1.2 kg", "2024"), else a list. A line or a scatter no file has registered yet is not inferred. glm-5.3-flash wrote whole cards as
// {title, subtitle, columns, rows} and {title, max, items} (tests/live/quality.cjs).
const visualTypeOf = raw => {
  const [labels, series] = visualChart(raw), known = type => Object.hasOwn(VISUAL_BLOCKS, type) && type;
  return Array.isArray(raw.pros) || Array.isArray(raw.cons) ? "proscons" : visualIsTable(raw) ? (raw.columns.length === 2 ? "versus" : "matrix")
    : labels && series ? (labels.length && labels.every(label => VISUAL_TIME.test(String(label).trim())) && known("line")) || "bars"
    : !Array.isArray(raw.items) || !raw.items.length ? undefined : (raw.items.some(item => item?.x != null && item?.y != null) && known("scatter"))
      || (Number(raw.max) > 0 ? "bars" : raw.items.some(item => item?.value != null) ? "facts" : "list");
};

// An item in the one shape all blocks read: a string or a number is its label, and points (a tile's bullets) are text only. A question,
// term, speaker or who a quote is by is a label, an answer or definition a text and a role a value; done says a checklist's state.
const visualItem = given => {
  const item = given && typeof given === "object" ? given : { label: given }, short = value => visualText(value, VISUAL_MAX.short), value = short(visualFigure(item.value ?? item.role));
  return { label: visualText(item.label ?? item.title ?? item.name ?? item.question ?? item.term ?? item.speaker ?? item.by), value, num: Number.isFinite(item.value) ? item.value : visualNumber(value),
    text: visualText(item.text ?? item.note ?? item.description ?? item.answer ?? item.definition), from: short(item.from), to: short(item.to), date: short(item.date),
    icon: visualIcon(item.icon), tone: visualTone(item.tone), state: visualState(item.state ?? item.status) || (item.done === undefined ? "" : visualState(item.done) === "pass" ? "pass" : "skip"),
    points: visualList(item.items, VISUAL_MAX.points).map(point => visualText(point && typeof point === "object" ? point.label ?? point.title ?? point.text : point)).filter(Boolean) };
};
const visualShown = item => item.label || item.value || item.text || item.from || item.to || item.date || item.state || item.points.length;
// The items of the types that read theirs in a shape of their own, as [items, more] from the items a block gives
const VISUAL_ITEMS = {
  // a scatter's points, {label, x, y, tone, text} or [label, x, y] or [x, y], x and y read as a chart's values (visualValue); a point
  // without both is left out, and one without a label is "Point N", N its place among those given
  scatter: listed => [listed.slice(0, VISUAL_MAX.items).map((given, n) => {
    const [label, x, y] = Array.isArray(given) ? (given.length > 2 ? given : [undefined, ...given]) : [visualItem(given).label, given?.x, given?.y];
    const [xNum, xText] = visualValue(x), [yNum, yText] = visualValue(y);
    return { ...visualItem(Array.isArray(given) ? {} : given), label: visualText(label, VISUAL_MAX.short) || `Point ${n + 1}`, xNum, yNum, xText, yText };
  }).filter(point => Number.isFinite(point.xNum) && Number.isFinite(point.yNum)), Math.max(0, listed.length - VISUAL_MAX.items)],
  // A tree's nodes level by level: all first-level items, then their children in order, and so on, at most VISUAL_MAX.nodes in all, 40
  // to a node and VISUAL_MAX.depth below the root, each with the nodes under it as kids. A string is a leaf, children stands for items,
  // and a node with only a text is titled by it. A node left out counts in more with every node under it.
  tree: listed => {
    const under = node => [node?.items, node?.children].find(Array.isArray) ?? [], count = node => (node == null ? 0 : 1 + under(node).reduce((n, kid) => n + count(kid), 0));
    const roots = [], queue = [[listed, roots, 1]];
    let room = VISUAL_MAX.nodes, more = 0;
    for (const [given, into, depth] of queue) given.forEach((node, n) => {
      if (n >= VISUAL_MAX.items || depth > VISUAL_MAX.depth || !room) { more += count(node); return; }
      const read = { ...visualItem(node), kids: [] };
      if (!read.label) [read.label, read.text] = [read.text, ""];
      if (!visualShown(read)) return;
      room--;
      into.push(read);
      queue.push([under(node), read.kids, depth + 1]);
    });
    return [roots, more];
  },
  // A quiz's questions, each with its options (2 to 6) and pick, the option its answer names by its words or by its letter, A to F. An
  // answer that names none, or a number, which may count from 0 or from 1, leaves its question out rather than mark a wrong option right.
  quiz: listed => [listed.slice(0, VISUAL_MAX.questions).map(given => {
    const options = visualList(given?.options, VISUAL_MAX.options).map(option => visualText(option)).filter(Boolean), answer = typeof given?.answer === "string" ? visualText(given.answer).toLowerCase() : "";
    const named = options.findIndex(option => option.toLowerCase() === answer), letter = /^[a-f]$/.test(answer) ? answer.charCodeAt(0) - 97 : -1;
    return { ...visualItem(given), text: visualText(given?.text ?? given?.explanation), options, pick: named >= 0 ? named : letter < options.length ? letter : -1 };
  }).filter(question => question.label && question.options.length >= 2 && question.pick >= 0), Math.max(0, listed.length - VISUAL_MAX.questions)],
};

// { card } for the text of a fence, or { error } saying why it is not one. A list of blocks, or one block, is a card of them; one
// block's fields without a type are a card of that block under their title. A block may be just its type's name, give its type as
// kind, or hold its fields (or its items) under its type's name: glm-5.3-flash wrote {"kind": "status", ...} and {"tiles": [...]} in
// the live check of tests/live/visuals.cjs. A type may go by another name (VISUAL_TYPE_ALIASES) or in the other number ("bar", "lists").
// A partial read, of a fence still streaming, skips a block that does not read yet instead of failing the card, and a card without
// blocks yet is its head.
function visualRead(source, { partial = false } = {}) {
  // A card nests six deep (card, blocks, block, items, item, points) and is a few KB. Text over 128 KB, or nested past 32 outside its
  // strings, is not one: refused by its length, then in one pass that skips strings, before jsonRepair reads it.
  const refused = { error: "it is too large or nested too deep to be a card" };
  if (source.length > 128e3) return refused;
  let depth = 0, deepest = 0, string = false, data;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (string) { if (c === "\\") i++; else if (c === '"') string = false; }
    else if (c === '"') string = true;
    else if (c === "{" || c === "[") deepest = Math.max(deepest, ++depth);
    else if (c === "}" || c === "]") depth--;
  }
  if (deepest > 32) return refused;
  // the boundary: text a model wrote. When what starts at its first bracket is not JSON, jsonRepair gives the first value further on
  // that is: a piece of what was meant (the labels of a chart whose values hold a NaN), which is no card to name a type from
  const where = {};
  try { data = jsonRepair(source, where); } catch { return { error: "its JSON could not be read" }; }
  const piece = where.at > source.search(/[{[]/);
  if (Array.isArray(data)) data = { blocks: data };
  else if (data?.type && !Array.isArray(data.blocks)) data = { blocks: [data] };
  else if (data && typeof data === "object" && !Array.isArray(data.blocks) && visualTypeOf(data)) data = { title: data.title, subtitle: data.subtitle, aside: data.aside, blocks: [{ ...data, title: undefined }] };
  const short = value => visualText(value, VISUAL_MAX.short), blocks = [];
  const card = () => ({ card: { title: visualText(data?.title), subtitle: visualText(data?.subtitle), aside: short(data?.aside), blocks: blocks.slice(0, VISUAL_MAX.blocks) } });
  if (!Array.isArray(data?.blocks) || !data.blocks.length) return partial ? card() : { error: "it has no blocks" };
  for (const [i, given] of data.blocks.slice(0, VISUAL_MAX.blocks).entries()) {
    let raw = typeof given === "string" ? { type: given } : given && typeof given === "object" ? given : {};
    // a key names the type when it holds an object or a list, or is the only key ({"caption": "…"}); {"title", "text"} stays without one.
    // a table's columns are not the block of bar columns
    const table = visualIsTable(raw);
    const keys = Object.keys(raw), named = raw.type ?? raw.kind ?? keys.find(key => Object.hasOwn(VISUAL_BLOCKS, key.toLowerCase()) && !(table && key === "columns") && (keys.length === 1 || (raw[key] && typeof raw[key] === "object"))) ?? visualTypeOf(raw);
    const held = raw.type ?? raw.kind ? undefined : raw[named];
    if (held !== undefined) raw = { ...raw, ...(Array.isArray(held) ? { items: held } : held && typeof held === "object" ? held : { text: held }) };
    const name = String(named ?? "").trim().toLowerCase();
    const type = [name, Object.hasOwn(VISUAL_TYPE_ALIASES, name) ? VISUAL_TYPE_ALIASES[name] : name, name + "s", name.replace(/s$/, "")].find(known => Object.hasOwn(VISUAL_BLOCKS, known)) ?? name;
    if (!Object.hasOwn(VISUAL_BLOCKS, type)) { if (partial) continue; return { error: piece ? "its JSON could not be read" : `block ${i + 1} has ${type ? `the unknown type “${visualText(type, 40)}”` : "no type"}` }; }
    // pros and cons are the block's items, with the state pass or fail; a scatter's points are its items
    const side = value => (Array.isArray(value) ? value : []), listing = type === "scatter" ? raw.items ?? raw.points : raw.items;
    const listed = Array.isArray(raw.pros) || Array.isArray(raw.cons) ? [...side(raw.pros).map(given => [given, "pass"]), ...side(raw.cons).map(given => [given, "fail"])]
      .map(([given, state]) => ({ ...(given && typeof given === "object" ? given : { label: given }), state })) : Array.isArray(listing) ? listing : typeof listing === "string" ? [listing] : [];
    const [items, more] = Object.hasOwn(VISUAL_ITEMS, type) ? VISUAL_ITEMS[type](listed) : [listed.slice(0, VISUAL_MAX.items).map(visualItem).filter(visualShown), Math.max(0, listed.length - VISUAL_MAX.items)];
    // A chart's labels (1 to n when it gives none) and series: a list of {label, values} or of bare lists of values, a map of label to
    // values, the block's own values, or a line's items. Values past the labels are dropped and missing ones are gaps (visualValue).
    let [labels, lists] = visualChart(raw);
    if (type === "line" && !labels && !lists && !Array.isArray(raw.values ?? raw.data)) [labels, lists] = [listed.slice(0, VISUAL_MAX.items).map(item => visualItem(item).label), [listed.map(item => item?.value)]];
    lists = visualList(Array.isArray(lists) ? lists : lists && typeof lists === "object" ? Object.entries(lists).map(([label, values]) => ({ label, values })) : [raw.values ?? raw.data].filter(Array.isArray), VISUAL_MAX.series);
    // a chart shows VISUAL_MAX.items points; the points past them count among what the block leaves out (more)
    const values = s => (Array.isArray(s) ? s : [s?.values, s?.data, s?.y].find(Array.isArray) ?? []), points = labels ? labels.length : Math.max(0, ...lists.map(s => values(s).length)), n = Math.min(VISUAL_MAX.items, points);
    const series = lists.map((s, k) => {
      const read = Array.from({ length: n }, (_, at) => visualValue(values(s)[at]));
      return { label: short(s?.label ?? s?.name ?? s?.title) || (lists.length === 1 ? short(raw.y) || "Value" : `Series ${k + 1}`), values: read.map(([value]) => value), texts: read.map(([, text]) => text) };
    });
    // a matrix row is { label, cells } or [label, ...cells]
    const columns = visualList(raw.columns, VISUAL_MAX.columns).map(short);
    const rows = visualList(raw.rows).map(row => (Array.isArray(row) ? row : [row?.label ?? row?.title ?? row?.name, ...visualList(row?.cells)])).map(([label, ...cells]) => ({ label: visualText(label),
      cells: columns.map((_, c) => { const text = short(visualFigure(cells[c])); return { text, state: visualState(cells[c]), num: Number.isFinite(cells[c]) ? cells[c] : visualNumber(text) }; }) }));
    const block = { type, title: visualText(raw.title ?? raw.label), text: visualText(raw.text ?? raw.note), value: short(visualFigure(raw.value)), icon: visualIcon(raw.icon),
      tone: visualTone(raw.tone ?? raw.badge?.tone), badge: short(raw.badge?.text ?? raw.badge), branch: raw.branch === true, max: Number(raw.max) > 0 ? Number(raw.max) : 0,
      left: short(raw.left), right: short(raw.right), x: short(raw.x) || (type === "scatter" ? "x" : ""), y: short(raw.y) || (type === "scatter" ? "y" : ""), by: short(raw.by), items, more: more + points - n, columns, rows,
      labels: labels ? labels.slice(0, n).map(short) : Array.from({ length: n }, (_, at) => String(at + 1)), series };
    if (VISUAL_BLOCKS[type].has(block)) { blocks.push(block); continue; }
    // A block that holds one thing, written with items as the blocks that hold several are: one such block for each item, as many as
    // the card has room for, the last of them saying how many items are not shown. An item of a text or a caption that is a plain
    // string is its words.
    const worded = type === "text" || type === "caption";
    const each = ["box", "header", "highlight", "note", "text", "caption"].includes(type)
      ? items.map(item => ({ ...block, title: worded ? "" : item.label, text: item.text || (worded ? item.label : ""), value: item.value, icon: item.icon, tone: item.tone, items: [], more: 0 })).filter(VISUAL_BLOCKS[type].has) : [];
    if (!each.length) { if (partial) continue; return { error: `block ${i + 1} (${type}) has nothing to show` }; }
    const shown = each.slice(0, VISUAL_MAX.blocks - blocks.length);
    if (shown.length) shown.at(-1).more = block.more + each.length - shown.length;
    blocks.push(...shown);
  }
  return card();
}

// ---------- drawing ----------
const visualIconEl = (name, extra = "") => { const icon = footEl("span", `vis-i vis-i-${name}${extra && " " + extra}`); icon.setAttribute("aria-hidden", "true"); return icon; };
const visualToned = (el, tone) => { if (tone) el.dataset.tone = tone; return el; };
const visualSr = text => footEl("span", "vis-sr", text);
const visualBullets = texts => { const list = footEl("ul", "vis-points"); list.append(...texts.map(text => footEl("li", "", text))); return list; };
// columns of a grid of n: up to three, two for two or four, fewer where the card is narrow (visuals.css)
const visualCols = n => "vis-c" + (n === 1 ? 1 : n === 2 || n === 4 ? 2 : 3);
// Bar lengths: against max when the block gives one; on 0 to 100 when every value is a percentage and the largest is at least 10 (shares
// of a whole); else against the largest value, so error rates of 0.8% and 0.0023% compare with each other
const visualScale = b => {
  const top = Math.max(0, ...b.items.map(i => Math.abs(i.num) || 0));
  return b.max || (top >= 10 && top <= 100 && b.items.every(i => i.value.includes("%")) ? 100 : top) || 1;
};
// a value that is a figure, with at most a sign and a unit of up to three letters around it ("3,847", "~120×", "45 ms", "84–90%"); a stat
// that is a word or a hash ("Not reached", "e5d81b0") is set smaller, so the figures lead
const VISUAL_FIGURE = /^[^\d\p{L}]{0,2}\d[\d.,\s/–—-]*[^\d\p{L}\s]{0,2}(?:\s?\p{L}{1,3}[^\d\p{L}]{0,2})?$/u;
const visualJoin = (...parts) => parts.filter(Boolean).join(" — ");
const visualTable = (head, rows) => [head, head.map(() => "---"), ...rows].map(row => "| " + row.map(cell => cell.replace(/\|/g, "\\|")).join(" | ") + " |").join("\n");

// the rules of the classes the cards draw with that come from constants alone: an icon per name (a mask of the file at url(name)), and
// per whole percent a width, a place from the left and --p (a ring's fill, a column's height, how far a label shifts back over its point),
// and a grid row per item a block may show (a scale's rows of labels). The panel's point at vendor/lucide; an exported page's are data URLs.
const visualStyle = (names, url) => [...names.map(name => `.vis-i-${name} { --vi: url("${url(name)}"); }`),
  ...Array.from({ length: 101 }, (_, n) => `.vis-w-${n} { width: ${n}%; } .vis-x-${n} { left: ${n}%; } .vis-p-${n} { --p: ${n}; }`),
  ...Array.from({ length: VISUAL_MAX.items }, (_, n) => `.vis-r-${n + 1} { grid-row: ${n + 1}; }`)].join("\n");
let visualStyled = false;

// A read card as an element, a group named by its title: its head, then each block as its type draws it, draw(b, { live, width }).
// live lets a block add controls and listeners, for a card drawn in the panel from a closed fence; width is the content width in px a
// block draws at where it is fixed (640 on an exported page and in print, a streaming card's own), else a block measures it. The element
// keeps the card it was drawn from (kwCard), which exports and print draw it again from, and its Markdown, which a rich text copy carries.
function visualCardEl(card, opts) {
  if (!visualStyled) { visualStyled = true; document.head.append(footEl("style", "", visualStyle(VISUAL_ICONS, name => `../../vendor/lucide/${name}.svg`))); }
  const root = Object.assign(footEl("div", "visual"), { kwCard: card });
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", card.title || card.subtitle || "Visual");
  root.dataset.markdown = visualCardMarkdown(card);
  if (card.title || card.subtitle || card.aside) {
    const head = footEl("div", "vis-head"), words = footEl("div", "vis-words");
    words.append(...(card.title ? [footEl("p", "vis-title", card.title)] : []), ...(card.subtitle ? [footEl("p", "vis-sub", card.subtitle)] : []));
    head.append(words, ...(card.aside ? [footEl("p", "vis-aside", card.aside)] : []));
    root.append(head);
  }
  for (const b of card.blocks) root.append(VISUAL_BLOCKS[b.type].draw(b, opts), ...(b.more ? [footEl("p", "vis-more", `and ${b.more.toLocaleString("en-US")} more`)] : []));
  return root;
}

// The fence in `block` (a code block, code.js) as a card once it closes, drawn live; until then a skeleton, which the blocks that have
// arrived stand above (visualPartial)
function mountVisual(block) {
  const pre = block.querySelector("pre");
  if (pre.dataset.closed !== "1") {
    const skeleton = footEl("div", "vis-skeleton"), parts = (pre.textContent.match(/"type"\s*:/g) || []).length;
    skeleton.append(...[1, 2, 3].map(() => footEl("span", "vis-bone")), footEl("p", "", "Building visual" + (parts ? ` · ${parts} part${parts === 1 ? "" : "s"}` : "") + "…"));
    block.classList.add("visual-pending");
    block.setAttribute("aria-busy", "true");
    block.append(skeleton);
    return;
  }
  const { card, error } = visualRead(pre.textContent);
  if (error) return visualFail(block, "The visual could not be drawn: " + error + ".");
  const root = visualCardEl(card, { live: true });
  replaceBlock(block, root);
  renderCitations(root); // in a stream the citation pass reads the fence that was replaced; a final render reads the whole answer again
}

// While a fence streams, the blocks that read so far are drawn above its skeleton: static, at the card's own width, and read and drawn
// at most once in 250 ms per answer, as a card read and drawn on every frame would not fit in one on a slow machine. In between, the last
// drawing moves into the block render.js makes anew each frame. It is kept on the answer with the fence's place among its code blocks
// and cards, so another fence never shows it.
function visualPartial(el, block) {
  const at = [...el.querySelectorAll(".code-block, .visual:not(.vis-partial)")].indexOf(block), last = el.kwPartial?.at === at ? el.kwPartial : null, skeleton = block.querySelector(".vis-skeleton");
  if (last?.root) skeleton.before(last.root);
  if (last && performance.now() - last.time < 250) return;
  const { card } = visualRead(block.querySelector("pre").textContent, { partial: true });
  let root = null;
  if (card?.title || card?.subtitle || card?.blocks.length) {
    const probe = footEl("div", "visual vis-partial");
    skeleton.before(probe);
    const style = getComputedStyle(probe);
    root = visualCardEl(card, { width: probe.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) });
    root.classList.add("vis-partial");
    probe.replaceWith(root);
  }
  last?.root?.remove();
  el.kwPartial = { at, time: performance.now(), root };
}

// the fence shown as JSON code under a note saying why it is not a card
function visualFail(block, message) {
  const note = footEl("p", "diagram-error", message);
  note.setAttribute("role", "alert");
  block.classList.remove("visual-pending");
  block.removeAttribute("aria-busy");
  block.querySelectorAll(".vis-skeleton, .vis-partial").forEach(node => node.remove());
  block.querySelector("pre").before(note);
  block.dataset.lang = "json";
  highlight(block);
}

// while an answer streams, its fences that are still open show what has arrived; one that the answer ended inside (the length limit, a
// stop) shows as code
onRendered((el, { final }) => {
  for (const block of el.querySelectorAll(".visual-pending")) if (!final) visualPartial(el, block); else { visualFail(block, "The visual was cut off before its fence closed."); collapse(block); }
  if (final) delete el.kwPartial;
});
