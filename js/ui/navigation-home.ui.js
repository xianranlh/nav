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
    app.querySelector(".toolbar").after(mini);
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
    let lastMiniTrackId = null, lastMiniCover = "", lastMiniLyric = "";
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
    const musicObserver = new MutationObserver(() => refreshMusic());
    if ($("#music-play")) musicObserver.observe($("#music-play"), { attributes: true, childList: true });
    if ($("#music-title")) musicObserver.observe($("#music-title"), { childList: true, characterData: true, subtree: true });
    const progressObserver = new MutationObserver(() => { if (!mini.hidden) syncMiniProgress(); });
    if ($("#music-time-cur")) progressObserver.observe($("#music-time-cur"), { childList: true, characterData: true, subtree: true });
    const lyricObserver = new MutationObserver(() => { if (!mini.hidden) syncMiniLyric(); });
    if ($("#music-lyrics")) lyricObserver.observe($("#music-lyrics"), { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    function init() {
      ready = true;
      refresh(); refreshWeather(); refreshMusic();
      window.AstralIcons?.mountAll(toolGrid);
    }
    return { init, refresh };
  };
})();
