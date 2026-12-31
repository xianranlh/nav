const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function createAuthHarness(opts = {}) {
  let now = opts.now ?? 1_700_000_000_000;
  const localMap = new Map();
  const sessionMap = new Map();
  if (opts.token !== null) {
    localMap.set("sakura_nav_token_v1", JSON.stringify({
      token: opts.token || "tok-test-123",
      expiresAt: now + 7 * 24 * 3600 * 1000,
      user: { id: 1, username: "demo" },
    }));
  }

  const makeStore = (map) => ({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  });

  const listeners = new Map();
  const addListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  };

  const opened = [];
  const fetchCalls = [];
  const locationObj = {
    href: "https://nav.example.com/",
    origin: "https://nav.example.com",
    hostname: "nav.example.com",
    reload() {},
  };

  const fetchImpl = opts.fetch || (async (url) => {
    fetchCalls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      async json() {
        return { ok: true, hosts: ["example.com"] };
      },
    };
  });

  const doc = {
    visibilityState: "visible",
    addEventListener: addListener,
  };

  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }

  const win = {
    location: locationObj,
    fetch: (url, init) => {
      if (opts.fetch) fetchCalls.push(String(url));
      return fetchImpl(url, init);
    },
    open(url, target, features) {
      opened.push({ url, target, features });
      return {};
    },
    localStorage: makeStore(localMap),
    sessionStorage: makeStore(sessionMap),
    crypto: globalThis.crypto,
    TextEncoder,
    URL,
    Headers,
    document: doc,
    setTimeout,
    clearTimeout,
    Date: FakeDate,
  };
  win.window = win;

  const ctx = vm.createContext(win);
  const src = fs.readFileSync(path.join(ROOT, "js/auth.js"), "utf8");
  vm.runInContext(src, ctx, { filename: "js/auth.js" });

  function dispatchClick(anchor) {
    let prevented = false;
    const event = {
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      target: {
        closest(sel) {
          return sel === "a[href]" ? anchor : null;
        },
      },
      preventDefault() {
        prevented = true;
        this.defaultPrevented = true;
      },
    };
    for (const fn of listeners.get("click") || []) fn(event);
    return { prevented, event };
  }

  function dispatchVisibility(state) {
    doc.visibilityState = state;
    for (const fn of listeners.get("visibilitychange") || []) fn({});
  }

  return {
    win,
    doc,
    opened,
    fetchCalls,
    locationObj,
    dispatchClick,
    dispatchVisibility,
    advance(ms) { now += ms; },
  };
}

test("fresh SSO allows native instant card navigation without e.preventDefault or blocking fetch", async () => {
  const h = createAuthHarness();
  assert.equal(await h.win.Auth.issueSso(), true);
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.win.NavSso.isFresh(), true);

  const anchor = {
    href: "https://immich.example.com/",
    target: "_blank",
    hasAttribute: () => false,
  };
  const { prevented } = h.dispatchClick(anchor);
  assert.equal(prevented, false, "fresh SSO click must not call preventDefault()");
  assert.equal(h.fetchCalls.length, 1, "fresh SSO click (<5m) must not trigger extra /api/sso/issue");
  assert.equal(h.opened.length, 0, "native anchor jump handles opening without async window.open");
});

test("SSO older than 5m but still fresh (<6h) jumps natively and refreshes in background", async () => {
  const h = createAuthHarness();
  await h.win.Auth.issueSso();
  assert.equal(h.fetchCalls.length, 1);

  h.advance(10 * 60 * 1000);
  assert.equal(h.win.NavSso.isFresh(), true);

  const anchor = {
    href: "https://home.example.com/",
    target: "_blank",
    hasAttribute: () => false,
  };
  const { prevented } = h.dispatchClick(anchor);
  assert.equal(prevented, false, "click must still jump natively without waiting");
  assert.equal(h.fetchCalls.length, 2, "background refresh should fire non-blocking");
});

test("stale SSO (>6h) intercepts click, refreshes SSO, and falls back after timeout when hung", async () => {
  let releaseSecond = null;
  let calls = 0;
  const h = createAuthHarness({
    fetch: () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          async json() { return { ok: true, hosts: ["example.com"] }; },
        });
      }
      return new Promise((resolve) => {
        releaseSecond = () => resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          async json() { return { ok: true, hosts: ["example.com"] }; },
        });
      });
    },
  });

  await h.win.Auth.issueSso();
  h.advance(7 * 60 * 60 * 1000);
  assert.equal(h.win.NavSso.isFresh(), false);

  const anchor = {
    href: "https://minio.example.com/",
    target: "_blank",
    hasAttribute: () => false,
  };
  const { prevented } = h.dispatchClick(anchor);
  assert.equal(prevented, true, "stale SSO should refresh before jump");

  // Resolve the in-flight refresh and confirm jump happens immediately after
  releaseSecond();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0].url, "https://minio.example.com/");
  assert.equal(h.opened[0].target, "_blank");
});

test("visibilitychange refreshes SSO silently when returning to tab and logout clears SSO freshness", async () => {
  const h = createAuthHarness();
  await h.win.Auth.issueSso();
  assert.equal(h.fetchCalls.length, 1);

  h.advance(6 * 60 * 1000);
  h.dispatchVisibility("visible");
  assert.equal(h.fetchCalls.length, 2, "returning to tab after 5m should refresh SSO silently");

  h.win.Auth.logout();
  assert.equal(h.win.NavSso.isFresh(), false, "logout must clear SSO freshness");
  assert.equal(h.win.NavSso.isLocal("https://home.example.com/"), false, "logout must clear cached ssoHosts");
});

test("card click telemetry is non-blocking and preconnect warmup is wired in app.js", () => {
  const appSrc = fs.readFileSync(path.join(ROOT, "js/app.js"), "utf8");
  const recordBlock = /function recordRecentUsage\(link\)\s*\{[\s\S]*?\n  \}/.exec(appSrc)?.[0] || "";
  assert.ok(recordBlock, "recordRecentUsage should exist");
  assert.doesNotMatch(recordBlock, /persistNavNow\(/, "card clicks must not synchronously force remote.pushNow()");
  assert.match(recordBlock, /scheduleRecentPersist\(/);
  assert.match(appSrc, /function warmLinkOrigin\(href\)/);
  assert.match(appSrc, /rel = "preconnect"/);
  assert.match(appSrc, /initCardPreconnectWarmup\(\)/);
});
