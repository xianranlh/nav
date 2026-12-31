/* AI workspace mode router and split-pane image/video creation studios. */
(function () {
  "use strict";

  const ACTIVE_STATES = new Set(["queued", "submitting", "running", "saving"]);
  const STATUS_LABELS = {
    queued: "排队中",
    submitting: "提交中",
    running: "生成中",
    saving: "保存中",
    succeeded: "已完成",
    failed: "失败",
    unknown: "结果未知",
    cancelled: "已停止",
    save_failed: "保存失败",
  };
  const IMAGE_RATIO_PRESETS = [
    { label: "1:1", size: "1024x1024" },
    { label: "3:2", size: "1536x1024" },
    { label: "2:3", size: "1024x1536" },
    { label: "16:9", size: "1792x1024" },
    { label: "9:16", size: "1024x1792" },
    { label: "自动", size: "auto" },
  ];

  window.AIGenerationFactory = function ({ UIAI, toast }) {
    const panel = document.getElementById("ai-panel");
    const api = window.AITasks;
    const store = AI.AIStore;
    const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

    const nav = panel.querySelector(".ai-mode-tabs");
    const expandBtn = panel.querySelector("#ai-expand") || panel.querySelector(".ai-expand");
    const chatView = panel.querySelector("#ai-view-chat");

    const states = {};
    const blobs = new Map();
    const retryKeys = new Map();
    const prevStatuses = new Map();
    const serverActiveCounts = { image: 0, video: 0 };

    let mode = panel.dataset.aiMode || "chat";
    let pollTimer = null;
    let disposed = false;

    function buildStudioMarkup(type) {
      const isImg = type === "image";
      const ratioChips = isImg
        ? `<div class="ai-ratio-chips" role="group" aria-label="快捷画幅">${IMAGE_RATIO_PRESETS.map((p) =>
            `<button type="button" class="ai-ratio-chip" data-ratio-size="${p.size}">${p.label}</button>`
          ).join("")}</div>`
        : "";
      const paramsGrid = isImg
        ? `<label>接口协议<select name="apiMode"><option value="images">Images</option><option value="responses">Responses</option><option value="gemini">Gemini 原生</option><option value="dashscope">百炼原生</option></select></label>
           <label>尺寸<input name="size" placeholder="1024x1024 或 auto" autocomplete="off" /></label>
           <label>质量<select name="quality"><option>auto</option><option>low</option><option>medium</option><option>high</option><option>standard</option><option>hd</option></select></label>
           <label>张数<input name="n" type="number" min="1" max="8" value="1" autocomplete="off" /></label>
           <label data-driver>文本驱动模型<input name="textModel" placeholder="Responses 使用的文本模型" autocomplete="off" /></label>`
        : `<label>接口协议<select name="apiMode"><option value="newapi">New API 视频</option></select></label>
           <label>时长（秒）<input name="duration" type="number" min="1" max="30" placeholder="模型默认" autocomplete="off" /></label>
           <label>宽度<input name="width" type="number" min="64" max="4096" placeholder="模型默认" autocomplete="off" /></label>
           <label>高度<input name="height" type="number" min="64" max="4096" placeholder="模型默认" autocomplete="off" /></label>`;

      return `
        <div class="ai-studio-layout">
          <div class="ai-studio-composer">
            <div class="ai-generation-intro">
              <h2>${isImg ? "画面创作" : "视频创作"}</h2>
              <p>${isImg ? "输入描述或添加参考图，支持粘贴与拖拽图片。" : "描述动作与镜头，可添加 1 张首帧参考图。"}</p>
            </div>
            <label class="ai-prompt-label" for="${type}-prompt">${isImg ? "画面描述" : "视频描述"}</label>
            <textarea id="${type}-prompt" name="prompt" rows="4" maxlength="4000" placeholder="${isImg ? "主体、场景、光线、构图与风格…" : "主体运动方式、镜头推拉与氛围…"}"></textarea>
            <div class="ai-reference-strip"></div>
            <div class="ai-generation-tools">
              <label class="mini-btn ai-ref-upload">添加参考图<input aria-label="上传${isImg ? "图片" : "视频"}参考图" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" ${isImg ? "multiple" : ""} /></label>
              <span class="ai-ref-count" data-reference-count>未添加参考图</span>
            </div>
            ${ratioChips}
            <div class="ai-generation-models">
              <label>供应商<select name="providerId"></select></label>
              <label>模型<input name="model" list="${type}-models" autocomplete="off" /><datalist id="${type}-models"></datalist></label>
            </div>
            <details class="ai-generation-params">
              <summary><span data-param-summary>生成参数</span></summary>
              <div class="ai-param-grid">${paramsGrid}</div>
              <p class="ai-param-note">参数须符合供应商支持范围；留空的视频参数使用上游默认值。</p>
            </details>
            <div class="ai-generate-actions">
              <button type="button" class="btn-primary ai-generate-btn" data-generate>生成${isImg ? "图片" : "视频"}</button>
              <span class="ai-submit-status" role="status" data-submit-status></span>
            </div>
          </div>

          <section class="ai-studio-feed" aria-label="${isImg ? "生图" : "生视频"}记录">
            <header class="ai-task-heading">
              <div class="ai-task-filters" role="tablist" aria-label="筛选记录状态">
                <button type="button" class="ai-task-filter is-active" data-status-filter="all" role="tab" aria-selected="true">全部</button>
                <button type="button" class="ai-task-filter" data-status-filter="active" role="tab" aria-selected="false">进行中</button>
                <button type="button" class="ai-task-filter" data-status-filter="succeeded" role="tab" aria-selected="false">已完成</button>
                <button type="button" class="ai-task-filter" data-status-filter="failed" role="tab" aria-selected="false">失败</button>
              </div>
              <button type="button" class="ai-feed-refresh" data-refresh title="刷新记录">刷新</button>
            </header>
            <p class="ai-task-notice" role="status" aria-live="polite"></p>
            <div class="ai-task-list"></div>
            <button type="button" class="ai-load-more" data-load-more hidden>加载更多</button>
          </section>
        </div>`;
    }

    for (const type of ["image", "video"]) {
      let view = panel.querySelector("#ai-view-" + type);
      if (!view) {
        view = document.createElement("section");
        view.id = "ai-view-" + type;
        view.className = "ai-generation-view";
        view.hidden = true;
        view.setAttribute("role", "tabpanel");
        view.setAttribute("aria-labelledby", "ai-tab-" + type);
        panel.append(view);
      }
      view.innerHTML = buildStudioMarkup(type);
      states[type] = {
        view,
        listEl: view.querySelector(".ai-task-list"),
        noticeEl: view.querySelector(".ai-task-notice"),
        loadMoreEl: view.querySelector("[data-load-more]"),
        refs: [],
        tasks: [],
        filter: "all",
        offset: 0,
        hasMore: false,
        loading: false,
        pending: null,
        restored: false,
        uploading: false,
      };

      view.addEventListener("input", () => {
        states[type].pending = null;
        updateParamSummary(type);
        syncRatioChips(type);
        persist(type);
      });
      view.addEventListener("change", (e) => {
        if (e.target.name === "providerId") syncModels(type, true);
        if (e.target.name === "apiMode") syncDriverField(type);
        updateParamSummary(type);
        syncRatioChips(type);
        persist(type);
      });
      view.querySelector("[type=file]").addEventListener("change", async (e) => {
        const files = [...e.target.files];
        e.target.value = "";
        await addReferences(type, files);
      });
      view.addEventListener("dragover", (e) => {
        if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
      });
      view.addEventListener("drop", (e) => {
        if (e.dataTransfer?.files.length) {
          e.preventDefault();
          e.stopPropagation();
          addReferences(type, [...e.dataTransfer.files]);
        }
      });
      view.querySelector("textarea").addEventListener("paste", (e) => {
        const files = [...(e.clipboardData?.items || [])]
          .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
          .map((it) => it.getAsFile())
          .filter(Boolean);
        if (!files.length) return;
        e.preventDefault();
        addReferences(type, files);
      });
      view.querySelector("textarea").addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          submit(type);
        }
      });
      view.querySelector("[data-generate]").addEventListener("click", () => submit(type));
      view.querySelector(".ai-reference-strip").addEventListener("click", (e) => {
        const b = e.target.closest("[data-remove]");
        if (!b) return;
        states[type].refs.splice(+b.dataset.remove, 1);
        states[type].pending = null;
        renderRefs(type);
        persist(type);
      });
      view.querySelector(".ai-ratio-chips")?.addEventListener("click", (e) => {
        const chip = e.target.closest("[data-ratio-size]");
        if (!chip) return;
        const sizeInput = field(type, "size");
        if (sizeInput) {
          sizeInput.value = chip.dataset.ratioSize;
          states[type].pending = null;
          syncRatioChips(type);
          updateParamSummary(type);
          persist(type);
        }
      });
      view.querySelector(".ai-task-filters").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-status-filter]");
        if (!btn) return;
        const nextFilter = btn.dataset.statusFilter;
        if (states[type].filter === nextFilter) return;
        states[type].filter = nextFilter;
        states[type].offset = 0;
        view.querySelectorAll(".ai-task-filter").forEach((b) => {
          const on = b === btn;
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-selected", String(on));
        });
        refresh(type, false);
      });
      view.querySelector("[data-refresh]").addEventListener("click", () => refresh(type, false));
      view.querySelector("[data-load-more]").addEventListener("click", () => refresh(type, true));
      states[type].listEl.addEventListener("click", (e) => handleTaskClick(type, e));
      states[type].listEl.addEventListener("keydown", (e) => {
        if (e.target.matches("img[role=button]") && ["Enter", " "].includes(e.key)) {
          e.preventDefault();
          e.target.click();
        }
      });
    }

    function field(type, name) {
      return states[type].view.querySelector(`[name="${name}"]`);
    }

    function defaults(type) {
      const old = store.data.imageOpts || {};
      const providers = store.data.providers || [];
      if (type === "image") {
        const pid = old.genProviderId || store.data.currentProviderId || "";
        const base = providers.find((p) => p.id === pid)?.baseUrl || "";
        return {
          providerId: pid,
          model: old.genModel || "",
          prompt: "",
          refs: [],
          apiMode: /aliyuncs|dashscope/.test(base) ? "dashscope" : old.apiMode === "responses" ? "responses" : /^gemini.*image/.test(old.genModel || "") ? "gemini" : "images",
          size: old.size === "custom" ? `${old.customW || 1024}x${old.customH || 1024}` : (old.size || "1024x1024"),
          quality: old.quality || "auto",
          n: old.n || 1,
          textModel: old.textModel || "",
        };
      }
      return {
        providerId: providers.find((p) => p.models?.includes("grok-imagine-video"))?.id || store.data.currentProviderId || "",
        model: "grok-imagine-video",
        apiMode: "newapi",
        prompt: "",
        refs: [],
      };
    }

    function restore(type) {
      const state = states[type];
      if (state.restored) return;
      const saved = { ...defaults(type), ...store.data.workspace?.[type] };
      syncProviders(type, saved.providerId);
      for (const el of state.view.querySelectorAll("[name]")) {
        if (saved[el.name] !== undefined) el.value = saved[el.name];
      }
      state.refs = Array.isArray(saved.refs) ? saved.refs : [];
      state.restored = true;
      syncModels(type, false);
      renderRefs(type);
      syncDriverField(type);
      syncRatioChips(type);
      updateParamSummary(type);
    }

    function syncProviders(type, selected = field(type, "providerId").value) {
      const sel = field(type, "providerId");
      sel.innerHTML = '<option value="">选择供应商</option>' +
        (store.data.providers || []).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
      sel.value = selected || "";
    }

    function syncModels(type, reset) {
      const p = (store.data.providers || []).find((x) => x.id === field(type, "providerId").value);
      const candidates = (p?.models || []).filter((m) =>
        type === "video" ? m === "grok-imagine-video" : /image|dall|flux|wan|imagen|banana/i.test(m)
      );
      states[type].view.querySelector("datalist").innerHTML = candidates.map((m) => `<option value="${esc(m)}"></option>`).join("");
      if (reset || !field(type, "model").value) field(type, "model").value = candidates[0] || (type === "video" ? "grok-imagine-video" : "");
      if (reset && type === "image") {
        field(type, "apiMode").value = /aliyuncs|dashscope/.test(p?.baseUrl || "") ? "dashscope" : /^gemini/.test(field(type, "model").value) ? "gemini" : "images";
        syncDriverField(type);
      }
      updateParamSummary(type);
    }

    function syncDriverField(type) {
      const el = states[type].view.querySelector("[data-driver]");
      if (el) el.hidden = field(type, "apiMode").value !== "responses";
    }

    function syncRatioChips(type) {
      if (type !== "image") return;
      const cur = (field(type, "size")?.value || "").trim().toLowerCase();
      states[type].view.querySelectorAll(".ai-ratio-chip").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.ratioSize.toLowerCase() === cur);
      });
    }

    function updateParamSummary(type) {
      const el = states[type].view.querySelector("[data-param-summary]");
      if (!el) return;
      const apiMode = field(type, "apiMode")?.value || "";
      if (type === "image") {
        const size = field(type, "size")?.value || "1024x1024";
        const n = field(type, "n")?.value || "1";
        el.textContent = `参数 · ${apiMode} · ${size} · ${n} 张`;
      } else {
        const dur = field(type, "duration")?.value;
        const w = field(type, "width")?.value;
        const h = field(type, "height")?.value;
        const parts = ["参数", apiMode, dur ? `${dur}s` : "", (w && h) ? `${w}×${h}` : ""].filter(Boolean);
        el.textContent = parts.join(" · ");
      }
    }

    function persist(type) {
      const state = states[type];
      if (!state.restored) return;
      const saved = Object.fromEntries([...state.view.querySelectorAll("[name]")].map((el) => [el.name, el.value]));
      saved.refs = state.refs;
      store.data.workspace = { ...store.data.workspace, [type]: saved };
      store.save();
    }

    async function addReferences(type, sources) {
      restore(type);
      const state = states[type];
      const status = state.view.querySelector("[data-submit-status]");
      if (state.uploading) return;
      state.uploading = true;
      try {
        const max = type === "image" ? 8 : 1;
        if (state.refs.length + sources.length > max) {
          throw new Error(type === "image" ? "最多添加 8 张参考图" : "图生视频只支持 1 张参考图，请先移除原图");
        }
        status.textContent = "正在保存参考图…";
        for (const source of sources) state.refs.push(await api.upload(source));
        state.pending = null;
        persist(type);
        renderRefs(type);
        status.textContent = "";
      } catch (e) {
        status.textContent = e.message;
        persist(type);
        renderRefs(type);
      } finally {
        state.uploading = false;
      }
    }

    async function hydrateMedia(root) {
      for (const el of root.querySelectorAll("[data-asset-url]")) {
        const url = el.dataset.assetUrl;
        if (el.dataset.loadedAsset === url) continue;
        try {
          if (!blobs.has(url)) {
            blobs.set(url, api.blobURL(url).catch((e) => { blobs.delete(url); throw e; }));
          }
          const blob = await blobs.get(url);
          if (el.isConnected) {
            if (el.tagName === "A") el.href = blob;
            else el.src = blob;
            el.dataset.loadedAsset = url;
          }
        } catch {
          if (el.isConnected) {
            el.setAttribute("aria-label", "素材读取失败，请刷新重试");
            el.classList.add("is-unavailable");
          }
        }
      }
    }

    function renderRefs(type) {
      const state = states[type];
      state.view.querySelector(".ai-reference-strip").innerHTML = state.refs.map((a, i) =>
        `<figure><img data-asset-url="${esc(a.url)}" alt="参考图 ${i + 1}"><button type="button" data-remove="${i}" aria-label="移除参考图 ${i + 1}">×</button></figure>`
      ).join("");
      state.view.querySelector("[data-reference-count]").textContent = state.refs.length
        ? `${state.refs.length} 张参考图 · ${type === "image" ? "图生图" : "图生视频"}`
        : "未添加参考图";
      hydrateMedia(state.view);
    }

    async function submit(type) {
      const state = states[type];
      const button = state.view.querySelector("[data-generate]");
      const status = state.view.querySelector("[data-submit-status]");
      if (button.disabled || state.uploading) return;
      persist(type);
      const saved = store.data.workspace[type];
      if (!saved.prompt.trim() || !saved.providerId || !saved.model.trim()) {
        status.textContent = "请填写描述并选择供应商和模型";
        return;
      }
      button.disabled = true;
      status.textContent = "正在提交…";
      try {
        if (typeof store.flushNow === "function") {
          await store.flushNow();
        } else {
          const r = await fetch("/api/ai-settings", {
            method: "PUT",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(store.data),
          });
          if (!r.ok) throw new Error("设置保存失败，请稍后重试");
        }
        state.pending ||= crypto.randomUUID();
        const task = await api.create({
          type,
          providerId: saved.providerId,
          model: saved.model,
          prompt: saved.prompt,
          params: saved,
          referenceIds: state.refs.map((a) => a.id),
          idempotencyKey: state.pending,
        });
        state.pending = null;
        prevStatuses.set(task.id, task.status);
        status.textContent = "已提交，后台持续运行";
        if (state.filter === "all" || state.filter === "active") {
          state.tasks = [task, ...state.tasks.filter((t) => t.id !== task.id)];
          renderTasks(type);
        }
        serverActiveCounts[type] = Math.max(serverActiveCounts[type] + 1, countLocalActive(type));
        updateBadges(serverActiveCounts);
        schedulePoll(true);
      } catch (e) {
        status.textContent = e.message;
      } finally {
        button.disabled = false;
      }
    }

    function countLocalActive(type) {
      return states[type].tasks.filter((t) => ACTIVE_STATES.has(t.status)).length;
    }

    function updateBadges(counts = {}) {
      for (const type of ["image", "video"]) {
        if (typeof counts[type] !== "number") continue;
        serverActiveCounts[type] = Math.max(0, counts[type]);
        const el = nav?.querySelector(`[data-tab-badge="${type}"]`);
        if (!el) continue;
        el.textContent = String(serverActiveCounts[type]);
        el.hidden = serverActiveCounts[type] <= 0;
      }
    }

    function hasAnyActiveTasks() {
      return (serverActiveCounts.image || 0) + (serverActiveCounts.video || 0) > 0
        || countLocalActive("image") + countLocalActive("video") > 0;
    }

    function formatElapsed(task) {
      if (!task.createdAt) return "";
      const end = ACTIVE_STATES.has(task.status) ? Date.now() : (task.finishedAt || task.updatedAt || task.createdAt);
      const sec = Math.max(0, Math.round((end - task.createdAt) / 1000));
      if (sec < 60) return `${sec}s`;
      return `${Math.floor(sec / 60)}m ${sec % 60}s`;
    }

    function renderTasks(type) {
      const state = states[type];
      const visible = state.tasks;
      if (!visible.length) {
        const emptyText = state.filter === "all"
          ? "生成结果会保存在这里，刷新页面也不会丢失。"
          : "当前筛选条件下没有记录。";
        state.listEl.innerHTML = `<p class="ai-task-empty">${emptyText}</p>`;
        return;
      }

      const markup = visible.map((t) => {
        const isActive = ACTIVE_STATES.has(t.status);
        const isError = ["failed", "unknown", "save_failed"].includes(t.status);
        const elapsed = formatElapsed(t);
        const statusCls = isActive ? "is-active" : (t.status === "succeeded" ? "is-done" : (isError ? "is-error" : "is-muted"));
        return `<article class="ai-task" data-task-id="${esc(t.id)}" data-status="${esc(t.status)}">
          <div class="ai-task-meta">
            <span class="ai-task-badge ${statusCls}">${isActive ? '<i class="ai-task-dot" aria-hidden="true"></i>' : ""}${esc(STATUS_LABELS[t.status] || t.status)}${elapsed ? ` · ${elapsed}` : ""}</span>
            <div class="ai-task-meta-right">
              <time>${esc(new Date(t.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))}</time>
              <button type="button" class="ai-task-del" data-task-action="delete" title="删除这条记录" aria-label="删除记录">&times;</button>
            </div>
          </div>
          <p class="ai-task-prompt">${esc(t.prompt)}</p>
          <small class="ai-task-model">${esc(t.model)}${t.params?.size ? " · " + esc(t.params.size) : ""}</small>
          ${t.error ? `<p class="ai-task-error" role="status">${esc(t.error)}</p>` : ""}
          ${t.preview ? `<img class="ai-task-preview" src="${esc(t.preview)}" alt="生成中的预览">` : ""}
          ${(t.results || []).length ? `<div class="ai-task-media">${t.results.map((a) => `<figure>
            ${a.mime.startsWith("video/")
              ? `<video controls playsinline preload="metadata" data-asset-url="${esc(a.url)}"></video>`
              : `<img role="button" tabindex="0" aria-label="查看生成图片大图" data-asset-url="${esc(a.url)}" alt="${esc(t.prompt)}">`}
            <figcaption>
              ${a.partial ? '<span class="ai-partial-tag">中间预览</span>' : ""}
              <a data-asset-url="${esc(a.url)}" download="${esc(a.id)}.${a.mime.split("/")[1]}">下载</a>
              ${a.mime.startsWith("image/")
                ? `<button type="button" data-ref-id="${esc(a.id)}" data-target="image">再编辑</button>
                   <button type="button" data-ref-id="${esc(a.id)}" data-target="video">生成视频</button>
                   <button type="button" data-edit-id="${esc(a.id)}">裁剪</button>`
                : ""}
            </figcaption>
          </figure>`).join("")}</div>` : ""}
          <div class="ai-task-actions">
            ${isActive ? `<button type="button" data-task-action="cancel">${t.status === "queued" ? "取消排队" : "停止"}</button>` : ""}
            ${["failed", "unknown", "cancelled", "save_failed"].includes(t.status) ? `<button type="button" data-task-action="retry">${t.status === "save_failed" ? "重试保存" : t.upstreamId && t.status !== "failed" ? "恢复查询" : "重新生成"}</button>` : ""}
            <button type="button" data-task-action="reuse">复用提示词</button>
          </div>
        </article>`;
      }).join("");

      const staging = document.createElement("div");
      staging.innerHTML = markup;
      const keep = new Set(visible.map((t) => t.id));
      for (const child of [...state.listEl.children]) {
        if (!keep.has(child.dataset.taskId)) child.remove();
      }
      visible.forEach((task, index) => {
        const fingerprint = JSON.stringify({
          status: task.status,
          error: task.error,
          preview: task.preview,
          results: task.results,
          elapsed: ACTIVE_STATES.has(task.status) ? formatElapsed(task) : "",
        });
        let node = [...state.listEl.children].find((el) => el.dataset.taskId === task.id);
        if (!node || node._taskFingerprint !== fingerprint) {
          const fresh = staging.children[index].cloneNode(true);
          fresh._taskFingerprint = fingerprint;
          if (node) node.replaceWith(fresh);
          node = fresh;
        }
        if (state.listEl.children[index] !== node) {
          state.listEl.insertBefore(node, state.listEl.children[index] || null);
        }
      });
      hydrateMedia(state.listEl);
    }

    async function refresh(type, append = false) {
      const state = states[type];
      if (!state || state.loading || disposed) return;
      state.loading = true;
      try {
        const page = await api.list(append ? state.offset || 0 : 0, type, state.filter);
        if (page.activeCounts) updateBadges(page.activeCounts);
        for (const item of page.items || []) {
          const prev = prevStatuses.get(item.id);
          if (prev && ACTIVE_STATES.has(prev) && item.status === "succeeded") {
            toast?.(type === "image" ? "图片生成已完成" : "视频生成已完成");
          }
          prevStatuses.set(item.id, item.status);
        }
        const prior = JSON.stringify(state.tasks);
        if (append) {
          state.tasks.push(...page.items.filter((t) => !state.tasks.some((x) => x.id === t.id)));
          state.offset = (state.offset || 0) + page.items.length;
          state.hasMore = page.items.length === 30;
        } else {
          // Preserve paginated items beyond page 1 when polling refreshes the head page
          const pageIds = new Set(page.items.map((t) => t.id));
          const tail = state.tasks.length > 30 ? state.tasks.filter((t) => !pageIds.has(t.id)) : [];
          state.tasks = [...page.items, ...tail];
          state.offset = Math.max(state.offset || 0, page.items.length);
          if (state.tasks.length <= 30) state.hasMore = page.items.length === 30;
        }
        state.loadMoreEl.hidden = !state.hasMore;
        state.noticeEl.textContent = "";
        if (prior !== JSON.stringify(state.tasks) || !state.listEl.children.length || state.tasks.some((t) => ACTIVE_STATES.has(t.status))) {
          renderTasks(type);
        }
        schedulePoll(hasAnyActiveTasks());
      } catch (e) {
        state.noticeEl.textContent = (e?.message || "加载失败") + "；稍后重试";
        if (hasAnyActiveTasks()) schedulePoll(true, 5000);
      } finally {
        state.loading = false;
      }
    }

    function schedulePoll(hasActive, delayMs = 2500) {
      clearTimeout(pollTimer);
      pollTimer = null;
      if (disposed || !hasActive) return;
      pollTimer = setTimeout(async () => {
        if (document.hidden || disposed) { schedulePoll(true, 4000); return; }
        const targetSet = new Set();
        if (mode !== "chat" && !panel.hidden) targetSet.add(mode);
        if ((serverActiveCounts.image || 0) > 0 || countLocalActive("image") > 0) targetSet.add("image");
        if ((serverActiveCounts.video || 0) > 0 || countLocalActive("video") > 0) targetSet.add("video");
        if (!targetSet.size) return;
        await Promise.all([...targetSet].map((t) => refresh(t, false)));
      }, delayMs);
    }

    async function handleTaskClick(type, event) {
      if (event.target.matches("img[role=button]") && event.target.src.startsWith("blob:")) {
        if (window.AIMediaViewer?.open) window.AIMediaViewer.open(event.target.src, event.target.alt);
        else window.open(event.target.src, "_blank", "noopener");
        return;
      }

      const article = event.target.closest("[data-task-id]");
      if (!article) return;
      const state = states[type];
      const task = state.tasks.find((t) => t.id === article.dataset.taskId);
      if (!task) return;
      const b = event.target.closest("button");
      if (!b || b.disabled) return;

      b.disabled = true;
      try {
        if (b.dataset.refId) {
          const asset = task.results.find((a) => a.id === b.dataset.refId);
          const targetType = b.dataset.target;
          open(targetType);
          states[targetType].refs = [asset];
          states[targetType].pending = null;
          persist(targetType);
          renderRefs(targetType);
          return;
        }
        if (b.dataset.editId) {
          const a = task.results.find((x) => x.id === b.dataset.editId);
          const r = await fetch(a.url, { credentials: "same-origin" });
          if (!r.ok) throw new Error("素材读取失败");
          await ImageEditor.open({ dataUrl: await api.readFile(await r.blob()), prompt: task.prompt, model: task.model }, async (result) => {
            await Archive.Gallery.add({ source: "uploaded", ...result });
            toast("编辑结果已存入图库");
          });
          return;
        }

        const action = b.dataset.taskAction;
        if (action === "reuse") {
          field(type, "prompt").value = task.prompt;
          if (task.model) field(type, "model").value = task.model;
          if (type === "image" && task.params?.size) field(type, "size").value = task.params.size;
          state.pending = null;
          syncRatioChips(type);
          updateParamSummary(type);
          persist(type);
          field(type, "prompt").focus();
          return;
        }
        if (action === "delete") {
          if (!confirm("删除这条生成记录？关联结果文件也会一并清理。")) return;
          if (typeof api.remove === "function") await api.remove(task.id);
          const wasActive = ACTIVE_STATES.has(task.status);
          for (const res of task.results || []) {
            if (res?.url && blobs.has(res.url)) {
              blobs.get(res.url).then(URL.revokeObjectURL).catch(() => {});
              blobs.delete(res.url);
            }
          }
          state.tasks = state.tasks.filter((t) => t.id !== task.id);
          prevStatuses.delete(task.id);
          if (wasActive) updateBadges({ [type]: Math.max(0, serverActiveCounts[type] - 1) });
          renderTasks(type);
          toast?.("已删除生成记录");
          return;
        }
        if (action === "retry" && task.status === "unknown" && !task.upstreamId && !confirm("上次提交可能已经被上游受理。重新生成可能产生另一笔用量，仍要继续吗？")) {
          return;
        }
        if (!retryKeys.has(task.id)) retryKeys.set(task.id, crypto.randomUUID());
        const updated = action === "cancel" ? await api.cancel(task.id) : await api.retry(task.id, retryKeys.get(task.id));
        retryKeys.delete(task.id);
        prevStatuses.set(updated.id, updated.status);
        state.tasks = [updated, ...state.tasks.filter((t) => t.id !== updated.id)];
        renderTasks(type);
        if (ACTIVE_STATES.has(updated.status)) schedulePoll(true);
      } catch (e) {
        state.noticeEl.textContent = e.message;
      } finally {
        if (b.isConnected) b.disabled = false;
      }
    }

    function switchMode(next) {
      mode = next;
      panel.dataset.aiMode = next;
      panel.dispatchEvent(new CustomEvent("ai:mode", { detail: { mode: next } }));
      nav?.querySelectorAll("[role=tab]").forEach((b) => {
        const selected = b.dataset.aiMode === next;
        b.setAttribute("aria-selected", String(selected));
        b.tabIndex = selected ? 0 : -1;
      });
      if (chatView) chatView.hidden = next !== "chat";
      for (const [type, state] of Object.entries(states)) state.view.hidden = type !== next;
      if (next !== "chat") {
        restore(next);
        syncProviders(next);
        syncModels(next, false);
        renderTasks(next);
        refresh(next, false);
      }
      setTimeout(() => {
        if (window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches) return;
        if (!nav?.contains(document.activeElement)) {
          (next === "chat" ? document.getElementById("ai-input") : field(next, "prompt"))?.focus();
        }
      }, 120);
    }

    function open(next = "chat") {
      UIAI.open();
      switchMode(next);
    }

    nav?.addEventListener("click", (e) => {
      const b = e.target.closest("[data-ai-mode]");
      if (b) switchMode(b.dataset.aiMode);
    });
    nav?.addEventListener("keydown", (e) => {
      const tabs = [...nav.querySelectorAll("[role=tab]")];
      const i = tabs.indexOf(document.activeElement);
      if (i < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const n = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
      switchMode(tabs[n].dataset.aiMode);
      tabs[n].focus();
    });

    expandBtn?.addEventListener("click", (e) => {
      const expanded = panel.classList.toggle("is-expanded");
      e.currentTarget.setAttribute("aria-pressed", String(expanded));
      e.currentTarget.setAttribute("aria-label", expanded ? "还原面板" : "扩大面板");
      e.currentTarget.dataset.tip = expanded ? "还原侧栏" : "全屏工作台";
    });

    document.addEventListener("ai:config-changed", () => {
      for (const type of ["image", "video"]) {
        if (!states[type].restored) continue;
        syncProviders(type);
        syncModels(type, false);
      }
    });

    panel.addEventListener("ai:opened", () => {
      // Lightweight one-shot badge check when opening AI workspace
      api.list(0, "", "active").then((res) => {
        if (res.activeCounts) {
          updateBadges(res.activeCounts);
          if ((res.activeCounts.image || 0) + (res.activeCounts.video || 0) > 0) schedulePoll(true);
        }
      }).catch(() => {});
    });

    window.addEventListener("pagehide", (e) => {
      clearTimeout(pollTimer);
      pollTimer = null;
      if (!e?.persisted) {
        disposed = true;
        for (const promise of blobs.values()) promise.then(URL.revokeObjectURL).catch(() => {});
        blobs.clear();
      }
    });
    window.addEventListener("pageshow", (e) => {
      if (e?.persisted) {
        disposed = false;
        if (hasAnyActiveTasks()) schedulePoll(true, 1000);
      }
    });

    const chatInput = document.getElementById("ai-input");
    if (chatInput) {
      chatInput.value = store.data.workspace?.chat?.prompt || "";
      chatInput.addEventListener("input", () => UIAI.saveDraft());
    }

    return {
      open,
      switchMode,
      async reference(source, type = "image") {
        open(type);
        await addReferences(type, [source]);
      },
    };
  };
})();
