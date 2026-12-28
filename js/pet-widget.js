/* Floating companion: avatar, quick chat, activity tray and keyboard-accessible controls. */
(() => {
  'use strict';
  if (!window.SakuraPet || !window.PetCompanion) return;
  const { Config, PetActor, Status, STATUS_META } = window.SakuraPet;
  const G = window.PetCompanion;
  const QUICK = { todo: ['待办', '#btn-todo'], calendar: ['日历', '#btn-calendar'], ai: ['AI 助手', '#ai-fab'], knowledge: ['知识库'], 'recent-note': ['继续阅读'], settings: ['导航设置', '#btn-settings'] };
  let cfg, instance, quietSave = false;
  function openAI() { if (window.AIWorkspace) window.AIWorkspace.open('chat'); else document.querySelector('#ai-fab')?.click(); }

  function mount() {
    const lifetime = new AbortController();
    const listen = (target, type, fn, options = {}) => target.addEventListener(type, fn, { ...options, signal: lifetime.signal });
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let spot = G.spotFor(cfg, G.layoutOf(innerWidth));
    let drag = null, suppressed = false, panelMode = '', blocked = false, messageTimer = 0;
    let patrol = null, nextPatrol = performance.now() + 6000, lastFrame = performance.now(), raf = 0;
    const pointer = { x: null, y: null };
    const stage = document.createElement('div');
    stage.id = 'pet-stage';
    stage.innerHTML = `<button type="button" class="pet-launcher companion-trigger companion-drag" aria-expanded="false" aria-haspopup="menu" aria-controls="pet-companion-panel"><span class="companion-avatar pet-avatar" aria-hidden="true"></span></button><span class="companion-status"></span><div class="pet-controls" aria-label="桌宠控制"><button type="button" class="pet-mini-drag" title="拖动或用方向键移动" aria-label="移动桌宠">⠿</button><button type="button" data-panel="chat" title="快捷对话" aria-label="快捷对话">✎<span>对话</span></button><button type="button" data-panel="activity" title="任务动态" aria-label="任务动态">◷<span class="pet-activity-count">0</span></button><button type="button" data-panel="menu" title="桌宠菜单" aria-label="桌宠菜单">⋯</button></div><button type="button" id="pet-companion-restore" hidden aria-label="请出桌宠">✦</button>`;
    const panel = document.createElement('section');
    panel.id = 'pet-companion-panel'; panel.hidden = true; panel.setAttribute('aria-label', '桌宠控制面板');
    panel.innerHTML = `<div class="pet-panel-menu" role="menu"><div class="companion-tool-grid"></div><button type="button" data-do="mini" role="menuitem">切换 Mini 模式</button><a href="pet.html" role="menuitem">形象与偏好设置</a><button type="button" data-do="away" role="menuitem">收进星匣</button><button type="button" data-do="hide" role="menuitem">隐藏桌宠</button></div><form class="pet-quick-chat" hidden><label for="pet-quick-input">和 AI 说点什么</label><textarea id="pet-quick-input" rows="3" maxlength="12000" placeholder="输入请求，Enter 发送"></textarea><div><small>Shift + Enter 换行</small><button type="submit">发送 ↗</button></div><p class="pet-chat-error" role="status"></p></form><div class="pet-activity-tray" hidden><strong>任务动态</strong><div class="pet-activity-list"></div></div>`;
    const bubble = document.createElement('div'); bubble.className = 'companion-speech'; bubble.hidden = true; bubble.setAttribute('role', 'status');
    document.body.append(stage, panel, bubble);
    const launcher = stage.querySelector('.pet-launcher'), avatar = stage.querySelector('.pet-avatar'), box = stage.querySelector('#pet-companion-restore');
    const controls = stage.querySelector('.pet-controls'), form = panel.querySelector('form'), input = panel.querySelector('textarea');
    const actor = new PetActor({ container: avatar, scale: G.figure(G.userScale(cfg)).engine, groundBottom: 0, stationary: true, statusDriven: true, autonomous: false, chatty: false, pointerTracking: false, custom: Config.imageUrl(cfg) || null, motion: cfg.motion, followPointer: cfg.followPointer });
    actor.el.tabIndex = -1; actor.el.removeAttribute('role'); actor.el.style.pointerEvents = 'none';
    const motionOn = () => cfg.motion !== false && !reduced.matches;
    const busy = () => Status.get().status !== 'idle';
    const fig = () => cfg.displayMode === 'mini' || cfg.away ? { w: 174, h: 34 } : { ...G.figure(G.userScale(cfg)), w: Math.max(174, G.figure(G.userScale(cfg)).w) };
    const miniHandle = stage.querySelector('.pet-mini-drag');
    const view = () => G.viewOf(innerWidth, window.visualViewport?.height || innerHeight);

    function save() {
      quietSave = true;
      try { cfg = Config.save(cfg); } finally { quietSave = false; }
    }
    function savePosition() {
      cfg.placement = { ...cfg.placement, [G.layoutOf(innerWidth)]: { ...spot } };
      cfg.anchor = G.anchorFromSpot(spot);
      save();
    }
    function say(text, force = false) {
      if (!force && cfg.speech === false) return;
      bubble.textContent = text; bubble.hidden = blocked || document.hidden;
      clearTimeout(messageTimer); messageTimer = setTimeout(() => { bubble.hidden = true; }, 3000);
      placePanels();
    }
    function placePanels() {
      const r = stage.getBoundingClientRect();
      if (!panel.hidden) {
        const width = panel.offsetWidth || 280, height = panel.offsetHeight || 240;
        const left = r.right + width + 12 < innerWidth ? r.right + 10 : r.left - width - 10;
        panel.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
        panel.style.top = Math.max(8, Math.min(r.bottom - height, innerHeight - height - 8)) + 'px';
      }
      if (!bubble.hidden) {
        bubble.style.left = Math.max(8, Math.min(r.left + r.width / 2 - bubble.offsetWidth / 2, innerWidth - bubble.offsetWidth - 8)) + 'px';
        bubble.style.top = Math.max(8, r.top - bubble.offsetHeight - 10) + 'px';
      }
    }
    function layout() {
      const mini = cfg.displayMode === 'mini';
      const p = G.pose(cfg.away ? { ...spot, place: 'floor' } : spot, view(), fig());
      if (!drag) { stage.style.left = p.left + 'px'; stage.style.bottom = p.bottom + 'px'; }
      stage.style.width = fig().w + 'px'; stage.style.height = fig().h + 'px';
      stage.dataset.mode = cfg.away ? 'away' : mini ? 'mini' : p.mode;
      stage.classList.toggle('is-mini', mini); stage.classList.toggle('is-away', cfg.away);
      stage.classList.toggle('is-still', !motionOn());
      stage.hidden = blocked;
      launcher.hidden = mini || cfg.away;
      box.hidden = !cfg.away; controls.hidden = cfg.away;
      panel.hidden = !panelMode || blocked || cfg.away;
      launcher.setAttribute('aria-expanded', String(panelMode === 'menu'));
      for (const button of controls.querySelectorAll('[data-panel]')) button.setAttribute('aria-expanded', String(button.dataset.panel === panelMode));
      actor.setScale(G.figure(G.userScale(cfg)).engine);
      syncActivity(); placePanels();
    }
    function syncActivity() {
      actor.setPaused(document.hidden || blocked || cfg.away || cfg.displayMode === 'mini');
      cancelAnimationFrame(raf); raf = 0;
      if (!document.hidden && !blocked && !cfg.away && cfg.displayMode !== 'mini' && motionOn()) { lastFrame = performance.now(); raf = requestAnimationFrame(tick); }
    }
    function refreshStatus() {
      const current = Status.get(), label = STATUS_META[current.status]?.label || '待命';
      stage.dataset.status = current.status;
      const badge = stage.querySelector('.companion-status');
      badge.textContent = current.status === 'idle' ? (cfg.name || '帕姆') : label;
      badge.hidden = cfg.showStatusBadge === false || cfg.away || cfg.displayMode === 'mini';
      launcher.setAttribute('aria-label', `${cfg.name || '帕姆'}，${label}。拖动移动，点击打开菜单`);
      const rows = Status.getActivities();
      const count = rows.filter(row => row.unread).length;
      stage.querySelector('.pet-activity-count').textContent = String(count);
      controls.querySelector('[data-panel="activity"]').setAttribute('aria-label', `任务动态，${count} 条待查看`);
      const list = panel.querySelector('.pet-activity-list'); list.replaceChildren();
      if (!rows.length) { const empty = document.createElement('p'); empty.textContent = '暂无任务，帕姆正在待命。'; list.append(empty); }
      for (const row of rows) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'pet-activity-item';
        const name = { ai: 'AI 对话', sync: '数据同步', knowledge: '知识库', network: '网络' }[row.source] || '任务';
        const title = document.createElement('strong'), detail = document.createElement('span');
        title.textContent = `${name} · ${STATUS_META[row.status]?.label || row.status}`;
        detail.textContent = row.detail; button.append(title, detail);
        button.dataset.status = row.status;
        button.addEventListener('click', () => { Status.acknowledge(row.source); closePanel(); if (row.source === 'ai') openAI(); else if (row.source === 'knowledge') window.SakuraKnowledgeUI?.open?.(); else say(row.detail, true); });
        list.append(button);
      }
    }
    function closePanel() { panelMode = ''; layout(); }
    function showPanel(mode) {
      patrol = null; actor.endDrag();
      panelMode = mode === panelMode ? '' : mode;
      panel.querySelector('.pet-panel-menu').hidden = panelMode !== 'menu';
      form.hidden = panelMode !== 'chat'; panel.querySelector('.pet-activity-tray').hidden = panelMode !== 'activity';
      refreshStatus(); layout();
      panel.querySelector('.pet-chat-error').textContent = '';
      if (panelMode === 'chat') input.focus({ preventScroll: true });
      else if (panelMode) panel.querySelector(panelMode === 'menu' ? '.pet-panel-menu button, .pet-panel-menu a' : '.pet-activity-item')?.focus({ preventScroll: true });
    }
    function renderTools() {
      const grid = panel.querySelector('.companion-tool-grid'); grid.replaceChildren();
      for (const key of cfg.quickActions || []) {
        const spec = QUICK[key]; if (!spec) continue;
        const button = document.createElement('button'); button.type = 'button'; button.setAttribute('role', 'menuitem'); button.textContent = spec[0];
        button.addEventListener('click', () => {
          closePanel();
          if (key === 'knowledge') window.SakuraKnowledgeUI?.open?.();
          else if (key === 'recent-note') window.SakuraKnowledgeUI?.openRecent?.();
          else if (key === 'ai') openAI();
          else document.querySelector(spec[1])?.click();
        }); grid.append(button);
      }
      panel.querySelector('[data-do="mini"]').textContent = cfg.displayMode === 'mini' ? '显示帕姆' : '切换 Mini 模式';
    }
    function refresh() {
      spot = G.spotFor(cfg, G.layoutOf(innerWidth));
      const url = Config.imageUrl(cfg) || null;
      if (url !== actor.custom) actor.setCustom(url);
      actor.setMotion(cfg.motion); actor.setFollowPointer(cfg.followPointer);
      renderTools(); refreshStatus(); layout();
    }
    function tick(now) {
      const dt = Math.min(0.05, (now - lastFrame) / 1000); lastFrame = now;
      if (!document.hidden && !blocked && !cfg.away && cfg.displayMode !== 'mini' && !drag && !panelMode) {
        if (cfg.activityMode === 'patrol' && !busy() && spot.place !== 'side') {
          if (!patrol && now > nextPatrol) patrol = { target: Math.max(0.12, Math.min(0.88, spot.at + (Math.random() < 0.5 ? -0.13 : 0.13))) };
          if (patrol) {
            const delta = patrol.target - spot.at, step = 55 * dt / innerWidth;
            if (Math.abs(delta) <= step) { spot.at = patrol.target; patrol = null; actor.endDrag(); nextPatrol = now + 7000; savePosition(); }
            else { actor.setDragged(delta); spot.at += Math.sign(delta) * step; }
            const p = G.pose(spot, view(), fig()); stage.style.left = p.left + 'px';
          }
        }
        if (!patrol && pointer.x !== null) actor.lookAt(pointer.x, pointer.y);
      }
      raf = requestAnimationFrame(tick);
    }
    listen(controls, 'click', event => { const button = event.target.closest('[data-panel]'); if (button) showPanel(button.dataset.panel); });
    listen(launcher, 'click', () => { if (suppressed) { suppressed = false; return; } showPanel('menu'); if (Status.get().status === 'idle') actor.emote('wave', 1.2); });
    listen(launcher, 'dblclick', () => { if (suppressed) return; closePanel(); actor.emote('jump', 1); });
    listen(stage, 'contextmenu', event => { event.preventDefault(); showPanel('menu'); });
    listen(box, 'click', () => { cfg.away = false; save(); refresh(); actor.emote('wave'); });
    listen(panel, 'click', event => {
      const action = event.target.closest('[data-do]')?.dataset.do;
      if (action === 'mini') { cfg.displayMode = cfg.displayMode === 'mini' ? 'pet' : 'mini'; save(); closePanel(); refresh(); }
      if (action === 'away') { cfg.away = true; save(); closePanel(); refresh(); }
      if (action === 'hide') { cfg.homeWidget = false; save(); reconcile(); }
    });
    listen(form, 'submit', event => {
      event.preventDefault(); const text = input.value.trim(); if (!text) return;
      if (/^\/pet$/i.test(text)) { input.value = ''; window.dispatchEvent(new Event('nav:pet:toggle')); return; }
      const request = { text, accepted: false };
      window.dispatchEvent(new CustomEvent('nav:ai:compose', { detail: request }));
      if (request.accepted) { input.value = ''; closePanel(); }
      else panel.querySelector('.pet-chat-error').textContent = request.error || 'AI 尚未就绪，请先打开 AI 助手。';
    });
    listen(input, 'keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } });
    function startDrag(event) {
      if (event.button !== 0 || !event.isPrimary) return;
      const r = stage.getBoundingClientRect();
      drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, lastX: event.clientX, dx: event.clientX - r.left, dy: event.clientY - r.top, moved: false, original: { ...spot } };
      suppressed = false; event.currentTarget.setPointerCapture(event.pointerId);
    }
    listen(launcher, 'pointerdown', startDrag);
    listen(miniHandle, 'pointerdown', startDrag);
    listen(window, 'pointermove', event => {
      if (event.pointerType !== 'touch') { pointer.x = event.clientX; pointer.y = event.clientY; }
      if (!drag || drag.id !== event.pointerId) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
      drag.moved = true; suppressed = true; panelMode = ''; panel.hidden = true; patrol = null;
      stage.classList.add('is-dragging');
      const v = view(), f = fig();
      const left = Math.max(8, Math.min(v.w - f.w - 8, event.clientX - drag.dx));
      const bottom = Math.max(v.floor, Math.min(v.h - f.h - 8, v.h - event.clientY + drag.dy - f.h));
      stage.style.left = left + 'px'; stage.style.bottom = bottom + 'px';
      actor.setDragged(event.clientX - drag.lastX); drag.lastX = event.clientX;
    }, { passive: true });
    function release(event) {
      if (!drag || event.pointerId !== drag.id) return;
      const finished = drag; drag = null; actor.endDrag(); stage.classList.remove('is-dragging');
      if (event.type === 'pointercancel') spot = finished.original;
      else if (finished.moved) {
        spot = { place: 'free', edge: event.clientX < innerWidth / 2 ? 'left' : 'right', at: (parseFloat(stage.style.left) + fig().w / 2) / view().w, y: parseFloat(stage.style.bottom) / view().h };
        savePosition();
      }
      layout();
    }
    for (const handle of [launcher, miniHandle]) ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => listen(handle, type, release));
    listen(document, 'pointerleave', () => { pointer.x = pointer.y = null; actor.clearLook(); });
    function moveByKey(event) {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Escape') { spot = G.homeSpot(); closePanel(); }
      else {
        const r = stage.getBoundingClientRect();
        spot = { place: 'free', edge: r.left < innerWidth / 2 ? 'left' : 'right', at: Math.max(0.05, Math.min(0.95, (r.left + fig().w / 2 + (event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0)) / innerWidth)), y: Math.max(0, Math.min(1, (parseFloat(stage.style.bottom) + (event.key === 'ArrowUp' ? 16 : event.key === 'ArrowDown' ? -16 : 0)) / view().h)) };
      }
      savePosition(); layout();
    }
    listen(launcher, 'keydown', moveByKey);
    listen(miniHandle, 'keydown', moveByKey);
    listen(document, 'pointerdown', event => { if (panelMode && !panel.contains(event.target) && !stage.contains(event.target)) closePanel(); });
    listen(document, 'keydown', event => {
      if (event.key === 'Escape' && panelMode) { event.preventDefault(); closePanel(); (cfg.displayMode === 'mini' ? miniHandle : launcher).focus(); }
      if (panelMode === 'menu' && ['ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
        event.preventDefault(); const items = [...panel.querySelectorAll('[role="menuitem"]')];
        const at = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }
    });
    function overlay() { blocked = !!document.querySelector('dialog[open]'); if (blocked) panelMode = ''; layout(); }
    const observer = new MutationObserver(overlay);
    document.querySelectorAll('dialog').forEach(el => observer.observe(el, { attributes: true, attributeFilter: ['open', 'hidden'] }));
    const unsubscribe = Status.on(() => { if (busy()) { patrol = null; if (!drag) actor.endDrag(); } refreshStatus(); placePanels(); });
    listen(window, 'resize', () => { if (!drag) { spot = G.spotFor(cfg, G.layoutOf(innerWidth)); layout(); } });
    if (window.visualViewport) listen(window.visualViewport, 'resize', layout);
    listen(document, 'visibilitychange', syncActivity);
    listen(reduced, 'change', syncActivity);
    refresh(); overlay();
    return { refresh, focusChat() { showPanel('chat'); }, destroy() { lifetime.abort(); observer.disconnect(); unsubscribe(); cancelAnimationFrame(raf); clearTimeout(messageTimer); actor.destroy(); stage.remove(); panel.remove(); bubble.remove(); } };
  }
  function reconcile() {
    cfg = Config.load(); if (quietSave) return;
    if (!cfg.homeWidget) { instance?.destroy(); instance = null; }
    else if (instance) instance.refresh(); else instance = mount();
  }
  async function start() {
    if (window.SakuraRemote?.ready) { try { await window.SakuraRemote.ready; } catch (_) {} }
    try { await Config.ensureMigrated(Config.load()); } catch (_) {}
    if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    reconcile();
    addEventListener('sakura-pet-config', reconcile); addEventListener('pageshow', reconcile);
    addEventListener('nav:pet:toggle', () => { cfg = Config.load(); cfg.homeWidget = !cfg.homeWidget; cfg.away = false; Config.save(cfg); reconcile(); });
    addEventListener('storage', event => { if ([window.SakuraPet.SAVE_KEY, window.SakuraPet.V2_KEY].includes(event.key)) reconcile(); });
    addEventListener('keydown', event => {
      if (!(event.altKey && event.shiftKey && event.code === 'KeyP')) return;
      event.preventDefault(); cfg = Config.load(); cfg.homeWidget = true; cfg.away = false; Config.save(cfg); reconcile(); instance?.focusChat();
    });
    try {
      const channel = new BroadcastChannel(`sakura-pet-config:${window.Auth?.currentUser?.()?.id || 'local'}`);
      channel.addEventListener('message', event => { if (event.data?.schemaVersion === 3) { window.SakuraRemote?.acceptPetConfig(window.SakuraPetConfig.normalizeV3(event.data)); reconcile(); } });
      addEventListener('pagehide', event => { if (!event.persisted) channel.close(); });
    } catch (_) {}
    addEventListener('pagehide', event => { if (!event.persisted) { instance?.destroy(); instance = null; } });
    addEventListener('offline', () => window.SakuraPetEvents.emit('nav:network:offline'));
    addEventListener('online', () => window.SakuraPetEvents.emit('nav:network:online'));
    if (!navigator.onLine) window.SakuraPetEvents.emit('nav:network:offline');
  }
  start();
})();
