/* Conversation sidebar, session inline management, and workspace shell interactions. */
window.createAIConversationLayout = function ({ UIAI, UIArchive, toast }) {
  const panel = document.getElementById("ai-panel");
  if (!panel) return;
  const find = (selector) => panel.querySelector(selector);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const toggle = find("#ai-sidebar-toggle");
  const sidebar = find("#ai-session-sidebar");
  const shade = find(".ai-sidebar-shade");
  const main = find("#ai-conversation-main");
  const more = find(".ai-chat-more");
  const titleEl = find("#ai-conversation-title");
  const statusEl = find("#ai-conversation-status");
  const list = sidebar?.querySelector(".ai-sidebar-list");
  const search = sidebar?.querySelector("#ai-history-search");
  const newBtn = sidebar?.querySelector(".ai-new-conversation");
  const attachLabel = find(".ai-attach-btn:not(.voice-btn)");

  if (sidebar) window.NavSearch?.mount(sidebar);

  // Close tool dropdown when an action inside it is clicked or on outside click
  more?.addEventListener("click", (e) => { if (e.target.closest("button")) more.open = false; });
  document.addEventListener("click", (e) => { if (more && !more.contains(e.target)) more.open = false; });

  // Keyboard activation for attachment label
  attachLabel?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      find("#ai-attach-input")?.click();
    }
  });

  const compact = matchMedia("(max-width: 760px)");
  const isCoarseTouch = () => Boolean(window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches);
  const isNarrowPanel = () => (
    compact.matches
    || (panel.classList.contains('is-docked') && !panel.classList.contains('is-expanded'))
    || (!panel.classList.contains('is-expanded') && panel.offsetWidth > 0 && panel.offsetWidth < 680)
  );

  let open = !compact.matches && !panel.classList.contains("is-docked");
  let listVersion = 0;
  let searchTimer = null;

  function setSidebar(value, focus = false) {
    open = Boolean(value);
    const overlay = isNarrowPanel();
    panel.dataset.sidebarOpen = String(open);
    toggle?.setAttribute("aria-expanded", String(open));
    if (sidebar) sidebar.inert = !open;
    if (main) main.inert = overlay && open;
    if (focus) {
      if (open) {
        const target = isCoarseTouch() ? sidebar?.querySelector(".ai-sidebar-close") : search;
        target?.focus?.({ preventScroll: true });
      } else {
        toggle?.focus?.({ preventScroll: true });
      }
    }
  }

  toggle?.addEventListener("click", () => {
    setSidebar(!open, true);
    if (open) refreshSessions();
  });
  shade?.addEventListener("click", () => setSidebar(false, true));
  sidebar?.querySelector(".ai-sidebar-close")?.addEventListener("click", () => setSidebar(false, true));
  compact.addEventListener("change", () => setSidebar(!isNarrowPanel()));

  window.addEventListener("ai:visibility", (e) => {
    const detail = e?.detail || {};
    if (!detail.open) return;
    if (detail.reason === "expand" || detail.reason === "dock-change") {
      // Wait for NavWorkspace.syncWings() to finish toggling .is-docked before deciding sidebar state
      requestAnimationFrame(() => {
        if (panel.hidden || panel.dataset.aiMode !== "chat") return;
        setSidebar(!isNarrowPanel());
      });
      return;
    }
    if (isNarrowPanel()) setSidebar(false);
  });

  panel.addEventListener("keydown", (e) => {
    const overlay = isNarrowPanel();
    if (e.key === "Escape" && more?.open) {
      e.preventDefault(); e.stopPropagation();
      more.open = false;
      more.querySelector("summary")?.focus();
      return;
    }
    if (overlay && open && e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      setSidebar(false, true);
      return;
    }
    if (overlay && open && e.key === "Tab" && sidebar) {
      const controls = [...sidebar.querySelectorAll("button:not(:disabled), input")];
      const first = controls[0], last = controls.at(-1);
      if (first && last) {
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
  });
  setSidebar(open);

  async function refreshSessions() {
    if (!list) return;
    const version = ++listVersion;
    if (!window.Archive || !UIArchive) {
      list.innerHTML = '<p class="ai-sidebar-empty">会话存储暂不可用</p>';
      return;
    }
    try {
      await Archive.ready;
      const all = await Archive.Sessions.list();
      if (version !== listVersion) return;
      const current = Archive.Sessions.currentId();
      const curMeta = all.find((s) => s.id === current);
      if (titleEl) titleEl.textContent = curMeta?.title || "新对话";

      const query = (search?.value || "").trim().toLowerCase();
      let filtered = all;
      const matchSnippets = new Map();

      if (query) {
        const titleHitIds = new Set(
          all.filter((s) => (s.title || "").toLowerCase().includes(query)).map((s) => s.id)
        );
        let contentHits = [];
        if (typeof Archive.Sessions.search === "function") {
          contentHits = await Archive.Sessions.search(query);
          if (version !== listVersion) return;
          for (const hit of contentHits) {
            const first = hit.matches?.[0];
            const raw = typeof first?.content === "string" ? first.content : (first?.content?.text || "");
            matchSnippets.set(hit.session.id, { count: hit.total, text: raw.replace(/\s+/g, " ").trim().slice(0, 48) });
          }
        }
        filtered = all.filter((s) => titleHitIds.has(s.id) || matchSnippets.has(s.id));
      }

      const disabled = UIAI.isBusy() || panel.dataset.sessionBusy === "true";
      const todayStr = new Date().toDateString();
      let group = "";
      list.innerHTML = filtered.map((s) => {
        const date = new Date(s.updatedAt || s.createdAt || Date.now());
        const label = s.pinned ? "置顶" : date.toDateString() === todayStr ? "今天" : "更早";
        const section = label !== group ? `<p class="ai-session-section">${label}</p>` : "";
        group = label;
        const snippet = matchSnippets.get(s.id);
        const sub = snippet
          ? `命中 ${snippet.count} 条 · ${esc(snippet.text)}`
          : `${s.messageCount || 0} 条消息 · ${date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}`;
        return `${section}<div class="ai-session-item${s.id === current ? " is-current" : ""}${s.pinned ? " is-pinned" : ""}" data-session-id="${esc(s.id)}">
          <button type="button" class="ai-session-link" data-session-act="open" ${disabled ? "disabled" : ""} ${s.id === current ? 'aria-current="true"' : ""} title="${esc(s.title || "新对话")}">
            <span class="ai-session-name">${s.pinned ? '<span class="ai-session-pin-dot" aria-hidden="true">•</span>' : ""}${esc(s.title || "新对话")}</span>
            <small>${sub}</small>
          </button>
          <div class="ai-session-item-acts">
            <button type="button" class="ai-session-act" data-session-act="pin" ${disabled ? "disabled" : ""} title="${s.pinned ? "取消置顶" : "置顶"}" aria-label="${s.pinned ? "取消置顶" : "置顶"}">${s.pinned ? "取消置顶" : "置顶"}</button>
            <button type="button" class="ai-session-act" data-session-act="rename" ${disabled ? "disabled" : ""} title="重命名" aria-label="重命名">重命名</button>
            <button type="button" class="ai-session-act is-danger" data-session-act="remove" ${disabled ? "disabled" : ""} title="删除" aria-label="删除">删除</button>
          </div>
        </div>`;
      }).join("") || `<p class="ai-sidebar-empty">${query ? "没有找到匹配的对话" : "还没有历史对话。\n发送第一条消息后会自动保存。"}</p>`;
    } catch (_) {
      if (version === listVersion) list.innerHTML = '<p class="ai-sidebar-empty">读取失败，请重新打开侧栏重试</p>';
    }
  }

  async function changeSession(id) {
    if (!UIArchive) { toast("会话存储暂不可用"); return; }
    if (UIAI.isBusy() || panel.dataset.sessionBusy === "true") return;
    const changed = await UIArchive.changeSession(id);
    if (changed) {
      if (isNarrowPanel()) setSidebar(false);
      if (!isCoarseTouch()) find("#ai-input")?.focus();
      updateState();
      await refreshSessions();
    }
  }

  async function renameSession(id) {
    if (!window.Archive || !id) return;
    const cur = await Archive.Sessions.load(id);
    const next = prompt("会话标题：", cur?.title || "");
    if (next === null || !next.trim()) return;
    await Archive.Sessions.rename(id, next.trim());
    document.dispatchEvent(new Event("ai:sessions-changed"));
  }

  async function removeSession(id) {
    if (!id) return;
    if (typeof UIArchive?.removeSession === "function") {
      await UIArchive.removeSession(id);
      return;
    }
    if (!window.Archive) return;
    if (UIAI.isBusy() || panel.dataset.sessionBusy === "true") { toast("请先停止生成，再删除会话"); return; }
    const cur = await Archive.Sessions.load(id);
    if (!confirm(`删除会话「${cur?.title || "未命名"}」？此操作不可撤销。`)) return;
    await UIArchive?.flushCurrentSession?.();
    await Archive.Sessions.remove(id);
    UIAI.clearDraft?.(id);
    if (Archive.Sessions.currentId() === id) {
      Archive.Sessions.setCurrentId("");
      AI.AIStore.messages = [];
      try { localStorage.removeItem("sakura_nav_chat_v1"); } catch (_) {}
      UIAI.restoreDraft();
      UIAI.renderMessages();
    }
    document.dispatchEvent(new Event("ai:sessions-changed"));
  }

  newBtn?.addEventListener("click", () => changeSession());

  list?.addEventListener("click", async (e) => {
    const item = e.target.closest("[data-session-id]");
    const btn = e.target.closest("[data-session-act]");
    if (!item || !btn) return;
    const id = item.dataset.sessionId;
    const act = btn.dataset.sessionAct;
    if (act === "open") {
      await changeSession(id);
    } else if (act === "pin") {
      await Archive.Sessions.togglePinned(id);
      document.dispatchEvent(new Event("ai:sessions-changed"));
    } else if (act === "rename") {
      await renameSession(id);
    } else if (act === "remove") {
      await removeSession(id);
    }
  });

  titleEl?.addEventListener("dblclick", () => {
    const cur = window.Archive?.Sessions.currentId();
    if (cur) renameSession(cur);
  });

  search?.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(refreshSessions, 150);
  });

  document.addEventListener("ai:sessions-changed", refreshSessions);
  panel.addEventListener("ai:opened", () => { if (isNarrowPanel()) setSidebar(false); refreshSessions(); });
  panel.addEventListener("ai:mode", (e) => {
    const isChat = e.detail?.mode === "chat";
    if (!isChat) setSidebar(false);
    if (toggle) toggle.hidden = !isChat;
  });

  function updateState() {
    const busy = UIAI.isBusy();
    const locked = busy || panel.dataset.sessionBusy === "true";
    if (newBtn) newBtn.disabled = locked;
    list?.querySelectorAll("button").forEach((b) => { b.disabled = locked; });
    const clearBtn = find("#ai-clear");
    if (clearBtn) clearBtn.disabled = locked;
    if (statusEl) {
      const text = busy ? "正在回复…" : (AI.AIStore.messages?.length ? "对话中" : "随时开始");
      if (statusEl.textContent !== text) statusEl.textContent = text;
    }
  }

  panel.addEventListener("ai:state", updateState);
  UIAI.syncComposer();
  refreshSessions();
};
