/* 闲然导航 · 服务端数据模式
 * - 同源 GET /api/data 可用时：业务数据不写浏览器 localStorage，仅内存 + 防抖 PUT 到 SQLite
 * - 同源 /api/data 不可用时：禁止业务数据落入浏览器，并让应用停在服务端存储错误页
 * - 登录 token 仍只代表本机会话；账号哈希随 bundle 同步到服务端
 */
(function () {
  "use strict";

  const STORAGE_REQUIRED = true;

  /** 仅 session token 留在本机；业务数据、账号哈希、设置、聊天等都进入服务端 bundle */
  const EXCLUDE_KEYS = new Set([
    "sakura_nav_token_v1",
  ]);

  const realSetItem = Storage.prototype.setItem;
  const realGetItem = Storage.prototype.getItem;
  const realRemoveItem = Storage.prototype.removeItem;
  const realKey = Storage.prototype.key;

  function interceptKey(k) {
    return typeof k === "string" && k.startsWith("sakura_") && !EXCLUDE_KEYS.has(k);
  }

  const mem = new Map();
  let hooked = false;
  let storageMode = "native"; // native | remote | blocked
  let pushTimer = null;
  let remoteActive = false;
  let storageBlocked = false;
  let pending = false;
  let serverRevision = null;
  let conflict = false;
  let editVersion = 0;
  let suppressPush = false;
  let writePromise = null;
  let allowReload = false;

  function showConflict() {
    conflict = true;
    clearTimeout(pushTimer);
    pushTimer = null;
    const banner = document.getElementById("sync-conflict-banner");
    if (banner) banner.hidden = false;
    window.dispatchEvent(new CustomEvent("sakura:sync-conflict"));
  }

  function applyServerBundle(bundle) {
    suppressPush = true;
    try { window.SyncUtils?.apply(bundle, "replace"); }
    finally { suppressPush = false; }
  }

  function emitPetEvent(name, detail) {
    try {
      if (window.SakuraPetEvents?.emit) window.SakuraPetEvents.emit(name, detail || {});
      else window.dispatchEvent(new CustomEvent("sakura-pet-cmd", { detail }));
    } catch (_) {}
  }

  function listLegacyBusinessKeys() {
    const keys = [];
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = realKey.call(window.localStorage, i);
        if (!k) continue;
        if (!interceptKey(k)) continue;
        keys.push(k);
      }
    } catch (_) {}
    return keys;
  }

  function purgeLegacyBusinessStorage() {
    const keys = listLegacyBusinessKeys();
    for (const k of keys) {
      if (!interceptKey(k)) continue;
      try { realRemoveItem.call(window.localStorage, k); } catch (_) {}
    }
    return keys.length;
  }

  /** 首次 hook 时把浏览器 localStorage 里的已有业务键读进 mem。
   *  空服务端库会先上传 mem，再清理这些真实浏览器键，避免迁移中途丢数据。 */
  function seedMemFromLocalStorage() {
    let count = 0;
    for (const k of listLegacyBusinessKeys()) {
      if (mem.has(k)) continue;
      try {
        const v = realGetItem.call(window.localStorage, k);
        if (v != null) {
          mem.set(k, String(v));
          count++;
        }
      } catch (_) {}
    }
    return count;
  }

  /** 给 fetch 加超时，避免极慢网络让 PUT 永远 hang。 */
  function fetchWithTimeout(url, opts, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
  }

  async function putCurrentBundleOnce(snapshot) {
    if (!window.SyncUtils || typeof SyncUtils.collect !== "function") {
      throw new Error("同步模块尚未加载，无法写入服务端");
    }
    const r = await fetchWithTimeout("/api/data", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "If-Match": serverRevision },
      body: snapshot,
    }, 15_000);
    if (!r.ok) {
      const err = new Error("上传失败 HTTP " + r.status);
      err.status = r.status;
      if (r.status === 409 || r.status === 428) {
        showConflict();
        err.message = "服务器数据已更新。请先导出本页备份，再加载最新数据。";
      }
      throw err;
    }
    const revision = r.headers.get("etag");
    if (!revision) throw new Error("服务端缺少数据版本，请更新服务端后重试");
    serverRevision = revision;
    return r;
  }

  /** 网络瞬断 / 服务端刚重启时不立刻丢失数据。指数退避（1s → 3s → 7s）三次重试，
   *  4xx（除 408/429）这种"客户端错"立刻放弃；5xx 和 fetch 失败都重试。 */
  async function saveSnapshot(maxRetry = 3) {
    const version = editVersion;
    const snapshot = JSON.stringify({ ...SyncUtils.collect(false), _syncRevision: serverRevision });
    let lastErr;
    for (let i = 0; i <= maxRetry; i++) {
      if (i > 0) {
        const delay = i === 1 ? 1000 : i === 2 ? 3000 : 7000;
        await new Promise((r) => setTimeout(r, delay));
      }
      try {
        const r = await putCurrentBundleOnce(snapshot);
        pending = editVersion !== version;
        return r;
      } catch (e) {
        lastErr = e;
        const s = +e?.status || 0;
        // 业务错（4xx 但非超时/限流）不要傻乎乎重试
        if (s >= 400 && s < 500 && s !== 408 && s !== 429) break;
      }
    }
    pending = true;
    throw lastErr;
  }

  function putCurrentBundle() {
    if (conflict) return Promise.reject(new Error("同步已暂停，请先导出本页备份并加载最新数据"));
    if (writePromise) return writePromise;
    if (!pending) return Promise.resolve();
    writePromise = (async () => {
      do { await saveSnapshot(); } while (pending && !conflict);
    })().finally(() => { writePromise = null; });
    return writePromise;
  }

  let consecutivePutFailures = 0;
  function schedulePush() {
    if (suppressPush) return;
    if (!remoteActive || !window.SyncUtils || typeof SyncUtils.collect !== "function") return;
    pending = true;
    editVersion++;
    const reload = document.getElementById("sync-conflict-reload");
    if (reload) reload.disabled = true;
    if (conflict) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushTimer = null;
      emitPetEvent("nav:sync:start", { detail: "同步数据" });
      putCurrentBundle().then(() => {
        if (consecutivePutFailures > 0) {
          consecutivePutFailures = 0;
          if (window.toast) window.toast("已重新连接到服务端，数据同步恢复正常");
        }
        emitPetEvent("nav:sync:done", { detail: "已同步", ttl: 1600 });
      }).catch((e) => {
        if (conflict) return;
        consecutivePutFailures += 1;
        // 第一次失败不打扰；连续 ≥3 次才提示用户
        if (consecutivePutFailures >= 3 && window.toast) {
          window.toast("数据同步连续失败，可能网络异常或服务端不可达。改动暂存内存，恢复后会自动重传。", 5000);
        }
        if (consecutivePutFailures >= 2) emitPetEvent("nav:sync:error", { detail: "同步失败", ttl: 2800 });
        else window.SakuraPetEvents?.bus?.clear("sync");
        console.warn("[sakura-remote] PUT failed (retry " + consecutivePutFailures + "x):", e?.message || e);
      });
    }, 1000);
  }

  /** 页面隐藏时尝试送出待保存数据。Beacon 未确认前仍保留 pending。
   *  sendBeacon 无法带 Authorization header，改用 ?token= 查询参数鉴权。 */
  function flushOnUnload() {
    if (!remoteActive || !pending || conflict || writePromise || !serverRevision || !window.SyncUtils) return;
    try {
      const t = window.Auth && typeof Auth.getToken === "function" ? Auth.getToken() : null;
      const url = "/api/data" + (t ? "?token=" + encodeURIComponent(t) : "");
      const body = JSON.stringify({ ...SyncUtils.collect(false), _syncRevision: serverRevision });
      const blob = new Blob([body], { type: "application/json" });
      if (!navigator.sendBeacon || !navigator.sendBeacon(url, blob)) {
        fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
      }
      // Queueing a beacon is not an acknowledgement. Keep the draft pending.
    } catch (_) {}
  }
  window.addEventListener("pagehide", flushOnUnload);
  window.addEventListener("beforeunload", event => {
    flushOnUnload();
    if (!allowReload && (pending || writePromise || conflict)) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnUnload();
  });

  document.getElementById("sync-conflict-export")?.addEventListener("click", () => {
    try {
      const blob = new Blob([JSON.stringify(SyncUtils.collect(false), null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "nav-conflict-backup-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      document.getElementById("sync-conflict-reload").disabled = false;
    } catch (_) {
      window.toast?.("备份导出失败，本页内容仍然保留，请重试");
    }
  });
  document.getElementById("sync-conflict-reload")?.addEventListener("click", () => {
    if (document.getElementById("sync-conflict-reload").disabled) return;
    allowReload = true;
    location.reload();
  });

  function hookStorage() {
    if (hooked) return;
    hooked = true;

    Storage.prototype.setItem = function (key, value) {
      if (this === window.localStorage && interceptKey(key)) {
        if (storageMode === "remote") {
          mem.set(key, String(value));
          schedulePush();
        } else {
          console.warn("[sakura-remote] 已阻止浏览器业务数据写入：", key);
        }
        return;
      }
      return realSetItem.apply(this, arguments);
    };
    Storage.prototype.getItem = function (key) {
      if (this === window.localStorage && interceptKey(key)) {
        if (storageMode === "remote") return mem.has(key) ? mem.get(key) : null;
        return null;
      }
      return realGetItem.apply(this, arguments);
    };
    Storage.prototype.removeItem = function (key) {
      if (this === window.localStorage && interceptKey(key)) {
        if (storageMode === "remote") {
          mem.delete(key);
          schedulePush();
        } else {
          try { realRemoveItem.call(window.localStorage, key); } catch (_) {}
        }
        return;
      }
      return realRemoveItem.apply(this, arguments);
    };
  }

  let resolveReady;
  const ready = new Promise((r) => { resolveReady = r; });
  let initReason = "";
  let authPending = false;

  function blockBrowserBusinessStorage(reason, err) {
    remoteActive = false;
    storageBlocked = true;
    storageMode = "blocked";
    initReason = reason;
    hookStorage();
    if (err) console.warn("[sakura-remote] " + reason, err);
    else console.warn("[sakura-remote] " + reason);
  }

  async function parseJsonResponse(r) {
    const text = await r.text();
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  async function runInit() {
    let r;
    try {
      r = await fetch("/api/data", { credentials: "same-origin" });
    } catch (e) {
      blockBrowserBusinessStorage("服务端存储不可达：" + (e && e.message ? e.message : e), e);
      return;
    }
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("json")) {
      blockBrowserBusinessStorage("当前页面没有同源 /api/data，已停止浏览器本地业务存储");
      return;
    }

    const j = await parseJsonResponse(r);
    if (!j) {
      blockBrowserBusinessStorage("服务端 /api/data 响应不是有效 JSON");
      return;
    }

    if (r.status === 401) {
      // 多账号模式：401 = 服务端存储可用但尚未登录（或会话过期）。
      // 不算“存储不可用”；标记 authPending，由入口逻辑显示登录页，登录成功后整页刷新重新水合。
      authPending = true;
      blockBrowserBusinessStorage("等待登录（服务端存储需要有效会话）");
      return;
    }
    if (r.status === 503) {
      blockBrowserBusinessStorage("服务端 API 不可用");
      return;
    }
    serverRevision = r.headers.get("etag");
    if (!serverRevision) {
      blockBrowserBusinessStorage("服务端版本过旧，请更新服务端后重新加载");
      return;
    }
    if (r.status === 404 && j.empty === true) {
      const seeded = seedMemFromLocalStorage();
      storageMode = "remote";
      storageBlocked = false;
      hookStorage();
      remoteActive = true;
      if (seeded > 0) {
        try {
          pending = true;
          await putCurrentBundle();
          const purged = purgeLegacyBusinessStorage();
          initReason = "服务端模式（空库；已迁移并清理 " + purged + " 个浏览器遗留业务键）";
        } catch (e) {
          blockBrowserBusinessStorage("浏览器遗留数据迁移到服务端失败，已停止写入浏览器", e);
        }
      } else {
        purgeLegacyBusinessStorage();
        initReason = "服务端模式（空库；等待首次保存）";
      }
      return;
    }
    if (r.status === 200 && typeof j.schema === "string" && j.schema.indexOf("sakura-nav@") === 0) {
      storageMode = "remote";
      storageBlocked = false;
      hookStorage();
      remoteActive = true;
      initReason = "服务端模式（已加载 SQLite 数据）";
      applyServerBundle(j);
      const purged = purgeLegacyBusinessStorage();
      if (purged > 0) initReason += "；已清理 " + purged + " 个浏览器遗留业务键";
      return;
    }
    blockBrowserBusinessStorage("无法识别的 /api/data 响应（HTTP " + r.status + "）");
  }

  runInit().catch((e) => {
    blockBrowserBusinessStorage("服务端存储初始化失败：" + (e && e.message ? e.message : e), e);
  }).finally(() => { resolveReady(); });

  /** 立即将当前数据 PUT 到同源 /api/data（不等待防抖） */
  async function pushNow() {
    if (!remoteActive) {
      throw new Error("当前不是服务端存储模式（需同源且已启用 /api/data）");
    }
    if (suppressPush) return;
    clearTimeout(pushTimer);
    pushTimer = null;
    await putCurrentBundle();
    purgeLegacyBusinessStorage();
  }

  /** 从同源 /api/data 拉取并覆盖当前内存数据 */
  async function pullNow() {
    if (!remoteActive) throw new Error("当前不是服务端存储模式");
    if (pending || writePromise || conflict) throw new Error("本页有未保存内容，请先导出备份再重新加载");
    const r = await fetch("/api/data", { credentials: "same-origin" });
    if (r.status === 503) throw new Error("服务端未配置 API 密钥");
    if (r.status === 401) throw new Error("未授权");
    const j = await parseJsonResponse(r);
    if (r.status === 404 && j && j.empty === true) {
      throw new Error("服务器上尚无保存的数据");
    }
    if (r.status === 200 && j && typeof j.schema === "string" && j.schema.indexOf("sakura-nav@") === 0) {
      const revision = r.headers.get("etag");
      if (!revision) throw new Error("服务端缺少数据版本");
      // An edit made while the GET was in flight must not be replaced by its response.
      if (pending || writePromise || conflict) throw new Error("拉取期间本页已修改，保留本页内容");
      clearTimeout(pushTimer);
      pushTimer = null;
      serverRevision = revision;
      applyServerBundle(j);
      purgeLegacyBusinessStorage();
      return;
    }
    throw new Error("无法应用服务端数据（HTTP " + r.status + "）");
  }

  window.SakuraRemote = {
    ready,
    init: () => ready,
    isRemote: () => remoteActive,
    isRequired: () => STORAGE_REQUIRED,
    isBlocked: () => storageBlocked,
    authPending: () => authPending,
    reason: () => initReason,
    pushNow,
    pullNow,
    hasConflict: () => conflict,
    // Another tab already saved this preference; update this tab's cache without a second PUT.
    acceptPetConfig(config) {
      if (storageMode !== "remote" || config?.schemaVersion !== 3) return false;
      const key = "sakura_pet_v3";
      let previous = null;
      try { previous = JSON.parse(mem.get(key) || "null"); } catch (_) {}
      if (Number(previous?.updatedAt || 0) > Number(config.updatedAt || 0)) return false;
      mem.set(key, JSON.stringify(config));
      return true;
    },
    _getBrowserLocalItem: (key) => realGetItem.call(window.localStorage, key),
    _removeBrowserLocalItem: (key) => realRemoveItem.call(window.localStorage, key),
    _purgeLegacyBusinessStorage: purgeLegacyBusinessStorage,
  };
})();
