(function initXinshengMarkdownExport(globalScope) {
  "use strict";

  // 根目录下三个目录的默认名称；用户可在设置页中分别自定义。
  const DEFAULT_DIRECTORY_NAMES = Object.freeze({ md: "md", pic: "pic", emoji: "emoji" });
  const DIRECTORY_LABELS = Object.freeze({ md: "Markdown", pic: "图片", emoji: "表情" });
  const MAX_DIRECTORY_NAME_LENGTH = 64;
  const RESERVED_WINDOWS_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
  // 回帖呈现格式。05「编号楼层」为 v2.1.2 以来用户选定的默认格式。
  const COMMENT_STYLES = Object.freeze([
    Object.freeze({ id: "indent", index: "01", label: "极简缩进" }),
    Object.freeze({ id: "flat", index: "02", label: "扁平回复标签" }),
    Object.freeze({ id: "quote", index: "03", label: "引用块缩进" }),
    Object.freeze({ id: "callout", index: "04", label: "Callout 回复组" }),
    Object.freeze({ id: "ordered", index: "05", label: "编号楼层" }),
  ]);
  const COMMENT_STYLE_IDS = new Set(COMMENT_STYLES.map((style) => style.id));

  function normalizeCommentStyle(value) {
    const id = String(value || "").trim();
    return COMMENT_STYLE_IDS.has(id) ? id : "ordered";
  }

  const MIME_EXTENSIONS = Object.freeze({
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "image/apng": "apng",
    "image/x-icon": "ico",
    "image/vnd.microsoft.icon": "ico",
  });

  function extensionForMime(mime) {
    const normalized = String(mime || "").split(";")[0].trim().toLowerCase();
    return MIME_EXTENSIONS[normalized] || "bin";
  }

  function normalizeImageMime(mime) {
    const normalized = String(mime || "").trim().toLowerCase();
    return /^image\/[a-z0-9][a-z0-9.+-]*$/.test(normalized) ? normalized : "";
  }

  // 校验单个目录名：只允许根目录下的单层文件夹名，拒绝路径分隔符、控制字符与
  // Windows 非法/保留名称。空值回退默认名；非法值直接抛错，避免写到意外位置。
  function normalizeDirectoryName(value, fallback, label = "目录") {
    if (value == null || String(value).trim() === "") return fallback;
    const name = String(value).trim();
    if (name === "." || name === "..") throw new Error(`${label}目录名不能是“${name}”`);
    if (/[\\/:*?"<>|]/.test(name) || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new Error(`${label}目录名不能包含 \\ / : * ? " < > | 或控制字符`);
    }
    if (/[. ]$/.test(name)) throw new Error(`${label}目录名不能以句点或空格结尾`);
    if (RESERVED_WINDOWS_NAMES.test(name)) throw new Error(`${label}目录名“${name}”是系统保留名称`);
    if (name.length > MAX_DIRECTORY_NAME_LENGTH) throw new Error(`${label}目录名不能超过 ${MAX_DIRECTORY_NAME_LENGTH} 个字符`);
    return name;
  }

  function normalizeDirectoryNames(input = {}) {
    const source = input && typeof input === "object" ? input : {};
    const names = {
      md: normalizeDirectoryName(source.md, DEFAULT_DIRECTORY_NAMES.md, DIRECTORY_LABELS.md),
      pic: normalizeDirectoryName(source.pic, DEFAULT_DIRECTORY_NAMES.pic, DIRECTORY_LABELS.pic),
      emoji: normalizeDirectoryName(source.emoji, DEFAULT_DIRECTORY_NAMES.emoji, DIRECTORY_LABELS.emoji),
    };
    const seen = new Map();
    for (const key of ["md", "pic", "emoji"]) {
      const folded = names[key].toLowerCase();
      if (seen.has(folded)) {
        throw new Error(`${DIRECTORY_LABELS[seen.get(folded)]}目录名和${DIRECTORY_LABELS[key]}目录名不能相同（“${names[key]}”）`);
      }
      seen.set(folded, key);
    }
    return names;
  }

  // 兼容 base64 与百分号编码的 data URL；返回原始 MIME 和解码后的真实字节。
  function parseDataUrl(dataUrl) {
    const match = /^data:([^,]*),([\s\S]*)$/i.exec(String(dataUrl || ""));
    if (!match) return null;
    const metaParts = match[1].split(";");
    let isBase64 = false;
    if (metaParts.length && metaParts[metaParts.length - 1].trim().toLowerCase() === "base64") {
      metaParts.pop();
      isBase64 = true;
    }
    const mime = String(metaParts.shift() || "application/octet-stream").trim().toLowerCase()
      || "application/octet-stream";
    try {
      if (isBase64) {
        const binary = atob(match[2].replace(/\s+/g, ""));
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
        return { mime, bytes, base64: true };
      }
      return { mime, bytes: new TextEncoder().encode(decodeURIComponent(match[2])), base64: false };
    } catch (_) {
      return null;
    }
  }

  function assertPostFolderName(name) {
    const value = String(name || "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) {
      throw new Error("帖子图片子目录名包含不支持的字符");
    }
    return value;
  }

  function assertSafeAssetName(name) {
    const value = String(name || "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
      throw new Error(`图片文件名不合法：${value || "（空）"}`);
    }
    return value;
  }

  function createMarkdownMediaRegistry(postFolderName, directoryNames = {}) {
    const folder = assertPostFolderName(postFolderName);
    const names = normalizeDirectoryNames({
      md: DEFAULT_DIRECTORY_NAMES.md,
      pic: directoryNames?.pic,
      emoji: directoryNames?.emoji,
    });
    return {
      postFolderName: folder,
      picDirName: names.pic,
      emojiDirName: names.emoji,
      files: Object.create(null),
      emojiFiles: Object.create(null),
      byDataUrl: new Map(),
      emojiByName: new Map(),
      nextIndex: 0,
      stats: {
        savedOccurrences: 0,
        savedFiles: 0,
        savedBytes: 0,
        failed: 0,
        emojiOccurrences: 0,
        emojiFiles: 0,
        emojiBytes: 0,
      },
    };
  }

  // 普通图片（无论原始字节大小）一律落盘，返回 Markdown 中使用的相对路径
  // ../<pic 目录>/<帖子子目录>/<序号>.<扩展名>；同一帖子内完全相同的图片只写一份。
  // 无法解码或不是图片时返回 null，由调用方写入“未能离线保存”提示。
  function registerMarkdownImage(registry, dataUrl) {
    if (!registry || typeof registry !== "object" || !registry.files || !registry.stats) {
      throw new TypeError("无效的 Markdown 图片登记器");
    }
    const source = typeof dataUrl === "string" ? dataUrl : "";
    const parsed = source.startsWith("data:") ? parseDataUrl(source) : null;
    const imageMime = parsed ? normalizeImageMime(parsed.mime) : "";
    if (!parsed || !imageMime) {
      registry.stats.failed += 1;
      return null;
    }

    registry.stats.savedOccurrences += 1;
    const existing = registry.byDataUrl.get(source);
    if (existing) return existing;

    const index = ++registry.nextIndex;
    const fileName = `${String(index).padStart(3, "0")}.${extensionForMime(imageMime)}`;
    const picDirName = registry.picDirName || DEFAULT_DIRECTORY_NAMES.pic;
    const src = `../${picDirName}/${registry.postFolderName}/${fileName}`;
    const entry = { src, fileName, bytes: parsed.bytes.length };
    registry.files[fileName] = parsed.bytes;
    registry.byDataUrl.set(source, entry);
    registry.stats.savedFiles += 1;
    registry.stats.savedBytes += parsed.bytes.length;
    return entry;
  }

  // 表情公共文件名的内容指纹（非加密用途）。相同字节总是得到相同文件名，
  // 从而让同一个表情在不同帖子间复用 emoji/ 下的同一份文件。
  function emojiContentFingerprint(bytes) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    let h3 = 0x85ebca6b;
    let h4 = 0xc2b2ae35;
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index];
      h1 = Math.imul(h1 ^ byte, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ byte, 0x85ebca6b) >>> 0;
      h3 = Math.imul(h3 ^ byte, 0xc2b2ae35) >>> 0;
      h4 = Math.imul(h4 ^ byte, 0x27d4eb2f) >>> 0;
    }
    h1 = Math.imul(h1 ^ bytes.length, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ bytes.length, 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ bytes.length, 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ bytes.length, 0x27d4eb2f) >>> 0;
    return [h1, h2, h3, h4].map((value) => (value >>> 0).toString(16).padStart(8, "0")).join("");
  }

  // 所有表情（不论原始大小）都放入根目录的表情目录，按内容指纹命名。
  // 同一帖子内重复出现只登记一份文件；跨帖子复用由 writeMarkdownExport 跳过已存在文件。
  function registerMarkdownEmoji(registry, dataUrl) {
    if (!registry || typeof registry !== "object" || !registry.emojiFiles || !registry.stats) {
      throw new TypeError("无效的 Markdown 图片登记器");
    }
    const source = typeof dataUrl === "string" ? dataUrl : "";
    const parsed = source.startsWith("data:") ? parseDataUrl(source) : null;
    const imageMime = parsed ? normalizeImageMime(parsed.mime) : "";
    if (!parsed || !imageMime) {
      registry.stats.failed += 1;
      return null;
    }
    registry.stats.emojiOccurrences += 1;
    const fileName = `emoji-${emojiContentFingerprint(parsed.bytes)}.${extensionForMime(imageMime)}`;
    const existing = registry.emojiByName.get(fileName);
    if (existing) return existing;
    const emojiDirName = registry.emojiDirName || DEFAULT_DIRECTORY_NAMES.emoji;
    const entry = {
      emoji: true,
      src: `../${emojiDirName}/${fileName}`,
      fileName,
      bytes: parsed.bytes.length,
    };
    registry.emojiFiles[fileName] = parsed.bytes;
    registry.emojiByName.set(fileName, entry);
    registry.stats.emojiFiles += 1;
    registry.stats.emojiBytes += parsed.bytes.length;
    return entry;
  }

  function escapeMarkdownInline(value) {
    return String(value ?? "").replace(/([\\`*_{}\[\]()#+.!|>~-])/g, "\\$1").replace(/\r?\n/g, " ").trim();
  }

  function escapeHtmlAttribute(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function compactMetaText(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function hasDisplayCount(value) {
    const text = compactMetaText(value).replace(/,/g, "");
    return Boolean(text) && !/^[0０]+(?:\.[0０]+)?$/.test(text);
  }

  function isEmojiImage(image) {
    if (!image || typeof image.matches !== "function") return false;
    // API 路径的占位表情带 data-emoji-type；DOM 路径有时只有 .custom-emoji-wraper。
    return image.matches('[data-class="editor-emoji-insert"], [data-emoji-type]')
      || Boolean(typeof image.closest === "function" && image.closest(".custom-emoji-wraper"));
  }

  // 表情按“一个字符宽”输出为内联 HTML。Obsidian 会渲染内联 <img>，
  // width/height 属性提供 16px 回退，1em 样式让表情跟随正文字号缩放。
  function markdownEmojiImage(src, alt) {
    const safeSrc = escapeHtmlAttribute(src);
    const safeAlt = escapeHtmlAttribute(compactMetaText(alt) || "表情");
    return `<img src="${safeSrc}" alt="${safeAlt}" width="16" height="16" style="width:1em;height:1em;max-width:none;vertical-align:-0.15em;display:inline-block;" />`;
  }

  function mergeAttachmentsForMarkdown(attachments) {
    const result = [];
    const seen = new Set();
    for (const raw of attachments || []) {
      if (!raw) continue;
      const filename = String(raw.filename || raw.fileName || raw.name || "").trim();
      const id = raw.id == null ? "" : String(raw.id);
      const url = String(raw.url || "");
      const key = id ? `id:${id}` : url ? `url:${url}` : filename;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push({ ...raw, filename: filename || "未命名附件" });
    }
    return result;
  }

  function markdownAttachments(attachments, mergeAttachments) {
    const items = typeof mergeAttachments === "function"
      ? (mergeAttachments(attachments || []) || [])
      : mergeAttachmentsForMarkdown(attachments);
    if (!items.length) return "";
    // 本升级版只写 md/ 与 pic/，不生成附件 ZIP；保留原抓取到的附件名称，
    // 但不写入“另见附件压缩包”这类会误导用户的文字。
    return [
      "**附件（仅列名称，未下载）：**",
      ...items.map((item) => `- ${escapeMarkdownInline(item.filename || "未命名附件")}`),
    ].join("\n");
  }

  function markdownStructuredFields(structuredFields) {
    if (!structuredFields) return "";
    const lines = [];
    if (structuredFields.typeLabel) lines.push(`- **类型：** ${escapeMarkdownInline(structuredFields.typeLabel)}`);
    if (structuredFields.deadline) lines.push(`- **截止时间：** ${escapeMarkdownInline(structuredFields.deadline)}`);
    for (const field of structuredFields.fields || []) {
      // 沿用原插件的清洗排除项：设备、附件、昵称、有效时间不作为结构化字段导出。
      const label = String(field?.label || "").replace(/\s+/g, " ").trim().replace(/[：:]\s*$/, "");
      if (["有效时间", "昵称", "附件", "设备"].includes(label)) continue;
      lines.push(`- **${escapeMarkdownInline(field?.label || "信息")}：** ${escapeMarkdownInline(field?.value)}`);
    }
    return lines.join("\n");
  }

  function markdownActivity(activity) {
    if (!activity) return "";
    const parts = [];
    if (activity.status) parts.push(`状态：${escapeMarkdownInline(activity.status)}`);
    if (activity.deadline) parts.push(`${escapeMarkdownInline(activity.deadlineLabel || "报名结束时间")}：${escapeMarkdownInline(activity.deadline)}`);
    if (activity.enrolledNumber != null || activity.limitNumber != null) {
      parts.push(`活动名额：${activity.enrolledNumber ?? "—"}/${activity.limitNumber ?? "—"}`);
    }
    return parts.length ? `**活动报名：** ${parts.join("；")}` : "";
  }

  function markdownVote(vote) {
    if (!vote?.items?.length) return "";
    const lines = ["## 投票"];
    for (const item of vote.items) {
      lines.push(`### ${escapeMarkdownInline(item.title || `题目 ${item.index || ""}`)}`);
      for (const option of item.options || []) {
        const checked = option.checked ? "x" : " ";
        const result = option.count || option.percent || "";
        lines.push(`- [${checked}] ${escapeMarkdownInline(option.text)}${result ? ` — ${escapeMarkdownInline(result)}` : ""}`);
      }
    }
    return lines.join("\n");
  }

  function sanitizeMarkdownBaseName(name) {
    let cleaned = String(name || "心声帖子")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[. ]+$/g, "")
      .trim();
    if (!cleaned || /^\.+$/.test(cleaned)) cleaned = "心声帖子";
    if (/\.md$/i.test(cleaned)) cleaned = cleaned.slice(0, -3).replace(/[. ]+$/g, "").trim();
    if (!cleaned) cleaned = "心声帖子";
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned)) cleaned = `_${cleaned}`;
    if (cleaned.length > 160) cleaned = cleaned.slice(0, 160).replace(/[. ]+$/g, "").trim();
    return cleaned || "心声帖子";
  }

  function buildMarkdownFilename(baseName) {
    return `${sanitizeMarkdownBaseName(baseName)}.md`;
  }

  // 与 content.js 中 createTurndownService 的配置一致；由调用方传入工厂，
  // 这样扩展内继续使用原 vendor/turndown*.js，Node 测试也能注入同一实现。
  function buildMarkdown(data, options = {}) {
    const doc = options.document || globalScope?.document;
    if (!doc || typeof doc.createElement !== "function") throw new Error("生成 Markdown 需要 DOM document");
    if (typeof options.createTurndownService !== "function") throw new Error("生成 Markdown 需要 Turndown 转换器");
    // 清洗与 Markdown 转换使用一张惰性 HTML 文档：大图会被改写成
    // ../pic/... 相对路径，若在正在浏览的页面文档中设置 img.src，浏览器会
    // 误把相对路径当成心声站内地址发请求。惰性文档不会加载这些资源。
    const inertDocument = doc.implementation && typeof doc.implementation.createHTMLDocument === "function"
      ? doc.implementation.createHTMLDocument("")
      : doc;
    const postFolderName = assertPostFolderName(options.postFolderName);
    const safeBase = sanitizeMarkdownBaseName(options.baseName || data?.post?.title || "心声帖子");
    const names = normalizeDirectoryNames(options.directoryNames || {});
    const registry = createMarkdownMediaRegistry(postFolderName, { pic: names.pic, emoji: names.emoji });
    const post = data?.post || {};

    // 仅用于评论正文的紧凑排版：把同一容器里的普通段落块（<p>，以及只含行内内容
    // 的“文本段落型”<div>，心声楼中楼 API 常返回这种格式）和紧邻的行内内容合并为
    // 一个段落，块与块之间改用 <br>（Turndown 输出 Markdown 硬换行“两个空格 + 换行”）。
    // 这样评论内部不再出现空行，Obsidian 也不会在段落之间切断缩进引导线；
    // 引用块、列表、代码块、表格、标题等结构及包裹它们的容器保持原样，帖子正文不经过此处理。
    function compactCommentParagraphs(root) {
      const excluded = "blockquote, li, td, th, pre, code, table, ul, ol";
      const blockTags = new Set([
        "ADDRESS", "ARTICLE", "ASIDE", "AUDIO", "BLOCKQUOTE", "DD", "DETAILS", "DIALOG", "DL", "DT",
        "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6",
        "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE",
        "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL", "VIDEO",
      ]);
      const blockSelector = "address, article, aside, audio, blockquote, dd, details, div, dl, dt, fieldset, figcaption, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, ul, video";
      const isWhitespaceText = (node) => node.nodeType === 3 && !node.nodeValue.trim();
      // <p> 始终是段落块；<div> 只有内部不再包含任何块级元素时才算普通文本段落。
      // 含块级子节点的 <div> 是包裹容器，稍后作为独立容器递归处理其子节点。
      const isParagraphBlock = (node) => node.nodeType === 1
        && (node.tagName === "P" || (node.tagName === "DIV" && !node.querySelector(blockSelector)));
      const isBoundary = (node) => node.nodeType !== 1 || (blockTags.has(node.tagName) && !isParagraphBlock(node));
      const containers = [root, ...Array.from(root.querySelectorAll("div, section, article, p"))];
      for (const container of containers) {
        if (container !== root && container.closest(excluded)) continue;
        const children = Array.from(container.childNodes);
        let index = 0;
        while (index < children.length) {
          const node = children[index];
          if (isWhitespaceText(node) || isBoundary(node)) {
            index += 1;
            continue;
          }
          // 收集一段连续的“普通段落块 + 行内/文本节点”，结构块或包裹容器会截断当前序列。
          const run = [];
          let hasParagraphBlock = false;
          while (index < children.length) {
            const current = children[index];
            if (current.nodeType === 3) {
              run.push(current);
              index += 1;
              continue;
            }
            if (current.nodeType !== 1) break;
            if (isParagraphBlock(current)) {
              run.push(current);
              hasParagraphBlock = true;
              index += 1;
              continue;
            }
            if (isBoundary(current)) break;
            run.push(current);
            index += 1;
          }
          // 只有行内/文本、没有任何段落块的序列保持原样。
          if (!hasParagraphBlock || !run.length) continue;

          const paragraph = inertDocument.createElement("p");
          container.insertBefore(paragraph, run[0]);
          let hasContent = false;
          let afterBlock = false;
          const appendBreak = () => paragraph.appendChild(inertDocument.createElement("br"));
          for (const item of run) {
            if (isWhitespaceText(item)) {
              // 段落块之间的 HTML 排版空白不应变成多余空格或空行。
              item.remove();
              continue;
            }
            if (isParagraphBlock(item)) {
              if (hasContent) appendBreak();
              while (item.firstChild) paragraph.appendChild(item.firstChild);
              item.remove();
              hasContent = paragraph.childNodes.length > 0;
              afterBlock = true;
              continue;
            }
            // 紧跟在段落块之后的行内内容（如楼中楼里接在 div 段落后的文字）另起一行。
            if (afterBlock) {
              appendBreak();
              afterBlock = false;
            }
            paragraph.appendChild(item);
            hasContent = true;
          }
          if (!paragraph.childNodes.length) paragraph.remove();
        }
      }
    }

    function offlineHtmlToMarkdown(html, { compactParagraphs = false } = {}) {
      if (!html) return "";
      const box = inertDocument.createElement("div");
      box.innerHTML = html;
      box.querySelectorAll("script, style, iframe, object, embed").forEach((element) => element.remove());
      box.querySelectorAll(".xs-attachment-reference, .attach-preview-container").forEach((element) => element.remove());

      // 视频完整文件不属于图片；本升级版只保留封面，并让封面走同一套
      // 100 KB 分流规则。这样 Markdown 不会内嵌体积很大的视频 data URL。
      for (const card of Array.from(box.querySelectorAll(".xs-exported-video"))) {
        const title = String(card.querySelector(".xs-video-title")?.textContent || "").replace(/\s+/g, " ").trim() || "视频";
        const intro = String(card.querySelector(".xs-video-intro")?.textContent || "").replace(/\s+/g, " ").trim();
        const warning = String(card.querySelector(".xs-video-warning")?.textContent || "").replace(/\s+/g, " ").trim();
        const video = card.querySelector("video");
        const poster = video?.getAttribute("poster") || card.querySelector(".xs-video-poster img")?.getAttribute("src") || "";
        const replacement = inertDocument.createElement("div");
        const titleNode = inertDocument.createElement("p");
        const strong = inertDocument.createElement("strong");
        strong.textContent = title;
        titleNode.appendChild(strong);
        replacement.appendChild(titleNode);

        const posterImage = card.querySelector(".xs-video-poster img");
        const posterIsExternal = posterImage?.getAttribute("data-xs-external-image") === "1"
          && /^https?:\/\//i.test(poster);
        const media = poster && !posterIsExternal ? registerMarkdownImage(registry, poster) : null;
        const remotePoster = !media && posterIsExternal ? poster : "";
        if (media || remotePoster) {
          const image = inertDocument.createElement("img");
          // 必须用 setAttribute：image.src 属性会把相对路径解析成心声页面 URL。
          image.setAttribute("src", media ? media.src : remotePoster);
          image.setAttribute("alt", `${title}封面`);
          image.setAttribute("data-xs-markdown-asset", "done");
          replacement.appendChild(image);
        } else {
          const missing = inertDocument.createElement("p");
          missing.textContent = "[视频未能离线保存]";
          replacement.appendChild(missing);
        }
        if (intro) {
          const paragraph = inertDocument.createElement("p");
          paragraph.textContent = intro;
          replacement.appendChild(paragraph);
        }
        if (warning) {
          const paragraph = inertDocument.createElement("p");
          paragraph.textContent = warning;
          replacement.appendChild(paragraph);
        }
        card.replaceWith(replacement);
      }

      for (const image of Array.from(box.querySelectorAll("img"))) {
        if (image.getAttribute("data-xs-markdown-asset") === "done") continue;
        const src = image.getAttribute("src") || "";
        const externalImage = image.getAttribute("data-xs-external-image") === "1" && /^https?:\/\//i.test(src);
        const emoji = isEmojiImage(image);
        if (externalImage) {
          // 外链图（内容脚本已标记）不下载、不落盘，只保留原始 URL；
          // 表情仍输出为等宽内联 HTML，普通图片交给 Turndown 生成标准 Markdown。
          image.removeAttribute("srcset");
          image.removeAttribute("data-srcset-first");
          image.setAttribute("data-xs-markdown-asset", "done");
          if (emoji) image.setAttribute("data-xs-markdown-emoji", "1");
          continue;
        }
        const media = emoji
          ? registerMarkdownEmoji(registry, src)
          : registerMarkdownImage(registry, src);
        if (media) {
          image.setAttribute("src", media.src);
          image.removeAttribute("srcset");
          image.removeAttribute("data-original-src");
          image.removeAttribute("data-srcset-first");
          image.removeAttribute("data-xs-resolved-src");
          image.setAttribute("data-xs-markdown-asset", "done");
          if (emoji) image.setAttribute("data-xs-markdown-emoji", "1");
        } else {
          const note = inertDocument.createTextNode(`[${image.getAttribute("alt") || "图片"}未能离线保存]`);
          image.replaceWith(note);
        }
      }

      box.querySelectorAll("source, video, audio").forEach((element) => element.remove());
      if (compactParagraphs) compactCommentParagraphs(box);
      const service = options.createTurndownService();
      service.addRule("xinshengInlineEmoji", {
        filter: (node) => node.nodeName === "IMG" && node.getAttribute("data-xs-markdown-emoji") === "1",
        replacement: (_content, node) => {
            const previous = node.previousSibling;
            const next = node.nextSibling;
            const hasSpaceBefore = previous?.nodeType === 3 && /\s$/.test(previous.nodeValue || "");
            const hasSpaceAfter = next?.nodeType === 3 && /^\s/.test(next.nodeValue || "");
            const previousIsBreak = previous?.nodeName === "BR";
            const nextIsBreak = next?.nodeName === "BR";
            const imageHtml = markdownEmojiImage(node.getAttribute("src") || "", node.getAttribute("alt") || "");
            // 表情左右各保留一个空格，避免紧贴汉字或标点；紧邻硬换行时不额外补空格，
            // 让紧凑段落的行尾保持标准的两个空格硬换行。
            return `${hasSpaceBefore || previousIsBreak ? "" : " "}${imageHtml}${hasSpaceAfter || nextIsBreak ? "" : " "}`;
        },
      });
      // 传 DOM 节点而不是 HTML 字符串：Turndown 会 cloneNode 后处理，
      // 不会通过 DOMParser 重新解析而触发对 ../pic/... 的无效网络请求。
      const markdown = service.turndown(box);
      return markdown.replace(/\n{4,}/g, "\n\n\n").trim();
    }

    function commentStatsParts(comment) {
      const parts = [];
      const time = compactMetaText(comment?.time);
      if (time) parts.push(time);
      const likeCount = compactMetaText(comment?.likeCount);
      if (hasDisplayCount(likeCount)) parts.push(`点赞 ${likeCount}`);
      const dislikeCount = compactMetaText(comment?.dislikeCount);
      if (hasDisplayCount(dislikeCount)) parts.push(`点踩 ${dislikeCount}`);
      const replyCount = compactMetaText(comment?.replyCount);
      if (hasDisplayCount(replyCount)) parts.push(`回复 ${replyCount}`);
      return parts;
    }

    function commentMetaParts(comment, depth = 0, context = {}) {
      const isTopLevel = depth === 0;
      const parts = [];
      if (isTopLevel && comment?.isPinned) parts.push("置顶");
      const author = compactMetaText(comment?.author) || "匿名用户";
      parts.push(escapeMarkdownInline(author));
      if (isTopLevel) {
        const floor = compactMetaText(comment?.floor) || `${(context.index ?? 0) + 1}楼`;
        parts.push(floor);
      }
      parts.push(...commentStatsParts(comment));
      return parts;
    }

    function commentBodyParts(comment) {
      // 仅评论/楼中楼使用紧凑段落；帖子正文继续保持原始空行分段。
      const bodyParts = [offlineHtmlToMarkdown(comment?.contentHtml, { compactParagraphs: true }) || "（内容为空）"];
      const attachmentText = markdownAttachments(comment?.attachments, options.mergeAttachments);
      if (attachmentText) bodyParts.push(attachmentText);
      return bodyParts;
    }

    function commentBodyText(comment) {
      return commentBodyParts(comment).join("\n\n");
    }

    function renderCommentNode(comment, depth = 0, context = {}) {
      const metaParts = commentMetaParts(comment, depth, context);
      // 05｜编号楼层：每一级回复都用 Markdown 有序列表表达。写入明确的同级序号
      // （1.、2.、3.…）而不是全部写 1.：Obsidian 阅读视图会自动编号，但实时预览
      // 在未激活的列表项里会照抄源码，显式序号可让两种视图都显示正确楼层）。
      // 元信息行以两个空格结尾形成硬换行，
      // 正文所有行缩进到同一列表项的内部；多段正文、附件、表格也不会脱离该项。
      const listIndent = "    ".repeat(depth);
      const contentIndent = "    ".repeat(depth + 1);
      const listNumber = Number.isSafeInteger(context?.number) && context.number > 0 ? context.number : 1;
      const metaLine = `${listIndent}${listNumber}. ${metaParts.join(" · ")}  `;
      const bodyLines = commentBodyText(comment).split("\n").map((line) => (line ? `${contentIndent}${line}` : ""));
      // 评论内部继续使用硬换行紧凑排版；只在每条评论自己的正文后、子回复/下一条评论前
      // 放一个 8px 的不可见 HTML 间隔块。放在列表项内部，因此不会破坏编号和缩进，
      // 在 Obsidian 的阅读视图与实时预览中都会渲染成稳定的“一点间隙”，不会像
      // &nbsp; 空段那样在实时预览中露出源码，也不会把间距叠加成一大段空白。
      // 间距插在子回复列表之前：父评论正文→第一条子回复、子回复之间、子树→下一条评论
      // 都恰好只经过一个间隔块；间隔块不属于评论正文，compactCommentParagraphs 不受影响。
      const commentGap = `${contentIndent}<div style="height:8px"></div>`;
      let block = [metaLine, ...bodyLines, "", commentGap].join("\n");
      const children = Array.isArray(comment?.childComments) ? comment.childComments : [];
      if (children.length) {
        // 子回复继续嵌套有序列表；回复的回复再嵌套一级，不再使用引用块竖线或列表圆点。
        block += "\n\n" + children
          .map((child, childIndex) => renderCommentNode(child, depth + 1, { number: childIndex + 1 }))
          .join("\n\n");
      }
      return block;
    }

    // 01｜极简缩进：顶层是普通段落；子回复用零宽字符 + NBSP 保留不可见缩进，并加 ↳。
    function renderMinimalCommentNode(comment, depth = 0, context = {}) {
      const meta = `${depth ? "↳ " : ""}${commentMetaParts(comment, depth, context).join(" · ")}`;
      const prefix = depth ? `\u200B${"\u00A0".repeat(depth * 4)}` : "";
      const body = commentBodyText(comment).split("\n").map((line) => `${prefix}${line}`).join("\n");
      let block = `${prefix}${meta}  \n${body}`;
      const children = Array.isArray(comment?.childComments) ? comment.childComments : [];
      if (children.length) {
        block += "\n\n" + children
          .map((child) => renderMinimalCommentNode(child, depth + 1))
          .join("\n\n");
      }
      return block;
    }

    // 02｜扁平回复标签：不缩进，用 ↳/↳↳ 和“回复 某人”标明层级，顶层评论之间用分隔线。
    function renderFlatThread(comment, index) {
      const blocks = [];
      function visit(node, depth, parent) {
        let metaParts;
        if (depth === 0) {
          metaParts = commentMetaParts(node, 0, { index });
        } else {
          const author = escapeMarkdownInline(compactMetaText(node?.author) || "匿名用户");
          const parentAuthor = escapeMarkdownInline(compactMetaText(parent?.author) || "匿名用户");
          metaParts = [`${"↳".repeat(depth)} ${author} 回复 ${parentAuthor}`, ...commentStatsParts(node)];
        }
        blocks.push(`${metaParts.join(" · ")}  \n${commentBodyText(node)}`);
        for (const child of Array.isArray(node?.childComments) ? node.childComments : []) {
          visit(child, depth + 1, node);
        }
      }
      visit(comment, 0, null);
      return blocks.join("\n\n");
    }

    // 03｜引用块缩进：子回复及更深层用标准 Markdown 引用块表达真实缩进。
    function renderQuoteComment(comment, depth = 0, context = {}) {
      const prefix = depth ? "> ".repeat(depth) : "";
      const own = `${commentMetaParts(comment, depth, context).join(" · ")}  \n${commentBodyText(comment)}`;
      let block = depth
        ? own.split("\n").map((line) => (line ? `${prefix}${line}` : prefix.trimEnd())).join("\n")
        : own;
      const children = Array.isArray(comment?.childComments) ? comment.childComments : [];
      if (children.length) {
        const separator = depth ? `\n${prefix.trimEnd()}\n` : "\n\n";
        block += separator + children
          .map((child) => renderQuoteComment(child, depth + 1))
          .join(separator);
      }
      return block;
    }

    // 04｜Callout 回复组：一级评论保留普通段落，其下全部回复收进一个引用 Callout 卡片。
    function renderCalloutComment(comment, index) {
      const root = `${commentMetaParts(comment, 0, { index }).join(" · ")}  \n${commentBodyText(comment)}`;
      const replies = [];
      function visit(parent, depth) {
        for (const child of Array.isArray(parent?.childComments) ? parent.childComments : []) {
          replies.push({ comment: child, depth, parent });
          visit(child, depth + 1);
        }
      }
      visit(comment, 1);
      if (!replies.length) return root;
      const lines = [`> [!quote] 回复 ${replies.length} 条`];
      replies.forEach(({ comment: reply, depth, parent }, replyIndex) => {
        if (replyIndex > 0) lines.push(">");
        const author = escapeMarkdownInline(compactMetaText(reply?.author) || "匿名用户");
        const parentAuthor = escapeMarkdownInline(compactMetaText(parent?.author) || "匿名用户");
        const parts = [`${"↳".repeat(depth)} ${author}${depth > 1 ? ` 回复 ${parentAuthor}` : ""}`, ...commentStatsParts(reply)];
        lines.push(`> ${parts.join(" · ")}  `);
        for (const line of commentBodyText(reply).split("\n")) lines.push(line ? `> ${line}` : ">");
      });
      return `${root}\n\n${lines.join("\n")}`;
    }

    function renderCommentsByStyle(comments, style) {
      switch (normalizeCommentStyle(style)) {
        case "indent":
          return comments.map((comment, index) => renderMinimalCommentNode(comment, 0, { index })).join("\n\n");
        case "flat":
          return comments.map((comment, index) => renderFlatThread(comment, index)).join("\n\n---\n\n");
        case "quote":
          return comments.map((comment, index) => renderQuoteComment(comment, 0, { index })).join("\n\n");
        case "callout":
          return comments.map((comment, index) => renderCalloutComment(comment, index)).join("\n\n");
        default:
          return comments
            .map((comment, index) => renderCommentNode(comment, 0, { index, number: index + 1 }))
            .join("\n\n");
      }
    }

    const lines = [`# ${escapeMarkdownInline(post.title || "心声帖子导出")}`, ""];
    const headerPrimary = [
      compactMetaText(post.author) ? `**作者：** ${escapeMarkdownInline(compactMetaText(post.author))}` : "",
      compactMetaText(post.publishTime) ? `**发布时间：** ${compactMetaText(post.publishTime)}` : "",
    ].filter(Boolean).join(" · ");
    const headerLink = post.url ? `[原文链接](${String(post.url).replace(/\)/g, "%29")})` : "";
    const headerStats = [
      ["阅读", post.browseCount],
      ["点赞", post.likeCount || post.topicActions?.like],
      ["点踩", post.dislikeCount || post.topicActions?.dislike],
      ["评论", post.commentCount],
      ["导出时间", new Date().toLocaleString()],
    ].filter(([, value]) => value !== "" && value != null)
      .map(([label, value]) => `**${label}：** ${compactMetaText(value)}`)
      .join(" · ");
    lines.push(...[headerPrimary, headerLink, headerStats].filter(Boolean), "", "## 正文", "");
    const structured = markdownStructuredFields(post.structuredFields);
    if (structured) lines.push(structured, "");
    lines.push(offlineHtmlToMarkdown(post.contentHtml) || "（正文为空）", "");
    const postAttachments = markdownAttachments(post.attachments, options.mergeAttachments);
    if (postAttachments) lines.push(postAttachments, "");
    const activity = markdownActivity(post.activityRegistration);
    if (activity) lines.push(activity, "");
    const vote = markdownVote(post.vote);
    if (vote) lines.push(vote, "");
    lines.push("## 回帖", "");

    const comments = Array.isArray(data?.comments) ? data.comments : [];
    const commentStyle = normalizeCommentStyle(options.commentStyle);
    if (comments.length) {
      lines.push(renderCommentsByStyle(comments, commentStyle), "");
    }

    const markdown = `${lines.join("\n").replace(/\n{4,}/g, "\n\n\n").trim()}\n`;
    return {
      filename: `${safeBase}.md`,
      baseName: safeBase,
      postFolderName,
      commentStyle,
      markdown,
      mediaFiles: registry.files,
      emojiFiles: registry.emojiFiles,
      stats: { ...registry.stats },
    };
  }

  function defaultRandomHex(byteCount = 4) {
    const bytes = new Uint8Array(byteCount);
    if (globalScope?.crypto?.getRandomValues) globalScope.crypto.getRandomValues(bytes);
    else for (let index = 0; index < byteCount; index++) bytes[index] = Math.floor(Math.random() * 256);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  // 子目录名严格为“毫秒时间戳_8位随机十六进制 ID”，例如 1765867512345_3f9a7c2d。
  function buildPostFolderName(timestamp, randomId) {
    const ts = Number(timestamp);
    if (!Number.isSafeInteger(ts) || ts <= 0) throw new Error("帖子子目录的时间戳无效");
    const id = String(randomId || "").toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(id)) throw new Error("帖子子目录的随机 ID 必须为 8 位十六进制字符");
    return `${ts}_${id}`;
  }

  function isNotFoundError(error) {
    return error?.name === "NotFoundError";
  }

  async function directoryEntryExists(directory, name) {
    try {
      await directory.getDirectoryHandle(name);
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      if (error?.name === "TypeMismatchError") return true;
      throw error;
    }
  }

  async function createUniquePostFolderName(picDirectory, options = {}) {
    const timestamp = options.now == null ? Date.now() : Number(options.now);
    const randomHex = typeof options.randomHex === "function" ? options.randomHex : () => defaultRandomHex(4);
    for (let attempt = 0; attempt < 32; attempt++) {
      const name = buildPostFolderName(timestamp, randomHex(4));
      if (!picDirectory || !(await directoryEntryExists(picDirectory, name))) return name;
    }
    throw new Error("无法生成不重复的图片子目录名");
  }

  function layoutBlockedError(name, cause) {
    const wrapped = new Error(`保存根目录中的“${name}”已被同名文件占用，请移走该文件或更换保存目录`);
    wrapped.code = "LAYOUT_PATH_BLOCKED";
    wrapped.cause = cause;
    return wrapped;
  }

  async function getOrCreateLayoutDirectory(rootHandle, name) {
    if (!rootHandle || typeof rootHandle.getDirectoryHandle !== "function") {
      throw new TypeError("没有可写入的保存根目录");
    }
    try {
      return await rootHandle.getDirectoryHandle(name, { create: true });
    } catch (error) {
      if (error?.name === "TypeMismatchError") throw layoutBlockedError(name, error);
      throw error;
    }
  }

  async function getOptionalLayoutDirectory(rootHandle, name) {
    if (!rootHandle || typeof rootHandle.getDirectoryHandle !== "function") {
      throw new TypeError("没有可写入的保存根目录");
    }
    try {
      return await rootHandle.getDirectoryHandle(name);
    } catch (error) {
      if (isNotFoundError(error)) return null;
      if (error?.name === "TypeMismatchError") throw layoutBlockedError(name, error);
      throw error;
    }
  }

  async function resolveUniqueMarkdownFilename(mdDirectory, desiredFilename) {
    const safe = String(desiredFilename || "").trim() || "心声帖子.md";
    const stem = safe.toLowerCase().endsWith(".md") ? safe.slice(0, -3) : safe;
    const extension = ".md";
    for (let index = 1; index < 10000; index++) {
      const candidate = index === 1 ? `${stem}${extension}` : `${stem} (${index})${extension}`;
      try {
        await mdDirectory.getFileHandle(candidate);
      } catch (error) {
        if (isNotFoundError(error)) return candidate;
        if (error?.name === "TypeMismatchError") continue;
        throw error;
      }
    }
    throw new Error("同名 Markdown 文件过多，无法生成新文件名");
  }

  async function prepareMarkdownExportTarget(rootHandle, options = {}) {
    const names = normalizeDirectoryNames(options.directoryNames || {});
    const mdDirectory = await getOrCreateLayoutDirectory(rootHandle, names.md);
    // 图片目录只在确实需要落盘图片时才创建，这里仅检查它是否已经存在或是被同名文件占用。
    const picDirectory = await getOptionalLayoutDirectory(rootHandle, names.pic);
    // 表情目录也是按需创建；这里只读取已有目录并提前发现同名文件冲突。
    const emojiDirectory = await getOptionalLayoutDirectory(rootHandle, names.emoji);
    const desiredName = buildMarkdownFilename(options.baseName || "心声帖子");
    const mdFilename = await resolveUniqueMarkdownFilename(mdDirectory, desiredName);
    const postFolderName = await createUniquePostFolderName(picDirectory, options);
    return { rootHandle, directoryNames: names, mdDirectory, picDirectory, emojiDirectory, mdFilename, postFolderName };
  }

  function toWritableBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (typeof ArrayBuffer !== "undefined" && value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (Array.isArray(value)) return Uint8Array.from(value);
    throw new TypeError("图片内容必须是字节数组");
  }

  async function writeFileViaHandle(directory, name, data, onFileOpened) {
    const fileHandle = await directory.getFileHandle(name, { create: true });
    if (typeof onFileOpened === "function") onFileOpened();
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(data);
      await writable.close();
    } catch (error) {
      try { await writable.abort(); } catch (_) {}
      throw error;
    }
    return fileHandle;
  }

  // 写入顺序：先图片，后 Markdown。任何一步失败都会尽量回滚本次写入，
  // 避免留下引用不存在图片的 .md，或留下半套资源。
  async function writeMarkdownExport(target, payload = {}) {
    if (!target?.mdDirectory) throw new TypeError("导出目标尚未准备好");
    const names = normalizeDirectoryNames(target.directoryNames || {});
    const mdFilename = String(target.mdFilename || "");
    if (!mdFilename || /[\\/]/.test(mdFilename)) throw new Error("Markdown 文件名不合法");
    const postFolderName = assertPostFolderName(target.postFolderName);
    if (typeof payload.markdown !== "string") throw new TypeError("Markdown 内容必须是字符串");
    const mediaFiles = payload.mediaFiles || {};
    const fileNames = Object.keys(mediaFiles).map(assertSafeAssetName);
    const emojiFiles = payload.emojiFiles || {};
    const emojiFileNames = Object.keys(emojiFiles).map(assertSafeAssetName);

    let postDirectory = null;
    let picDirectory = target.picDirectory || null;
    let picRootCreated = false;
    let emojiDirectory = target.emojiDirectory || null;
    let emojiRootCreated = false;
    let mdFileCreated = false;
    const writtenImages = [];
    const writtenEmojiFiles = [];
    try {
      // 没有普通图片时不接触图片目录，更不为该帖创建空子目录。
      if (fileNames.length) {
        if (!picDirectory) {
          picDirectory = await getOrCreateLayoutDirectory(target.rootHandle, names.pic);
          picRootCreated = true;
        }
        postDirectory = await picDirectory.getDirectoryHandle(postFolderName, { create: true });
        for (const fileName of fileNames) {
          // 文件句柄一旦创建就记入回滚清单：即使第一段写入失败，空文件也要被清掉，
          // 否则帖子子目录会因残留的失败文件而无法删除。
          await writeFileViaHandle(postDirectory, fileName, toWritableBytes(mediaFiles[fileName]), () => writtenImages.push(fileName));
        }
      }
      // 表情统一写入根目录的表情目录。按内容指纹命名：
      // 同一导出内已去重；跨帖子若文件已存在则直接复用，不覆盖也不重复写入。
      if (emojiFileNames.length) {
        if (!emojiDirectory) {
          emojiDirectory = await getOrCreateLayoutDirectory(target.rootHandle, names.emoji);
          emojiRootCreated = true;
        }
        for (const fileName of emojiFileNames) {
          let alreadyExists = false;
          try {
            await emojiDirectory.getFileHandle(fileName);
            alreadyExists = true;
          } catch (lookupError) {
            if (!isNotFoundError(lookupError)) throw lookupError;
          }
          if (alreadyExists) continue;
          await writeFileViaHandle(emojiDirectory, fileName, toWritableBytes(emojiFiles[fileName]), () => writtenEmojiFiles.push(fileName));
        }
      }
      const fileHandle = await target.mdDirectory.getFileHandle(mdFilename, { create: true });
      mdFileCreated = true;
      const writable = await fileHandle.createWritable();
      try {
        await writable.write(payload.markdown);
        await writable.close();
      } catch (error) {
        try { await writable.abort(); } catch (_) {}
        throw error;
      }
    } catch (error) {
      const cleanupErrors = [];
      if (mdFileCreated) {
        try { await target.mdDirectory.removeEntry(mdFilename); } catch (cleanupError) {
          if (!isNotFoundError(cleanupError)) cleanupErrors.push(cleanupError);
        }
      }
      if (postDirectory) {
        let allImagesRemoved = true;
        for (const fileName of writtenImages) {
          try { await postDirectory.removeEntry(fileName); } catch (cleanupError) {
            if (!isNotFoundError(cleanupError)) {
              cleanupErrors.push(cleanupError);
              allImagesRemoved = false;
            }
          }
        }
        if (allImagesRemoved) {
          let postFolderRemoved = false;
          try {
            await picDirectory.removeEntry(postFolderName);
            postFolderRemoved = true;
          } catch (cleanupError) {
            if (!isNotFoundError(cleanupError)) cleanupErrors.push(cleanupError);
          }
          // 若 pic/ 是本次才创建的，并且回滚后已为空，则一并移除，避免留下空文件夹。
          if (postFolderRemoved && picRootCreated) {
            try { await target.rootHandle.removeEntry(names.pic); } catch (cleanupError) {
              if (!isNotFoundError(cleanupError)) cleanupErrors.push(cleanupError);
            }
          }
        }
      }
      // 如果 pic/ 是本次才创建的，但帖子子目录都还没建立成功，也一并回滚空的 pic/。
      if (!postDirectory && picRootCreated) {
        try { await target.rootHandle.removeEntry(names.pic); } catch (cleanupError) {
          if (!isNotFoundError(cleanupError)) cleanupErrors.push(cleanupError);
        }
      }
      let allEmojiRemoved = true;
      for (const fileName of writtenEmojiFiles) {
        try { await emojiDirectory.removeEntry(fileName); } catch (cleanupError) {
          if (!isNotFoundError(cleanupError)) {
            cleanupErrors.push(cleanupError);
            allEmojiRemoved = false;
          }
        }
      }
      // 只清理本次新建的表情文件；已存在的共用表情文件永远不在回滚范围内。
      if (allEmojiRemoved && emojiRootCreated) {
        try { await target.rootHandle.removeEntry(names.emoji); } catch (cleanupError) {
          if (!isNotFoundError(cleanupError)) cleanupErrors.push(cleanupError);
        }
      }
      if (error && typeof error === "object") error.cleanupErrors = cleanupErrors;
      throw error;
    }

    const createdPic = Boolean(postDirectory && fileNames.length);
    return {
      mdFilename,
      postFolderName: createdPic ? postFolderName : "",
      directoryNames: names,
      mdPath: `${names.md}/${mdFilename}`,
      picPath: createdPic ? `${names.pic}/${postFolderName}` : "",
      imageFiles: writtenImages.slice(),
      imageCount: writtenImages.length,
      emojiPath: emojiFileNames.length ? names.emoji : "",
      emojiFiles: emojiFileNames.slice(),
      newEmojiFiles: writtenEmojiFiles.slice(),
      emojiCount: emojiFileNames.length,
    };
  }

  const api = Object.freeze({
    DEFAULT_DIRECTORY_NAMES,
    COMMENT_STYLES,
    normalizeCommentStyle,
    normalizeDirectoryName,
    normalizeDirectoryNames,
    parseDataUrl,
    extensionForMime,
    createMarkdownMediaRegistry,
    registerMarkdownImage,
    registerMarkdownEmoji,
    buildMarkdown,
    sanitizeMarkdownBaseName,
    buildMarkdownFilename,
    buildPostFolderName,
    createUniquePostFolderName,
    resolveUniqueMarkdownFilename,
    prepareMarkdownExportTarget,
    writeMarkdownExport,
  });

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (globalScope) globalScope.XinshengMarkdownExport = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
