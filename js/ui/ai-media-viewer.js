/* 闲然导航 · 统一媒体灯箱与下载器（window.AIMediaViewer）
 * - 使用原生 <dialog class="ai-media-preview glass-dialog">（top-layer，覆盖一切面板与弹窗）
 * - 支持适应窗口 / 100% 缩放切换、加载态、新窗口打开、统一下载与 CORS 降级
 */
(function () {
  "use strict";

  let dialogEl = null;
  let currentSrc = "";
  let currentAlt = "";
  let zoomed = false;
  let styleInjected = false;

  const SAFE_RASTER_DATA_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[a-z0-9.=+-]+)*,/i;
  const SAFE_RASTER_MIMES = new Set([
    "image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/avif", "image/bmp",
  ]);

  function isSafeMediaUrl(src) {
    const u = String(src ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!u || /[\s"'<>]/.test(u)) return "";
    if (/^(?:https?:\/\/|blob:|\/(?!\/))/i.test(u)) return u;
    if (SAFE_RASTER_DATA_RE.test(u)) return u;
    return "";
  }

  function ensureBaseStyle() {
    if (styleInjected || typeof document === "undefined") return;
    if (document.getElementById("ai-media-viewer-base-style")) {
      styleInjected = true;
      return;
    }
    const style = document.createElement("style");
    style.id = "ai-media-viewer-base-style";
    style.textContent = `
      :where(.ai-media-preview) { padding: 0; border-radius: 14px; overflow: hidden; }
      :where(.ai-media-preview .ai-mv-shell) { display: flex; flex-direction: column; max-width: 94vw; max-height: 94dvh; min-width: min(320px, 88vw); }
      :where(.ai-media-preview .ai-mv-toolbar) { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--ui-border, rgba(127,127,127,0.22)); }
      :where(.ai-media-preview .ai-mv-caption) { flex: 1; min-width: 0; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.85; }
      :where(.ai-media-preview .ai-mv-actions) { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
      :where(.ai-media-preview .ai-mv-btn) { padding: 5px 10px; border-radius: 8px; border: 1px solid var(--ui-border, rgba(127,127,127,0.28)); background: transparent; color: inherit; font-size: 12px; cursor: pointer; line-height: 1.3; white-space: nowrap; }
      :where(.ai-media-preview .ai-mv-btn:hover) { background: var(--ui-soft, rgba(127,127,127,0.12)); }
      :where(.ai-media-preview .ai-mv-stage) { position: relative; flex: 1; min-height: 180px; max-width: 94vw; max-height: calc(94dvh - 52px); overflow: auto; display: flex; align-items: center; justify-content: center; padding: 12px; box-sizing: border-box; }
      :where(.ai-media-preview.is-zoomed .ai-mv-stage) { align-items: flex-start; justify-content: flex-start; }
      :where(.ai-media-preview .ai-mv-img) { display: block; margin: 0; max-width: 88vw; max-height: calc(94dvh - 80px); object-fit: contain; border-radius: 6px; cursor: zoom-in; transition: opacity 0.15s ease; }
      :where(.ai-media-preview.is-zoomed .ai-mv-img) { max-width: none; max-height: none; cursor: zoom-out; }
      :where(.ai-media-preview .ai-mv-state) { padding: 28px 20px; font-size: 13px; opacity: 0.75; text-align: center; }
    `;
    (document.head || document.documentElement).appendChild(style);
    styleInjected = true;
  }

  function applyZoomState() {
    if (!dialogEl) return;
    dialogEl.classList.toggle("is-zoomed", zoomed);
    const img = dialogEl.querySelector(".ai-mv-img");
    const zoomBtn = dialogEl.querySelector('[data-mv-act="zoom"]');
    if (img) {
      img.style.maxWidth = zoomed ? "none" : "";
      img.style.maxHeight = zoomed ? "none" : "";
      img.style.cursor = zoomed ? "zoom-out" : "zoom-in";
    }
    if (zoomBtn) {
      zoomBtn.setAttribute("aria-pressed", String(zoomed));
      zoomBtn.textContent = zoomed ? "适应窗口" : "100%";
      zoomBtn.title = zoomed ? "点击适应窗口" : "点击查看 100% 原图";
    }
  }

  function openInNewTab(src) {
    const safe = isSafeMediaUrl(src);
    if (!safe) return;
    if (safe.startsWith("data:")) {
      // 现代浏览器禁止顶层窗口直接导航到 data: URL，转为临时光栅图 Blob URL 打开（拒绝 SVG 以防同源脚本执行）
      dataUrlToBlob(safe)
        .then((blob) => {
          const mime = String(blob.type || "").split(";")[0].trim().toLowerCase();
          if (!SAFE_RASTER_MIMES.has(mime)) return;
          const url = URL.createObjectURL(blob);
          window.open(url, "_blank", "noopener,noreferrer");
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        })
        .catch(() => {});
      return;
    }
    window.open(safe, "_blank", "noopener,noreferrer");
  }

  function ensureDialog() {
    if (dialogEl && dialogEl.isConnected) return dialogEl;
    ensureBaseStyle();

    const dlg = document.createElement("dialog");
    dlg.className = "ai-media-preview glass-dialog";
    dlg.setAttribute("aria-label", "图片预览");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("data-backdrop-close", "");
    dlg.innerHTML = `
      <div class="ai-mv-shell">
        <div class="ai-mv-toolbar">
          <span class="ai-mv-caption"></span>
          <div class="ai-mv-actions">
            <button type="button" class="ai-mv-btn" data-mv-act="zoom" aria-pressed="false" title="点击查看 100% 原图">100%</button>
            <button type="button" class="ai-mv-btn" data-mv-act="open" title="新窗口打开">↗ 新窗口</button>
            <button type="button" class="ai-mv-btn" data-mv-act="download" title="下载到本地">⬇ 下载</button>
            <button type="button" class="ai-mv-btn" data-mv-act="close" title="关闭 (Esc)" aria-label="关闭图片预览">✕</button>
          </div>
        </div>
        <div class="ai-mv-stage">
          <div class="ai-mv-state ai-mv-loading" hidden>正在加载图片…</div>
          <div class="ai-mv-state ai-mv-error" hidden>图片加载失败，可尝试新窗口打开</div>
          <img class="ai-mv-img" alt="" referrerpolicy="no-referrer" />
        </div>
      </div>
    `;

    const img = dlg.querySelector(".ai-mv-img");
    const loadingEl = dlg.querySelector(".ai-mv-loading");
    const errorEl = dlg.querySelector(".ai-mv-error");

    img.addEventListener("load", () => {
      loadingEl.hidden = true;
      errorEl.hidden = true;
      img.hidden = false;
    });
    img.addEventListener("error", () => {
      if (!currentSrc) return;
      loadingEl.hidden = true;
      img.hidden = true;
      errorEl.hidden = false;
    });
    img.addEventListener("click", (e) => {
      e.stopPropagation();
      zoomed = !zoomed;
      applyZoomState();
    });

    dlg.addEventListener("click", (e) => {
      // 点击原生 dialog 背景遮罩关闭
      if (e.target === dlg) {
        close();
        return;
      }
      const btn = e.target.closest("[data-mv-act]");
      if (!btn) return;
      e.stopPropagation();
      const act = btn.dataset.mvAct;
      if (act === "close") close();
      else if (act === "zoom") { zoomed = !zoomed; applyZoomState(); }
      else if (act === "open") openInNewTab(currentSrc);
      else if (act === "download") download(currentSrc, currentAlt || "sakura-ai-image");
    });

    dlg.addEventListener("close", () => {
      zoomed = false;
      applyZoomState();
    });

    document.body.appendChild(dlg);
    dialogEl = dlg;
    return dlg;
  }

  function open(src, alt = "") {
    const safe = isSafeMediaUrl(src);
    if (!safe) return false;
    const dlg = ensureDialog();
    currentSrc = safe;
    currentAlt = String(alt || "");
    zoomed = false;
    applyZoomState();

    const captionEl = dlg.querySelector(".ai-mv-caption");
    const loadingEl = dlg.querySelector(".ai-mv-loading");
    const errorEl = dlg.querySelector(".ai-mv-error");
    const img = dlg.querySelector(".ai-mv-img");

    captionEl.textContent = currentAlt || "图片预览";
    captionEl.title = currentAlt || "";
    errorEl.hidden = true;
    loadingEl.hidden = false;
    img.hidden = true;
    img.alt = currentAlt;
    img.src = safe;

    if (img.complete && img.naturalWidth > 0) {
      loadingEl.hidden = true;
      img.hidden = false;
    }

    if (!dlg.open) {
      if (typeof dlg.showModal === "function") {
        try { dlg.showModal(); } catch (_) { dlg.setAttribute("open", ""); }
      } else {
        dlg.setAttribute("open", "");
      }
    }
    dlg.querySelector('[data-mv-act="close"]')?.focus?.({ preventScroll: true });
    return true;
  }

  function close() {
    if (!dialogEl || !dialogEl.open) return;
    try { dialogEl.close(); } catch (_) { dialogEl.removeAttribute("open"); }
  }

  // ===================== 统一下载器 =====================
  function guessExt(url) {
    const m = /\.(png|jpe?g|gif|webp|bmp|svg|avif)(?:[?#]|$)/i.exec(url || "");
    return m ? m[1].toLowerCase() : "png";
  }

  function extFromMime(mime, fallbackUrl) {
    const sub = String(mime || "").split("/")[1] || "";
    const clean = sub.split("+")[0].split(";")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
    if (clean === "jpeg") return "jpg";
    return clean || guessExt(fallbackUrl);
  }

  function triggerSave(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 8000);
  }

  async function dataUrlToBlob(dataUrl) {
    try {
      const res = await fetch(dataUrl);
      return await res.blob();
    } catch (_) {
      const m = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(dataUrl);
      if (!m) throw new Error("invalid data URL");
      const mime = m[1] || "image/png";
      if (m[2]) {
        const bin = atob(m[3]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: mime });
      }
      return new Blob([decodeURIComponent(m[3])], { type: mime });
    }
  }

  async function download(src, hint = "sakura-ai-image", toastFn) {
    const safe = isSafeMediaUrl(src);
    if (!safe) return false;
    const notify = (msg) => {
      if (typeof toastFn === "function") toastFn(msg);
      else if (typeof window !== "undefined" && typeof window.toast === "function") window.toast(msg);
    };

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const baseName = String(hint || "sakura-ai-image")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .trim()
      .slice(0, 60) || "sakura-ai-image";

    // 1) data: URL
    if (safe.startsWith("data:")) {
      try {
        const blob = await dataUrlToBlob(safe);
        const ext = extFromMime(blob.type, safe);
        triggerSave(blob, `${baseName}-${stamp}.${ext}`);
        notify("已开始下载");
        return true;
      } catch (_) {}
    }

    // 2) blob: URL
    if (safe.startsWith("blob:")) {
      try {
        const res = await fetch(safe);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const blob = await res.blob();
        const ext = extFromMime(blob.type, safe);
        triggerSave(blob, `${baseName}-${stamp}.${ext}`);
        notify("已开始下载");
        return true;
      } catch (_) {
        const a = document.createElement("a");
        a.href = safe;
        a.download = `${baseName}-${stamp}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        notify("已开始下载");
        return true;
      }
    }

    // 3) http(s): 或同源路径
    try {
      let sameOrigin = false;
      try {
        sameOrigin = new URL(safe, location.href).origin === location.origin;
      } catch (_) {}
      const res = await fetch(
        safe,
        sameOrigin ? { credentials: "same-origin" } : { mode: "cors", credentials: "omit" }
      );
      if (!res.ok) throw new Error("HTTP " + res.status);
      const blob = await res.blob();
      const ext = extFromMime(blob.type, safe);
      triggerSave(blob, `${baseName}-${stamp}.${ext}`);
      notify("已开始下载");
      return true;
    } catch (_) {
      // CORS 或网络限制：回退到新窗口打开
      const a = document.createElement("a");
      a.href = safe;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.download = `${baseName}-${stamp}.${guessExt(safe)}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      notify("当前图片不支持直接下载，已新窗口打开，请右键另存为");
      return false;
    }
  }

  window.AIMediaViewer = { open, close, download };
})();
