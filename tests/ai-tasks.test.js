const testAdminOptions = { initialAdminPassword: require('node:crypto').randomUUID() };
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';
const input = (key = 'one', type = 'image') => ({ type, providerId: 'p', model: type === 'image' ? 'gpt-image-2' : 'grok-imagine-video', prompt: '海边日落', idempotencyKey: key, params: {} });
async function setup(t, overrides = {}) {
  const db = await import('../server/database.js');
  const { AIService } = await import('../server/ai/service.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-ai-test-'));
  db.openDatabase(directory, testAdminOptions);
  const settings = { providers: [{ id: 'p', baseUrl: 'https://example.com', apiKey: 'secret-key' }] };
  const service = new AIService({ repo: db.aiRepository, dataDir: directory, getSettings: () => settings,
    adapters: { image: async () => [{ dataUrl: PNG }], submitVideo: async () => 'remote-id', pollVideo: async () => [{ url: 'https://cdn.example/video.mp4' }] },
    pollMs: 2, timeoutMs: 1000, ...overrides });
  t.after(async () => { service.close(); await new Promise(r => setTimeout(r, 10)); db.closeDatabase(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { service, repo: db.aiRepository, directory, db };
}
async function waitFor(fn) {
  for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 5)); }
  assert.fail('state transition timed out');
}

test('task receipt is idempotent; assets and task access are isolated by user', async t => {
  let calls = 0;
  const { service, repo } = await setup(t, { adapters: { image: async () => { calls++; return [{ dataUrl: PNG }]; } } });
  const task = service.create(1, input());
  assert.equal(service.create(1, input()).id, task.id);
  await waitFor(() => repo.get(task.id, 1).status === 'succeeded');
  assert.equal(calls, 1);
  const saved = repo.get(task.id, 1);
  assert.equal(saved.results.length, 1);
  assert.equal(repo.asset(saved.results[0].id, 2), null);
  assert.throws(() => service.get(task.id, 2), { status: 404 });
  assert.equal('pendingResults' in service.public(saved), false);
  assert.equal(JSON.stringify(saved).includes('secret-key'), false);
  assert.equal(await service.dataURL(saved.results[0].id, 1), PNG);
});

test('cancel before dispatch never calls upstream; cancel race cannot turn into success', async t => {
  let calls = 0, release;
  const { service, repo } = await setup(t, { adapters: { image: async () => { calls++; return new Promise(resolve => { release = resolve; }); } } });
  const queued = service.create(1, input('queued'));
  service.cancel(queued.id, 1);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(calls, 0);
  const task = service.create(1, input());
  await waitFor(() => release);
  service.cancel(task.id, 1); release([{ dataUrl: PNG }]);
  await waitFor(() => !service.running.size);
  assert.equal(repo.get(task.id, 1).status, 'cancelled');
  assert.equal(repo.get(task.id, 1).results.length, 0);
});

test('network failure is unknown and never automatically resubmitted; errors redact keys', async t => {
  let calls = 0;
  const { service, repo } = await setup(t, { adapters: { image: async () => { calls++; throw new Error('connection lost secret-key'); } } });
  const task = service.create(1, input());
  await waitFor(() => repo.get(task.id, 1).status === 'unknown');
  service.recover();
  assert.equal(calls, 1);
  assert.ok(!repo.get(task.id, 1).error.includes('secret-key'));
});

test('saved async video receipts resume polling without submitting again', async t => {
  let submissions = 0, polls = 0;
  const { service, repo } = await setup(t, { adapters: {
    submitVideo: async () => { submissions++; return 'unexpected'; },
    pollVideo: async () => { if (++polls < 2) throw new Error('temporary outage'); return [{ dataUrl: 'data:video/mp4;base64,AAAAHGZ0eXBpc29tAAAAAGlzb21pc28y' }]; },
  } });
  const persisted = { ...input('persist', 'video'), id: 'persisted', userId: 1, referenceIds: [], status: 'running', upstreamId: 'receipt', createdAt: Date.now(), results: [] };
  repo.save(persisted); service.recover();
  await waitFor(() => repo.get('persisted', 1).status === 'succeeded');
  assert.equal(submissions, 0); assert.equal(polls, 2);
  assert.equal(repo.get('persisted', 1).results[0].mime, 'video/mp4');
});

test('restart marks synchronous in-flight work unknown, resumes queued work', async t => {
  const { service, repo } = await setup(t);
  for (const status of ['running', 'submitting', 'queued']) repo.save({ ...input(status), id: status, userId: 1, referenceIds: [], status, createdAt: Date.now(), results: [] });
  service.recover();
  assert.equal(repo.get('running', 1).status, 'unknown');
  assert.equal(repo.get('submitting', 1).status, 'unknown');
  await waitFor(() => repo.get('queued', 1).status === 'succeeded');
});

test('saving retry downloads existing output without a new generation', async t => {
  let generations = 0, downloads = 0;
  const { service, repo } = await setup(t, {
    adapters: { image: async () => { generations++; return [{ url: 'https://cdn.example/image.png' }]; } },
    transport: async () => { if (++downloads === 1) throw new Error('download interrupted'); return new Response(Buffer.from(PNG.split(',')[1], 'base64'), { headers: { 'content-type': 'image/png' } }); },
  });
  const task = service.create(1, input());
  await waitFor(() => repo.get(task.id, 1).status === 'save_failed' && !service.running.size);
  const retried = service.retry(task.id, 1, 'retry');
  assert.equal(retried.id, task.id);
  await waitFor(() => repo.get(task.id, 1).status === 'succeeded');
  assert.equal(generations, 1); assert.equal(downloads, 2);
});

test('invalid protocols, cross-user references, excessive counts and unsupported video models fail before submission', async t => {
  const { service } = await setup(t);
  const asset = await service.saveAsset(2, PNG);
  assert.throws(() => service.create(1, { ...input(), referenceIds: [asset.id] }), /参考图不存在/);
  assert.throws(() => service.create(1, { ...input(), params: { n: 100 } }), /生成数量/);
  assert.throws(() => service.create(1, { ...input(), params: { apiMode: 'unknown' } }), /接口协议/);
  assert.throws(() => service.create(1, { ...input('video', 'video'), model: 'veo' }), /首期仅支持/);
  await assert.rejects(service.saveAsset(1, 'data:text/html;base64,PHNjcmlwdD4='), /素材类型/);
});

test('New API adapter uses video protocol fields and preserves reference input', async () => {
  const { createAdapters } = await import('../server/ai/adapters.js');
  const requests = [];
  const adapters = createAdapters(async (url, options) => {
    requests.push({ url, options });
    return Response.json(options.method === 'POST' ? { task_id: 'v1' } : { status: 'succeeded', url: 'https://example.com/video.mp4' });
  });
  const provider = { baseUrl: 'https://example.com/v1', apiKey: 'key' };
  const task = { model: 'grok-imagine-video', prompt: 'waves', params: { duration: 6, width: 1280, height: 720 }, upstreamId: 'v1' };
  assert.equal(await adapters.submitVideo(task, provider, [PNG]), 'v1');
  assert.equal(JSON.parse(requests[0].options.body).image, PNG);
  assert.equal(requests[0].url, 'https://example.com/v1/video/generations');
  assert.equal((await adapters.pollVideo(task, provider))[0].url, 'https://example.com/video.mp4');
  assert.equal(requests[1].url, 'https://example.com/v1/video/generations/v1');
});

test('image adapters keep Images, multipart edits, Gemini and Responses isolated', async () => {
  const { createAdapters } = await import('../server/ai/adapters.js');
  const requests = [], b64 = PNG.split(',')[1];
  const adapters = createAdapters(async (url, options) => {
    requests.push({ url, options });
    if (url.includes(':generateContent')) return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: b64 } }] } }] });
    if (url.endsWith('/responses')) return new Response('event: response.output_item.done\ndata: ' + JSON.stringify({ type: 'response.output_item.done', item: { type: 'image_generation_call', result: b64 } }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    return Response.json({ data: [{ b64_json: b64 }] });
  });
  const provider = { baseUrl: 'https://example.com/v1', apiKey: 'key' };
  const task = { model: 'gpt-image-2', prompt: 'waves', params: { apiMode: 'images' } };
  assert.equal((await adapters.image(task, provider, [], undefined, {}))[0].dataUrl, PNG);
  await adapters.image(task, provider, [PNG], undefined, {});
  assert.ok(requests[1].options.body instanceof FormData);
  assert.equal(requests[1].options.body.getAll('image').length, 1);
  await adapters.image({ ...task, model: 'gemini-image', params: { apiMode: 'gemini' } }, provider, [PNG], undefined, {});
  const gemini = JSON.parse(requests[2].options.body);
  assert.equal(gemini.contents[0].parts[1].inlineData.data, b64);
  assert.equal((await adapters.image({ ...task, params: { apiMode: 'responses', textModel: 'text-driver' } }, provider, [], undefined, {}))[0].dataUrl, PNG);
  assert.equal(requests.length, 4);
});

test('service.list filters by status and type and reports user-isolated activeCounts', async t => {
  const { service, repo } = await setup(t);
  const now = Date.now();
  const seed = (id, userId, type, status, offsetMs) => repo.save({
    ...input(id, type),
    id,
    userId,
    referenceIds: [],
    status,
    pendingResults: status === 'saving' ? [{ dataUrl: PNG }] : null,
    createdAt: now + offsetMs,
    results: [],
    error: null,
  });
  seed('img-queued', 1, 'image', 'queued', 1);
  seed('img-running', 1, 'image', 'running', 2);
  seed('img-ok', 1, 'image', 'succeeded', 3);
  seed('img-failed', 1, 'image', 'failed', 4);
  seed('img-unknown', 1, 'image', 'unknown', 5);
  seed('img-cancelled', 1, 'image', 'cancelled', 6);
  seed('img-save-failed', 1, 'image', 'save_failed', 7);
  seed('vid-submitting', 1, 'video', 'submitting', 8);
  seed('vid-saving', 1, 'video', 'saving', 9);
  seed('vid-ok', 1, 'video', 'succeeded', 10);
  // Another user's active tasks must not leak into user 1's list or activeCounts.
  seed('u2-img-queued', 2, 'image', 'queued', 11);
  seed('u2-vid-running', 2, 'video', 'running', 12);

  const all = service.list(1);
  assert.equal(all.items.length, 10);
  assert.deepEqual(all.activeCounts, { image: 2, video: 2 });
  assert.equal(all.offset, 0);
  assert.equal(all.limit, 30);
  for (const item of all.items) {
    assert.equal('userId' in item, false);
    assert.equal('idempotencyKey' in item, false);
    assert.equal('pendingResults' in item, false);
  }
  assert.equal(service.list(1, { status: 'all' }).items.length, 10);

  const activeAll = service.list(1, { status: 'active' });
  assert.deepEqual(activeAll.items.map(x => x.id).sort(), ['img-queued', 'img-running', 'vid-saving', 'vid-submitting']);
  assert.deepEqual(activeAll.activeCounts, { image: 2, video: 2 });

  const activeImages = service.list(1, { type: 'image', status: 'active' });
  assert.deepEqual(activeImages.items.map(x => x.id).sort(), ['img-queued', 'img-running']);
  assert.deepEqual(activeImages.activeCounts, { image: 2, video: 2 });

  const succeeded = service.list(1, { status: 'succeeded' });
  assert.deepEqual(succeeded.items.map(x => x.id).sort(), ['img-ok', 'vid-ok']);

  const failed = service.list(1, { status: 'failed' });
  assert.deepEqual(failed.items.map(x => x.id).sort(), ['img-cancelled', 'img-failed', 'img-save-failed', 'img-unknown']);
});

test('service.remove deletes succeeded task assets and enforces user isolation', async t => {
  const { service, repo } = await setup(t);
  const task = service.create(1, input('rm-ok'));
  await waitFor(() => repo.get(task.id, 1).status === 'succeeded');
  const saved = repo.get(task.id, 1);
  const assetId = saved.results[0].id;
  const asset = repo.asset(assetId, 1);
  const filePath = path.join(service.directory, path.basename(asset.filename));
  assert.equal(fs.existsSync(filePath), true);

  await assert.rejects(() => service.remove(task.id, 2), { status: 404 });
  assert.ok(repo.get(task.id, 1));
  assert.ok(repo.asset(assetId, 1));
  assert.equal(fs.existsSync(filePath), true);

  const removed = await service.remove(task.id, 1);
  assert.deepEqual(removed, { ok: true, id: task.id });
  assert.equal(repo.get(task.id, 1), null);
  assert.equal(repo.asset(assetId, 1), null);
  assert.equal(fs.existsSync(filePath), false);
});

test('service.remove aborts running task and prevents late completion or orphan assets', async t => {
  let release, seenSignal;
  const { service, repo } = await setup(t, {
    adapters: {
      image: async (_task, _provider, _images, signal) => {
        seenSignal = signal;
        return new Promise(resolve => { release = resolve; });
      },
    },
  });
  const task = service.create(1, input('rm-running'));
  await waitFor(() => release);
  const removed = await service.remove(task.id, 1);
  assert.deepEqual(removed, { ok: true, id: task.id });
  assert.equal(seenSignal.aborted, true);
  release([{ dataUrl: PNG }]);
  await waitFor(() => !service.running.size);
  assert.equal(repo.get(task.id, 1), null);
  assert.equal(service.list(1).items.length, 0);
  const files = fs.existsSync(service.directory) ? fs.readdirSync(service.directory) : [];
  assert.equal(files.length, 0);
});

test('service.remove preserves result asset while still referenced as referenceIds by another task', async t => {
  const { service, repo } = await setup(t);
  const first = service.create(1, input('ref-origin'));
  await waitFor(() => repo.get(first.id, 1).status === 'succeeded');
  const firstAssetId = repo.get(first.id, 1).results[0].id;
  const firstAsset = repo.asset(firstAssetId, 1);
  const firstFile = path.join(service.directory, path.basename(firstAsset.filename));
  assert.equal(fs.existsSync(firstFile), true);

  const second = service.create(1, { ...input('ref-child'), referenceIds: [firstAssetId] });
  await waitFor(() => repo.get(second.id, 1).status === 'succeeded');
  const secondAssetId = repo.get(second.id, 1).results[0].id;
  const secondAsset = repo.asset(secondAssetId, 1);
  const secondFile = path.join(service.directory, path.basename(secondAsset.filename));

  await service.remove(first.id, 1);
  assert.equal(repo.get(first.id, 1), null);
  assert.ok(repo.asset(firstAssetId, 1));
  assert.equal(fs.existsSync(firstFile), true);

  await service.remove(second.id, 1);
  assert.equal(repo.get(second.id, 1), null);
  assert.equal(repo.asset(secondAssetId, 1), null);
  assert.equal(fs.existsSync(secondFile), false);
});

test('routes support status filtering, task deletion, and 404 for missing asset files on disk', async t => {
  const { registerAIRoutes } = await import('../server/ai/routes.js');
  const db = await import('../server/database.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-ai-routes-'));
  db.openDatabase(directory, testAdminOptions);
  const routes = new Map();
  const app = ['get', 'post', 'delete'].reduce((acc, method) => {
    acc[method] = (routePath, ...handlers) => routes.set(`${method.toUpperCase()} ${routePath}`, handlers);
    return acc;
  }, {});
  const auth = (req, _res, next) => { req.user = { userId: req.userId || 1 }; next(); };
  const settings = { providers: [{ id: 'p', baseUrl: 'https://example.com', apiKey: 'secret-key' }] };
  const service = registerAIRoutes(app, {
    auth, repo: db.aiRepository, dataDir: directory, getSettings: () => settings,
    adapters: { image: async () => [{ dataUrl: PNG }] }, pollMs: 2, timeoutMs: 1000,
  });
  t.after(async () => {
    service.close();
    await new Promise(r => setTimeout(r, 10));
    db.closeDatabase();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function invoke(method, routePath, { userId = 1, params = {}, query = {}, body = {} } = {}) {
    const handlers = routes.get(`${method} ${routePath}`);
    assert.ok(handlers, `route ${method} ${routePath} should be registered`);
    const req = { userId, params, query, body };
    const result = { status: 200, headers: {}, body: null, sentFile: null };
    const res = {
      set(k, v) { if (typeof k === 'object') Object.assign(result.headers, k); else result.headers[k] = v; return this; },
      status(code) { result.status = code; return this; },
      json(data) { result.body = data; return this; },
      attachment(name) { result.attachment = name; return this; },
      sendFile(filePath) { result.sentFile = filePath; return this; },
    };
    let idx = 0;
    const run = async () => {
      const fn = handlers[idx++];
      if (!fn) return;
      if (fn.length >= 3) {
        let nextPromise;
        await fn(req, res, () => { nextPromise = run(); return nextPromise; });
        await nextPromise;
        return;
      }
      await fn(req, res);
    };
    await run();
    return result;
  }

  const created = await invoke('POST', '/api/ai/tasks', { body: input('route-one') });
  assert.equal(created.status, 202);
  await waitFor(() => db.aiRepository.get(created.body.id, 1).status === 'succeeded');

  const listed = await invoke('GET', '/api/ai/tasks', { query: { status: 'succeeded' } });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items.length, 1);
  assert.deepEqual(listed.body.activeCounts, { image: 0, video: 0 });

  const assetId = listed.body.items[0].results[0].id;
  const asset = db.aiRepository.asset(assetId, 1);
  const existingResp = await invoke('GET', '/api/ai/assets/:id/content', { params: { id: assetId } });
  assert.equal(existingResp.status, 200);
  assert.equal(existingResp.sentFile, path.resolve(service.directory, path.basename(asset.filename)));

  fs.unlinkSync(path.join(service.directory, path.basename(asset.filename)));
  const missingResp = await invoke('GET', '/api/ai/assets/:id/content', { params: { id: assetId } });
  assert.equal(missingResp.status, 404);
  assert.deepEqual(missingResp.body, { error: '素材文件不存在' });

  const crossDelete = await invoke('DELETE', '/api/ai/tasks/:id', { userId: 2, params: { id: created.body.id } });
  assert.equal(crossDelete.status, 404);

  const delResp = await invoke('DELETE', '/api/ai/tasks/:id', { params: { id: created.body.id } });
  assert.equal(delResp.status, 200);
  assert.deepEqual(delResp.body, { ok: true, id: created.body.id });
});

test('AITasks browser client supports status filter, get, DELETE remove, and same-origin credentials', async () => {
  const vm = require('node:vm');
  const calls = [];
  class MockFileReader {
    readAsDataURL() { this.result = PNG; queueMicrotask(() => this.onload && this.onload()); }
  }
  const context = {
    window: {},
    location: { href: 'https://nav.example.com/' },
    URL,
    Blob,
    DOMException,
    crypto: { randomUUID: () => 'uuid-1' },
    FileReader: MockFileReader,
    setTimeout,
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      if (url === '/api/ai/tasks' && opts.method === 'POST') return Response.json({ id: 't1', status: 'queued' });
      if (url === '/api/ai/tasks/t1' && (!opts.method || opts.method === 'GET')) {
        return Response.json({ id: 't1', status: 'succeeded', results: [{ id: 'a1', url: '/api/ai/assets/a1/content', revisedPrompt: 'ok' }] });
      }
      if (url === '/api/ai/assets/a1/content') return new Response(Buffer.from(PNG.split(',')[1], 'base64'), { headers: { 'content-type': 'image/png' } });
      return Response.json({ ok: true });
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'ai-tasks.js'), 'utf8'), context);
  const { AITasks } = context.window;

  await AITasks.list(0, 'image', 'active');
  assert.equal(calls.at(-1).url, '/api/ai/tasks?limit=30&offset=0&type=image&status=active');
  assert.equal(calls.at(-1).opts.credentials, 'same-origin');

  await AITasks.list(0, '', 'all');
  assert.equal(calls.at(-1).url, '/api/ai/tasks?limit=30&offset=0&type=');

  await AITasks.get('task/1');
  assert.equal(calls.at(-1).url, '/api/ai/tasks/task%2F1');
  assert.equal(calls.at(-1).opts.method, undefined);

  await AITasks.remove('task/1');
  assert.equal(calls.at(-1).url, '/api/ai/tasks/task%2F1');
  assert.equal(calls.at(-1).opts.method, 'DELETE');
  assert.equal(calls.at(-1).opts.body, undefined);
  assert.equal(calls.at(-1).opts.headers, undefined);
  assert.equal(calls.at(-1).opts.credentials, 'same-origin');

  const generated = await AITasks.generate({ provider: { id: 'p', baseUrl: 'https://api.example.com' }, model: 'gpt-image-2', prompt: 'sunset' });
  assert.equal(generated.length, 1);
  const assetFetch = calls.find(c => c.url === '/api/ai/assets/a1/content');
  assert.equal(assetFetch.opts.credentials, 'same-origin');
});
