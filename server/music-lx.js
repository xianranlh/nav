/**
 * 闲然导航 · 洛雪音源运行时 + 曲库搜索 + 播放列表导入
 *
 * 播放地址来源（对齐 TuneFree）：
 *   1) 内置 GD 音乐台（music.gdstudio.xyz）
 *   2) 内置解析（网易 EAPI / QQ vkey / 酷我 convert_url）
 *   3) 用户导入的 LX 音源脚本（隔离 VM）
 *   4) 用户配置的 HTTP 音源 API
 *   5) 公开曲库搜索 + 跨源同曲兜底
 *   6) AIMP / M3U / PLS 播放列表解析
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import util from "node:util";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { once } from "node:events";
import {
  GD_SOURCE_ID, gdCall, gdCan, gdLyric, gdMusicUrl, gdPic, gdSearch, gdSourceRecord,
  publicGdSource, resetGdTimeSync, toGdApiSource,
} from "./music-gd.js";
import {
  NATIVE_SOURCE_ID, nativeCan, nativeMusicUrl, nativeSourceRecord, publicNativeSource,
} from "./music-native.js";

export const PLATFORMS = [
  { id: "kw", name: "酷我" },
  { id: "kg", name: "酷狗" },
  { id: "wy", name: "网易" },
  { id: "tx", name: "QQ" },
  { id: "mg", name: "咪咕" },
  { id: "joox", name: "JOOX" },
  { id: "mix", name: "聚合" },
];

export const API_PRESETS = {
  "lx-api": {
    label: "洛雪 API Server",
    search: "",
    url: "{base}/url/{source}/{id}/{quality}",
    lyric: "{base}/lrc/{source}/{id}",
  },
  query: {
    label: "Query 风格",
    search: "{base}/search?source={source}&keywords={q}&page={page}&pageSize={pageSize}",
    url: "{base}/url?source={source}&songId={id}&quality={quality}",
    lyric: "{base}/lrc?source={source}&songId={id}",
  },
};

const MAX_SOURCES = 20;
const MAX_SCRIPT_BYTES = 1.5 * 1024 * 1024;
const INIT_TIMEOUT_MS = 12000;
const ACTION_TIMEOUT_MS = 12000;
const URL_TIMEOUT_MS = 12000;
const LYRIC_TIMEOUT_MS = 8000;
const SEARCH_TIMEOUT_MS = 10000;
const TICKET_TTL_MS = 10 * 60 * 1000;
const URL_CACHE_TTL_MS = 10 * 60 * 1000;
const URL_CACHE_MIN_TTL_MS = 30 * 1000;
const RESOLVE_TIMEOUT_MS = 12000;
const SOURCE_ATTEMPT_MS = 5000;
const FALLBACK_DELAY_MS = 250;
const NEGATIVE_CACHE_TTL_MS = 30 * 1000;
const NEGATIVE_CACHE_MAX = 500;
const LX_API_MAX_BYTES = 4 * 1024 * 1024;
const SCRIPT_MAX_BYTES = 1.5 * 1024 * 1024;
const STREAM_TTFB_TIMEOUT_MS = 15 * 1000;
const STREAM_IDLE_TIMEOUT_MS = 30 * 1000;
const TICKETS_MAX = 2000;
const TICKETS_SWEEP_MS = 60 * 1000;
const PIC_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PIC_CACHE_MAX = 500;
const ORDER_STAGGER_MS = 120;
const HEALTH_COOLDOWN_BASE_MS = 30 * 1000;
const HEALTH_COOLDOWN_MAX_MS = 5 * 60 * 1000;
const HEALTH_FAILURE_THRESHOLD = 3;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const tickets = new Map(); // ticket -> { url, referer, expiresAt }
const runtimeCache = new Map(); // `${userId}:${sourceId}` -> LxRuntime
const urlCache = new Map(); // key -> { exp, val }
const negativeUrlCache = new Map(); // key -> { exp }
const providerHealth = new Map(); // `${userId}:${sourceId}` -> ProviderHealth
const picCache = new Map(); // `${userId}:${platform}:${id}` -> { exp, url }

/** 周期回收过期 ticket / urlCache / 负缓存（unref 不阻止进程退出）。 */
const ticketsSweeper = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of tickets) {
    if (v.expiresAt < now) tickets.delete(k);
  }
  for (const [k, v] of urlCache) {
    if (now > v.exp) urlCache.delete(k);
  }
  for (const [k, v] of negativeUrlCache) {
    if (now > v.exp) negativeUrlCache.delete(k);
  }
  for (const [k, v] of picCache) {
    if (now > v.exp) picCache.delete(k);
  }
}, TICKETS_SWEEP_MS);
try { ticketsSweeper.unref?.(); } catch (_) {}

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const NON_AUDIO_CT_RE = /^text\//i;
const NON_AUDIO_APP_RE = /^application\/(json|xml|javascript|xhtml)/i;

function isByteLike(x) {
  return ArrayBuffer.isView(x) || util.types.isAnyArrayBuffer(x);
}

/**
 * 大小写无关合并（caller 覆盖 defaults）、校验合法头名、剔除 CR/LF/控制字符、
 * 对 >0xFF 非 ASCII 字符（如星海脚本 UA 中的 `星`）做安全 UTF-8 percent-encode，
 * 保证返回的永远是合法 ByteString 头。formData 场景由调用方删除手工
 * `content-type`（fetch 会自动生成带 boundary 的 multipart 头）。
 */
export function sanitizeRequestHeaders(rawHeaders, defaults) {
  const merged = {};
  const put = (key, value) => {
    if (value == null) return;
    const name = String(key).trim();
    if (!name || !HEADER_NAME_RE.test(name)) return;
    merged[name.toLowerCase()] = sanitizeHeaderValue(value);
  };
  const visit = (src) => {
    if (!src) return;
    if (typeof src.forEach === "function" && (src instanceof Headers || typeof src.get === "function")) {
      src.forEach((v, k) => put(k, v));
    } else if (Array.isArray(src)) {
      for (const pair of src) {
        if (Array.isArray(pair) && pair.length >= 2) put(pair[0], pair[1]);
      }
    } else if (typeof src === "object") {
      for (const [k, v] of Object.entries(src)) put(k, v);
    }
  };
  visit(defaults);
  visit(rawHeaders);
  const out = new Headers();
  for (const [k, v] of Object.entries(merged)) out.set(k, v);
  return out;
}

function sanitizeHeaderValue(value) {
  return String(value ?? "")
    .replace(/[\x00-\x08\x0a-\x1f\x7f]/g, "")
    .replace(/[^\x00-\xFF]/g, (c) => {
      try { return encodeURIComponent(c); } catch (_) { return ""; }
    });
}

/**
 * 逐跳 SSRF 校验的 fetch：
 * - `redirect: "manual"` 手动跟随，每一跳都过 `isSafeHttpUrl`
 * - 跨源跳转剥离 authorization / cookie / proxy-authorization
 * - 301/302/303 转 GET（同时清除 content-type/content-length）；307/308 保持方法
 * - 中间 3xx 响应体立即取消；`cancelBodyWhenNotOk` 时非 2xx 终响也取消 body 防泄漏
 */
export async function fetchWithSafeRedirects(url, init, isSafeHttpUrl, { maxRedirects = 5, cancelBodyWhenNotOk = false } = {}) {
  const signal = init?.signal;
  if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
  const original = String(url);
  let currentUrl = original;
  let method = String(init?.method || "GET").toUpperCase();
  const headers = sanitizeRequestHeaders(init?.headers, undefined);
  let body = init?.body;
  const hops = Math.max(0, Number(maxRedirects) || 0);
  let strippedSensitive = false;
  for (let hop = 0; hop <= hops; hop++) {
    if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
    if (!(await isSafeHttpUrl(currentUrl))) {
      const err = new Error("blocked url");
      err.code = "BLOCKED_URL";
      throw err;
    }
    if (hop > 0 && !strippedSensitive) {
      let crossOrigin = false;
      try {
        crossOrigin = new URL(original).origin !== new URL(currentUrl).origin;
      } catch (_) {
        crossOrigin = true;
      }
      if (crossOrigin) {
        headers.delete("authorization");
        headers.delete("proxy-authorization");
        headers.delete("cookie");
        strippedSensitive = true;
      }
    }
    const response = await fetch(currentUrl, {
      ...init,
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : body,
      redirect: "manual",
    });
    const location = response.headers.get("location");
    const status = response.status;
    const isRedirectStatus = !!location && [301, 302, 303, 307, 308].includes(status);
    if (!isRedirectStatus || hops === 0) {
      if (cancelBodyWhenNotOk && !response.ok && response.body) {
        await response.body.cancel().catch(() => {});
      }
      return response;
    }
    // 中间跳转的 body 直接丢弃，释放连接
    if (response.body) await response.body.cancel().catch(() => {});
    if (hop >= hops) {
      const err = new Error("too many redirects");
      err.code = "TOO_MANY_REDIRECTS";
      throw err;
    }
    try {
      currentUrl = new URL(location, currentUrl).toString();
    } catch (_) {
      const err = new Error("invalid redirect location");
      err.code = "BAD_REDIRECT";
      throw err;
    }
    if ([301, 302, 303].includes(status) && method !== "GET" && method !== "HEAD") {
      method = "GET";
      body = undefined;
      headers.delete("content-type");
      headers.delete("content-length");
    }
  }
  const err = new Error("too many redirects");
  err.code = "TOO_MANY_REDIRECTS";
  throw err;
}

/** 流式读取响应体，超过 maxBytes 立即取消并抛错（防资源泄漏）。 */
export async function readBodyLimited(response, maxBytes) {
  const limit = Math.max(1, Number(maxBytes) || 1024);
  if (!response?.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let exceeded = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        exceeded = true;
        await reader.cancel().catch(() => {});
        const err = new Error("response too large");
        err.code = "TOO_LARGE";
        throw err;
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } catch (e) {
    if (!exceeded) await reader.cancel().catch(() => {});
    throw e;
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
}

function contentTypeFromUrl(url) {
  const pathname = String(url || "").split(/[?#]/)[0].toLowerCase();
  if (pathname.endsWith(".m4a") || pathname.endsWith(".mp4")) return "audio/mp4";
  if (pathname.endsWith(".flac")) return "audio/flac";
  if (pathname.endsWith(".wav")) return "audio/wav";
  if (pathname.endsWith(".ogg") || pathname.endsWith(".opus")) return "audio/ogg";
  if (pathname.endsWith(".aac")) return "audio/aac";
  if (pathname.endsWith(".webm")) return "audio/webm";
  return "audio/mpeg";
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => finish();
    const timer = setTimeout(finish, Math.max(0, Number(ms) || 0));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isHealthFailure(err, isInitCrash = false) {
  if (!err && !isInitCrash) return false;
  if (err?.name === "AbortError") return false;
  if (err?.code === "VIP") return false;
  if (isInitCrash) return true;
  if (err?.name === "TimeoutError") return true;
  if (err?.code === "RATE_LIMIT" || err?.code === "UNAVAILABLE") return true;
  return false;
}

class ProviderHealth {
  constructor() {
    this.consecutiveFailures = 0;
    this.cooldownLevel = 0;
    this.openUntil = 0;
    this.probeInFlight = false;
    this.avgLatencyMs = 0;
    this.lastError = "";
    this.lastSuccessAt = 0;
    this.lastFailureAt = 0;
  }

  isCoolingDown(now = Date.now()) {
    return this.openUntil > now;
  }

  tryAcquire(now = Date.now()) {
    if (this.openUntil > now) return { allowed: false, halfOpen: false };
    if (this.openUntil > 0) {
      if (this.probeInFlight) return { allowed: false, halfOpen: true };
      this.probeInFlight = true;
      return { allowed: true, halfOpen: true };
    }
    return { allowed: true, halfOpen: false };
  }

  releaseProbe() {
    this.probeInFlight = false;
  }

  recordSuccess(latencyMs) {
    this.consecutiveFailures = 0;
    this.cooldownLevel = 0;
    this.openUntil = 0;
    this.probeInFlight = false;
    this.lastError = "";
    this.lastSuccessAt = Date.now();
    const ms = Math.max(0, Number(latencyMs) || 0);
    if (ms > 0) {
      this.avgLatencyMs = this.avgLatencyMs > 0
        ? Math.round(this.avgLatencyMs * 0.7 + ms * 0.3)
        : Math.round(ms);
    }
  }

  recordFailure(err, { isInitCrash = false } = {}) {
    this.probeInFlight = false;
    if (!isHealthFailure(err, isInitCrash)) return;
    const now = Date.now();
    const wasHalfOpen = this.openUntil > 0 && this.openUntil <= now;
    this.lastFailureAt = now;
    this.lastError = String(err?.message || err || "error").slice(0, 200);
    this.consecutiveFailures += 1;
    if (wasHalfOpen || err?.code === "RATE_LIMIT" || this.consecutiveFailures >= HEALTH_FAILURE_THRESHOLD) {
      const dur = Math.min(HEALTH_COOLDOWN_MAX_MS, HEALTH_COOLDOWN_BASE_MS * (2 ** this.cooldownLevel));
      this.cooldownLevel = Math.min(this.cooldownLevel + 1, 5);
      this.openUntil = now + dur;
    }
  }

  reset() {
    this.consecutiveFailures = 0;
    this.cooldownLevel = 0;
    this.openUntil = 0;
    this.probeInFlight = false;
    this.lastError = "";
  }

  snapshot(now = Date.now()) {
    const cooling = this.openUntil > now;
    const halfOpen = !cooling && this.openUntil > 0;
    return {
      state: cooling ? "cooldown" : halfOpen ? "half-open" : "ok",
      consecutiveFailures: this.consecutiveFailures,
      avgLatencyMs: this.avgLatencyMs,
      openUntil: cooling ? this.openUntil : 0,
      lastError: this.lastError,
    };
  }
}

function getProviderHealth(userId, sourceId) {
  const key = `${userId}:${sourceId}`;
  let h = providerHealth.get(key);
  if (!h) {
    h = new ProviderHealth();
    providerHealth.set(key, h);
    if (providerHealth.size > 2000) {
      const first = providerHealth.keys().next().value;
      if (first != null) providerHealth.delete(first);
    }
  }
  return h;
}

function resetProviderHealth(userId, sourceId) {
  const h = providerHealth.get(`${userId}:${sourceId}`);
  if (h) h.reset();
}

function clearUserCaches(userId) {
  const prefix = `${userId}:`;
  for (const k of urlCache.keys()) {
    if (String(k).startsWith(prefix)) urlCache.delete(k);
  }
  for (const k of negativeUrlCache.keys()) {
    if (String(k).startsWith(prefix)) negativeUrlCache.delete(k);
  }
}

function disposeRuntime(userId, sourceId) {
  const key = `${userId}:${sourceId}`;
  const rt = runtimeCache.get(key);
  if (rt) {
    runtimeCache.delete(key);
    try { rt.dispose(); } catch (_) {}
  }
}

export function disposeUserMusicRuntimes(userId) {
  const prefix = `${userId}:`;
  for (const [k, rt] of runtimeCache) {
    if (String(k).startsWith(prefix)) {
      runtimeCache.delete(k);
      try { rt.dispose(); } catch (_) {}
    }
  }
  clearUserCaches(userId);
  for (const k of providerHealth.keys()) {
    if (String(k).startsWith(prefix)) providerHealth.delete(k);
  }
  for (const k of picCache.keys()) {
    if (String(k).startsWith(prefix)) picCache.delete(k);
  }
}

export function disposeAllMusicRuntimes() {
  for (const [k, rt] of runtimeCache) {
    runtimeCache.delete(k);
    try { rt.dispose(); } catch (_) {}
  }
  urlCache.clear();
  negativeUrlCache.clear();
  providerHealth.clear();
  picCache.clear();
  tickets.clear();
}

// Optional update notices are informational; explicit expiry blocks a provider.
export function sourceExpiryReason(alert) {
  const message = String(alert?.log || "");
  return /版本过低|已过期|已经过期|停止服务|已停用|已失效|停止维护|已下线|version.*(?:expired|too old)/i.test(message)
    ? message.slice(0, 240) : "";
}

function sourcesDir(dataDir, userId) {
  return path.join(dataDir, "music-sources", String(userId || "0"));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeId(id) {
  const s = String(id || "");
  return /^[a-zA-Z0-9_-]{6,64}$/.test(s) ? s : null;
}

export async function probeLxScript(script, isSafeHttpUrl) {
  const rt = new LxRuntime(script, parseSourceHeader(script), isSafeHttpUrl);
  try {
    const inited = await rt.ensure();
    return { inited, runtime: rt };
  } catch (e) {
    rt.dispose();
    throw e;
  }
}

export function parseSourceHeader(script) {
  const head = String(script || "").slice(0, 2500);
  const pick = (key) => {
    const re = new RegExp(`@${key}\\s+([^\\n\\r*]+)`, "i");
    const m = re.exec(head);
    return m ? m[1].trim() : "";
  };
  return {
    name: pick("name") || "未命名音源",
    description: pick("description"),
    version: pick("version"),
    author: pick("author"),
    homepage: pick("homepage"),
  };
}

export function fillTemplate(tpl, vars) {
  return String(tpl || "").replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => {
    const v = vars[k];
    if (v == null) return "";
    if (k === "base") return String(v).replace(/\/+$/, "");
    if (k === "q" || k === "keywords") return encodeURIComponent(String(v));
    return encodeURIComponent(String(v));
  });
}

function toBuf(x) {
  if (Buffer.isBuffer(x)) return x;
  if (ArrayBuffer.isView(x)) return Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  if (util.types.isAnyArrayBuffer(x)) return Buffer.from(x);
  if (typeof x === "string") return Buffer.from(x);
  if (x && x.type === "Buffer" && Array.isArray(x.data)) return Buffer.from(x.data);
  return Buffer.from(String(x ?? ""));
}

function aesMode(mode, key) {
  const m = String(mode || "aes-128-cbc").toLowerCase();
  if (m.includes("aes")) return m;
  const bits = toBuf(key).length >= 32 ? "256" : toBuf(key).length >= 24 ? "192" : "128";
  if (m === "ecb") return `aes-${bits}-ecb`;
  if (m === "cfb") return `aes-${bits}-cfb`;
  return `aes-${bits}-cbc`;
}

function makeLxUtils() {
  return {
    buffer: {
      from: (...args) => Buffer.from(...args),
      bufToString(buf, format) {
        if (Buffer.isBuffer(buf) || isByteLike(buf)) {
          return toBuf(buf).toString(format);
        }
        return Buffer.from(buf, "binary").toString(format);
      },
    },
    crypto: {
      aesEncrypt(buffer, mode, key, iv) {
        const alg = aesMode(mode, key);
        const keyBuf = toBuf(key);
        const isEcb = /ecb/i.test(alg);
        const cipher = crypto.createCipheriv(
          alg,
          keyBuf,
          isEcb ? null : toBuf(iv || Buffer.alloc(16)),
        );
        return Buffer.concat([cipher.update(toBuf(buffer)), cipher.final()]);
      },
      md5(str) {
        return crypto.createHash("md5").update(String(str ?? "")).digest("hex");
      },
      randomBytes(size) {
        return crypto.randomBytes(Number(size) || 16);
      },
      rsaEncrypt(buffer, key) {
        const b = toBuf(buffer);
        const padded = b.length >= 128 ? b : Buffer.concat([Buffer.alloc(128 - b.length), b]);
        return crypto.publicEncrypt(
          { key: String(key), padding: crypto.constants.RSA_NO_PADDING },
          padded,
        );
      },
    },
    zlib: {
      inflate(buf) {
        return new Promise((resolve, reject) => {
          zlib.inflate(toBuf(buf), (err, data) => (err ? reject(err) : resolve(data)));
        });
      },
      deflate(data) {
        return new Promise((resolve, reject) => {
          zlib.deflate(toBuf(data), (err, buf) => (err ? reject(err) : resolve(buf)));
        });
      },
    },
  };
}

async function lxHttpRequest(url, options, isSafeHttpUrl) {
  if (options?.signal?.aborted) {
    throw options.signal.reason || new DOMException("Aborted", "AbortError");
  }
  const method = String(options?.method || "GET").toUpperCase();
  const timeout = Math.min(Number(options?.timeout) || ACTION_TIMEOUT_MS, 20000);
  let reqUrl = String(url || "");
  if (!(await isSafeHttpUrl(reqUrl))) {
    const err = new Error("blocked url");
    err.code = "BLOCKED_URL";
    throw err;
  }
  const headers = sanitizeRequestHeaders(options?.headers, { "user-agent": UA });
  let body;
  if (options?.form && typeof options.form === "object") {
    if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded");
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(options.form)) {
      if (v != null) sp.append(k, String(v));
    }
    body = sp.toString();
  } else if (options?.formData && typeof options.formData === "object") {
    headers.delete("content-type");
    const fd = new FormData();
    for (const [k, v] of Object.entries(options.formData)) {
      if (v != null) fd.append(k, isByteLike(v) ? new Blob([toBuf(v)]) : v);
    }
    body = fd;
  } else if (options?.body != null) {
    if (isByteLike(options.body)) {
      body = toBuf(options.body);
    } else if ((method === "GET" || method === "HEAD") && typeof options.body === "object") {
      const u = new URL(reqUrl);
      for (const [k, v] of Object.entries(options.body)) {
        if (v != null) u.searchParams.set(k, String(v));
      }
      reqUrl = u.toString();
    } else if (typeof options.body === "object") {
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
      body = JSON.stringify(options.body);
    } else {
      body = options.body;
    }
  }
  const followMax = (options?.follow_max != null && options?.follow_max !== "")
    ? Number(options.follow_max)
    : NaN;
  const maxRedirects = (options?.followRedirect === false || followMax === 0)
    ? 0
    : (Number.isFinite(followMax) && followMax > 0
      ? Math.min(followMax, 10)
      : 5);
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error("音源请求超时");
    err.name = "TimeoutError";
    ctrl.abort(err);
  }, timeout);
  try { timer.unref?.(); } catch (_) {}
  const abort = () => ctrl.abort(options.signal.reason || new DOMException("Aborted", "AbortError"));
  if (options?.signal) {
    if (options.signal.aborted) abort();
    else options.signal.addEventListener("abort", abort, { once: true });
  }
  try {
    const r = await fetchWithSafeRedirects(
      reqUrl,
      {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : body,
        signal: ctrl.signal,
      },
      isSafeHttpUrl,
      { maxRedirects },
    );
    const rawBuf = await readBodyLimited(r, LX_API_MAX_BYTES);
    let parsed = rawBuf.toString("utf8");
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("json") || /^\s*[\[{]/.test(parsed)) {
      try { parsed = JSON.parse(parsed); } catch (_) { /* keep text */ }
    }
    const hdrs = {};
    r.headers.forEach((v, k) => { hdrs[k] = v; });
    return {
      body: parsed,
      statusCode: r.status,
      statusMessage: r.statusText,
      headers: hdrs,
      raw: rawBuf,
      bytes: rawBuf.length,
    };
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener("abort", abort);
  }
}

/** Wrap host functions as same-realm closures so obfuscated sources can bind() them. */
function installHostFns(ctx, hostMap) {
  ctx.__hostInject = hostMap;
  vm.runInContext(`
    (() => {
      const hosts = globalThis.__hostInject;
      function wrapFn(fn, name) {
        const wrapped = function (...args) {
          if (new.target) return new fn(...args);
          return fn.apply(this, args);
        };
        try { Object.defineProperty(wrapped, "name", { value: name }); } catch (_) {}
        return wrapped;
      }
      for (const name of Object.keys(hosts)) {
        const value = hosts[name];
        globalThis[name] = typeof value === "function" ? wrapFn(value, name) : value;
      }
      delete globalThis.__hostInject;
    })();
  `, ctx);
}

function installLxProxy(ctx, hostLx) {
  ctx.__hostLx = hostLx;
  vm.runInContext(`
    (() => {
      const host = globalThis.__hostLx;
      const wrap = (fn) => function (...args) { return fn.apply(host, args); };
      const wrapObj = (obj) => {
        const out = {};
        for (const key of Object.keys(obj || {})) {
          const v = obj[key];
          out[key] = typeof v === "function" ? wrap(v)
            : (v && typeof v === "object") ? wrapObj(v)
            : v;
        }
        return out;
      };
      globalThis.lx = {
        EVENT_NAMES: host.EVENT_NAMES,
        version: host.version,
        env: host.env,
        currentScriptInfo: host.currentScriptInfo,
        utils: wrapObj(host.utils),
        request: wrap(host.request),
        send: wrap(host.send),
        on: wrap(host.on),
      };
      delete globalThis.__hostLx;
    })();
  `, ctx);
}

class LxRuntime {
  constructor(script, meta, isSafeHttpUrl, onUpdateAlert) {
    this.script = script;
    this.meta = meta || {};
    this.isSafeHttpUrl = isSafeHttpUrl;
    this.onUpdateAlert = typeof onUpdateAlert === "function" ? onUpdateAlert : null;
    this.handler = null;
    this.inited = null;
    this.updateAlert = null;
    this.ready = null;
    this.disposed = false;
    this.timers = new Set();
    this._alertTimers = new Set();
    this._alertWaiters = [];
    this.activeControllers = new Set();
    this.requestScope = new AsyncLocalStorage();
  }

  waitForUpdateAlert(ms = 2000) {
    if (this.updateAlert || this.disposed) return Promise.resolve(this.updateAlert);
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this._alertTimers.delete(timer);
        const idx = this._alertWaiters.indexOf(done);
        if (idx >= 0) this._alertWaiters.splice(idx, 1);
        resolve(val);
      };
      const timer = setTimeout(() => done(this.updateAlert), ms);
      this._alertTimers.add(timer);
      this._alertWaiters.push(done);
    });
  }

  dispose() {
    this.disposed = true;
    for (const id of this.timers) {
      try { clearTimeout(id); } catch (_) {}
      try { clearInterval(id); } catch (_) {}
    }
    this.timers.clear();
    for (const timer of this._alertTimers) {
      try { clearTimeout(timer); } catch (_) {}
    }
    this._alertTimers.clear();
    for (const w of this._alertWaiters.splice(0)) {
      try { w(this.updateAlert); } catch (_) {}
    }
    for (const ctrl of this.activeControllers) {
      try { ctrl.abort(new DOMException("Runtime disposed", "AbortError")); } catch (_) {}
    }
    this.activeControllers.clear();
  }

  async ensure() {
    if (this.disposed) throw new Error("音源已释放");
    if (this.ready) return this.ready;
    this.ready = this._boot();
    try {
      await this.ready;
    } catch (e) {
      this.ready = null;
      this.dispose();
      throw e;
    }
    return this.inited;
  }

  async _boot() {
    const self = this;
    let resolveInit;
    let rejectInit;
    const initWait = new Promise((res, rej) => {
      resolveInit = res;
      rejectInit = rej;
    });

    const lx = {
      EVENT_NAMES: { request: "request", inited: "inited", updateAlert: "updateAlert" },
      // Match official desktop custom-source API version (preload.js).
      version: "2.0.0",
      env: "desktop",
      currentScriptInfo: {
        name: this.meta.name || "",
        description: this.meta.description || "",
        version: this.meta.version || "",
        author: this.meta.author || "",
        rawScript: this.script,
        homepage: this.meta.homepage || "",
      },
      utils: makeLxUtils(),
      request(url, opts, cb) {
        const options = typeof opts === "function" ? {} : (opts || {});
        const callback = typeof opts === "function" ? opts : cb;
        const parent = self.requestScope.getStore();
        if (self.disposed || parent?.aborted) {
          return () => {};
        }
        const ctrl = new AbortController();
        self.activeControllers.add(ctrl);
        const onAbort = () => ctrl.abort(parent.reason || new DOMException("Aborted", "AbortError"));
        parent?.addEventListener("abort", onAbort, { once: true });
        let aborted = false;
        lxHttpRequest(url, { ...options, signal: ctrl.signal }, self.isSafeHttpUrl)
          .then((resp) => {
            if (aborted || self.disposed || parent?.aborted) return;
            if (typeof callback === "function") callback(null, resp, resp.body);
          })
          .catch((err) => {
            if (aborted || self.disposed || parent?.aborted) return;
            if (typeof callback === "function") callback(err, null, null);
          })
          .finally(() => {
            parent?.removeEventListener("abort", onAbort);
            self.activeControllers.delete(ctrl);
          });
        return () => {
          aborted = true;
          try { ctrl.abort(new DOMException("Canceled", "AbortError")); } catch (_) {}
        };
      },
      send(event, data) {
        if (self.disposed) return Promise.resolve();
        if (event === "inited" || event === lx.EVENT_NAMES.inited) {
          self.inited = data || {};
          resolveInit(self.inited);
        } else if (event === "updateAlert" || event === lx.EVENT_NAMES.updateAlert) {
          self.updateAlert = data || null;
          const expired = sourceExpiryReason(data);
          if (expired && !self.inited) rejectInit(new Error(expired));
          const waiters = self._alertWaiters.splice(0);
          for (const w of waiters) {
            try { w(self.updateAlert); } catch (_) {}
          }
          if (self.onUpdateAlert) {
            try { self.onUpdateAlert(self.updateAlert); } catch (_) {}
          }
        }
        return Promise.resolve();
      },
      on(event, handler) {
        if (event === "request" || event === lx.EVENT_NAMES.request) {
          self.handler = handler;
        }
        return Promise.resolve();
      },
    };

    // Do NOT inject host primordials (Array/Object/Function/…) or host-realm
    // JS functions such as `console.log = () => {}`. Obfuscated LX sources
    // call `fn.bind(...)` on whatever they find; mixing realms throws
    // "Bind must be called on a function" on every musicUrl request.
    // Native console is required: obfuscated sources detect a replaced
    // console.log and then throw "Bind must be called on a function".
    const ctx = vm.createContext({ lx, Buffer, console }, {
      name: "lx-source",
      codeGeneration: { strings: true, wasm: false },
    });
    vm.runInContext(`
      globalThis.window = globalThis;
      globalThis.global = globalThis;
    `, ctx);
    installLxProxy(ctx, lx);
    installHostFns(ctx, {
      setTimeout: (fn, ms, ...args) => {
        if (self.disposed) return 0;
        const id = setTimeout(() => {
          self.timers.delete(id);
          if (!self.disposed) fn(...args);
        }, ms);
        try { id.unref?.(); } catch (_) {}
        self.timers.add(id);
        return id;
      },
      setInterval: (fn, ms, ...args) => {
        if (self.disposed) return 0;
        const id = setInterval(() => {
          if (!self.disposed) fn(...args);
        }, ms);
        try { id.unref?.(); } catch (_) {}
        self.timers.add(id);
        return id;
      },
      clearTimeout: (id) => { self.timers.delete(id); clearTimeout(id); },
      clearInterval: (id) => { self.timers.delete(id); clearInterval(id); },
      atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
      btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
      fetch: async (url, opts) => {
        const parent = self.requestScope.getStore();
        if (self.disposed) throw new DOMException("Runtime disposed", "AbortError");
        if (parent?.aborted) throw parent.reason || new DOMException("Aborted", "AbortError");
        if (opts?.signal?.aborted) throw opts.signal.reason || new DOMException("Aborted", "AbortError");
        const ctrl = new AbortController();
        self.activeControllers.add(ctrl);
        const signals = [ctrl.signal, parent, opts?.signal].filter(Boolean);
        const combined = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
        const headers = sanitizeRequestHeaders(opts?.headers, { "user-agent": UA });
        let reqBody = opts?.body;
        if (reqBody && (reqBody instanceof FormData || reqBody?.[Symbol.toStringTag] === "FormData")) {
          headers.delete("content-type");
        } else if (isByteLike(reqBody)) {
          reqBody = toBuf(reqBody);
        }
        const maxRedirects = opts?.redirect === "manual" ? 0 : 5;
        try {
          return await fetchWithSafeRedirects(
            String(url),
            { ...opts, headers, body: reqBody, signal: combined },
            self.isSafeHttpUrl,
            { maxRedirects },
          );
        } finally {
          self.activeControllers.delete(ctrl);
        }
      },
      TextEncoder,
      TextDecoder,
      URL,
      URLSearchParams,
    });

    const bootTimer = setTimeout(() => rejectInit(new Error("音源初始化超时")), INIT_TIMEOUT_MS);
    try {
      vm.runInContext(this.script, ctx, {
        filename: "lx-source.js",
        timeout: 8000,
      });
      await initWait;
    } finally {
      clearTimeout(bootTimer);
    }
    if (!this.inited) throw new Error("音源未调用 lx.send(inited)");
    return this.inited;
  }

  async requestAction({ source, action, info, timeoutMs, signal }) {
    await this.ensure();
    if (signal?.aborted) throw signal.reason;
    if (typeof this.handler !== "function") {
      throw new Error("音源未注册 request 处理");
    }
    const ms = Math.min(Math.max(Number(timeoutMs) || ACTION_TIMEOUT_MS, 1000), 20000);
    return withPlaybackBudget(attemptSignal => this.requestScope.run(attemptSignal,
      () => this.handler({ source, action, info })), ms, signal);
  }
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

const FORBIDDEN_PLATFORM_KEYS = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);

function sanitizeInitedPlatforms(inited) {
  const raw = (inited?.sources && typeof inited.sources === "object" && !Array.isArray(inited.sources))
    ? inited.sources
    : (inited && typeof inited === "object" && !Array.isArray(inited) ? inited : {});
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[a-zA-Z0-9_-]{1,24}$/.test(k) || FORBIDDEN_PLATFORM_KEYS.has(k)) continue;
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const hasShape = Array.isArray(v.actions) || Array.isArray(v.qualitys) || typeof v.name === "string" || typeof v.type === "string";
    if (!hasShape) continue;
    out[k] = {
      name: String(v.name || k).slice(0, 40),
      type: String(v.type || "music").slice(0, 20),
      actions: Array.isArray(v.actions) ? v.actions.filter((a) => typeof a === "string").slice(0, 12) : [],
      qualitys: Array.isArray(v.qualitys) ? v.qualitys.filter((q) => typeof q === "string").slice(0, 12) : [],
    };
  }
  return out;
}

export function isBuiltinId(id) {
  return id === GD_SOURCE_ID || id === NATIVE_SOURCE_ID;
}

function builtinsPath(dataDir, userId) {
  return path.join(sourcesDir(dataDir, userId), "_builtins.json");
}

function orderPath(dataDir, userId) {
  return path.join(sourcesDir(dataDir, userId), "_order.json");
}

export function readBuiltinFlags(dataDir, userId) {
  try {
    const raw = JSON.parse(fs.readFileSync(builtinsPath(dataDir, userId), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch (_) {
    return {};
  }
}

function writeBuiltinFlags(dataDir, userId, flags) {
  writeFileAtomic(builtinsPath(dataDir, userId), JSON.stringify(flags, null, 2));
}

export function readSourceOrder(dataDir, userId) {
  try {
    const raw = JSON.parse(fs.readFileSync(orderPath(dataDir, userId), "utf8"));
    if (!Array.isArray(raw)) return null;
    const ids = raw.map((x) => String(x || "")).filter((id) => isBuiltinId(id) || !!safeId(id));
    return ids.length ? ids : null;
  } catch (_) {
    return null;
  }
}

function writeSourceOrder(dataDir, userId, ids) {
  const unique = [];
  const seen = new Set();
  for (const raw of ids || []) {
    const id = String(raw || "");
    if (!id || seen.has(id)) continue;
    if (!isBuiltinId(id) && !safeId(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  writeFileAtomic(orderPath(dataDir, userId), JSON.stringify(unique, null, 2));
  return unique;
}

function applySourceOrder(list, order) {
  if (!Array.isArray(order) || !order.length) return list;
  const rank = new Map(order.map((id, idx) => [id, idx]));
  return list
    .map((item, idx) => ({ item, idx, r: rank.has(item.id) ? rank.get(item.id) : order.length + idx }))
    .sort((a, b) => a.r - b.r || a.idx - b.idx)
    .map((x) => x.item);
}

function builtinEnabled(flags, id) {
  return flags?.[id] !== false;
}

function listUserSourceRecords(dataDir, userId) {
  const dir = sourcesDir(dataDir, userId);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json") || name.startsWith("_")) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (raw && raw.id) out.push(raw);
    } catch (_) {}
  }
  out.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return out;
}

function builtinRecords(dataDir, userId) {
  const flags = readBuiltinFlags(dataDir, userId);
  return [
    gdSourceRecord(builtinEnabled(flags, GD_SOURCE_ID)),
    nativeSourceRecord(builtinEnabled(flags, NATIVE_SOURCE_ID)),
  ];
}

export function listSources(dataDir, userId) {
  const flags = readBuiltinFlags(dataDir, userId);
  const items = [
    publicGdSource(builtinEnabled(flags, GD_SOURCE_ID), getProviderHealth(userId, GD_SOURCE_ID).snapshot()),
    publicNativeSource(builtinEnabled(flags, NATIVE_SOURCE_ID), getProviderHealth(userId, NATIVE_SOURCE_ID).snapshot()),
    ...listUserSourceRecords(dataDir, userId).map((s) => publicSource(s, userId)),
  ];
  return applySourceOrder(items, readSourceOrder(dataDir, userId));
}

function readSource(dataDir, userId, id) {
  const sid = safeId(id);
  if (!sid) return null;
  const fp = path.join(sourcesDir(dataDir, userId), sid + ".json");
  if (!fs.existsSync(fp)) return null;
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch (_) {
    return null;
  }
}

function writeSource(dataDir, userId, rec) {
  writeFileAtomic(path.join(sourcesDir(dataDir, userId), rec.id + ".json"), JSON.stringify(rec, null, 2));
}

function deleteSourceFile(dataDir, userId, id) {
  const sid = safeId(id);
  if (!sid) return false;
  const fp = path.join(sourcesDir(dataDir, userId), sid + ".json");
  if (!fs.existsSync(fp)) return false;
  fs.unlinkSync(fp);
  disposeRuntime(userId, sid);
  providerHealth.delete(`${userId}:${sid}`);
  clearUserCaches(userId);
  return true;
}

function runtimeAlertFor(rec, userId) {
  if (!rec?.id) return rec?.updateAlert || null;
  if (userId != null) {
    const rt = runtimeCache.get(`${userId}:${rec.id}`);
    if (rt?.updateAlert) return rt.updateAlert;
  }
  return rec.updateAlert || null;
}

function publicSource(rec, userId) {
  const platforms = rec.platforms && typeof rec.platforms === "object" ? rec.platforms : {};
  const rawAlert = runtimeAlertFor(rec, userId);
  const updateAlert = rawAlert && typeof rawAlert === "object"
    ? { log: String(rawAlert.log || "").slice(0, 1024), updateUrl: String(rawAlert.updateUrl || "").slice(0, 1024) }
    : null;
  const expiryReason = sourceExpiryReason(updateAlert);
  const expired = Boolean(expiryReason);
  const hasUpdate = Boolean(updateAlert && !expired && (updateAlert.log || updateAlert.updateUrl));
  const enabled = rec.enabled !== false;
  const health = userId != null
    ? getProviderHealth(userId, rec.id).snapshot()
    : { state: "ok", consecutiveFailures: 0, avgLatencyMs: 0, openUntil: 0, lastError: "" };
  const status = !enabled
    ? "disabled"
    : expired
      ? "expired"
      : health.state === "cooldown"
        ? "cooldown"
        : hasUpdate
          ? "update"
          : "ok";
  return {
    id: rec.id,
    name: rec.name,
    type: rec.type,
    enabled,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt || rec.createdAt || 0,
    description: rec.description || "",
    version: rec.version || "",
    author: rec.author || "",
    homepage: rec.homepage || "",
    sourceUrl: rec.sourceUrl || "",
    apiBase: rec.apiBase || "",
    preset: rec.preset || "",
    searchPath: rec.type === "http-api" ? (rec.searchPath || "") : "",
    urlPath: rec.type === "http-api" ? (rec.urlPath || "") : "",
    lyricPath: rec.type === "http-api" ? (rec.lyricPath || "") : "",
    updateAlert,
    expired,
    expiryReason,
    hasUpdate,
    status,
    health,
    platforms: Object.fromEntries(
      Object.entries(platforms).map(([k, v]) => [
        k,
        {
          name: v?.name || k,
          type: v?.type || "music",
          actions: Array.isArray(v?.actions) ? v.actions : [],
          qualitys: Array.isArray(v?.qualitys) ? v.qualitys : [],
        },
      ]),
    ),
  };
}

function persistSourceAlert(dataDir, userId, rec, alert) {
  if (!rec?.id || !alert) return;
  const latest = readSource(dataDir, userId, rec.id);
  if (!latest) return; // 已删除的文件不可复活
  latest.updateAlert = {
    log: String(alert.log || "").slice(0, 1024),
    updateUrl: String(alert.updateUrl || "").slice(0, 1024),
  };
  try { writeSource(dataDir, userId, latest); } catch (_) {}
}

async function getRuntime(dataDir, userId, rec, isSafeHttpUrl) {
  const key = `${userId}:${rec.id}`;
  let rt = runtimeCache.get(key);
  if (!rt || rt.disposed) {
    rt = new LxRuntime(rec.script, rec, isSafeHttpUrl, (alert) => persistSourceAlert(dataDir, userId, rec, alert));
    runtimeCache.set(key, rt);
  }
  try {
    await rt.ensure();
    return rt;
  } catch (e) {
    if (runtimeCache.get(key) === rt) runtimeCache.delete(key);
    rt.dispose();
    throw e;
  }
}

function enabledSources(dataDir, userId) {
  const list = [
    ...builtinRecords(dataDir, userId).filter((s) => s.enabled !== false),
    ...listUserSourceRecords(dataDir, userId).filter((s) => s && s.enabled !== false),
  ];
  return applySourceOrder(list, readSourceOrder(dataDir, userId));
}

function sourceSupports(rec, platform, action) {
  if (!rec) return false;
  if (rec.type === "builtin-gd") return gdCan(platform, action);
  if (rec.type === "builtin-native") return nativeCan(platform, action);
  if (rec.type === "http-api") {
    if (action === "musicUrl") return !!rec.urlPath;
    if (action === "lyric") return !!rec.lyricPath;
    if (action === "search") return !!rec.searchPath;
    return false;
  }
  const p = rec.platforms?.[platform];
  if (!p) return false;
  const acts = p.actions || [];
  return acts.includes(action) || (action === "musicUrl" && acts.includes("musicUrl"));
}

export function createTicket(url, referer, cacheKey = "") {
  const id = randomUUID().replace(/-/g, "") + crypto.randomBytes(8).toString("hex");
  const now = Date.now();
  if (tickets.size >= TICKETS_MAX) {
    for (const [k, v] of tickets) {
      if (v.expiresAt < now) tickets.delete(k);
    }
    while (tickets.size >= TICKETS_MAX) {
      const oldest = tickets.keys().next().value;
      if (oldest == null) break;
      tickets.delete(oldest);
    }
  }
  tickets.set(id, {
    url: String(url),
    referer: referer || "",
    cacheKey: cacheKey || "",
    expiresAt: now + TICKET_TTL_MS,
  });
  return id;
}

export function takeTicket(id) {
  const t = tickets.get(String(id || ""));
  if (!t) return null;
  if (t.expiresAt < Date.now()) {
    tickets.delete(id);
    return null;
  }
  return t;
}

function platformReferer(platform) {
  return ({
    kw: "https://www.kuwo.cn/",
    kg: "https://www.kugou.com/",
    wy: "https://music.163.com/",
    tx: "https://y.qq.com/",
    mg: "https://music.migu.cn/",
    joox: "https://www.joox.com/",
  })[platform] || "";
}

function pickStr(...vals) {
  for (const v of vals) {
    if (v == null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}

function pickNum(...vals) {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

const ZH_FOLD = {
  倫: "伦", 傑: "杰", 雲: "云", 龍: "龙", 後: "后", 發: "发", 點: "点",
  東: "东", 門: "门", 國: "国", 樂: "乐", 時: "时", 長: "长", 愛: "爱",
  無: "无", 與: "与", 對: "对", 們: "们", 臺: "台", 灣: "湾", 語: "语",
  專: "专", 輯: "辑", 華: "华", 歲: "岁", 號: "号",
};

function normalizeComparableText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[（(].*?[)）]/g, "")
    .replace(/[\s·・.。\-_—–,，、/\\|:：]+/g, "")
    .replace(/[倫傑雲龍後發點東門國樂時長愛無與對們臺灣語專輯華歲號]/g, (c) => ZH_FOLD[c] || c)
    .trim();
}

function isUnknownText(value) {
  const text = String(value || "").trim().toLowerCase();
  return !text || text === "unknown song" || text === "unknown artist" || text === "未知艺人";
}

function splitArtistTokens(artist) {
  return String(artist || "")
    .split(/[,&，、/\\|]+|\s+(?:and|feat\.?|ft\.?)\s+/i)
    .map(normalizeComparableText)
    .filter((token) => token.length > 0);
}

export function buildFallbackQuery(name, artists) {
  if (isUnknownText(name)) return "";
  const parts = [String(name || "").trim()];
  if (!isUnknownText(artists)) parts.push(String(artists || "").trim());
  return parts.join(" ").trim();
}

export function buildFallbackQueries(name, artists) {
  const full = buildFallbackQuery(name, artists);
  if (!full) return [];
  const title = String(name || "").replace(/[（(].*?[)）]/g, "").trim();
  return [...new Set([full, title].filter(Boolean))];
}

function recordingVariant(name) {
  const text = String(name || "");
  return [
    /\blive\b|演唱会|现场/i.test(text),
    /伴奏|instrumental|karaoke/i.test(text),
    /remix|混音/i.test(text),
    /英文版|英语版|english\s*ver(?:sion)?|\beng\.?\s*ver(?:sion)?\b/i.test(text) ? "en"
      : /中文版|中文版本|chinese\s*ver(?:sion)?/i.test(text) ? "zh"
      : /日文版|日语版|japanese\s*ver(?:sion)?|\bjp\.?\s*ver(?:sion)?\b/i.test(text) ? "ja" : "",
  ].join(":");
}

/** TuneFree 同款：歌名包含关系 + 歌手 token 交集，避免跨源兜底到翻唱。 */
export function isLikelySameSong(candidate, meta) {
  if (!meta || isUnknownText(meta.name)) return true;
  if (recordingVariant(candidate?.name) !== recordingVariant(meta.name)) return false;
  const targetName = normalizeComparableText(meta.name);
  const candidateName = normalizeComparableText(candidate?.name);
  if (!targetName || !candidateName) return false;
  const nameMatches = candidateName === targetName
    || candidateName.includes(targetName)
    || targetName.includes(candidateName);
  if (!nameMatches) return false;
  const targetArtists = splitArtistTokens(meta.artists || meta.artist);
  if (!targetArtists.length) return true;
  const candidateRaw = candidate.artists || candidate.artist;
  const candidateArtist = normalizeComparableText(candidateRaw);
  if (!candidateArtist) return true;
  const candidateTokens = splitArtistTokens(candidateRaw);
  return targetArtists.some((artist) => (
    artist.length === 1
      ? candidateTokens.includes(artist)
      : (candidateArtist.includes(artist) || artist.includes(candidateArtist))
  ));
}

function pickHttpUrl(...vals) {
  for (const v of vals) {
    const s = typeof v === "string" ? v.trim() : "";
    if (/^https?:\/\//i.test(s)) return s;
  }
  return "";
}

function extractPicUrl(raw, plat) {
  const direct = pickHttpUrl(
    raw.picUrl, raw.pic_url, raw.pic, raw.cover, raw.coverUrl, raw.img,
    raw.al?.picUrl, raw.album?.picUrl, raw.album?.blurPicUrl,
    raw.albumPic, raw.hts_MVPIC, raw.imgItems?.[0]?.img, raw.albumImgs?.[0]?.img,
  );
  if (direct) return direct.replace(/\{size\}/gi, "400");
  if (plat === "kg") {
    const kgPic = pickHttpUrl(raw.Image, raw.album_img, raw.trans_param?.union_cover);
    if (kgPic) return kgPic.replace(/\{size\}/gi, "400");
  }
  if (plat === "kw") {
    const shortPic = pickStr(raw.web_albumpic_short, raw.web_artistpic_short);
    if (shortPic) {
      if (/^https?:\/\//i.test(shortPic)) return shortPic;
      const cleaned = shortPic.replace(/^\/+/, "");
      if (cleaned) return `https://img4.kuwo.cn/star/albumcover/${cleaned}`;
    }
  }
  if (plat === "tx") {
    const albummid = pickStr(raw.albummid, raw.album?.mid, raw.album?.pmid);
    if (albummid && /^[a-zA-Z0-9_-]+$/.test(albummid)) {
      return `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albummid}.jpg`;
    }
  }
  return "";
}

function extractQualityHint(raw, plat) {
  const explicit = pickStr(raw.qualityHint, raw.quality);
  if (explicit) return explicit;
  if (plat === "wy") {
    if (raw.hr || raw.sq || Number(raw.privilege?.maxbr) >= 999000) return "flac";
    if (raw.h || Number(raw.privilege?.maxbr) >= 320000) return "320k";
    if (raw.m || raw.l) return "128k";
  } else if (plat === "tx") {
    if (Number(raw.file?.size_flac) > 0 || Number(raw.file?.size_ape) > 0 || Number(raw.sizeflac) > 0) return "flac";
    if (Number(raw.file?.size_320mp3) > 0 || Number(raw.size320) > 0) return "320k";
    if (Number(raw.file?.size_128mp3) > 0 || Number(raw.size128) > 0) return "128k";
  } else if (plat === "kw") {
    const info = pickStr(raw.N_MINFO, raw.MINFO, raw.FORMATS);
    if (raw.haslossless || /flac|2000k|lossless/i.test(info)) return "flac";
    if (/320k/i.test(info)) return "320k";
    if (/128k/i.test(info)) return "128k";
  } else if (plat === "kg") {
    if (pickStr(raw.SQFileHash, raw.SqFileHash) || Number(raw.SQFileSize) > 0) return "flac";
    if (pickStr(raw.HQFileHash, raw.hqhash) || Number(raw.HQFileSize) > 0) return "320k";
    if (pickStr(raw.FileHash, raw.hash)) return "128k";
  } else if (plat === "mg") {
    const fmts = Array.isArray(raw.newRateFormats) ? raw.newRateFormats
      : Array.isArray(raw.rateFormats) ? raw.rateFormats : [];
    const types = fmts.map((f) => String(f?.formatType || "")).join(" ");
    if (/\b(?:SQ|ZQ|Z3D)\b/i.test(types)) return "flac";
    if (/\bHQ\b/i.test(types)) return "320k";
    if (/\bPQ\b/i.test(types)) return "128k";
  }
  return "";
}

export function normalizeTrack(raw, platform) {
  if (!raw || typeof raw !== "object") return null;
  const id = pickStr(
    raw.id, raw.songmid, raw.songId, raw.MUSICRID, raw.hash,
    raw.copyrightId, raw.contentId, raw.rid,
  );
  const name = pickStr(raw.name, raw.songname, raw.SONGNAME, raw.NAME, raw.title, raw.songName);
  if (!name) return null;
  let artists = "";
  if (Array.isArray(raw.artists) && raw.artists[0] && typeof raw.artists[0] === "object") {
    artists = raw.artists.map((s) => s?.name || "").filter(Boolean).join(" / ");
  } else if (Array.isArray(raw.artists)) {
    artists = raw.artists.map((s) => String(s || "")).filter(Boolean).join(" / ");
  } else if (Array.isArray(raw.singer)) {
    artists = raw.singer.map((s) => s?.name || s?.title || "").filter(Boolean).join(" / ");
  }
  if (!artists && Array.isArray(raw.ar)) {
    artists = raw.ar.map((s) => s?.name || "").filter(Boolean).join(" / ");
  }
  if (!artists) {
    artists = pickStr(raw.artist, raw.ARTIST, raw.singername, raw.singerName, raw.artists);
  }
  const nameClean = decodeEntities(name);
  if (!nameClean) return null;
  const album = decodeEntities(pickStr(
    raw.album, raw.ALBUM, raw.albumname, raw.albumName, raw.album?.name, raw.al?.name,
  ));
  let durationMs = pickNum(raw.durationMs, raw.interval && raw.interval * 1000, raw.DURATION && raw.DURATION * 1000, raw.duration && (raw.duration > 10000 ? raw.duration : raw.duration * 1000), raw.dt);
  const plat = pickStr(raw.platform, raw.source, platform) || platform;
  let songId = id;
  if (plat === "kw" && /^MUSIC_/i.test(songId)) songId = songId.replace(/^MUSIC_/i, "");
  return {
    platform: plat,
    id: songId || nameClean,
    name: nameClean,
    artists: decodeEntities(artists),
    album,
    durationMs,
    picUrl: extractPicUrl(raw, plat),
    qualityHint: extractQualityHint(raw, plat),
    extra: {
      hash: pickStr(raw.hash, raw.FileHash, raw.hqhash),
      albumId: pickStr(raw.albumId, raw.albumid, raw.albummid, raw.ALBUMID, raw.album?.mid, raw.al?.id),
      strMediaMid: pickStr(raw.strMediaMid, raw.media_mid),
      copyrightId: pickStr(raw.copyrightId, raw.contentId),
      picId: pickStr(raw.picId, raw.pic_id),
    },
  };
}

export function normalizeSearchBody(body, platform, page = 1, reqPageSize = 0) {
  if (!body) return { items: [], total: null, isEnd: true };
  if (Array.isArray(body)) {
    return { items: body.map((x) => normalizeTrack(x, platform)).filter(Boolean), total: body.length, isEnd: true };
  }
  const bags = [
    body.items,
    body.data?.list,
    body.data?.songs,
    body.data?.song?.list,
    body.data,
    body.result?.songs,
    body.result?.songCount && body.result?.songs,
    body.abslist,
    body.list,
    body.songs,
  ];
  let arr = [];
  for (const b of bags) {
    if (Array.isArray(b) && b.length) { arr = b; break; }
  }
  if (!arr.length && Array.isArray(body.data) && body.data.length) arr = body.data;
  const rawTotal = pickNum(body.total, body.TOTAL, body.data?.total, body.result?.songCount);
  const items = arr.map((x) => normalizeTrack(x, platform)).filter(Boolean);
  const total = rawTotal ?? (items.length || null);
  const pn = Math.max(1, Number(body.page || page) || 1);
  const pageSize = Number(reqPageSize) || Number(body.pageSize) || 25;
  const isEnd = items.length === 0
    || items.length < pageSize
    || (rawTotal != null && pn * pageSize >= rawTotal);
  return {
    items,
    total,
    isEnd,
  };
}

export function normalizeUrlBody(body) {
  if (!body) return "";
  if (typeof body === "string") {
    const s = body.trim();
    if (/^https?:\/\//i.test(s)) return s;
    try {
      const j = JSON.parse(s);
      return normalizeUrlBody(j);
    } catch (_) {
      return "";
    }
  }
  if (typeof body === "object") {
    const u = pickStr(
      body.url,
      body.data?.url,
      typeof body.data === "string" ? body.data : "",
      body.result,
      body.play_url,
      body.playUrl,
    );
    return /^https?:\/\//i.test(u) ? u : "";
  }
  return "";
}

function pickLyric(...vals) {
  for (const v of vals) {
    if (v == null) continue;
    if (typeof v === "object") {
      if (Array.isArray(v)) {
        const fromList = kuwoListToLrc(v);
        if (fromList) return fromList;
        continue;
      }
      const inner = pickLyric(v.lyric, v.lrc, v.syncedLyrics, v.plainLyrics, v.lrclist);
      if (inner) return inner;
      continue;
    }
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}

export function kuwoListToLrc(list) {
  if (!Array.isArray(list) || !list.length) return "";
  const lines = [];
  for (const item of list) {
    const text = String(item?.lineLyric || item?.line_lyric || item?.text || "").trim();
    if (!text || text === "//") continue;
    const t = Number(item.time ?? item.t ?? 0);
    if (!Number.isFinite(t) || t < 0) continue;
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    const ss = s.toFixed(2).padStart(5, "0");
    lines.push(`[${String(m).padStart(2, "0")}:${ss}]${text}`);
  }
  return lines.join("\n");
}

export function normalizeLyricParts(body) {
  if (!body) return { lrc: "", tlyric: "", romalrc: "" };
  if (typeof body === "string") {
    const t = body.trim();
    if (t.startsWith("{")) {
      try { return normalizeLyricParts(JSON.parse(t)); } catch (_) { return { lrc: body, tlyric: "", romalrc: "" }; }
    }
    return { lrc: body, tlyric: "", romalrc: "" };
  }
  if (Array.isArray(body)) return { lrc: kuwoListToLrc(body), tlyric: "", romalrc: "" };
  const lrc = pickLyric(
    body.lrc?.lyric,
    body.syncedLyrics,
    body.plainLyrics,
    body.lrclist,
    body.data?.lrclist,
    body.lrc,
    body.lyric,
    body.data?.lrc,
    body.data?.lyric,
    body.data,
    body.lyric_str,
  );
  const rawTlyric = pickLyric(
    body.tlyric?.lyric,
    body.tlyric,
    body.data?.tlyric?.lyric,
    body.data?.tlyric,
    body.transLyric,
    body.translatedLyrics,
    body.tlrc,
  );
  const rawRomalrc = pickLyric(
    body.romalrc?.lyric,
    body.romalrc,
    body.data?.romalrc?.lyric,
    body.data?.romalrc,
    body.romaLyric,
    body.rlrc,
  );
  const mainLrc = lrc || rawTlyric || "";
  const tlyric = rawTlyric && rawTlyric !== mainLrc ? rawTlyric : "";
  const romalrc = rawRomalrc && rawRomalrc !== mainLrc ? rawRomalrc : "";
  return { lrc: mainLrc, tlyric, romalrc };
}

export function normalizeLyricBody(body) {
  const parts = normalizeLyricParts(body);
  return parts.lrc || parts.tlyric || parts.romalrc || "";
}

function lyricScore(lrc) {
  const s = String(typeof lrc === "object" && lrc ? lrc.lrc : lrc || "");
  if (!s.trim()) return 0;
  const timed = (s.match(/\[\d{1,3}\s*:\s*\d{1,2}/g) || []).length;
  const bonus = (typeof lrc === "object" && lrc?.tlyric?.trim()) ? 250 : 0;
  return timed * 1000 + s.length + bonus;
}

async function fetchKuwoLyricParts(id, signal) {
  const url = `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(id)}`;
  const body = await fetchJson(url, { referer: "https://m.kuwo.cn/", signal });
  return normalizeLyricParts(body);
}

async function fetchNeteaseLyricParts(id, signal) {
  const url = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1&rv=1`;
  const body = await fetchJson(url, { referer: "https://music.163.com/", signal });
  return normalizeLyricParts(body);
}

export function isMatchingLyricTrack(candidate, meta) {
  if (recordingVariant(candidate.name) !== recordingVariant(meta.name)) return false;
  const title = normalizeComparableText(meta.name);
  if (!title || normalizeComparableText(candidate.name) !== title) return false;
  const artists = splitArtistTokens(meta.artists);
  const found = splitArtistTokens(candidate.artists);
  return !artists.length || artists.some(artist => found.includes(artist));
}

async function searchCatalogLyricParts(platform, name, artists, signal) {
  // Short titles avoid provider search failures on translated subtitles and
  // multi-artist separators. Matching still uses the complete track metadata.
  const query = buildFallbackQueries(name, artists).at(-1);
  if (!query) return { lrc: "", tlyric: "", romalrc: "" };
  const found = await catalogSearch(platform, query, 1, 5, { signal });
  const track = found.items?.find(item => isMatchingLyricTrack(item, { name, artists }));
  if (!track) return { lrc: "", tlyric: "", romalrc: "" };
  return platform === "wy" ? fetchNeteaseLyricParts(track.id, signal) : fetchKuwoLyricParts(track.id, signal);
}

async function searchGdLyricParts(name, artists, signal) {
  const query = buildFallbackQueries(name, artists).at(-1);
  if (!query) return { lrc: "", tlyric: "", romalrc: "" };
  const found = await gdSearch("wy", query, 1, 5, signal);
  const track = found.items?.find(item => isMatchingLyricTrack(item, { name, artists }));
  return track ? normalizeLyricParts(await gdLyric("wy", track.id, track.extra || {}, signal)) : { lrc: "", tlyric: "", romalrc: "" };
}

async function fetchLrclibLyricParts(name, artists, album, signal) {
  const qs = new URLSearchParams();
  if (name) qs.set("track_name", name);
  if (artists) qs.set("artist_name", String(artists).split(/[\/,&]/)[0].trim());
  if (album) qs.set("album_name", album);
  const url = `https://lrclib.net/api/search?${qs.toString()}`;
  const body = await fetchJson(url, { referer: "https://lrclib.net/", signal });
  const rows = Array.isArray(body) ? body : [];
  let best = "";
  let bestN = 0;
  for (const row of rows) {
    if (!isMatchingLyricTrack({ name: row.trackName, artists: row.artistName }, { name, artists })) continue;
    const lrc = pickLyric(row?.syncedLyrics, row?.plainLyrics);
    const n = lyricScore(lrc);
    if (n > bestN) {
      best = lrc;
      bestN = n;
    }
  }
  return { lrc: best, tlyric: "", romalrc: "" };
}

function catalogLyricChannels({ platform, id, name, artists, album } = {}) {
  return [
    { id: "netease", name: "网易云音乐", run: (signal) => platform === "wy" && id
      ? fetchNeteaseLyricParts(id, signal) : name ? searchCatalogLyricParts("wy", name, artists, signal) : { lrc: "", tlyric: "", romalrc: "" } },
    { id: "kuwo", name: "酷我音乐", run: (signal) => platform === "kw" && id
      ? fetchKuwoLyricParts(id, signal) : name ? searchCatalogLyricParts("kw", name, artists, signal) : { lrc: "", tlyric: "", romalrc: "" } },
    { id: "lrclib", name: "LRCLIB", run: (signal) => name ? fetchLrclibLyricParts(name, artists, album, signal) : { lrc: "", tlyric: "", romalrc: "" } },
  ];
}

/** Public-catalog lyric fallback (does not depend on LX source lyric action). */
export async function catalogLyric(meta = {}) {
  const channels = catalogLyricChannels(meta);
  if (meta.gdEnabled && meta.name) channels.push({ run: (signal) => searchGdLyricParts(meta.name, meta.artists, signal) });
  const settled = await Promise.allSettled(channels.map(channel => channel.run(meta.signal)));
  const best = settled.filter(result => result.status === "fulfilled")
    .map(result => result.value).sort((a, b) => lyricScore(b) - lyricScore(a))[0];
  return (typeof best === "string" ? best : best?.lrc) || "";
}

export function lyricTrackKey(meta) {
  const identity = meta.platform && meta.id
    ? ["catalog", meta.platform, String(meta.id), meta.lyricId || ""]
    : meta.trackId ? ["track", meta.trackId]
      : ["metadata", meta.name?.trim(), meta.artists?.trim(), meta.album?.trim()];
  return crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

function lyricChannels(dataDir, userId, meta, isSafeHttpUrl) {
  const channels = catalogLyricChannels(meta);
  for (const src of enabledSources(dataDir, userId)) {
    if (sourceExpiryReason(runtimeAlertFor(src, userId))) continue;
    if (src.type === "builtin-gd") {
      if ((meta.platform && meta.id && gdCan(meta.platform, "lyric")) || meta.name) {
        channels.push({ id: src.id, name: src.name, run: async (signal) => {
          if (meta.platform && meta.id && gdCan(meta.platform, "lyric")) {
            try {
              const parts = normalizeLyricParts(await gdLyric(meta.platform, meta.id, { lyricId: meta.lyricId, songmid: meta.id }, signal));
              if (parts.lrc.trim()) return parts;
            } catch (error) {
              if (signal?.aborted || !meta.name) throw error;
            }
          }
          return meta.name ? searchGdLyricParts(meta.name, meta.artists, signal) : { lrc: "", tlyric: "", romalrc: "" };
        } });
      }
    } else if (meta.platform && meta.id && sourceSupports(src, meta.platform, "lyric")) {
      channels.push({ id: src.id, name: src.name, run: async (signal) => {
        if (src.type === "http-api") {
          return normalizeLyricParts(await httpApiCall(src, "lyric", meta, isSafeHttpUrl, signal));
        }
        const rt = await getRuntime(dataDir, userId, src, isSafeHttpUrl);
        return normalizeLyricParts(await rt.requestAction({
          source: meta.platform, action: "lyric", timeoutMs: LYRIC_TIMEOUT_MS, signal,
          info: { musicInfo: buildMusicInfo(meta) },
        }));
      } });
    }
  }
  return channels;
}

function lyricMetadata(query) {
  return {
    ...query,
    platform: String(query.platform || ""), id: String(query.id || ""),
    name: String(query.name || ""), artists: String(query.artists || query.artist || ""),
    album: String(query.album || ""), trackId: String(query.trackId || ""),
    lyricId: String(query.lyricId || ""),
  };
}

function urlCacheGet(key) {
  const it = urlCache.get(key);
  if (!it) return null;
  const now = Date.now();
  if (now > it.exp) {
    urlCache.delete(key);
    return null;
  }
  if (it.exp - now < URL_CACHE_MIN_TTL_MS) {
    return null;
  }
  return it.val;
}

function urlCacheSet(key, val) {
  const exp = Date.now() + URL_CACHE_TTL_MS;
  const stored = { ...val, expiresAt: exp };
  urlCache.set(key, { exp, val: stored });
  if (urlCache.size > 400) {
    const first = urlCache.keys().next().value;
    if (first != null) urlCache.delete(first);
  }
  return stored;
}

function urlCacheEvict(cacheKey, url) {
  if (cacheKey) urlCache.delete(cacheKey);
  if (url) {
    for (const [k, v] of urlCache) {
      if (v?.val?.url === url) urlCache.delete(k);
    }
  }
}

function negativeUrlCacheGet(key) {
  const it = negativeUrlCache.get(key);
  if (!it) return null;
  if (Date.now() > it.exp) {
    negativeUrlCache.delete(key);
    return null;
  }
  return it;
}

function negativeUrlCacheSet(key, info) {
  const exp = Date.now() + NEGATIVE_CACHE_TTL_MS;
  if (negativeUrlCache.has(key)) negativeUrlCache.delete(key);
  negativeUrlCache.set(key, { exp, ...info });
  while (negativeUrlCache.size > NEGATIVE_CACHE_MAX) {
    const first = negativeUrlCache.keys().next().value;
    if (first == null) break;
    negativeUrlCache.delete(first);
  }
}

export async function withPlaybackBudget(run, timeoutMs, signal) {
  const ctrl = new AbortController();
  const abort = () => ctrl.abort(signal.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => {
    const error = new Error("音源请求超时");
    error.name = "TimeoutError";
    ctrl.abort(error);
  }, timeoutMs);
  let onAbort;
  try {
    if (ctrl.signal.aborted) throw ctrl.signal.reason;
    return await Promise.race([
      Promise.resolve().then(() => run(ctrl.signal)),
      new Promise((_, reject) => {
        onAbort = () => reject(ctrl.signal.reason || new DOMException("Aborted", "AbortError"));
        ctrl.signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) ctrl.signal.removeEventListener("abort", onAbort);
    signal?.removeEventListener("abort", abort);
  }
}

async function raceFirstOk(jobs, { signal, timeoutMs = RESOLVE_TIMEOUT_MS } = {}) {
  if (!jobs.length) return { ok: false, errors: [] };
  return await new Promise((resolve) => {
    const ctrl = new AbortController();
    let pending = jobs.length;
    let settled = false;
    const errors = [];
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      ctrl.abort(new DOMException("Resolution finished", "AbortError"));
      resolve(val);
    };
    const onAbort = () => finish({ ok: false, canceled: true, errors });
    const timer = setTimeout(() => finish({ ok: false, errors: [...errors, "获取播放地址超时"] }), timeoutMs);
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener("abort", onAbort, { once: true });
    for (const job of jobs) {
      Promise.resolve()
        .then(() => job(ctrl.signal))
        .then((v) => {
          if (settled) return;
          if (v && v.url) return finish({ ok: true, ...v, errors });
          errors.push(v?.error || v?.errors?.join("；") || "空直链");
          pending -= 1;
          if (!pending) finish({ ok: false, errors });
        })
        .catch((e) => {
          if (settled) return;
          errors.push(e.message || String(e));
          pending -= 1;
          if (!pending) finish({ ok: false, errors });
        });
    }
  });
}

export function parseRemoteJson(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("empty body");
  const cleaned = raw.replace(/^callback\(|^\w+\(|\)$/g, "");
  for (const s of [cleaned, raw]) {
    try { return JSON.parse(s); } catch (_) {}
  }
  // 酷我 r.s 旧接口有时返回 {'KEY':'val'} 这种单引号伪 JSON
  if (/^\s*\{/.test(cleaned) && cleaned.includes("'")) {
    try { return JSON.parse(cleaned.replace(/'/g, '"')); } catch (_) {}
  }
  throw new Error("bad json");
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchJson(url, { referer, signal } = {}) {
  if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("请求超时")), SEARCH_TIMEOUT_MS);
  try { timer.unref?.(); } catch (_) {}
  const onAbort = () => ctrl.abort(signal.reason || new DOMException("Aborted", "AbortError"));
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const r = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept: "application/json,text/plain,*/*",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        ...(referer ? { referer } : {}),
      },
      signal: ctrl.signal,
    });
    const text = await r.text();
    try {
      return parseRemoteJson(text);
    } catch (e) {
      throw new Error(`bad json from ${url}: ${r.status}`);
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function tryCatalogUrls(urls, referer, mapBody, signal) {
  const errors = [];
  for (const url of urls) {
    if (signal?.aborted) break;
    try {
      const body = await fetchJson(url, { referer, signal });
      const mapped = mapBody(body);
      if (mapped && mapped.items && mapped.items.length) return mapped;
      if (mapped && mapped.error) errors.push(mapped.error);
    } catch (e) {
      if (signal?.aborted) throw e;
      errors.push(e.message || String(e));
    }
  }
  return { items: [], total: 0, isEnd: true, error: errors[0] || "empty" };
}

function calcIsEnd(itemsCount, total, page, pageSize) {
  if (itemsCount === 0) return true;
  if (itemsCount < pageSize) return true;
  if (Number.isFinite(total) && total > 0 && page * pageSize >= total) return true;
  return false;
}

export async function catalogSearch(platform, q, page = 1, pageSize = 25, opts = {}) {
  const keyword = String(q || "").trim();
  if (!keyword) return { items: [], page, pageSize, total: 0, isEnd: true };
  const pn = Math.max(1, Number(page) || 1);
  const rn = Math.min(50, Math.max(5, Number(pageSize) || 25));
  const enc = encodeURIComponent(keyword);
  const signal = opts?.signal;

  if (platform === "mix") {
    const plats = ["kw", "wy", "kg", "tx", "mg"];
    const perPlat = Math.min(12, rn);
    const jobs = plats.map((p) => catalogSearch(p, keyword, pn, perPlat, { signal }));
    if (opts?.includeJoox) {
      jobs.push(gdSearch("joox", keyword, pn, perPlat, signal).catch((e) => ({
        items: [], total: 0, isEnd: true, error: String(e?.message || e),
      })));
    }
    const parts = await Promise.allSettled(jobs);
    const seen = new Set();
    const items = [];
    const errors = [];
    let allEnded = true;
    for (const part of parts) {
      if (part.status !== "fulfilled") {
        errors.push(String(part.reason || ""));
        continue;
      }
      if (part.value.error) errors.push(part.value.error);
      if (part.value.isEnd === false) allEnded = false;
      for (const it of part.value.items || []) {
        const key = `${it.platform}:${it.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(it);
      }
    }
    return {
      items,
      page: pn,
      pageSize: rn,
      total: items.length,
      isEnd: items.length === 0 || allEnded,
      error: items.length ? "" : errors[0],
    };
  }

  try {
    if (platform === "kw") {
      const mapped = await tryCatalogUrls([
        `https://search.kuwo.cn/r.s?client=kt&all=${enc}&pn=${pn - 1}&rn=${rn}&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&mobi=1&issubtitle=1&newsearch=1&platform=pc&vipver=1&show_copyright_off=1`,
        `https://search.kuwo.cn/r.s?all=${enc}&ft=music&itemset=web_2013&client=kt&pn=${pn - 1}&rn=${rn}&rformat=json&encoding=utf8&mobi=1`,
        `https://search.kuwo.cn/r.s?all=${enc}&ft=music&itemset=web_2013&client=kt&pn=${pn - 1}&rn=${rn}&rformat=json&encoding=utf8`,
      ], "https://www.kuwo.cn/", (body) => {
        const items = (body.abslist || []).map((row) => normalizeTrack({
          ...row,
          id: String(row.MUSICRID || row.DC_TARGETID || "").replace(/^MUSIC_/i, ""),
          name: row.SONGNAME || row.NAME,
          artists: row.ARTIST,
          album: row.ALBUM,
          duration: Number(row.DURATION) || 0,
          albumId: row.ALBUMID,
        }, "kw")).filter(Boolean);
        const total = Number(body.TOTAL) || items.length;
        return { items, total, isEnd: calcIsEnd(items.length, total, pn, rn) };
      }, signal);
      return { ...mapped, page: pn, pageSize: rn };
    }
    if (platform === "wy") {
      const mapped = await tryCatalogUrls([
        `https://music.163.com/api/cloudsearch/pc?s=${enc}&type=1&offset=${(pn - 1) * rn}&limit=${rn}`,
        `https://music.163.com/api/search/get?s=${enc}&type=1&offset=${(pn - 1) * rn}&limit=${rn}`,
        `https://music.163.com/api/search/get/web?s=${enc}&type=1&offset=${(pn - 1) * rn}&total=true&limit=${rn}`,
      ], "https://music.163.com/", (body) => {
        const songs = Array.isArray(body.result?.songs) ? body.result.songs : [];
        const items = songs.map((row) => normalizeTrack({
          ...row,
          id: row.id,
          name: row.name,
          artists: row.ar || row.artists,
          album: row.al?.name || row.album?.name,
          duration: row.dt || row.duration,
        }, "wy")).filter(Boolean);
        const total = Number(body.result?.songCount) || items.length;
        return { items, total, isEnd: calcIsEnd(items.length, total, pn, rn) };
      }, signal);
      return { ...mapped, page: pn, pageSize: rn };
    }
    if (platform === "kg") {
      const mapped = await tryCatalogUrls([
        `https://songsearch.kugou.com/song_search_v2?keyword=${enc}&page=${pn}&pagesize=${rn}&userid=0&clientver=&platform=WebFilter&filter=2&iscorrection=1&privilege_filter=0`,
      ], "https://www.kugou.com/", (body) => {
        const list = body.data?.lists || body.data?.list || [];
        const items = list.map((row) => normalizeTrack({
          ...row,
          id: row.FileHash || row.HQFileHash || row.SqFileHash,
          name: row.SongName || row.OriSongName,
          artists: row.SingerName,
          album: row.AlbumName,
          duration: (row.Duration || 0) * 1000,
          hash: row.FileHash,
          albumId: row.AlbumID,
        }, "kg")).filter(Boolean);
        const total = Number(body.data?.total) || items.length;
        return { items, total, isEnd: calcIsEnd(items.length, total, pn, rn) };
      }, signal);
      return { ...mapped, page: pn, pageSize: rn };
    }
    if (platform === "tx") {
      const mapped = await tryCatalogUrls([
        `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=${pn}&n=${rn}&w=${enc}&format=json&outCharset=utf-8&cr=1&new_json=1`,
      ], "https://y.qq.com/", (body) => {
        const list = body.data?.song?.list || [];
        const items = list.map((row) => normalizeTrack({
          ...row,
          id: row.songmid || row.mid || row.file?.media_mid,
          name: row.songname || row.name || row.title,
          artists: row.singer,
          album: row.albumname || row.album?.name || row.album?.title,
          interval: row.interval,
          strMediaMid: row.strMediaMid || row.file?.media_mid,
        }, "tx")).filter(Boolean);
        const total = Number(body.data?.song?.totalnum) || items.length;
        return { items, total, isEnd: calcIsEnd(items.length, total, pn, rn) };
      }, signal);
      return { ...mapped, page: pn, pageSize: rn };
    }
    if (platform === "mg") {
      const mapped = await tryCatalogUrls([
        `https://m.music.migu.cn/migu/remoting/scr_search_tag?rows=${rn}&type=2&keyword=${enc}&pgc=${pn}`,
      ], "https://music.migu.cn/", (body) => {
        const list = body.musics || body.songResultData?.result || [];
        const items = list.map((row) => normalizeTrack({
          ...row,
          id: row.copyrightId || row.contentId || row.id,
          name: row.songName || row.name || row.title,
          artists: row.singerName || row.singer,
          album: row.albumName || row.album,
          copyrightId: row.copyrightId,
        }, "mg")).filter(Boolean);
        const total = Number(body.pgt) || items.length;
        return { items, total, isEnd: calcIsEnd(items.length, total, pn, rn) };
      }, signal);
      return { ...mapped, page: pn, pageSize: rn };
    }
  } catch (e) {
    return { items: [], page: pn, pageSize: rn, total: 0, isEnd: true, error: String(e.message || e) };
  }
  return { items: [], page: pn, pageSize: rn, total: 0, isEnd: true, error: "unsupported platform" };
}

async function httpApiCall(rec, kind, vars, isSafeHttpUrl, signal) {
  if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
  const tpl = kind === "search" ? rec.searchPath : kind === "lyric" ? rec.lyricPath : rec.urlPath;
  if (!tpl) throw new Error("该 HTTP 音源未配置 " + kind);
  const url = fillTemplate(tpl, { base: rec.apiBase, ...vars, source: vars.platform || vars.source });
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error("音源请求超时");
    err.name = "TimeoutError";
    ctrl.abort(err);
  }, ACTION_TIMEOUT_MS);
  try { timer.unref?.(); } catch (_) {}
  const abort = () => ctrl.abort(signal.reason || new DOMException("Aborted", "AbortError"));
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  try {
    const headers = sanitizeRequestHeaders(null, { "user-agent": UA, accept: "application/json,text/plain,*/*" });
    const r = await fetchWithSafeRedirects(url, { headers, signal: ctrl.signal }, isSafeHttpUrl, { maxRedirects: 5 });
    if (r.status === 429) {
      if (r.body) await r.body.cancel().catch(() => {});
      const err = new Error("HTTP 音源限流 (429)");
      err.code = "RATE_LIMIT";
      err.status = 429;
      throw err;
    }
    if (r.status === 403 || r.status >= 500) {
      if (r.body) await r.body.cancel().catch(() => {});
      const err = new Error(`HTTP 音源不可用 (${r.status})`);
      err.code = "UNAVAILABLE";
      err.status = r.status;
      throw err;
    }
    const rawBuf = await readBodyLimited(r, LX_API_MAX_BYTES);
    const text = rawBuf.toString("utf8");
    let body = text;
    try { body = JSON.parse(text); } catch (_) {}
    return body;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function buildMusicInfo(query) {
  return {
    songmid: query.id,
    songId: query.id,
    hash: query.hash || query.id,
    name: query.name || "",
    singer: query.artists || query.artist || "",
    albumName: query.album || "",
    albumId: query.albumId || "",
    strMediaMid: query.strMediaMid || "",
    copyrightId: query.copyrightId || query.id,
    source: query.platform,
    _qualitys: {},
  };
}

export function parsePlaylist(text, filename = "") {
  const raw = String(text || "").replace(/^\uFEFF/, "");
  const lower = String(filename || "").toLowerCase();
  if (lower.endsWith(".pls") || /^\[playlist\]/i.test(raw.trim())) {
    return parsePls(raw);
  }
  if (lower.endsWith(".aimppl") || lower.endsWith(".aimppl4") || /#-----SUMMARY-----#/i.test(raw) || /#-----CONTENT-----#/i.test(raw)) {
    return parseAimp(raw);
  }
  return parseM3u(raw);
}

function safeDecode(s) {
  try {
    return decodeURIComponent(String(s || ""));
  } catch (_) {
    return String(s || "");
  }
}

function buildLxPlaylistTrack(lxMeta, uriLine, pendingTitle, pendingArtist, pendingDurationMs) {
  const platform = String(lxMeta.platform || lxMeta.source || "").trim();
  const id = String(lxMeta.id || lxMeta.songId || lxMeta.songmid || "").trim();
  const songId = String(lxMeta.songId || lxMeta.id || lxMeta.songmid || "").trim();
  const loc = String(uriLine || "").trim();
  const isHttp = /^https?:\/\//i.test(loc);
  const durationMs = pickNum(lxMeta.durationMs, pendingDurationMs);
  return {
    kind: "lx",
    platform,
    id,
    songId,
    url: isHttp ? loc : "",
    localPath: "",
    name: String(lxMeta.name || pendingTitle || id || "未命名").trim(),
    artists: String(lxMeta.artists || lxMeta.artist || pendingArtist || "").trim(),
    album: String(lxMeta.album || "").trim(),
    ...(durationMs ? { durationMs } : {}),
    ...(lxMeta.picUrl ? { picUrl: String(lxMeta.picUrl) } : {}),
    ...(lxMeta.qualityHint ? { qualityHint: String(lxMeta.qualityHint) } : {}),
    ...(lxMeta.extra && typeof lxMeta.extra === "object" ? { extra: lxMeta.extra } : {}),
  };
}

function parseExtInf(line) {
  const body = line.slice(8);
  const comma = body.indexOf(",");
  const durRaw = comma >= 0 ? body.slice(0, comma).trim() : body.trim();
  const durToken = durRaw.split(/\s+/)[0];
  const durSec = Number(durToken);
  const durationMs = Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec * 1000) : null;
  const display = comma >= 0 ? body.slice(comma + 1).trim() : "";
  let title = display;
  let artist = "";
  const sep = display.indexOf(" - ");
  if (sep > 0 && sep + 3 < display.length) {
    artist = display.slice(0, sep).trim();
    title = display.slice(sep + 3).trim();
  }
  return { title, artist, durationMs };
}

function parseM3u(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  const tracks = [];
  let pendingTitle = "";
  let pendingArtist = "";
  let pendingDurationMs = null;
  let pendingLx = null;
  let name = "";
  const flushPendingLx = (uriLine = "") => {
    if (!pendingLx) return;
    tracks.push(buildLxPlaylistTrack(pendingLx, uriLine, pendingTitle, pendingArtist, pendingDurationMs));
    pendingLx = null;
    pendingTitle = "";
    pendingArtist = "";
    pendingDurationMs = null;
  };
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    if (s.startsWith("#EXTM3U")) continue;
    if (s.startsWith("#PLAYLIST:")) { name = s.slice(10).trim(); continue; }
    if (s.startsWith("#EXTINF:")) {
      if (pendingLx) flushPendingLx("");
      const info = parseExtInf(s);
      pendingTitle = info.title;
      pendingArtist = info.artist;
      pendingDurationMs = info.durationMs;
      continue;
    }
    if (s.startsWith("#EXT-X-XIANRAN-LX:")) {
      if (pendingLx) flushPendingLx("");
      const payload = s.slice("#EXT-X-XIANRAN-LX:".length).trim();
      try {
        const parsed = JSON.parse(payload);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          pendingLx = parsed;
        }
      } catch (_) {}
      continue;
    }
    if (s.startsWith("#")) continue;
    if (pendingLx) {
      flushPendingLx(s);
      continue;
    }
    tracks.push(playlistEntry(s, pendingTitle, pendingArtist, "", pendingDurationMs));
    pendingTitle = "";
    pendingArtist = "";
    pendingDurationMs = null;
  }
  if (pendingLx) flushPendingLx("");
  return { name: name || "M3U 播放列表", tracks };
}

function parsePls(raw) {
  const map = {};
  for (const line of raw.split(/\r\n|\n|\r/)) {
    const m = /^([A-Za-z]+)(\d+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1].toLowerCase();
    const idx = m[2];
    map[idx] = map[idx] || {};
    map[idx][key] = m[3];
  }
  const tracks = Object.keys(map)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => playlistEntry(map[k].file || "", map[k].title || ""))
    .filter((t) => t.url || t.localPath);
  return { name: "PLS 播放列表", tracks };
}

function parseAimp(raw) {
  let name = "AIMP 播放列表";
  const summary = /#-----SUMMARY-----#([\s\S]*?)(?:#-----CONTENT-----#|$)/i.exec(raw);
  if (summary) {
    const nm = /^Name=(.*)$/im.exec(summary[1]);
    if (nm) name = nm[1].trim() || name;
  }
  const contentMatch = /#-----CONTENT-----#([\s\S]*)$/i.exec(raw);
  const content = contentMatch ? contentMatch[1] : raw;
  const byIndex = {};
  const loose = [];
  for (const line of content.split(/\r\n|\n|\r/)) {
    const s = line.trim();
    if (!s || s === "-%") continue;
    const kv = /^(File|Title|Artist|Album|Duration)(\d+)=(.*)$/i.exec(s);
    if (kv) {
      const idx = kv[2];
      byIndex[idx] = byIndex[idx] || {};
      byIndex[idx][kv[1].toLowerCase()] = kv[3];
      continue;
    }
    if (!s.startsWith("#") && (/\.(mp3|m4a|flac|wav|ogg|aac|opus)(\?|$)/i.test(s) || /^https?:\/\//i.test(s) || /^[A-Za-z]:[\\/]/.test(s))) {
      loose.push(s);
    }
  }
  const tracks = [];
  const idxs = Object.keys(byIndex).sort((a, b) => Number(a) - Number(b));
  if (idxs.length) {
    for (const i of idxs) {
      const row = byIndex[i];
      tracks.push(playlistEntry(row.file || "", row.title || "", row.artist, row.album));
    }
  } else {
    for (const p of loose) tracks.push(playlistEntry(p, ""));
  }
  return { name, tracks: tracks.filter((t) => t.url || t.localPath) };
}

function playlistEntry(file, title, artist = "", album = "", durationMs = null) {
  const loc = String(file || "").trim().replace(/^file:\/\//i, "");
  const isUrl = /^https?:\/\//i.test(loc);
  let name = String(title || "").trim();
  if (!name) {
    name = safeDecode((isUrl ? loc.split("?")[0] : loc).split(/[\\/]/).pop() || "未命名");
    name = name.replace(/\.[a-z0-9]{2,5}$/i, "");
  }
  return {
    url: isUrl ? loc : "",
    localPath: isUrl ? "" : loc,
    name,
    artists: artist || "",
    album: album || "",
    ...(Number.isFinite(durationMs) && durationMs > 0 ? { durationMs } : {}),
  };
}

export function decodePlaylistBuffer(buf) {
  const u8 = isByteLike(buf)
    ? (ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf))
    : new Uint8Array(buf);
  if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(u8);
  }
  if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(u8);
  }
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(u8);
  if (!utf8.includes("\uFFFD")) return utf8;
  try {
    return new TextDecoder("gb18030").decode(u8);
  } catch (_) {
    return utf8;
  }
}

export function playbackMatchKey(query) {
  return crypto.createHash("sha256").update(JSON.stringify([
    String(query.platform || ""), String(query.id || ""),
    String(query.name || "").normalize("NFKC").trim().toLowerCase(),
    String(query.artists || query.artist || "").normalize("NFKC").trim().toLowerCase(),
    String(query.album || "").normalize("NFKC").trim().toLowerCase(),
  ])).digest("hex");
}

const PROBE_TRACKS = {
  wy: { platform: "wy", id: "2049512697", name: "星间旅行", artists: "HOYO-MiX" },
  kw: { platform: "kw", id: "228908", name: "晴天", artists: "周杰伦" },
  tx: { platform: "tx", id: "0039MnYb0qxYhV", name: "晴天", artists: "周杰伦" },
  kg: { platform: "kg", id: "57B83EAF673D77EE21009CBD8FD05BD6", name: "晴天", artists: "周杰伦" },
  mg: { platform: "mg", id: "60054701923", name: "晴天", artists: "周杰伦" },
  joox: { platform: "joox", id: "2049512697", name: "星间旅行", artists: "HOYO-MiX" },
};

function findSourceRecord(dataDir, userId, id) {
  if (id === GD_SOURCE_ID) {
    const flags = readBuiltinFlags(dataDir, userId);
    return gdSourceRecord(builtinEnabled(flags, GD_SOURCE_ID));
  }
  if (id === NATIVE_SOURCE_ID) {
    const flags = readBuiltinFlags(dataDir, userId);
    return nativeSourceRecord(builtinEnabled(flags, NATIVE_SOURCE_ID));
  }
  return readSource(dataDir, userId, id);
}

function pickProbeTarget(rec, body = {}) {
  const reqPlat = String(body?.platform || "").trim();
  const reqId = String(body?.id || "").trim();
  const reqQuality = String(body?.quality || "").trim();
  const candidates = reqPlat ? [reqPlat] : ["wy", "kw", "tx", "kg", "mg", "joox"];
  for (const plat of candidates) {
    if (!sourceSupports(rec, plat, "musicUrl")) continue;
    const preset = PROBE_TRACKS[plat] || { platform: plat, id: "186016", name: "晴天", artists: "周杰伦" };
    const qs = Array.isArray(rec.platforms?.[plat]?.qualitys) && rec.platforms[plat].qualitys.length
      ? rec.platforms[plat].qualitys
      : ["128k", "320k", "flac"];
    const quality = (reqQuality && qs.includes(reqQuality))
      ? reqQuality
      : (qs.includes("128k") ? "128k" : qs.includes("320k") ? "320k" : qs[0]);
    return {
      platform: plat,
      id: reqId || preset.id,
      quality: quality || "128k",
      name: String(body?.name || preset.name),
      artists: String(body?.artists || preset.artists),
    };
  }
  return null;
}

function rankAndDedupeSearchItems(items, q, requestedPlatform, enabled, userId) {
  if (!Array.isArray(items) || !items.length) return [];
  const normQ = normalizeComparableText(q);
  const qTokens = String(q || "")
    .trim()
    .split(/\s+/)
    .map(normalizeComparableText)
    .filter(Boolean);
  const qVariant = recordingVariant(q);

  const platformPlayScore = new Map();
  const now = Date.now();
  for (const p of ["kw", "wy", "tx", "kg", "mg", "joox"]) {
    let best = 0;
    for (const src of enabled) {
      if (sourceExpiryReason(runtimeAlertFor(src, userId))) continue;
      if (!sourceSupports(src, p, "musicUrl")) continue;
      const h = getProviderHealth(userId, src.id).snapshot(now);
      let s = 35;
      if (h.state === "ok") {
        s += 15 + (h.avgLatencyMs > 0 && h.avgLatencyMs < 800 ? 5 : 0);
      } else if (h.state === "half-open") {
        s += 5;
      } else if (h.state === "cooldown") {
        s = 5;
      }
      if (s > best) best = s;
    }
    platformPlayScore.set(p, best);
  }

  const scored = items.map((it, idx) => {
    const nName = normalizeComparableText(it.name);
    const nArt = normalizeComparableText(it.artists);
    let score = 0;
    if (normQ) {
      if (nName === normQ) score += 100;
      else if (nName.startsWith(normQ)) score += 60;
      else if (nName.includes(normQ)) score += 40;
      if (nArt && nArt === normQ) score += 30;
      for (const tok of qTokens) {
        if (nName.includes(tok) || nArt.includes(tok)) score += 25;
      }
    }
    if (recordingVariant(it.name) !== qVariant) score -= 25;
    score += platformPlayScore.get(it.platform) || 0;
    if (it.picUrl) score += 3;
    if (it.qualityHint) score += 2;
    return { it, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const out = [];
  const byKey = new Map();
  for (const { it } of scored) {
    const nName = normalizeComparableText(it.name);
    const nArt = normalizeComparableText(it.artists);
    const variant = recordingVariant(it.name);
    const dedupKey = requestedPlatform === "mix"
      ? (nName ? `${nName}|${nArt}|${variant}` : `${it.platform}:${it.id}`)
      : `${it.platform}:${it.id}`;
    const existing = byKey.get(dedupKey);
    if (existing) {
      if (!existing.picUrl && it.picUrl) existing.picUrl = it.picUrl;
      if (!existing.qualityHint && it.qualityHint) existing.qualityHint = it.qualityHint;
      if (!existing.durationMs && it.durationMs) existing.durationMs = it.durationMs;
      continue;
    }
    const copy = { ...it };
    byKey.set(dedupKey, copy);
    out.push(copy);
  }
  return out;
}

function picCacheGet(key) {
  const it = picCache.get(key);
  if (!it) return null;
  if (Date.now() > it.exp) {
    picCache.delete(key);
    return null;
  }
  // LRU: touch
  picCache.delete(key);
  picCache.set(key, it);
  return it.url;
}

function picCacheSet(key, url) {
  const exp = Date.now() + PIC_CACHE_TTL_MS;
  if (picCache.has(key)) picCache.delete(key);
  picCache.set(key, { exp, url });
  while (picCache.size > PIC_CACHE_MAX) {
    const oldest = picCache.keys().next().value;
    if (oldest == null) break;
    picCache.delete(oldest);
  }
}

export function registerMusicRoutes(app, { auth, dataDir, isSafeHttpUrl, lyricStore = null, playbackMatchStore = null }) {
  const memoryMatches = new Map();
  const matchStore = playbackMatchStore || {
    get(userId, key) {
      const saved = memoryMatches.get(`${userId}:${key}`);
      return saved?.expiresAt > Date.now() ? saved.match : null;
    },
    set(userId, key, match) {
      memoryMatches.set(`${userId}:${key}`, { match, expiresAt: Date.now() + 7 * 86400000 });
      if (memoryMatches.size > 400) memoryMatches.delete(memoryMatches.keys().next().value);
    },
    delete(userId, key) { memoryMatches.delete(`${userId}:${key}`); },
  };
  const lyricRequests = new Map();
  const playbackRequests = new Map();

  app.get("/api/music/platforms", auth, (_req, res) => {
    res.json({ ok: true, platforms: PLATFORMS, presets: API_PRESETS });
  });

  app.get("/api/music/sources", auth, (req, res) => {
    res.json({ ok: true, items: listSources(dataDir, req.user.userId) });
  });

  app.post("/api/music/sources", auth, async (req, res) => {
    try {
      const userSources = listUserSourceRecords(dataDir, req.user.userId);
      if (userSources.length >= MAX_SOURCES) {
        return res.status(400).json({ ok: false, error: `最多导入 ${MAX_SOURCES} 个音源` });
      }
      const body = req.body || {};
      const type = body.type === "http-api" ? "http-api" : "lx-script";
      const id = randomUUID().replace(/-/g, "").slice(0, 16);
      const now = Date.now();
      let rec;

      if (type === "http-api") {
        const apiBase = String(body.apiBase || "").trim().replace(/\/+$/, "");
        if (!(await isSafeHttpUrl(apiBase))) {
          return res.status(400).json({ ok: false, error: "API 地址不合法" });
        }
        const preset = API_PRESETS[body.preset] ? body.preset : "query";
        const def = API_PRESETS[preset];
        rec = {
          id,
          type,
          name: String(body.name || "HTTP 音源").slice(0, 80),
          enabled: true,
          createdAt: now,
          updatedAt: now,
          apiBase,
          preset,
          searchPath: String(body.searchPath || def.search || ""),
          urlPath: String(body.urlPath || def.url),
          lyricPath: String(body.lyricPath || def.lyric),
          platforms: Object.fromEntries(PLATFORMS.filter((p) => p.id !== "mix").map((p) => [p.id, {
            name: p.name, type: "music", actions: ["musicUrl", "lyric"], qualitys: ["128k", "320k", "flac"],
          }])),
        };
      } else {
        let script = String(body.script || "");
        let sourceUrl = "";
        if (!script && body.url) {
          sourceUrl = String(body.url).trim();
          if (!(await isSafeHttpUrl(sourceUrl))) {
            return res.status(400).json({ ok: false, error: "音源 URL 不合法" });
          }
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(new Error("下载超时")), 15000);
          try { timer.unref?.(); } catch (_) {}
          try {
            const r = await fetchWithSafeRedirects(
              sourceUrl,
              { headers: sanitizeRequestHeaders(null, { "user-agent": UA }), signal: ctrl.signal },
              isSafeHttpUrl,
              { maxRedirects: 5, cancelBodyWhenNotOk: true },
            );
            if (!r.ok) return res.status(400).json({ ok: false, error: `下载音源失败 HTTP ${r.status}` });
            const rawBuf = await readBodyLimited(r, SCRIPT_MAX_BYTES);
            script = rawBuf.toString("utf8");
          } catch (e) {
            if (e?.code === "TOO_LARGE") {
              return res.status(400).json({ ok: false, error: "音源脚本过大" });
            }
            if (e?.code === "BLOCKED_URL") {
              return res.status(400).json({ ok: false, error: "音源 URL 不合法" });
            }
            return res.status(400).json({ ok: false, error: "下载音源失败：" + (e.message || e) });
          } finally {
            clearTimeout(timer);
          }
        } else if (body.sourceUrl || body.url) {
          const maybe = String(body.sourceUrl || body.url).trim();
          if (maybe && (await isSafeHttpUrl(maybe))) sourceUrl = maybe;
        }
        if (!script.trim()) return res.status(400).json({ ok: false, error: "缺少音源脚本" });
        if (Buffer.byteLength(script) > SCRIPT_MAX_BYTES) {
          return res.status(400).json({ ok: false, error: "音源脚本过大" });
        }
        const meta = parseSourceHeader(script);
        rec = {
          id,
          type: "lx-script",
          name: String(body.name || meta.name || "洛雪音源").slice(0, 80),
          description: meta.description,
          version: meta.version,
          author: meta.author,
          homepage: meta.homepage || "",
          sourceUrl,
          enabled: true,
          createdAt: now,
          updatedAt: now,
          script,
          platforms: {},
        };
        const rt = new LxRuntime(script, rec, isSafeHttpUrl, (alert) => persistSourceAlert(dataDir, req.user.userId, rec, alert));
        try {
          const inited = await rt.ensure();
          rec.platforms = sanitizeInitedPlatforms(inited);
          await rt.waitForUpdateAlert(1800);
          if (rt.updateAlert) rec.updateAlert = rt.updateAlert;
        } catch (e) {
          rt.dispose();
          return res.status(400).json({ ok: false, error: "音源初始化失败：" + (e.message || e) });
        }
        runtimeCache.set(`${req.user.userId}:${id}`, rt);
      }

      writeSource(dataDir, req.user.userId, rec);
      clearUserCaches(req.user.userId);
      return res.json({ ok: true, source: publicSource(rec, req.user.userId) });
    } catch (e) {
      return res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  });

  // 必须注册在 /api/music/sources/:id 之前（且严禁使用 app.put）
  app.patch("/api/music/sources/order", auth, (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids)) {
      return res.status(400).json({ ok: false, error: "缺少 ids 数组" });
    }
    writeSourceOrder(dataDir, req.user.userId, ids);
    clearUserCaches(req.user.userId);
    return res.json({ ok: true, items: listSources(dataDir, req.user.userId) });
  });

  app.patch("/api/music/sources/:id", auth, async (req, res) => {
    const id = String(req.params.id || "");
    const userId = req.user.userId;
    const body = req.body || {};
    if (isBuiltinId(id)) {
      const flags = readBuiltinFlags(dataDir, userId);
      if (typeof body.enabled === "boolean") flags[id] = body.enabled;
      writeBuiltinFlags(dataDir, userId, flags);
      resetProviderHealth(userId, id);
      clearUserCaches(userId);
      const h = getProviderHealth(userId, id).snapshot();
      const rec = id === GD_SOURCE_ID
        ? publicGdSource(builtinEnabled(flags, id), h)
        : publicNativeSource(builtinEnabled(flags, id), h);
      return res.json({ ok: true, source: rec });
    }
    const rec = readSource(dataDir, userId, id);
    if (!rec) return res.status(404).json({ ok: false, error: "音源不存在" });

    if (rec.type === "http-api") {
      if (body.apiBase !== undefined) {
        const apiBase = String(body.apiBase || "").trim().replace(/\/+$/, "");
        if (!(await isSafeHttpUrl(apiBase))) {
          return res.status(400).json({ ok: false, error: "API 地址不合法" });
        }
        rec.apiBase = apiBase;
      }
      if (body.preset !== undefined && API_PRESETS[body.preset]) {
        rec.preset = body.preset;
      }
      if (body.searchPath !== undefined) rec.searchPath = String(body.searchPath || "").trim();
      if (body.urlPath !== undefined) rec.urlPath = String(body.urlPath || "").trim();
      if (body.lyricPath !== undefined) rec.lyricPath = String(body.lyricPath || "").trim();
    } else if (rec.type === "lx-script") {
      if (body.sourceUrl !== undefined) {
        const sourceUrl = String(body.sourceUrl || "").trim();
        if (sourceUrl && !(await isSafeHttpUrl(sourceUrl))) {
          return res.status(400).json({ ok: false, error: "更新地址不合法" });
        }
        rec.sourceUrl = sourceUrl;
      }
    }

    if (typeof body.enabled === "boolean") {
      rec.enabled = body.enabled;
      if (!rec.enabled) disposeRuntime(userId, rec.id);
    }
    if (typeof body.name === "string" && body.name.trim()) {
      rec.name = body.name.trim().slice(0, 80);
    }
    rec.updatedAt = Date.now();
    writeSource(dataDir, userId, rec);
    resetProviderHealth(userId, rec.id);
    clearUserCaches(userId);
    return res.json({ ok: true, source: publicSource(rec, userId) });
  });

  app.post("/api/music/sources/:id/test", auth, async (req, res) => {
    const id = String(req.params.id || "");
    const userId = req.user.userId;
    const rec = findSourceRecord(dataDir, userId, id);
    if (!rec) return res.status(404).json({ ok: false, error: "音源不存在" });

    const health = getProviderHealth(userId, rec.id);
    const alert0 = runtimeAlertFor(rec, userId);
    const expiry0 = sourceExpiryReason(alert0);
    if (expiry0) {
      return res.json({
        ok: false,
        sourceId: rec.id,
        platform: "",
        quality: "",
        latencyMs: 0,
        reachable: false,
        httpStatus: 0,
        contentType: "",
        expired: true,
        updateAlert: alert0,
        error: expiry0,
        health: health.snapshot(),
      });
    }

    const target = pickProbeTarget(rec, req.body || {});
    if (!target) {
      return res.json({
        ok: false,
        sourceId: rec.id,
        platform: "",
        quality: "",
        latencyMs: 0,
        reachable: false,
        httpStatus: 0,
        contentType: "",
        expired: false,
        updateAlert: alert0,
        error: "该音源不支持任何可测试的播放平台",
        health: health.snapshot(),
      });
    }

    const startedAt = Date.now();
    const ctrl = new AbortController();
    const onClose = () => { if (!res.writableFinished) ctrl.abort(new DOMException("Client closed", "AbortError")); };
    req.once?.("aborted", onClose);
    res.once?.("close", onClose);
    try {
      let url = "";
      let isInitCrash = false;
      try {
        url = await withPlaybackBudget(async (attemptSignal) => {
          if (rec.type === "builtin-gd") {
            return await gdMusicUrl(target.platform, target.id, target.quality, {}, attemptSignal);
          }
          if (rec.type === "builtin-native") {
            return await nativeMusicUrl(target.platform, target.id, target.quality, attemptSignal);
          }
          if (rec.type === "http-api") {
            const body = await httpApiCall(rec, "url", {
              platform: target.platform, id: target.id, quality: target.quality, hash: target.id,
            }, isSafeHttpUrl, attemptSignal);
            return normalizeUrlBody(body);
          }
          let rt;
          try {
            rt = await getRuntime(dataDir, userId, rec, isSafeHttpUrl);
          } catch (e) {
            isInitCrash = true;
            throw e;
          }
          const out = await rt.requestAction({
            source: target.platform, action: "musicUrl", timeoutMs: SOURCE_ATTEMPT_MS, signal: attemptSignal,
            info: { type: target.quality, musicInfo: buildMusicInfo(target) },
          });
          return normalizeUrlBody(out) || (typeof out === "string" ? out : "");
        }, Math.max(SOURCE_ATTEMPT_MS, 8000), ctrl.signal);
      } catch (e) {
        const alert1 = runtimeAlertFor(rec, userId);
        const expiry1 = sourceExpiryReason(alert1);
        health.recordFailure(e, { isInitCrash });
        return res.json({
          ok: false,
          sourceId: rec.id,
          platform: target.platform,
          quality: target.quality,
          latencyMs: Date.now() - startedAt,
          reachable: false,
          httpStatus: Number(e?.status) || 0,
          contentType: "",
          expired: Boolean(expiry1),
          updateAlert: alert1,
          error: expiry1 || String(e?.message || e),
          health: health.snapshot(),
        });
      }

      const alert1 = runtimeAlertFor(rec, userId);
      const expiry1 = sourceExpiryReason(alert1);
      if (expiry1) {
        return res.json({
          ok: false,
          sourceId: rec.id,
          platform: target.platform,
          quality: target.quality,
          latencyMs: Date.now() - startedAt,
          reachable: false,
          httpStatus: 0,
          contentType: "",
          expired: true,
          updateAlert: alert1,
          error: expiry1,
          health: health.snapshot(),
        });
      }

      if (!/^https?:\/\//i.test(url)) {
        return res.json({
          ok: false,
          sourceId: rec.id,
          platform: target.platform,
          quality: target.quality,
          latencyMs: Date.now() - startedAt,
          reachable: false,
          httpStatus: 0,
          contentType: "",
          expired: false,
          updateAlert: alert1,
          error: "返回了空直链",
          health: health.snapshot(),
        });
      }
      if (!(await isSafeHttpUrl(url))) {
        return res.json({
          ok: false,
          sourceId: rec.id,
          platform: target.platform,
          quality: target.quality,
          latencyMs: Date.now() - startedAt,
          reachable: false,
          httpStatus: 0,
          contentType: "",
          expired: false,
          updateAlert: alert1,
          error: "直链被安全策略拦截",
          health: health.snapshot(),
        });
      }

      // HEAD 探测音频直链可达性；若上游不支持 HEAD（405/403/501 等）降级为 Range: bytes=0-1
      let reachable = false;
      let httpStatus = 0;
      let contentType = "";
      let probeErr = "";
      const ref = platformReferer(target.platform);
      const baseHdrs = sanitizeRequestHeaders(ref ? { referer: ref } : null, { "user-agent": UA, accept: "*/*" });
      try {
        const probeResp = await withPlaybackBudget(async (probeSignal) => {
          let r = await fetchWithSafeRedirects(url, {
            method: "HEAD", headers: baseHdrs, signal: probeSignal,
          }, isSafeHttpUrl, { maxRedirects: 5 });
          if (r.body) await r.body.cancel().catch(() => {});
          if (!r.ok && r.status !== 206) {
            const rangeHdrs = new Headers(baseHdrs);
            rangeHdrs.set("range", "bytes=0-1");
            r = await fetchWithSafeRedirects(url, {
              method: "GET", headers: rangeHdrs, signal: probeSignal,
            }, isSafeHttpUrl, { maxRedirects: 5 });
            if (r.body) await r.body.cancel().catch(() => {});
          }
          return r;
        }, 8000, ctrl.signal);
        httpStatus = probeResp.status;
        contentType = (probeResp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        const isNonAudio = NON_AUDIO_CT_RE.test(contentType) || NON_AUDIO_APP_RE.test(contentType);
        reachable = (probeResp.ok || probeResp.status === 206) && !isNonAudio;
        if (!reachable) {
          probeErr = isNonAudio ? `非音频响应 (${contentType})` : `直链不可达 (HTTP ${httpStatus})`;
        }
      } catch (e) {
        probeErr = "直链探测失败：" + (e?.message || e);
      }

      const latencyMs = Date.now() - startedAt;
      if (reachable) {
        health.recordSuccess(latencyMs);
      }
      return res.json({
        ok: reachable,
        sourceId: rec.id,
        platform: target.platform,
        quality: target.quality,
        latencyMs,
        reachable,
        httpStatus,
        contentType,
        expired: false,
        updateAlert: alert1,
        error: probeErr,
        health: health.snapshot(),
      });
    } finally {
      req.off?.("aborted", onClose);
      res.off?.("close", onClose);
    }
  });

  app.post("/api/music/sources/:id/refresh", auth, async (req, res) => {
    const id = String(req.params.id || "");
    const userId = req.user.userId;
    if (isBuiltinId(id)) {
      return res.status(400).json({ ok: false, error: "内置音源无需刷新脚本" });
    }
    const rec = readSource(dataDir, userId, id);
    if (!rec) return res.status(404).json({ ok: false, error: "音源不存在" });
    if (rec.type !== "lx-script") {
      return res.status(400).json({ ok: false, error: "仅支持洛雪脚本音源刷新" });
    }

    const body = req.body || {};
    let newScript = String(body.script || "");
    const targetUrl = String(body.url || rec.sourceUrl || "").trim();
    if (!newScript) {
      if (!targetUrl) {
        return res.status(400).json({ ok: false, error: "缺少更新地址或脚本内容" });
      }
      if (!(await isSafeHttpUrl(targetUrl))) {
        return res.status(400).json({ ok: false, error: "音源 URL 不合法" });
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error("下载超时")), 15000);
      try { timer.unref?.(); } catch (_) {}
      try {
        const r = await fetchWithSafeRedirects(
          targetUrl,
          { headers: sanitizeRequestHeaders(null, { "user-agent": UA }), signal: ctrl.signal },
          isSafeHttpUrl,
          { maxRedirects: 5, cancelBodyWhenNotOk: true },
        );
        if (!r.ok) return res.status(400).json({ ok: false, error: `下载音源失败 HTTP ${r.status}` });
        const rawBuf = await readBodyLimited(r, SCRIPT_MAX_BYTES);
        newScript = rawBuf.toString("utf8");
      } catch (e) {
        if (e?.code === "TOO_LARGE") {
          return res.status(400).json({ ok: false, error: "音源脚本过大" });
        }
        if (e?.code === "BLOCKED_URL") {
          return res.status(400).json({ ok: false, error: "音源 URL 不合法" });
        }
        return res.status(400).json({ ok: false, error: "下载音源失败：" + (e.message || e) });
      } finally {
        clearTimeout(timer);
      }
    }

    if (!newScript.trim()) return res.status(400).json({ ok: false, error: "音源脚本为空" });
    if (Buffer.byteLength(newScript) > SCRIPT_MAX_BYTES) {
      return res.status(400).json({ ok: false, error: "音源脚本过大" });
    }

    const meta = parseSourceHeader(newScript);
    const candidateMeta = {
      ...rec,
      name: meta.name && meta.name !== "未命名音源" ? meta.name : rec.name,
      description: meta.description || rec.description || "",
      version: meta.version || "",
      author: meta.author || rec.author || "",
      homepage: meta.homepage || rec.homepage || "",
    };
    const candidateRt = new LxRuntime(newScript, candidateMeta, isSafeHttpUrl, null);
    let inited;
    try {
      inited = await candidateRt.ensure();
      await candidateRt.waitForUpdateAlert(1800);
      const expiredReason = sourceExpiryReason(candidateRt.updateAlert);
      if (expiredReason) {
        candidateRt.dispose();
        return res.status(400).json({ ok: false, error: "新脚本已过期：" + expiredReason });
      }
    } catch (e) {
      candidateRt.dispose();
      return res.status(400).json({ ok: false, error: "新脚本预检失败：" + (e.message || e) });
    }

    const prevVersion = rec.version || "";
    const prevHash = crypto.createHash("sha256").update(String(rec.script || "")).digest("hex");
    const newHash = crypto.createHash("sha256").update(newScript).digest("hex");

    // 预检通过：释放旧 runtime，原子落盘并切换到新 runtime
    disposeRuntime(userId, rec.id);
    rec.script = newScript;
    if (meta.version) rec.version = meta.version;
    if (meta.description) rec.description = meta.description;
    if (meta.author) rec.author = meta.author;
    if (meta.homepage) rec.homepage = meta.homepage;
    if (targetUrl) rec.sourceUrl = targetUrl;
    rec.platforms = sanitizeInitedPlatforms(inited);
    rec.updateAlert = candidateRt.updateAlert || null;
    rec.updatedAt = Date.now();
    candidateRt.onUpdateAlert = (alert) => persistSourceAlert(dataDir, userId, rec, alert);
    runtimeCache.set(`${userId}:${rec.id}`, candidateRt);

    writeSource(dataDir, userId, rec);
    resetProviderHealth(userId, rec.id);
    clearUserCaches(userId);

    const newVersion = rec.version || "";
    const changed = prevHash !== newHash || (Boolean(newVersion) && newVersion !== prevVersion);
    return res.json({
      ok: true,
      source: publicSource(rec, userId),
      prevVersion,
      newVersion,
      changed,
    });
  });

  app.delete("/api/music/sources/:id", auth, (req, res) => {
    if (isBuiltinId(req.params.id)) {
      return res.status(400).json({ ok: false, error: "内置音源不能删除，可以停用" });
    }
    const ok = deleteSourceFile(dataDir, req.user.userId, req.params.id);
    if (!ok) return res.status(404).json({ ok: false, error: "音源不存在" });
    return res.json({ ok: true });
  });

  app.get("/api/music/pic", auth, async (req, res) => {
    const userId = req.user.userId;
    const platform = String(req.query.platform || "").trim();
    const id = String(req.query.id || "").trim();
    const picId = String(req.query.picId || "").trim();
    const albumId = String(req.query.albumId || "").trim();
    const size = Math.min(1000, Math.max(100, Number(req.query.size) || 300));
    if (!platform || (!id && !picId && !albumId)) {
      return res.status(400).json({ ok: false, error: "missing platform/id" });
    }

    const cacheKey = `${userId}:${platform}:${picId || id || albumId}:${size}`;
    const hit = picCacheGet(cacheKey);
    if (hit) return res.json({ ok: true, url: hit, cached: true });

    const ctrl = new AbortController();
    const onClose = () => { if (!res.writableFinished) ctrl.abort(new DOMException("Client closed", "AbortError")); };
    req.once?.("aborted", onClose);
    res.once?.("close", onClose);

    try {
      let url = "";
      if (platform === "tx" && albumId && /^[a-zA-Z0-9_-]+$/.test(albumId)) {
        url = `https://y.gtimg.cn/music/photo_new/T002R${size}x${size}M000${albumId}.jpg`;
      }
      const enabled = enabledSources(dataDir, userId);
      if (!url && enabled.some((s) => s.id === GD_SOURCE_ID) && gdCan(platform, "pic") && (picId || id)) {
        try {
          url = await gdPic(platform, picId || id, size, ctrl.signal);
        } catch (_) {}
      }
      if (!url && !ctrl.signal.aborted && platform === "wy" && id) {
        try {
          const data = await fetchJson(
            `https://music.163.com/api/song/detail?ids=[${encodeURIComponent(id)}]`,
            { referer: "https://music.163.com/", signal: ctrl.signal },
          );
          url = pickHttpUrl(data?.songs?.[0]?.album?.picUrl);
        } catch (_) {}
      }
      if (!url && !ctrl.signal.aborted && platform === "kw" && id) {
        try {
          const data = await fetchJson(
            `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(id)}`,
            { referer: "https://m.kuwo.cn/", signal: ctrl.signal },
          );
          url = pickHttpUrl(data?.data?.songinfo?.pic);
        } catch (_) {}
      }
      if (!url && !ctrl.signal.aborted) {
        for (const src of enabled) {
          if (src.type !== "lx-script" || !sourceSupports(src, platform, "pic")) continue;
          if (sourceExpiryReason(runtimeAlertFor(src, userId))) continue;
          try {
            const rt = await getRuntime(dataDir, userId, src, isSafeHttpUrl);
            const out = await rt.requestAction({
              source: platform, action: "pic", timeoutMs: 5000, signal: ctrl.signal,
              info: { musicInfo: buildMusicInfo({ platform, id, albumId }) },
            });
            const candidate = normalizeUrlBody(out) || (typeof out === "string" ? pickHttpUrl(out) : "");
            if (candidate) { url = candidate; break; }
          } catch (_) {}
        }
      }
      if (ctrl.signal.aborted || req.aborted || res.destroyed) return;
      if (url && !(await isSafeHttpUrl(url))) url = "";
      if (url) picCacheSet(cacheKey, url);
      return res.json({ ok: true, url, cached: false });
    } catch (e) {
      if (ctrl.signal.aborted || req.aborted || res.destroyed) return;
      return res.status(502).json({ ok: false, error: String(e?.message || e) });
    } finally {
      req.off?.("aborted", onClose);
      res.off?.("close", onClose);
    }
  });

  app.get("/api/music/search", auth, async (req, res) => {
    const platform = String(req.query.platform || "kw");
    const q = String(req.query.q || "").trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(50, Math.max(5, Number(req.query.pageSize) || 25));
    if (!q) return res.json({ ok: true, items: [], page, pageSize, total: 0, isEnd: true });

    const userId = req.user.userId;
    const ctrl = new AbortController();
    const onClose = () => { if (!res.writableFinished) ctrl.abort(new DOMException("Client closed", "AbortError")); };
    req.once?.("aborted", onClose);
    res.once?.("close", onClose);

    try {
      const srcs = enabledSources(dataDir, userId);
      const gdEnabled = srcs.some((s) => s.id === GD_SOURCE_ID);
      const api = srcs.find((s) => s.type === "http-api" && s.searchPath);
      if (api && platform !== "mix") {
        try {
          const body = await httpApiCall(api, "search", { platform, q, page, pageSize }, isSafeHttpUrl, ctrl.signal);
          if (ctrl.signal.aborted || req.aborted || res.destroyed) return;
          const norm = normalizeSearchBody(body, platform, page, pageSize);
          const items = rankAndDedupeSearchItems(norm.items, q, platform, srcs, userId);
          return res.json({ ok: true, page, pageSize, ...norm, items, via: "http-api" });
        } catch (e) {
          if (ctrl.signal.aborted) return;
          /* fall through to catalog */
        }
      }

      if (platform === "joox") {
        try {
          const gd = await gdSearch("joox", q, page, pageSize, ctrl.signal);
          if (ctrl.signal.aborted || req.aborted || res.destroyed) return;
          const items = rankAndDedupeSearchItems(gd.items, q, "joox", srcs, userId);
          return res.json({ ok: true, ...gd, items, via: "gd" });
        } catch (e) {
          if (ctrl.signal.aborted || req.aborted || res.destroyed) return;
          return res.json({ ok: true, items: [], page, pageSize, total: 0, isEnd: true, error: String(e.message || e), via: "gd" });
        }
      }

      let result = await catalogSearch(platform, q, page, pageSize, {
        signal: ctrl.signal,
        includeJoox: platform === "mix" && gdEnabled,
      });
      if (ctrl.signal.aborted || req.aborted || res.destroyed) return;

      let effectivePlatform = platform;
      if ((!result.items || !result.items.length) && platform !== "mix") {
        const mix = await catalogSearch("mix", q, page, pageSize, {
          signal: ctrl.signal,
          includeJoox: gdEnabled,
        });
        if (ctrl.signal.aborted || req.aborted || res.destroyed) return;
        if (mix.items && mix.items.length) {
          result = { ...mix, fallbackFrom: platform };
          effectivePlatform = "mix";
        }
      }
      const items = rankAndDedupeSearchItems(result.items, q, effectivePlatform, srcs, userId);
      return res.json({ ok: true, ...result, items, via: "catalog" });
    } finally {
      req.off?.("aborted", onClose);
      res.off?.("close", onClose);
    }
  });

  app.get("/api/music/url", auth, async (req, res) => {
    const userId = req.user.userId;
    const platform = String(req.query.platform || "");
    const id = String(req.query.id || "");
    const quality = String(req.query.quality || "320k");
    const excluded = new Set(String(req.query.excludeSourceId || "").split(",").filter(safeId).slice(0, MAX_SOURCES + 2));
    if (!platform || !id) return res.status(400).json({ ok: false, error: "missing platform/id" });

    const enabled = enabledSources(dataDir, userId);
    const cacheKey = `${userId}:${platform}:${id}:${quality}`;
    const skipCache = req.query.fresh === "1" || req.query.fresh === "true";
    const allowFallback = req.query.nofallback !== "1" && req.query.nofallback !== "true";
    const cached = skipCache ? null : urlCacheGet(cacheKey);
    if (cached && cached.url && !excluded.has(cached.sourceId) && enabled.some(src => src.id === cached.sourceId
      && !sourceExpiryReason(runtimeAlertFor(src, userId))) && (allowFallback || !cached.fallbackFrom)) {
      const ticket = createTicket(cached.url, platformReferer(cached.fallbackPlatform || platform), cacheKey);
      return res.json({
        ok: true,
        url: cached.url,
        proxy: `/api/music/stream/${ticket}`,
        quality: cached.quality || quality,
        sourceId: cached.sourceId,
        sourceName: cached.sourceName,
        fallbackFrom: cached.fallbackFrom || "",
        cached: true,
        expiresAt: cached.expiresAt,
      });
    }

    const srcs = enabled.filter(src => !excluded.has(src.id) && !sourceExpiryReason(runtimeAlertFor(src, userId)));
    const preferredId = String(req.query.sourceId || "");
    const orderedAll = [
      ...(preferredId ? srcs.filter((s) => s.id === preferredId) : []),
      ...srcs.filter((s) => s.id !== preferredId),
    ];
    if (!orderedAll.length) {
      return res.status(409).json({
        ok: false,
        code: enabled.length ? "sources_unavailable" : "no_source",
        error: enabled.length
          ? "已尝试其他音源，暂无可播放地址"
          : "暂无启用的音源，可在音源管理中启用备用源",
      });
    }

    const enabledFingerprint = orderedAll.map((s) => `${s.id}@${s.updatedAt || s.createdAt || 0}`).join(",");
    const fallbackMetaKey = allowFallback
      ? `${normalizeComparableText(req.query.name)}|${normalizeComparableText(req.query.artists || req.query.artist)}`
      : "";
    const negKey = `${userId}:${platform}:${id}:${quality}:${allowFallback ? 1 : 0}:${preferredId}:${[...excluded].sort().join(",")}:${fallbackMetaKey}:${enabledFingerprint}`;
    if (!skipCache) {
      const neg = negativeUrlCacheGet(negKey);
      if (neg) {
        return res.status(502).json({
          ok: false,
          code: "resolve_failed",
          error: neg.error || "内置音源未能解析出可播放地址。该曲可能是 VIP，或当前平台没有直链。",
          detail: neg.detail || [],
          updateAlert: neg.updateAlert || null,
          cached: true,
        });
      }
    }

    // 熔断过滤：若全部音源都在冷却则放行兜底；preferredId 始终放行
    const now = Date.now();
    const acquiredProbes = [];
    const healthyOrdered = [];
    for (const src of orderedAll) {
      if (preferredId && src.id === preferredId) {
        healthyOrdered.push(src);
        continue;
      }
      const h = getProviderHealth(userId, src.id);
      const acq = h.tryAcquire(now);
      if (acq.allowed) {
        healthyOrdered.push(src);
        if (acq.halfOpen) acquiredProbes.push(h);
      }
    }
    const ordered = healthyOrdered.length ? healthyOrdered : orderedAll;
    const customOrder = readSourceOrder(dataDir, userId);
    const hasCustomOrder = Array.isArray(customOrder) && customOrder.length > 0;

    const QUALITY_LADDER = ["flac24bit", "flac", "320k", "192k", "128k"];
    const qIdx = QUALITY_LADDER.indexOf(quality);
    const qualities = QUALITY_LADDER.slice(qIdx >= 0 ? qIdx : QUALITY_LADDER.indexOf("320k"));
    const errors = [];

    const sourceCan = (src, plat, q) => {
      if (sourceExpiryReason(runtimeAlertFor(src, userId))) return false;
      if (src.type === "builtin-gd") return gdCan(plat, "musicUrl") && src.platforms?.[plat]?.qualitys?.includes(q);
      if (src.type === "builtin-native") return nativeCan(plat, "musicUrl") && src.platforms?.[plat]?.qualitys?.includes(q);
      if (src.type === "http-api") return !!src.urlPath;
      if (src.platforms && Object.keys(src.platforms).length && !src.platforms[plat]) return false;
      const qs = src.platforms?.[plat]?.qualitys;
      if (Array.isArray(qs) && qs.length && !qs.includes(q)) return false;
      return sourceSupports(src, plat, "musicUrl") || !src.platforms || !Object.keys(src.platforms).length;
    };

    const resolveFromSource = async (src, plat, songId, q, extra, signal) => {
      const health = getProviderHealth(userId, src.id);
      const started = Date.now();
      let isInitCrash = false;
      try {
        const resObj = await withPlaybackBudget(async attemptSignal => {
          let url = "";
          if (src.type === "builtin-gd") {
            url = await gdMusicUrl(plat, songId, q, extra, attemptSignal);
          } else if (src.type === "builtin-native") {
            url = await nativeMusicUrl(plat, songId, q, attemptSignal);
          } else if (src.type === "http-api") {
            const body = await httpApiCall(src, "url", {
              platform: plat, id: songId, quality: q, hash: extra.hash || songId,
            }, isSafeHttpUrl, attemptSignal);
            url = normalizeUrlBody(body);
          } else {
            let rt;
            try {
              rt = await getRuntime(dataDir, userId, src, isSafeHttpUrl);
            } catch (e) {
              isInitCrash = true;
              throw e;
            }
            const out = await rt.requestAction({
              source: plat, action: "musicUrl", timeoutMs: SOURCE_ATTEMPT_MS, signal: attemptSignal,
              info: { type: q, musicInfo: buildMusicInfo({ ...req.query, ...extra, platform: plat, id: songId, quality: q }) },
            });
            url = normalizeUrlBody(out) || (typeof out === "string" ? out : "");
          }
          if (!/^https?:\/\//i.test(url)) return { error: src.name + "@" + q + ": 空直链" };
          if (!(await isSafeHttpUrl(url))) return { error: src.name + ": 直链被安全策略拦截", terminal: true };
          return { url, quality: q, sourceId: src.id, sourceName: src.name };
        }, SOURCE_ATTEMPT_MS, signal);
        if (resObj.url) health.recordSuccess(Date.now() - started);
        else health.releaseProbe();
        return resObj;
      } catch (e) {
        health.recordFailure(e, { isInitCrash });
        return {
          error: src.name + "@" + plat + "/" + q + ": " + (e.message || e),
          code: e?.code || "",
          downgradeTo: e?.downgradeTo || "",
          terminal: Boolean(e?.terminal)
            || e.name === "TimeoutError" || e.name === "AbortError"
            || ["RATE_LIMIT", "UNAVAILABLE"].includes(e.code)
            || /fetch failed|blocked url/i.test(e.message || ""),
        };
      }
    };

    const isBuiltinSrc = (src) => src.type === "builtin-gd" || src.type === "builtin-native";
    const builtins = ordered.filter(isBuiltinSrc);
    const raceGroup = (group, plat, songId, extra, signal, stagger = hasCustomOrder) => {
      const eligible = group.filter(src => qualities.some(q => sourceCan(src, plat, q)));
      const jobs = eligible.map((src, idx) => async providerSignal => {
        if (stagger && idx > 0) {
          await sleepAbortable(idx * ORDER_STAGGER_MS, providerSignal);
          if (providerSignal.aborted) return { error: "aborted" };
        }
        const localErrors = [];
        let jumpTo = "";
        // Each provider can try its next supported quality while other providers are still pending.
        for (const q of qualities) {
          if (providerSignal.aborted) break;
          if (jumpTo && q !== jumpTo) continue;
          if (jumpTo && q === jumpTo) jumpTo = "";
          if (!sourceCan(src, plat, q)) continue;
          const result = await resolveFromSource(src, plat, songId, q, extra, providerSignal);
          if (result.url) return result;
          localErrors.push(result.error);
          if (result.terminal) break;
          if (result.downgradeTo && qualities.includes(result.downgradeTo)) {
            jumpTo = result.downgradeTo;
          }
        }
        return { error: localErrors.join("；") };
      });
      return raceFirstOk(jobs, { signal });
    };

    const extra0 = {
      hash: req.query.hash, albumId: req.query.albumId,
      strMediaMid: req.query.strMediaMid, copyrightId: req.query.copyrightId,
      urlId: req.query.urlId, lyricId: req.query.lyricId,
    };

    const matchKey = playbackMatchKey(req.query);
    let knownMatch;
    if (allowFallback && builtins.length) {
      try { knownMatch = matchStore.get(userId, matchKey); } catch (_) {}
    }

    const tryFallback = async signal => {
      const meta = { name: req.query.name, artists: req.query.artists || req.query.artist };
      if (knownMatch && isLikelySameSong(knownMatch, meta) && knownMatch.platform === "wy"
        && !(platform === "wy" && String(knownMatch.id) === String(id))) {
        const result = await raceGroup(builtins, knownMatch.platform, knownMatch.id, knownMatch.extra || {}, signal);
        if (result.ok) return { ...result, fallbackFrom: platform, fallbackPlatform: "wy", match: knownMatch };
        if (signal.aborted) return { ok: false };
        // A removed or changed catalog entry gets a fresh, validated search.
        try { matchStore.delete(userId, matchKey); } catch (_) {}
        errors.push(...(result.errors || []));
      }
      // Respect disabled and already-failed providers during cross-platform fallback.
      if (!builtins.some(src => src.id === GD_SOURCE_ID)) return { ok: false, errors: [] };
      const queries = buildFallbackQueries(req.query.name, req.query.artists || req.query.artist).reverse();
      const tried = new Set(platform === "wy" ? [id] : []);
      for (const query of queries) {
        if (signal.aborted) break;
        try {
          const found = await withPlaybackBudget(attemptSignal => gdSearch("wy", query, 1, 5, attemptSignal), SOURCE_ATTEMPT_MS, signal);
          const hits = (found.items || []).filter(it => isLikelySameSong(it, meta) && !tried.has(it.id)).slice(0, 2);
          for (const hit of hits) {
            tried.add(hit.id);
            const result = await raceGroup(builtins, "wy", hit.id, hit.extra || {}, signal);
            if (result.ok) return { ...result, fallbackFrom: platform, fallbackPlatform: "wy", match: hit };
            errors.push(...(result.errors || []));
          }
        } catch (e) {
          errors.push("fallback wy: " + (e.message || e));
          if (signal.aborted || e.name === "TimeoutError" || ["RATE_LIMIT", "UNAVAILABLE"].includes(e.code)) break;
        }
      }
      return { ok: false, errors: [] };
    };

    const resolutionKey = JSON.stringify([cacheKey, [...excluded].sort(), preferredId, allowFallback, skipCache,
      req.query.name, req.query.artists || req.query.artist, extra0, ordered.map(src => [src.id, src.updatedAt || src.createdAt])]);
    let shared = playbackRequests.get(resolutionKey);
    if (!shared || shared.controller.signal.aborted) {
      shared = { controller: new AbortController(), clients: 0, done: false };
      const directAvailable = ordered.some(src => qualities.some(q => sourceCan(src, platform, q)));
      const jobs = directAvailable ? [signal => raceGroup(ordered, platform, id, extra0, signal)] : [];
      if (allowFallback && (knownMatch || builtins.some(src => src.id === GD_SOURCE_ID))) jobs.push(async signal => {
        if (directAvailable && !knownMatch) await sleepAbortable(FALLBACK_DELAY_MS, signal);
        if (signal.aborted) return { ok: false };
        return tryFallback(signal);
      });
      const entry = shared;
      entry.promise = raceFirstOk(jobs, { signal: entry.controller.signal }).then(result => {
        if (result.ok && result.url) {
          const stored = urlCacheSet(cacheKey, {
            url: result.url, quality: result.quality, sourceId: result.sourceId, sourceName: result.sourceName,
            fallbackFrom: result.fallbackFrom || "", fallbackPlatform: result.fallbackPlatform || "",
          });
          result.expiresAt = stored.expiresAt;
        }
        if (result.ok && result.match) {
          try { matchStore.set(userId, matchKey, result.match); } catch (_) {}
        }
        return result;
      }).finally(() => {
        entry.done = true;
        for (const h of acquiredProbes) h.releaseProbe();
        if (playbackRequests.get(resolutionKey) === entry) playbackRequests.delete(resolutionKey);
      });
      playbackRequests.set(resolutionKey, entry);
    } else {
      for (const h of acquiredProbes) h.releaseProbe();
    }
    shared.clients++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      shared.clients--;
      if (!shared.clients && !shared.done) shared.controller.abort(new DOMException("No playback listeners", "AbortError"));
    };
    const closed = () => { if (!res.writableFinished) release(); };
    req.once?.("aborted", release);
    res.once?.("close", closed);
    let raced;
    try { raced = await shared.promise; }
    finally {
      req.off?.("aborted", release);
      res.off?.("close", closed);
      release();
    }
    if (req.aborted || res.destroyed) return;
    if (raced.ok && raced.url) {
      const ticket = createTicket(raced.url, platformReferer(raced.fallbackPlatform || platform), cacheKey);
      return res.json({
        ok: true,
        url: raced.url,
        proxy: `/api/music/stream/${ticket}`,
        quality: raced.quality,
        sourceId: raced.sourceId,
        sourceName: raced.sourceName,
        fallbackFrom: raced.fallbackFrom || "",
        expiresAt: raced.expiresAt || (Date.now() + URL_CACHE_TTL_MS),
      });
    }
    if (Array.isArray(raced.errors)) errors.push(...raced.errors);

    const alert = ordered
      .map((s) => runtimeCache.get(`${userId}:${s.id}`)?.updateAlert || s.updateAlert)
      .find((a) => a && a.log);
    const useful = errors.map((e) => String(e || "")).filter((e) => e && !/版本过低|请下载最新/.test(e));
    const failPayload = {
      error: useful[0] || "内置音源未能解析出可播放地址。该曲可能是 VIP，或当前平台没有直链。",
      detail: errors.slice(0, 6),
      updateAlert: alert || null,
    };
    // 严禁缓存 canceled/aborted 请求
    if (!raced.canceled && !shared.controller.signal.aborted) {
      negativeUrlCacheSet(negKey, failPayload);
    }
    return res.status(502).json({
      ok: false,
      code: "resolve_failed",
      ...failPayload,
    });
  });

  app.get("/api/music/lyric/sources", auth, (req, res) => {
    const channels = lyricChannels(dataDir, req.user.userId, lyricMetadata(req.query), isSafeHttpUrl);
    return res.json({ ok: true, items: [
      { id: "auto", name: "自动选择" }, ...channels.map(({ id, name }) => ({ id, name })),
    ] });
  });

  app.get("/api/music/lyric", auth, async (req, res) => {
    const meta = lyricMetadata(req.query);
    if ((!meta.platform || !meta.id) && !meta.name.trim()) {
      return res.status(400).json({ ok: false, error: "missing track name or platform/id" });
    }
    const userId = req.user.userId;
    const trackKey = lyricTrackKey(meta);
    const channelId = String(req.query.lyricSourceId || "auto");
    const fresh = req.query.fresh === "1";
    try {
      const saved = !fresh && lyricStore?.get(userId, trackKey, channelId);
      if (saved?.lrc) {
        return res.json({
          ok: true,
          tlyric: "",
          romalrc: "",
          ...saved,
          cached: true,
        });
      }
      const channels = lyricChannels(dataDir, userId, meta, isSafeHttpUrl)
        .filter(channel => channelId === "auto" || channel.id === channelId);
      if (!channels.length) return res.status(400).json({ ok: false, error: "该歌词渠道当前不可用" });
      const requestKey = `${userId}:${trackKey}:${channelId}:${fresh}`;
      let shared = lyricRequests.get(requestKey);
      if (!shared || shared.controller.signal.aborted) {
        shared = { controller: new AbortController(), clients: 0, done: false };
        const entry = shared;
        entry.promise = (async () => {
          const sig = entry.controller.signal;
          const settled = await Promise.allSettled(channels.map(async channel => {
            if (sig.aborted) throw sig.reason || new DOMException("Aborted", "AbortError");
            const cached = !fresh && lyricStore?.get(userId, trackKey, channel.id);
            if (cached?.lrc) return { tlyric: "", romalrc: "", ...cached, cached: true };
            const raw = await channel.run(sig);
            const parts = typeof raw === "string" ? { lrc: raw, tlyric: "", romalrc: "" } : normalizeLyricParts(raw);
            if (!parts.lrc?.trim()) return null;
            const version = {
              lrc: parts.lrc,
              tlyric: parts.tlyric || "",
              romalrc: parts.romalrc || "",
              sourceId: channel.id,
              sourceName: channel.name,
              fetchedAt: Date.now(),
            };
            lyricStore?.set(userId, trackKey, channel.id, version);
            return { ...version, cached: false };
          }));
          if (sig.aborted) return { lrc: "", tlyric: "", romalrc: "", sourceId: channelId, cached: false, canceled: true };
          const best = settled.filter(result => result.status === "fulfilled" && result.value)
            .map(result => result.value).sort((a, b) => lyricScore(b) - lyricScore(a))[0];
          if (best) {
            const { cached, ...version } = best;
            lyricStore?.set(userId, trackKey, channelId, version);
            return best;
          }
          if (settled.every(result => result.status === "rejected")) throw new Error("歌词渠道请求失败，请稍后重试");
          return { lrc: "", tlyric: "", romalrc: "", sourceId: channelId, cached: false };
        })().finally(() => {
          entry.done = true;
          if (lyricRequests.get(requestKey) === entry) lyricRequests.delete(requestKey);
        });
        entry.promise.catch(() => {});
        lyricRequests.set(requestKey, entry);
      }
      shared.clients++;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        shared.clients--;
        if (!shared.clients && !shared.done) shared.controller.abort(new DOMException("No lyric listeners", "AbortError"));
      };
      const closed = () => { if (!res.writableFinished) release(); };
      req.once?.("aborted", release);
      res.once?.("close", closed);
      let out;
      try { out = await shared.promise; }
      finally {
        req.off?.("aborted", release);
        res.off?.("close", closed);
        release();
      }
      if (req.aborted || res.destroyed) return;
      return res.json({ ok: true, ...out });
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      return res.status(502).json({ ok: false, error: error.message || "获取歌词失败" });
    }
  });

  const streamHandler = async (req, res) => {
    const t = takeTicket(req.params.ticket);
    if (!t) return res.status(410).type("text/plain").send("expired");
    if (!(await isSafeHttpUrl(t.url))) return res.status(400).end();

    const isHead = String(req.method || "GET").toUpperCase() === "HEAD";
    const headers = sanitizeRequestHeaders(t.referer ? { referer: t.referer } : null, {
      "user-agent": UA,
      accept: "*/*",
    });

    const rawRange = req.headers?.range ? String(req.headers.range).trim() : "";
    if (rawRange) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(rawRange);
      if (!m || (!m[1] && !m[2]) || (m[1] && m[2] && Number(m[1]) > Number(m[2]))) {
        return res.status(416).type("text/plain").send("invalid range");
      }
      headers.set("range", rawRange);
    }

    const controller = new AbortController();
    const cancel = () => controller.abort(new DOMException("Client closed", "AbortError"));
    res.once?.("close", cancel);
    let ttfbTimer = setTimeout(() => {
      const err = new Error("音频上游响应超时");
      err.name = "TimeoutError";
      controller.abort(err);
    }, STREAM_TTFB_TIMEOUT_MS);
    try { ttfbTimer.unref?.(); } catch (_) {}

    let up = null;
    let reader = null;
    let idleTimer = null;
    let streamFinished = false;
    const clearIdle = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const armIdle = () => {
      clearIdle();
      idleTimer = setTimeout(() => {
        const err = new Error("音频流空闲超时");
        err.name = "TimeoutError";
        controller.abort(err);
      }, STREAM_IDLE_TIMEOUT_MS);
      try { idleTimer.unref?.(); } catch (_) {}
    };

    try {
      up = await fetchWithSafeRedirects(
        t.url,
        { method: isHead ? "HEAD" : "GET", headers, signal: controller.signal },
        isSafeHttpUrl,
        { maxRedirects: 5 },
      );
      clearTimeout(ttfbTimer);
      ttfbTimer = null;

      if (!up.ok && up.status !== 206) {
        if (up.body) await up.body.cancel().catch(() => {});
        if (!res.headersSent) res.status(up.status || 502).type("text/plain").send("upstream " + up.status);
        else res.end();
        return;
      }

      const upCtRaw = up.headers.get("content-type") || "";
      const upCt = upCtRaw.split(";")[0].trim().toLowerCase();
      if ((up.status === 200 || up.status === 206) && (NON_AUDIO_CT_RE.test(upCt) || NON_AUDIO_APP_RE.test(upCt))) {
        if (up.body) await up.body.cancel().catch(() => {});
        urlCacheEvict(t.cacheKey, t.url);
        if (!res.headersSent) res.status(502).type("text/plain").send("non-audio upstream: " + upCt);
        else res.end();
        return;
      }

      res.status(up.status);
      const pass = ["content-type", "content-length", "content-range", "accept-ranges"];
      pass.forEach((k) => {
        const v = up.headers.get(k);
        if (v) res.setHeader(k, v);
      });
      if (!upCt || upCt === "application/octet-stream") {
        res.setHeader("content-type", contentTypeFromUrl(t.url));
      }
      res.setHeader("cache-control", "private, max-age=60");
      res.setHeader("x-accel-buffering", "no");

      if (isHead || !up.body) {
        if (up.body) await up.body.cancel().catch(() => {});
        return res.end();
      }

      reader = up.body.getReader();
      while (true) {
        armIdle();
        const { done, value } = await reader.read();
        clearIdle();
        if (done) {
          streamFinished = true;
          break;
        }
        if (controller.signal.aborted || res.destroyed) break;
        const ok = res.write(Buffer.from(value));
        if (!ok) await once(res, "drain", { signal: controller.signal });
      }
      if (!res.destroyed) res.end();
    } catch (e) {
      const isTimeout = e?.name === "TimeoutError" || controller.signal.reason?.name === "TimeoutError";
      if (controller.signal.aborted || res.destroyed) {
        if (isTimeout && !res.destroyed) {
          if (!res.headersSent) res.status(504).type("text/plain").send("upstream timeout");
          else res.end();
        }
        return;
      }
      if (!res.headersSent) res.status(502).json({ error: String(e.message || e) });
      else res.end();
    } finally {
      if (ttfbTimer) clearTimeout(ttfbTimer);
      clearIdle();
      if (reader) {
        if (!streamFinished) await reader.cancel().catch(() => {});
        try { reader.releaseLock(); } catch (_) {}
      } else if (up?.body && !streamFinished) {
        await up.body.cancel().catch(() => {});
      }
      res.off?.("close", cancel);
    }
  };
  app.get("/api/music/stream/:ticket", streamHandler);
  if (typeof app.head === "function") app.head("/api/music/stream/:ticket", streamHandler);

  app.post("/api/music/playlist/parse", auth, (req, res) => {
    try {
      let text = String(req.body?.text || "");
      const filename = String(req.body?.filename || "playlist.m3u");
      if (req.body?.base64) {
        const buf = Buffer.from(String(req.body.base64), "base64");
        text = decodePlaylistBuffer(buf);
      }
      if (!text.trim()) return res.status(400).json({ ok: false, error: "空播放列表" });
      const parsed = parsePlaylist(text, filename);
      return res.json({ ok: true, ...parsed });
    } catch (e) {
      return res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  });
}
