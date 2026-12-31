const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const R0 = '"' + 'a'.repeat(64) + '"', R1 = '"' + 'b'.repeat(64) + '"', R2 = '"' + 'c'.repeat(64) + '"';
const original = { schema: 'sakura-nav@2', nav: { groups: [] } };
const response = (body, status = 200, revision = R0) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', ...(revision ? { ETag: revision } : {}) },
});
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

async function fixture(options = {}) {
  const values = new Map(), timers = new Map(), events = {}, requests = [], beacons = [], downloads = [];
  let timerId = 0;
  class Storage {
    get length() { return values.size; }
    key(index) { return [...values.keys()][index] ?? null; }
    getItem(key) { return values.get(key) ?? null; }
    setItem(key, value) { values.set(key, String(value)); }
    removeItem(key) { values.delete(key); }
  }
  const storage = new Storage();
  const nodes = new Map(['sync-conflict-banner', 'sync-conflict-export', 'sync-conflict-reload'].map(id => [id, {
    hidden: true, disabled: id.endsWith('reload'), handlers: {},
    addEventListener(name, fn) { this.handlers[name] = fn; },
  }]));
  const context = {
    Storage, localStorage: storage, Blob, AbortController, console,
    URL: { createObjectURL(blob) { downloads.push(blob); return 'blob:test'; }, revokeObjectURL() {} },
    CustomEvent: class { constructor(type) { this.type = type; } },
    navigator: { sendBeacon(url, body) { beacons.push({ url, body }); return true; } },
    location: { reload() { events.reloaded = true; } },
    document: { visibilityState: 'visible', body: { append() {} },
      getElementById: id => nodes.get(id),
      createElement: () => ({ click() {}, remove() {} }),
      addEventListener(name, fn) { events[name] = fn; },
    },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(name, fn) { events[name] = fn; }, dispatchEvent() {},
    SyncUtils: {
      collect() { return { ...original, nav: JSON.parse(storage.getItem('sakura_nav_v1') || 'null'), savedAt: Date.now() }; },
      apply(data) { storage.setItem('sakura_nav_v1', JSON.stringify(data.nav)); },
    },
    async fetch(url, init = {}) {
      if (!init.method) return options.get ? options.get() : response(original);
      requests.push(init);
      return options.save ? options.save(init, requests.length) : response({ ok: true }, 200, R1);
    },
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync('js/sakura-remote.js', 'utf8'), context);
  await context.SakuraRemote.ready;
  return {
    context, storage, requests, events, beacons, timers, nodes, downloads, remote: context.SakuraRemote,
    edit(id) { storage.setItem('sakura_nav_v1', JSON.stringify({ groups: [{ id }] })); },
    async fire(ms) { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.fn(); } await Promise.resolve(); },
  };
}

test('hydration does not echo writes and old servers do not accept new-client drafts', async () => {
  const f = await fixture();
  assert.equal(f.remote.isRemote(), true);
  assert.equal(f.remote.acceptPetConfig, undefined);
  assert.equal(f.requests.length, 0);
  assert.equal([...f.timers.values()].filter(t => t.ms === 1000).length, 0);
  await f.remote.pushNow();
  assert.equal(f.requests.length, 0, 'network recovery without local edits must not submit a stale snapshot');
  const outdated = await fixture({ get: () => response(original, 200, null) });
  assert.equal(outdated.remote.isBlocked(), true);
});

test('an edit made during a pull retains both its draft and its scheduled save', async () => {
  const reading = deferred();
  let reads = 0;
  const f = await fixture({ get: () => ++reads === 1 ? response(original) : reading.promise });
  const pull = f.remote.pullNow();
  f.edit('while-reading');
  reading.resolve(response({ ...original, nav: { groups: [{ id: 'remote' }] } }, 200, R1));
  await assert.rejects(pull, /保留本页/);
  assert.equal(JSON.parse(f.storage.getItem('sakura_nav_v1')).groups[0].id, 'while-reading');
  assert.ok([...f.timers.values()].some(timer => timer.ms === 1000), 'the pending debounce must survive a refused pull');
  await f.remote.pushNow();
  assert.equal(f.requests.length, 1);
});

test('save requests serialize, preserve edits in flight, and use the acknowledged revision', async () => {
  const first = deferred();
  const f = await fixture({ save: (_, count) => count === 1 ? first.promise : response({ ok: true }, 200, R2) });
  f.edit('first');
  const a = f.remote.pushNow();
  f.edit('second');
  const b = f.remote.pushNow();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].headers['If-Match'], R0);
  first.resolve(response({ ok: true }, 200, R1));
  await Promise.all([a, b]);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].headers['If-Match'], R1);
  assert.equal(JSON.parse(f.requests[1].body).nav.groups[0].id, 'second');
  const event = { preventDefault() { this.prevented = true; } };
  f.events.beforeunload(event);
  assert.equal(event.prevented, undefined);
});

test('409/428 suspend all saves, keep the draft, and require a fresh backup before reload', async () => {
  for (const status of [409, 428]) {
    const f = await fixture({ save: () => response({ error: 'conflict' }, status, R1) });
    f.edit('local-draft');
    await assert.rejects(f.remote.pushNow(), /备份/);
    assert.equal(f.remote.hasConflict(), true);
    assert.equal(f.nodes.get('sync-conflict-banner').hidden, false);
    assert.equal(JSON.parse(f.storage.getItem('sakura_nav_v1')).groups[0].id, 'local-draft');
    await assert.rejects(f.remote.pushNow(), /暂停/);
    f.events.pagehide();
    assert.equal(f.requests.length, 1);
    assert.equal(f.beacons.length, 0);
    await assert.rejects(f.remote.pullNow(), /备份/);
    const before = { preventDefault() { this.prevented = true; } };
    f.events.beforeunload(before);
    assert.equal(before.prevented, true);
    f.nodes.get('sync-conflict-export').handlers.click();
    assert.equal(JSON.parse(await f.downloads[0].text()).nav.groups[0].id, 'local-draft');
    assert.equal(f.nodes.get('sync-conflict-reload').disabled, false);
    f.edit('newer-local-draft');
    assert.equal(f.nodes.get('sync-conflict-reload').disabled, true);
    f.nodes.get('sync-conflict-export').handlers.click();
    f.nodes.get('sync-conflict-reload').handlers.click();
    assert.equal(f.events.reloaded, true);
  }
});

test('unacknowledged beacons carry the version and do not clear pending edits', async () => {
  const f = await fixture();
  f.edit('local');
  f.events.pagehide();
  assert.equal(f.beacons.length, 1);
  assert.equal(JSON.parse(await f.beacons[0].body.text())._syncRevision, R0);
  const before = { preventDefault() { this.prevented = true; } };
  f.events.beforeunload(before);
  assert.equal(before.prevented, true);
});

test('a failed request retries the same snapshot rather than the later unsaved edits', async () => {
  const f = await fixture({ save: (_, count) => count === 1 ? Promise.reject(new Error('network')) : response({ ok: true }, 200, R1) });
  f.edit('first');
  const save = f.remote.pushNow();
  // Let the rejection reach its retry timer.
  for (let i = 0; i < 10; i++) await Promise.resolve();
  f.edit('second');
  await f.fire(1000);
  await save;
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[0].body, f.requests[1].body);
  assert.equal(JSON.parse(f.requests[2].body).nav.groups[0].id, 'second');
});
