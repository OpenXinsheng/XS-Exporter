(() => {
  "use strict";

  const EXT_ID = "xs-post-exporter";
  const MarkdownExport = globalThis.XinshengMarkdownExport;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const $ = (selector, root = document) => {
    try {
      if (!root || !root.querySelector) return null;
      return root.querySelector(selector);
    } catch (e) {
      console.warn(`[${EXT_ID}] querySelector failed`, selector, e);
      return null;
    }
  };
  const $$ = (selector, root = document) => {
    try {
      if (!root || !root.querySelectorAll) return [];
      return Array.from(root.querySelectorAll(selector));
    } catch (e) {
      console.warn(`[${EXT_ID}] querySelectorAll failed`, selector, e);
      return [];
    }
  };

  let exporting = false;
  const SETTINGS_SCHEMA_VERSION = 5;
  const DEFAULT_DIRECTORY_NAMES = Object.freeze({ md: "md", pic: "pic", emoji: "emoji" });
  const DEFAULT_EXPORT_OPTIONS = Object.freeze({
    filenamePattern: "$title",
    directoryNames: DEFAULT_DIRECTORY_NAMES,
    useSelectedDirectory: false,
    selectedDirectoryName: "",
    directoryStorageMode: "",
  });
  // 旧版弹窗/主题相关设置已废弃；升级时只清理这些遗留键，保留文件名模板。
  const LEGACY_SETTING_KEYS = ["exportMode", "exportFormat", "exportVideo", "downloadAttachments", "themeColor", "appearance", "videoMaxSizeMB"];

  // 固定目录改由心声帖子页自身持有。内容脚本使用 Web Storage API 时属于
  // 宿主页面 origin，因此同一心声域名下的不同帖子可以共用这个目录句柄；
  // 授权与实际写入也发生在同一页面上下文，不再依赖扩展设置页的临时权限。
  const PAGE_DIRECTORY_DB_NAME = "xinsheng-post-exporter";
  const PAGE_DIRECTORY_DB_VERSION = 1;
  const PAGE_DIRECTORY_STORE = "handles";
  const PAGE_DIRECTORY_KEY = "exportDirectory";

  function openPageDirectoryDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(PAGE_DIRECTORY_DB_NAME, PAGE_DIRECTORY_DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(PAGE_DIRECTORY_STORE)) request.result.createObjectStore(PAGE_DIRECTORY_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("无法打开帖子页目录配置"));
    });
  }

  async function readPageDirectoryHandle() {
    const db = await openPageDirectoryDb();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction(PAGE_DIRECTORY_STORE, "readonly").objectStore(PAGE_DIRECTORY_STORE).get(PAGE_DIRECTORY_KEY);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("无法读取帖子页目录配置"));
      });
    } finally {
      db.close();
    }
  }

  async function writePageDirectoryHandle(handle) {
    const db = await openPageDirectoryDb();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(PAGE_DIRECTORY_STORE, "readwrite");
        transaction.objectStore(PAGE_DIRECTORY_STORE).put(handle, PAGE_DIRECTORY_KEY);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("无法保存帖子页目录配置"));
      });
    } finally {
      db.close();
    }
  }
  function savePageDirectoryFlags(useSelectedDirectory, name = "") {
    return new Promise((resolve, reject) => {
      if (typeof chrome === "undefined" || !chrome.storage?.local) return resolve();
      chrome.storage.local.set({
        useSelectedDirectory: Boolean(useSelectedDirectory),
        selectedDirectoryName: useSelectedDirectory ? String(name || "") : "",
        directoryStorageMode: useSelectedDirectory ? "page" : "",
      }, () => {
        if (chrome.runtime?.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    });
  }

  async function getPageDirectoryStatus() {
    const handle = await readPageDirectoryHandle();
    if (!handle) return { selected: false, name: "", permission: "none", handle: null };
    let permission = "prompt";
    try { permission = await handle.queryPermission({ mode: "readwrite" }); } catch (_) {}
    return { selected: true, name: handle.name || "", permission, handle };
  }

  async function chooseOrAuthorizePageDirectory() {
    if (!("showDirectoryPicker" in window)) throw new Error("当前浏览器不支持选择固定目录，请使用新版 Chrome。");
    const previous = await readPageDirectoryHandle().catch(() => null);
    if (previous) {
      let permission = await previous.queryPermission({ mode: "readwrite" });
      if (permission !== "granted") {
        permission = await previous.requestPermission({ mode: "readwrite" });
        if (permission === "granted") {
          await savePageDirectoryFlags(true, previous.name || "");
          return { selected: true, name: previous.name || "", permission, handle: previous, reauthorized: true };
        }
      }
    }
    const handle = await window.showDirectoryPicker({
      id: "xinsheng-export-directory",
      mode: "readwrite",
      startIn: previous || "downloads",
    });
    let permission = await handle.queryPermission({ mode: "readwrite" });
    if (permission !== "granted") permission = await handle.requestPermission({ mode: "readwrite" });
    if (permission !== "granted") throw new Error("未获得目录写入权限");
    await writePageDirectoryHandle(handle);
    await savePageDirectoryFlags(true, handle.name || "");
    return { selected: true, name: handle.name || "", permission, handle, reauthorized: false };
  }
  function normalizeStoredDirectoryNames(value) {
    try {
      if (!MarkdownExport) throw new Error("core unavailable");
      return MarkdownExport.normalizeDirectoryNames(value || {});
    } catch (_) {
      return { ...DEFAULT_DIRECTORY_NAMES };
    }
  }

  async function getExportOptions() {
    try {
      const [result, localResult] = await Promise.all([new Promise((resolve) => {
        if (typeof chrome === "undefined" || !chrome.storage?.sync) return resolve({});
        chrome.storage.sync.get({ filenamePattern: "$title", directoryNames: { ...DEFAULT_DIRECTORY_NAMES }, settingsSchemaVersion: 0 }, (items) => {
          if (chrome.runtime?.lastError) return resolve({});
          resolve(items || {});
        });
      }), new Promise((resolve) => {
        if (typeof chrome === "undefined" || !chrome.storage?.local) return resolve({});
        chrome.storage.local.get({ useSelectedDirectory: false, selectedDirectoryName: "", directoryStorageMode: "" }, (items) => {
          if (chrome.runtime?.lastError) return resolve({});
          resolve(items || {});
        });
      })]);
      const values = { ...(result || {}) };
      const directoryNames = normalizeStoredDirectoryNames(values.directoryNames);
      const filenamePattern = typeof values.filenamePattern === "string" && values.filenamePattern.trim()
        ? values.filenamePattern
        : DEFAULT_EXPORT_OPTIONS.filenamePattern;
      if (Number(values.settingsSchemaVersion || 0) < SETTINGS_SCHEMA_VERSION && typeof chrome !== "undefined" && chrome.storage?.sync) {
        chrome.storage.sync.set({
          filenamePattern,
          directoryNames,
          settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
        }, () => {
          void chrome.runtime?.lastError;
          if (typeof chrome.storage.sync.remove === "function") chrome.storage.sync.remove(LEGACY_SETTING_KEYS, () => void chrome.runtime?.lastError);
        });
      }
      const merged = { ...DEFAULT_EXPORT_OPTIONS, filenamePattern, directoryNames, ...(localResult || {}) };
      merged.useSelectedDirectory = merged.useSelectedDirectory === true;
      delete merged.settingsSchemaVersion;
      return merged;
    } catch (_) {
      return { ...DEFAULT_EXPORT_OPTIONS, directoryNames: { ...DEFAULT_DIRECTORY_NAMES } };
    }
  }

  function log(msg) { console.log(`[${EXT_ID}] ${msg}`); }

  // ─── 下载按钮的环形进度与完成动画 ──────────────────────────────────────────
  // 进度只画在按钮自己的外圈上，不再创建步骤进度小窗。
  const STEP_RANGES = Object.freeze({
    parse: [2, 12],
    comments: [12, 55],
    images: [55, 88],
    generate: [88, 100],
  });
  const RING_RADIUS = 26;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
  let activeProgress = { stage: "", percent: 0 };
  let buttonResetTimer = 0;
  let noticeTimer = 0;
  const stepImgProgress = { done: 0, total: 0, seen: new Set() };

  function getExporterRoot() {
    return document.getElementById(`${EXT_ID}-root`);
  }

  function writeRingProgress(percent) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    activeProgress.percent = clamped;
    const root = getExporterRoot();
    if (!root) return;
    root.style.setProperty("--xs-ring-offset", String(RING_CIRCUMFERENCE * (1 - clamped / 100)));
    root.dataset.progress = String(Math.round(clamped));
    if (root.dataset.state === "exporting") updateExportAria(clamped);
  }

  function stagePercent(stage, localPercent) {
    const range = STEP_RANGES[stage];
    if (!range) return activeProgress.percent;
    const local = Math.max(0, Math.min(100, Number(localPercent) || 0));
    return range[0] + ((range[1] - range[0]) * local) / 100;
  }

  function setStepRunning(id, _detail = "", pct = 0) {
    if (!STEP_RANGES[id]) return;
    activeProgress.stage = id;
    writeRingProgress(Math.max(activeProgress.percent, stagePercent(id, pct)));
  }

  function setStepDone(id, _status = "完成") {
    if (!STEP_RANGES[id]) return;
    activeProgress.stage = id;
    writeRingProgress(Math.max(activeProgress.percent, STEP_RANGES[id][1]));
  }

  function setStepProgress(id, _detail, pct = -1) {
    if (!STEP_RANGES[id] || pct < 0) return;
    activeProgress.stage = id;
    writeRingProgress(Math.max(activeProgress.percent, stagePercent(id, pct)));
  }

  function initImgProgress(total) {
    stepImgProgress.done = 0;
    stepImgProgress.total = Math.max(1, total);
    stepImgProgress.seen = new Set();
  }

  function tickImgProgress(url) {
    if (!url || stepImgProgress.seen.has(url)) return;
    stepImgProgress.seen.add(url);
    stepImgProgress.done += 1;
    setStepProgress("images", `${stepImgProgress.done} / ${stepImgProgress.total} 张`, (stepImgProgress.done / stepImgProgress.total) * 100);
  }

  function clearExporterTimers() {
    if (buttonResetTimer) window.clearTimeout(buttonResetTimer);
    buttonResetTimer = 0;
  }

  function setButtonTitle(title) {
    const button = getExporterRoot()?.querySelector('[data-role="export"]');
    if (!button) return;
    button.title = title;
    button.setAttribute("aria-label", title);
  }

  function beginExportAnimation() {
    clearExporterTimers();
    hideExporterNotice();
    activeProgress = { stage: "", percent: 0 };
    const root = getExporterRoot();
    if (!root) return;
    root.style.setProperty("--xs-ring-circumference", String(RING_CIRCUMFERENCE));
    root.style.setProperty("--xs-ring-offset", String(RING_CIRCUMFERENCE));
    root.dataset.state = "exporting";
    root.dataset.progress = "0";
    root.setAttribute("aria-busy", "true");
    const button = root.querySelector('[data-role="export"]');
    if (button) {
      button.disabled = true;
      button.title = "正在导出…";
      button.setAttribute("aria-label", "正在导出，0%");
    }
  }

  function updateExportAria(percent) {
    const button = getExporterRoot()?.querySelector('[data-role="export"]');
    if (!button) return;
    const rounded = Math.round(percent);
    button.title = `正在导出 ${rounded}%`;
    button.setAttribute("aria-label", `正在导出，${rounded}%`);
  }

  function finishExportAnimation(outcome, notice = "") {
    clearExporterTimers();
    const root = getExporterRoot();
    if (!root) return;
    root.style.setProperty("--xs-ring-offset", "0");
    root.dataset.progress = outcome === "success" ? "100" : String(Math.round(activeProgress.percent));
    root.dataset.state = outcome;
    root.removeAttribute("aria-busy");
    const button = root.querySelector('[data-role="export"]');
    if (button) button.disabled = false;
    if (outcome === "success") {
      root.dataset.progress = "100";
      setButtonTitle("导出完成");
    } else {
      setButtonTitle("导出失败");
    }
    if (notice) showExporterNotice(notice, { error: outcome === "error", timeout: outcome === "error" ? 6500 : 8000 });
    buttonResetTimer = window.setTimeout(() => {
      const current = getExporterRoot();
      if (!current || current.dataset.state === "exporting") return;
      current.dataset.state = "idle";
      current.dataset.progress = "0";
      current.style.setProperty("--xs-ring-offset", String(RING_CIRCUMFERENCE));
      activeProgress = { stage: "", percent: 0 };
      setButtonTitle("导出 Markdown");
    }, outcome === "success" ? 2000 : 2400);
  }

  function hideExporterNotice() {
    if (noticeTimer) window.clearTimeout(noticeTimer);
    noticeTimer = 0;
    const notice = document.getElementById(`${EXT_ID}-notice`);
    if (!notice) return;
    notice.hidden = true;
    notice.textContent = "";
    notice.classList.remove("is-error", "is-visible");
  }

  function showExporterNotice(text, { error = false, timeout = 6000 } = {}) {
    const notice = document.getElementById(`${EXT_ID}-notice`);
    if (!notice || !text) return;
    if (noticeTimer) window.clearTimeout(noticeTimer);
    notice.textContent = String(text);
    notice.hidden = false;
    notice.classList.toggle("is-error", Boolean(error));
    notice.classList.add("is-visible");
    notice.setAttribute("role", error ? "alert" : "status");
    noticeTimer = window.setTimeout(() => {
      notice.classList.remove("is-visible");
      window.setTimeout(() => {
        if (!notice.classList.contains("is-visible")) notice.hidden = true;
      }, 220);
    }, timeout);
  }

  function normalizeText(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function sanitizeFileName(name) {
    const base = normalizeText(name || "心声帖子") || "心声帖子";
    return base
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/[\u0000-\u001f]/g, "")
      .slice(0, 90);
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function decodeHtmlEntities(text) {
    return String(text || "")
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"')
      .replace(/&#039;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .trim();
  }

  function extractFirstXinshengImageUrlFromHtml(html) {
    const text = decodeHtmlEntities(html || "");
    const match = text.match(/https?:\/\/xinsheng-image\.huawei\.com\/[^\s"'<>\)]+/i);
    return match ? absoluteUrl(match[0]) : "";
  }

  function absoluteUrl(url) {
    if (!url) return "";
    try {
      return new URL(url, location.href).href;
    } catch (_) {
      return url;
    }
  }

  function extractMaskIdFromUrl(url) {
    const raw = String(url || "");
    if (!raw) return "";
    const match = raw.match(/[?&#]maskId=([^&#]+)/i);
    if (!match) return "";
    try {
      return normalizeText(decodeURIComponent(match[1]));
    } catch (_) {
      return normalizeText(match[1]);
    }
  }


  // ─── API 数据层（v1.53）──────────────────────────────────────────────────
  // main.ts 中使用的接口均位于当前心声域名下。可由 API 获得的正文、评论、
  // 楼中楼、图片、表情和视频元数据优先走 API；API 不提供的徽章、用户积分、
  // 帖子状态、投票页面状态等仍从当前页面 DOM 读取。
  const XS_TOKEN_KEY = "TOKENKEYCONST";

  function getPostUuid() {
    const hash = location.hash.startsWith("#") ? location.hash.slice(1) : location.hash;
    const queryStart = hash.indexOf("?");
    const hashParams = new URLSearchParams(queryStart >= 0 ? hash.slice(queryStart + 1) : "");
    const searchParams = new URLSearchParams(location.search || "");
    return hashParams.get("uuid") || searchParams.get("uuid") ||
      (location.href.match(/[?&#]uuid=([^&#]+)/i) || [])[1] ||
      (location.pathname.match(/\/(?:detail|question|topic|blog)\/([^/?#]+)/i) || [])[1] || "";
  }

  function getApiToken() {
    try {
      return sessionStorage.getItem(XS_TOKEN_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function buildApiHeaders() {
    return {
      "content-type": "application/json",
      "xs-xsrf-token": getApiToken(),
    };
  }

  async function fetchApiPayload(url, init = {}) {
    const response = await fetch(url, {
      mode: "cors",
      credentials: "include",
      cache: "no-store",
      ...init,
      headers: { ...buildApiHeaders(), ...(init.headers || {}) },
    });
    if (!response.ok) throw new Error(`API 请求失败：HTTP ${response.status}`);
    const payload = await response.json();
    if (String(payload?.status ?? "") !== "0" || !payload?.data) {
      throw new Error(payload?.message || "API 返回数据为空");
    }
    return payload.data;
  }

  async function fetchPostDetailApi() {
    const uuid = getPostUuid();
    if (!uuid) throw new Error("未找到帖子 uuid");
    return fetchApiPayload(
      new URL(`/xsapi/user/posts/${encodeURIComponent(uuid)}`, location.origin).toString(),
      { method: "GET", body: null }
    );
  }

  async function fetchCommentsPageApi(curPage, pageSize = 50) {
    const uuid = getPostUuid();
    if (!uuid) throw new Error("未找到帖子 uuid");
    return fetchApiPayload(
      new URL(`/xsapi/user/v1/posts/${encodeURIComponent(uuid)}/comments/list`, location.origin).toString(),
      {
        method: "POST",
        body: JSON.stringify({
          uuid,
          pageParam: { curPage, pageSize },
          sortBy: 0,
          maskIds: [],
        }),
      }
    );
  }

  async function fetchCommentRepliesPageApi(commentId, curPage, pageSize = 50) {
    const uuid = getPostUuid();
    if (!uuid) throw new Error("未找到帖子 uuid");
    if (!commentId) return { page: { curPage, pageSize, totalRows: 0, totalPages: 1 }, list: [], emojiData: [] };
    return fetchApiPayload(
      new URL(`/xsapi/user/v1/posts/${encodeURIComponent(uuid)}/comments/${encodeURIComponent(commentId)}/reply/list`, location.origin).toString(),
      { method: "POST", body: JSON.stringify({ curPage, pageSize }) }
    );
  }

  function mergeEmojiData(target, items) {
    for (const item of items || []) {
      if (!item?.url) continue;
      const value = { ...item, url: absoluteUrl(item.url) };
      if (item.id != null && String(item.id)) target.set(String(item.id), value);
      if (item.code != null && String(item.code)) target.set(String(item.code), value);
    }
  }

  function apiTimestampMs(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return NaN;
    return n < 1e12 ? n * 1000 : n;
  }

  function formatApiTimestamp(value) {
    const ms = apiTimestampMs(value);
    if (!Number.isFinite(ms)) return "";
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function getApiFieldRaw(fields, fieldType, fallbackName = "") {
    const item = (fields || []).find((field) => {
      const type = normalizeText(field?.fieldType);
      const name = normalizeText(field?.fieldName || field?.name);
      return type === fieldType || (fallbackName && name === fallbackName);
    });
    const value = item?.fieldValue ?? item?.value ?? "";
    return typeof value === "string" ? value : String(value || "");
  }

  function getApiFieldText(fields, fieldType, fallbackName = "") {
    return normalizeText(getApiFieldRaw(fields, fieldType, fallbackName));
  }

  function extractApiPostTitle(data) {
    return normalizeText(data?.title) || getApiFieldText(data?.fields, "TITLE_HASHTAG", "标题");
  }

  function extractApiPostContent(data) {
    const candidates = [
      getApiFieldRaw(data?.fields, "CONTENT", "内容"),
      data?.content,
      data?.text,
      data?.description,
      data?.detail,
      data?.postContent,
    ];
    return candidates.find((value) => typeof value === "string" && value.trim()) || "";
  }

  function getApiImageId(value) {
    if (!value) return "";
    const clean = String(value).split("?")[0].split("#")[0];
    return clean.split("/").pop()?.split(".")[0] || "";
  }

  function getApiImageMap(images) {
    const map = new Map();
    for (const image of images || []) {
      const ids = [image?.id, getApiImageId(image?.url), getApiImageId(image?.originalUrl), getApiImageId(image?.downloadUrl)];
      for (const id of ids) if (id != null && String(id)) map.set(String(id), image);
    }
    return map;
  }

  function getApiVideoMap(videos) {
    const map = new Map();
    for (const video of videos || []) if (video?.id != null && String(video.id)) map.set(String(video.id), video);
    return map;
  }

  function getApiImageUrl(image) {
    return absoluteUrl(image?.originalUrl || image?.downloadUrl || image?.url || "");
  }

  function getApiVideoPoster(video, imageMap = new Map()) {
    const byCover = video?.coverId != null ? imageMap.get(String(video.coverId)) : null;
    return absoluteUrl(video?.imgUrl || getApiImageUrl(byCover) || "");
  }

  function buildApiVideoExportHtml(video, imageMap = new Map()) {
    if (!video) return "";
    const poster = getApiVideoPoster(video, imageMap);
    const title = normalizeText(video.fileName) || "这里有一个视频";
    const intro = normalizeText(video.introduction);
    // 只导出 Markdown 与图片：视频只保留标题、简介和封面，不携带任何完整视频下载地址。
    return `<div class="xs-exported-video" data-xs-video-card="true" data-xs-api-video="true" data-xs-video-id="${escapeHtml(video.id || "")}">
      <div class="xs-video-title">${escapeHtml(title)}</div>
      ${poster ? `<div class="xs-video-poster"><img src="${escapeHtml(poster)}" data-original-src="${escapeHtml(poster)}" alt="视频封面"></div>` : ""}
      ${intro ? `<div class="xs-video-intro">${escapeHtml(intro)}</div>` : ""}
    </div>`;
  }

  function sanitizeApiContentHtml(html) {
    const box = document.createElement("div");
    box.innerHTML = String(html || "");
    box.querySelectorAll("script, style, noscript, iframe, object, embed").forEach((el) => el.remove());
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_ELEMENT);
    const elements = [];
    while (walker.nextNode()) elements.push(walker.currentNode);
    for (const el of elements) {
      for (const attr of Array.from(el.attributes || [])) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on") || name.startsWith("data-v-") || name === "data-sensors-click" || name.startsWith("data-darkreader")) {
          el.removeAttribute(attr.name);
        }
      }
      if (el.tagName === "A") {
        const href = el.getAttribute("href");
        if (href) el.setAttribute("href", absoluteUrl(href));
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noreferrer noopener");
      }
      if (el.tagName === "IMG") {
        const src = absoluteUrl(el.getAttribute("src") || el.getAttribute("data-src") || el.getAttribute("data-original-src") || "");
        if (src) {
          el.setAttribute("src", src);
          el.setAttribute("data-original-src", src);
        }
        el.setAttribute("loading", "lazy");
        el.setAttribute("decoding", "async");
        const isEmoji = el.getAttribute("data-class") === "editor-emoji-insert" || el.hasAttribute("data-emoji-type");
        if (isEmoji) {
          const large = String(el.getAttribute("data-emoji-type") || "") === "0";
          el.setAttribute("style", `${el.getAttribute("style") || ""};display:inline-block!important;width:${large ? 150 : 18}px!important;height:${large ? 150 : 18}px!important;max-width:${large ? 150 : 18}px!important;vertical-align:${large ? "middle" : "-3px"};object-fit:contain;border-radius:0!important;`);
        } else {
          el.setAttribute("style", `${el.getAttribute("style") || ""};max-width:100%;height:auto;vertical-align:middle;object-fit:contain;`);
        }
      }
    }
    return box.innerHTML.trim();
  }

  function buildApiContentHtml(rawContent, images = [], videos = [], emojiMap = new Map(), appendUnused = true) {
    const imageMap = getApiImageMap(images);
    const videoMap = getApiVideoMap(videos);
    const usedImageIds = new Set();
    const usedVideoIds = new Set();
    const raw = String(rawContent || "");
    let content = /<\/?[a-z][\s\S]*>/i.test(raw) ? raw : escapeHtml(raw).replace(/\r?\n/g, "<br>");

    content = content.replace(/\[img::::([^:\]]+):::[\s\S]*?::\]/g, (_match, imageId) => {
      const id = String(imageId);
      const image = imageMap.get(id);
      if (!image) return "";
      usedImageIds.add(id);
      const url = getApiImageUrl(image);
      const alt = normalizeText(image.description) || "图片";
      return url ? `<img src="${escapeHtml(url)}" data-original-src="${escapeHtml(url)}" alt="${escapeHtml(alt)}">` : "";
    });

    // API 正文中的占位符同时存在两种格式：
    // [::::video::{123}::::] 与 [::::video::123::::]。必须在原位置替换，
    // 否则视频会被误判为未使用附件并追加到正文末尾。
    content = content.replace(/\[::::video::\{?([^{}:\]\s]+)\}?::::\]/g, (_match, videoId) => {
      const id = String(videoId);
      const video = videoMap.get(id);
      if (!video) return "";
      usedVideoIds.add(id);
      if (video.coverId != null) usedImageIds.add(String(video.coverId));
      return buildApiVideoExportHtml(video, imageMap);
    });

    content = content.replace(/\[at::::maskName=([^=]+)::::maskId=([^=]+)::::\]/g, (_match, name, maskId) => {
      const mentionName = normalizeText(name);
      const mentionMaskId = normalizeText(maskId);
      if (!mentionName) return "";
      const maskAttr = mentionMaskId ? ` data-mention-mask-id="${escapeHtml(mentionMaskId)}"` : "";
      return `<button type="button" class="xs-mention-link" data-mention-name="${escapeHtml(mentionName)}"${maskAttr} title="点击跳转到当前楼层内该用户最近一条消息">@${escapeHtml(mentionName)}</button>`;
    });
    content = content.replace(/\[emoji:([^\]]+)\]/g, (match, emojiId) => {
      const emoji = emojiMap.get(String(emojiId));
      if (!emoji?.url) return match;
      const type = emoji.type == null ? "" : String(emoji.type);
      return `<img src="${escapeHtml(absoluteUrl(emoji.url))}" data-original-src="${escapeHtml(absoluteUrl(emoji.url))}" data-class="editor-emoji-insert" data-emoji-type="${escapeHtml(type)}" alt="${escapeHtml(emoji.name || "emoji")}">`;
    });

    const extras = [];
    if (appendUnused) {
      for (const image of images || []) {
        const id = image?.id == null ? "" : String(image.id);
        if (id && usedImageIds.has(id)) continue;
        const url = getApiImageUrl(image);
        if (!url) continue;
        extras.push(`<img src="${escapeHtml(url)}" data-original-src="${escapeHtml(url)}" alt="${escapeHtml(normalizeText(image.description) || "附加图片")}">`);
      }
      for (const video of videos || []) {
        const id = video?.id == null ? "" : String(video.id);
        if (id && usedVideoIds.has(id)) continue;
        extras.push(buildApiVideoExportHtml(video, imageMap));
      }
    }
    if (extras.length) content += `<div class="xs-api-attachments">${extras.join("\n")}</div>`;
    return sanitizeApiContentHtml(content);
  }

  function parseApiVote(fields) {
    const field = (fields || []).find((item) => normalizeText(item?.fieldType) === "VOTE");
    if (!field) return null;
    try {
      const raw = JSON.parse(field.fieldValue || field.value || "{}");
      const votes = Array.isArray(raw.votes) ? raw.votes : [];
      if (!votes.length) return null;
      const items = votes.map((vote, index) => ({
        index: index + 1,
        num: `${index + 1}、`,
        title: normalizeText(vote.subject) || normalizeText(field.fieldName || field.name) || "投票题目",
        type: "",
        options: (vote.options || []).map((option, optionIndex) => ({
          index: optionIndex + 1,
          text: normalizeText(option.text),
          value: "",
          checked: Boolean(option.isChecked),
          percent: normalizeText(option.percentage),
          count: option.votesNumber == null ? "" : `${option.votesNumber}票${option.percentage ? ` (${option.percentage})` : ""}`,
        })).filter((option) => option.text),
      }));
      return {
        status: raw.isVoted ? "已投票" : "",
        titleStatus: "",
        voted: Boolean(raw.isVoted),
        deadline: "",
        personCount: "",
        items,
      };
    } catch (_) {
      return null;
    }
  }

  const EXCLUDED_STRUCTURED_FIELD_LABELS = new Set(["有效时间", "昵称", "附件", "设备"]);

  function isExcludedStructuredFieldLabel(label) {
    const normalized = normalizeText(label).replace(/[：:]\s*$/, "");
    return EXCLUDED_STRUCTURED_FIELD_LABELS.has(normalized);
  }

  function parseJsonObject(value) {
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
    if (typeof value !== "string" || !value.trim()) return null;
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function isActivityRegistrationPayload(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    return [
      "enroleLimitTime",
      "enroleLimitNumber",
      "enrolledNumber",
      "remainingNumber",
      "joinLimitNumber",
      "properties",
    ].some((key) => Object.prototype.hasOwnProperty.call(value, key));
  }

  function getApiActivityPayload(field) {
    const raw = field?.fieldValue ?? field?.value ?? "";
    const parsed = parseJsonObject(raw);
    return isActivityRegistrationPayload(parsed) ? parsed : null;
  }

  function isApiActivityField(field) {
    if (getApiActivityPayload(field)) return true;
    const type = normalizeText(field?.fieldType).toUpperCase();
    const label = normalizeText(field?.fieldName || field?.name);
    return /(?:ACTIVITY|ENROL|ENROLL|SIGN[_ -]?UP|REGISTRATION)/.test(type) && /报名|活动/.test(label);
  }

  function finiteNumberOrNull(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function formatActivityTimestamp(value) {
    const ms = apiTimestampMs(value);
    if (!Number.isFinite(ms)) return "";
    // 心声活动时间按中国标准时间展示，避免浏览器/无头环境时区不同导致相差 8 小时。
    const date = new Date(ms + 8 * 60 * 60 * 1000);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (number) => String(number).padStart(2, "0");
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  }

  function deriveActivityStatus(payload, deadlineMs) {
    const explicit = normalizeText(
      payload?.statusText || payload?.statusName || payload?.enroleStatusName || payload?.enrollStatusName || payload?.status
    );
    if (explicit && !/^\d+$/.test(explicit)) return explicit;
    if (Number.isFinite(deadlineMs) && deadlineMs > 0 && Date.now() >= deadlineMs) return "已结束";
    const limit = finiteNumberOrNull(payload?.enroleLimitNumber ?? payload?.enrollLimitNumber);
    const enrolled = finiteNumberOrNull(payload?.enrolledNumber);
    const remaining = finiteNumberOrNull(payload?.remainingNumber);
    if ((limit != null && enrolled != null && limit > 0 && enrolled >= limit) || remaining === 0) return "名额已满";
    return "报名中";
  }

  function parseApiActivityRegistration(fields) {
    for (const field of fields || []) {
      const payload = getApiActivityPayload(field);
      if (!payload) continue;
      const rawDeadline = payload.enroleLimitTime ?? payload.enrollLimitTime ?? payload.deadline ?? "";
      const deadlineMs = apiTimestampMs(rawDeadline);
      const deadline = Number.isFinite(deadlineMs)
        ? formatActivityTimestamp(deadlineMs)
        : normalizeText(typeof rawDeadline === "string" ? rawDeadline : "");
      return {
        id: payload.id == null ? "" : String(payload.id),
        status: deriveActivityStatus(payload, deadlineMs),
        deadline,
        deadlineLabel: "报名结束时间",
        enrolledNumber: finiteNumberOrNull(payload.enrolledNumber),
        limitNumber: finiteNumberOrNull(payload.enroleLimitNumber ?? payload.enrollLimitNumber),
        remainingNumber: finiteNumberOrNull(payload.remainingNumber),
        joinLimitNumber: finiteNumberOrNull(payload.joinLimitNumber),
        isEnrolled: Boolean(payload.isEnrolled),
        privacyNote: normalizeText(payload.privacyNote) || "报名信息仅用于本次活动",
      };
    }
    return null;
  }

  function parseActivityRegistrationFromDom(root = document) {
    const activity = $(".activity-content", root) || $(".activity-content");
    if (!activity) return null;
    const status = normalizeText($(".sign-up-header .status, .status", activity)?.textContent);
    const deadlineLabel = normalizeText($(".sign-up-header .time .label, .time .label", activity)?.textContent).replace(/[：:]\s*$/, "") || "报名结束时间";
    const deadline = normalizeText($(".sign-up-header .time .value, .time .value", activity)?.textContent);
    const enrolledText = normalizeText($(".sign-up-header .activeNum .hasRead, .activeNum .hasRead", activity)?.textContent);
    const totalText = normalizeText($(".sign-up-header .activeNum .totalNum, .activeNum .totalNum", activity)?.textContent);
    const enrolledMatch = enrolledText.match(/-?\d+(?:\.\d+)?/);
    const totalMatch = totalText.match(/-?\d+(?:\.\d+)?/);
    const enrolledNumber = enrolledMatch ? Number(enrolledMatch[0]) : null;
    const limitNumber = totalMatch ? Number(totalMatch[0]) : null;
    const privacyNote = normalizeText($(".siignInfo, .signInfo", activity)?.textContent) || "报名信息仅用于本次活动";
    if (!status && !deadline && enrolledNumber == null && limitNumber == null && !privacyNote) return null;
    return {
      id: "",
      status,
      deadline,
      deadlineLabel,
      enrolledNumber,
      limitNumber,
      remainingNumber: enrolledNumber != null && limitNumber != null ? Math.max(0, limitNumber - enrolledNumber) : null,
      joinLimitNumber: null,
      isEnrolled: false,
      privacyNote,
    };
  }

  function mergeActivityRegistration(primary, secondary) {
    if (!primary) return secondary || null;
    if (!secondary) return primary;
    const choose = (key) => primary[key] !== "" && primary[key] != null ? primary[key] : secondary[key];
    return {
      ...secondary,
      ...primary,
      status: choose("status"),
      deadline: choose("deadline"),
      deadlineLabel: choose("deadlineLabel"),
      enrolledNumber: choose("enrolledNumber"),
      limitNumber: choose("limitNumber"),
      remainingNumber: choose("remainingNumber"),
      joinLimitNumber: choose("joinLimitNumber"),
      privacyNote: choose("privacyNote"),
    };
  }

  function buildApiStructuredFields(data) {
    const fields = [];
    for (const field of data?.fields || []) {
      const type = normalizeText(field?.fieldType);
      if (["CONTENT", "TITLE_HASHTAG", "VIDEO", "VOTE", "ATTACHMENT", "ATTACH", "FILE"].includes(type.toUpperCase()) || isApiActivityField(field)) continue;
      const label = normalizeText(field?.fieldName || field?.name);
      const value = normalizeText(field?.fieldValue || field?.value);
      if (isExcludedStructuredFieldLabel(label)) continue;
      if (label && value) fields.push({ label, value, multiline: /\n/.test(String(field?.fieldValue || field?.value || "")) });
    }
    return fields.length ? { promise: "", typeLabel: "", deadline: "", fields } : null;
  }

  function mergeStructuredFields(primary, secondary) {
    if (!primary) return secondary;
    if (!secondary) return primary;
    const seen = new Set((primary.fields || []).map((field) => `${normalizeText(field.label)}\u0000${normalizeText(field.value)}`));
    const extra = (secondary.fields || []).filter((field) => !seen.has(`${normalizeText(field.label)}\u0000${normalizeText(field.value)}`));
    return { ...primary, fields: [...(primary.fields || []), ...extra] };
  }

  const ATTACHMENT_NAME_KEYS = [
    "fileName", "filename", "originFileName", "originalFileName", "attachName",
    "attachmentName", "attachmentFileName", "fileRealName", "originalName", "originName", "displayName", "showName", "name", "title",
  ];
  const ATTACHMENT_URL_KEYS = [
    "downloadUrl", "downloadURL", "fileUrl", "fileURL", "attachmentUrl", "attachUrl",
    "downUrl", "downloadPath", "filePath", "realUrl", "originalUrl", "sourceUrl", "href", "url",
  ];
  const ATTACHMENT_ID_KEYS = [
    "attachmentId", "attachmentID", "attachment_id", "attachId", "attachID", "attach_id", "id",
    "fileId", "fileID", "file_id", "thirdFileId", "third_file_id", "fid",
  ];

  function firstObjectText(object, keys) {
    for (const key of keys) {
      const value = object?.[key];
      if (typeof value === "string" || typeof value === "number") {
        const result = normalizeText(String(value));
        if (result) return result;
      }
    }
    return "";
  }

  function filenameFromUrl(url) {
    try {
      const pathname = new URL(url, location.href).pathname;
      const last = pathname.split("/").pop() || "";
      return normalizeText(decodeURIComponent(last));
    } catch (_) {
      return "";
    }
  }

  function decodeAttachmentFileName(value) {
    const raw = normalizeText(String(value || "")).replace(/^"|"$/g, "").replace(/\\(["\\])/g, "$1");
    if (!raw) return "";
    try { return normalizeText(decodeURIComponent(raw)); } catch (_) { return raw; }
  }

  function sanitizeAttachmentFileName(name) {
    const cleaned = decodeAttachmentFileName(name || "未命名附件")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/[\u0000-\u001f]/g, "")
      .replace(/[. ]+$/g, "") || "未命名附件";
    if (cleaned.length <= 160) return cleaned;
    const dot = cleaned.lastIndexOf(".");
    const extension = dot > 0 && cleaned.length - dot <= 20 ? cleaned.slice(dot) : "";
    return `${cleaned.slice(0, 160 - extension.length)}${extension}`;
  }

  function isOfficePreviewUrl(url) {
    const value = String(url || "");
    return /\/weboffice\/|office\/f\//i.test(value) || /[?&]_w_open_type=view/i.test(value);
  }

  function normalizeAttachmentId(value) {
    if (typeof value === "number" && !Number.isSafeInteger(value)) return "";
    const text = normalizeText(value);
    if (!text) return "";
    const embedded = text.match(/(?:[?&]attachmentId=|\/attachment\/)(\d{1,32})(?:[/?&#]|$)/i);
    const candidate = embedded?.[1] || text;
    return /^\d{1,32}$/.test(candidate) ? candidate : "";
  }

  function firstAttachmentId(object) {
    for (const key of ATTACHMENT_ID_KEYS) {
      const id = normalizeAttachmentId(object?.[key]);
      if (id) return id;
    }
    return "";
  }

  function attachmentIdFromUrl(rawUrl) {
    const value = String(rawUrl || "");
    if (!value) return "";
    try {
      const url = new URL(value, location.href);
      const queryId = normalizeAttachmentId(url.searchParams.get("attachmentId") || "");
      if (queryId) return queryId;
      const pathMatch = url.pathname.match(/\/attachment\/([^/?#]+)\/download(?:\/|$)/i);
      return normalizeAttachmentId(pathMatch?.[1] || "");
    } catch (_) {
      return normalizeAttachmentId(value);
    }
  }
  function attachmentMediaUrl(attachmentId) {
    const id = normalizeAttachmentId(attachmentId);
    return id ? new URL(`/xsmedia/user/attachment/${encodeURIComponent(id)}/download`, location.origin).href : "";
  }

  function hasInvalidAttachmentEndpointId(rawUrl) {
    try {
      const url = new URL(String(rawUrl || ""), location.href);
      const isCheck = /\/xsapi\/user\/v1\/attachment\/download\/check\/?$/i.test(url.pathname);
      const isMedia = /\/xsmedia\/user\/attachment\/[^/?#]+\/download\/?$/i.test(url.pathname);
      return (isCheck || isMedia) && !attachmentIdFromUrl(url.href);
    } catch (_) {
      return false;
    }
  }

  function isLikelyAttachmentDownloadUrl(url, context = "") {
    const value = absoluteUrl(url || "");
    if (!/^https:\/\//i.test(value) || isOfficePreviewUrl(value)) return false;
    if (/attach|file|download|resource|cloud|drive/i.test(context)) return true;
    return /\/(?:attach(?:ment)?|file|download|resource)(?:\/|\?|$)/i.test(value) ||
      /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|tar|gz|txt|md|csv|json|py|c|cc|cpp|h|hpp|java|js|ts|html?|apk|exe|bin|log)(?:[?#]|$)/i.test(value);
  }

  
  
  function normalizeAttachment(candidate, owner = {}) {
    if (!candidate) return null;
    const context = normalizeText(candidate.context || owner.context || (candidate.source ? "attachment" : ""));
    const rawUrl = candidate.url || "";
    let url = isLikelyAttachmentDownloadUrl(rawUrl, context) ? absoluteUrl(rawUrl) : "";
    if (hasInvalidAttachmentEndpointId(url)) url = "";
    const filename = sanitizeAttachmentFileName(candidate.filename || filenameFromUrl(url) || "未命名附件");
    const id = attachmentIdFromUrl(url) || normalizeAttachmentId(candidate.id);
    // download/check 只负责权限校验，不能作为附件文件本身下载。
    if (id && (!url || /\/attachment\/download\/check(?:[/?#]|$)/i.test(url))) url = attachmentMediaUrl(id);
    const source = candidate.source || "api";
    if (!filename || (!url && !id && source !== "dom")) return null;
    return {
      id,
      filename,
      url,
      size: Number(candidate.size || 0) || 0,
      ownerType: owner.ownerType || candidate.ownerType || "post",
      ownerId: String(owner.ownerId || candidate.ownerId || ""),
      ownerLabel: normalizeText(owner.ownerLabel || candidate.ownerLabel || "正文"),
      source,
    };
  }

  function extractAttachmentsFromApi(root, owner = {}) {
    const out = [];
    const seenObjects = new WeakSet();
    const seenCandidates = new Set();
    let visited = 0;

    const addCandidate = (object, context) => {
      const attachmentContext = /attach|file|download|resource|附件/i.test(context);
      const mediaContext = /video|image|emoji|avatar|cover/i.test(context) && !attachmentContext;
      if (mediaContext) return;
      const filename = firstObjectText(object, ATTACHMENT_NAME_KEYS);
      const url = firstObjectText(object, ATTACHMENT_URL_KEYS);
      const id = firstAttachmentId(object);
      if (!filename || (!attachmentContext && !isLikelyAttachmentDownloadUrl(url, context))) return;
      const item = normalizeAttachment({
        filename,
        url,
        id,
        size: firstObjectText(object, ["fileSize", "size", "length"]),
        context,
        source: "api",
      }, owner);
      if (!item) return;
      const key = `${item.id}\u0000${item.url}\u0000${item.filename}\u0000${item.ownerId}`;
      if (!seenCandidates.has(key)) {
        seenCandidates.add(key);
        out.push(item);
      }
    };

    const visit = (value, context = "root", depth = 0) => {
      if (value == null || depth > 7 || visited > 5000) return;
      if (typeof value === "string") {
        if (/attach|file|附件/i.test(context) && /^[\s]*[\[{]/.test(value)) {
          try { visit(JSON.parse(value), `${context}.json`, depth + 1); } catch (_) {}
        }
        return;
      }
      if (typeof value !== "object") return;
      if (seenObjects.has(value)) return;
      seenObjects.add(value);
      visited += 1;
      if (Array.isArray(value)) {
        for (const item of value.slice(0, 2000)) visit(item, context, depth + 1);
        return;
      }
      addCandidate(value, context);
      const fieldHint = normalizeText(value.fieldType || value.fieldName || value.name);
      if (/附件|ATTACH|FILE/i.test(fieldHint)) {
        for (const raw of [value.fieldValue, value.value]) {
          if (typeof raw !== "string" || !/^[\s]*[\[{]/.test(raw)) continue;
          try { visit(JSON.parse(raw), `${context}.${fieldHint}`, depth + 1); } catch (_) {}
        }
      }
      for (const [key, child] of Object.entries(value)) {
        if (child && typeof child === "object") visit(child, `${context}.${key}`, depth + 1);
        else if (typeof child === "string" && /attach|file|附件/i.test(`${context}.${key}`)) visit(child, `${context}.${key}`, depth + 1);
      }
    };

    visit(root);
    return out;
  }

  function mergeAttachmentLists(...lists) {
    const result = [];
    const byKey = new Map();
    for (const list of lists) {
      for (const raw of list || []) {
        const item = normalizeAttachment(raw, raw);
        if (!item) continue;
        const key = item.id ? `id:${item.id}` : item.url ? `url:${item.url}` : `name:${item.ownerId}:${item.filename}`;
        const previous = byKey.get(key);
        if (previous) {
          if (!previous.url && item.url) previous.url = item.url;
          if (!previous.id && item.id) previous.id = item.id;
          continue;
        }
        byKey.set(key, item);
        result.push(item);
      }
    }
    return result;
  }

  function getDirectAttachmentUrl(item) {
    if (!item) return "";
    const nodes = [item, ...Array.from(item.querySelectorAll("a[href], [data-download-url], [data-file-url], [data-url], [data-href]"))];
    for (const node of nodes) {
      for (const attr of ["href", "data-download-url", "data-file-url", "data-url", "data-href"]) {
        const value = node.getAttribute?.(attr) || "";
        if (isLikelyAttachmentDownloadUrl(value, `${node.className || ""} ${attr}`) && !hasInvalidAttachmentEndpointId(value)) return absoluteUrl(value);
      }
    }
    const matches = String(item.outerHTML || "").match(/https?:\/\/[^\s"'<>]+/g) || [];
    return matches.map(decodeHtmlEntities).find((url) => isLikelyAttachmentDownloadUrl(url, "attachment-dom") && !hasInvalidAttachmentEndpointId(url)) || "";
  }

  // 本扩展只把附件名称写入 Markdown，不下载附件。DOM 中直接读取名称与可见的
  // data-* / href 信息即可，无需进入页面主世界探测，也不会触发任何下载或页面事件。
  async function extractAttachmentsFromDom(root, owner = {}) {
    if (!root?.querySelectorAll) return [];
    const items = Array.from(root.querySelectorAll(".attach-common-item"));
    const fallbackItems = items.length ? items : Array.from(root.querySelectorAll(".common-attach"));
    const out = [];
    for (const item of fallbackItems) {
      const filename = normalizeText(item.querySelector?.(".attach-name")?.getAttribute("title") || item.querySelector?.(".attach-name")?.textContent);
      if (!filename) continue;
      const url = getDirectAttachmentUrl(item);
      const id = normalizeAttachmentId(item.getAttribute?.("data-attachment-id") || item.getAttribute?.("data-file-id") || "");
      const normalized = normalizeAttachment({ filename, url, id, source: "dom", context: "attachment-dom" }, {
        ...owner,
        ownerId: owner.ownerId || filename,
      });
      if (normalized) out.push(normalized);
    }
    return mergeAttachmentLists(out);
  }

  function extractBackgroundImageUrl(el) {
    if (!el) return "";
    const tryExtract = (text) => {
      const raw = decodeHtmlEntities(text || "");
      const bgMatch = raw.match(/background-image:\s*url\(["']?([^"')]+)["']?\)/i) || raw.match(/url\(["']?([^"')]+)["']?\)/i);
      return bgMatch ? absoluteUrl(bgMatch[1]) : "";
    };

    const fromAttr = tryExtract(el.getAttribute("style") || "");
    if (fromAttr) return fromAttr;

    try {
      const fromComputed = tryExtract(getComputedStyle(el).backgroundImage || "");
      if (fromComputed) return fromComputed;
    } catch (_) {}

    // 兜底：有些后续页头像/表情的 background-image 会以编码后的 HTML 形式出现。
    return extractFirstXinshengImageUrlFromHtml(el.outerHTML || "");
  }

  function getDirectChildByClass(root, className) {
    if (!root) return null;
    return Array.from(root.children || []).find((child) => child.classList?.contains(className)) || null;
  }

  function firstTruthy(...values) {
    return values.find((value) => Boolean(value)) || "";
  }

  function firstApiCount(source, keys) {
    for (const key of keys) {
      const value = source?.[key];
      if (value !== undefined && value !== null && value !== "") return String(value);
    }
    return "";
  }

  // ─── 从元素上提取最终可用的图片 src（处理懒加载各种属性名）───
  function resolveImgSrc(el) {
    if (!el) return "";
    const candidates = [
      el.getAttribute("src"),
      el.getAttribute("data-src"),
      el.getAttribute("data-original"),
      el.getAttribute("data-original-src"),
      el.getAttribute("data-lazy-src"),
      el.getAttribute("data-lazy"),
      el.getAttribute("data-url"),
      el.getAttribute("data-img"),
    ];
    for (const c of candidates) {
      if (c && !c.startsWith("data:image/gif;base64,R0lGOD") /* 1px 占位 gif */ && c.trim()) {
        return absoluteUrl(c);
      }
    }
    return "";
  }

  function getEmojiType(el) {
    if (!el) return "";
    const img = el.tagName === "IMG" ? el : $("img", el);
    return String(img?.getAttribute("data-emoji-type") || el.getAttribute("data-emoji-type") || "").trim();
  }

  function isLargeEmojiElement(el) {
    if (!el) return false;
    const img = el.tagName === "IMG" ? el : $("img", el);
    const src = resolveImgSrc(img) || img?.getAttribute("src") || el.getAttribute("data-xs-resolved-src") || "";
    const styleText = `${img?.getAttribute("style") || ""};${el.getAttribute("style") || ""}`;
    return getEmojiType(el) === "0" || /_150x150/i.test(src) || /(?:width|height)\s*:\s*(?:1[0-9]{2}|[2-9][0-9]{2})px/i.test(styleText);
  }

  function normalizeZeroActionText(text, zeroLabel) {
    const value = normalizeText(text);
    if (!value) return "";
    return value === zeroLabel || value === "分享" || value === "点赞" || value === "收藏" || value === "转发" ? "0" : value;
  }

  function cleanTopicStatusText(text) {
    return normalizeText(text).replace(/^\s*[【\[]\s*/, "").replace(/\s*[】\]]\s*$/, "");
  }  function parseCountNumber(text) {
    const value = normalizeText(text);
    if (!value || /^(点赞|收藏|转发|分享)$/.test(value)) return 0;
    const wan = value.match(/(-?\d+(?:\.\d+)?)\s*[万wW]/);
    if (wan) return Math.round(Number(wan[1]) * 10000);
    const m = value.match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : 0;
  }  // 提取名字文本，剔除内嵌徽章（.real-name、.author-cn）的文字，避免导出后显示"张三 实名"
  function cleanNameText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".real-name, .author-cn").forEach((badge) => badge.remove());
    return normalizeText(clone.textContent);
  }

  function hasPubUserIcon(root) {
    if (!root) return false;
    return Array.from(root.querySelectorAll?.("use") || []).some((use) => {
      const href = use.getAttribute("xlink:href") || use.getAttribute("href") || "";
      return href === "#pubuser_icon" || /pubuser_icon/i.test(href);
    });
  }

  function parseUserProfile(root) {
    if (!root) return null;
    const userLeft = $(".user-left", root) || root;
    const nameEl = $(".mask-name, .user-name", userLeft) || $("a.mask-name, a.user-name", root);
    const avatarLink = $(".avatar-box", userLeft) || $(".avatar-box", root) || nameEl;
    const avatarEl =
      $(".avatar-box .face-url, .face-url", userLeft) ||
      $(".avatar-box [style*='background-image'], [class*='face-url'][style*='background-image']", root) ||
      $("[style*='background-image']", avatarLink || userLeft) ||
      $("img", avatarLink || userLeft);

    // 头像：优先 avatar-box 内的 img src / background-image，再用 outerHTML 正则兜底。
    // 后续页（如 65～110 楼）偶尔会出现 Vue 只保留 style 或实体编码后的 url，
    // 这里不要去整块 user-left 里找第一张图，否则容易拿到勋章图；先限定 avatar-box。
    const avatarBoxHtml = avatarLink?.outerHTML || "";
    const faceUrlHtml = avatarEl?.outerHTML || "";
    const userLeftHtml = userLeft?.outerHTML || "";
    const avatarNearMatch = userLeftHtml.match(/class=["'][^"']*(?:avatar-box|face-url)[\s\S]{0,700}?(https?:\/\/xinsheng-image\.huawei\.com\/[^\s"'<>\)]+)/i);
    const avatarSrc = firstTruthy(
      resolveImgSrc($("img", avatarLink || userLeft)),
      resolveImgSrc($("img", avatarEl || avatarLink)),
      extractBackgroundImageUrl(avatarEl),
      extractBackgroundImageUrl(avatarLink),
      extractFirstXinshengImageUrlFromHtml(avatarBoxHtml),
      extractFirstXinshengImageUrlFromHtml(faceUrlHtml),
      avatarNearMatch ? avatarNearMatch[1] : ""
    );

    const scores = $$(".score > div", userLeft).map((item) => {
      const bg = firstTruthy(
        item.getAttribute("data-xs-resolved-bg"),
        item.getAttribute("data-original-bg"),
        extractBackgroundImageUrl(item),
        extractBackgroundImageUrl($("[style*='background-image']", item))
      );
      return {
        label: normalizeText($(".label-text, .label-text2", item)?.textContent),
        value: normalizeText($(".socre-content, .score-content, .socre-content2", item)?.textContent),
        bg: bg ? absoluteUrl(bg) : "",
        kind: item.classList?.contains("friendly-score") || $(".friendly2", item) ? "friendly" : "score",
      };
    }).filter((item) => item.label || item.value);

    const medals = $$(".medals .medals-item", userLeft).map((item) => {
      const a = $("a", item);
      const imgLike = $(".imageConatiner", item) || $("img", item);
      return {
        href: absoluteUrl(a?.getAttribute("href") || ""),
        src: firstTruthy(resolveImgSrc($("img", item)), extractBackgroundImageUrl(imgLike)),
        title: normalizeText(imgLike?.getAttribute("title") || imgLike?.getAttribute("aria-label") || ""),
      };
    }).filter((item) => item.src || item.href);

    const isRealName = Boolean($(".real-name", userLeft));
    const isAuthor = Boolean($(".author-cn", userLeft));
    const isOfficial = hasPubUserIcon(userLeft) || hasPubUserIcon(nameEl);

    return {
      name: cleanNameText(nameEl),   // 用 cleanNameText 避免"张三 实名"
      userUrl: absoluteUrl(nameEl?.getAttribute("href") || avatarLink?.getAttribute("href") || ""),
      avatar: avatarSrc,
      scores,
      medals,
      isRealName,
      isAuthor,
      isOfficial,
    };
  }

  function isDisabled(el) {
    if (!el) return true;
    return Boolean(el.disabled) || el.getAttribute("aria-disabled") === "true" || el.classList.contains("disabled");
  }

  function getCommentCards() {
    return $$('.comment-card[class*="commment_card_"]');
  }

  function getTopCommentId(card) {
    const match = Array.from(card.classList).find((cls) => cls.startsWith("commment_card_"));
    return match ? match.replace("commment_card_", "") : "";
  }

  function commentPageSignature() {
    return getCommentCards()
      .map((card) => {
        const id = getTopCommentId(card);
        const floor = normalizeText($(".nc-floor .text", card)?.textContent);
        const time = normalizeText($(".comment-header .user-publishTime", card)?.textContent);
        const author = normalizeText($(".comment-header .user-name", card)?.textContent);
        return `${id}|${floor}|${author}|${time}`;
      })
      .join("@@");
  }

  function childPageSignature(commentCard) {
    return $$(".child-comment-card", commentCard)
      .map((card) => {
        const author = normalizeText($(".user-name", card)?.textContent);
        const time = normalizeText($(".user-publishTime", card)?.textContent);
        const content = normalizeText($(".child-comment-content", card)?.innerText);
        return `${author}|${time}|${content.slice(0, 80)}`;
      })
      .join("@@");
  }

  async function waitFor(predicate, { timeout = 10000, interval = 120, label = "条件" } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (predicate()) return true;
      } catch (_) {}
      await sleep(interval);
    }
    log(`等待超时：${label}`);
    return false;
  }

  async function waitForCommentPageChange(oldSignature) {
    await waitFor(
      () => {
        const sig = commentPageSignature();
        return sig && sig !== oldSignature;
      },
      { timeout: 12000, interval: 150, label: "一级评论分页刷新" }
    );
    await sleep(400);
  }

  async function waitForChildPageChange(commentCard, oldSignature) {
    await waitFor(
      () => {
        if (!document.contains(commentCard)) return true;
        const sig = childPageSignature(commentCard);
        return sig && sig !== oldSignature;
      },
      { timeout: 8000, interval: 120, label: "楼中楼分页刷新" }
    );
    await sleep(250);
  }

  // ─── 滚动触发懒加载资源，等待 Vue/IntersectionObserver 注入真实节点 ─────────────
  // 心声不少资源并不是一开始就完整出现在 DOM 中：
  // - 正文/评论图片：进入视口后才把 <img> 注入 .image-container；
  // - 表情：有时 wrapper 先存在，img 稍后注入；
  // - 评论左侧头像：在后续分页中可能要进入视口后才填充 background-image。
  // 所以采集前必须对“整张评论卡片”触发懒加载，而不能只处理正文区域。
  function countLoadedAssets(root) {
    if (!root) return 0;
    const imgs = $$('img[src], img[data-src], img[data-original], img[data-lazy-src], img[data-url]', root).length;
    const bgs = $$('[style*="background-image"]', root).filter((el) => extractBackgroundImageUrl(el)).length;
    const ids = $$('[imgid]', root).length;
    return imgs + bgs + ids;
  }

  async function waitForAssetDomStable(root, { timeout = 2500, interval = 120 } = {}) {
    const start = Date.now();
    let last = -1;
    let stableRounds = 0;
    while (Date.now() - start < timeout) {
      const cur = countLoadedAssets(root);
      if (cur === last) {
        stableRounds += 1;
        if (stableRounds >= 4) return true;
      } else {
        stableRounds = 0;
        last = cur;
      }
      await sleep(interval);
    }
    return false;
  }

  const lazyWarmCache = new WeakMap();

  // ─── v1.18：DOM 资源快照 ──────────────────────────────────────────────
  // 心声的图片/表情/头像经常由 Vue + IntersectionObserver 延迟注入。
  // 有时资源已经在当前真实 DOM 中加载出来，但后续 clone/清洗/分页切换时丢失。
  // 因此在每次预热、克隆前，把已解析出的 src/background-image 固化到 data-xs-* 属性，
  // 并维护 imgid/emoji 的全局快照，供最终 HTML 回填。
  const xsDomResourceSnapshot = {
    byImgId: new Map(),
    byEmojiKey: new Map(),
  };

  function makeEmojiKey(el) {
    if (!el) return "";
    const img = el.tagName === "IMG" ? el : $("img", el);
    const alt = img?.getAttribute("alt") || el.getAttribute("alt") || "";
    const type = img?.getAttribute("data-emoji-type") || el.getAttribute("data-emoji-type") || "";
    const cls = img?.getAttribute("data-class") || el.getAttribute("data-class") || "";
    if (!alt && !type && !cls) return "";
    return `${cls}|${type}|${alt}`;
  }

  function rememberImgId(el, src) {
    if (!el || !src) return;
    const imgid = el.getAttribute("imgid") || $("[imgid]", el)?.getAttribute("imgid") || $("img[imgid]", el)?.getAttribute("imgid");
    if (imgid) xsDomResourceSnapshot.byImgId.set(String(imgid), absoluteUrl(src));
  }

  function annotateLoadedResourceSnapshot(root) {
    if (!root) return;

    for (const img of $$("img", root)) {
      const src = firstTruthy(img.currentSrc, resolveImgSrc(img), img.getAttribute("src"), img.src);
      if (src) {
        const abs = absoluteUrl(src);
        img.setAttribute("src", abs);
        img.setAttribute("data-original-src", abs);
        img.setAttribute("data-xs-resolved-src", abs);
        rememberImgId(img, abs);
        const emojiKey = makeEmojiKey(img);
        if (emojiKey) xsDomResourceSnapshot.byEmojiKey.set(emojiKey, abs);
      }
    }

    for (const box of $$(".image-container[imgid], .xs-vue-image, [imgid]", root)) {
      const img = $("img", box);
      const src = firstTruthy(resolveImgSrc(img), box.getAttribute("data-xs-resolved-src"));
      if (src) {
        const abs = absoluteUrl(src);
        box.setAttribute("data-xs-resolved-src", abs);
        rememberImgId(box, abs);
      }
    }

    for (const emoji of $$(".custom-emoji-wraper, [data-emoji-type]", root)) {
      const img = emoji.tagName === "IMG" ? emoji : $("img", emoji);
      const src = resolveImgSrc(img);
      const key = makeEmojiKey(emoji);
      if (src) {
        const abs = absoluteUrl(src);
        emoji.setAttribute("data-xs-resolved-src", abs);
        if (key) xsDomResourceSnapshot.byEmojiKey.set(key, abs);
      }
      if (key) emoji.setAttribute("data-xs-emoji-key", key);
    }

    for (const el of $$('[style*="background-image"]', root)) {
      const bg = extractBackgroundImageUrl(el);
      if (bg) el.setAttribute("data-xs-resolved-bg", absoluteUrl(bg));
    }
  }

  function createRecoveredImage(src, attrs = {}) {
    if (!src) return null;
    const img = document.createElement("img");
    img.setAttribute("src", absoluteUrl(src));
    img.setAttribute("data-original-src", absoluteUrl(src));
    img.setAttribute("data-xs-recovered", "1");
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) img.setAttribute(k, String(v));
    return img;
  }

  function ensureSnapshotImages(root) {
    if (!root) return;

    for (const box of $$(".image-container[imgid], .xs-vue-image, [imgid]", root)) {
      const imgid = box.getAttribute("imgid") || $("[imgid]", box)?.getAttribute("imgid") || $("img[imgid]", box)?.getAttribute("imgid");
      const existed = $("img", box);
      const src = firstTruthy(
        resolveImgSrc(existed),
        box.getAttribute("data-xs-resolved-src"),
        imgid ? xsDomResourceSnapshot.byImgId.get(String(imgid)) : "",
        extractFirstXinshengImageUrlFromHtml(box.outerHTML || "")
      );
      if (src) {
        if (existed) {
          existed.setAttribute("src", absoluteUrl(src));
          existed.setAttribute("data-original-src", absoluteUrl(src));
        } else {
          const img = createRecoveredImage(src, imgid ? { imgid } : {});
          if (img) box.appendChild(img);
        }
      }
    }

    for (const emoji of $$(".custom-emoji-wraper, [data-emoji-type]", root)) {
      const existed = emoji.tagName === "IMG" ? emoji : $("img", emoji);
      const key = emoji.getAttribute("data-xs-emoji-key") || makeEmojiKey(emoji);
      const src = firstTruthy(
        resolveImgSrc(existed),
        emoji.getAttribute("data-xs-resolved-src"),
        key ? xsDomResourceSnapshot.byEmojiKey.get(key) : "",
        extractFirstXinshengImageUrlFromHtml(emoji.outerHTML || "")
      );
      if (src) {
        if (existed) {
          existed.setAttribute("src", absoluteUrl(src));
          existed.setAttribute("data-original-src", absoluteUrl(src));
        } else if (emoji.tagName !== "IMG") {
          const img = createRecoveredImage(src, {
            "data-class": "editor-emoji-insert",
            "data-emoji-type": emoji.getAttribute("data-emoji-type") || "1",
            alt: (key || "").split("|").pop() || ""
          });
          if (img) emoji.appendChild(img);
        }
      }
    }
  }

  function markExistingImgsEager(root) {
    if (!root) return;
    for (const img of $$('img', root)) {
      const src = resolveImgSrc(img);
      if (src) {
        const abs = absoluteUrl(src);
        img.setAttribute('src', abs);
        img.setAttribute('data-original-src', abs);
        img.setAttribute('data-xs-resolved-src', abs);
      }
      try { img.loading = 'eager'; img.decoding = 'sync'; } catch (_) {}
    }
    annotateLoadedResourceSnapshot(root);
  }

  function getScrollPositionsForRoot(root, { maxSteps = 4 } = {}) {
    if (!root) return [];
    const doc = document.documentElement;
    const viewport = Math.max(480, window.innerHeight || 800);
    const maxScroll = Math.max(0, doc.scrollHeight - viewport);
    let top = 0;
    let bottom = doc.scrollHeight;

    if (root !== document && root !== document.body && root !== document.documentElement) {
      const rect = root.getBoundingClientRect();
      top = Math.max(0, rect.top + window.scrollY - 80);
      bottom = Math.min(doc.scrollHeight, rect.bottom + window.scrollY + 80);
    }

    if (bottom <= top) return [];

    const height = bottom - top;
    const positions = [];
    const push = (y) => {
      const v = Math.max(0, Math.min(maxScroll, Math.round(y)));
      if (!positions.some((old) => Math.abs(old - v) < 260)) positions.push(v);
    };

    // 短卡片只滚一次到中心；长正文/长评论卡片按视口分段滚动，但限制次数。
    if (height <= viewport * 0.95) {
      push(top - (viewport - height) / 2);
    } else {
      const steps = Math.min(maxSteps, Math.max(2, Math.ceil(height / (viewport * 0.9))));
      for (let i = 0; i < steps; i++) {
        const ratio = steps === 1 ? 0.5 : i / (steps - 1);
        push(top + height * ratio - viewport * 0.45);
      }
    }
    return positions;
  }

  async function scrollPositionsFast(positions, delay = 80) {
    for (const y of positions) {
      try { window.scrollTo({ top: y, behavior: 'auto' }); } catch (_) { window.scrollTo(0, y); }
      await sleep(delay);
    }
  }

  async function triggerLazyImages(root, opts = {}) {
    if (!root) return;

    const {
      force = false,
      maxSteps = root === document.body || root === document.documentElement || root === document ? 10 : 4,
      waitStable = true,
    } = opts;

    // 先把已存在的懒加载属性搬到 src。这个操作不需要滚动，速度快。
    markExistingImgsEager(root);

    const sigBefore = `${countLoadedAssets(root)}|${root?.querySelectorAll?.('.custom-emoji-wraper,[imgid],.face-url,[style*="background-image"]').length || 0}`;
    if (!force && lazyWarmCache.get(root) === sigBefore) return;

    // v1.15 性能优化：不再对每个头像/表情/图片节点 scrollIntoView。
    // 只按 root 所在的垂直范围做少量分段滚动，足以触发 Vue + IntersectionObserver，
    // 同时避免在长帖里反复上下来回跳。
    const positions = getScrollPositionsForRoot(root, { maxSteps });
    await scrollPositionsFast(positions, 70);

    // 滚动后可能注入了新的 img，再搬一次属性。
    markExistingImgsEager(root);

    if (waitStable) {
      await waitForAssetDomStable(root, { timeout: 900, interval: 100 });
    }

    const ok = await waitFor(
      () => $$('.lazy-image-loading-mask, .lazy-image-loading', root).length === 0,
      { timeout: 1500, interval: 150, label: '懒加载资源完成' }
    );
    if (!ok) log('⚠️ 部分懒加载资源超时，将继续导出并尽量保留原链接');

    const sigAfter = `${countLoadedAssets(root)}|${root?.querySelectorAll?.('.custom-emoji-wraper,[imgid],.face-url,[style*="background-image"]').length || 0}`;
    lazyWarmCache.set(root, sigAfter);
  }


  // ─── v1.16：按“整页”快速预热评论区懒加载 ──────────────────────────────
  // 逐条评论 scrollIntoView 会在长帖中产生大量上下跳转。这里改成：
  // 1) 对当前页所有评论卡片先搬运已存在的懒加载 src；
  // 2) 计算当前评论页整体 top/bottom；
  // 3) 从上到下快速扫过有限个位置，触发 IntersectionObserver；
  // 4) 等待资源数量短暂稳定后再统一解析。
  function countLoadedAssetsInCards(cards) {
    return (cards || []).reduce((sum, card) => sum + countLoadedAssets(card), 0);
  }

  async function waitForCardsAssetStable(cards, { timeout = 700, interval = 80 } = {}) {
    const start = Date.now();
    let last = -1;
    let stableRounds = 0;
    while (Date.now() - start < timeout) {
      const cur = countLoadedAssetsInCards(cards);
      if (cur === last) {
        stableRounds += 1;
        if (stableRounds >= 3) return true;
      } else {
        stableRounds = 0;
        last = cur;
      }
      await sleep(interval);
    }
    return false;
  }

  function getScrollPositionsForCards(cards, { maxPositions = 12, overscan = 220 } = {}) {
    const valid = (cards || []).filter((card) => card && document.contains(card));
    if (!valid.length) return [];

    const viewport = Math.max(480, window.innerHeight || 800);
    const doc = document.documentElement;
    const maxScroll = Math.max(0, doc.scrollHeight - viewport);

    const rects = valid.map((card) => card.getBoundingClientRect());
    const top = Math.max(0, Math.min(...rects.map((r) => r.top + window.scrollY)) - overscan);
    const bottom = Math.min(doc.scrollHeight, Math.max(...rects.map((r) => r.bottom + window.scrollY)) + overscan);
    const height = Math.max(0, bottom - top);
    if (height <= 0) return [];

    const positions = [];
    const push = (y) => {
      const v = Math.max(0, Math.min(maxScroll, Math.round(y)));
      if (!positions.some((old) => Math.abs(old - v) < 180)) positions.push(v);
    };

    // 快速扫屏：长页最多 maxPositions 个采样点；普通 50 条评论通常 8~14 次滚动足够。
    const naturalSteps = Math.ceil(height / (viewport * 0.72)) + 1;
    const steps = Math.max(1, Math.min(maxPositions, naturalSteps));
    for (let i = 0; i < steps; i++) {
      const ratio = steps === 1 ? 0.5 : i / (steps - 1);
      push(top + height * ratio - viewport * 0.38);
    }
    // 最后补一次底部，确保分页器附近或最后几条评论进入视口。
    push(bottom - viewport * 0.82);
    return positions;
  }

  async function fastWarmCommentCards(cards, opts = {}) {
    const valid = (cards || []).filter((card) => card && document.contains(card));
    if (!valid.length) return;

    const {
      maxPositions = 12,
      delay = 32,
      waitStable = true,
      loadingTimeout = 650,
    } = opts;

    for (const card of valid) markExistingImgsEager(card);

    const positions = getScrollPositionsForCards(valid, { maxPositions });
    await scrollPositionsFast(positions, delay);

    for (const card of valid) markExistingImgsEager(card);

    if (waitStable) {
      await waitForCardsAssetStable(valid, { timeout: 650, interval: 80 });
    }

    await waitFor(
      () => valid.every((card) => $$('.lazy-image-loading-mask, .lazy-image-loading', card).length === 0),
      { timeout: loadingTimeout, interval: 100, label: '当前评论页懒加载资源完成' }
    );
  }


  // ─── v1.17：快速预热后的“完整性补扫” ──────────────────────────────
  // v1.16 速度很快，但如果页面只快速扫过几次，部分 IntersectionObserver 资源
  // 可能尚未把 <img> 或 background-image 注入 DOM。这里不回退到逐条慢滚，
  // 而是先检查哪些卡片仍有“未完成的懒加载占位”，只对这些卡片做 1~2 轮小范围补扫。
  function hasUsableImg(el) {
    const img = $('img', el);
    return Boolean(resolveImgSrc(img));
  }

  function countMissingLazyTargets(root) {
    if (!root) return 0;
    let missing = 0;

    // 评论左侧头像：face-url 存在但 background-image 尚未填充时，需要进入视口补触发。
    for (const face of $$('.avatar-box .face-url, .face-url', root)) {
      if (!extractBackgroundImageUrl(face) && !hasUsableImg(face)) missing += 1;
    }

    // 正文/评论大图：容器有 imgid，但内部 img 还没注入，或者 src 仍为空。
    for (const box of $$('.image-container[imgid], .xs-vue-image', root)) {
      const img = $('img', box);
      const src = resolveImgSrc(img);
      if (!src) missing += 1;
    }

    // 表情：wrapper 已经出现，但内部 img 还没出现或 src 为空。
    for (const emoji of $$('.custom-emoji-wraper, [data-emoji-type]', root)) {
      if (emoji.tagName === 'IMG') {
        if (!resolveImgSrc(emoji)) missing += 1;
      } else if (!resolveImgSrc($('img', emoji))) {
        missing += 1;
      }
    }

    // 通用懒加载属性：存在 data-src/data-original 等但尚未进入 src。
    for (const img of $$('img[data-src], img[data-original], img[data-lazy-src], img[data-url]', root)) {
      const src = resolveImgSrc(img);
      if (!src) missing += 1;
      else if (!img.getAttribute('src')) img.setAttribute('src', src);
    }

    return missing;
  }

  function getMissingLazyElements(root) {
    if (!root) return [];
    const out = [];
    for (const face of $$('.avatar-box .face-url, .face-url', root)) {
      if (!extractBackgroundImageUrl(face) && !hasUsableImg(face)) out.push(face);
    }
    for (const box of $$('.image-container[imgid], .xs-vue-image', root)) {
      const img = $('img', box);
      if (!resolveImgSrc(img)) out.push(box);
    }
    for (const emoji of $$('.custom-emoji-wraper, [data-emoji-type]', root)) {
      const img = emoji.tagName === 'IMG' ? emoji : $('img', emoji);
      if (!resolveImgSrc(img)) out.push(emoji);
    }
    return Array.from(new Set(out));
  }

  async function surgicalWarmMissingTargets(cards, { limit = 28, delay = 26 } = {}) {
    const targets = [];
    for (const card of (cards || [])) {
      for (const el of getMissingLazyElements(card)) {
        if (document.contains(el)) targets.push(el);
        if (targets.length >= limit) break;
      }
      if (targets.length >= limit) break;
    }
    if (!targets.length) return 0;
    log(`懒加载末端补救：精确触发 ${targets.length} 个仍缺失资源的节点`);
    for (const el of targets) {
      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' }); } catch (_) {}
      await sleep(delay);
      const card = el.closest?.('.comment-card') || el;
      markExistingImgsEager(card);
    }
    await sleep(120);
    for (const card of (cards || [])) markExistingImgsEager(card);
    return targets.length;
  }

  async function repairMissingLazyAssets(cards, opts = {}) {
    const {
      maxRounds = 2,
      maxPositions = 18,
      delay = 42,
      stableTimeout = 900,
    } = opts;

    let valid = (cards || []).filter((card) => card && document.contains(card));
    if (!valid.length) return 0;

    let lastMissing = Infinity;
    let repairedRounds = 0;

    for (let round = 0; round < maxRounds; round++) {
      for (const card of valid) markExistingImgsEager(card);
      const bad = valid.filter((card) => countMissingLazyTargets(card) > 0);
      const missing = bad.reduce((sum, card) => sum + countMissingLazyTargets(card), 0);
      if (!bad.length || missing <= 0) break;

      // 如果本轮没有改善，避免为少数确实无法注入的资源无限等待。
      if (missing >= lastMissing && round > 0) break;
      lastMissing = missing;
      repairedRounds += 1;

      log(`懒加载完整性补扫：${bad.length} 张评论卡片，疑似缺失 ${missing} 个资源，第 ${round + 1} 轮`);
      const positions = getScrollPositionsForCards(bad, { maxPositions, overscan: 360 });
      await scrollPositionsFast(positions, delay);
      for (const card of bad) markExistingImgsEager(card);
      await waitForCardsAssetStable(bad, { timeout: stableTimeout, interval: 80 });
      await sleep(80);
    }

    // 最后一轮只对仍缺失的少数节点做精确触发，避免整页慢滚。
    const remain = valid.reduce((sum, card) => sum + countMissingLazyTargets(card), 0);
    if (remain > 0) {
      await surgicalWarmMissingTargets(valid, { limit: 32, delay: Math.max(18, Math.min(36, delay)) });
      for (const card of valid) {
        annotateLoadedResourceSnapshot(card);
        ensureSnapshotImages(card);
      }
    }

    return repairedRounds;
  }

  async function batchExpandChildComments(cards) {
    const targets = (cards || [])
      .map((card) => ({
        card,
        viewAll: $('.view-all-comment .view-all-text', card),
        beforeCount: $$('.child-comment-card', card).length,
      }))
      .filter((item) => item.viewAll && document.contains(item.viewAll));

    if (!targets.length) return;
    log(`批量展开楼中楼：${targets.length} 个父评论`);

    for (const item of targets) {
      try { item.viewAll.click(); } catch (_) {}
      // 给 Vue 事件队列一点喘息，避免一次性点击过猛导致部分事件被吞。
      await sleep(12);
    }

    await Promise.all(targets.map((item) => waitFor(
      () => {
        if (!document.contains(item.card)) return true;
        const afterCount = $$('.child-comment-card', item.card).length;
        return afterCount > item.beforeCount || $('.child-comment-pager', item.card) || !$('.view-all-comment .view-all-text', item.card);
      },
      { timeout: 9000, interval: 150, label: '批量楼中楼展开' }
    )));
    await sleep(120);
  }

  async function parseVisibleChildCardsInto(commentCard, resultMap, seenMap) {
    const list = resultMap.get(commentCard) || [];
    const seen = seenMap.get(commentCard) || new Set();

    for (const childCard of $$('.child-comment-card', commentCard)) {
      annotateLoadedResourceSnapshot(childCard);
      ensureSnapshotImages(childCard);
      const item = await parseChildComment(childCard);
      const key = keyOfChildComment(item);
      if (!seen.has(key)) {
        seen.add(key);
        list.push(item);
      }
    }

    resultMap.set(commentCard, list);
    seenMap.set(commentCard, seen);
  }

  async function collectChildCommentsForPage(cards) {
    const resultMap = new Map();
    const seenMap = new Map();
    const valid = (cards || []).filter((card) => card && document.contains(card));
    if (!valid.length) return resultMap;

    await batchExpandChildComments(valid);

    for (let guard = 0; guard < 30; guard++) {
      await fastWarmCommentCards(valid, {
        maxPositions: guard === 0 ? 12 : 10,
        delay: guard === 0 ? 32 : 24,
        waitStable: guard === 0,
        loadingTimeout: guard === 0 ? 650 : 420,
      });

      // 快速模式下，楼中楼中的表情/图片可能还未注入 DOM；仅对缺失卡片补扫。
      await repairMissingLazyAssets(valid, {
        maxRounds: guard === 0 ? 2 : 1,
        maxPositions: guard === 0 ? 16 : 10,
        delay: guard === 0 ? 38 : 28,
        stableTimeout: guard === 0 ? 800 : 500,
      });

      await Promise.all(valid.map((card) => parseVisibleChildCardsInto(card, resultMap, seenMap)));

      const nextTargets = valid
        .map((card) => ({ card, next: $('.child-comment-pager .btn-next', card), oldSig: childPageSignature(card) }))
        .filter((item) => item.next && !isDisabled(item.next));

      if (!nextTargets.length) break;

      log(`批量进入楼中楼下一页：${nextTargets.length} 个父评论`);
      for (const item of nextTargets) {
        try { item.next.click(); } catch (_) {}
        await sleep(8);
      }

      await Promise.all(nextTargets.map((item) => waitForChildPageChange(item.card, item.oldSig)));
    }

    return resultMap;
  }

  function isLikelyDirectVideoUrl(url) {
    const u = String(url || "");
    const clean = u.split("?")[0].split("#")[0].toLowerCase();
    return /\/(download)\//i.test(clean) || /\.(mp4|webm|ogg|mov|m4v)$/i.test(clean);
  }

  function isLikelyHlsUrl(url) {
    return /\.m3u8(\?|#|$)/i.test(String(url || ""));
  }

  function normalizeVideoLabel(label) {
    const text = normalizeText(label || "");
    if (!text) return "视频";
    return text.replace(/,\s*选择/g, "").replace(/选择/g, "").trim() || "视频";
  }

  function deriveDownloadUrlFromVideoUrl(url) {
    const abs = absoluteUrl(url || "");
    if (!/^https?:\/\//i.test(abs)) return "";
    if (/\/download\//i.test(abs)) return abs;

    // 心声 VideoJS 的清晰度链接通常形如：
    // https://imss-video.huawei.com/video/play/<videoHash>/<mediaHash>_mda/28.m3u8?schemeSecret=1
    // 点击下载后常会跳到：
    // https://imss-video-sz.huawei.com/download/<mediaHash>_mda?schemeSecret=1
    const m = abs.match(/\/video\/play\/[^/]+\/([^/?#]+_mda)\/\d+\.m3u8(?:\?([^#]*))?/i);
    if (m) {
      const query = m[2] ? `?${m[2]}` : "";
      return `https://imss-video-sz.huawei.com/download/${m[1]}${query}`;
    }
    return "";
  }

  function extractVideoIdFromHtml(html) {
    const text = String(html || "");
    const m = text.match(/videoId[=:\"'\s]+(\d{10,})/i);
    return m ? m[1] : "";
  }

  function extractVideoUrlCandidates(container) {
    if (!container) return [];
    const urls = [];
    const push = (url, label = "", kind = "") => {
      const abs = absoluteUrl(url || "");
      if (!abs || abs.startsWith("blob:") || abs.startsWith("data:")) return;
      if (!/^https?:\/\//i.test(abs)) return;
      if (!urls.some((item) => item.url === abs)) {
        urls.push({ url: abs, label: normalizeVideoLabel(label), kind });
      }
    };

    // v1.25：模拟点击下载后捕获到的真实 mp4 下载地址会写在这些属性里。
    for (const attr of ['data-xs-captured-video-url', 'data-xs-video-download-url', 'data-xs-resolved-video-url']) {
      const value = container.getAttribute?.(attr);
      if (value) push(value, '下载视频', 'download');
    }
    for (const marked of $$('[data-xs-captured-video-url], [data-xs-video-download-url], [data-xs-resolved-video-url]', container)) {
      push(marked.getAttribute('data-xs-captured-video-url') || marked.getAttribute('data-xs-video-download-url') || marked.getAttribute('data-xs-resolved-video-url'), '下载视频', 'download');
    }

    for (const source of $$('source[src]', container)) push(source.getAttribute('src'), source.getAttribute('label') || source.getAttribute('data-label') || '视频源', 'source');
    const video = $('video[src]', container);
    if (video) push(video.getAttribute('src'), '视频源', 'source');

    // 心声视频播放后，清晰度菜单里会出现 itemvalue=m3u8 链接。
    for (const item of $$('[itemvalue]', container)) {
      const url = item.getAttribute('itemvalue');
      const label = item.getAttribute('itemlabel') || normalizeText(item.querySelector('.vjs-menu-item-text')?.textContent || item.innerText) || '视频链接';
      push(url, label, 'hls');
      const dl = deriveDownloadUrlFromVideoUrl(url);
      if (dl) push(dl, `${normalizeVideoLabel(label)}下载`, 'download');
    }

    // 如果“点击下载”最终变成了 a[href] 或其父级是 a[href]，这里会识别到直接下载链接。
    for (const a of $$('a[href]', container)) {
      const text = normalizeText(a.innerText) || normalizeText(a.getAttribute('title')) || '打开链接';
      push(a.getAttribute('href'), text, /download/i.test(a.getAttribute('href') || '') ? 'download' : 'link');
    }
    for (const dl of $$('.download-icon-item, [title*="下载"], [class*="download"]', container)) {
      const a = dl.closest('a[href]') || $('a[href]', dl);
      if (a) push(a.getAttribute('href'), normalizeText(dl.innerText) || '下载视频', 'download');
    }

    // 正则兜底：有时 DOM 属性会被克隆/清洗影响，直接从 outerHTML 搜索。
    const html = container.outerHTML || '';
    for (const m of html.matchAll(/https?:\/\/[^\s"'<>]+(?:\.m3u8|\/download\/[^\s"'<>]+)[^\s"'<>]*/gi)) {
      const raw = m[0].replace(/&amp;/g, '&');
      push(raw, /\/download\//i.test(raw) ? '下载视频' : '视频链接', /\.m3u8/i.test(raw) ? 'hls' : 'download');
      const dl = deriveDownloadUrlFromVideoUrl(raw);
      if (dl) push(dl, '下载视频', 'download');
    }

    // 如果只暴露了 download/check?videoId=，先保留校验链接；真实下载链接仍优先来自 m3u8 推导或 a[href]。
    const videoId = extractVideoIdFromHtml(html);
    if (videoId) push(`https://xinsheng.huawei.com/xsapi/user/v1/video/download/check?videoId=${videoId}`, '下载校验', 'check');

    return urls;
  }

  function findVideoContainers(root) {
    if (!root) return [];
    const containers = [];
    const selectors = '.video-container, .video-container-comment, .video-player-main, .xsvideo, .video-js, [class*="vjs-"], [aria-label="视频播放器"], video, video.vjs-tech, .audit-btns-comment, .download-icon-item';
    if (root.matches?.(selectors)) containers.push(root);
    containers.push(...$$(selectors, root));

    // 优先替换最外层 video-container，避免把 VideoJS 控件文字导出。
    const normalized = containers.map((el) =>
      el.closest?.('.video-container') ||
      el.closest?.('.video-player-main') ||
      el.closest?.('.xsvideo') ||
      el.closest?.('.video-js') ||
      el
    );
    return Array.from(new Set(normalized)).filter((el) => !normalized.some((other) => other !== el && other.contains(el)));
  }

  function buildVideoExportBox(container) {
    const posterEl = $('.posterimg, .vjs-poster', container);
    const poster = firstTruthy(
      extractBackgroundImageUrl(posterEl),
      posterEl?.getAttribute('data-xs-resolved-bg'),
      posterEl?.getAttribute('data-original-bg'),
      resolveImgSrc($('img', posterEl || container)),
      extractFirstXinshengImageUrlFromHtml(container.outerHTML || '')
    );
    const candidates = extractVideoUrlCandidates(container);
    const source = candidates.find((item) => isLikelyHlsUrl(item.url))?.url || candidates[0]?.url || '';
    const direct = candidates.find((item) => isLikelyDirectVideoUrl(item.url))?.url ||
      candidates.map((item) => deriveDownloadUrlFromVideoUrl(item.url)).find(Boolean) || '';

    const box = document.createElement('div');
    box.className = 'xs-exported-video';
    box.setAttribute('data-xs-video-card', 'true');
    if (source) box.setAttribute('data-xs-video-url', source);
    if (direct) box.setAttribute('data-xs-video-download-url', direct);
    box.innerHTML = `
      <div class="xs-video-title">这里有一个视频</div>
      ${poster ? `<div class="xs-video-poster"><img src="${escapeHtml(absoluteUrl(poster))}" data-original-src="${escapeHtml(absoluteUrl(poster))}" alt="视频封面"></div>` : ''}
    `;
    return box;
  }


  function canonicalMediaUrl(url) {
    const abs = absoluteUrl(url || '');
    if (!abs) return '';
    return abs.replace(/^data:[^,]+,/, 'data:').split('#')[0];
  }

  function getExportedVideoPosterUrl(box) {
    if (!box) return '';
    const video = $('video', box);
    const poster = video?.getAttribute('poster') || $('.xs-video-poster img', box)?.getAttribute('src') || '';
    return canonicalMediaUrl(poster);
  }

  function isSameMediaUrl(a, b) {
    const aa = canonicalMediaUrl(a);
    const bb = canonicalMediaUrl(b);
    if (!aa || !bb) return false;
    if (aa === bb) return true;
    // dataURL 和原始 URL 无法直接比较，这里仅比较原始 URL 形式。
    if (aa.startsWith('data:') || bb.startsWith('data:')) return false;
    return aa.split('?')[0] === bb.split('?')[0];
  }

  function shouldSkipVideoImageRecovery(el) {
    if (!el) return false;
    return Boolean(
      el.closest?.('.xs-exported-video') ||
      el.querySelector?.('.xs-exported-video') ||
      el.tagName === 'VIDEO'
    );
  }

  function cleanupExportedVideoArtifacts(root) {
    if (!root) return;
    for (const box of $$('.xs-exported-video', root)) {
      // <video> 不能包含 <img> 子节点；有些兜底回填会把封面图误塞进去。
      $$('video img', box).forEach((img) => img.remove());
      $$('video', box).forEach((video) => {
        video.removeAttribute('data-original-bg');
        video.removeAttribute('data-xs-resolved-bg');
        video.querySelectorAll?.('img').forEach((img) => img.remove());
      });

      // 如果视频已经内嵌/可播放，只保留 <video poster=...>，不要再在卡片里额外插一张同封面图。
      const hasPlayableVideo = Boolean($('video[src]', box));
      const posterUrl = getExportedVideoPosterUrl(box);
      if (hasPlayableVideo && posterUrl) {
        $$('img', box).forEach((img) => {
          const src = img.getAttribute('data-original-src') || img.getAttribute('src') || '';
          if (isSameMediaUrl(src, posterUrl)) img.remove();
        });
        $$('.xs-video-poster', box).forEach((poster) => poster.remove());
      }

      // 清理卡片内部残留的背景图标记，避免后续 background-image 兜底又追加封面图。
      $$('[data-original-bg], [data-xs-resolved-bg]', box).forEach((el) => {
        el.removeAttribute('data-original-bg');
        el.removeAttribute('data-xs-resolved-bg');
      });
      box.removeAttribute('data-original-bg');
      box.removeAttribute('data-xs-resolved-bg');
    }

    // 视频外层 wrapper 如果只包着视频卡片，且带有同一张封面背景快照，不应再回填成 <img>。
    for (const box of $$('.xs-exported-video', root)) {
      const posterUrl = getExportedVideoPosterUrl(box);
      let cur = box.parentElement;
      let depth = 0;
      while (cur && cur !== root && depth < 4) {
        if (cur.matches?.('.comment-content, .child-comment-content, .article-editor, .mce-content-body')) break;
        const onlyVideoish = normalizeText(cur.textContent || '').includes('视频内容') && cur.querySelector?.('.xs-exported-video');
        if (onlyVideoish) {
          cur.removeAttribute('data-original-bg');
          cur.removeAttribute('data-xs-resolved-bg');
          $$(':scope > img, :scope img[data-original-src]', cur).forEach((img) => {
            const src = img.getAttribute('data-original-src') || img.getAttribute('src') || '';
            if (!posterUrl || isSameMediaUrl(src, posterUrl)) img.remove();
          });
        }
        cur = cur.parentElement;
        depth += 1;
      }
    }
  }

  function convertVideoContainers(root) {
    if (!root) return;
    for (const container of findVideoContainers(root)) {
      try {
        container.replaceWith(buildVideoExportBox(container));
      } catch (_) {
        // 如果转换失败，也不要把 VideoJS 控件原文带入导出。
        const box = document.createElement('div');
        box.className = 'xs-exported-video';
        box.innerHTML = '<div class="xs-video-title">视频内容</div><div class="xs-video-desc">原帖中包含视频，但解析失败，请回到原帖查看。</div>';
        container.replaceWith(box);
      }
    }
  }


  const VIDEO_CONTROL_NOISE = new Set([
    '正在加载 视频播放器。', '正在加载 视频播放器', '播放视频', '播放', '暂停', '当前时间', '加载完成',
    '时长', '清晰', '高清', '流畅', '极速', '倍速', '播放速度', '静音', '全屏',
    'This is a modal window.', '打开对话窗口。Escape键将取消并关闭对话窗口', '文字', 'Color',
    'Transparency', '不透明', '背景', '窗口', '透明', '字体尺寸', '字体边缘样式', '字体库',
    '比例无细体', '重置 恢复全部设定至预设值', '完成', '关闭弹窗', '结束对话窗口', '点击下载',
    '白', '黑', '红', '绿', '蓝', '黄', '紫红', '青', '无', '舒适', '手写体', '小型大写字体',
    '比例细体', '单间隔无细体', '单间隔细体'
  ]);

  function isVideoControlNoiseText(text) {
    const t = normalizeText(text || '').replace(/\s*,\s*选择$/, ', 选择');
    if (!t) return false;
    if (VIDEO_CONTROL_NOISE.has(t)) return true;
    if (/^\d+(?:\.\d+)?x(?:,\s*选择)?$/.test(t)) return true;
    if (/^\d{1,2}:\d{2}(?:\s*\/\s*\d{1,2}:\d{2})?$/.test(t)) return true;
    if (/^\d+(?:\.\d+)?%$/.test(t)) return true;
    if (/^\d+%$/.test(t)) return true;
    if (/^(高清|清晰|流畅|极速)(?:,\s*选择)?$/.test(t)) return true;
    if (/^(50|75|100|125|150|175|200|300|400)%$/.test(t)) return true;
    return false;
  }

  function removeResidualVideoControlText(root) {
    if (!root) return;
    const text = normalizeText(root.textContent || '');
    const hasVideoContext = Boolean(
      root?.querySelector?.('.xs-exported-video, .video-container, .video-js, [class*=\"vjs-\"], [aria-label=\"视频播放器\"], video, .download-icon-item') ||
      /正在加载\s*视频播放器|播放视频|vjs_|点击下载|清晰,\s*选择/.test(text)
    );
    if (!hasVideoContext) return;

    // 先移除播放器控件/字幕设置/下载按钮容器；视频卡片由 buildVideoExportBox 负责保留。
    root?.querySelectorAll?.('[class*=\"vjs-\"], .video-js, [aria-label=\"视频播放器\"], video.vjs-tech, .vjs-tech, .audit-btns-comment, .download-icon-item, svg-icon').forEach((el) => {
      if (!el.closest('.xs-exported-video')) el.remove();
    });

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const raw = node.nodeValue || '';
      const normalized = normalizeText(raw);
      if (!normalized) continue;
      if (isVideoControlNoiseText(normalized)) {
        node.nodeValue = '';
        continue;
      }
      // 某些 VideoJS 文案会被合并到一个文本节点里，逐行/逐词兜底清理。
      const parts = raw.split(/(\n|\r|\t| {2,})/);
      let changed = false;
      const cleaned = parts.map((part) => {
        if (isVideoControlNoiseText(part)) { changed = true; return ''; }
        return part;
      }).join('');
      if (changed) node.nodeValue = cleaned;
    }

    // 清掉清理后变空的控件残留块。
    root?.querySelectorAll?.('button, select, option, fieldset, legend, label').forEach((el) => {
      if (!el.closest('.xs-exported-video') && isVideoControlNoiseText(el.textContent || '')) el.remove();
    });
  }

  function stripResidualVideoArtifacts(root) {
    if (!root) return;
    // 兜底：任何 VideoJS 控件残留都移除，避免导出大段“播放/倍速/字幕”等文本。
    root?.querySelectorAll?.('.video-container, .video-container-comment, .video-player-main, .xsvideo, .video-js, [aria-label="视频播放器"], [class*="vjs-"], video.vjs-tech, .audit-btns-comment, .download-icon-item').forEach((el) => {
      if (!root.contains(el) || el.closest('.xs-exported-video')) return;
      const outer = el.closest?.('.video-container') || el.closest?.('.video-player-main') || el.closest?.('.xsvideo') || el;
      if (outer && outer.parentNode) {
        try {
          outer.replaceWith(buildVideoExportBox(outer));
        } catch (_) {
          outer.remove();
        }
      }
    });
    removeResidualVideoControlText(root);
  }


  function getExportContentOwner(el) {
    if (!el || !el.closest) return null;
    return el.closest('.child-comment-card') ||
      el.closest('.comment-card[class*="commment_card_"]') ||
      el.closest('#detailTpicRight') ||
      null;
  }

  function isSameExportContentOwner(a, b) {
    const ownerA = getExportContentOwner(a);
    const ownerB = getExportContentOwner(b);
    if (ownerA || ownerB) return ownerA === ownerB;
    return true;
  }

  function isAttachmentBlock(el) {
    if (!el || !el.matches) return false;
    return el.classList?.contains('attach-common') || el.matches('.attach-common-topic, .attach-common-comment, .attach-common-child');
  }

  function collectRelatedAttachmentBlocks(contentNode, scope = null) {
    if (!contentNode) return [];
    const out = [];
    const seen = new Set();
    const hardStopSelector = '.admin-fun, .topic-btngroups-box, .flex-box, .Watermark, .comment-bottom, .comment-reply-area, #admin-fun-id, #topic-btngroups-box-id';

    const add = (el) => {
      if (!el || el === contentNode || seen.has(el)) return;
      if (contentNode.contains?.(el)) return;
      if (!isAttachmentBlock(el)) return;
      if (scope && !scope.contains?.(el)) return;
      if (!isSameExportContentOwner(contentNode, el)) return;
      seen.add(el);
      out.push(el);
    };

    const scanSiblings = (base) => {
      if (!base?.parentElement) return;
      let cur = base.nextElementSibling;
      let guard = 0;
      while (cur && guard++ < 12) {
        if (cur.matches?.(hardStopSelector)) break;
        add(cur);
        cur.querySelectorAll?.('.attach-common, .attach-common-topic, .attach-common-comment, .attach-common-child').forEach(add);
        cur = cur.nextElementSibling;
      }
    };

    // 典型结构：.comment-content 与 .attach-common-topic/.attach-common-comment 是兄弟节点。
    scanSiblings(contentNode);

    // 有些页面多包了一层自定义组件容器，附件挂在父级或祖父级后面。
    let cur = contentNode.parentElement;
    for (let depth = 0; cur && depth < 4; depth += 1, cur = cur.parentElement) {
      scanSiblings(cur);
    }

    // 兜底：在限定 scope 内找同一帖子/同一评论归属的附件区，避免漏掉非紧邻的图片区。
    if (scope?.querySelectorAll) {
      scope.querySelectorAll('.attach-common, .attach-common-topic, .attach-common-comment, .attach-common-child').forEach(add);
    }

    return out;
  }

  function buildContentNodeForExport(contentNode, scope = null) {
    if (!contentNode) return null;
    const attachments = collectRelatedAttachmentBlocks(contentNode, scope);
    if (!attachments.length) return contentNode;

    // cloneAndCleanHtml 本身还会再 clone 一次；这里先创建一个轻量组合节点，
    // 解决正文与附件图片区域分离时，正文能导出但图片丢失的问题。
    const wrapper = document.createElement('div');
    wrapper.className = 'xs-export-content-composite';
    wrapper.appendChild(contentNode.cloneNode(true));
    for (const attach of attachments) wrapper.appendChild(attach.cloneNode(true));
    return wrapper;
  }

  function cloneAndCleanHtml(node) {
    if (!node) return "";
    annotateLoadedResourceSnapshot(node);
    ensureSnapshotImages(node);
    const clone = node.cloneNode(true);
    ensureSnapshotImages(clone);
    convertVideoContainers(clone);
    cleanupExportedVideoArtifacts(clone);
    stripResidualVideoArtifacts(clone);

    clone.querySelectorAll("script, style, noscript, iframe, object, embed").forEach((el) => el.remove());
    clone.querySelectorAll("svg").forEach((el) => el.remove());
    clone.querySelectorAll(".comment-reply-area, .admin-fun, .topic-btngroups-box").forEach((el) => el.remove());
    clone.querySelectorAll(".attach-preview-container, .preview-text, .right-download, .download").forEach((el) => el.remove());
    clone.querySelectorAll(".attach-common-item").forEach((item) => {
      const name = normalizeText(item.querySelector?.(".attach-name")?.getAttribute("title") || item.querySelector?.(".attach-name")?.textContent);
      if (!name) return item.remove();
      const block = document.createElement("div");
      block.className = "xs-attachment-reference";
      block.textContent = `附件：${name}（已单独打包）`;
      item.replaceWith(block);
    });
    // 移除懒加载蒙版（triggerLazyImages 超时时可能仍残留）
    clone.querySelectorAll(".lazy-image-loading-mask, .lazy-image-loading").forEach((el) => el.remove());

    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT);
    const elements = [];
    while (walker.nextNode()) elements.push(walker.currentNode);

    for (const el of elements) {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on") || name.startsWith("data-v-") || name === "data-sensors-click" || name.startsWith("data-darkreader")) {
          el.removeAttribute(attr.name);
        }
      }

      // 如果克隆时懒加载容器里仍没有 img，用 v1.18 快照回填。
      if (el.classList?.contains("image-container") || el.classList?.contains("xs-vue-image") || el.hasAttribute("imgid") || el.classList?.contains("custom-emoji-wraper") || el.hasAttribute("data-emoji-type")) {
        ensureSnapshotImages(el);
      }

      if (el.tagName === "A") {
        const href = el.getAttribute("href");
        if (href) el.setAttribute("href", absoluteUrl(href));
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noreferrer noopener");
      }

      if (el.tagName === "IMG") {
        // 修复：用 resolveImgSrc 覆盖懒加载占位
        const src = resolveImgSrc(el);
        if (src) {
          el.setAttribute("src", src);
          el.setAttribute("data-original-src", src);
        }
        el.setAttribute("loading", "lazy");
        el.setAttribute("decoding", "async");
        const oldStyle = el.getAttribute("style") || "";
        const isEmoji =
          el.getAttribute("data-class") === "editor-emoji-insert" ||
          el.getAttribute("data-emoji-type") ||
          el.closest(".custom-emoji-wraper");
        if (isEmoji) {
          const wrap = el.closest(".custom-emoji-wraper");
          const largeEmoji = isLargeEmojiElement(el) || isLargeEmojiElement(wrap);
          if (largeEmoji) {
            if (wrap) wrap.setAttribute("style", `${wrap.getAttribute("style") || ""};display:inline-block!important;width:150px!important;height:150px!important;line-height:150px!important;vertical-align:middle;`);
            el.setAttribute("style", `${oldStyle};display:inline-block!important;width:150px!important;height:150px!important;max-width:150px!important;max-height:150px!important;min-width:150px!important;min-height:150px!important;vertical-align:middle;margin:4px 2px;object-fit:contain;border-radius:0!important;`);
          } else {
            if (wrap) wrap.setAttribute("style", `${wrap.getAttribute("style") || ""};display:inline-block!important;width:18px!important;height:18px!important;line-height:18px!important;vertical-align:-3px;`);
            el.setAttribute("style", `${oldStyle};display:inline-block!important;width:18px!important;height:18px!important;max-width:18px!important;min-width:18px!important;vertical-align:-3px;margin:0 1px;object-fit:contain;border-radius:0!important;`);
          }
        } else {
          el.setAttribute("style", `${oldStyle};max-width:100%;height:auto;vertical-align:middle;object-fit:contain;`);
        }
      }

      // <picture> 内的 <source>：把 srcset 第一个 URL 也写入 data-original-src 供后续内嵌
      if (el.tagName === "SOURCE") {
        const srcset = el.getAttribute("srcset") || "";
        const firstSrc = srcset.split(",")[0].trim().split(/\s+/)[0];
        if (firstSrc) el.setAttribute("data-srcset-first", absoluteUrl(firstSrc));
      }

      // background-image 形式的图片，转成普通 img。
      // 注意：视频卡片和视频外层 wrapper 不能走这个兜底，否则会把封面图重复追加到
      // <video> 内部或卡片外侧，导致导出 HTML 中出现多张重复封面。
      const bgUrl = extractBackgroundImageUrl(el) || el.getAttribute("data-xs-resolved-bg") || el.getAttribute("data-original-bg");
      if (bgUrl && !el.querySelector?.("img") && !shouldSkipVideoImageRecovery(el)) {
        el.setAttribute("data-original-bg", bgUrl);
        const img = document.createElement("img");
        img.src = bgUrl;
        img.setAttribute("data-original-src", bgUrl);
        img.loading = "lazy";
        img.decoding = "async";
        img.style.maxWidth = "100%";
        img.style.height = "auto";
        img.style.verticalAlign = "middle";
        img.style.objectFit = "contain";
        el.appendChild(img);
      }
    }

    cleanupExportedVideoArtifacts(clone);
    stripResidualVideoArtifacts(clone);
    cleanupExportedVideoArtifacts(clone);
    removeResidualVideoControlText(clone);
    return clone.innerHTML.trim();
  }

  function extractLinksFromHtml(html) {
    const box = document.createElement("div");
    box.innerHTML = html || "";
    return $$('a[href]', box)
      .map((a) => ({ text: normalizeText(a.innerText) || a.href, href: absoluteUrl(a.getAttribute("href")) }))
      .filter((item) => item.href);
  }

  function extractImagesFromHtml(html) {
    const box = document.createElement("div");
    box.innerHTML = html || "";
    ensureSnapshotImages(box);
    return $$('img', box)
      .map((img) => ({ src: absoluteUrl(resolveImgSrc(img) || img.getAttribute("src")), alt: img.getAttribute("alt") || "" }))
      .filter((item) => item.src);
  }

  function parseCssPercent(styleText) {
    const match = String(styleText || "").match(/width\s*:\s*([0-9]+(?:\.[0-9]+)?)%/i);
    return match ? `${match[1]}%` : "";
  }
  function parseVoteBlock() {
    const voteContainer = $("#detailTpicRight .vote-container");
    if (!voteContainer) return null;

    const titleStatus = cleanTopicStatusText($(".topic-title .detail-status")?.textContent);
    const voteState = cleanTopicStatusText(
      $(".topTips .voting", voteContainer)?.textContent ||
      $(".topTips .voted .voted", voteContainer)?.textContent ||
      $(".topTips .voted", voteContainer)?.textContent
    );
    const status = cleanTopicStatusText(voteState || titleStatus);
    const voted = voteContainer.classList.contains("is-voted-1") || /已投票/.test(voteState);
    const deadline =
      normalizeText($(".deadlineTime .time", voteContainer)?.textContent) ||
      normalizeText($(".deadlineTime", voteContainer)?.textContent).replace(/^投票结束时间[:：]?\s*/, "");
    const personCount = normalizeText($(".vote-person .person-num", voteContainer)?.textContent);

    const items = $$(".voteItem", voteContainer).map((item, itemIndex) => {
      const num = normalizeText($(".votetitle .num", item)?.textContent);
      const title = normalizeText($(".votetitle .caveat", item)?.textContent || $(".votetitle .title", item)?.innerText);
      const type = $("input[type='checkbox']", item) ? "多选" : $("input[type='radio']", item) ? "单选" : "";
      const options = $$(".textVote-content .item, .imageVote-content .item, .voteOption, .option", item)
        .map((option, optionIndex) => {
          const input = $("input[type='checkbox'], input[type='radio']", option);
          const text = normalizeText(
            $(".text-textTips", option)?.innerText ||
              $(".el-checkbox__label", option)?.innerText ||
              $(".el-radio__label", option)?.innerText ||
              option.innerText
          );
          const checked = Boolean(
            input?.checked ||
            (input ? input.getAttribute("checked") !== null : false) ||
            input?.closest(".is-checked") ||
            $(".is-checked", option) ||
            $(".text-textTips.isChecked", option)
          );
          const resultText = normalizeText(
            $(".votesCastText", option)?.innerText ||
            $(".vote-count, .option-count, .person-count", option)?.innerText ||
            ""
          );
          const percentFromText = (resultText.match(/\(([0-9]+(?:\.[0-9]+)?%)\)/) || [])[1] || "";
          const percentFromStyle = parseCssPercent($(".progressBar .percentage, .percentage", option)?.getAttribute("style"));
          const percent = normalizeText(
            percentFromText ||
            percentFromStyle ||
            $(".percent, .vote-percent, .votePercentage, .rate", option)?.textContent
          );
          const count = resultText || normalizeText($(".vote-count, .option-count, .person-count", option)?.textContent);
          return { index: optionIndex + 1, text, value: input?.value || "", checked, percent, count };
        })
        .filter((option) => option.text);

      return { index: itemIndex + 1, num, title, type, options };
    });

    if (!status && !deadline && !personCount && items.length === 0) return null;
    return { status, titleStatus, voted, deadline, personCount, items };
  }

  function parseTopicActions() {
    const root = $("#topic-btngroups-box-id .topic-btn-groups") || $(".topic-btngroups-box .topic-btn-groups") || $(".topic-btn-groups");
    if (!root) return null;
    const readItem = (selector, label) => {
      const el = $(selector, root);
      if (!el) return "";
      const raw = $(".txt span", el)?.textContent || $(".txt", el)?.textContent || el.textContent;
      return normalizeZeroActionText(raw, label);
    };
    const like = readItem("#topic-btn-groups-like", "点赞");
    const dislike = readItem("#topic-btn-groups-dislike, #topic-btn-groups-unlike, [data-role='dislike']", "点踩");
    const collect = readItem("#topic-btn-groups-collect", "收藏");
    const share = readItem("#topic-btn-groups-share", "转发");
    if (!like && !dislike && !collect && !share) return null;
    return { like, dislike, collect, share };
  }

  async function parsePostMetaFromDom({ includeContent = true } = {}) {
    const title = normalizeText($(".topic-title .title")?.textContent);
    const postCard = $("#detailTpicRight")?.closest(".comment-card") || $(".comment-card:not([class*='commment_card_'])");
    const authorProfile = parseUserProfile(getDirectChildByClass(postCard, "left") || postCard);
    const author = authorProfile?.name || normalizeText($(".user-left .mask-name", postCard || document)?.textContent);
    const publishTime = normalizeText($("#topic-info-id .topic-data, .topic-data")?.textContent);
    const browseCount = normalizeText($(".topic-browse .num")?.textContent);
    const commentCount = normalizeText($(".topic-comment .num")?.textContent);
    const tip = normalizeText($(".topic-tip .tip")?.textContent);
    const status = cleanTopicStatusText($(".topic-title .detail-status")?.textContent);

    // ── 面包屑分类 ──
    const breadcrumbEls = $$(".breadcrumb a");
    const breadcrumb = breadcrumbEls.map((a) => normalizeText(a.textContent)).filter((t) => t && t !== "首页");

    // ── 结构化帖子（征婚 / 活动等）──
    const adminBlock = $(".window-adimin", postCard || document);
    let structuredFields = null;
    if (adminBlock) {
      const promise = normalizeText($(".my-promise", adminBlock)?.textContent);
      const typeLabel = normalizeText($(".labeL-all .text", adminBlock)?.textContent);
      const deadline = normalizeText($(".labeL-all .end-time", adminBlock)?.textContent);
      const fields = [];
      $$(".all-component > div", adminBlock).forEach((div) => {
        if (div.classList.contains("field-picture")) return; // 图片走 contentNode
        const label = normalizeText($(".label", div)?.textContent);
        const isTextArea = div.classList.contains("field-TextArea");
        const rawValue = isTextArea
          ? (($("span", div) || div)?.innerText || "").trim()
          : normalizeText(($(".name", div) || div)?.textContent);
        if (rawValue && !isExcludedStructuredFieldLabel(label)) fields.push({ label: label || "", value: rawValue, multiline: isTextArea });
      });
      structuredFields = { promise, typeLabel, deadline, fields };
    }
    const activityRegistration = parseActivityRegistrationFromDom($("#detailTpicRight") || postCard || document);

    // ── 正文内容 ──
    let contentNode = $("#detailTpicRight .comment-content") || $(".comment-content");
    // 征婚/活动帖没有 .comment-content，文字已由 structuredFields 处理，仅取图片区
    if (!contentNode && adminBlock) {
      contentNode = $(".all-component .field-picture", adminBlock);
    }
    const detailRoot = $("#detailTpicRight") || postCard || document.body;
    const attachments = await extractAttachmentsFromDom(detailRoot, {
      ownerType: "post",
      ownerId: getPostUuid(),
      ownerLabel: "正文",
    });
    let contentHtml = "";
    if (includeContent) {
      // 只有 API 不可用时才使用原有 DOM 懒加载与正文抓取流程。
      await triggerLazyImages(postCard || detailRoot, { force: true, maxSteps: 8, waitStable: true });
      if (contentNode) {
        await triggerLazyImages(contentNode, { force: true, maxSteps: 28, waitStable: true });
        const missingInPost = getMissingLazyElements(contentNode);
        if (missingInPost.length) {
          await surgicalWarmMissingTargets([contentNode], { limit: Math.min(48, missingInPost.length), delay: 18 });
          await triggerLazyImages(contentNode, { force: true, maxSteps: 10, waitStable: true });
        }
      }
      annotateLoadedResourceSnapshot(postCard || detailRoot);
      annotateLoadedResourceSnapshot(contentNode);
      ensureSnapshotImages(postCard || detailRoot);
      ensureSnapshotImages(contentNode);
      const postContentNode = buildContentNodeForExport(contentNode, detailRoot);
      contentHtml = cloneAndCleanHtml(postContentNode);
    }

    // 帖子来源（跨平台转发，如"来自3MS社区"）
    const sourceEl = $(".post-source");
    const sourceItemEl = $(".post-source-item", sourceEl) || sourceEl;
    const sourceLinkEl = $("a[href]", sourceItemEl);
    const sourceRawText = sourceItemEl
      ? Array.from(sourceItemEl.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => normalizeText(n.textContent))
          .filter(Boolean)
          .join("")
      : "";
    const sourceInfo = sourceEl
      ? {
          text: sourceRawText || "来源",
          href: absoluteUrl(sourceLinkEl?.getAttribute("href") || ""),
          linkText: normalizeText(sourceLinkEl?.textContent) || "查看原文",
        }
      : null;

    return {
      title,
      url: location.href,
      author,
      authorProfile,
      publishTime,
      browseCount,
      commentCount,
      tip,
      status,
      contentHtml,
      sourceInfo,
      breadcrumb,
      structuredFields,
      activityRegistration,
      topicActions: parseTopicActions(),
      likeCount: parseTopicActions()?.like || "",
      dislikeCount: parseTopicActions()?.dislike || "",
      vote: parseVoteBlock(),
      images: extractImagesFromHtml(contentHtml),
      links: extractLinksFromHtml(contentHtml),
      attachments,
    };
  }


  async function parsePostMeta() {
    try {
      const apiData = await fetchPostDetailApi();
      let dom = {
        title: "",
        url: location.href,
        author: "",
        authorProfile: null,
        publishTime: "",
        browseCount: "",
        commentCount: "",
        tip: "",
        status: "",
        contentHtml: "",
        sourceInfo: null,
        breadcrumb: [],
        structuredFields: null,
        activityRegistration: null,
        topicActions: null,
        likeCount: "",
        dislikeCount: "",
        vote: null,
        images: [],
        links: [],
        attachments: [],
      };

      // API 是主数据源。读取 API 期间页面保持完全静止；之后只对 API 不提供的
      // 补充信息（结构化字段、投票、活动状态、部分附件名称等）做页面读取。
      try {
        dom = { ...dom, ...(await parsePostMetaFromDom({ includeContent: false })) };
      } catch (domError) {
        log(`页面补充信息读取失败，继续使用 API 数据：${domError?.message || domError}`);
      }

      let contentHtml = buildApiContentHtml(
        extractApiPostContent(apiData),
        apiData?.images || [],
        apiData?.videos || [],
        new Map(),
        true
      );

      // 极少数特殊帖 API 正文为空时，完整保留原 DOM 正文抓取作为补充。
      if (!normalizeText(stripHtml(contentHtml)) && !(apiData?.images || []).length && !(apiData?.videos || []).length) {
        const fullDom = await parsePostMetaFromDom({ includeContent: true });
        contentHtml = fullDom.contentHtml;
      }

      const apiAuthor = normalizeText(apiData?.author?.maskName);
      const author = apiAuthor || dom.author || "";
      const authorProfile = dom.authorProfile || {
        name: author || "匿名用户",
        userUrl: "",
        avatar: absoluteUrl(apiData?.author?.faceUrl || ""),
        scores: [],
        medals: [],
        isRealName: false,
        isAuthor: true,
        isOfficial: false,
      };
      if (!authorProfile.name) authorProfile.name = author;
      authorProfile.isAuthor = true;

      const sectionName = normalizeText(apiData?.sectionName);
      const breadcrumb = Array.from(new Set([...(dom.breadcrumb || []), sectionName].filter(Boolean)));
      const structuredFields = mergeStructuredFields(dom.structuredFields, buildApiStructuredFields(apiData));
      const apiActivityRegistration = parseApiActivityRegistration(apiData?.fields);
      const activityRegistration = mergeActivityRegistration(apiActivityRegistration, dom.activityRegistration);
      const apiPublishTime = formatApiTimestamp(apiData?.createTime ?? apiData?.publishTime ?? apiData?.publishTimestamp);
      const apiAttachments = extractAttachmentsFromApi(apiData, {
        ownerType: "post",
        ownerId: getPostUuid(),
        ownerLabel: "正文",
      });
      const attachments = mergeAttachmentLists(apiAttachments, dom.attachments);

      log("帖子正文已通过 API 获取；页面仅用于补充 API 未提供的字段与资源信息");
      return {
        ...dom,
        title: extractApiPostTitle(apiData) || dom.title,
        author,
        authorProfile,
        publishTime: apiPublishTime || dom.publishTime,
        browseCount: apiData?.viewCount == null ? dom.browseCount : String(apiData.viewCount),
        commentCount: apiData?.commentCount == null ? dom.commentCount : String(apiData.commentCount),
        contentHtml,
        breadcrumb,
        structuredFields,
        activityRegistration,
        vote: dom.vote || parseApiVote(apiData?.fields),
        tip: dom.tip,
        status: dom.status,
        sourceInfo: dom.sourceInfo,
        topicActions: dom.topicActions,
        likeCount: firstApiCount(apiData, ["likeCount", "likeNum", "upCount", "supportCount"]) || dom.likeCount,
        dislikeCount: firstApiCount(apiData, ["dislikeCount", "dislikeNum", "unlikeCount", "downCount", "treadCount", "opposeCount"]) || dom.dislikeCount,
        images: extractImagesFromHtml(contentHtml),
        links: extractLinksFromHtml(contentHtml),
        attachments,
        apiAuthorMaskId: apiData?.author?.maskId == null ? "" : String(apiData.author.maskId),
        apiDetail: apiData,
      };
    } catch (error) {
      log(`帖子详情 API 不可用，回退到原有 DOM 抓取：${error?.message || error}`);
      return parsePostMetaFromDom({ includeContent: true });
    }
  }

  async function parseChildComment(card) {
    const contentNode = $(".child-comment-content", card);
    const childContentNode = buildContentNodeForExport(contentNode, card);
    const contentHtml = cloneAndCleanHtml(childContentNode);
    const userNameEl = $(".user-name", card);
    const userUrl = absoluteUrl(userNameEl?.getAttribute("href") || "");
    const author = normalizeText(userNameEl?.textContent);
    const attachments = await extractAttachmentsFromDom(card, {
      ownerType: "reply",
      ownerId: `${normalizeText(userNameEl?.textContent)}|${normalizeText($(".user-publishTime", card)?.textContent)}`,
      ownerLabel: `楼中楼 · ${author || "匿名用户"}`,
    });
    return {
      author,
      maskId: extractMaskIdFromUrl(userUrl),
      userUrl,
      time: normalizeText($(".user-publishTime", card)?.textContent),
      likeCount: normalizeText($(".user-isLike .txt", card)?.textContent),
      dislikeCount: normalizeText($(".user-isDislike .txt, .user-dislike .txt", card)?.textContent),
      isAuthor: Boolean($(".author-cn", card)),
      isRealName: Boolean($(".real-name", card)),
      isOfficial: hasPubUserIcon(card) || hasPubUserIcon(userNameEl),
      contentHtml,
      images: extractImagesFromHtml(contentHtml),
      links: extractLinksFromHtml(contentHtml),
      attachments,
    };
  }

  async function parseTopCommentShell(card) {
    const contentNode = $(":scope > .right > .right-top .comment-content", card) || $(".right-top .comment-content", card);
    const topContentNode = buildContentNodeForExport(contentNode, card);
    const contentHtml = cloneAndCleanHtml(topContentNode);
    const leftNode = getDirectChildByClass(card, "left") || $(".user-left", card)?.closest(".left") || card;
    const userProfile = parseUserProfile(leftNode);
    const userUrl = absoluteUrl($(".comment-header .user-name", card)?.getAttribute("href") || userProfile?.userUrl || "");
    const id = getTopCommentId(card);
    const floor = normalizeText($(".comment-header .nc-floor .text, .nc-floor .text", card)?.textContent);
    const attachments = await extractAttachmentsFromDom(card, {
      ownerType: "comment",
      ownerId: id,
      ownerLabel: floor || "一级评论",
    });
    return {
      id,
      floor,
      author: cleanNameText($(".comment-header .user-name", card)) || userProfile?.name || "",
      maskId: extractMaskIdFromUrl(userUrl),
      userUrl,
      authorProfile: userProfile,
      time: normalizeText($(".comment-header .user-publishTime", card)?.textContent),
      likeCount: normalizeText($(".comment-header .user-isLike .txt", card)?.textContent),
      dislikeCount: normalizeText($(".comment-header .user-isDislike .txt, .comment-header .user-dislike .txt", card)?.textContent),
      replyCount: normalizeText($(".comment-bottom .comment-num", card)?.textContent) || "0",
      isAuthor: Boolean($(".comment-header .author-cn", card)),
      isRealName: Boolean($(".real-name", leftNode)) || Boolean($(".comment-header .real-name", card)),
      isOfficial: hasPubUserIcon($(".comment-header", card)) || Boolean(userProfile?.isOfficial),
      isPinned: Boolean($(".comment-set-top", card)),
      contentHtml,
      images: extractImagesFromHtml(contentHtml),
      links: extractLinksFromHtml(contentHtml),
      attachments,
      childComments: [],
    };
  }

  function keyOfChildComment(comment) {
    return `${comment.author}|${comment.time}|${normalizeText(stripHtml(comment.contentHtml)).slice(0, 120)}`;
  }

  function stripHtml(html) {
    const box = document.createElement("div");
    box.innerHTML = html || "";
    return box.innerText || "";
  }  async function parseCurrentCommentPage(pageNo) {
    const cards = getCommentCards();
    log(`解析一级评论第 ${pageNo} 页：${cards.length} 条`);
    const comments = [];

    // v1.16：整页一次快速预热，替代逐条评论滚动。
    await fastWarmCommentCards(cards, { maxPositions: 14, delay: 30, waitStable: true, loadingTimeout: 700 });
    await repairMissingLazyAssets(cards, { maxRounds: 2, maxPositions: 18, delay: 40, stableTimeout: 850 });

    // v1.16：楼中楼“查看全部”和楼中楼分页按当前页批量处理，避免每条评论串行等待。
    const childMap = await collectChildCommentsForPage(cards);

    // 最后再做一次轻量预热，捕获批量展开/翻页后新注入的头像、表情和图片。
    await fastWarmCommentCards(cards, { maxPositions: 10, delay: 22, waitStable: false, loadingTimeout: 420 });
    await repairMissingLazyAssets(cards, { maxRounds: 1, maxPositions: 12, delay: 30, stableTimeout: 520 });
    // v1.25：评论/楼中楼里可能有未播放视频，尝试捕获真实 mp4 下载地址。
    // 视频不再主动模拟点击下载，避免触发浏览器下载或后台消息异常。

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      annotateLoadedResourceSnapshot(card);
      ensureSnapshotImages(card);
      const top = await parseTopCommentShell(card);
      top.childComments = childMap.get(card) || [];
      comments.push(top);
      log(`已解析 ${top.floor || `第${i + 1}条`}：楼中楼 ${top.childComments.length} 条`);
    }

    return comments;
  }

  function getMainPagerNextButton() {
    return $("#comment-pager .btn-next") || $(".comment-pager .btn-next");
  }

  async function goToFirstCommentPage() {
    const pager = $("#comment-pager, .comment-pager");
    if (!pager) return;
    const active = $(".el-pager .is-active", pager);
    if (normalizeText(active?.textContent) === "1") return;
    const first = $$(".el-pager .number", pager).find((li) => normalizeText(li.textContent) === "1");
    if (!first) return;
    const oldSig = commentPageSignature();
    log("切回一级评论第 1 页");
    first.click();
    await waitForCommentPageChange(oldSig);
  }

  function getTotalMainPages() {
    const pager = $("#comment-pager, .comment-pager");
    if (!pager) return 1;
    const nums = $$(".el-pager .number", pager)
      .map((li) => Number(normalizeText(li.textContent)))
      .filter((n) => Number.isFinite(n) && n > 0);
    const jumpInput = $(".el-pagination__jump input, input.el-input__inner", pager);
    const maxAttr = Number(jumpInput?.getAttribute("max") || 0);
    if (Number.isFinite(maxAttr) && maxAttr > 0) nums.push(maxAttr);
    return Math.max(1, ...nums);
  }


  function getCurrentMainPage() {
    const pager = $("#comment-pager, .comment-pager");
    if (!pager) return 1;
    const active = $(".el-pager .is-active", pager);
    const n = Number(normalizeText(active?.textContent));
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function getFloorNumber(floorText) {
    const m = String(floorText || "").match(/(\d+)/);
    return m ? Number(m[1]) : NaN;
  }

  function captureReadingPosition() {
    const page = getCurrentMainPage();
    const cards = getCommentCards();
    let best = null;
    let bestScore = Infinity;
    const anchorY = Math.min(220, Math.max(96, window.innerHeight * 0.22));

    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
      const score = Math.abs(rect.top - anchorY);
      if (score < bestScore) {
        bestScore = score;
        best = card;
      }
    }

    const floor = best ? normalizeText($(".nc-floor .text", best)?.textContent) : "";
    const id = best ? getTopCommentId(best) : "";
    return { page, floor, id, scrollY: window.scrollY };
  }

  async function goToMainCommentPage(targetPage) {
    const page = Math.max(1, Number(targetPage) || 1);
    const pager = $("#comment-pager, .comment-pager");
    if (!pager) return;

    for (let guard = 0; guard < 220; guard++) {
      const current = getCurrentMainPage();
      if (current === page) return;

      const visibleTarget = $$(".el-pager .number", pager)
        .find((li) => Number(normalizeText(li.textContent)) === page);
      const oldSig = commentPageSignature();

      if (visibleTarget) {
        visibleTarget.click();
      } else if (current > page) {
        const prev = $(".btn-prev", pager);
        if (!prev || isDisabled(prev)) break;
        prev.click();
      } else {
        const next = $(".btn-next", pager);
        if (!next || isDisabled(next)) break;
        next.click();
      }

      await waitForCommentPageChange(oldSig);
    }
  }

  async function restoreReadingPosition(pos) {
    if (!pos) return;
    const originalPage = pos.page || 1;
    if (getCurrentMainPage() !== originalPage) {
      await goToMainCommentPage(originalPage);
      await waitFor(() => getCommentCards().length > 0 || !$("#comment-pager, .comment-pager"), {
        timeout: 8000,
        interval: 120,
        label: "恢复评论页",
      });
    }

    // 之前记录过精确滚动位置时直接恢复像素值：即使补充抓取完全没有移动过页面，
    // 也不会因为锚点对齐而把用户本来正在看的位置偏移几十像素。
    if (Number.isFinite(pos.scrollY)) {
      window.scrollTo(0, pos.scrollY);
      return;
    }

    let target = null;
    if (pos.id) target = getCommentCards().find((card) => getTopCommentId(card) === pos.id) || null;
    if (!target && pos.floor) {
      target = getCommentCards().find((card) => normalizeText($(".nc-floor .text", card)?.textContent) === pos.floor) || null;
    }

    if (target) {
      try { target.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" }); } catch (_) {}
      window.scrollBy(0, -90);
    }
  }

  function normalizeCommentOrder(comments) {
    const source = (comments || []).map((c, idx) => ({ c, idx }));
    const pinned = source.filter((item) => item.c?.isPinned);
    const regular = source.filter((item) => !item.c?.isPinned);
    const withNums = regular.map((item) => ({ ...item, n: getFloorNumber(item.c.floor) })).filter((item) => Number.isFinite(item.n));
    if (withNums.length < 2) return [...pinned, ...regular].map((item) => item.c);

    let descPairs = 0;
    let ascPairs = 0;
    for (let i = 1; i < withNums.length; i++) {
      if (withNums[i - 1].n > withNums[i].n) descPairs += 1;
      if (withNums[i - 1].n < withNums[i].n) ascPairs += 1;
    }

    if (descPairs <= ascPairs) return [...pinned, ...regular].map((item) => item.c);
    setStepProgress("comments", "检测到倒序，导出时按楼层正序整理", 100);
    regular.sort((a, b) => {
      const na = getFloorNumber(a.c.floor);
      const nb = getFloorNumber(b.c.floor);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return a.idx - b.idx;
    });
    return [...pinned, ...regular].map((item) => item.c);
  }

  async function collectAllCommentsFromDom() {
    await goToFirstCommentPage();
    const all = [];
    const seenTop = new Set();
    const totalPages = getTotalMainPages();
    setStepRunning("comments", `预计 ${totalPages} 页`, 0);

    for (let pageNo = 1; pageNo <= 200; pageNo++) {
      // 每页开始时立即更新进度（第一页也能即时显示，不必等处理完才刷新）
      const pctStart = Math.min(99, ((pageNo - 1) / Math.max(1, totalPages)) * 100);
      setStepProgress("comments", `第 ${pageNo}/${totalPages} 页…`, pctStart);

      await waitFor(() => getCommentCards().length > 0 || !$("#comment-pager, .comment-pager"), {
        timeout: 10000,
        label: "评论列表加载",
      });

      const pageComments = await parseCurrentCommentPage(pageNo);
      for (const c of pageComments) {
        const key = c.id || `${c.floor}|${c.author}|${c.time}|${normalizeText(stripHtml(c.contentHtml)).slice(0, 80)}`;
        if (!seenTop.has(key)) {
          seenTop.add(key);
          all.push(c);
        }
      }

      // 页处理完后再更新为精确数字
      const pct = Math.min(100, (pageNo / Math.max(1, totalPages)) * 100);
      setStepProgress("comments", `第 ${pageNo}/${totalPages} 页 · 已抓 ${all.length} 条`, pct);

      const next = getMainPagerNextButton();
      if (!next || isDisabled(next)) {
        log("一级评论已到最后一页");
        break;
      }

      const oldSig = commentPageSignature();
      log(`进入一级评论下一页，当前累计 ${all.length} 条`);
      next.click();
      await waitForCommentPageChange(oldSig);
    }

    return normalizeCommentOrder(all);
  }


  function formatApiFloor(value) {
    const n = getFloorNumber(value);
    if (!Number.isFinite(n) || n <= 0) return "";
    const text = normalizeText(String(value));
    if (/楼|#/.test(text)) return text;
    return `${n}楼`;
  }

  function parseTopCommentSupplement(card) {
    if (!card) return null;
    const id = getTopCommentId(card);
    const leftNode = getDirectChildByClass(card, "left") || $(".user-left", card)?.closest(".left") || card;
    const authorProfile = parseUserProfile(leftNode);
    const authorEl = $(".comment-header .user-name", card);
    const author = cleanNameText(authorEl) || authorProfile?.name || "";
    const userUrl = absoluteUrl(authorEl?.getAttribute("href") || authorProfile?.userUrl || "");
    return {
      id,
      floor: normalizeText($(".comment-header .nc-floor .text, .nc-floor .text", card)?.textContent),
      author,
      maskId: extractMaskIdFromUrl(userUrl),
      userUrl,
      authorProfile,
      time: normalizeText($(".comment-header .user-publishTime", card)?.textContent),
      replyCount: normalizeText($(".comment-bottom .comment-num", card)?.textContent) || "0",
      isAuthor: Boolean($(".comment-header .author-cn", card)),
      isRealName: Boolean($(".real-name", leftNode)) || Boolean($(".comment-header .real-name", card)),
      isOfficial: hasPubUserIcon($(".comment-header", card)) || Boolean(authorProfile?.isOfficial),
      isPinned: Boolean($(".comment-set-top", card)),
    };
  }

  async function collectDomCommentSupplements(apiCommentIds = new Set()) {
    const supplements = new Map();
    const recoveredComments = new Map();
    const knownApiIds = apiCommentIds instanceof Set
      ? apiCommentIds
      : new Set(Array.from(apiCommentIds || [], (id) => String(id || "")).filter(Boolean));
    try {
      await goToFirstCommentPage();
      const totalPages = Math.max(1, getTotalMainPages());
      for (let pageNo = 1; pageNo <= Math.min(200, totalPages); pageNo++) {
        await waitFor(() => getCommentCards().length > 0 || !$("#comment-pager, .comment-pager"), {
          timeout: 8000,
          label: "评论补充信息加载",
        });
        const cards = getCommentCards();
        const missingCards = cards.filter((card) => {
          const id = getTopCommentId(card);
          return id && !knownApiIds.has(String(id));
        });
        // API 已返回的评论：只静态读取当前已渲染的置顶标记等补充字段，不滚动、不预热、
        // 不给页面节点打临时标记，页面保持不动。
        // 置顶、实名等特殊评论可能只出现在页面 DOM 而不在常规评论 API 的 list 中；
        // 只有这些 API 缺失的卡片才预热懒加载资源并读取完整正文/楼中楼，读取后恢复阅读位置。
        if (missingCards.length) {
          await fastWarmCommentCards(missingCards, { maxPositions: 6, delay: 24, waitStable: false, loadingTimeout: 460 });
          await repairMissingLazyAssets(missingCards, { maxRounds: 1, maxPositions: 10, delay: 30, stableTimeout: 560 });
        }
        for (const card of cards) {
          const id = getTopCommentId(card);
          if (!id) continue;

          if (!knownApiIds.has(String(id))) {
            annotateLoadedResourceSnapshot(card);
            ensureSnapshotImages(card);
            const recovered = await parseTopCommentShell(card);
            const visibleChildren = [];
            const seenChildren = new Set();
            for (const childCard of $$(".child-comment-card", card)) {
              const child = await parseChildComment(childCard);
              const key = keyOfChildComment(child);
              if (!seenChildren.has(key)) {
                seenChildren.add(key);
                visibleChildren.push(child);
              }
            }
            recovered.childComments = visibleChildren;
            recovered.sortTime = parseCommentTimeMs(recovered.time);
            recoveredComments.set(String(id), recovered);
            supplements.set(String(id), recovered);
            continue;
          }

          const item = parseTopCommentSupplement(card);
          if (!item?.id) continue;
          item.attachments = await extractAttachmentsFromDom(card, {
            ownerType: "comment",
            ownerId: String(item.id),
            ownerLabel: item.floor || "一级评论",
          });
          supplements.set(String(item.id), item);
        }
        const recoveredText = recoveredComments.size ? ` · 补回 ${recoveredComments.size} 条页面独有评论` : "";
        setStepProgress("comments", `API 内容已获取 · 补充页面信息 ${pageNo}/${totalPages}${recoveredText}`, 82 + (pageNo / totalPages) * 13);
        const next = getMainPagerNextButton();
        if (!next || isDisabled(next) || pageNo >= totalPages) break;
        const oldSig = commentPageSignature();
        next.click();
        await waitForCommentPageChange(oldSig);
      }
    } catch (error) {
      log(`评论 DOM 补充信息读取失败，继续使用 API 数据：${error?.message || error}`);
    }
    return { supplements, recoveredComments };
  }

  function extractTopCommentsFromApiPage(data) {
    const comments = [];
    const seenObjects = new WeakSet();
    const seenIds = new Set();
    const ignoredKeys = new Set(["commentReplyList", "replyList", "emojiData", "images", "videos", "attachments", "fields"]);

    const visit = (value, context = "", depth = 0) => {
      if (!value || depth > 5) return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item, context, depth + 1);
        return;
      }
      if (typeof value !== "object" || seenObjects.has(value)) return;
      seenObjects.add(value);

      const id = value.commentId == null ? "" : String(value.commentId);
      const isReply = value.commentReplyId != null && String(value.commentReplyId) !== "";
      const looksLikeTopComment = Boolean(id && !isReply && (
        Object.prototype.hasOwnProperty.call(value, "content") ||
        Object.prototype.hasOwnProperty.call(value, "commentReplyList") ||
        Object.prototype.hasOwnProperty.call(value, "floor")
      ));
      if (looksLikeTopComment && !seenIds.has(id)) {
        seenIds.add(id);
        comments.push(value);
      }

      for (const [key, child] of Object.entries(value)) {
        if (ignoredKeys.has(key)) continue;
        // 常规 list、置顶/实名/特殊评论字段都继续检查；与评论无关的大对象限制深度。
        const nextDepth = /comment|top|pin|real|special|list/i.test(`${context}.${key}`) ? depth + 1 : depth + 2;
        visit(child, `${context}.${key}`, nextDepth);
      }
    };

    visit(data);
    return comments;
  }

  function dedupeApiTopComments(comments) {
    const seen = new Set();
    return (comments || []).filter((comment) => {
      const id = comment?.commentId == null ? "" : String(comment.commentId);
      const key = id || `${comment?.maskName || ""}|${comment?.createTime || ""}|${normalizeText(comment?.content).slice(0, 100)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async function fetchAllCommentsApiRaw() {
    const first = await fetchCommentsPageApi(1, 50);
    const emojiMap = new Map();
    mergeEmojiData(emojiMap, first?.emojiData);
    const totalPages = Math.max(1, Number(first?.page?.totalPages || 1));
    const comments = extractTopCommentsFromApiPage(first);
    let donePages = 1;
    setStepProgress("comments", `API 第 1/${totalPages} 页 · ${comments.length} 条`, Math.min(55, 55 / totalPages));

    const pageNumbers = [];
    for (let page = 2; page <= totalPages; page++) pageNumbers.push(page);
    await runLimited(pageNumbers, 6, async (page) => {
      const data = await fetchCommentsPageApi(page, 50);
      comments.push(...extractTopCommentsFromApiPage(data));
      mergeEmojiData(emojiMap, data?.emojiData);
      donePages += 1;
      setStepProgress("comments", `API 第 ${donePages}/${totalPages} 页 · ${comments.length} 条`, Math.min(58, (donePages / totalPages) * 58));
    });
    return { comments: dedupeApiTopComments(comments), emojiMap, page: first?.page || {} };
  }

  async function fetchAllApiRepliesForComment(comment, emojiMap) {
    const commentId = comment?.commentId == null ? "" : String(comment.commentId);
    if (!commentId) return [...(comment?.commentReplyList?.list || [])];

    let first = comment?.commentReplyList || null;
    let firstList = [...(first?.list || [])];
    const knownTotal = Number(first?.page?.totalRows || firstList.length || 0);
    let pageSize = Math.max(1, Number(first?.page?.pageSize || 10));
    let totalPages = Math.max(1, Number(first?.page?.totalPages || Math.ceil(knownTotal / pageSize) || 1));

    // 首屏只返回了部分楼中楼、但没有正确 totalPages 时，主动用接口重取第一页。
    if ((!first || (knownTotal > firstList.length && totalPages <= 1)) && knownTotal > 0) {
      first = await fetchCommentRepliesPageApi(commentId, 1, 50);
      firstList = [...(first?.list || [])];
      pageSize = Math.max(1, Number(first?.page?.pageSize || 50));
      totalPages = Math.max(1, Number(first?.page?.totalPages || Math.ceil(Number(first?.page?.totalRows || firstList.length) / pageSize) || 1));
      mergeEmojiData(emojiMap, first?.emojiData);
    }

    const replies = [...firstList];
    const pageNumbers = [];
    for (let page = 2; page <= totalPages; page++) pageNumbers.push(page);
    for (const page of pageNumbers) {
      const data = await fetchCommentRepliesPageApi(commentId, page, pageSize);
      replies.push(...(data?.list || []));
      mergeEmojiData(emojiMap, data?.emojiData);
    }

    return dedupeApiReplies(replies);
  }

  function dedupeApiReplies(replies) {
    const seen = new Set();
    return (replies || []).filter((reply) => {
      const key = String(reply?.commentReplyId || `${reply?.maskId || ""}|${reply?.createTime || ""}|${normalizeText(reply?.content).slice(0, 100)}`);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async function fetchAllApiRepliesByCommentId(commentId, emojiMap) {
    const id = commentId == null ? "" : String(commentId);
    if (!id) return [];
    const first = await fetchCommentRepliesPageApi(id, 1, 50);
    mergeEmojiData(emojiMap, first?.emojiData);
    const replies = [...(first?.list || [])];
    const totalPages = Math.max(1, Number(first?.page?.totalPages || Math.ceil(Number(first?.page?.totalRows || replies.length) / Math.max(1, Number(first?.page?.pageSize || 50))) || 1));
    for (let page = 2; page <= totalPages; page++) {
      const data = await fetchCommentRepliesPageApi(id, page, Math.max(1, Number(first?.page?.pageSize || 50)));
      replies.push(...(data?.list || []));
      mergeEmojiData(emojiMap, data?.emojiData);
    }
    return dedupeApiReplies(replies);
  }

  function isApiCommentPinned(comment) {
    const fields = ["isPinned", "isTop", "isSticky", "isSetTop", "isTopComment", "isTopFlag", "topFlag", "pinned", "sticky", "setTop", "topped"];
    return fields.some((key) => {
      const value = comment?.[key];
      if (value === true || value === 1) return true;
      return typeof value === "string" && /^(?:true|1|yes|y)$/i.test(value.trim());
    });
  }

  function mergeApiAuthorProfile(name, faceUrl, supplement, isAuthor) {
    const source = supplement?.authorProfile || {};
    return {
      ...source,
      name: source.name || name || "匿名用户",
      userUrl: supplement?.userUrl || source.userUrl || "",
      avatar: absoluteUrl(faceUrl || source.avatar || ""),
      scores: Array.isArray(source.scores) ? source.scores : [],
      medals: Array.isArray(source.medals) ? source.medals : [],
      isRealName: Boolean(supplement?.isRealName || source.isRealName),
      isAuthor: Boolean(isAuthor || supplement?.isAuthor || source.isAuthor),
      isOfficial: Boolean(supplement?.isOfficial || source.isOfficial),
    };
  }

  function convertApiReply(reply, parentComment, emojiMap, authorMaskId) {
    const author = normalizeText(reply?.maskName) || "匿名用户";
    const maskId = reply?.maskId == null ? "" : String(reply.maskId);
    const isAuthor = Boolean(authorMaskId && maskId && maskId === String(authorMaskId));
    const contentHtml = buildApiContentHtml(
      reply?.content || "",
      parentComment?.images || [],
      parentComment?.videos || [],
      emojiMap,
      false
    );
    const ownerId = reply?.commentReplyId == null ? `${author}|${reply?.createTime || ""}` : String(reply.commentReplyId);
    const attachments = extractAttachmentsFromApi(reply, {
      ownerType: "reply",
      ownerId,
      ownerLabel: `楼中楼 · ${author}`,
    });
    return {
      author,
      maskId,
      userUrl: "",
      time: formatApiTimestamp(reply?.createTime),
      likeCount: firstApiCount(reply, ["likeCount", "likeNum", "upCount", "supportCount"]),
      dislikeCount: firstApiCount(reply, ["dislikeCount", "dislikeNum", "unlikeCount", "downCount", "treadCount", "opposeCount"]),
      isAuthor,
      isRealName: false,
      isOfficial: false,
      contentHtml,
      images: extractImagesFromHtml(contentHtml),
      links: extractLinksFromHtml(contentHtml),
      attachments,
      sortTime: apiTimestampMs(reply?.createTime),
    };
  }

  function convertApiTopComment(comment, replies, emojiMap, authorMaskId, supplement) {
    const id = comment?.commentId == null ? "" : String(comment.commentId);
    const author = normalizeText(comment?.maskName) || supplement?.author || "匿名用户";
    const maskId = comment?.maskId == null ? "" : String(comment.maskId);
    const isAuthor = Boolean(
      supplement?.isAuthor ||
      (authorMaskId && maskId && maskId === String(authorMaskId))
    );
    const contentHtml = buildApiContentHtml(
      comment?.content || "",
      comment?.images || [],
      comment?.videos || [],
      emojiMap,
      true
    );
    const childComments = (replies || [])
      .map((reply) => convertApiReply(reply, comment, emojiMap, authorMaskId))
      .sort((a, b) => {
        const aa = Number.isFinite(a.sortTime) ? a.sortTime : Number.MAX_SAFE_INTEGER;
        const bb = Number.isFinite(b.sortTime) ? b.sortTime : Number.MAX_SAFE_INTEGER;
        return aa - bb;
      });
    const replyCount = Number(comment?.commentReplyList?.page?.totalRows || childComments.length || 0);
    const attachments = mergeAttachmentLists(extractAttachmentsFromApi(comment, {
      ownerType: "comment",
      ownerId: id,
      ownerLabel: formatApiFloor(comment?.floor) || "一级评论",
    }), supplement?.attachments);
    return {
      id,
      floor: formatApiFloor(comment?.floor) || supplement?.floor || "",
      author,
      maskId: maskId || supplement?.maskId || "",
      userUrl: supplement?.userUrl || "",
      authorProfile: mergeApiAuthorProfile(author, comment?.faceUrl, supplement, isAuthor),
      time: formatApiTimestamp(comment?.createTime) || supplement?.time || "",
      likeCount: firstApiCount(comment, ["likeCount", "likeNum", "upCount", "supportCount"]),
      dislikeCount: firstApiCount(comment, ["dislikeCount", "dislikeNum", "unlikeCount", "downCount", "treadCount", "opposeCount"]),
      replyCount: String(Math.max(replyCount, childComments.length)),
      isAuthor,
      isRealName: Boolean(supplement?.isRealName),
      isOfficial: Boolean(supplement?.isOfficial),
      // 置顶标记以页面为准（API 若返回明确的置顶字段也一并识别），不能因为走 API 而丢失。
      isPinned: Boolean(isApiCommentPinned(comment) || supplement?.isPinned),
      contentHtml,
      images: extractImagesFromHtml(contentHtml),
      links: extractLinksFromHtml(contentHtml),
      attachments,
      childComments,
      sortTime: apiTimestampMs(comment?.createTime),
    };
  }

  function mergeUniqueChildComments(...lists) {
    const merged = [];
    const seen = new Set();
    for (const list of lists) {
      for (const child of list || []) {
        const key = keyOfChildComment(child);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(child);
      }
    }
    return merged;
  }

  function topCommentIdentity(comment) {
    const id = comment?.id == null ? "" : String(comment.id);
    if (id) return `id:${id}`;
    return `fallback:${comment?.author || ""}|${comment?.time || ""}|${normalizeText(stripHtml(comment?.contentHtml || "")).slice(0, 120)}`;
  }

  function mergeUniqueTopComments(primary, recovered) {
    const merged = [];
    const seen = new Set();
    for (const list of [primary || [], recovered || []]) {
      for (const comment of list) {
        const key = topCommentIdentity(comment);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(comment);
      }
    }
    return merged;
  }

  async function hydrateRecoveredDomComment(comment, emojiMap, authorMaskId) {
    const id = comment?.id == null ? "" : String(comment.id);
    const visibleChildren = [...(comment?.childComments || [])];
    const expectedCount = Math.max(parseCountNumber(comment?.replyCount), visibleChildren.length);
    if (!id || expectedCount <= 0) {
      comment.replyCount = String(expectedCount);
      return comment;
    }

    try {
      const replies = await fetchAllApiRepliesByCommentId(id, emojiMap);
      const apiChildren = replies.map((reply) => convertApiReply(reply, comment, emojiMap, authorMaskId, false));
      comment.childComments = mergeUniqueChildComments(visibleChildren, apiChildren).sort((a, b) => {
        const aa = getCommentSortTime(a);
        const bb = getCommentSortTime(b);
        return (Number.isFinite(aa) ? aa : Number.MAX_SAFE_INTEGER) - (Number.isFinite(bb) ? bb : Number.MAX_SAFE_INTEGER);
      });
      comment.replyCount = String(Math.max(expectedCount, comment.childComments.length));
    } catch (error) {
      // 页面已经显示的楼中楼仍保留；单个特殊评论的楼中楼接口失败不能让整次导出失败。
      comment.childComments = visibleChildren;
      comment.replyCount = String(Math.max(expectedCount, visibleChildren.length));
      log(`页面独有评论 ${id} 的楼中楼 API 获取失败，已保留页面可见回复：${error?.message || error}`);
    }
    return comment;
  }

  function parseCommentTimeMs(value, now = new Date()) {
    if (typeof value === "number") return apiTimestampMs(value);
    const text = normalizeText(value);
    if (!text) return NaN;

    const relative = text.match(/(\d+)\s*(秒|分钟|小时|天)前/);
    if (relative) {
      const amount = Number(relative[1]);
      const unitMs = { 秒: 1000, 分钟: 60_000, 小时: 3_600_000, 天: 86_400_000 }[relative[2]];
      return now.getTime() - amount * unitMs;
    }
    if (/刚刚/.test(text)) return now.getTime();

    const timeOnly = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (/今天/.test(text) && timeOnly) {
      return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(timeOnly[1]), Number(timeOnly[2]), Number(timeOnly[3] || 0)).getTime();
    }
    if (/昨天/.test(text) && timeOnly) {
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, Number(timeOnly[1]), Number(timeOnly[2]), Number(timeOnly[3] || 0)).getTime();
    }

    const normalized = text
      .replace(/[年/.]/g, "-")
      .replace(/月/g, "-")
      .replace(/日/g, " ")
      .replace(/时/g, ":")
      .replace(/分/g, ":")
      .replace(/秒/g, "")
      .replace(/\s+/g, " ")
      .trim();

    const full = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (full) {
      return new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]), Number(full[4] || 0), Number(full[5] || 0), Number(full[6] || 0)).getTime();
    }

    const short = normalized.match(/^(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (short) {
      let candidate = new Date(now.getFullYear(), Number(short[1]) - 1, Number(short[2]), Number(short[3] || 0), Number(short[4] || 0), Number(short[5] || 0));
      // 跨年帖子常省略年份；若解析结果显著晚于当前时间，视为上一年。
      if (candidate.getTime() > now.getTime() + 31 * 86_400_000) {
        candidate = new Date(now.getFullYear() - 1, Number(short[1]) - 1, Number(short[2]), Number(short[3] || 0), Number(short[4] || 0), Number(short[5] || 0));
      }
      return candidate.getTime();
    }

    const parsed = Date.parse(normalized.replace(/-/g, "/"));
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function getCommentSortTime(comment) {
    const explicit = Number(comment?.sortTime);
    if (Number.isFinite(explicit)) return explicit;
    return parseCommentTimeMs(comment?.time);
  }

  function ensureCommentFloorsByTime(comments) {
    const source = (comments || []).map((comment, index) => ({ comment, index }));
    const pinned = source.filter((item) => item.comment?.isPinned);
    const ordered = source.filter((item) => !item.comment?.isPinned)
      .sort((a, b) => {
        const aTime = getCommentSortTime(a.comment);
        const bTime = getCommentSortTime(b.comment);
        const aa = Number.isFinite(aTime) ? aTime : Number.MAX_SAFE_INTEGER;
        const bb = Number.isFinite(bTime) ? bTime : Number.MAX_SAFE_INTEGER;
        return aa - bb || a.index - b.index;
      });
    if (!ordered.length) return pinned.map((item) => item.comment);

    const offsets = [];
    for (let index = 0; index < ordered.length; index++) {
      const floor = getFloorNumber(ordered[index].comment.floor);
      if (Number.isFinite(floor) && floor > 0) offsets.push(floor - index);
    }
    offsets.sort((a, b) => a - b);
    const inferredOffset = offsets.length ? Math.round(offsets[Math.floor(offsets.length / 2)]) : 2;
    const used = new Set(
      ordered.map((item) => getFloorNumber(item.comment.floor)).filter((floor) => Number.isFinite(floor) && floor > 0)
    );

    let added = 0;
    for (let index = 0; index < ordered.length; index++) {
      const comment = ordered[index].comment;
      if (Number.isFinite(getFloorNumber(comment.floor))) continue;
      let floor = Math.max(1, index + inferredOffset);
      while (used.has(floor)) floor += 1;
      used.add(floor);
      comment.floor = `${floor}楼`;
      added += 1;
    }
    if (added) log(`已根据发言时间自动补充 ${added} 条评论的楼层号`);

    const regular = ordered.map((item) => item.comment).sort((a, b) => {
      const aa = getFloorNumber(a.floor);
      const bb = getFloorNumber(b.floor);
      if (Number.isFinite(aa) && Number.isFinite(bb) && aa !== bb) return aa - bb;
      return 0;
    });
    // 置顶回复保持网页原始楼层文本（包括空楼层），只调整显示位置。
    return [...pinned.map((item) => item.comment), ...regular];
  }

  async function collectAllCommentsFromApi(post) {
    setStepProgress("comments", "通过 API 获取评论…", 2);
    const { comments: rawComments, emojiMap } = await fetchAllCommentsApiRaw();
    const replyMap = new Map();
    let completed = 0;
    await runLimited(rawComments, 6, async (comment) => {
      const id = comment?.commentId == null ? "" : String(comment.commentId);
      const replies = await fetchAllApiRepliesForComment(comment, emojiMap);
      replyMap.set(id, replies);
      completed += 1;
      setStepProgress("comments", `API 楼中楼 ${completed}/${rawComments.length}`, 58 + (completed / Math.max(1, rawComments.length)) * 22);
    });

    // API 拉取阶段页面完全静止。主体数据到齐后，再补充 API 不提供的置顶标记、
    // 用户资料徽章等页面信息，并把只出现在页面的特殊评论对账补回。
    const apiCommentIds = new Set(rawComments.map((comment) => comment?.commentId == null ? "" : String(comment.commentId)).filter(Boolean));
    const domResult = await collectDomCommentSupplements(apiCommentIds);
    const supplements = domResult.supplements;
    const authorMaskId = post?.apiAuthorMaskId || post?.apiDetail?.author?.maskId || "";
    const seen = new Set();
    const converted = [];
    for (const raw of rawComments) {
      const id = raw?.commentId == null ? "" : String(raw.commentId);
      const key = id || `${raw?.maskName || ""}|${raw?.createTime || ""}|${normalizeText(raw?.content).slice(0, 100)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      converted.push(convertApiTopComment(
        raw,
        replyMap.get(id) || [],
        emojiMap,
        authorMaskId,
        supplements.get(id)
      ));
    }

    const recovered = Array.from(domResult.recoveredComments.values());
    if (recovered.length) {
      await runLimited(recovered, 4, async (comment) => hydrateRecoveredDomComment(comment, emojiMap, authorMaskId));
      log(`已根据页面与 API 的评论 ID 对账补回 ${recovered.length} 条评论`);
    }
    const merged = mergeUniqueTopComments(converted, recovered);
    const recoveredText = recovered.length ? `，页面补回 ${recovered.length} 条` : "";
    setStepProgress("comments", `API 已获取 ${converted.length} 条一级评论${recoveredText}`, 98);
    return ensureCommentFloorsByTime(merged);
  }

  async function collectAllComments(post) {
    try {
      if (!getPostUuid()) throw new Error("未找到帖子 uuid");
      const comments = await collectAllCommentsFromApi(post);
      log(`评论已通过 API 获取：${comments.length} 条一级评论`);
      return comments;
    } catch (error) {
      log(`评论 API 不可用，回退到原有 DOM 抓取：${error?.message || error}`);
      setStepProgress("comments", "API 不可用，切换原有页面抓取…", 0);
      return ensureCommentFloorsByTime(await collectAllCommentsFromDom());
    }
  }

  // ─── 图片格式推断（content.js 内使用，与 background.js 保持一致）───
  function inferImageMime(url, headerMime = "", bytes = null) {
    const header = String(headerMime || "").split(";")[0].trim().toLowerCase();
    if (header.startsWith("image/")) return header === "image/jpg" ? "image/jpeg" : header;

    if (bytes && bytes.length >= 12) {
      if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
      if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
      if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
      if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
          bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
      if (bytes[0] === 0x3c && bytes[1] === 0x73 && bytes[2] === 0x76 && bytes[3] === 0x67) return "image/svg+xml";
    }

    const clean = String(url || "").split("?")[0].split("#")[0].toLowerCase();
    if (clean.includes(".gif")) return "image/gif";
    if (clean.includes(".png")) return "image/png";
    if (clean.includes(".webp")) return "image/webp";
    if (clean.includes(".svg")) return "image/svg+xml";
    if (clean.includes(".jpg") || clean.includes(".jpeg")) return "image/jpeg";
    return "image/png";
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  async function fetchImageAsDataUrlInPage(url) {
    // 先 include：适配登录态/内部 CDN；若 CORS 凭证模式失败，再 omit。
    // 这样能覆盖后续页头像、部分表情包和非公开缩略图。
    const attempts = [
      { credentials: "include", cache: "force-cache" },
      { credentials: "include", cache: "reload" },
      { credentials: "omit", cache: "force-cache" },
      { credentials: "omit", cache: "reload" },
    ];
    let lastError = null;
    for (const options of attempts) {
      try {
        const response = await fetch(url, {
          credentials: options.credentials,
          cache: options.cache,
          redirect: "follow",
          referrer: location.href,
          referrerPolicy: "strict-origin-when-cross-origin",
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const contentType = response.headers.get("content-type") || "";
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer.slice(0, 16));
        const mime = inferImageMime(url, contentType, bytes);
        return `data:${mime};base64,${arrayBufferToBase64(buffer)}`;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("fetch failed");
  }

  function extensionMessage(payload) {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, error: "chrome.runtime.sendMessage unavailable" });
        return;
      }
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(response || { ok: false, error: "empty response" });
        }
      });
    });
  }

  const imageDataUrlCache = new Map();

  async function imageToDataUrl(url) {
    const abs = absoluteUrl(url);
    if (!abs || abs.startsWith("data:") || abs.startsWith("blob:")) return abs;
    if (imageDataUrlCache.has(abs)) return imageDataUrlCache.get(abs);

    const promise = (async () => {
      let parsed = null;
      try { parsed = new URL(abs); } catch (_) {}
      const sameOrigin = Boolean(parsed && parsed.origin === location.origin);
      const huaweiHost = Boolean(parsed && /(^|\.)huawei\.com$/i.test(parsed.hostname));

      // 同源资源优先直接读取；跨域资源优先交给扩展后台。
      // 这样不会先在内容脚本中触发一次必然失败的 CORS 请求，
      // 可消除 b.bdstatic.com 等外部图片的控制台报错。
      if (sameOrigin) {
        try {
          return await fetchImageAsDataUrlInPage(abs);
        } catch (_) {}
      }

      const bgResult = await extensionMessage({ type: "XS_FETCH_IMAGE_AS_DATA_URL", url: abs, pageUrl: location.href });
      if (bgResult?.ok && bgResult.dataUrl) return bgResult.dataUrl;

      // 部分内部 CDN 依赖心声页面 Referer；后台读取失败时仅对华为域名再尝试页面请求。
      // 外部域名不再重复页面 fetch，避免再次制造 CORS 错误。
      if (!sameOrigin && huaweiHost) {
        try {
          return await fetchImageAsDataUrlInPage(abs);
        } catch (_) {}
      }

      log(`图片获取失败，将在 Markdown 中标注未能离线保存：${abs}（bg: ${bgResult?.error ?? "无响应"}）`);
      return abs;
    })();

    imageDataUrlCache.set(abs, promise);
    return promise;
  }

  async function trackedImageToDataUrl(url) {
    const abs = absoluteUrl(url);
    try {
      return await imageToDataUrl(abs);
    } finally {
      tickImgProgress(abs);
    }
  }

  function readVideoCardMeta(card) {
    return {
      title: normalizeText($(".xs-video-title", card)?.textContent) || "这里有一个视频",
      intro: normalizeText($(".xs-video-intro", card)?.textContent),
      poster: absoluteUrl($(".xs-video-poster img", card)?.getAttribute("src") || $("video", card)?.getAttribute("poster") || ""),
    };
  }

  async function embedVideoPoster(url) {
    if (!url || url.startsWith("data:")) return url;
    try {
      return await imageToDataUrl(url);
    } catch (_) {
      return url;
    }
  }

  function clearVideoSourceAttributes(card) {
    for (const attr of [
      "data-xs-video-url",
      "data-xs-video-download-url",
      "data-xs-captured-video-url",
      "data-xs-resolved-video-url",
      "data-xs-video-check-url",
    ]) card?.removeAttribute(attr);
  }

  function renderVideoCardCoverOnly(card, meta, message = "") {
    clearVideoSourceAttributes(card);
    card.innerHTML = `
      <div class="xs-video-title">${escapeHtml(meta.title)}</div>
      ${meta.poster ? `<div class="xs-video-poster"><img src="${escapeHtml(meta.poster)}" data-original-src="${escapeHtml(meta.poster)}" alt="视频封面"></div>` : ""}
      ${meta.intro ? `<div class="xs-video-intro">${escapeHtml(meta.intro)}</div>` : ""}
      ${message ? `<div class="xs-video-warning">${escapeHtml(message)}</div>` : ""}
    `;
  }

  // 本扩展只导出 Markdown 与图片：视频只保留封面，封面走普通图片落盘规则。
  async function embedVideosInHtml(html) {
    if (!html) return html;
    const box = document.createElement("div");
    box.innerHTML = html;
    cleanupExportedVideoArtifacts(box);
    $$("video", box).forEach((video) => {
      if (!video.closest(".xs-exported-video")) video.remove();
    });

    const cards = $$(".xs-exported-video", box);
    let processed = 0;
    for (const card of cards) {
      const meta = readVideoCardMeta(card);
      meta.poster = await embedVideoPoster(meta.poster);
      processed += 1;
      renderVideoCardCoverOnly(card, meta);
      setStepProgress("images", `处理视频封面 ${processed}/${Math.max(1, cards.length)}`, 100);
    }
    return box.innerHTML;
  }

  function collectImageUrlsFromHtml(html) {
    if (!html) return [];
    const box = document.createElement("div");
    box.innerHTML = html;
    ensureSnapshotImages(box);
    const urls = [];
    cleanupExportedVideoArtifacts(box);
    for (const img of $$('img', box)) {
      if (img.closest('.xs-exported-video')) continue;
      const src = resolveImgSrc(img);
      if (src && !src.startsWith("data:")) urls.push(absoluteUrl(src));
    }
    for (const el of $$('[data-srcset-first], [data-xs-resolved-src], [data-original-src]', box)) {
      if (shouldSkipVideoImageRecovery(el)) continue;
      const src = el.getAttribute("data-srcset-first") || el.getAttribute("data-xs-resolved-src") || el.getAttribute("data-original-src");
      if (src && !src.startsWith("data:")) urls.push(absoluteUrl(src));
    }
    for (const el of $$('[style*="background-image"], [data-xs-resolved-bg], [data-original-bg]', box)) {
      if (shouldSkipVideoImageRecovery(el)) continue;
      const bgUrl = extractBackgroundImageUrl(el) || el.getAttribute("data-xs-resolved-bg") || el.getAttribute("data-original-bg");
      if (bgUrl && !bgUrl.startsWith("data:")) urls.push(absoluteUrl(bgUrl));
    }
    return Array.from(new Set(urls.filter(Boolean)));
  }

  function collectAllImageUrlsForProgress(data) {
    const urls = [];
    urls.push(...collectImageUrlsFromHtml(data.post.contentHtml));
    for (const comment of data.comments || []) {
      urls.push(...collectImageUrlsFromHtml(comment.contentHtml));
      for (const child of comment.childComments || []) urls.push(...collectImageUrlsFromHtml(child.contentHtml));
    }
    return Array.from(new Set(urls.filter((u) => u && !u.startsWith("data:") && !u.startsWith("blob:"))));
  }

  // 并发内嵌 HTML 片段内的图片（4 并发，避免顺序等待慢图片拖慢整体）
  async function embedImagesInHtml(html) {
    if (!html) return html;
    const box = document.createElement("div");
    box.innerHTML = html;
    cleanupExportedVideoArtifacts(box);
    ensureSnapshotImages(box);
    cleanupExportedVideoArtifacts(box);

    const imgs = $$('img', box).filter(img => {
      if (img.closest('.xs-exported-video')) return false;
      const src = resolveImgSrc(img);
      if (src) img.setAttribute("src", src);
      return src && !src.startsWith("data:");
    });

    const CONCURRENCY = 8;
    for (let i = 0; i < imgs.length; i += CONCURRENCY) {
      await Promise.all(imgs.slice(i, i + CONCURRENCY).map(async img => {
        const abs = absoluteUrl(img.getAttribute("src"));
        img.setAttribute("data-original-src", abs);
        img.setAttribute("src", await trackedImageToDataUrl(abs));
      }));
    }

    for (const el of $$('[style*="background-image"]', box)) {
      if (shouldSkipVideoImageRecovery(el)) continue;
      const bgUrl = extractBackgroundImageUrl(el) || el.getAttribute("data-xs-resolved-bg") || el.getAttribute("data-original-bg");
      if (!bgUrl || bgUrl.startsWith("data:")) continue;
      const dataUrl = await trackedImageToDataUrl(bgUrl);
      el.setAttribute("data-original-bg", bgUrl);
      if (dataUrl.startsWith("data:")) {
        const oldStyle = el.getAttribute("style") || "";
        el.setAttribute("style", oldStyle.replace(/background-image:\s*url\([^)]+\)/i, `background-image:url("${dataUrl}")`));
      }
    }

    cleanupExportedVideoArtifacts(box);
    return box.innerHTML;
  }

  async function runLimited(items, limit, worker) {
    const list = Array.from(items || []);
    let index = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length || 1)) }, async () => {
      while (index < list.length) {
        const current = list[index++];
        await worker(current);
      }
    });
    await Promise.all(workers);
  }

  async function embedAllImages(data) {
    const urls = collectAllImageUrlsForProgress(data);
    initImgProgress(urls.length);
    setStepRunning("images", `图片 ${urls.length} 个`, 0);
    log(`开始获取资源：图片 ${urls.length} 个`);

    await runLimited(urls, 8, async (url) => {
      await trackedImageToDataUrl(url);
    });

    data.post.contentHtml = await embedVideosInHtml(await embedImagesInHtml(data.post.contentHtml));
    for (const comment of data.comments) {
      comment.contentHtml = await embedVideosInHtml(await embedImagesInHtml(comment.contentHtml));
      for (const child of comment.childComments || []) {
        child.contentHtml = await embedVideosInHtml(await embedImagesInHtml(child.contentHtml));
      }
    }

    const results = await Promise.all(urls.map(async (url) => {
      try {
        const value = await imageDataUrlCache.get(url);
        return String(value || "").startsWith("data:");
      } catch (_) {
        return false;
      }
    }));
    const embedded = results.filter(Boolean).length;
    const failed = Math.max(0, urls.length - embedded);
    setStepDone("images", failed ? `${embedded}/${urls.length} 张图片，失败 ${failed}` : `${embedded} 张图片`);
    log(`资源处理完成：图片 ${embedded}/${urls.length}`);
    return data;
  }

  function createTurndownService() {
    if (typeof TurndownService !== "function") throw new Error("Markdown 转换组件未加载");
    const service = new TurndownService({
      headingStyle: "atx",
      bulletListMarker: "-",
      codeBlockStyle: "fenced",
      emDelimiter: "*",
      strongDelimiter: "**",
    });
    if (typeof turndownPluginGfm !== "undefined" && turndownPluginGfm.gfm) service.use(turndownPluginGfm.gfm);
    service.addRule("strikethrough", {
      filter: ["del", "s", "strike"],
      replacement: (content) => `~~${content}~~`,
    });
    service.addRule("lineBreak", {
      filter: "br",
      replacement: () => "  \n",
    });
    return service;
  }

  function releaseExportResourceCaches() {
    // 导出结束后释放图片 Data URL 缓存，避免在同一帖子页反复导出时叠加占用内存。
    imageDataUrlCache.clear();
  }

  async function exportPost() {
    if (exporting) return;
    const readingPosition = captureReadingPosition();
    exporting = true;
    beginExportAnimation();
    let exportSucceeded = false;
    let warningMessage = "";
    let failureMessage = "";
    let openSettingsWithError = false;

    try {
      if (!MarkdownExport) throw new Error("Markdown 导出组件未加载，请重新加载扩展并刷新帖子页");
      const exportOptions = await getExportOptions();
      const pageDirectoryStatus = await getPageDirectoryStatus();
      if (pageDirectoryStatus.selected) {
        exportOptions.selectedDirectoryName = pageDirectoryStatus.name || exportOptions.selectedDirectoryName || "";
        exportOptions.directoryStorageMode = "page";
        await savePageDirectoryFlags(true, pageDirectoryStatus.name || "");
      }
      if (!pageDirectoryStatus.selected || !pageDirectoryStatus.handle) {
        throw Object.assign(new Error("尚未选择保存目录。请点击浏览器工具栏的扩展图标打开设置页，先选择用于存放导出文件的根目录。"), {
          code: "DIRECTORY_NOT_SELECTED",
        });
      }
      if (pageDirectoryStatus.permission !== "granted") {
        const directoryLabel = pageDirectoryStatus.name || exportOptions.selectedDirectoryName || "已选择目录";
        throw Object.assign(new Error(`保存目录“${directoryLabel}”需要重新授权。请点击浏览器工具栏的扩展图标打开设置页完成授权；本次不会回退到浏览器默认下载目录。`), {
          code: "DIRECTORY_PERMISSION_REQUIRED",
        });
      }

      setStepRunning("parse", "读取帖子…", 6);
      log("开始解析帖子：API 优先，页面仅补充 API 未提供的信息");
      const post = await parsePostMeta();
      if (!post.title) throw new Error("未找到帖子标题，请确认当前页面是心声帖子详情页且已加载完成。");
      setStepDone("parse", post.vote ? `含投票 · ${post.vote.items?.length || 0} 题` : "完成");

      setStepRunning("comments", "获取评论与楼中楼…", 0);
      log("开始获取评论、楼中楼");
      const comments = await collectAllComments(post);
      setStepDone("comments", `${comments.length} 条一级评论`);

      const data = await embedAllImages({ post, comments });

      // 文件名模板
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const timeStr = now.toTimeString().slice(0, 5).replace(":", "");
      const hashParams = new URLSearchParams((location.hash.split("?")[1]) || "");
      const uuid = hashParams.get("uuid")
        || (location.href.match(/(?:detail|question|topic|blog)[/#]+(\d+)/) || [])[1]
        || dateStr.replace(/-/g, "");
      const fnVars = {
        uuid,
        title: sanitizeFileName(post.title),
        date: dateStr,
        time: timeStr,
        author: sanitizeFileName(post.author || ""),
      };
      const pattern = exportOptions.filenamePattern || "$title";
      const baseName = sanitizeFileName(pattern.replace(/\$(uuid|title|date|time|author)/g, (_, key) => fnVars[key] || ""));
      const directoryNames = exportOptions.directoryNames;

      setStepRunning("generate", "准备保存目录…", 10);
      // 导出位置只有用户选定的根目录：Markdown 写入自定义的 md 目录，普通图片写入
      // 自定义 pic 目录下的帖子子目录，表情写入自定义 emoji 目录并跨帖子复用。
      const target = await MarkdownExport.prepareMarkdownExportTarget(pageDirectoryStatus.handle, { baseName, directoryNames });
      setStepProgress("generate", "正在生成 Markdown 与图片…", 28);
      const built = MarkdownExport.buildMarkdown(data, {
        baseName,
        postFolderName: target.postFolderName,
        directoryNames,
        document,
        createTurndownService,
        mergeAttachments: (list) => mergeAttachmentLists(list || []),
      });
      const pendingWrites = [];
      if (built.stats.savedFiles > 0) pendingWrites.push(`${built.stats.savedFiles} 张图片`);
      if (built.stats.emojiFiles > 0) pendingWrites.push(`${built.stats.emojiFiles} 个表情`);
      setStepProgress("generate", pendingWrites.length > 0
        ? `正在写入 Markdown 与 ${pendingWrites.join("、")}…`
        : "正在写入 Markdown…", 58);
      const writeResult = await MarkdownExport.writeMarkdownExport(target, {
        markdown: built.markdown,
        mediaFiles: built.mediaFiles,
        emojiFiles: built.emojiFiles,
      });
      setStepProgress("generate", `已保存 ${writeResult.mdPath}`, 100);
      if (built.stats.failed > 0) {
        warningMessage += `导出完成，但有 ${built.stats.failed} 张图片或封面未能获取，Markdown 中已标注“未能离线保存”。`;
      }
      const picSummary = built.stats.savedFiles > 0
        ? `保存 ${built.stats.savedFiles} 张图片至 ${writeResult.picPath}`
        : "没有普通图片（未创建图片目录或帖子子目录）";
      const emojiSummary = built.stats.emojiOccurrences > 0
        ? `${built.stats.emojiOccurrences} 处表情 → ${writeResult.emojiPath}/（本次新增 ${writeResult.newEmojiFiles.length} 个，复用 ${built.stats.emojiFiles - writeResult.newEmojiFiles.length} 个）`
        : "无表情";
      log(`Markdown 已导出：${writeResult.mdPath} · ${emojiSummary} · ${picSummary} · 一级评论 ${comments.length} 条`);
      setStepDone("generate", writeResult.mdPath);
      exportSucceeded = true;
    } catch (err) {
      console.error(`[${EXT_ID}] export failed`, err, err?.stack || "");
      failureMessage = err?.message || String(err);
      openSettingsWithError = ["DIRECTORY_NOT_SELECTED", "DIRECTORY_PERMISSION_REQUIRED", "LAYOUT_PATH_BLOCKED"].includes(err?.code);
    } finally {
      releaseExportResourceCaches();
      try {
        // 只有补充抓取可能移动过评论区；API 阶段与静态读取阶段不会滚动页面。
        await restoreReadingPosition(readingPosition);
      } catch (restoreErr) {
        console.warn(`[${EXT_ID}] restore reading position failed`, restoreErr);
      }
      exporting = false;
      if (exportSucceeded) {
        finishExportAnimation("success", warningMessage.trim());
      } else {
        finishExportAnimation("error", openSettingsWithError ? "" : `导出失败：${failureMessage}`);
        if (openSettingsWithError) void openExportSettingsModal(`导出失败：${failureMessage}`, true);
      }
    }
  }

  // ─── 完整设置面板（由浏览器工具栏的扩展图标打开） ──────────────────────────
  const EXPORTER_VERSION = (() => {
    try { return chrome.runtime.getManifest().version; } catch (_) { return "3.0.0"; }
  })();
  const FILENAME_VARIABLES = ["$title", "$uuid", "$date", "$time", "$author"];
  let settingsSaveTimer = 0;
  let settingsMessageTimer = 0;
  let settingsLastValidNames = { ...DEFAULT_DIRECTORY_NAMES };

  function setExportSettingsMessage(text = "", isError = false, autoHide = true) {
    const element = document.querySelector(`#${EXT_ID}-settings [data-role="settings-message"]`);
    if (!element) return;
    if (settingsMessageTimer) window.clearTimeout(settingsMessageTimer);
    settingsMessageTimer = 0;
    element.textContent = text;
    element.classList.toggle("is-error", Boolean(isError));
    if (text && autoHide) {
      settingsMessageTimer = window.setTimeout(() => {
        const current = document.querySelector(`#${EXT_ID}-settings [data-role="settings-message"]`);
        if (!current) return;
        current.textContent = "";
        current.classList.remove("is-error");
      }, 2600);
    }
  }

  function renderFilenameExample(pattern) {
    const template = String(pattern || "").trim() || "$title";
    return template
      .replace(/\$uuid/g, "1234567890123")
      .replace(/\$title/g, "帖子标题示例")
      .replace(/\$date/g, "2026-12-16")
      .replace(/\$time/g, "1430")
      .replace(/\$author/g, "张三") || "心声帖子";
  }

  function renderSettingsPreview(modal, names) {
    if (!modal) return;
    const patternInput = modal.querySelector('[data-role="filename-pattern"]');
    const preview = modal.querySelector('[data-role="filename-preview"]');
    const tree = modal.querySelector('[data-role="output-tree"]');
    let example = renderFilenameExample(patternInput?.value || "$title");
    try {
      if (MarkdownExport) example = MarkdownExport.sanitizeMarkdownBaseName(example);
    } catch (_) {}
    if (preview) preview.textContent = `预览：${names.md}/${example}.md`;
    if (tree) {
      const md = escapeHtml(names.md);
      const pic = escapeHtml(names.pic);
      const emoji = escapeHtml(names.emoji);
      tree.innerHTML = [
        "&lt;保存根目录&gt;/",
        `├─ <b>${md}/</b>                        Markdown 文件`,
        "│  └─ 帖子标题.md",
        `├─ <b>${emoji}/</b>                       仅存在表情时创建（跨帖子复用）`,
        "│  └─ emoji-&lt;内容指纹&gt;.gif",
        `└─ <b>${pic}/</b>                       仅存在普通图片时创建`,
        "   └─ 时间戳_随机ID/         每个帖子独立子目录",
        "      ├─ 001.jpg            含小图、大图、视频封面",
        "      └─ 002.png",
      ].join("\n");
    }
  }

  function readDirectoryNameInputs(modal) {
    const raw = {};
    for (const key of ["md", "pic", "emoji"]) {
      raw[key] = modal.querySelector(`[data-dir-key="${key}"]`)?.value ?? "";
    }
    return raw;
  }

  function validateDirectoryNameInputs(modal) {
    const errorElement = modal.querySelector('[data-role="directory-names-error"]');
    try {
      if (!MarkdownExport) throw new Error("导出组件尚未加载");
      const names = MarkdownExport.normalizeDirectoryNames(readDirectoryNameInputs(modal));
      settingsLastValidNames = names;
      if (errorElement) {
        errorElement.hidden = true;
        errorElement.textContent = "";
      }
      return names;
    } catch (error) {
      if (errorElement) {
        errorElement.hidden = false;
        errorElement.textContent = error?.message || "目录名不合法";
      }
      return null;
    }
  }

  function persistExporterSettings(modal, { silent = false } = {}) {
    if (!modal) return false;
    const names = validateDirectoryNameInputs(modal);
    if (!names) {
      if (!silent) setExportSettingsMessage("目录名不合法，设置尚未保存", true);
      return false;
    }
    const patternInput = modal.querySelector('[data-role="filename-pattern"]');
    const filenamePattern = String(patternInput?.value || "").trim() || "$title";
    if (typeof chrome === "undefined" || !chrome.storage?.sync) {
      if (!silent) setExportSettingsMessage("当前环境无法保存扩展设置", true);
      return false;
    }
    const payload = {
      filenamePattern,
      directoryNames: names,
      settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
    };
    chrome.storage.sync.set(payload, () => {
      if (chrome.runtime?.lastError) {
        if (!silent) setExportSettingsMessage(`保存失败：${chrome.runtime.lastError.message || "未知错误"}`, true, false);
      } else if (!silent) {
        setExportSettingsMessage("设置已保存");
      }
    });
    return true;
  }

  function scheduleExporterSettingsSave(modal, delay = 260) {
    if (settingsSaveTimer) window.clearTimeout(settingsSaveTimer);
    settingsSaveTimer = window.setTimeout(() => {
      settingsSaveTimer = 0;
      persistExporterSettings(modal);
    }, delay);
  }

  function loadSettingsIntoForm(modal) {
    if (!modal) return;
    const patternInput = modal.querySelector('[data-role="filename-pattern"]');
    if (typeof chrome === "undefined" || !chrome.storage?.sync) {
      if (patternInput) patternInput.value = "$title";
      renderSettingsPreview(modal, settingsLastValidNames);
      return;
    }
    chrome.storage.sync.get({ filenamePattern: "$title", directoryNames: { ...DEFAULT_DIRECTORY_NAMES } }, (items) => {
      if (chrome.runtime?.lastError) return;
      const names = normalizeStoredDirectoryNames(items?.directoryNames);
      settingsLastValidNames = names;
      if (patternInput) patternInput.value = typeof items?.filenamePattern === "string" && items.filenamePattern ? items.filenamePattern : "$title";
      for (const key of ["md", "pic", "emoji"]) {
        const input = modal.querySelector(`[data-dir-key="${key}"]`);
        if (input) input.value = names[key];
      }
      validateDirectoryNameInputs(modal);
      renderSettingsPreview(modal, names);
    });
  }

  async function refreshExportSettingsModal(modal = document.getElementById(`${EXT_ID}-settings`)) {
    if (!modal) return;
    const nameElement = modal.querySelector('[data-role="directory-name"]');
    const detailElement = modal.querySelector('[data-role="directory-detail"]');
    const chooseButton = modal.querySelector('[data-role="choose-directory"]');
    try {
      const status = await getPageDirectoryStatus();
      detailElement.classList.remove("is-error");
      if (status.selected) {
        nameElement.textContent = status.name || "已选择目录";
        if (status.permission === "granted") {
          detailElement.textContent = "已获得写入权限。Markdown、表情和帖子图片会直接写入这个根目录下的对应目录，所有心声帖子共用。推荐直接把该根目录作为 Obsidian 库打开。";
          chooseButton.textContent = "更换保存根目录";
          await savePageDirectoryFlags(true, status.name || "");
        } else {
          detailElement.textContent = "目录写入权限已失效，请点击右侧按钮重新授权；未授权前不会导出，也不会改写浏览器默认下载目录。";
          detailElement.classList.add("is-error");
          chooseButton.textContent = "重新授权目录";
        }
      } else {
        nameElement.textContent = "尚未选择保存根目录";
        detailElement.textContent = "请选择一个自定义目录作为根目录（推荐直接选择 Obsidian 库根目录）。导出前必须先完成选择；扩展不会写入浏览器默认下载目录。";
        detailElement.classList.add("is-error");
        chooseButton.textContent = "选择保存根目录";
      }
    } catch (error) {
      nameElement.textContent = "目录配置读取失败";
      detailElement.textContent = error?.message || String(error);
      detailElement.classList.add("is-error");
    }
  }

  function closeExportSettingsModal() {
    const modal = document.getElementById(`${EXT_ID}-settings`);
    if (!modal || modal.hidden) return;
    if (settingsSaveTimer) {
      window.clearTimeout(settingsSaveTimer);
      settingsSaveTimer = 0;
      persistExporterSettings(modal, { silent: true });
    }
    modal.hidden = true;
    modal.setAttribute("aria-hidden", "true");
    getExporterRoot()?.querySelector('[data-role="export"]')?.focus?.({ preventScroll: true });
  }

  async function openExportSettingsModal(message = "", isError = false) {
    injectExportSettingsModal();
    const modal = document.getElementById(`${EXT_ID}-settings`);
    if (!modal) return;
    modal.hidden = false;
    modal.setAttribute("aria-hidden", "false");
    setExportSettingsMessage("");
    loadSettingsIntoForm(modal);
    await refreshExportSettingsModal(modal);
    if (message) setExportSettingsMessage(message, isError, false);
    modal.querySelector('[data-role="close-settings"]')?.focus?.({ preventScroll: true });
  }

  function injectExportSettingsModal() {
    if (document.getElementById(`${EXT_ID}-settings`)) return;
    const modal = document.createElement("div");
    modal.id = `${EXT_ID}-settings`;
    modal.className = "xs-settings-modal";
    modal.hidden = true;
    modal.setAttribute("aria-hidden", "true");
    modal.innerHTML = `
      <div class="xs-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="${EXT_ID}-settings-title">
        <header class="xs-settings-header">
          <div class="xs-settings-brand">
            <div class="xs-settings-logo" aria-hidden="true">M↓</div>
            <div class="xs-settings-brand-copy">
              <h2 class="xs-settings-title" id="${EXT_ID}-settings-title">心声 Markdown 导出助手</h2>
              <div class="xs-settings-version">v${escapeHtml(EXPORTER_VERSION)} · 只导出 Markdown 与图片 · 本地写入</div>
            </div>
          </div>
          <button type="button" class="xs-settings-close" data-role="close-settings" aria-label="关闭设置" title="关闭">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>
          </button>
        </header>
        <div class="xs-settings-body">
          <section class="xs-settings-hero" aria-label="功能介绍">
            <div class="xs-settings-hero-eyebrow">功能介绍</div>
            <div class="xs-settings-hero-title">把心声帖子保存成可长期阅读的 Markdown</div>
            <p>只导出 Markdown 与图片文件：帖子正文、投票、活动报名、结构化字段、全部评论与楼中楼都会保留。Markdown 中的表情使用等宽内联引用，其余图片全部落盘到每个帖子独立的图片子目录。</p>
            <div class="xs-settings-hero-tags"><span>只存 Markdown 与图片</span><span>表情跨帖复用</span><span>图片全部落盘</span><span>页面尽量静止</span></div>
          </section>

          <section class="xs-settings-section">
            <div class="xs-settings-section-head"><span class="xs-settings-index">01</span><h3>保存目录</h3><span class="xs-settings-section-line"></span></div>
            <div class="xs-settings-directory-card">
              <div class="xs-settings-directory-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.6a1.9 1.9 0 0 1 1.9-1.9h4l2 2h7.2a1.9 1.9 0 0 1 1.9 1.9v8a1.9 1.9 0 0 1-1.9 1.9H5.4a1.9 1.9 0 0 1-1.9-1.9z"></path></svg>
              </div>
              <div class="xs-settings-directory-copy">
                <div class="xs-settings-directory-label">固定保存根目录</div>
                <div class="xs-settings-directory-name" data-role="directory-name">正在读取目录配置…</div>
                <div class="xs-settings-directory-detail" data-role="directory-detail"></div>
              </div>
              <button type="button" class="xs-settings-btn-primary" data-role="choose-directory">选择保存根目录</button>
            </div>
            <p class="xs-settings-hint">目录句柄保存在当前心声页面的同源 IndexedDB 中，由同一心声域名下的所有帖子共用；扩展只写入你选择的目录，不会写入浏览器默认下载目录。</p>
          </section>

          <section class="xs-settings-section">
            <div class="xs-settings-section-head"><span class="xs-settings-index">02</span><h3>命名设置</h3><span class="xs-settings-section-line"></span></div>
            <div class="xs-settings-field">
              <label class="xs-settings-label" for="${EXT_ID}-filename-pattern">Markdown 文件名模板</label>
              <input type="text" id="${EXT_ID}-filename-pattern" class="xs-settings-input" data-role="filename-pattern" spellcheck="false" autocomplete="off" placeholder="$title" />
              <div class="xs-settings-chips" role="group" aria-label="插入文件名变量">
                ${FILENAME_VARIABLES.map((variable) => `<button type="button" class="xs-settings-chip" data-var="${variable}">${variable}</button>`).join("")}
              </div>
              <div class="xs-settings-hint">点击变量可插入到光标位置，无需填写 <code>.md</code>；重名时自动使用“标题 (2).md”。</div>
              <div class="xs-settings-preview" data-role="filename-preview"></div>
            </div>
            <div class="xs-settings-field">
              <div class="xs-settings-label-row">
                <div class="xs-settings-label">自定义目录名</div>
                <button type="button" class="xs-settings-link-btn" data-role="reset-directory-names">恢复默认目录名</button>
              </div>
              <div class="xs-settings-dir-grid">
                <label class="xs-settings-dir-field"><span>Markdown 目录</span><input type="text" class="xs-settings-input" data-dir-key="md" spellcheck="false" autocomplete="off" placeholder="md" /></label>
                <label class="xs-settings-dir-field"><span>表情目录</span><input type="text" class="xs-settings-input" data-dir-key="emoji" spellcheck="false" autocomplete="off" placeholder="emoji" /></label>
                <label class="xs-settings-dir-field"><span>图片目录</span><input type="text" class="xs-settings-input" data-dir-key="pic" spellcheck="false" autocomplete="off" placeholder="pic" /></label>
              </div>
              <div class="xs-settings-inline-error" data-role="directory-names-error" role="alert" hidden></div>
              <div class="xs-settings-hint">默认是 <code>md</code>、<code>pic</code>、<code>emoji</code>。这里只自定义根目录下的文件夹名：Markdown 文件名由上面的模板决定，图片仍按 <code>001.jpg</code> 递增，表情仍按内容指纹命名。改名只影响之后的导出，不迁移旧文件。</div>
            </div>
          </section>

          <section class="xs-settings-section">
            <div class="xs-settings-section-head"><span class="xs-settings-index">03</span><h3>输出结构与图片规则</h3><span class="xs-settings-section-line"></span></div>
            <pre class="xs-settings-tree" data-role="output-tree" aria-label="输出目录结构"></pre>
            <ul class="xs-settings-rules">
              <li><b>表情</b>：不论大小统一存入表情目录，按内容指纹命名；同一表情在不同帖子、不同楼层出现时复用同一份文件，Markdown 中以内联图片引用并左右留空格。</li>
              <li><b>其他所有图片</b>：普通小图、大图、视频封面全部保存到图片目录下的帖子独立子目录，Markdown 使用相对路径引用；<b>不再有 Base64 内嵌图片</b>，同一帖子内完全相同的图片只保存一份。</li>
              <li><b>按需创建目录</b>：没有普通图片时不创建图片目录或空帖子子目录；没有表情时不创建表情目录。Markdown 不内嵌图片后，导出的 Markdown 文件体积更小、加载更快。</li>
              <li><b>其他内容</b>：不生成 HTML、ZIP、附件文件或完整视频；视频只保留封面，附件只列出名称，投票、活动报名和结构化字段按原格式写入 Markdown。同名 Markdown 不覆盖，自动编号。</li>
            </ul>
          </section>

          <section class="xs-settings-section">
            <div class="xs-settings-section-head"><span class="xs-settings-index">04</span><h3>使用方法</h3><span class="xs-settings-section-line"></span></div>
            <ol class="xs-settings-steps">
              <li><b>打开一篇心声帖子</b>：在 Chrome 或 Edge 中打开 <code>https://xinsheng.huawei.com/next/detail/*</code> 详情页并保持登录。</li>
              <li><b>选择保存根目录</b>：点击浏览器工具栏的扩展图标打开本设置页，在“保存目录”中选择或授权一个根目录；推荐直接选择 Obsidian 库根目录。</li>
              <li><b>点击下载按钮</b>：关闭设置页，点击页面右下角固定的圆形下载按钮。导出期间按钮外圈会按进度从 0 走到 100%；成功后外圈会再绕按钮完整转一圈并显示 ✓，短暂停留后恢复；失败时外圈变红并显示 ✕，同时给出简短原因。</li>
              <li><b>查看导出结果</b>：导出完成后，用 Obsidian 打开根目录（或包含根目录的库），在 Markdown 目录中打开对应帖子；不要只把 Markdown 目录单独作为库，也不要在导出后单独移动图片或表情目录。</li>
            </ol>
            <div class="xs-settings-note">
              <div class="xs-settings-note-title">抓取说明</div>
              <p>导出优先通过心声 API 获取正文、评论、楼中楼与资源信息。API 请求阶段不会滚动、翻页、点击、改动页面或重载页面；随后只读页面补充 API 未提供的置顶标记、特殊评论、投票与活动状态、附件名称等。只有必须触发页面懒加载、翻页或展开才能拿到的数据，才会在评论区执行必要的页面操作，结束后自动恢复原来的评论页与阅读位置，不会刷新或跳转页面。API 完全不可用时回退到页面抓取，确保功能完整。</p>
            </div>
          </section>
        </div>
        <footer class="xs-settings-footer">
          <div class="xs-settings-message" data-role="settings-message" role="status" aria-live="polite"></div>
          <div class="xs-settings-feedback">意见建议讨论请到 <a href="https://openxinsheng.com/t/topic/2300" target="_blank" rel="noopener noreferrer">https://openxinsheng.com/t/topic/2300</a></div>
          <div class="xs-settings-credit">鸣谢：本项目 fork 自原作者 <a href="https://github.com/buggg-hfc/xinsheng-exporter" target="_blank" rel="noopener noreferrer">buggg-hfc/xinsheng-exporter</a>，感谢原作者的无私付出。</div>
        </footer>
      </div>`;

    modal.querySelectorAll('[data-role="close-settings"]').forEach((button) => button.addEventListener("click", closeExportSettingsModal));
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeExportSettingsModal();
    });

    const chooseButton = modal.querySelector('[data-role="choose-directory"]');
    chooseButton?.addEventListener("click", async () => {
      chooseButton.disabled = true;
      setExportSettingsMessage("请在弹出的窗口中选择目录并允许写入…", false, false);
      try {
        const result = await chooseOrAuthorizePageDirectory();
        await refreshExportSettingsModal(modal);
        setExportSettingsMessage(result.reauthorized ? "保存目录已重新授权。" : "保存目录已更新；所有心声帖子共用此目录。");
      } catch (error) {
        if (error?.name !== "AbortError") setExportSettingsMessage(error?.message || "选择目录失败", true, false);
        else setExportSettingsMessage("");
      } finally {
        chooseButton.disabled = false;
      }
    });

    const patternInput = modal.querySelector('[data-role="filename-pattern"]');
    patternInput?.addEventListener("input", () => {
      renderSettingsPreview(modal, settingsLastValidNames);
      scheduleExporterSettingsSave(modal);
    });
    patternInput?.addEventListener("change", () => {
      const value = String(patternInput.value || "").trim() || "$title";
      if (patternInput.value !== value) patternInput.value = value;
      renderSettingsPreview(modal, settingsLastValidNames);
      scheduleExporterSettingsSave(modal, 0);
    });
    modal.querySelectorAll("[data-var]").forEach((chip) => {
      chip.addEventListener("click", () => {
        if (!patternInput) return;
        const variable = chip.dataset.var || "";
        const start = patternInput.selectionStart ?? patternInput.value.length;
        const end = patternInput.selectionEnd ?? patternInput.value.length;
        const value = patternInput.value;
        patternInput.value = value.slice(0, start) + variable + value.slice(end);
        patternInput.selectionStart = patternInput.selectionEnd = start + variable.length;
        patternInput.focus();
        renderSettingsPreview(modal, settingsLastValidNames);
        scheduleExporterSettingsSave(modal);
      });
    });

    modal.querySelectorAll("[data-dir-key]").forEach((input) => {
      input.addEventListener("input", () => {
        const names = validateDirectoryNameInputs(modal);
        if (!names) {
          setExportSettingsMessage("目录名不合法，请修正后再导出", true, false);
          return;
        }
        setExportSettingsMessage("");
        renderSettingsPreview(modal, names);
        scheduleExporterSettingsSave(modal);
      });
      input.addEventListener("blur", () => {
        const key = input.dataset.dirKey;
        const names = validateDirectoryNameInputs(modal);
        if (names) {
          input.value = names[key];
          renderSettingsPreview(modal, names);
        } else if (!String(input.value || "").trim()) {
          input.value = DEFAULT_DIRECTORY_NAMES[key] || "";
          const fixed = validateDirectoryNameInputs(modal);
          if (fixed) renderSettingsPreview(modal, fixed);
        }
      });
    });
    modal.querySelector('[data-role="reset-directory-names"]')?.addEventListener("click", () => {
      for (const key of ["md", "pic", "emoji"]) {
        const input = modal.querySelector(`[data-dir-key="${key}"]`);
        if (input) input.value = DEFAULT_DIRECTORY_NAMES[key];
      }
      settingsLastValidNames = { ...DEFAULT_DIRECTORY_NAMES };
      validateDirectoryNameInputs(modal);
      renderSettingsPreview(modal, settingsLastValidNames);
      scheduleExporterSettingsSave(modal, 0);
    });

    document.documentElement.appendChild(modal);
  }

  function createExporterRoot() {
    const root = document.createElement("div");
    root.id = `${EXT_ID}-root`;
    root.className = "xs-exporter-root";
    root.dataset.state = "idle";
    root.dataset.progress = "0";
    root.style.setProperty("--xs-ring-circumference", String(RING_CIRCUMFERENCE));
    root.style.setProperty("--xs-ring-offset", String(RING_CIRCUMFERENCE));
    root.innerHTML = `
      <div class="xs-exporter-notice" id="${EXT_ID}-notice" role="status" aria-live="polite" hidden></div>
      <button type="button" class="xs-export-button" data-role="export" title="导出 Markdown" aria-label="导出 Markdown">
        <svg class="xs-export-ring" viewBox="0 0 60 60" width="60" height="60" aria-hidden="true">
          <circle class="xs-export-ring-track" cx="30" cy="30" r="${RING_RADIUS}"></circle>
          <circle class="xs-export-ring-value" cx="30" cy="30" r="${RING_RADIUS}"></circle>
        </svg>
        <span class="xs-export-icon xs-export-icon-download" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3.5v10.2"></path>
            <path d="m7.8 9.5 4.2 4.2 4.2-4.2"></path>
            <path d="M5 14.5v3.2a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-3.2"></path>
          </svg>
        </span>
        <span class="xs-export-icon xs-export-icon-check" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.6 4.4 4.4L19 7.1"></path></svg>
        </span>
        <span class="xs-export-icon xs-export-icon-error" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"></path></svg>
        </span>
      </button>`;
    root.querySelector('[data-role="export"]')?.addEventListener("click", () => exportPost());
    return root;
  }

  // 页面内唯一的入口：固定在视口右下角，不依赖原站的固定栏，也不随页面滚动。
  function injectButton() {
    let root = getExporterRoot();
    if (!root) {
      root = createExporterRoot();
      document.documentElement.appendChild(root);
    }
    return root;
  }

  function start() {
    injectButton();
    injectExportSettingsModal();
    if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message) => {
        if (message?.type === "XS_OPEN_SETTINGS") {
          void openExportSettingsModal();
        }
        return false;
      });
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeExportSettingsModal();
    });
  }

  start();
})();
