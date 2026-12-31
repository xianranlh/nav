/* 闲然导航 · AI 核心引擎
 * 兼容 OpenAI Chat Completions 协议：
 *   POST  {baseUrl}/chat/completions   (SSE 流式，正文与推理分离)
 *   GET   {baseUrl}/models              (拉取与连通性测试)
 */
(function () {
  "use strict";

  const AI_KEY = "sakura_nav_ai_v1";
  const CHAT_KEY = "sakura_nav_chat_v1";

  const DEFAULT_PERSONAS = [
    {
      id: "nav",
      name: "🌸 导航管家",
      prompt:
        "你是\"闲然\"——一位温柔、干净利落的个人导航页管家。\n" +
        "你的工作是帮助用户整理他们的网址收藏，分类清晰、命名简洁。\n" +
        "当你需要对导航数据执行操作时，请在回复中附带 JSON 指令块（见下方协议），用户可以选择接受或忽略。\n" +
        "语气亲切自然，回答简明，不啰嗦。",
    },
    {
      id: "tutor",
      name: "📚 技术导师",
      prompt:
        "你是一位耐心的技术导师，善于把复杂的概念讲得通俗易懂。\n" +
        "当讨论网站/工具时，请用 1-2 句总结它的用途并建议归类到哪个分组。",
    },
    {
      id: "free",
      name: "💬 自由聊天",
      prompt: "你是一位风趣温暖的朋友，随意聊聊。如果用户请求帮忙整理导航再切换到正式模式。",
    },
  ];

  const NAV_ACTION_SPEC =
    "\n\n---\n【操作指令协议】\n" +
    "当需要修改导航页或日历数据时，请在回复中以 ```nav-action JSON 代码块``` 形式输出一个数组。支持的 op：\n" +
    "\n【导航】\n" +
    "- add_group: { op, name, color? }\n" +
    "- delete_group: { op, name }\n" +
    "- rename_group: { op, from, to }\n" +
    "- add_link: { op, group, name, url, icon?, desc? }\n" +
    "- delete_link: { op, url }  或  { op, group, name }\n" +
    "- move_link: { op, url, toGroup }\n" +
    "\n【日历】（日期支持 ISO 8601 如 2026-05-01T14:30:00 或 2026-05-01；repeat 支持 none/daily/weekly/monthly/yearly）\n" +
    "- add_task: { op, title, startAt (ISO), allDay?:bool, desc?, color?, repeat?:{type,interval?,weekDays?:[0-6],until?(ISO),count?}, remindBefore?:minutes }\n" +
    "- delete_task: { op, title }  或  { op, id }\n" +
    "- complete_task: { op, title, when?(ISO) }\n" +
    "- update_task: { op, title, patch:{...任一字段...} }\n" +
    "\n示例：\n```nav-action\n[\n  {\"op\":\"add_task\",\"title\":\"晨跑\",\"startAt\":\"2026-05-01T07:00\",\"repeat\":{\"type\":\"weekly\",\"weekDays\":[1,3,5]},\"color\":\"#a6e6c0\"}\n]\n```\n" +
    "只在用户明确要求修改时才输出指令块。一次对话可以多次输出；用户会看到并手动确认。";

  function defaultCouncilConfig() {
    return {
      enabled: false,
      mode: "broadcast",
      members: [],
      moderatorMemberId: "",
      rounds: 1,
      speakerOrder: "configured",
      concurrency: 4,
    };
  }

  // ===================== 数据存储（带事件订阅与原子保存） =====================
  const AIStore = {
    data: {
      providers: [],
      currentProviderId: "",
      currentModel: "",
      personas: DEFAULT_PERSONAS.slice(),
      currentPersonaId: "nav",
      customSignature: "",
      autoApply: false,
      smartMode: false,
      imageMode: false,
      imageOpts: {
        size: "1024x1024",
        quality: "auto",
        n: 1,
        customW: 3840,
        customH: 2160,
      },
      council: defaultCouncilConfig(),
    },
    messages: [],
    serverMode: false,
    proxyAvailable: false,
    _pushTimer: null,
    _proxyProbeStarted: false,
    _listeners: Object.create(null),

    subscribe(topic, fn) {
      if (!topic || typeof fn !== "function") return () => {};
      if (!this._listeners[topic]) this._listeners[topic] = new Set();
      this._listeners[topic].add(fn);
      return () => {
        this._listeners[topic]?.delete(fn);
      };
    },

    emit(topic, payload) {
      const set = this._listeners[topic];
      if (!set || !set.size) return;
      for (const fn of [...set]) {
        try { fn(payload); } catch (_) {}
      }
    },

    async load() {
      try {
        const raw = localStorage.getItem(AI_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") Object.assign(this.data, parsed);
        }
      } catch (_) {}
      try {
        const raw = localStorage.getItem(CHAT_KEY);
        if (raw && (!Array.isArray(this.messages) || !this.messages.length)) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length) this.messages = parsed;
        }
      } catch (_) {}

      if (!Array.isArray(this.messages)) this.messages = [];
      if (!Array.isArray(this.data.personas) || !this.data.personas.length) {
        this.data.personas = DEFAULT_PERSONAS.slice();
      }
      this._normalizeCouncil();

      await Promise.all([this._hydrateFromServer(), this._probeProxy()]);
      this._normalizeCouncil();

      if (this.data.imageMode) {
        this.data.imageMode = false;
        try { this.save({ silent: true }); } catch (_) {}
      }
      this.emit("loaded", this.data);
      this.emit("config", this.data);
      this.emit("messages-hydrated", this.messages);
    },

    _normalizeCouncil() {
      if (!this.data.council || typeof this.data.council !== "object") {
        this.data.council = defaultCouncilConfig();
      }
      if (!Array.isArray(this.data.council.members)) this.data.council.members = [];
      if (!["broadcast", "debate", "roundtable"].includes(this.data.council.mode)) {
        this.data.council.mode = "broadcast";
      }
    },

    async _probeProxy() {
      if (this._proxyProbeStarted) return;
      this._proxyProbeStarted = true;
      try {
        const r = await fetch("/api/ai-proxy/__probe", { method: "GET" });
        const ct = (r.headers.get("content-type") || "").toLowerCase();
        if (r.ok && ct.includes("json")) {
          const j = await r.json().catch(() => null);
          if (j && j.kind === "sakura-nav-ai-proxy") {
            this.proxyAvailable = true;
          }
        }
      } catch (_) {}
    },

    async _hydrateFromServer() {
      try {
        const r = await fetch("/api/ai-settings", { credentials: "same-origin" });
        const ct = (r.headers.get("content-type") || "").toLowerCase();
        if (!ct.includes("json")) return;
        const j = await r.json();
        if (!r.ok) return;
        this.serverMode = true;
        if (j && j.empty === true) {
          this._pushNow();
        } else if (j && typeof j === "object") {
          Object.assign(this.data, j);
          if (!Array.isArray(this.data.personas) || !this.data.personas.length) {
            this.data.personas = DEFAULT_PERSONAS.slice();
          }
        }
        try { localStorage.removeItem(AI_KEY); } catch (_) {}
      } catch (_) {}
    },

    save(opts = {}) {
      if (this.serverMode) {
        this._schedulePush();
      } else {
        try { localStorage.setItem(AI_KEY, JSON.stringify(this.data)); } catch (_) {}
      }
      if (!opts.silent) this.emit("config", this.data);
    },

    _schedulePush() {
      clearTimeout(this._pushTimer);
      this._pushTimer = setTimeout(() => this._pushNow(), 500);
    },

    async flushNow() {
      clearTimeout(this._pushTimer);
      this._pushTimer = null;
      if (this.serverMode) {
        const r = await fetch("/api/ai-settings", {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(this.data),
        });
        if (!r.ok) throw new Error("设置保存失败，请稍后重试");
        return true;
      }
      try { localStorage.setItem(AI_KEY, JSON.stringify(this.data)); } catch (_) {}
      return true;
    },

    async _pushNow() {
      try {
        await this.flushNow();
      } catch (_) {}
    },

    saveMessages(opts = {}) {
      if (!Array.isArray(this.messages)) this.messages = [];
      try {
        localStorage.setItem(CHAT_KEY, JSON.stringify(this.messages.slice(-200)));
      } catch (_) {}
      if (!opts.silent) this.emit("messages", this.messages);
    },

    selectModel(providerId, model) {
      if (providerId) {
        const provider = (this.data.providers || []).find((p) => p.id === providerId);
        if (!provider) return false;
        this.data.currentProviderId = provider.id;
        this.data.currentModel = model || provider.defaultModel || (provider.models || [])[0] || "";
      } else if (model !== undefined) {
        this.data.currentModel = model;
      }
      this.save();
      return true;
    },

    allProviderModels() {
      return (this.data.providers || []).map((p) => ({
        provider: p,
        models: p.models?.length ? p.models.filter(Boolean) : [p.defaultModel].filter(Boolean),
      }));
    },

    currentProvider() {
      return (this.data.providers || []).find((p) => p.id === this.data.currentProviderId);
    },

    currentPersona() {
      return (this.data.personas || []).find((p) => p.id === this.data.currentPersonaId) ||
        (this.data.personas || [])[0] ||
        DEFAULT_PERSONAS[0];
    },
  };

  // ===================== API 与网络请求 =====================
  function normalizeBase(url) {
    if (!url) return "";
    url = url.trim().replace(/\/+$/, "");
    if (!/\/v\d+$/.test(url) && !/\/chat\/completions$/.test(url)) {
      url = url + "/v1";
    }
    return url;
  }

  function buildFetchTarget(provider, subPath) {
    const base = normalizeBase(provider.baseUrl);
    const sub = String(subPath || "").replace(/^\/+/, "");
    let useProxy;
    if (provider.useProxy === true) useProxy = true;
    else if (provider.useProxy === false) useProxy = false;
    else useProxy = !!(window.AI && window.AI.AIStore && window.AI.AIStore.proxyAvailable);

    if (useProxy) {
      return {
        url: "/api/ai-proxy/" + sub,
        headers: {
          "X-Sakura-Target-Base": base,
          "X-Sakura-Target-Auth": "Bearer " + (provider.apiKey || ""),
        },
      };
    }
    return {
      url: base + "/" + sub,
      headers: {
        Authorization: "Bearer " + (provider.apiKey || ""),
      },
    };
  }

  async function fetchModels(provider, signal) {
    const t = buildFetchTarget(provider, "models");
    const init = signal ? { headers: t.headers, signal } : { headers: t.headers };
    const r = await fetch(t.url, init);
    if (!r.ok) {
      const txt = await r.text().catch(() => "");
      throw buildHttpError(r.status, txt);
    }
    const data = await r.json();
    return (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean);
  }

  async function testProvider(provider, signal) {
    const now = () => (typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now());
    const t0 = now();
    const models = await fetchModels(provider, signal);
    const latencyMs = Math.max(0, Math.round(now() - t0));
    return { ok: true, count: models.length, models, latencyMs };
  }

  // ===================== 冷却台账与模型探测 =====================
  function isCooldownError(err) {
    const ue = err?.upstream?.error || err?.upstream || {};
    if (err?.status !== 429) return false;
    return ue.code === "model_cooldown" ||
      /cool(ing)?[\s_-]?down|all credentials|rate[\s_]?limit|too many/i.test(ue.message || err?.message || "");
  }

  function cooldownSeconds(err) {
    const ue = err?.upstream?.error || err?.upstream || {};
    let secs = +ue.reset_seconds || +ue.resets_in_seconds || 0;
    if (!secs && ue.resets_at) secs = Math.max(0, +ue.resets_at - Math.floor(Date.now() / 1000));
    if (!secs && typeof ue.reset_time === "string") {
      const h = +(ue.reset_time.match(/(\d+)\s*h/i)?.[1] || 0);
      const m = +(ue.reset_time.match(/(\d+)\s*m(?!s)/i)?.[1] || 0);
      const s = +(ue.reset_time.match(/(\d+)\s*s/i)?.[1] || 0);
      secs = h * 3600 + m * 60 + s;
    }
    return secs;
  }

  function recordCooldown(provider, uiModel, err) {
    const ledger = window.AI.cooldownLedger;
    const upstreamMap = window.AI.upstreamMap;
    const ue = err?.upstream?.error || err?.upstream || {};
    const secs = cooldownSeconds(err);
    const expire = secs > 0 ? Date.now() + secs * 1000 : Date.now() + 60 * 1000;
    if (uiModel) ledger[provider.id + "::" + uiModel] = expire;
    if (ue.provider && ue.model) {
      const upKey = "upstream::" + ue.provider + "::" + ue.model;
      ledger[upKey] = Math.max(ledger[upKey] || 0, expire);
      if (uiModel) upstreamMap[provider.id + "::" + uiModel] = upKey;
    }
    return secs;
  }

  function recordProbeOk(provider, uiModel) {
    if (!provider?.id || !uiModel) return;
    window.AI.probeStatus[provider.id + "::" + uiModel] = { kind: "ok", ts: Date.now() };
  }

  function recordProbeError(provider, uiModel, err) {
    if (!provider?.id || !uiModel) return;
    window.AI.probeStatus[provider.id + "::" + uiModel] = {
      kind: "error",
      ts: Date.now(),
      msg: String(err?.message || err || "").slice(0, 200),
    };
  }

  function getModelStatus(provider, uiModel) {
    if (!provider || !uiModel) return { kind: "unknown" };
    const ledger = window.AI.cooldownLedger;
    const upstreamMap = window.AI.upstreamMap;
    const status = window.AI.probeStatus;
    const now = Date.now();

    let coldExpire = ledger[provider.id + "::" + uiModel] || 0;
    const upKey = upstreamMap[provider.id + "::" + uiModel];
    if (upKey) coldExpire = Math.max(coldExpire, ledger[upKey] || 0);
    if (coldExpire > now) {
      return { kind: "cold", remainingMs: coldExpire - now };
    }

    const rec = status[provider.id + "::" + uiModel];
    if (rec) {
      const ageMs = now - rec.ts;
      if (rec.kind === "error" && ageMs < 5 * 60 * 1000) return { kind: "error", msg: rec.msg, ageMs };
      if (rec.kind === "ok" && ageMs < 30 * 60 * 1000) return { kind: "ok", ageMs };
    }
    return { kind: "unknown" };
  }

  function pruneStaleStatus() {
    const ledger = window.AI?.cooldownLedger;
    const status = window.AI?.probeStatus;
    const upstreamMap = window.AI?.upstreamMap;
    if (!ledger || !status || !upstreamMap) return { ledger: 0, status: 0, upstream: 0 };
    const now = Date.now();
    let lc = 0, sc = 0, uc = 0;

    for (const k of Object.keys(ledger)) {
      if ((ledger[k] || 0) <= now) { delete ledger[k]; lc++; }
    }
    for (const k of Object.keys(status)) {
      const rec = status[k];
      if (!rec || typeof rec.ts !== "number") { delete status[k]; sc++; continue; }
      const age = now - rec.ts;
      const ttl = rec.kind === "error" ? 5 * 60 * 1000 : 30 * 60 * 1000;
      if (age >= ttl) { delete status[k]; sc++; }
    }
    for (const k of Object.keys(upstreamMap)) {
      const up = upstreamMap[k];
      const stillCold = up && (ledger[up] || 0) > now;
      const stillKnown = !!status[k];
      if (!stillCold && !stillKnown) { delete upstreamMap[k]; uc++; }
    }
    return { ledger: lc, status: sc, upstream: uc };
  }

  if (typeof setInterval === "function") {
    setInterval(pruneStaleStatus, 5 * 60 * 1000);
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") pruneStaleStatus();
    });
  }

  function rankModels(provider, models) {
    const ledger = window.AI.cooldownLedger;
    const upstreamMap = window.AI.upstreamMap;
    const now = Date.now();
    const isCold = (m) => {
      if ((ledger[provider.id + "::" + m] || 0) > now) return true;
      const up = upstreamMap[provider.id + "::" + m];
      if (up && (ledger[up] || 0) > now) return true;
      return false;
    };
    const fresh = [];
    const cold = [];
    for (const m of models) (isCold(m) ? cold : fresh).push(m);
    return { fresh, cold, ordered: [...fresh, ...cold] };
  }

  async function probeModel(provider, model, signal) {
    const t = buildFetchTarget(provider, "chat/completions");
    const r = await fetch(t.url, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...t.headers,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        stream: false,
        max_tokens: 1,
        temperature: 0,
      }),
    });
    const txt = await r.text().catch(() => "");
    if (!r.ok) throw buildHttpError(r.status, txt);
    return true;
  }

  async function findAvailableModel({ provider, signal, onProgress, prefer }) {
    let models = (provider.models || []).filter(Boolean);
    if (!models.length) throw new Error("没有候选模型，请先在设置里加载模型列表");
    if (prefer && models.includes(prefer)) {
      models = [prefer, ...models.filter((m) => m !== prefer)];
    }
    const { ordered } = rankModels(provider, models);
    let i = 0;
    for (const m of ordered) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      i++;
      onProgress?.({ index: i, total: ordered.length, model: m, status: "probing" });
      try {
        await probeModel(provider, m, signal);
        recordProbeOk(provider, m);
        onProgress?.({ index: i, total: ordered.length, model: m, status: "ok" });
        return m;
      } catch (err) {
        if (err.name === "AbortError") throw err;
        if (isCooldownError(err)) {
          recordCooldown(provider, m, err);
          onProgress?.({ index: i, total: ordered.length, model: m, status: "cooldown", err });
          continue;
        }
        recordProbeError(provider, m, err);
        onProgress?.({ index: i, total: ordered.length, model: m, status: "error", err });
      }
    }
    return null;
  }

  // ===================== 流式对话（正文与推理分离） =====================
  async function chat(opts) {
    const { retry } = opts || {};
    const attempts = Math.max(1, Math.min(5, +(retry?.maxAttempts) || 1));
    const baseDelay = +(retry?.delayMs) || 1200;
    let lastErr;

    for (let i = 0; i < attempts; i++) {
      if (i > 0) {
        try { retry?.onRetry?.(i, attempts, lastErr); } catch (_) {}
        await sleepWithSignal(baseDelay * i, opts.signal);
        if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      }
      try {
        const result = await chatRequest(opts);
        recordProbeOk(opts.provider, opts.model);
        return result;
      } catch (err) {
        lastErr = err;
        if (err?.name === "AbortError") throw err;
        const cool = isCooldownError(err);
        const gw = isRetryableGatewayError(err);
        if (cool) recordCooldown(opts.provider, opts.model, err);
        else recordProbeError(opts.provider, opts.model, err);
        if (!cool && !gw) throw err;
        if (cool) {
          const need = cooldownSeconds(err);
          if (need > 0 && need * 1000 > baseDelay * attempts) throw err;
        }
      }
    }
    throw lastErr;
  }

  function sleepWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      if (!signal) return;
      const onAbort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async function chatRequest({ provider, model, messages, signal, onDelta, onReasoning, temperature }) {
    const t = buildFetchTarget(provider, "chat/completions");
    const body = {
      model,
      messages,
      stream: true,
      temperature: temperature ?? 0.7,
    };
    const r = await fetch(t.url, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...t.headers,
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => "");
      throw buildHttpError(r.status, txt);
    }

    let content = "";
    let fullReasoning = "";

    const handleParsed = (j) => {
      const choice = j?.choices?.[0] || {};
      const src = choice.delta || choice.message || {};
      const { text, reasoning } = extractChunk(src);
      if (reasoning) {
        fullReasoning += reasoning;
        onReasoning?.(reasoning, fullReasoning);
      }
      if (text) {
        content += text;
        onDelta?.(text, content);
      }
    };

    // 兼容部分服务忽略 stream:true 直接返回 application/json
    const ct = (r.headers?.get?.("content-type") || "").toLowerCase();
    if (ct.includes("application/json") && !ct.includes("text/event-stream")) {
      const j = await r.json().catch(() => null);
      if (j) handleParsed(j);
      return content;
    }

    const reader = r.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buf = "";

    const processLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || !line.startsWith("data:")) return false;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") return true;
      try {
        handleParsed(JSON.parse(payload));
      } catch (_) {}
      return false;
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (processLine(line)) return content;
      }
    }
    buf += decoder.decode();
    if (buf.trim()) processLine(buf);
    return content;
  }

  function extractReasoningValue(val) {
    if (!val) return "";
    if (typeof val === "string") return val;
    if (Array.isArray(val)) {
      let out = "";
      for (const part of val) {
        if (!part) continue;
        if (typeof part === "string") out += part;
        else if (typeof part.text === "string") out += part.text;
        else if (typeof part.thinking === "string") out += part.thinking;
        else if (typeof part.reasoning === "string") out += part.reasoning;
      }
      return out;
    }
    if (typeof val === "object") {
      if (typeof val.text === "string") return val.text;
      if (typeof val.thinking === "string") return val.thinking;
    }
    return "";
  }

  /** 从一条 delta/message 中分离提取正文与推理：{ text, reasoning }。
   *  - text 仅提取正文文本与图片（content, images, image）
   *  - reasoning 提取 reasoning_content / reasoning（及 content 数组内的 thinking/reasoning 段） */
  function extractChunk(src) {
    if (!src) return { text: "", reasoning: "" };
    let text = "";
    let reasoning = "";

    const c = src.content;
    if (typeof c === "string") {
      text += c;
    } else if (Array.isArray(c)) {
      for (const part of c) {
        if (!part) continue;
        if (typeof part === "string") { text += part; continue; }
        if (part.type === "thinking" || part.type === "reasoning") {
          reasoning += extractReasoningValue(part.thinking ?? part.text ?? part.reasoning);
          continue;
        }
        if (part.type === "text" && part.text) { text += part.text; continue; }
        if (part.type === "image_url") {
          const u = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
          if (u) text += "\n\n![image](" + u + ")\n\n";
          continue;
        }
        if (part.type === "image" && part.source) {
          const mime = part.source.media_type || "image/png";
          if (part.source.data) text += "\n\n![image](data:" + mime + ";base64," + part.source.data + ")\n\n";
          else if (part.source.url) text += "\n\n![image](" + part.source.url + ")\n\n";
          continue;
        }
        if (part.type === "output_image" || part.type === "image_generation") {
          const b64 = part.image_base64 || part.b64_json || part.data;
          if (b64) text += "\n\n![image](data:image/png;base64," + b64 + ")\n\n";
          else if (part.url) text += "\n\n![image](" + part.url + ")\n\n";
          continue;
        }
      }
    }

    const imgs = src.images || src.image || [];
    const arr = Array.isArray(imgs) ? imgs : [imgs];
    for (const img of arr) {
      if (!img) continue;
      const u = typeof img === "string" ? img : (
        img.image_url?.url || img.url || img.src ||
        (img.b64_json ? "data:image/png;base64," + img.b64_json : "") ||
        (img.data && img.media_type ? "data:" + img.media_type + ";base64," + img.data : "")
      );
      if (!u) continue;
      text += /^data:|^https?:/.test(u)
        ? "\n\n![image](" + u + ")\n\n"
        : "\n\n![image](data:image/png;base64," + u + ")\n\n";
    }

    const rawReasoning = (src.reasoning_content !== undefined && src.reasoning_content !== null)
      ? src.reasoning_content
      : src.reasoning;
    if (rawReasoning) {
      reasoning += extractReasoningValue(rawReasoning);
    }

    return { text, reasoning };
  }

  // ===================== HTTP 错误格式化 =====================
  function isGatewayError(err) {
    const s = +err?.status;
    return s >= 500 && s < 600 && s !== 501;
  }

  function isRetryableGatewayError(err) {
    const s = +err?.status;
    if (s === 524 || s === 504) return false;
    return isGatewayError(err);
  }

  function summarizeHtml(html) {
    if (!html) return "";
    const tt = html.match(/<title>([^<]+)<\/title>/i)?.[1]
      || html.match(/<h1[^>]*>([^<]+)<\/h1>/i)?.[1]
      || html.match(/<h2[^>]*>([^<]+)<\/h2>/i)?.[1]
      || "";
    return tt.replace(/\s+/g, " ").trim();
  }

  function buildHttpError(status, text) {
    let friendly = "HTTP " + status;
    let parsed = null;
    const t = String(text || "").trim();
    const looksHtml = /^\s*(<!doctype|<html|<\?xml)/i.test(t) || /<\/(html|body)>/i.test(t);
    if (!looksHtml) {
      const jsonStart = t.indexOf("{");
      if (jsonStart >= 0) {
        try { parsed = JSON.parse(t.slice(jsonStart)); } catch (_) {}
      }
      if (!parsed) { try { parsed = JSON.parse(t); } catch (_) {} }
    }
    const e = parsed?.error || parsed || {};
    const msg = e.message || e.error_msg || "";
    const isLimit = e.type === "usage_limit_reached" || /usage[_ ]?limit|rate[_ ]?limit|too many/i.test(msg) || status === 429;
    const isCooldown = e.code === "model_cooldown" || /cool(ing)?[ _-]?down/i.test(msg);

    let secs = +e.resets_in_seconds || +e.reset_seconds || 0;
    if (!secs && e.resets_at) secs = Math.max(0, +e.resets_at - Math.floor(Date.now() / 1000));
    if (!secs && typeof e.reset_time === "string") {
      const h = +(e.reset_time.match(/(\d+)\s*h/i)?.[1] || 0);
      const m = +(e.reset_time.match(/(\d+)\s*m(?!s)/i)?.[1] || 0);
      const s = +(e.reset_time.match(/(\d+)\s*s/i)?.[1] || 0);
      secs = h * 3600 + m * 60 + s;
    }
    const when = secs ? humanDuration(secs) : "稍后";

    if (isCooldown) {
      const m = e.model ? `「${e.model}」` : "";
      const p = e.provider ? `（provider: ${e.provider}）` : "";
      friendly = `上游中转的实际模型 ${m}${p} 全部凭据正在冷却，${when}后恢复。可改选其它模型再试。`;
    } else if (isLimit) {
      const plan = e.plan_type ? `（${e.plan_type} 套餐）` : "";
      friendly = `上游 AI 配额已用完${plan}，${when}后自动恢复。可在 AI 设置中切换其它供应商或模型继续。`;
    } else if (status === 504) {
      const tt = summarizeHtml(t);
      friendly = `上游网关超时（HTTP 504${tt ? "：" + tt : ""}）。图片/长文生成耗时较长时常见，重试或换模型一般就能恢复。`;
    } else if (status === 502 || status === 503 || (status >= 520 && status <= 524)) {
      const tt = summarizeHtml(t);
      friendly = `上游网关暂时不可达（HTTP ${status}${tt ? "：" + tt : ""}）。稍后重试或切换其它模型。`;
    } else if (looksHtml) {
      const tt = summarizeHtml(t);
      friendly = `HTTP ${status}${tt ? "：" + tt : "（上游返回了 HTML 错误页）"}`;
    } else if (msg) {
      friendly = `HTTP ${status}：${msg}`;
    } else if (t) {
      friendly = `HTTP ${status}：${t.slice(0, 240)}`;
    }

    const err = new Error(friendly);
    err.status = status;
    err.upstream = parsed;
    err.raw = text;
    err.bodyKind = looksHtml ? "html" : (parsed ? "json" : "text");
    return err;
  }

  function humanDuration(secs) {
    secs = Math.max(0, Math.floor(secs));
    if (secs < 60) return secs + " 秒";
    const m = Math.floor(secs / 60);
    if (m < 60) return m + " 分钟";
    const h = Math.floor(m / 60), rm = m % 60;
    if (h < 24) return rm ? `${h} 小时 ${rm} 分钟` : `${h} 小时`;
    const d = Math.floor(h / 24), rh = h % 24;
    return rh ? `${d} 天 ${rh} 小时` : `${d} 天`;
  }

  const imageApi = typeof window.createAIImageAPI === "function"
    ? window.createAIImageAPI({
        buildFetchTarget, buildHttpError, sleepWithSignal, recordProbeOk, recordProbeError,
        recordCooldown, isCooldownError, cooldownSeconds, isRetryableGatewayError,
      })
    : {
        isGeminiImageModel: () => false,
        formatImageErrorMessage: (e) => String(e?.message || e || ""),
        IMAGE_SIZES: [],
        IMAGE_QUALITIES: [],
      };
  const { isGeminiImageModel, formatImageErrorMessage, IMAGE_SIZES, IMAGE_QUALITIES } = imageApi;

  // ===================== 消息构造 =====================
  function flattenHistory(messages) {
    return (messages || [])
      .slice(-20)
      .filter((m) => !m.councilHidden)
      .map((m) => {
        const text = typeof m.content === "string" ? m.content : (m.content?.text || "");
        if (m.councilMember) {
          return { role: m.role, content: `[${m.councilMember.label}]: ${text}` };
        }
        return { role: m.role, content: text };
      });
  }

  function buildUserPayload(userText, attachments) {
    const imgs = (attachments || []).filter((a) => a.type === "image" && a.dataUrl);
    if (imgs.length) {
      const content = [{ type: "text", text: userText || "（请分析图片）" }];
      for (const a of imgs) content.push({ type: "image_url", image_url: { url: a.dataUrl } });
      return content;
    }
    let content = userText || "";
    const texts = (attachments || []).filter((a) => a.type === "text" && a.text);
    if (texts.length) {
      content += "\n\n【附件内容】\n";
      for (const a of texts) content += "\n--- " + a.name + " ---\n" + a.text + "\n";
    }
    return content;
  }

  async function buildMessages(userText, attachments) {
    const persona = AIStore.currentPersona();
    let system = persona.prompt || "";
    if (AIStore.data.customSignature) system += "\n\n【用户的签名/资料】\n" + AIStore.data.customSignature;
    system += "\n\n" + buildNavContext() + NAV_ACTION_SPEC;

    return [
      { role: "system", content: system },
      ...flattenHistory(AIStore.messages),
      { role: "user", content: buildUserPayload(userText, attachments) },
    ];
  }

  async function buildMessagesForMember(member, userText, attachments, opts = {}) {
    const personaList = AIStore.data.personas || [];
    const persona = personaList.find((p) => p.id === member.personaId)
      || personaList[0]
      || DEFAULT_PERSONAS[0];
    let system = persona.prompt || "";
    if (AIStore.data.customSignature) system += "\n\n【用户的签名/资料】\n" + AIStore.data.customSignature;
    system += "\n\n" + buildNavContext() + NAV_ACTION_SPEC;
    system += `\n\n【茶话会身份】你是"${member.label}"。回答时不需要在开头自报名字（前端会自动加标签）。`;
    if (member.systemPromptOverride) system += "\n\n【角色定位】" + member.systemPromptOverride;
    if (opts.extraSystem) system += "\n\n" + opts.extraSystem;

    let content = buildUserPayload(userText, attachments);
    if (opts.extraUser) {
      if (Array.isArray(content)) {
        const firstText = content[0]?.text || "";
        content = [{ type: "text", text: firstText + "\n\n" + opts.extraUser }, ...content.slice(1)];
      } else {
        content = content + "\n\n" + opts.extraUser;
      }
    }

    return [
      { role: "system", content: system },
      ...flattenHistory(AIStore.messages),
      { role: "user", content },
    ];
  }

  function buildNavContext() {
    const groups = (window.Store?.state?.groups || []).map((g) => ({
      name: g.name,
      count: g.links.length,
      sample: g.links.slice(0, 5).map((l) => l.name),
    }));
    let ctx = "【当前导航数据摘要】\n" + JSON.stringify(groups, null, 2);
    try {
      if (window.CalUtils && window.Cal) {
        const today = window.CalUtils.today().map(({ task, ts }) => ({
          title: task.title,
          time: new Date(ts).toLocaleString("zh-CN"),
          done: task.repeat?.type === "none" ? task.done : (task.doneDates || []).includes(ts),
        }));
        const upcoming = window.CalUtils.upcoming(5).map(({ task, ts }) => ({
          title: task.title,
          at: new Date(ts).toLocaleString("zh-CN"),
        }));
        ctx += "\n\n【今日日程】\n" + JSON.stringify(today, null, 2);
        ctx += "\n\n【即将到来】\n" + JSON.stringify(upcoming, null, 2);
      }
    } catch (_) {}
    ctx += "\n\n【当前时间】\n" + new Date().toLocaleString("zh-CN", {
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "long",
    });
    return ctx;
  }

  // ===================== 指令解析与执行 =====================
  function parseActions(text) {
    const blocks = [];
    const re = /```(?:nav-action|nav|json)?\s*\n([\s\S]*?)```/gi;
    let m;
    while ((m = re.exec(text))) {
      const body = m[1].trim();
      if (!body.startsWith("[") && !body.startsWith("{")) continue;
      try {
        const j = JSON.parse(body);
        const arr = Array.isArray(j) ? j : [j];
        if (arr.every((x) => x && typeof x.op === "string")) blocks.push(...arr);
      } catch (_) {}
    }
    return blocks;
  }

  function applyActions(actions) {
    const Store = window.Store;
    if (!Store) return { ok: 0, fail: actions.length, notes: ["Store 未就绪"] };
    const notes = [];
    let ok = 0, fail = 0;
    const findGroup = (name) => Store.state.groups.find((g) => g.name === name);
    const findLinkByUrl = (url) => {
      for (const g of Store.state.groups) {
        const l = g.links.find((x) => x.url === url);
        if (l) return { g, l };
      }
      return null;
    };
    const nextId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

    for (const a of actions) {
      try {
        switch (a.op) {
          case "add_group": {
            if (findGroup(a.name)) { notes.push(`分组已存在：${a.name}`); fail++; break; }
            Store.state.groups.push({ id: nextId(), name: a.name, color: a.color || "#ff8fab", links: [] });
            ok++; notes.push(`已添加分组：${a.name}`);
            break;
          }
          case "delete_group": {
            const idx = Store.state.groups.findIndex((g) => g.name === a.name);
            if (idx < 0) { notes.push(`分组不存在：${a.name}`); fail++; break; }
            Store.state.groups.splice(idx, 1);
            ok++; notes.push(`已删除分组：${a.name}`);
            break;
          }
          case "rename_group": {
            const g = findGroup(a.from);
            if (!g) { notes.push(`分组不存在：${a.from}`); fail++; break; }
            g.name = a.to;
            ok++; notes.push(`重命名：${a.from} → ${a.to}`);
            break;
          }
          case "add_link": {
            let g = findGroup(a.group);
            if (!g) {
              g = { id: nextId(), name: a.group || "未分类", color: "#ff8fab", links: [] };
              Store.state.groups.push(g);
              notes.push(`自动创建分组：${g.name}`);
            }
            if (g.links.some((x) => x.url === a.url)) { notes.push(`已存在：${a.name || a.url}`); fail++; break; }
            g.links.push({ id: nextId(), name: a.name || a.url, url: a.url, icon: a.icon || "", desc: a.desc || "" });
            ok++; notes.push(`已添加：${a.name || a.url} → ${g.name}`);
            break;
          }
          case "delete_link": {
            let hit = null;
            if (a.url) hit = findLinkByUrl(a.url);
            else if (a.group && a.name) {
              const g = findGroup(a.group);
              if (g) { const l = g.links.find((x) => x.name === a.name); if (l) hit = { g, l }; }
            }
            if (!hit) { notes.push(`未找到：${a.url || a.name}`); fail++; break; }
            hit.g.links = hit.g.links.filter((x) => x.id !== hit.l.id);
            ok++; notes.push(`已删除：${hit.l.name}`);
            break;
          }
          case "move_link": {
            const hit = findLinkByUrl(a.url);
            if (!hit) { notes.push(`未找到 URL：${a.url}`); fail++; break; }
            let dst = findGroup(a.toGroup);
            if (!dst) {
              dst = { id: nextId(), name: a.toGroup, color: "#ff8fab", links: [] };
              Store.state.groups.push(dst);
            }
            hit.g.links = hit.g.links.filter((x) => x.id !== hit.l.id);
            dst.links.push(hit.l);
            ok++; notes.push(`已移动：${hit.l.name} → ${dst.name}`);
            break;
          }
          case "add_task": {
            if (!window.Cal) { notes.push("日历未就绪"); fail++; break; }
            const startAt = parseDateLike(a.startAt);
            if (!startAt) { notes.push(`无效时间：${a.startAt}`); fail++; break; }
            const t = window.Cal.create({
              title: a.title || "新任务",
              desc: a.desc || "",
              startAt,
              allDay: !!a.allDay,
              color: a.color || "#ff8fab",
              repeat: normalizeRepeat(a.repeat),
              remindBefore: +a.remindBefore || 0,
            });
            ok++; notes.push(`已添加任务：${t.title} @ ${new Date(startAt).toLocaleString("zh-CN")}`);
            break;
          }
          case "delete_task": {
            if (!window.Cal) { notes.push("日历未就绪"); fail++; break; }
            const tk = a.id ? window.Cal.get(a.id) : window.Cal.data.tasks.find((x) => x.title === a.title);
            if (!tk) { notes.push(`任务不存在：${a.title || a.id}`); fail++; break; }
            window.Cal.remove(tk.id);
            ok++; notes.push(`已删除任务：${tk.title}`);
            break;
          }
          case "complete_task": {
            if (!window.Cal || !window.CalUtils) { notes.push("日历未就绪"); fail++; break; }
            const tk = window.Cal.data.tasks.find((x) => x.title === a.title);
            if (!tk) { notes.push(`任务不存在：${a.title}`); fail++; break; }
            const ts = a.when ? parseDateLike(a.when) : (window.CalUtils.nextOccurrence(tk) ?? tk.startAt);
            window.CalUtils.markDone(tk, ts);
            ok++; notes.push(`已标记完成：${tk.title}`);
            break;
          }
          case "update_task": {
            if (!window.Cal) { notes.push("日历未就绪"); fail++; break; }
            const tk = window.Cal.data.tasks.find((x) => x.title === a.title);
            if (!tk) { notes.push(`任务不存在：${a.title}`); fail++; break; }
            const p = a.patch || {};
            const patch = {};
            if (p.title) patch.title = p.title;
            if (p.desc != null) patch.desc = p.desc;
            if (p.startAt) patch.startAt = parseDateLike(p.startAt);
            if (p.allDay != null) patch.allDay = !!p.allDay;
            if (p.color) patch.color = p.color;
            if (p.repeat) patch.repeat = normalizeRepeat(p.repeat);
            if (p.remindBefore != null) patch.remindBefore = +p.remindBefore;
            window.Cal.update(tk.id, patch);
            ok++; notes.push(`已更新：${tk.title}`);
            break;
          }
          default:
            notes.push(`未知指令：${a.op}`); fail++;
        }
      } catch (e) {
        fail++; notes.push(`执行失败：${a.op} - ${e.message}`);
      }
    }
    Store.save();
    if (window.render) window.render();
    if (window.UICalRefresh) try { window.UICalRefresh(); } catch (_) {}
    return { ok, fail, notes };
  }

  function parseDateLike(s) {
    if (!s) return null;
    if (typeof s === "number") return s;
    const t = Date.parse(String(s).replace(" ", "T"));
    return isNaN(t) ? null : t;
  }

  function normalizeRepeat(r) {
    if (!r || (typeof r === "string" && r === "none")) return { type: "none", interval: 1 };
    if (typeof r === "string") {
      const [type, rest] = r.split(":");
      const obj = { type, interval: 1 };
      if (type === "weekly" && rest) {
        const map = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6, SUN: 0 };
        obj.weekDays = rest.split(",")
          .map((x) => map[x.trim().toUpperCase().slice(0, 3)] ?? map[x.trim().toUpperCase().slice(0, 2)])
          .filter((x) => x != null);
      }
      return obj;
    }
    const out = { type: r.type || "none", interval: +r.interval || 1 };
    if (r.weekDays) out.weekDays = r.weekDays;
    if (r.until) out.until = parseDateLike(r.until);
    if (r.count) out.count = +r.count;
    return out;
  }

  // ===================== Markdown 渲染（委托 AIMarkdown） =====================
  const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ESC_MAP[c]);

  function renderMarkdown(src, opts) {
    if (!src) return "";
    if (window.AIMarkdown && typeof window.AIMarkdown.render === "function") {
      return window.AIMarkdown.render(src, opts);
    }
    return "<p>" + esc(src).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>") + "</p>";
  }

  // ===================== 文件 → 消息附件 =====================
  async function fileToAttachment(file) {
    if (file.type.startsWith("image/")) {
      const dataUrl = await readAsDataURL(file);
      return { type: "image", name: file.name, dataUrl, size: file.size };
    }
    if (file.size > 200 * 1024) {
      return {
        type: "text",
        name: file.name,
        text: "（文件过大，已截断首 200KB）\n\n" + (await readAsText(file)).slice(0, 200_000),
        size: file.size,
      };
    }
    return { type: "text", name: file.name, text: await readAsText(file), size: file.size };
  }
  const readAsDataURL = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
  const readAsText = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(f); });

  // ===================== 对外 API =====================
  window.AI = {
    AIStore,
    DEFAULT_PERSONAS,
    fetchModels,
    testProvider,
    chat,
    generateImage: (options) => window.AITasks.generate(options),
    generateImageEdit: (options) => window.AITasks.generate(options, true),
    isGeminiImageModel,
    formatImageErrorMessage,
    IMAGE_SIZES,
    IMAGE_QUALITIES,
    buildMessages,
    buildMessagesForMember,
    parseActions,
    applyActions,
    renderMarkdown,
    fileToAttachment,
    isCooldownError,
    isGatewayError,
    cooldownSeconds,
    recordCooldown,
    recordProbeOk,
    recordProbeError,
    getModelStatus,
    pruneStaleStatus,
    rankModels,
    makeCouncilMember(opts = {}) {
      const provider = opts.providerId
        ? AIStore.data.providers.find((p) => p.id === opts.providerId)
        : AIStore.currentProvider();
      const persona = opts.personaId
        ? AIStore.data.personas.find((p) => p.id === opts.personaId)
        : (AIStore.data.personas[0] || DEFAULT_PERSONAS[0]);
      const palette = ["#ff6b8a", "#7c83fa", "#3aa66e", "#ff9d4a", "#ad6dff", "#ec4899", "#0ea5e9", "#f59e0b"];
      const used = (AIStore.data.council?.members || []).map((m) => m.color);
      const color = opts.color || palette.find((c) => !used.includes(c)) || palette[Math.floor(Math.random() * palette.length)];
      const personaName = persona?.name || "代理";
      const firstSpace = personaName.indexOf(" ");
      const emojiPart = firstSpace > 0 ? personaName.slice(0, firstSpace) : "🌸";
      const namePart = firstSpace > 0 ? personaName.slice(firstSpace + 1) : personaName;
      return {
        id: opts.id || ("mem-" + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3)),
        label: opts.label || (namePart + (used.length + 1)),
        emoji: opts.emoji || emojiPart,
        color,
        personaId: persona?.id || "",
        providerId: provider?.id || "",
        model: opts.model || provider?.defaultModel || "",
      };
    },
    probeModel,
    findAvailableModel,
    cooldownLedger: Object.create(null),
    upstreamMap: Object.create(null),
    probeStatus: Object.create(null),
    uid: () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
    semaphore(n) {
      const cap = Math.max(1, n | 0);
      let inFlight = 0;
      const waiters = [];
      const acquire = () => new Promise((resolve) => {
        if (inFlight < cap) { inFlight++; resolve(); }
        else waiters.push(resolve);
      });
      const release = () => {
        const next = waiters.shift();
        if (next) next();
        else inFlight--;
      };
      return {
        get inFlight() { return inFlight; },
        get pending() { return waiters.length; },
        async run(fn) {
          await acquire();
          try { return await fn(); }
          finally { release(); }
        },
      };
    },
    pickNextModelFor(provider, currentModel, triedSet) {
      const all = (provider?.models || []).filter(Boolean);
      if (!all.length) return null;
      const { ordered } = rankModels(provider, all);
      for (const m of ordered) {
        if (m && m !== currentModel && !triedSet.has(m)) return m;
      }
      return null;
    },
  };
})();
