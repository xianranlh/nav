/* Navigation owns the home page. Existing tools keep their original DOM and handlers. */
(function () {
  "use strict";
  window.NavigationHomeUIFactory = function ({ $, Store, escapeHtml, recordRecentUsage }) {
    const app = $("#main-content"), tools = $("#dialog-nav-tools"), manage = $("#dialog-nav-manage"), full = $("#dialog-nav-quick");
    const esc = value => escapeHtml(String(value ?? ""));
    let ready = false, selected = "starred", queued = false;
    const small = matchMedia("(max-width: 1023px)");

    app.classList.add("nav-focused");
    const workspace = document.createElement("div");
    workspace.className = "nav-workspace";
    workspace.innerHTML = '<div class="nav-main-column"><section id="nav-quick" aria-label="快捷网址" hidden><div class="nav-quick-head"><div id="nav-quick-tabs" role="group" aria-label="快捷网址来源"></div><button type="button" class="mini-btn" id="nav-quick-more">更多</button></div><div id="nav-quick-links"></div></section></div><aside class="nav-secondary" aria-label="安排简览"></aside>';
    app.insertBefore(workspace, $("#top-row"));
    const main = workspace.querySelector(".nav-main-column");
    main.append($("#group-tabs"), $("#groups-container"));
    workspace.querySelector(".nav-secondary").append($("#priority-matrix-home"));
    $("#nav-quick-full").append($("#starred-card"), $("#recent-card"));
    $("#nav-tool-widgets").append($("#weather-card"), $("#upcoming-card"));
    $("#top-row").hidden = true;

    const actions = document.createElement("div");
    actions.className = "nav-header-actions";
    actions.innerHTML = '<button type="button" class="mini-btn" id="nav-weather-summary" hidden aria-label="查看天气详情"></button><button type="button" class="mini-btn" id="nav-tools-open" aria-haspopup="dialog">工具</button>';
    actions.append($("#btn-settings"));
    app.querySelector(".header-bar").append(actions);
    const toolGrid = $("#nav-tool-grid");
    for (const id of ["btn-calendar", "btn-todo", "btn-knowledge", "ai-fab", "music-fab", "btn-pet", "btn-theme", "btn-install-app", "btn-logout"]) {
      const node = $("#" + id);
      toolGrid.append(node);
      if (id === "ai-fab" || id === "music-fab") {
        const label = document.createElement("span");
        label.textContent = id === "ai-fab" ? "AI 助手" : "音乐";
        node.append(label);
      }
    }
    const matrixButton = document.createElement("button");
    matrixButton.type = "button"; matrixButton.className = "topbar-btn";
    matrixButton.dataset.openMatrix = ""; matrixButton.textContent = "四象限安排";
    toolGrid.prepend(matrixButton);
    const left = app.querySelector(".toolbar-left");
    for (const node of [...left.children]) {
      if (node.id !== "btn-add" && !node.classList.contains("filter-wrap")) $("#nav-management-grid").append(node);
    }
    const manageButton = document.createElement("button");
    manageButton.type = "button"; manageButton.className = "chip"; manageButton.id = "nav-manage-open";
    manageButton.textContent = "管理"; manageButton.setAttribute("aria-haspopup", "dialog");
    left.insertBefore(manageButton, left.querySelector(".filter-wrap"));

    const mini = document.createElement("div");
    mini.id = "nav-mini-player"; mini.hidden = true;
    mini.innerHTML = '<button type="button" id="nav-mini-title" aria-label="打开音乐播放器"></button><button type="button" id="nav-mini-play">暂停</button>';
    app.querySelector(".toolbar").after(mini);
    $("#nav-mini-title").addEventListener("click", () => window.MusicUI?.show());
    $("#nav-mini-play").addEventListener("click", () => window.Music?.togglePlay());

    // Close the launcher before a tool opens its own modal or non-modal panel.
    toolGrid.addEventListener("click", event => {
      if (event.target.closest("button, a")) tools.close();
    }, true);
    $("#nav-management-grid").addEventListener("click", event => {
      const button = event.target.closest("button");
      if (button && button.id !== "btn-export") manage.close();
    }, true);
    $("#upcoming-expand").addEventListener("click", () => tools.close(), true);
    $("#nav-tools-open").addEventListener("click", () => Dlg.open(tools));
    $("#nav-weather-summary").addEventListener("click", () => {
      Dlg.open(tools);
      $("#weather-card").scrollIntoView({ block: "nearest" });
    });
    manageButton.addEventListener("click", () => Dlg.open(manage));

    function collect() {
      return {
        starred: Store.settings.showStarred ? HomepageLayout.collectStarredLinks(Store.state.groups, Infinity) : [],
        recent: Store.settings.showRecent ? HomepageLayout.collectRecentLinks(Store.state.groups, 20) : [],
      };
    }

    function refresh() {
      if (!ready) return;
      const lists = collect(), names = { starred: "星标", recent: "最近使用" };
      const available = Object.keys(lists).filter(key => lists[key].length);
      $("#nav-quick").hidden = !available.length;
      if (!available.includes(selected)) selected = available[0] || "starred";
      $("#nav-quick-tabs").innerHTML = available.map(key => `<button type="button" data-quick-kind="${key}" aria-pressed="${key === selected}">${names[key]} <span>${lists[key].length}</span></button>`).join("");
      $("#nav-quick-links").innerHTML = lists[selected].slice(0, small.matches ? 4 : 8).map(link => `<a href="${esc(link.url)}" target="${Store.settings.newTab ? "_blank" : "_self"}" rel="noopener noreferrer" data-quick-link="${esc(link.id)}" title="${esc(link.name || link.url)}">${link.icon ? `<img src="${esc(link.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="nav-quick-letter" aria-hidden="true">${esc((link.name || "?").slice(0, 1))}</span>`}<span>${esc(link.name || link.url)}</span></a>`).join("");
      full.dataset.kind = selected;
      $("#nav-quick-title").textContent = selected === "starred" ? "星标网址" : "最近使用";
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
      const link = Store.state.groups.flatMap(group => group.links).find(link => link.id === anchor.dataset.quickLink);
      if (link) { recordRecentUsage(link); setTimeout(scheduleRefresh, 100); }
    });
    // The original collections continue to refresh after edits, pinning and settings changes.
    new MutationObserver(scheduleRefresh).observe($("#nav-quick-full"), { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    small.addEventListener("change", scheduleRefresh);

    function refreshWeather() {
      const summary = $("#nav-weather-summary");
      summary.hidden = $("#weather-card").hidden;
      summary.textContent = `${$("#w-active-name").textContent || "天气"} ${$("#w-temp").textContent}°`;
    }
    new MutationObserver(refreshWeather).observe($("#weather-card"), { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    function refreshMusic() {
      const audio = window.Music?.audio, track = window.Music?.currentTrack();
      mini.hidden = !(audio?.src && track);
      $("#nav-mini-title").textContent = track?.name || "音乐";
      const label = audio?.paused ? "播放" : "暂停";
      $("#nav-mini-play").textContent = label;
      $("#nav-mini-play").setAttribute("aria-label", label + "音乐");
    }
    const musicObserver = new MutationObserver(refreshMusic);
    musicObserver.observe($("#music-play"), { attributes: true, childList: true });
    musicObserver.observe($("#music-title"), { childList: true });
    function init() {
      ready = true;
      refresh(); refreshWeather(); refreshMusic();
      window.AstralIcons?.mountAll(toolGrid);
    }
    return { init, refresh };
  };
})();
