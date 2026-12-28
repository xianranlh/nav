const testAdminOptions = { initialAdminPassword: require('node:crypto').randomUUID() };
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const reply = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const track = (id = 'song1') => ({ id, kind: 'lx', platform: 'wy', songId: id, name: '测试歌曲', artists: '测试歌手', lrc: '' });
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function playerFixture(data = { tracks: [track()], current: 0 }) {
  const storage = new Map([['sakura_nav_music_v1', JSON.stringify(data)]]);
  const nodes = new Map(['#music-lyrics', '#music-lyric-source', '#music-lyric-refresh', '#music-lyric-status']
    .map(selector => [selector, { innerHTML: '', textContent: '', querySelectorAll: () => [], querySelector: () => null }]));
  const calls = [];
  const context = {
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    document: { querySelector: selector => nodes.get(selector) || null },
    addEventListener() {}, console, AbortController, URLSearchParams, setTimeout, clearTimeout,
    fetch: async url => {
      calls.push(String(url));
      const channel = new URL(url, 'https://nav.example').searchParams.get('lyricSourceId');
      return reply({ ok: true, lrc: `[00:01.00]${channel}歌词`, sourceId: channel === 'auto' ? 'netease' : channel, sourceName: channel === 'kuwo' ? '酷我音乐' : '网易云音乐' });
    },
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/music.js'), 'utf8'), context);
  context.MusicUI.render = () => {};
  context.Music.load();
  return { context, music: context.Music, ui: context.MusicUI, nodes, storage, calls,
    saved: () => JSON.parse(storage.get('sakura_nav_music_v1')) };
}

test('saved lyrics are displayed after reload without requesting them again', () => {
  const f = playerFixture({ tracks: [{ ...track(), lrc: '[00:01.00]原有字幕' }], current: 0 });
  f.ui.renderLyrics();
  assert.equal(f.music._lrcLines[0].text, '原有字幕');
  assert.match(f.nodes.get('#music-lyrics').innerHTML, /原有字幕/);
  assert.equal(f.nodes.get('#music-lyric-source').value, 'saved');
  assert.match(f.nodes.get('#music-lyric-status').textContent, /已保存/);
  assert.equal(f.calls.length, 0);
});

test('channel versions and selection are saved and reused across switches and reloads', async () => {
  const f = playerFixture();
  await f.music.fetchLyrics(f.music.currentTrack());
  await f.music.selectLyricChannel('kuwo');
  assert.equal(f.music.currentTrack().lrc, '[00:01.00]kuwo歌词');
  await f.music.selectLyricChannel('netease');
  await f.music.selectLyricChannel('kuwo');
  assert.equal(f.calls.length, 2);
  assert.equal(f.saved().tracks[0].lyricVersions.netease.lrc, '[00:01.00]auto歌词');
  const reloaded = playerFixture(f.saved());
  reloaded.ui.renderLyrics();
  assert.match(reloaded.nodes.get('#music-lyrics').innerHTML, /kuwo歌词/);
  await reloaded.music.fetchLyrics(reloaded.music.currentTrack());
  assert.equal(reloaded.nodes.get('#music-lyric-source').value, 'kuwo');
  assert.equal(reloaded.calls.length, 0);
});

test('late channel responses are saved without replacing the newly selected version', async () => {
  const f = playerFixture();
  const response = deferred();
  const originalFetch = f.context.fetch;
  f.context.fetch = url => String(url).includes('lyricSourceId=netease') ? response.promise : originalFetch(url);
  const first = f.music.selectLyricChannel('netease');
  await new Promise(setImmediate);
  await f.music.selectLyricChannel('kuwo');
  response.resolve(reply({ ok: true, lrc: '[00:01.00]网易版本', sourceId: 'netease', sourceName: '网易云音乐' }));
  await first;
  assert.equal(f.music.currentTrack().lyricChannel, 'kuwo');
  assert.equal(f.music.currentTrack().lrc, '[00:01.00]kuwo歌词');
  assert.equal(f.saved().tracks[0].lyricVersions.netease.lrc, '[00:01.00]网易版本');
  await f.music.selectLyricChannel('netease');
  assert.equal(f.music.currentTrack().lrc, '[00:01.00]网易版本');
});

test('switching songs keeps completed lyrics on the original song', async () => {
  const f = playerFixture({ tracks: [track('one'), { ...track('two'), lrc: '[00:01.00]第二首' }], current: 0 });
  const response = deferred();
  f.context.fetch = () => response.promise;
  const pending = f.music.fetchLyrics(f.music.currentTrack());
  await new Promise(setImmediate);
  f.music.data.current = 1;
  response.resolve(reply({ ok: true, lrc: '[00:01.00]第一首', sourceId: 'netease' }));
  await pending;
  assert.equal(f.music.currentTrack().lrc, '[00:01.00]第二首');
  assert.equal(f.saved().tracks[0].lrc, '[00:01.00]第一首');
});

test('fresh refreshes bypass the cache, deduplicate clicks and retain lyrics on failures', async () => {
  const f = playerFixture();
  await f.music.fetchLyrics(f.music.currentTrack());
  const response = deferred();
  f.context.fetch = url => { f.calls.push(String(url)); return response.promise; };
  const pending = f.music.fetchLyrics(f.music.currentTrack(), { force: true });
  const duplicate = f.music.fetchLyrics(f.music.currentTrack(), { force: true });
  await new Promise(setImmediate);
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[1], /fresh=1/);
  response.resolve(new Response(JSON.stringify({ ok: false, error: '渠道暂时不可用' }), { status: 502 }));
  await Promise.all([pending, duplicate]);
  assert.equal(f.saved().tracks[0].lrc, '[00:01.00]auto歌词');
  assert.equal(f.music._lyricRequests.size, 0);
  assert.match(f.nodes.get('#music-lyric-status').textContent, /渠道暂时不可用/);
});

test('manual lyrics save immediately and pending automatic requests cannot replace them', async () => {
  const f = playerFixture();
  const response = deferred();
  const upload = deferred();
  f.context.fetch = () => response.promise;
  f.context.SakuraMedia = { enabled: () => true, uploadLrc: () => upload.promise };
  const pending = f.music.fetchLyrics(f.music.currentTrack());
  await new Promise(setImmediate);
  const manual = f.music.setLyrics('song1', '[00:01.00]手动修正');
  assert.equal(f.saved().tracks[0].lrc, '[00:01.00]手动修正');
  response.resolve(reply({ ok: true, lrc: '[00:01.00]自动版本', sourceId: 'netease' }));
  await pending;
  upload.resolve({ url: '/api/media/file/lrc/manual.lrc' });
  await manual;
  assert.equal(f.saved().tracks[0].lyricChannel, 'manual');
  assert.equal(f.saved().tracks[0].lrc, '[00:01.00]手动修正');
  assert.equal(f.saved().tracks[0].lyricVersions.auto.lrc, '[00:01.00]自动版本');
});

test('uploaded lyrics are recovered before any upstream request', async () => {
  const f = playerFixture({ tracks: [{ ...track(), lrcUrl: '/api/media/file/lrc/saved.lrc' }], current: 0 });
  f.context.SakuraMedia = { fetchLrcText: async url => {
    assert.equal(url, '/api/media/file/lrc/saved.lrc');
    return '[00:01.00]文件里的字幕';
  } };
  await f.music.fetchLyrics(f.music.currentTrack());
  assert.equal(f.saved().tracks[0].lrc, '[00:01.00]文件里的字幕');
  assert.equal(f.calls.length, 0);
  await f.music.setLyrics('song1', '');
  await f.music.fetchLyrics(f.music.currentTrack());
  assert.equal(f.music._lyricRequests.size, 0);
});

test('a failed channel selection is not mislabeled as cached after reload', () => {
  const f = playerFixture({ tracks: [{ ...track(), lyricChannel: 'kuwo', lrc: '[00:01.00]网易版本',
    lrcSource: 'netease', lyricVersions: { netease: { lrc: '[00:01.00]网易版本', sourceId: 'netease' } } }], current: 0 });
  assert.equal(f.music.currentTrack().lyricVersions.kuwo, undefined);
});

async function serverFixture(t, sources = []) {
  const db = await import('../server/database.js');
  const mod = await import('../server/music-lx.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-music-lyrics-'));
  db.openDatabase(directory, testAdminOptions);
  for (const userId of [1, 2]) {
    const dir = path.join(directory, 'music-sources', String(userId));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '_builtins.json'), JSON.stringify({ 'builtin-gd': false, 'builtin-native': false }));
    for (const source of sources) fs.writeFileSync(path.join(dir, source.id + '.json'), JSON.stringify(source));
  }
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; db.closeDatabase(); fs.rmSync(directory, { recursive: true, force: true }); });
  const routes = new Map();
  const app = { get(url, ...handlers) { routes.set(url, handlers.at(-1)); }, post() {}, patch() {}, delete() {} };
  mod.registerMusicRoutes(app, { auth() {}, dataDir: directory, isSafeHttpUrl: async () => true, lyricStore: db.MusicLyricsStore });
  return { db, mod, directory, async request(query, userId = 1, route = '/api/music/lyric') {
    let status = 200, body;
    const res = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
    await routes.get(route)({ user: { userId }, query }, res);
    return { status, body };
  } };
}

const metadata = { platform: 'wy', id: '101', name: '测试歌曲', artists: '测试歌手' };

test('server saves lyrics before replying and reuses them after a database reopen', async t => {
  const f = await serverFixture(t);
  let calls = 0;
  global.fetch = async url => { calls++; assert.match(String(url), /music\.163\.com/); return reply({ lrc: { lyric: '[00:01.00]持久化版本' } }); };
  const query = { ...metadata, lyricSourceId: 'netease' };
  const first = await f.request(query);
  assert.equal(first.body.cached, false);
  assert.equal(f.db.MusicLyricsStore.get(1, f.mod.lyricTrackKey(query), 'netease').lrc, first.body.lrc);
  f.db.closeDatabase();
  f.db.openDatabase(f.directory, testAdminOptions);
  const saved = await f.request(query);
  assert.equal(saved.body.cached, true);
  assert.equal(saved.body.lrc, first.body.lrc);
  assert.equal(calls, 1);
  await f.request(query, 2);
  await f.request({ ...query, id: '102' });
  assert.equal(calls, 3, 'cache is isolated by user and song');
});

test('explicit lyric channels only query that provider and are independently cached', async t => {
  const f = await serverFixture(t, [{ id: 'custom01', name: '自定义歌词', type: 'http-api', enabled: true,
    apiBase: 'https://example.com', lyricPath: '{base}/lrc/{source}/{id}' }]);
  const calls = [];
  global.fetch = async url => {
    calls.push(String(url));
    if (String(url).includes('example.com')) return reply({ lrc: '[00:01.00]自定义版' });
    if (String(url).includes('lrclib.net')) return reply([{ trackName: '测试歌曲', artistName: '测试歌手', syncedLyrics: '[00:01.00]LRCLIB版' }]);
    if (String(url).includes('search.kuwo.cn')) return reply({ abslist: [{ MUSICRID: 'MUSIC_202', SONGNAME: '测试歌曲', ARTIST: '测试歌手' }] });
    if (String(url).includes('m.kuwo.cn')) return reply({ data: { lrclist: [{ time: 1, lineLyric: '酷我版' }] } });
    throw new Error('Unexpected lyric provider: ' + url);
  };
  const custom = await f.request({ ...metadata, lyricSourceId: 'custom01' });
  assert.equal(custom.body.lrc, '[00:01.00]自定义版');
  assert.equal(calls.length, 1);
  const kuwo = await f.request({ ...metadata, lyricSourceId: 'kuwo' });
  assert.equal(kuwo.body.sourceId, 'kuwo');
  assert.match(kuwo.body.lrc, /酷我版/);
  const library = await f.request({ ...metadata, lyricSourceId: 'lrclib' });
  assert.equal(library.body.lrc, '[00:01.00]LRCLIB版');
  const saved = await f.request({ ...metadata, lyricSourceId: 'custom01' });
  assert.equal(saved.body.cached, true);
  assert.equal(calls.length, 4);
  const unavailable = await f.request({ ...metadata, lyricSourceId: 'missing' });
  assert.equal(unavailable.status, 400);
  const list = await f.request(metadata, 1, '/api/music/lyric/sources');
  assert.ok(list.body.items.some(item => item.id === 'custom01'));
  assert.ok(list.body.items.every(item => !item.id.startsWith('builtin-')));
});

test('automatic selection saves the best version and caches each successful channel', async t => {
  const f = await serverFixture(t);
  let calls = 0;
  global.fetch = async url => {
    calls++;
    if (String(url).includes('music.163.com')) return reply({ lrc: { lyric: '[00:01.00]网易版本\n[00:02.00]第二行' } });
    if (String(url).includes('lrclib.net')) return reply([{ trackName: '测试歌曲', artistName: '测试歌手', syncedLyrics: '[00:01.00]LRCLIB版' }]);
    return reply({});
  };
  const first = await f.request(metadata);
  assert.equal(first.body.sourceId, 'netease');
  const before = calls;
  const library = await f.request({ ...metadata, lyricSourceId: 'lrclib' });
  assert.equal(library.body.cached, true);
  await f.request(metadata);
  assert.equal(calls, before);
});

test('server fresh refreshes preserve the last saved version on empty or failed responses', async t => {
  const f = await serverFixture(t);
  const query = { ...metadata, lyricSourceId: 'netease' };
  global.fetch = async () => reply({ lrc: { lyric: '[00:01.00]上次成功' } });
  await f.request(query);
  global.fetch = async () => reply({});
  const empty = await f.request({ ...query, fresh: '1' });
  assert.equal(empty.body.lrc, '');
  assert.equal((await f.request(query)).body.lrc, '[00:01.00]上次成功');
  global.fetch = async () => { throw new Error('offline'); };
  const failed = await f.request({ ...query, fresh: '1' });
  assert.equal(failed.status, 502);
  assert.equal((await f.request(query)).body.lrc, '[00:01.00]上次成功');
});

test('concurrent requests for the same song and channel share one upstream call', async t => {
  const f = await serverFixture(t);
  const response = deferred();
  let calls = 0;
  global.fetch = () => { calls++; return response.promise; };
  const query = { ...metadata, lyricSourceId: 'netease' };
  const first = f.request(query);
  const second = f.request(query);
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  response.resolve(reply({ lrc: { lyric: '[00:01.00]一次获取' } }));
  const results = await Promise.all([first, second]);
  assert.equal(results[0].body.lrc, results[1].body.lrc);
});
