/* 闲然导航 · 音乐播放器
 *  - 导入本地音频文件（mp3 / m4a / flac / wav / ogg）到服务端 media/music
 *  - 播放列表、随机、单曲/列表循环、进度/音量
 *  - LRC 歌词解析 + 同步滚动 + 逐行高亮
 *  - Web Audio API 频谱可视化（AnalyserNode -> canvas 柔和光带）
 *  - 数据：元信息经 sakura-remote 进入 SQLite，旧 IndexedDB 曲目仅用于迁移/兼容
 */
(function () {
  "use strict";

  const META_KEY = "sakura_nav_music_v1";
  const PLAYBACK_TIMEOUT_MS = 22000;
  const MEDIA_START_TIMEOUT_MS = 4500;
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
  const toast = (m, ms) => window.toast ? window.toast(m, ms) : console.log(m);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const uid = () => "t_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
  const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  function serverStorageRequired() {
    const remote = window.SakuraRemote;
    return !!(
      remote &&
      typeof remote.isRequired === "function" &&
      remote.isRequired()
    );
  }
  function lyricFileUrls(track) {
    return [...new Set([track.lrcUrl, ...Object.values(track.lyricVersions || {}).map(version => version.lrcUrl)].filter(Boolean))];
  }

  // ===================== IndexedDB =====================
  // 共享实现见 idb.js 中的 window.NavIDB.music
  const IDB = (window.NavIDB && window.NavIDB.music) || {
    put: async () => { throw new Error("IndexedDB 不可用"); },
    get: async () => null,
    del: async () => {},
    clear: async () => {},
  };

  // ===================== LRC 解析 =====================
  /** 统一全角符号、去 BOM、部分客户端把整包 JSON 存成 .lrc */
  function preprocessLrcText(text) {
    let s = String(text || "").replace(/^\uFEFF/, "");
    const tr = s.trim();
    if (tr.startsWith("{")) {
      try {
        const j = JSON.parse(tr);
        if (typeof j.lyric === "string") s = j.lyric;
        else if (typeof j.lrc === "string") s = j.lrc;
        else if (j.data && typeof j.data.lyric === "string") s = j.data.lyric;
        else if (j.result && typeof j.result.lyric === "string") s = j.result.lyric;
      } catch (_) { /* 非 JSON，保持原样 */ }
    }
    s = s.replace(/［/g, "[").replace(/］/g, "]");
    s = s.replace(/(\[\d{1,3})[：](\d{1,2})/g, "$1:$2");
    return s;
  }

  /** 从 [mm:ss] / [mm:ss.xx] / [mm:ss:xx] 算秒；fraction 多为百分秒或毫秒 */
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

  /**
   * 两段 [mm:ss.xx]（允许标签内空格）；三段 [mm:ss:xx] 需先匹配，否则 [00:12:50] 会被误拆成 mm+ss+小数
   */
  const TAG_RE_2 = /\[\s*(\d{1,3})\s*:\s*(\d{1,2})\s*(?:[.:]\s*(\d{1,3}))?\s*\]/g;
  const TAG_RE_3 = /\[\s*(\d{1,3})\s*:\s*(\d{1,2})\s*:\s*(\d{1,3})\s*\]/g;

  /** 仅含 [mm:ss] 时间轴的标准 LRC */
  function parseLrcTimed(text) {
    const src = preprocessLrcText(text);
    if (!src) return [];
    const lines = [];
    for (const raw of src.split(/\r\n|\n|\r/)) {
      const line = raw.trim();
      if (!line) continue;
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

      if (!stamps.length) continue;

      let txt = line.slice(lastEnd).trim();
      txt = txt.replace(/<[\d:.,\s]+>/g, "").trim();
      if (stamps.length && txt) {
        for (const t of stamps) lines.push({ t, text: txt });
      }
    }
    lines.sort((a, b) => a.t - b.t);
    return lines;
  }

  /** 网易云等导出的「假 .lrc」：只有逐行歌词，无时间标签 */
  function extractPlainLyricLines(text) {
    const src = preprocessLrcText(text);
    if (!src) return [];
    return src.split(/\r\n|\n|\r/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  }

  /**
   * 优先解析带时间轴的 LRC；否则退化为纯文本逐行展示（不与播放进度同步）
   */
  function parseLrc(text) {
    const timed = parseLrcTimed(text);
    if (timed.length) return timed;
    const plain = extractPlainLyricLines(text);
    if (!plain.length) return [];
    return plain.map((line) => ({ t: 0, text: line, plain: true }));
  }

  /**
   * 读取 .lrc 文本：网易云/本地下载常为 GBK；Windows 记事本另存可能是 UTF-16 LE
   * 用 UTF-8 直接读会导致乱码，时间轴匹配失败 → 界面仍显示「暂无歌词」
   */
  async function readLrcFileText(file) {
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    if (!u8.length) return "";

    const decode = (enc) => {
      try {
        return new TextDecoder(enc, { fatal: false }).decode(u8);
      } catch (_) {
        return "";
      }
    };

    const score = (text) => parseLrc(text).length;

    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
      const t = decode("utf-16le");
      if (score(t) > 0) return t;
    }
    if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) {
      const t = decode("utf-16be");
      if (score(t) > 0) return t;
    }

    let best = decode("utf-8");
    let bestN = score(best);
    for (const enc of ["gb18030", "gbk"]) {
      const t = decode(enc);
      const n = score(t);
      if (n > bestN) {
        best = t;
        bestN = n;
      }
    }
    return best;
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

  // ===================== 数据层 =====================
  const Music = {
    data: {
      tracks: [],        // [{id, kind:'file'|'url', name, size?, mime?, duration?, lrc, url?}]
      current: -1,
      shuffle: false,
      loop: "all",       // none | all | one
      quality: "320k",
      volume: 0.75,
      muted: false,
      volumeBeforeMute: 0.75,
    },
    audio: null,
    _ctx: null, _analyser: null, _srcNode: null, _dataArr: null,
    _vizRaf: null,
    _blobUrl: null,
    _lrcLines: [],
    _lastLrcIdx: -1,
    _resolving: false,
    _playController: null,
    _playPromise: null,
    _playingTrackId: null,
    _mediaTrackId: null,
    _playRetryCount: 0,
    _playbackCache: new Map(),
    _urlRequests: new Map(),
    _preparedPlayback: new Map(),
    _preparationFailures: new Map(),
    _prefetchKey: null,
    _nextTrackId: null,
    _audioSources: new WeakMap(),
    _lyricLoading: false,
    _lyricRequests: new Map(),
    _lyricError: "",

    load() {
      try {
        const raw = localStorage.getItem(META_KEY);
        if (!raw) return;
        const o = JSON.parse(raw);
        Object.assign(this.data, o);
        if (this.data.quality == null) this.data.quality = "320k";
        if (this.data.volume == null) this.data.volume = 0.75;
        if (this.data.volumeBeforeMute == null) {
          this.data.volumeBeforeMute = this.data.volume > 0 ? this.data.volume : 0.75;
        }
        if (typeof this.data.muted !== "boolean") this.data.muted = this.data.volume === 0;
        // Retire transcription configuration while retaining saved lyrics.
        for (const key of Object.keys(this.data)) {
          if (key.startsWith("caption")) delete this.data[key];
        }
        delete this.data.customSources;
        for (const track of this.data.tracks) {
          track.lyricVersions ||= {};
          const legacy = !track.lyricChannel;
          track.lyricChannel ||= track.lrc || track.lrcUrl ? "saved" : "auto";
          if (legacy && track.lrc && !track.lyricVersions[track.lyricChannel]?.lrc) {
            track.lyricVersions[track.lyricChannel] = {
              lrc: track.lrc, sourceId: track.lrcSource || "saved",
              sourceName: track.lrcSourceName || "已保存歌词", lrcUrl: track.lrcUrl,
            };
          }
        }
        this._lrcLines = parseLrc(this.currentTrack()?.lrc || "");
        this._lastLrcIdx = -1;
      } catch (_) {}
    },
    save() { localStorage.setItem(META_KEY, JSON.stringify(this.data)); },

    ensureAudio() {
      if (this.audio) return this.audio;
      this.audio = this._createAudio();
      return this.audio;
    },

    _createAudio() {
      const a = new Audio();
      a.preload = "metadata";
      a.volume = this.data.muted ? 0 : (this.data.volume ?? 0.75);
      a.addEventListener("timeupdate", () => { if (a === this.audio) this._onTime(); });
      a.addEventListener("play", () => { if (a === this.audio) { MusicUI.render(); this._ensureAudioCtx(); } });
      a.addEventListener("pause", () => { if (a === this.audio) MusicUI.render(); });
      a.addEventListener("ended", () => { if (a === this.audio) this._onEnded(); });
      a.addEventListener("loadedmetadata", () => {
        if (a !== this.audio) return;
        const t = this.currentTrack();
        if (t && this._mediaTrackId === t.id && Number.isFinite(a.duration)) { t.duration = a.duration; this.save(); }
        MusicUI.render();
      });
      a.addEventListener("error", () => {
        if (a !== this.audio) return;
        const code = a.error && a.error.code;
        const msg = ({
          1: "播放被中止",
          2: "网络错误",
          3: "解码失败",
          4: "无法播放该地址",
        })[code] || "播放出错";
        if (!this._playRetrying && !this._resolving) toast(msg);
        MusicUI.render();
      });
      return a;
    },

    _ensureAudioCtx() {
      if (!this.audio) return;
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        if (!this._ctx) {
          const ctx = new Ctx();
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.82;
          analyser.connect(ctx.destination);
          this._ctx = ctx; this._analyser = analyser;
          this._dataArr = new Uint8Array(analyser.frequencyBinCount);
        }
        if (!this.audio.src) return;
        let src = this._audioSources.get(this.audio);
        if (!src) {
          src = this._ctx.createMediaElementSource(this.audio);
          this._audioSources.set(this.audio, src);
        }
        if (this._srcNode !== src) {
          this._srcNode?.disconnect();
          src.connect(this._analyser);
          this._srcNode = src;
        }
      } catch (e) { console.warn("AudioContext 初始化失败：", e); }
    },

    currentTrack() {
      const i = this.data.current;
      return i >= 0 && i < this.data.tracks.length ? this.data.tracks[i] : null;
    },

    async addFiles(files) {
      if (!files || !files.length) return 0;
      let added = 0;
      const useServer = window.SakuraMedia && SakuraMedia.enabled && SakuraMedia.uploadMusic;
      // 先音频后歌词：同批多选时 OS 给出的顺序不定，避免 .lrc 先于 .mp3 被处理导致绑错/无效
      const ordered = [...files].sort((a, b) => {
        const al = a && /\.lrc$/i.test(a.name);
        const bl = b && /\.lrc$/i.test(b.name);
        if (al === bl) return 0;
        return al ? 1 : -1;
      });
      for (const f of ordered) {
        if (!f) continue;
        const isAudio = (f.type && f.type.startsWith("audio/")) || /\.(mp3|m4a|flac|wav|ogg|aac|opus)$/i.test(f.name);
        // Windows 下 .lrc 常为 file.type === ""，不能用 !f.type 直接跳过
        const isLrc = /\.lrc$/i.test(f.name) || f.type === "application/x-subrip" || f.type === "text/plain";
        const isPlaylist = /\.(aimppl4?|m3u8?|pls)$/i.test(f.name);
        if (isPlaylist) {
          try {
            const buf = await f.arrayBuffer();
            const u8 = new Uint8Array(buf);
            let bin = "";
            for (let i = 0; i < u8.length; i += 0x8000) {
              bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
            }
            const r = await fetch("/api/music/playlist/parse", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ filename: f.name, base64: btoa(bin) }),
            });
            const data = await r.json();
            if (!data.ok) { toast(data.error || "播放列表解析失败"); continue; }
            const imp = this.addPlaylistEntries(data.tracks);
            added += imp.added;
            toast(`「${data.name || f.name}」导入 ${imp.added} 首` + (imp.skippedLocal ? `，跳过 ${imp.skippedLocal} 条本地路径（请改用上传音频）` : ""));
          } catch (e) {
            toast("播放列表导入失败：" + (e.message || e));
          }
          continue;
        }
        if (isAudio) {
          if (useServer) {
            try {
              const up = await SakuraMedia.uploadMusic(f);
              if (up && up.url) {
                const id = uid();
                this.data.tracks.push({
                  id,
                  kind: "url",
                  url: up.url,
                  name: f.name.replace(/\.[^.]+$/, ""),
                  size: f.size,
                  mime: f.type,
                  duration: 0,
                  lrc: "",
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
            name: f.name.replace(/\.[^.]+$/, ""),
            size: f.size, mime: f.type, duration: 0, lrc: "",
          });
          added++;
        } else if (isLrc) {
          const baseName = f.name.replace(/\.lrc$/i, "").toLowerCase();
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
      this.save();
      MusicUI.render();
      MusicUI.renderLyrics();
      return added;
    },

    /** 在线导入：把一个远程 URL 加为曲目（不落 IDB） */
    addUrl({ url, name, lrc, artists, album } = {}) {
      if (!url) return null;
      if (!/^https?:\/\//i.test(url)) { toast("URL 必须以 http(s):// 开头"); return null; }
      const fname = name || decodeURIComponent(url.split("?")[0].split("#")[0].split("/").pop() || "远程音乐");
      const id = uid();
      this.data.tracks.push({
        id,
        kind: "url",
        url,
        name: fname.replace(/\.[^.]+$/, ""),
        artists: artists || "",
        album: album || "",
        mime: "",
        duration: 0,
        lrc: lrc || "",
      });
      if (this.data.current < 0) this.data.current = this.data.tracks.length - 1;
      this.save();
      MusicUI.render();
      return id;
    },

    /** 洛雪搜索命中：只存曲库元数据，播放时再向音源要直链 */
    addLxTrack(hit, { play } = {}) {
      if (!hit || !hit.name) return null;
      const exist = this.data.tracks.find((t) =>
        t.kind === "lx" && t.platform === hit.platform && String(t.songId) === String(hit.id)
      );
      if (exist) {
        if (play) {
          const idx = this.data.tracks.indexOf(exist);
          if (idx >= 0) this.playIndex(idx);
        }
        return exist.id;
      }
      const id = uid();
      this.data.tracks.push({
        id,
        kind: "lx",
        name: hit.name,
        artists: hit.artists || "",
        album: hit.album || "",
        platform: hit.platform,
        songId: String(hit.id || ""),
        extra: hit.extra || {},
        quality: this.data.quality || "320k",
        duration: hit.durationMs ? hit.durationMs / 1000 : 0,
        lrc: "",
        url: "",
      });
      if (this.data.current < 0) this.data.current = this.data.tracks.length - 1;
      this.save();
      MusicUI.render();
      if (play) this.playIndex(this.data.tracks.length - 1);
      return id;
    },

    addPlaylistEntries(entries) {
      let added = 0;
      let skippedLocal = 0;
      for (const e of entries || []) {
        if (e && e.url) {
          if (this.addUrl({ url: e.url, name: e.name, artists: e.artists, album: e.album })) added++;
        } else if (e && e.localPath) {
          skippedLocal++;
        }
      }
      return { added, skippedLocal };
    },

    async removeTrack(id) {
      const idx = this.data.tracks.findIndex((t) => t.id === id);
      if (idx < 0) return;
      const track = this.data.tracks[idx];
      const wasCurrent = this.data.current === idx;
      if (wasCurrent) this.pause();
      this._playbackCache.delete(this._playbackKey(track));
      this._dropPrepared(this._playbackKey(track));
      this._nextTrackId = null;
      this.data.tracks.splice(idx, 1);
      if (track && track.storage === "server" && track.url && window.SakuraMedia && SakuraMedia.removeByUrl) {
        await SakuraMedia.removeByUrl(track.url);
      }
      if (track && window.SakuraMedia?.removeByUrl) {
        for (const url of lyricFileUrls(track)) SakuraMedia.removeByUrl(url).catch(() => {});
      }
      // 只有本地 file 类型才在 IDB 里有实体
      if (track && track.kind !== "url") { try { await IDB.del(id); } catch (_) {} }
      if (wasCurrent) {
        this._revokeBlobUrl();
        this.audio && this.audio.removeAttribute("src");
        this._playingTrackId = this._mediaTrackId = null;
        if (this.data.tracks.length) this.data.current = Math.min(idx, this.data.tracks.length - 1);
        else this.data.current = -1;
        this._lrcLines = [];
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
      this.invalidatePlaybackUrls();
      this._revokeBlobUrl();
      this.audio && this.audio.removeAttribute("src");
      this._playingTrackId = this._mediaTrackId = null;
      if (window.SakuraMedia && SakuraMedia.removeByUrl) {
        for (const t of this.data.tracks) {
          if (t && t.storage === "server" && t.url) await SakuraMedia.removeByUrl(t.url);
          if (t) for (const url of lyricFileUrls(t)) SakuraMedia.removeByUrl(url).catch(() => {});
        }
      }
      // 只清 IDB 里的本地文件；外链 URL 曲目无实体
      try { await IDB.clear(); } catch (_) {}
      this.data.tracks = []; this.data.current = -1;
      this._lrcLines = [];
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
      track.lrcSource = version.sourceId;
      track.lrcSourceName = version.sourceName;
      if (version.lrcUrl) track.lrcUrl = version.lrcUrl;
      else delete track.lrcUrl;
      this.save();
      if (this.isCurrent(track)) {
        this._lrcLines = parseLrc(track.lrc);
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
        const timer = setTimeout(() => ctrl.abort(), 35000);
        try {
          let version;
          const fileUrl = saved?.lrcUrl || ((channelId === "saved" || channelId === "manual") && t.lrcUrl);
          // Recover a previously uploaded file before asking an upstream lyric channel.
          if (!force && fileUrl && window.SakuraMedia?.fetchLrcText) {
            const lrc = await SakuraMedia.fetchLrcText(fileUrl);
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
                lrc: body.lrc, sourceId: body.sourceId || channelId,
                sourceName: body.sourceName || LYRIC_CHANNELS.find(channel => channel.id === channelId)?.name || "平台歌词",
                fetchedAt: body.fetchedAt || Date.now(),
              };
            }
          }
          if (!this.data.tracks.includes(t)) return;
          if (version) {
            // Save completed requests even when the listener has moved to another song/channel.
            t.lyricVersions[channelId] = version;
            if (version.sourceId !== channelId) t.lyricVersions[version.sourceId] = version;
            if (t.lyricChannel === channelId) this._useLyricVersion(t, version);
            else this.save();
          } else if (active()) {
            this._lyricError = t.lrc ? "该渠道暂无匹配歌词，已保留当前版本" : "该渠道暂无匹配歌词，可切换其他渠道";
          }
        } catch (error) {
          if (active()) this._lyricError = error.name === "AbortError"
            ? "获取歌词超时，请重试或切换渠道" : error.message || "获取歌词失败，请重试";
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
        const timer = setTimeout(() => request.controller.abort(playbackError("获取播放地址超时", "TimeoutError")), 14000);
        request.promise = Promise.resolve().then(async () => {
          const response = await fetch("/api/music/url?" + query, { signal: request.controller.signal });
          const data = await response.json().catch(() => ({}));
          if (request.controller.signal.aborted) throw request.controller.signal.reason;
          if (!response.ok || !data?.ok) throw new Error(data?.error || "暂无可播放地址，请稍后重试");
          // Keep addresses/tickets in memory, with a margin before their server expiry.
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

    _nextIndex() {
      const { tracks, current, shuffle, loop } = this.data;
      if (!tracks.length) return -1;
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
      if (this.isCurrent(track) && (this._playController || this._playingTrackId === track.id)) return Promise.resolve(null);
      const key = this._playbackKey(track);
      let entry = this._preparedPlayback.get(key);
      if (entry && !entry.controller.signal.aborted && (!entry.data || entry.data.expiresAt > Date.now()) && !entry.audio?.error) return entry.promise;
      this._dropPrepared(key);
      if ((this._preparationFailures.get(key) || 0) > Date.now()) return Promise.resolve(null);
      const controller = new AbortController();
      entry = { controller, trackId: track.id };
      this._preparedPlayback.set(key, entry);
      // At most two silent candidates; the active player is held separately.
      while (this._preparedPlayback.size > 2) {
        const evict = [...this._preparedPlayback.keys()].find(candidate => candidate !== key && candidate !== this._prefetchKey);
        this._dropPrepared(evict || this._preparedPlayback.keys().next().value);
      }
      entry.promise = Promise.resolve().then(async () => {
        const data = track.kind === "lx" ? await this._getPlaybackUrl(track, { signal: controller.signal })
          : { url: track.url, expiresAt: Infinity };
        if (controller.signal.aborted || !this.data.tracks.includes(track)) return null;
        entry.data = data;
        this._preparationFailures.delete(key);
        // Metadata preload lets the browser prepare the decoder without downloading a whole song deliberately.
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
      this._ensureAudioCtx();
      return this.audio;
    },

    _prefetchNext() {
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
      for (const request of this._urlRequests.values()) request.controller.abort(playbackError("音源已更新"));
      MusicUI.render();
    },

    _cancelPendingPlayback() {
      const controller = this._playController;
      this._playController = this._playPromise = null;
      this._resolving = false;
      if (!controller) return;
      controller.abort(playbackError("播放已取消"));
      if (this.audio) {
        this.audio.pause();
        this.audio.removeAttribute("src");
        this.audio.load();
      }
      this._playingTrackId = this._mediaTrackId = null;
    },

    playIndex(idx) {
      if (idx < 0 || idx >= this.data.tracks.length) return Promise.resolve();
      const t = this.data.tracks[idx];
      if (this.isCurrent(t) && this._playController) return this._playPromise;
      const audio = this.ensureAudio();
      if (this.isCurrent(t) && this._playingTrackId === t.id && audio.src && !audio.error) {
        audio.currentTime = 0;
        return this.play();
      }
      this._cancelPendingPlayback();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      this._playingTrackId = this._mediaTrackId = null;
      this._nextTrackId = null;
      this._revokeBlobUrl();
      this.data.current = idx;
      this._lrcLines = parseLrc(t.lrc || "");
      this._lastLrcIdx = -1;
      this._lyricError = "";
      this._resolving = true;
      this._ensureAudioCtx();
      if (this._ctx?.state === "suspended") this._ctx.resume().catch(() => {});
      const controller = new AbortController();
      this._playController = controller;
      this.save();
      MusicUI.render();
      MusicUI.renderLyrics();
      MusicUI.loadLyricSources(t);
      if (!t.lrc) this.fetchLyrics(t);
      this._playPromise = this._playTrack(t, audio, controller);
      return this._playPromise;
    },

    async _playTrack(t, audio, controller) {
      const { signal } = controller;
      const timer = setTimeout(() => controller.abort(playbackError("播放请求超时，请重试或更换音源", "TimeoutError")), PLAYBACK_TIMEOUT_MS);
      const check = () => {
        if (signal.aborted) throw signal.reason || playbackError("播放已取消");
        if (this._playController !== controller || !this.isCurrent(t)) throw playbackError("歌曲已切换");
      };
      try {
        if (t.kind === "lx") {
          const rejected = new Set();
          let started = false;
          for (let attempt = 0; attempt < 22; attempt++) {
            const cached = !attempt && this._playbackCache.get(this._playbackKey(t));
            const data = cached && cached.expiresAt > Date.now() ? cached
              : await this._getPlaybackUrl(t, { signal, fresh: attempt > 0, excludeSourceId: [...rejected].join(",") });
            check();
            audio = this._takePrepared(t, data) || audio;
            this._mediaTrackId = t.id;
            try {
              await this._startPlayback(audio, [data.proxy, data.url], signal);
              check();
              t.lastUrl = data.url;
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
          audio = this._takePrepared(t, { url: t.url }) || audio;
          this._mediaTrackId = t.id;
          await this._startPlayback(audio, [String(t.url || "").trim()], signal);
        } else {
          if (serverStorageRequired()) throw new Error("本地音乐文件已禁用，请迁移或重新上传到服务端");
          let blob;
          try { blob = await IDB.get(t.id); } catch (_) {}
          check();
          if (!blob) { toast("本地文件已丢失，将从列表移除"); await this.removeTrack(t.id); return; }
          const url = URL.createObjectURL(blob);
          this._blobUrl = url;
          this._mediaTrackId = t.id;
          await this._startPlayback(audio, [url], signal);
        }
        check();
        this._playingTrackId = t.id;
        if (Number.isFinite(audio.duration)) t.duration = audio.duration;
        this.save();
        this._prefetchNext();
      } catch (error) {
        if (this._playController !== controller || !this.isCurrent(t) || error.name === "AbortError") return;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        this._playingTrackId = this._mediaTrackId = null;
        toast("播放失败：" + (error.name === "NotAllowedError" ? "请再次点击播放" : error.message || error), 5200);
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
        const onReady = finish(resolve);
        const onErr = finish(() => reject(new Error(this._mediaErrorMessage(audio))));
        const onAbort = finish(() => reject(signal.reason || playbackError("播放已取消")));
        const failed = finish(reject);
        const timer = setTimeout(() => failed(playbackError("音频加载超时", "TimeoutError")), timeoutMs);
        if (signal?.aborted) { onAbort(); return; }
        signal?.addEventListener("abort", onAbort, { once: true });
        audio.addEventListener("playing", onReady, { once: true });
        audio.addEventListener("error", onErr, { once: true });
        try {
          audio.removeAttribute("crossorigin");
          const assigned = audio.getAttribute ? audio.getAttribute("src") : audio.src;
          if (assigned !== url || audio.error) {
            audio.src = url;
            audio.load();
          }
          audio.preload = "auto";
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
      let lastErr = null;
      this._playRetrying = ++this._playRetryCount > 0;
      try {
        for (const url of list) {
          if (signal?.aborted) throw signal.reason || playbackError("播放已取消");
          try {
            await this._waitAndPlay(audio, url, signal);
            return url;
          } catch (e) {
            if (signal?.aborted || e.name === "NotAllowedError") throw e;
            audio.pause();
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
      if (!this.audio || !this.audio.src || this._playingTrackId !== this.currentTrack()?.id || this.audio.error) {
        if (this.data.current < 0 && this.data.tracks.length) return this.playIndex(0);
        if (this.data.current >= 0) return this.playIndex(this.data.current);
        return;
      }
      if (this._ctx && this._ctx.state === "suspended") {
        try { await this._ctx.resume(); } catch (_) {}
      }
      try { await this.audio.play(); this._prefetchNext(); }
      catch (e) { toast("播放失败：" + (e.message || e)); }
    },
    pause() {
      this._cancelPendingPlayback();
      this._cancelPrepared();
      this.audio && this.audio.pause();
      MusicUI.render();
    },
    async togglePlay() {
      if (this._resolving) this.pause();
      else if (!this.audio || this.audio.paused) await this.play();
      else this.pause();
    },

    async next() {
      const nx = this._nextIndex();
      if (nx < 0) { this.pause(); return; }
      return this.playIndex(nx);
    },
    async prev() {
      const len = this.data.tracks.length;
      if (!len) return;
      if (this.audio && this.audio.currentTime > 3) { this.audio.currentTime = 0; return; }
      const nx = (this.data.current - 1 + len) % len;
      return this.playIndex(nx);
    },
    seek(t) { if (this.audio) this.audio.currentTime = t; },
    isMuted() {
      return !!this.data.muted || (this.audio && this.audio.volume === 0);
    },
    applyVolume() {
      const v = this.data.muted ? 0 : Math.max(0, Math.min(1, +this.data.volume || 0));
      if (this.audio) this.audio.volume = v;
    },
    setVolume(v) {
      const vv = Math.max(0, Math.min(1, +v));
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
      this.save();
      MusicUI.renderVolume();
    },
    toggleMute() {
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
    async setLyrics(id, lrc) {
      const t = this.data.tracks.find((x) => x.id === id);
      if (!t) return;
      t.lyricVersions ||= {};
      const version = { lrc: lrc || "", sourceId: "manual", sourceName: "手动歌词", fetchedAt: Date.now() };
      const prevUrl = t.lyricVersions.manual?.lrcUrl || (t.lyricChannel === "saved" ? t.lrcUrl : null);
      t.lyricVersions.manual = version;
      t.lyricChannel = "manual";
      this._lyricError = "";
      this._useLyricVersion(t, version);
      await this._persistLyrics(t, version, (t.name || "lyric") + ".lrc", prevUrl);
    },

    /** Manual lyrics also keep an uploaded file; inline text is saved before the upload. */
    async _persistLyrics(track, version, filename, prevUrl) {
      const text = version.lrc;
      const useServer = window.SakuraMedia?.enabled?.() && SakuraMedia.uploadLrc;
      if (useServer && text) {
        try {
          const up = await SakuraMedia.uploadLrc(text, filename);
          if (up?.url) {
            if (!this.data.tracks.includes(track) || track.lyricVersions.manual !== version) {
              SakuraMedia.removeByUrl?.(up.url).catch(() => {});
              return;
            }
            version.lrcUrl = up.url;
            if (track.lyricChannel === "manual") track.lrcUrl = up.url;
          }
          if (prevUrl && up?.url && prevUrl !== up.url && SakuraMedia.removeByUrl) {
            const referenced = Object.values(track.lyricVersions).some(item => item !== version && item.lrcUrl === prevUrl);
            if (!referenced) SakuraMedia.removeByUrl(prevUrl).catch(() => {});
          }
        } catch (e) {
          console.warn("[music] 歌词落盘失败，已保留 inline 文本", e);
        }
      } else if (useServer && !text && prevUrl && SakuraMedia.removeByUrl) {
        const referenced = Object.values(track.lyricVersions).some(item => item.lrcUrl === prevUrl);
        if (!referenced) SakuraMedia.removeByUrl(prevUrl).catch(() => {});
      }
      this.save();
    },

    _onTime() {
      MusicUI.renderProgress();
      this._updateLyric();
      if (!this.audio || this.audio.paused || this._resolving) return;
      const next = this._nextIndex();
      if (next < 0 || next === this.data.current) return;
      const key = this._playbackKey(this.data.tracks[next]);
      const prepared = this._preparedPlayback.get(key);
      if ((!prepared || prepared.data?.expiresAt <= Date.now()) && (this._preparationFailures.get(key) || 0) <= Date.now()) {
        this._prefetchNext();
      }
    },
    _onEnded() {
      if (this.data.loop === "one") return this.playIndex(this.data.current);
      this.next();
    },

    _updateLyric() {
      if (!this._lrcLines || !this._lrcLines.length || !this.audio) return;
      if (this._lrcLines[0] && this._lrcLines[0].plain) return;
      const t = this.audio.currentTime;
      let idx = -1;
      for (let i = 0; i < this._lrcLines.length; i++) {
        if (this._lrcLines[i].t <= t) idx = i; else break;
      }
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

    init() {
      if (this.inited) return;
      const fab = $("#music-fab");
      const panel = $("#music-panel");
      if (!fab || !panel) return;
      this.inited = true;

      fab.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggle();
      });
      $("#music-close").addEventListener("click", () => this.hide());

      $("#music-play").addEventListener("click", () => Music.togglePlay());
      $("#music-next").addEventListener("click", () => Music.next());
      $("#music-prev").addEventListener("click", () => Music.prev());
      $("#music-shuffle").addEventListener("click", () => Music.setShuffle(!Music.data.shuffle));
      $("#music-loop").addEventListener("click", () => Music.cycleLoop());

      const vol = $("#music-volume");
      vol.value = Music.data.muted
        ? (Music.data.volumeBeforeMute || 0.75)
        : (Music.data.volume ?? 0.75);
      vol.addEventListener("input", (e) => Music.setVolume(e.target.value));
      $("#music-mute")?.addEventListener("click", () => Music.toggleMute());

      const progress = $("#music-progress");
      progress.addEventListener("input", (e) => {
        if (!Music.audio || !Music.audio.duration) return;
        Music.seek((e.target.value / 1000) * Music.audio.duration);
      });

      // 文件导入
      const fileInput = $("#music-file-input");
      $("#music-add").addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", async (e) => {
        const files = [...(e.target.files || [])];
        if (!files.length) return;
        toast(`正在导入 ${files.length} 个文件…`);
        await Music.addFiles(files);
        toast("导入完成 🎵");
        e.target.value = "";
      });

      // 在线导入
      const dlgUrl = $("#dialog-music-url");
      $("#music-add-url").addEventListener("click", () => {
        if (!dlgUrl) return;
        const f = dlgUrl.querySelector("form");
        f.reset();
        Dlg.open(dlgUrl);
      });
      dlgUrl?.querySelector("form")?.addEventListener("submit", (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const id = Music.addUrl({
          url: (fd.get("url") || "").toString().trim(),
          name: (fd.get("name") || "").toString().trim(),
          lrc: (fd.get("lrc") || "").toString(),
        });
        if (id) {
          toast("已添加到播放列表");
          Dlg.close(dlgUrl);
        }
      });

      const dlgLrc = $("#dialog-music-lrc");
      const formLrc = $("#form-music-lrc");
      const lrcFileInp = $("#music-lrc-file-input");
      const btnLrcFile = $("#music-lrc-from-file");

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

      formLrc?.addEventListener("submit", (e) => {
        e.preventDefault();
        const tid = dlgLrc && dlgLrc.dataset.tid;
        if (!tid) return;
        const raw = (new FormData(formLrc).get("lrc") || "").toString();
        Music.setLyrics(tid, raw);
        feedbackLrcBind(raw);
        Dlg.close(dlgLrc);
      });

      btnLrcFile?.addEventListener("click", () => lrcFileInp && lrcFileInp.click());
      lrcFileInp?.addEventListener("change", async () => {
        const f = lrcFileInp.files && lrcFileInp.files[0];
        lrcFileInp.value = "";
        if (!f || !formLrc) return;
        try {
          const text = await readLrcFileText(f);
          const ta = formLrc.querySelector("textarea[name=lrc]");
          if (ta) ta.value = text;
          toast("已从文件载入，可编辑后点「应用」");
        } catch (err) {
          toast("读取失败：" + err.message);
        }
      });

      $("#music-clear").addEventListener("click", async () => {
        if (!Music.data.tracks.length) return;
        if (!confirm(`确定清空 ${Music.data.tracks.length} 首歌曲？`)) return;
        await Music.clearAll();
      });

      // 播放列表点击 / 删除 / 歌词绑定
      $("#music-list").addEventListener("click", async (e) => {
        const act = e.target.closest("button[data-act]");
        const item = e.target.closest(".music-track");
        if (!item) return;
        const id = item.dataset.tid;
        const idx = Music.data.tracks.findIndex((t) => t.id === id);
        if (act) {
          const a = act.dataset.act;
          if (a === "del") { e.stopPropagation(); await Music.removeTrack(id); return; }
          if (a === "lrc") {
            e.stopPropagation();
            const dlgLrc = $("#dialog-music-lrc");
            const formLrc = $("#form-music-lrc");
            const ta = formLrc && formLrc.querySelector("textarea[name=lrc]");
            if (!dlgLrc || !formLrc || !ta) {
              const inp = document.createElement("input");
              inp.type = "file"; inp.accept = ".lrc,text/plain";
              inp.onchange = async () => {
                const f = inp.files && inp.files[0];
                if (!f) return;
                try {
                  const text = await readLrcFileText(f);
                  Music.setLyrics(id, text);
                  const parsed = parseLrc(text);
                  const n = parsed.length;
                  if (n > 0) {
                    toast(parsed[0].plain
                      ? `已绑定 ${n} 行（纯文本，无时间轴，仅展示）`
                      : `歌词已绑定（${n} 行）`);
                  } else toast("未能识别为歌词文本", 3000);
                } catch (err) { toast("读取失败：" + err.message); }
              };
              inp.click();
              return;
            }
            dlgLrc.dataset.tid = id;
            const tr = Music.data.tracks.find((x) => x.id === id);
            ta.value = tr && tr.lrc ? tr.lrc : "";
            Dlg.open(dlgLrc);
            requestAnimationFrame(() => { try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {} });
            return;
          }
        }
        if (idx >= 0) Music.playIndex(idx);
      });

      let hoverTimer;
      $("#music-list").addEventListener("pointerover", event => {
        clearTimeout(hoverTimer);
        if (event.pointerType !== "mouse" || event.target.closest("button")) return;
        const item = event.target.closest(".music-track");
        if (!item || item.contains(event.relatedTarget)) return;
        hoverTimer = setTimeout(() => {
          const idx = Music.data.tracks.findIndex(track => track.id === item.dataset.tid);
          Music.prepareIndex(idx);
        }, 120);
      });
      $("#music-list").addEventListener("pointerleave", () => clearTimeout(hoverTimer));
      for (const event of ["pointerenter", "focus"]) {
        $("#music-next").addEventListener(event, () => Music.prepareIndex(Music._nextIndex()));
        $("#music-prev").addEventListener(event, () => {
          if (Music.data.tracks.length && (!Music.audio || Music.audio.currentTime <= 3)) {
            Music.prepareIndex((Music.data.current - 1 + Music.data.tracks.length) % Music.data.tracks.length);
          }
        });
      }

      // 拖拽导入
      panel.addEventListener("dragover", (e) => { e.preventDefault(); panel.classList.add("drag-in"); });
      panel.addEventListener("dragleave", (e) => {
        if (e.target === panel || !panel.contains(e.relatedTarget)) panel.classList.remove("drag-in");
      });
      panel.addEventListener("drop", async (e) => {
        e.preventDefault(); panel.classList.remove("drag-in");
        const files = [...(e.dataTransfer?.files || [])];
        if (files.length) { await Music.addFiles(files); toast("已添加 🎵"); }
      });

      $("#music-lyrics")?.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-act=fetch-lyrics]");
        if (!btn) return;
        const t = Music.currentTrack();
        if (t) {
          if (t.lyricChannel === "manual" || t.lyricChannel === "saved") Music.selectLyricChannel("auto");
          else Music.fetchLyrics(t, { force: true });
        }
      });
      $("#music-lyric-source")?.addEventListener("change", (event) => Music.selectLyricChannel(event.target.value));
      $("#music-lyric-refresh")?.addEventListener("click", () => {
        const track = Music.currentTrack();
        if (track) Music.fetchLyrics(track, { force: true });
      });

      this.render();
      this.renderLyrics();
      // 若已有曲目，预加载当前（不自动播放）
      if (Music.data.tracks.length && Music.data.current >= 0) {
        Music.ensureAudio();
        if (!document.body.classList.contains("pre-auth")) Music.prepareIndex(Music.data.current);
      }
    },

    isVisible() { return !$("#music-panel").hidden; },
    toggle() { this.isVisible() ? this.hide() : this.show(); },
    show() {
      const p = $("#music-panel"); p.hidden = false;
      $("#music-fab").classList.add("active");
      document.body.classList.add("music-open");
      this.render();
      this.renderLyrics();
      const track = Music.currentTrack();
      Music.prepareIndex(Music.data.current);
      this.loadLyricSources(track);
      if (track && !track.lrc) Music.fetchLyrics(track);
      this.startVisualizer();
      try { window.PanelRouter?.set("music"); } catch (_) {}
    },
    hide() {
      $("#music-panel").hidden = true;
      $("#music-fab").classList.remove("active");
      document.body.classList.remove("music-open");
      this.stopVisualizer();
      try { window.PanelRouter?.clearIf("music"); } catch (_) {}
    },

    render() {
      const t = Music.currentTrack();
      const audio = Music.audio;
      const playing = audio && !audio.paused && audio.src;
      const ICO_PLAY = `<span class="ui-ico" data-ico="play" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="8 5 19 12 8 19 8 5"/></svg></span>`;
      const ICO_PAUSE = `<span class="ui-ico" data-ico="pause" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg></span>`;
      const ICO_LOOP = `<span class="ui-ico" data-ico="loop" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg></span>`;
      const ICO_LOOP_ONE = `<span class="ui-ico" data-ico="loop-one" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/><path d="M10 14h3"/></svg></span>`;
      const playBtn = $("#music-play");
      if (playBtn) {
        const label = Music._resolving ? "取消播放请求" : playing ? "暂停" : "播放";
        playBtn.innerHTML = playing || Music._resolving ? ICO_PAUSE : ICO_PLAY;
        playBtn.setAttribute("aria-label", label);
        playBtn.setAttribute("data-tip", label);
        playBtn.setAttribute("aria-busy", String(Music._resolving));
      }
      $("#music-title").textContent = t ? t.name : "— 没有歌曲 —";
      const platLabel = { kw: "酷我", kg: "酷狗", wy: "网易", tx: "QQ", mg: "咪咕", joox: "JOOX" };
      $("#music-meta").textContent = t
        ? (t.kind === "lx"
          ? `${[t.artists, platLabel[t.platform] || t.platform, Music._resolving ? "准备播放…" : t.sourceName].filter(Boolean).join(" · ")}`
          : t.kind === "url"
            ? `${t.artists ? t.artists + " · " : ""}在线 URL · ${(t.mime || "").split("/")[1] || "流式"}`
            : `${fmtSize(t.size)} · ${(t.mime || "").split("/")[1] || "音频"}`)
        : "搜索在线曲库，或导入本地 / AIMP 播放列表";

      // shuffle / loop 状态
      $("#music-shuffle").classList.toggle("active", !!Music.data.shuffle);
      const lb = $("#music-loop");
      lb.classList.toggle("active", Music.data.loop !== "none");
      lb.dataset.mode = Music.data.loop;
      lb.innerHTML = Music.data.loop === "one" ? ICO_LOOP_ONE : ICO_LOOP;
      const loopTip = { none: "关闭循环", all: "列表循环", one: "单曲循环" }[Music.data.loop];
      lb.setAttribute("aria-label", loopTip);
      lb.setAttribute("data-tip", loopTip);

      const list = $("#music-list");
      const allTracks = Music.data.tracks;
      const countEl = $("#music-list-count");
      if (countEl) countEl.textContent = allTracks.length ? `(${allTracks.length})` : "";

      if (!allTracks.length) {
        list.innerHTML = `<li class="music-empty">
          点 <b>搜索</b> 用 GD 音乐台 / 洛雪音源搜歌，或导入 AIMP / M3U 播放列表；<br>
          也可以 <b>+</b> 本地文件、<b>链接</b> 直链，或直接拖进来。<br>
          <small>支持 mp3 · flac · aimppl · m3u · pls · lrc</small>
        </li>`;
      } else {
        const noteIco = `<span class="ui-ico mt-playing" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span>`;
        const linkIco = `<span class="ui-ico mt-kind" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></span>`;
        const lrcIco = `<span class="ui-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></span>`;
        const delIco = `<span class="ui-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></span>`;
        list.innerHTML = allTracks.map((t, i) => {
          const active = i === Music.data.current;
          const isUrl = t.kind === "url";
          const isLx = t.kind === "lx";
          const plat = { kw: "酷我", kg: "酷狗", wy: "网易", tx: "QQ", mg: "咪咕", joox: "JOOX" }[t.platform] || "";
          const sizeLabel = isLx ? (plat || "音源") : isUrl ? "在线" : fmtSize(t.size);
          const subBits = [
            sizeLabel,
            t.artists,
            t.duration ? fmtTime(t.duration) : "",
            t.lrc ? "歌词" : "",
          ].filter(Boolean);
          return `<li class="music-track${active ? " active" : ""}${active && playing ? " is-playing" : ""}" data-tid="${t.id}">
            <div class="mt-num">${active && playing ? noteIco : (i + 1)}</div>
            <div class="mt-main">
              <div class="mt-name">${isUrl || isLx ? linkIco + " " : ""}${escapeHtml(t.name)}</div>
              <div class="mt-sub">${subBits.map((s) => escapeHtml(s)).join(" · ")}</div>
            </div>
            <div class="mt-actions">
              <button data-act="lrc" title="绑定歌词（粘贴 LRC 文本或 .lrc 文件）" aria-label="绑定歌词">${lrcIco}</button>
              <button data-act="del" title="移除" aria-label="移除">${delIco}</button>
            </div>
          </li>`;
        }).join("");
      }
      this.renderProgress();
      this.renderVolume();
      this.renderLyricControls();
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
        if (!channels.some(channel => channel.id === id)) channels.push({ id, name: version.sourceName || "已保存歌词" });
      }
      if (!channels.some(channel => channel.id === channelId)) channels.push({ id: channelId, name: "已保存歌词" });
      if (select) {
        const markup = channels.map(channel => `<option value="${escapeHtml(channel.id)}">${escapeHtml(channel.name)}</option>`).join("");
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
    },

    renderVolume() {
      const muted = Music.isMuted();
      const vol = $("#music-volume");
      const btn = $("#music-mute");
      const shown = muted
        ? (Music.data.volumeBeforeMute || 0.75)
        : (Music.data.volume ?? 0.75);
      if (vol) {
        vol.value = shown;
        vol.setAttribute("aria-label", muted ? "音量（已静音）" : "音量");
      }
      const wrap = $(".music-volume-wrap");
      wrap?.classList.toggle("is-muted", muted);
      if (!btn) return;
      const ICO_VOL = `<span class="ui-ico music-vol-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></span>`;
      const ICO_MUTE = `<span class="ui-ico music-vol-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg></span>`;
      btn.innerHTML = muted ? ICO_MUTE : ICO_VOL;
      btn.setAttribute("aria-label", muted ? "取消静音" : "静音");
      btn.setAttribute("data-tip", muted ? "取消静音" : "静音");
      btn.setAttribute("aria-pressed", muted ? "true" : "false");
    },

    renderProgress() {
      const a = Music.audio;
      const bar = $("#music-progress");
      const cur = $("#music-time-cur");
      const dur = $("#music-time-dur");
      if (!a || !a.duration) {
        bar.value = 0; cur.textContent = "00:00"; dur.textContent = "00:00"; return;
      }
      bar.value = Math.round((a.currentTime / a.duration) * 1000);
      cur.textContent = fmtTime(a.currentTime);
      dur.textContent = fmtTime(a.duration);
    },

    renderLyrics() {
      const box = $("#music-lyrics");
      if (!box) return;
      this.renderLyricControls();
      const track = Music.currentTrack();
      const lines = Music._lrcLines = parseLrc(track?.lrc || "");
      Music._lastLrcIdx = -1;
      if (!lines.length) {
        const t = Music.currentTrack();
        if (Music._lyricLoading) {
          box.innerHTML = `<div class="lyric-empty" role="status"><p>正在获取平台歌词…</p></div>`;
          return;
        }
        box.innerHTML = t
          ? `<div class="lyric-empty">
              <p>暂无歌词</p>
              <button type="button" class="chip" data-act="fetch-lyrics">重新获取歌词</button>
              <span class="lyric-empty-alt">或点列表里的「歌词」粘贴 LRC</span>
            </div>`
          : `<div class="lyric-empty"><p>导入歌曲后，这里将显示歌词</p></div>`;
        return;
      }
      if (lines[0].plain) {
        box.innerHTML = lines.map((l, i) => `<div class="lyric-line lyric-plain-line" data-idx="${i}">${escapeHtml(l.text)}</div>`).join("")
          + `<div class="lyric-plain-hint">纯文本歌词（无 [分:秒] 时间轴），仅展示，不与播放同步</div>`;
        return;
      }
      box.innerHTML = lines.map((l, i) => `<div class="lyric-line" data-idx="${i}">${escapeHtml(l.text)}</div>`).join("");
      Music._updateLyric();
    },

    highlightLyric(idx) {
      const box = $("#music-lyrics");
      if (!box) return;
      $$(".lyric-line", box).forEach((el) => el.classList.remove("active"));
      if (idx < 0) return;
      const el = box.querySelector(`.lyric-line[data-idx="${idx}"]`);
      if (el) {
        el.classList.add("active");
        const offset = el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2;
        box.scrollTo({ top: offset, behavior: "smooth" });
      }
    },

    // 频谱可视化
    startVisualizer() {
      this.stopVisualizer();
      const cvs = $("#music-visualizer");
      if (!cvs) return;
      const dpr = window.devicePixelRatio || 1;
      const ctx2d = cvs.getContext("2d");
      const resize = () => {
        cvs.width = Math.floor(cvs.clientWidth * dpr);
        cvs.height = Math.floor(cvs.clientHeight * dpr);
      };
      resize();
      const draw = () => {
        this.vizRaf = requestAnimationFrame(draw);
        ctx2d.clearRect(0, 0, cvs.width, cvs.height);
        const accentRgb = (getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb") || "255,143,171").trim();
        if (!Music._analyser || !Music._dataArr) {
          // 无音频上下文时画呼吸圈
          const t = performance.now() / 1000;
          const r = 20 * dpr + Math.sin(t * 2) * 4 * dpr;
          ctx2d.beginPath();
          ctx2d.arc(cvs.width / 2, cvs.height / 2, r, 0, Math.PI * 2);
          ctx2d.fillStyle = `rgba(${accentRgb}, 0.18)`;
          ctx2d.fill();
          return;
        }
        Music._analyser.getByteFrequencyData(Music._dataArr);
        const bins = Music._dataArr.length;
        const w = cvs.width, h = cvs.height;
        const bars = 64;
        const step = Math.floor(bins / bars);
        const gap = 2 * dpr;
        const barW = (w - gap * (bars - 1)) / bars;
        const grad = ctx2d.createLinearGradient(0, h, 0, 0);
        grad.addColorStop(0, `rgba(${accentRgb}, 0.35)`);
        grad.addColorStop(1, `rgba(${accentRgb}, 1)`);
        ctx2d.fillStyle = grad;
        for (let i = 0; i < bars; i++) {
          // 取该 bin 段的平均值
          let sum = 0;
          for (let j = 0; j < step; j++) sum += Music._dataArr[i * step + j] || 0;
          const v = sum / step / 255;
          const bh = Math.max(v * h * 0.92, 2 * dpr);
          const x = i * (barW + gap);
          const y = h - bh;
          const r = Math.min(barW / 2, 4 * dpr);
          // 圆角柱
          ctx2d.beginPath();
          ctx2d.moveTo(x + r, y);
          ctx2d.arcTo(x + barW, y, x + barW, y + bh, r);
          ctx2d.arcTo(x + barW, y + bh, x, y + bh, 0);
          ctx2d.lineTo(x, y + bh);
          ctx2d.lineTo(x, y + r);
          ctx2d.arcTo(x, y, x + r, y, r);
          ctx2d.closePath();
          ctx2d.fill();
        }
      };
      draw();
    },
    stopVisualizer() {
      if (this.vizRaf) { cancelAnimationFrame(this.vizRaf); this.vizRaf = null; }
    },
  };

  // 初始化（等 DOMContentLoaded，让 app.js 暴露 toast 后再 init）
  window.addEventListener("DOMContentLoaded", async () => {
    if (window.SakuraRemote && SakuraRemote.ready) await SakuraRemote.ready;
    Music.load();
    // 延迟到用户交互时才确保 audio 元素；此处仅绑定 UI
    MusicUI.init();
    // 全局快捷键：Alt+M 打开音乐；Esc 关闭；空格 播/停
    window.addEventListener("keydown", (e) => {
      // 未登录（pre-auth）时禁用音乐快捷键，避免登录页可唤出/播放音乐
      if (document.body.classList.contains("pre-auth")) return;
      const tag = document.activeElement?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
      if (e.altKey && (e.key === "m" || e.key === "M")) {
        e.preventDefault();
        MusicUI.toggle();
        return;
      }
      if (!MusicUI.isVisible()) return;
      if (e.key === "Escape" && !inInput) { MusicUI.hide(); return; }
      if (e.code === "Space" && !inInput && tag !== "BUTTON") { e.preventDefault(); Music.togglePlay(); }
    });
  });

  window.Music = Music;
  window.MusicUI = MusicUI;
})();
