const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

test('an empty database requires private bootstrap credentials and never resets an existing account', async t => {
  const db = await import('../server/database.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-auth-bootstrap-'));
  t.after(() => { db.closeDatabase(); fs.rmSync(directory, { recursive: true, force: true }); });
  assert.throws(() => db.openDatabase(directory, { initialAdminPassword: '' }), /INITIAL_ADMIN_PASSWORD/);
  assert.throws(() => db.openDatabase(directory, { initialAdminPassword: 'short' }), /INITIAL_ADMIN_PASSWORD/);
  const password = crypto.randomUUID();
  const hash = crypto.createHash('sha256').update(`operator::${password}`).digest('hex');
  db.openDatabase(directory, { initialAdminUsername: 'operator', initialAdminPassword: password });
  assert.equal(db.getUser(1).username, 'operator');
  assert.equal(db.findUserByCredHash(hash).id, 1);
  db.closeDatabase();
  db.openDatabase(directory, { initialAdminUsername: 'replacement', initialAdminPassword: crypto.randomUUID() });
  assert.equal(db.getUser(1).username, 'operator');
  assert.equal(db.findUserByCredHash(hash).id, 1);
  assert.equal(fs.readFileSync(path.join(directory, 'sakura.db')).includes(Buffer.from(password)), false);
});

test('legacy account migration retains its private credential and business data', async t => {
  const db = await import('../server/database.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-legacy-account-'));
  t.after(() => { db.closeDatabase(); fs.rmSync(directory, { recursive: true, force: true }); });
  const hash = crypto.randomBytes(32).toString('hex');
  const bundle = { schema: 'sakura-nav@2', authCred: { h: hash }, nav: { groups: [] } };
  fs.writeFileSync(path.join(directory, 'sakura-state.json'), JSON.stringify(bundle));
  db.openDatabase(directory, { initialAdminPassword: '' });
  assert.equal(db.findUserByCredHash(hash).id, 1);
  assert.deepEqual(db.getBundle(1), bundle);
  assert.equal(fs.existsSync(path.join(directory, 'sakura.db.bak-multiuser')), true);
});

test('cloud sync strips all sync credentials and login hashes while private backups remain restorable', () => {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) || null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  const apiKey = crypto.randomUUID();
  const sync = { webdav: { url: 'https://dav.example.com/', user: 'operator', pass: crypto.randomUUID() },
    gist: { gistId: 'example-id', token: crypto.randomUUID() } };
  storage.setItem('sakura_nav_sync_v1', JSON.stringify(sync));
  storage.setItem('sakura_nav_ai_v1', JSON.stringify({ providers: [{ id: 'p', apiKey }] }));
  storage.setItem('sakura_nav_auth_cred_v1', JSON.stringify({ h: crypto.randomBytes(32).toString('hex') }));
  storage.setItem('sakura_pet_v3', JSON.stringify({ schemaVersion: 3, enabled: true }));
  const context = { window: {}, localStorage: storage, Blob };
  vm.runInNewContext(fs.readFileSync('js/sync.js', 'utf8'), context);
  const { Sync, SyncUtils } = context.window;
  Sync.data.includeAuthCred = true;
  const cloud = JSON.parse(JSON.stringify(SyncUtils.collect(true)));
  assert.equal(cloud.ai.providers[0].apiKey, '');
  assert.equal(cloud.sync.webdav.user, '');
  assert.equal(cloud.sync.webdav.pass, '');
  assert.equal(cloud.sync.gist.token, '');
  assert.equal(cloud.authCred, undefined);
  assert.equal(cloud.pet, undefined);
  const backup = SyncUtils.collect(false);
  assert.equal(backup.ai.providers[0].apiKey, apiKey);
  assert.equal(backup.sync.webdav.pass, sync.webdav.pass);
  assert.ok(backup.authCred.h);
  assert.equal(backup.pet, undefined);
  SyncUtils.apply(cloud);
  const restored = JSON.parse(storage.getItem('sakura_nav_sync_v1'));
  assert.equal(restored.webdav.pass, sync.webdav.pass);
  assert.equal(restored.gist.token, sync.gist.token);
  cloud.sync.webdav.url = 'https://another.example.com/';
  SyncUtils.apply(cloud);
  assert.equal(JSON.parse(storage.getItem('sakura_nav_sync_v1')).webdav.pass, '');
});
