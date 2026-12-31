/* 闲然导航 · 茶话会配置与多代理执行引擎（window.createAICouncilUI）
 * 独立承载：
 *   - 配置弹窗 #dialog-council（成员编辑 / 深度研究 16 角色预设 / 模式与并发设置）
 *   - 上下文区激活横幅 #ai-council-banner 与按钮/下拉态同步
 *   - 广播（broadcast）/ 辩论（debate）/ 圆桌（roundtable）三模式多代理编排
 *   - 并发信号量、失败自动换模型重试、进度条卡片、气泡渲染与局部 rAF 刷新
 *   - 流式推理 onReasoning 独立写入 msg.reasoning
 */
(function () {
  "use strict";

  window.createAICouncilUI = function (deps = {}) {

  const {
    $,
    $$,
    toast = () => {},
    escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    panel,
    messagesEl,
    renderAssistantContent,
    renderMessages,
    msgActionsHtml: injectedMsgActionsHtml,
    formatAIError = (err) => `**出错了：** ${err?.message || "网络错误"}`,
    scrollToBottom = () => {},
    getAbortSignal = () => undefined,
  } = deps;

  const councilBtn = $("#ai-council");
  const dlgCouncil = $("#dialog-council");
  const formCouncil = $("#form-council");

  const COLOR_PALETTE = [
    { emoji: "🌸", color: "#ff6b8a" },
    { emoji: "🌊", color: "#0ea5e9" },
    { emoji: "🌿", color: "#3aa66e" },
    { emoji: "🔥", color: "#ff9d4a" },
    { emoji: "💜", color: "#ad6dff" },
    { emoji: "⭐", color: "#f59e0b" },
    { emoji: "🌙", color: "#7c83fa" },
    { emoji: "🍒", color: "#ec4899" },
  ];

  const DEEP_RESEARCH_ROLES = [
    { emoji: "🔬", label: "实证派", bias: "你只看数据、引用与可验证事实，不接受空泛论断。" },
    { emoji: "🎯", label: "聚焦者", bias: "你只回答用户真正问的那一点，拒绝展开离题内容。" },
    { emoji: "🛡️", label: "怀疑者", bias: "你逐条挑战默认假设，追问\"为什么不会反过来\"。" },
    { emoji: "🚀", label: "乐观派", bias: "你优先发掘机会和上行空间，但不忽略关键风险。" },
    { emoji: "⚠️", label: "风险官", bias: "你列出所有可能失败的方式，按严重度排序。" },
    { emoji: "🧮", label: "量化师", bias: "尽可能给出数字、比例、量级，避免\"一些/很多\"。" },
    { emoji: "🌍", label: "宏观视角", bias: "你从趋势、行业、长周期角度看问题，不陷入细节。" },
    { emoji: "🔍", label: "细节控", bias: "你专门挑别人会忽略的边角和实现细节。" },
    { emoji: "🧑‍🎨", label: "创意者", bias: "你给出 3 个非常规、跳出框架的方案。" },
    { emoji: "⚖️", label: "权衡师", bias: "你列出每个方案的取舍 (trade-off) 矩阵。" },
    { emoji: "📚", label: "历史学者", bias: "你引用类似的历史先例或行业案例支撑判断。" },
    { emoji: "🛠️", label: "实施派", bias: "你只关心\"明天就能开始执行\"的具体步骤。" },
    { emoji: "💰", label: "成本控", bias: "你估算金钱 / 时间 / 注意力成本，优先低成本方案。" },
    { emoji: "🧭", label: "战略官", bias: "你从长期目标反推当前应该做的事。" },
    { emoji: "🤝", label: "利益相关", bias: "你列出每一方的诉求与潜在冲突。" },
    { emoji: "🪞", label: "反思者", bias: "你复盘别人答案的盲点，给出更平衡的最终结论。" },
  ];

  const DEEP_PALETTE = ["#ff6b8a", "#7c83fa", "#3aa66e", "#ff9d4a", "#ad6dff", "#ec4899", "#0ea5e9", "#f59e0b"];

  function getConfig() {
    const data = AI.AIStore.data;
    if (!data.council || typeof data.council !== "object") {
      data.council = {
        enabled: false,
        mode: "broadcast",
        members: [],
        moderatorMemberId: "",
        rounds: 1,
        speakerOrder: "configured",
        concurrency: 4,
      };
    }
    if (!Array.isArray(data.council.members)) data.council.members = [];
    if (!["broadcast", "debate", "roundtable"].includes(data.council.mode)) {
      data.council.mode = "broadcast";
    }
    return data.council;
  }

  function safeMemberColor(color) {
    return /^#[0-9a-f]{3,8}$/i.test(color || "") ? color : "#ff6b8a";
  }

  function modeLabel(mode) {
    if (mode === "broadcast") return "广播";
    if (mode === "debate") return "辩论";
    return "圆桌";
  }

  function isActive() {
    const cfg = AI.AIStore?.data?.council;
    return Boolean(cfg?.enabled && cfg.members?.length > 0);
  }

  function syncState() {
    const cfg = getConfig();
    const on = isActive();
    const label = modeLabel(cfg.mode);

    if (councilBtn) {
      councilBtn.setAttribute("aria-pressed", on ? "true" : "false");
      councilBtn.classList?.toggle("is-active", on);
      councilBtn.title = on
        ? `茶话会已开启 · ${label} · ${cfg.members.length} 位成员（点击重新配置）`
        : "茶话会模式：多代理并行/辩论/圆桌对话";
    }

    const busy = Boolean(panel?.classList?.contains("is-sending"));
    const modelSelect = $("#ai-model-select");
    const personaSelect = $("#ai-persona-select");
    if (modelSelect) {
      modelSelect.disabled = busy || on;
      modelSelect.classList?.toggle("council-overridden", on);
      modelSelect.title = on
        ? `茶话会模式 · ${cfg.members.length} 位成员各自的模型生效（在 🍵 弹窗里改）`
        : "模型（每条选项前的 ✓/❄/⚠/· 表示最近一次状态）";
    }
    if (personaSelect) {
      personaSelect.disabled = busy || on;
      personaSelect.classList?.toggle("council-overridden", on);
      personaSelect.title = on
        ? "茶话会模式 · 每位成员有各自的角色（在 🍵 弹窗里改）"
        : "角色";
    }

    // 同步上下文区茶话会激活横幅（若已挂载）
    const banner = $("#ai-council-banner") || panel?.querySelector?.("#ai-council-banner");
    if (banner) {
      if (on) {
        banner.hidden = false;
        banner.innerHTML =
          `<span class="ai-council-banner-info">` +
            `<span class="ai-council-banner-badge">🍵 茶话会</span>` +
            `<span class="ai-council-banner-meta">${escapeHtml(label)} · ${cfg.members.length} 位成员</span>` +
          `</span>` +
          `<span class="ai-council-banner-actions">` +
            `<button type="button" class="ai-council-banner-btn" data-council-act="config">配置</button>` +
            `<button type="button" class="ai-council-banner-btn is-exit" data-council-act="exit">退出茶话会</button>` +
          `</span>`;
      } else {
        banner.hidden = true;
        banner.innerHTML = "";
      }
    }

    try {
      panel?.dispatchEvent?.(new CustomEvent("ai:council-change", {
        detail: { active: on, mode: cfg.mode, count: cfg.members.length },
      }));
    } catch (_) {}
  }

  function disable() {
    const cfg = getConfig();
    cfg.enabled = false;
    AI.AIStore.save();
    syncState();
  }

  function validateBeforeSend() {
    const cfg = getConfig();
    if (!cfg.enabled) return "";
    if (!cfg.members.length) return "茶话会没有配置任何成员，请在配置里添加成员";
    const providers = AI.AIStore.data.providers || [];
    const stale = cfg.members.filter((m) => {
      const p = providers.find((pp) => pp.id === m.providerId);
      return !p || !m.model;
    });
    if (stale.length) {
      return `茶话会有 ${stale.length} 位成员的供应商或模型已失效，请在配置里重新选`;
    }
    return "";
  }

  // ===================== 配置弹窗 UI =====================
  function renderModerator() {
    const sel = $("#council-moderator");
    if (!sel) return;
    const cfg = getConfig();
    sel.innerHTML =
      `<option value="">并行综合（每个代理各自综合一次）</option>` +
      cfg.members.map((m) =>
        `<option value="${escapeHtml(m.id)}" ${m.id === cfg.moderatorMemberId ? "selected" : ""}>${escapeHtml(m.emoji || "🌸")} ${escapeHtml(m.label || "代理")}</option>`
      ).join("");
  }

  function renderMembers() {
    const list = $("#council-members-list");
    const empty = $("#council-members-empty");
    if (!list) return;
    const cfg = getConfig();
    const personaList = AI.AIStore.data.personas || [];
    const providerList = AI.AIStore.data.providers || [];

    list.innerHTML = "";
    if (!cfg.members.length) {
      if (empty) empty.hidden = false;
      renderModerator();
      return;
    }
    if (empty) empty.hidden = true;

    cfg.members.forEach((m) => {
      const provider = providerList.find((p) => p.id === m.providerId);
      const modelList = provider?.models?.length
        ? provider.models
        : [provider?.defaultModel, m.model].filter((v, i, arr) => v && arr.indexOf(v) === i);

      const row = document.createElement("div");
      row.className = "council-member-row";
      row.style.setProperty("--member-color", safeMemberColor(m.color));
      row.dataset.id = m.id;
      row.innerHTML = `
        <button type="button" class="council-member-color" data-act="color" title="点击换颜色">${escapeHtml(m.emoji || "🌸")}</button>
        <div class="council-member-fields">
          <input class="council-member-label" data-act="label" value="${escapeHtml(m.label || "")}" placeholder="代理名（如 严肃顾问 / 吐槽役）" />
          <div class="council-member-row2">
            <label class="council-mini-field">
              <span>角色</span>
              <select data-act="persona">
                <option value="">（不指定，用对话默认 prompt）</option>
                ${personaList.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === m.personaId ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}
              </select>
            </label>
            <label class="council-mini-field">
              <span>供应商</span>
              <select data-act="provider">
                ${providerList.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === m.providerId ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}
              </select>
            </label>
            <label class="council-mini-field">
              <span>模型</span>
              <select data-act="model">
                ${modelList.length === 0 ? `<option value="">（先到 AI 设置里拉取这个供应商的模型列表）</option>` : ""}
                ${modelList.map((m2) => `<option value="${escapeHtml(m2)}" ${m2 === m.model ? "selected" : ""}>${escapeHtml(m2)}</option>`).join("")}
              </select>
            </label>
          </div>
        </div>
        <button type="button" class="council-member-del" data-act="del" title="移除">✕</button>
      `;
      list.appendChild(row);
    });
    renderModerator();
  }

  function applyModeUI() {
    if (!dlgCouncil) return;
    const mode = getConfig().mode;
    dlgCouncil.querySelectorAll(".council-tab").forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    dlgCouncil.querySelectorAll("[data-mode-only]").forEach((el) => {
      el.hidden = el.dataset.modeOnly !== mode;
    });
  }

  let snapshot = null;
  let savedOnClose = false;

  function openDialog() {
    if (!dlgCouncil) return;
    const cfg = getConfig();
    snapshot = JSON.parse(JSON.stringify(cfg));
    savedOnClose = false;

    const enabledEl = $("#council-enabled");
    const roundsEl = $("#council-rounds");
    const orderEl = $("#council-order");
    const concEl = $("#council-concurrency");
    if (enabledEl) enabledEl.checked = !!cfg.enabled;
    if (roundsEl) roundsEl.value = cfg.rounds || 1;
    if (orderEl) orderEl.value = cfg.speakerOrder || "configured";
    if (concEl) concEl.value = Math.max(1, Math.min(16, +cfg.concurrency || 4));

    applyModeUI();
    renderMembers();
    if (typeof window !== "undefined" && window.Dlg?.open) {
      window.Dlg.open(dlgCouncil);
    } else {
      dlgCouncil.showModal?.();
    }
  }

  // 事件绑定：横幅操作（委托在 panel 上，兼容动态挂载 #ai-council-banner）
  panel?.addEventListener?.("click", (e) => {
    const btn = e.target?.closest?.("[data-council-act]");
    if (!btn) return;
    const act = btn.dataset.councilAct;
    if (act === "config") {
      openDialog();
    } else if (act === "exit") {
      disable();
      toast("已退出茶话会，恢复单代理对话");
    }
  });

  councilBtn?.addEventListener?.("click", openDialog);

  dlgCouncil?.addEventListener?.("close", () => {
    if (snapshot && !savedOnClose && dlgCouncil.returnValue !== "saved") {
      AI.AIStore.data.council = snapshot;
    }
    snapshot = null;
    savedOnClose = false;
  });

  dlgCouncil?.addEventListener?.("click", (e) => {
    const tab = e.target?.closest?.(".council-tab");
    if (tab) {
      getConfig().mode = tab.dataset.mode;
      applyModeUI();
      return;
    }
    const memberBtn = e.target?.closest?.(".council-member-row [data-act]");
    if (memberBtn) {
      const id = memberBtn.closest(".council-member-row")?.dataset.id;
      const cfg = getConfig();
      const m = cfg.members.find((x) => x.id === id);
      if (!m) return;
      if (memberBtn.dataset.act === "del") {
        cfg.members = cfg.members.filter((x) => x.id !== id);
        renderMembers();
      } else if (memberBtn.dataset.act === "color") {
        const cur = COLOR_PALETTE.findIndex((x) => x.emoji === m.emoji);
        const nx = COLOR_PALETTE[(cur + 1) % COLOR_PALETTE.length];
        m.emoji = nx.emoji;
        m.color = nx.color;
        renderMembers();
      }
    }
  });

  dlgCouncil?.addEventListener?.("input", (e) => {
    const row = e.target?.closest?.(".council-member-row");
    if (!row) return;
    const m = getConfig().members.find((x) => x.id === row.dataset.id);
    if (!m) return;
    if (e.target.dataset.act === "label") {
      m.label = e.target.value;
      renderModerator();
    }
  });

  dlgCouncil?.addEventListener?.("change", (e) => {
    const row = e.target?.closest?.(".council-member-row");
    if (row) {
      const m = getConfig().members.find((x) => x.id === row.dataset.id);
      if (!m) return;
      const act = e.target.dataset.act;
      if (act === "persona") {
        m.personaId = e.target.value;
      } else if (act === "provider") {
        m.providerId = e.target.value;
        const p = (AI.AIStore.data.providers || []).find((x) => x.id === m.providerId);
        m.model = p?.defaultModel || (p?.models || [])[0] || "";
        renderMembers();
      } else if (act === "model") {
        m.model = e.target.value;
      }
      return;
    }

    const cfg = getConfig();
    if (e.target.id === "council-rounds") {
      cfg.rounds = Math.max(1, Math.min(3, +e.target.value || 1));
    } else if (e.target.id === "council-order") {
      cfg.speakerOrder = e.target.value;
    } else if (e.target.id === "council-moderator") {
      cfg.moderatorMemberId = e.target.value;
    } else if (e.target.id === "council-enabled") {
      cfg.enabled = e.target.checked;
    }
  });

  $("#council-add-member")?.addEventListener?.("click", () => {
    if (!(AI.AIStore.data.providers || []).length) {
      toast("请先到 AI 设置里添加供应商");
      return;
    }
    getConfig().members.push(AI.makeCouncilMember());
    renderMembers();
  });

  $("#council-deep-research")?.addEventListener?.("click", () => {
    const cfg = getConfig();
    const providers = AI.AIStore.data.providers || [];
    if (!providers.length) {
      toast("请先到 AI 设置里添加供应商");
      return;
    }

    const providerPicks = providers.map((p) => {
      const all = (p.models || []).filter(Boolean);
      const ranked = all.length ? AI.rankModels(p, all).ordered : [];
      const top = ranked.slice(0, 4);
      return {
        provider: p,
        models: top.length ? top : [p.defaultModel].filter(Boolean),
      };
    }).filter((x) => x.models.length);

    if (!providerPicks.length) {
      toast("没有可用模型，请先到 AI 设置里加载模型列表");
      return;
    }

    cfg.members = DEEP_RESEARCH_ROLES.map((role, i) => {
      const pick = providerPicks[i % providerPicks.length];
      const model = pick.models[Math.floor(i / providerPicks.length) % pick.models.length];
      return {
        id: "deep-" + i + "-" + Math.random().toString(36).slice(2, 6),
        label: role.label,
        emoji: role.emoji,
        color: DEEP_PALETTE[i % DEEP_PALETTE.length],
        personaId: "",
        providerId: pick.provider.id,
        model,
        systemPromptOverride: `你扮演"${role.label}"角色。${role.bias}\n回答控制在 200 字以内，紧扣用户原始问题，不重复别人会说的部分。`,
      };
    });

    cfg.enabled = true;
    cfg.mode = "broadcast";
    cfg.concurrency = Math.min(4, DEEP_RESEARCH_ROLES.length);

    const enabledEl = $("#council-enabled");
    const concEl = $("#council-concurrency");
    if (enabledEl) enabledEl.checked = true;
    if (concEl) concEl.value = cfg.concurrency;
    applyModeUI();
    renderMembers();
    toast(`已生成 16 个差异化角色成员（并发 ${cfg.concurrency}）`);
  });

  $("#council-concurrency")?.addEventListener?.("change", (e) => {
    const v = Math.max(1, Math.min(16, +e.target.value || 4));
    getConfig().concurrency = v;
    e.target.value = v;
  });

  formCouncil?.addEventListener?.("submit", (e) => {
    e.preventDefault();
    const cfg = getConfig();
    if (cfg.enabled && !cfg.members.length) {
      toast("茶话会模式至少需要一位成员");
      return;
    }
    const providers = AI.AIStore.data.providers || [];
    for (const m of cfg.members) {
      const p = providers.find((x) => x.id === m.providerId);
      if (!p || !m.model) {
        toast(`成员"${m.label || "未命名"}"还没选供应商或模型`);
        return;
      }
    }
    AI.AIStore.save();
    syncState();
    savedOnClose = true;
    if (typeof window !== "undefined" && window.Dlg?.close) {
      window.Dlg.close(dlgCouncil, "saved", { force: true });
    } else {
      dlgCouncil?.close?.("saved");
    }
    toast(cfg.enabled ? `已开启茶话会 · ${cfg.members.length} 位成员` : "已保存（未启用）");
  });

  // ===================== 气泡与进度卡渲染 =====================
  function msgActionsHtml(msg) {
    if (typeof injectedMsgActionsHtml === "function") {
      return injectedMsgActionsHtml(msg, false);
    }
    const meta = msg?.model ? `<span class="ai-msg-model">${escapeHtml(msg.model)}</span>` : "";
    return `<div class="ai-msg-actions">${meta}` +
      `<button type="button" data-act="copy-msg" title="复制原文">复制</button>` +
      `<button type="button" data-act="tts-msg" title="朗读 / 停止朗读">朗读</button>` +
      `<button type="button" data-act="del-msg" title="删除这条消息">删除</button>` +
      `</div>`;
  }

  function renderBubble(msg) {
    const m = msg.councilMember || {};
    const turn = msg.councilTurn || {};
    const meta = turn.mode === "debate" && turn.round === 2
      ? "综合 · 第 2 轮"
      : turn.mode === "roundtable"
        ? `圆桌 · 第 ${turn.round} 轮`
        : "";
    const tag = `<div class="ai-council-tag" style="--member-color:${safeMemberColor(m.color)}">` +
      `<span>${escapeHtml(m.emoji || "🌸")}</span>` +
      `<span>${escapeHtml(m.label || "代理")}</span>` +
      (meta ? `<span class="acl-meta">· ${escapeHtml(meta)}</span>` : "") +
      `</div>`;
    const body = typeof renderAssistantContent === "function"
      ? renderAssistantContent(msg.content || "", msg)
      : AI.renderMarkdown(msg.content || "");
    return tag + body;
  }

  function renderProgress(p) {
    const pct = p.total ? Math.round((p.done + p.failed) / p.total * 100) : 0;
    const avgMs = p.latencies && p.latencies.length
      ? Math.round(p.latencies.reduce((a, b) => a + b, 0) / p.latencies.length)
      : 0;
    const elapsed = Math.round(((p.finishedTs || Date.now()) - p.startTs) / 1000);
    const running = !p.finishedTs;
    return `<div class="ai-council-progress ${running ? "running" : "done"}">` +
      `<span class="acp-ico">${running ? "🍵" : (p.failed ? "⚠️" : "✅")}</span>` +
      `<div class="acp-bar"><div class="acp-bar-fill" style="width:${pct}%"></div></div>` +
      `<span class="acp-stat"><b>${p.done}</b>/${p.total}</span>` +
      (p.failed ? `<span class="acp-stat err">${p.failed} 失败</span>` : "") +
      (p.retried ? `<span class="acp-stat warn">${p.retried} 换模型</span>` : "") +
      (avgMs ? `<span class="acp-stat">平均 ${(avgMs / 1000).toFixed(1)}s</span>` : "") +
      `<span class="acp-stat muted">总 ${elapsed}s</span>` +
    `</div>`;
  }

  const bubbleRafMap = new Map();

  function cancelPendingBubbleRafs() {
    for (const rafId of bubbleRafMap.values()) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    }
    bubbleRafMap.clear();
  }

  function updateBubble(msg) {
    const idx = AI.AIStore.messages.indexOf(msg);
    if (idx < 0 || bubbleRafMap.has(idx)) return;
    bubbleRafMap.set(idx, requestAnimationFrame(() => {
      bubbleRafMap.delete(idx);
      const el = messagesEl?.querySelector?.('.ai-msg[data-idx="' + idx + '"]');
      if (!el) return;
      const bubble = el.querySelector(".ai-bubble");
      if (!bubble) return;
      bubble.innerHTML = renderBubble(msg);
      if ((msg.content || msg.reasoning) && !msg.streaming) {
        bubble.insertAdjacentHTML("beforeend", msgActionsHtml(msg));
      }
      el.classList.toggle("is-error", !!msg.error);
      el.classList.toggle(
        "has-media",
        !!bubble.querySelector(".ai-img-card-wrap, .ai-img-figure, .ai-inline-video")
      );
    }));
  }

  function updateProgress(p) {
    const idx = AI.AIStore.messages.indexOf(p);
    if (idx < 0 || !messagesEl) return;
    const wrap = messagesEl.querySelector?.('.ai-msg[data-idx="' + idx + '"]')
      || messagesEl.querySelectorAll?.(".ai-msg")?.[idx];
    if (!wrap) return;
    wrap.innerHTML = renderProgress(p);
  }

  /** 将新推入 AIStore.messages 的茶话会条目挂载到 DOM。
   *  若调用方传入 renderMessages 则委托整列表重绘；否则增量追加保持 data-idx 精确对齐。 */
  function mountEntries(entries) {
    if (typeof renderMessages === "function") {
      cancelPendingBubbleRafs();
      renderMessages();
      return;
    }
    if (!messagesEl) return;
    messagesEl.querySelector?.(".ai-empty")?.remove?.();
    for (const m of entries) {
      const idx = AI.AIStore.messages.indexOf(m);
      if (idx < 0) continue;
      if (messagesEl.querySelector?.('.ai-msg[data-idx="' + idx + '"]')) continue;
      if (m.councilDivider) {
        const wrap = document.createElement("div");
        wrap.className = "ai-msg ai-msg-divider";
        wrap.dataset.idx = idx;
        wrap.innerHTML = `<div class="ai-council-round-divider"><span>${escapeHtml(m.content || "")}</span></div>`;
        messagesEl.appendChild(wrap);
      } else if (m.councilProgress) {
        const wrap = document.createElement("div");
        wrap.className = "ai-msg ai-msg-progress";
        wrap.dataset.idx = idx;
        wrap.innerHTML = renderProgress(m);
        messagesEl.appendChild(wrap);
      } else if (m.councilMember) {
        const el = document.createElement("div");
        el.className = "ai-msg assistant is-council" + (m.error ? " is-error" : "");
        el.dataset.idx = idx;
        if (m.ts) el.dataset.time = new Date(m.ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
        el.style.setProperty("--member-color", safeMemberColor(m.councilMember.color));
        el.innerHTML = `
          <div class="ai-avatar">${escapeHtml(m.councilMember.emoji || "✦")}</div>
          <div class="ai-bubble">${renderBubble(m)}</div>
        `;
        messagesEl.appendChild(el);
      }
    }
    scrollToBottom();
  }

  // ===================== 多代理执行引擎 =====================
  function isRetriableError(err) {
    if (!err || err.name === "AbortError") return false;
    const code = err.status || err.code || 0;
    if (code === 429) return true;
    if (code >= 500 && code < 600) return true;
    if (!code && /(network|timeout|fetch|ECONN|ENOTFOUND)/i.test(err.message || "")) return true;
    return false;
  }

  async function runBroadcast(members, userText, attachments) {
    const cfg = getConfig();
    const concurrency = Math.max(1, Math.min(16, +cfg.concurrency || 4));
    const signal = () => getAbortSignal();

    const progress = {
      role: "system",
      councilProgress: true,
      total: members.length,
      done: 0,
      failed: 0,
      retried: 0,
      startTs: Date.now(),
      latencies: [],
      ts: Date.now(),
      councilHidden: true,
    };
    AI.AIStore.messages.push(progress);

    const slots = members.map((m) => {
      const msg = {
        role: "assistant",
        content: "",
        reasoning: "",
        ts: Date.now(),
        streaming: true,
        councilMember: { id: m.id, label: m.label, color: m.color, emoji: m.emoji },
        councilTurn: { mode: "broadcast", round: 1 },
      };
      AI.AIStore.messages.push(msg);
      return { member: m, msg };
    });
    AI.AIStore.saveMessages();
    mountEntries([progress, ...slots.map((s) => s.msg)]);

    const sem = AI.semaphore(concurrency);

    await Promise.all(slots.map(({ member, msg }) => sem.run(async () => {
      const sig = signal();
      if (sig?.aborted) {
        msg.streaming = false;
        msg.content = "_[已取消]_";
        updateBubble(msg);
        progress.failed++;
        updateProgress(progress);
        return;
      }

      const provider = (AI.AIStore.data.providers || []).find((p) => p.id === member.providerId);
      if (!provider) {
        msg.streaming = false;
        msg.content = `_供应商 ${member.providerId} 已不存在_`;
        msg.error = true;
        updateBubble(msg);
        progress.failed++;
        updateProgress(progress);
        return;
      }

      const t0 = Date.now();
      const tried = new Set();
      let currentModel = member.model;
      let lastErr = null;

      for (let attempt = 0; attempt < 2; attempt++) {
        tried.add(currentModel);
        if (attempt > 0) {
          msg.routedFrom = member.model;
          msg.routedTo = currentModel;
          progress.retried++;
          updateProgress(progress);
        }
        try {
          const msgs = await AI.buildMessagesForMember(member, userText, attachments);
          await AI.chat({
            provider,
            model: currentModel,
            messages: msgs,
            signal: signal(),
            retry: { maxAttempts: 2, delayMs: 1200 },
            onDelta: (_d, full) => {
              msg.content = full;
              updateBubble(msg);
              scrollToBottom();
            },
            onReasoning: (_r, fullReasoning) => {
              msg.reasoning = fullReasoning;
              updateBubble(msg);
              scrollToBottom();
            },
          });
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err?.name === "AbortError") break;
          if (attempt === 1 || !isRetriableError(err)) break;
          const next = AI.pickNextModelFor(provider, currentModel, tried);
          if (!next) break;
          currentModel = next;
          msg.content = "";
          msg.reasoning = "";
        }
      }

      if (lastErr) {
        if (lastErr.name === "AbortError") {
          msg.content += "\n\n_[已取消]_";
        } else {
          msg.content = formatAIError(lastErr);
          msg.error = true;
        }
        progress.failed++;
      } else {
        msg.model = currentModel;
        progress.done++;
        progress.latencies.push(Date.now() - t0);
      }
      msg.streaming = false;
      AI.AIStore.saveMessages();
      updateBubble(msg);
      updateProgress(progress);
    })));

    progress.finishedTs = Date.now();
    AI.AIStore.saveMessages();
    updateProgress(progress);
  }

  async function runDebate(members, userText, attachments, cfg) {
    await runBroadcast(members, userText, attachments);
    if (getAbortSignal()?.aborted) return;

    const r1Summary = members.map((m) => {
      const msg = [...AI.AIStore.messages].reverse().find(
        (x) => x.councilMember?.id === m.id && x.councilTurn?.round === 1
      );
      const txt = (msg?.content || "_(无回答)_").slice(0, 1200);
      return `### ${m.emoji || ""} ${m.label}\n${txt}`;
    }).join("\n\n");

    const debatePrompt =
      "【辩论第 2 轮 · 综合反驳】以下是这一轮所有代理的第一轮初步回答。\n" +
      "请你阅读后给出综合判断：\n" +
      "1) 找出共识；\n" +
      "2) 指出彼此分歧 / 错误 / 遗漏；\n" +
      "3) 给出你最终的判断，必要时直接反驳前面某位代理的具体观点。\n" +
      "答案要紧扣用户原始问题。\n\n" +
      "原始问题：\n" + userText + "\n\n" +
      "其他代理的初步回答：\n" + r1Summary;

    const moderators = cfg.moderatorMemberId
      ? members.filter((m) => m.id === cfg.moderatorMemberId)
      : members;
    if (!moderators.length) return;

    const r2Divider = {
      role: "system",
      councilDivider: true,
      content: "🍵 辩论 · 第 2 轮（综合反驳）",
      ts: Date.now(),
      councilHidden: true,
    };
    AI.AIStore.messages.push(r2Divider);

    const r2Slots = moderators.map((m) => {
      const msg = {
        role: "assistant",
        content: "",
        reasoning: "",
        ts: Date.now(),
        streaming: true,
        councilMember: { id: m.id, label: m.label, color: m.color, emoji: m.emoji },
        councilTurn: { mode: "debate", round: 2 },
      };
      AI.AIStore.messages.push(msg);
      return { member: m, msg };
    });
    AI.AIStore.saveMessages();
    mountEntries([r2Divider, ...r2Slots.map((s) => s.msg)]);

    const sem = AI.semaphore(Math.max(1, Math.min(16, +cfg.concurrency || 4)));

    await Promise.all(r2Slots.map(({ member, msg }) => sem.run(async () => {
      const provider = (AI.AIStore.data.providers || []).find((p) => p.id === member.providerId);
      if (!provider) {
        msg.streaming = false;
        msg.content = `_供应商 ${member.providerId} 已不存在_`;
        msg.error = true;
        AI.AIStore.saveMessages();
        updateBubble(msg);
        return;
      }
      try {
        const msgs = await AI.buildMessagesForMember(member, userText, attachments, { extraSystem: debatePrompt });
        await AI.chat({
          provider,
          model: member.model,
          messages: msgs,
          signal: getAbortSignal(),
          retry: { maxAttempts: 2, delayMs: 1200 },
          onDelta: (_d, full) => {
            msg.content = full;
            updateBubble(msg);
            scrollToBottom();
          },
          onReasoning: (_r, fullReasoning) => {
            msg.reasoning = fullReasoning;
            updateBubble(msg);
            scrollToBottom();
          },
        });
        msg.model = member.model;
      } catch (err) {
        if (err?.name === "AbortError") msg.content += "\n\n_[已取消]_";
        else { msg.content = formatAIError(err); msg.error = true; }
      } finally {
        msg.streaming = false;
        AI.AIStore.saveMessages();
        updateBubble(msg);
      }
    })));
  }

  async function runRoundtable(members, userText, attachments, cfg) {
    const rounds = Math.max(1, Math.min(3, cfg.rounds || 1));
    const order = members.slice();

    for (let r = 1; r <= rounds; r++) {
      if (cfg.speakerOrder === "random") {
        for (let i = order.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [order[i], order[j]] = [order[j], order[i]];
        }
      }
      if (r > 1) {
        const divider = {
          role: "system",
          councilDivider: true,
          content: `🍵 圆桌 · 第 ${r} 轮`,
          ts: Date.now(),
          councilHidden: true,
        };
        AI.AIStore.messages.push(divider);
        mountEntries([divider]);
      }

      for (const member of order) {
        if (getAbortSignal()?.aborted) return;
        const provider = (AI.AIStore.data.providers || []).find((p) => p.id === member.providerId);
        const msg = {
          role: "assistant",
          content: "",
          reasoning: "",
          ts: Date.now(),
          streaming: true,
          councilMember: { id: member.id, label: member.label, color: member.color, emoji: member.emoji },
          councilTurn: { mode: "roundtable", round: r },
        };
        AI.AIStore.messages.push(msg);
        AI.AIStore.saveMessages();
        mountEntries([msg]);

        if (!provider) {
          msg.streaming = false;
          msg.content = `_供应商 ${member.providerId} 已不存在_`;
          msg.error = true;
          AI.AIStore.saveMessages();
          updateBubble(msg);
          continue;
        }

        try {
          const extraUser = r === 1 && order[0]?.id === member.id
            ? ""
            : "请你简洁地回应（或反驳 / 补充）前面已经发言的代理；如果是第一个发言就直接给观点。";
          const msgs = await AI.buildMessagesForMember(member, userText, attachments, { extraUser });
          await AI.chat({
            provider,
            model: member.model,
            messages: msgs,
            signal: getAbortSignal(),
            retry: { maxAttempts: 2, delayMs: 1200 },
            onDelta: (_d, full) => {
              msg.content = full;
              updateBubble(msg);
              scrollToBottom();
            },
            onReasoning: (_r, fullReasoning) => {
              msg.reasoning = fullReasoning;
              updateBubble(msg);
              scrollToBottom();
            },
          });
          msg.model = member.model;
        } catch (err) {
          if (err?.name === "AbortError") {
            msg.content += "\n\n_[已取消]_";
            msg.streaming = false;
            AI.AIStore.saveMessages();
            updateBubble(msg);
            return;
          }
          msg.content = formatAIError(err);
          msg.error = true;
        } finally {
          msg.streaming = false;
          AI.AIStore.saveMessages();
          updateBubble(msg);
        }
      }
    }
  }

  async function run(userText, attachments) {
    const cfg = getConfig();
    const members = (cfg.members || []).slice();
    if (!members.length) throw new Error("茶话会没有配置任何成员");

    const startMarker = {
      role: "system",
      councilDivider: true,
      content: cfg.mode === "broadcast" ? "🍵 广播" : cfg.mode === "debate" ? "🍵 辩论 · 第 1 轮" : "🍵 圆桌",
      ts: Date.now(),
      councilHidden: true,
    };
    AI.AIStore.messages.push(startMarker);
    mountEntries([startMarker]);

    if (cfg.mode === "broadcast") {
      await runBroadcast(members, userText, attachments);
    } else if (cfg.mode === "debate") {
      await runDebate(members, userText, attachments, cfg);
    } else if (cfg.mode === "roundtable") {
      await runRoundtable(members, userText, attachments, cfg);
    }
  }

  // 初始化状态同步并保留全局兼容钩子（供 js/app.js bootApp 调用）
  syncState();
  if (typeof window !== "undefined") {
    window.__syncCouncilBtnState = syncState;
  }
  if (typeof AI?.AIStore?.subscribe === "function") {
    AI.AIStore.subscribe("config", syncState);
  }

  return {
    openDialog,
    syncState,
    isActive,
    disable,
    validateBeforeSend,
    run,
    renderBubble,
    renderProgress,
    updateBubble,
    updateProgress,
  };
  };
})();
