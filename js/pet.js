/* ===============================
   宠物页 pet.js —— 精简版
   改名 / 换装 / 首页开关 / 状态预览 / 轻互动
   =============================== */
(async () => {
  "use strict";
  if (window.SakuraRemote?.ready) {
    try { await window.SakuraRemote.ready; } catch (_) {}
  }
  const { Config, PetActor, LINES, pick } = window.SakuraPet;
  const $ = (id) => document.getElementById(id);
  const themeMedia = matchMedia("(prefers-color-scheme: dark)");
  function syncTheme() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("sakura_nav_settings_v1") || "{}"); } catch (_) {}
    document.documentElement.dataset.theme = saved.theme === "dark" || saved.theme !== "light" && themeMedia.matches ? "dark" : "light";
    const palette = window.HomepageTheme?.getVisualTheme(saved.visualTheme);
    if (palette) {
      window.HomepageTheme.applyVisualThemeDom(document, palette.id);
      const accent = /^#[0-9a-f]{6}$/i.test(saved.accent || "") ? saved.accent : palette.accent;
      const root = document.documentElement;
      root.style.setProperty("--accent", accent);
      root.style.setProperty("--accent-rgb", [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16)).join(", "));
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = accent;
    }
  }
  syncTheme();
  themeMedia.addEventListener("change", syncTheme);
  addEventListener("storage", syncTheme);
  const DEFAULT_PORTRAIT = "assets/pet/pom-pom-portrait.png";

  let cfg = Config.load();
  let previewMode = cfg.activityMode || "guard";
  try { cfg = await Config.ensureMigrated(cfg); } catch (error) {
    console.warn("[pet] v2 自定义图片迁移暂未完成：", error?.message || error);
  }
  const configImage = (value) => Config.imageUrl ? Config.imageUrl(value) : "";
  const playground = $("playground");
  const fxLayer = $("fx-layer");

  let toastTimer = 0;
  function toast(msg, ms = 2200) {
    const el = $("pet-toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => { el.hidden = true; }, 250);
    }, ms);
  }

  const actor = new PetActor({
    container: playground,
    fxLayer,
    scale: 2 * cfg.scale,
    motion: cfg.motion,
    followPointer: cfg.followPointer,
    custom: configImage(cfg) || null,
    autonomous: true,
    chatty: false,
    statusDriven: false,
    onPetClick(a) {
      a.hearts(3);
      a.say(pick(LINES.pat));
      a.emote("wave", 1.4);
    },
  });

  function syncActivityUI() {
    const mode = previewMode === "patrol" ? "patrol" : "guard";
    $("pet-activity-mode")?.querySelectorAll("button[data-mode]").forEach((button) => {
      const active = button.dataset.mode === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    const hint = $("pg-hint");
    if (hint) {
      hint.textContent = mode === "patrol"
        ? "巡逻中 · 点击平台可让帕姆跑过去"
        : "站岗中 · 切换巡逻后可点击平台移动";
      hint.classList.remove("fade");
    }
  }

  function setActivityMode(next, { announce = true } = {}) {
    const mode = next === "patrol" ? "patrol" : "guard";
    previewMode = mode;
    if (announce) { cfg.activityMode = mode; cfg = Config.save(cfg); }
    actor.setActivityMode(mode);
    actor.speed = mode === "patrol" ? 95 : 60;
    if (mode === "patrol") {
      actor.s.stateTimer = 0.3;
    } else {
      actor.s.targetX = null;
      actor.setAnim("idle", true);
    }
    syncActivityUI();
    if (!announce) return;
    actor.say(pick(LINES[mode] || LINES.idle), 2200);
    toast(mode === "patrol" ? "已切换为巡逻" : "已切换为站岗");
  }

  playground.addEventListener("click", (e) => {
    if (actor.el.contains(e.target)) return;
    // 站岗模式：点草地不跑；巡逻才跑过去
    if ((previewMode || "guard") === "guard") return;
    const rect = playground.getBoundingClientRect();
    actor.runTo(e.clientX - rect.left - actor.w / 2);
    $("pg-hint")?.classList.add("fade");
  });

  // 右键：切换站岗 / 巡逻（与首页悬浮桌宠一致）
  (function bindActivityCtx() {
    let menu = document.getElementById("pet-page-ctx");
    if (!menu) {
      menu = document.createElement("div");
      menu.id = "pet-page-ctx";
      menu.hidden = true;
      menu.innerHTML = `
        <button type="button" data-mode="guard">🛡 站岗</button>
        <button type="button" data-mode="patrol">🚶 巡逻</button>
      `;
      document.body.appendChild(menu);
      if (!document.getElementById("pet-page-ctx-css")) {
        const st = document.createElement("style");
        st.id = "pet-page-ctx-css";
        st.textContent = `
#pet-page-ctx{position:fixed;z-index:10050;min-width:140px;padding:6px;border-radius:12px;
  background:rgba(255,255,255,.96);border:1px solid rgba(141, 164, 192,.28);
  box-shadow:0 10px 28px rgba(74,59,82,.16);font-family:inherit}
#pet-page-ctx[hidden]{display:none!important}
#pet-page-ctx button{display:block;width:100%;border:none;background:transparent;text-align:left;
  padding:8px 10px;border-radius:8px;font-size:13px;color:#4a3b52;cursor:pointer;font-family:inherit}
#pet-page-ctx button:hover{background:rgba(141, 164, 192,.16)}
#pet-page-ctx button.is-active{color:var(--ui-accent, #8da4c0);font-weight:600}
`;
        document.head.appendChild(st);
      }
    }
    function hide() { menu.hidden = true; }
    function show(x, y) {
      const m = previewMode === "patrol" ? "patrol" : "guard";
      menu.querySelectorAll("button[data-mode]").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.mode === m);
        b.textContent = (b.dataset.mode === "guard" ? "🛡 站岗" : "🚶 巡逻") + (b.dataset.mode === m ? "  ✓" : "");
      });
      menu.hidden = false;
      const left = Math.min(x, window.innerWidth - 160);
      const top = Math.min(y, window.innerHeight - 100);
      menu.style.left = Math.max(8, left) + "px";
      menu.style.top = Math.max(8, top) + "px";
    }
    actor.el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      show(e.clientX, e.clientY);
    });
    menu.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-mode]");
      if (!btn) return;
      const next = btn.dataset.mode === "patrol" ? "patrol" : "guard";
      setActivityMode(next);
      hide();
    });
    document.addEventListener("pointerdown", (e) => {
      if (!menu.hidden && !menu.contains(e.target) && e.target !== actor.el) hide();
    });
    // 应用存档中的活动方式
    setActivityMode(previewMode, { announce: false });
  })();

  function refreshUI() {
    $("pet-name").textContent = cfg.name;
    previewMode = cfg.activityMode;
    actor.setActivityMode(previewMode);
    actor.setMotion(cfg.motion);
    actor.setFollowPointer(cfg.followPointer);
    actor.setScale(2 * cfg.scale);
    $("pet-display-mode").value = cfg.displayMode;
    $("chk-follow-pointer").checked = cfg.followPointer;
    $("pet-portrait-img").src = configImage(cfg) || DEFAULT_PORTRAIT;
    $("btn-restore")?.classList.toggle("is-active", cfg.skin?.kind !== "custom" && !cfg._legacyDataUrl);
    $("btn-upload")?.classList.toggle("is-active", cfg.skin?.kind === "custom" || !!cfg._legacyDataUrl);
    if ($("pet-custom-name")) {
      $("pet-custom-name").textContent = cfg.skin?.kind === "custom" || cfg._legacyDataUrl ? "我的形象" : "我的图片";
    }
    $("chk-home").checked = cfg.homeWidget;
    const percent = Math.round((Number(cfg.scale) || 1) * 100);
    if ($("pet-home-scale")) $("pet-home-scale").value = String(percent);
    if ($("pet-scale-value")) $("pet-scale-value").textContent = `${percent}%`;
    if ($("pet-speech-frequency")) $("pet-speech-frequency").checked = cfg.speech !== false && cfg.speechFrequency !== "quiet";
    if ($("chk-motion")) $("chk-motion").checked = cfg.motion !== false;
    if ($("chk-status-badge")) $("chk-status-badge").checked = cfg.showStatusBadge !== false;
    syncAnchorUI();
    syncQuickActionsUI();
    syncActivityUI();
    actor.el.setAttribute("aria-label", cfg.name);
  }

  const ANCHORS = {
    "top-left": { xRatio: 0.06, yRatio: 0.88 },
    "top-right": { xRatio: 0.88, yRatio: 0.88 },
    "bottom-left": { xRatio: 0.06, yRatio: 0.08 },
    "bottom-right": { xRatio: 0.88, yRatio: 0.08 },
  };
  const SPOTS = {
    "top-left": { place: "side", edge: "left", at: 0.32 },
    "top-right": { place: "side", edge: "right", at: 0.32 },
    "bottom-left": { place: "floor", edge: "left", at: 0.12 },
    "bottom-right": { place: "floor", edge: "right", at: 0.88 },
  };

  function closestAnchor() {
    const spot = window.PetCompanion?.spotFor?.(cfg, "wide") || { place: "floor", edge: "right", at: cfg.anchor?.xRatio ?? 0.88 };
    if (spot.place === "side") return spot.edge === "left" ? "top-left" : "top-right";
    return spot.edge === "left" || spot.at < 0.5 ? "bottom-left" : "bottom-right";
  }

  function syncAnchorUI() {
    const active = closestAnchor();
    $("pet-anchor-map")?.querySelectorAll("button[data-anchor]").forEach((button) => {
      const selected = button.dataset.anchor === active;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  }

  function syncQuickActionsUI() {
    const selected = new Set(cfg.quickActions || []);
    const inputs = [...($("pet-quick-actions")?.querySelectorAll('input[type="checkbox"]') || [])];
    for (const input of inputs) {
      input.checked = selected.has(input.value);
      input.disabled = !input.checked && selected.size >= 4;
    }
    if ($("pet-shortcut-count")) $("pet-shortcut-count").textContent = `${selected.size} / 4`;
  }

  $("btn-pat").addEventListener("click", () => {
    actor.hearts(3);
    actor.say(pick(LINES.greet));
    actor.emote("wave", 2.2);
  });

  // Preview only changes this actor; never publish fake offline/work states.
  let previewTimer = 0;
  $("status-demo")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-anim]");
    if (!btn) return;
    $("status-demo").querySelectorAll(".st-chip").forEach(c => c.classList.toggle("active", c === btn));
    actor.s.sleeping = false;
    actor.emote(btn.dataset.anim, 3.2);
    $("status-demo").querySelectorAll(".st-chip").forEach(c => c.setAttribute("aria-pressed", String(c === btn)));
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      $("status-demo").querySelectorAll(".st-chip").forEach(c => { c.classList.remove("active"); c.setAttribute("aria-pressed", "false"); });
    }, 3200);
  });

  /* ---------- 换装 ---------- */
  $("btn-upload").addEventListener("click", () => $("pet-file").click());
  $("pet-file").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      toast("处理图片中…");
      const dataUrl = await processImage(file);
      toast("上传形象中…");
      const previousFilename = cfg.skin?.kind === "custom" ? cfg.skin.mediaFilename : "";
      cfg.skin = await Config.uploadCustomImage(dataUrl, "pet.png");
      const base = (file.name.replace(/\.[^.]+$/, "").slice(0, 12)) || "我的宠物";
      if (!cfg.name || cfg.name === "帕姆") cfg.name = base;
      cfg = Config.save(cfg);
      actor.setCustom(configImage(cfg));
      if (previousFilename && previousFilename !== cfg.skin.mediaFilename) {
        fetch(`/api/media/file/pet/${encodeURIComponent(previousFilename)}`, { method: "DELETE" }).catch(() => {});
      }
      refreshUI();
      actor.hearts(4);
      actor.say("新形象登场！", 2800);
      actor.emote("wave", 2.2);
      toast("形象已更新");
    } catch (err) {
      console.error(err);
      toast(err?.message || "图片处理或上传失败");
      actor.say("这张图读不了…", 2200);
    }
  });
  $("btn-restore").addEventListener("click", () => {
    if (cfg.skin?.kind !== "custom" && !cfg._legacyDataUrl) {
      actor.say("现在就是默认形象～", 1800);
      return;
    }
    const previousFilename = cfg.skin?.kind === "custom" ? cfg.skin.mediaFilename : "";
    try { delete cfg._legacyDataUrl; } catch (_) {}
    cfg.skin = { ...window.SakuraPetConfig.BUILTIN_SKIN };
    if (!cfg.name || cfg.name === "我的宠物") cfg.name = "帕姆";
    cfg = Config.save(cfg);
    actor.setCustom(null);
    if (previousFilename) {
      fetch(`/api/media/file/pet/${encodeURIComponent(previousFilename)}`, { method: "DELETE" }).catch(() => {});
    }
    refreshUI();
    actor.say("默认形象回来了～", 2400);
    actor.emote("wave", 2);
  });

  /* ---------- 改名 ---------- */
  function openRename() {
    const dlg = $("dlg-rename");
    const input = $("rename-input");
    if (!dlg || !input) return;
    input.value = cfg.name;
    if (dlg.showModal) dlg.showModal();
    else dlg.setAttribute("open", "");
    setTimeout(() => { input.focus(); input.select(); }, 40);
  }
  $("pet-name").addEventListener("click", openRename);
  $("btn-rename").addEventListener("click", openRename);
  $("form-rename")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const n = ($("rename-input").value || "").trim().slice(0, 12);
    if (!n) { toast("名字不能为空"); return; }
    cfg.name = n;
    Config.save(cfg);
    refreshUI();
    actor.say(`叫我「${n}」吧`, 2400);
    $("dlg-rename")?.close?.();
    $("dlg-rename")?.removeAttribute("open");
  });
  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const dlg = btn.closest("dialog");
      if (dlg?.close) dlg.close();
      else dlg?.removeAttribute("open");
    });
  });
  $("btn-help")?.addEventListener("click", () => {
    const dlg = $("dlg-help");
    if (dlg?.showModal) dlg.showModal();
    else dlg?.setAttribute("open", "");
  });

  $("chk-home").addEventListener("change", (e) => {
    cfg.homeWidget = e.target.checked;
    Config.save(cfg);
    toast(cfg.homeWidget ? "已开启首页悬浮桌宠" : "已关闭首页悬浮桌宠");
    actor.say(cfg.homeWidget ? "我会去首页陪你～" : "那我待在这里", 2200);
  });

  $("pet-activity-mode")?.addEventListener("click", (e) => {
    const button = e.target.closest("button[data-mode]");
    if (!button) return;
    setActivityMode(button.dataset.mode);
  });

  let scaleTimer = 0;
  function applyScale(percent, announce) {
    const scale = Math.min(1.5, Math.max(0.5, percent / 100));
    cfg.scale = scale;
    actor.setScale(2 * scale);
    cfg.homeScale = scale < 0.875 ? "sm" : scale > 1.125 ? "lg" : "md";
    if ($("pet-home-scale")) $("pet-home-scale").value = String(Math.round(scale * 100));
    if ($("pet-scale-value")) $("pet-scale-value").textContent = `${Math.round(scale * 100)}%`;
    clearTimeout(scaleTimer);
    scaleTimer = setTimeout(() => { cfg = Config.save(cfg); }, 160);
    if (announce) actor.say(scale === 1 ? "标准大小正合适" : scale > 1 ? "这样更醒目啦～" : "变得小巧一些", 1800);
  }
  $("pet-home-scale")?.addEventListener("input", (e) => applyScale(Number(e.target.value), false));
  $("pet-home-scale")?.addEventListener("change", (e) => applyScale(Number(e.target.value), true));
  $("btn-scale-reset")?.addEventListener("click", () => applyScale(100, true));

  $("pet-speech-frequency")?.addEventListener("change", (e) => {
    cfg.speech = e.target.checked;
    cfg.speechFrequency = cfg.speech ? (cfg.speechFrequency === "lively" ? "lively" : "normal") : "quiet";
    cfg = Config.save(cfg);
    toast(cfg.speech ? "台词已打开" : "台词已关闭，出错时仍会说明");
  });

  $("chk-motion")?.addEventListener("change", (e) => {
    cfg.motion = e.target.checked;
    cfg = Config.save(cfg);
    actor.setMotion(cfg.motion);
    toast(cfg.motion ? "动作已打开" : "已切换为静止画面");
  });

  $("pet-display-mode").addEventListener("change", e => { cfg.displayMode = e.target.value; cfg = Config.save(cfg); });
  $("chk-follow-pointer").addEventListener("change", e => { cfg.followPointer = e.target.checked; cfg = Config.save(cfg); actor.setFollowPointer(cfg.followPointer); });

  $("chk-status-badge")?.addEventListener("change", (e) => {
    cfg.showStatusBadge = e.target.checked;
    Config.save(cfg);
    toast(cfg.showStatusBadge ? "首页任务状态已开启" : "首页任务状态已隐藏");
  });

  $("pet-anchor-map")?.addEventListener("click", (e) => {
    const button = e.target.closest("button[data-anchor]");
    if (!button || !ANCHORS[button.dataset.anchor]) return;
    const spot = SPOTS[button.dataset.anchor];
    cfg.anchor = { ...ANCHORS[button.dataset.anchor] };
    cfg.placement = { wide: { ...spot }, narrow: { ...spot } };
    cfg.away = false;
    cfg = Config.save(cfg);
    syncAnchorUI();
    toast(`首页位置已切换为${button.getAttribute("aria-label")}`);
  });

  $("pet-quick-actions")?.addEventListener("change", (e) => {
    const input = e.target.closest('input[type="checkbox"]');
    if (!input) return;
    const selected = [...$("pet-quick-actions").querySelectorAll('input[type="checkbox"]:checked')].map((item) => item.value);
    if (selected.length > 4) {
      input.checked = false;
      toast("快捷动作最多选择 4 个");
      return;
    }
    cfg.quickActions = selected;
    Config.save(cfg);
    syncQuickActionsUI();
  });

  $("btn-reset-position")?.addEventListener("click", () => {
    cfg.anchor = { xRatio: 0.88, yRatio: 0.08 };
    cfg.placement = {};
    cfg.away = false;
    cfg = Config.save(cfg);
    syncAnchorUI();
    toast("桌宠已回到首页右下角");
    actor.say("回到默认位置啦～", 2200);
  });

  /* ---------- 图片尺寸与透明边缘 ---------- */
  function processImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        try {
          const MAX = 768;
          const k = Math.min(1, MAX / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * k));
          const h = Math.max(1, Math.round(img.height * k));
          const cv = document.createElement("canvas");
          cv.width = w; cv.height = h;
          const ctx = cv.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          const id = ctx.getImageData(0, 0, w, h);
          // Preserve the supplied image and its existing alpha.
          ctx.putImageData(id, 0, 0);
          resolve(trimCanvas(cv, id, w, h).toDataURL("image/png"));
        } catch (err) { reject(err); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }
  function trimCanvas(cv, id, w, h) {
    const d = id.data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return cv;
    const pad = 2;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
    maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
    const out = document.createElement("canvas");
    out.width = maxX - minX + 1; out.height = maxY - minY + 1;
    out.getContext("2d").drawImage(cv, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  /* ---------- 时钟 / 花瓣 ---------- */
  function tickClock() {
    const d = new Date();
    $("pet-clock").textContent =
      `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const night = d.getHours() >= 19 || d.getHours() < 6;
    document.body.classList.toggle("night", night);
    $("pg-sun").textContent = night ? "🌙" : "☀️";
  }
  tickClock();
  setInterval(tickClock, 30000);

  // The settings page stays still so controls and previews remain easy to read.
  function syncVisibility() { actor.setPaused(!!document.querySelector("dialog[open]")); }
  const dialogObserver = new MutationObserver(syncVisibility);
  document.querySelectorAll("dialog").forEach(dialog => dialogObserver.observe(dialog, { attributes: true, attributeFilter: ["open"] }));
  addEventListener("pagehide", e => { if (!e.persisted) { clearTimeout(previewTimer); dialogObserver.disconnect(); actor.destroy(); } });
  addEventListener("pageshow", syncVisibility);


  try {
    const channel = new BroadcastChannel(`sakura-pet-config:${window.Auth?.currentUser?.()?.id || "local"}`);
    channel.addEventListener("message", e => {
      if (e.data?.schemaVersion !== 3) return;
      window.SakuraRemote?.acceptPetConfig(window.SakuraPetConfig.normalizeV3(e.data));
      cfg = Config.load(); actor.setCustom(configImage(cfg) || null); refreshUI();
    });
    addEventListener("pagehide", e => { if (!e.persisted) channel.close(); });
  } catch (_) {}
  refreshUI();
  setTimeout(() => {
    actor.say(pick(LINES.greet));
    actor.emote("wave", 2.2);
  }, 500);
})();
