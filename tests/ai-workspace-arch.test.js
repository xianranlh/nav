const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const AIMarkdown = require("../js/ai-markdown.js");

test("declarative index.html skeleton eliminates runtime DOM relocation across AI modules", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const genJs = fs.readFileSync(path.join(ROOT, "js/ui/ai-generation.ui.js"), "utf8");
  const convJs = fs.readFileSync(path.join(ROOT, "js/ui/ai-conversation.ui.js"), "utf8");
  const chatJs = fs.readFileSync(path.join(ROOT, "js/ui/ai-chat.ui.js"), "utf8");

  for (const marker of [
    'id="ai-sidebar-toggle"',
    'id="ai-expand"',
    'class="ai-mode-tabs"',
    'id="ai-tab-chat"',
    'id="ai-tab-image"',
    'id="ai-tab-video"',
    'data-tab-badge="image"',
    'data-tab-badge="video"',
    'id="ai-view-chat"',
    'id="ai-session-sidebar"',
    'id="ai-history-search"',
    'id="ai-conversation-main"',
    'id="ai-conversation-title"',
    'id="ai-council-banner"',
    'id="ai-jump-bottom"',
    'id="ai-view-image"',
    'id="ai-view-video"',
  ]) {
    assert.ok(html.includes(marker), `index.html should declaratively render ${marker}`);
  }

  // Neither generation nor conversation should relocate chat DOM nodes anymore
  assert.doesNotMatch(genJs, /panel\.querySelector\(['"]\.ai-head['"]\)\.after\(nav\)/);
  assert.doesNotMatch(convJs, /\[\.\.\.chat\.children\]\.forEach/);
  // Chat module no longer duplicates council orchestration or lightbox
  assert.doesNotMatch(chatJs, /runCouncilBroadcast|DEEP_RESEARCH_ROLES|openLightbox/);
  // Opening AI settings no longer closes/reopens the docked AI panel
  assert.doesNotMatch(chatJs, /#ai-open-settings[\s\S]{0,160}close\(\);[\s\S]{0,80}openAISettings/);
});

test("AIMarkdown parses think blocks, preserves code fences, tables, lists, and blocks XSS", () => {
  // 1. Think extraction skips code fences
  const src = [
    "<think>先分析需求\n再拆步骤</think>",
    "正式回答如下：",
    "```html",
    "<think>code example</think>",
    "```",
  ].join("\n");
  const extracted = AIMarkdown.extractThinkBlocks(src);
  assert.equal(extracted.reasoning, "先分析需求\n再拆步骤");
  assert.equal(extracted.thinkingInProgress, false);
  assert.match(extracted.content, /```html[\s\S]*<think>code example<\/think>[\s\S]*```/);

  // 2. Streaming unclosed think block
  const streaming = AIMarkdown.extractThinkBlocks("<think>正在推理中…");
  assert.equal(streaming.thinkingInProgress, true);
  assert.equal(streaming.reasoning, "正在推理中…");
  assert.equal(streaming.content, "");

  // 3. Rich Markdown rendering: table, blockquote, task list, hr, strikethrough, nav-action, unclosed fence
  const md = [
    "> 引用内容",
    "",
    "| 项目 | 状态 |",
    "| --- | --- |",
    "| 架构 | ~~旧版~~ **新版** |",
    "",
    "- [x] 完成重构",
    "- [ ] 验收上线",
    "",
    "---",
    "",
    "```nav-action",
    '[{"op":"add_group","name":"AI"}]',
    "```",
    "",
    "```js",
    "const x = 1;",
  ].join("\n");
  const rendered = AIMarkdown.render(md);
  assert.match(rendered, /<blockquote>[\s\S]*引用内容[\s\S]*<\/blockquote>/);
  assert.match(rendered, /<div class="ai-table-wrap"><table><thead>[\s\S]*<th>项目<\/th>[\s\S]*<del>旧版<\/del>[\s\S]*<strong>新版<\/strong>/);
  assert.match(rendered, /<hr\s*\/?>/);
  assert.match(rendered, /class="ai-action-placeholder"/);
  assert.match(rendered, /class="ai-code"[\s\S]*data-act="copy-code"[\s\S]*const x = 1;/);

  // 4. XSS protection (including data:image/svg+xml and backtick-in-alt attribute safety)
  const xss = AIMarkdown.render(
    '<script>alert(1)</script> [click](javascript:alert(1)) ![x](javascript:alert(2)) ![y](data:text/html;base64,PHNjcmlwdD4=) ![svg](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+) ![`code`](https://example.com/a.png)'
  );
  assert.doesNotMatch(xss, /<script>/i);
  assert.doesNotMatch(xss, /href="javascript:/i);
  assert.doesNotMatch(xss, /src="javascript:/i);
  assert.doesNotMatch(xss, /src="data:text\/html/i);
  assert.doesNotMatch(xss, /src="data:image\/svg\+xml/i);
  assert.doesNotMatch(xss, /alt="[^"]*<code>/i);
  assert.match(xss, /alt="code"/);
});

test("js/ai.js separates SSE reasoning_content from answer content and exposes AIStore pubsub/selectModel/flushNow", async () => {
  const storage = new Map();
  const puts = [];
  const encoder = new TextEncoder();
  const sseChunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"第一步思考"}}]}\n\n',
    'data: {"choices":[{"delta":{"reasoning_content":"第二步验证"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"最终"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"答案"}}]}\n\n',
    "data: [DONE]\n\n",
  ];

  const fakeFetch = async (url, opts = {}) => {
    if (String(url).endsWith("/api/ai-settings") && opts.method === "PUT") {
      puts.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "m1" }, { id: "m2" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const stream = new ReadableStream({
      start(ctrl) {
        for (const chunk of sseChunks) ctrl.enqueue(encoder.encode(chunk));
        ctrl.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const ctx = {
    window: {},
    globalThis: {},
    document: { addEventListener() {}, visibilityState: "visible" },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    fetch: fakeFetch,
    TextDecoder,
    AbortController,
    DOMException,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    console: { log() {}, warn() {}, debug() {}, error() {} },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.AIMarkdown = AIMarkdown;
  ctx.createAIImageAPI = () => ({
    isGeminiImageModel: () => false,
    formatImageErrorMessage: (m) => m,
    IMAGE_SIZES: [],
    IMAGE_QUALITIES: [],
    imageRequest: async () => [],
    imageEditRequest: async () => [],
  });
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/ai.js"), "utf8"), ctx);

  const { AI } = ctx;
  const events = [];
  const unsub = AI.AIStore.subscribe("config", (d) => events.push(d.currentModel));
  AI.AIStore.data.providers = [
    { id: "p1", name: "Provider A", baseUrl: "https://a.example/v1", apiKey: "k1", defaultModel: "a1", models: ["a1"] },
    { id: "p2", name: "Provider B", baseUrl: "https://b.example/v1", apiKey: "k2", defaultModel: "b1", models: ["b1", "b2"] },
  ];
  AI.AIStore.selectModel("p2", "b2");
  assert.equal(AI.AIStore.data.currentProviderId, "p2");
  assert.equal(AI.AIStore.data.currentModel, "b2");
  assert.deepEqual(events, ["b2"]);
  unsub();

  AI.AIStore.serverMode = true;
  await AI.AIStore.flushNow();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].currentModel, "b2");

  const probeRes = await AI.testProvider(AI.AIStore.data.providers[1]);
  assert.equal(probeRes.ok, true);
  assert.equal(probeRes.count, 2);
  assert.deepEqual(probeRes.models, ["m1", "m2"]);

  const reasoningSteps = [];
  const contentSteps = [];
  const reply = await AI.chat({
    provider: AI.AIStore.data.providers[1],
    model: "b2",
    messages: [{ role: "user", content: "hi" }],
    onReasoning: (_d, full) => reasoningSteps.push(full),
    onDelta: (_d, full) => contentSteps.push(full),
  });
  assert.equal(reply, "最终答案");
  assert.deepEqual(reasoningSteps, ["第一步思考", "第一步思考第二步验证"]);
  assert.deepEqual(contentSteps, ["最终", "最终答案"]);
});

test("ai-council.ui.js runs independently, updates council banner, and captures streaming reasoning", async () => {
  const listeners = new Map();
  const banner = { id: "ai-council-banner", hidden: true, innerHTML: "" };
  const councilBtn = {
    id: "ai-council",
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, v); },
    classList: { toggle() {} },
    addEventListener() {},
  };
  const panel = {
    classList: { contains: () => false },
    querySelector: (s) => (s === "#ai-council-banner" ? banner : null),
    addEventListener(t, fn) { listeners.set(t, fn); },
    dispatchEvent() {},
  };
  const messagesEl = { querySelector: () => null, querySelectorAll: () => [] };

  const store = {
    data: {
      providers: [{ id: "p1", name: "P1", baseUrl: "https://a.example/v1", defaultModel: "m1", models: ["m1"] }],
      personas: [{ id: "nav", name: "🌸 导航管家", prompt: "sys" }],
      council: {
        enabled: true,
        mode: "broadcast",
        concurrency: 2,
        members: [{ id: "mem1", label: "顾问", emoji: "🔬", color: "#0ea5e9", personaId: "nav", providerId: "p1", model: "m1" }],
      },
    },
    messages: [],
    save() {},
    saveMessages() {},
  };

  const ctx = {
    window: {},
    document: { createElement: () => ({ style: { setProperty() {} }, dataset: {}, innerHTML: "" }) },
    CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i?.detail; } },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    AI: {
      AIStore: store,
      semaphore: () => ({ run: (fn) => fn() }),
      buildMessagesForMember: async () => [{ role: "user", content: "hi" }],
      chat: async ({ onReasoning, onDelta }) => {
        onReasoning?.("推演", "推演");
        onDelta?.("结论", "结论");
        return "结论";
      },
      pickNextModelFor: () => null,
      rankModels: (_p, arr) => ({ ordered: arr }),
      makeCouncilMember: () => ({ id: "m2", label: "成员2", emoji: "🌸", color: "#ff6b8a", personaId: "", providerId: "p1", model: "m1" }),
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/ui/ai-council.ui.js"), "utf8"), ctx);

  let renderedCount = 0;
  const council = ctx.window.createAICouncilUI({
    $: (sel) => ({ "#ai-council": councilBtn, "#ai-council-banner": banner }[sel] || null),
    $$: () => [],
    toast() {},
    escapeHtml: (s) => String(s ?? ""),
    panel,
    messagesEl,
    renderAssistantContent: (t) => t,
    renderMessages: () => { renderedCount++; },
    formatAIError: (e) => e.message,
    scrollToBottom() {},
    getAbortSignal: () => ({ aborted: false }),
  });

  assert.equal(council.isActive(), true);
  assert.equal(council.validateBeforeSend(), "");
  council.syncState();
  assert.equal(banner.hidden, false);
  assert.match(banner.innerHTML, /广播 · 1 位成员/);
  assert.equal(typeof ctx.window.__syncCouncilBtnState, "function");

  await council.run("分析问题", []);
  const memberMsg = store.messages.find((m) => m.councilMember?.id === "mem1");
  assert.ok(memberMsg);
  assert.equal(memberMsg.reasoning, "推演");
  assert.equal(memberMsg.content, "结论");
  assert.equal(memberMsg.streaming, false);
  assert.ok(renderedCount >= 2);

  council.disable();
  assert.equal(council.isActive(), false);
  assert.equal(banner.hidden, true);
});

test("review regression guards: AIStore silent hydration, proxy 401 safety, light code contrast, and SVG viewer block", async () => {
  const authSrc = fs.readFileSync(path.join(ROOT, "js/auth.js"), "utf8");
  const serverSrc = fs.readFileSync(path.join(ROOT, "server/index.js"), "utf8");
  const convCss = fs.readFileSync(path.join(ROOT, "styles/ai-conversation.css"), "utf8");
  const viewerSrc = fs.readFileSync(path.join(ROOT, "js/ui/ai-media-viewer.js"), "utf8");

  // Proxy 401 with X-Sakura-Proxy-Upstream does not log out the user
  assert.match(authSrc, /x-sakura-proxy-upstream/);
  assert.match(serverSrc, /SAFE_PROXY_HEADERS/);
  assert.match(serverSrc, /X-Sakura-Proxy-Upstream/);
  assert.match(serverSrc, /169\.254\.169\.254/);
  assert.match(serverSrc, /redirect:\s*"manual"/);

  // Media viewer blocks data:image/svg+xml
  assert.match(viewerSrc, /SAFE_RASTER_MIMES/);
  assert.doesNotMatch(viewerSrc, /data:image\/\)/);

  // Light theme code contrast & council stripe & dropdown divider cleanup
  assert.match(convCss, /#ai-panel \.ai-bubble pre[\s\S]*?color:\s*var\(--chat-text\)/);
  assert.match(convCss, /#ai-panel \.ai-msg\.is-council \.ai-bubble/);
  assert.match(convCss, /#ai-panel \.ai-head-group::after\s*\{\s*display:\s*none\s*!important;/);

  // AIStore.load() does not overwrite already-loaded IDB messages or emit write-back 'messages'
  const storage = new Map();
  storage.set("sakura_nav_chat_v1", JSON.stringify([{ role: "user", content: "stale" }]));
  const ctx = {
    window: {},
    globalThis: {},
    document: { addEventListener() {}, visibilityState: "visible" },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    fetch: async () => new Response("{}", { status: 404, headers: { "content-type": "text/plain" } }),
    TextDecoder,
    AbortController,
    DOMException,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    console: { log() {}, warn() {}, debug() {}, error() {} },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.AIMarkdown = AIMarkdown;
  ctx.createAIImageAPI = () => ({
    isGeminiImageModel: () => false,
    formatImageErrorMessage: (m) => m,
    IMAGE_SIZES: [],
    IMAGE_QUALITIES: [],
    imageRequest: async () => [],
    imageEditRequest: async () => [],
  });
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/ai.js"), "utf8"), ctx);

  const { AI } = ctx;
  let messageWriteEvents = 0;
  let configEvents = 0;
  AI.AIStore.subscribe("messages", () => { messageWriteEvents++; });
  AI.AIStore.subscribe("config", () => { configEvents++; });

  // Simulate IDB already having hydrated fresher history before AIStore.load()
  AI.AIStore.messages = [{ role: "user", content: "fresh-1" }, { role: "assistant", content: "fresh-2" }];
  await AI.AIStore.load();
  assert.equal(AI.AIStore.messages.length, 2);
  assert.equal(AI.AIStore.messages[0].content, "fresh-1");
  assert.equal(messageWriteEvents, 0);

  // Silent saveMessages & silent save do not emit write-back / config storms
  const cfgBefore = configEvents;
  AI.AIStore.saveMessages({ silent: true });
  AI.AIStore.save({ silent: true });
  assert.equal(messageWriteEvents, 0);
  assert.equal(configEvents, cfgBefore);
});
