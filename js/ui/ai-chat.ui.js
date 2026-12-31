/* Chat controller: messaging, streaming, model switching, drafts, and panel lifecycle. */
window.createAIChatUI = function (ctx, openSettingsOrOpts) {
  const { $, $$, toast, escapeHtml } = ctx;
  const opts = typeof openSettingsOrOpts === "function"
    ? { openSettings: openSettingsOrOpts, getCouncil: null }
    : (openSettingsOrOpts || {});
  const openAISettings = opts.openSettings || (() => {});
  const getCouncil = () => (typeof opts.getCouncil === "function" ? opts.getCouncil() : null);

  const panel = $("#ai-panel");
  const fab = $("#ai-fab");
  const messagesEl = $("#ai-messages");
  const input = $("#ai-input");
  const sendBtn = $("#ai-send");
  const stopBtn = $("#ai-stop");
  const tipEl = $("#ai-tip");
  const attachInput = $("#ai-attach-input");
  const attachPreview = $("#ai-attach-preview");
  const modelSel = $("#ai-model-select");
  const personaSel = $("#ai-persona-select");
  if (input) input.placeholder = "输入消息…";

  let attachments = [];
  let abortCtrl = null;
  let activeFindCtrl = null;
  let initialDraftRestored = false;
  let tipTimer = null;
  let draftSaveTimer = null;
  const draftAttachments = new Map();
  const thinkOpenPref = new WeakMap();

  function safeImgSrc(url) {
    if (window.AIMarkdown?.sanitizeImageUrl) {
      return window.AIMarkdown.sanitizeImageUrl(url, { allowRelative: true });
    }
    const u = String(url ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!u || /[\s"'<>]/.test(u)) return "";
    if (/^(?:https?:\/\/|blob:|\/(?!\/))/i.test(u)) return u;
    if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[a-z0-9.=+-]+)*,/i.test(u)) return u;
    return "";
  }

  function showTip(text, { error = false, duration = 0 } = {}) {
    clearTimeout(tipTimer);
    if (!tipEl) return;
    tipEl.classList.toggle("err", !!error);
    tipEl.textContent = text || "";
    if (duration > 0 && text) {
      tipTimer = setTimeout(() => {
        tipEl.classList.remove("err");
        tipEl.textContent = "";
      }, duration);
    }
  }

  function saveDraft() {
    const id = window.Archive?.Sessions.currentId() || "new";
    const workspace = AI.AIStore.data.workspace || {};
    const chat = workspace.chat || {};
    AI.AIStore.data.workspace = {
      ...workspace,
      chat: {
        ...chat,
        sessionId: id === "new" ? "" : id,
        prompt: input.value,
        drafts: { ...chat.drafts, [id]: input.value },
      },
    };
    draftAttachments.set(id, attachments.slice());
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(() => {
      AI.AIStore.save({ silent: true });
    }, 350);
  }

  function clearDraft(sessionId) {
    if (!sessionId) return;
    draftAttachments.delete(sessionId);
    const drafts = AI.AIStore.data.workspace?.chat?.drafts;
    if (drafts && Object.prototype.hasOwnProperty.call(drafts, sessionId)) {
      delete drafts[sessionId];
      AI.AIStore.save({ silent: true });
    }
  }

  function restoreDraft() {
    const id = window.Archive?.Sessions.currentId() || "new";
    input.value = AI.AIStore.data.workspace?.chat?.drafts?.[id] || "";
    attachments = draftAttachments.get(id) || [];
    renderAttachments();
    autoResize();
    saveDraft();
  }

  function setBusy(busy) {
    const isBusy = !!busy;
    fab?.classList?.toggle?.("is-busy", isBusy);
    messagesEl?.setAttribute?.("aria-busy", String(isBusy));
    panel.dispatchEvent(new CustomEvent("ai:state", { detail: { busy: isBusy } }));
  }

  function syncComposer() {
    const busy = !!abortCtrl;
    const probing = !!activeFindCtrl;
    const council = AI.AIStore.data.council;
    const councilOn = getCouncil()?.isActive?.() ?? (!!council?.enabled && (council.members?.length || 0) > 0);
    if (sendBtn) sendBtn.disabled = busy || panel.dataset.sessionBusy === "true" || (!input.value.trim() && !attachments.length);
    if (modelSel) modelSel.disabled = busy || probing || councilOn;
    if (personaSel) personaSel.disabled = busy || councilOn;
    setBusy(busy);
  }

  function emitAIVisibility(reason) {
    const isOpen = !panel.hidden;
    const expanded = panel.classList.contains("is-expanded");
    const detail = reason ? { open: isOpen, expanded, reason } : { open: isOpen, expanded };
    try {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent("ai:visibility", { detail }));
      }
    } catch (_) {}
  }

  function isDockedMode() {
    return (
      panel.classList.contains("is-docked") ||
      !!document.body?.classList?.contains?.("wing-ai-docked") ||
      !!document.body?.classList?.contains?.("wing-overlay-ai")
    );
  }

  function clearInlineGeometry() {
    panel.style.top = "";
    panel.style.left = "";
    panel.style.right = "";
    panel.style.bottom = "";
    panel.style.width = "";
    panel.style.height = "";
  }

  function isCoarseTouch() {
    return Boolean(window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches);
  }

  // ===== Mobile soft-keyboard visualViewport sync (iOS Safari 100dvh fix) =====
  let vvBound = false;
  function clearVisualViewportVars() {
    panel.style.setProperty?.("--ai-vvh", "");
    panel.style.setProperty?.("--ai-vv-top", "");
    if (panel.dataset && "vvActive" in panel.dataset) delete panel.dataset.vvActive;
  }
  function syncVisualViewport() {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv || panel.hidden || !isCoarseTouch()) {
      clearVisualViewportVars();
      return;
    }
    const mobilePanel = window.matchMedia?.("(max-width: 600px)")?.matches
      || window.matchMedia?.("(max-height: 500px)")?.matches
      || document.body.classList.contains("wing-overlay-ai");
    if (!mobilePanel) {
      clearVisualViewportVars();
      return;
    }
    const keyboardOpen = (window.innerHeight - vv.height) > 80 || vv.offsetTop > 0;
    if (!keyboardOpen) {
      clearVisualViewportVars();
      return;
    }
    panel.style.setProperty?.("--ai-vvh", `${Math.max(240, Math.round(vv.height))}px`);
    panel.style.setProperty?.("--ai-vv-top", `${Math.max(0, Math.round(vv.offsetTop))}px`);
    panel.dataset.vvActive = "true";
    scrollToBottom();
  }
  function bindVisualViewport(enable) {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv || typeof vv.addEventListener !== "function") return;
    if (enable && !vvBound) {
      vv.addEventListener("resize", syncVisualViewport);
      vv.addEventListener("scroll", syncVisualViewport);
      vvBound = true;
      syncVisualViewport();
    } else if (!enable && vvBound) {
      vv.removeEventListener("resize", syncVisualViewport);
      vv.removeEventListener("scroll", syncVisualViewport);
      vvBound = false;
      clearVisualViewportVars();
    }
  }

  // ===== Panel floating geometry (skipped when docked, overlay, expanded, or mobile) =====
  const PANEL_GEOM_KEY = "sakura_nav_ai_panel_geom_v1";
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

  function loadPanelGeometry() {
    if (isDockedMode()) {
      clearInlineGeometry();
      return;
    }
    if (window.matchMedia?.("(max-width: 600px)")?.matches || panel.classList.contains("is-expanded")) return;
    try {
      const raw = localStorage.getItem(PANEL_GEOM_KEY);
      if (!raw) return;
      const g = JSON.parse(raw);
      if (!g || typeof g !== "object") return;
      const vw = window.innerWidth, vh = window.innerHeight;
      const w = clamp(+g.width || 1080, Math.min(680, vw - 32), vw - 32);
      const h = clamp(+g.height || vh - 32, 360, vh);
      const top = clamp(+g.top || 16, 0, vh - h);
      const left = clamp(+g.left || (vw - w - 16), 0, vw - w);
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      panel.style.top = top + "px";
      panel.style.left = left + "px";
      panel.style.width = w + "px";
      panel.style.height = h + "px";
    } catch (_) {}
  }

  function savePanelGeometry() {
    if (isDockedMode() || window.matchMedia?.("(max-width: 600px)")?.matches || panel.classList.contains("is-expanded")) return;
    const r = panel.getBoundingClientRect();
    if (r.width < 100 || r.height < 100) return;
    try {
      localStorage.setItem(PANEL_GEOM_KEY, JSON.stringify({
        top: Math.round(r.top), left: Math.round(r.left),
        width: Math.round(r.width), height: Math.round(r.height),
      }));
    } catch (_) {}
  }

  function resetPanelGeometry() {
    try { localStorage.removeItem(PANEL_GEOM_KEY); } catch (_) {}
    clearInlineGeometry();
  }

  // Titlebar drag (floating mode only)
  const head = panel.querySelector(".ai-head");
  if (head) {
    let dragging = false;
    let startMouseX = 0, startMouseY = 0, startTop = 0, startLeft = 0;

    head.addEventListener("mousedown", (e) => {
      if (isDockedMode() || panel.classList.contains("is-expanded") || window.matchMedia?.("(max-width: 600px)")?.matches) return;
      if (e.target.closest("button, select, input, textarea, label, .ai-tool-btn, .ai-model-status")) return;
      if (e.button !== 0) return;
      dragging = true;
      const r = panel.getBoundingClientRect();
      startTop = r.top; startLeft = r.left;
      startMouseX = e.clientX; startMouseY = e.clientY;
      panel.style.right = "auto"; panel.style.bottom = "auto";
      panel.style.top = startTop + "px"; panel.style.left = startLeft + "px";
      panel.style.width = r.width + "px"; panel.style.height = r.height + "px";
      panel.classList.add("ai-dragging");
      e.preventDefault();
    });

    document.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const vw = window.innerWidth, vh = window.innerHeight;
      const w = panel.offsetWidth;
      panel.style.top = clamp(startTop + (e.clientY - startMouseY), 0, vh - 60) + "px";
      panel.style.left = clamp(startLeft + (e.clientX - startMouseX), -w + 120, vw - 120) + "px";
    });

    document.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      panel.classList.remove("ai-dragging");
      savePanelGeometry();
    });

    head.addEventListener("contextmenu", (e) => {
      if (isDockedMode() || e.target.closest("button, select, input, textarea, .ai-tool-btn")) return;
      e.preventDefault();
      if (confirm("把 AI 面板复位到默认位置和大小？")) {
        resetPanelGeometry();
        toast?.("AI 面板已复位");
      }
    });
  }

  if (typeof ResizeObserver === "function") {
    let saveTimer = null;
    new ResizeObserver(() => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { if (!panel.hidden) savePanelGeometry(); }, 250);
    }).observe(panel);
  }

  if (typeof MutationObserver === "function") {
    let lastExpanded = panel.classList.contains("is-expanded");
    let lastDocked = panel.classList.contains("is-docked");
    new MutationObserver(() => {
      const expanded = panel.classList.contains("is-expanded");
      const docked = panel.classList.contains("is-docked");
      if (docked && !lastDocked) clearInlineGeometry();
      const expandedChanged = expanded !== lastExpanded;
      const dockChanged = docked !== lastDocked;
      lastExpanded = expanded;
      lastDocked = docked;
      if (expandedChanged) emitAIVisibility("expand");
      else if (dockChanged) {
        if (!expanded && !panel.hidden) clearInlineGeometry();
        emitAIVisibility("dock-change");
      }
    }).observe(panel, { attributes: true, attributeFilter: ["class"] });
  }

  function open() {
    panel.hidden = false;
    document.body?.classList?.toggle?.("ai-open", true);
    fab?.classList?.toggle?.("active", true);
    emitAIVisibility("open");
    loadPanelGeometry();
    if (!initialDraftRestored) {
      const chat = AI.AIStore.data.workspace?.chat;
      if (!window.Archive?.Sessions.currentId() && chat?.sessionId) window.Archive?.Sessions.setCurrentId(chat.sessionId);
      const id = window.Archive?.Sessions.currentId() || "new";
      input.value = chat?.drafts?.[id] ?? chat?.prompt ?? input.value;
      initialDraftRestored = true;
    }
    fab?.classList?.remove?.("has-new");
    autoResize();
    bindVisualViewport(true);
    setTimeout(() => { if (!panel.hidden && (!panel.dataset.aiMode || panel.dataset.aiMode === "chat") && !isCoarseTouch()) input.focus(); }, 100);
    refreshPersonaOptions();
    refreshModelOptions();
    renderMessages();
    syncComposer();
    getCouncil()?.syncState?.();
    panel.dispatchEvent(new Event("ai:opened"));
  }

  function close() {
    panel.hidden = true;
    bindVisualViewport(false);
    document.body?.classList?.toggle?.("ai-open", false);
    fab?.classList?.toggle?.("active", false);
    emitAIVisibility("close");
    fab?.focus?.({ preventScroll: true });
  }

  window.addEventListener("nav:ai:compose", (event) => {
    const request = event.detail || {};
    if (window.AIWorkspace) window.AIWorkspace.open("chat");
    else open();
    const text = String(request.text || "").trim();
    if (!text) { request.accepted = true; return; }
    if (abortCtrl || panel.dataset.sessionBusy === "true") { request.error = "AI 正在回复，请稍后再发。"; return; }
    if (input.value.trim() || attachments.length) { request.error = "AI 输入框已有草稿，请先处理草稿。"; return; }
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    request.accepted = true;
    send();
  });

  // ===== Persona & Cross-Provider Model Selectors =====
  const MODEL_SEP = "::";

  function encodeModelChoice(providerId, model) {
    return `${providerId}${MODEL_SEP}${model}`;
  }

  function decodeModelChoice(raw) {
    const str = String(raw || "");
    const idx = str.indexOf(MODEL_SEP);
    if (idx < 0) return { providerId: AI.AIStore.data.currentProviderId || "", model: str };
    return { providerId: str.slice(0, idx), model: str.slice(idx + MODEL_SEP.length) };
  }

  function refreshPersonaOptions() {
    if (!personaSel) return;
    personaSel.innerHTML = (AI.AIStore.data.personas || []).map((p) =>
      `<option value="${escapeHtml(p.id)}" ${p.id === AI.AIStore.data.currentPersonaId ? "selected" : ""}>${escapeHtml(p.name)}</option>`
    ).join("");
  }

  function modelOptionPrefix(p, m) {
    const st = AI.getModelStatus(p, m);
    if (st.kind === "cold") return "❄ ";
    if (st.kind === "error") return "⚠ ";
    if (st.kind === "ok") return "✓ ";
    return "· ";
  }

  function refreshModelOptions() {
    if (!modelSel) return;
    const providers = AI.AIStore.data.providers || [];
    if (!providers.length) {
      modelSel.innerHTML = `<option value="">请先添加供应商</option>`;
      refreshModelStatus();
      return;
    }
    const matched = providers.find((p) => p.id === AI.AIStore.data.currentProviderId);
    const activeProvider = matched || providers[0];
    if (AI.AIStore.data.currentProviderId !== activeProvider.id) {
      AI.AIStore.data.currentProviderId = activeProvider.id;
    }
    const baseModels = (activeProvider.models?.length ? activeProvider.models : [activeProvider.defaultModel || "default"]).filter(Boolean);
    let curModel = AI.AIStore.data.currentModel;
    if (!curModel) {
      curModel = baseModels[0] || "";
      AI.AIStore.data.currentModel = curModel;
    }

    const modelsFor = (p) => {
      const list = (p.models?.length ? p.models : [p.defaultModel || "default"]).filter(Boolean);
      if (p.id === activeProvider.id && curModel && !list.includes(curModel)) {
        return [curModel, ...list];
      }
      return list;
    };

    if (providers.length === 1) {
      const p = providers[0];
      const list = modelsFor(p);
      modelSel.innerHTML = list.map((m) =>
        `<option value="${escapeHtml(encodeModelChoice(p.id, m))}" ${m === curModel ? "selected" : ""}>${escapeHtml(modelOptionPrefix(p, m) + m)}</option>`
      ).join("");
    } else {
      modelSel.innerHTML = providers.map((p) => {
        const list = modelsFor(p);
        const options = list.map((m) => {
          const selected = p.id === activeProvider.id && m === curModel ? "selected" : "";
          return `<option value="${escapeHtml(encodeModelChoice(p.id, m))}" ${selected}>${escapeHtml(modelOptionPrefix(p, m) + m)}</option>`;
        }).join("");
        return `<optgroup label="${escapeHtml(p.name || p.id)}">${options}</optgroup>`;
      }).join("");
    }
    refreshModelStatus();
  }

  function refreshModelStatus() {
    if (!modelSel) return;
    const providers = AI.AIStore.data.providers || [];
    const byId = new Map(providers.map((p) => [p.id, p]));
    Array.from(modelSel.options || []).forEach((opt) => {
      if (!opt.value) return;
      const { providerId, model } = decodeModelChoice(opt.value);
      const prov = byId.get(providerId) || AI.AIStore.currentProvider();
      opt.textContent = (prov ? modelOptionPrefix(prov, model) : "· ") + model;
    });
    const p = AI.AIStore.currentProvider();
    const cur = AI.AIStore.data.currentModel;
    if (!p || !cur) {
      modelSel.title = "选择模型（每条选项前的 ✓/❄/⚠/· 表示最近一次状态）";
      return;
    }
    const st = AI.getModelStatus(p, cur);
    let detail = "· 未测";
    if (st.kind === "ok") detail = `✓ 可用（约 ${Math.max(1, Math.round(st.ageMs / 60000))} 分钟前成功）`;
    else if (st.kind === "cold") detail = `❄ 冷却中（约 ${Math.ceil(st.remainingMs / 60000)} 分钟后恢复）`;
    else if (st.kind === "error") detail = `⚠ 出错：${(st.msg || "").slice(0, 120)}`;
    modelSel.title = `${p.name || p.id} · ${cur}\n${detail}`;
  }

  personaSel?.addEventListener("change", () => {
    AI.AIStore.data.currentPersonaId = personaSel.value;
    AI.AIStore.save();
  });

  modelSel?.addEventListener("change", () => {
    const { providerId, model } = decodeModelChoice(modelSel.value);
    if (typeof AI.AIStore.selectModel === "function") {
      AI.AIStore.selectModel(providerId, model);
    } else {
      if (providerId) AI.AIStore.data.currentProviderId = providerId;
      AI.AIStore.data.currentModel = model;
      AI.AIStore.save();
    }
    refreshModelStatus();
  });

  setInterval(refreshModelStatus, 30 * 1000);
  document.addEventListener("ai:config-changed", () => {
    refreshPersonaOptions();
    refreshModelOptions();
    getCouncil()?.syncState?.();
    syncComposer();
  });

  $("#ai-refresh-models")?.addEventListener("click", async () => {
    const p = AI.AIStore.currentProvider();
    if (!p) { toast("请先在 AI 设置中添加供应商"); return; }
    showTip("正在拉取模型列表…");
    try {
      const ms = await AI.fetchModels(p);
      p.models = ms;
      AI.AIStore.save();
      refreshModelOptions();
      showTip(`已加载 ${ms.length} 个模型`, { duration: 2500 });
    } catch (e) {
      showTip("拉取失败：" + String(e.message || e).slice(0, 120), { error: true, duration: 4000 });
    }
  });

  $("#ai-find-model")?.addEventListener("click", async () => {
    if (activeFindCtrl) { activeFindCtrl.abort(); return; }
    const p = AI.AIStore.currentProvider();
    if (!p) { toast("请先在 AI 设置中添加供应商"); return; }
    if (!(p.models || []).filter(Boolean).length) { toast("请先刷新模型列表"); return; }
    const findBtn = $("#ai-find-model");
    findBtn.disabled = true;
    findBtn.classList.add("spinning");
    const findCtrl = new AbortController();
    activeFindCtrl = findCtrl;
    syncComposer();
    try {
      const live = await AI.findAvailableModel({
        provider: p,
        signal: findCtrl.signal,
        prefer: AI.AIStore.data.currentModel,
        onProgress: ({ index, total, model: m, status }) => {
          if (status === "probing") showTip(`探测 ${index}/${total}：${m}`);
          else if (status === "cooldown") showTip(`${m} 冷却中，跳过…`);
          else if (status === "ok") showTip(`已选用 ${m}`);
          else if (status === "error") showTip(`${m} 不可用，继续…`);
        },
      });
      if (live) {
        if (AI.AIStore.data.currentProviderId === p.id) {
          if (typeof AI.AIStore.selectModel === "function") AI.AIStore.selectModel(p.id, live);
          else { AI.AIStore.data.currentModel = live; AI.AIStore.save(); }
        }
        refreshModelOptions();
        showTip(`已切到可用模型：${live}`, { duration: 4000 });
      } else {
        showTip("所有模型都不可用，建议换一家供应商或稍后再试", { error: true, duration: 6000 });
      }
    } catch (e) {
      showTip(e.name === "AbortError" ? "已取消探测" : ("探测失败：" + (e.message || "").slice(0, 120)), { error: true, duration: 4000 });
    } finally {
      activeFindCtrl = null;
      findBtn.disabled = false;
      findBtn.classList.remove("spinning");
      syncComposer();
      try { refreshModelOptions(); } catch (_) {}
    }
  });

  $("#ai-clear")?.addEventListener("click", () => {
    if (abortCtrl || panel.dataset.sessionBusy === "true") { toast("请先停止生成或等待会话就绪"); return; }
    if (!confirm("清空当前会话？对话历史不可恢复。")) return;
    AI.AIStore.messages = [];
    AI.AIStore.saveMessages();
    renderMessages();
  });

  $("#ai-export")?.addEventListener("click", () => {
    const msgs = Array.isArray(AI.AIStore?.messages) ? AI.AIStore.messages : [];
    if (!msgs.length) { toast("当前对话为空，无可导出"); return; }
    try {
      const md = aiMessagesToMarkdown(msgs);
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const ts = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const fname = `ai-chat-${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}-${pad(ts.getHours())}${pad(ts.getMinutes())}.md`;
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast("已导出 " + fname);
    } catch (e) {
      toast("导出失败：" + (e?.message || e));
    }
  });

  function aiMessagesToMarkdown(messages) {
    const lines = [];
    const title = window.Store?.data?.siteTitle || document.title || "AI 对话";
    lines.push(`# ${title} · AI 对话记录`, "", `> 导出时间：${new Date().toLocaleString()}`);
    const cur = AI.AIStore?.data;
    if (cur?.currentProviderId) {
      const p = (cur.providers || []).find((x) => x.id === cur.currentProviderId);
      if (p) lines.push(`> 当前供应商：${p.name || p.id} · 模型：${cur.currentModel || p.defaultModel || "—"}`);
    }
    lines.push("", "---", "");
    for (const m of messages) {
      if (m.councilDivider || m.councilProgress) continue;
      const roleLabel = m.role === "user"
        ? "用户"
        : m.councilMember
          ? `${m.councilMember.emoji || ""} ${m.councilMember.label || "代理"}`.trim()
          : (m.role === "assistant" ? "助手" : m.role);
      lines.push(`## ${roleLabel}`, "");
      if (m.reasoning) {
        lines.push("<details><summary>思考过程</summary>", "", m.reasoning, "", "</details>", "");
      }
      if (Array.isArray(m.imageResults) && m.imageResults.length) {
        const meta = m.imageMeta || {};
        if (meta.prompt) lines.push(`**提示词：** ${meta.prompt}`, "");
        m.imageResults.forEach((r, i) => {
          if ((r.status === "done" || r.status === "success") && (r.url || r.dataUrl)) lines.push(`![image-${i + 1}](${r.url || r.dataUrl})`);
          else if (r.status === "error") lines.push(`> 第 ${i + 1} 张生成失败：${r.error || "未知错误"}`);
        });
        lines.push("");
        continue;
      }
      const text = typeof m.content === "string" ? m.content : (m.content?.text || "");
      lines.push(text || "*(无内容)*", "");
    }
    return lines.join("\n");
  }

  $("#ai-close")?.addEventListener("click", close);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || panel.hidden) return;
    if (document.querySelector("dialog[open]")) return;
    if (activeFindCtrl) {
      e.preventDefault();
      activeFindCtrl.abort();
      return;
    }
    e.preventDefault();
    close();
  });

  // Opening AI settings keeps the panel open (modal dialog stacks cleanly on top)
  $("#ai-open-settings")?.addEventListener("click", () => openAISettings());
  fab?.addEventListener("click", open);

  // ===== Attachments: picker, drag-drop, and clipboard image paste =====
  async function ingestFiles(files) {
    let added = 0;
    for (const f of files || []) {
      try {
        const att = await AI.fileToAttachment(f);
        attachments.push(att);
        added++;
        if (att?.type === "image" && att.dataUrl && window.Archive?.Gallery) {
          window.Archive.Gallery.add({
            source: "uploaded",
            dataUrl: att.dataUrl,
            name: att.name || "",
            mime: f.type || "image/png",
            bytes: f.size || 0,
          }).catch(() => {});
        }
      } catch (err) {
        toast("读取失败：" + (err?.message || err));
      }
    }
    if (added) {
      renderAttachments();
      saveDraft();
    }
  }

  attachInput?.addEventListener("change", async () => {
    const files = [...(attachInput.files || [])];
    attachInput.value = "";
    await ingestFiles(files);
  });

  input?.addEventListener("paste", (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const files = items
      .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    ingestFiles(files);
  });

  function renderAttachments() {
    if (!attachPreview) return;
    attachPreview.innerHTML = "";
    attachments.forEach((a, i) => {
      const el = document.createElement("span");
      el.className = "ai-attach-item";
      const safeUrl = a.type === "image" ? safeImgSrc(a.dataUrl) : "";
      el.innerHTML = safeUrl
        ? `<img src="${escapeHtml(safeUrl)}" alt="附件预览"><span class="name">${escapeHtml(a.name)}</span><button class="x" data-i="${i}" type="button" aria-label="移除 ${escapeHtml(a.name)}">×</button>`
        : `<span class="name">${escapeHtml(a.name)}</span><button class="x" data-i="${i}" type="button" aria-label="移除 ${escapeHtml(a.name)}">×</button>`;
      attachPreview.appendChild(el);
    });
    syncComposer();
  }

  attachPreview?.addEventListener("click", (e) => {
    const b = e.target.closest(".x");
    if (!b) return;
    attachments.splice(+b.dataset.i, 1);
    renderAttachments();
    saveDraft();
  });

  panel.addEventListener("dragover", (e) => {
    if (panel.dataset.aiMode && panel.dataset.aiMode !== "chat") return;
    e.preventDefault();
  });
  panel.addEventListener("drop", async (e) => {
    if (panel.dataset.aiMode && panel.dataset.aiMode !== "chat") return;
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    await ingestFiles([...e.dataTransfer.files]);
  });

  // ===== Composer interactions =====
  input?.addEventListener("keydown", (e) => {
    if (abortCtrl) return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  input?.addEventListener("input", autoResize);

  function autoResize() {
    if (!input) return;
    input.style.height = "auto";
    const nextHeight = Math.min(input.scrollHeight, 140);
    input.style.height = nextHeight + "px";
    input.style.overflowY = input.scrollHeight > 140 ? "auto" : "hidden";
    syncComposer();
  }

  sendBtn?.addEventListener("click", send);
  stopBtn?.addEventListener("click", () => { abortCtrl?.abort(); });

  // ===== Core Send Flow (kept cleanly bounded for unit testability) =====
    async function send() {
      if (abortCtrl || panel.dataset.sessionBusy === "true") return;
      const text = input.value.trim();
      if (!text && !attachments.length) return;
      scrollToBottom(true);
      const councilCtrl = typeof getCouncil === "function" ? getCouncil() : null;
      const councilCfg = AI.AIStore.data.council;
      const councilOn = councilCtrl ? councilCtrl.isActive() : (!!councilCfg?.enabled && (councilCfg.members || []).length > 0);
      let provider = null;
      let model = "";
      if (!councilOn) {
        provider = AI.AIStore.currentProvider();
        if (!provider) {
          tipEl.classList.add("err");
          tipEl.textContent = "请先在 AI 设置中添加供应商";
          setTimeout(() => { tipEl.classList.remove("err"); tipEl.textContent = ""; }, 3500);
          return;
        }
        model = AI.AIStore.data.currentModel || provider.defaultModel;
        if (!model) { toast("请先选择模型"); return; }
      } else if (councilCtrl) {
        const errMsg = councilCtrl.validateBeforeSend();
        if (errMsg) {
          tipEl.classList.add("err");
          tipEl.textContent = errMsg;
          setTimeout(() => { tipEl.classList.remove("err"); tipEl.textContent = ""; }, 4500);
          return;
        }
      }

      const userMsg = {
        role: "user",
        content: text,
        ts: Date.now(),
        attachments: attachments.map((a) => a.type === "image"
          ? { type: "image", name: a.name, dataUrl: a.dataUrl }
          : { type: "text", name: a.name, text: (a.text || "").slice(0, 500) + (a.text?.length > 500 ? "…" : "") }),
      };
      AI.AIStore.messages.push(userMsg);
      AI.AIStore.saveMessages();

      const currentAttachments = attachments.slice();
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      attachments = [];
      renderAttachments();
      saveDraft();
      autoResize();
      stopBtn.hidden = false;
      sendBtn.hidden = true;
      panel.classList.add("is-sending");
      abortCtrl = new AbortController();
      syncComposer();

      if (councilOn && councilCtrl) {
        try {
          await councilCtrl.run(text, currentAttachments);
        } catch (err) {
          if (err?.name !== "AbortError") {
            tipEl.classList.add("err");
            tipEl.textContent = (err.message || "茶话会出错").replace(/\s+/g, " ").slice(0, 160);
            setTimeout(() => { tipEl.classList.remove("err"); tipEl.textContent = ""; }, 6000);
          }
        } finally {
          abortCtrl = null;
          stopBtn.hidden = true;
          sendBtn.hidden = false;
          panel.classList.remove("is-sending");
          syncComposer();
          try { refreshModelStatus(); } catch (_) {}
          try { councilCtrl.syncState(); } catch (_) {}
        }
        return;
      }

      const asstMsg = { role: "assistant", content: "", reasoning: "", ts: Date.now(), streaming: true };
      AI.AIStore.messages.push(asstMsg);
      renderMessages();
      tipEl.textContent = "";

      const allModels = (provider.models || []).filter(Boolean);
      const dedupe = new Set();
      const orderedAll = [model, ...allModels].filter((m) => {
        if (!m || dedupe.has(m)) return false;
        dedupe.add(m); return true;
      });
      const ranked = AI.rankModels(provider, orderedAll);
      let chain = ranked.fresh.length ? [...ranked.fresh, ...ranked.cold] : ranked.ordered;

      if (AI.AIStore.data.smartMode && ranked.cold.includes(model)) {
        try {
          tipEl.textContent = "智能模式：探测可用模型…";
          const live = await AI.findAvailableModel({
            provider,
            signal: abortCtrl.signal,
            prefer: model,
            onProgress: ({ index, total, model: m, status }) => {
              tipEl.textContent =
                status === "probing" ? `智能模式：探测 ${index}/${total} «${m}»…` :
                status === "cooldown" ? `«${m}» 冷却中，跳过…` :
                status === "ok" ? `已选用 «${m}»` : tipEl.textContent;
            },
          });
          if (live) chain = [live, ...chain.filter((m) => m !== live)];
        } catch (_) {}
      }

      let usedModel = chain[0];
      let succeeded = false;
      let lastErr = null;
      let attemptIdx = 0;

      try {
        const msgs = await AI.buildMessages(text, currentAttachments);
        let prevModel = null;
        const visited = new Set();
        while (chain.length) {
          const tryModel = chain.shift();
          if (!tryModel || visited.has(tryModel)) continue;
          visited.add(tryModel);
          const myUp = AI.upstreamMap[provider.id + "::" + tryModel];
          if (myUp && (AI.cooldownLedger[myUp] || 0) > Date.now()) continue;
          attemptIdx++;
          if (attemptIdx > 1) {
            tipEl.textContent = `「${prevModel}」冷却中，正在切到「${tryModel}」重试…`;
            asstMsg.content = "";
            asstMsg.reasoning = "";
            renderMessages();
          }
          try {
            await AI.chat({
              provider, model: tryModel, messages: msgs, signal: abortCtrl.signal,
              retry: {
                maxAttempts: 2,
                delayMs: 1200,
                onRetry: (n, total) => {
                  tipEl.textContent = `「${tryModel}」凭据冷却，重试 ${n}/${total - 1}…`;
                },
              },
              onReasoning: (_r, fullR) => {
                asstMsg.reasoning = fullR;
                scheduleLastBubbleRender(asstMsg);
              },
              onDelta: (_d, full) => {
                asstMsg.content = full;
                scheduleLastBubbleRender(asstMsg);
              },
            });
            usedModel = tryModel;
            succeeded = true;
            break;
          } catch (err) {
            lastErr = err;
            prevModel = tryModel;
            if (err.name === "AbortError") break;
            const cool = AI.isCooldownError(err);
            const gw = AI.isGatewayError(err);
            if (!cool && !gw) break;
            if (cool) AI.recordCooldown(provider, tryModel, err);
          }
        }

        if (succeeded) {
          asstMsg.streaming = false;
          asstMsg.model = usedModel;
          if (usedModel !== model) {
            asstMsg.routedFrom = model;
            asstMsg.routedTo = usedModel;
          }
          const actions = AI.parseActions(asstMsg.content);
          if (actions.length) asstMsg.actions = actions;
          if (actions.length && AI.AIStore.data.autoApply) {
            const r = AI.applyActions(actions);
            asstMsg.applied = true;
            asstMsg.appliedResult = r;
            toast(`已自动执行 ${r.ok} 项指令`);
          }
          AI.AIStore.saveMessages();
          renderMessages();
          tipEl.textContent = "";
        } else {
          throw lastErr || new Error("未知错误");
        }
      } catch (err) {
        asstMsg.streaming = false;
        if (err.name === "AbortError") { asstMsg.content += "\n\n_[已停止生成]_"; asstMsg.cancelled = true; }
        else { asstMsg.content = formatAIError(err); asstMsg.error = true; }
        AI.AIStore.saveMessages();
        renderMessages();
        tipEl.classList.toggle("err", err.name !== "AbortError");
        tipEl.textContent = err.name === "AbortError" ? "已停止，已生成的内容已保留" : (err.message || "网络错误").replace(/\s+/g, " ").slice(0, 160);
        setTimeout(() => { tipEl.classList.remove("err"); tipEl.textContent = ""; }, 6000);
      } finally {
        abortCtrl = null;
        stopBtn.hidden = true;
        sendBtn.hidden = false;
        panel.classList.remove("is-sending");
        syncComposer();
        try { refreshModelStatus(); } catch (_) {}
      }
    }

    function renderMessages() {
      if (_lastBubbleRaf) { cancelAnimationFrame(_lastBubbleRaf); _lastBubbleRaf = 0; }
      const ms = AI.AIStore.messages || [];
      const previousScroll = messagesEl.scrollTop;
      if (!ms.length) {
        messagesEl.innerHTML = `<div class="ai-empty">
          <span class="ai-empty-eyebrow">闲然 · AI 助手</span>
          <h2>从一个想法开始</h2>
          <p>整理书签、拆解问题，或继续还没写完的想法。</p>
          ${!AI.AIStore.currentProvider() ? '<button type="button" class="ai-setup-btn" data-ai-setup>配置 AI 供应商</button>' : ""}
          <div class="ai-suggestions">
            <button type="button" data-ai-suggest="帮我整理当前导航页的分组，先给出建议，不要直接修改。"><strong>整理导航</strong><span>让常用网站更好找</span></button>
            <button type="button" data-ai-suggest="帮我把下面的想法拆成可执行的步骤："><strong>梳理思路</strong><span>把想法变成下一步</span></button>
            <button type="button" data-ai-suggest="请帮我总结这份材料，提炼重点和待办事项。"><strong>读懂材料</strong><span>上传文件，提炼重点</span></button>
          </div></div>`;
        _stickBottom = true;
        if (jumpBtn) jumpBtn.hidden = true;
        return;
      }

      const councilCtrl = getCouncil();
      messagesEl.innerHTML = "";
      ms.forEach((m, idx) => {
        if (m.councilDivider) {
          const wrap = document.createElement("div");
          wrap.className = "ai-msg ai-msg-divider";
          wrap.dataset.idx = idx;
          wrap.innerHTML = `<div class="ai-council-round-divider"><span>${escapeHtml(m.content || "")}</span></div>`;
          messagesEl.appendChild(wrap);
          return;
        }
        if (m.councilProgress) {
          const wrap = document.createElement("div");
          wrap.className = "ai-msg ai-msg-progress";
          wrap.dataset.idx = idx;
          wrap.innerHTML = councilCtrl ? councilCtrl.renderProgress(m) : "";
          messagesEl.appendChild(wrap);
          return;
        }
        const isCouncil = !!m.councilMember;
        const el = document.createElement("div");
        el.className = "ai-msg " + m.role + (isCouncil ? " is-council" : "") + (m.error ? " is-error" : "");
        el.dataset.idx = idx;
        if (m.ts) el.dataset.time = new Date(m.ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
        if (isCouncil) el.style.setProperty("--member-color", m.councilMember.color || "#ff6b8a");
        el.innerHTML = `
          <div class="ai-avatar">${m.role === "user" ? "我" : (isCouncil ? escapeHtml(m.councilMember.emoji || "✦") : (window.AstralIcons?.markup("star") || "✦"))}</div>
          <div class="ai-bubble"></div>
        `;
        const bubble = el.querySelector(".ai-bubble");
        if (m.role === "user") {
          bubble.innerHTML = renderUserContent(m) + userActionsHtml();
        } else if (isCouncil) {
          bubble.innerHTML = councilCtrl ? councilCtrl.renderBubble(m) : renderAssistantContent(m.content, m);
          if ((m.content || m.reasoning) && !m.streaming) bubble.insertAdjacentHTML("beforeend", msgActionsHtml(m, false));
        } else {
          bubble.innerHTML = renderAssistantContent(m.content, m);
          if ((m.content || m.reasoning) && !m.streaming) bubble.insertAdjacentHTML("beforeend", msgActionsHtml(m, true));
        }
        if (m.role !== "user" && bubble.querySelector(".ai-img-card-wrap, .ai-img-figure, .ai-inline-video")) {
          el.classList.add("has-media");
        }
        messagesEl.appendChild(el);
      });
      if (!_stickBottom) messagesEl.scrollTop = previousScroll;
      scrollToBottom();
    }

  function renderUserContent(m) {
    let html = `<div class="ai-user-text">${escapeHtml(m.content || "").replace(/\n/g, "<br>")}</div>`;
    if (m.attachments?.length) {
      html += `<div class="ai-user-attachments">` +
        m.attachments.map((a) => {
          const safeUrl = a.type === "image" ? safeImgSrc(a.dataUrl) : "";
          return safeUrl
            ? `<figure class="ai-img-figure" style="margin:0">
                 <img class="ai-inline-img" src="${escapeHtml(safeUrl)}" alt="${escapeHtml(a.name || "")}" style="max-height:140px" />
                 <div class="ai-img-tools">
                   <button type="button" class="ai-img-btn" data-img-act="open" title="新窗口打开">↗</button>
                   <button type="button" class="ai-img-btn" data-img-act="download" title="下载">⬇</button>
                 </div>
               </figure>`
            : `<span class="ai-attach-item">📄 ${escapeHtml(a.name)}</span>`;
        }).join("") + `</div>`;
    }
    return html;
  }

  function renderLegacyImageCard(msg) {
    const meta = msg.imageMeta || {};
    const results = msg.imageResults || [];
    const pills = [
      meta.model && `<span class="ai-img-pill">${escapeHtml(meta.model)}</span>`,
      meta.size && `<span class="ai-img-pill">${escapeHtml(meta.size.toUpperCase())}</span>`,
    ].filter(Boolean).join("");
    const gridCls = results.length === 1 ? "ai-img-grid one" : "ai-img-grid many";
    const cards = results.map((r, i) => {
      const status = ["success", "partial", "error", "cancelled"].includes(r.status) ? r.status : "cancelled";
      if (status === "success" || status === "partial") {
        const safeUrl = safeImgSrc(r.dataUrl || r.url);
        if (!safeUrl) {
          return `<figure class="ai-img-card error"><div class="ai-img-err-text">图片地址无效</div></figure>`;
        }
        return `<figure class="ai-img-card ${status}">
          <img class="ai-img-thumb" src="${escapeHtml(safeUrl)}" alt="生图结果 #${i + 1}" title="点击查看大图" />
          <div class="ai-img-actions">
            <a class="ai-img-act" href="${escapeHtml(safeUrl)}" download="sakura-image-${i + 1}.png" title="下载" aria-label="下载">⬇</a>
            <button type="button" class="ai-img-act" data-img-act="seed-prompt" title="复制提示词到输入框" aria-label="复制提示词">✎</button>
          </div>
        </figure>`;
      }
      if (status === "error") {
        return `<figure class="ai-img-card error"><div class="ai-img-err-text">${escapeHtml(r.error || "处理失败")}</div></figure>`;
      }
      return `<figure class="ai-img-card cancelled"><div class="ai-img-cancel-text">已取消</div></figure>`;
    }).join("");
    return `<div class="ai-img-card-wrap">${pills ? `<div class="ai-img-pills">${pills}</div>` : ""}<div class="${gridCls}">${cards}</div></div>`;
  }

  function renderAssistantContent(text, msg) {
    if (msg?.imageResults?.length) return renderLegacyImageCard(msg);

    const rawText = String(text || "");
    const extracted = window.AIMarkdown?.extractThinkBlocks
      ? window.AIMarkdown.extractThinkBlocks(rawText)
      : { reasoning: "", content: rawText, thinkingInProgress: false };

    const combinedReasoning = [msg?.reasoning || "", extracted.reasoning || ""].filter(Boolean).join("\n\n").trim();
    const bodyText = extracted.content;
    const isThinkingPhase = !!msg?.streaming && !bodyText.trim() && (!!combinedReasoning || extracted.thinkingInProgress);
    const waitingFirstToken = !!msg?.streaming && !bodyText.trim() && !combinedReasoning;

    let html = "";
    if (msg?.routedTo && msg.routedFrom && msg.routedTo !== msg.routedFrom) {
      html += `<div class="ai-route-note">已从 <code>${escapeHtml(msg.routedFrom)}</code> 自动切换至 <b>${escapeHtml(msg.routedTo)}</b></div>`;
    }
    if (combinedReasoning && window.AIMarkdown?.renderThinking) {
      const userPref = msg && typeof msg === "object" && thinkOpenPref.has(msg) ? thinkOpenPref.get(msg) : null;
      html += window.AIMarkdown.renderThinking(combinedReasoning, {
        streaming: isThinkingPhase,
        open: userPref !== null ? userPref : isThinkingPhase,
      });
    }

    if (waitingFirstToken) {
      html += `<div class="ai-thinking" aria-label="正在思考"><span></span><span></span><span></span></div>`;
    } else if (bodyText.trim()) {
      let bodyHtml = AI.renderMarkdown(bodyText, { skipThink: true });
      // Fallback for plain <pre><code> blocks if AIMarkdown wasn't loaded
      if (!bodyHtml.includes('class="ai-code"')) {
        bodyHtml = bodyHtml.replace(/<pre><code class="lang-([^"]*)">([\s\S]*?)<\/code><\/pre>/g, (_m, lang, code) =>
          `<div class="ai-code"><div class="ai-code-head"><span class="ai-code-lang">${lang || "text"}</span><button type="button" class="ai-code-copy" data-act="copy-code" title="复制这段代码">复制</button></div><pre><code class="lang-${lang}">${code}</code></pre></div>`);
      }
      html += bodyHtml;
    }

    if (msg?.streaming && bodyText.trim()) html += '<span class="ai-stream-cursor" aria-hidden="true"></span>';

    html = html.replace(/<div class="ai-action-placeholder" data-code="([^"]*)"><\/div>/g, (_, code) => {
      try {
        const raw = code.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return "";
        return renderActionCard(arr);
      } catch (_) { return ""; }
    });

    if (msg?.applied && msg.appliedResult) {
      html += `<div class="ai-action-card applied"><h5>✓ 已执行（${msg.appliedResult.ok} 成功 / ${msg.appliedResult.fail} 失败）</h5><ol>${msg.appliedResult.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ol></div>`;
    }
    if (msg?.error) {
      html += `<div class="ai-error-actions">
        <button type="button" class="btn-retry-ai" data-retry-send="1">立即重试</button>
        <button type="button" class="btn-clear-cooldown" data-clear-cooldown="1" title="清空本地记录的冷却中模型">清空冷却记录</button>
      </div>`;
    }
    return html;
  }

  function renderActionCard(arr) {
    const items = arr.map((a) => {
      const cls = a.op.startsWith("add") ? "op-add" : a.op.startsWith("delete") ? "op-delete" : "op-rename";
      return `<li><span class="badge ${cls}">${escapeHtml(a.op)}</span>${escapeHtml(JSON.stringify(Object.fromEntries(Object.entries(a).filter(([k]) => k !== "op"))))}</li>`;
    }).join("");
    const id = "act-" + Math.random().toString(36).slice(2, 8);
    return `<div class="ai-action-card" data-actid="${id}"><h5>AI 请求执行以下操作</h5><ol>${items}</ol>
      <div class="ai-action-apply">
        <button type="button" class="btn-apply" data-apply="${id}">应用</button>
        <button type="button" class="btn-ignore" data-apply="${id}" data-ignore="1">忽略</button>
      </div></div>`;
  }

  function msgActionsHtml(msg, allowRegen) {
    const meta = msg?.model ? `<span class="ai-msg-model">${escapeHtml(msg.model)}</span>` : "";
    return `<div class="ai-msg-actions">${meta}` +
      `<button type="button" data-act="copy-msg" title="复制原文">复制</button>` +
      (allowRegen ? `<button type="button" data-act="regen-msg" title="重新生成这条回复">重新生成</button>` : "") +
      `<button type="button" data-act="tts-msg" title="朗读 / 停止朗读">朗读</button>` +
      `<button type="button" data-act="del-msg" title="删除这条消息">删除</button>` +
      `</div>`;
  }

  function userActionsHtml() {
    return `<div class="ai-msg-actions ai-msg-actions--user">` +
      `<button type="button" data-act="copy-msg" title="复制">复制</button>` +
      `<button type="button" data-act="edit-msg" title="编辑并重新发送">编辑重发</button>` +
      `<button type="button" data-act="del-msg" title="删除">删除</button>` +
      `</div>`;
  }

  // ===== Smart Auto-Scroll =====
  let _stickBottom = true;
  function scrollToBottom(force) {
    if (force) _stickBottom = true;
    if (!_stickBottom || !messagesEl) return;
    requestAnimationFrame(() => { if (_stickBottom) messagesEl.scrollTop = messagesEl.scrollHeight; });
  }

  let jumpBtn = $("#ai-jump-bottom");
  if (!jumpBtn) {
    jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.id = "ai-jump-bottom";
    jumpBtn.className = "ai-jump-bottom";
    jumpBtn.title = "回到最新消息";
    jumpBtn.textContent = "↓ 最新消息";
    jumpBtn.setAttribute("aria-label", "回到最新消息并跟随回复");
    jumpBtn.hidden = true;
    panel.appendChild(jumpBtn);
  }
  jumpBtn.addEventListener("click", () => { scrollToBottom(true); jumpBtn.hidden = true; });
  messagesEl?.addEventListener("scroll", () => {
    _stickBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    jumpBtn.hidden = _stickBottom;
  }, { passive: true });
  messagesEl?.addEventListener("wheel", (e) => {
    if (e.deltaY < 0) { _stickBottom = false; jumpBtn.hidden = false; }
  }, { passive: true });

  let _lastBubbleRaf = 0;
  function scheduleLastBubbleRender(msg) {
    if (_lastBubbleRaf) return;
    _lastBubbleRaf = requestAnimationFrame(() => {
      _lastBubbleRaf = 0;
      const bubble = messagesEl?.querySelector(".ai-msg:last-child .ai-bubble");
      if (bubble) {
        bubble.innerHTML = renderAssistantContent(msg.content, msg);
        bubble.closest(".ai-msg")?.classList.toggle(
          "has-media",
          !!bubble.querySelector(".ai-img-card-wrap, .ai-img-figure, .ai-inline-video")
        );
      }
      scrollToBottom();
    });
  }

  // ===== Retry / Regenerate / Edit Helpers =====
  function rewindToUserMessage(userIdx, { autoSend = true } = {}) {
    if (abortCtrl || panel.dataset.sessionBusy === "true") { toast("请先停止当前生成或等待会话就绪"); return; }
    if ((input.value.trim() || attachments.length) && !confirm("将使用该条消息内容替换当前未发送的草稿，继续？")) return;
    const ms = AI.AIStore.messages;
    const u = ms[userIdx];
    if (!u || u.role !== "user") { toast("没有可重发的消息"); return; }
    ms.length = userIdx;
    AI.AIStore.saveMessages();
    input.value = typeof u.content === "string" ? u.content : (u.content?.text || "");
    attachments = (u.attachments || []).map((a) => a.type === "image"
      ? { type: "image", name: a.name, dataUrl: a.dataUrl }
      : { type: "text", name: a.name, text: a.text || "" });
    renderAttachments();
    autoResize();
    renderMessages();
    if (autoSend) send();
    else input.focus();
  }

  function retryFromLastError() {
    const ms = AI.AIStore.messages;
    let i = ms.length - 1;
    while (i >= 0 && ms[i].role !== "user") i--;
    if (i < 0) { toast?.("没有可重试的消息"); return; }
    rewindToUserMessage(i, { autoSend: true });
  }

  function formatAIError(err) {
    const msg = err.message || "网络错误";
    const upstream = err.upstream || tryParseEmbeddedJson(msg);
    const e = upstream?.error || upstream || {};
    const lower = (e.message || "").toLowerCase();
    const isCooldown = e.code === "model_cooldown" || /cool(ing)?[ _-]?down/.test(lower);
    const isLimit = err.status === 429 || e.type === "usage_limit_reached" || /usage[_ ]?limit|rate[_ ]?limit/.test(lower);
    const isGateway = AI.isGatewayError(err);

    let secs = +e.resets_in_seconds || +e.reset_seconds || 0;
    if (!secs && e.resets_at) secs = Math.max(0, +e.resets_at - Math.floor(Date.now() / 1000));
    if (!secs && typeof e.reset_time === "string") {
      const h = +(e.reset_time.match(/(\d+)\s*h/i)?.[1] || 0);
      const m = +(e.reset_time.match(/(\d+)\s*m(?!s)/i)?.[1] || 0);
      const s = +(e.reset_time.match(/(\d+)\s*s/i)?.[1] || 0);
      secs = h * 3600 + m * 60 + s;
    }
    const when = secs ? humanDur(secs) : "稍后";
    const requested = AI.AIStore.data.currentModel || "(未知)";

    if (isCooldown) {
      return `**上游模型凭据冷却中**\n\n- 模型：\`${requested}\`\n- 预计恢复：约 **${when}** 后\n- 建议点击「立即重试」或在模型下拉中直接切换其他供应商/模型。`;
    }
    if (isLimit) {
      return `**上游配额已用完**\n\n- 预计重置：约 **${when}** 后\n- 可在模型下拉中直接切换到其他可用供应商继续对话。`;
    }
    if (isGateway) {
      const label = err.status === 504 ? "上游网关超时（HTTP 504）" : `上游网关暂时不可达（HTTP ${err.status}）`;
      return `**${label}**\n\n- 当前模型：\`${requested}\`\n- 可点击「立即重试」，或换一个响应更快的模型。`;
    }
    return `**请求失败：** ${msg}`;
  }

  function tryParseEmbeddedJson(text) {
    const i = String(text || "").indexOf("{");
    if (i < 0) return null;
    try { return JSON.parse(text.slice(i)); } catch (_) { return null; }
  }

  function humanDur(secs) {
    secs = Math.max(0, Math.floor(secs));
    if (secs < 60) return secs + " 秒";
    const m = Math.floor(secs / 60);
    if (m < 60) return m + " 分钟";
    const h = Math.floor(m / 60), rm = m % 60;
    return rm ? `${h} 小时 ${rm} 分钟` : `${h} 小时`;
  }

  // ===== Unified Message Delegated Click Handler =====
  messagesEl?.addEventListener("click", (e) => {
    // Remember user's explicit expand/collapse preference on streaming thinking blocks
    const thinkSummary = e.target.closest(".ai-think > summary");
    if (thinkSummary) {
      const details = thinkSummary.parentElement;
      const idx = Number(details?.closest(".ai-msg")?.dataset.idx ?? -1);
      const m = idx >= 0 ? AI.AIStore.messages[idx] : null;
      if (m && details) thinkOpenPref.set(m, !details.open);
      return;
    }

    const suggestBtn = e.target.closest("[data-ai-suggest]");
    if (suggestBtn) {
      input.value = suggestBtn.dataset.aiSuggest;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      return;
    }
    if (e.target.closest("[data-ai-setup]")) { openAISettings(); return; }

    const applyBtn = e.target.closest("[data-apply]");
    if (applyBtn) {
      const idx = Number(applyBtn.closest(".ai-msg")?.dataset.idx ?? -1);
      const msg = idx >= 0 ? AI.AIStore.messages[idx] : null;
      if (!msg?.actions) return;
      if (applyBtn.dataset.ignore) {
        msg.applied = true;
        msg.appliedResult = { ok: 0, fail: 0, notes: ["用户忽略"] };
      } else {
        const r = AI.applyActions(msg.actions);
        msg.applied = true;
        msg.appliedResult = r;
        toast(`已应用 ${r.ok} 项指令`);
      }
      AI.AIStore.saveMessages();
      renderMessages();
      return;
    }

    const codeBtn = e.target.closest('[data-act="copy-code"]');
    if (codeBtn) {
      e.preventDefault(); e.stopPropagation();
      const code = codeBtn.closest(".ai-code")?.querySelector("pre code")?.textContent || "";
      navigator.clipboard?.writeText(code).then(
        () => { codeBtn.textContent = "已复制"; setTimeout(() => { codeBtn.textContent = "复制"; }, 1200); },
        () => toast("复制失败")
      );
      return;
    }

    const actBtn = e.target.closest("[data-act]");
    if (actBtn) {
      e.preventDefault(); e.stopPropagation();
      const idx = Number(actBtn.closest(".ai-msg")?.dataset.idx ?? -1);
      const m = idx >= 0 ? AI.AIStore.messages[idx] : null;
      if (!m) return;
      const act = actBtn.dataset.act;
      if (act === "copy-msg") {
        const raw = typeof m.content === "string" ? m.content : (m.content?.text || "");
        navigator.clipboard?.writeText(raw).then(() => toast("已复制原文"), () => toast("复制失败"));
      } else if (act === "tts-msg") {
        window.AITts?.speak?.(m.content, actBtn);
      } else if (act === "regen-msg") {
        let uIdx = idx - 1;
        while (uIdx >= 0 && AI.AIStore.messages[uIdx]?.role !== "user") uIdx--;
        if (uIdx >= 0) rewindToUserMessage(uIdx, { autoSend: true });
      } else if (act === "edit-msg") {
        rewindToUserMessage(idx, { autoSend: false });
      } else if (act === "del-msg") {
        if (abortCtrl || panel.dataset.sessionBusy === "true") { toast("请先停止生成或等待会话就绪"); return; }
        AI.AIStore.messages.splice(idx, 1);
        AI.AIStore.saveMessages();
        renderMessages();
      }
      return;
    }

    if (e.target.closest("[data-retry-send]")) {
      e.preventDefault(); e.stopPropagation();
      retryFromLastError();
      return;
    }
    if (e.target.closest("[data-clear-cooldown]")) {
      e.preventDefault(); e.stopPropagation();
      const k = AI.cooldownLedger || {};
      for (const key of Object.keys(k)) delete k[key];
      refreshModelStatus();
      toast?.("已清空本地冷却记录");
      return;
    }

    const imgBtn = e.target.closest("[data-img-act]");
    if (imgBtn) {
      e.preventDefault(); e.stopPropagation();
      const act = imgBtn.dataset.imgAct;
      const idx = Number(imgBtn.closest(".ai-msg")?.dataset.idx ?? -1);
      const msg = idx >= 0 ? AI.AIStore.messages[idx] : null;
      if (act === "seed-prompt") {
        input.value = msg?.imageMeta?.prompt || (idx > 0 ? AI.AIStore.messages[idx - 1]?.content : "") || "";
        autoResize(); input.focus();
        toast?.("已复制提示词到输入框");
        return;
      }
      const img = imgBtn.closest(".ai-img-figure, .ai-img-card")?.querySelector("img");
      const src = imgBtn.dataset.url || img?.src;
      if (!src) return;
      if (act === "open") window.open(src, "_blank", "noopener");
      else if (act === "download") window.AIMediaViewer?.download?.(src, img?.alt || "sakura-ai-image", toast);
      return;
    }

    const img = e.target.closest(".ai-inline-img, .ai-img-thumb");
    if (img) {
      const wrap = e.target.closest(".ai-media-link");
      if (wrap) e.preventDefault();
      if (window.AIMediaViewer?.open) window.AIMediaViewer.open(img.src, img.alt);
      else window.open(img.src, "_blank", "noopener");
    }
  });

  return {
    open,
    close,
    refreshPersonaOptions,
    refreshModelOptions,
    refreshModelStatus,
    renderMessages,
    renderAssistantContent,
    msgActionsHtml,
    formatAIError,
    saveDraft,
    restoreDraft,
    clearDraft,
    isBusy: () => !!abortCtrl,
    getAbortSignal: () => abortCtrl?.signal || null,
    scrollToBottom,
    syncComposer,
    setBusy,
  };
};
