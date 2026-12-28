const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { pathToFileURL } = require("node:url");

const lxModPromise = import(pathToFileURL(path.join(__dirname, "../server/music-lx.js")).href);
const gdModPromise = import(pathToFileURL(path.join(__dirname, "../server/music-gd.js")).href);
const nativeModPromise = import(pathToFileURL(path.join(__dirname, "../server/music-native.js")).href);

const flush = () => new Promise(setImmediate);
const replyJson = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

function makeMockApp() {
  const routes = [];
  const register = (method) => (pattern, ...handlers) => {
    const paramNames = [];
    const regexStr = "^" + pattern.replace(/:([a-zA-Z0-9_]+)/g, (_, name) => {
      paramNames.push(name);
      return "([^/]+)";
    }) + "$";
    routes.push({ method, pattern, regex: new RegExp(regexStr), paramNames, handler: handlers.at(-1) });
  };
  return {
    routes,
    get: register("GET"),
    post: register("POST"),
    patch: register("PATCH"),
    delete: register("DELETE"),
    // Intentionally NO `put` and NO `head` to enforce redline compatibility!
  };
}

function createMockRes() {
  const headers = new Map();
  const chunks = [];
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    headersSent: false,
    writableFinished: false,
    destroyed: false,
    body: undefined,
    rawBody: Buffer.alloc(0),
    status(code) { this.statusCode = code; return this; },
    type(ct) { headers.set("content-type", ct); return this; },
    setHeader(k, v) { headers.set(String(k).toLowerCase(), v); return this; },
    getHeader(k) { return headers.get(String(k).toLowerCase()); },
    json(val) {
      this.headersSent = true;
      this.body = val;
      this.writableFinished = true;
      return this;
    },
    send(val) {
      this.headersSent = true;
      this.body = val;
      this.writableFinished = true;
      return this;
    },
    write(chunk) {
      this.headersSent = true;
      chunks.push(Buffer.from(chunk));
      return true;
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk));
      this.headersSent = true;
      this.rawBody = Buffer.concat(chunks);
      this.writableFinished = true;
      return this;
    },
    _headers: headers,
  });
  return res;
}

async function createServerFixture(t, { sources = [], builtins = {}, isSafeHttpUrl = async () => true, lyricStore = null } = {}) {
  const mod = await lxModPromise;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nav-music-upgrade-"));
  const userId = Math.floor(Math.random() * 1e9);
  const dir = path.join(root, "music-sources", String(userId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "_builtins.json"),
    JSON.stringify({ "builtin-gd": false, "builtin-native": false, ...builtins }),
  );
  for (const src of sources) {
    fs.writeFileSync(path.join(dir, `${src.id}.json`), JSON.stringify(src));
  }
  const app = makeMockApp();
  mod.registerMusicRoutes(app, { auth() {}, dataDir: root, isSafeHttpUrl, lyricStore });
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    mod.disposeUserMusicRuntimes(userId);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const dispatch = (method, rawUrl, { query = {}, body = {}, headers = {}, uid = userId } = {}) => {
    const m = method.toUpperCase();
    const matchMethod = m === "HEAD" ? "GET" : m;
    const hit = app.routes.find((r) => r.method === matchMethod && r.regex.test(rawUrl));
    if (!hit) throw new Error(`No route matched ${method} ${rawUrl}`);
    const exec = hit.regex.exec(rawUrl);
    const params = {};
    hit.paramNames.forEach((n, idx) => { params[n] = decodeURIComponent(exec[idx + 1]); });
    const req = Object.assign(new EventEmitter(), {
      method: m,
      user: { userId: uid },
      query,
      body,
      params,
      headers,
      aborted: false,
    });
    const res = createMockRes();
    const promise = Promise.resolve(hit.handler(req, res));
    return { req, res, promise };
  };

  return {
    mod,
    app,
    root,
    dir,
    userId,
    start: dispatch,
    async call(method, rawUrl, opts) {
      const job = dispatch(method, rawUrl, opts);
      await job.promise;
      return job.res;
    },
  };
}

const httpSrc = (id, extra = {}) => ({
  id,
  name: id,
  type: "http-api",
  enabled: true,
  apiBase: "https://api.example.com",
  urlPath: "{base}/" + id + "?platform={source}&id={id}&quality={quality}",
  lyricPath: "{base}/" + id + "/lrc?id={id}",
  createdAt: Date.now(),
  ...extra,
});

// =========================================================================
// 1. P0: ByteString header sanitization, cross-realm bytes, followRedirect, form filtering
// =========================================================================

test("P0 sanitizeRequestHeaders handles non-ASCII UA, CR/LF, case-insensitive override and invalid names", async () => {
  const { sanitizeRequestHeaders } = await lxModPromise;
  const h = sanitizeRequestHeaders(
    {
      "User-Agent": "LX-Music-Mobile/星海音乐源\r\nX-Injected: bad",
      "X-Bad Header": "drop-me",
      "Accept": "application/json",
    },
    { "user-agent": "DefaultUA", "accept": "*/*", "x-default": "keep" },
  );
  const ua = h.get("user-agent");
  assert.ok(ua.startsWith("LX-Music-Mobile/"));
  assert.ok(!/[^\x00-\xFF]/.test(ua), "UA must be valid ByteString");
  assert.ok(!/[\r\n]/.test(ua), "CR/LF must be stripped");
  assert.match(ua, /%E6%98%9F/, "Chinese char 星 must be UTF-8 percent-encoded");
  assert.equal(h.get("accept"), "application/json");
  assert.equal(h.get("x-default"), "keep");
  assert.equal([...h.keys()].includes("x-bad header"), false);
});

test("P0 LxRuntime handles Chinese UA in lx.request & VM fetch, formData CT strip, form null filter, followRedirect, and cross-realm Uint8Array", async (t) => {
  const { probeLxScript } = await lxModPromise;
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });

  const captured = [];
  global.fetch = async (url, init) => {
    const hdrs = {};
    new Headers(init.headers).forEach((v, k) => { hdrs[k] = v; });
    captured.push({ url: String(url), method: init.method, headers: hdrs, body: init.body, redirect: init.redirect });
    if (String(url).includes("/redirect-me")) {
      return new Response("", { status: 302, headers: { location: "https://cdn.example.com/final.mp3" } });
    }
    return replyJson({ url: "https://cdn.example.com/ok.mp3" });
  };

  const script = `
    const { EVENT_NAMES, on, send, request, utils } = globalThis.lx;
    send(EVENT_NAMES.inited, {
      sources: { kw: { name: "酷我", type: "music", actions: ["musicUrl"], qualitys: ["128k"] } }
    });
    on(EVENT_NAMES.request, async () => {
      // Cross-realm Uint8Array -> bufToString & aesEncrypt
      const vmBytes = new Uint8Array([104, 101, 108, 108, 111]);
      if (utils.buffer.bufToString(vmBytes, "utf8") !== "hello") throw new Error("cross-realm bufToString failed");
      const enc = utils.crypto.aesEncrypt(vmBytes, "ecb", new Uint8Array(16));
      if (!enc || enc.length !== 16) throw new Error("cross-realm aesEncrypt failed");

      // 1) lx.request with Chinese UA + form with null/undefined
      await new Promise((resolve, reject) => {
        request("https://api.example.com/form", {
          method: "POST",
          headers: { "User-Agent": "LX-Music-Mobile/星海音乐源" },
          form: { ok: "yes", skipNull: null, skipUndef: undefined },
        }, (err, resp) => err ? reject(err) : resolve(resp));
      });

      // 2) lx.request with formData + manual Content-Type (must be stripped)
      await new Promise((resolve, reject) => {
        request("https://api.example.com/formdata", {
          method: "POST",
          headers: { "Content-Type": "multipart/form-data; boundary=fake" },
          formData: { field: "val", skip: undefined },
        }, (err, resp) => err ? reject(err) : resolve(resp));
      });

      // 3) lx.request with followRedirect: false alone (without follow_max: 0) must NOT follow 302
      const noFollow = await new Promise((resolve, reject) => {
        request("https://api.example.com/redirect-me", { followRedirect: false }, (err, resp) => err ? reject(err) : resolve(resp));
      });
      if (noFollow.statusCode !== 302) throw new Error("followRedirect: false followed redirect: " + noFollow.statusCode);

      // 4) lx.request with follow_max: 0 alone must NOT follow 302
      const zeroMax = await new Promise((resolve, reject) => {
        request("https://api.example.com/redirect-me", { follow_max: 0 }, (err, resp) => err ? reject(err) : resolve(resp));
      });
      if (zeroMax.statusCode !== 302) throw new Error("follow_max: 0 followed redirect: " + zeroMax.statusCode);

      // 5) VM fetch with Chinese UA
      await fetch("https://api.example.com/vmfetch", {
        headers: { "User-Agent": "VM客户端/测试" },
      });

      return "https://cdn.example.com/ok.mp3";
    });
  `;

  const { runtime } = await probeLxScript(script, async () => true);
  t.after(() => runtime.dispose());
  const url = await runtime.requestAction({
    source: "kw", action: "musicUrl", info: { type: "128k", musicInfo: { songmid: "1" } },
  });
  assert.equal(url, "https://cdn.example.com/ok.mp3");

  const formCall = captured.find((c) => c.url.endsWith("/form"));
  assert.equal(formCall.body, "ok=yes");
  assert.ok(!/[^\x00-\xFF]/.test(formCall.headers["user-agent"]));

  const fdCall = captured.find((c) => c.url.endsWith("/formdata"));
  assert.equal(fdCall.headers["content-type"], undefined, "manual content-type must be deleted for formData");

  const vmFetchCall = captured.find((c) => c.url.endsWith("/vmfetch"));
  assert.ok(vmFetchCall.headers["user-agent"].includes("%E6%B5%8B%E8%AF%95"));
});

// =========================================================================
// 2. P0: Winner cancellation does NOT cascade backup requests in LX script
// =========================================================================

test("P0 winning race stops losing LX script from firing backup requests inside lx.request error callback", async (t) => {
  const retryScript = `
    lx.send("inited", { sources: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } } });
    lx.on("request", () => new Promise((resolve, reject) => {
      lx.request("https://slow-script.example/primary", (err, resp, body) => {
        if (err) {
          // Typical script pattern: on failure, blindly invoke a backup API
          lx.request("https://slow-script.example/backup-cascade", () => reject(err));
          return;
        }
        resolve(body.url);
      });
    }));
  `;
  const f = await createServerFixture(t, {
    sources: [
      { id: "slowlx01", name: "slowlx", type: "lx-script", enabled: true, script: retryScript, platforms: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } } },
      httpSrc("fast0001"),
    ],
  });

  const calledUrls = [];
  global.fetch = (url, init) => {
    const s = String(url);
    calledUrls.push(s);
    if (s.includes("slow-script.example/primary")) {
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    }
    return Promise.resolve(replyJson({ url: "https://cdn.example.com/winner.mp3" }));
  };

  const res = await f.call("GET", "/api/music/url", { query: { platform: "kw", id: "88", quality: "128k", nofallback: "1" } });
  await flush();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sourceId, "fast0001");
  assert.equal(calledUrls.some((u) => u.includes("backup-cascade")), false, "backup API must never fire after winner finishes");
});

// =========================================================================
// 3. P0: music-native error tags, VIP terminal/downgrade, Kuwo no antiserver on VIP, sourceCan qualitys
// =========================================================================

test("P0 music-native tags 429/5xx/403, marks wy/128k VIP terminal, downgrades tx/kw VIP to 128k, skips antiserver on Kuwo bitrate=1", async (t) => {
  const { nativeMusicUrl } = await nativeModPromise;
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });

  // 429 -> RATE_LIMIT
  global.fetch = async () => new Response("rate limited", { status: 429 });
  await assert.rejects(nativeMusicUrl("wy", "1", "320k"), (e) => e.code === "RATE_LIMIT");

  // 503 -> UNAVAILABLE, 403 -> UNAVAILABLE
  global.fetch = async () => new Response("bad gateway", { status: 503 });
  await assert.rejects(nativeMusicUrl("tx", "mid1", "320k"), (e) => e.code === "UNAVAILABLE");
  global.fetch = async () => new Response("forbidden", { status: 403 });
  await assert.rejects(nativeMusicUrl("kw", "123", "320k"), (e) => e.code === "UNAVAILABLE");

  // wy VIP -> terminal: true
  global.fetch = async () => replyJson({ data: [{ url: "" }] });
  await assert.rejects(nativeMusicUrl("wy", "1", "320k"), (e) => e.code === "VIP" && e.terminal === true);

  // tx flac VIP -> downgradeTo: 128k, not terminal; tx 128k VIP -> terminal: true
  global.fetch = async () => replyJson({ queryvkey: { data: { midurlinfo: [{ purl: "" }] } } });
  await assert.rejects(nativeMusicUrl("tx", "mid1", "flac"), (e) => e.code === "VIP" && e.downgradeTo === "128k" && !e.terminal);
  await assert.rejects(nativeMusicUrl("tx", "mid1", "128k"), (e) => e.code === "VIP" && e.terminal === true);

  // Kuwo bitrate=1 VIP -> does NOT blindly hit antiserver.kuwo.cn
  const kwCalls = [];
  global.fetch = async (url) => {
    kwCalls.push(String(url));
    return new Response("format=mp3\nbitrate=1\n", { status: 200 });
  };
  await assert.rejects(nativeMusicUrl("kw", "999", "320k"), (e) => e.code === "VIP" && e.downgradeTo === "128k");
  assert.equal(kwCalls.length, 1);
  assert.equal(kwCalls.some((u) => u.includes("antiserver.kuwo.cn")), false);

  // End-to-end: builtin-native skips flac24bit/192k via sourceCan and jumps tx flac VIP -> 128k directly (skipping 320k)
  const f = await createServerFixture(t, { builtins: { "builtin-native": true } });
  const txFilenames = [];
  global.fetch = async (url) => {
    const dataParam = JSON.parse(new URL(url).searchParams.get("data"));
    const fn = dataParam.queryvkey.param.filename[0];
    txFilenames.push(fn);
    if (fn.startsWith("M500")) {
      return replyJson({ queryvkey: { data: { sip: ["https://stream.example.com/"], midurlinfo: [{ purl: "song128.mp3" }] } } });
    }
    return replyJson({ queryvkey: { data: { midurlinfo: [{ purl: "" }] } } });
  };
  const res = await f.call("GET", "/api/music/url", {
    query: { platform: "tx", id: "MID01", quality: "flac24bit", nofallback: "1" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.quality, "128k");
  assert.deepEqual(txFilenames, ["F000MID01MID01.flac", "M500MID01MID01.mp3"], "must skip flac24bit, 320k, 192k");
});

// =========================================================================
// 4. P0: tryFallback skips original wy songId; negativeUrlCache; TTL < 30s ignored
// =========================================================================

test("P0 tryFallback does not re-try original wy songId, negativeUrlCache caches real failures but NEVER aborted ones", async (t) => {
  const f = await createServerFixture(t, { builtins: { "builtin-gd": true } });
  (await gdModPromise).resetGdTimeSync();

  const urlIdsTried = [];
  global.fetch = async (url, init) => {
    if (String(url).endsWith("/time")) return new Response(String(Date.now() / 1000));
    const params = new URLSearchParams(init.body);
    if (params.get("types") === "search") {
      return replyJson([
        { id: "origWy", name: "晴天", artist: ["周杰伦"] },
        { id: "altWy", name: "晴天", artist: ["周杰伦"] },
      ]);
    }
    if (params.get("types") === "url") {
      urlIdsTried.push(params.get("id"));
      if (params.get("id") === "altWy") return replyJson({ url: "https://cdn.example.com/alt.mp3" });
      return replyJson({});
    }
    return replyJson({});
  };

  const r = await f.call("GET", "/api/music/url", {
    query: { platform: "wy", id: "origWy", quality: "128k", name: "晴天", artists: "周杰伦" },
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.url, "https://cdn.example.com/alt.mp3");
  assert.equal(urlIdsTried.filter((x) => x === "origWy").length, 1, "original wy songId must only be tried once (direct), not repeated in fallback");
  assert.ok(urlIdsTried.includes("altWy"));

  // Negative cache test on failing source
  const f2 = await createServerFixture(t, { sources: [httpSrc("fail0001")] });
  let hits = 0;
  global.fetch = async (url, init) => {
    hits++;
    if (hits === 1) {
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
    }
    return replyJson({});
  };

  // First call aborted -> must NOT negatively cache
  const abortedJob = f2.start("GET", "/api/music/url", { query: { platform: "kw", id: "neg1", quality: "128k", nofallback: "1" } });
  await flush();
  abortedJob.res.destroyed = true;
  abortedJob.res.emit("close");
  await abortedJob.promise;
  assert.equal(hits, 1);

  // Second call fails cleanly -> gets negatively cached
  const fail1 = await f2.call("GET", "/api/music/url", { query: { platform: "kw", id: "neg1", quality: "128k", nofallback: "1" } });
  assert.equal(fail1.statusCode, 502);
  assert.equal(hits, 2);

  // Third call hits negative cache without calling upstream
  const fail2 = await f2.call("GET", "/api/music/url", { query: { platform: "kw", id: "neg1", quality: "128k", nofallback: "1" } });
  assert.equal(fail2.statusCode, 502);
  assert.equal(fail2.body.cached, true);
  assert.equal(hits, 2);

  // fresh=1 bypasses negative cache
  const fail3 = await f2.call("GET", "/api/music/url", { query: { platform: "kw", id: "neg1", quality: "128k", nofallback: "1", fresh: "1" } });
  assert.equal(fail3.statusCode, 502);
  assert.equal(hits, 3);

  // URL cache ignores entries with remaining TTL < 30s and returns expiresAt from current result
  const f3 = await createServerFixture(t, { sources: [httpSrc("ttl00001")] });
  const originalNow = Date.now;
  let now = 1_850_000_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; });
  let ttlHits = 0;
  global.fetch = async () => {
    ttlHits++;
    return replyJson({ url: `https://cdn.example.com/v${ttlHits}.mp3` });
  };
  const firstTtl = await f3.call("GET", "/api/music/url", { query: { platform: "kw", id: "ttl1", quality: "128k", nofallback: "1" } });
  assert.equal(firstTtl.statusCode, 200);
  assert.equal(firstTtl.body.expiresAt, now + 10 * 60 * 1000);
  // Advance to 25s remaining (< 30s threshold) -> must miss cache and re-resolve!
  now += 10 * 60 * 1000 - 25_000;
  const secondTtl = await f3.call("GET", "/api/music/url", { query: { platform: "kw", id: "ttl1", quality: "128k", nofallback: "1" } });
  assert.equal(secondTtl.statusCode, 200);
  assert.equal(secondTtl.body.cached, undefined);
  assert.equal(secondTtl.body.url, "https://cdn.example.com/v2.mp3");
  assert.equal(secondTtl.body.expiresAt, now + 10 * 60 * 1000);
  assert.equal(ttlHits, 2);
});

// =========================================================================
// 5. P0: fetchWithSafeRedirects SSRF, readBodyLimited, persistSourceAlert no-resurrect, runtimeAlertFor isolation
// =========================================================================

test("P0 fetchWithSafeRedirects validates each hop, strips sensitive headers cross-origin, converts 302 POST->GET, and readBodyLimited enforces cap", async (t) => {
  const { fetchWithSafeRedirects, readBodyLimited } = await lxModPromise;
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });

  const seenCalls = [];
  global.fetch = async (url, init) => {
    const hdrs = {};
    new Headers(init.headers).forEach((v, k) => { hdrs[k] = v; });
    seenCalls.push({ url: String(url), method: init.method, headers: hdrs });
    if (String(url) === "https://a.example/start") {
      return new Response("go", { status: 302, headers: { location: "https://b.example/final" } });
    }
    if (String(url) === "https://a.example/ssrf") {
      return new Response("go", { status: 302, headers: { location: "http://127.0.0.1/secret" } });
    }
    return new Response("hello-world", { status: 200 });
  };
  const safeCheck = async (u) => !String(u).includes("127.0.0.1");

  const r = await fetchWithSafeRedirects(
    "https://a.example/start",
    { method: "POST", headers: { Authorization: "Bearer secret", Cookie: "sid=1" }, body: "x=1" },
    safeCheck,
  );
  assert.equal(r.status, 200);
  assert.equal(seenCalls[1].method, "GET");
  assert.equal(seenCalls[1].headers.authorization, undefined);
  assert.equal(seenCalls[1].headers.cookie, undefined);

  await assert.rejects(
    fetchWithSafeRedirects("https://a.example/ssrf", {}, safeCheck),
    (e) => e.code === "BLOCKED_URL",
  );

  // readBodyLimited rejects oversized stream
  const bigResp = new Response(new Uint8Array(2048));
  await assert.rejects(readBodyLimited(bigResp, 1024), (e) => e.code === "TOO_LARGE");
  const okResp = new Response("small-ok");
  assert.equal((await readBodyLimited(okResp, 1024)).toString("utf8"), "small-ok");
});

test("P0 persistSourceAlert does not resurrect deleted files, runtimeAlertFor is user-isolated, and MAX_SOURCES excludes builtins", async (t) => {
  const f = await createServerFixture(t);

  // Script that fires an updateAlert asynchronously after 60ms
  const delayedAlertScript = `
    lx.send("inited", { sources: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } }, __proto__: { polluted: true } });
    lx.on("request", () => "https://cdn.example.com/a.mp3");
    setTimeout(() => {
      lx.send("updateAlert", { log: "发现新版本", updateUrl: "https://example.com/v2" });
    }, 60);
  `;
  const created = await f.call("POST", "/api/music/sources", { body: { type: "lx-script", script: delayedAlertScript } });
  assert.equal(created.statusCode, 200);
  const sid = created.body.source.id;
  assert.equal(({}).polluted, undefined, "prototype must not be polluted");

  // Delete immediately before delayed alert fires
  const del = await f.call("DELETE", `/api/music/sources/${sid}`);
  assert.equal(del.statusCode, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.existsSync(path.join(f.dir, `${sid}.json`)), false, "deleted source file must NOT be resurrected");

  // MAX_SOURCES = 20 user sources allowed even though 2 builtins exist
  for (let i = 0; i < 20; i++) {
    const r = await f.call("POST", "/api/music/sources", {
      body: { type: "http-api", name: `s${i}`, apiBase: `https://api${i}.example.com` },
    });
    assert.equal(r.statusCode, 200, `user source #${i + 1} should succeed`);
  }
  const over = await f.call("POST", "/api/music/sources", {
    body: { type: "http-api", name: "s21", apiBase: "https://api21.example.com" },
  });
  assert.equal(over.statusCode, 400);

  // runtimeAlertFor cross-user isolation: same sourceId on two different users cannot leak updateAlert
  const sharedId = "sharedsrc001";
  const alertScript = `
    lx.send("inited", { sources: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } } });
    lx.send("updateAlert", { log: "用户A专属提醒", updateUrl: "https://a.example/u" });
    lx.on("request", () => "https://cdn.example.com/a.mp3");
  `;
  const cleanScript = `
    lx.send("inited", { sources: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } } });
    lx.on("request", () => "https://cdn.example.com/b.mp3");
  `;
  const userA = f.userId + 101;
  const userB = f.userId + 102;
  t.after(() => { f.mod.disposeUserMusicRuntimes(userA); f.mod.disposeUserMusicRuntimes(userB); });
  for (const [uid, sc] of [[userA, alertScript], [userB, cleanScript]]) {
    const udir = path.join(f.root, "music-sources", String(uid));
    fs.mkdirSync(udir, { recursive: true });
    fs.writeFileSync(path.join(udir, "_builtins.json"), JSON.stringify({ "builtin-gd": false, "builtin-native": false }));
    fs.writeFileSync(path.join(udir, `${sharedId}.json`), JSON.stringify({
      id: sharedId, name: "same", type: "lx-script", enabled: true, script: sc,
      platforms: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } }, createdAt: Date.now(),
    }));
  }
  await f.call("GET", "/api/music/url", { uid: userA, query: { platform: "kw", id: "1", quality: "128k", nofallback: "1" } });
  const listA = f.mod.listSources(f.root, userA).find((s) => s.id === sharedId);
  const listB = f.mod.listSources(f.root, userB).find((s) => s.id === sharedId);
  assert.equal(listA.updateAlert?.log, "用户A专属提醒");
  assert.equal(listB.updateAlert, null, "user B must NOT see user A runtime alert");
});

// =========================================================================
// 6. P0/P1: Stream proxy hardening (HEAD, Range validation, non-audio reject + cache eviction, ext CT, SSRF)
// =========================================================================

test("P0/P1 stream proxy supports HEAD, validates Range, rejects non-audio 200 & evicts urlCache, infers ext CT, blocks redirect SSRF", async (t) => {
  const f = await createServerFixture(t, {
    sources: [httpSrc("strm0001")],
    isSafeHttpUrl: async (u) => !String(u).includes("127.0.0.1"),
  });

  // Resolve and cache a URL first
  let urlCalls = 0;
  global.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes("api.example.com")) {
      urlCalls++;
      return replyJson({ url: "https://cdn.example.com/track.flac" });
    }
    if (s === "https://cdn.example.com/track.flac") {
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": "12345" } });
      }
      return new Response("<html>blocked</html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (s === "https://cdn.example.com/bad-redir") {
      return new Response("", { status: 302, headers: { location: "http://127.0.0.1/internal" } });
    }
    return new Response("ok", { status: 200 });
  };

  const resolved = await f.call("GET", "/api/music/url", { query: { platform: "kw", id: "s1", quality: "128k", nofallback: "1" } });
  assert.equal(resolved.statusCode, 200);
  const ticket = resolved.body.proxy.split("/").pop();
  assert.equal(urlCalls, 1);

  // HEAD succeeds and infers audio/flac from URL extension
  const headRes = await f.call("HEAD", `/api/music/stream/${ticket}`);
  assert.equal(headRes.statusCode, 200);
  assert.equal(headRes.getHeader("content-type"), "audio/flac");
  assert.equal(headRes.rawBody.length, 0);

  // Multi-range / invalid range rejected with 416
  const badRange1 = await f.call("GET", `/api/music/stream/${ticket}`, { headers: { range: "bytes=0-10, 20-30" } });
  assert.equal(badRange1.statusCode, 416);
  const badRange2 = await f.call("GET", `/api/music/stream/${ticket}`, { headers: { range: "bytes=500-100" } });
  assert.equal(badRange2.statusCode, 416);

  // GET returning text/html 200 rejected with 502 AND evicts urlCache
  const nonAudio = await f.call("GET", `/api/music/stream/${ticket}`);
  assert.equal(nonAudio.statusCode, 502);

  // Next /api/music/url must re-resolve (cache was evicted)
  const resolved2 = await f.call("GET", "/api/music/url", { query: { platform: "kw", id: "s1", quality: "128k", nofallback: "1" } });
  assert.equal(resolved2.body.cached, undefined);
  assert.equal(urlCalls, 2);

  // Redirect to internal IP blocked by fetchWithSafeRedirects
  const ssrfTicket = f.mod.createTicket("https://cdn.example.com/bad-redir");
  const ssrfRes = await f.call("GET", `/api/music/stream/${ssrfTicket}`);
  assert.equal(ssrfRes.statusCode, 502);

  // Tickets FIFO eviction keeps map bounded <= 2000
  const firstTicket = f.mod.createTicket("https://cdn.example.com/oldest.mp3");
  for (let i = 0; i < 2005; i++) {
    f.mod.createTicket(`https://cdn.example.com/t${i}.mp3`);
  }
  assert.equal(f.mod.takeTicket(firstTicket), null, "oldest ticket must be FIFO-evicted beyond 2000");
});

// =========================================================================
// 7. P1: ProviderHealth circuit breaker, order/stagger, edit, test, refresh
// =========================================================================

test("P1 ProviderHealth opens cooldown on RATE_LIMIT / 3x UNAVAILABLE, ignores AbortError/VIP, recovers via half-open probe", async (t) => {
  const f = await createServerFixture(t, { sources: [httpSrc("flaky001"), httpSrc("good0001")] });
  const originalNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; });

  let flakyCalls = 0;
  let flakyMode = "429";
  global.fetch = async (url) => {
    const s = String(url);
    if (s.includes("flaky001")) {
      flakyCalls++;
      if (flakyMode === "429") return new Response("too many", { status: 429 });
      return replyJson({ url: "https://cdn.example.com/recovered.mp3" });
    }
    return replyJson({ url: "https://cdn.example.com/good.mp3" });
  };

  // Trigger RATE_LIMIT on flaky001 via preferredId=flaky001 (or both race)
  const r1 = await f.call("GET", "/api/music/url", {
    query: { platform: "kw", id: "cb1", quality: "128k", nofallback: "1", sourceId: "flaky001" },
  });
  assert.equal(r1.statusCode, 200);
  assert.equal(flakyCalls, 1);

  // Verify flaky001 is now in cooldown in /api/music/sources
  const list1 = await f.call("GET", "/api/music/sources");
  const flakyMeta = list1.body.items.find((s) => s.id === "flaky001");
  assert.equal(flakyMeta.status, "cooldown");
  assert.equal(flakyMeta.health.state, "cooldown");
  assert.ok(flakyMeta.health.openUntil > now);

  // Subsequent request skips flaky001 while cooling down
  const r2 = await f.call("GET", "/api/music/url", {
    query: { platform: "kw", id: "cb2", quality: "128k", nofallback: "1" },
  });
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.body.sourceId, "good0001");
  assert.equal(flakyCalls, 1, "cooling source must be skipped");

  // Advance 31s -> half-open probe recovers flaky001
  now += 31_000;
  flakyMode = "ok";
  const r3 = await f.call("GET", "/api/music/url", {
    query: { platform: "kw", id: "cb3", quality: "128k", nofallback: "1", excludeSourceId: "good0001" },
  });
  assert.equal(r3.statusCode, 200);
  assert.equal(r3.body.sourceId, "flaky001");

  const list2 = await f.call("GET", "/api/music/sources");
  const recovered = list2.body.items.find((s) => s.id === "flaky001");
  assert.equal(recovered.status, "ok");
  assert.equal(recovered.health.state, "ok");
  assert.equal(recovered.health.consecutiveFailures, 0);

  // 3 consecutive UNAVAILABLE (503) trips cooldown; fail-open when ALL sources are cooling down; VIP never trips breaker
  const f3 = await createServerFixture(t, { sources: [httpSrc("only0001")], builtins: { "builtin-native": true } });
  global.fetch = async (url) => {
    if (String(url).includes("music.163.com")) return replyJson({ data: [{ url: "" }] }); // VIP
    return new Response("down", { status: 503 });
  };
  // 4x VIP on builtin-native must NOT trip cooldown
  for (let i = 0; i < 4; i++) {
    await f3.call("GET", "/api/music/url", {
      query: { platform: "wy", id: `vip${i}`, quality: "128k", nofallback: "1", excludeSourceId: "only0001" },
    });
  }
  const natAfterVip = (await f3.call("GET", "/api/music/sources")).body.items.find((s) => s.id === "builtin-native");
  assert.equal(natAfterVip.health.state, "ok", "VIP must NEVER trip circuit breaker");
  assert.equal(natAfterVip.health.consecutiveFailures, 0);

  // 3x 503 on only0001 trips cooldown
  for (let i = 0; i < 3; i++) {
    await f3.call("GET", "/api/music/url", {
      query: { platform: "kw", id: `down${i}`, quality: "128k", nofallback: "1", excludeSourceId: "builtin-native" },
    });
  }
  const onlyMeta = (await f3.call("GET", "/api/music/sources")).body.items.find((s) => s.id === "only0001");
  assert.equal(onlyMeta.health.state, "cooldown");

  // Even when only0001 is the only eligible source and cooling down, fail-open allows attempt
  global.fetch = async () => replyJson({ url: "https://cdn.example.com/failopen.mp3" });
  const failOpen = await f3.call("GET", "/api/music/url", {
    query: { platform: "kw", id: "open1", quality: "128k", nofallback: "1", excludeSourceId: "builtin-native" },
  });
  assert.equal(failOpen.statusCode, 200);
  assert.equal(failOpen.body.sourceId, "only0001");
});

test("P1 PATCH /api/music/sources/order persists custom order & staggers raceGroup; PATCH :id edits fields; POST test & refresh work atomically", async (t) => {
  const f = await createServerFixture(t, { sources: [httpSrc("first001"), httpSrc("secnd001")] });
  assert.equal(f.app.routes.some((r) => r.method === "PUT"), false, "must NEVER register app.put");

  // Default order without _order.json: [builtin-gd, builtin-native, first001, secnd001]
  const defaultList = await f.call("GET", "/api/music/sources");
  assert.deepEqual(defaultList.body.items.map((s) => s.id), ["builtin-gd", "builtin-native", "first001", "secnd001"]);

  // Reorder with PATCH /api/music/sources/order
  const orderedRes = await f.call("PATCH", "/api/music/sources/order", {
    body: { ids: ["secnd001", "first001", "builtin-gd", "builtin-native"] },
  });
  assert.equal(orderedRes.statusCode, 200);
  assert.deepEqual(orderedRes.body.items.map((s) => s.id), ["secnd001", "first001", "builtin-gd", "builtin-native"]);

  // With custom order, secnd001 starts immediately while first001 is staggered by 120ms (so fast secnd001 wins before first001 fires!)
  const hitOrder = [];
  global.fetch = async (url) => {
    hitOrder.push(String(url));
    return replyJson({ url: "https://cdn.example.com/secnd.mp3" });
  };
  const playRes = await f.call("GET", "/api/music/url", {
    query: { platform: "kw", id: "ord1", quality: "128k", nofallback: "1" },
  });
  assert.equal(playRes.statusCode, 200);
  assert.equal(playRes.body.sourceId, "secnd001");
  assert.equal(hitOrder.every((u) => u.includes("secnd001")), true, "staggered lower-priority source should not fire when priority #1 resolves immediately");

  // PATCH /api/music/sources/:id edits http-api paths & apiBase
  const edited = await f.call("PATCH", "/api/music/sources/first001", {
    body: { name: "Renamed API", apiBase: "https://new-api.example.com", searchPath: "{base}/s?q={q}" },
  });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.body.source.name, "Renamed API");
  assert.equal(edited.body.source.apiBase, "https://new-api.example.com");
  assert.equal(edited.body.source.searchPath, "{base}/s?q={q}");

  // POST /api/music/sources/:id/test with HEAD -> 405 falling back to GET Range: bytes=0-1
  const probeMethods = [];
  global.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes("new-api.example.com")) return replyJson({ url: "https://audio.example.com/test.mp3" });
    probeMethods.push([init.method, new Headers(init.headers).get("range")]);
    if (init.method === "HEAD") return new Response(null, { status: 405 });
    return new Response(new Uint8Array([0xff, 0xfb]), { status: 206, headers: { "content-type": "audio/mpeg" } });
  };
  const tested = await f.call("POST", "/api/music/sources/first001/test");
  assert.equal(tested.statusCode, 200);
  assert.equal(tested.body.ok, true);
  assert.equal(tested.body.reachable, true);
  assert.equal(tested.body.httpStatus, 206);
  assert.equal(tested.body.contentType, "audio/mpeg");
  assert.deepEqual(probeMethods, [["HEAD", null], ["GET", "bytes=0-1"]]);

  // POST /api/music/sources/:id/refresh: atomic rollback on broken/expired script, success on valid upgrade
  const v1Script = `/**
 * @name 测试脚本
 * @version 1.0.0
 * @homepage https://home.example.com
 */
lx.send("inited", { sources: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } } });
lx.on("request", () => "https://cdn.example.com/v1.mp3");
`;
  const v2Script = `/**
 * @name 测试脚本
 * @version 2.0.0
 * @homepage https://home.example.com
 */
lx.send("inited", { sources: { kw: { actions: ["musicUrl"], qualitys: ["128k", "320k"] } } });
lx.on("request", () => "https://cdn.example.com/v2.mp3");
`;
  const expiredScript = `/**
 * @name 测试脚本
 * @version 0.5.0
 */
lx.send("inited", { sources: { kw: { actions: ["musicUrl"], qualitys: ["128k"] } } });
lx.send("updateAlert", { log: "该脚本已失效停止维护" });
lx.on("request", () => "https://cdn.example.com/old.mp3");
`;
  const added = await f.call("POST", "/api/music/sources", { body: { type: "lx-script", script: v1Script } });
  const lxId = added.body.source.id;
  assert.equal(added.body.source.version, "1.0.0");
  assert.equal(added.body.source.homepage, "https://home.example.com");

  // Refresh with expired script must fail and NOT overwrite v1
  const badRefresh = await f.call("POST", `/api/music/sources/${lxId}/refresh`, { body: { script: expiredScript } });
  assert.equal(badRefresh.statusCode, 400);
  const stillV1 = (await f.call("GET", "/api/music/sources")).body.items.find((s) => s.id === lxId);
  assert.equal(stillV1.version, "1.0.0");

  // Refresh with valid v2 script succeeds
  const okRefresh = await f.call("POST", `/api/music/sources/${lxId}/refresh`, { body: { script: v2Script } });
  assert.equal(okRefresh.statusCode, 200);
  assert.equal(okRefresh.body.prevVersion, "1.0.0");
  assert.equal(okRefresh.body.newVersion, "2.0.0");
  assert.equal(okRefresh.body.changed, true);
  assert.equal(okRefresh.body.source.version, "2.0.0");

  // Expanded sourceExpiryReason patterns
  assert.ok(f.mod.sourceExpiryReason({ log: "本源已失效" }));
  assert.ok(f.mod.sourceExpiryReason({ log: "脚本已停止维护" }));
  assert.ok(f.mod.sourceExpiryReason({ log: "接口已下线" }));
});

// =========================================================================
// 8. P1: Cover art (gdPic, 6h clock resync, GET /api/music/pic LRU, normalizeTrack picUrl/qualityHint)
// =========================================================================

test("P1 GD clock re-syncs after 6h, gdPic and GET /api/music/pic work with 24h LRU cache, tracks extract picUrl/qualityHint", async (t) => {
  const gd = await gdModPromise;
  const f = await createServerFixture(t, { builtins: { "builtin-gd": true } });
  const originalNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  gd.resetGdTimeSync();
  t.after(() => { Date.now = originalNow; gd.resetGdTimeSync(); });

  let timeCalls = 0;
  let picCalls = 0;
  global.fetch = async (url, init) => {
    if (String(url) === gd.GD_TIME_URL) {
      timeCalls++;
      return new Response(String(now / 1000));
    }
    const params = new URLSearchParams(init.body);
    if (params.get("types") === "pic") {
      picCalls++;
      return replyJson({ url: "https://img.example.com/cover300.jpg" });
    }
    return replyJson({});
  };

  const p1 = await f.call("GET", "/api/music/pic", { query: { platform: "wy", id: "186016", picId: "p1" } });
  assert.equal(p1.statusCode, 200);
  assert.equal(p1.body.url, "https://img.example.com/cover300.jpg");
  assert.equal(p1.body.cached, false);
  assert.equal(timeCalls, 1);
  assert.equal(picCalls, 1);

  // Cache hit within 24h
  const p2 = await f.call("GET", "/api/music/pic", { query: { platform: "wy", id: "186016", picId: "p1" } });
  assert.equal(p2.body.cached, true);
  assert.equal(picCalls, 1);

  // Advance > 6h -> GD time re-sync triggers on next GD call
  now += 6 * 60 * 60 * 1000 + 1000;
  const pic2 = await gd.gdPic("wy", "p2", 300);
  assert.equal(pic2, "https://img.example.com/cover300.jpg");
  assert.equal(timeCalls, 2);

  // normalizeTrack extracts picUrl & qualityHint across platforms
  const tx = f.mod.normalizeTrack({
    songmid: "m1", songname: "晴天", singer: [{ name: "周杰伦" }], albummid: "ALB123", file: { size_flac: 1000 },
  }, "tx");
  assert.equal(tx.picUrl, "https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB123.jpg");
  assert.equal(tx.qualityHint, "flac");

  const kw = f.mod.normalizeTrack({
    MUSICRID: "MUSIC_10", SONGNAME: "花海", ARTIST: "周杰伦", web_albumpic_short: "120/1/2/3.jpg", N_MINFO: "level:ff,bitrate:2000k",
  }, "kw");
  assert.equal(kw.picUrl, "https://img4.kuwo.cn/star/albumcover/120/1/2/3.jpg");
  assert.equal(kw.qualityHint, "flac");

  const wy = f.mod.normalizeTrack({
    id: 5, name: "夜曲", ar: [{ name: "周杰伦" }], al: { picUrl: "https://p1.music.126.net/a.jpg" }, h: { br: 320000 },
  }, "wy");
  assert.equal(wy.picUrl, "https://p1.music.126.net/a.jpg");
  assert.equal(wy.qualityHint, "320k");
});

// =========================================================================
// 9. P1: Bilingual lyrics (normalizeLyricParts + normalizeLyricBody string + disconnect abort)
// =========================================================================

test("P1 normalizeLyricBody stays string, normalizeLyricParts extracts lrc/tlyric/romalrc, /api/music/lyric stores & aborts on disconnect", async (t) => {
  const stored = new Map();
  const lyricStore = {
    get: (u, k, c) => stored.get(`${u}:${k}:${c}`) || null,
    set: (u, k, c, v) => stored.set(`${u}:${k}:${c}`, v),
  };
  const f = await createServerFixture(t, { lyricStore });

  const sample = {
    lrc: { lyric: "[00:01.00]Hello" },
    tlyric: { lyric: "[00:01.00]你好" },
    romalrc: { lyric: "[00:01.00]he lo" },
  };
  assert.equal(typeof f.mod.normalizeLyricBody(sample), "string");
  assert.equal(f.mod.normalizeLyricBody(sample), "[00:01.00]Hello");
  assert.deepEqual(f.mod.normalizeLyricParts(sample), {
    lrc: "[00:01.00]Hello",
    tlyric: "[00:01.00]你好",
    romalrc: "[00:01.00]he lo",
  });

  global.fetch = async (url) => {
    if (String(url).includes("music.163.com")) return replyJson(sample);
    return replyJson({});
  };
  const r = await f.call("GET", "/api/music/lyric", {
    query: { platform: "wy", id: "555", name: "Hello", artists: "A", lyricSourceId: "netease" },
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.lrc, "[00:01.00]Hello");
  assert.equal(r.body.tlyric, "[00:01.00]你好");
  assert.equal(r.body.romalrc, "[00:01.00]he lo");

  // Client disconnect aborts upstream lyric request
  let lyricSignal;
  global.fetch = (_url, init) => {
    lyricSignal = init.signal;
    return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
  };
  const pending = f.start("GET", "/api/music/lyric", {
    query: { platform: "wy", id: "777", name: "Wait", artists: "B", lyricSourceId: "netease" },
  });
  await flush();
  pending.res.destroyed = true;
  pending.res.emit("close");
  await pending.promise;
  assert.equal(lyricSignal.aborted, true);
});

// =========================================================================
// 10. P1: Search upgrade (isEnd, parallel joox, dedup+ranking, disconnect abort, English Ver, 1-char artist) & M3U8 LX + safeDecode
// =========================================================================

test("P1 search fixes isEnd, runs joox in parallel in mix, deduplicates & ranks by playability, aborts on disconnect, handles Eng Ver & 1-char artists", async (t) => {
  const f = await createServerFixture(t, { builtins: { "builtin-gd": true } });

  // recordingVariant & 1-char artist matching
  assert.equal(f.mod.isLikelySameSong({ name: "晴天 (English Ver)", artists: "周杰伦" }, { name: "晴天", artists: "周杰伦" }), false);
  assert.equal(f.mod.isLikelySameSong({ name: "晴天 (Eng Ver.)", artists: "周杰伦" }, { name: "晴天", artists: "周杰伦" }), false);
  assert.equal(f.mod.isLikelySameSong({ name: "晴天", artists: "岚" }, { name: "晴天", artists: "岚" }), true);
  assert.equal(f.mod.isLikelySameSong({ name: "晴天", artists: "David" }, { name: "晴天", artists: "V" }), false);

  // isEnd formula fix
  const normDone = f.mod.normalizeSearchBody({ total: 10, items: [{ id: "1", name: "A" }] }, "kw", 1, 25);
  assert.equal(normDone.isEnd, true);
  const normMore = f.mod.normalizeSearchBody({
    total: 50,
    items: Array.from({ length: 25 }, (_, i) => ({ id: String(i), name: `Song ${i}` })),
  }, "kw", 1, 25);
  assert.equal(normMore.isEnd, false);

  // mix search: parallel joox + normalized dedup preferring playable platform (wy via builtin-gd)
  let jooxStartedWhileKwPending = false;
  let resolveKw;
  global.fetch = async (url, init) => {
    const s = String(url);
    if (s.endsWith("/time")) return new Response(String(Date.now() / 1000));
    if (s.includes("music-api.gdstudio.xyz")) {
      jooxStartedWhileKwPending = !!resolveKw;
      return replyJson([{ id: "jx1", name: "JOOX独享", artist: ["歌手J"] }]);
    }
    if (s.includes("search.kuwo.cn")) {
      return new Promise((r) => {
        resolveKw = () => r(replyJson({ TOTAL: "1", abslist: [{ MUSICRID: "MUSIC_1", SONGNAME: "晴天", ARTIST: "周杰伦" }] }));
      });
    }
    if (s.includes("music.163.com")) {
      return replyJson({ result: { songCount: 1, songs: [{ id: 186016, name: "晴天", ar: [{ name: "周杰伦" }] }] } });
    }
    return replyJson({});
  };
  const mixJob = f.start("GET", "/api/music/search", { query: { platform: "mix", q: "晴天", page: "1", pageSize: "25" } });
  await new Promise((r) => setTimeout(r, 20));
  if (resolveKw) resolveKw();
  await mixJob.promise;
  assert.equal(jooxStartedWhileKwPending, true, "joox must run in parallel with catalog platforms in mix");
  const sunnyHits = mixJob.res.body.items.filter((it) => it.name === "晴天");
  assert.equal(sunnyHits.length, 1, "mix must deduplicate same song across platforms");
  assert.equal(sunnyHits[0].platform, "wy", "direct-playable wy (builtin-gd) must outrank non-playable kw");
  assert.ok(mixJob.res.body.items.some((it) => it.platform === "joox"));

  // Search disconnect aborts upstream
  let searchSignal;
  global.fetch = (_url, init) => {
    searchSignal = init.signal;
    return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
  };
  const abortedSearch = f.start("GET", "/api/music/search", { query: { platform: "wy", q: "abortme" } });
  await flush();
  abortedSearch.res.destroyed = true;
  abortedSearch.res.emit("close");
  await abortedSearch.promise;
  assert.equal(searchSignal.aborted, true);
});

test("P1 parseM3u restores EXTINF artist/title/duration, EXT-X-XIANRAN-LX lossless tracks, and safeDecode survives malformed %", async () => {
  const { parsePlaylist } = await lxModPromise;
  const m3u = parsePlaylist(`#EXTM3U
#PLAYLIST:我的歌单
#EXTINF:269,周杰伦 - 晴天
#EXT-X-XIANRAN-LX:{"platform":"wy","id":"186016","songId":"186016","name":"晴天","artists":"周杰伦","album":"叶惠美","durationMs":269000,"picUrl":"https://p1.music.126.net/a.jpg","extra":{"albumId":"18907"}}
lx://wy/186016
#EXTINF:210,林俊杰 - 江南
https://cdn.example.com/jiangnan.mp3
https://cdn.example.com/100% Love.mp3
`, "fav.m3u8");

  assert.equal(m3u.name, "我的歌单");
  assert.equal(m3u.tracks.length, 3);
  assert.equal(m3u.tracks[0].kind, "lx");
  assert.equal(m3u.tracks[0].platform, "wy");
  assert.equal(m3u.tracks[0].songId, "186016");
  assert.equal(m3u.tracks[0].album, "叶惠美");
  assert.equal(m3u.tracks[0].durationMs, 269000);
  assert.equal(m3u.tracks[0].extra.albumId, "18907");

  assert.equal(m3u.tracks[1].artists, "林俊杰");
  assert.equal(m3u.tracks[1].name, "江南");
  assert.equal(m3u.tracks[1].durationMs, 210000);

  assert.equal(m3u.tracks[2].name, "100% Love");
});

test("P1 static verification of database.js and index.js upgrades", () => {
  const dbCode = fs.readFileSync(path.join(__dirname, "../server/database.js"), "utf8");
  assert.match(dbCode, /idx_music_playback_matches_expires/);
  assert.match(dbCode, /DELETE FROM music_playback_matches WHERE expires_at <= \?/);
  assert.match(dbCode, /MusicLyricsStore[\s\S]*try\s*\{\s*return JSON\.parse\(row\.payload\)/);
  assert.match(dbCode, /MusicPlaybackMatchStore[\s\S]*try\s*\{\s*return JSON\.parse\(row\.payload\)/);

  const idxCode = fs.readFileSync(path.join(__dirname, "../server/index.js"), "utf8");
  assert.match(idxCode, /disposeUserMusicRuntimes/);
  assert.match(idxCode, /disposeAllMusicRuntimes/);
  assert.match(idxCode, /music-sources\/\*\*/);
  assert.match(idxCode, /X-Content-Type-Options",\s*"nosniff"/);
  assert.match(idxCode, /ALLOWED_MEDIA_EXTS/);
  assert.match(idxCode, /gracefulShutdown[\s\S]*disposeAllMusicRuntimes[\s\S]*closeDatabase/);
});
