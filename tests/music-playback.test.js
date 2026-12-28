const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

const flush = () => new Promise(setImmediate);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const reply = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const track = id => ({ id, kind: 'lx', platform: 'kw', songId: id, name: id, artists: '测试歌手', lrc: '[00:01.00]已保存歌词' });
const address = (id, sourceId = 'source01') => ({ ok: true, sourceId, sourceName: sourceId, url: 'https://cdn.example.com/' + id + '.mp3', proxy: '/api/music/stream/' + id, expiresAt: Date.now() + 600000 });

class FakeAudio {
  constructor() { this.src = ''; this.paused = true; this.currentTime = 0; this.duration = 120; this.listeners = new Map(); this.log = []; }
  addEventListener(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, new Set()); this.listeners.get(event).add(fn); }
  removeEventListener(event, fn) { this.listeners.get(event)?.delete(fn); }
  emit(event) { for (const fn of [...(this.listeners.get(event) || [])]) fn(); }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  load() { this.log.push(['load', this.src]); this.error = null; }
  pause() { this.paused = true; this.emit('pause'); }
  play() {
    this.log.push(['play', this.src]);
    if (this.playHandler) return this.playHandler(this.src);
    this.paused = false;
    this.emit('play');
    queueMicrotask(() => this.emit('playing'));
    return Promise.resolve();
  }
}

function playerFixture(ids = ['one'], timers = {}) {
  const storage = new Map([['sakura_nav_music_v1', JSON.stringify({ tracks: ids.map(track), current: 0, loop: 'none' })]]);
  const calls = [], messages = [];
  const context = {
    Audio: FakeAudio, AbortController, URLSearchParams, URL, Date, console,
    setTimeout: timers.setTimeout || setTimeout, clearTimeout: timers.clearTimeout || clearTimeout,
    document: { querySelector: () => null }, addEventListener() {},
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    toast: message => messages.push(message),
    fetch: async (url, init) => { calls.push({ url, ...init }); return reply(address(new URL(url, 'https://nav.example').searchParams.get('id'))); },
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/music.js'), 'utf8'), context);
  for (const method of ['render', 'renderLyrics', 'renderProgress', 'loadLyricSources']) context.MusicUI[method] = () => {};
  context.Music.load();
  return { music: context.Music, context, calls, messages, storage };
}

test('the new media source is loaded before play, and the previous song stops immediately', async () => {
  const f = playerFixture();
  const audio = f.music.ensureAudio();
  audio.src = 'https://cdn.example.com/previous.mp3';
  audio.paused = false;
  const response = deferred();
  f.context.fetch = () => response.promise;
  const job = f.music.playIndex(0);
  assert.equal(audio.paused, true);
  assert.equal(audio.src, '');
  response.resolve(reply(address('one')));
  await job;
  assert.deepEqual(audio.log.filter(entry => entry[0] === 'play'), [['play', '/api/music/stream/one']]);
  assert.ok(audio.log.findIndex(entry => entry[0] === 'load' && entry[1] === audio.src) < audio.log.findIndex(entry => entry[0] === 'play'));
  assert.equal(f.music._resolving, false);
  assert.equal(f.music._playingTrackId, 'one');
});

test('the next song is prepared and switching consumes its cached address', async () => {
  const f = playerFixture(['one', 'two']);
  await f.music.playIndex(0);
  await flush();
  assert.equal(f.calls.length, 2);
  await f.music.next();
  assert.equal(f.calls.length, 2, 'switching to the prefetched song must not resolve it again');
  assert.equal(f.music.audio.src, '/api/music/stream/two');
  assert.equal(f.music.audio.paused, false);
  assert.equal(f.messages.length, 0);
});

test('clicking a song whose prefetch is pending joins that request', async () => {
  const f = playerFixture(['one', 'two']);
  const pending = deferred();
  const original = f.context.fetch;
  f.context.fetch = (url, init) => {
    if (new URL(url, 'https://nav.example').searchParams.get('id') !== 'two') return original(url, init);
    f.calls.push({ url, ...init });
    return pending.promise;
  };
  await f.music.playIndex(0);
  await flush();
  const job = f.music.next();
  await flush();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].signal.aborted, false);
  pending.resolve(reply(address('two')));
  await job;
  assert.equal(f.music.audio.src, '/api/music/stream/two');
  assert.equal(f.music._urlRequests.size, 0);
});

test('rapid one/two/one selection cancels obsolete requests and ignores their late results', async () => {
  const f = playerFixture(['one', 'two']);
  f.music.data.loop = 'one';
  const pending = [];
  f.context.fetch = (url, init) => { const response = deferred(); pending.push({ ...response, url, ...init }); return response.promise; };
  const first = f.music.playIndex(0);
  await flush();
  const second = f.music.playIndex(1);
  await flush();
  const third = f.music.playIndex(0);
  await flush();
  assert.equal(pending.length, 3);
  assert.equal(pending[0].signal.aborted, true);
  assert.equal(pending[1].signal.aborted, true);
  pending[0].resolve(reply(address('obsolete-one', 'old-source')));
  pending[1].resolve(reply(address('obsolete-two', 'old-source')));
  await flush();
  assert.equal(f.music.audio.src, '');
  pending[2].resolve(reply(address('current-one', 'new-source')));
  await Promise.all([first, second, third]);
  assert.equal(f.music.audio.src, '/api/music/stream/current-one');
  assert.equal(f.music.currentTrack().sourceName, 'new-source');
  assert.equal(f.messages.length, 0);
});

test('repeated clicks share a pending request and replay loaded media immediately', async () => {
  const f = playerFixture();
  const pending = deferred();
  f.context.fetch = (url, init) => { f.calls.push({ url, ...init }); return pending.promise; };
  const first = f.music.playIndex(0);
  const second = f.music.playIndex(0);
  assert.equal(first, second);
  await flush();
  assert.equal(f.calls.length, 1);
  pending.resolve(reply(address('one')));
  await first;
  f.music.audio.currentTime = 45;
  await f.music.playIndex(0);
  assert.equal(f.music.audio.currentTime, 0);
  assert.equal(f.calls.length, 1);
});

test('pausing while media buffers removes its waiters and cannot try a late alternative', async () => {
  const f = playerFixture();
  const audio = f.music.ensureAudio();
  audio.playHandler = () => new Promise(() => {});
  const job = f.music.playIndex(0);
  await flush();
  assert.equal(audio.src, '/api/music/stream/one');
  await f.music.togglePlay();
  await job;
  assert.equal(audio.src, '');
  assert.equal(audio.paused, true);
  assert.equal(audio.listeners.get('playing').size, 0);
  assert.equal(audio.listeners.get('error').size, 1, 'only the persistent media error handler remains');
  assert.equal(audio.log.filter(entry => entry[0] === 'play').length, 1);
  assert.equal(f.messages.length, 0);
});

test('unplayable cached addresses are discarded and their provider is excluded on retry', async () => {
  const f = playerFixture();
  const audio = f.music.ensureAudio();
  const normalPlay = audio.play.bind(audio);
  audio.playHandler = url => {
    if (url.includes('broken')) {
      audio.error = { code: 4 };
      audio.emit('error');
      return Promise.reject(new Error('bad media'));
    }
    audio.playHandler = null;
    return normalPlay();
  };
  f.music._playbackCache.set(f.music._playbackKey(f.music.currentTrack()), address('broken', 'broken01'));
  await f.music.playIndex(0);
  assert.equal(f.calls.length, 1);
  const params = new URL(f.calls[0].url, 'https://nav.example').searchParams;
  assert.equal(params.get('fresh'), '1');
  assert.equal(params.get('excludeSourceId'), 'broken01');
  assert.equal(audio.src, '/api/music/stream/one');
  assert.equal(f.music._playbackCache.get(f.music._playbackKey(f.music.currentTrack())).sourceId, 'source01');
});

test('clearing the list cancels resolution and prevents a late response from starting playback', async () => {
  const f = playerFixture();
  const pending = deferred();
  let signal;
  f.context.fetch = (url, init) => { signal = init.signal; return pending.promise; };
  const job = f.music.playIndex(0);
  await flush();
  await f.music.clearAll();
  assert.equal(signal.aborted, true);
  pending.resolve(reply(address('one')));
  await job;
  await flush();
  assert.equal(f.music.data.tracks.length, 0);
  assert.equal(f.music.audio.src, '');
  assert.equal(f.music._playbackCache.size, 0);
});

test('a timed-out address request ends the loading state and remains retryable', async () => {
  const scheduled = new Map();
  let sequence = 0;
  const f = playerFixture(['one'], { setTimeout: (fn, ms) => { const id = ++sequence; scheduled.set(id, { fn, ms }); return id; }, clearTimeout: id => scheduled.delete(id) });
  f.context.fetch = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const job = f.music.playIndex(0);
  await flush();
  [...scheduled.values()].find(timer => timer.ms === 14000).fn();
  await job;
  assert.equal(f.music._resolving, false);
  assert.equal(f.music._playController, null);
  assert.match(f.messages[0], /超时/);
  assert.equal(f.music.audio.src, '');
});

test('a prepared song stays silent and reuses the loaded audio element without calling load again', async () => {
  const f = playerFixture();
  const prepared = await f.music.prepareIndex(0);
  assert.equal(prepared.audio.paused, true);
  assert.equal(prepared.audio.preload, 'metadata');
  assert.equal(prepared.audio.log.filter(entry => entry[0] === 'play').length, 0);
  const loads = prepared.audio.log.filter(entry => entry[0] === 'load').length;
  const job = f.music.playIndex(0);
  assert.equal(prepared.audio.log.filter(entry => entry[0] === 'play').length, 1, 'prepared media must start within the click handler without awaiting a URL promise');
  await job;
  assert.equal(f.music.audio, prepared.audio);
  assert.equal(prepared.audio.log.filter(entry => entry[0] === 'load').length, loads, 'handoff must keep previously buffered media');
  assert.equal(f.calls.length, 1);
  assert.equal(f.music._preparedPlayback.size, 0);
});

test('metadata and errors from a prepared song cannot change or pause the active player', async () => {
  const f = playerFixture(['one', 'two']);
  await f.music.playIndex(0);
  await flush();
  const prepared = f.music._preparedPlayback.get(f.music._playbackKey(f.music.data.tracks[1]));
  prepared.audio.duration = 7;
  prepared.audio.emit('loadedmetadata');
  prepared.audio.error = { code: 4 };
  prepared.audio.emit('error');
  assert.equal(f.music.currentTrack().duration, 120);
  assert.equal(f.music.currentTrack().id, 'one');
  assert.equal(f.music.audio.paused, false);
  assert.equal(f.messages.length, 0);
  assert.equal(f.music._preparedPlayback.size, 0);
});

test('preparation is bounded and discarding a candidate releases its media request', async () => {
  const f = playerFixture(['one', 'two', 'three']);
  const one = await f.music.prepareIndex(0);
  await f.music.prepareIndex(1);
  await f.music.prepareIndex(2);
  assert.equal(f.music._preparedPlayback.size, 2);
  assert.equal(one.audio.src, '');
  assert.equal(one.controller.signal.aborted, true);
  f.music.pause();
  assert.equal(f.music._preparedPlayback.size, 0);
  assert.equal(f.music.audio, null, 'preparation alone must not create an active player');
});

test('shuffled next playback uses the prepared choice instead of drawing a new song', async () => {
  const f = playerFixture(['one', 'two', 'three']);
  f.music.data.shuffle = true;
  await f.music.playIndex(0);
  await flush();
  const nextId = f.music._nextTrackId;
  assert.notEqual(nextId, 'one');
  const nextTrack = f.music.data.tracks.find(track => track.id === nextId);
  const prepared = f.music._preparedPlayback.get(f.music._playbackKey(nextTrack));
  assert.ok(prepared?.audio);
  const nextRequests = () => f.calls.filter(call => new URL(call.url, 'https://nav.example').searchParams.get('id') === nextId).length;
  assert.equal(nextRequests(), 1);
  await f.music.next();
  assert.equal(f.music.currentTrack().id, nextId);
  assert.equal(f.music.audio, prepared.audio);
  assert.equal(nextRequests(), 1);
});

test('save-data preparation resolves an address without loading audio', async () => {
  const f = playerFixture();
  f.context.navigator = { connection: { saveData: true } };
  const prepared = await f.music.prepareIndex(0);
  assert.equal(prepared.audio, undefined);
  assert.equal(f.calls.length, 1);
  await f.music.playIndex(0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.music.audio.paused, false);
});

test('a prepared local server URL can start without any resolution request', async () => {
  const f = playerFixture();
  f.music.data.tracks[0] = { ...track('one'), kind: 'url', url: '/api/media/file/music/one.mp3' };
  const prepared = await f.music.prepareIndex(0);
  assert.equal(prepared.audio.src, '/api/media/file/music/one.mp3');
  await f.music.playIndex(0);
  assert.equal(f.music.audio, prepared.audio);
  assert.equal(f.calls.length, 0);
});

test('prepared audio handoff reconnects the analyser and keeps pause/resume working', async () => {
  const f = playerFixture(['one', 'two']);
  const sources = [];
  f.context.AudioContext = class {
    constructor() { this.state = 'running'; this.destination = {}; }
    createAnalyser() { return { connect() {}, frequencyBinCount: 128 }; }
    createMediaElementSource(audio) {
      const source = { audio, connected: false, connect() { this.connected = true; }, disconnect() { this.connected = false; } };
      assert.ok(!sources.some(source => source.audio === audio), 'an audio element cannot get two media source nodes');
      sources.push(source);
      return source;
    }
  };
  await f.music.prepareIndex(0);
  await f.music.playIndex(0);
  await flush();
  await f.music.next();
  assert.equal(sources.length, 2);
  assert.equal(sources[0].connected, false);
  assert.equal(sources[1].connected, true);
  f.music.pause();
  await f.music.play();
  assert.equal(sources.length, 2);
  assert.equal(f.music.audio.paused, false);
});

test('listening to a long song refreshes an expired next-song preparation before switching', async () => {
  const f = playerFixture(['one', 'two']);
  await f.music.playIndex(0);
  await flush();
  const currentAudio = f.music.audio;
  const key = f.music._playbackKey(f.music.data.tracks[1]);
  const old = f.music._preparedPlayback.get(key);
  old.data.expiresAt = Date.now() - 1;
  f.music._onTime();
  await flush();
  assert.equal(f.calls.length, 3);
  assert.equal(f.music.audio, currentAudio);
  assert.equal(currentAudio.paused, false);
  assert.equal(old.audio.src, '');
  const refreshed = f.music._preparedPlayback.get(key);
  assert.notEqual(refreshed.audio, old.audio);
  await f.music.next();
  assert.equal(f.music.audio, refreshed.audio);
  assert.equal(f.calls.length, 3, 'the eventual switch must use the refreshed preparation');
});

const musicModule = import(pathToFileURL(path.join(__dirname, '../server/music-lx.js')).href);
const gdModule = import(pathToFileURL(path.join(__dirname, '../server/music-gd.js')).href);
const source = (id, extra = {}) => ({ id, name: id, type: 'http-api', enabled: true, apiBase: 'https://example.com', urlPath: '{base}/' + id + '?quality={quality}&id={id}', ...extra });

async function serverFixture(t, sources = [], builtins = {}) {
  const mod = await musicModule;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-music-playback-'));
  const userId = Math.floor(Math.random() * 1e9);
  const dir = path.join(root, 'music-sources', String(userId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '_builtins.json'), JSON.stringify({ 'builtin-gd': false, 'builtin-native': false, ...builtins }));
  for (const rec of sources) fs.writeFileSync(path.join(dir, rec.id + '.json'), JSON.stringify(rec));
  const routes = new Map();
  const app = { get(url, ...handlers) { routes.set(url, handlers.at(-1)); }, post() {}, patch() {}, delete() {} };
  mod.registerMusicRoutes(app, { auth() {}, dataDir: root, isSafeHttpUrl: async () => true });
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true }); });
  const start = (query, route = '/api/music/url', params = {}) => {
    const req = Object.assign(new EventEmitter(), { user: { userId }, query, params, headers: {} });
    const res = Object.assign(new EventEmitter(), { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; this.writableFinished = true; return this; } });
    const promise = routes.get(route)(req, res);
    return { req, res, promise };
  };
  return { ...mod, dir, start, async request(query) { const request = start(query); await request.promise; return request.res; } };
}
const waitForAbort = signal => new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

test('a fast provider can lower quality while a slow provider is pending; losers are aborted', async t => {
  const f = await serverFixture(t, [source('slow0001'), source('fast0001')]);
  const calls = [];
  global.fetch = async (url, { signal }) => {
    calls.push({ url: String(url), signal });
    if (String(url).includes('slow0001')) return waitForAbort(signal);
    return reply(new URL(url).searchParams.get('quality') === '192k' ? { url: 'https://cdn.example.com/fast.mp3' } : {});
  };
  const began = Date.now();
  const res = await f.request({ platform: 'kw', id: '101', nofallback: '1' });
  assert.equal(res.body.sourceId, 'fast0001');
  assert.equal(res.body.quality, '192k');
  assert.ok(Date.now() - began < 500);
  assert.equal(calls.find(call => call.url.includes('slow0001')).signal.aborted, true);
  assert.equal(calls.filter(call => call.url.includes('slow0001')).length, 1);
});

test('matching fallback starts before a slow native provider times out', async t => {
  const f = await serverFixture(t, [], { 'builtin-gd': true, 'builtin-native': true });
  (await gdModule).resetGdTimeSync();
  let nativeSignal, searchTime;
  const began = Date.now();
  global.fetch = async (url, init) => {
    if (String(url).endsWith('/time')) return new Response(String(Date.now() / 1000));
    if (String(url).includes('music-api.gdstudio.xyz')) {
      const params = new URLSearchParams(init.body);
      if (params.get('types') === 'search') {
        searchTime = Date.now();
        return reply([{ id: 'cover', name: '测试歌曲', artist: ['错误歌手'] }, { id: 'match', name: '测试歌曲', artist: ['测试歌手'] }]);
      }
      assert.equal(params.get('id'), 'match');
      return reply({ url: 'https://cdn.example.com/matching.mp3' });
    }
    nativeSignal ||= init.signal;
    return waitForAbort(init.signal);
  };
  const res = await f.request({ platform: 'kw', id: '202', name: '测试歌曲 (Song Translation)', artists: '测试歌手' });
  assert.equal(res.body.ok, true);
  assert.equal(res.body.sourceId, 'builtin-gd');
  assert.equal(res.body.fallbackFrom, 'kw');
  assert.ok(searchTime - began < 1000, 'fallback should start without waiting for native timeout');
  assert.equal(nativeSignal.aborted, true);
});

test('identical requests share resolution and one disconnected listener does not cancel the other', async t => {
  const f = await serverFixture(t, [source('source01')]);
  const pending = deferred();
  let count = 0, signal;
  global.fetch = (url, init) => { count++; signal = init.signal; return pending.promise; };
  const query = { platform: 'kw', id: '303', nofallback: '1' };
  const one = f.start(query), two = f.start(query);
  await flush();
  assert.equal(count, 1);
  one.req.aborted = true;
  one.req.emit('aborted');
  assert.equal(signal.aborted, false);
  pending.resolve(reply({ url: 'https://cdn.example.com/shared.mp3' }));
  await Promise.all([one.promise, two.promise]);
  assert.equal(one.res.body, undefined);
  assert.equal(two.res.body.ok, true);
  const cached = await f.request(query);
  assert.equal(cached.body.cached, true);
  assert.equal(count, 1);
  assert.notEqual(cached.body.proxy, two.res.body.proxy, 'each listener receives a fresh stream ticket');
});

test('disconnecting all listeners aborts resolution and a later request can retry', async t => {
  const f = await serverFixture(t, [source('source01')]);
  let signal, count = 0;
  global.fetch = (url, init) => { count++; signal = init.signal; return count === 1 ? waitForAbort(signal) : Promise.resolve(reply({ url: 'https://cdn.example.com/retry.mp3' })); };
  const query = { platform: 'kw', id: '404', nofallback: '1' };
  const job = f.start(query);
  await flush();
  job.res.destroyed = true;
  job.res.emit('close');
  await job.promise;
  assert.equal(signal.aborted, true);
  assert.equal(job.res.body, undefined);
  const retry = await f.request(query);
  assert.equal(retry.body.ok, true);
  assert.equal(count, 2);
});

test('a disabled provider cannot serve an existing cached URL', async t => {
  const f = await serverFixture(t, [source('source01'), source('source02')]);
  global.fetch = async url => reply({ url: 'https://cdn.example.com/' + new URL(url).pathname.slice(1) + '.mp3' });
  const query = { platform: 'kw', id: '505', nofallback: '1' };
  const first = await f.request(query);
  fs.writeFileSync(path.join(f.dir, first.body.sourceId + '.json'), JSON.stringify(source(first.body.sourceId, { enabled: false })));
  const second = await f.request(query);
  assert.equal(second.body.ok, true);
  assert.notEqual(second.body.sourceId, first.body.sourceId);
  assert.equal(second.body.cached, undefined);
});

test('concurrent LX actions cancel only their own HTTP requests', async t => {
  const script = `
    lx.send('inited', { sources: { kw: { actions: ['musicUrl'], qualitys: ['128k'] } } });
    lx.on('request', ({ info }) => new Promise((resolve, reject) => {
      lx.request('https://example.com/lx?id=' + info.musicInfo.songId, (err, response, body) => err ? reject(err) : resolve(body.url));
    }));
  `;
  const f = await serverFixture(t, [{ id: 'script01', name: 'LX test', type: 'lx-script', enabled: true, script, platforms: { kw: { actions: ['musicUrl'], qualitys: ['128k'] } } }]);
  const pending = new Map();
  global.fetch = (url, init) => {
    const request = deferred();
    pending.set(new URL(url).searchParams.get('id'), { ...request, ...init });
    init.signal.addEventListener('abort', () => request.reject(init.signal.reason), { once: true });
    return request.promise;
  };
  const one = f.start({ platform: 'kw', id: 'one', quality: '128k', nofallback: '1' });
  const two = f.start({ platform: 'kw', id: 'two', quality: '128k', nofallback: '1' });
  await flush();
  assert.equal(pending.size, 2);
  one.req.aborted = true;
  one.req.emit('aborted');
  await one.promise;
  assert.equal(pending.get('one').signal.aborted, true);
  assert.equal(pending.get('two').signal.aborted, false);
  pending.get('two').resolve(reply({ url: 'https://cdn.example.com/two.mp3' }));
  await two.promise;
  assert.equal(two.res.body.ok, true);
});

test('streaming stops its upstream request when the media listener disconnects', async t => {
  const f = await serverFixture(t);
  let signal;
  global.fetch = (url, init) => { signal = init.signal; return waitForAbort(signal); };
  const ticket = f.createTicket('https://cdn.example.com/stream.mp3');
  const job = f.start({}, '/api/music/stream/:ticket', { ticket });
  await flush();
  job.res.destroyed = true;
  job.res.emit('close');
  await job.promise;
  assert.equal(signal.aborted, true);
  assert.equal(job.res.body, undefined);
});

test('resolution budgets stop hung providers even when the provider ignores cancellation', async () => {
  const { withPlaybackBudget } = await musicModule;
  let signal;
  const began = Date.now();
  await assert.rejects(withPlaybackBudget(value => { signal = value; return new Promise(() => {}); }, 30), error => error.name === 'TimeoutError');
  assert.equal(signal.aborted, true);
  assert.ok(Date.now() - began < 500);
  const controller = new AbortController();
  controller.abort();
  let called = false;
  await assert.rejects(withPlaybackBudget(() => { called = true; }, 100, controller.signal), error => error.name === 'AbortError');
  assert.equal(called, false);
});
