const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function fixture(t) {
  const db = await import('../server/database.js');
  const { registerDataRoutes, bundleRevision } = await import('../server/data-routes.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-data-sync-'));
  db.openDatabase(directory, { initialAdminPassword: randomUUID() });
  t.after(() => { db.closeDatabase(); fs.rmSync(directory, { recursive: true, force: true }); });
  const handlers = new Map();
  const app = Object.fromEntries(['get', 'put', 'post'].map(method => [method, (url, ...stack) => handlers.set(method, stack.at(-1))]));
  registerDataRoutes(app, { auth() {}, getBundle: db.getBundle, setBundle: db.setBundle });
  return {
    db, bundleRevision,
    request(method, { body, revision, userId = 1 } = {}) {
      const res = { statusCode: 200, headers: {},
        set(name, value) { if (typeof name === 'object') Object.assign(this.headers, name); else this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(data) { this.body = data; return this; },
      };
      handlers.get(method)({ body, user: { userId }, get: () => revision }, res);
      return res;
    },
  };
}
const bundle = () => ({ schema: 'sakura-nav@2', savedAt: 1, nav: { groups: [] }, todos: { items: [] } });

test('empty and existing bundles expose private versioned reads; unversioned writes are refused', async t => {
  const f = await fixture(t);
  const empty = f.request('get');
  assert.equal(empty.statusCode, 404);
  assert.match(empty.headers.ETag, /^"[a-f0-9]{64}"$/);
  assert.equal(empty.headers['Cache-Control'], 'private, no-store');
  assert.equal(f.request('put', { body: bundle() }).statusCode, 428);
  assert.equal(f.db.getBundle(1), null);
  const save = f.request('put', { body: bundle(), revision: empty.headers.ETag });
  assert.equal(save.statusCode, 200);
  assert.equal(f.request('get').headers.ETag, save.headers.ETag);
  assert.equal(f.request('put', { body: [], revision: save.headers.ETag }).statusCode, 400);
  assert.equal(f.request('put', { body: {}, revision: save.headers.ETag }).statusCode, 400);
});

test('a stale device cannot replace another device bookmarks with its todo snapshot', async t => {
  const f = await fixture(t);
  f.db.setBundle(1, bundle());
  const a = f.request('get'), b = f.request('get');
  a.body.nav.groups.push({ id: 'from-a' });
  assert.equal(f.request('put', { body: a.body, revision: a.headers.ETag }).statusCode, 200);
  b.body.todos.items.push({ id: 'from-b' });
  const rejected = f.request('put', { body: b.body, revision: b.headers.ETag });
  assert.equal(rejected.statusCode, 409);
  assert.equal(rejected.body.code, 'DATA_CONFLICT');
  assert.deepEqual(f.db.getBundle(1).nav.groups, [{ id: 'from-a' }]);
  assert.deepEqual(f.db.getBundle(1).todos.items, []);
  assert.deepEqual(b.body.todos.items, [{ id: 'from-b' }]);
});

test('beacons share version protection, retransmissions are idempotent, and transport metadata is not persisted', async t => {
  const f = await fixture(t);
  const revision = f.request('get').headers.ETag;
  const body = { ...bundle(), _syncRevision: revision };
  const saved = f.request('post', { body });
  assert.equal(saved.statusCode, 200);
  assert.equal(f.db.getBundle(1)._syncRevision, undefined);
  assert.equal(f.request('post', { body: { ...body, savedAt: 2 } }).statusCode, 200);
  const stale = { ...body, nav: { groups: [{ id: 'stale' }] } };
  assert.equal(f.request('post', { body: stale }).statusCode, 409);
  assert.equal(f.request('post', { body: { ...bundle(), _syncRevision: '*' } }).statusCode, 428);
});

test('separate knowledge writes do not invalidate drafts and cannot be overwritten by them', async t => {
  const f = await fixture(t);
  f.db.setBundle(1, bundle());
  const draft = f.request('get');
  const current = f.db.getBundle(1);
  current.obsidianKnowledge = { pinnedNoteIds: ['server-note'] };
  f.db.setBundle(1, current);
  draft.body.nav.groups.push({ id: 'new-group' });
  draft.body.obsidianKnowledge = { pinnedNoteIds: [] };
  assert.equal(f.request('put', { body: draft.body, revision: draft.headers.ETag }).statusCode, 200);
  assert.deepEqual(f.db.getBundle(1).obsidianKnowledge.pinnedNoteIds, ['server-note']);
  assert.equal(f.db.getBundle(2), null);
});

test('business revisions ignore object key order but preserve array order and nested content', async () => {
  const { bundleRevision } = await import('../server/data-routes.js');
  const first = { schema: 'sakura-nav@2', settings: { font: 15, color: 'blue' }, nav: { ids: ['a', 'b'] } };
  const reordered = { nav: { ids: ['a', 'b'] }, settings: { color: 'blue', font: 15 }, schema: 'sakura-nav@2', savedAt: 99 };
  assert.equal(bundleRevision(first), bundleRevision(reordered));
  reordered.nav.ids.reverse();
  assert.notEqual(bundleRevision(first), bundleRevision(reordered));
});

test('proxy-weakened W/"..." ETags are accepted for If-Match and _syncRevision', async t => {
  const f = await fixture(t);
  const empty = f.request('get');
  const weak = 'W/' + empty.headers.ETag;
  const save = f.request('put', { body: bundle(), revision: weak });
  assert.equal(save.statusCode, 200);
  const next = { ...bundle(), nav: { groups: [{ id: 'g1' }] }, _syncRevision: 'W/' + save.headers.ETag };
  assert.equal(f.request('post', { body: next }).statusCode, 200);
  assert.equal(f.request('put', { body: bundle(), revision: 'W/"bad"' }).statusCode, 428);
});
