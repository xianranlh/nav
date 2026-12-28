const testAdminOptions = { initialAdminPassword: require('node:crypto').randomUUID() };
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const dbModule = import(pathToFileURL(path.join(__dirname, '../server/database.js')).href);
const musicModule = import(pathToFileURL(path.join(__dirname, '../server/music-lx.js')).href);
const reply = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const query = { platform: 'kw', id: 'original', name: '测试歌曲 (Song Translation)', artists: '测试歌手', fresh: '1' };

async function fixture(t) {
  const [db, music] = await Promise.all([dbModule, musicModule]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-playback-match-'));
  let sqlite = db.openDatabase(root, testAdminOptions);
  const dir = path.join(root, 'music-sources', '1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '_builtins.json'), JSON.stringify({ 'builtin-gd': true, 'builtin-native': false }));
  let routes;
  const register = () => {
    routes = new Map();
    music.registerMusicRoutes({ get(url, ...handlers) { routes.set(url, handlers.at(-1)); }, post() {}, patch() {}, delete() {} }, {
      auth() {}, dataDir: root, isSafeHttpUrl: async () => true, playbackMatchStore: db.MusicPlaybackMatchStore,
    });
  };
  register();
  const fetch = global.fetch;
  t.after(() => { global.fetch = fetch; db.closeDatabase(); fs.rmSync(root, { recursive: true, force: true }); });
  return {
    db, music, get sqlite() { return sqlite; }, dir,
    restart() { db.closeDatabase(); sqlite = db.openDatabase(root, testAdminOptions); register(); },
    async request(override = {}) {
      let status = 200, body;
      await routes.get('/api/music/url')({ user: { userId: 1 }, query: { ...query, ...override } }, {
        status(code) { status = code; return this; }, json(value) { body = value; return this; },
      });
      return { status, body };
    },
  };
}

function upstream({ searchId = () => 'matching', broken = () => false } = {}) {
  const searches = [], resolutions = [];
  global.fetch = async (url, init) => {
    if (String(url).endsWith('/time')) return new Response(String(Date.now() / 1000));
    assert.ok(String(url).includes('music-api.gdstudio.xyz'));
    const params = new URLSearchParams(init.body);
    if (params.get('types') === 'search') {
      searches.push(params.get('name'));
      return reply([{ id: searchId(), name: '测试歌曲', artist: ['测试歌手'] }]);
    }
    const id = params.get('id'), quality = params.get('br');
    resolutions.push({ id, quality });
    return reply(broken(id) ? {} : { url: `https://cdn.example.com/${id}-${quality}.mp3` });
  };
  return { searches, resolutions };
}

test('validated matches survive a service restart and skip search when refreshing URLs', async t => {
  const f = await fixture(t);
  const calls = upstream();
  const first = await f.request();
  assert.equal(first.body.ok, true);
  assert.equal(first.body.fallbackFrom, 'kw');
  assert.equal(calls.searches.length, 1);
  assert.equal(f.db.MusicPlaybackMatchStore.get(1, f.music.playbackMatchKey(query)).id, 'matching');
  f.restart();
  const refreshed = await f.request({ quality: '128k' });
  assert.equal(refreshed.body.ok, true);
  assert.equal(refreshed.body.quality, '128k');
  assert.equal(calls.searches.length, 1, 'a refreshed URL should reuse the saved catalog match');
  assert.deepEqual(calls.resolutions.at(-1), { id: 'matching', quality: '128' });
});

test('disabling fallback or its provider cannot use a saved cross-platform match', async t => {
  const f = await fixture(t);
  const calls = upstream();
  await f.request();
  const directOnly = await f.request({ nofallback: '1' });
  assert.equal(directOnly.status, 502);
  assert.equal(calls.searches.length, 1);
  assert.equal(calls.resolutions.length, 1);
  fs.writeFileSync(path.join(f.dir, '_builtins.json'), JSON.stringify({ 'builtin-gd': false, 'builtin-native': false }));
  const disabled = await f.request();
  assert.equal(disabled.status, 409);
  assert.equal(calls.resolutions.length, 1);
});

test('an unavailable saved match is replaced by a newly validated catalog result', async t => {
  const f = await fixture(t);
  let invalid = false;
  const calls = upstream({ searchId: () => invalid ? 'replacement' : 'matching', broken: id => invalid && id === 'matching' });
  await f.request();
  invalid = true;
  const retried = await f.request();
  assert.equal(retried.body.ok, true);
  assert.match(retried.body.url, /replacement/);
  assert.equal(calls.searches.length, 2);
  assert.equal(f.db.MusicPlaybackMatchStore.get(1, f.music.playbackMatchKey(query)).id, 'replacement');
});

test('changing artist or recording variant cannot replay an old saved match', async t => {
  const f = await fixture(t);
  const calls = upstream();
  await f.request();
  for (const changed of [{ artists: '另一位歌手' }, { name: '测试歌曲 (Live)' }]) {
    const res = await f.request(changed);
    assert.equal(res.body.ok, false);
    assert.equal(calls.resolutions.length, 1, 'unmatched catalog rows must not reach URL resolution');
  }
  assert.equal(f.db.MusicPlaybackMatchStore.get(1, f.music.playbackMatchKey({ ...query, artists: '另一位歌手' })), null);
});

test('saved match expiry, account isolation and account removal use SQLite', async t => {
  const f = await fixture(t);
  const user = f.db.createUser({ username: 'match-user', credHash: 'c'.repeat(64) });
  const key = f.music.playbackMatchKey(query);
  const match = { platform: 'wy', id: 'matching', name: '测试歌曲', artists: '测试歌手' };
  f.db.MusicPlaybackMatchStore.set(user.id, key, match);
  assert.equal(f.db.MusicPlaybackMatchStore.get(1, key), null);
  assert.equal(f.db.MusicPlaybackMatchStore.get(user.id, key).id, 'matching');
  f.sqlite.prepare('UPDATE music_playback_matches SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1, user.id);
  assert.equal(f.db.MusicPlaybackMatchStore.get(user.id, key), null);
  f.db.MusicPlaybackMatchStore.set(user.id, key, match);
  assert.equal(f.db.deleteUser(user.id).user.id, user.id);
  assert.equal(f.db.MusicPlaybackMatchStore.get(user.id, key), null);
});
