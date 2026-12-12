"use strict";

// ---------- visual blocks: tree ----------
// A tree, a card block of its own file (visual-blocks.js holds the others): the root, then its nodes four levels deep as an outline on
// rails, the first-level branches side by side where the card is wide (visual-blocks.css). In the panel it is a tree as the WAI-ARIA tree
// view pattern has it: one Tab stop; Up, Down, Home, End and a node's first letter move; Right opens or goes to the first child, Left
// closes or goes to the parent, Enter and Space open and close; a click or a tap chooses a row and opens or closes it. The chosen node
// follows focus. Up to 24 nodes start open, more show levels 1 and 2. Ask about writes a question naming the chosen node into the
// composer and sends nothing: the reader sees the question there first. Anywhere else (an exported page, print, a card still streaming)
// every node shows, in plain nested lists.
VISUAL_BLOCKS.tree = {
  has: b => b.title || b.items.length,
  draw: (b, { live }) => {
    const count = nodes => nodes.reduce((n, node) => n + 1 + count(node.kids), 0), open = count(b.items) <= 24;
    const outline = (nodes, level) => {
      const list = visualHold("ul", level > 1 ? "vis-kids" : "vis-outline", ...nodes.map((node, n) => {
        const li = visualToned(visualHold("li", "vis-node", visualHold("div", "vis-limb", footEl("span", "vis-chev"), node.icon && visualIconEl(node.icon),
          visualHold("span", "vis-words", footEl("span", "vis-node-title", node.label), node.text && " ", node.text && footEl("span", "vis-text", node.text))),
        node.kids.length && outline(node.kids, level + 1)), node.tone);
        if (!live) return li;
        li.kwNode = node;
        li.tabIndex = -1;
        for (const [name, value] of [["role", "treeitem"], ["aria-level", level], ["aria-setsize", nodes.length], ["aria-posinset", n + 1], ["aria-selected", false]]) li.setAttribute(name, value);
        if (node.kids.length) li.setAttribute("aria-expanded", open || level === 1);
        return li;
      }));
      if (live) list.setAttribute("role", level > 1 ? "group" : "tree");
      return list;
    };
    const tree = outline(b.items, 1), root = b.title && footEl("p", "vis-tree-root", b.title);
    if (!live || !b.items.length) return visualHold("div", "vis-tree", root, b.items.length && tree);

    tree.setAttribute("aria-label", b.title || "Outline");
    const nodes = [...tree.querySelectorAll(".vis-node")], parents = nodes.filter(li => li.hasAttribute("aria-expanded"));
    const hidden = li => !!li.parentElement.closest('.vis-node[aria-expanded="false"]');
    let current = nodes[0];
    current.tabIndex = 0;
    // A citation in a row, made a button once the card is drawn (evidence.js), is the Tab stop after its row while that row has the
    // tree's stop, and none otherwise: the keyboard reaches it, and the tree stays one row and that row's citations.
    const stops = () => { for (const button of tree.querySelectorAll("button")) button.tabIndex = button.closest(".vis-node") === current ? 0 : -1; };
    // the roving stop and the choice move together: to the node focused, or to the first-level node of one Collapse all hides
    const choose = li => {
      current.tabIndex = -1;
      current.setAttribute("aria-selected", "false");
      li.tabIndex = 0;
      li.setAttribute("aria-selected", "true");
      current = li;
      stops();
      ask.disabled = false;
      ask.textContent = `Ask about “${li.kwNode.label}”`;
    };
    const all = parents.some(li => li.getAttribute("aria-level") > 1) && actionButton("", () => {
      const opening = all.textContent === "Expand all";
      for (const li of parents) li.setAttribute("aria-expanded", opening);
      if (hidden(current)) choose(current.closest(".vis-outline > li"));
      named();
    }, "vis-tool");
    const named = () => { if (all) all.textContent = parents.some(li => li.getAttribute("aria-expanded") === "false") ? "Expand all" : "Collapse all"; };
    const toggle = li => { li.setAttribute("aria-expanded", li.getAttribute("aria-expanded") !== "true"); named(); };
    // the composer gets the question as Edit question gives it one (turns.js): its text, the saved draft, no prompt's settings
    const ask = actionButton("Ask about…", () => {
      const up = current.parentElement.closest(".vis-node")?.kwNode.label || b.title, input = $("chatInput");
      if (ask.closest("#studioView")) selectReader("summary");
      input.value = workspace.draft = `Tell me more about “${current.kwNode.label}”${up ? ` (in “${up}”)` : ""}.`;
      cmdPrefs = null;
      resizeComposer();
      input.focus();
    }, "vis-tool vis-ask");
    ask.disabled = true;
    named();

    tree.addEventListener("focusin", e => { if (e.target.matches(".vis-node")) choose(e.target); });
    new MutationObserver(stops).observe(tree, { childList: true, subtree: true });
    // a row's own button (a citation) does what it does, without opening or closing the row
    tree.addEventListener("click", e => {
      const row = e.target.closest(".vis-limb");
      if (!row || e.target.closest("button")) return;
      if (row.parentElement.hasAttribute("aria-expanded")) toggle(row.parentElement);
      row.parentElement.focus();
    });
    tree.addEventListener("keydown", e => {
      const li = e.target, key = e.key;
      if (!li.matches(".vis-node") || e.altKey || e.ctrlKey || e.metaKey) return;
      const state = li.getAttribute("aria-expanded"), shown = nodes.filter(node => !hidden(node)), at = shown.indexOf(li);
      const moves = { ArrowDown: shown[at + 1], ArrowUp: shown[at - 1], Home: shown[0], End: shown.at(-1), ArrowRight: li.querySelector(".vis-node"), ArrowLeft: li.parentElement.closest(".vis-node") };
      if (key === "Enter" || key === " " || (key === "ArrowRight" && state === "false") || (key === "ArrowLeft" && state === "true")) { if (state) toggle(li); }
      else if (Object.hasOwn(moves, key)) moves[key]?.focus();
      else if (key.length === 1 && key.trim()) [...shown.slice(at + 1), ...shown.slice(0, at)].find(node => node.kwNode.label.toLowerCase().startsWith(key.toLowerCase()))?.focus();
      else return;
      e.preventDefault();
    });
    return visualHold("div", "vis-tree", visualHold("div", "vis-tree-tools", all, ask), root, tree);
  },
  // the root in bold, then a nested list, two spaces a level
  md: b => {
    const lines = (nodes, pad) => nodes.flatMap(node => [`${pad}- ${visualLine(node)}`, ...lines(node.kids, pad + "  ")]);
    return [b.title && `- **${b.title}**`, ...lines(b.items, b.title ? "  " : "")].filter(Boolean).join("\n");
  },
};
