import { createHash } from 'node:crypto';

// These fields are metadata or owned by a separate API, rather than this client's draft.
export function bundleRevision(bundle) {
  const { savedAt, obsidianKnowledge, ...content } = bundle || {};
  const canonical = JSON.stringify(content, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return '"' + createHash('sha256').update(canonical).digest('hex') + '"';
}

export function registerDataRoutes(app, { auth, getBundle, setBundle }) {
  app.get('/api/data', auth, (req, res) => {
    const data = getBundle(req.user.userId);
    res.set({ ETag: bundleRevision(data), 'Cache-Control': 'private, no-store' });
    if (!data) return res.status(404).json({ empty: true, message: '尚无数据，首次保存后生成' });
    return res.json(data);
  });

  const save = (req, res) => {
    const body = req.body;
    if (!body || Array.isArray(body) || typeof body !== 'object' ||
        typeof body.schema !== 'string' || !/^sakura-nav@\d+$/.test(body.schema)) {
      return res.status(400).json({ error: '请求体须为有效的导航数据对象' });
    }
    const rawExpected = req.get('If-Match') || body._syncRevision;
    const expected = typeof rawExpected === 'string' ? rawExpected.trim().replace(/^W\//, '') : null;
    if (typeof expected !== 'string' || !/^"[a-f0-9]{64}"$/.test(expected)) {
      return res.status(428).json({ code: 'SYNC_VERSION_REQUIRED', error: '页面版本已过期，请备份本页后重新加载' });
    }
    const current = getBundle(req.user.userId);
    const revision = bundleRevision(current);
    const { _syncRevision, ...next } = body;
    if (current?.obsidianKnowledge) next.obsidianKnowledge = current.obsidianKnowledge;
    const nextRevision = bundleRevision(next);
    res.set({ ETag: revision, 'Cache-Control': 'private, no-store' });
    // A timeout or duplicate beacon may retry a save that already committed.
    if (nextRevision === revision) return res.json({ ok: true, savedAt: current?.savedAt || Date.now() });
    if (expected !== revision) {
      return res.status(409).json({ code: 'DATA_CONFLICT', error: '其他页面已保存新数据，本页内容尚未覆盖服务器' });
    }
    setBundle(req.user.userId, next);
    res.set('ETag', nextRevision);
    return res.json({ ok: true, savedAt: Date.now() });
  };
  app.put('/api/data', auth, save);
  // Beacon cannot set If-Match, so it carries the same precondition in the JSON body.
  app.post('/api/data', auth, save);
}
