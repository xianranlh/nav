/* 闲然导航 · 洛雪搜索 + 自定义音源 + AIMP 播放列表
 * 依赖：window.Music / MusicUI / Dlg / toast
 *   - Music.addLxTrack(hit, { play, next }) / addLxTracks(hits) / hasLxTrack(hit)
 *   - Music.data.searchHistory / Music.save() / Music.invalidatePlaybackUrls()
 *   以上方法都做了缺省回退：旧版播放器缺任何一个都不会报错。
 */
(function () {
  "use strict";

  const $ = (s, r = document) => (r && typeof r.querySelector === "function" ? r.querySelector(s) : null);
  const $$ = (s, r = document) => (r && typeof r.querySelectorAll === "function" ? [...r.querySelectorAll(s)] : []);
  const toast = (m, ms) => (window.toast ? window.toast(m, ms) : console.log(m));
  const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const enc = encodeURIComponent;

  const PLATS = [
    { id: "kw", name: "酷我" },
    { id: "kg", name: "酷狗" },
    { id: "wy", name: "网易" },
    { id: "tx", name: "QQ" },
    { id: "mg", name: "咪咕" },
    { id: "joox", name: "JOOX" },
    { id: "mix", name: "聚合" },
  ];
  const PLAT_NAMES = Object.fromEntries(PLATS.map((p) => [p.id, p.name]));
  const PAGE_SIZE = 25;
  const SKELETON_ROWS = 5;
  const MAX_HISTORY = 10;
  const MAX_SCRIPT_BYTES = 1.5 * 1024 * 1024;
  const PROBE_CONCURRENCY = 2;
  const HTTP_RE = /^https?:\/\//i;
  const API_PATH_FIELDS = [
    ["#mlx-api-search-path", "searchPath"],
    ["#mlx-api-url-path", "urlPath"],
    ["#mlx-api-lyric-path", "lyricPath"],
  ];
  const API_INPUTS = ["#mlx-api-name", "#mlx-api-base", ...API_PATH_FIELDS.map(([s]) => s)];

  /** 外链 / 图片 / 更新地址只接受 http(s) 绝对地址，javascript: data: 等一律当作没有 */
  const safeHttp = (u) => (typeof u === "string" && HTTP_RE.test(u.trim()) ? u.trim() : "");
  const hitKey = (h) => `${h?.platform ?? ""}:${h?.id ?? ""}`;
  const isAbort = (e, signal) => (!!e && (e.name === "AbortError" || e.code === 20)) || !!signal?.aborted;
  const newController = () => (typeof AbortController === "function" ? new AbortController() : null);

  function fmt(s) {
    if (!Number.isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${String(sec).padStart(2, "0")}`;
  }

  /** 关键词高亮：按原文切块后逐块 escapeHtml，支持多词查询，标记本身不可能被注入 */
  function highlight(text, q) {
    const raw = String(text ?? "");
    const tokens = [...new Set(String(q ?? "").trim().split(/\s+/).filter(Boolean))]
      .sort((a, b) => b.length - a.length);
    if (!tokens.length) return escapeHtml(raw);
    const re = new RegExp(tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
    let out = "";
    let last = 0;
    let m;
    while ((m = re.exec(raw))) {
      if (m.index > last) out += escapeHtml(raw.slice(last, m.index));
      out += '<mark class="mlx-mark">' + escapeHtml(m[0]) + "</mark>";
      last = re.lastIndex;
      if (!m[0].length) re.lastIndex += 1;
    }
    return out + escapeHtml(raw.slice(last));
  }

  /** 音质标签：FLAC / HQ，识别不到就不显示 */
  function qualityTag(hit) {
    const raw = hit?.qualityHint ?? hit?.quality ?? hit?.qualitys ?? "";
    const hint = Array.isArray(raw) ? raw.join("/") : String(raw || "");
    if (!hint) return "";
    if (/flac|无损|ape|wav|hires|atmos/i.test(hint)) return '<span class="mlx-tag is-lossless">FLAC</span>';
    if (/320|hq|high|高品/i.test(hint)) return '<span class="mlx-tag is-hq">HQ</span>';
    return "";
  }

  const MusicLx = {
    platform: "mix",
    page: 1,
    /** 最近一次提交的词（输入框里当前意图） */
    q: "",
    /** 已渲染结果对应的词与曲库：「再加载 25 首」只认这两个 */
    loadedQ: "",
    loadedPlatform: "",
    items: [],
    loading: false,
    loadingMore: false,
    isEnd: false,
    error: "",
    appendError: "",
    fallbackFrom: "",
    sources: [],
    sourcesError: "",

    _searchSeq: 0,
    _searchCtrl: null,
    _probes: {},
    _busy: new Set(),
    _submitting: new Set(),
    _reordering: false,
    _disablingExpired: false,
    _editId: "",
    _replaceId: "",

    init() {
      if (this._inited) return;
      this._inited = true;
      $("#music-search")?.addEventListener("click", () => this.openSearch());
      $("#music-sources")?.addEventListener("click", () => this.openSources());
      this.initSearchDialog();
      this.initSourcesDialog();

      // Alt+F：随时唤出搜歌（登录页不响应）。全局快捷键只在这里绑一次。
      window.addEventListener("keydown", (e) => {
        if (document.body?.classList?.contains("pre-auth")) return;
        if (!e.altKey || (e.key !== "f" && e.key !== "F")) return;
        e.preventDefault();
        if (window.MusicUI && !MusicUI.isVisible()) MusicUI.show();
        this.openSearch();
      });

      this.renderPlats();
      this.renderHistory();
    },

    initSearchDialog() {
      const dlg = $("#dialog-music-search");
      const runSearch = (e) => {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        this.search();
      };
      $("#form-music-search")?.addEventListener("submit", runSearch);
      $("#mlx-search-btn")?.addEventListener("click", runSearch);

      const plats = (dlg && $(".mlx-plats", dlg)) || $("#mlx-plats");
      plats?.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-plat]");
        if (!btn) return;
        this.setPlatform(btn.dataset.plat);
      });
      plats?.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        e.preventDefault();
        const ids = PLATS.map((p) => p.id);
        const i = ids.indexOf(this.platform);
        const n = e.key === "ArrowRight" ? (i + 1) % ids.length : (i - 1 + ids.length) % ids.length;
        this.setPlatform(ids[n]);
        plats.querySelector(`[data-plat="${ids[n]}"]`)?.focus();
      });

      $("#mlx-go-sources")?.addEventListener("click", () => this.openSources());

      const input = $("#mlx-q");
      input?.addEventListener("input", () => this.renderClearBtn());
      input?.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowDown") return;
        const first = $(".mlx-hit-main-btn", $("#mlx-results"));
        if (!first) return;
        e.preventDefault();
        first.focus();
      });
      $("#mlx-q-clear")?.addEventListener("click", () => this.clearSearch());
      $("#mlx-history")?.addEventListener("click", (e) => this.onHistoryClick(e));

      const results = $("#mlx-results");
      results?.addEventListener("click", (e) => this.onResultsClick(e));
      results?.addEventListener("keydown", (e) => this.onResultsKeydown(e));

      $("#mlx-more")?.addEventListener("click", () => this.loadMore());
      $("#mlx-quality")?.addEventListener("change", (e) => {
        if (!window.Music?.data) return;
        Music.data.quality = e.target.value;
        Music.save?.();
      });
    },

    isFileInput(el) {
      return !!el && el.tagName === "INPUT" && (el.type === "file" || el.getAttribute?.("type") === "file");
    },

    initSourcesDialog() {
      $("#mlx-import-script-url")?.addEventListener("click", () => this.importScriptUrl());
      $("#mlx-import-script-file")?.addEventListener("click", () => this.pickScriptFile("import"));
      const replaceEl = $("#mlx-replace-script-file");
      if (replaceEl) {
        if (this.isFileInput(replaceEl)) {
          replaceEl.addEventListener("change", (e) => this.onReplaceScriptFile(e));
        } else {
          replaceEl.addEventListener("click", () => this.pickScriptFile("replace"));
        }
      }
      $("#mlx-script-file")?.addEventListener("change", (e) => this.onScriptFile(e));
      $("#mlx-import-api")?.addEventListener("click", () => this.submitHttpApi());
      $("#mlx-api-cancel-edit")?.addEventListener("click", () => this.cancelEdit());
      $("#mlx-import-playlist")?.addEventListener("click", () => $("#mlx-playlist-file")?.click());
      $("#mlx-playlist-file")?.addEventListener("change", async (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f || !window.Music) return;
        await Music.addFiles([f]);
      });
      $("#mlx-source-list")?.addEventListener("click", (e) => this.onSourceClick(e));
      $("#mlx-probe-all")?.addEventListener("click", () => this.probeAll());
    },

    openSearch() {
      const dlg = $("#dialog-music-search");
      if (!dlg) return;
      if (window.Music && $("#mlx-quality")) $("#mlx-quality").value = Music.data?.quality || "320k";
      this.refreshSources();
      this.renderPlats();
      this.renderHistory();
      this.renderClearBtn();
      this.renderResults();
      window.Dlg?.open(dlg);
      // 触屏设备（hover:none + coarse 指针）打开时不自动聚焦搜索框，避免弹出软键盘遮挡结果
      const coarseTouch = typeof window.matchMedia === "function"
        && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
      if (!coarseTouch) {
        (window.requestAnimationFrame || ((f) => f()))(() => $("#mlx-q")?.focus());
      }
    },

    openSources() {
      const dlg = $("#dialog-music-sources");
      if (!dlg) return;
      this.refreshSources();
      this.renderEditState();
      this.renderReplaceState();
      window.Dlg?.open(dlg);
    },

    /* ===================== 搜索 ===================== */

    setPlatform(id) {
      if (!id || id === this.platform) return;
      this.platform = id;
      this.renderPlats();
      const q = ($("#mlx-q")?.value || "").trim() || this.q;
      if (q) this.search({ q });
    },

    /** 中止进行中的搜索 / 翻页，并让它们的迟到响应全部作废 */
    abortSearch() {
      this._searchSeq += 1;
      const ctrl = this._searchCtrl;
      this._searchCtrl = null;
      ctrl?.abort?.();
    },

    clearSearch() {
      this.abortSearch();
      this.q = "";
      this.loadedQ = "";
      this.loadedPlatform = "";
      this.items = [];
      this.page = 1;
      this.loading = false;
      this.loadingMore = false;
      this.isEnd = false;
      this.error = "";
      this.appendError = "";
      this.fallbackFrom = "";
      const input = $("#mlx-q");
      if (input) input.value = "";
      const box = $("#mlx-results");
      if (box) box.scrollTop = 0;
      this.renderClearBtn();
      this.renderResults();
      input?.focus();
    },

    renderClearBtn() {
      const btn = $("#mlx-q-clear");
      if (btn) btn.hidden = !($("#mlx-q")?.value || "");
    },

    async search({ q: explicitQ, platform: explicitPlatform } = {}) {
      const q = String(explicitQ ?? $("#mlx-q")?.value ?? "").trim();
      this.q = q;
      if (!q) {
        toast("输入歌名或歌手");
        $("#mlx-q")?.focus();
        return;
      }
      this.pushHistory(q);
      this.abortSearch();
      const ctrl = newController();
      this._searchCtrl = ctrl;
      const seq = this._searchSeq;
      const platform = explicitPlatform || this.platform;
      this.platform = platform;
      this.renderPlats();

      // 新搜索：立刻清掉旧结果，渲染骨架屏
      this.loading = true;
      this.loadingMore = false;
      this.items = [];
      this.page = 1;
      this.isEnd = false;
      this.error = "";
      this.appendError = "";
      this.fallbackFrom = "";
      this.loadedQ = "";
      this.loadedPlatform = "";
      const box = $("#mlx-results");
      if (box) box.scrollTop = 0;
      this.renderResults();

      try {
        const data = await this.fetchSearch(platform, q, 1, ctrl?.signal);
        if (seq !== this._searchSeq) return; // 已被更新的搜索取代
        if (!data.items.length && (!data.ok || data.error)) {
          this.error = data.error || `搜索失败 (HTTP ${data.status})`;
          toast(this.error);
        } else {
          this.items = data.items;
          this.loadedQ = q;
          this.loadedPlatform = platform;
          this.isEnd = !!data.isEnd;
          this.fallbackFrom = data.fallbackFrom;
          if (!data.items.length) toast("没有搜到结果，换个词或曲库再试");
          else toast(`找到 ${data.items.length} 首`);
        }
      } catch (e) {
        if (isAbort(e, ctrl?.signal) || seq !== this._searchSeq) return;
        this.error = e.message || String(e);
        toast("搜索失败：" + this.error);
      } finally {
        if (this._searchCtrl === ctrl) this._searchCtrl = null;
        if (seq === this._searchSeq) {
          this.loading = false;
          this.renderResults();
        }
      }
    },

    /** 「再加载 25 首」：用 loadedQ / loadedPlatform 请求 page + 1，只有成功才提交 page */
    async loadMore() {
      if (this.loading || this.loadingMore || !this.items.length || this.isEnd) return;
      const q = this.loadedQ;
      const platform = this.loadedPlatform || this.platform;
      if (!q) return;
      const next = this.page + 1;
      const seq = this._searchSeq;
      const ctrl = newController();
      this._searchCtrl = ctrl;
      this.loadingMore = true;
      this.appendError = "";
      this.renderMore();
      try {
        const data = await this.fetchSearch(platform, q, next, ctrl?.signal);
        if (seq !== this._searchSeq) return;
        if (!data.items.length && (!data.ok || data.error)) {
          throw new Error(data.error || `加载失败 (HTTP ${data.status})`);
        }
        const seen = new Set(this.items.map(hitKey));
        const fresh = data.items.filter((it) => {
          const k = hitKey(it);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        this.items = this.items.concat(fresh);
        this.page = next;
        this.isEnd = !!data.isEnd || !data.items.length;
        toast(fresh.length ? `已加载 ${this.items.length} 首` : "没有更多了");
      } catch (e) {
        if (isAbort(e, ctrl?.signal) || seq !== this._searchSeq) return;
        this.appendError = e.message || String(e);
        toast("加载更多失败：" + this.appendError);
      } finally {
        if (this._searchCtrl === ctrl) this._searchCtrl = null;
        if (seq === this._searchSeq) {
          this.loadingMore = false;
          this.renderResults();
        }
      }
    },

    async fetchSearch(platform, q, page, signal) {
      const qs = new URLSearchParams({ platform, q, page: String(page), pageSize: String(PAGE_SIZE) });
      const init = { credentials: "same-origin" };
      if (signal) init.signal = signal;
      const r = await fetch("/api/music/search?" + qs.toString(), init);
      const data = await r.json().catch(() => ({}));
      const raw = data.items || data.list || data.data?.items || [];
      const items = (Array.isArray(raw) ? raw : [])
        .filter((x) => x && x.name)
        .map((x) => ({ ...x, id: String(x.id ?? ""), platform: x.platform || platform }));
      return {
        ok: r.ok,
        status: r.status,
        items,
        isEnd: !!data.isEnd,
        error: data.error || "",
        fallbackFrom: data.fallbackFrom || "",
        total: data.total,
        page: data.page,
      };
    },

    onErrorAction(kind) {
      const q = this.q;
      if (kind === "retry") return this.search({ q });
      if (kind === "mix") return this.search({ q, platform: "mix" });
      if (kind === "retry-more") return this.loadMore();
      if (kind === "mix-more") return this.search({ q: this.loadedQ, platform: "mix" });
      return undefined;
    },

    /* ---------- 搜索历史 ---------- */

    history() {
      const list = window.Music?.data?.searchHistory;
      return Array.isArray(list) ? list.filter((x) => typeof x === "string" && x) : [];
    },

    writeHistory(list) {
      const music = window.Music;
      if (!music?.data) return;
      music.data.searchHistory = list.slice(0, MAX_HISTORY);
      music.save?.();
      this.renderHistory();
    },

    pushHistory(q) {
      const clean = String(q ?? "").trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      const list = this.history().filter((x) => x.toLowerCase() !== lower);
      list.unshift(clean);
      this.writeHistory(list);
    },

    removeHistory(q) {
      this.writeHistory(this.history().filter((x) => x !== q));
    },

    clearHistory() {
      this.writeHistory([]);
    },

    renderHistory() {
      const box = $("#mlx-history");
      if (!box) return;
      const list = this.history();
      box.hidden = !list.length;
      if (!list.length) {
        box.innerHTML = "";
        return;
      }
      const chips = list.map((q) => `<span class="mlx-hist-item">
          <button type="button" class="chip mlx-hist-chip" data-hist="${escapeHtml(q)}" aria-label="搜索 ${escapeHtml(q)}">${escapeHtml(q)}</button>
          <button type="button" class="mlx-hist-del" data-hist-del="${escapeHtml(q)}" aria-label="删除 ${escapeHtml(q)}">×</button>
        </span>`).join("");
      box.innerHTML = `<span class="mlx-hist-label">最近搜索</span>${chips}<button type="button" class="mlx-hist-clear" data-hist-clear="1">清空</button>`;
    },

    onHistoryClick(e) {
      const del = e.target.closest("[data-hist-del]");
      if (del) {
        e.preventDefault();
        e.stopPropagation();
        this.removeHistory(del.dataset.histDel);
        return;
      }
      if (e.target.closest("[data-hist-clear]")) {
        e.preventDefault();
        e.stopPropagation();
        this.clearHistory();
        return;
      }
      const chip = e.target.closest("[data-hist]");
      if (!chip) return;
      e.preventDefault();
      e.stopPropagation();
      const q = chip.dataset.hist || "";
      const input = $("#mlx-q");
      if (input) input.value = q;
      this.renderClearBtn();
      this.search({ q });
    },

    /* ---------- 结果渲染 ---------- */

    renderPlats() {
      const dlg = $("#dialog-music-search");
      const box = (dlg && $(".mlx-plats", dlg)) || $("#mlx-plats") || $(".mlx-plats");
      if (!box) return;
      box.innerHTML = PLATS.map((p) => {
        const on = this.platform === p.id;
        return `<button type="button" class="chip mlx-tab${on ? " is-on" : ""}" role="radio" aria-checked="${on ? "true" : "false"}" data-plat="${p.id}">${p.name}</button>`;
      }).join("");
    },

    renderResults() {
      const box = $("#mlx-results");
      if (!box) return;
      // 重绘会重建 DOM：保住滚动位置和键盘焦点
      const active = document.activeElement;
      const keep = active && box.contains(active)
        ? {
          id: active.id || "",
          idx: active.closest("[data-idx]")?.dataset.idx,
          act: active.closest("[data-act]")?.dataset.act || "main",
        }
        : null;
      const top = box.scrollTop;
      box.innerHTML = this.resultsHtml();
      box.scrollTop = top;
      this.mountCovers(box);
      this.renderMore();
      if (keep) {
        if (keep.idx !== undefined) {
          const row = box.querySelector(`[data-idx="${keep.idx}"]`);
          const wanted = keep.act === "main" ? $(".mlx-hit-main-btn", row) : $(`[data-act="${keep.act}"]`, row);
          const target = wanted && !wanted.disabled ? wanted : $(".mlx-hit-main-btn", row);
          target?.focus();
        } else if (keep.id === "mlx-add-all") {
          $("#mlx-add-all", box)?.focus();
        }
      }
    },

    resultsHtml() {
      if (this.loading && !this.items.length) return this.skeletonHtml();
      if (!this.items.length) {
        if (this.error) return this.emptyHtml("error");
        return this.emptyHtml(this.q ? "nohit" : "idle");
      }
      const rows = this.items.map((it, i) => this.rowHtml(it, i)).join("");
      const fallback = this.fallbackFrom
        ? `<div class="mlx-fallback-note">「${escapeHtml(PLAT_NAMES[this.fallbackFrom] || this.fallbackFrom)}」没有结果，已切到聚合搜索。</div>`
        : "";
      return `<div class="mlx-count"><span>共 ${this.items.length} 首</span><button type="button" class="btn-secondary mlx-add-all" id="mlx-add-all">全部加入</button></div>${fallback}${this.appendErrorHtml()}<ul class="mlx-hits">${rows}</ul>`;
    },

    skeletonHtml() {
      const rows = Array.from({ length: SKELETON_ROWS }, () => `<li class="mlx-hit mlx-skeleton" aria-hidden="true"><span class="mlx-skeleton-bar"></span><span class="mlx-skeleton-bar"></span><span class="mlx-skeleton-bar"></span></li>`).join("");
      return `<div class="mlx-count" aria-busy="true">正在搜「${escapeHtml(this.q)}」…</div><ul class="mlx-hits">${rows}</ul>`;
    },

    emptyHtml(kind) {
      const mix = this.platform !== "mix";
      if (kind === "error") {
        return `<div class="mlx-empty mlx-error" role="alert">
          <p>搜索「${escapeHtml(this.q)}」失败</p>
          <p class="mlx-empty-note">${escapeHtml(this.error)}</p>
          <div class="mlx-empty-acts">
            <button type="button" class="btn-secondary" data-err="retry">重试</button>
            ${mix ? '<button type="button" class="btn-secondary" data-err="mix">切到聚合搜索</button>' : ""}
          </div>
        </div>`;
      }
      if (kind === "nohit") {
        return `<div class="mlx-empty">
          <p>没有「${escapeHtml(this.q)}」的结果。</p>
          <p class="mlx-empty-note">换个曲库，或改几个字再搜。</p>
          <div class="mlx-empty-acts">${mix ? '<button type="button" class="btn-secondary" data-err="mix">切到聚合搜索</button>' : ""}</div>
        </div>`;
      }
      return `<div class="mlx-empty">
        <p>输入歌名或歌手，回车搜索。</p>
        <p class="mlx-empty-note">点一行即播，「下一首」插到当前歌曲之后，「加入」只进列表。</p>
      </div>`;
    },

    appendErrorHtml() {
      if (!this.appendError) return "";
      const mix = this.loadedPlatform !== "mix";
      return `<div class="mlx-error-bar" role="alert"><span>加载更多失败：${escapeHtml(this.appendError)}</span>
        <span class="mlx-empty-acts">
          <button type="button" class="btn-secondary" data-err="retry-more">重试</button>
          ${mix ? '<button type="button" class="btn-secondary" data-err="mix-more">切到聚合搜索</button>' : ""}
        </span></div>`;
    },

    rowHtml(it, i) {
      const dur = Number.isFinite(it.durationMs) && it.durationMs > 0 ? fmt(it.durationMs / 1000) : "";
      const sub = [it.artists, it.album].filter(Boolean).join(" · ") || "未知艺人";
      const meta = [PLAT_NAMES[it.platform] || it.platform, dur].filter(Boolean).join(" · ");
      const playing = this.isPlaying(it);
      const inList = this.hasTrack(it);
      const badge = playing
        ? '<span class="mlx-hit-badge is-playing">播放中</span>'
        : inList ? '<span class="mlx-hit-badge is-inlist">已在列表</span>' : "";
      const pic = safeHttp(it.picUrl ?? it.img ?? it.cover);
      return `<li class="mlx-hit${playing ? " is-playing" : ""}" data-idx="${i}">
        <div class="mlx-hit-num">${i + 1}</div>
        <span class="mlx-hit-cover" aria-hidden="true"${pic ? ` data-pic="${escapeHtml(pic)}"` : ""}><span class="mlx-cover-fallback">♪</span></span>
        <button type="button" class="mlx-hit-main-btn" aria-label="播放 ${escapeHtml(it.name)}"${playing ? ' aria-current="true"' : ""}>
          <span class="mlx-hit-name">${highlight(it.name, this.loadedQ)}${qualityTag(it)}</span>
          <span class="mlx-hit-sub">${highlight(sub, this.loadedQ)}</span>
        </button>
        <div class="mlx-hit-meta">${escapeHtml(meta)}</div>
        ${badge}
        <div class="mlx-hit-acts">
          <button type="button" data-act="next" aria-label="下一首播放 ${escapeHtml(it.name)}">下一首</button>
          <button type="button" data-act="add" aria-label="加入 ${escapeHtml(it.name)}"${inList ? ' disabled aria-pressed="true"' : ""}>${inList ? "已加入" : "加入"}</button>
        </div>
      </li>`;
    },

    /** 封面：只接受 http(s)，加载失败就退回音符占位，绝不留裂图 */
    mountCovers(box) {
      if (typeof document.createElement !== "function") return;
      for (const cover of $$(".mlx-hit-cover[data-pic]", box)) {
        const url = safeHttp(cover.dataset.pic);
        if (!url) continue;
        const img = document.createElement("img");
        img.alt = "";
        img.width = 36;
        img.height = 36;
        img.loading = "lazy";
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        img.className = "mlx-cover-img";
        img.addEventListener("load", () => {
          cover.classList.add("has-cover");
          $(".mlx-cover-fallback", cover)?.setAttribute("hidden", "");
        });
        img.addEventListener("error", () => {
          img.remove?.();
          cover.classList.remove("has-cover");
        });
        img.src = url;
        cover.appendChild(img);
      }
    },

    renderMore() {
      const more = $("#mlx-more");
      if (!more) return;
      const show = !!this.items.length && !this.isEnd && !this.loading;
      more.hidden = !show;
      more.disabled = !!this.loadingMore;
      if (typeof more.setAttribute === "function") more.setAttribute("aria-busy", this.loadingMore ? "true" : "false");
      more.textContent = this.loadingMore ? "加载中…" : this.appendError ? "重试加载更多" : `再加载 ${PAGE_SIZE} 首`;
    },

    /* ---------- 结果交互 ---------- */

    onResultsClick(e) {
      const err = e.target.closest("[data-err]");
      if (err) {
        e.preventDefault();
        e.stopPropagation();
        this.onErrorAction(err.dataset.err);
        return;
      }
      if (e.target.closest("#mlx-add-all")) {
        e.stopPropagation();
        this.addAll();
        return;
      }
      const row = e.target.closest("[data-idx]");
      if (!row) return;
      const hit = this.items[Number(row.dataset.idx)];
      if (!hit) return;
      const act = e.target.closest("[data-act]");
      if (act) {
        e.stopPropagation();
        if (!act.disabled) this.act(hit, act.dataset.act);
        return;
      }
      if (e.target.closest(".mlx-hit-acts")) return;
      this.act(hit, "play");
    },

    onResultsKeydown(e) {
      const row = e.target.closest("[data-idx]");
      if (!row) return;
      const hit = this.items[Number(row.dataset.idx)];
      const key = e.key;
      const isSpace = key === " " || e.code === "Space";
      const nav = key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End";

      if (nav) {
        e.preventDefault();
        e.stopPropagation();
        this.moveFocus(row, key);
        return;
      }
      if (key === "Enter" || isSpace) {
        // 关键：已处理的键不再冒泡，否则 music.js 的全局空格会把刚播的歌立刻暂停
        e.stopPropagation();
        if (e.target.closest("[data-act]")) return; // 操作按钮交给原生 click
        e.preventDefault();
        if (hit) this.act(hit, "play");
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target.closest("[data-act]")) return;
      const k = key.toLowerCase();
      if (k === "a" || k === "n") {
        e.preventDefault();
        e.stopPropagation();
        if (hit) this.act(hit, k === "a" ? "add" : "next");
      }
    },

    moveFocus(row, key) {
      const btns = $$(".mlx-hit-main-btn", $("#mlx-results")).filter((b) => !b.closest(".mlx-skeleton"));
      if (!btns.length) return;
      let i = btns.indexOf($(".mlx-hit-main-btn", row));
      if (i < 0) i = 0;
      const n = key === "Home" ? 0
        : key === "End" ? btns.length - 1
          : key === "ArrowUp" ? Math.max(0, i - 1)
            : Math.min(btns.length - 1, i + 1);
      btns[n]?.focus();
    },

    act(hit, kind) {
      if (!hit || !window.Music) return null;
      if (kind === "add") return this.enqueue(hit, false);
      if (kind === "next") return this.playNext(hit);
      return this.enqueue(hit, true);
    },

    hasTrack(hit) {
      const music = window.Music;
      if (!music) return false;
      if (typeof music.hasLxTrack === "function") return !!music.hasLxTrack(hit);
      return (music.data?.tracks || []).some((t) =>
        t.kind === "lx" && t.platform === hit.platform && String(t.songId) === String(hit.id)
      );
    },

    isPlaying(hit) {
      const cur = window.Music?.currentTrack?.();
      return !!cur && cur.kind === "lx" && cur.platform === hit.platform && String(cur.songId) === String(hit.id);
    },

    enqueue(hit, play) {
      const music = window.Music;
      if (!music || typeof music.addLxTrack !== "function") return null;
      const id = music.addLxTrack(hit, { play });
      if (!id) return null;
      toast(play ? `正在播放「${hit.name}」` : `已加入「${hit.name}」`);
      if (play && window.MusicUI && !MusicUI.isVisible()) MusicUI.show();
      this.renderResults();
      return id;
    },

    /** 下一首：优先交给 addLxTrack(hit, { next: true })；旧版播放器不支持时自己把歌挪到当前曲目之后 */
    playNext(hit) {
      const music = window.Music;
      if (!music || typeof music.addLxTrack !== "function") return null;
      const id = music.addLxTrack(hit, { next: true, play: false });
      if (!id) return null;
      this.ensureAfterCurrent(id);
      toast(`下一首播放「${hit.name}」`);
      this.renderResults();
      return id;
    },

    ensureAfterCurrent(id) {
      const music = window.Music;
      const tracks = music?.data?.tracks;
      if (!Array.isArray(tracks)) return;
      const cur = music.data.current;
      const idx = tracks.findIndex((t) => t.id === id);
      if (cur < 0 || idx < 0 || idx === cur) return;
      const want = cur + 1;
      if (idx === want) return;
      const [t] = tracks.splice(idx, 1);
      if (idx < want) {
        music.data.current -= 1;
        tracks.splice(want - 1, 0, t);
      } else {
        tracks.splice(want, 0, t);
      }
      music.save?.();
      music.render?.();
      window.MusicUI?.render?.();
    },

    addAll() {
      const music = window.Music;
      if (!music || !this.items.length) return 0;
      const before = this.items.filter((h) => this.hasTrack(h)).length;
      try {
        if (typeof music.addLxTracks === "function") {
          music.addLxTracks(this.items.slice());
        } else if (typeof music.addLxTrack === "function") {
          for (const h of this.items) music.addLxTrack(h, { play: false });
        } else {
          return 0;
        }
      } catch (e) {
        toast("批量加入失败：" + (e.message || e));
        return 0;
      }
      const after = this.items.filter((h) => this.hasTrack(h)).length;
      const added = after - before;
      const skipped = this.items.length - after;
      toast(added ? `已加入 ${added} 首${skipped ? `，${skipped} 首未加入` : ""}` : "这些歌都已在列表里");
      this.renderResults();
      return added;
    },

    /* ===================== 音源管理 ===================== */

    source(id) {
      return this.sources.find((s) => s.id === id) || null;
    },

    feedback(msg, kind = "ok") {
      const el = $("#mlx-src-feedback");
      if (!el) {
        if (msg) toast(msg);
        return;
      }
      el.textContent = msg || "";
      el.hidden = !msg;
      el.classList.remove("is-error", "is-ok");
      if (msg) el.classList.add(kind === "error" ? "is-error" : "is-ok");
      if (typeof el.setAttribute === "function") el.setAttribute("role", kind === "error" ? "alert" : "status");
    },

    /** 所有 POST / PATCH / DELETE 都走这里：r.ok 与 data.ok 任一为假即抛错 */
    async api(method, url, body) {
      const init = { method, credentials: "same-origin" };
      if (body !== undefined) {
        init.headers = { "content-type": "application/json" };
        init.body = JSON.stringify(body);
      }
      const r = await fetch(url, init);
      let data = {};
      try { data = await r.json(); } catch (_) { data = {}; }
      if (!r.ok || data.ok === false) {
        const err = new Error(data.error || `请求失败 (HTTP ${r.status})`);
        err.status = r.status;
        throw err;
      }
      return data;
    },

    /** 提交期间锁住按钮防重复提交，返回解锁函数 */
    lock(selectors) {
      const els = selectors.map((s) => $(s)).filter(Boolean);
      for (const el of els) el.disabled = true;
      return () => { for (const el of els) el.disabled = false; };
    },

    invalidate() {
      window.Music?.invalidatePlaybackUrls?.();
    },

    async refreshSources() {
      try {
        const data = await this.api("GET", "/api/music/sources");
        this.sources = Array.isArray(data.items) ? data.items : [];
        this.sourcesError = "";
      } catch (e) {
        this.sourcesError = e.message || String(e);
        if ($("#dialog-music-sources")?.open) this.feedback(`音源列表加载失败：${this.sourcesError}`, "error");
      }
      this.renderSourceHint();
      this.renderSourceList();
      return this.sources;
    },

    renderSourceHint() {
      const el = $("#mlx-source-hint");
      const banner = $("#mlx-banner");
      const all = this.sources;
      const valid = all.filter((s) => s.enabled && !s.expired);
      const expiredOn = all.filter((s) => s.enabled && s.expired).length;
      if (el) {
        el.textContent = valid.length
          ? `已接入 ${valid.length} 个可用音源 · 点一行即播${expiredOn ? ` · ${expiredOn} 个已过期` : ""}`
          : "没有可用音源，搜得到但可能播不了";
      }
      if (banner) {
        banner.hidden = valid.length > 0;
        const p = $("p", banner);
        if (p) {
          if (p.dataset && !("defaultText" in p.dataset)) {
            p.setAttribute?.("data-default-text", p.textContent);
          }
          if (!valid.length && expiredOn) {
            p.textContent = "有音源已过期，播放会失败。去音源页更新脚本或换一个音源。";
          } else if (p.dataset?.defaultText) {
            p.textContent = p.dataset.defaultText;
          }
        }
      }
    },

    sourceStatus(s, now = Date.now()) {
      if (!s.enabled || s.status === "disabled") return "disabled";
      if (s.expired || s.status === "expired") return "expired";
      if ((Number(s.health?.openUntil) || 0) > now) return "cooldown";
      if (s.hasUpdate || s.status === "update") return "update";
      if (s.status === "cooldown") return "cooldown";
      return "ok";
    },

    statusBadge(s, status, now = Date.now()) {
      switch (status) {
        case "disabled": return "已停用";
        case "expired": return "已过期";
        case "update": return "有更新";
        case "cooldown": {
          const left = Math.ceil(((Number(s.health?.openUntil) || now) - now) / 1000);
          return Number.isFinite(left) && left > 0 ? `冷却中 ${left}s` : "冷却中";
        }
        default: return s.builtin ? "内置" : "正常";
      }
    },

    platformLabels(s) {
      const raw = s.platforms;
      const plats = Array.isArray(raw)
        ? Object.fromEntries(raw.filter(Boolean).map((k) => [String(k), {}]))
        : (raw && typeof raw === "object" ? raw : {});
      const keys = Object.keys(plats).filter((k) => k !== "mix");
      if (!keys.length) return s.type === "http-api" ? "HTTP" : s.builtin ? "内置" : "脚本";
      const rank = (k) => {
        const i = PLATS.findIndex((p) => p.id === k);
        return i < 0 ? PLATS.length : i;
      };
      keys.sort((a, b) => rank(a) - rank(b));
      return keys.map((k) => {
        const p = plats[k] || {};
        const name = PLAT_NAMES[k] || p.name || k;
        const lyricOnly = p.type === "lyric" || (Array.isArray(p.actions) && p.actions.length > 0 && !p.actions.includes("musicUrl"));
        return lyricOnly ? `${name}(仅歌词)` : name;
      }).join(" / ");
    },

    sourceNote(s) {
      const parts = [];
      if (s.expired) parts.push(`已过期：${s.expiryReason || "音源脚本已失效"}`);
      if (s.health?.lastError) parts.push(`最近错误：${s.health.lastError}`);
      if (!parts.length && s.description) parts.push(s.description);
      return parts.join(" · ");
    },

    renderSourceList() {
      const box = $("#mlx-source-list");
      if (!box) return;
      if (!this.sources.length) {
        box.innerHTML = `<li class="mlx-src-empty">${this.sourcesError ? `音源列表加载失败：${escapeHtml(this.sourcesError)}` : "还没有音源。把洛雪用的 <code>.js</code> 脚本导入进来，或填一个 HTTP 音源 API。"}</li>`;
        return;
      }
      const expiredOn = this.sources.filter((s) => s.enabled && s.expired);
      const warning = expiredOn.length
        ? `<li class="mlx-src-warning" role="alert"><span>${expiredOn.length} 个音源已过期，播放会失败。</span><button type="button" class="btn-secondary" data-act="disable-expired">一键停用过期源</button></li>`
        : "";
      box.innerHTML = warning + this.sources.map((s, i) => this.sourceHtml(s, i)).join("");
    },

    sourceHtml(s, i) {
      const status = this.sourceStatus(s);
      const badge = `<span class="mlx-src-badge is-${status}">${escapeHtml(this.statusBadge(s, status))}</span>`;
      const probe = this._probes[s.id];
      const probeHtml = probe
        ? `<span class="mlx-probe-result ${probe.pending ? "is-pending" : probe.ok ? "is-ok" : "is-bad"}" data-probe="${escapeHtml(s.id)}">${probe.pending ? "测试中…" : escapeHtml(probe.text)}</span>`
        : "";
      const kind = s.builtin ? "内置" : s.type === "http-api" ? "HTTP API" : s.type === "builtin-gd" ? "GD 音乐台" : "洛雪脚本";
      const facts = [escapeHtml(kind), escapeHtml(this.platformLabels(s))];
      if (s.version) facts.push("v" + escapeHtml(String(s.version).replace(/^v/i, "")));
      const latency = Number(s.health?.avgLatencyMs);
      if (Number.isFinite(latency) && latency > 0) facts.push(Math.round(latency) + "ms");
      const home = safeHttp(s.homepage);
      const homeHtml = home ? ` · <a href="${escapeHtml(home)}" target="_blank" rel="noopener noreferrer">主页</a>` : "";
      const note = this.sourceNote(s);
      const updateUrl = safeHttp(s.updateAlert?.updateUrl);
      const alert = s.updateAlert?.log
        ? `<div class="mlx-src-alert">${escapeHtml(s.updateAlert.log)}${updateUrl ? ` <a href="${escapeHtml(updateUrl)}" target="_blank" rel="noopener noreferrer">去更新</a>` : ""}</div>`
        : "";
      const sid = escapeHtml(s.id);
      const busy = this._busy.has(s.id);
      const dis = (on) => (on ? " disabled" : "");
      const acts = [
        `<button type="button" data-sid="${sid}" data-act="toggle" data-on="${s.enabled ? "1" : "0"}" aria-pressed="${s.enabled ? "true" : "false"}"${dis(busy)}>${s.enabled ? "停用" : "启用"}</button>`,
        `<button type="button" data-sid="${sid}" data-act="probe"${dis(busy || probe?.pending)}>${probe?.pending ? "测试中…" : "测试"}</button>`,
        `<button type="button" data-sid="${sid}" data-act="up" aria-label="上移 ${escapeHtml(s.name)}"${dis(i === 0 || this._reordering)}>↑</button>`,
        `<button type="button" data-sid="${sid}" data-act="down" aria-label="下移 ${escapeHtml(s.name)}"${dis(i === this.sources.length - 1 || this._reordering)}>↓</button>`,
      ];
      if (s.type === "http-api") {
        acts.push(`<button type="button" data-sid="${sid}" data-act="edit"${dis(busy)}>${this._editId === s.id ? "编辑中…" : "编辑"}</button>`);
      } else if (s.type === "lx-script") {
        if (safeHttp(s.sourceUrl)) {
          acts.push(`<button type="button" data-sid="${sid}" data-act="refresh"${dis(busy)}>${busy ? "更新中…" : "更新"}</button>`);
        } else {
          if (this._replaceId === s.id) {
            acts.push(`<button type="button" data-sid="${sid}" data-act="replace-file"${dis(busy)}>选择 .js 文件</button>`);
          }
          acts.push(`<button type="button" data-sid="${sid}" data-act="replace"${dis(busy)}>${this._replaceId === s.id ? "取消替换" : "替换/绑定链接"}</button>`);
        }
      }
      if (!s.builtin) acts.push(`<button type="button" data-sid="${sid}" data-act="del" aria-label="删除 ${escapeHtml(s.name)}">删除</button>`);
      const cls = ["mlx-src"];
      if (!s.enabled) cls.push("off");
      if (this._editId === s.id) cls.push("is-editing");
      if (this._replaceId === s.id) cls.push("is-replace-target");
      return `<li class="${cls.join(" ")}" data-src="${sid}">
        <div class="mlx-src-main">
          <div class="mlx-src-name">${escapeHtml(s.name)}${badge}${probeHtml}</div>
          <div class="mlx-src-sub">${facts.join(" · ")}${homeHtml}</div>
          ${note ? `<div class="mlx-src-note">${escapeHtml(note)}</div>` : ""}
          ${alert}
        </div>
        <div class="mlx-src-acts">${acts.join("")}</div>
      </li>`;
    },

    onSourceClick(e) {
      const btn = e.target.closest("[data-act]");
      if (!btn || btn.disabled) return;
      e.stopPropagation();
      const act = btn.dataset.act;
      if (act === "disable-expired") return this.disableExpired();
      const id = btn.dataset.sid;
      if (!id) return;
      switch (act) {
        case "del": return this.removeSource(id);
        case "toggle": return this.toggleSource(id, btn.dataset.on !== "1");
        case "probe": return this.probeSource(id);
        case "refresh": return this.refreshSource(id, { url: this.source(id)?.sourceUrl });
        case "replace": return this.startReplace(id);
        case "replace-file": return this.pickScriptFile("replace");
        case "edit": return this.startEdit(id);
        case "up":
        case "down": return this.moveSource(id, act);
        default: return undefined;
      }
    },

    async removeSource(id) {
      if (!confirm("删除这个音源？")) return;
      try {
        await this.api("DELETE", `/api/music/sources/${enc(id)}`);
        delete this._probes[id];
        if (this._editId === id) this.cancelEdit();
        if (this._replaceId === id) {
          this._replaceId = "";
          this.renderReplaceState();
        }
        this.invalidate();
        toast("音源已删除");
        await this.refreshSources();
      } catch (e) {
        this.feedback(`删除失败：${e.message || e}`, "error");
      }
    },

    async toggleSource(id, enabled) {
      if (this._busy.has(id)) return;
      this._busy.add(id);
      this.renderSourceList();
      try {
        await this.api("PATCH", `/api/music/sources/${enc(id)}`, { enabled });
        this.invalidate();
      } catch (e) {
        this.feedback(`${enabled ? "启用" : "停用"}失败：${e.message || e}`, "error");
      } finally {
        this._busy.delete(id);
        await this.refreshSources();
      }
    },

    /** 一键停用所有「启用且已过期」的音源 */
    async disableExpired() {
      if (this._disablingExpired) return 0;
      const list = this.sources.filter((s) => s.enabled && s.expired);
      if (!list.length) return 0;
      this._disablingExpired = true;
      try {
        const results = await Promise.allSettled(list.map((s) => this.api("PATCH", `/api/music/sources/${enc(s.id)}`, { enabled: false })));
        const failed = results.filter((r) => r.status === "rejected");
        this.invalidate();
        await this.refreshSources();
        const done = list.length - failed.length;
        if (failed.length) this.feedback(`已停用 ${done} 个过期音源，${failed.length} 个失败：${failed[0].reason?.message || ""}`, "error");
        else this.feedback(`已停用 ${done} 个过期音源`, "ok");
        return done;
      } finally {
        this._disablingExpired = false;
      }
    },

    async moveSource(id, dir) {
      if (this._reordering) return;
      const i = this.sources.findIndex((s) => s.id === id);
      const j = dir === "up" ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= this.sources.length) return;
      const before = this.sources;
      const next = before.slice();
      next[i] = before[j];
      next[j] = before[i];
      this.sources = next;
      this._reordering = true;
      this.renderSourceList();
      try {
        const data = await this.api("PATCH", "/api/music/sources/order", { ids: next.map((s) => s.id) });
        if (Array.isArray(data.items) && data.items.length) this.sources = data.items;
        this.invalidate();
        this.feedback("已调整音源优先级", "ok");
      } catch (e) {
        this.sources = before; // 回滚
        this.feedback(`排序失败：${e.message || e}`, "error");
      } finally {
        this._reordering = false;
      }
      this.renderSourceList();
      this.renderSourceHint();
    },

    /* ---------- 探测 ---------- */

    async probeSource(id) {
      const s = this.source(id);
      if (!s || this._probes[id]?.pending) return this._probes[id] || null;
      this._probes[id] = { pending: true };
      this.renderSourceList();
      let out;
      try {
        const r = await fetch(`/api/music/sources/${enc(id)}/test`, { method: "POST", credentials: "same-origin" });
        const d = await r.json().catch(() => ({}));
        if (d.health && typeof d.health === "object") s.health = d.health;
        if (typeof d.expired === "boolean") s.expired = d.expired;
        if (d.updateAlert !== undefined) s.updateAlert = d.updateAlert;
        if (r.ok && d.ok && d.reachable !== false && !d.expired) {
          const ms = Math.round(Number(d.latencyMs) || 0);
          out = { ok: true, text: `✓ ${ms}ms${d.quality ? ` · ${d.quality}` : ""}` };
        } else {
          const reason = d.expired
            ? "已过期"
            : (d.error || (d.httpStatus ? `HTTP ${d.httpStatus}` : (!r.ok ? `HTTP ${r.status}` : "不可达")));
          out = { ok: false, text: `✗ ${reason}` };
        }
      } catch (e) {
        out = { ok: false, text: "✗ " + (e.message || String(e)) };
      }
      this._probes[id] = out;
      this.renderSourceList();
      this.renderSourceHint();
      return out;
    },

    /** 全部测试：只测启用中的音源，并发上限 2 */
    async probeAll() {
      if (this._probeAllBusy) return;
      const list = this.sources.filter((s) => s.enabled && !s.expired);
      if (!list.length) {
        this.feedback("没有可测试的启用中音源", "error");
        return 0;
      }
      const btn = $("#mlx-probe-all");
      this._probeAllBusy = true;
      if (btn) {
        btn.disabled = true;
        if (typeof btn.setAttribute === "function") btn.setAttribute("aria-busy", "true");
      }
      let i = 0;
      const worker = async () => {
        while (i < list.length) {
          const s = list[i];
          i += 1;
          await this.probeSource(s.id);
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, list.length) }, () => worker()));
      } finally {
        this._probeAllBusy = false;
        if (btn) {
          btn.disabled = false;
          if (typeof btn.setAttribute === "function") btn.setAttribute("aria-busy", "false");
        }
      }
      const ok = list.filter((s) => this._probes[s.id]?.ok).length;
      this.feedback(`测试完成：${ok}/${list.length} 个可用`, ok ? "ok" : "error");
      return ok;
    },

    /* ---------- 更新 / 替换 ---------- */

    refreshMessage(s, d) {
      const prev = String(d.prevVersion ?? s.version ?? "").replace(/^v/i, "");
      const next = String(d.newVersion ?? s.version ?? "").replace(/^v/i, "");
      const changed = typeof d.changed === "boolean" ? d.changed : !!prev && !!next && prev !== next;
      if (changed) return `「${s.name}」已更新：v${prev || "?"} → v${next || "?"}`;
      return `「${s.name}」已是最新${next ? `（v${next}）` : ""}`;
    },

    /** 从原地址 / 新脚本刷新音源：POST /api/music/sources/:id/refresh */
    async refreshSource(id, body = {}) {
      const s = this.source(id);
      if (!s || this._busy.has(id)) return null;
      this._busy.add(id);
      this.renderSourceList();
      try {
        const d = await this.api("POST", `/api/music/sources/${enc(id)}/refresh`, body);
        if (d.source && typeof d.source === "object") {
          this.sources = this.sources.map((x) => (x.id === id ? { ...x, ...d.source } : x));
        }
        this.invalidate();
        const msg = this.refreshMessage(this.source(id) || s, d);
        this.feedback(msg, "ok");
        toast(msg);
        await this.refreshSources();
        return d;
      } catch (e) {
        this.feedback(`更新失败：${e.message || e}`, "error");
        return null;
      } finally {
        this._busy.delete(id);
        this.renderSourceList();
      }
    },

    /** 旧脚本没有 sourceUrl：进入「替换模式」，之后可选本地 .js 替换，或填更新地址绑定 */
    startReplace(id) {
      const s = this.source(id);
      if (!s) return;
      this._replaceId = this._replaceId === id ? "" : id;
      this.renderSourceList();
      this.renderReplaceState();
      if (!this._replaceId) return;
      this.feedback(`已选择「${s.name}」：点「选择 .js 文件」上传新脚本，或在下方填入脚本地址后点「绑定并更新」。`, "ok");
      $("#mlx-script-url")?.focus();
    },

    renderReplaceState() {
      const btn = $("#mlx-import-script-url");
      if (!btn) return;
      const target = this._replaceId ? this.source(this._replaceId) : null;
      btn.textContent = target ? `绑定并更新「${target.name}」` : "从网址导入";
    },

    pickScriptFile(purpose) {
      if (purpose === "replace") {
        if (!this._replaceId) {
          this.feedback("先在要替换的音源卡片上点「替换/绑定链接」", "error");
          return;
        }
        const replaceEl = $("#mlx-replace-script-file");
        if (this.isFileInput(replaceEl)) {
          replaceEl.click();
          return;
        }
        this._filePurpose = "replace";
        $("#mlx-script-file")?.click();
        return;
      }
      this._filePurpose = "import";
      $("#mlx-script-file")?.click();
    },

    scriptTooBig(file, text) {
      const size = Number(file?.size);
      if (Number.isFinite(size) && size > MAX_SCRIPT_BYTES) {
        return `脚本过大（${(size / 1048576).toFixed(1)}MB），上限 1.5MB`;
      }
      if (typeof text === "string") {
        const bytes = typeof TextEncoder === "function" ? new TextEncoder().encode(text).length : text.length;
        if (bytes > MAX_SCRIPT_BYTES) return `脚本过大（${(bytes / 1048576).toFixed(1)}MB），上限 1.5MB`;
      }
      return "";
    },

    async readScript(file) {
      const tooBig = this.scriptTooBig(file);
      if (tooBig) throw new Error(tooBig);
      let text;
      try {
        text = await file.text();
      } catch (e) {
        throw new Error("读取文件失败：" + (e.message || e));
      }
      const textTooBig = this.scriptTooBig(null, text);
      if (textTooBig) throw new Error(textTooBig);
      return text;
    },

    async onReplaceScriptFile(e) {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      const id = this._replaceId;
      if (!id) {
        this.feedback("先在要替换的音源卡片上点「替换/绑定链接」", "error");
        return;
      }
      await this.replaceScriptFile(id, file);
    },

    async onScriptFile(e) {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      const replaceId = this._filePurpose === "replace" ? this._replaceId : "";
      if (replaceId) {
        const ok = await this.replaceScriptFile(replaceId, file);
        if (ok) this._filePurpose = "";
      } else {
        this._filePurpose = "";
        await this.importScriptFile(file);
      }
    },

    async importScriptFile(file) {
      let script;
      try {
        script = await this.readScript(file);
      } catch (e) {
        this.feedback(e.message || String(e), "error");
        return null;
      }
      return this.postSource({ type: "lx-script", name: String(file.name || "音源").replace(/\.js$/i, ""), script });
    },

    async replaceScriptFile(id, file) {
      let script;
      try {
        script = await this.readScript(file);
      } catch (e) {
        this.feedback(e.message || String(e), "error");
        return null;
      }
      const d = await this.refreshSource(id, { script });
      if (d) {
        this._replaceId = "";
        this.renderReplaceState();
        this.renderSourceList();
      }
      return d;
    },

    async importScriptUrl() {
      if (this._submitting.has("script")) return false;
      const input = $("#mlx-script-url");
      const url = (input?.value || "").trim();
      if (!url) {
        this.feedback("先填音源脚本地址", "error");
        input?.focus();
        return false;
      }
      if (!HTTP_RE.test(url)) {
        this.feedback("脚本地址需以 http:// 或 https:// 开头", "error");
        return false;
      }
      const replaceId = this._replaceId;
      this._submitting.add("script");
      const unlock = this.lock(["#mlx-import-script-url", "#mlx-replace-script-file"]);
      let ok = false;
      try {
        if (replaceId) {
          await this.api("PATCH", `/api/music/sources/${enc(replaceId)}`, { sourceUrl: url });
          const d = await this.api("POST", `/api/music/sources/${enc(replaceId)}/refresh`, { url });
          this._replaceId = "";
          this.renderReplaceState();
          this.invalidate();
          const msg = this.refreshMessage(this.source(replaceId) || {}, d);
          this.feedback(msg, "ok");
          toast(msg);
          await this.refreshSources();
          ok = true;
        } else {
          ok = !!(await this.postSource({ type: "lx-script", url }));
        }
      } catch (e) {
        this.feedback(`绑定更新地址失败：${e.message || e}`, "error");
      } finally {
        this._submitting.delete("script");
        unlock();
        this.renderSourceList();
      }
      if (ok && input) input.value = ""; // 只有成功才清空输入
      return ok;
    },

    async postSource(body) {
      if (this._submitting.has("post")) return null;
      this._submitting.add("post");
      const unlock = this.lock(["#mlx-import-script-url", "#mlx-import-script-file", "#mlx-replace-script-file", "#mlx-import-api"]);
      this.feedback("正在导入音源…");
      try {
        const data = await this.api("POST", "/api/music/sources", body);
        this.invalidate();
        const name = data.source?.name || body.name || "";
        this.feedback(`音源已接入：${name}`, "ok");
        toast("音源已接入：" + name);
        await this.refreshSources();
        return data;
      } catch (e) {
        this.feedback(`导入失败：${e.message || e}`, "error");
        return null;
      } finally {
        this._submitting.delete("post");
        unlock();
      }
    },

    /* ---------- HTTP API 导入 / 编辑 ---------- */

    readApiPaths(existing) {
      const out = {};
      for (const [sel, key] of API_PATH_FIELDS) {
        const el = $(sel);
        if (!el) continue;
        const v = (el.value || "").trim();
        if (v || (existing && existing[key])) out[key] = v;
      }
      return out;
    },

    resetApiForm() {
      for (const sel of API_INPUTS) {
        const el = $(sel);
        if (el) el.value = "";
      }
      const preset = $("#mlx-api-preset");
      if (preset) preset.value = "query";
    },

    renderEditState() {
      const btn = $("#mlx-import-api");
      const cancel = $("#mlx-api-cancel-edit");
      const on = !!this._editId;
      if (btn) {
        btn.textContent = on ? "保存修改" : "接入这个 API";
        btn.dataset.editing = on ? "1" : "0";
      }
      if (cancel) cancel.hidden = !on;
    },

    submitHttpApi() {
      return this._editId ? this.saveHttpApiEdit(this._editId) : this.importHttpApi();
    },

    async importHttpApi() {
      if (this._submitting.has("api")) return null;
      const apiBase = ($("#mlx-api-base")?.value || "").trim();
      const name = ($("#mlx-api-name")?.value || "").trim();
      const preset = $("#mlx-api-preset")?.value || "query";
      if (!apiBase) {
        this.feedback("先填 API 根地址", "error");
        $("#mlx-api-base")?.focus();
        return null;
      }
      if (!HTTP_RE.test(apiBase)) {
        this.feedback("根地址需以 http:// 或 https:// 开头", "error");
        return null;
      }
      this._submitting.add("api");
      const unlock = this.lock(["#mlx-import-api"]);
      this.feedback("正在接入…");
      try {
        const data = await this.api("POST", "/api/music/sources", { type: "http-api", apiBase, name: name || "HTTP 音源", preset, ...this.readApiPaths() });
        this.invalidate();
        this.feedback(`音源已接入：${data.source?.name || ""}`, "ok");
        toast("音源已接入：" + (data.source?.name || ""));
        this.resetApiForm(); // 只有成功才清空表单
        await this.refreshSources();
        return data;
      } catch (e) {
        this.feedback(`接入失败：${e.message || e}`, "error");
        return null;
      } finally {
        this._submitting.delete("api");
        unlock();
      }
    },

    startEdit(id) {
      const s = this.source(id);
      if (!s || s.type !== "http-api") return;
      this._editId = id;
      const set = (sel, v) => {
        const el = $(sel);
        if (el) el.value = v ?? "";
      };
      set("#mlx-api-name", s.name);
      set("#mlx-api-preset", s.preset || "query");
      set("#mlx-api-base", s.apiBase || "");
      set("#mlx-api-search-path", s.searchPath || "");
      set("#mlx-api-url-path", s.urlPath || "");
      set("#mlx-api-lyric-path", s.lyricPath || "");
      const adv = $(".mlx-api-advanced", $("#dialog-music-sources") || document);
      if (adv && (s.searchPath || s.urlPath || s.lyricPath)) adv.open = true;
      this.renderEditState();
      this.renderSourceList();
      $("#mlx-api-base")?.focus();
    },

    cancelEdit() {
      this._editId = "";
      this.resetApiForm();
      this.renderEditState();
      this.renderSourceList();
    },

    async saveHttpApiEdit(id) {
      if (this._submitting.has("api")) return null;
      const s = this.source(id);
      if (!s) {
        this.cancelEdit();
        return null;
      }
      const apiBase = ($("#mlx-api-base")?.value || "").trim();
      const name = ($("#mlx-api-name")?.value || "").trim();
      if (!apiBase) {
        this.feedback("根地址不能为空", "error");
        $("#mlx-api-base")?.focus();
        return null;
      }
      if (!HTTP_RE.test(apiBase)) {
        this.feedback("根地址需以 http:// 或 https:// 开头", "error");
        return null;
      }
      const body = {
        name: name || s.name,
        preset: $("#mlx-api-preset")?.value || s.preset || "query",
        apiBase,
        ...this.readApiPaths(s),
      };
      this._submitting.add("api");
      const unlock = this.lock(["#mlx-import-api", "#mlx-api-cancel-edit"]);
      this.feedback("正在保存修改…");
      try {
        await this.api("PATCH", `/api/music/sources/${enc(id)}`, body);
        this.invalidate();
        this.feedback(`已保存「${body.name}」`, "ok");
        this._editId = "";
        this.resetApiForm();
        this.renderEditState();
        await this.refreshSources();
        return body;
      } catch (e) {
        // 失败：报错但绝不清空用户已填的表单
        this.feedback(`保存失败：${e.message || e}`, "error");
        return null;
      } finally {
        this._submitting.delete("api");
        unlock();
      }
    },
  };

  const boot = () => MusicLx.init();
  if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.MusicLx = MusicLx;
})();
