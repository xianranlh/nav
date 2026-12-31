/* 闲然导航 · AI 安全 Markdown 与思考块渲染引擎
 * UMD 导出：浏览器挂载 window.AIMarkdown，Node 导出模块。
 * 零外部依赖，支持：
 *   - <think>...</think>（含流式未闭合）提取与可折叠卡片渲染（保护代码块不被误匹配）
 *   - 围栏代码块（含流式未闭合保护、nav-action 指令占位、代码复制卡片）
 *   - 行内代码、标题、水平线、引用块、GFM 表格、有序/无序/任务列表
 *   - 粗体 / 斜体 / 删除线 / 安全链接 / 内联图片、视频、音频自动识别
 *   - 严格防 XSS（全量转义 HTML，协议白名单校验）
 */
(function (factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  if (typeof window !== "undefined") {
    window.AIMarkdown = api;
  } else if (typeof globalThis !== "undefined") {
    globalThis.AIMarkdown = api;
  }
})(function () {
  "use strict";

  const ESC_MAP = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
  }

  // 常见 AI 图片生成 / 图床域名（无扩展名也按图片处理）
  const IMG_HOST_RE = /(oaidalleapiprodscus\.blob\.core\.windows\.net|files\.oaiusercontent\.com|cdn\.openai\.com|image\.pollinations\.ai|images\.unsplash\.com|cdn\.discordapp\.com\/attachments|replicate\.delivery|cdn\.midjourney\.com|imagedelivery\.net|gateway\.ai\.cloudflare\.com\/.+\/image|api\.siliconflow\.cn\/.+\/image)/i;
  const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)(\?|$|#)/i;
  const VIDEO_EXT_RE = /\.(mp4|webm|mov)(\?|$|#)/i;
  const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a)(\?|$|#)/i;

  function stripControlAndTrim(raw) {
    return String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  }

  /** 链接仅允许 https?: 与 mailto:，严格拒绝 javascript: / vbscript: / data: 等危险协议。 */
  function sanitizeLinkUrl(raw) {
    const u = stripControlAndTrim(raw);
    if (!u || /[\s"'<>]/.test(u)) return "";
    if (/^https?:\/\/.+/i.test(u)) return u;
    if (/^mailto:[^\s<>"]+$/i.test(u)) return u;
    return "";
  }

  /** 图片仅允许 https?: / 光栅 data:image/ / blob:（以及可选同源 / 路径），明确拒绝 data:image/svg+xml 以防同源脚本执行。 */
  function sanitizeImageUrl(raw, opts = {}) {
    const u = stripControlAndTrim(raw);
    if (!u || /[\s"'<>]/.test(u)) return "";
    if (/^https?:\/\/.+/i.test(u)) return u;
    if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[a-z0-9.=+-]+)*,/i.test(u)) return u;
    if (/^blob:(?:https?:\/\/|null\/).+/i.test(u)) return u;
    if (opts.allowRelative && /^\/(?!\/)/.test(u)) return u;
    return "";
  }

  function imageHTML(safeUrl, alt) {
    return (
      `<figure class="ai-img-figure">` +
        `<img class="ai-inline-img" src="${escapeHtml(safeUrl)}" alt="${escapeHtml(alt || "")}" loading="lazy" referrerpolicy="no-referrer" />` +
        `<div class="ai-img-tools">` +
          `<button type="button" class="ai-img-btn" data-img-act="open" title="新窗口打开">↗</button>` +
          `<button type="button" class="ai-img-btn" data-img-act="download" title="下载">⬇</button>` +
        `</div>` +
      `</figure>`
    );
  }

  function linkifyMedia(rawUrl) {
    const clean = String(rawUrl || "").replace(/[.,;:!?。，；：！？]+$/, "");
    if (!clean) return "";
    if (/^data:image\//i.test(clean)) {
      const safe = sanitizeImageUrl(clean);
      return safe ? imageHTML(safe, "") : "";
    }
    const safeLink = sanitizeLinkUrl(clean);
    if (!safeLink) return escapeHtml(clean);
    if (IMG_EXT_RE.test(safeLink) || IMG_HOST_RE.test(safeLink)) {
      return imageHTML(safeLink, "");
    }
    if (VIDEO_EXT_RE.test(safeLink)) {
      return `<video class="ai-inline-video" src="${escapeHtml(safeLink)}" controls preload="metadata"></video>`;
    }
    if (AUDIO_EXT_RE.test(safeLink)) {
      return `<audio class="ai-inline-audio" src="${escapeHtml(safeLink)}" controls></audio>`;
    }
    return `<a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeLink)}</a>`;
  }

  // ===================== <think> 块提取（先保护代码块） =====================

  /** 从正文中提取 <think>...</think>（含流式未闭合的 <think>...），
   *  围栏代码块与行内代码内的 <think> 不会被误匹配。 */
  function extractThinkBlocks(src) {
    const input = String(src ?? "").replace(/\r\n?/g, "\n");
    if (!input || !/<think\b/i.test(input)) {
      return { reasoning: "", content: input, thinkingInProgress: false };
    }

    const len = input.length;
    const reasoningParts = [];
    let content = "";
    let thinkingInProgress = false;
    let foundThink = false;

    let i = 0;
    let atLineStart = true;

    while (i < len) {
      // 1) 保护围栏代码块（行首 0~3 空格 + 3+ 个 ` 或 ~）
      if (atLineStart) {
        const lineEnd = input.indexOf("\n", i);
        const endPos = lineEnd < 0 ? len : lineEnd;
        const line = input.slice(i, endPos);
        const fenceMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
        if (fenceMatch) {
          const fenceStr = fenceMatch[1];
          const fenceChar = fenceStr[0];
          const fenceLen = fenceStr.length;
          const rest = fenceMatch[2] || "";
          // CommonMark：反引号围栏的 info string 不能含反引号（避免把单行 ```foo``` 当围栏）
          if (!(fenceChar === "`" && rest.includes("`"))) {
            const closeRe = new RegExp(`^ {0,3}${fenceChar === "~" ? "~" : "`"}{${fenceLen},}[ \\t]*$`);
            let pos = lineEnd < 0 ? len : lineEnd + 1;
            let blockEnd = len;
            while (pos < len) {
              const nextNl = input.indexOf("\n", pos);
              const nextEnd = nextNl < 0 ? len : nextNl;
              const curLine = input.slice(pos, nextEnd);
              if (closeRe.test(curLine)) {
                blockEnd = nextNl < 0 ? len : nextNl + 1;
                break;
              }
              pos = nextNl < 0 ? len : nextNl + 1;
            }
            content += input.slice(i, blockEnd);
            i = blockEnd;
            atLineStart = i === len || input[i - 1] === "\n";
            continue;
          }
        }
      }

      const ch = input[i];

      // 2) 保护行内代码（反引号跨度）
      if (ch === "`") {
        let ticks = 0;
        while (i + ticks < len && input[i + ticks] === "`") ticks++;
        const closer = "`".repeat(ticks);
        let searchFrom = i + ticks;
        let closeIdx = -1;
        while (searchFrom < len) {
          const idx = input.indexOf(closer, searchFrom);
          if (idx < 0) break;
          // 精确匹配连续 ticks 个反引号
          const beforeOk = idx === 0 || input[idx - 1] !== "`";
          const afterOk = idx + ticks >= len || input[idx + ticks] !== "`";
          if (beforeOk && afterOk) {
            closeIdx = idx;
            break;
          }
          searchFrom = idx + 1;
        }
        if (closeIdx >= 0) {
          const spanEnd = closeIdx + ticks;
          content += input.slice(i, spanEnd);
          i = spanEnd;
          atLineStart = false;
          continue;
        }
        content += closer;
        i += ticks;
        atLineStart = false;
        continue;
      }

      // 3) 匹配 <think> 起始标签
      if (ch === "<") {
        const openMatch = /^<think\s*>/i.exec(input.slice(i, i + 32));
        if (openMatch) {
          foundThink = true;
          const bodyStart = i + openMatch[0].length;
          const restText = input.slice(bodyStart);
          const closeMatch = /<\/think\s*>/i.exec(restText);
          if (closeMatch) {
            const inner = restText.slice(0, closeMatch.index).trim();
            if (inner) reasoningParts.push(inner);
            i = bodyStart + closeMatch.index + closeMatch[0].length;
            // 若紧邻单个换行且当前在行首，吞掉多余空行
            if (atLineStart && input[i] === "\n") i++;
            atLineStart = i === 0 || input[i - 1] === "\n";
            continue;
          } else {
            // 流式未闭合 <think>...
            const inner = restText.trim();
            if (inner) reasoningParts.push(inner);
            thinkingInProgress = true;
            i = len;
            break;
          }
        }
      }

      content += ch;
      atLineStart = ch === "\n";
      i++;
    }

    if (!foundThink) {
      return { reasoning: "", content: input, thinkingInProgress: false };
    }

    return {
      reasoning: reasoningParts.join("\n\n"),
      content: content.replace(/^\n+/, ""),
      thinkingInProgress,
    };
  }

  /** 渲染可折叠思考过程卡片。reasoningText 为空返回 ""。 */
  function renderThinking(reasoningText, opts = {}) {
    const raw = String(reasoningText ?? "").replace(/\r\n?/g, "\n").trim();
    if (!raw) return "";
    const label = opts.streaming ? "正在思考…" : "思考过程";
    const openAttr = opts.open ? " open" : "";
    const body = escapeHtml(raw).replace(/\n/g, "<br>");
    return (
      `<details class="ai-think"${openAttr}>` +
        `<summary><span class="ai-think-label">${label}</span><span class="ai-think-meta">${raw.length} 字</span></summary>` +
        `<div class="ai-think-body">${body}</div>` +
      `</details>`
    );
  }

  // ===================== 行内 Markdown 解析 =====================

  /** 读取 Markdown 链接/图片目标 `(url "optional title")`，支持 URL 内平衡括号。 */
  function readLinkDest(str, openParenIdx) {
    let i = openParenIdx + 1;
    const len = str.length;
    while (i < len && (str[i] === " " || str[i] === "\t")) i++;
    if (i >= len) return null;

    let url = "";
    if (str[i] === "<") {
      const endAngle = str.indexOf(">", i + 1);
      if (endAngle < 0) return null;
      url = str.slice(i + 1, endAngle);
      i = endAngle + 1;
    } else {
      let depth = 0;
      const start = i;
      while (i < len) {
        const c = str[i];
        if (c === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === "(") {
          depth++;
          i++;
          continue;
        }
        if (c === ")") {
          if (depth === 0) break;
          depth--;
          i++;
          continue;
        }
        if (c === " " || c === "\t" || c === "\n") break;
        i++;
      }
      url = str.slice(start, i);
    }

    // 跳过可选 title（"..." 或 '...'）直到闭合 ')'
    while (i < len && (str[i] === " " || str[i] === "\t")) i++;
    if (i < len && (str[i] === '"' || str[i] === "'")) {
      const q = str[i++];
      while (i < len && str[i] !== q) {
        if (str[i] === "\\" && i + 1 < len) i += 2;
        else i++;
      }
      if (i < len && str[i] === q) i++;
      while (i < len && (str[i] === " " || str[i] === "\t")) i++;
    }
    if (i >= len || str[i] !== ")") return null;
    return { url, endIdx: i + 1 };
  }

  /** 读取配对的 `[...]` 文本（允许内部嵌套一层 `[...]`，如 `[![alt](img)](link)`）。 */
  function readBracketText(str, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
      const c = str[i];
      if (c === "\\" && i + 1 < str.length) {
        i++;
        continue;
      }
      if (c === "[") depth++;
      else if (c === "]") {
        depth--;
        if (depth === 0) {
          return { text: str.slice(openIdx + 1, i), closeIdx: i };
        }
      }
    }
    return null;
  }

  function applyTextStyles(escaped) {
    let s = escaped;
    // 粗斜体 ***text***
    s = s.replace(/\*\*\*([^*\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
    // 粗体 **text** 与 __text__（__ 需边界避免误伤 snake_case）
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^\w])__([^_\n]+?)__(?!\w)/g, "$1<strong>$2</strong>");
    // 删除线 ~~text~~
    s = s.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
    // 斜体 *text*（避免星号紧跟空格）
    s = s.replace(/(^|[^*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/g, "$1<em>$2</em>");
    return s;
  }

  function renderInline(src) {
    if (!src) return "";
    const tokens = [];
    const pushToken = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000T${idx}\u0000`;
    };

    // 1) 提取行内代码（支持单/多反引号），保护其中的语法和 HTML
    let s = "";
    for (let i = 0; i < src.length; ) {
      if (src[i] === "`") {
        let ticks = 0;
        while (i + ticks < src.length && src[i + ticks] === "`") ticks++;
        const closer = "`".repeat(ticks);
        let searchFrom = i + ticks;
        let closeIdx = -1;
        while (searchFrom < src.length) {
          const idx = src.indexOf(closer, searchFrom);
          if (idx < 0) break;
          const beforeOk = idx === 0 || src[idx - 1] !== "`";
          const afterOk = idx + ticks >= src.length || src[idx + ticks] !== "`";
          if (beforeOk && afterOk) {
            closeIdx = idx;
            break;
          }
          searchFrom = idx + 1;
        }
        if (closeIdx >= 0) {
          let code = src.slice(i + ticks, closeIdx);
          if (code.length >= 2 && code[0] === " " && code[code.length - 1] === " " && code.trim().length > 0) {
            code = code.slice(1, -1);
          }
          s += pushToken(`<code>${escapeHtml(code)}</code>`);
          i = closeIdx + ticks;
          continue;
        }
        s += closer;
        i += ticks;
        continue;
      }
      s += src[i++];
    }

    // 2) 提取图片 ![alt](url) 与链接 [text](url)
    let out = "";
    for (let i = 0; i < s.length; ) {
      if (s[i] === "!" && s[i + 1] === "[") {
        const br = readBracketText(s, i + 1);
        if (br && s[br.closeIdx + 1] === "(") {
          const dest = readLinkDest(s, br.closeIdx + 1);
          if (dest) {
            const safeUrl = sanitizeImageUrl(dest.url);
            // 还原 alt 中的行内代码占位符为纯文本，防止后续二次替换将 <code> 标签注入 alt 属性
            const plainAlt = br.text.replace(/\u0000T(\d+)\u0000/g, (_, idx) =>
              String(tokens[+idx] || "").replace(/<[^>]*>/g, "")
            );
            if (safeUrl) {
              out += pushToken(imageHTML(safeUrl, plainAlt));
            } else {
              // 拒绝危险协议：仅输出安全转义的替代文本，不生成 <img>
              out += pushToken(escapeHtml(plainAlt));
            }
            i = dest.endIdx;
            continue;
          }
        }
      }
      if (s[i] === "[") {
        const br = readBracketText(s, i);
        if (br && s[br.closeIdx + 1] === "(") {
          const dest = readLinkDest(s, br.closeIdx + 1);
          if (dest) {
            const safeUrl = sanitizeLinkUrl(dest.url);
            const innerHtml = applyTextStyles(escapeHtml(br.text));
            if (safeUrl) {
              out += pushToken(
                `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${innerHtml}</a>`
              );
            } else {
              // 拒绝危险协议（如 javascript: / vbscript: / data:text/html）：剥离链接仅保留安全文本
              out += pushToken(innerHtml);
            }
            i = dest.endIdx;
            continue;
          }
        }
      }
      out += s[i++];
    }

    // 3) 自动识别裸 URL（图片 / 视频 / 音频 / 链接）
    out = out.replace(/(^|[\s([（【'"])((?:https?:\/\/)[^\s<>[\]"'\u0000]+)/g, (_, pre, rawUrl) => {
      // 平衡尾随括号，例如 (https://example.com/a_(b)) 只剥离外层右括号
      let url = rawUrl;
      let trailing = "";
      while (url.endsWith(")")) {
        const opens = (url.match(/\(/g) || []).length;
        const closes = (url.match(/\)/g) || []).length;
        if (closes > opens) {
          url = url.slice(0, -1);
          trailing = ")" + trailing;
        } else {
          break;
        }
      }
      const punctMatch = /[.,;:!?。，；：！？]+$/.exec(url);
      if (punctMatch) {
        trailing = punctMatch[0] + trailing;
        url = url.slice(0, -punctMatch[0].length);
      }
      if (!url) return pre + rawUrl;
      return pre + pushToken(linkifyMedia(url)) + trailing;
    });

    // 4) 全量转义剩余文本并应用粗体 / 斜体 / 删除线
    let html = applyTextStyles(escapeHtml(out));

    // 5) 还原所有占位 token（最多 3 轮以支持链接内嵌行内代码/图片）
    for (let pass = 0; pass < 3 && html.includes("\u0000T"); pass++) {
      html = html.replace(/\u0000T(\d+)\u0000/g, (_, idx) => tokens[+idx] ?? "");
    }

    return html;
  }

  // ===================== 块级 Markdown 解析 =====================

  const HR_RE = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
  const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;
  const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
  const BLOCKQUOTE_RE = /^ {0,3}> ?(.*)$/;
  const UL_ITEM_RE = /^(\s*)([-*+])[ \t]+(.*)$/;
  const OL_ITEM_RE = /^(\s*)(\d+)\.[ \t]+(.*)$/;

  function isFenceStart(line) {
    const m = FENCE_OPEN_RE.exec(line);
    if (!m) return null;
    const fenceChar = m[1][0];
    const fenceLen = m[1].length;
    const info = (m[2] || "").trim();
    if (fenceChar === "`" && info.includes("`")) return null;
    return { fenceChar, fenceLen, info };
  }

  function renderCodeBlock(langRaw, code) {
    const langToken = String(langRaw || "").trim().split(/\s+/)[0] || "";
    const langLower = langToken.toLowerCase();
    const cleaned = code.replace(/\n$/, "");
    if (langLower === "nav-action" || langLower === "nav") {
      return `<div class="ai-action-placeholder" data-code="${escapeHtml(cleaned)}"></div>`;
    }
    const langClass = langLower.replace(/[^a-z0-9_+-]/g, "");
    const langLabel = langClass || "text";
    return (
      `<div class="ai-code">` +
        `<div class="ai-code-head">` +
          `<span class="ai-code-lang">${escapeHtml(langLabel)}</span>` +
          `<button type="button" class="ai-code-copy" data-act="copy-code" title="复制这段代码">复制</button>` +
        `</div>` +
        `<pre><code class="lang-${escapeHtml(langClass)}">${escapeHtml(cleaned)}</code></pre>` +
      `</div>`
    );
  }

  /** 按 GFM 规则拆分表格行，保护行内代码与转义 \|。 */
  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);

    const cells = [];
    let cur = "";
    let inCode = false;
    let codeTicks = 0;

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (!inCode && ch === "\\" && s[i + 1] === "|") {
        cur += "|";
        i++;
        continue;
      }
      if (ch === "`") {
        let ticks = 0;
        while (i + ticks < s.length && s[i + ticks] === "`") ticks++;
        if (!inCode) {
          inCode = true;
          codeTicks = ticks;
        } else if (ticks === codeTicks) {
          inCode = false;
          codeTicks = 0;
        }
        cur += "`".repeat(ticks);
        i += ticks - 1;
        continue;
      }
      if (!inCode && ch === "|") {
        cells.push(cur.trim());
        cur = "";
        continue;
      }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseTableAlignments(headerLine, sepLine) {
    if (!headerLine || !sepLine) return null;
    if (!headerLine.includes("|") || !sepLine.includes("|")) return null;
    const sepCells = splitTableRow(sepLine);
    if (!sepCells.length) return null;
    const aligns = [];
    for (const cell of sepCells) {
      if (!/^:?-+:?$/.test(cell)) return null;
      const left = cell.startsWith(":");
      const right = cell.endsWith(":");
      if (left && right) aligns.push("center");
      else if (right) aligns.push("right");
      else if (left) aligns.push("left");
      else aligns.push("");
    }
    const headerCells = splitTableRow(headerLine);
    if (!headerCells.length) return null;
    return { headerCells, aligns };
  }

  function isBlockInterrupt(lines, idx) {
    const line = lines[idx];
    if (line === undefined || /^\s*$/.test(line)) return true;
    if (isFenceStart(line)) return true;
    if (HR_RE.test(line)) return true;
    if (HEADING_RE.test(line)) return true;
    if (BLOCKQUOTE_RE.test(line)) return true;
    if (UL_ITEM_RE.test(line) || OL_ITEM_RE.test(line)) return true;
    if (idx + 1 < lines.length && parseTableAlignments(line, lines[idx + 1])) return true;
    return false;
  }

  function parseList(lines, startIdx) {
    const firstLine = lines[startIdx];
    const firstUl = UL_ITEM_RE.exec(firstLine);
    const firstOl = !firstUl ? OL_ITEM_RE.exec(firstLine) : null;
    if (!firstUl && !firstOl) return null;

    const ordered = Boolean(firstOl);
    const baseIndent = (firstUl ? firstUl[1] : firstOl[1]).length;
    const startNum = ordered ? parseInt(firstOl[2], 10) : 1;
    const items = [];
    let i = startIdx;

    while (i < lines.length) {
      // 跳过列表项之间的单个空行（若下一行仍是同缩进同类型列表项）
      if (/^\s*$/.test(lines[i])) {
        let peek = i + 1;
        while (peek < lines.length && /^\s*$/.test(lines[peek])) peek++;
        if (peek < lines.length) {
          const nextMatch = ordered ? OL_ITEM_RE.exec(lines[peek]) : UL_ITEM_RE.exec(lines[peek]);
          if (nextMatch && nextMatch[1].length === baseIndent) {
            i = peek;
            continue;
          }
        }
        break;
      }

      const m = ordered ? OL_ITEM_RE.exec(lines[i]) : UL_ITEM_RE.exec(lines[i]);
      if (m && m[1].length === baseIndent) {
        items.push({ textLines: [m[3]], nested: "" });
        i++;
        continue;
      }

      // 子列表（缩进更深）
      const subUl = UL_ITEM_RE.exec(lines[i]);
      const subOl = !subUl ? OL_ITEM_RE.exec(lines[i]) : null;
      const subMatch = subUl || subOl;
      if (subMatch && subMatch[1].length > baseIndent && items.length) {
        const sub = parseList(lines, i);
        if (sub) {
          items[items.length - 1].nested += sub.html;
          i = sub.nextIdx;
          continue;
        }
      }

      // 缩进续行（普通文本延续当前列表项）
      if (items.length && !isBlockInterrupt(lines, i) && /^\s+/.test(lines[i])) {
        items[items.length - 1].textLines.push(lines[i].trim());
        i++;
        continue;
      }

      break;
    }

    const renderedItems = items.map((item) => {
      const joined = item.textLines.join("\n");
      if (!ordered) {
        const taskMatch = /^\[([ xX])\][ \t]+([\s\S]*)$/.exec(joined);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          const taskBody = renderInline(taskMatch[2]).replace(/\n/g, "<br>");
          return (
            `<li class="ai-task-item">` +
              `<input type="checkbox" disabled${checked ? " checked" : ""} /> ` +
              `<span>${taskBody}</span>` +
              item.nested +
            `</li>`
          );
        }
      }
      const body = renderInline(joined).replace(/\n/g, "<br>");
      return `<li>${body}${item.nested}</li>`;
    }).join("");

    const tag = ordered ? "ol" : "ul";
    const startAttr = ordered && startNum !== 1 && Number.isFinite(startNum) ? ` start="${startNum}"` : "";
    return {
      html: `<${tag}${startAttr}>${renderedItems}</${tag}>`,
      nextIdx: i,
    };
  }

  function renderBlocks(text) {
    if (!text) return "";
    const lines = text.split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // 1) 空行
      if (/^\s*$/.test(line)) {
        i++;
        continue;
      }

      // 2) 围栏代码块（含流式未闭合保护）
      const fence = isFenceStart(line);
      if (fence) {
        const closeRe = new RegExp(`^ {0,3}${fence.fenceChar === "~" ? "~" : "`"}{${fence.fenceLen},}[ \\t]*$`);
        const codeLines = [];
        i++;
        while (i < lines.length) {
          if (closeRe.test(lines[i])) {
            i++;
            break;
          }
          codeLines.push(lines[i]);
          i++;
        }
        out.push(renderCodeBlock(fence.info, codeLines.join("\n")));
        continue;
      }

      // 3) 水平线（须在无序列表前判断）
      if (HR_RE.test(line)) {
        out.push("<hr>");
        i++;
        continue;
      }

      // 4) 标题 # ~ ######
      const hm = HEADING_RE.exec(line);
      if (hm) {
        const level = hm[1].length;
        out.push(`<h${level}>${renderInline((hm[2] || "").trim())}</h${level}>`);
        i++;
        continue;
      }

      // 5) 引用块（连续 > 行合并）
      if (BLOCKQUOTE_RE.test(line)) {
        const bqLines = [];
        while (i < lines.length) {
          const bm = BLOCKQUOTE_RE.exec(lines[i]);
          if (!bm) break;
          bqLines.push(bm[1]);
          i++;
        }
        out.push(`<blockquote>${renderBlocks(bqLines.join("\n"))}</blockquote>`);
        continue;
      }

      // 6) GFM 表格
      if (i + 1 < lines.length) {
        const tbl = parseTableAlignments(line, lines[i + 1]);
        if (tbl) {
          const colCount = Math.max(tbl.headerCells.length, tbl.aligns.length);
          const alignAttr = (idx) => (tbl.aligns[idx] ? ` style="text-align:${tbl.aligns[idx]}"` : "");
          const theadCells = [];
          for (let c = 0; c < colCount; c++) {
            theadCells.push(`<th${alignAttr(c)}>${renderInline(tbl.headerCells[c] || "")}</th>`);
          }
          i += 2;
          const bodyRows = [];
          while (i < lines.length) {
            const rowLine = lines[i];
            if (/^\s*$/.test(rowLine) || !rowLine.includes("|")) break;
            if (isFenceStart(rowLine) || HR_RE.test(rowLine) || HEADING_RE.test(rowLine) || BLOCKQUOTE_RE.test(rowLine)) {
              break;
            }
            const cells = splitTableRow(rowLine);
            const tds = [];
            for (let c = 0; c < colCount; c++) {
              tds.push(`<td${alignAttr(c)}>${renderInline(cells[c] || "")}</td>`);
            }
            bodyRows.push(`<tr>${tds.join("")}</tr>`);
            i++;
          }
          out.push(
            `<div class="ai-table-wrap"><table>` +
              `<thead><tr>${theadCells.join("")}</tr></thead>` +
              `<tbody>${bodyRows.join("")}</tbody>` +
            `</table></div>`
          );
          continue;
        }
      }

      // 7) 有序 / 无序 / 任务列表
      if (UL_ITEM_RE.test(line) || OL_ITEM_RE.test(line)) {
        const listRes = parseList(lines, i);
        if (listRes) {
          out.push(listRes.html);
          i = listRes.nextIdx;
          continue;
        }
      }

      // 8) 普通段落
      const paraLines = [line];
      i++;
      while (i < lines.length && !isBlockInterrupt(lines, i)) {
        paraLines.push(lines[i]);
        i++;
      }
      const rendered = renderInline(paraLines.join("\n")).replace(/\n/g, "<br>");
      const trimmed = rendered.trim();
      // 若段落仅由独立媒体块（figure/video/audio）组成，避免 <p> 套 <figure> 产生空标签
      if (
        /^<(?:figure|video|audio)\b/i.test(trimmed) &&
        /<\/(?:figure|video|audio)>$/i.test(trimmed) &&
        !/^(?:[\s\S]*<\/(?:figure|video|audio)>)\s*[^<\s]/i.test(trimmed)
      ) {
        out.push(trimmed);
      } else {
        out.push(`<p>${rendered}</p>`);
      }
    }

    return out.join("\n");
  }

  /** 将 Markdown 渲染为安全 HTML。
   *  - 默认遇到正文中的 <think> 块时内联渲染为 .ai-think 可折叠卡片；
   *  - 传入 opts.stripThink 或 opts.skipThink 时先提取并移除 <think> 块，仅渲染正文（供外层合并 msg.reasoning 防重复）。
   */
  function render(src, opts = {}) {
    if (src === null || src === undefined || src === "") return "";
    const normalized = String(src).replace(/\u0000/g, "").replace(/\r\n?/g, "\n");

    let thinkHtml = "";
    let bodySrc = normalized;

    if (opts.stripThink || opts.skipThink) {
      bodySrc = extractThinkBlocks(normalized).content;
    } else if (/<think\b/i.test(normalized)) {
      const extracted = extractThinkBlocks(normalized);
      if (extracted.reasoning) {
        thinkHtml = renderThinking(extracted.reasoning, {
          streaming: Boolean(opts.streaming || extracted.thinkingInProgress),
          open: opts.thinkOpen !== undefined ? Boolean(opts.thinkOpen) : extracted.thinkingInProgress,
        });
      }
      bodySrc = extracted.content;
    }

    const bodyHtml = renderBlocks(bodySrc);
    if (thinkHtml && bodyHtml) return `${thinkHtml}\n${bodyHtml}`;
    return thinkHtml || bodyHtml;
  }

  return {
    escapeHtml,
    extractThinkBlocks,
    renderThinking,
    render,
    sanitizeLinkUrl,
    sanitizeImageUrl,
  };
});
