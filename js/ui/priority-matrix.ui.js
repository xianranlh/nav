(function () {
  "use strict";

  window.PriorityMatrixUIFactory = function ({ $, escapeHtml, toast }) {
    const home = $("#priority-matrix-home");
    const homeBoard = $("#priority-home-board");
    const dialog = $("#dialog-priority-matrix");
    const board = $("#priority-dialog-board");
    const source = $("#priority-source");
    const search = $("#priority-search");
    const clearSearch = $("#priority-search-clear");
    const addText = $("#priority-add-text");
    const addQuadrant = $("#priority-add-quadrant");
    const addForm = $("#priority-add-form"), addToggle = $("#priority-add-toggle");
    const tabs = $("#priority-quadrant-tabs");
    let selectedQuadrant = "q1", returnFocus = null, returnQuadrant = null, returnScroll = 0;
    const { QUADRANTS } = PriorityMatrix;
    let initialized = false, scheduled = false;
    let lastDay = PriorityMatrix.dateKey(Date.now());
    const esc = (value) => escapeHtml(String(value ?? ""));

    function entries() {
      return PriorityMatrix.collect({ todos: Todo.data.items, lists: Todo.data.lists, tasks: Cal.data.tasks, calUtils: CalUtils });
    }

    function dateLabel(entry) {
      if (!entry.date) return "未设日期";
      const today = PriorityMatrix.dateKey(Date.now());
      const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
      const label = entry.date === today ? "今天" : entry.date === PriorityMatrix.dateKey(tomorrow) ? "明天" : entry.date;
      return label + (entry.time ? " " + entry.time : "");
    }

    function renderEntry(entry, compact) {
      return `<li class="priority-item" data-entry-key="${esc(entry.key)}">
        <button type="button" class="priority-check" data-matrix-action="done" aria-label="完成${entry.repeat ? "本次日程" : "事项"}：${esc(entry.title)}" title="${entry.repeat ? "完成本次日程" : "标记完成"}"><span aria-hidden="true">✓</span></button>
        <div class="priority-item-content">
          <button type="button" class="priority-item-title" data-matrix-action="edit" title="编辑：${esc(entry.title)}">${esc(entry.title)}</button>
          <div class="priority-item-meta">
            <span>${entry.source === "calendar" ? "日程" : "待办"}</span>
            <span class="${entry.overdue ? "priority-overdue" : ""}">${entry.overdue ? "逾期 · " : ""}${esc(dateLabel(entry))}</span>
            ${entry.repeat ? '<span>重复 · 本次</span>' : ""}
          </div>
          ${compact ? "" : `<label class="priority-move"><span>分类</span>
            <select data-matrix-action="move" aria-label="调整象限：${esc(entry.title)}">
              ${QUADRANTS.map((q) => `<option value="${q.id}" ${entry.quadrant === q.id ? "selected" : ""}>${q.name}</option>`).join("")}
              <option value="auto">恢复自动分类</option>
            </select>
          </label>`}
        </div>
      </li>`;
    }

    function renderBoard(target, items, compact) {
      const scrollPositions = new Map([...target.querySelectorAll("[data-quadrant]")].map(node => [node.dataset.quadrant, node.querySelector(".priority-items")?.scrollTop || 0]));
      const focused = target.contains(document.activeElement) ? document.activeElement : null;
      const focusKey = focused?.closest("[data-entry-key]")?.dataset.entryKey;
      const focusAction = focused?.dataset.matrixAction;
      const focusAdd = focused?.dataset.matrixAdd;
      const filtered = !compact && (search.value.trim() || source.value !== "all");
      target.innerHTML = QUADRANTS.map((q, index) => {
        const group = items.filter((item) => item.quadrant === q.id);
        const visible = compact ? group.slice(0, 3) : group;
        const headingId = `${target.id}-${q.id}`;
        return `<section class="priority-quadrant" id="priority-panel-${q.id}" data-quadrant="${q.id}" aria-labelledby="${headingId}">
          <header class="priority-quadrant-head">
            <span class="priority-number" aria-hidden="true">${String(index + 1).padStart(2, "0")}</span>
            <div><h3 id="${headingId}">${q.name} <span class="priority-q-count">${group.length}</span></h3><p>${q.action}</p></div>
            <button type="button" class="priority-add-button" data-matrix-add="${q.id}" aria-label="添加${q.name}的待办">+</button>
          </header>
          <ul class="priority-items">${visible.map((entry) => renderEntry(entry, compact)).join("")}</ul>
          ${!group.length ? `<p class="priority-empty">${filtered ? "没有符合筛选条件的安排" : q.empty}</p>` : ""}
          ${compact && group.length > visible.length ? `<button type="button" class="priority-more" data-open-matrix>还有 ${group.length - visible.length} 项 · 查看全部</button>` : ""}
        </section>`;
      }).join("");
      for (const node of target.querySelectorAll("[data-quadrant]")) node.querySelector(".priority-items").scrollTop = scrollPositions.get(node.dataset.quadrant) || 0;
      // Preserve keyboard focus after a move, or move to the next available item after completion.
      if (focused) {
        const row = [...target.querySelectorAll("[data-entry-key]")].find((node) => node.dataset.entryKey === focusKey);
        const next = focusAdd ? target.querySelector(`[data-matrix-add="${focusAdd}"]`) :
          row?.querySelector(`[data-matrix-action="${focusAction}"]`) || target.querySelector('[data-matrix-action="done"], [data-matrix-add]');
        next?.focus({ preventScroll: true });
      }
    }

    function render() {
      if (!initialized) return;
      const all = entries();
      // Expose the open-item count so the home workspace can collapse an empty matrix into a compact strip.
      if (home) {
        home.dataset.count = String(all.length);
        home.classList.toggle("is-empty", all.length === 0);
      }
      try {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
          window.dispatchEvent(new CustomEvent("priority-matrix:updated", { detail: { count: all.length } }));
        }
      } catch (_) {}
      $("#priority-home-count").textContent = all.length ? `${all.length} 项未完成` : "暂无待办安排";
      homeBoard.innerHTML = QUADRANTS.map(q => {
        const group = all.filter(entry => entry.quadrant === q.id);
        return `<button type="button" class="priority-glance" data-matrix-view="${q.id}" data-quadrant="${q.id}" aria-label="${q.name}，${group.length} 项，查看安排"><span class="priority-glance-name">${q.name}</span><strong>${group.length}</strong><span class="priority-glance-preview" title="${esc(group[0]?.title || "暂无事项")}">${esc(group[0]?.title || "暂无事项")}</span></button>`;
      }).join("");
      if (dialog.open) {
        const visible = PriorityMatrix.filter(all, { source: source.value, query: search.value });
        renderBoard(board, visible, false);
        const focusedTab = tabs.contains(document.activeElement);
        tabs.innerHTML = QUADRANTS.map(q => `<button type="button" id="priority-tab-${q.id}" role="tab" data-quadrant-tab="${q.id}" aria-controls="priority-panel-${q.id}" aria-selected="${selectedQuadrant === q.id}" tabindex="${selectedQuadrant === q.id ? 0 : -1}">${q.name} <span>${visible.filter(entry => entry.quadrant === q.id).length}</span></button>`).join("");
        board.dataset.activeQuadrant = selectedQuadrant;
        if (focusedTab) tabs.querySelector('[aria-selected="true"]')?.focus();
        $("#priority-status").textContent = visible.length ? `${visible.length} 项未完成 · 点击标题编辑，勾选完成` :
          all.length ? "没有匹配的安排，可清空搜索或切换来源。" : "所有安排都已处理，或还没有添加。记下一件想做的事吧。";
      }
      clearSearch.hidden = !search.value;
      window.UITodo?.syncBadge();
    }

    function scheduleRender() {
      if (!initialized || scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        render();
        if ($("#dialog-todo").open) window.UITodo?.render();
      });
    }

    function open(quadrant, adding = !!quadrant) {
      if (!initialized) return;
      if (!dialog.open) {
        returnFocus = document.activeElement;
        returnQuadrant = returnFocus?.dataset?.matrixView || null;
        returnScroll = $("#main-content").scrollTop;
        setAdding(false);
      }
      if (quadrant) {
        selectedQuadrant = quadrant;
        addQuadrant.value = quadrant;
        source.value = "all";
        search.value = "";
      }
      if (!quadrant && !entries().some(entry => entry.quadrant === selectedQuadrant)) selectedQuadrant = entries()[0]?.quadrant || "q1";
      Dlg.open(dialog);
      render();
      const coarseTouch = Boolean(window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches);
      if (adding) { setAdding(true); if (!coarseTouch) addText.focus(); }
      else if (!coarseTouch) search.focus();
    }

    function setAdding(show) {
      addForm.hidden = !show;
      dialog.classList.toggle("is-adding", show);
      addToggle.setAttribute("aria-expanded", String(show));
      addToggle.textContent = show ? "收起新增" : "+ 新增待办";
    }
    addToggle.addEventListener("click", () => { setAdding(addForm.hidden); if (!addForm.hidden) addText.focus(); });
    dialog.addEventListener("close", () => {
      setAdding(false);
      const focusTarget = returnFocus?.isConnected ? returnFocus : returnQuadrant ? document.querySelector(`[data-matrix-view="${CSS.escape(returnQuadrant)}"]`) : null;
      focusTarget?.focus({ preventScroll: true });
      $("#main-content").scrollTop = returnScroll;
    });
    function selectQuadrant(id) {
      selectedQuadrant = id; board.dataset.activeQuadrant = id;
      for (const button of tabs.querySelectorAll("[data-quadrant-tab]")) {
        const active = button.dataset.quadrantTab === id;
        button.setAttribute("aria-selected", String(active)); button.tabIndex = active ? 0 : -1;
      }
    }
    tabs.addEventListener("click", event => {
      const button = event.target.closest("[data-quadrant-tab]");
      if (button) selectQuadrant(button.dataset.quadrantTab);
    });
    tabs.addEventListener("keydown", event => {
      const keys = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 };
      let index = QUADRANTS.findIndex(q => q.id === selectedQuadrant);
      if (event.key in keys) index = (index + keys[event.key] + 4) % 4;
      else if (event.key === "Home") index = 0;
      else if (event.key === "End") index = 3;
      else return;
      event.preventDefault(); selectQuadrant(QUADRANTS[index].id);
      tabs.querySelector('[aria-selected="true"]').focus();
    });

    function findEntry(node) {
      const key = node.closest("[data-entry-key]")?.dataset.entryKey;
      return entries().find((entry) => entry.key === key);
    }

    function handleClick(event) {
      const button = event.target.closest("[data-matrix-action]");
      if (!button || button.dataset.matrixAction === "move") return;
      const entry = findEntry(button);
      if (!entry) { render(); return; }
      if (button.dataset.matrixAction === "edit") {
        if (entry.source === "todo") window.UITodo.openDetail(entry.id);
        else window.UICal.openTaskDialog(Cal.get(entry.id));
      } else if (button.dataset.matrixAction === "done") {
        if (entry.source === "todo") Todo.toggleDone(entry.id);
        else CalUtils.markDone(Cal.get(entry.id), entry.ts);
        window.UICalRefresh?.();
        render();
        toast(entry.repeat ? "本次日程已完成，后续安排已更新" : "已完成 ✓");
      }
    }

    for (const target of [homeBoard, board]) target.addEventListener("click", handleClick);
    board.addEventListener("change", (event) => {
      const select = event.target.closest('[data-matrix-action="move"]');
      if (!select) return;
      const entry = findEntry(select);
      if (!entry) { render(); return; }
      const patch = select.value === "auto" ? { important: null, urgent: null } : PriorityMatrix.patchFor(select.value);
      if (!patch) return;
      if (entry.source === "todo") Todo.update(entry.id, patch);
      else Cal.update(entry.id, patch);
      render();
      toast(select.value === "auto" ? "已恢复自动分类" : "已调整象限");
    });

    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-open-matrix], [data-matrix-add], [data-matrix-view]");
      if (button) open(button.dataset.matrixAdd || button.dataset.matrixView, !!button.dataset.matrixAdd);
    });
    source.addEventListener("change", render);
    search.addEventListener("input", render);
    clearSearch.addEventListener("click", () => { search.value = ""; render(); search.focus(); });
    $("#priority-new-event").addEventListener("click", () => window.UICal.openTaskDialog(null));
    $("#priority-add-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const text = addText.value.trim();
      if (!text) { addText.focus(); return; }
      const patch = PriorityMatrix.patchFor(addQuadrant.value);
      if (!patch) return;
      Todo.addItem({ text, ...patch });
      selectedQuadrant = addQuadrant.value;
      addText.value = "";
      source.value = "all";
      search.value = "";
      render();
      if (!window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches) addText.focus();
      toast("待办已添加，可点击标题设置日期和备注");
    });
    window.addEventListener("nav:tasks-changed", scheduleRender);
    function checkDate() {
      const today = PriorityMatrix.dateKey(Date.now());
      if (today !== lastDay) { lastDay = today; scheduleRender(); }
    }
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { checkDate(); scheduleRender(); } });

    function init() {
      if (initialized) return;
      // Boot runs after remote storage is ready; the reminder factory may have loaded before it.
      Todo.load();
      Todo.__loaded = true;
      initialized = true;
      home.hidden = false;
      render();
      setInterval(checkDate, 60000);
    }
    return { init, open, render };
  };
})();
