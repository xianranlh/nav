const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function checkBalancedBraces(css, label) {
  let depth = 0;
  let inComment = false;
  let inQuote = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    const next = css[i + 1];
    if (inComment) {
      if (ch === "*" && next === "/") { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === "\\") { i++; continue; }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === "/" && next === "*") { inComment = true; i++; continue; }
    if (ch === '"' || ch === "'") { inQuote = ch; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      assert.ok(depth >= 0, `${label}: unmatched closing brace at char ${i}`);
    }
  }
  assert.equal(depth, 0, `${label}: unbalanced CSS braces (remaining depth=${depth})`);
}

test("all mobile-modified stylesheets have balanced braces and zero syntax corruption", () => {
  const sheets = [
    "styles.css",
    "styles/navigation-home.css",
    "styles/search-fields.css",
    "styles/unified.css",
    "styles/music-player.css",
    "styles/music-lyrics.css",
    "styles/ai-workspace.css",
    "styles/ai-conversation.css",
    "styles/dialogs.css",
    "styles/knowledge.css",
    "styles/priority-matrix.css",
    "themes/liquid-glass.css",
    "themes/q-anime.css",
    "themes/paper.css",
  ];
  for (const s of sheets) checkBalancedBraces(read(s), s);
});

test("viewport enables safe-area insets (viewport-fit=cover) without disabling zoom", () => {
  const html = read("index.html");
  const vp = /<meta[^>]*name="viewport"[^>]*>/i.exec(html)?.[0] || "";
  assert.match(vp, /viewport-fit=cover/);
  assert.doesNotMatch(vp, /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(\.0)?/i);
});

test("iOS 16px anti-zoom rules cover search fields, date/time, music LRC, AI, knowledge, gallery, and priority selects", () => {
  const searchCss = read("styles/search-fields.css");
  const unifiedCss = read("styles/unified.css");
  const homeCss = read("styles/navigation-home.css");
  const musicCss = read("styles/music-player.css");
  const aiWsCss = read("styles/ai-workspace.css");
  const aiConvCss = read("styles/ai-conversation.css");
  const knowledgeCss = read("styles/knowledge.css");
  const matrixCss = read("styles/priority-matrix.css");
  const baseCss = read("styles.css");

  assert.match(searchCss, /#mlx-q/);
  assert.match(searchCss, /pointer:\s*coarse[\s\S]*?\.nav-search--primary\s*>\s*input\.nav-search__input[\s\S]*?font-size:\s*16px/);
  assert.match(searchCss, /#ai-panel \.ai-session-search\.nav-search\s*>\s*input\.nav-search__input/);
  assert.match(searchCss, /#dialog-knowledge \.knowledge-search\.nav-search\s*>\s*input\.nav-search__input/);

  assert.match(unifiedCss, /input\[type="date"\][\s\S]*?input\[type="time"\][\s\S]*?input\[type="datetime-local"\][\s\S]*?font-size:\s*16px/);
  assert.match(homeCss, /\.filter-wrap\s+\.nav-search__input[\s\S]*?font-size:\s*16px/);
  assert.match(musicCss, /#music-lrc-input[\s\S]*?font-size:\s*16px/);
  assert.match(aiWsCss, /pointer:\s*coarse[\s\S]*?font-size:\s*16px/);
  assert.match(aiConvCss, /wing-overlay-ai\s+#ai-panel:not\(\.is-expanded\)[\s\S]*?\.ai-chat-selectors[\s\S]*?font-size:\s*16px/);
  assert.match(knowledgeCss, /#knowledge-sort[\s\S]*?font-size:\s*16px/);
  assert.match(matrixCss, /\.priority-move\s+select[\s\S]*?font-size:\s*16px/);
  assert.match(baseCss, /#gallery-preset-select[\s\S]*?font-size:\s*16px/);
});

test("homepage mobile layer fixes engine-tab safe centering, sticky backdrop, touch reveals, 4-col grid, and 640px parity", () => {
  const homeCss = read("styles/navigation-home.css");
  const appJs = read("js/app.js");
  const homeJs = read("js/ui/navigation-home.ui.js");

  assert.match(homeCss, /\.engine-tabs\s*\{[^}]*justify-content:\s*safe center/);
  assert.match(homeCss, /scroll-margin-top:\s*calc\(96px \+ env\(safe-area-inset-top/);
  assert.match(homeCss, /@media \(max-width:\s*640px\)/);
  assert.doesNotMatch(homeCss, /@media \(max-width:\s*639px\)/);
  assert.match(homeCss, /repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(homeCss, /data-vv-active="true"/);
  assert.match(homeCss, /border-radius:\s*0\s*!important/);

  assert.match(appJs, /shouldEnableDrag\(/);
  assert.match(homeJs, /orientationchange/);
});

test("music player mobile layer declutters touch track rows, adds overlay safe-areas, hides iOS volume slider, and protects short screens", () => {
  const musicCss = read("styles/music-player.css");
  const lyricsCss = read("styles/music-lyrics.css");
  const musicJs = read("js/music.js");
  const lxJs = read("js/music-lx.js");
  const lgCss = read("themes/liquid-glass.css");

  assert.match(musicCss, /\.mt-drag\s*\{\s*display:\s*none/);
  assert.match(musicCss, /button\[data-act="up"\][\s\S]*?button\[data-act="down"\][\s\S]*?display:\s*none/);
  assert.match(musicCss, /wing-overlay-music\s+#music-panel\s+\.music-head[\s\S]*?safe-area-inset-top/);
  assert.match(musicCss, /wing-overlay-music\s+#music-panel\s+\.music-list[\s\S]*?safe-area-inset-bottom/);
  assert.match(musicCss, /#music-panel\.ios-touch\s+\.music-volume\s*\{\s*display:\s*none/);
  assert.match(musicCss, /#dialog-music-search\s+\.mlx-body\s*\{\s*min-height:\s*110px/);
  assert.match(lyricsCss, /\.music-lyric-toggle[\s\S]*?min-height:\s*36px/);
  assert.match(musicJs, /ios-touch/);
  assert.match(lxJs, /pointer:\s*coarse/);
  assert.match(lgCss, /@media \(max-width:\s*640px\)[\s\S]*?wing-overlay-music\s+#music-panel[\s\S]*?border-radius:\s*0/);
});

test("reminders drawer, settings bottom sheet, calendar compact grid, import dialog skeleton, and touch focus guards are wired", () => {
  const html = read("index.html");
  const baseCss = read("styles.css");
  const dialogsCss = read("styles/dialogs.css");
  const todoJs = read("js/ui/todo.ui.js");
  const aiChatJs = read("js/ui/ai-chat.ui.js");
  const dlgJs = read("js/dialog.js");
  const editorJs = read("js/image-editor.js");

  // Reminders drawer DOM + CSS + JS
  assert.match(html, /id="rem-sidebar-toggle"/);
  assert.match(html, /id="rem-sidebar-backdrop"/);
  assert.match(baseCss, /data-rem-sidebar="open"/);
  assert.match(todoJs, /rem-sidebar-toggle/);
  assert.match(todoJs, /rem-sidebar-backdrop/);

  // Import dialog structured header/body
  const importBlock = /<dialog[^>]*id="dialog-import"[\s\S]*?<\/dialog>/.exec(html)?.[0] || "";
  assert.match(importBlock, /class="dialog-header"/);
  assert.match(importBlock, /class="dialog-body"/);

  // Settings bottom sheet & dvh dialogs
  assert.match(baseCss, /dialog#dialog-settings\.glass-dialog\.settings-dialog[\s\S]*?max-height:\s*88dvh/);
  assert.match(dialogsCss, /max-height:\s*90dvh/);

  // AI visualViewport & touch focus guards & image editor pointer capture
  assert.match(aiChatJs, /visualViewport/);
  assert.match(aiChatJs, /wing-overlay-ai/);
  assert.match(dlgJs, /pointer:\s*coarse/);
  assert.match(editorJs, /setPointerCapture/);
});
