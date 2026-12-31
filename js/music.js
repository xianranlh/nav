/* 闲然导航 · 音乐播放器（播放核心）
 *  - 在线曲库 / 远程直链 / 本地音频 / AIMP·M3U·PLS 播放列表
 *  - 预加载下一首、流票据过期自愈、本机断点续播、播放历史与「下一首播放」队列
 *  - 双语 LRC 解析（[offset]、同时间戳/tlyric 合并）+ 二分高亮 + 点击跳转 + 偏移微调 + 导出
 *  - Web Audio 频谱（40 柱对数频段 + 峰值帽；仅同源音频接入分析器，跨域音频绝不静音）
 *  - navigator.mediaSession、封面图懒加载、倍速、定时关闭淡出、music:* 事件总线
 *  - 数据：元信息经 sakura-remote 落盘；本机断点仅存 nav_music_resume_v1（不同步远端）
 */
(function () {
  "use strict";

  const META_KEY = "sakura_nav_music_v1";
  /** 非 sakura_ 前缀：避免 sakura-remote 将高频播放进度同步到 /api/data */
  const RESUME_KEY = "nav_music_resume_v1";
  const PLAYBACK_TIMEOUT_MS = 22000;
  const MEDIA_START_TIMEOUT_MS = 4500;
  const STREAM_STALE_PAUSE_MS = 10 * 60 * 1000;
  const CTX_SUSPEND_DELAY_MS = 2000;
  const LYRIC_MERGE_WINDOW = 0.08;
  const LYRIC_MANUAL_SCROLL_MS = 4500;
  const RESUME_SAVE_THROTTLE_MS = 3000;
  const HISTORY_LIMIT = 50;
  const MAX_AUTO_SKIP = 3;
  const SLEEP_FADE_MS = 3000;
  const VIZ_BARS = 40;
  const VIZ_TAIL_MS = 400;
  const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const SLEEP_CYCLE = [0, 15, 30, 45, 60, "track"];
  const FALLBACK_COVER = "assets/icons/icon-192.png";
  const TRACK_DRAG_MIME = "application/x-xianran-track";
  const AUDIO_EXT_RE = /\.(mp3|m4a|mp4|flac|wav|ogg|oga|opus|aac|weba|webm|ape|alac|wma)$/i;
  const PLATFORM_LABELS = { kw: "酷我", kg: "酷狗", wy: "网易", tx: "QQ", mg: "咪咕", joox: "JOOX" };

  function playbackError(message, name = "AbortError") {
    const error = new Error(message);
    error.name = name;
    return error;
  }

  const LYRIC_CHANNELS = [
    { id: "auto", name: "自动选择" },
    { id: "netease", name: "网易云音乐" },
    { id: "kuwo", name: "酷我音乐" },
    { id: "lrclib", name: "LRCLIB" },
  ];

  const ICO_PLAY = `<span class="ui-ico" data-ico="play" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="8 5 19 12 8 19 8 5"/></svg></span>`;
  const ICO_PAUSE = `<span class="ui-ico" data-ico="pause" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg></span>`;
  const ICO_LOOP = `<span class="ui-ico" data-ico="loop" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg></span>`;
  const ICO_LOOP_ONE = `<span class="ui-ico" data-ico="loop-one" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/><path d="M10 14h3"/></svg></span>`;
  const ICO_VOL = `<span class="ui-ico music-vol-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></span>`;
  const ICO_MUTE = `<span class="ui-ico music-vol-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg></span>`;
  const svgIco = (cls, body) => `<span class="ui-ico${cls ? " " + cls : ""}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg></span>`;
  const ICO_LINK = svgIco("mt-kind", `<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>`);
  const ICO_LRC = svgIco("", `<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>`);
  const ICO_DEL = svgIco("", `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`);
  const ICO_UP = svgIco("", `<path d="m18 15-6-6-6 6"/>`);
  const ICO_DOWN = svgIco("", `<path d="m6 9 6 6 6-6"/>`);
  const ICO_NEXT_UP = svgIco("", `<path d="M3 6h13"/><path d="M3 12h9"/><path d="M3 18h9"/><path d="m16 14 4 4-4 4"/><path d="M20 18h-6"/>`);
  const ICO_RETRY = svgIco("", `<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>`);
  const ICO_GRIP = svgIco("", `<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>`);
  const EQ_HTML = `<span class="mt-eq" aria-hidden="true"><i></i><i></i><i></i></span>`;

  const toast = (m, ms) => (typeof window.toast === "function" ? window.toast(m, ms) : console.log(m));
  const $ = (s, r = document) => (r && typeof r.querySelector === "function" ? r.querySelector(s) : null);
  const $$ = (s, r = document) => (r && typeof r.querySelectorAll === "function" ? [...r.querySelectorAll(s)] : []);
  const on = (el, type, fn, opts) => { if (el && typeof el.addEventListener === "function") el.addEventListener(type, fn, opts); };
  const setVar = (el, name, value) => { try { el?.style?.setProperty?.(name, value); } catch (_) {} };
  const setAttr = (el, name, value) => { try { el?.setAttribute?.(name, value); } catch (_) {} };
  const toggleClass = (el, cls, force) => { try { el?.classList?.toggle?.(cls, !!force); } catch (_) {} };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const uid = () => "t_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
  const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const isOnline = () => window.navigator?.onLine !== false;
  const nowMs = () => (typeof window.performance?.now === "function" ? window.performance.now() : Date.now());
  const raf = (fn) => (typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(fn) : setTimeout(() => fn(nowMs()), 16));
  const caf = (id) => (typeof window.cancelAnimationFrame === "function" ? window.cancelAnimationFrame(id) : clearTimeout(id));
  const unrefTimer = (t) => { try { t?.unref?.(); } catch (_) {} return t; };

  let reducedMotionQuery;
  function prefersReducedMotion() {
    try {
      if (reducedMotionQuery === undefined) {
        reducedMotionQuery = typeof window.matchMedia === "function"
          ? window.matchMedia("(prefers-reduced-motion: reduce)")
          : null;
      }
      return !!reducedMotionQuery?.matches;
    } catch (_) {
      return false;
    }
  }
  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (_) { return String(s ?? ""); }
  }
  function isHttpUrl(s) { return /^https?:\/\//i.test(String(s || "").trim()); }
  function safeCoverUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^(https?:\/\/|\/|blob:|data:image\/)/i.test(s)) return s;
    return "";
  }
  function cssUrl(raw) {
    const s = safeCoverUrl(raw);
    if (!s) return "none";
    return `url("${s.replace(/["\\\r\n]/g, (c) => "\\" + c)}")`;
  }

  /**
   * 判定音频 URL 是否与当前页面同源：
   *  - 相对路径（/... 或非 scheme 路径）、blob:、data: 视为同源
   *  - 绝对 http(s):// 与 window.location?.origin 比对；缺少 origin 时返回 false
   */
  function isSameOriginUrl(url) {
    const s = String(url ?? "").trim();
    if (!s) return false;
    if (/^(blob|data):/i.test(s)) return true;
    const origin = window.location?.origin;
    if (s.startsWith("//")) {
      if (!origin || origin === "null") return false;
      try { return new URL((window.location.protocol || "https:") + s).origin === origin; } catch (_) { return false; }
    }
    if (s.startsWith("/")) return true;
    if (!/^[a-z][a-z\d+.-]*:/i.test(s)) return true;
    if (!origin || origin === "null") return false;
    try { return new URL(s).origin === origin; } catch (_) { return false; }
  }

  function emit(name, detail) {
    try {
      if (typeof window.dispatchEvent !== "function") return;
      if (typeof window.CustomEvent === "function") {
        window.dispatchEvent(new window.CustomEvent(name, { detail }));
      } else {
        window.dispatchEvent({ type: name, detail });
      }
    } catch (_) {}
  }

  function mediaEnabled() {
    const m = window.SakuraMedia;
    return typeof m?.enabled === "function" ? !!m.enabled() : !!m?.enabled;
  }

  function serverStorageRequired() {
    const remote = window.SakuraRemote;
    return !!(remote && typeof remote.isRequired === "function" && remote.isRequired());
  }

  function lyricFileUrls(track) {
    return [...new Set([track.lrcUrl, ...Object.values(track.lyricVersions || {}).map(v => v?.lrcUrl)].filter(Boolean))];
  }

  function openDialog(dlg) {
    if (!dlg) return;
    if (window.Dlg?.open) window.Dlg.open(dlg);
    else if (typeof dlg.showModal === "function") { try { dlg.showModal(); } catch (_) { dlg.open = true; } }
  }
  function closeDialog(dlg) {
    if (!dlg) return;
    if (window.Dlg?.close) window.Dlg.close(dlg);
    else if (typeof dlg.close === "function") dlg.close();
  }

  function downloadText(filename, text, mime = "text/plain;charset=utf-8") {
    try {
      if (typeof Blob !== "function" || typeof URL?.createObjectURL !== "function" || typeof document.createElement !== "function") return false;
      const blob = new Blob([text], { type: mime });
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      a.rel = "noopener";
      (document.body || document.documentElement)?.appendChild?.(a);
      a.click?.();
      a.remove?.();
      unrefTimer(setTimeout(() => { try { URL.revokeObjectURL(href); } catch (_) {} }, 1500));
      return true;
    } catch (_) {
      return false;
    }
  }
  const safeFileName = (s) => String(s || "lyric").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim().slice(0, 120) || "lyric";

  // ===================== IndexedDB =====================
  const IDB = (window.NavIDB && window.NavIDB.music) || {
    put: async () => { throw new Error("IndexedDB 不可用"); },
    get: async () => null,
    del: async () => {},
    clear: async () => {},
  };

  // ===================== LRC 解析 =====================
  function preprocessLrcText(text) {
    let s = String(text || "").replace(/^\uFEFF/, "");
    const tr = s.trim();
    if (tr.startsWith("{")) {
      try {
        const j = JSON.parse(tr);
        if (typeof j.lyric === "string") s = j.lyric;
        else if (typeof j.lrc === "string") s = j.lrc;
        else if (j.lrc && typeof j.lrc.lyric === "string") s = j.lrc.lyric;
        else if (j.data && typeof j.data.lyric === "string") s = j.data.lyric;
        else if (j.result && typeof j.result.lyric === "string") s = j.result.lyric;
      } catch (_) {}
    }
    s = s.replace(/［/g, "[").replace(/］/g, "]");
    s = s.replace(/(\[\d{1,3})[：](\d{1,2})/g, "$1:$2");
    return s;
  }

  function timeFromTag(mm, ss, fracRaw, mode) {
    const m = +mm;
    const sec = +ss;
    if (!fracRaw && fracRaw !== 0) return m * 60 + sec;
    const fr = String(fracRaw);
    const n = +fr;
    if (mode === "colon3") {
      if (n <= 99 && fr.length <= 2) return m * 60 + sec + n / 100;
      return m * 60 + sec + n / 1000;
    }
    return m * 60 + sec + parseInt((fr + "000").slice(0, 3), 10) / 1000;
  }

  const TAG_RE_2 = /\[\s*(\d{1,3})\s*:\s*(\d{1,2})\s*(?:[.:]\s*(\d{1,3}))?\s*\]/g;
  const TAG_RE_3 = /\[\s*(\d{1,3})\s*:\s*(\d{1,2})\s*:\s*(\d{1,3})\s*\]/g;
  const OFFSET_RE = /^\[\s*offset\s*:\s*([+-]?\d+(?:\.\d+)?)\s*\]/i;

  function parseLrcLine(line) {
    const stamps = [];
    let lastEnd = 0;
    let m;
    TAG_RE_3.lastIndex = 0;
    const hasTriple = TAG_RE_3.test(line);
    TAG_RE_3.lastIndex = 0;
    if (hasTriple) {
      while ((m = TAG_RE_3.exec(line)) !== null) {
        stamps.push(timeFromTag(m[1], m[2], m[3], "colon3"));
        lastEnd = m.index + m[0].length;
      }
    } else {
      TAG_RE_2.lastIndex = 0;
      while ((m = TAG_RE_2.exec(line)) !== null) {
        stamps.push(timeFromTag(m[1], m[2], m[3], "dot"));
        lastEnd = m.index + m[0].length;
      }
    }
    if (!stamps.length) return null;
    const text = line.slice(lastEnd).trim().replace(/<[\d:.,\s]+>/g, "").trim();
    return { stamps, text };
  }

  /**
   * 带时间轴的标准 LRC 解析：
   *  - 支持 [offset:ms]（标准 LRC 约定：正值提前）
   *  - 合并同时间戳（±80ms）双语行或服务端返回的 tlyric 为 { t, text, trans }
   *  - text 始终保留为主歌词原句
   */
  function parseLrcTimed(text, tlyricText) {
    const src = preprocessLrcText(text);
    if (!src) return [];
    let offsetMs = 0;
    const raw = [];
    for (const rawLine of src.split(/\r\n|\n|\r/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const off = OFFSET_RE.exec(line);
      if (off) { offsetMs = +off[1] || 0; continue; }
      const parsed = parseLrcLine(line);
      if (!parsed || !parsed.text) continue;
      for (const t of parsed.stamps) raw.push({ t, text: parsed.text, order: raw.length });
    }
    if (!raw.length) return [];
    raw.sort((a, b) => a.t - b.t || a.order - b.order);
    const shift = offsetMs / 1000;
    const lines = [];
    for (const item of raw) {
      const t = Math.max(0, item.t - shift);
      const prev = lines[lines.length - 1];
      if (prev && Math.abs(t - prev.t) <= LYRIC_MERGE_WINDOW + 1e-9) {
        if (item.text === prev.text || item.text === prev.trans) continue;
        prev.trans = prev.trans ? `${prev.trans} / ${item.text}` : item.text;
        continue;
      }
      lines.push({ t, text: item.text });
    }
    if (tlyricText) {
      const tl = parseLrcTimed(tlyricText).filter(line => line.text && line.text !== "//");
      if (tl.length) {
        let j = 0;
        for (const line of lines) {
          while (j < tl.length && tl[j].t < line.t - LYRIC_MERGE_WINDOW - 1e-9) j++;
          const hit = tl[j];
          if (hit && Math.abs(hit.t - line.t) <= LYRIC_MERGE_WINDOW + 1e-9 && hit.text !== line.text && !line.trans) {
            line.trans = hit.text;
          }
        }
      }
    }
    return lines;
  }

  function extractPlainLyricLines(text) {
    const src = preprocessLrcText(text);
    if (!src) return [];
    return src.split(/\r\n|\n|\r/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !OFFSET_RE.test(l));
  }

  function parseLrc(text, tlyricText) {
    const timed = parseLrcTimed(text, tlyricText);
    if (timed.length) return timed;
    const plain = extractPlainLyricLines(text);
    if (!plain.length) return [];
    return plain.map((line) => ({ t: 0, text: line, plain: true }));
  }

  function findLyricIndex(lines, time) {
    if (!lines || !lines.length || !Number.isFinite(time)) return -1;
    let lo = 0;
    let hi = lines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= time + 1e-6) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function fmtLrcTag(sec) {
    const s = Math.max(0, +sec || 0);
    const cs = Math.round(s * 100);
    const m = Math.floor(cs / 6000);
    const rest = cs - m * 6000;
    return `[${String(m).padStart(2, "0")}:${String(Math.floor(rest / 100)).padStart(2, "0")}.${String(rest % 100).padStart(2, "0")}]`;
  }

  /** 将 track.lrcOffsetMs（负=提前、正=延后）与文件内 [offset:] 一并烘焙到每行时间标签 */
  function shiftLrcText(text, trackOffsetMs = 0) {
    const src = preprocessLrcText(text);
    let fileOffset = 0;
    for (const line of src.split(/\r\n|\n|\r/)) {
      const off = OFFSET_RE.exec(line.trim());
      if (off) fileOffset = +off[1] || 0;
    }
    const deltaSec = ((+trackOffsetMs || 0) - fileOffset) / 1000;
    const out = [];
    for (const rawLine of src.split(/\r\n|\n|\r/)) {
      const line = rawLine.trim();
      if (OFFSET_RE.test(line)) continue;
      const parsed = line && parseLrcLine(line);
      if (!parsed) { out.push(rawLine); continue; }
      out.push(parsed.stamps.map(t => fmtLrcTag(t + deltaSec)).join("") + parsed.text);
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  function buildLrcFromLines(lines, { offsetMs = 0, title = "", artist = "", album = "" } = {}) {
    const deltaSec = (+offsetMs || 0) / 1000;
    const head = [];
    if (title) head.push(`[ti:${title}]`);
    if (artist) head.push(`[ar:${artist}]`);
    if (album) head.push(`[al:${album}]`);
    head.push("[by:闲然导航]");
    const body = [];
    for (const line of lines || []) {
      if (line.plain) { body.push(line.text); continue; }
      const tag = fmtLrcTag(line.t + deltaSec);
      body.push(tag + line.text);
      if (line.trans) body.push(tag + line.trans);
    }
    return head.concat(body).join("\n") + "\n";
  }

  /**
   * 读取 .lrc 文本：优先选替换符 \uFFFD 最少（0 最佳）的编码，再比解析出的歌词行数。
   * 彻底避免 UTF-8 强行解 GBK 得到乱码但行数相同导致选错编码的问题。
   */
  async function readLrcFileText(file) {
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    if (!u8.length) return "";

    const decode = (enc) => {
      try { return new TextDecoder(enc, { fatal: false }).decode(u8); }
      catch (_) { return null; }
    };
    const badCount = (text) => (text.match(/\uFFFD/g) || []).length;
    const lineCount = (text) => parseLrc(text).length;

    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
      const t = decode("utf-16le");
      if (t != null && lineCount(t) > 0) return t;
    }
    if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) {
      const t = decode("utf-16be");
      if (t != null && lineCount(t) > 0) return t;
    }
    if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) {
      const t = decode("utf-8");
      if (t != null) return t;
    }

    let best = null;
    for (const enc of ["utf-8", "gb18030", "gbk"]) {
      const text = decode(enc);
      if (text == null) continue;
      const cand = { text, bad: badCount(text), n: lineCount(text) };
      if (!best || cand.bad < best.bad || (cand.bad === best.bad && cand.n > best.n)) best = cand;
      if (best.bad === 0 && enc === "utf-8" && best.n > 0) break;
    }
    return best ? best.text : "";
  }

  // ===================== 播放列表解析（M3U8 / 批量粘贴） =====================
  function splitArtistTitle(title) {
    const s = String(title || "").trim();
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(s);
    return m ? { artists: m[1].trim(), name: m[2].trim() } : { artists: "", name: s };
  }

  function parseM3uText(text) {
    const entries = [];
    let pending = {};
    for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^#EXTINF:/i.test(line)) {
        const m = /^#EXTINF:\s*(-?\d+(?:\.\d+)?)?[^,]*,(.*)$/i.exec(line);
        if (m) {
          const info = splitArtistTitle(m[2]);
          pending.name = info.name;
          pending.artists = info.artists;
          if (+m[1] > 0) pending.duration = +m[1];
        }
        continue;
      }
      if (/^#EXT-X-XIANRAN-LX:/i.test(line)) {
        try { pending.lx = JSON.parse(line.slice(line.indexOf(":") + 1)); } catch (_) {}
        continue;
      }
      if (line.startsWith("#")) continue;
      const lx = pending.lx;
      if (lx && lx.platform && (lx.songId || lx.id)) {
        entries.push({
          kind: "lx",
          platform: lx.platform,
          songId: String(lx.songId || lx.id),
          name: lx.name || pending.name || "",
          artists: lx.artists ?? pending.artists ?? "",
          album: lx.album || "",
          extra: lx.extra || {},
          cover: safeCoverUrl(lx.cover || ""),
          duration: +lx.duration || pending.duration || 0,
        });
      } else if (isHttpUrl(line)) {
        entries.push({ url: line, name: pending.name || "", artists: pending.artists || "", duration: pending.duration || 0 });
      } else {
        entries.push({ localPath: line, name: pending.name || "" });
      }
      pending = {};
    }
    return entries;
  }

  function parseUrlBatch(text) {
    const src = String(text || "");
    if (/^\s*#EXT(M3U|INF)/im.test(src)) return parseM3uText(src);
    const entries = [];
    for (const rawLine of src.split(/\r\n|\n|\r/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const parts = line.split(/\s*[|\t]\s*/).filter(Boolean);
      const urlIdx = parts.findIndex(isHttpUrl);
      if (urlIdx >= 0) {
        const url = parts[urlIdx];
        const meta = parts.filter((_, i) => i !== urlIdx);
        entries.push({
          url,
          name: meta[0] || "",
          artists: meta[1] || "",
          album: meta[2] || "",
        });
        continue;
      }
      const m = /(https?:\/\/\S+)/i.exec(line);
      if (m) {
        entries.push({ url: m[1], name: line.replace(m[1], "").trim(), artists: "", album: "" });
      } else {
        entries.push({ invalid: line });
      }
    }
    return entries;
  }

  function fmtTime(s) {
    if (!Number.isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }
  function fmtSize(b) {
    if (!b && b !== 0) return "";
    if (b < 1024) return b + " B";
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
    return (b / 1024 / 1024).toFixed(1) + " MB";
  }
  function fmtOffset(ms) {
    const v = Math.round((+ms || 0) / 100) / 10;
    return (v > 0 ? "+" : "") + v.toFixed(1) + "s";
  }
  function fmtSpeed(rate) {
    const r = Number(rate) || 1;
    return `${Number.isInteger(r) ? r : +r.toFixed(2)}×`;
  }
  function bufferedPercent(a, dur) {
    try {
      const ranges = a?.buffered;
      if (!ranges || !ranges.length || !(dur > 0)) return 0;
      const cur = +a.currentTime || 0;
      let end = 0;
      for (let i = 0; i < ranges.length; i++) {
        const s = ranges.start(i), e = ranges.end(i);
        if (cur >= s - 0.5 && cur <= e + 0.5) { end = e; break; }
        end = Math.max(end, e);
      }
      return clamp((end / dur) * 100, 0, 100);
    } catch (_) {
      return 0;
    }
  }

  // ===================== 数据层 =====================
  const Music = {
    data: {
      tracks: [],
      current: -1,
      shuffle: false,
      loop: "all",       // none | all | one
      quality: "320k",
      volume: 0.75,
      muted: false,
      volumeBeforeMute: 0.75,
      playbackRate: 1,
      showTranslation: true,
    },
    audio: null,
    _ctx: null, _analyser: null, _srcNode: null, _dataArr: null,
    _visualizerCanAnalyze: false,
    _ctxSuspendTimer: null,
    _vizRaf: null,
    _blobUrl: null,
    _lrcLines: [],
    _lastLrcIdx: -1,
    _resolving: false,
    _buffering: false,
    _playController: null,
    _playPromise: null,
    _playingTrackId: null,
    _mediaTrackId: null,
    _playRetryCount: 0,
    _streamExpiresAt: 0,
    _pausedAt: 0,
    _saveTimer: null,
    _savePending: false,
    _lastResumeSaveAt: 0,
    _lastPosStateAt: 0,
    _pendingResumeTrackId: null,
    _pendingResumeTime: 0,
    _playbackCache: new Map(),
    _urlRequests: new Map(),
    _preparedPlayback: new Map(),
    _preparationFailures: new Map(),
    _failedTracks: new Map(),
    _healedTrackIds: new Set(),
    _lastUrls: new Map(),
    _coverCache: new Map(),
    _coverRequests: new Map(),
    _prefetchKey: null,
    _nextTrackId: null,
    _upNextQueue: [],
    _history: [],
    _consecutiveAutoSkip: 0,
    _audioSources: new WeakMap(),
    _bufferingPlayCleanups: new WeakMap(),
    _lyricLoading: false,
    _lyricRequests: new Map(),
    _lyricError: "",
    _mediaSessionBound: false,
    _sleepMode: "",          // "" | "track" | "timer"
    _sleepEndAt: 0,
    _sleepTick: null,
    _sleepFadeRaf: null,
    _sleepFadeOrigVol: null,

    // 导出工具函数供单测或外部模块直接校验
    isSameOriginUrl,
    parseLrcTimed,
    parseLrc,
    readLrcFileText,
    parseM3uText,
    parseUrlBatch,
    shiftLrcText,

    load() {
      try {
        const raw = localStorage.getItem(META_KEY);
        if (raw) {
          const o = JSON.parse(raw);
          Object.assign(this.data, o);
        }
        if (!Array.isArray(this.data.tracks)) this.data.tracks = [];
        if (this.data.quality == null) this.data.quality = "320k";
        if (this.data.volume == null) this.data.volume = 0.75;
        if (this.data.volumeBeforeMute == null) {
          this.data.volumeBeforeMute = this.data.volume > 0 ? this.data.volume : 0.75;
        }
        if (typeof this.data.muted !== "boolean") this.data.muted = this.data.volume === 0;
        const rate = Number(this.data.playbackRate);
        this.data.playbackRate = Number.isFinite(rate) && rate >= 0.5 && rate <= 2 ? rate : 1;
        if (typeof this.data.showTranslation !== "boolean") this.data.showTranslation = true;
        if (this.data.current >= this.data.tracks.length) this.data.current = this.data.tracks.length - 1;

        for (const key of Object.keys(this.data)) {
          if (key.startsWith("caption")) delete this.data[key];
        }
        delete this.data.customSources;
        for (const track of this.data.tracks) {
          if (!track || typeof track !== "object") continue;
          if ("lastUrl" in track) {
            if (track.lastUrl) this._lastUrls.set(track.id, track.lastUrl);
            delete track.lastUrl;
          }
          track.lyricVersions ||= {};
          const legacy = !track.lyricChannel;
          track.lyricChannel ||= track.lrc || track.lrcUrl ? "saved" : "auto";
          if (legacy && track.lrc && !track.lyricVersions[track.lyricChannel]?.lrc) {
            track.lyricVersions[track.lyricChannel] = {
              lrc: track.lrc,
              tlyric: track.tlyric || "",
              sourceId: track.lrcSource || "saved",
              sourceName: track.lrcSourceName || "已保存歌词",
              lrcUrl: track.lrcUrl,
            };
          }
          if (!Number.isFinite(Number(track.lrcOffsetMs))) track.lrcOffsetMs = 0;
        }
        const cur = this.currentTrack();
        this._lrcLines = parseLrc(cur?.lrc || "", cur?.tlyric || "");
        this._lastLrcIdx = -1;
        this._loadResume();
      } catch (_) {}
    },

    _serializeData() {
      const tracks = (this.data.tracks || []).map((t) => {
        if (!t || !("lastUrl" in t)) return t;
        const copy = { ...t };
        delete copy.lastUrl;
        return copy;
      });
      return JSON.stringify({ ...this.data, tracks });
    },

    save() {
      if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
      this._savePending = false;
      try {
        localStorage.setItem(META_KEY, this._serializeData());
      } catch (e) {
        console.warn("[music] 本地存储保存失败：", e);
      }
    },

    _saveDebounced(ms = 400) {
      this._savePending = true;
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = unrefTimer(setTimeout(() => {
        this._saveTimer = null;
        this._savePending = false;
        this.save();
      }, ms));
    },

    flushSave() {
      if (this._savePending || this._saveTimer) this.save();
    },

    _loadResume() {
      this._pendingResumeTrackId = null;
      this._pendingResumeTime = 0;
      try {
        const raw = localStorage.getItem(RESUME_KEY);
        if (!raw) return;
        const o = JSON.parse(raw);
        if (!o || !o.trackId) return;
        const cur = this.currentTrack();
        const time = Number(o.time);
        const dur = Number(o.duration) || Number(cur?.duration) || 0;
        if (cur && cur.id === o.trackId && Number.isFinite(time) && time > 2 && (!dur || time < dur - 2)) {
          this._pendingResumeTrackId = o.trackId;
          this._pendingResumeTime = time;
        }
      } catch (_) {}
    },

    _saveResume(force = false) {
      const now = Date.now();
      if (!force && now - this._lastResumeSaveAt < RESUME_SAVE_THROTTLE_MS) return;
      const track = this.currentTrack();
      const a = this.audio;
      if (!track || !a || this._playingTrackId !== track.id) return;
      const time = Number(a.currentTime);
      if (!Number.isFinite(time) || time < 0) return;
      const duration = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (Number(track.duration) || 0);
      this._lastResumeSaveAt = now;
      try {
        localStorage.setItem(RESUME_KEY, JSON.stringify({
          trackId: track.id,
          time: Math.round(time * 10) / 10,
          duration: Math.round(duration * 10) / 10,
          updatedAt: now,
        }));
      } catch (_) {}
    },

    _clearResume() {
      this._pendingResumeTrackId = null;
      this._pendingResumeTime = 0;
      try { localStorage.removeItem?.(RESUME_KEY); } catch (_) {}
    },

    ensureAudio() {
      if (this.audio) return this.audio;
      this.audio = this._createAudio();
      return this.audio;
    },

    _clearBufferingListener(a) {
      const fn = a && this._bufferingPlayCleanups.get(a);
      if (fn) {
        a.removeEventListener?.("playing", fn);
        this._bufferingPlayCleanups.delete(a);
      }
    },

    _markBuffering(a, active) {
      if (a !== this.audio) return;
      const next = !!active;
      if (!next) this._clearBufferingListener(a);
      else if (!this._bufferingPlayCleanups.has(a)) {
        const onPlaying = () => {
          this._bufferingPlayCleanups.delete(a);
          if (a === this.audio && this._buffering) {
            this._buffering = false;
            MusicUI.renderTransport?.();
            this._emitState();
          }
        };
        this._bufferingPlayCleanups.set(a, onPlaying);
        a.addEventListener?.("playing", onPlaying, { once: true });
      }
      if (this._buffering !== next) {
        this._buffering = next;
        MusicUI.renderTransport?.();
        this._emitState();
      }
    },

    _createAudio() {
      const a = new Audio();
      a.preload = "metadata";
      a.volume = this.data.muted ? 0 : (this.data.volume ?? 0.75);
      a.playbackRate = this.data.playbackRate || 1;
      a.addEventListener("timeupdate", () => {
        if (a !== this.audio) return;
        if (this._buffering) this._markBuffering(a, false);
        this._onTime();
      });
      a.addEventListener("waiting", () => {
        if (a === this.audio && !a.paused) this._markBuffering(a, true);
      });
      a.addEventListener("stalled", () => {
        if (a === this.audio && !a.paused) this._markBuffering(a, true);
      });
      a.addEventListener("canplay", () => {
        if (a === this.audio && this._buffering) this._markBuffering(a, false);
      });
      a.addEventListener("play", () => {
        if (a !== this.audio) return;
        this._pausedAt = 0;
        this._cancelCtxSuspend();
        this._markBuffering(a, false);
        this.applyPlaybackRate();
        this._ensureAudioCtx();
        if (typeof this._ctx?.resume === "function" && this._ctx.state === "suspended") {
          Promise.resolve(this._ctx.resume()).catch(() => {});
        }
        this._syncMediaSession();
        MusicUI.render();
        MusicUI.resumeVisualizerIfNeeded?.();
      });
      a.addEventListener("pause", () => {
        if (a !== this.audio) return;
        this._pausedAt = Date.now();
        this._markBuffering(a, false);
        this._saveResume(true);
        this._scheduleCtxSuspend();
        this._syncMediaSession();
        MusicUI.render();
      });
      a.addEventListener("ended", () => {
        if (a !== this.audio) return;
        this._markBuffering(a, false);
        this._scheduleCtxSuspend();
        this._onEnded();
      });
      a.addEventListener("loadedmetadata", () => {
        if (a !== this.audio) return;
        const t = this.currentTrack();
        if (t && this._mediaTrackId === t.id && Number.isFinite(a.duration) && a.duration > 0) {
          if (!Number.isFinite(t.duration) || Math.abs((t.duration || 0) - a.duration) >= 0.5) {
            t.duration = a.duration;
            this.save();
          }
        }
        this._syncMediaPositionState(true);
        MusicUI.render();
      });
      a.addEventListener("error", () => {
        if (a !== this.audio) return;
        this._markBuffering(a, false);
        if (this._playRetrying || this._resolving) {
          MusicUI.render();
          return;
        }
        const t = this.currentTrack();
        // 播放中途流失效自愈（每曲最多自愈 1 次）
        if (t && t.kind === "lx" && this._playingTrackId === t.id && !this._healedTrackIds.has(t.id) && isOnline()) {
          this._healedTrackIds.add(t.id);
          const resumeAt = Number.isFinite(a.currentTime) ? a.currentTime : 0;
          this._playbackCache.delete(this._playbackKey(t));
          this.playIndex(this.data.current, { forceFresh: true, resumeAt });
          return;
        }
        const msg = this._mediaErrorMessage(a);
        if (t) this._failedTracks.set(t.id, { reason: msg, at: Date.now() });
        toast(msg);
        MusicUI.render();
      });
      return a;
    },

    _cancelCtxSuspend() {
      if (this._ctxSuspendTimer) {
        clearTimeout(this._ctxSuspendTimer);
        this._ctxSuspendTimer = null;
      }
    },

    _scheduleCtxSuspend() {
      this._cancelCtxSuspend();
      if (!this._ctx || typeof this._ctx.suspend !== "function") return;
      this._ctxSuspendTimer = unrefTimer(setTimeout(() => {
        this._ctxSuspendTimer = null;
        if ((!this.audio || this.audio.paused) && !this._resolving
          && typeof this._ctx?.suspend === "function" && this._ctx.state === "running") {
          Promise.resolve(this._ctx.suspend()).catch(() => {});
        }
      }, CTX_SUSPEND_DELAY_MS));
    },

    _replaceBoundAudio(oldAudio) {
      if (this._srcNode && this._audioSources.get(oldAudio) === this._srcNode) {
        try { this._srcNode.disconnect(); } catch (_) {}
        this._srcNode = null;
      }
      this._visualizerCanAnalyze = false;
      this._clearBufferingListener(oldAudio);
      try {
        oldAudio.pause();
        oldAudio.removeAttribute?.("src");
        oldAudio.load?.();
      } catch (_) {}
      const fresh = this._createAudio();
      this.audio = fresh;
      return fresh;
    },

    _ensureAudioCtx() {
      this._cancelCtxSuspend();
      if (!this.audio || !this.audio.src) {
        this._visualizerCanAnalyze = false;
        return;
      }
      if (!isSameOriginUrl(this.audio.src)) {
        this._visualizerCanAnalyze = false;
        if (this._srcNode) {
          try { this._srcNode.disconnect(); } catch (_) {}
          this._srcNode = null;
        }
        return;
      }
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) { this._visualizerCanAnalyze = false; return; }
        if (!this._ctx) {
          const ctx = new Ctx();
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          analyser.smoothingTimeConstant = 0.80;
          analyser.connect(ctx.destination);
          this._ctx = ctx;
          this._analyser = analyser;
          this._dataArr = new Uint8Array(analyser.frequencyBinCount);
        }
        if (typeof this._ctx.resume === "function" && this._ctx.state === "suspended") {
          Promise.resolve(this._ctx.resume()).catch(() => {});
        }
        let src = this._audioSources.get(this.audio);
        if (!src) {
          src = this._ctx.createMediaElementSource(this.audio);
          this._audioSources.set(this.audio, src);
        }
        if (this._srcNode !== src) {
          this._srcNode?.disconnect?.();
          src.connect(this._analyser);
          this._srcNode = src;
        }
        this._visualizerCanAnalyze = true;
      } catch (e) {
        this._visualizerCanAnalyze = false;
        console.warn("AudioContext 初始化失败：", e);
      }
    },

    currentTrack() {
      const i = this.data.current;
      return i >= 0 && i < this.data.tracks.length ? this.data.tracks[i] : null;
    },

    hasLxTrack(hit) {
      if (!hit) return false;
      const sid = String(hit.id ?? hit.songId ?? "");
      if (!sid) return false;
      return this.data.tracks.some((t) =>
        t.kind === "lx" && t.platform === hit.platform && String(t.songId) === sid
      );
    },

    async addFiles(files) {
      if (!files || !files.length) return 0;
      let added = 0;
      const useServer = mediaEnabled() && typeof window.SakuraMedia?.uploadMusic === "function";
      const ordered = [...files].sort((a, b) => {
        const al = a && /\.lrc$/i.test(a.name);
        const bl = b && /\.lrc$/i.test(b.name);
        if (al === bl) return 0;
        return al ? 1 : -1;
      });
      for (const f of ordered) {
        if (!f) continue;
        const fname = String(f.name || "");
        const isAudio = (f.type && f.type.startsWith("audio/")) || AUDIO_EXT_RE.test(fname);
        const isLrc = /\.lrc$/i.test(fname) || f.type === "application/x-subrip" || f.type === "text/plain";
        const isPlaylist = /\.(aimppl4?|m3u8?|pls)$/i.test(fname);
        const isJsonPl = /\.json$/i.test(fname);

        if (isJsonPl) {
          try {
            const parsed = JSON.parse(await f.text());
            const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tracks) ? parsed.tracks : [];
            const imp = this.addPlaylistEntries(list);
            added += imp.added;
            if (imp.added) toast(`已从 JSON 导入 ${imp.added} 首`);
          } catch (e) {
            toast("JSON 播放列表解析失败：" + (e.message || e));
          }
          continue;
        }
        if (isPlaylist) {
          try {
            // 若是含 #EXT-X-XIANRAN-LX 扩展头的 .m3u8，本地直解可完整还原在线曲库曲目
            let rawText = "";
            if (/\.m3u8?$/i.test(fname)) {
              try { rawText = await f.text(); } catch (_) {}
            }
            if (rawText && /#EXT-X-XIANRAN-LX:/i.test(rawText)) {
              const entries = parseM3uText(rawText);
              const imp = this.addPlaylistEntries(entries);
              added += imp.added;
              toast(`「${fname}」导入 ${imp.added} 首` + (imp.skippedLocal ? `，跳过 ${imp.skippedLocal} 条本地路径` : ""));
              continue;
            }
            const buf = await f.arrayBuffer();
            const u8 = new Uint8Array(buf);
            let bin = "";
            for (let i = 0; i < u8.length; i += 0x8000) {
              bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
            }
            const r = await fetch("/api/music/playlist/parse", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ filename: fname, base64: btoa(bin) }),
            });
            const data = await r.json();
            if (!data.ok) {
              if (rawText) {
                const imp = this.addPlaylistEntries(parseM3uText(rawText));
                added += imp.added;
                toast(`「${fname}」导入 ${imp.added} 首`);
                continue;
              }
              toast(data.error || "播放列表解析失败");
              continue;
            }
            const imp = this.addPlaylistEntries(data.tracks);
            added += imp.added;
            toast(`「${data.name || fname}」导入 ${imp.added} 首` + (imp.skippedLocal ? `，跳过 ${imp.skippedLocal} 条本地路径（请改用上传音频）` : ""));
          } catch (e) {
            toast("播放列表导入失败：" + (e.message || e));
          }
          continue;
        }
        if (isAudio) {
          const baseName = fname.replace(AUDIO_EXT_RE, "") || fname;
          if (useServer) {
            try {
              const up = await window.SakuraMedia.uploadMusic(f);
              if (up && up.url) {
                const id = uid();
                this.data.tracks.push({
                  id,
                  kind: "url",
                  url: up.url,
                  name: baseName,
                  size: f.size,
                  mime: f.type,
                  duration: 0,
                  lrc: "",
                  lrcOffsetMs: 0,
                  storage: "server",
                });
                added++;
                continue;
              }
            } catch (e) {
              if (serverStorageRequired()) {
                toast("服务端音乐上传失败，未写入浏览器：" + (e.message || e), 3500);
                continue;
              }
              toast("服务端上传失败：" + (e.message || e), 3500);
            }
          } else if (serverStorageRequired()) {
            toast("服务端存储未就绪，音乐文件未写入浏览器", 3500);
            continue;
          }
          const id = uid();
          try { await IDB.put(id, f); } catch (e) { toast("保存失败：" + (e.message || e)); continue; }
          this.data.tracks.push({
            id,
            kind: "file",
            name: baseName,
            size: f.size,
            mime: f.type,
            duration: 0,
            lrc: "",
            lrcOffsetMs: 0,
          });
          added++;
        } else if (isLrc) {
          const baseName = fname.replace(/\.lrc$/i, "").toLowerCase();
          const text = await readLrcFileText(f);
          let matched = this.data.tracks.find((t) => t.name.toLowerCase() === baseName);
          if (!matched) matched = this.data.tracks[this.data.tracks.length - 1];
          if (matched) {
            await this.setLyrics(matched.id, text);
            if (this.currentTrack() && this.currentTrack().id === matched.id) {
              this._lrcLines = parseLrc(text);
              this._lastLrcIdx = -1;
              MusicUI.renderLyrics();
            }
            toast(`歌词已绑定到《${matched.name}》`);
          } else {
            toast("请先导入与歌词同名的音频（例如 歌名.mp3 + 歌名.lrc）", 3200);
          }
        }
      }
      if (added > 0 && this.data.current < 0) this.data.current = 0;
      if (added > 0) {
        this.save();
        MusicUI.render();
        MusicUI.renderLyrics();
      }
      return added;
    },

    /** 在线导入：把一个远程 URL 加为曲目（安全解码、保留自定义名称、支持封面与手动歌词落盘） */
    addUrl({ url, name, lrc, artists, album, cover, duration } = {}, { dedupe = true, silent = false, _batch = false } = {}) {
      const cleanUrl = String(url || "").trim();
      if (!cleanUrl) return null;
      if (!isHttpUrl(cleanUrl)) {
        if (!silent) toast("URL 必须以 http(s):// 开头");
        return null;
      }
      if (dedupe) {
        const existing = this.data.tracks.find((t) => t.kind === "url" && t.url === cleanUrl);
        if (existing) {
          if (!silent) toast(`「${existing.name}」已在播放列表中`);
          return _batch ? null : existing.id;
        }
      }
      const explicitName = String(name || "").trim();
      let displayName = explicitName;
      if (!displayName) {
        const tail = safeDecode(cleanUrl.split("?")[0].split("#")[0].split("/").pop() || "");
        displayName = tail.replace(AUDIO_EXT_RE, "").trim() || "远程音乐";
      }
      const cleanCover = isHttpUrl(cover) ? String(cover).trim() : "";
      const cleanLrc = String(lrc || "");
      const hasLrc = !!cleanLrc.trim();
      const id = uid();
      const manualVer = hasLrc
        ? { lrc: cleanLrc, sourceId: "manual", sourceName: "手动歌词", fetchedAt: Date.now() }
        : null;
      const track = {
        id,
        kind: "url",
        url: cleanUrl,
        name: displayName,
        artists: String(artists || "").trim(),
        album: String(album || "").trim(),
        cover: cleanCover,
        mime: "",
        duration: Number(duration) > 0 ? Number(duration) : 0,
        lrc: cleanLrc,
        lrcOffsetMs: 0,
        lyricChannel: hasLrc ? "manual" : "auto",
        lyricVersions: hasLrc ? { manual: manualVer } : {},
      };
      if (hasLrc) {
        track.lrcSource = "manual";
        track.lrcSourceName = "手动歌词";
      }
      this.data.tracks.push(track);
      if (this.data.current < 0) this.data.current = this.data.tracks.length - 1;
      if (!_batch) {
        this.save();
        MusicUI.render();
      }
      if (hasLrc && manualVer) {
        this._persistLyrics(track, manualVer, (track.name || "lyric") + ".lrc", null);
      }
      return id;
    },

    _buildLxTrack(hit) {
      const pic = safeCoverUrl(hit.cover || hit.pic || hit.extra?.pic || "");
      const dur = hit.durationMs ? hit.durationMs / 1000 : (Number(hit.duration) > 0 ? Number(hit.duration) : 0);
      return {
        id: uid(),
        kind: "lx",
        name: String(hit.name || "").trim(),
        artists: String(hit.artists || "").trim(),
        album: String(hit.album || "").trim(),
        cover: isHttpUrl(pic) ? pic : "",
        platform: hit.platform || "",
        songId: String(hit.id ?? hit.songId ?? ""),
        extra: hit.extra || {},
        quality: this.data.quality || "320k",
        duration: dur,
        lrc: "",
        lrcOffsetMs: 0,
        lyricChannel: "auto",
        lyricVersions: {},
        url: "",
      };
    },

    /** 洛雪搜索命中：支持 { play, next } */
    addLxTrack(hit, { play = false, next = false } = {}) {
      if (!hit || !hit.name) return null;
      const sid = String(hit.id ?? hit.songId ?? "");
      const exist = this.data.tracks.find((t) =>
        t.kind === "lx" && t.platform === hit.platform && String(t.songId) === sid
      );
      if (exist) {
        const pic = safeCoverUrl(hit.cover || hit.pic || hit.extra?.pic || "");
        if (!exist.cover && isHttpUrl(pic)) exist.cover = pic;
        if (next && !play) this.queueNext(exist.id);
        if (play) {
          const idx = this.data.tracks.indexOf(exist);
          if (idx >= 0) this.playIndex(idx);
        }
        return exist.id;
      }
      const track = this._buildLxTrack(hit);
      this.data.tracks.push(track);
      if (this.data.current < 0) this.data.current = this.data.tracks.length - 1;
      if (next && !play) this.queueNext(track.id, { silent: true });
      this.save();
      MusicUI.render();
      if (play) this.playIndex(this.data.tracks.length - 1);
      return track.id;
    },

    /** 批量添加洛雪曲目（仅落盘和渲染一次） */
    addLxTracks(hits) {
      let added = 0;
      for (const hit of hits || []) {
        if (!hit || !hit.name || this.hasLxTrack(hit)) continue;
        this.data.tracks.push(this._buildLxTrack(hit));
        added++;
      }
      if (added > 0) {
        if (this.data.current < 0) this.data.current = 0;
        this.save();
        MusicUI.render();
      }
      return added;
    },

    addPlaylistEntries(entries) {
      let added = 0;
      let skippedLocal = 0;
      let duplicates = 0;
      for (const e of entries || []) {
        if (!e) continue;
        if (e.kind === "lx" && e.platform && (e.songId || e.id)) {
          if (this.hasLxTrack(e)) { duplicates++; continue; }
          this.data.tracks.push(this._buildLxTrack({ ...e, id: e.songId ?? e.id }));
          added++;
        } else if (e.url && isHttpUrl(e.url)) {
          const id = this.addUrl(
            { url: e.url, name: e.name, artists: e.artists, album: e.album, cover: e.cover, duration: e.duration },
            { dedupe: true, silent: true, _batch: true }
          );
          if (id) added++;
          else duplicates++;
        } else if (e.localPath) {
          skippedLocal++;
        }
      }
      if (added > 0) {
        if (this.data.current < 0) this.data.current = 0;
        this.save();
        MusicUI.render();
      }
      return { added, skippedLocal, duplicates };
    },

    exportPlaylistM3u8() {
      const lines = ["#EXTM3U", "#PLAYLIST:闲然导航播放列表"];
      let exported = 0;
      let skippedLocal = 0;
      for (const t of this.data.tracks) {
        if (!t) continue;
        const dur = Number.isFinite(t.duration) && t.duration > 0 ? Math.round(t.duration) : -1;
        const title = [t.artists, t.name].filter(Boolean).join(" - ") || t.name || "未命名";
        if (t.kind === "lx") {
          lines.push(`#EXTINF:${dur},${title}`);
          const payload = {
            platform: t.platform,
            songId: t.songId,
            name: t.name,
            artists: t.artists || "",
            album: t.album || "",
            duration: dur > 0 ? dur : 0,
            cover: t.cover || "",
            extra: t.extra || {},
          };
          lines.push(`#EXT-X-XIANRAN-LX:${JSON.stringify(payload)}`);
          lines.push(`xianran://lx/${encodeURIComponent(t.platform || "")}/${encodeURIComponent(t.songId || "")}`);
          exported++;
        } else if (t.kind === "url" && t.url) {
          lines.push(`#EXTINF:${dur},${title}`);
          lines.push(t.url);
          exported++;
        } else {
          skippedLocal++;
        }
      }
      return { text: lines.join("\n") + "\n", exported, skippedLocal };
    },

    queueNext(trackId, { silent = false } = {}) {
      const idx = this.data.tracks.findIndex((t) => t.id === trackId);
      if (idx < 0) return false;
      this._upNextQueue = this._upNextQueue.filter((id) => id !== trackId);
      this._upNextQueue.unshift(trackId);
      this._nextTrackId = null;
      if (this.audio && !this.audio.paused && !this._resolving) this._prefetchNext();
      if (!silent) MusicUI.renderList?.();
      return true;
    },

    moveTrack(fromIdx, toIdx) {
      const len = this.data.tracks.length;
      if (fromIdx < 0 || fromIdx >= len || toIdx < 0 || toIdx >= len || fromIdx === toIdx) return false;
      const [moved] = this.data.tracks.splice(fromIdx, 1);
      this.data.tracks.splice(toIdx, 0, moved);
      const cur = this.data.current;
      if (cur === fromIdx) this.data.current = toIdx;
      else if (fromIdx < cur && toIdx >= cur) this.data.current = cur - 1;
      else if (fromIdx > cur && toIdx <= cur) this.data.current = cur + 1;
      this._nextTrackId = null;
      this.save();
      if (this.audio && !this.audio.paused && !this._resolving) this._prefetchNext();
      MusicUI.render();
      return true;
    },

    async removeTrack(id) {
      const idx = this.data.tracks.findIndex((t) => t.id === id);
      if (idx < 0) return;
      const track = this.data.tracks[idx];
      const wasCurrent = this.data.current === idx;
      if (wasCurrent) this.pause();
      this._playbackCache.delete(this._playbackKey(track));
      this._dropPrepared(this._playbackKey(track));
      this._failedTracks.delete(id);
      this._healedTrackIds.delete(id);
      this._lastUrls.delete(id);
      this._upNextQueue = this._upNextQueue.filter((q) => q !== id);
      this._history = this._history.filter((h) => h !== id);
      this._nextTrackId = null;
      this.data.tracks.splice(idx, 1);
      if (track && track.storage === "server" && track.url && window.SakuraMedia?.removeByUrl) {
        await window.SakuraMedia.removeByUrl(track.url);
      }
      if (track && window.SakuraMedia?.removeByUrl) {
        for (const url of lyricFileUrls(track)) window.SakuraMedia.removeByUrl(url).catch(() => {});
      }
      if (track && track.kind !== "url" && track.kind !== "lx") {
        try { await IDB.del(id); } catch (_) {}
      }
      if (wasCurrent) {
        this._revokeBlobUrl();
        if (this.audio) {
          this.audio.removeAttribute?.("src");
          this.audio.load?.();
        }
        this._playingTrackId = this._mediaTrackId = null;
        this._streamExpiresAt = 0;
        this._clearResume();
        if (this.data.tracks.length) this.data.current = Math.min(idx, this.data.tracks.length - 1);
        else this.data.current = -1;
        const cur = this.currentTrack();
        this._lrcLines = parseLrc(cur?.lrc || "", cur?.tlyric || "");
        this._lastLrcIdx = -1;
      } else if (this.data.current > idx) {
        this.data.current--;
      }
      this.save();
      if (wasCurrent) this._lyricError = "";
      MusicUI.render();
      MusicUI.renderLyrics();
    },

    async clearAll() {
      this.pause();
      this.setSleepTimer("");
      this.invalidatePlaybackUrls();
      this._revokeBlobUrl();
      if (this.audio) {
        this.audio.removeAttribute?.("src");
        this.audio.load?.();
      }
      this._playingTrackId = this._mediaTrackId = null;
      this._streamExpiresAt = 0;
      this._failedTracks.clear();
      this._healedTrackIds.clear();
      this._lastUrls.clear();
      this._upNextQueue = [];
      this._history = [];
      this._clearResume();
      if (window.SakuraMedia?.removeByUrl) {
        for (const t of this.data.tracks) {
          if (t && t.storage === "server" && t.url) await window.SakuraMedia.removeByUrl(t.url);
          if (t) for (const url of lyricFileUrls(t)) window.SakuraMedia.removeByUrl(url).catch(() => {});
        }
      }
      try { await IDB.clear(); } catch (_) {}
      this.data.tracks = [];
      this.data.current = -1;
      this._lrcLines = [];
      this._lastLrcIdx = -1;
      this._lyricError = "";
      this.save();
      MusicUI.render();
      MusicUI.renderLyrics();
    },

    _lxQuery(t, extra = {}) {
      const qs = new URLSearchParams({
        platform: t.platform || "",
        id: t.songId || "",
        quality: extra.quality || t.quality || this.data.quality || "320k",
        name: t.name || "",
        artists: t.artists || "",
        album: t.album || "",
        hash: (t.extra && t.extra.hash) || extra.hash || "",
        albumId: (t.extra && t.extra.albumId) || "",
        strMediaMid: (t.extra && t.extra.strMediaMid) || "",
        copyrightId: (t.extra && t.extra.copyrightId) || "",
      });
      if (extra.urlId || (t.extra && t.extra.urlId)) qs.set("urlId", extra.urlId || t.extra.urlId);
      if (extra.lyricId || (t.extra && t.extra.lyricId)) qs.set("lyricId", extra.lyricId || t.extra.lyricId);
      if (extra.picId || (t.extra && (t.extra.picId || t.extra.pic_id))) {
        qs.set("picId", extra.picId || t.extra.picId || t.extra.pic_id);
      }
      if (extra.fresh) qs.set("fresh", "1");
      if (extra.excludeSourceId) qs.set("excludeSourceId", extra.excludeSourceId);
      if (extra.nofallback) qs.set("nofallback", "1");
      return qs;
    },

    isCurrent(t) {
      return !!(t && this.currentTrack() && this.currentTrack().id === t.id);
    },

    _useLyricVersion(track, version) {
      track.lrc = version.lrc || "";
      track.tlyric = version.tlyric || "";
      track.lrcSource = version.sourceId;
      track.lrcSourceName = version.sourceName;
      if (version.lrcUrl) track.lrcUrl = version.lrcUrl;
      else delete track.lrcUrl;
      this.save();
      if (this.isCurrent(track)) {
        this._lrcLines = parseLrc(track.lrc, track.tlyric);
        this._lastLrcIdx = -1;
        MusicUI.render();
        MusicUI.renderLyrics();
      }
    },

    selectLyricChannel(channelId) {
      const track = this.currentTrack();
      if (!track) return;
      track.lyricChannel = channelId;
      this._lyricError = "";
      this.save();
      return this.fetchLyrics(track, { channelId });
    },

    async fetchLyrics(t, { force = false, channelId = t?.lyricChannel || "auto" } = {}) {
      if (!t) return;
      t.lyricVersions ||= {};
      t.lyricChannel ||= channelId;
      const saved = t.lyricVersions[channelId];
      if (!force && saved?.lrc) {
        if (t.lyricChannel === channelId) this._useLyricVersion(t, saved);
        return;
      }
      const key = `${t.id}:${channelId}`;
      if (this._lyricRequests.has(key)) return this._lyricRequests.get(key);
      const active = () => this.isCurrent(t) && t.lyricChannel === channelId;
      if (active()) this._lyricError = "";
      const job = Promise.resolve().then(async () => {
        const ctrl = new AbortController();
        const timer = unrefTimer(setTimeout(() => ctrl.abort(), 35000));
        try {
          let version;
          const fileUrl = saved?.lrcUrl || ((channelId === "saved" || channelId === "manual") && t.lrcUrl);
          if (!force && fileUrl && window.SakuraMedia?.fetchLrcText) {
            const lrc = await window.SakuraMedia.fetchLrcText(fileUrl);
            if (lrc?.trim()) version = { ...saved, lrc, lrcUrl: fileUrl, sourceId: channelId, sourceName: "已保存歌词" };
          }
          if (!version && channelId !== "saved" && channelId !== "manual") {
            const qs = this._lxQuery(t);
            qs.set("trackId", t.id);
            qs.set("lyricSourceId", channelId);
            if (force) qs.set("fresh", "1");
            const response = await fetch("/api/music/lyric?" + qs, { signal: ctrl.signal });
            const body = await response.json().catch(() => ({}));
            if (!response.ok || body.ok === false) throw new Error(body.error || "获取歌词失败，请重试");
            if (typeof body.lrc === "string" && body.lrc.trim()) {
              version = {
                lrc: body.lrc,
                tlyric: typeof body.tlyric === "string" ? body.tlyric : "",
                sourceId: body.sourceId || channelId,
                sourceName: body.sourceName || LYRIC_CHANNELS.find(c => c.id === channelId)?.name || "平台歌词",
                fetchedAt: body.fetchedAt || Date.now(),
              };
            }
          }
          if (!this.data.tracks.includes(t)) return;
          if (version) {
            t.lyricVersions[channelId] = version;
            if (version.sourceId !== channelId) t.lyricVersions[version.sourceId] = version;
            if (t.lyricChannel === channelId) this._useLyricVersion(t, version);
            else this.save();
          } else if (active()) {
            this._lyricError = t.lrc ? "该渠道暂无匹配歌词，已保留当前版本" : "该渠道暂无匹配歌词，可切换其他渠道";
          }
        } catch (error) {
          if (active()) {
            this._lyricError = error.name === "AbortError"
              ? "获取歌词超时，请重试或切换渠道"
              : error.message || "获取歌词失败，请重试";
          }
        } finally {
          clearTimeout(timer);
          this._lyricRequests.delete(key);
          if (active()) MusicUI.renderLyrics();
        }
      });
      this._lyricRequests.set(key, job);
      if (active()) MusicUI.renderLyrics();
      return job;
    },

    /** 懒加载当前曲目封面图（内存缓存，无重复刷屏请求） */
    async fetchCover(track) {
      if (!track) return "";
      const existing = safeCoverUrl(track.cover);
      if (existing) return existing;
      if (track.kind !== "lx" || !isOnline()) return "";
      const cacheKey = `${track.platform || ""}:${track.songId || track.name || ""}`;
      if (this._coverCache.has(cacheKey)) {
        const hit = this._coverCache.get(cacheKey);
        if (hit && !track.cover) {
          track.cover = hit;
          if (this.isCurrent(track)) {
            MusicUI.renderCover?.();
            this._syncMediaSession();
            this._emitState();
          }
        }
        return hit;
      }
      if (this._coverRequests.has(cacheKey)) return this._coverRequests.get(cacheKey);
      const job = Promise.resolve().then(async () => {
        try {
          if (typeof fetch !== "function") return "";
          const qs = this._lxQuery(track);
          const response = await fetch("/api/music/pic?" + qs);
          const body = await response.json().catch(() => ({}));
          const rawUrl = body?.url || body?.pic || body?.cover || "";
          const url = response.ok && body?.ok !== false ? safeCoverUrl(rawUrl) : "";
          this._coverCache.set(cacheKey, url);
          if (this._coverCache.size > 128) this._coverCache.delete(this._coverCache.keys().next().value);
          if (url && this.data.tracks.includes(track)) {
            track.cover = url;
            this._saveDebounced(1500);
            if (this.isCurrent(track)) {
              MusicUI.renderCover?.();
              this._syncMediaSession();
              this._emitState();
            }
          }
          return url;
        } catch (_) {
          this._coverCache.set(cacheKey, "");
          return "";
        } finally {
          this._coverRequests.delete(cacheKey);
        }
      });
      this._coverRequests.set(cacheKey, job);
      return job;
    },

    _playbackKey(t) { return t.kind === "lx" ? this._lxQuery(t).toString() : `${t.id}:${t.url || ""}`; },

    _getPlaybackUrl(t, { signal, fresh = false, excludeSourceId = "" } = {}) {
      if (signal?.aborted) return Promise.reject(signal.reason || playbackError("播放已取消"));
      const key = this._playbackKey(t);
      const cached = this._playbackCache.get(key);
      if (!fresh && cached && cached.expiresAt > Date.now()
        && !excludeSourceId.split(",").includes(cached.sourceId)) return Promise.resolve(cached);
      const query = this._lxQuery(t, { fresh, excludeSourceId }).toString();
      let entry = this._urlRequests.get(query);
      if (!entry || entry.controller.signal.aborted) {
        entry = { controller: new AbortController(), users: 0, done: false };
        const request = entry;
        const timer = unrefTimer(setTimeout(() => request.controller.abort(playbackError("获取播放地址超时", "TimeoutError")), 14000));
        request.promise = Promise.resolve().then(async () => {
          const response = await fetch("/api/music/url?" + query, { signal: request.controller.signal });
          const data = await response.json().catch(() => ({}));
          if (request.controller.signal.aborted) throw request.controller.signal.reason;
          if (!response.ok || !data?.ok) throw new Error(data?.error || "暂无可播放地址，请稍后重试");
          data.expiresAt = Math.min(Number(data.expiresAt) || Date.now() + 300000, Date.now() + 300000) - 15000;
          this._playbackCache.set(key, data);
          if (this._playbackCache.size > 32) this._playbackCache.delete(this._playbackCache.keys().next().value);
          return data;
        }).finally(() => {
          clearTimeout(timer);
          request.done = true;
          if (this._urlRequests.get(query) === request) this._urlRequests.delete(query);
        });
        this._urlRequests.set(query, entry);
      }
      entry.users++;
      return new Promise((resolve, reject) => {
        let done = false;
        const finish = (fn, value) => {
          if (done) return;
          done = true;
          signal?.removeEventListener("abort", abort);
          entry.users--;
          if (!entry.users && !entry.done) entry.controller.abort(playbackError("播放已取消"));
          fn(value);
        };
        const abort = () => finish(reject, signal.reason || playbackError("播放已取消"));
        signal?.addEventListener("abort", abort, { once: true });
        entry.promise.then(value => finish(resolve, value), error => finish(reject, error));
      });
    },

    /** 纯函数且幂等：仅窥视 _upNextQueue，绝不消费队列，供预加载和切歌共同使用 */
    _nextIndex() {
      const { tracks, current, shuffle, loop } = this.data;
      if (!tracks.length) return -1;
      for (const qId of this._upNextQueue) {
        const qIdx = tracks.findIndex((t) => t.id === qId);
        if (qIdx >= 0 && qIdx !== current) return qIdx;
      }
      if (loop === "one") return Math.max(0, current);
      if (shuffle) {
        if (tracks.length === 1) return 0;
        const queued = tracks.findIndex(track => track.id === this._nextTrackId);
        if (queued >= 0 && queued !== current) return queued;
        let next;
        do { next = Math.floor(Math.random() * tracks.length); } while (next === current);
        this._nextTrackId = tracks[next].id;
        return next;
      }
      const next = (current + 1) % tracks.length;
      return next === 0 && loop === "none" && current === tracks.length - 1 ? -1 : next;
    },

    prepareIndex(idx) {
      const track = this.data.tracks[idx];
      if (!track || !["lx", "url"].includes(track.kind)) return Promise.resolve(null);
      if (!isOnline() && (track.kind === "lx" || isHttpUrl(track.url))) return Promise.resolve(null);
      if (this.isCurrent(track) && (this._playController || this._playingTrackId === track.id)) return Promise.resolve(null);
      const key = this._playbackKey(track);
      let entry = this._preparedPlayback.get(key);
      if (entry && !entry.controller.signal.aborted && (!entry.data || entry.data.expiresAt > Date.now()) && !entry.audio?.error) return entry.promise;
      this._dropPrepared(key);
      if ((this._preparationFailures.get(key) || 0) > Date.now()) return Promise.resolve(null);
      const controller = new AbortController();
      entry = { controller, trackId: track.id };
      this._preparedPlayback.set(key, entry);
      while (this._preparedPlayback.size > 2) {
        const evict = [...this._preparedPlayback.keys()].find(c => c !== key && c !== this._prefetchKey);
        this._dropPrepared(evict || this._preparedPlayback.keys().next().value);
      }
      entry.promise = Promise.resolve().then(async () => {
        const data = track.kind === "lx"
          ? await this._getPlaybackUrl(track, { signal: controller.signal })
          : { url: track.url, expiresAt: Infinity };
        if (controller.signal.aborted || !this.data.tracks.includes(track)) return null;
        entry.data = data;
        this._preparationFailures.delete(key);
        if (!window.navigator?.connection?.saveData) {
          const audio = this._createAudio();
          entry.audio = audio;
          entry.onError = () => {
            this._preparationFailures.set(key, Date.now() + 30000);
            if (this._preparationFailures.size > 32) this._preparationFailures.delete(this._preparationFailures.keys().next().value);
            if (this._preparedPlayback.get(key) === entry) this._dropPrepared(key);
          };
          audio.addEventListener("error", entry.onError, { once: true });
          audio.src = data.proxy || data.url;
          audio.load();
        }
        return entry;
      }).catch(() => {
        if (!controller.signal.aborted) this._preparationFailures.set(key, Date.now() + 30000);
        if (this._preparationFailures.size > 32) this._preparationFailures.delete(this._preparationFailures.keys().next().value);
        if (this._preparedPlayback.get(key) === entry) this._dropPrepared(key);
        return null;
      });
      return entry.promise;
    },

    _dropPrepared(key) {
      const entry = this._preparedPlayback.get(key);
      if (!entry) return;
      this._preparedPlayback.delete(key);
      entry.controller.abort(playbackError("预取已取消"));
      if (entry.audio) {
        entry.audio.removeEventListener("error", entry.onError);
        if (entry.audio !== this.audio) {
          entry.audio.pause();
          entry.audio.removeAttribute("src");
          entry.audio.load();
        }
      }
    },

    _cancelPrepared() {
      for (const key of this._preparedPlayback.keys()) this._dropPrepared(key);
      this._prefetchKey = null;
    },

    _takePrepared(track, data) {
      const key = this._playbackKey(track);
      const entry = this._preparedPlayback.get(key);
      if (!entry?.audio || entry.audio.error || entry.data?.expiresAt <= Date.now()
        || (entry.data.proxy || entry.data.url) !== (data.proxy || data.url)) return null;
      this._preparedPlayback.delete(key);
      entry.audio.removeEventListener("error", entry.onError);
      entry.controller.abort(playbackError("已交给播放器"));
      this.audio = entry.audio;
      this.applyVolume();
      this.applyPlaybackRate();
      this._ensureAudioCtx();
      return this.audio;
    },

    _prefetchNext() {
      if (!isOnline()) return;
      const next = this._nextIndex();
      const key = next >= 0 && next !== this.data.current ? this._playbackKey(this.data.tracks[next]) : null;
      if (this._prefetchKey && this._prefetchKey !== key) this._dropPrepared(this._prefetchKey);
      this._prefetchKey = key;
      if (key) this.prepareIndex(next);
    },

    invalidatePlaybackUrls() {
      this._playbackCache.clear();
      this._cancelPrepared();
      this._preparationFailures.clear();
      this._cancelPendingPlayback();
      this._streamExpiresAt = 0;
      for (const request of this._urlRequests.values()) request.controller.abort(playbackError("音源已更新"));
      MusicUI.render();
    },

    _cancelPendingPlayback() {
      const controller = this._playController;
      this._playController = this._playPromise = null;
      this._resolving = false;
      this._buffering = false;
      if (!controller) return;
      controller.abort(playbackError("播放已取消"));
      if (this.audio) {
        this._clearBufferingListener(this.audio);
        this.audio.pause();
        this.audio.removeAttribute("src");
        this.audio.load();
      }
      this._playingTrackId = this._mediaTrackId = null;
    },

    playIndex(idx, { resume = false, resumeAt = 0, forceFresh = false, fromHistory = false, auto = false } = {}) {
      if (idx < 0 || idx >= this.data.tracks.length) return Promise.resolve();
      const t = this.data.tracks[idx];
      if (!forceFresh && this.isCurrent(t) && this._playController) return this._playPromise;
      const audio = this.ensureAudio();
      if (!forceFresh && !resume && !resumeAt && this.isCurrent(t) && this._playingTrackId === t.id && audio.src && !audio.error) {
        this._pendingResumeTrackId = null;
        this._pendingResumeTime = 0;
        audio.currentTime = 0;
        return this.play();
      }

      const prevTrack = this.currentTrack();
      if (!fromHistory && prevTrack && prevTrack.id !== t.id) {
        if (this._history[this._history.length - 1] !== prevTrack.id) {
          this._history.push(prevTrack.id);
          if (this._history.length > HISTORY_LIMIT) this._history.shift();
        }
      }
      if (!auto) this._consecutiveAutoSkip = 0;

      // 消耗 _upNextQueue 中命中的队首/对应项
      if (this._upNextQueue.length) {
        this._upNextQueue = this._upNextQueue.filter((id) => id !== t.id);
      }

      // 决定断点续播位置：仅 resume:true 且匹配 _pendingResumeTrackId，或显式 resumeAt（流过期自愈）
      let seekTo = Number.isFinite(resumeAt) && resumeAt > 0 ? resumeAt : 0;
      if (!seekTo && resume && this._pendingResumeTrackId === t.id && this._pendingResumeTime > 0) {
        seekTo = this._pendingResumeTime;
      }
      this._pendingResumeTrackId = null;
      this._pendingResumeTime = 0;

      this._cancelPendingPlayback();
      this._cancelCtxSuspend();
      this._cancelSleepFade();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      this._playingTrackId = this._mediaTrackId = null;
      this._nextTrackId = null;
      this._revokeBlobUrl();
      this.data.current = idx;
      this._lrcLines = parseLrc(t.lrc || "", t.tlyric || "");
      this._lastLrcIdx = -1;
      this._lyricError = "";
      this._resolving = true;
      this._failedTracks.delete(t.id);
      if (!forceFresh) this._healedTrackIds.delete(t.id);
      this._ensureAudioCtx();
      if (typeof this._ctx?.resume === "function" && this._ctx.state === "suspended") {
        this._ctx.resume().catch(() => {});
      }
      const controller = new AbortController();
      this._playController = controller;
      this.save();
      MusicUI.render();
      MusicUI.renderLyrics();
      MusicUI.loadLyricSources(t);
      if (!t.lrc) this.fetchLyrics(t);
      if (!t.cover && t.kind === "lx" && $("#music-panel")) this.fetchCover(t);
      this._playPromise = this._playTrack(t, audio, controller, { forceFresh, seekTo, auto });
      return this._playPromise;
    },

    retryTrack(id) {
      const idx = this.data.tracks.findIndex((t) => t.id === id);
      if (idx < 0) return Promise.resolve();
      const t = this.data.tracks[idx];
      this._failedTracks.delete(id);
      this._healedTrackIds.delete(id);
      this._playbackCache.delete(this._playbackKey(t));
      return this.playIndex(idx, { forceFresh: true });
    },

    async _playTrack(t, audio, controller, { forceFresh = false, seekTo = 0, auto = false } = {}) {
      const { signal } = controller;
      const timer = unrefTimer(setTimeout(
        () => controller.abort(playbackError("播放请求超时，请重试或更换音源", "TimeoutError")),
        PLAYBACK_TIMEOUT_MS
      ));
      const check = () => {
        if (signal.aborted) throw signal.reason || playbackError("播放已取消");
        if (this._playController !== controller || !this.isCurrent(t)) throw playbackError("歌曲已切换");
      };
      try {
        if (t.kind === "lx") {
          const rejected = new Set();
          let started = false;
          for (let attempt = 0; attempt < 22; attempt++) {
            const cached = !attempt && !forceFresh && this._playbackCache.get(this._playbackKey(t));
            const data = cached && cached.expiresAt > Date.now()
              ? cached
              : await this._getPlaybackUrl(t, { signal, fresh: forceFresh || attempt > 0, excludeSourceId: [...rejected].join(",") });
            check();
            audio = (!forceFresh && this._takePrepared(t, data)) || audio;
            this._mediaTrackId = t.id;
            try {
              const res = await this._startPlayback(audio, [data.proxy, data.url], signal);
              audio = res.audio;
              check();
              this._lastUrls.set(t.id, data.url);
              this._streamExpiresAt = data.expiresAt || (Date.now() + 285000);
              t.sourceName = (data.sourceName || "音源") + (data.fallbackFrom ? " · 跨源" : "");
              started = true;
              break;
            } catch (error) {
              check();
              if (error.name === "NotAllowedError") throw error;
              this._playbackCache.delete(this._playbackKey(t));
              if (!data.sourceId || rejected.has(data.sourceId)) throw error;
              rejected.add(data.sourceId);
            }
          }
          if (!started) throw new Error("已尝试所有音源，暂无可播放地址");
        } else if (t.kind === "url") {
          audio = (!forceFresh && this._takePrepared(t, { url: t.url })) || audio;
          this._mediaTrackId = t.id;
          const res = await this._startPlayback(audio, [String(t.url || "").trim()], signal);
          audio = res.audio;
          this._streamExpiresAt = Infinity;
        } else {
          if (serverStorageRequired()) throw new Error("本地音乐文件已禁用，请迁移或重新上传到服务端");
          let blob;
          try { blob = await IDB.get(t.id); } catch (_) {}
          check();
          if (!blob) { toast("本地文件已丢失，将从列表移除"); await this.removeTrack(t.id); return; }
          const url = URL.createObjectURL(blob);
          this._blobUrl = url;
          this._mediaTrackId = t.id;
          const res = await this._startPlayback(audio, [url], signal);
          audio = res.audio;
          this._streamExpiresAt = Infinity;
        }
        check();
        this._playingTrackId = t.id;
        this._consecutiveAutoSkip = 0;
        this._failedTracks.delete(t.id);
        this.applyPlaybackRate();
        if (seekTo > 0) {
          const applySeek = () => {
            if (this.audio !== audio || !this.isCurrent(t)) return;
            const maxSeek = Number.isFinite(audio.duration) && audio.duration > 1 ? audio.duration - 1 : seekTo;
            try { audio.currentTime = clamp(seekTo, 0, Math.max(0, maxSeek)); } catch (_) {}
          };
          applySeek();
          if (!(Number.isFinite(audio.duration) && audio.duration > 0)) {
            audio.addEventListener?.("loadedmetadata", applySeek, { once: true });
          }
        }
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          if (!Number.isFinite(t.duration) || Math.abs((t.duration || 0) - audio.duration) >= 0.5) {
            t.duration = audio.duration;
          }
        }
        this.save();
        this._saveResume(true);
        this._syncMediaSession();
        this._syncMediaPositionState(true);
        this._prefetchNext();
      } catch (error) {
        const cancelledByCaller = signal.aborted && signal.reason?.name !== "TimeoutError";
        if (cancelledByCaller || this._playController !== controller || !this.isCurrent(t)) return;
        const activeAudio = this.audio || audio;
        activeAudio.pause();
        activeAudio.removeAttribute("src");
        activeAudio.load();
        this._playingTrackId = this._mediaTrackId = null;
        const msg = error.name === "NotAllowedError" ? "请再次点击播放" : (error.message || String(error));
        this._failedTracks.set(t.id, { reason: msg, at: Date.now() });
        if (auto && error.name !== "NotAllowedError" && this.data.tracks.length > 1) {
          if (this._consecutiveAutoSkip < MAX_AUTO_SKIP) {
            this._consecutiveAutoSkip++;
            toast(`《${t.name}》播放失败，自动跳过 (${this._consecutiveAutoSkip}/${MAX_AUTO_SKIP})`, 3200);
            const nextIdx = this._nextIndex();
            if (nextIdx >= 0 && nextIdx !== this.data.current) {
              // 清理当前 controller 后自动切下一首
              clearTimeout(timer);
              this._playController = this._playPromise = null;
              this._resolving = false;
              return this.playIndex(nextIdx, { auto: true });
            }
          } else {
            toast("连续多首播放失败，已停止自动切歌", 4500);
            return;
          }
        }
        toast("播放失败：" + msg, 5200);
      } finally {
        clearTimeout(timer);
        if (this._playController === controller) {
          this._playController = this._playPromise = null;
          this._resolving = false;
          MusicUI.render();
          MusicUI.renderLyrics();
        }
      }
    },

    _mediaErrorMessage(audio) {
      const code = audio && audio.error && audio.error.code;
      return ({
        1: "播放被中止",
        2: "网络错误",
        3: "解码失败",
        4: "无法播放该地址",
      })[code] || (audio && audio.error && audio.error.message) || "播放失败";
    },

    _waitAndPlay(audio, url, signal, timeoutMs = MEDIA_START_TIMEOUT_MS) {
      // 跨域 URL 若遇到已绑定 AudioContext 的 audio，必须换用未绑定实例，否则浏览器会静音输出
      if (!isSameOriginUrl(url) && this._audioSources.has(audio)) {
        audio = this._replaceBoundAudio(audio);
      }
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn) => (arg) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          audio.removeEventListener("playing", onReady);
          audio.removeEventListener("error", onErr);
          signal?.removeEventListener("abort", onAbort);
          fn(arg);
        };
        const onReady = finish(() => resolve(audio));
        const onErr = finish(() => reject(new Error(this._mediaErrorMessage(audio))));
        const onAbort = finish(() => reject(signal.reason || playbackError("播放已取消")));
        const failed = finish(reject);
        const timer = unrefTimer(setTimeout(() => failed(playbackError("音频加载超时", "TimeoutError")), timeoutMs));
        if (signal?.aborted) { onAbort(); return; }
        signal?.addEventListener("abort", onAbort, { once: true });
        audio.addEventListener("playing", onReady, { once: true });
        audio.addEventListener("error", onErr, { once: true });
        try {
          audio.removeAttribute?.("crossorigin");
          const assigned = audio.getAttribute ? audio.getAttribute("src") : audio.src;
          if (assigned !== url || audio.error) {
            audio.src = url;
            audio.load();
          }
          audio.preload = "auto";
          audio.playbackRate = this.data.playbackRate || 1;
          const p = audio.play();
          if (p && typeof p.then === "function") p.then(onReady, failed);
        } catch (error) {
          failed(error);
        }
      });
    },

    async _startPlayback(audio, urls, signal) {
      const list = [];
      for (const u of urls || []) {
        if (u && !list.includes(u)) list.push(u);
      }
      let activeAudio = audio;
      let lastErr = null;
      this._playRetrying = ++this._playRetryCount > 0;
      try {
        for (const url of list) {
          if (signal?.aborted) throw signal.reason || playbackError("播放已取消");
          if (!isSameOriginUrl(url) && this._audioSources.has(activeAudio)) {
            activeAudio = this._replaceBoundAudio(activeAudio);
          }
          try {
            activeAudio = await this._waitAndPlay(activeAudio, url, signal);
            return { url, audio: activeAudio };
          } catch (e) {
            if (signal?.aborted || e.name === "NotAllowedError") throw e;
            activeAudio.pause();
            lastErr = e;
          }
        }
      } finally {
        this._playRetrying = --this._playRetryCount > 0;
      }
      throw lastErr || new Error("无法播放");
    },

    _revokeBlobUrl() {
      if (this._blobUrl) { try { URL.revokeObjectURL(this._blobUrl); } catch (_) {} this._blobUrl = null; }
    },

    async play() {
      if (this._playController) return this._playPromise;
      const track = this.currentTrack();
      if (!this.audio || !this.audio.src || this._playingTrackId !== track?.id || this.audio.error) {
        if (this.data.current < 0 && this.data.tracks.length) return this.playIndex(0, { resume: true });
        if (this.data.current >= 0) return this.playIndex(this.data.current, { resume: true });
        return;
      }
      // 暂停超 10 分钟或流票据已过期：刷新地址并从原进度续播
      const pausedLong = this._pausedAt > 0 && (Date.now() - this._pausedAt >= STREAM_STALE_PAUSE_MS);
      const expired = this._streamExpiresAt > 0 && Number.isFinite(this._streamExpiresAt) && Date.now() >= this._streamExpiresAt;
      if (track?.kind === "lx" && (expired || pausedLong) && isOnline()) {
        const resumeAt = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
        this._playbackCache.delete(this._playbackKey(track));
        return this.playIndex(this.data.current, { forceFresh: true, resumeAt });
      }
      this._cancelCtxSuspend();
      if (typeof this._ctx?.resume === "function" && this._ctx.state === "suspended") {
        try { await this._ctx.resume(); } catch (_) {}
      }
      this.applyVolume();
      this.applyPlaybackRate();
      try {
        await this.audio.play();
        this._prefetchNext();
      } catch (e) {
        toast("播放失败：" + (e.message || e));
      }
    },

    pause() {
      this._cancelPendingPlayback();
      this._cancelPrepared();
      this._cancelSleepFade();
      if (this.audio) {
        this._clearBufferingListener(this.audio);
        this.audio.pause();
      }
      this._pausedAt = Date.now();
      this._scheduleCtxSuspend();
      MusicUI.render();
    },

    async togglePlay() {
      if (this._resolving) this.pause();
      else if (!this.audio || this.audio.paused) await this.play();
      else this.pause();
    },

    async next({ auto = false } = {}) {
      const nx = this._nextIndex();
      if (nx < 0) { this.pause(); return; }
      return this.playIndex(nx, { auto });
    },

    async prev() {
      const len = this.data.tracks.length;
      if (!len) return;
      if (this.audio && this.audio.currentTime > 3) {
        this.seek(0);
        return;
      }
      if (this.data.shuffle && this._history.length) {
        while (this._history.length) {
          const prevId = this._history.pop();
          const idx = this.data.tracks.findIndex((t) => t.id === prevId);
          if (idx >= 0 && idx !== this.data.current) {
            return this.playIndex(idx, { fromHistory: true });
          }
        }
      }
      const nx = (this.data.current - 1 + len) % len;
      return this.playIndex(nx, { fromHistory: true });
    },

    seek(t) {
      if (!this.audio) return;
      const dur = this.audio.duration;
      const target = Number.isFinite(dur) && dur > 0
        ? clamp(+t || 0, 0, dur)
        : Math.max(0, +t || 0);
      this.audio.currentTime = target;
      MusicUI.renderProgress({ force: true });
      this._updateLyric();
      this._saveResume(true);
      this._emitProgress();
      this._syncMediaPositionState(true);
    },

    isMuted() {
      return !!this.data.muted || (this.audio && this.audio.volume === 0);
    },

    applyVolume() {
      const v = this.data.muted ? 0 : clamp(+this.data.volume || 0, 0, 1);
      if (this.audio) this.audio.volume = v;
    },

    setVolume(v, { debounce = false } = {}) {
      this._cancelSleepFade();
      const vv = clamp(+v || 0, 0, 1);
      if (vv > 0) {
        this.data.muted = false;
        this.data.volume = vv;
        this.data.volumeBeforeMute = vv;
      } else {
        if (!this.data.muted && this.data.volume > 0) this.data.volumeBeforeMute = this.data.volume;
        this.data.muted = true;
        this.data.volume = 0;
      }
      this.applyVolume();
      if (debounce) this._saveDebounced(400);
      else this.save();
      MusicUI.renderVolume();
      this._emitState();
    },

    toggleMute() {
      this._cancelSleepFade();
      if (this.isMuted()) {
        const restore = this.data.volumeBeforeMute > 0 ? this.data.volumeBeforeMute : 0.75;
        this.data.muted = false;
        this.data.volume = restore;
      } else {
        if (this.data.volume > 0) this.data.volumeBeforeMute = this.data.volume;
        this.data.muted = true;
      }
      this.applyVolume();
      this.save();
      MusicUI.renderVolume();
      this._emitState();
    },

    applyPlaybackRate() {
      const r = clamp(Number(this.data.playbackRate) || 1, 0.5, 2);
      if (this.audio) {
        try { this.audio.playbackRate = r; } catch (_) {}
      }
    },

    setPlaybackRate(rate) {
      const r = clamp(Number(rate) || 1, 0.5, 2);
      this.data.playbackRate = r;
      this.applyPlaybackRate();
      this.save();
      MusicUI.renderTransport?.();
      this._syncMediaPositionState(true);
      this._emitState();
    },

    cyclePlaybackRate() {
      const cur = Number(this.data.playbackRate) || 1;
      const idx = SPEED_OPTIONS.findIndex((x) => Math.abs(x - cur) < 0.01);
      const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
      this.setPlaybackRate(next);
      toast(`播放倍速：${fmtSpeed(next)}`, 1600);
      return next;
    },

    // ===================== 定时关闭 =====================
    _cancelSleepFade() {
      if (this._sleepFadeRaf) { caf(this._sleepFadeRaf); this._sleepFadeRaf = null; }
      if (this._sleepFadeOrigVol != null && this.audio) {
        this.audio.volume = this._sleepFadeOrigVol;
      }
      this._sleepFadeOrigVol = null;
    },

    setSleepTimer(mode) {
      if (this._sleepTick) { clearInterval(this._sleepTick); this._sleepTick = null; }
      this._cancelSleepFade();
      if (!mode || mode === "0" || mode === "off") {
        this._sleepMode = "";
        this._sleepEndAt = 0;
        MusicUI.renderSleep?.();
        return;
      }
      if (mode === "track") {
        this._sleepMode = "track";
        this._sleepEndAt = 0;
        MusicUI.renderSleep?.();
        return;
      }
      const mins = Number(mode);
      if (!Number.isFinite(mins) || mins <= 0) {
        this._sleepMode = "";
        this._sleepEndAt = 0;
        MusicUI.renderSleep?.();
        return;
      }
      this._sleepMode = "timer";
      this._sleepEndAt = Date.now() + mins * 60 * 1000;
      this._sleepTick = unrefTimer(setInterval(() => this._onSleepTick(), 500));
      MusicUI.renderSleep?.();
    },

    cycleSleepTimer() {
      let curIdx = 0;
      if (this._sleepMode === "track") curIdx = SLEEP_CYCLE.indexOf("track");
      else if (this._sleepMode === "timer") {
        const remMin = Math.ceil((this._sleepEndAt - Date.now()) / 60000);
        const found = SLEEP_CYCLE.findIndex((m) => typeof m === "number" && m > 0 && Math.abs(m - remMin) <= 1);
        curIdx = found >= 0 ? found : 1;
      }
      const next = SLEEP_CYCLE[(curIdx + 1) % SLEEP_CYCLE.length];
      this.setSleepTimer(next);
      if (!next) toast("已取消定时关闭", 1600);
      else if (next === "track") toast("定时关闭：本曲播放结束后暂停", 2000);
      else toast(`定时关闭：${next} 分钟后暂停`, 2000);
      return next;
    },

    getSleepRemainingMs() {
      if (this._sleepMode !== "timer") return 0;
      return Math.max(0, this._sleepEndAt - Date.now());
    },

    _onSleepTick() {
      if (this._sleepMode !== "timer") return;
      const rem = this._sleepEndAt - Date.now();
      if (rem <= 0) {
        this._finishSleepTimer();
        return;
      }
      if (rem <= SLEEP_FADE_MS && !this._sleepFadeRaf && this.audio && !this.audio.paused) {
        this._startSleepFade(rem);
      }
      MusicUI.renderSleep?.();
    },

    _startSleepFade(durationMs) {
      const a = this.audio;
      if (!a) return;
      const origVol = this.data.muted ? 0 : clamp(+this.data.volume || 0, 0, 1);
      this._sleepFadeOrigVol = origVol;
      const start = nowMs();
      const total = Math.max(100, durationMs);
      const step = () => {
        if (this._sleepMode !== "timer" || !this.audio) { this._cancelSleepFade(); return; }
        const elapsed = nowMs() - start;
        const ratio = clamp(1 - elapsed / total, 0, 1);
        this.audio.volume = origVol * ratio;
        if (elapsed < total) this._sleepFadeRaf = raf(step);
        else this._finishSleepTimer();
      };
      this._sleepFadeRaf = raf(step);
    },

    _finishSleepTimer() {
      if (this._sleepTick) { clearInterval(this._sleepTick); this._sleepTick = null; }
      if (this._sleepFadeRaf) { caf(this._sleepFadeRaf); this._sleepFadeRaf = null; }
      const restoreVol = this._sleepFadeOrigVol;
      this._sleepFadeOrigVol = null;
      this._sleepMode = "";
      this._sleepEndAt = 0;
      if (this.audio) {
        this.audio.pause();
        if (restoreVol != null) this.audio.volume = restoreVol;
        else this.applyVolume();
      }
      toast("定时关闭已暂停播放", 3000);
      MusicUI.render();
    },

    setShuffle(b) {
      this.data.shuffle = !!b;
      this._nextTrackId = null;
      this.save();
      if (this.audio && !this.audio.paused && !this._resolving) this._prefetchNext();
      MusicUI.render();
    },

    cycleLoop() {
      const order = ["none", "all", "one"];
      const i = order.indexOf(this.data.loop);
      this.data.loop = order[(i + 1) % order.length];
      this._nextTrackId = null;
      this.save();
      if (this.audio && !this.audio.paused && !this._resolving) this._prefetchNext();
      MusicUI.render();
    },

    setShowTranslation(flag) {
      this.data.showTranslation = !!flag;
      this.save();
      MusicUI.renderLyricControls?.();
      toggleClass($("#music-lyrics"), "hide-trans", !this.data.showTranslation);
    },

    adjustLyricOffset(deltaMs) {
      const track = this.currentTrack();
      if (!track) return 0;
      const next = clamp(Math.round(((+track.lrcOffsetMs || 0) + (+deltaMs || 0)) / 100) * 100, -30000, 30000);
      track.lrcOffsetMs = next;
      this._saveDebounced(400);
      MusicUI.renderLyricControls?.();
      this._lastLrcIdx = -1;
      this._updateLyric();
      return next;
    },

    resetLyricOffset() {
      const track = this.currentTrack();
      if (!track) return 0;
      track.lrcOffsetMs = 0;
      this.save();
      MusicUI.renderLyricControls?.();
      this._lastLrcIdx = -1;
      this._updateLyric();
      return 0;
    },

    exportLyrics(track = this.currentTrack()) {
      if (!track || (!track.lrc && !this._lrcLines.length)) return "";
      const offsetMs = +track.lrcOffsetMs || 0;
      const lines = this.isCurrent(track) && this._lrcLines.length
        ? this._lrcLines
        : parseLrc(track.lrc || "", track.tlyric || "");
      const hasTlyric = !!track.tlyric || lines.some((l) => !!l.trans);
      const text = hasTlyric || !track.lrc
        ? buildLrcFromLines(lines, { offsetMs, title: track.name, artist: track.artists, album: track.album })
        : shiftLrcText(track.lrc, offsetMs);
      return text;
    },

    async setLyrics(id, lrc) {
      const t = this.data.tracks.find((x) => x.id === id);
      if (!t) return;
      t.lyricVersions ||= {};
      const version = { lrc: lrc || "", tlyric: "", sourceId: "manual", sourceName: "手动歌词", fetchedAt: Date.now() };
      const prevUrl = t.lyricVersions.manual?.lrcUrl || (t.lyricChannel === "saved" ? t.lrcUrl : null);
      t.lyricVersions.manual = version;
      t.lyricChannel = "manual";
      this._lyricError = "";
      // 同步落盘 localStorage 后再 await 服务端上传（既有测试契约）
      this._useLyricVersion(t, version);
      await this._persistLyrics(t, version, (t.name || "lyric") + ".lrc", prevUrl);
    },

    async _persistLyrics(track, version, filename, prevUrl) {
      const text = version.lrc;
      const useServer = mediaEnabled() && typeof window.SakuraMedia?.uploadLrc === "function";
      if (useServer && text) {
        try {
          const up = await window.SakuraMedia.uploadLrc(text, filename);
          if (up?.url) {
            if (!this.data.tracks.includes(track) || track.lyricVersions.manual !== version) {
              window.SakuraMedia.removeByUrl?.(up.url).catch(() => {});
              return;
            }
            version.lrcUrl = up.url;
            if (track.lyricChannel === "manual") track.lrcUrl = up.url;
          }
          if (prevUrl && up?.url && prevUrl !== up.url && window.SakuraMedia.removeByUrl) {
            const referenced = Object.values(track.lyricVersions).some(item => item !== version && item.lrcUrl === prevUrl);
            if (!referenced) window.SakuraMedia.removeByUrl(prevUrl).catch(() => {});
          }
        } catch (e) {
          console.warn("[music] 歌词落盘失败，已保留 inline 文本", e);
        }
      } else if (useServer && !text && prevUrl && window.SakuraMedia?.removeByUrl) {
        const referenced = Object.values(track.lyricVersions).some(item => item.lrcUrl === prevUrl);
        if (!referenced) window.SakuraMedia.removeByUrl(prevUrl).catch(() => {});
      }
      this.save();
    },

    // ===================== MediaSession & 事件总线 =====================
    _setupMediaSession() {
      if (this._mediaSessionBound) return;
      const ms = window.navigator?.mediaSession;
      if (!ms || typeof ms.setActionHandler !== "function") return;
      this._mediaSessionBound = true;
      const bind = (action, handler) => {
        try { ms.setActionHandler(action, handler); } catch (_) {}
      };
      bind("play", () => this.play());
      bind("pause", () => this.pause());
      bind("stop", () => { this.pause(); if (this.audio) this.seek(0); });
      bind("previoustrack", () => this.prev());
      bind("nexttrack", () => this.next());
      bind("seekbackward", (d) => {
        if (!this.audio) return;
        this.seek((this.audio.currentTime || 0) - (d?.seekOffset || 10));
      });
      bind("seekforward", (d) => {
        if (!this.audio) return;
        this.seek((this.audio.currentTime || 0) + (d?.seekOffset || 10));
      });
      bind("seekto", (d) => {
        if (!this.audio || !Number.isFinite(d?.seekTime)) return;
        this.seek(d.seekTime);
      });
    },

    _syncMediaSession() {
      const ms = window.navigator?.mediaSession;
      if (!ms) return;
      this._setupMediaSession();
      const t = this.currentTrack();
      const playing = !!(this.audio && !this.audio.paused && this.audio.src);
      try {
        ms.playbackState = playing ? "playing" : (t ? "paused" : "none");
      } catch (_) {}
      if (t && typeof window.MediaMetadata === "function") {
        const cover = safeCoverUrl(t.cover) || FALLBACK_COVER;
        try {
          ms.metadata = new window.MediaMetadata({
            title: t.name || "未命名歌曲",
            artist: t.artists || "",
            album: t.album || "闲然导航",
            artwork: [{ src: cover, sizes: "192x192" }],
          });
        } catch (_) {}
      } else if (!t) {
        try { ms.metadata = null; } catch (_) {}
      }
      this._syncMediaPositionState(true);
    },

    _syncMediaPositionState(force = false) {
      const ms = window.navigator?.mediaSession;
      if (!ms || typeof ms.setPositionState !== "function" || !this.audio) return;
      const now = Date.now();
      if (!force && now - this._lastPosStateAt < 1000) return;
      const dur = this.audio.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      this._lastPosStateAt = now;
      try {
        ms.setPositionState({
          duration: dur,
          playbackRate: clamp(Number(this.audio.playbackRate) || this.data.playbackRate || 1, 0.25, 4),
          position: clamp(Number(this.audio.currentTime) || 0, 0, dur),
        });
      } catch (_) {}
    },

    _emitState() {
      const track = this.currentTrack();
      const a = this.audio;
      const playing = !!(a && !a.paused && a.src);
      const cur = Number.isFinite(a?.currentTime) ? a.currentTime : 0;
      const dur = Number.isFinite(a?.duration) && a.duration > 0 ? a.duration : (Number(track?.duration) || 0);
      const ratio = dur > 0 ? clamp(cur / dur, 0, 1) : 0;
      emit("music:state", {
        track,
        playing,
        resolving: !!this._resolving,
        buffering: !!this._buffering,
        hasMedia: !!(a?.src || playing || this._resolving),
        cover: safeCoverUrl(track?.cover),
        currentTime: cur,
        duration: dur,
        ratio,
        volume: this.data.muted ? 0 : (this.data.volume ?? 0.75),
        muted: this.isMuted(),
        playbackRate: this.data.playbackRate || 1,
        loop: this.data.loop,
        shuffle: !!this.data.shuffle,
      });
    },

    _emitProgress() {
      const a = this.audio;
      const track = this.currentTrack();
      const cur = Number.isFinite(a?.currentTime) ? a.currentTime : 0;
      const dur = Number.isFinite(a?.duration) && a.duration > 0 ? a.duration : (Number(track?.duration) || 0);
      const ratio = dur > 0 ? clamp(cur / dur, 0, 1) : 0;
      emit("music:progress", {
        currentTime: cur,
        duration: dur,
        ratio,
        progress: ratio * 100,
        buffered: bufferedPercent(a, dur),
      });
    },

    _onTime() {
      MusicUI.renderProgress();
      this._updateLyric();
      this._saveResume(false);
      this._emitProgress();
      this._syncMediaPositionState(false);
      if (!this.audio || this.audio.paused || this._resolving) return;
      if (!isOnline()) return;
      const next = this._nextIndex();
      if (next < 0 || next === this.data.current) return;
      const key = this._playbackKey(this.data.tracks[next]);
      const prepared = this._preparedPlayback.get(key);
      if ((!prepared || prepared.data?.expiresAt <= Date.now()) && (this._preparationFailures.get(key) || 0) <= Date.now()) {
        this._prefetchNext();
      }
    },

    _onEnded() {
      if (this._sleepMode === "track") {
        this._sleepMode = "";
        this._sleepEndAt = 0;
        toast("本曲播放完毕，已定时暂停", 2800);
        MusicUI.render();
        return;
      }
      if (this.data.loop === "one") return this.playIndex(this.data.current, { auto: true });
      return this.next({ auto: true });
    },

    _updateLyric() {
      if (!this._lrcLines || !this._lrcLines.length || !this.audio) return;
      if (this._lrcLines[0] && this._lrcLines[0].plain) return;
      const track = this.currentTrack();
      const offsetSec = (+track?.lrcOffsetMs || 0) / 1000;
      const idx = findLyricIndex(this._lrcLines, (this.audio.currentTime || 0) - offsetSec);
      if (idx !== this._lastLrcIdx) {
        this._lastLrcIdx = idx;
        MusicUI.highlightLyric(idx);
      }
    },
  };

  // ===================== UI =====================
  const MusicUI = {
    inited: false,
    vizRaf: null,
    _vizRO: null,
    _vizAccentObs: null,
    _vizAccentRgb: "255,143,171",
    _vizGrad: null,
    _vizGradKey: "",
    _vizPeaks: null,
    _vizSmoothed: null,
    _vizPauseAt: 0,
    _scrubbing: false,
    _pointerScrubbing: false,
    _filterQuery: "",
    _listStructSig: "",
    _activeLyricEl: null,
    _lyricUserScrolling: false,
    _lyricScrollTimer: null,
    _lyricAutoScrollUntil: 0,
    _stageExpanded: false,
    _dragTrackId: null,
    _prevFocus: null,
    _urlDialogMode: "single",

    init() {
      if (this.inited) return;
      const fab = $("#music-fab");
      const panel = $("#music-panel");
      if (!fab || !panel) return;
      this.inited = true;

      // 触屏 iOS Safari 音频音量只读：打标让 CSS 隐藏无效果的音量滑块，仅保留静音键
      if (typeof window.matchMedia === "function" && window.matchMedia("(hover: none) and (pointer: coarse)").matches
        && typeof navigator !== "undefined") {
        const ua = String(navigator.userAgent || "");
        const ipadDesktopMode = /Macintosh/i.test(ua) && /Safari/i.test(ua) && (navigator.maxTouchPoints || 0) > 1;
        if (/iP(hone|ad|od)/i.test(ua) || ipadDesktopMode) {
          panel.classList.add("ios-touch");
        }
      }

      on(fab, "click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggle();
      });
      // 懒预加载：仅在悬浮/聚焦按钮或打开面板时才预加载，不在首屏启动时无条件请求
      for (const ev of ["pointerenter", "focus"]) {
        on(fab, ev, () => {
          if (document.body?.classList?.contains?.("pre-auth")) return;
          if (Music.data.tracks.length && Music.data.current >= 0) {
            Music.prepareIndex(Music.data.current);
          }
        });
      }
      on($("#music-close"), "click", () => this.hide());

      on($("#music-play"), "click", () => Music.togglePlay());
      on($("#music-next"), "click", () => Music.next());
      on($("#music-prev"), "click", () => Music.prev());
      on($("#music-shuffle"), "click", () => Music.setShuffle(!Music.data.shuffle));
      on($("#music-loop"), "click", () => Music.cycleLoop());

      // 音量条：拖动走防抖落盘，松手立即刷盘
      const vol = $("#music-volume");
      if (vol) {
        vol.value = Music.data.muted
          ? (Music.data.volumeBeforeMute || 0.75)
          : (Music.data.volume ?? 0.75);
        on(vol, "input", (e) => Music.setVolume(e.target.value, { debounce: true }));
        on(vol, "change", () => Music.flushSave());
      }
      on($("#music-mute"), "click", () => Music.toggleMute());

      // 倍速 & 定时关闭
      const speedEl = $("#music-speed");
      if (speedEl) {
        if (speedEl.tagName === "SELECT") {
          on(speedEl, "change", (e) => Music.setPlaybackRate(e.target.value));
        } else {
          on(speedEl, "click", () => Music.cyclePlaybackRate());
        }
      }
      const sleepEl = $("#music-sleep");
      if (sleepEl) {
        if (sleepEl.tagName === "SELECT") {
          on(sleepEl, "change", (e) => Music.setSleepTimer(e.target.value));
        } else {
          on(sleepEl, "click", () => Music.cycleSleepTimer());
        }
      }

      // 进度条：防抖拖动 + 悬浮时间提示
      const progress = $("#music-progress");
      const progressWrap = $(".music-progress-wrap") || progress?.parentElement;
      const tip = $("#music-progress-tip");
      const showTipAt = (ratio, dur) => {
        if (!tip || !(dur > 0)) return;
        const r = clamp(ratio, 0, 1);
        tip.textContent = fmtTime(r * dur);
        setVar(tip, "--tip-x", (r * 100).toFixed(2) + "%");
        tip.hidden = false;
      };
      const getDur = () => {
        const d = Music.audio?.duration;
        return Number.isFinite(d) && d > 0 ? d : 0;
      };
      if (progress) {
        const startScrub = () => { this._scrubbing = true; this._pointerScrubbing = true; };
        const commitScrub = () => {
          if (!this._scrubbing && !this._pointerScrubbing) return;
          const dur = getDur();
          const val = Number(progress.value) || 0;
          this._scrubbing = false;
          this._pointerScrubbing = false;
          if (tip) tip.hidden = true;
          if (dur > 0) Music.seek((val / 1000) * dur);
        };
        on(progress, "pointerdown", startScrub);
        on(progress, "mousedown", startScrub);
        on(progress, "touchstart", startScrub, { passive: true });
        on(progress, "input", (e) => {
          const dur = getDur();
          if (!dur) return;
          const ratio = clamp((Number(e.target.value) || 0) / 1000, 0, 1);
          const pct = ratio * 100;
          setVar(progress, "--val", pct.toFixed(2));
          const curEl = $("#music-time-cur");
          if (curEl) curEl.textContent = fmtTime(ratio * dur);
          showTipAt(ratio, dur);
          if (this._pointerScrubbing) {
            this._scrubbing = true;
          } else {
            // 键盘方向键微调 range 时立即生效
            Music.seek(ratio * dur);
          }
        });
        on(progress, "change", commitScrub);
        on(window, "pointerup", () => { if (this._pointerScrubbing) commitScrub(); });
        on(window, "touchend", () => { if (this._pointerScrubbing) commitScrub(); });
      }
      if (progressWrap && tip) {
        on(progressWrap, "pointermove", (e) => {
          const dur = getDur();
          if (!dur) { tip.hidden = true; return; }
          const rect = (progress || progressWrap).getBoundingClientRect?.();
          if (!rect || !rect.width) return;
          showTipAt((e.clientX - rect.left) / rect.width, dur);
        });
        on(progressWrap, "pointerleave", () => {
          if (!this._pointerScrubbing) tip.hidden = true;
        });
      }

      // 封面出错回退
      const coverImg = $("#music-cover");
      on(coverImg, "error", () => {
        if (!coverImg) return;
        coverImg.hidden = true;
        coverImg.removeAttribute?.("src");
        toggleClass($("#music-panel"), "has-cover", false);
        toggleClass($(".music-stage"), "has-cover", false);
        setVar($(".music-stage"), "--music-cover-url", "none");
      });

      // 本地文件导入
      const fileInput = $("#music-file-input");
      on($("#music-add"), "click", () => fileInput?.click());
      on(fileInput, "change", async (e) => {
        const files = [...(e.target.files || [])];
        if (!files.length) return;
        toast(`正在导入 ${files.length} 个文件…`);
        const added = await Music.addFiles(files);
        if (added > 0) toast(`已导入 ${added} 首 🎵`);
        e.target.value = "";
      });

      // 播放列表导入 / 导出 / 筛选
      on($("#music-pl-import"), "click", () => {
        if (typeof document.createElement !== "function") return;
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = ".m3u,.m3u8,.pls,.aimppl,.aimppl4,.json";
        inp.multiple = true;
        inp.onchange = async () => {
          const files = [...(inp.files || [])];
          if (files.length) await Music.addFiles(files);
        };
        inp.click();
      });
      on($("#music-pl-export"), "click", () => {
        if (!Music.data.tracks.length) { toast("播放列表为空"); return; }
        const { text, exported, skippedLocal } = Music.exportPlaylistM3u8();
        if (!exported) { toast("仅本地上传的浏览器内音频无法导出为 M3U8"); return; }
        const ok = downloadText("xianran-playlist.m3u8", text, "application/vnd.apple.mpegurl;charset=utf-8");
        toast(ok
          ? `已导出 ${exported} 首播放列表` + (skippedLocal ? `（跳过 ${skippedLocal} 首本地音频）` : "")
          : "导出失败");
      });
      on($("#music-list-filter"), "input", (e) => {
        this._filterQuery = String(e.target.value || "").trim().toLowerCase();
        this.renderList({ force: true });
      });

      // 在线导入弹窗（单条 / 批量粘贴）
      this._initUrlDialog();

      // 歌词编辑弹窗 + 歌词工具栏
      this._initLyricDialogAndTools();

      on($("#music-clear"), "click", async () => {
        if (!Music.data.tracks.length) return;
        if (typeof window.confirm === "function" && !window.confirm(`确定清空 ${Music.data.tracks.length} 首歌曲？`)) return;
        await Music.clearAll();
      });

      // 播放列表交互：点击 / 操作 / 键盘 / 拖拽排序 / 悬浮预取
      this._initPlaylistEvents(panel);

      // 歌词舞台交互：点击跳转 / 手动滚动暂停 / 回到当前句
      this._initLyricStageEvents();

      // 页面可见性与退出前刷盘
      on(document, "visibilitychange", () => {
        if (document.hidden) this.stopVisualizer();
        else this.resumeVisualizerIfNeeded();
      });
      const flushAll = () => {
        Music.flushSave();
        Music._saveResume(true);
      };
      on(window, "pagehide", flushAll);
      on(window, "beforeunload", flushAll);

      // 监听主题属性变动刷新频谱主题色
      this._observeAccentColor();

      this.render();
      this.renderLyrics();
    },

    _initUrlDialog() {
      const dlgUrl = $("#dialog-music-url");
      const formUrl = dlgUrl?.querySelector?.("form");
      const tabSingle = $("#music-url-tab-single");
      const tabBatch = $("#music-url-tab-batch");
      const paneSingle = $("#music-url-pane-single");
      const paneBatch = $("#music-url-pane-batch");
      const singleUrlInput = $("#music-url-input") || formUrl?.querySelector?.('input[name="url"]');

      const setUrlMode = (mode) => {
        this._urlDialogMode = mode === "batch" ? "batch" : "single";
        const isBatch = this._urlDialogMode === "batch";
        toggleClass(tabSingle, "is-active", !isBatch);
        toggleClass(tabBatch, "is-active", isBatch);
        setAttr(tabSingle, "aria-selected", String(!isBatch));
        setAttr(tabBatch, "aria-selected", String(isBatch));
        if (paneSingle) paneSingle.hidden = isBatch;
        if (paneBatch) paneBatch.hidden = !isBatch;
        if (singleUrlInput) singleUrlInput.required = !isBatch;
      };
      on(tabSingle, "click", () => setUrlMode("single"));
      on(tabBatch, "click", () => setUrlMode("batch"));

      on($("#music-add-url"), "click", () => {
        if (!dlgUrl) return;
        formUrl?.reset?.();
        setUrlMode("single");
        openDialog(dlgUrl);
      });

      on(formUrl, "submit", (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        if (this._urlDialogMode === "batch") {
          const raw = (fd.get("batch") || "").toString();
          const entries = parseUrlBatch(raw);
          const valid = entries.filter((x) => !x.invalid);
          if (!valid.length) { toast("未识别到有效的 http(s) 音频直链"); return; }
          const imp = Music.addPlaylistEntries(valid);
          toast(imp.added
            ? `已批量添加 ${imp.added} 首` + (imp.duplicates ? `（跳过 ${imp.duplicates} 首重复）` : "")
            : "链接均已在播放列表中");
          closeDialog(dlgUrl);
          return;
        }
        const id = Music.addUrl({
          url: (fd.get("url") || "").toString().trim(),
          name: (fd.get("name") || "").toString().trim(),
          artists: (fd.get("artists") || "").toString().trim(),
          album: (fd.get("album") || "").toString().trim(),
          cover: (fd.get("cover") || "").toString().trim(),
          lrc: (fd.get("lrc") || "").toString(),
        });
        if (id) {
          toast("已添加到播放列表");
          closeDialog(dlgUrl);
        }
      });
    },

    _initLyricDialogAndTools() {
      const dlgLrc = $("#dialog-music-lrc");
      const formLrc = $("#form-music-lrc");
      const lrcFileInp = $("#music-lrc-file-input");
      const btnLrcFile = $("#music-lrc-from-file");
      const ta = formLrc?.querySelector?.("textarea[name=lrc]");
      const metaEl = $("#music-lrc-meta");
      const btnApplyOff = $("#music-lrc-apply-offset");
      const btnCopy = $("#music-lrc-copy");
      const btnClear = $("#music-lrc-clear");

      const updateLrcMeta = () => {
        if (!metaEl || !ta) return;
        const val = ta.value || "";
        if (!val.trim()) { metaEl.textContent = "空歌词（应用后将清空当前曲目歌词）"; return; }
        const parsed = parseLrc(val);
        if (!parsed.length) { metaEl.textContent = "未识别到歌词行"; return; }
        if (parsed[0].plain) {
          metaEl.textContent = `纯文本 ${parsed.length} 行（无时间轴，仅展示）`;
        } else {
          const transN = parsed.filter((l) => !!l.trans).length;
          metaEl.textContent = `已识别 ${parsed.length} 行带时间轴歌词` + (transN ? `（含 ${transN} 行双语译文）` : "");
        }
      };

      this._openLyricEditor = (trackId) => {
        const tr = Music.data.tracks.find((x) => x.id === trackId);
        if (!tr) return;
        if (!dlgLrc || !formLrc || !ta) {
          const inp = document.createElement?.("input");
          if (!inp) return;
          inp.type = "file"; inp.accept = ".lrc,text/plain";
          inp.onchange = async () => {
            const f = inp.files && inp.files[0];
            if (!f) return;
            try {
              const text = await readLrcFileText(f);
              await Music.setLyrics(trackId, text);
              const parsed = parseLrc(text);
              toast(parsed.length ? (parsed[0].plain ? `已绑定 ${parsed.length} 行（纯文本）` : `歌词已绑定（${parsed.length} 行）`) : "未能识别为歌词文本", 3000);
            } catch (err) { toast("读取失败：" + err.message); }
          };
          inp.click();
          return;
        }
        if (dlgLrc.dataset) dlgLrc.dataset.tid = trackId;
        const titleEl = $("#music-lrc-title");
        if (titleEl) titleEl.textContent = `编辑歌词 · ${tr.name}`;
        ta.value = tr.lrc || "";
        if (btnApplyOff) {
          const off = +tr.lrcOffsetMs || 0;
          btnApplyOff.hidden = !off;
          if (off) btnApplyOff.textContent = `写入当前偏移 (${fmtOffset(off)})`;
        }
        updateLrcMeta();
        openDialog(dlgLrc);
        raf(() => { try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {} });
      };

      on(ta, "input", updateLrcMeta);
      on(btnApplyOff, "click", () => {
        const tid = dlgLrc?.dataset?.tid;
        const tr = Music.data.tracks.find((x) => x.id === tid);
        if (!tr || !ta) return;
        const off = +tr.lrcOffsetMs || 0;
        if (!off) return;
        ta.value = shiftLrcText(ta.value, off);
        tr.lrcOffsetMs = 0;
        Music.save();
        btnApplyOff.hidden = true;
        updateLrcMeta();
        this.renderLyricControls();
        toast(`已将 ${fmtOffset(off)} 偏移写入时间戳并归零`);
      });
      on(btnCopy, "click", async () => {
        if (!ta?.value) { toast("没有可复制的内容"); return; }
        try {
          await window.navigator?.clipboard?.writeText?.(ta.value);
          toast("已复制歌词到剪贴板");
        } catch (_) {
          try { ta.select(); document.execCommand?.("copy"); toast("已复制歌词"); } catch (__) { toast("复制失败"); }
        }
      });
      on(btnClear, "click", () => {
        if (!ta) return;
        ta.value = "";
        updateLrcMeta();
        ta.focus?.();
      });

      function feedbackLrcBind(text) {
        const trimmed = String(text || "").trim();
        const parsed = parseLrc(text || "");
        if (!trimmed) toast("已清空歌词");
        else if (parsed.length > 0) {
          toast(parsed[0].plain
            ? `已绑定 ${parsed.length} 行（纯文本，无时间轴，仅展示）`
            : `歌词已绑定（${parsed.length} 行）`);
        } else toast("未能识别为歌词文本", 3000);
      }

      on(formLrc, "submit", (e) => {
        e.preventDefault();
        const tid = dlgLrc && dlgLrc.dataset.tid;
        if (!tid) return;
        const raw = (new FormData(formLrc).get("lrc") || "").toString();
        Music.setLyrics(tid, raw);
        feedbackLrcBind(raw);
        closeDialog(dlgLrc);
      });

      on(btnLrcFile, "click", () => lrcFileInp?.click());
      on(lrcFileInp, "change", async () => {
        const f = lrcFileInp.files && lrcFileInp.files[0];
        lrcFileInp.value = "";
        if (!f || !ta) return;
        try {
          const text = await readLrcFileText(f);
          ta.value = text;
          updateLrcMeta();
          toast("已从文件载入，可编辑后点「应用」");
        } catch (err) {
          toast("读取失败：" + err.message);
        }
      });

      // 歌词工具栏操作
      on($("#music-lyric-source"), "change", (event) => Music.selectLyricChannel(event.target.value));
      on($("#music-lyric-refresh"), "click", () => {
        const track = Music.currentTrack();
        if (track) Music.fetchLyrics(track, { force: true });
      });
      on($("#music-lyric-bilingual"), "click", () => Music.setShowTranslation(!Music.data.showTranslation));
      on($("#music-lyric-offset-minus"), "click", (e) => {
        const v = Music.adjustLyricOffset(e.shiftKey ? -100 : -500);
        toast(`歌词偏移：${fmtOffset(v)}`, 1200);
      });
      on($("#music-lyric-offset-plus"), "click", (e) => {
        const v = Music.adjustLyricOffset(e.shiftKey ? 100 : 500);
        toast(`歌词偏移：${fmtOffset(v)}`, 1200);
      });
      on($("#music-lyric-offset-val"), "click", () => {
        Music.resetLyricOffset();
        toast("歌词偏移已归零", 1200);
      });
      on($("#music-lyric-edit"), "click", () => {
        const t = Music.currentTrack();
        if (t) this._openLyricEditor(t.id);
      });
      on($("#music-lyric-export"), "click", () => {
        const t = Music.currentTrack();
        if (!t) return;
        const text = Music.exportLyrics(t);
        if (!text.trim()) { toast("当前曲目暂无可导出的歌词"); return; }
        const ok = downloadText(`${safeFileName(t.name)}.lrc`, text);
        toast(ok ? `已导出《${t.name}》歌词` : "导出失败");
      });
      on($("#music-lyric-toggle"), "click", () => {
        const drawer = $("#music-lyric-drawer");
        const btn = $("#music-lyric-toggle");
        if (!drawer || !btn) return;
        const open = drawer.hidden;
        drawer.hidden = !open;
        setAttr(btn, "aria-expanded", String(open));
        toggleClass(btn, "is-active", open);
      });
      on($("#music-stage-expand"), "click", () => {
        this._stageExpanded = !this._stageExpanded;
        toggleClass($("#music-panel"), "is-stage-expanded", this._stageExpanded);
        const btn = $("#music-stage-expand");
        if (btn) {
          setAttr(btn, "aria-pressed", String(this._stageExpanded));
          btn.textContent = this._stageExpanded ? "收起" : "展开";
        }
      });
    },

    _initPlaylistEvents(panel) {
      const list = $("#music-list");
      on(list, "click", async (e) => {
        const act = e.target.closest?.("button[data-act]");
        const item = e.target.closest?.(".music-track");
        if (!item) return;
        const id = item.dataset.tid;
        const idx = Music.data.tracks.findIndex((t) => t.id === id);
        if (act) {
          e.stopPropagation();
          const a = act.dataset.act;
          if (a === "del") { await Music.removeTrack(id); return; }
          if (a === "lrc") { this._openLyricEditor?.(id); return; }
          if (a === "retry") { Music.retryTrack(id); return; }
          if (a === "next") {
            if (Music.queueNext(id)) toast(`下一首播放「${Music.data.tracks[idx]?.name || ""}」`, 1800);
            return;
          }
          if (a === "up" && idx > 0) { Music.moveTrack(idx, idx - 1); return; }
          if (a === "down" && idx >= 0 && idx < Music.data.tracks.length - 1) { Music.moveTrack(idx, idx + 1); return; }
          return;
        }
        if (idx >= 0) Music.playIndex(idx);
      });

      // 歌单行键盘可达：Enter / Space 播放
      on(list, "keydown", (e) => {
        if (e.target.closest?.("button")) return;
        const item = e.target.closest?.(".music-track");
        if (!item) return;
        if (e.key === "Enter" || e.code === "Space" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          const idx = Music.data.tracks.findIndex((t) => t.id === item.dataset.tid);
          if (idx >= 0) Music.playIndex(idx);
        }
      });

      // 行内拖拽排序（与外部文件拖入严格隔离）
      const clearDropClasses = () => {
        for (const row of $$(".music-track", list)) {
          row.classList?.remove?.("is-dragging", "is-drag-over", "is-drag-over-after");
        }
      };
      on(list, "dragstart", (e) => {
        const item = e.target.closest?.(".music-track");
        if (!item || !item.dataset.tid) return;
        this._dragTrackId = item.dataset.tid;
        try {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(TRACK_DRAG_MIME, this._dragTrackId);
        } catch (_) {}
        item.classList?.add?.("is-dragging");
      });
      on(list, "dragover", (e) => {
        if (!this._dragTrackId) return;
        // 若是外部文件拖入，不拦截，交给面板文件拖拽导入处理
        const types = e.dataTransfer?.types ? [...e.dataTransfer.types] : [];
        if (types.includes("Files") && !types.includes(TRACK_DRAG_MIME)) return;
        e.preventDefault();
        e.stopPropagation();
        const item = e.target.closest?.(".music-track");
        clearDropClasses();
        const dragEl = list.querySelector?.(`.music-track[data-tid="${this._dragTrackId}"]`);
        dragEl?.classList?.add?.("is-dragging");
        if (!item || item.dataset.tid === this._dragTrackId) return;
        const rect = item.getBoundingClientRect?.();
        const after = rect ? e.clientY > rect.top + rect.height / 2 : false;
        item.classList?.add?.(after ? "is-drag-over-after" : "is-drag-over");
      });
      on(list, "drop", (e) => {
        if (!this._dragTrackId) return;
        const fromId = this._dragTrackId;
        this._dragTrackId = null;
        e.preventDefault();
        e.stopPropagation();
        const item = e.target.closest?.(".music-track");
        const after = item?.classList?.contains?.("is-drag-over-after");
        clearDropClasses();
        if (!item || item.dataset.tid === fromId) return;
        const fromIdx = Music.data.tracks.findIndex((t) => t.id === fromId);
        let toIdx = Music.data.tracks.findIndex((t) => t.id === item.dataset.tid);
        if (fromIdx < 0 || toIdx < 0) return;
        if (after && fromIdx > toIdx) toIdx++;
        if (!after && fromIdx < toIdx) toIdx--;
        Music.moveTrack(fromIdx, clamp(toIdx, 0, Music.data.tracks.length - 1));
      });
      on(list, "dragend", () => {
        this._dragTrackId = null;
        clearDropClasses();
      });

      // 悬浮预加载
      let hoverTimer;
      on(list, "pointerover", (event) => {
        clearTimeout(hoverTimer);
        if (event.pointerType !== "mouse" || event.target.closest?.("button")) return;
        const item = event.target.closest?.(".music-track");
        if (!item || item.contains?.(event.relatedTarget)) return;
        hoverTimer = unrefTimer(setTimeout(() => {
          const idx = Music.data.tracks.findIndex(track => track.id === item.dataset.tid);
          Music.prepareIndex(idx);
        }, 120));
      });
      on(list, "pointerleave", () => clearTimeout(hoverTimer));

      for (const event of ["pointerenter", "focus"]) {
        on($("#music-next"), event, () => Music.prepareIndex(Music._nextIndex()));
        on($("#music-prev"), event, () => {
          if (Music.data.tracks.length && (!Music.audio || Music.audio.currentTime <= 3)) {
            Music.prepareIndex((Music.data.current - 1 + Music.data.tracks.length) % Music.data.tracks.length);
          }
        });
      }

      // 面板外部文件拖拽导入（忽略内部曲目排序拖拽）
      on(panel, "dragover", (e) => {
        if (this._dragTrackId) return;
        const types = e.dataTransfer?.types ? [...e.dataTransfer.types] : [];
        if (types.length && !types.includes("Files")) return;
        e.preventDefault();
        panel.classList?.add?.("drag-in");
      });
      on(panel, "dragleave", (e) => {
        if (e.target === panel || !panel.contains?.(e.relatedTarget)) panel.classList?.remove?.("drag-in");
      });
      on(panel, "drop", async (e) => {
        if (this._dragTrackId) return;
        panel.classList?.remove?.("drag-in");
        const files = [...(e.dataTransfer?.files || [])];
        if (!files.length) return;
        e.preventDefault();
        const added = await Music.addFiles(files);
        if (added > 0) toast(`已添加 ${added} 首 🎵`);
      });
    },

    _initLyricStageEvents() {
      const box = $("#music-lyrics");
      const backBtn = $("#music-lyric-back");
      const pauseAutoScroll = () => {
        if (!Music._lrcLines.length || Music._lrcLines[0]?.plain) return;
        this._lyricUserScrolling = true;
        if (backBtn) backBtn.hidden = false;
        if (this._lyricScrollTimer) clearTimeout(this._lyricScrollTimer);
        this._lyricScrollTimer = unrefTimer(setTimeout(() => {
          this._lyricScrollTimer = null;
          this._lyricUserScrolling = false;
          if (backBtn) backBtn.hidden = true;
        }, LYRIC_MANUAL_SCROLL_MS));
      };
      on(box, "wheel", pauseAutoScroll, { passive: true });
      on(box, "touchstart", pauseAutoScroll, { passive: true });
      on(box, "scroll", () => {
        if (nowMs() < this._lyricAutoScrollUntil) return;
        pauseAutoScroll();
      }, { passive: true });

      on(backBtn, "click", () => {
        this._lyricUserScrolling = false;
        if (this._lyricScrollTimer) { clearTimeout(this._lyricScrollTimer); this._lyricScrollTimer = null; }
        backBtn.hidden = true;
        this._scrollLyricTo(this._activeLyricEl);
      });

      const seekToLine = (lineEl) => {
        if (!lineEl) return;
        const rawT = lineEl.dataset?.time ?? lineEl.dataset?.t;
        const t = Number(rawT);
        if (!Number.isFinite(t)) return;
        const track = Music.currentTrack();
        const offsetSec = (+track?.lrcOffsetMs || 0) / 1000;
        const target = Math.max(0, t + offsetSec);
        if (!Music.audio || !Music.audio.src || Music._playingTrackId !== track?.id) {
          Music.playIndex(Music.data.current, { resumeAt: target });
        } else {
          Music.seek(target);
        }
        this._lyricUserScrolling = false;
        if (backBtn) backBtn.hidden = true;
      };

      on(box, "click", (e) => {
        const btn = e.target.closest?.("[data-act=fetch-lyrics]");
        if (btn) {
          const t = Music.currentTrack();
          if (t) {
            if (t.lyricChannel === "manual" || t.lyricChannel === "saved") Music.selectLyricChannel("auto");
            else Music.fetchLyrics(t, { force: true });
          }
          return;
        }
        const lineEl = e.target.closest?.(".lyric-line[data-time]");
        if (lineEl) seekToLine(lineEl);
      });

      on(box, "keydown", (e) => {
        if (e.key !== "Enter" && e.code !== "Space" && e.key !== " ") return;
        const lineEl = e.target.closest?.(".lyric-line[data-time]");
        if (!lineEl) return;
        e.preventDefault();
        e.stopPropagation();
        seekToLine(lineEl);
      });
    },

    isVisible() {
      const p = $("#music-panel");
      return !!p && !p.hidden;
    },
    toggle() { this.isVisible() ? this.hide() : this.show(); },

    show() {
      const p = $("#music-panel");
      if (!p) return;
      this._prevFocus = document.activeElement || null;
      p.hidden = false;
      $("#music-fab")?.classList?.add?.("active");
      document.body?.classList?.add?.("music-open");
      emit("music:visibility", { open: true });
      this.render();
      this.renderLyrics();
      const track = Music.currentTrack();
      Music.prepareIndex(Music.data.current);
      this.loadLyricSources(track);
      if (track && !track.lrc) Music.fetchLyrics(track);
      if (track && !track.cover && track.kind === "lx") Music.fetchCover(track);
      this.startVisualizer();
      raf(() => { ($("#music-play") || $("#music-close"))?.focus?.({ preventScroll: true }); });
      try { window.PanelRouter?.set("music"); } catch (_) {}
    },

    hide() {
      const p = $("#music-panel");
      if (p) p.hidden = true;
      $("#music-fab")?.classList?.remove?.("active");
      document.body?.classList?.remove?.("music-open");
      emit("music:visibility", { open: false });
      this.stopVisualizer();
      const restore = this._prevFocus && this._prevFocus.isConnected ? this._prevFocus : $("#music-fab");
      this._prevFocus = null;
      try { restore?.focus?.({ preventScroll: true }); } catch (_) {}
      try { window.PanelRouter?.clearIf("music"); } catch (_) {}
    },

    render() {
      this.renderTransport();
      this.renderList();
      this.renderProgress();
      this.renderVolume();
      this.renderLyricControls();
      this.renderCover();
      this.renderSleep();
      Music._emitState();
    },

    renderCover() {
      const t = Music.currentTrack();
      const url = safeCoverUrl(t?.cover);
      const img = $("#music-cover");
      const panel = $("#music-panel");
      const stage = $(".music-stage");
      if (img) {
        if (url) {
          if (img.getAttribute?.("src") !== url) img.src = url;
          img.hidden = false;
        } else {
          img.hidden = true;
          img.removeAttribute?.("src");
        }
      }
      toggleClass(panel, "has-cover", !!url);
      toggleClass(stage, "has-cover", !!url);
      setVar(stage, "--music-cover-url", url ? cssUrl(url) : "none");
    },

    renderSleep() {
      const el = $("#music-sleep");
      if (!el) return;
      if (el.tagName === "SELECT") {
        el.value = Music._sleepMode === "track" ? "track" : "";
        return;
      }
      const active = !!Music._sleepMode;
      toggleClass(el, "is-active", active);
      setAttr(el, "aria-pressed", String(active));
      if (Music._sleepMode === "track") {
        el.textContent = "本曲后";
        setAttr(el, "data-tip", "本曲结束后暂停（点击取消）");
      } else if (Music._sleepMode === "timer") {
        const rem = Math.ceil(Music.getSleepRemainingMs() / 1000);
        el.textContent = fmtTime(rem);
        setAttr(el, "data-tip", `剩余 ${fmtTime(rem)} 自动暂停（点击切换）`);
      } else {
        el.textContent = "定时";
        setAttr(el, "data-tip", "定时关闭（15/30/45/60分钟/本曲结束）");
      }
    },

    renderTransport() {
      const t = Music.currentTrack();
      const audio = Music.audio;
      const playing = !!(audio && !audio.paused && audio.src);
      const loading = !!(Music._resolving || Music._buffering);

      toggleClass($("#music-fab"), "is-playing", playing && !Music._resolving);
      toggleClass($("#music-panel"), "is-playing", playing && !Music._resolving);

      const playBtn = $("#music-play");
      if (playBtn) {
        const label = Music._resolving ? "取消播放请求" : playing ? "暂停" : "播放";
        playBtn.innerHTML = playing || Music._resolving ? ICO_PAUSE : ICO_PLAY;
        toggleClass(playBtn, "is-loading", loading);
        setAttr(playBtn, "aria-label", label);
        setAttr(playBtn, "data-tip", label);
        setAttr(playBtn, "aria-busy", String(loading));
      }

      const titleEl = $("#music-title");
      if (titleEl) titleEl.textContent = t ? t.name : "— 没有歌曲 —";

      const metaEl = $("#music-meta");
      if (metaEl) {
        metaEl.textContent = t
          ? (t.kind === "lx"
            ? `${[t.artists, PLATFORM_LABELS[t.platform] || t.platform, Music._resolving ? "准备播放…" : Music._buffering ? "缓冲中…" : t.sourceName].filter(Boolean).join(" · ")}`
            : t.kind === "url"
              ? `${t.artists ? t.artists + " · " : ""}在线 URL · ${(t.mime || "").split("/")[1] || "流式"}`
              : `${fmtSize(t.size)} · ${(t.mime || "").split("/")[1] || "音频"}`)
          : "搜索在线曲库，或导入本地 / AIMP 播放列表";
      }

      toggleClass($("#music-shuffle"), "active", !!Music.data.shuffle);
      const lb = $("#music-loop");
      if (lb) {
        toggleClass(lb, "active", Music.data.loop !== "none");
        if (lb.dataset) lb.dataset.mode = Music.data.loop;
        lb.innerHTML = Music.data.loop === "one" ? ICO_LOOP_ONE : ICO_LOOP;
        const loopTip = { none: "关闭循环", all: "列表循环", one: "单曲循环" }[Music.data.loop];
        setAttr(lb, "aria-label", loopTip);
        setAttr(lb, "data-tip", loopTip);
      }

      const speedEl = $("#music-speed");
      if (speedEl) {
        const rate = Number(Music.data.playbackRate) || 1;
        if (speedEl.tagName === "SELECT") {
          speedEl.value = String(rate);
        } else {
          speedEl.textContent = fmtSpeed(rate);
          toggleClass(speedEl, "is-active", Math.abs(rate - 1) > 0.01);
          setAttr(speedEl, "aria-pressed", String(Math.abs(rate - 1) > 0.01));
          setAttr(speedEl, "data-tip", `播放倍速 ${fmtSpeed(rate)}（点击切换）`);
        }
      }
    },

    renderList({ force = false } = {}) {
      const list = $("#music-list");
      if (!list) return;
      const allTracks = Music.data.tracks;
      const audio = Music.audio;
      const playing = !!(audio && !audio.paused && audio.src);
      const countEl = $("#music-list-count");
      const filterWrap = $("#music-pl-filter-wrap");
      if (filterWrap) filterWrap.hidden = allTracks.length < 2 && !this._filterQuery;

      const q = this._filterQuery;
      const indexed = [];
      for (let i = 0; i < allTracks.length; i++) {
        const t = allTracks[i];
        if (q) {
          const hay = `${t.name || ""} ${t.artists || ""} ${t.album || ""}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        indexed.push({ t, i });
      }

      if (countEl) {
        countEl.textContent = allTracks.length
          ? (q ? `(${indexed.length}/${allTracks.length})` : `(${allTracks.length})`)
          : "";
      }

      const structSig = [
        q,
        indexed.map(({ t, i }) => {
          const fail = Music._failedTracks.has(t.id) ? "F" : "";
          const qIdx = Music._upNextQueue.indexOf(t.id);
          return `${i}:${t.id}:${t.name}:${t.artists || ""}:${Math.round(t.duration || 0)}:${t.lrc ? 1 : 0}:${t.cover || ""}:${fail}:${qIdx}`;
        }).join("|"),
      ].join("::");

      // 增量 patch：曲目列表结构未变时，仅更新当前激活行与播放动画，避免整棵 DOM 重建
      if (!force && structSig === this._listStructSig && indexed.length > 0 && typeof list.querySelectorAll === "function") {
        const curId = Music.currentTrack()?.id || null;
        const rows = $$(".music-track", list);
        if (rows.length === indexed.length) {
          for (let k = 0; k < rows.length; k++) {
            const row = rows[k];
            const isAct = row.dataset?.tid === curId;
            const isPlay = isAct && playing;
            toggleClass(row, "active", isAct);
            toggleClass(row, "is-playing", isPlay);
            const numEl = row.querySelector?.(".mt-num");
            if (numEl) {
              const wantHtml = isAct ? EQ_HTML : String(indexed[k].i + 1);
              if (numEl.innerHTML !== wantHtml) numEl.innerHTML = wantHtml;
            }
          }
          return;
        }
      }
      this._listStructSig = structSig;

      if (!allTracks.length) {
        list.innerHTML = `<li class="music-empty">
          点 <b>搜索</b> 用 GD 音乐台 / 洛雪音源搜歌，或导入 AIMP / M3U 播放列表；<br>
          也可以 <b>+</b> 本地文件、<b>链接</b> 直链，或直接拖进来。<br>
          <small>支持 mp3 · flac · aimppl · m3u · pls · lrc</small>
        </li>`;
        return;
      }
      if (!indexed.length) {
        list.innerHTML = `<li class="music-empty">没有匹配「${escapeHtml(q)}」的歌曲</li>`;
        return;
      }

      const canReorder = !q && allTracks.length > 1;
      list.innerHTML = indexed.map(({ t, i }) => {
        const active = i === Music.data.current;
        const failed = Music._failedTracks.get(t.id);
        const queued = Music._upNextQueue.includes(t.id);
        const isUrl = t.kind === "url";
        const isLx = t.kind === "lx";
        const plat = PLATFORM_LABELS[t.platform] || "";
        const sizeLabel = isLx ? (plat || "音源") : isUrl ? "在线" : fmtSize(t.size);
        const subBits = [
          failed ? `播放失败 · ${failed.reason || "点此重试"}` : "",
          queued ? "下一首" : "",
          sizeLabel,
          t.artists,
          t.duration ? fmtTime(t.duration) : "",
          t.lrc ? "歌词" : "",
        ].filter(Boolean);
        const cover = safeCoverUrl(t.cover);
        const coverHtml = cover ? `<img class="mt-cover" src="${escapeHtml(cover)}" alt="" loading="lazy" />` : "";
        const dragHtml = canReorder ? `<span class="mt-drag" aria-hidden="true" title="拖拽排序">${ICO_GRIP}</span>` : "";
        const moveBtns = canReorder
          ? `<button type="button" data-act="up" title="上移" aria-label="上移"${i === 0 ? " disabled" : ""}>${ICO_UP}</button>`
            + `<button type="button" data-act="down" title="下移" aria-label="下移"${i === allTracks.length - 1 ? " disabled" : ""}>${ICO_DOWN}</button>`
          : "";
        const retryBtn = failed
          ? `<button type="button" data-act="retry" title="重试播放" aria-label="重试播放">${ICO_RETRY}</button>`
          : "";
        return `<li class="music-track${active ? " active" : ""}${active && playing ? " is-playing" : ""}${failed ? " is-failed" : ""}" data-tid="${escapeHtml(t.id)}" tabindex="0"${canReorder ? ' draggable="true"' : ""}>
          ${dragHtml}
          <div class="mt-num">${active ? EQ_HTML : (i + 1)}</div>
          ${coverHtml}
          <div class="mt-main">
            <div class="mt-name">${isUrl || isLx ? ICO_LINK + " " : ""}${escapeHtml(t.name)}</div>
            <div class="mt-sub">${subBits.map((s) => escapeHtml(s)).join(" · ")}</div>
          </div>
          <div class="mt-actions">
            ${retryBtn}
            <button type="button" data-act="next" title="下一首播放" aria-label="下一首播放">${ICO_NEXT_UP}</button>
            ${moveBtns}
            <button type="button" data-act="lrc" title="绑定歌词（粘贴 LRC 文本或 .lrc 文件）" aria-label="绑定歌词">${ICO_LRC}</button>
            <button type="button" data-act="del" title="移除" aria-label="移除">${ICO_DEL}</button>
          </div>
        </li>`;
      }).join("");
    },

    async loadLyricSources(track) {
      if (!track) return;
      if (this._lyricSourcesTrack !== track.id) {
        this._lyricSources = LYRIC_CHANNELS;
        this._lyricSourcesTrack = track.id;
        this.renderLyricControls();
      }
      try {
        const response = await fetch("/api/music/lyric/sources?" + Music._lxQuery(track));
        const body = await response.json();
        if (response.ok && body.ok && Array.isArray(body.items) && Music.isCurrent(track)) {
          this._lyricSources = body.items;
          this.renderLyricControls();
        }
      } catch (_) {}
    },

    renderLyricControls() {
      const track = Music.currentTrack();
      const select = $("#music-lyric-source");
      const refresh = $("#music-lyric-refresh");
      const status = $("#music-lyric-status");
      const channelId = track?.lyricChannel || (track?.lrc || track?.lrcUrl ? "saved" : "auto");
      const channels = [...(this._lyricSources || LYRIC_CHANNELS)];
      for (const [id, version] of Object.entries(track?.lyricVersions || {})) {
        if (!channels.some(c => c.id === id)) channels.push({ id, name: version.sourceName || "已保存歌词" });
      }
      if (!channels.some(c => c.id === channelId)) channels.push({ id: channelId, name: "已保存歌词" });
      if (select) {
        const markup = channels.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join("");
        if (select.innerHTML !== markup) select.innerHTML = markup;
        select.value = channelId;
        select.disabled = !track;
      }
      Music._lyricLoading = !!track && Music._lyricRequests.has(`${track.id}:${channelId}`);
      if (refresh) refresh.disabled = !track || Music._lyricLoading || channelId === "manual" || channelId === "saved";
      if (status) {
        status.textContent = !track ? "获取后自动保存，可切换渠道"
          : Music._lyricLoading ? "正在获取歌词…"
          : Music._lyricError || (track.lrc ? `已保存 · ${track.lrcSourceName || "歌词"}` : "获取后自动保存，可切换渠道");
      }

      // 双语开关 / 偏移控件 / 编辑导出按钮
      const biBtn = $("#music-lyric-bilingual");
      if (biBtn) {
        const onBi = Music.data.showTranslation !== false;
        setAttr(biBtn, "aria-pressed", String(onBi));
        toggleClass(biBtn, "is-active", onBi);
      }
      const offMs = +track?.lrcOffsetMs || 0;
      const offVal = $("#music-lyric-offset-val");
      const offMinus = $("#music-lyric-offset-minus");
      const offPlus = $("#music-lyric-offset-plus");
      if (offVal) {
        offVal.textContent = fmtOffset(offMs);
        offVal.disabled = !track;
        toggleClass(offVal, "is-nonzero", offMs !== 0);
        if (offVal.dataset) offVal.dataset.nonzero = offMs !== 0 ? "1" : "0";
      }
      if (offMinus) offMinus.disabled = !track;
      if (offPlus) offPlus.disabled = !track;
      const editBtn = $("#music-lyric-edit");
      if (editBtn) editBtn.disabled = !track;
      const expBtn = $("#music-lyric-export");
      if (expBtn) expBtn.disabled = !track || (!track.lrc && !Music._lrcLines.length);
    },

    renderVolume() {
      const muted = Music.isMuted();
      const vol = $("#music-volume");
      const btn = $("#music-mute");
      const shown = muted
        ? (Music.data.volumeBeforeMute || 0.75)
        : (Music.data.volume ?? 0.75);
      const pct = muted ? 0 : clamp((Music.data.volume ?? 0.75) * 100, 0, 100);
      if (vol) {
        vol.value = shown;
        // 匹配 styles/music-player.css 的 calc(var(--vol-val, 75) * 1%)
        setVar(vol, "--vol-val", muted ? "0" : pct.toFixed(2));
        setAttr(vol, "aria-label", muted ? "音量（已静音）" : "音量");
      }
      toggleClass($(".music-volume-wrap"), "is-muted", muted);
      if (!btn) return;
      btn.innerHTML = muted ? ICO_MUTE : ICO_VOL;
      setAttr(btn, "aria-label", muted ? "取消静音" : "静音");
      setAttr(btn, "data-tip", muted ? "取消静音" : "静音");
      setAttr(btn, "aria-pressed", muted ? "true" : "false");
    },

    renderProgress({ force = false } = {}) {
      const a = Music.audio;
      const bar = $("#music-progress");
      const cur = $("#music-time-cur");
      const durEl = $("#music-time-dur");
      if (!bar && !cur && !durEl) return;
      const dur = a && Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
      if (!dur) {
        if (!this._scrubbing || force) {
          if (bar) {
            bar.value = 0;
            setVar(bar, "--val", "0");
            setVar(bar, "--buf", "0");
          }
          if (cur) cur.textContent = "00:00";
        }
        const trackDur = Number(Music.currentTrack()?.duration) || 0;
        if (durEl) durEl.textContent = trackDur > 0 ? fmtTime(trackDur) : "00:00";
        return;
      }
      const bufPct = bufferedPercent(a, dur);
      if (bar) setVar(bar, "--buf", bufPct.toFixed(2));
      if (this._scrubbing && !force) return;
      const ct = clamp(Number.isFinite(a.currentTime) ? a.currentTime : 0, 0, dur);
      const pct = (ct / dur) * 100;
      if (bar) {
        bar.value = Math.round((ct / dur) * 1000);
        // 匹配 styles.css / styles/music-player.css 的 calc(var(--val, 0) * 1%)
        setVar(bar, "--val", pct.toFixed(2));
      }
      if (cur) cur.textContent = fmtTime(ct);
      if (durEl) durEl.textContent = fmtTime(dur);
    },

    renderLyrics() {
      const box = $("#music-lyrics");
      if (!box) return;
      this.renderLyricControls();
      const track = Music.currentTrack();
      const lines = Music._lrcLines = parseLrc(track?.lrc || "", track?.tlyric || "");
      Music._lastLrcIdx = -1;
      this._activeLyricEl = null;
      this._lyricUserScrolling = false;
      const backBtn = $("#music-lyric-back");
      if (backBtn) backBtn.hidden = true;
      toggleClass(box, "hide-trans", Music.data.showTranslation === false);

      if (!lines.length) {
        toggleClass(box, "has-timed", false);
        emit("music:lyric", { text: "", trans: "", idx: -1, time: 0, line: null });
        if (Music._lyricLoading) {
          box.innerHTML = `<div class="lyric-empty" role="status"><p>正在获取平台歌词…</p></div>`;
          return;
        }
        box.innerHTML = track
          ? `<div class="lyric-empty">
              <p>暂无歌词</p>
              <button type="button" class="chip" data-act="fetch-lyrics">重新获取歌词</button>
              <span class="lyric-empty-alt">或点列表里的「歌词」粘贴 LRC</span>
            </div>`
          : `<div class="lyric-empty"><p>导入歌曲后，这里将显示歌词</p></div>`;
        return;
      }
      if (lines[0].plain) {
        toggleClass(box, "has-timed", false);
        box.innerHTML = lines.map((l, i) => `<div class="lyric-line lyric-plain-line" data-idx="${i}">${escapeHtml(l.text)}</div>`).join("")
          + `<div class="lyric-plain-hint">纯文本歌词（无 [分:秒] 时间轴），仅展示，不与播放同步</div>`;
        return;
      }
      toggleClass(box, "has-timed", true);
      box.innerHTML = lines.map((l, i) => {
        const transHtml = l.trans ? `<span class="lyric-trans">${escapeHtml(l.trans)}</span>` : "";
        const tAttr = l.t.toFixed(3);
        return `<div class="lyric-line is-seekable" data-idx="${i}" data-time="${tAttr}" data-t="${tAttr}" tabindex="0" role="button"><span class="lyric-orig">${escapeHtml(l.text)}</span>${transHtml}</div>`;
      }).join("");
      Music._updateLyric();
    },

    _scrollLyricTo(el) {
      const box = $("#music-lyrics");
      if (!box || !el || typeof box.scrollTo !== "function") return;
      const offset = el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2;
      this._lyricAutoScrollUntil = nowMs() + 500;
      try {
        box.scrollTo({ top: Math.max(0, offset), behavior: prefersReducedMotion() ? "auto" : "smooth" });
      } catch (_) {}
    },

    highlightLyric(idx) {
      const box = $("#music-lyrics");
      const line = idx >= 0 ? Music._lrcLines[idx] : null;
      emit("music:lyric", {
        text: line?.text || "",
        trans: line?.trans || "",
        idx,
        time: line?.t || 0,
        line: line || null,
      });
      if (!box) return;
      // O(1) 仅切换前/后两个节点，不扫描整棵歌词 DOM
      this._activeLyricEl?.classList?.remove?.("active");
      this._activeLyricEl = null;
      if (idx < 0) return;
      const el = box.querySelector?.(`.lyric-line[data-idx="${idx}"]`);
      if (el) {
        el.classList?.add?.("active");
        this._activeLyricEl = el;
        if (!this._lyricUserScrolling) this._scrollLyricTo(el);
      }
    },

    // ===================== 频谱可视化（40 柱对数 + 峰值帽 + 节能） =====================
    _readAccentRgb() {
      try {
        if (typeof window.getComputedStyle !== "function" || !document.documentElement) return "255,143,171";
        const val = window.getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb");
        return (val || "255,143,171").trim() || "255,143,171";
      } catch (_) {
        return "255,143,171";
      }
    },

    _observeAccentColor() {
      this._vizAccentRgb = this._readAccentRgb();
      if (this._vizAccentObs || typeof window.MutationObserver !== "function" || !document.documentElement) return;
      try {
        this._vizAccentObs = new window.MutationObserver(() => {
          const next = this._readAccentRgb();
          if (next !== this._vizAccentRgb) {
            this._vizAccentRgb = next;
            this._vizGrad = null;
            this._vizGradKey = "";
          }
        });
        this._vizAccentObs.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["data-theme", "data-visual-theme", "style", "class"],
        });
      } catch (_) {}
    },

    resumeVisualizerIfNeeded() {
      if (this.vizRaf || !this.isVisible() || document.hidden) return;
      const playing = !!(Music.audio && !Music.audio.paused && Music.audio.src);
      if (playing) this.startVisualizer();
    },

    startVisualizer() {
      this.stopVisualizer();
      if (document.hidden || !this.isVisible()) return;
      const cvs = $("#music-visualizer");
      if (!cvs || typeof cvs.getContext !== "function") return;
      const ctx2d = cvs.getContext("2d");
      if (!ctx2d) return;

      this._vizAccentRgb = this._readAccentRgb();
      if (!this._vizPeaks || this._vizPeaks.length !== VIZ_BARS) this._vizPeaks = new Float32Array(VIZ_BARS);
      if (!this._vizSmoothed || this._vizSmoothed.length !== VIZ_BARS) this._vizSmoothed = new Float32Array(VIZ_BARS);
      this._vizPauseAt = 0;

      const resize = () => {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.floor((cvs.clientWidth || 320) * dpr));
        const h = Math.max(1, Math.floor((cvs.clientHeight || 180) * dpr));
        if (cvs.width !== w || cvs.height !== h) {
          cvs.width = w;
          cvs.height = h;
          this._vizGrad = null;
          this._vizGradKey = "";
        }
      };
      resize();
      if (typeof window.ResizeObserver === "function") {
        this._vizRO = new window.ResizeObserver(resize);
        this._vizRO.observe(cvs);
      }

      const getGrad = (h) => {
        const key = `${h}:${this._vizAccentRgb}`;
        if (!this._vizGrad || this._vizGradKey !== key) {
          const g = ctx2d.createLinearGradient(0, h, 0, 0);
          g.addColorStop(0, `rgba(${this._vizAccentRgb}, 0.22)`);
          g.addColorStop(0.6, `rgba(${this._vizAccentRgb}, 0.65)`);
          g.addColorStop(1, `rgba(${this._vizAccentRgb}, 0.96)`);
          this._vizGrad = g;
          this._vizGradKey = key;
        }
        return this._vizGrad;
      };

      const reduced = prefersReducedMotion();

      const draw = () => {
        if (document.hidden || !this.isVisible()) {
          this.stopVisualizer();
          return;
        }
        const playing = !!(Music.audio && !Music.audio.paused && Music.audio.src);
        const now = nowMs();
        if (playing) {
          this._vizPauseAt = 0;
        } else if (!this._vizPauseAt) {
          this._vizPauseAt = now;
        }

        const w = cvs.width, h = cvs.height;
        const dpr = window.devicePixelRatio || 1;
        ctx2d.clearRect(0, 0, w, h);

        const canAnalyze = !!(Music._visualizerCanAnalyze && Music._analyser && Music._dataArr);
        if (canAnalyze) {
          if (playing) Music._analyser.getByteFrequencyData(Music._dataArr);
          const bins = Music._dataArr.length;
          const gap = 2.5 * dpr;
          const barW = Math.max(2 * dpr, (w - gap * (VIZ_BARS - 1)) / VIZ_BARS);
          const grad = getGrad(h);
          const peakH = 2.5 * dpr;

          for (let i = 0; i < VIZ_BARS; i++) {
            // 对数频段映射（人耳听觉分布，低频细节更细腻，高频更均衡）
            const startBin = Math.floor(Math.pow(bins, i / VIZ_BARS)) - 1;
            const endBin = Math.max(startBin + 1, Math.floor(Math.pow(bins, (i + 1) / VIZ_BARS)));
            let target = 0;
            if (playing) {
              let sum = 0, cnt = 0;
              for (let b = Math.max(0, startBin); b < Math.min(bins, endBin); b++) {
                sum += Music._dataArr[b] || 0;
                cnt++;
              }
              target = cnt ? (sum / cnt) / 255 : 0;
            }
            const cur = this._vizSmoothed[i] + (target - this._vizSmoothed[i]) * (playing ? 0.35 : 0.18);
            this._vizSmoothed[i] = cur < 0.004 ? 0 : cur;
            this._vizPeaks[i] = cur > this._vizPeaks[i]
              ? cur
              : Math.max(0, this._vizPeaks[i] - (playing ? 0.012 : 0.025));

            const bh = Math.max(this._vizSmoothed[i] * h * 0.88, 2 * dpr);
            const x = i * (barW + gap);
            const y = h - bh;
            const r = Math.min(barW / 2, 3.5 * dpr);

            ctx2d.fillStyle = grad;
            ctx2d.beginPath();
            ctx2d.moveTo(x + r, y);
            ctx2d.arcTo(x + barW, y, x + barW, y + bh, r);
            ctx2d.lineTo(x + barW, h);
            ctx2d.lineTo(x, h);
            ctx2d.lineTo(x, y + r);
            ctx2d.arcTo(x, y, x + r, y, r);
            ctx2d.closePath();
            ctx2d.fill();

            if (this._vizPeaks[i] > 0.02) {
              const py = Math.max(peakH, h - this._vizPeaks[i] * h * 0.88 - peakH - 2 * dpr);
              ctx2d.fillStyle = `rgba(${this._vizAccentRgb}, 0.85)`;
              ctx2d.fillRect(x, py, barW, peakH);
            }
          }
        } else {
          // 跨域音频未接入 Web Audio 或空闲：绘制柔和律动波浪
          const fade = playing ? 1 : clamp(1 - (now - this._vizPauseAt) / VIZ_TAIL_MS, 0, 1);
          const t = now / 1000;
          const amp = (playing ? 0.14 : 0.03 + 0.11 * fade) * h;
          const baseY = h * 0.78;
          for (let layer = 0; layer < 2; layer++) {
            ctx2d.beginPath();
            ctx2d.moveTo(0, h);
            const freq = layer === 0 ? 2.4 : 3.7;
            const speed = layer === 0 ? 1.8 : -1.3;
            const phase = layer * 1.4;
            for (let x = 0; x <= w; x += Math.max(4, Math.floor(w / 48))) {
              const nx = x / w;
              const env = Math.sin(nx * Math.PI);
              const y = baseY - Math.sin(nx * Math.PI * freq + t * speed + phase) * amp * env;
              ctx2d.lineTo(x, y);
            }
            ctx2d.lineTo(w, h);
            ctx2d.closePath();
            ctx2d.fillStyle = `rgba(${this._vizAccentRgb}, ${layer === 0 ? 0.16 : 0.10})`;
            ctx2d.fill();
          }
        }

        // 节能停止条件：减弱动态偏好，或暂停超过 400ms 尾帧已自然落底
        if (reduced || (!playing && now - this._vizPauseAt >= VIZ_TAIL_MS)) {
          this.vizRaf = null;
          return;
        }
        this.vizRaf = raf(draw);
      };

      this.vizRaf = raf(draw);
    },

    stopVisualizer() {
      if (this.vizRaf) { caf(this.vizRaf); this.vizRaf = null; }
      if (this._vizRO) { try { this._vizRO.disconnect(); } catch (_) {} this._vizRO = null; }
    },
  };

  // ===================== 全局快捷键处理（导出便于测试） =====================
  function handleGlobalKeydown(e) {
    if (document.body?.classList?.contains?.("pre-auth")) return;
    if (document.querySelector?.("dialog[open]")) return;

    const el = document.activeElement;
    const tag = el?.tagName;
    const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!el?.isContentEditable;
    const role = el?.getAttribute?.("role");

    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "m" || e.key === "M")) {
      e.preventDefault();
      MusicUI.toggle();
      return;
    }
    if (!MusicUI.isVisible()) return;
    if (e.key === "Escape" && !inInput) {
      e.preventDefault();
      MusicUI.hide();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || inInput) return;

    const isSpace = e.code === "Space" || e.key === " ";
    if (isSpace) {
      if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY" || role === "button") return;
      e.preventDefault();
      Music.togglePlay();
      return;
    }

    const key = String(e.key || "");
    const lower = key.toLowerCase();
    const isRange = (tag === "INPUT" && el?.type === "range") || role === "slider";
    const inScrollable = !!el?.closest?.(".music-lyrics, .music-list");

    if (lower === "k") { e.preventDefault(); Music.togglePlay(); return; }
    if (key === "ArrowLeft" || key === "ArrowRight") {
      if (isRange || !Music.audio) return;
      e.preventDefault();
      const delta = (e.shiftKey ? 15 : 5) * (key === "ArrowRight" ? 1 : -1);
      Music.seek((Music.audio.currentTime || 0) + delta);
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      if (isRange || tag === "SELECT" || inScrollable) return;
      e.preventDefault();
      const base = Music.isMuted() ? 0 : (Music.data.volume ?? 0.75);
      const delta = key === "ArrowUp" ? 0.05 : -0.05;
      Music.setVolume(Math.round((base + delta) * 100) / 100, { debounce: true });
      return;
    }
    if (lower === "n") { e.preventDefault(); Music.next(); return; }
    if (lower === "p") { e.preventDefault(); Music.prev(); return; }
    if (lower === "m") { e.preventDefault(); Music.toggleMute(); return; }
    if (lower === "l") { e.preventDefault(); Music.cycleLoop(); return; }
    if (lower === "s") { e.preventDefault(); Music.setShuffle(!Music.data.shuffle); }
  }
  MusicUI._handleKeydown = handleGlobalKeydown;

  window.addEventListener("DOMContentLoaded", async () => {
    if (window.SakuraRemote && window.SakuraRemote.ready) await window.SakuraRemote.ready;
    Music.load();
    MusicUI.init();
    window.addEventListener("keydown", handleGlobalKeydown);
  });

  window.Music = Music;
  window.MusicUI = MusicUI;
})();
