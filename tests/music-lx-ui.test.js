/* js/music-lx.js 的 UI 夹具测试：在 Node VM 里跑真实的 music-lx.js，
 * 配一个能解析 innerHTML、冒泡事件、管理焦点的最小 DOM。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../js/music-lx.js"), "utf8");
const flush = () => new Promise(setImmediate);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hit = (name, platform, id, extra = {}) => ({
  id: String(id), name, platform, artists: "周杰伦", album: "叶惠美", durationMs: 269000, ...extra,
});
const src = (id, extra = {}) => ({
  id, name: id, type: "lx-script", enabled: true, builtin: false, version: "", author: "", description: "",
  homepage: "", sourceUrl: "", updatedAt: 0, expired: false, expiryReason: "", hasUpdate: false, status: "ok",
  health: { state: "ok", consecutiveFailures: 0, avgLatencyMs: 0, openUntil: 0, lastError: "" },
  platforms: {}, apiBase: "", preset: "", searchPath: "", urlPath: "", lyricPath: "", updateAlert: null, ...extra,
});

/* ===================== 最小 DOM ===================== */
const VOID = new Set(["img", "input", "br", "hr", "meta", "link", "source", "wbr"]);
const decodeEntities = (s) => String(s).replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m, k) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " }[k] ?? m));
const encodeAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const encodeText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

class ClassList {
  constructor(el) { this.el = el; }
  get _set() { return new Set((this.el.attrs.class || "").split(/\s+/).filter(Boolean)); }
  _write(set) { const c = [...set].join(" "); if (c) this.el.attrs.class = c; else delete this.el.attrs.class; }
  add(...names) { const s = this._set; names.forEach((n) => s.add(n)); this._write(s); }
  remove(...names) { const s = this._set; names.forEach((n) => s.delete(n)); this._write(s); }
  contains(n) { return this._set.has(n); }
  toggle(n, force) { const s = this._set; const on = force === undefined ? !s.has(n) : force; if (on) s.add(n); else s.delete(n); this._write(s); return on; }
}

class Text {
  constructor(t) { this.nodeType = 3; this.text = t; this.parentNode = null; }
  get textContent() { return this.text; }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; }
}

class Element {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.children = [];
    this.listeners = {};
    this.style = {};
    this.scrollTop = 0;
    this.hidden = false;
    this.disabled = false;
    this._value = undefined;
    this.classList = new ClassList(this);
    this.parentNode = null;
  }
  get id() { return this.attrs.id || ""; }
  get className() { return this.attrs.class || ""; }
  set className(v) { this.attrs.class = String(v); }
  get type() { return this.attrs.type || ""; }
  set type(v) { this.setAttribute("type", v); }
  get src() { return this.attrs.src || ""; }
  set src(v) { this.setAttribute("src", v); }
  get alt() { return this.attrs.alt || ""; }
  set alt(v) { this.setAttribute("alt", v); }
  get width() { return this.attrs.width || ""; }
  set width(v) { this.setAttribute("width", v); }
  get height() { return this.attrs.height || ""; }
  set height(v) { this.setAttribute("height", v); }
  get loading() { return this.attrs.loading || ""; }
  set loading(v) { this.setAttribute("loading", v); }
  get decoding() { return this.attrs.decoding || ""; }
  set decoding(v) { this.setAttribute("decoding", v); }
  get referrerPolicy() { return this.attrs.referrerpolicy || ""; }
  set referrerPolicy(v) { this.setAttribute("referrerpolicy", v); }
  get dataset() {
    const o = {};
    for (const [k, v] of Object.entries(this.attrs)) {
      if (!k.startsWith("data-")) continue;
      o[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    }
    return o;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "hidden") this.hidden = true; if (k === "disabled") this.disabled = true; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; if (k === "hidden") this.hidden = false; if (k === "disabled") this.disabled = false; }
  get value() { return this._value ?? this.attrs.value ?? ""; }
  set value(v) { this._value = String(v); }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  replaceChildren(...cs) { for (const c of [...this.children]) this.removeChild(c); cs.forEach((c) => this.appendChild(c)); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  get textContent() { return this.children.map((c) => (c.nodeType === 3 ? c.text : c.textContent)).join(""); }
  set textContent(t) { this.replaceChildren(); if (String(t) !== "") this.appendChild(new Text(String(t))); }
  set innerHTML(html) { this.replaceChildren(); parseFragment(String(html), this); }
  get innerHTML() { return this.children.map(serialize).join(""); }
  get outerHTML() { return serialize(this); }
  addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  dispatchEvent(ev) { return dispatch(this, ev); }
  get ownerDocument() { let n = this; while (n) { if (n.tagName === "#DOCUMENT") return n; n = n.parentNode; } return null; }
  get root() { let n = this; while (n.parentNode) n = n.parentNode; return n; }
  focus() { if (!this.disabled && this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
  click() { if (this.disabled) return; return dispatch(this, new FakeEvent("click", { bubbles: true, cancelable: true })); }
  querySelector(s) { return queryAll(this, s)[0] || null; }
  querySelectorAll(s) { return queryAll(this, s); }
  closest(s) { let n = this; while (n && n.nodeType === 1) { if (matches(n, s)) return n; n = n.parentNode; } return null; }
  contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
}

class Document extends Element {
  constructor() {
    super("#document");
    this.body = new Element("body");
    this.appendChild(this.body);
    this.activeElement = null;
    this.readyState = "complete";
  }
  createElement(tag) { return new Element(tag); }
  createTextNode(t) { return new Text(String(t)); }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.defaultPrevented = false;
    this._stop = false;
    this._stopNow = false;
    for (const k of ["key", "code", "altKey", "ctrlKey", "metaKey", "shiftKey"]) if (k in init) this[k] = init[k];
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stop = true; this._stopNow = true; }
}
const key = (k, extra = {}) => new FakeEvent("keydown", { bubbles: true, cancelable: true, key: k, ...extra });

function dispatch(target, ev) {
  ev.target = target;
  let node = target;
  while (node) {
    ev.currentTarget = node;
    const set = node.listeners && node.listeners[ev.type];
    if (set) for (const fn of [...set]) { fn.call(node, ev); if (ev._stopNow) break; }
    if (ev._stop || !ev.bubbles) break;
    node = node.parentNode;
  }
  return !ev.defaultPrevented;
}

const TAG_RE = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+)/g;
const ATTR_RE = /([^\s"'=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function parseFragment(html, root) {
  const stack = [root];
  TAG_RE.lastIndex = 0;
  let m;
  while ((m = TAG_RE.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === m[1].toUpperCase()) { stack.length = i; break; }
      }
    } else if (m[2]) {
      const el = new Element(m[2]);
      ATTR_RE.lastIndex = 0;
      let a;
      while ((a = ATTR_RE.exec(m[3]))) el.setAttribute(a[1], decodeEntities(a[2] ?? a[3] ?? a[4] ?? ""));
      top.appendChild(el);
      if (!VOID.has(el.tagName.toLowerCase()) && !m[4]) stack.push(el);
    } else if (m[5]) {
      const t = new Text(decodeEntities(m[5]));
      t.parentNode = top;
      top.children.push(t);
    }
  }
}

function serialize(n) {
  if (n.nodeType === 3) return encodeText(n.text);
  const tag = n.tagName.toLowerCase();
  let attrs = "";
  for (const [k, v] of Object.entries(n.attrs)) {
    if ((k === "hidden" && !n.hidden) || (k === "disabled" && !n.disabled)) continue;
    attrs += ` ${k}="${encodeAttr(v)}"`;
  }
  if (n.hidden && !("hidden" in n.attrs)) attrs += " hidden";
  if (n.disabled && !("disabled" in n.attrs)) attrs += " disabled";
  const inner = n.children.map(serialize).join("");
  return VOID.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${inner}</${tag}>`;
}

function parseCompound(s) {
  const out = { tag: null, id: null, classes: [], attrs: [] };
  const re = /([a-zA-Z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([\^$*~|]?=)"?([^"\]]*)"?)?\]/g;
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) out.tag = m[1].toUpperCase();
    else if (m[2]) out.id = m[2];
    else if (m[3]) out.classes.push(m[3]);
    else out.attrs.push({ name: m[4], op: m[5] || null, value: m[6] ?? null });
  }
  return out;
}

function matchCompound(el, c) {
  if (c.tag && c.tag !== "*" && el.tagName !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  const classes = (el.attrs.class || "").split(/\s+/);
  for (const cl of c.classes) if (!classes.includes(cl)) return false;
  for (const a of c.attrs) {
    const prop = a.name === "hidden" ? el.hidden : a.name === "disabled" ? el.disabled : null;
    const has = prop !== null ? prop : a.name in el.attrs;
    if (!has) return false;
    if (a.op) {
      const v = prop !== null ? "" : el.attrs[a.name];
      const ok = a.op === "=" ? v === a.value : a.op === "^=" ? v.startsWith(a.value) : a.op === "*=" ? v.includes(a.value) : true;
      if (!ok) return false;
    }
  }
  return true;
}

function matches(el, selector) {
  return selector.split(",").some((part) => {
    const compounds = part.trim().split(/\s+/).filter(Boolean).map(parseCompound);
    if (!compounds.length) return false;
    let node = el;
    let i = compounds.length - 1;
    if (!matchCompound(node, compounds[i])) return false;
    i -= 1;
    while (i >= 0) {
      node = node.parentNode;
      while (node && node.nodeType === 1 && !matchCompound(node, compounds[i])) node = node.parentNode;
      if (!node || node.nodeType !== 1) return false;
      i -= 1;
    }
    return true;
  });
}

function queryAll(root, selector) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children) {
      if (c.nodeType === 1) {
        if (matches(c, selector)) out.push(c);
        walk(c);
      }
    }
  };
  walk(root);
  return out;
}

/* ===================== 播放器 / fetch 桩 ===================== */
function makeMusic({ withAddLxTracks = true, withHasLxTrack = true, supportsNext = true } = {}) {
  let seq = 0;
  const music = {
    data: { tracks: [], current: -1, quality: "320k", searchHistory: [] },
    saves: 0,
    invalidated: 0,
    lxCalls: [],
    batchCalls: [],
    save() { this.saves += 1; },
    invalidatePlaybackUrls() { this.invalidated += 1; },
    currentTrack() { return this.data.tracks[this.data.current] || null; },
    addLxTrack(h, { play = false, next = false } = {}) {
      this.lxCalls.push({ hit: h, play, next });
      let t = this.data.tracks.find((x) => x.kind === "lx" && x.platform === h.platform && x.songId === String(h.id));
      const fresh = !t;
      if (fresh) {
        t = { id: "t" + (++seq), kind: "lx", platform: h.platform, songId: String(h.id), name: h.name };
        this.data.tracks.push(t);
      } else if (supportsNext && next) {
        this.data.tracks.splice(this.data.tracks.indexOf(t), 1);
        this.data.tracks.splice(this.data.current >= 0 ? this.data.current + 1 : this.data.tracks.length, 0, t);
      }
      if (this.data.current < 0) this.data.current = this.data.tracks.length - 1; // 与 music.js 一致
      if (play) this.data.current = this.data.tracks.indexOf(t);
      return t.id;
    },
  };
  if (withAddLxTracks) music.addLxTracks = (hits) => { music.batchCalls.push(hits); return hits.map((h) => music.addLxTrack(h, { play: false })); };
  if (withHasLxTrack) music.hasLxTrack = (h) => music.data.tracks.some((x) => x.kind === "lx" && x.platform === h.platform && x.songId === String(h.id));
  return music;
}

function makeFetch(state) {
  const calls = [];
  let handler = () => null;
  let inFlight = 0;
  let peak = 0;
  const defaults = (call) => {
    const u = new URL(call.url, "https://nav.example");
    if (u.pathname === "/api/music/sources" && call.method === "GET") return json({ ok: true, items: state.sources });
    return null;
  };
  const impl = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || "GET", body: init.body ? JSON.parse(init.body) : undefined, signal: init.signal, headers: init.headers };
    calls.push(call);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      const r = await handler(call);
      return r ?? defaults(call) ?? json({ ok: true, items: [] });
    } finally {
      inFlight -= 1;
    }
  };
  impl.calls = calls;
  impl.handler = (h) => { handler = h; };
  impl.defaults = defaults;
  Object.defineProperty(impl, "peak", { get: () => peak });
  return impl;
}

/* 两个弹窗的 HTML：含 Pod 4 约定的全部锚点 */
const DIALOGS = `
<dialog id="dialog-music-search">
  <form id="form-music-search" onsubmit="return false;">
    <header class="dialog-header mlx-head">
      <h3>搜歌</h3>
      <p class="mlx-head-sub" id="mlx-source-hint">搜索后点一行即可播放</p>
      <button type="button" data-close>关闭</button>
    </header>
    <input id="mlx-q" type="search">
    <button type="submit" id="mlx-search-btn">搜索</button>
    <button type="button" id="mlx-q-clear" hidden>清空</button>
    <div id="mlx-history" hidden></div>
    <div class="mlx-plats" id="mlx-plats" role="radiogroup"></div>
    <select id="mlx-quality"><option value="128k">128k</option><option value="320k" selected>320k</option><option value="flac">flac</option></select>
    <div class="mlx-banner" id="mlx-banner" hidden><p>内置音源已停用。</p><button type="button" id="mlx-go-sources">去接入</button></div>
    <div class="mlx-body" id="mlx-results"></div>
    <div class="dialog-actions mlx-foot">
      <button type="button" id="mlx-more" hidden>再加载 25 首</button>
      <button type="button" data-close>关闭</button>
    </div>
  </form>
</dialog>
<dialog id="dialog-music-sources">
  <form>
    <header><h3>音源</h3><button type="button" data-close>关闭</button></header>
    <p id="mlx-src-feedback" class="mlx-feedback" hidden></p>
    <section><h4>已接入</h4>
      <button type="button" id="mlx-probe-all">全部测试</button>
      <ul id="mlx-source-list"></ul>
    </section>
    <section><h4>洛雪脚本</h4>
      <input id="mlx-script-url" type="url">
      <button type="button" id="mlx-import-script-url">从网址导入</button>
      <button type="button" id="mlx-import-script-file">从文件导入</button>
      <button type="button" id="mlx-replace-script-file">替换脚本文件</button>
      <input type="file" id="mlx-script-file" hidden>
    </section>
    <section><h4>HTTP 音源 API</h4>
      <input id="mlx-api-name"><select id="mlx-api-preset"><option value="query">query</option><option value="lx-api">lx-api</option></select>
      <input id="mlx-api-base" type="url"><input id="mlx-api-search-path"><input id="mlx-api-url-path"><input id="mlx-api-lyric-path">
      <button type="button" id="mlx-import-api">接入这个 API</button>
      <button type="button" id="mlx-api-cancel-edit" hidden>取消</button>
    </section>
    <section><button type="button" id="mlx-import-playlist">选择播放列表文件</button><input type="file" id="mlx-playlist-file" hidden></section>
  </form>
</dialog>
<button type="button" id="music-search">搜歌</button><button type="button" id="music-sources">音源</button>`;

function fixture({ html = DIALOGS, music = makeMusic() } = {}) {
  const document = new Document();
  document.body.innerHTML = html;
  const windowHost = new Element("#window");
  document.parentNode = windowHost;
  const state = { sources: [], messages: [], opened: [], shown: 0, panelVisible: true, confirm: () => true };
  const fetchImpl = makeFetch(state);
  const context = {
    console, AbortController, URLSearchParams, URL, TextEncoder, setTimeout, clearTimeout,
    document,
    requestAnimationFrame: (fn) => fn(),
    fetch: fetchImpl,
    toast: (m) => state.messages.push(String(m)),
    confirm: () => state.confirm(),
    prompt: () => null,
    Dlg: { open: (d) => { state.opened.push(d.id); d.open = true; } },
    Music: music,
    MusicUI: { isVisible: () => state.panelVisible, show: () => { state.shown += 1; state.panelVisible = true; }, render() {} },
  };
  context.window = context;
  context.addEventListener = (type, fn) => windowHost.addEventListener(type, fn);
  context.removeEventListener = (type, fn) => windowHost.removeEventListener(type, fn);
  vm.runInNewContext(SOURCE, context);
  const $ = (s) => document.querySelector(s);
  return { lx: context.MusicLx, document, context, windowHost, music, fetch: fetchImpl, state, $ };
}

const params = (call) => Object.fromEntries(new URL(call.url, "https://nav.example").searchParams);
const pending = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const results = (f) => f.$("#mlx-results");
const more = (f) => f.$("#mlx-more");
const click = (el) => { assert.ok(el, "element to click must exist"); return el.click(); };

/* ===================== P0 · 搜索竞态 / 分页 ===================== */

test("a newer search aborts the older request and discards its late response", async () => {
  const f = fixture();
  const pend = [];
  f.fetch.handler(() => { const d = pending(); pend.push(d); return d.promise; });
  f.$("#mlx-q").value = "晴天";
  const first = f.lx.search();
  await flush();
  f.$("#mlx-q").value = "七里香";
  const second = f.lx.search();
  await flush();
  assert.equal(f.fetch.calls.length, 2);
  assert.equal(f.fetch.calls[0].signal.aborted, true, "the first request must be aborted");
  assert.equal(f.fetch.calls[1].signal.aborted, false);
  assert.equal(f.lx.loading, true);
  assert.equal(results(f).querySelectorAll(".mlx-skeleton").length, 5, "a fresh search renders 5 skeleton rows");

  pend[0].resolve(json({ ok: true, items: [hit("迟到的晴天", "kw", "old")], isEnd: false }));
  await flush();
  assert.equal(f.lx.loading, true, "the stale response must not end the newer search");
  assert.equal(f.lx.items.length, 0, "the stale response must be dropped");
  assert.equal(f.lx.page, 1);

  pend[1].resolve(json({ ok: true, items: [hit("七里香", "wy", "7")], isEnd: true }));
  await Promise.all([first, second]);
  assert.deepEqual(f.lx.items.map((i) => i.name), ["七里香"]);
  assert.equal(f.lx.loadedQ, "七里香");
  assert.equal(f.lx.loadedPlatform, "mix");
  assert.equal(f.lx.loading, false);
  assert.equal(f.lx.isEnd, true);
  assert.match(results(f).innerHTML, /七里香/);
  assert.doesNotMatch(results(f).innerHTML, /迟到/);
});

test("AbortError from an aborted search is ignored and leaves no error behind", async () => {
  const f = fixture();
  f.fetch.handler((call) => new Promise((_, reject) => {
    call.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  }));
  f.$("#mlx-q").value = "晴天";
  const job = f.lx.search();
  await flush();
  click(f.$("#mlx-q-clear"));
  await job;
  assert.equal(f.lx.error, "");
  assert.equal(f.lx.loading, false);
  assert.equal(f.lx.q, "");
  assert.equal(f.lx.items.length, 0);
  assert.equal(f.state.messages.some((m) => /失败/.test(m)), false);
  assert.equal(f.$("#mlx-q").value, "");
  assert.equal(f.$("#mlx-q-clear").hidden, true, "clear button hides once the box is empty");
});

test("clearing the box while loading drops the in-flight result", async () => {
  const f = fixture();
  const d = pending();
  f.fetch.handler(() => d.promise);
  f.$("#mlx-q").value = "晴天";
  const job = f.lx.search();
  await flush();
  click(f.$("#mlx-q-clear"));
  d.resolve(json({ ok: true, items: [hit("晴天", "kw", "1")] }));
  await job;
  assert.equal(f.lx.items.length, 0);
  assert.equal(f.lx.loading, false);
  assert.match(results(f).innerHTML, /输入歌名或歌手/);
});

test("load-more uses loadedQ/loadedPlatform, commits page only on success and keeps the retry UI on failure", async () => {
  const f = fixture();
  const page1 = Array.from({ length: 25 }, (_, i) => hit("晴天" + i, "kw", String(i + 1)));
  let fail = true;
  f.fetch.handler((call) => {
    const p = params(call);
    if (p.page === "1") return json({ ok: true, items: page1, page: 1, isEnd: false });
    if (fail) return json({ ok: false, error: "上游超时" }, 500);
    return json({ ok: true, items: [hit("晴天3", "kw", "3"), ...Array.from({ length: 24 }, (_, i) => hit("新歌" + i, "kw", String(100 + i)))], page: 2, isEnd: false });
  });
  f.lx.platform = "kw";
  f.$("#mlx-q").value = "晴天";
  await f.lx.search();
  assert.equal(f.lx.page, 1);
  assert.equal(f.lx.items.length, 25);
  assert.equal(more(f).hidden, false);

  results(f).scrollTop = 240;
  f.$("#mlx-q").value = "用户随手改掉的词";
  click(more(f));
  assert.equal(f.lx.loadingMore, true);
  assert.equal(more(f).hidden, false, "keep the button visible while loading");
  assert.equal(more(f).disabled, true);
  assert.equal(more(f).getAttribute("aria-busy"), "true");
  assert.equal(more(f).textContent, "加载中…");
  await flush();
  await flush();

  const loadCall = f.fetch.calls[f.fetch.calls.length - 1];
  assert.equal(loadCall.url, "/api/music/search?platform=kw&q=%E6%99%B4%E5%A4%A9&page=2&pageSize=25");
  assert.equal(f.lx.page, 1, "a failed append must not commit the page");
  assert.equal(f.lx.items.length, 25);
  assert.equal(f.lx.loadingMore, false);
  assert.equal(f.lx.appendError, "上游超时");
  assert.equal(more(f).hidden, false);
  assert.equal(more(f).disabled, false);
  assert.equal(more(f).textContent, "重试加载更多");
  assert.match(results(f).innerHTML, /加载更多失败：上游超时/);
  assert.ok(results(f).querySelector('[data-err="retry-more"]'));
  assert.ok(results(f).querySelector('[data-err="mix-more"]'));

  fail = false;
  click(results(f).querySelector('[data-err="retry-more"]'));
  await flush();
  await flush();
  assert.equal(f.lx.page, 2, "the page is committed once the append succeeds");
  assert.equal(f.lx.items.length, 49, "duplicates are merged by platform:id");
  assert.equal(new Set(f.lx.items.map((i) => `${i.platform}:${i.id}`)).size, 49);
  assert.equal(f.lx.appendError, "");
  assert.equal(results(f).scrollTop, 240, "scroll position survives the re-render");
  assert.equal(f.lx.loadedQ, "晴天");
});

test("load-more is ignored while a search or another append is in flight, and hidden at the end", async () => {
  const f = fixture();
  const pend = [];
  f.fetch.handler(() => { const d = pending(); pend.push(d); return d.promise; });
  f.$("#mlx-q").value = "a";
  const job = f.lx.search();
  await flush();
  await f.lx.loadMore();
  assert.equal(f.fetch.calls.length, 1, "no load-more while the first page is loading");
  pend[0].resolve(json({ ok: true, items: [hit("a", "kw", "1")], isEnd: false }));
  await job;
  const a = f.lx.loadMore();
  const b = f.lx.loadMore();
  assert.equal(f.fetch.calls.length, 2, "a second concurrent append is ignored");
  assert.equal(f.lx.loadingMore, true);
  pend[1].resolve(json({ ok: true, items: [], isEnd: true }));
  await Promise.all([a, b]);
  assert.equal(f.lx.page, 2);
  assert.equal(f.lx.isEnd, true);
  assert.equal(more(f).hidden, true, "nothing more to load");
});

/* ===================== P1 · 键盘 / 快捷键 / 结果交互 ===================== */

test("Space on a result no longer bubbles to the global play/pause shortcut", () => {
  const f = fixture();
  const bubbled = [];
  f.context.addEventListener("keydown", (e) => bubbled.push(e.key));
  f.fetch.handler(() => json({ ok: true, items: [hit("晴天", "kw", "1"), hit("七里香", "wy", "2")], isEnd: true }));
  f.$("#mlx-q").value = "晴天";
  return f.lx.search().then(() => {
    const main = results(f).querySelector('[data-idx="0"] .mlx-hit-main-btn');
    main.focus();
    assert.equal(f.document.activeElement, main);
    main.dispatchEvent(key(" ", { code: "Space" }));
    assert.deepEqual(bubbled, [], "the handled Space must stopPropagation");
    assert.deepEqual(f.music.lxCalls.map((c) => ({ play: c.play, next: c.next })), [{ play: true, next: false }]);

    const add = results(f).querySelector('[data-idx="1"] [data-act="add"]');
    add.focus();
    add.dispatchEvent(key(" ", { code: "Space" }));
    add.dispatchEvent(key("Enter"));
    assert.deepEqual(bubbled, [], "Space/Enter on an action button must not bubble either");
    assert.equal(f.music.lxCalls.length, 1, "action buttons rely on their native click");
  });
});

test("arrow keys move focus across results and a / n act on the focused row", async () => {
  const f = fixture();
  f.fetch.handler(() => json({ ok: true, items: [hit("晴天", "kw", "1"), hit("七里香", "wy", "2"), hit("稻香", "kw", "3")], isEnd: true }));
  f.$("#mlx-q").value = "周杰伦";
  await f.lx.search();
  const btns = () => results(f).querySelectorAll(".mlx-hit-main-btn");
  assert.equal(btns().length, 3);
  assert.equal(results(f).querySelector('[data-idx="0"]').getAttribute("role"), null, "rows are not role=button any more");

  const input = f.$("#mlx-q");
  input.focus();
  input.dispatchEvent(key("ArrowDown"));
  assert.equal(f.document.activeElement, btns()[0], "ArrowDown in the box jumps to the first result");

  f.document.activeElement.dispatchEvent(key("ArrowDown"));
  assert.equal(f.document.activeElement, btns()[1]);
  f.document.activeElement.dispatchEvent(key("End"));
  assert.equal(f.document.activeElement, btns()[2]);
  f.document.activeElement.dispatchEvent(key("ArrowDown"));
  assert.equal(f.document.activeElement, btns()[2], "ArrowDown clamps at the end");
  f.document.activeElement.dispatchEvent(key("Home"));
  assert.equal(f.document.activeElement, btns()[0]);
  f.document.activeElement.dispatchEvent(key("ArrowUp"));
  assert.equal(f.document.activeElement, btns()[0], "ArrowUp clamps at the start");

  f.document.activeElement.dispatchEvent(key("a"));
  assert.deepEqual(f.music.lxCalls.map((c) => [c.hit.name, c.play, c.next]), [["晴天", false, false]]);
  assert.equal(f.document.activeElement, btns()[0], "focus is restored after the re-render");
  f.document.activeElement.dispatchEvent(key("n"));
  assert.deepEqual(f.music.lxCalls.map((c) => [c.hit.name, c.play, c.next]), [["晴天", false, false], ["晴天", false, true]]);
  f.document.activeElement.dispatchEvent(key("Enter"));
  assert.deepEqual(f.music.lxCalls.map((c) => [c.hit.name, c.play, c.next]), [["晴天", false, false], ["晴天", false, true], ["晴天", true, false]]);
});

test("Alt+F is bound once in init() and opens the search dialog unless on the pre-auth page", () => {
  const f = fixture();
  assert.equal((f.windowHost.listeners.keydown || new Set()).size, 1, "exactly one global keydown listener");
  assert.equal(f.windowHost.listeners.DOMContentLoaded, undefined, "no duplicate DOMContentLoaded binding");
  f.document.body.dispatchEvent(key("f", { altKey: true }));
  f.document.body.dispatchEvent(key("F", { altKey: true }));
  assert.deepEqual(f.state.opened, ["dialog-music-search", "dialog-music-search"]);
  assert.ok(f.$("#dialog-music-search").open);

  f.state.panelVisible = false;
  f.state.opened.length = 0;
  f.document.body.dispatchEvent(key("f", { altKey: true }));
  assert.equal(f.state.shown, 1, "the music panel is shown when hidden");
  assert.equal(f.state.opened.length, 1);

  f.state.opened.length = 0;
  f.document.body.classList.add("pre-auth");
  f.document.body.dispatchEvent(key("f", { altKey: true }));
  f.document.body.dispatchEvent(key("m", { altKey: true }));
  assert.equal(f.state.opened.length, 0);
  click(f.$("#music-search"));
  click(f.$("#music-sources"));
  assert.deepEqual(f.state.opened, ["dialog-music-search", "dialog-music-sources"]);
});

test("search history persists up to 10 entries and supports chip / delete / clear", async () => {
  const f = fixture();
  f.fetch.handler(() => json({ ok: true, items: [hit("歌", "kw", "1")], isEnd: true }));
  for (const q of ["晴天", "七里香", "稻香"]) {
    f.$("#mlx-q").value = q;
    await f.lx.search();
  }
  assert.deepEqual(f.music.data.searchHistory, ["稻香", "七里香", "晴天"], "newest first");
  assert.equal(f.$("#mlx-history").hidden, false);
  assert.equal(f.$("#mlx-history").querySelectorAll("[data-hist]").length, 3);

  f.$("#mlx-q").value = "晴天";
  await f.lx.search();
  assert.deepEqual(f.music.data.searchHistory, ["晴天", "稻香", "七里香"], "re-searching moves the entry to the front");

  for (let i = 0; i < 10; i++) {
    f.$("#mlx-q").value = "词" + i;
    await f.lx.search();
  }
  assert.equal(f.music.data.searchHistory.length, 10);
  assert.equal(f.music.data.searchHistory[0], "词9");
  assert.ok(f.music.saves >= 14, "every history change is saved");

  f.fetch.calls.length = 0;
  click(f.$("#mlx-history").querySelector('[data-hist="词7"]'));
  await flush();
  assert.equal(params(f.fetch.calls[0]).q, "词7", "clicking a chip searches directly");
  assert.equal(f.$("#mlx-q").value, "词7");
  assert.equal(f.music.data.searchHistory[0], "词7");

  click(f.$("#mlx-history").querySelector('[data-hist-del="词7"]'));
  assert.equal(f.music.data.searchHistory.includes("词7"), false);
  assert.equal(f.$("#mlx-history").querySelectorAll("[data-hist]").length, 9);

  click(f.$("#mlx-history").querySelector("[data-hist-clear]"));
  assert.deepEqual([...f.music.data.searchHistory], []);
  assert.equal(f.$("#mlx-history").hidden, true);
  assert.equal(f.$("#mlx-history").innerHTML, "");
});

test("history chips survive special characters and never render as markup", async () => {
  const f = fixture();
  f.fetch.handler(() => json({ ok: true, items: [], isEnd: true }));
  const evil = '<img src=x onerror="alert(1)">';
  f.$("#mlx-q").value = evil;
  await f.lx.search();
  const box = f.$("#mlx-history");
  assert.equal(box.querySelectorAll("img").length, 0);
  assert.equal(box.querySelector("[data-hist]").dataset.hist, evil);
  assert.equal(f.$("#mlx-history").textContent.includes(evil), true);
});

test("rows show playing / in-list badges, next / add actions and add-all batches every hit", async () => {
  const f = fixture();
  const items = [hit("晴天", "kw", "1"), hit("七里香", "wy", "2"), hit("稻香", "kg", "3")];
  f.music.addLxTrack(items[1], { play: false });
  f.music.addLxTrack(items[0], { play: true });
  f.fetch.handler(() => json({ ok: true, items, isEnd: true }));
  f.$("#mlx-q").value = "周杰伦";
  await f.lx.search();
  const rows = results(f).querySelectorAll("[data-idx]");
  assert.match(rows[0].innerHTML, /播放中/);
  assert.equal(rows[0].querySelector(".mlx-hit-main-btn").getAttribute("aria-current"), "true");
  assert.match(rows[1].innerHTML, /已在列表/);
  assert.equal(rows[1].querySelector('[data-act="add"]').textContent, "已加入");
  assert.equal(rows[1].querySelector('[data-act="add"]').disabled, true);
  assert.equal(rows[0].querySelector('[data-act="next"]').dataset.act, "next");
  assert.equal(rows[2].querySelector('[data-act="add"]').textContent, "加入");

  click(rows[2].querySelector('[data-act="add"]'));
  assert.equal(f.music.currentTrack().name, "晴天", "adding must not change the current song");
  const rowsAfter = results(f).querySelectorAll("[data-idx]");
  assert.match(rowsAfter[2].innerHTML, /已在列表/);

  click(f.$("#mlx-add-all"));
  assert.equal(f.music.batchCalls.length, 1);
  assert.equal(f.music.batchCalls[0].length, 3);
  assert.equal(f.music.data.tracks.length, 3);
});

test("add-all falls back to looping addLxTrack when the player has no batch helper", async () => {
  const f = fixture({ music: makeMusic({ withAddLxTracks: false, withHasLxTrack: false }) });
  const items = [hit("晴天", "kw", "1"), hit("七里香", "wy", "2")];
  // 先放一首正在播放的其他曲目，使 items[0] 处于“已在列表”而非“播放中”
  f.music.addLxTrack(hit("夜曲", "tx", "99"), { play: true });
  f.music.addLxTrack(items[0], { play: false });
  f.fetch.handler(() => json({ ok: true, items, isEnd: true }));
  f.$("#mlx-q").value = "周杰伦";
  await f.lx.search();
  assert.match(results(f).querySelector('[data-idx="0"]').innerHTML, /已在列表/, "hasLxTrack falls back to scanning Music.data.tracks");
  f.music.lxCalls.length = 0;
  click(f.$("#mlx-add-all"));
  assert.equal(f.music.lxCalls.length, 2);
  assert.equal(f.music.data.tracks.length, 3);
  assert.match(f.state.messages.at(-1), /已加入 1 首/);
});

test("next inserts the hit after the current track even when the player ignores { next }", async () => {
  const f = fixture({ music: makeMusic({ supportsNext: false, withHasLxTrack: false }) });
  const items = [hit("a", "kw", "1"), hit("b", "kw", "2"), hit("c", "kw", "3")];
  f.music.addLxTrack(items[0], { play: true });
  f.music.addLxTrack(items[1], { play: false });
  f.fetch.handler(() => json({ ok: true, items, isEnd: true }));
  f.$("#mlx-q").value = "x";
  await f.lx.search();
  click(results(f).querySelector('[data-idx="2"] [data-act="next"]'));
  assert.deepEqual(f.music.data.tracks.map((t) => t.name), ["a", "c", "b"]);
  assert.equal(f.music.currentTrack().name, "a");
  assert.match(f.state.messages.at(-1), /下一首播放「c」/);

  click(results(f).querySelector('[data-idx="1"] [data-act="next"]'));
  assert.deepEqual(f.music.data.tracks.map((t) => t.name), ["a", "b", "c"], "an existing track is moved right after the current one");
  assert.equal(f.music.currentTrack().name, "a");
});

test("covers, quality tags and keyword highlighting are rendered safely", async () => {
  const f = fixture();
  const items = [
    hit("晴天<demo>", "kw", "1", { picUrl: "https://img.example/a.jpg?x=1&y=2", qualityHint: "flac" }),
    hit("晴天", "wy", "2", { picUrl: "https://img.example/b.jpg", qualityHint: "128k/320k", artists: 'Jay <b>"x"</b>' }),
    hit("稻香", "tx", "3", { picUrl: "javascript:alert(1)", qualityHint: ["128k"] }),
    hit("七里香", "kg", "4", { picUrl: "/relative.jpg", qualityHint: ["128k"] }),
  ];
  f.fetch.handler(() => json({ ok: true, items, isEnd: true }));
  f.$("#mlx-q").value = "晴天 Jay";
  await f.lx.search();
  const rawHtml = f.lx.resultsHtml();
  assert.match(rawHtml, /<mark class="mlx-mark">晴天<\/mark>&lt;demo&gt;/);
  assert.match(rawHtml, /<mark class="mlx-mark">Jay<\/mark> &lt;b&gt;&quot;x&quot;&lt;\/b&gt;/);
  const html = results(f).innerHTML;
  assert.equal(results(f).querySelectorAll("demo").length, 0, "HTML tags in title must never parse as elements");
  assert.equal(results(f).querySelectorAll("b").length, 0, "HTML tags in artist must never parse as elements");
  assert.equal(results(f).querySelector('[data-idx="0"] .mlx-hit-name').textContent, "晴天<demo>FLAC");
  assert.equal(results(f).querySelector('[data-idx="1"] .mlx-hit-sub').textContent, 'Jay <b>"x"</b> · 叶惠美');
  assert.match(html, /<span class="mlx-tag is-lossless">FLAC<\/span>/);
  assert.match(html, /<span class="mlx-tag is-hq">HQ<\/span>/);

  const covers = results(f).querySelectorAll(".mlx-hit-cover");
  assert.equal(covers.length, 4);
  assert.equal(covers[0].dataset.pic, "https://img.example/a.jpg?x=1&y=2");
  const img0 = covers[0].querySelector("img");
  assert.ok(img0, "an http(s) cover is mounted lazily");
  assert.equal(img0.getAttribute("src"), "https://img.example/a.jpg?x=1&y=2");
  assert.equal(img0.getAttribute("width"), "36");
  assert.equal(img0.getAttribute("loading"), "lazy");
  assert.equal(covers[2].querySelector("img"), null, "javascript: covers are never mounted");
  assert.equal(covers[2].hasAttribute("data-pic"), false);
  assert.equal(covers[3].querySelector("img"), null, "relative covers are never mounted");
  assert.match(covers[2].textContent, /♪/);

  img0.dispatchEvent(new FakeEvent("error"));
  assert.equal(covers[0].querySelector("img"), null, "a broken cover is removed instead of showing a cracked image");
  assert.match(covers[0].textContent, /♪/, "the note placeholder remains");

  const img1 = covers[1].querySelector("img");
  assert.ok(img1);
  img1.dispatchEvent(new FakeEvent("load"));
  assert.equal(covers[1].classList.contains("has-cover"), true);
  assert.equal(covers[1].querySelector(".mlx-cover-fallback").hidden, true, "the placeholder hides once a cover loads");
});

test("error states offer retry and switch-to-mix, and fallbackFrom is explained", async () => {
  const f = fixture();
  let fail = true;
  f.fetch.handler((call) => {
    if (params(call).platform === "mix") return json({ ok: true, items: [hit("聚合结果", "tx", "9")], fallbackFrom: "", isEnd: true });
    if (fail) return json({ ok: false, error: "酷我被风控" }, 502);
    return json({ ok: true, items: [hit("聚合来的", "wy", "8")], fallbackFrom: "kw", isEnd: true });
  });
  f.lx.platform = "kw";
  f.$("#mlx-q").value = "晴天";
  await f.lx.search();
  assert.match(results(f).innerHTML, /搜索「晴天」失败/);
  assert.match(results(f).innerHTML, /酷我被风控/);
  assert.ok(results(f).querySelector('[data-err="retry"]'));
  assert.ok(results(f).querySelector('[data-err="mix"]'));
  assert.equal(more(f).hidden, true);

  click(results(f).querySelector('[data-err="mix"]'));
  await flush();
  assert.equal(params(f.fetch.calls.at(-1)).platform, "mix");
  assert.equal(f.lx.platform, "mix");
  assert.deepEqual(f.lx.items.map((i) => i.name), ["聚合结果"]);
  assert.equal(results(f).querySelector('[data-err="mix"]'), null, "no switch button once on mix");

  fail = false;
  f.lx.platform = "kw";
  await f.lx.search({ q: "七里香" });
  assert.equal(f.lx.fallbackFrom, "kw");
  assert.match(results(f).innerHTML, /「酷我」没有结果，已切到聚合搜索/);
});

test("setPlatform re-searches with the box value first and this.q as a fallback", async () => {
  const f = fixture();
  f.fetch.handler(() => json({ ok: true, items: [hit("歌", "kw", "1")], isEnd: true }));
  f.$("#mlx-q").value = "周杰伦";
  f.lx.setPlatform("kw");
  await flush();
  assert.equal(params(f.fetch.calls[0]).q, "周杰伦");
  assert.equal(params(f.fetch.calls[0]).platform, "kw");
  assert.equal(f.lx.platform, "kw");

  f.$("#mlx-q").value = "";
  f.lx.q = "稻香";
  f.lx.setPlatform("wy");
  await flush();
  assert.equal(params(f.fetch.calls[1]).q, "稻香");
  assert.equal(params(f.fetch.calls[1]).platform, "wy");

  f.fetch.calls.length = 0;
  f.lx.setPlatform("wy");
  f.lx.setPlatform("wy");
  await flush();
  assert.equal(f.fetch.calls.length, 0, "re-selecting the current platform does nothing");
  assert.equal(f.$(".mlx-plats [data-plat=\"wy\"]").getAttribute("aria-checked"), "true");
});

/* ===================== P1 · 音源管理 ===================== */

test("source cards show real status badges, localized platforms and only valid sources count", async () => {
  const f = fixture();
  f.state.sources = [
    src("gd", { name: "GD 音乐台", builtin: true, type: "builtin-gd", platforms: { kw: { name: "酷我", actions: ["musicUrl", "lyric"] }, wy: { name: "网易", actions: ["musicUrl", "lyric"] } } }),
    src("ok", { name: "聚合", version: "1.2", health: { state: "ok", avgLatencyMs: 240.4, openUntil: 0, lastError: "" }, platforms: { kw: { actions: ["musicUrl"] }, wy: { name: "网易", type: "lyric", actions: ["lyric"] }, tx: { actions: ["musicUrl", "lyric"] } }, homepage: "https://home.example/", updateAlert: { log: "发现 1.3 版本", updateUrl: "https://upd.example/v1.3" } }),
    src("old", { name: "过期脚本", expired: true, expiryReason: "脚本已失效，请更新", version: "0.9", platforms: {}, updateAlert: { log: "请勿点恶意链接", updateUrl: "javascript:alert(2)" } }),
    src("new", { name: "有新版", hasUpdate: true, platforms: { joox: { actions: ["musicUrl"] } }, homepage: "javascript:alert(1)" }),
    src("cool", { name: "冷却", health: { state: "cooldown", avgLatencyMs: 0, openUntil: Date.now() + 12000, lastError: "429 Too Many Requests" } }),
    src("off", { name: "已停用", enabled: false, platforms: { mg: { actions: ["musicUrl"] } } }),
  ];
  await f.lx.refreshSources();
  const list = f.$("#mlx-source-list");
  const html = list.innerHTML;
  assert.match(html, /<span class="mlx-src-badge is-ok">内置<\/span>/);
  assert.match(html, /<span class="mlx-src-badge is-ok">正常<\/span>/);
  assert.match(html, /<span class="mlx-src-badge is-expired">已过期<\/span>/);
  assert.match(html, /<span class="mlx-src-badge is-update">有更新<\/span>/);
  assert.match(html, /<span class="mlx-src-badge is-cooldown">冷却中 \d+s<\/span>/);
  assert.match(html, /<span class="mlx-src-badge is-disabled">已停用<\/span>/);
  assert.match(html, /酷我 \/ 网易\(仅歌词\) \/ QQ/);
  assert.match(html, /JOOX/);
  assert.match(html, /咪咕/);
  assert.match(html, / · 240ms/);
  assert.match(html, /已过期：脚本已失效，请更新/);
  assert.match(html, /最近错误：429 Too Many Requests/);
  assert.match(html, /v1\.2/);
  assert.match(html, /<a href="https:\/\/home\.example\/" target="_blank" rel="noopener noreferrer">主页<\/a>/);
  assert.match(html, /<a href="https:\/\/upd\.example\/v1\.3" target="_blank" rel="noopener noreferrer">去更新<\/a>/);
  assert.doesNotMatch(html, /javascript:/, "non-http homepage/updateUrl links are never rendered");
  assert.match(html, /1 个音源已过期/);

  const hint = f.$("#mlx-source-hint").textContent;
  assert.match(hint, /已接入 4 个可用音源/, "expired and disabled sources are excluded from the count");
  assert.match(hint, /1 个已过期/);
  assert.equal(f.$("#mlx-banner").hidden, true);

  f.lx.sources = [src("off", { enabled: false }), src("old", { expired: true })];
  f.lx.renderSourceHint();
  assert.match(f.$("#mlx-source-hint").textContent, /没有可用音源/);
  assert.equal(f.$("#mlx-banner").hidden, false);
  assert.match(f.$("#mlx-banner p").textContent, /有音源已过期/);
  f.lx.sources = [];
  f.lx.renderSourceHint();
  assert.match(f.$("#mlx-banner p").textContent, /内置音源已停用/);
});

test("one click disables every enabled-but-expired source", async () => {
  const f = fixture();
  f.state.sources = [
    src("ok"),
    src("old1", { expired: true }),
    src("old2", { expired: true }),
    src("old-off", { expired: true, enabled: false }),
  ];
  f.fetch.handler((call) => {
    const m = /^\/api\/music\/sources\/([^/]+)$/.exec(new URL(call.url, "https://nav.example").pathname);
    if (m && call.method === "PATCH") {
      const target = f.state.sources.find((s) => s.id === m[1]);
      if (target && typeof call.body?.enabled === "boolean") target.enabled = call.body.enabled;
      return json({ ok: true, source: target });
    }
    return null;
  });
  await f.lx.refreshSources();
  click(f.$("#mlx-source-list").querySelector('[data-act="disable-expired"]'));
  await flush();
  await flush();
  const patches = f.fetch.calls.filter((c) => c.method === "PATCH");
  assert.deepEqual(patches.map((c) => [c.url, c.body]), [
    ["/api/music/sources/old1", { enabled: false }],
    ["/api/music/sources/old2", { enabled: false }],
  ]);
  assert.ok(f.music.invalidated >= 1);
  assert.match(f.$("#mlx-src-feedback").textContent, /已停用 2 个过期音源/);
  assert.equal(f.$("#mlx-src-feedback").classList.contains("is-ok"), true);
  assert.equal(f.$("#mlx-source-list").querySelector('[data-act="disable-expired"]'), null);
});

test("probing a source shows an inline result and probe-all runs enabled sources two at a time", async () => {
  const f = fixture();
  f.state.sources = [src("a"), src("b"), src("c"), src("d"), src("e"), src("off", { enabled: false }), src("old", { expired: true })];
  f.fetch.handler(async (call) => {
    const u = new URL(call.url, "https://nav.example");
    if (!u.pathname.endsWith("/test")) return null;
    await delay(8);
    if (u.pathname.includes("/b/")) return json({ ok: false, sourceId: "b", expired: true, error: "脚本已过期", health: { state: "expired", openUntil: 0, lastError: "expired" } });
    if (u.pathname.includes("/c/")) return json({ ok: false, sourceId: "c", reachable: false, httpStatus: 403, error: "" });
    if (u.pathname.includes("/d/")) return json({ ok: false, sourceId: "d", error: "ECONNREFUSED" }, 502);
    if (u.pathname.includes("/e/")) return new Response("Bad Gateway", { status: 502 });
    return json({ ok: true, sourceId: "a", platform: "kw", quality: "320k", latencyMs: 240, reachable: true, expired: false, health: { state: "ok", avgLatencyMs: 240, openUntil: 0, lastError: "" } });
  });
  await f.lx.refreshSources();
  await f.lx.probeSource("a");
  assert.match(f.$("#mlx-source-list").innerHTML, /<span class="mlx-probe-result is-ok" data-probe="a">✓ 240ms · 320k<\/span>/);
  assert.equal(f.lx.source("a").health.avgLatencyMs, 240);

  const job = f.lx.probeAll();
  assert.equal(f.$("#mlx-probe-all").disabled, true);
  assert.equal(f.$("#mlx-probe-all").getAttribute("aria-busy"), "true");
  assert.equal(await f.lx.probeAll(), undefined, "a second probe-all is ignored while running");
  await job;
  assert.equal(f.$("#mlx-probe-all").disabled, false);
  assert.equal(f.fetch.calls.filter((c) => c.url.endsWith("/test")).length, 6, "5 in probe-all plus the single probe");
  assert.ok(f.fetch.peak <= 2, `concurrency must stay at 2 (peak ${f.fetch.peak})`);
  const html = f.$("#mlx-source-list").innerHTML;
  assert.match(html, /data-probe="b">✗ 已过期</);
  assert.match(html, /data-probe="c">✗ HTTP 403</);
  assert.match(html, /data-probe="d">✗ ECONNREFUSED</);
  assert.match(html, /data-probe="e">✗ HTTP 502</);
  assert.equal(f.lx.source("b").expired, true, "probe feedback updates the card");
  assert.match(f.$("#mlx-src-feedback").textContent, /测试完成：1\/5 个可用/);
});

test("reordering sends PATCH /order with the full id list and rolls back on failure", async () => {
  const f = fixture();
  f.state.sources = [src("a"), src("b"), src("c")];
  let fail = false;
  f.fetch.handler((call) => {
    if (call.url === "/api/music/sources/order" && call.method === "PATCH") {
      return fail ? json({ ok: false, error: "排序被拒绝" }, 500) : json({ ok: true });
    }
    return null;
  });
  await f.lx.refreshSources();
  const list = f.$("#mlx-source-list");
  assert.equal(list.querySelector('[data-sid="a"][data-act="up"]').disabled, true, "the first source cannot move up");
  assert.equal(list.querySelector('[data-sid="c"][data-act="down"]').disabled, true, "the last source cannot move down");
  click(list.querySelector('[data-sid="a"][data-act="down"]'));
  await flush();
  assert.deepEqual(f.fetch.calls.find((c) => c.url === "/api/music/sources/order").body, { ids: ["b", "a", "c"] });
  assert.deepEqual(f.lx.sources.map((s) => s.id), ["b", "a", "c"]);
  assert.ok(f.music.invalidated >= 1);
  assert.match(f.$("#mlx-src-feedback").textContent, /已调整音源优先级/);

  fail = true;
  click(f.$("#mlx-source-list").querySelector('[data-sid="c"][data-act="up"]'));
  await flush();
  assert.deepEqual(f.lx.sources.map((s) => s.id), ["b", "a", "c"], "the order is rolled back");
  assert.equal(f.$("#mlx-src-feedback").classList.contains("is-error"), true);
  assert.match(f.$("#mlx-src-feedback").textContent, /排序失败：排序被拒绝/);
});

test("http-api sources can be edited: form is filled, saved through PATCH, and kept on failure", async () => {
  const f = fixture();
  f.state.sources = [src("api", { type: "http-api", name: "家里的音源", preset: "lx-api", apiBase: "https://a.example", searchPath: "/s", urlPath: "/u", lyricPath: "/l", platforms: { kw: { actions: ["musicUrl"] } } })];
  let fail = false;
  f.fetch.handler((call) => (call.method === "PATCH" && fail ? json({ ok: false, error: "地址不可达" }, 400) : null));
  await f.lx.refreshSources();
  const vals = () => ["#mlx-api-name", "#mlx-api-preset", "#mlx-api-base", "#mlx-api-search-path", "#mlx-api-url-path", "#mlx-api-lyric-path"].map((s) => f.$(s).value);
  click(f.$("#mlx-source-list").querySelector('[data-sid="api"][data-act="edit"]'));
  assert.deepEqual(vals(), ["家里的音源", "lx-api", "https://a.example", "/s", "/u", "/l"]);
  assert.equal(f.$("#mlx-import-api").textContent, "保存修改");
  assert.equal(f.$("#mlx-api-cancel-edit").hidden, false);
  assert.equal(f.document.activeElement, f.$("#mlx-api-base"));

  f.$("#mlx-api-name").value = "新名字";
  f.$("#mlx-api-base").value = "https://b.example";
  fail = true;
  await f.lx.submitHttpApi();
  assert.deepEqual(f.fetch.calls.find((c) => c.method === "PATCH").body, { name: "新名字", preset: "lx-api", apiBase: "https://b.example", searchPath: "/s", urlPath: "/u", lyricPath: "/l" });
  assert.deepEqual(vals(), ["新名字", "lx-api", "https://b.example", "/s", "/u", "/l"], "a failed save never clears the form");
  assert.equal(f.$("#mlx-import-api").textContent, "保存修改", "still in edit mode");
  assert.match(f.$("#mlx-src-feedback").textContent, /保存失败：地址不可达/);
  assert.equal(f.$("#mlx-import-api").disabled, false, "the button is unlocked afterwards");

  fail = false;
  const job = f.lx.submitHttpApi();
  assert.equal(f.$("#mlx-import-api").disabled, true, "the button is locked while submitting");
  await job;
  assert.equal(f.music.invalidated, 1);
  assert.deepEqual(vals(), ["", "query", "", "", "", ""], "the form resets only after a successful save");
  assert.equal(f.$("#mlx-import-api").textContent, "接入这个 API");
  assert.equal(f.$("#mlx-api-cancel-edit").hidden, true);
  assert.match(f.$("#mlx-src-feedback").textContent, /已保存「新名字」/);

  click(f.$("#mlx-source-list").querySelector('[data-sid="api"][data-act="edit"]'));
  f.$("#mlx-api-base").value = "";
  await f.lx.submitHttpApi();
  assert.equal(f.fetch.calls.filter((c) => c.method === "PATCH").length, 2, "an empty base is rejected locally");
  click(f.$("#mlx-api-cancel-edit"));
  assert.equal(f.$("#mlx-import-api").textContent, "接入这个 API");
});

test("script sources refresh from their sourceUrl, or enter replace mode when they have none", async () => {
  const f = fixture();
  f.state.sources = [src("linked", { sourceUrl: "https://cdn.example/src.js", version: "1.0.0" }), src("local", { version: "2.0.0" })];
  f.fetch.handler((call) => {
    const u = new URL(call.url, "https://nav.example");
    if (u.pathname === "/api/music/sources/linked/refresh") {
      f.state.sources[0].version = "1.1.0";
      return json({ ok: true, source: { version: "1.1.0" }, prevVersion: "1.0.0", newVersion: "1.1.0", changed: true });
    }
    if (u.pathname === "/api/music/sources/local/refresh") {
      return json({ ok: true, source: { version: "2.0.0" }, prevVersion: "2.0.0", newVersion: "2.0.0", changed: false });
    }
    return null;
  });
  await f.lx.refreshSources();
  const list = f.$("#mlx-source-list");
  assert.equal(list.querySelector('[data-sid="linked"][data-act="refresh"]').textContent, "更新");
  assert.equal(list.querySelector('[data-sid="local"][data-act="refresh"]'), null);
  assert.equal(list.querySelector('[data-sid="local"][data-act="replace"]').textContent, "替换/绑定链接");

  click(list.querySelector('[data-sid="linked"][data-act="refresh"]'));
  await flush();
  await flush();
  const call = f.fetch.calls.find((c) => c.url.endsWith("/linked/refresh"));
  assert.equal(call.method, "POST");
  assert.deepEqual(call.body, { url: "https://cdn.example/src.js" });
  assert.match(f.$("#mlx-src-feedback").textContent, /「linked」已更新：v1\.0\.0 → v1\.1\.0/);
  assert.equal(f.lx.source("linked").version, "1.1.0");
  assert.ok(f.music.invalidated >= 1);

  click(f.$("#mlx-source-list").querySelector('[data-sid="local"][data-act="replace"]'));
  assert.equal(f.lx._replaceId, "local");
  assert.match(f.$("#mlx-source-list").querySelector('[data-src="local"]').className, /is-replace-target/);
  assert.equal(f.$("#mlx-import-script-url").textContent, "绑定并更新「local」");
  assert.ok(f.$("#mlx-source-list").querySelector('[data-sid="local"][data-act="replace-file"]'), "replace mode renders an inline file-picker button");
  let picked = 0;
  f.$("#mlx-script-file").addEventListener("click", () => { picked += 1; });
  click(f.$("#mlx-replace-script-file"));
  assert.equal(picked, 1, "the replace button opens the file picker");

  const fileInput = f.$("#mlx-script-file");
  fileInput.files = [{ name: "huge.js", size: 2 * 1024 * 1024, text: async () => "x" }];
  fileInput.dispatchEvent(new FakeEvent("change", { bubbles: true }));
  await flush();
  assert.equal(f.fetch.calls.filter((c) => c.url.endsWith("/local/refresh")).length, 0, "oversized scripts are rejected before upload");
  assert.match(f.$("#mlx-src-feedback").textContent, /脚本过大（2\.0MB），上限 1\.5MB/);
  assert.equal(f.lx._replaceId, "local", "replace mode survives a rejected file");

  fileInput.files = [{ name: "new.js", size: 12, text: async () => "/* new script */" }];
  fileInput.dispatchEvent(new FakeEvent("change", { bubbles: true }));
  await flush();
  await flush();
  assert.deepEqual(f.fetch.calls.find((c) => c.url.endsWith("/local/refresh")).body, { script: "/* new script */" });
  assert.match(f.$("#mlx-src-feedback").textContent, /「local」已是最新（v2\.0\.0）/);
  assert.equal(f.lx._replaceId, "", "replace mode ends after a successful replacement");
  assert.equal(f.$("#mlx-import-script-url").textContent, "从网址导入");
});

test("a replace target can be bound to an update URL, and failures keep the typed address", async () => {
  const f = fixture();
  f.state.sources = [src("local")];
  let fail = false;
  f.fetch.handler((call) => (call.method === "PATCH" && fail ? json({ ok: false, error: "地址不合法" }, 400) : null));
  await f.lx.refreshSources();
  click(f.$("#mlx-source-list").querySelector('[data-sid="local"][data-act="replace"]'));
  f.$("#mlx-script-url").value = "https://cdn.example/src.js";
  fail = true;
  assert.equal(await f.lx.importScriptUrl(), false);
  assert.equal(f.$("#mlx-script-url").value, "https://cdn.example/src.js", "the address is kept on failure");
  assert.match(f.$("#mlx-src-feedback").textContent, /绑定更新地址失败：地址不合法/);
  assert.equal(f.fetch.calls.filter((c) => c.url.endsWith("/refresh")).length, 0);

  fail = false;
  assert.equal(await f.lx.importScriptUrl(), true);
  const patch = f.fetch.calls.find((c) => c.method === "PATCH" && c.url === "/api/music/sources/local");
  assert.deepEqual(patch.body, { sourceUrl: "https://cdn.example/src.js" });
  assert.deepEqual(f.fetch.calls.find((c) => c.url.endsWith("/local/refresh")).body, { url: "https://cdn.example/src.js" });
  assert.equal(f.$("#mlx-script-url").value, "", "the box clears after a successful bind");
  assert.equal(f.lx._replaceId, "");
});

test("imports validate input, lock the button while submitting and never wipe a failed form", async () => {
  const f = fixture();
  const name = () => f.$("#mlx-api-name");
  const base = () => f.$("#mlx-api-base");
  const apiBtn = () => f.$("#mlx-import-api");
  const feedback = () => f.$("#mlx-src-feedback");

  name().value = "家里";
  base().value = "ftp://nope";
  await f.lx.submitHttpApi();
  assert.equal(f.fetch.calls.length, 0, "non-http API bases are rejected locally");
  assert.match(feedback().textContent, /http:\/\/ 或 https:\/\//);
  base().value = "";
  await f.lx.submitHttpApi();
  assert.match(feedback().textContent, /先填 API 根地址/);

  base().value = "https://api.example";
  const d = pending();
  f.fetch.handler(() => d.promise);
  const job = f.lx.submitHttpApi();
  assert.equal(apiBtn().disabled, true, "locked while submitting");
  await f.lx.submitHttpApi();
  assert.equal(f.fetch.calls.length, 1, "double submission is prevented");
  d.resolve(json({ ok: false, error: "地址不可达" }, 400));
  await job;
  assert.equal(apiBtn().disabled, false);
  assert.equal(name().value, "家里", "the form is kept after a failed import");
  assert.equal(base().value, "https://api.example");
  assert.match(feedback().textContent, /接入失败：地址不可达/);
  assert.equal(feedback().classList.contains("is-error"), true);

  f.fetch.handler((call) => {
    if (call.url === "/api/music/sources" && call.method === "POST") {
      const created = src("n1", { type: "http-api", name: "家里", apiBase: call.body.apiBase });
      f.state.sources = [created];
      return json({ ok: true, source: created });
    }
    return null;
  });
  await f.lx.submitHttpApi();
  assert.equal(name().value, "", "the form resets after success");
  assert.equal(f.lx.sources[0].id, "n1");

  f.$("#mlx-script-url").value = "javascript:alert(1)";
  assert.equal(await f.lx.importScriptUrl(), false);
  assert.equal(f.fetch.calls.filter((c) => c.body?.url).length, 0, "javascript: script URLs are rejected");
  f.$("#mlx-script-url").value = "https://cdn.example/src.js";
  f.fetch.handler((call) => (call.url === "/api/music/sources" && call.method === "POST" ? json({ ok: false, error: "音源初始化失败" }, 400) : null));
  assert.equal(await f.lx.importScriptUrl(), false);
  assert.equal(f.$("#mlx-script-url").value, "https://cdn.example/src.js");
  assert.match(feedback().textContent, /导入失败：音源初始化失败/);
});

test("toggling and deleting a source check r.ok and report failures in the feedback area", async () => {
  const f = fixture();
  f.state.sources = [src("a"), src("b")];
  let fail = false;
  f.fetch.handler((call) => ((call.method === "PATCH" || call.method === "DELETE") && fail ? json({ ok: false, error: "服务端拒绝了" }, 500) : null));
  await f.lx.refreshSources();
  fail = true;
  click(f.$("#mlx-source-list").querySelector('[data-sid="a"][data-act="toggle"]'));
  await flush();
  assert.match(f.$("#mlx-src-feedback").textContent, /停用失败：服务端拒绝了/);
  click(f.$("#mlx-source-list").querySelector('[data-sid="b"][data-act="del"]'));
  await flush();
  assert.match(f.$("#mlx-src-feedback").textContent, /删除失败：服务端拒绝了/);
  fail = false;
  click(f.$("#mlx-source-list").querySelector('[data-sid="a"][data-act="toggle"]'));
  await flush();
  assert.deepEqual(f.fetch.calls.filter((c) => c.method === "PATCH").at(-1).body, { enabled: false });
  assert.equal(f.music.invalidated, 1);
});

test("real index.html dialogs work end-to-end including file-input #mlx-replace-script-file", async () => {
  const index = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const html = ["dialog-music-search", "dialog-music-sources"]
    .map((id) => new RegExp(`<dialog[^>]*id="${id}"[\\s\\S]*?<\\/dialog>`).exec(index)?.[0] || "")
    .join("");
  assert.ok(html.includes('id="dialog-music-search"'), "search dialog extracted from index.html");
  assert.ok(html.includes('id="dialog-music-sources"'), "sources dialog extracted from index.html");
  const f = fixture({ html });
  assert.ok(f.$("#mlx-q-clear"), "real index.html exposes #mlx-q-clear");
  assert.ok(f.$("#mlx-history"), "real index.html exposes #mlx-history");
  assert.equal(f.$("#mlx-replace-script-file").tagName, "INPUT");
  assert.equal(f.$("#mlx-replace-script-file").type, "file");

  f.state.sources = [
    src("local", { version: "1.0.0" }),
    src("api", { type: "http-api", name: "API", preset: "query", apiBase: "https://api.example", searchPath: "/s" }),
  ];
  f.fetch.handler((call) => {
    const u = new URL(call.url, "https://nav.example");
    if (u.pathname === "/api/music/search") return json({ ok: true, items: [hit("晴天", "kw", "1")], isEnd: true });
    if (u.pathname === "/api/music/sources/local/refresh") {
      f.state.sources[0].version = "1.2.0";
      return json({ ok: true, source: { version: "1.2.0" }, prevVersion: "1.0.0", newVersion: "1.2.0", changed: true });
    }
    return null;
  });

  f.lx.openSearch();
  f.$("#mlx-q").value = "晴天";
  await f.lx.search();
  assert.match(results(f).innerHTML, /晴天/);
  assert.equal(f.$("#mlx-history").hidden, false);

  f.lx.openSources();
  await flush();
  // 点击「替换/绑定链接」后再点「选择 .js 文件」，会触发隐藏的 <input type="file" id="mlx-replace-script-file">
  click(f.$("#mlx-source-list").querySelector('[data-sid="local"][data-act="replace"]'));
  let fileInputClicked = 0;
  f.$("#mlx-replace-script-file").addEventListener("click", () => { fileInputClicked += 1; });
  click(f.$("#mlx-source-list").querySelector('[data-sid="local"][data-act="replace-file"]'));
  assert.equal(fileInputClicked, 1, "replace-file triggers the hidden #mlx-replace-script-file input");
  f.$("#mlx-replace-script-file").files = [{ name: "v12.js", size: 20, text: async () => "// v1.2" }];
  f.$("#mlx-replace-script-file").dispatchEvent(new FakeEvent("change", { bubbles: true }));
  await flush();
  await flush();
  assert.deepEqual(f.fetch.calls.find((c) => c.url.endsWith("/local/refresh")).body, { script: "// v1.2" });
  assert.equal(f.lx.source("local").version, "1.2.0");

  // 编辑带自定义路径的 http-api 会展开 <details class="mlx-api-advanced">
  click(f.$("#mlx-source-list").querySelector('[data-sid="api"][data-act="edit"]'));
  assert.equal(f.$(".mlx-api-advanced").open, true);
});

test("a new search aborts an in-flight loadMore and discards its stale page-2 response", async () => {
  const f = fixture();
  const pend = [];
  f.fetch.handler((call) => {
    const p = params(call);
    if (p.q === "晴天" && p.page === "1") return json({ ok: true, items: [hit("晴天", "kw", "1")], isEnd: false });
    const d = pending();
    pend.push({ d, p });
    return d.promise;
  });
  f.$("#mlx-q").value = "晴天";
  await f.lx.search();
  const moreJob = f.lx.loadMore();
  assert.equal(f.lx.loadingMore, true);
  assert.equal(pend.length, 1);
  assert.equal(pend[0].p.page, "2");

  f.$("#mlx-q").value = "稻香";
  const newSearch = f.lx.search();
  await flush();
  assert.equal(f.fetch.calls[1].signal.aborted, true, "loadMore request must be aborted by a newer search");
  pend[0].d.resolve(json({ ok: true, items: [hit("迟到第二页", "kw", "2")], isEnd: false }));
  await moreJob;
  assert.equal(f.lx.items.length, 0, "stale page-2 items must not pollute the new search");

  pend[1].d.resolve(json({ ok: true, items: [hit("稻香", "wy", "9")], isEnd: true }));
  await newSearch;
  assert.deepEqual(f.lx.items.map((i) => i.name), ["稻香"]);
  assert.equal(f.lx.page, 1);
  assert.equal(f.lx.loadingMore, false);
});

test("deleting an active edit/replace target exits that mode and clearing custom api paths sends empty string", async () => {
  const f = fixture();
  f.state.sources = [
    src("api", { type: "http-api", name: "API", preset: "query", apiBase: "https://api.example", searchPath: "/s", urlPath: "/u" }),
    src("local", { version: "1.0" }),
  ];
  f.fetch.handler((call) => {
    const m = /^\/api\/music\/sources\/([^/]+)$/.exec(new URL(call.url, "https://nav.example").pathname);
    if (m && call.method === "DELETE") {
      f.state.sources = f.state.sources.filter((s) => s.id !== m[1]);
      return json({ ok: true });
    }
    return null;
  });
  await f.lx.refreshSources();
  click(f.$("#mlx-source-list").querySelector('[data-sid="api"][data-act="edit"]'));
  f.$("#mlx-api-search-path").value = "";
  await f.lx.submitHttpApi();
  const patch = f.fetch.calls.find((c) => c.method === "PATCH");
  assert.equal(patch.body.searchPath, "", "clearing a previously set path sends empty string");
  assert.equal(patch.body.urlPath, "/u");

  click(f.$("#mlx-source-list").querySelector('[data-sid="api"][data-act="edit"]'));
  assert.equal(f.lx._editId, "api");
  await f.lx.removeSource("api");
  assert.equal(f.lx._editId, "");
  assert.equal(f.$("#mlx-import-api").textContent, "接入这个 API");

  click(f.$("#mlx-source-list").querySelector('[data-sid="local"][data-act="replace"]'));
  assert.equal(f.lx._replaceId, "local");
  await f.lx.removeSource("local");
  assert.equal(f.lx._replaceId, "");
  assert.equal(f.$("#mlx-import-script-url").textContent, "从网址导入");
});

test("module degrades gracefully when optional new HTML anchors are absent", async () => {
  const minimal = `
    <dialog id="dialog-music-search">
      <form id="form-music-search">
        <p id="mlx-source-hint"></p>
        <input id="mlx-q"><button type="submit" id="mlx-search-btn">搜索</button>
        <div class="mlx-plats"></div>
        <div id="mlx-results"></div>
        <button type="button" id="mlx-more" hidden></button>
      </form>
    </dialog>
    <dialog id="dialog-music-sources">
      <ul id="mlx-source-list"></ul>
      <input id="mlx-script-url"><button type="button" id="mlx-import-script-url"></button>
      <input id="mlx-api-name"><input id="mlx-api-base"><button type="button" id="mlx-import-api"></button>
    </dialog>`;
  const f = fixture({ html: minimal });
  assert.equal(f.$("#mlx-q-clear"), null);
  assert.equal(f.$("#mlx-history"), null);
  assert.equal(f.$("#mlx-src-feedback"), null);
  assert.equal(f.$("#mlx-replace-script-file"), null);
  f.fetch.handler(() => json({ ok: true, items: [hit("晴天", "kw", "1")], isEnd: true }));
  f.lx.openSearch();
  f.$("#mlx-q").value = "晴天";
  await f.lx.search();
  assert.match(results(f).innerHTML, /晴天/);
  assert.deepEqual([...f.music.data.searchHistory], ["晴天"], "history still persists without the chip container");
  click(results(f).querySelector('[data-idx="0"] .mlx-hit-main-btn'));
  assert.equal(f.music.lxCalls.length, 1);
  f.lx.openSources();
  await flush();
  f.lx.setPlatform("kw");
  await flush();
  assert.equal(f.lx.loadedPlatform, "kw");
});
