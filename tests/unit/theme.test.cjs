const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

const src = require("../src.cjs");
const css = file => readFileSync(src(file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// custom properties declared in every block whose selector matches
function properties(text, selector) {
  const vars = {};
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selector.test(block[1].trim())) continue;
    for (const [, name, value] of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[name] = value.trim();
  }
  return vars;
}
const light = { ...properties(css("panel.css"), /^:root$/), ...properties(css("render.css"), /^:root$/) };
const dark = properties(css("theme.css"), /^:root\[data-theme="dark"\]$/);

// WCAG 2.1: relative luminance (1.4.3 definition) and the contrast ratio formula (L1 + 0.05) / (L2 + 0.05)
const channel = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function rgb(hex) {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map(c => c + c).join("") : h.slice(0, 6);
  return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
}
const luminance = hex => { const [r, g, b] = rgb(hex).map(v => channel(v / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const named = { white: "#ffffff" };
const hex = value => named[value] || value;
const mix = (a, b, share) => "#" + rgb(a).map((v, i) => Math.round(v * share + rgb(b)[i] * (1 - share)).toString(16).padStart(2, "0")).join("");

test("the dark theme redefines every color property the light theme declares", () => {
  // the type, space and size scale (panel.css) is the same in both themes
  const colors = name => name !== "--serif" && !/^--(fs|sp|h)-|^--(radius|radius-lg)$/.test(name);
  assert.deepEqual(Object.keys(light).filter(colors).filter(n => !(n in dark)), [], "missing from the dark theme");
  assert.deepEqual(Object.keys(dark).filter(n => !(n in light)), [], "declared only for dark: add the light value to :root");
  assert.ok(Object.keys(dark).length > 40);
});

for (const [theme, v] of [["light", { ...dark, ...light }], ["dark", { ...light, ...dark }]]) {
  const p = name => hex(v[name]);
  const text = [["--text", 4.5], ["--dim", 4.5], ["--accent", 4.5]], surfaces = ["--bg", "--panel", "--raised", "--tint", "--code-bg"];
  for (const [fg, min] of text) for (const bg of surfaces) {
    // dim text is only used on the page and panel surfaces and the soft tints; accent text on the same
    test(`${theme}: ${fg} on ${bg}`, () => assert.ok(contrast(p(fg), p(bg)) >= min, contrast(p(fg), p(bg)).toFixed(2)));
  }
  test(`${theme}: button label on the primary action, resting and hovered`, () => {
    assert.ok(contrast(p("--on-primary"), p("--primary")) >= 4.5);
    assert.ok(contrast(p("--on-primary"), p("--primary-hover")) >= 4.5);
  });
  test(`${theme}: error text on its backgrounds`, () => { for (const bg of ["--danger-bg", "--panel", "--bg"]) assert.ok(contrast(p("--danger"), p(bg)) >= 4.5, bg); });
  test(`${theme}: highlighted passage`, () => assert.ok(contrast(p("--on-highlight"), p("--highlight")) >= 4.5));
  test(`${theme}: control borders reach 3:1 against the surfaces they sit on (WCAG 1.4.11)`, () => { for (const bg of ["--panel", "--bg"]) assert.ok(contrast(p("--control-border"), p(bg)) >= 3, bg); });
  test(`${theme}: syntax colors on the code background`, () => { for (const t of ["keyword", "string", "number", "comment", "title", "meta"]) assert.ok(contrast(p("--tok-" + t), p("--code-bg")) >= 4.5, t); });
  test(`${theme}: diff lines`, () => {
    assert.ok(contrast(p("--diff-add"), p("--diff-add-bg")) >= 4.5);
    assert.ok(contrast(p("--diff-del"), p("--diff-del-bg")) >= 4.5);
  });
  test(`${theme}: callout titles and text on the callout background (7% of the kind color over the panel)`, () => {
    for (const kind of ["note", "tip", "important", "warning", "caution"]) {
      const bg = mix(p("--callout-" + kind), p("--panel"), 0.07);
      assert.ok(contrast(p("--callout-" + kind), bg) >= 4.5, kind + " title");
      assert.ok(contrast(p("--text"), bg) >= 4.5, kind + " text");
    }
  });
  test(`${theme}: chart labels on every chart color`, () => { for (let i = 1; i <= 8; i++) assert.ok(contrast(p("--chart-on"), p("--chart-" + i)) >= 4.5, "chart " + i); });
  // a chart's lines, markers and points are drawn in the chart colours on the card (half raised, half panel) and on an open card (the panel)
  test(`${theme}: chart colours as lines and points reach 3:1 on the card surface (WCAG 1.4.11)`, () => {
    for (let i = 1; i <= 8; i++) for (const bg of [mix(p("--raised"), p("--panel"), 0.5), p("--panel")]) assert.ok(contrast(p("--chart-" + i), bg) >= 3, `chart ${i} on ${bg}: ${contrast(p("--chart-" + i), bg).toFixed(2)}`);
  });
  // visuals.css: a card's surface is half raised, half panel; a card of tiles is open (the panel); a pill is 14% of its tone over the
  // surface, its words in the tone (the text color for the neutral one); a heat cell is up to 40% of the accent; a bar's track is 11% of the text
  test(`${theme}: card tones as text on the card, its tiles and pills, heat cells and bars against their track`, () => {
    const surface = mix(p("--raised"), p("--panel"), 0.5), track = mix(p("--text"), surface, 0.11);
    for (const tone of ["--accent", "--danger", "--callout-warning", "--callout-note", "--dim"]) {
      for (const bg of [surface, p("--panel"), p("--raised")]) assert.ok(contrast(p(tone), bg) >= 4.5, `${tone} on ${bg}: ${contrast(p(tone), bg).toFixed(2)}`);
      const words = tone === "--dim" ? "--text" : tone;
      assert.ok(contrast(p(words), mix(p(tone), surface, 0.14)) >= 4.5, tone + " pill");
      assert.ok(contrast(p(tone), track) >= 3, tone + " bar on its track (WCAG 1.4.11)");
    }
    assert.ok(contrast(p("--text"), mix(p("--accent"), surface, 0.4)) >= 4.5, "the darkest heat cell");
  });
}
