/* Navigation owns the home page and adaptive 3-column workspace (left music, center nav, right AI). */
(function () {
  "use strict";

  const WING_BREAKPOINT_XL = 1520;
  const WING_BREAKPOINT_DUAL = 1320;
  const WING_BREAKPOINT_SINGLE = 1080;
  const SECONDARY_BREAKPOINT = 1180;

  /**
   * Pure layout calculator for the left music / right AI docked sidebars.
   * Mirrors the CSS @media contract in styles/navigation-home.css:
   * - vw >= 1520: single (368 / 396), dual (340 / 368)
   * - 1320 <= vw < 1520: single (348 / 368), dual (316 / 336)
   * - 1080 <= vw < 1320: single docked (332 / 352); if both open (and AI not expanded),
   *   keep lastOpened docked and degrade the other side to overlay
   * - vw < 1080: any open wing degrades to overlay drawer (never docked)
   */
  function computeWingLayout(input) {
    const opts = input && typeof input === "object" ? input : {};
    const rawVw = Number(opts.viewportWidth);
    const viewportWidth = Number.isFinite(rawVw) && rawVw >= 0 ? rawVw : 1440;
    const musicOpen = Boolean(opts.musicOpen);
    const aiOpen = Boolean(opts.aiOpen);
    const aiExpanded = Boolean(aiOpen && opts.aiExpanded);
    const lastOpened = opts.lastOpened === "music" || opts.lastOpened === "ai" ? opts.lastOpened : null;

    const musicDockable = musicOpen;
    const aiDockable = aiOpen && !aiExpanded;

    let tier = "sm";
    let musicDocked = false;
    let aiDocked = false;
    let bothDocked = false;
    let musicOverlay = false;
    let aiOverlay = false;
    let musicWidth = 0;
    let aiWidth = 0;

    if (viewportWidth >= WING_BREAKPOINT_DUAL) {
      tier = viewportWidth >= WING_BREAKPOINT_XL ? "xl" : "lg";
      musicDocked = musicDockable;
      aiDocked = aiDockable;
      bothDocked = musicDocked && aiDocked;
      if (tier === "xl") {
        musicWidth = musicDocked ? (bothDocked ? 340 : 368) : 0;
        aiWidth = aiDocked ? (bothDocked ? 368 : 396) : 0;
      } else {
        musicWidth = musicDocked ? (bothDocked ? 316 : 348) : 0;
        aiWidth = aiDocked ? (bothDocked ? 336 : 368) : 0;
      }
    } else if (viewportWidth >= WING_BREAKPOINT_SINGLE) {
      tier = "md";
      if (musicDockable && aiDockable) {
        if (lastOpened === "music") {
          musicDocked = true;
          aiOverlay = true;
          musicWidth = 332;
        } else {
          aiDocked = true;
          musicOverlay = true;
          aiWidth = 352;
        }
      } else {
        musicDocked = musicDockable;
        aiDocked = aiDockable;
        musicWidth = musicDocked ? 332 : 0;
        aiWidth = aiDocked ? 352 : 0;
      }
    } else {
      tier = "sm";
      musicOverlay = musicOpen;
      aiOverlay = aiOpen && !aiExpanded;
    }

    return {
      tier,
      viewportWidth,
      musicOpen,
      aiOpen,
      aiExpanded,
      lastOpened,
      musicDocked,
      aiDocked,
      bothDocked,
      musicOverlay,
      aiOverlay,
      musicWidth,
      aiWidth,
      bodyClasses: {
        "music-open": musicOpen,
        "ai-open": aiOpen,
        "wing-music-docked": musicDocked,
        "wing-ai-docked": aiDocked,
        "wings-both-docked": bothDocked,
        "wing-overlay-music": musicOverlay,
        "wing-overlay-ai": aiOverlay,
      },
    };
  }

  function shouldCompactSecondary(input) {
    const opts = input && typeof input === "object" ? input : {};
    const rawVw = Number(opts.viewportWidth);
    const viewportWidth = Number.isFinite(rawVw) && rawVw >= 0 ? rawVw : 1440;
    return Boolean(opts.matrixEmpty || opts.musicDocked || opts.aiDocked || viewportWidth < SECONDARY_BREAKPOINT);
  }

  function clearPanelInlineGeometry(el) {
    if (!el || !el.style) return;
    el.style.top = "";
    el.style.left = "";
    el.style.right = "";
    el.style.bottom = "";
    el.style.width = "";
    el.style.height = "";
  }

  function NavigationHomeUIFactory({ $, Store, escapeHtml, recordRecentUsage, toast }) {
    const app = $("#main-content");
    const tools = $("#dialog-nav-tools");
    const manage = $("#dialog-nav-manage");
    const full = $("#dialog-nav-quick");
    const musicPanel = $("#music-panel");
    const aiPanel = $("#ai-panel");
    const matrixHome = $("#priority-matrix-home");
    const esc = value => escapeHtml(String(value ?? ""));
    let ready = false;
    let selected = "starred";
    let queued = false;
    let lastOpenedWing = null;
    let prevMusicOpen = Boolean(musicPanel && !musicPanel.hidden);
    let prevAiOpen = Boolean(aiPanel && !aiPanel.hidden);
    let currentWingLayout = null;
    const small = typeof matchMedia === "function"
      ? matchMedia("(max-width: 1023px)")
      : { matches: false, addEventListener() {} };

    app.classList.add("nav-focused");

    // 1) Workspace grid: main column (quick -> control bar -> groups) + smart secondary (priority matrix)
    const workspace = document.createElement("div");
    workspace.className = "nav-workspace";
    workspace.innerHTML =
      '<div class="nav-main-column">' +
        '<section id="nav-quick" aria-label="快捷网址" hidden>' +
          '<div class="nav-quick-head">' +
            '<div id="nav-quick-tabs" role="group" aria-label="快捷网址来源"></div>' +
            '<button type="button" class="mini-btn" id="nav-quick-more">更多</button>' +
          '</div>' +
          '<div id="nav-quick-links"></div>' +
        '</section>' +
      '</div>' +
      '<aside class="nav-secondary" aria-label="安排简览"></aside>';
    app.insertBefore(workspace, $("#top-row"));

    const main = workspace.querySelector(".nav-main-column");
    const controlBar = document.createElement("div");
    controlBar.className = "nav-control-bar";
    controlBar.innerHTML =
      '<div class="nav-control-tabs"></div>' +
      '<div class="nav-control-actions"></div>';
    const controlTabs = controlBar.querySelector(".nav-control-tabs");
    const controlActions = controlBar.querySelector(".nav-control-actions");

    const groupTabs = $("#group-tabs");
    if (groupTabs) controlTabs.append(groupTabs);
    main.append(controlBar);
    const groupsContainer = $("#groups-container");
    if (groupsContainer) main.append(groupsContainer);
    if (matrixHome) workspace.querySelector(".nav-secondary").append(matrixHome);
    $("#nav-quick-full")?.append($("#starred-card"), $("#recent-card"));
    $("#nav-tool-widgets")?.append($("#weather-card"), $("#upcoming-card"));
    const topRow = $("#top-row");
    if (topRow) topRow.hidden = true;

    // 2) Lightweight single-row header bar: weather pill + high-frequency tools + "更多" button
    const actions = document.createElement("div");
    actions.className = "nav-header-actions";
    actions.innerHTML =
      '<button type="button" class="mini-btn" id="nav-weather-summary" hidden aria-label="查看天气详情"></button>' +
      '<div class="nav-header-tools" role="toolbar" aria-label="常用工具"></div>' +
      '<button type="button" class="mini-btn" id="nav-tools-open" aria-haspopup="dialog">更多</button>';
    const headerTools = actions.querySelector(".nav-header-tools");
    for (const id of ["btn-calendar", "btn-todo", "btn-knowledge", "btn-theme", "btn-settings"]) {
      const node = $("#" + id);
      if (node) headerTools.append(node);
    }
    app.querySelector(".header-bar")?.append(actions);

    // 3) Low-frequency tools inside #dialog-nav-tools (#music-fab and #ai-fab stay in document.body!)
    const toolGrid = $("#nav-tool-grid");
    const matrixButton = document.createElement("button");
    matrixButton.type = "button";
    matrixButton.className = "topbar-btn";
    matrixButton.dataset.openMatrix = "";
    matrixButton.innerHTML = '<span class="topbar-ico" data-astral-icon="grid" aria-hidden="true"></span><span class="topbar-txt">四象限安排</span>';
    if (toolGrid) {
      toolGrid.append(matrixButton);
      for (const id of ["btn-install-app", "btn-logout"]) {
        const node = $("#" + id);
        if (node) toolGrid.append(node);
      }
    }

    // 4) Unified sticky control bar actions: filter + add + edit toggle + manage
    const toolbar = app.querySelector(".toolbar");
    const left = app.querySelector(".toolbar-left");
    const manageGrid = $("#nav-management-grid");
    const filterWrap = left?.querySelector(".filter-wrap");
    const addBtn = $("#btn-add");
    if (left && manageGrid) {
      for (const node of [...left.children]) {
        if (node.id !== "btn-add" && !node.classList.contains("filter-wrap")) {
          manageGrid.append(node);
        }
      }
    }
    if (filterWrap) controlActions.append(filterWrap);
    if (addBtn) controlActions.append(addBtn);

    const editToggle = document.createElement("button");
    editToggle.type = "button";
    editToggle.id = "nav-edit-toggle";
    editToggle.className = "chip nav-edit-toggle";
    editToggle.setAttribute("aria-pressed", document.body.dataset.edit === "1" ? "true" : "false");
    editToggle.setAttribute("aria-label", "切换编辑模式");
    editToggle.setAttribute("data-tip", "编辑分组与排序 (E)");
    editToggle.textContent = "编辑";
    controlActions.append(editToggle);

    const manageButton = document.createElement("button");
    manageButton.type = "button";
    manageButton.className = "chip";
    manageButton.id = "nav-manage-open";
    manageButton.textContent = "管理";
    manageButton.setAttribute("aria-haspopup", "dialog");
    controlActions.append(manageButton);

    if (toolbar) toolbar.hidden = true;

    function syncEditToggle() {
      const editing = document.body.dataset.edit === "1";
      editToggle.setAttribute("aria-pressed", editing ? "true" : "false");
      editToggle.classList.toggle("is-active", editing);
    }
    editToggle.addEventListener("click", () => {
      const next = document.body.dataset.edit === "1" ? "0" : "1";
      document.body.dataset.edit = next;
      syncEditToggle();
      toast?.("编辑模式 " + (next === "1" ? "已开启" : "已关闭"));
    });
    if (typeof MutationObserver === "function") {
      new MutationObserver(syncEditToggle).observe(document.body, {
        attributes: true,
        attributeFilter: ["data-edit"],
      });
    }

    // 5) Floating bottom-left mini music player mounted directly on document.body
    const MINI_ICO_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><polygon points="8 5 19 12 8 19 8 5"/></svg>';
    const MINI_ICO_PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
    const mini = document.createElement("div");
    mini.id = "nav-mini-player";
    mini.hidden = true;
    mini.setAttribute("role", "region");
    mini.setAttribute("aria-label", "正在播放");
    mini.innerHTML =
      '<button type="button" id="nav-mini-title" class="nav-mini-main" aria-label="打开音乐播放器">' +
        '<span class="nav-mini-art" aria-hidden="true">' +
          '<img class="nav-mini-cover" alt="" hidden />' +
          '<span class="nav-mini-note"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span>' +
          '<span class="nav-mini-eq"><i></i><i></i><i></i></span>' +
        '</span>' +
        '<span class="nav-mini-text">' +
          '<span class="nav-mini-headline">' +
            '<span class="nav-mini-name">音乐</span>' +
            '<span class="nav-mini-artist" hidden></span>' +
          '</span>' +
          '<span class="nav-mini-lyric" hidden></span>' +
        '</span>' +
      '</button>' +
      '<div class="nav-mini-controls">' +
        '<span class="nav-mini-time" aria-hidden="true">00:00 / 00:00</span>' +
        '<button type="button" id="nav-mini-prev" class="nav-mini-btn" aria-label="上一首" title="上一首"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" y2="5"/></svg></button>' +
        '<button type="button" id="nav-mini-play" class="nav-mini-btn nav-mini-play" aria-label="播放音乐" title="播放 / 暂停">' + MINI_ICO_PLAY + '</button>' +
        '<button type="button" id="nav-mini-next" class="nav-mini-btn" aria-label="下一首" title="下一首"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg></button>' +
        '<button type="button" id="nav-mini-open" class="nav-mini-btn" aria-label="展开音乐面板" title="展开音乐面板"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg></button>' +
      '</div>' +
      '<div class="nav-mini-progress" aria-hidden="true"><div class="nav-mini-progress-bar"></div></div>';
    document.body.append(mini);

    const miniArt = mini.querySelector(".nav-mini-art");
    const miniCover = mini.querySelector(".nav-mini-cover");
    const miniName = mini.querySelector(".nav-mini-name");
    const miniArtist = mini.querySelector(".nav-mini-artist");
    const miniLyric = mini.querySelector(".nav-mini-lyric");
    const miniTime = mini.querySelector(".nav-mini-time");
    const miniPlay = $("#nav-mini-play");
    miniCover.addEventListener("error", () => {
      miniCover.hidden = true;
      miniCover.removeAttribute("src");
      miniArt.classList.remove("has-cover");
    });
    $("#nav-mini-title").addEventListener("click", () => window.MusicUI?.show());
    $("#nav-mini-open").addEventListener("click", () => window.MusicUI?.show());
    $("#nav-mini-prev").addEventListener("click", () => window.Music?.prev());
    miniPlay.addEventListener("click", () => window.Music?.togglePlay());
    $("#nav-mini-next").addEventListener("click", () => window.Music?.next());

    // 6) Dialog launcher handlers
    if (toolGrid) {
      toolGrid.addEventListener("click", event => {
        if (event.target.closest("button, a")) tools?.close();
      }, true);
    }
    manageGrid?.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (button && button.id !== "btn-export") manage?.close();
    }, true);
    $("#upcoming-expand")?.addEventListener("click", () => tools?.close(), true);
    $("#nav-tools-open")?.addEventListener("click", () => Dlg.open(tools));
    $("#nav-weather-summary")?.addEventListener("click", () => {
      Dlg.open(tools);
      $("#weather-card")?.scrollIntoView?.({ block: "nearest" });
    });
    manageButton.addEventListener("click", () => Dlg.open(manage));

    // 7) Adaptive three-column wing docking & priority matrix smart collapse
    function syncMiniVisibilityClass() {
      const musicOpen = Boolean(musicPanel && !musicPanel.hidden) || document.body.classList.contains("music-open");
      document.body.classList.toggle("has-mini-music", !mini.hidden && !musicOpen);
    }

    function syncSecondaryLayout() {
      const vw = typeof window !== "undefined" && Number.isFinite(window.innerWidth) ? window.innerWidth : 1440;
      const matrixEmpty = Boolean(
        matrixHome && (
          matrixHome.classList.contains("is-empty") ||
          matrixHome.dataset?.count === "0"
        )
      );
      const compact = shouldCompactSecondary({
        viewportWidth: vw,
        matrixEmpty,
        musicDocked: document.body.classList.contains("wing-music-docked"),
        aiDocked: document.body.classList.contains("wing-ai-docked"),
      });
      workspace.classList.toggle("is-compact-secondary", compact);
      workspace.classList.toggle("is-secondary-empty", matrixEmpty);
      return compact;
    }

    let wingObserver = null;
    function syncWings(lastOpened) {
      const musicOpen = Boolean(musicPanel && !musicPanel.hidden);
      const aiOpen = Boolean(aiPanel && !aiPanel.hidden);
      const aiExpanded = Boolean(aiOpen && aiPanel.classList.contains("is-expanded"));

      if (lastOpened === "music" || lastOpened === "ai") {
        lastOpenedWing = lastOpened;
      } else {
        if (musicOpen && !prevMusicOpen) lastOpenedWing = "music";
        else if (aiOpen && !prevAiOpen) lastOpenedWing = "ai";
      }
      if (musicOpen && !aiOpen) lastOpenedWing = "music";
      else if (aiOpen && !musicOpen) lastOpenedWing = "ai";
      else if (!musicOpen && !aiOpen) lastOpenedWing = null;

      prevMusicOpen = musicOpen;
      prevAiOpen = aiOpen;

      const vw = typeof window !== "undefined" && Number.isFinite(window.innerWidth) ? window.innerWidth : 1440;
      const layout = computeWingLayout({
        viewportWidth: vw,
        musicOpen,
        aiOpen,
        aiExpanded,
        lastOpened: lastOpenedWing,
      });
      currentWingLayout = layout;

      for (const [cls, on] of Object.entries(layout.bodyClasses)) {
        document.body.classList.toggle(cls, on);
      }
      if (musicPanel) {
        musicPanel.classList.toggle("is-docked", layout.musicDocked);
      }
      if (aiPanel) {
        aiPanel.classList.toggle("is-docked", layout.aiDocked);
        if (layout.aiDocked) {
          clearPanelInlineGeometry(aiPanel);
        }
      }

      wingObserver?.takeRecords?.();
      syncMiniVisibilityClass();
      syncSecondaryLayout();
      return layout;
    }

    let resizeQueued = false;
    function scheduleWingSync() {
      if (resizeQueued) return;
      if (typeof requestAnimationFrame === "function") {
        resizeQueued = true;
        requestAnimationFrame(() => {
          resizeQueued = false;
          syncWings();
        });
      } else {
        syncWings();
      }
    }

    window.addEventListener("music:visibility", event => {
      const claimLast = event?.detail?.open === true && (!event?.detail?.reason || event.detail.reason === "open");
      syncWings(claimLast ? "music" : undefined);
    });
    window.addEventListener("ai:visibility", event => {
      const claimLast = event?.detail?.open === true && (!event?.detail?.reason || event.detail.reason === "open");
      syncWings(claimLast ? "ai" : undefined);
    });
    window.addEventListener("resize", scheduleWingSync, { passive: true });
    window.addEventListener("orientationchange", scheduleWingSync, { passive: true });
    window.addEventListener("priority-matrix:updated", () => syncSecondaryLayout());

    if (typeof MutationObserver === "function") {
      wingObserver = new MutationObserver(() => {
        const musicOpen = Boolean(musicPanel && !musicPanel.hidden);
        const aiOpen = Boolean(aiPanel && !aiPanel.hidden);
        const aiExpanded = Boolean(aiOpen && aiPanel.classList.contains("is-expanded"));
        if (
          !currentWingLayout ||
          musicOpen !== currentWingLayout.musicOpen ||
          aiOpen !== currentWingLayout.aiOpen ||
          aiExpanded !== currentWingLayout.aiExpanded
        ) {
          syncWings();
        }
      });
      if (musicPanel) wingObserver.observe(musicPanel, { attributes: true, attributeFilter: ["hidden", "class"] });
      if (aiPanel) wingObserver.observe(aiPanel, { attributes: true, attributeFilter: ["hidden", "class"] });

      if (matrixHome) {
        new MutationObserver(() => syncSecondaryLayout()).observe(matrixHome, {
          attributes: true,
          attributeFilter: ["class", "data-count", "hidden"],
        });
      }
    }

    const navWorkspaceApi = {
      syncWings,
      getState() {
        const layout = currentWingLayout || syncWings();
        return {
          ...layout,
          lastOpenedWing,
          hasMiniMusic: document.body.classList.contains("has-mini-music"),
          compactSecondary: workspace.classList.contains("is-compact-secondary"),
          editMode: document.body.dataset.edit === "1",
        };
      },
      computeWingLayout,
    };
    window.NavWorkspace = navWorkspaceApi;

    // 8) Quick links (starred / recent)
    function collect() {
      return {
        starred: Store.settings.showStarred ? HomepageLayout.collectStarredLinks(Store.state.groups, Infinity) : [],
        recent: Store.settings.showRecent ? HomepageLayout.collectRecentLinks(Store.state.groups, 20) : [],
      };
    }

    function refresh() {
      if (!ready) return;
      const lists = collect();
      const names = { starred: "星标", recent: "最近使用" };
      const available = Object.keys(lists).filter(key => lists[key].length);
      $("#nav-quick").hidden = !available.length;
      if (!available.includes(selected)) selected = available[0] || "starred";
      $("#nav-quick-tabs").innerHTML = available.map(key => `<button type="button" data-quick-kind="${key}" aria-pressed="${key === selected}">${names[key]} <span>${lists[key].length}</span></button>`).join("");
      $("#nav-quick-links").innerHTML = lists[selected].slice(0, small.matches ? 4 : 8).map(link => `<a href="${esc(link.url)}" target="${Store.settings.newTab ? "_blank" : "_self"}" rel="noopener noreferrer" data-quick-link="${esc(link.id)}" title="${esc(link.name || link.url)}">${link.icon ? `<img src="${esc(link.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="nav-quick-letter" aria-hidden="true">${esc((link.name || "?").slice(0, 1))}</span>`}<span>${esc(link.name || link.url)}</span></a>`).join("");
      if (full) full.dataset.kind = selected;
      const quickTitle = $("#nav-quick-title");
      if (quickTitle) quickTitle.textContent = selected === "starred" ? "星标网址" : "最近使用";
    }
    function scheduleRefresh() {
      if (!ready || queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; refresh(); });
    }
    $("#nav-quick-tabs").addEventListener("click", event => {
      const button = event.target.closest("[data-quick-kind]");
      if (!button) return;
      selected = button.dataset.quickKind;
      refresh();
      $("#nav-quick-tabs").querySelector(`[data-quick-kind="${selected}"]`)?.focus();
    });
    $("#nav-quick-more").addEventListener("click", () => { refresh(); Dlg.open(full); });
    $("#nav-quick-links").addEventListener("click", event => {
      const anchor = event.target.closest("[data-quick-link]");
      if (!anchor) return;
      const link = Store.state.groups.flatMap(group => group.links).find(item => item.id === anchor.dataset.quickLink);
      if (link) { recordRecentUsage(link); setTimeout(scheduleRefresh, 100); }
    });
    if (typeof MutationObserver === "function" && $("#nav-quick-full")) {
      new MutationObserver(scheduleRefresh).observe($("#nav-quick-full"), {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
    small.addEventListener("change", scheduleRefresh);

    // 9) Weather pill summary
    function refreshWeather() {
      const summary = $("#nav-weather-summary");
      const weatherCard = $("#weather-card");
      if (!summary || !weatherCard) return;
      summary.hidden = weatherCard.hidden;
      const rawCity = String($("#w-active-name")?.textContent || "天气").trim();
      const shortCity = rawCity.split(/[·・]/)[0].trim() || rawCity;
      const temp = String($("#w-temp")?.textContent || "--").trim();
      summary.textContent = `${temp}° ${shortCity}`;
      summary.title = `${rawCity} ${temp}°`;
    }
    if (typeof MutationObserver === "function" && $("#weather-card")) {
      new MutationObserver(refreshWeather).observe($("#weather-card"), {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }

    // 10) Floating bottom-left mini music bar synchronization
    let lastMiniTrackId = null;
    let lastMiniCover = "";
    let lastMiniLyric = "";
    function fmtMiniTime(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
      const mins = Math.floor(seconds / 60);
      const secs = Math.floor(seconds % 60);
      return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    function safeCoverUrl(raw) {
      const value = String(raw || "").trim();
      if (!value) return "";
      if (/^(https?:\/\/|\/|blob:|data:image\/)/i.test(value)) return value;
      return "";
    }
    function syncMiniLyric(detail) {
      let text = "";
      if (typeof detail === "string") text = detail.trim();
      else if (detail && typeof detail === "object") {
        text = String(detail.text ?? detail.orig ?? detail.line?.text ?? "").trim();
      } else {
        const active = $("#music-lyrics .lyric-line.active");
        text = String(active?.querySelector(".lyric-orig")?.textContent ?? active?.textContent ?? "").trim();
      }
      lastMiniLyric = text;
      const resolving = !!window.Music?._resolving;
      if (text) {
        miniLyric.textContent = text;
        miniLyric.hidden = false;
      } else if (resolving) {
        miniLyric.textContent = "正在加载音频…";
        miniLyric.hidden = false;
      } else {
        miniLyric.textContent = "";
        miniLyric.hidden = true;
      }
    }
    function syncMiniProgress(detail) {
      const audio = window.Music?.audio;
      const track = window.Music?.currentTrack?.();
      const cur = Number.isFinite(detail?.currentTime) ? detail.currentTime : (Number.isFinite(audio?.currentTime) ? audio.currentTime : 0);
      const dur = Number.isFinite(detail?.duration) && detail.duration > 0
        ? detail.duration
        : (Number.isFinite(audio?.duration) && audio.duration > 0 ? audio.duration : (Number(track?.duration) || 0));
      let ratio = 0;
      if (Number.isFinite(detail?.ratio)) ratio = detail.ratio;
      else if (Number.isFinite(detail?.progress)) ratio = detail.progress > 1 ? detail.progress / 100 : detail.progress;
      else if (dur > 0) ratio = cur / dur;
      ratio = Math.max(0, Math.min(1, ratio || 0));
      mini.style.setProperty("--mini-p", ratio.toFixed(4));
      miniTime.textContent = dur > 0 ? `${fmtMiniTime(cur)} / ${fmtMiniTime(dur)}` : fmtMiniTime(cur);
    }
    function refreshMusic(detail) {
      const audio = window.Music?.audio;
      const track = detail?.track !== undefined ? detail.track : window.Music?.currentTrack?.();
      const resolving = !!(detail?.resolving ?? window.Music?._resolving);
      const playing = !!(detail?.playing ?? (audio && !audio.paused && !!audio.src));
      const hasMedia = !!(audio?.src || playing || resolving || detail?.hasMedia);
      mini.hidden = !(track && hasMedia);
      mini.classList.toggle("is-playing", playing && !resolving);
      mini.classList.toggle("is-loading", resolving);
      syncMiniVisibilityClass();

      const trackId = track?.id || null;
      if (trackId !== lastMiniTrackId) {
        lastMiniTrackId = trackId;
        lastMiniLyric = "";
        mini.style.setProperty("--mini-p", "0");
      }

      miniName.textContent = track?.name || "音乐";
      const artist = String(track?.artists || "").trim();
      miniArtist.textContent = artist;
      miniArtist.hidden = !artist;

      const coverUrl = safeCoverUrl(detail?.cover || track?.cover || track?.pic);
      if (coverUrl !== lastMiniCover) {
        lastMiniCover = coverUrl;
        if (coverUrl) {
          miniCover.src = coverUrl;
          miniCover.hidden = false;
          miniArt.classList.add("has-cover");
        } else {
          miniCover.hidden = true;
          miniCover.removeAttribute("src");
          miniArt.classList.remove("has-cover");
        }
      }

      const showPause = playing || resolving;
      const label = resolving ? "取消加载" : playing ? "暂停音乐" : "播放音乐";
      const nextIcon = showPause ? MINI_ICO_PAUSE : MINI_ICO_PLAY;
      if (miniPlay.dataset.state !== (showPause ? "pause" : "play")) {
        miniPlay.dataset.state = showPause ? "pause" : "play";
        miniPlay.innerHTML = nextIcon;
      }
      miniPlay.setAttribute("aria-label", label);
      miniPlay.setAttribute("aria-busy", String(resolving));

      if (lastMiniLyric) {
        miniLyric.textContent = lastMiniLyric;
        miniLyric.hidden = false;
      } else if (resolving) {
        miniLyric.textContent = "正在加载音频…";
        miniLyric.hidden = false;
      } else {
        syncMiniLyric();
      }
      syncMiniProgress(detail);
    }
    window.addEventListener("music:state", event => refreshMusic(event.detail));
    window.addEventListener("music:progress", event => { if (!mini.hidden) syncMiniProgress(event.detail); });
    window.addEventListener("music:lyric", event => syncMiniLyric(event.detail));
    if (typeof MutationObserver === "function") {
      const musicObserver = new MutationObserver(() => refreshMusic());
      if ($("#music-play")) musicObserver.observe($("#music-play"), { attributes: true, childList: true });
      if ($("#music-title")) musicObserver.observe($("#music-title"), { childList: true, characterData: true, subtree: true });
      const progressObserver = new MutationObserver(() => { if (!mini.hidden) syncMiniProgress(); });
      if ($("#music-time-cur")) progressObserver.observe($("#music-time-cur"), { childList: true, characterData: true, subtree: true });
      const lyricObserver = new MutationObserver(() => { if (!mini.hidden) syncMiniLyric(); });
      if ($("#music-lyrics")) lyricObserver.observe($("#music-lyrics"), { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    }

    function init() {
      ready = true;
      refresh();
      refreshWeather();
      refreshMusic();
      syncEditToggle();
      syncWings();
      syncSecondaryLayout();
      window.AstralIcons?.mountAll(app);
      if (toolGrid) window.AstralIcons?.mountAll(toolGrid);
    }

    return { init, refresh, syncWings, syncSecondaryLayout, getState: navWorkspaceApi.getState };
  }

  NavigationHomeUIFactory.computeWingLayout = computeWingLayout;
  NavigationHomeUIFactory.shouldCompactSecondary = shouldCompactSecondary;

  if (typeof window !== "undefined") {
    window.NavigationHomeUIFactory = NavigationHomeUIFactory;
  }
  if (typeof module === "object" && module.exports) {
    module.exports = {
      NavigationHomeUIFactory,
      computeWingLayout,
      shouldCompactSecondary,
    };
  }
})();
