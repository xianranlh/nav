const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const {
  computeWingLayout,
  shouldCompactSecondary,
  NavigationHomeUIFactory,
} = require("../js/ui/navigation-home.ui.js");

function createMiniDom({ innerWidth = 1600 } = {}) {
  const observers = [];
  const winListeners = new Map();
  const docListeners = new Map();

  function createClassList(el) {
    const set = new Set();
    const notify = () => notifyObservers(el, "class");
    return {
      _set: set,
      add(...names) {
        let changed = false;
        for (const n of names) {
          if (n && !set.has(n)) { set.add(n); changed = true; }
        }
        if (changed) notify();
      },
      remove(...names) {
        let changed = false;
        for (const n of names) {
          if (set.delete(n)) changed = true;
        }
        if (changed) notify();
      },
      toggle(name, force) {
        const next = force === undefined ? !set.has(name) : Boolean(force);
        const had = set.has(name);
        if (next) set.add(name);
        else set.delete(name);
        if (had !== next) notify();
        return next;
      },
      contains(name) { return set.has(name); },
      toArray() { return [...set]; },
    };
  }

  function notifyObservers(target, attrName) {
    for (const obs of observers) {
      for (const watch of obs.watches) {
        const matchTarget = watch.target === target || (watch.options?.subtree && isDescendant(watch.target, target));
        if (!matchTarget) continue;
        if (watch.options?.attributes) {
          const filter = watch.options.attributeFilter;
          if (!filter || filter.includes(attrName)) {
            obs.queue.push({ type: "attributes", target, attributeName: attrName });
          }
        }
      }
    }
  }

  function isDescendant(parent, child) {
    let cur = child?.parentNode;
    while (cur) {
      if (cur === parent) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function flushObservers() {
    for (let guard = 0; guard < 10; guard++) {
      let ran = false;
      for (const obs of observers) {
        if (obs.queue.length) {
          const records = obs.queue.splice(0);
          ran = true;
          obs.callback(records, obs);
        }
      }
      if (!ran) break;
    }
  }

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.watches = [];
      this.queue = [];
      observers.push(this);
    }
    observe(target, options) {
      this.watches.push({ target, options: options || {} });
    }
    takeRecords() {
      return this.queue.splice(0);
    }
    disconnect() {
      this.watches = [];
      this.queue = [];
    }
  }

  function matchesSelector(el, sel) {
    const s = sel.trim();
    if (!s || !el) return false;
    if (s.includes(",")) return s.split(",").some((part) => matchesSelector(el, part));
    if (s.startsWith("#")) return el.id === s.slice(1);
    if (s.startsWith(".")) return el.classList.contains(s.slice(1));
    if (s.startsWith("[") && s.endsWith("]")) {
      const inner = s.slice(1, -1);
      const eqIdx = inner.indexOf("=");
      if (eqIdx < 0) return el.attributes.has(inner);
      const key = inner.slice(0, eqIdx);
      const val = inner.slice(eqIdx + 1).replace(/^"|"$/g, "");
      return el.getAttribute(key) === val;
    }
    return el.tagName === s.toUpperCase();
  }

  function parseSimpleHtml(html) {
    const nodes = [];
    const stack = [{ children: nodes }];
    const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
    let match;
    while ((match = tokenRe.exec(html))) {
      const [, closing, tag, attrStr, selfClose, text] = match;
      if (text) {
        const parent = stack[stack.length - 1];
        if (parent.el) parent.el.textContent += text;
        continue;
      }
      if (closing) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = createElement(tag);
      const attrRe = /([a-zA-Z0-9:-]+)(?:="([^"]*)")?/g;
      let am;
      while ((am = attrRe.exec(attrStr || ""))) {
        const [, k, v] = am;
        if (k === "id") el.id = v || "";
        else if (k === "class") {
          for (const c of (v || "").split(/\s+/).filter(Boolean)) el.classList.add(c);
        } else if (k === "hidden") {
          el._hidden = true;
          el.attributes.set("hidden", "");
        } else if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el._dataset[camel] = v ?? "";
          el.attributes.set(k, v ?? "");
        } else {
          el.attributes.set(k, v ?? "");
        }
      }
      const parent = stack[stack.length - 1];
      if (parent.el) parent.el.append(el);
      else parent.children.push(el);
      const voidTag = /^(img|input|br|hr|line|circle|rect|polygon|polyline|path)$/i.test(tag);
      if (!selfClose && !voidTag) stack.push({ el, children: el.children });
    }
    return nodes;
  }

  function createElement(tagName, id = "", classes = []) {
    const listeners = new Map();
    const styleProps = new Map();
    const attributes = new Map();
    const rawDataset = {};
    let _hidden = false;
    let _textContent = "";

    const style = new Proxy({}, {
      get(_target, prop) {
        if (prop === "setProperty") return (k, v) => styleProps.set(k, String(v));
        if (prop === "getPropertyValue") return (k) => styleProps.get(k) || "";
        return styleProps.get(prop) || "";
      },
      set(_target, prop, value) {
        styleProps.set(prop, value == null ? "" : String(value));
        return true;
      },
    });

    const el = {
      tagName: String(tagName || "DIV").toUpperCase(),
      id,
      parentNode: null,
      children: [],
      attributes,
      _dataset: rawDataset,
      style,
      value: "",
      disabled: false,
      src: "",
      open: false,
      offsetWidth: 420,
      scrollHeight: 40,
      clientHeight: 200,
      scrollTop: 0,
      focused: false,
      closed: false,
      get _hidden() { return _hidden; },
      set _hidden(v) { _hidden = Boolean(v); },
      get hidden() { return _hidden; },
      set hidden(v) {
        const next = Boolean(v);
        if (_hidden !== next) {
          _hidden = next;
          if (next) attributes.set("hidden", "");
          else attributes.delete("hidden");
          notifyObservers(el, "hidden");
        }
      },
      get textContent() {
        if (this.children.length && !_textContent) {
          return this.children.map((c) => c.textContent).join("");
        }
        return _textContent;
      },
      set textContent(v) {
        _textContent = String(v ?? "");
      },
      get className() { return this.classList.toArray().join(" "); },
      set className(v) {
        this.classList._set.clear();
        for (const c of String(v || "").split(/\s+/).filter(Boolean)) this.classList._set.add(c);
        notifyObservers(el, "class");
      },
      get innerHTML() { return this._innerHTML || ""; },
      set innerHTML(html) {
        this._innerHTML = String(html || "");
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        _textContent = "";
        for (const child of parseSimpleHtml(this._innerHTML)) this.append(child);
      },
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === document.body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      append(...nodes) {
        for (const node of nodes) {
          if (!node) continue;
          if (node.parentNode) {
            const idx = node.parentNode.children.indexOf(node);
            if (idx >= 0) node.parentNode.children.splice(idx, 1);
          }
          node.parentNode = this;
          this.children.push(node);
        }
      },
      appendChild(node) { this.append(node); return node; },
      prepend(...nodes) {
        for (let i = nodes.length - 1; i >= 0; i--) {
          const node = nodes[i];
          if (!node) continue;
          if (node.parentNode) {
            const idx = node.parentNode.children.indexOf(node);
            if (idx >= 0) node.parentNode.children.splice(idx, 1);
          }
          node.parentNode = this;
          this.children.unshift(node);
        }
      },
      insertBefore(node, ref) {
        if (!node) return node;
        if (node.parentNode) {
          const idx = node.parentNode.children.indexOf(node);
          if (idx >= 0) node.parentNode.children.splice(idx, 1);
        }
        node.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, node);
        else this.children.push(node);
        return node;
      },
      after(node) {
        if (!this.parentNode || !node) return;
        const idx = this.parentNode.children.indexOf(this);
        if (node.parentNode) {
          const old = node.parentNode.children.indexOf(node);
          if (old >= 0) node.parentNode.children.splice(old, 1);
        }
        node.parentNode = this.parentNode;
        this.parentNode.children.splice(idx + 1, 0, node);
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      },
      setAttribute(k, v) {
        const val = String(v);
        attributes.set(k, val);
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          rawDataset[camel] = val;
        }
        notifyObservers(el, k);
      },
      getAttribute(k) { return attributes.has(k) ? attributes.get(k) : null; },
      removeAttribute(k) {
        attributes.delete(k);
        if (k === "src") this.src = "";
        notifyObservers(el, k);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const event = ev || {};
        event.target = event.target || this;
        event.currentTarget = this;
        event.preventDefault = event.preventDefault || (() => { event.defaultPrevented = true; });
        for (const fn of listeners.get(event.type) || []) fn(event);
        return !event.defaultPrevented;
      },
      click() { this.dispatchEvent({ type: "click", target: this }); },
      focus() { this.focused = true; },
      close() { this.open = false; this.closed = true; },
      scrollIntoView() {},
      getBoundingClientRect() { return { top: 40, left: 100, width: 420, height: 600 }; },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains(other) {
        return other === this || isDescendant(this, other);
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const parts = sel.trim().split(/\s+/);
        const results = [];
        function walk(node) {
          for (const child of node.children) {
            if (matchesChain(child, parts)) results.push(child);
            walk(child);
          }
        }
        walk(this);
        return results;
      },
    };

    el.classList = createClassList(el);
    for (const c of classes) el.classList._set.add(c);

    el.dataset = new Proxy(rawDataset, {
      get(target, prop) { return target[prop]; },
      set(target, prop, value) {
        const attr = "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
        const next = String(value);
        const prev = target[prop];
        target[prop] = next;
        attributes.set(attr, next);
        if (prev !== next) notifyObservers(el, attr);
        return true;
      },
    });

    return el;
  }

  function matchesChain(node, parts) {
    if (!matchesSelector(node, parts[parts.length - 1])) return false;
    let idx = parts.length - 2;
    let cur = node.parentNode;
    while (idx >= 0 && cur) {
      if (matchesSelector(cur, parts[idx])) idx--;
      cur = cur.parentNode;
    }
    return idx < 0;
  }

  const body = createElement("BODY");
  const document = {
    body,
    createElement: (tag) => createElement(tag),
    querySelector: (sel) => (matchesSelector(body, sel) ? body : body.querySelector(sel)),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of docListeners.get(ev.type) || []) fn(ev);
    },
  };

  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  class FakeEvent {
    constructor(type) { this.type = type; }
  }

  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };

  const windowObj = {
    innerWidth,
    innerHeight: 900,
    document,
    localStorage,
    CustomEvent: FakeCustomEvent,
    Event: FakeEvent,
    MutationObserver: FakeMutationObserver,
    ResizeObserver: class { observe() {} disconnect() {} },
    matchMedia: (q) => ({
      matches: q.includes("600") ? windowObj.innerWidth <= 600 : windowObj.innerWidth <= 1023,
      addEventListener() {},
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
      return true;
    },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  };

  return {
    window: windowObj,
    document,
    createElement,
    flushObservers,
    localStorage,
    FakeCustomEvent,
    FakeEvent,
    FakeMutationObserver,
  };
}

function buildHomeHarness({ innerWidth = 1600 } = {}) {
  const dom = createMiniDom({ innerWidth });
  const { window: win, document: doc, createElement } = dom;

  const mainContent = createElement("MAIN", "main-content", ["app"]);
  const headerBar = createElement("HEADER", "", ["glass", "header-bar"]);
  const toolbar = createElement("SECTION", "", ["toolbar"]);
  const toolbarLeft = createElement("DIV", "", ["toolbar-left"]);
  const btnAdd = createElement("BUTTON", "btn-add", ["chip"]);
  const btnAddGroup = createElement("BUTTON", "btn-add-group", ["chip"]);
  const btnImport = createElement("BUTTON", "btn-import", ["chip"]);
  const exportWrap = createElement("DIV", "", ["chip", "chip-menu"]);
  const btnExport = createElement("BUTTON", "btn-export");
  exportWrap.append(btnExport);
  const btnImportJson = createElement("BUTTON", "btn-import-json", ["chip"]);
  const filterWrap = createElement("DIV", "", ["filter-wrap", "nav-search"]);
  const filterInput = createElement("INPUT", "filter-input", ["filter-input"]);
  filterWrap.append(filterInput);
  toolbarLeft.append(btnAdd, btnAddGroup, btnImport, exportWrap, btnImportJson, filterWrap);

  const toolbarRight = createElement("DIV", "", ["toolbar-right"]);
  const btnInstall = createElement("BUTTON", "btn-install-app", ["topbar-btn"]);
  const btnCalendar = createElement("BUTTON", "btn-calendar", ["topbar-btn"]);
  const btnTodo = createElement("BUTTON", "btn-todo", ["topbar-btn"]);
  const btnKnowledge = createElement("BUTTON", "btn-knowledge", ["topbar-btn"]);
  const btnTheme = createElement("BUTTON", "btn-theme", ["topbar-btn"]);
  const btnSettings = createElement("BUTTON", "btn-settings", ["topbar-btn"]);
  const btnLogout = createElement("BUTTON", "btn-logout", ["topbar-btn"]);
  toolbarRight.append(btnInstall, btnCalendar, btnTodo, btnKnowledge, btnTheme, btnSettings, btnLogout);
  toolbar.append(toolbarLeft, toolbarRight);

  const topRow = createElement("SECTION", "top-row", ["top-row"]);
  const starredCard = createElement("SECTION", "starred-card");
  starredCard.hidden = true;
  const recentCard = createElement("SECTION", "recent-card");
  recentCard.hidden = true;
  const weatherCard = createElement("SECTION", "weather-card");
  weatherCard.hidden = true;
  const wActive = createElement("SPAN", "w-active-name"); wActive.textContent = "上海";
  const wTemp = createElement("SPAN", "w-temp"); wTemp.textContent = "22";
  weatherCard.append(wActive, wTemp);
  topRow.append(starredCard, recentCard, weatherCard);

  const upcomingCard = createElement("SECTION", "upcoming-card");
  upcomingCard.hidden = true;
  const upcomingExpand = createElement("BUTTON", "upcoming-expand");
  upcomingCard.append(upcomingExpand);

  const matrixHome = createElement("SECTION", "priority-matrix-home", ["priority-home", "is-empty"]);
  matrixHome.dataset.count = "0";

  const groupTabs = createElement("NAV", "group-tabs", ["group-tabs"]);
  const groupsContainer = createElement("SECTION", "groups-container", ["groups"]);
  mainContent.append(headerBar, toolbar, topRow, upcomingCard, matrixHome, groupTabs, groupsContainer);

  const musicFab = createElement("BUTTON", "music-fab", ["music-fab"]);
  const musicPanel = createElement("ASIDE", "music-panel", ["music-panel"]);
  musicPanel.hidden = true;
  const musicPlay = createElement("BUTTON", "music-play");
  const musicTitle = createElement("DIV", "music-title");
  musicPanel.append(musicPlay, musicTitle);

  const aiFab = createElement("BUTTON", "ai-fab", ["ai-fab"]);
  const aiPanel = createElement("ASIDE", "ai-panel", ["ai-panel"]);
  aiPanel.hidden = true;

  const dlgTools = createElement("DIALOG", "dialog-nav-tools");
  const toolGrid = createElement("DIV", "nav-tool-grid", ["nav-tool-grid"]);
  const toolWidgets = createElement("DIV", "nav-tool-widgets");
  dlgTools.append(toolGrid, toolWidgets);

  const dlgManage = createElement("DIALOG", "dialog-nav-manage");
  const manageGrid = createElement("DIV", "nav-management-grid");
  dlgManage.append(manageGrid);

  const dlgQuick = createElement("DIALOG", "dialog-nav-quick");
  const quickTitle = createElement("H3", "nav-quick-title");
  const quickFull = createElement("DIV", "nav-quick-full");
  dlgQuick.append(quickTitle, quickFull);

  doc.body.append(mainContent, musicFab, musicPanel, aiFab, aiPanel, dlgTools, dlgManage, dlgQuick);

  const toasts = [];
  const mountedScopes = [];
  const ctx = {
    window: win,
    document: doc,
    matchMedia: win.matchMedia,
    MutationObserver: win.MutationObserver,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    requestAnimationFrame: win.requestAnimationFrame,
    setTimeout: win.setTimeout,
    Dlg: { open(d) { if (d) d.open = true; } },
    HomepageLayout: {
      collectStarredLinks: () => [],
      collectRecentLinks: () => [],
    },
  };
  win.AstralIcons = { mountAll(scope) { mountedScopes.push(scope); } };

  const source = fs.readFileSync(path.join(ROOT, "js/ui/navigation-home.ui.js"), "utf8");
  vm.createContext(ctx);
  vm.runInContext(source, ctx);

  const ui = win.NavigationHomeUIFactory({
    $: (sel) => doc.querySelector(sel),
    Store: { settings: { showStarred: true, showRecent: true, newTab: true }, state: { groups: [] } },
    escapeHtml: (s) => String(s),
    recordRecentUsage: () => {},
    toast: (msg) => toasts.push(msg),
  });
  ui.init();

  return {
    dom, win, doc, ui, toasts, mountedScopes,
    nodes: {
      mainContent, headerBar, toolbar, musicFab, musicPanel, aiFab, aiPanel,
      matrixHome, groupTabs, groupsContainer, toolGrid, manageGrid,
      btnCalendar, btnTodo, btnKnowledge, btnTheme, btnSettings,
      btnInstall, btnLogout, btnAdd, filterWrap,
    },
  };
}

// =========================================================================
// 1. Pure function tests: computeWingLayout across all 4 viewport tiers
// =========================================================================

test("computeWingLayout: vw >= 1520 (xl) handles single, dual, and expanded AI", () => {
  const closed = computeWingLayout({ viewportWidth: 1600, musicOpen: false, aiOpen: false });
  assert.equal(closed.tier, "xl");
  assert.equal(closed.musicDocked, false);
  assert.equal(closed.aiDocked, false);
  assert.equal(closed.bothDocked, false);
  assert.equal(closed.musicWidth, 0);
  assert.equal(closed.aiWidth, 0);

  const leftOnly = computeWingLayout({ viewportWidth: 1600, musicOpen: true, aiOpen: false });
  assert.equal(leftOnly.musicDocked, true);
  assert.equal(leftOnly.aiDocked, false);
  assert.equal(leftOnly.bothDocked, false);
  assert.equal(leftOnly.musicWidth, 368);
  assert.equal(leftOnly.aiWidth, 0);
  assert.equal(leftOnly.bodyClasses["wing-music-docked"], true);
  assert.equal(leftOnly.bodyClasses["wings-both-docked"], false);

  const rightOnly = computeWingLayout({ viewportWidth: 1600, musicOpen: false, aiOpen: true });
  assert.equal(rightOnly.aiDocked, true);
  assert.equal(rightOnly.musicDocked, false);
  assert.equal(rightOnly.aiWidth, 396);
  assert.equal(rightOnly.bodyClasses["wing-ai-docked"], true);

  const dual = computeWingLayout({ viewportWidth: 1600, musicOpen: true, aiOpen: true });
  assert.equal(dual.musicDocked, true);
  assert.equal(dual.aiDocked, true);
  assert.equal(dual.bothDocked, true);
  assert.equal(dual.musicOverlay, false);
  assert.equal(dual.aiOverlay, false);
  assert.equal(dual.musicWidth, 340);
  assert.equal(dual.aiWidth, 368);
  assert.equal(dual.bodyClasses["wings-both-docked"], true);

  const dualAiExpanded = computeWingLayout({
    viewportWidth: 1600, musicOpen: true, aiOpen: true, aiExpanded: true,
  });
  assert.equal(dualAiExpanded.musicDocked, true);
  assert.equal(dualAiExpanded.musicWidth, 368);
  assert.equal(dualAiExpanded.aiOpen, true);
  assert.equal(dualAiExpanded.aiExpanded, true);
  assert.equal(dualAiExpanded.aiDocked, false);
  assert.equal(dualAiExpanded.bothDocked, false);
  assert.equal(dualAiExpanded.aiOverlay, false);
  assert.equal(dualAiExpanded.bodyClasses["wing-ai-docked"], false);
  assert.equal(dualAiExpanded.bodyClasses["wings-both-docked"], false);
  assert.equal(dualAiExpanded.bodyClasses["ai-open"], true);
});

test("computeWingLayout: 1320 <= vw < 1520 (lg) narrows dual wings without overlay", () => {
  const left = computeWingLayout({ viewportWidth: 1400, musicOpen: true, aiOpen: false });
  assert.equal(left.tier, "lg");
  assert.equal(left.musicDocked, true);
  assert.equal(left.musicWidth, 348);

  const right = computeWingLayout({ viewportWidth: 1400, musicOpen: false, aiOpen: true });
  assert.equal(right.aiDocked, true);
  assert.equal(right.aiWidth, 368);

  const dual = computeWingLayout({ viewportWidth: 1400, musicOpen: true, aiOpen: true });
  assert.equal(dual.bothDocked, true);
  assert.equal(dual.musicWidth, 316);
  assert.equal(dual.aiWidth, 336);
  assert.equal(dual.musicOverlay, false);
  assert.equal(dual.aiOverlay, false);

  // Exact boundary checks
  assert.equal(computeWingLayout({ viewportWidth: 1520, musicOpen: true, aiOpen: true }).tier, "xl");
  assert.equal(computeWingLayout({ viewportWidth: 1519, musicOpen: true, aiOpen: true }).tier, "lg");
  assert.equal(computeWingLayout({ viewportWidth: 1320, musicOpen: true, aiOpen: true }).bothDocked, true);
});

test("computeWingLayout: 1080 <= vw < 1320 (md) docks single wing and honors lastOpened when both open", () => {
  const singleMusic = computeWingLayout({ viewportWidth: 1200, musicOpen: true, aiOpen: false });
  assert.equal(singleMusic.tier, "md");
  assert.equal(singleMusic.musicDocked, true);
  assert.equal(singleMusic.musicWidth, 332);
  assert.equal(singleMusic.musicOverlay, false);

  const singleAi = computeWingLayout({ viewportWidth: 1200, musicOpen: false, aiOpen: true });
  assert.equal(singleAi.aiDocked, true);
  assert.equal(singleAi.aiWidth, 352);
  assert.equal(singleAi.aiOverlay, false);

  const bothMusicLast = computeWingLayout({
    viewportWidth: 1200, musicOpen: true, aiOpen: true, lastOpened: "music",
  });
  assert.equal(bothMusicLast.bothDocked, false);
  assert.equal(bothMusicLast.musicDocked, true);
  assert.equal(bothMusicLast.musicWidth, 332);
  assert.equal(bothMusicLast.aiDocked, false);
  assert.equal(bothMusicLast.aiOverlay, true);
  assert.equal(bothMusicLast.musicOverlay, false);

  const bothAiLast = computeWingLayout({
    viewportWidth: 1200, musicOpen: true, aiOpen: true, lastOpened: "ai",
  });
  assert.equal(bothAiLast.bothDocked, false);
  assert.equal(bothAiLast.aiDocked, true);
  assert.equal(bothAiLast.aiWidth, 352);
  assert.equal(bothAiLast.musicDocked, false);
  assert.equal(bothAiLast.musicOverlay, true);
  assert.equal(bothAiLast.aiOverlay, false);

  // When AI is fullscreen expanded, music stays docked instead of being demoted to overlay
  const bothAiExpanded = computeWingLayout({
    viewportWidth: 1200, musicOpen: true, aiOpen: true, aiExpanded: true, lastOpened: "ai",
  });
  assert.equal(bothAiExpanded.musicDocked, true);
  assert.equal(bothAiExpanded.musicOverlay, false);
  assert.equal(bothAiExpanded.aiDocked, false);
  assert.equal(bothAiExpanded.aiOverlay, false);

  // Exact boundaries
  assert.equal(computeWingLayout({ viewportWidth: 1319, musicOpen: true, aiOpen: true, lastOpened: "music" }).bothDocked, false);
  assert.equal(computeWingLayout({ viewportWidth: 1080, musicOpen: true, aiOpen: false }).musicDocked, true);
});

test("computeWingLayout: vw < 1080 (sm) degrades all open panels to overlay drawers", () => {
  const left = computeWingLayout({ viewportWidth: 900, musicOpen: true, aiOpen: false });
  assert.equal(left.tier, "sm");
  assert.equal(left.musicDocked, false);
  assert.equal(left.musicOverlay, true);
  assert.equal(left.musicWidth, 0);

  const right = computeWingLayout({ viewportWidth: 900, musicOpen: false, aiOpen: true });
  assert.equal(right.aiDocked, false);
  assert.equal(right.aiOverlay, true);
  assert.equal(right.aiWidth, 0);

  const both = computeWingLayout({ viewportWidth: 900, musicOpen: true, aiOpen: true, lastOpened: "ai" });
  assert.equal(both.musicDocked, false);
  assert.equal(both.aiDocked, false);
  assert.equal(both.bothDocked, false);
  assert.equal(both.musicOverlay, true);
  assert.equal(both.aiOverlay, true);

  const expandedNarrow = computeWingLayout({ viewportWidth: 900, musicOpen: false, aiOpen: true, aiExpanded: true });
  assert.equal(expandedNarrow.aiDocked, false);
  assert.equal(expandedNarrow.aiOverlay, false);
  assert.equal(expandedNarrow.aiOpen, true);
  assert.equal(expandedNarrow.aiExpanded, true);

  assert.equal(computeWingLayout({ viewportWidth: 1079, musicOpen: true, aiOpen: false }).musicDocked, false);
});

test("shouldCompactSecondary collapses priority matrix when empty, narrow, or any wing is docked", () => {
  assert.equal(shouldCompactSecondary({ viewportWidth: 1440, matrixEmpty: false, musicDocked: false, aiDocked: false }), false);
  assert.equal(shouldCompactSecondary({ viewportWidth: 1180, matrixEmpty: false, musicDocked: false, aiDocked: false }), false);
  assert.equal(shouldCompactSecondary({ viewportWidth: 1179, matrixEmpty: false, musicDocked: false, aiDocked: false }), true);
  assert.equal(shouldCompactSecondary({ viewportWidth: 1600, matrixEmpty: true, musicDocked: false, aiDocked: false }), true);
  assert.equal(shouldCompactSecondary({ viewportWidth: 1600, matrixEmpty: false, musicDocked: true, aiDocked: false }), true);
  assert.equal(shouldCompactSecondary({ viewportWidth: 1600, matrixEmpty: false, musicDocked: false, aiDocked: true }), true);
  assert.equal(typeof NavigationHomeUIFactory.computeWingLayout, "function");
});

// =========================================================================
// 2. Static contract verification for index.html, sw.js, and music/matrix hooks
// =========================================================================

test("index.html and sw.js remove all pet references, expose wing labels, and unify workspace-v1 version", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");

  assert.doesNotMatch(html, /pet-widget\.css|id="btn-pet"|pet\.html|js\/pet-/i);
  assert.doesNotMatch(sw, /pet\.html|pet-studio|pet-widget|styles\/pet\.css|js\/pet-|assets\/pet\//i);

  assert.match(sw, /const VERSION = "20261231-fastnav-v1";/);
  assert.match(sw, /const CACHE_VERSION = VERSION;/);

  // #music-fab & #ai-fab preserve SVG ui-ico and add .wing-fab-label
  const musicFabBlock = /<button[^>]*id="music-fab"[\s\S]*?<\/button>/.exec(html)?.[0] || "";
  const aiFabBlock = /<button[^>]*id="ai-fab"[\s\S]*?<\/button>/.exec(html)?.[0] || "";
  assert.match(musicFabBlock, /class="music-fab-icon ui-ico"/);
  assert.match(musicFabBlock, /<span class="wing-fab-label">音乐<\/span>/);
  assert.match(aiFabBlock, /class="ai-fab-icon ui-ico"/);
  assert.match(aiFabBlock, /<span class="wing-fab-label">AI 对话<\/span>/);

  // All updated static resources carry ?v=20261231-fastnav-v1
  const versionedAssets = [
    "styles.css",
    "styles/knowledge.css",
    "styles/unified.css",
    "styles/navigation-home.css",
    "styles/music-lyrics.css",
    "styles/music-player.css",
    "styles/ai-workspace.css",
    "styles/ai-conversation.css",
    "styles/priority-matrix.css",
    "styles/search-fields.css",
    "themes/sakura.css",
    "themes/q-anime.css",
    "themes/dark-minimal.css",
    "themes/paper.css",
    "themes/xuanbird.css",
    "themes/liquid-glass.css",
    "js/astral-icons.js",
    "js/ai-markdown.js",
    "js/ai-image-api.js",
    "js/ai.js",
    "js/ai-tasks.js",
    "js/sync.js",
    "js/sakura-remote.js",
    "js/music.js",
    "js/ui/knowledge.ui.js",
    "js/ui/ai-media-viewer.js",
    "js/ui/ai-council.ui.js",
    "js/ui/ai-generation.ui.js",
    "js/ui/ai-chat.ui.js",
    "js/ui/ai-archive.ui.js",
    "js/ui/ai-conversation.ui.js",
    "js/ui/ai-settings.ui.js",
    "js/ui/ai.ui.js",
    "js/ui/priority-matrix.ui.js",
    "js/ui/navigation-home.ui.js",
    "js/app.js",
  ];
  for (const asset of versionedAssets) {
    assert.ok(
      html.includes(`${asset}?v=20261231-fastnav-v1`),
      `index.html should version ${asset} to 20261231-fastnav-v1`,
    );
  }

  // Every text-like input has autocomplete and no ASCII "..." placeholders
  const inputs = html.match(/<input\b[^>]*>/g) || [];
  const textInputs = inputs.filter((tag) => !/type="(hidden|file|checkbox|radio|range|color)"/.test(tag));
  for (const tag of textInputs) {
    assert.match(tag, /\bautocomplete=/, `missing autocomplete on ${tag}`);
  }
  assert.doesNotMatch(html, /placeholder="[^"]*\.\.\./);
});

test("music.js and priority-matrix.ui.js expose required workspace visibility/update hooks", () => {
  const musicSrc = fs.readFileSync(path.join(ROOT, "js/music.js"), "utf8");
  const matrixSrc = fs.readFileSync(path.join(ROOT, "js/ui/priority-matrix.ui.js"), "utf8");
  const aiSrc = fs.readFileSync(path.join(ROOT, "js/ui/ai-chat.ui.js"), "utf8");

  assert.match(musicSrc, /emit\("music:visibility",\s*\{\s*open:\s*true\s*\}\)/);
  assert.match(musicSrc, /emit\("music:visibility",\s*\{\s*open:\s*false\s*\}\)/);

  assert.match(matrixSrc, /home\.dataset\.count\s*=\s*String\(all\.length\)/);
  assert.match(matrixSrc, /home\.classList\.toggle\("is-empty",\s*all\.length === 0\)/);
  assert.match(matrixSrc, /priority-matrix:updated/);

  assert.doesNotMatch(aiSrc, /emitPetEvent|SakuraPetEvents|nav:pet:toggle|\/\^\\\/pet\$/);
  assert.match(aiSrc, /ai:visibility/);
  assert.match(aiSrc, /is-busy/);
});

// =========================================================================
// 3. End-to-end controller tests: NavigationHomeUIFactory DOM & state sync
// =========================================================================

test("NavigationHomeUIFactory liberates music/AI entries, mounts mini player on body, and builds header + control bar", () => {
  const { doc, win, nodes, mountedScopes } = buildHomeHarness({ innerWidth: 1600 });

  // #music-fab and #ai-fab remain on document.body, never inside #nav-tool-grid
  assert.equal(nodes.musicFab.parentNode, doc.body);
  assert.equal(nodes.aiFab.parentNode, doc.body);
  assert.equal(nodes.toolGrid.contains(nodes.musicFab), false);
  assert.equal(nodes.toolGrid.contains(nodes.aiFab), false);

  // #nav-mini-player is mounted directly on document.body
  const mini = doc.querySelector("#nav-mini-player");
  assert.ok(mini, "#nav-mini-player should exist");
  assert.equal(mini.parentNode, doc.body);
  assert.equal(nodes.mainContent.contains(mini), false);

  // Header bar right side has weather pill, high-frequency .nav-header-tools, and "更多" button
  const headerActions = nodes.headerBar.querySelector(".nav-header-actions");
  assert.ok(headerActions);
  const headerTools = headerActions.querySelector(".nav-header-tools");
  assert.ok(headerTools);
  assert.deepEqual(
    headerTools.children.map((el) => el.id),
    ["btn-calendar", "btn-todo", "btn-knowledge", "btn-theme", "btn-settings"],
  );
  assert.equal(headerActions.querySelector("#nav-tools-open").textContent, "更多");

  // #nav-tool-grid only holds low-frequency tools (matrix, install, logout)
  assert.equal(nodes.toolGrid.children.length, 3);
  assert.equal(nodes.toolGrid.children[0].dataset.openMatrix, "");
  assert.equal(nodes.toolGrid.children[1].id, "btn-install-app");
  assert.equal(nodes.toolGrid.children[2].id, "btn-logout");

  // .nav-control-bar lives between #nav-quick and #groups-container
  const mainCol = doc.querySelector(".nav-main-column");
  const controlBar = mainCol.querySelector(".nav-control-bar");
  assert.ok(controlBar);
  assert.equal(mainCol.children[0].id, "nav-quick");
  assert.equal(mainCol.children[1], controlBar);
  assert.equal(mainCol.children[2].id, "groups-container");
  assert.equal(controlBar.querySelector(".nav-control-tabs").children[0].id, "group-tabs");
  assert.deepEqual(
    controlBar.querySelector(".nav-control-actions").children.map((el) => el.id || el.className),
    ["filter-wrap nav-search", "btn-add", "nav-edit-toggle", "nav-manage-open"],
  );
  assert.equal(nodes.toolbar.hidden, true);
  assert.ok(mountedScopes.includes(nodes.mainContent));
  assert.ok(mountedScopes.includes(nodes.toolGrid));
  assert.ok(win.NavWorkspace && typeof win.NavWorkspace.syncWings === "function" && typeof win.NavWorkspace.getState === "function");
});

test("NavigationHomeUIFactory syncs has-mini-music, edit toggle, wing docking, and matrix smart collapse", () => {
  const { dom, doc, win, nodes } = buildHomeHarness({ innerWidth: 1600 });

  // 1) has-mini-music lifecycle
  assert.equal(doc.body.classList.contains("has-mini-music"), false);
  win.dispatchEvent(new win.CustomEvent("music:state", {
    detail: { track: { id: "t1", name: "Starlight", artists: "Composer" }, playing: true, hasMedia: true },
  }));
  assert.equal(doc.querySelector("#nav-mini-player").hidden, false);
  assert.equal(doc.body.classList.contains("has-mini-music"), true);

  // Opening music panel hides mini player via music-open & clears has-mini-music
  nodes.musicPanel.hidden = false;
  win.dispatchEvent(new win.CustomEvent("music:visibility", { detail: { open: true } }));
  assert.equal(doc.body.classList.contains("music-open"), true);
  assert.equal(doc.body.classList.contains("has-mini-music"), false);
  assert.equal(doc.body.classList.contains("wing-music-docked"), true);
  assert.equal(nodes.musicPanel.classList.contains("is-docked"), true);

  // Closing music panel restores has-mini-music immediately while track is loaded
  nodes.musicPanel.hidden = true;
  win.dispatchEvent(new win.CustomEvent("music:visibility", { detail: { open: false } }));
  assert.equal(doc.body.classList.contains("music-open"), false);
  assert.equal(doc.body.classList.contains("has-mini-music"), true);

  // 2) Edit mode two-way sync (#nav-edit-toggle click + external body[data-edit] mutation like E key)
  const editBtn = doc.querySelector("#nav-edit-toggle");
  assert.equal(editBtn.getAttribute("aria-pressed"), "false");
  editBtn.click();
  assert.equal(doc.body.dataset.edit, "1");
  assert.equal(editBtn.getAttribute("aria-pressed"), "true");
  doc.body.dataset.edit = "0";
  dom.flushObservers();
  assert.equal(editBtn.getAttribute("aria-pressed"), "false");

  // 3) Wing docking + stale inline coordinate clearing + is-expanded handling at vw = 1600
  nodes.aiPanel.style.top = "99px";
  nodes.aiPanel.style.left = "120px";
  nodes.aiPanel.style.width = "880px";
  nodes.aiPanel.style.height = "660px";
  nodes.musicPanel.hidden = false;
  win.dispatchEvent(new win.CustomEvent("music:visibility", { detail: { open: true } }));
  nodes.aiPanel.hidden = false;
  win.dispatchEvent(new win.CustomEvent("ai:visibility", { detail: { open: true, reason: "open" } }));

  assert.equal(doc.body.classList.contains("wings-both-docked"), true);
  assert.equal(nodes.aiPanel.classList.contains("is-docked"), true);
  assert.equal(nodes.aiPanel.style.top, "");
  assert.equal(nodes.aiPanel.style.left, "");
  assert.equal(nodes.aiPanel.style.width, "");
  assert.equal(nodes.aiPanel.style.height, "");

  // AI fullscreen expand releases right dock while keeping left music docked
  nodes.aiPanel.classList.add("is-expanded");
  dom.flushObservers();
  assert.equal(doc.body.classList.contains("wing-ai-docked"), false);
  assert.equal(doc.body.classList.contains("wings-both-docked"), false);
  assert.equal(doc.body.classList.contains("wing-music-docked"), true);
  assert.equal(nodes.aiPanel.classList.contains("is-docked"), false);

  // Restore AI from expanded -> back to both docked
  nodes.aiPanel.classList.remove("is-expanded");
  dom.flushObservers();
  assert.equal(doc.body.classList.contains("wings-both-docked"), true);

  // 4) Breakpoint 1200 (1080..1319): lastOpened wing docks, other degrades to overlay
  win.innerWidth = 1200;
  win.dispatchEvent(new win.Event("resize"));
  assert.equal(doc.body.classList.contains("wing-ai-docked"), true);
  assert.equal(doc.body.classList.contains("wing-overlay-music"), true);
  assert.equal(doc.body.classList.contains("wings-both-docked"), false);

  win.dispatchEvent(new win.CustomEvent("music:visibility", { detail: { open: true } }));
  assert.equal(doc.body.classList.contains("wing-music-docked"), true);
  assert.equal(doc.body.classList.contains("wing-overlay-ai"), true);
  assert.equal(doc.body.classList.contains("wing-ai-docked"), false);

  // 5) Breakpoint 900 (< 1080): both degrade to overlay drawers
  win.innerWidth = 900;
  win.dispatchEvent(new win.Event("resize"));
  assert.equal(doc.body.classList.contains("wing-music-docked"), false);
  assert.equal(doc.body.classList.contains("wing-ai-docked"), false);
  assert.equal(doc.body.classList.contains("wing-overlay-music"), true);
  assert.equal(doc.body.classList.contains("wing-overlay-ai"), true);

  // 6) Priority matrix smart collapse (.nav-workspace.is-compact-secondary)
  const workspace = doc.querySelector(".nav-workspace");
  nodes.musicPanel.hidden = true;
  nodes.aiPanel.hidden = true;
  win.innerWidth = 1600;
  win.dispatchEvent(new win.Event("resize"));
  // Empty matrix => compact
  assert.equal(workspace.classList.contains("is-compact-secondary"), true);

  // Non-empty matrix at 1600 with no wings => 2-column (not compact)
  nodes.matrixHome.classList.remove("is-empty");
  nodes.matrixHome.dataset.count = "3";
  win.dispatchEvent(new win.CustomEvent("priority-matrix:updated", { detail: { count: 3 } }));
  assert.equal(workspace.classList.contains("is-compact-secondary"), false);

  // Docking a wing immediately compacts secondary column
  nodes.musicPanel.hidden = false;
  win.dispatchEvent(new win.CustomEvent("music:visibility", { detail: { open: true } }));
  assert.equal(workspace.classList.contains("is-compact-secondary"), true);

  // Closing wing restores 2-column; narrowing below 1180 compacts again
  nodes.musicPanel.hidden = true;
  win.dispatchEvent(new win.CustomEvent("music:visibility", { detail: { open: false } }));
  assert.equal(workspace.classList.contains("is-compact-secondary"), false);

  win.innerWidth = 1120;
  win.dispatchEvent(new win.Event("resize"));
  assert.equal(workspace.classList.contains("is-compact-secondary"), true);
});

// =========================================================================
// 4. AI chat UI docking, visibility, busy, and drag-guard tests
// =========================================================================

test("ai-chat.ui.js maintains body.ai-open, fab.active/is-busy, ai:visibility, and skips geometry/drag when docked", () => {
  const dom = createMiniDom({ innerWidth: 1600 });
  const { window: win, document: doc, createElement, localStorage } = dom;

  localStorage.setItem("sakura_nav_ai_panel_geom_v1", JSON.stringify({
    top: 88, left: 120, width: 760, height: 600,
  }));

  const panel = createElement("ASIDE", "ai-panel", ["ai-panel"]);
  panel.hidden = true;
  const head = createElement("HEADER", "", ["ai-head"]);
  panel.append(head);
  const fab = createElement("BUTTON", "ai-fab", ["ai-fab"]);
  const messagesEl = createElement("DIV", "ai-messages");
  const input = createElement("TEXTAREA", "ai-input");
  const sendBtn = createElement("BUTTON", "ai-send");
  const stopBtn = createElement("BUTTON", "ai-stop");
  const tipEl = createElement("DIV", "ai-tip");
  const attachInput = createElement("INPUT", "ai-attach-input");
  const attachPreview = createElement("DIV", "ai-attach-preview");
  const modelSel = createElement("SELECT", "ai-model-select");
  modelSel.options = [];
  const personaSel = createElement("SELECT", "ai-persona-select");
  const dlgAI = createElement("DIALOG", "dialog-ai");
  const dlgCouncil = createElement("DIALOG", "dialog-council");
  const formCouncil = createElement("FORM", "form-council");
  const councilBtn = createElement("BUTTON", "ai-council");

  const extraIds = [
    "ai-refresh-models", "ai-find-model", "ai-clear", "ai-export",
    "ai-close", "ai-open-settings", "council-add-member",
    "council-deep-research", "council-concurrency",
  ];
  doc.body.append(
    panel, fab, messagesEl, input, sendBtn, stopBtn, tipEl,
    attachInput, attachPreview, modelSel, personaSel,
    dlgAI, dlgCouncil, formCouncil, councilBtn,
    ...extraIds.map((id) => createElement("BUTTON", id)),
  );

  const visibilityEvents = [];
  win.addEventListener("ai:visibility", (e) => {
    visibilityEvents.push(e.detail);
    // Simulate workspace controller docking the AI panel on open at wide viewport
    if (e.detail.open && !e.detail.expanded) {
      panel.classList.add("is-docked");
      doc.body.classList.add("wing-ai-docked");
    } else {
      panel.classList.remove("is-docked");
      doc.body.classList.remove("wing-ai-docked");
    }
  });

  const ctx = {
    window: win,
    document: doc,
    localStorage,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    MutationObserver: win.MutationObserver,
    ResizeObserver: win.ResizeObserver,
    requestAnimationFrame: win.requestAnimationFrame,
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    AI: {
      AIStore: {
        messages: [],
        data: { providers: [], personas: [], currentPersonaId: "", currentModel: "", council: { enabled: false, members: [] } },
        currentProvider: () => null,
        save() {},
        saveMessages() {},
      },
      getModelStatus: () => ({ kind: "unknown" }),
    },
    Dlg: { open() {} },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/ui/ai-chat.ui.js"), "utf8"), ctx);

  const aiUI = win.createAIChatUI({
    $: (sel) => doc.querySelector(sel),
    $$: (sel) => doc.querySelectorAll(sel),
    toast() {},
    uid: () => "u1",
    escapeHtml: (s) => String(s),
    Store: {},
    render() {},
    Bg: {},
  }, () => {});

  // Pre-seed stale inline coordinates to prove docking clears them on open
  panel.style.top = "50px";
  panel.style.left = "60px";
  panel.style.width = "700px";
  panel.style.height = "500px";

  aiUI.open();
  assert.equal(panel.hidden, false);
  assert.equal(doc.body.classList.contains("ai-open"), true);
  assert.equal(fab.classList.contains("active"), true);
  assert.equal(visibilityEvents[0].open, true);
  assert.equal(panel.style.top, "");
  assert.equal(panel.style.left, "");
  assert.equal(panel.style.width, "");
  assert.equal(panel.style.height, "");

  // Titlebar drag is ignored while docked
  head.dispatchEvent({ type: "mousedown", button: 0, clientX: 200, clientY: 30, target: head });
  assert.equal(panel.classList.contains("ai-dragging"), false);
  assert.equal(panel.style.top, "");

  // Busy state toggles #ai-fab.is-busy
  aiUI.setBusy(true);
  assert.equal(fab.classList.contains("is-busy"), true);
  aiUI.setBusy(false);
  assert.equal(fab.classList.contains("is-busy"), false);

  // Toggling is-expanded notifies workspace via ai:visibility
  panel.classList.add("is-expanded");
  dom.flushObservers();
  assert.equal(visibilityEvents[visibilityEvents.length - 1].expanded, true);

  // Closing clears body.ai-open, fab.active, and emits ai:visibility { open: false }
  aiUI.close();
  assert.equal(panel.hidden, true);
  assert.equal(doc.body.classList.contains("ai-open"), false);
  assert.equal(fab.classList.contains("active"), false);
  assert.equal(visibilityEvents[visibilityEvents.length - 1].open, false);

  // Overlay drawer mode (narrow viewport / dual-wing fallback) also skips stale localStorage geometry
  panel.classList.remove("is-expanded");
  doc.body.classList.add("wing-overlay-ai");
  panel.style.left = "220px";
  panel.style.width = "760px";
  aiUI.open();
  assert.equal(panel.style.left, "");
  assert.equal(panel.style.width, "");
  aiUI.close();
});

test("minimalist layout enforces flush sidebars, frameless header, collapsible lyric options, and full-width AI error cards", () => {
  const navCss = fs.readFileSync(path.join(ROOT, "styles/navigation-home.css"), "utf8");
  const aiCss = fs.readFileSync(path.join(ROOT, "styles/ai-workspace.css"), "utf8");
  const searchCss = fs.readFileSync(path.join(ROOT, "styles/search-fields.css"), "utf8");
  const unifiedCss = fs.readFileSync(path.join(ROOT, "styles/unified.css"), "utf8");
  const convJs = fs.readFileSync(path.join(ROOT, "js/ui/ai-conversation.ui.js"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

  assert.match(
    navCss,
    /\.nav-workspace\.is-compact-secondary[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;[\s\S]*?align-items:\s*stretch;/,
    "single-column flex workspace must stretch children to full width",
  );
  assert.match(
    navCss,
    /html\[data-hero-mode\] body \.app\.nav-focused \.header-bar \.greet h1[\s\S]*?display:\s*none\s*!important;/,
    "verbose greeting heading must stay hidden even in compact hero mode",
  );
  assert.match(
    navCss,
    /\.nav-workspace\.is-secondary-empty \.nav-secondary[\s\S]*?display:\s*none\s*!important;/,
    "empty priority matrix should stay hidden on the homepage",
  );
  assert.match(
    aiCss,
    /#ai-panel \.ai-img-grid\.one[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s*!important;/,
    "single AI image/error card must occupy full width inside narrow docked panel",
  );
  assert.match(html, /id="music-lyric-toggle"[\s\S]*?id="music-lyric-drawer"[^>]*hidden/);
  assert.match(
    searchCss,
    /#dialog-music-search\)\s+\.nav-search\[data-search-field\]\s*>\s*input:is\(:hover,\s*:focus,\s*:focus-visible\)[\s\S]*?box-shadow:\s*none;/,
    "inner search inputs must not render a duplicate focus shadow inside .nav-search",
  );
  assert.match(
    unifiedCss,
    /:not\(\.nav-search__input\):focus/,
    "generic input:focus ring in unified.css must exempt .nav-search__input",
  );
  assert.match(
    convJs,
    /panel\.classList\.contains\('is-docked'\)\s*&&\s*!panel\.classList\.contains\('is-expanded'\)/,
    "docked narrow AI wing should collapse session sidebar by default",
  );

  // Unified search fields & zero double-focus outlines across all dialogs & panels
  const aiConvCss = fs.readFileSync(path.join(ROOT, "styles/ai-conversation.css"), "utf8");
  const kbCss = fs.readFileSync(path.join(ROOT, "styles/knowledge.css"), "utf8");
  const matrixCss = fs.readFileSync(path.join(ROOT, "styles/priority-matrix.css"), "utf8");
  const lyricCss = fs.readFileSync(path.join(ROOT, "styles/music-lyrics.css"), "utf8");

  assert.match(
    html,
    /class="nav-search nav-search--compact music-pl-search" data-search-field[\s\S]*?id="music-list-filter"/,
    "music playlist filter must use the unified .nav-search component",
  );
  assert.match(
    html,
    /class="priority-search nav-search" data-search-field[\s\S]*?id="priority-search"[\s\S]*?id="priority-search-clear" class="nav-search__clear"/,
    "priority matrix search must use the unified .nav-search component",
  );
  assert.doesNotMatch(aiCss, /#ai-panel\s+:focus-visible\b/, "AI workspace must not leak blanket outline onto focused text inputs");
  assert.doesNotMatch(aiConvCss, /#ai-panel\s+:focus-visible\b/, "AI conversation must not leak blanket outline onto focused text inputs");
  assert.doesNotMatch(kbCss, /\.knowledge-search:focus-within\s*\{[^}]*outline:\s*2px/, "knowledge search must not stack an extra outline on .nav-search");
  assert.doesNotMatch(matrixCss, /:is\(button,\s*select,\s*input,\s*summary\):focus-visible/, "priority matrix inputs/selects must use single focus ring without extra outline");
  assert.doesNotMatch(lyricCss, /:is\(select,\s*button\):focus-visible/, "lyric source select must use single focus ring without extra outline");
  assert.match(aiConvCss, /#ai-panel #ai-input:is\(:hover,\s*:focus,\s*:focus-visible\)[\s\S]*?outline:\s*none\s*!important/);
  assert.match(unifiedCss, /html body #dialog-todo #rem-add-input:is\(:hover,\s*:focus,\s*:focus-visible\)[\s\S]*?box-shadow:\s*none/);

  // Site card grids must not use content-visibility:auto (implied paint containment clips hovered cards lifted via translateY)
  const baseCss = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
  assert.doesNotMatch(
    baseCss,
    /#groups-container\s+\.cards\s*\{[^}]*content-visibility:\s*auto/,
    "#groups-container .cards must not enable content-visibility:auto which clips lifted hover cards",
  );
  assert.doesNotMatch(
    baseCss,
    /\.cards\s*>\s*\.card\s*\{[^}]*content-visibility:\s*auto/,
    ".cards > .card must not enable content-visibility:auto",
  );
  assert.match(
    navCss,
    /html body \.nav-focused \.cards\s*\{[\s\S]*?content-visibility:\s*visible;[\s\S]*?contain-intrinsic-size:\s*none;/,
    "navigation-home.css must keep .cards paint containment visible for hover lifts",
  );

  // Card action tooltips & panel edge tooltips must not be clipped by overflow:hidden or panel edges
  assert.match(baseCss, /\.card\s*\{[^}]*overflow:\s*visible;/, ".card must use overflow:visible so .pin/.del tooltips are not clipped");
  assert.match(baseCss, /\.card:hover,\s*\.card:focus-within\s*\{[^}]*z-index:\s*4;/, "hovered/focused cards must raise z-index so corner tooltips float above neighbor cards");
  assert.match(baseCss, /\.card \.pin\[data-tip\]::after[\s\S]*?#ai-sidebar-toggle\[data-tip\]::after\s*\{[^}]*left:\s*0;/);
  assert.match(baseCss, /\.card \.del\[data-tip\]::after[\s\S]*?\.rem-sb-actions \[data-tip\]::after[\s\S]*?\.rem-main-actions \[data-tip\]::after[\s\S]*?right:\s*0;/);
  assert.match(baseCss, /\.ai-foot \[data-tip\]::after,\s*\.ai-sidebar-footer \[data-tip\]::after\s*\{[^}]*bottom:\s*calc\(100% \+ 8px\)/);
  assert.match(baseCss, /\.ai-foot #ai-send\[data-tip\]::after[\s\S]*?right:\s*0;/);
  const mpCss = fs.readFileSync(path.join(ROOT, "styles/music-player.css"), "utf8");
  assert.match(
    mpCss,
    /html\[data-visual-theme="dark-minimal"\] \.ai-foot \[data-tip\]::before[\s\S]*?\.ai-sidebar-footer \[data-tip\]::before[\s\S]*?\.ai-fab\[data-tip\]::before[\s\S]*?border-bottom-color:\s*transparent;/,
    "dark-minimal must preserve downward-pointing arrows on upward AI tooltips",
  );
});
