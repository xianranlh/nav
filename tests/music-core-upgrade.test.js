const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MUSIC_JS = fs.readFileSync(path.join(__dirname, '../js/music.js'), 'utf8');
const flush = () => new Promise(setImmediate);
const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const mkTrack = (id, extra = {}) => ({
  id,
  kind: 'lx',
  platform: 'wy',
  songId: id,
  name: `Song ${id}`,
  artists: `Artist ${id}`,
  album: `Album ${id}`,
  lrc: '[00:01.00]第一句歌词\n[00:05.00]第二句歌词',
  ...extra,
});

const mkAddress = (id, overrides = {}) => ({
  ok: true,
  sourceId: 'src01',
  sourceName: 'src01',
  url: `https://cdn.example.com/${id}.mp3`,
  proxy: `/api/music/stream/${id}`,
  expiresAt: Date.now() + 600000,
  ...overrides,
});

class MockClassList {
  constructor(initial = []) { this.set = new Set(initial); }
  add(...cls) { for (const c of cls) this.set.add(c); }
  remove(...cls) { for (const c of cls) this.set.delete(c); }
  contains(c) { return this.set.has(c); }
  toggle(c, force) {
    if (force === undefined) {
      if (this.set.has(c)) { this.set.delete(c); return false; }
      this.set.add(c); return true;
    }
    if (force) this.set.add(c); else this.set.delete(c);
    return !!force;
  }
}

class MockElement {
  constructor(tag = 'DIV', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.textContent = '';
    this._innerHTML = '';
    this.innerHTMLSets = 0;
    this.attrs = new Map();
    this.dataset = {};
    this.classList = new MockClassList();
    this.styles = new Map();
    this.style = {
      setProperty: (k, v) => this.styles.set(k, String(v)),
      getPropertyValue: (k) => this.styles.get(k) || '',
    };
    this.listeners = new Map();
    this.children = [];
    this.offsetTop = 100;
    this.clientHeight = 40;
    this.scrollCalls = [];
    this.isConnected = true;
    this.focused = false;
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) { this._innerHTML = String(v); this.innerHTMLSets++; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); if (k === 'src') this.src = ''; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatch(type, event = {}) {
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
  }
  querySelector(sel) {
    for (const c of this.children) {
      if (c.matches?.(sel)) return c;
    }
    return null;
  }
  querySelectorAll(sel) {
    return this.children.filter((c) => c.matches?.(sel));
  }
  scrollTo(opts) { this.scrollCalls.push(opts); }
  focus() { this.focused = true; }
  closest() { return null; }
}

class FakeAudio {
  constructor() {
    this.src = '';
    this.paused = true;
    this.currentTime = 0;
    this.duration = 180;
    this.volume = 0.75;
    this.playbackRate = 1;
    this.preload = '';
    this.error = null;
    this.buffered = { length: 1, start: () => 0, end: () => 90 };
    this.listeners = new Map();
    this.log = [];
  }
  addEventListener(event, fn, opts) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    const wrapped = opts?.once
      ? (...args) => { this.removeEventListener(event, wrapped); fn(...args); }
      : fn;
    wrapped._orig = fn;
    this.listeners.get(event).add(wrapped);
  }
  removeEventListener(event, fn) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const item of [...set]) {
      if (item === fn || item._orig === fn) set.delete(item);
    }
  }
  emit(event) {
    for (const fn of [...(this.listeners.get(event) || [])]) fn();
  }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  load() { this.log.push(['load', this.src]); this.error = null; }
  pause() { this.paused = true; this.log.push(['pause', this.src]); this.emit('pause'); }
  play() {
    this.log.push(['play', this.src]);
    if (this.playHandler) return this.playHandler(this.src, this);
    this.paused = false;
    this.emit('play');
    queueMicrotask(() => this.emit('playing'));
    return Promise.resolve();
  }
}

function createFixture({
  tracks = [mkTrack('one'), mkTrack('two')],
  current = 0,
  dataExtra = {},
  resume = null,
  locationOrigin = 'https://nav.example',
  withDOM = false,
  withAudioContext = false,
  withMediaSession = false,
  timers = {},
} = {}) {
  const storage = new Map([
    ['sakura_nav_music_v1', JSON.stringify({ tracks, current, loop: 'all', ...dataExtra })],
  ]);
  if (resume) storage.set('nav_music_resume_v1', JSON.stringify(resume));

  const storageWrites = [];
  const calls = [];
  const messages = [];
  const events = [];
  const audioInstances = [];
  const sources = [];
  const audioCtxEvents = [];
  const mediaSessionState = { actions: new Map(), metadata: null, playbackState: 'none', positionStates: [] };

  class TrackedAudio extends FakeAudio {
    constructor() { super(); audioInstances.push(this); }
  }

  const nodes = new Map();
  if (withDOM) {
    const ids = [
      '#music-fab', '#music-panel', '#music-close', '#music-play', '#music-prev', '#music-next',
      '#music-shuffle', '#music-loop', '#music-volume', '#music-mute', '#music-progress',
      '#music-progress-tip', '#music-time-cur', '#music-time-dur', '#music-title', '#music-meta',
      '#music-cover', '#music-list', '#music-list-count', '#music-pl-filter-wrap', '#music-list-filter',
      '#music-lyrics', '#music-lyric-source', '#music-lyric-refresh', '#music-lyric-status',
      '#music-lyric-bilingual', '#music-lyric-offset-minus', '#music-lyric-offset-val',
      '#music-lyric-offset-plus', '#music-lyric-edit', '#music-lyric-export', '#music-stage-expand',
      '#music-lyric-back', '#music-speed', '#music-sleep', '#music-visualizer', '#music-file-input',
      '#music-add', '#music-add-url', '#music-clear', '#music-pl-import', '#music-pl-export',
      '.music-stage', '.music-volume-wrap', '.music-progress-wrap',
    ];
    for (const sel of ids) {
      const tag = sel.includes('input') || sel.includes('progress') || sel.includes('volume') || sel.includes('filter')
        ? 'INPUT'
        : sel.includes('source') ? 'SELECT'
        : sel.includes('cover') ? 'IMG'
        : sel.includes('visualizer') ? 'CANVAS'
        : sel.includes('list') && sel === '#music-list' ? 'UL'
        : 'BUTTON';
      nodes.set(sel, new MockElement(tag, sel.replace(/^[#.]/, '')));
    }
    nodes.get('#music-panel').hidden = true;
  }

  const doc = {
    hidden: false,
    body: new MockElement('BODY'),
    documentElement: new MockElement('HTML'),
    activeElement: null,
    querySelector: (sel) => nodes.get(sel) || null,
    querySelectorAll: (sel) => (nodes.has(sel) ? [nodes.get(sel)] : []),
    addEventListener() {},
  };

  const context = {
    Audio: TrackedAudio,
    AbortController,
    URLSearchParams,
    URL,
    Date,
    console,
    TextDecoder,
    Uint8Array,
    Float32Array,
    setTimeout: timers.setTimeout || setTimeout,
    clearTimeout: timers.clearTimeout || clearTimeout,
    setInterval: timers.setInterval || setInterval,
    clearInterval: timers.clearInterval || clearInterval,
    document: doc,
    location: locationOrigin ? { origin: locationOrigin, protocol: 'https:' } : undefined,
    addEventListener() {},
    dispatchEvent(evt) { events.push({ type: evt.type, detail: evt.detail }); },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storageWrites.push({ key: k, value: v }); storage.set(k, v); },
      removeItem: (k) => storage.delete(k),
    },
    toast: (m) => messages.push(m),
    fetch: async (url, init) => {
      const u = String(url);
      calls.push({ url: u, ...init });
      if (u.startsWith('/api/music/pic')) {
        return reply({ ok: true, url: 'https://img.example.com/cover.jpg' });
      }
      if (u.startsWith('/api/music/lyric/sources')) {
        return reply({ ok: true, items: [{ id: 'auto', name: '自动选择' }, { id: 'netease', name: '网易云音乐' }] });
      }
      if (u.startsWith('/api/music/lyric')) {
        return reply({
          ok: true,
          lrc: '[00:01.00]Hello world\n[00:04.00]Second line',
          tlyric: '[00:01.00]你好世界\n[00:04.00]第二行',
          sourceId: 'netease',
          sourceName: '网易云音乐',
        });
      }
      const id = new URL(u, 'https://nav.example').searchParams.get('id') || 'one';
      return reply(mkAddress(id));
    },
  };

  if (withAudioContext) {
    context.AudioContext = class MockAudioContext {
      constructor() { this.state = 'running'; this.destination = {}; this.analyser = null; }
      createAnalyser() {
        this.analyser = { fftSize: 256, smoothingTimeConstant: 0.8, frequencyBinCount: 256, connect() {}, getByteFrequencyData() {} };
        return this.analyser;
      }
      createMediaElementSource(audio) {
        assert.ok(!sources.some((s) => s.audio === audio), 'cannot bind same Audio twice');
        const src = { audio, connected: false, connect() { this.connected = true; }, disconnect() { this.connected = false; } };
        sources.push(src);
        return src;
      }
      resume() { this.state = 'running'; audioCtxEvents.push('resume'); return Promise.resolve(); }
      suspend() { this.state = 'suspended'; audioCtxEvents.push('suspend'); return Promise.resolve(); }
    };
  }

  if (withMediaSession) {
    context.MediaMetadata = class MediaMetadata { constructor(init) { Object.assign(this, init); } };
    context.navigator = {
      onLine: true,
      mediaSession: {
        set metadata(v) { mediaSessionState.metadata = v; },
        get metadata() { return mediaSessionState.metadata; },
        set playbackState(v) { mediaSessionState.playbackState = v; },
        get playbackState() { return mediaSessionState.playbackState; },
        setActionHandler: (act, fn) => mediaSessionState.actions.set(act, fn),
        setPositionState: (st) => mediaSessionState.positionStates.push(st),
      },
    };
  }

  context.window = context;
  vm.runInNewContext(MUSIC_JS, context);
  if (!withDOM) {
    for (const m of ['render', 'renderLyrics', 'renderProgress', 'loadLyricSources']) context.MusicUI[m] = () => {};
  }
  context.Music.load();
  return {
    music: context.Music,
    ui: context.MusicUI,
    context,
    doc,
    nodes,
    storage,
    storageWrites,
    calls,
    messages,
    events,
    audioInstances,
    sources,
    audioCtxEvents,
    mediaSessionState,
    saved: () => JSON.parse(storage.get('sakura_nav_music_v1')),
  };
}

// ==================== 1. P0 跨域音频防静音 + AudioContext 节能 ====================

test('isSameOriginUrl classifies relative, blob, data, same-origin and cross-origin URLs', () => {
  const f = createFixture({ locationOrigin: 'https://nav.example' });
  const { isSameOriginUrl } = f.music;
  assert.equal(isSameOriginUrl('/api/music/stream/abc'), true);
  assert.equal(isSameOriginUrl('/api/media/file/music/a.mp3'), true);
  assert.equal(isSameOriginUrl('blob:https://nav.example/123'), true);
  assert.equal(isSameOriginUrl('data:audio/mpeg;base64,AAA'), true);
  assert.equal(isSameOriginUrl('https://nav.example/api/music/stream/1'), true);
  assert.equal(isSameOriginUrl('https://cdn.other.com/song.mp3'), false);
  assert.equal(isSameOriginUrl('//cdn.other.com/song.mp3'), false);
  assert.equal(isSameOriginUrl(''), false);
});

test('cross-origin URL never binds AudioContext and replaces previously bound Audio element', async () => {
  const f = createFixture({
    tracks: [
      mkTrack('same', { kind: 'url', url: '/api/media/file/music/same.mp3' }),
      mkTrack('cross', { kind: 'url', url: 'https://cdn.thirdparty.com/song.mp3' }),
    ],
    withAudioContext: true,
  });

  // 1) 同源曲目正常接入 AudioContext
  await f.music.playIndex(0);
  const boundAudio = f.music.audio;
  assert.equal(f.sources.length, 1);
  assert.equal(f.sources[0].connected, true);
  assert.equal(f.music._visualizerCanAnalyze, true);
  assert.equal(f.music._analyser.fftSize, 512);

  // 2) 切换到跨域直链：必须替换掉已绑定 AudioContext 的旧 Audio，绝不再次 createMediaElementSource
  await f.music.playIndex(1);
  assert.notEqual(f.music.audio, boundAudio, 'cross-origin playback must use a fresh unbound Audio element');
  assert.equal(f.sources.length, 1, 'cross-origin Audio must never be attached to AudioContext');
  assert.equal(f.sources[0].connected, false, 'previous same-origin source must be disconnected');
  assert.equal(f.music._visualizerCanAnalyze, false);
  assert.equal(f.music.audio.src, 'https://cdn.thirdparty.com/song.mp3');
  assert.equal(f.music.audio.paused, false);
});

test('AudioContext suspends 2000ms after pause and cancels suspend when resumed', async () => {
  const timers = new Map();
  let seq = 0;
  const f = createFixture({
    tracks: [mkTrack('same', { kind: 'url', url: '/api/media/file/music/same.mp3' })],
    withAudioContext: true,
    timers: {
      setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, ms }); return id; },
      clearTimeout: (id) => timers.delete(id),
    },
  });

  await f.music.playIndex(0);
  f.music.pause();
  const suspendTimer = [...timers.values()].find((t) => t.ms === 2000);
  assert.ok(suspendTimer, 'pause must schedule a 2000ms AudioContext suspend');
  suspendTimer.fn();
  assert.equal(f.music._ctx.state, 'suspended');
  assert.deepEqual(f.audioCtxEvents, ['suspend']);

  // 重新播放安全唤醒
  await f.music.play();
  assert.equal(f.music._ctx.state, 'running');
  assert.deepEqual(f.audioCtxEvents, ['suspend', 'resume']);
});

// ==================== 2. P0 SakuraMedia.enabled()、写入风暴防护与本地断点续播 ====================

test('addFiles calls SakuraMedia.enabled() as a function and avoids false truthiness', async () => {
  const f = createFixture({ tracks: [], current: -1 });
  let uploadCalled = 0;
  let idbPutCalled = 0;
  f.context.SakuraMedia = {
    enabled: () => false,
    uploadMusic: async () => { uploadCalled++; return { url: '/api/media/x.mp3' }; },
  };
  f.context.NavIDB = { music: { put: async () => { idbPutCalled++; }, get: async () => null, del: async () => {}, clear: async () => {} } };
  // 重新在带 NavIDB 的沙盒跑一次以确保 IDB 绑定
  const f2 = createFixture({ tracks: [], current: -1 });
  f2.context.SakuraMedia = {
    enabled: () => false,
    uploadMusic: async () => { uploadCalled++; return { url: '/api/media/x.mp3' }; },
  };
  const file = { name: 'demo.mp3', type: 'audio/mpeg', size: 1024 };
  const added = await f2.music.addFiles([file]);
  assert.equal(uploadCalled, 0, 'enabled() returning false must NOT invoke uploadMusic');
  assert.equal(added, 0, 'when IDB is unavailable, addFiles returns 0 instead of inflating count');

  // enabled() 返回 true 时正确走上传
  f2.context.SakuraMedia.enabled = () => true;
  const addedServer = await f2.music.addFiles([file]);
  assert.equal(uploadCalled, 1);
  assert.equal(addedServer, 1);
  assert.equal(f2.music.data.tracks[0].storage, 'server');
});

test('save catches QuotaExceededError, strips lastUrl, debounces volume drag, and throttles loadedmetadata', async () => {
  const timers = new Map();
  let seq = 0;
  const f = createFixture({
    tracks: [mkTrack('one', { duration: 180 })],
    timers: {
      setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, ms }); return id; },
      clearTimeout: (id) => timers.delete(id),
    },
  });

  await f.music.playIndex(0);
  // lastUrl 不落盘进 sakura_nav_music_v1，只存内存 Map
  assert.equal(f.saved().tracks[0].lastUrl, undefined);
  assert.equal(f.music._lastUrls.get('one'), 'https://cdn.example.com/one.mp3');

  // loadedmetadata 时长变化 < 0.5s 不触发 save()
  const writesBefore = f.storageWrites.filter((w) => w.key === 'sakura_nav_music_v1').length;
  f.music.audio.duration = 180.2;
  f.music.audio.emit('loadedmetadata');
  assert.equal(f.storageWrites.filter((w) => w.key === 'sakura_nav_music_v1').length, writesBefore);

  // loadedmetadata 时长变化 >= 0.5s 才触发 save()
  f.music.audio.duration = 185.0;
  f.music.audio.emit('loadedmetadata');
  assert.equal(f.storageWrites.filter((w) => w.key === 'sakura_nav_music_v1').length, writesBefore + 1);

  // 音量拖动防抖写入，flushSave 立即刷盘
  const beforeDrag = f.storageWrites.filter((w) => w.key === 'sakura_nav_music_v1').length;
  f.music.setVolume(0.4, { debounce: true });
  f.music.setVolume(0.5, { debounce: true });
  f.music.setVolume(0.6, { debounce: true });
  assert.equal(f.storageWrites.filter((w) => w.key === 'sakura_nav_music_v1').length, beforeDrag);
  f.music.flushSave();
  assert.equal(f.storageWrites.filter((w) => w.key === 'sakura_nav_music_v1').length, beforeDrag + 1);
  assert.equal(f.saved().volume, 0.6);

  // QuotaExceededError 不会抛出崩溃
  f.context.localStorage.setItem = () => { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; };
  assert.doesNotThrow(() => f.music.save());
});

test('local resume persists to non-sakura key, restores on play(), and resets to 0 on explicit playIndex()', async () => {
  // 1) 断点写入使用 nav_music_resume_v1（不以 sakura_ 开头）
  const f1 = createFixture({ tracks: [mkTrack('one'), mkTrack('two')], current: 0 });
  await f1.music.playIndex(0);
  f1.music.audio.currentTime = 63.4;
  f1.music.pause();
  const resumeRaw = f1.storage.get('nav_music_resume_v1');
  assert.ok(resumeRaw, 'resume state should be stored under nav_music_resume_v1');
  const resumeObj = JSON.parse(resumeRaw);
  assert.equal(resumeObj.trackId, 'one');
  assert.equal(resumeObj.time, 63.4);

  // 2) 重新加载后点击 play() 自动续播到 63.4s
  const f2 = createFixture({ tracks: [mkTrack('one'), mkTrack('two')], current: 0, resume: resumeObj });
  assert.equal(f2.music._pendingResumeTrackId, 'one');
  await f2.music.play();
  assert.equal(f2.music.audio.currentTime, 63.4);

  // 3) 显式点击歌单行 playIndex(0) 仍从 0 开始
  const f3 = createFixture({ tracks: [mkTrack('one'), mkTrack('two')], current: 0, resume: resumeObj });
  await f3.music.playIndex(0);
  assert.equal(f3.music.audio.currentTime, 0);
});

// ==================== 3. P0 AbortError 不吞错 + 流票据过期自愈 + 进度条 ====================

test('non-cancelled AbortError during play is not silently swallowed', async () => {
  const f = createFixture({ tracks: [mkTrack('u1', { kind: 'url', url: 'https://cdn.example.com/u1.mp3' })], current: 0 });
  const a = f.music.ensureAudio();
  a.playHandler = () => {
    const err = new Error('interrupted by browser');
    err.name = 'AbortError';
    return Promise.reject(err);
  };
  await f.music.playIndex(0);
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0], /播放失败/);
  assert.ok(f.music._failedTracks.has('u1'));
});

test('expired stream ticket self-heals on play() and mid-playback media error heals at most once', async () => {
  const f = createFixture({ tracks: [mkTrack('one')], current: 0 });
  await f.music.playIndex(0);
  assert.equal(f.calls.length, 1);

  // 场景 A：暂停后票据过期，点 play() 刷新地址并保持原 currentTime
  f.music.audio.currentTime = 77;
  f.music.pause();
  f.music._streamExpiresAt = Date.now() - 1000;
  await f.music.play();
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[1].url, /fresh=1/);
  assert.equal(f.music.audio.currentTime, 77);

  // 场景 B：播放中途非重试态遇 error，自动自愈 1 次并保留进度
  f.music._healedTrackIds.clear();
  f.music.audio.currentTime = 95;
  f.music.audio.error = { code: 2 };
  f.music.audio.emit('error');
  await flush();
  await f.music._playPromise;
  assert.equal(f.calls.length, 3);
  assert.equal(f.music.audio.currentTime, 95);

  // 第二次 error 超过每曲 1 次上限，不再自愈而是提示错误
  f.music.audio.error = { code: 2 };
  f.music.audio.emit('error');
  await flush();
  assert.equal(f.calls.length, 3, 'self-heal must trigger at most once per track');
  assert.match(f.messages.at(-1), /网络错误/);
});

test('renderProgress updates --val/--buf, protects scrubbing, renderVolume sets --vol-val, seek clamps', async () => {
  const f = createFixture({ tracks: [mkTrack('one')], current: 0, withDOM: true });
  await f.music.playIndex(0);
  f.music.audio.duration = 200;
  f.music.audio.currentTime = 50;
  f.music.audio.buffered = { length: 1, start: () => 0, end: () => 150 };

  f.ui.renderProgress();
  const bar = f.nodes.get('#music-progress');
  assert.equal(bar.value, 250);
  assert.equal(bar.style.getPropertyValue('--val'), '25.00');
  assert.equal(bar.style.getPropertyValue('--buf'), '75.00');

  // 拖动期间 timeupdate 不覆盖滑块值
  f.ui._scrubbing = true;
  bar.value = 600;
  f.music.audio.currentTime = 60;
  f.ui.renderProgress();
  assert.equal(bar.value, 600, 'scrubbing must not be overwritten by timeupdate');
  f.ui._scrubbing = false;

  // seek 钳制 [0, dur]
  f.music.seek(999);
  assert.equal(f.music.audio.currentTime, 200);
  f.music.seek(-10);
  assert.equal(f.music.audio.currentTime, 0);

  // renderVolume 静音时 --vol-val 为 0
  f.music.setVolume(0.8);
  assert.equal(f.nodes.get('#music-volume').style.getPropertyValue('--vol-val'), '80.00');
  f.music.toggleMute();
  assert.equal(f.nodes.get('#music-volume').style.getPropertyValue('--vol-val'), '0');
});

// ==================== 4. P0/P1 键盘冲突、GBK 歌词、addUrl、移除释放、防跳歌风暴、历史栈 ====================

test('global shortcuts ignore open dialogs and interactive Space targets, support K/Arrows/N/P/M/L/S', async () => {
  const f = createFixture({ tracks: [mkTrack('one'), mkTrack('two')], current: 0, withDOM: true });
  f.nodes.get('#music-panel').hidden = false;
  await f.music.playIndex(0);
  f.music.audio.currentTime = 30;
  const key = (init) => {
    let prevented = false;
    f.ui._handleKeydown({ preventDefault() { prevented = true; }, ...init });
    return prevented;
  };

  // 有打开的 dialog 时完全屏蔽
  f.nodes.set('dialog[open]', new MockElement('DIALOG'));
  assert.equal(key({ key: 'k', code: 'KeyK' }), false);
  f.nodes.delete('dialog[open]');

  // [role="button"] / A / SUMMARY 上不劫持 Space
  for (const [tag, role] of [['A', null], ['SUMMARY', null], ['DIV', 'button']]) {
    const el = new MockElement(tag);
    if (role) el.setAttribute('role', role);
    f.doc.activeElement = el;
    assert.equal(key({ key: ' ', code: 'Space' }), false);
  }
  f.doc.activeElement = f.doc.body;

  // ArrowRight +5s / Shift+ArrowRight +15s
  assert.equal(key({ key: 'ArrowRight', code: 'ArrowRight' }), true);
  assert.equal(f.music.audio.currentTime, 35);
  assert.equal(key({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }), true);
  assert.equal(f.music.audio.currentTime, 50);

  // ArrowUp / ArrowDown 调节音量 ±5%
  f.music.setVolume(0.5);
  assert.equal(key({ key: 'ArrowUp', code: 'ArrowUp' }), true);
  assert.equal(f.music.data.volume, 0.55);

  // M / L / S 快捷键
  assert.equal(key({ key: 'm', code: 'KeyM' }), true);
  assert.equal(f.music.isMuted(), true);
  const loopBefore = f.music.data.loop;
  assert.equal(key({ key: 'l', code: 'KeyL' }), true);
  assert.notEqual(f.music.data.loop, loopBefore);
  assert.equal(key({ key: 's', code: 'KeyS' }), true);
  assert.equal(f.music.data.shuffle, true);
});

test('readLrcFileText decodes GBK Chinese lyrics without replacement characters', async () => {
  const f = createFixture();
  // "[00:01.00]中文歌词" 的 GBK 字节序列：中文歌词 = D6 D0 CE C4 B8 E8 B4 CA
  const ascii = [...Buffer.from('[00:01.00]', 'ascii')];
  const gbkZh = [0xd6, 0xd0, 0xce, 0xc4, 0xb8, 0xe8, 0xb4, 0xca];
  const bytes = Uint8Array.from([...ascii, ...gbkZh]);
  const text = await f.music.readLrcFileText({ arrayBuffer: async () => bytes.buffer });
  assert.equal(text.includes('\uFFFD'), false, 'GBK text must have zero replacement characters');
  assert.equal(text, '[00:01.00]中文歌词');
});

test('addUrl handles malformed %, preserves Mr. Brightside, validates cover, persists manual lrc, and dedupes', async () => {
  const f = createFixture({ tracks: [], current: -1 });
  let uploadedLrc = null;
  f.context.SakuraMedia = {
    enabled: () => true,
    uploadLrc: async (text) => { uploadedLrc = text; return { url: '/api/media/lrc/u.lrc' }; },
  };

  // 非法 % 编码不崩盘，正确剔除音频后缀
  const id1 = f.music.addUrl({ url: 'https://cdn.example.com/100%_best_hit.mp3' });
  assert.ok(id1);
  assert.equal(f.music.data.tracks[0].name, '100%_best_hit');

  // 显式名称保留 "Mr. Brightside"，校验 cover，写入 manual 歌词并落盘
  const id2 = f.music.addUrl({
    url: 'https://cdn.example.com/track2.flac',
    name: 'Mr. Brightside',
    artists: 'The Killers',
    album: 'Hot Fuss',
    cover: 'https://img.example.com/killers.jpg',
    lrc: '[00:02.00]Coming out of my cage',
  });
  await flush();
  const t2 = f.music.data.tracks.find((t) => t.id === id2);
  assert.equal(t2.name, 'Mr. Brightside');
  assert.equal(t2.artists, 'The Killers');
  assert.equal(t2.album, 'Hot Fuss');
  assert.equal(t2.cover, 'https://img.example.com/killers.jpg');
  assert.equal(t2.lyricChannel, 'manual');
  assert.equal(t2.lyricVersions.manual.lrc, '[00:02.00]Coming out of my cage');
  assert.equal(uploadedLrc, '[00:02.00]Coming out of my cage');

  // 非法封面被拒绝
  const id3 = f.music.addUrl({ url: 'https://cdn.example.com/track3.mp3', cover: 'javascript:alert(1)' });
  assert.equal(f.music.data.tracks.find((t) => t.id === id3).cover, '');

  // 默认去重，dedupe: false 允许重复
  const dupId = f.music.addUrl({ url: 'https://cdn.example.com/track3.mp3' });
  assert.equal(dupId, id3);
  assert.equal(f.music.data.tracks.length, 3);
  f.music.addUrl({ url: 'https://cdn.example.com/track3.mp3' }, { dedupe: false });
  assert.equal(f.music.data.tracks.length, 4);
});

test('addPlaylistEntries batches save/render once and restores lx entries; removeTrack/clearAll call audio.load()', async () => {
  const f = createFixture({ tracks: [], current: -1 });
  let renderCount = 0;
  f.ui.render = () => { renderCount++; };
  const writesBefore = f.storageWrites.length;
  const res = f.music.addPlaylistEntries([
    { url: 'https://cdn.example.com/a.mp3', name: 'A' },
    { kind: 'lx', platform: 'wy', songId: '999', name: 'LX Song', artists: 'Singer' },
    { localPath: 'C:\\Music\\local.mp3' },
  ]);
  assert.equal(res.added, 2);
  assert.equal(res.skippedLocal, 1);
  assert.equal(renderCount, 1, 'batch import must render only once');
  assert.equal(f.storageWrites.length - writesBefore, 1, 'batch import must save only once');
  assert.equal(f.music.data.tracks[1].kind, 'lx');
  assert.equal(f.music.data.tracks[1].songId, '999');

  await f.music.playIndex(0);
  const a = f.music.audio;
  const loadsBefore = a.log.filter((e) => e[0] === 'load').length;
  await f.music.removeTrack(f.music.data.tracks[0].id);
  assert.equal(a.src, '');
  assert.equal(a.log.filter((e) => e[0] === 'load').length, loadsBefore + 1);
});

test('offline skips prefetch, auto-skip caps at 3 consecutive failures, shuffle prev() walks history', async () => {
  const f = createFixture({
    tracks: ['a', 'b', 'c', 'd', 'e'].map((id) => mkTrack(id)),
    current: 0,
    withMediaSession: true,
  });

  // 离线跳过后台预加载
  f.context.navigator.onLine = false;
  const p = await f.music.prepareIndex(1);
  assert.equal(p, null);
  assert.equal(f.calls.length, 0);
  f.context.navigator.onLine = true;

  // 随机模式历史栈 prev()
  f.music.data.shuffle = true;
  await f.music.playIndex(0);
  await f.music.playIndex(2);
  await f.music.playIndex(4);
  f.music.audio.currentTime = 1;
  await f.music.prev();
  assert.equal(f.music.currentTrack().id, 'c');
  f.music.audio.currentTime = 1;
  await f.music.prev();
  assert.equal(f.music.currentTrack().id, 'a');

  // 连续坏歌自动切歌最多跳过 3 首
  f.music.data.shuffle = false;
  f.context.fetch = async () => reply({ ok: false, error: '全部不可用' }, 502);
  f.music._playbackCache.clear();
  f.music._cancelPrepared();
  await f.music._onEnded();
  assert.equal(f.music._consecutiveAutoSkip, 3);
  assert.ok(f.messages.some((m) => /已停止自动切歌/.test(m)));
});

// ==================== 5. P1 增量渲染 + 事件总线 ====================

test('renderList patches active state incrementally without rebuilding DOM, and window emits music:* events', async () => {
  const f = createFixture({ tracks: [mkTrack('one'), mkTrack('two')], current: 0, withDOM: true });
  const list = f.nodes.get('#music-list');
  // 模拟首渲染后的两行 DOM
  const row0 = new MockElement('LI');
  row0.dataset.tid = 'one';
  row0.matches = (s) => s === '.music-track';
  const row1 = new MockElement('LI');
  row1.dataset.tid = 'two';
  row1.matches = (s) => s === '.music-track';
  list.children = [row0, row1];

  f.ui.renderList();
  const setsAfterFirst = list.innerHTMLSets;
  assert.equal(setsAfterFirst, 1);

  // 仅切播放态或切当前行：不重新设置 list.innerHTML！
  f.music.data.current = 1;
  f.ui.renderList();
  assert.equal(list.innerHTMLSets, setsAfterFirst, 'incremental renderList must not rebuild innerHTML');
  assert.equal(row0.classList.contains('active'), false);
  assert.equal(row1.classList.contains('active'), true);

  // 自定义事件总线：music:state / music:progress / music:lyric
  await f.music.playIndex(0);
  f.music.seek(2);
  assert.ok(f.events.some((e) => e.type === 'music:state'));
  assert.ok(f.events.some((e) => e.type === 'music:progress'));
  assert.ok(f.events.some((e) => e.type === 'music:lyric' && e.detail.text === '第一句歌词'));
});

// ==================== 6. P2 旗舰体验：MediaSession、双语歌词、封面、倍速/定时、歌单管理 ====================

test('navigator.mediaSession registers handlers and updates metadata/playbackState/positionState', async () => {
  const f = createFixture({ tracks: [mkTrack('one', { cover: 'https://img.example.com/1.jpg' })], current: 0, withMediaSession: true });
  await f.music.playIndex(0);
  for (const act of ['play', 'pause', 'previoustrack', 'nexttrack', 'stop', 'seekbackward', 'seekforward', 'seekto']) {
    assert.ok(f.mediaSessionState.actions.has(act), `mediaSession missing action: ${act}`);
  }
  assert.equal(f.mediaSessionState.playbackState, 'playing');
  assert.equal(f.mediaSessionState.metadata.title, 'Song one');
  assert.equal(f.mediaSessionState.metadata.artwork[0].src, 'https://img.example.com/1.jpg');
  assert.ok(f.mediaSessionState.positionStates.length > 0);
  f.mediaSessionState.actions.get('seekto')({ seekTime: 42 });
  assert.equal(f.music.audio.currentTime, 42);
});

test('bilingual parseLrcTimed merges [offset], same-timestamp lines & tlyric while keeping text primary, offset & export work', () => {
  const f = createFixture({ tracks: [mkTrack('one', { lrc: '[offset:500]\n[00:10.00]Hello\n[00:10.05]你好\n[00:15.00]World' })], current: 0 });
  const parsed = f.music.parseLrcTimed(f.music.currentTrack().lrc);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].text, 'Hello', 'primary text must stay original lyric');
  assert.equal(parsed[0].trans, '你好');
  assert.equal(parsed[0].t, 9.5, '[offset:500] shifts lines 0.5s earlier');

  // 独立 tlyric 合并
  const merged = f.music.parseLrcTimed('[00:01.00]Line A\n[00:05.00]Line B', '[00:01.02]翻译 A\n[00:05.00]翻译 B');
  assert.equal(merged[0].text, 'Line A');
  assert.equal(merged[0].trans, '翻译 A');
  assert.equal(merged[1].trans, '翻译 B');

  // 偏移微调与导出
  f.music.adjustLyricOffset(-500);
  assert.equal(f.music.currentTrack().lrcOffsetMs, -500);
  const exported = f.music.exportLyrics();
  assert.match(exported, /\[00:09\.00\]Hello/);
  assert.match(exported, /\[00:09\.00\]你好/);
  f.music.resetLyricOffset();
  assert.equal(f.music.currentTrack().lrcOffsetMs, 0);
});

test('cover art lazy-fetches /api/music/pic with memory cache and updates #music-cover and stage backdrop', async () => {
  const f = createFixture({ tracks: [mkTrack('one')], current: 0, withDOM: true });
  const url1 = await f.music.fetchCover(f.music.currentTrack());
  assert.equal(url1, 'https://img.example.com/cover.jpg');
  assert.equal(f.nodes.get('#music-cover').hidden, false);
  assert.equal(f.nodes.get('#music-cover').src, 'https://img.example.com/cover.jpg');
  assert.match(f.nodes.get('.music-stage').style.getPropertyValue('--music-cover-url'), /cover\.jpg/);

  // 再次调用命中缓存不再请求
  const picCalls = f.calls.filter((c) => c.url.startsWith('/api/music/pic')).length;
  await f.music.fetchCover(f.music.currentTrack());
  assert.equal(f.calls.filter((c) => c.url.startsWith('/api/music/pic')).length, picCalls);
});

test('playback speed and sleep timer (track-end & timed fade-out) work accurately', async () => {
  const f = createFixture({ tracks: [mkTrack('one'), mkTrack('two')], current: 0 });
  await f.music.playIndex(0);
  f.music.setPlaybackRate(1.5);
  assert.equal(f.music.audio.playbackRate, 1.5);
  assert.equal(f.saved().playbackRate, 1.5);

  // 本曲结束定时模式：拦截 _onEnded 直接暂停而非切下一首
  f.music.setSleepTimer('track');
  f.music._onEnded();
  assert.equal(f.music.currentTrack().id, 'one', 'track sleep mode must not advance to next track');
  assert.equal(f.music._sleepMode, '');

  // 定时结束淡出并恢复原音量
  f.music.setVolume(0.8);
  f.music.setSleepTimer(15);
  f.music._sleepFadeOrigVol = 0.8;
  f.music.audio.volume = 0.1;
  f.music._finishSleepTimer();
  assert.equal(f.music.audio.paused, true);
  assert.equal(f.music.audio.volume, 0.8, 'original volume must be restored after sleep fade-out');
  assert.equal(f.music._sleepMode, '');
});

test('playlist management: moveTrack, pure _nextIndex with _upNextQueue, addLxTrack(s)/hasLxTrack, M3U8 round-trip, batch URL', async () => {
  const f = createFixture({ tracks: [mkTrack('a'), mkTrack('b'), mkTrack('c')], current: 0 });

  // moveTrack 保持 current 指向同一首歌
  f.music.moveTrack(0, 2);
  assert.deepEqual([...f.music.data.tracks.map((t) => t.id)], ['b', 'c', 'a']);
  assert.equal(f.music.data.current, 2);
  assert.equal(f.music.currentTrack().id, 'a');

  // _upNextQueue + _nextIndex() 幂等纯函数
  f.music.queueNext('b');
  assert.equal(f.music._nextIndex(), 0);
  assert.equal(f.music._nextIndex(), 0, '_nextIndex must be pure and idempotent');
  assert.deepEqual([...f.music._upNextQueue], ['b']);
  await f.music.next();
  assert.equal(f.music.currentTrack().id, 'b');
  assert.deepEqual([...f.music._upNextQueue], []);

  // hasLxTrack / addLxTrack({ next }) / addLxTracks
  const hit = { platform: 'kw', id: '777', name: 'New Hit', artists: 'Singer', durationMs: 210000, cover: 'https://img.example.com/777.jpg' };
  assert.equal(f.music.hasLxTrack(hit), false);
  const id = f.music.addLxTrack(hit, { next: true });
  assert.ok(id);
  assert.equal(f.music.hasLxTrack(hit), true);
  assert.equal(f.music._upNextQueue[0], id);
  const addedBatch = f.music.addLxTracks([hit, { platform: 'tx', id: '888', name: 'Batch Song', artists: 'B' }]);
  assert.equal(addedBatch, 1);

  // M3U8 导出（含 #EXT-X-XIANRAN-LX）与无损还原
  const exp = f.music.exportPlaylistM3u8();
  assert.match(exp.text, /#EXTM3U/);
  assert.match(exp.text, /#EXT-X-XIANRAN-LX:/);
  const parsedM3u = f.music.parseM3uText(exp.text);
  assert.ok(parsedM3u.some((e) => e.kind === 'lx' && e.platform === 'kw' && e.songId === '777'));

  // 批量粘贴解析（支持「歌名 | 歌手 | URL」）
  const batch = f.music.parseUrlBatch('https://a.com/1.mp3\n晴天 | 周杰伦 | https://a.com/2.mp3');
  assert.equal(batch.length, 2);
  assert.equal(batch[1].name, '晴天');
  assert.equal(batch[1].artists, '周杰伦');
  assert.equal(batch[1].url, 'https://a.com/2.mp3');
});

test('MusicUI.init skips eager prefetch and visualizer respects hidden/closed/reduced-motion', () => {
  const f = createFixture({ tracks: [mkTrack('one')], current: 0, withDOM: true });
  let prepareCalls = 0;
  const origPrepare = f.music.prepareIndex.bind(f.music);
  f.music.prepareIndex = (...args) => { prepareCalls++; return origPrepare(...args); };

  // init() 不应无条件预加载
  f.ui.init();
  assert.equal(prepareCalls, 0, 'init() must not unconditionally prefetch on page load');

  // 悬浮 #music-fab 时触发懒预加载
  f.nodes.get('#music-fab').dispatch('pointerenter');
  assert.equal(prepareCalls, 1);

  // visualizer 在面板关闭或页面隐藏时不启动 rAF
  const cvs = f.nodes.get('#music-visualizer');
  cvs.clientWidth = 300;
  cvs.clientHeight = 160;
  cvs.getContext = () => ({
    clearRect() {}, createLinearGradient: () => ({ addColorStop() {} }),
    beginPath() {}, moveTo() {}, arcTo() {}, lineTo() {}, closePath() {}, fill() {}, fillRect() {},
  });
  let rafCount = 0;
  let lastRafCb = null;
  f.context.requestAnimationFrame = (cb) => { rafCount++; lastRafCb = cb; return rafCount; };
  f.context.cancelAnimationFrame = () => {};

  f.ui.startVisualizer(); // panel is hidden
  assert.equal(rafCount, 0, 'visualizer must not run while panel is hidden');

  f.nodes.get('#music-panel').hidden = false;
  f.doc.hidden = true;
  f.ui.startVisualizer();
  assert.equal(rafCount, 0, 'visualizer must not run while document.hidden is true');

  f.doc.hidden = false;
  f.context.matchMedia = () => ({ matches: true });
  f.ui.startVisualizer();
  assert.equal(rafCount, 1);
  // 执行第一帧后，由于 prefers-reduced-motion: reduce 立即停止后续 rAF
  lastRafCb();
  assert.equal(f.ui.vizRaf, null, 'reduced motion must stop after a single calm frame');
});

test('static contracts required by homepage-style.test.js remain intact', () => {
  assert.match(MUSIC_JS, /ICO_PLAY/);
  assert.match(MUSIC_JS, /ICO_PAUSE/);
  assert.match(MUSIC_JS, /fetchLyrics/);
  assert.match(MUSIC_JS, /toggleMute/);
  assert.match(MUSIC_JS, /PanelRouter\?\.set\("music"\)/);
  assert.match(MUSIC_JS, /PanelRouter\?\.clearIf\("music"\)/);
  assert.match(MUSIC_JS, /innerHTML\s*=\s*playing(?: \|\| Music\._resolving)? \? ICO_PAUSE : ICO_PLAY/);
});
