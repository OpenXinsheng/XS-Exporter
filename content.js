(() => {
  "use strict";

  const EXT_ID = "xs-post-exporter";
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
  const SETTINGS_SCHEMA_VERSION = 3;

  const DEFAULT_EXPORT_OPTIONS = Object.freeze({
    themeColor: "indigo",
    appearance: "system",
    filenamePattern: "$title",
    exportVideo: true,
    exportMode: "full",
    videoMaxSizeMB: 100,
    exportFormat: "html",
    downloadAttachments: true,
    useSelectedDirectory: false,
    selectedDirectoryName: "",
    directoryStorageMode: "",
  });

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

  async function deletePageDirectoryHandle() {
    const db = await openPageDirectoryDb();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(PAGE_DIRECTORY_STORE, "readwrite");
        transaction.objectStore(PAGE_DIRECTORY_STORE).delete(PAGE_DIRECTORY_KEY);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("无法清除帖子页目录配置"));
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

  async function clearPageDirectorySelection() {
    await deletePageDirectoryHandle();
    await savePageDirectoryFlags(false, "");
  }

  function normalizeVideoMaxSizeMB(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return DEFAULT_EXPORT_OPTIONS.videoMaxSizeMB;
    return Math.max(1, Math.min(4096, Math.round(number)));
  }

  function isCompactExport(options = DEFAULT_EXPORT_OPTIONS) {
    return options?.exportMode === "compact";
  }

  const THEME_PALETTES = {
    rose:    { ac: "#f43f5e", acS: "#fff1f2", acB: "#fecdd3", acD: "#be123c", darkAc: "#fb7185", darkAcS: "#4c0519", darkAcB: "#9f1239", darkAcD: "#fda4af" },
    peach:   { ac: "#f97316", acS: "#fff7ed", acB: "#fed7aa", acD: "#c2410c", darkAc: "#fb923c", darkAcS: "#431407", darkAcB: "#9a3412", darkAcD: "#fdba74" },
    gold:    { ac: "#d97706", acS: "#fffbeb", acB: "#fde68a", acD: "#92400e", darkAc: "#fbbf24", darkAcS: "#451a03", darkAcB: "#78350f", darkAcD: "#fde68a" },
    cherry:  { ac: "#dc2626", acS: "#fef2f2", acB: "#fecaca", acD: "#991b1b", darkAc: "#f87171", darkAcS: "#450a0a", darkAcB: "#991b1b", darkAcD: "#fca5a5" },
    sky:     { ac: "#0ea5e9", acS: "#f0f9ff", acB: "#bae6fd", acD: "#0369a1", darkAc: "#38bdf8", darkAcS: "#082f49", darkAcB: "#075985", darkAcD: "#7dd3fc" },
    indigo:  { ac: "#6366f1", acS: "#eef2ff", acB: "#c7d2fe", acD: "#4338ca", darkAc: "#818cf8", darkAcS: "#1e1b4b", darkAcB: "#3730a3", darkAcD: "#a5b4fc" },
    teal:    { ac: "#14b8a6", acS: "#f0fdfa", acB: "#99f6e4", acD: "#0f766e", darkAc: "#2dd4bf", darkAcS: "#042f2e", darkAcB: "#0f766e", darkAcD: "#5eead4" },
    slate:   { ac: "#475569", acS: "#f8fafc", acB: "#cbd5e1", acD: "#1e293b", darkAc: "#94a3b8", darkAcS: "#0f172a", darkAcB: "#334155", darkAcD: "#cbd5e1" },
  };

  async function getExportOptions() {
    try {
      const [result, localResult] = await Promise.all([new Promise((resolve) => {
        if (typeof chrome === "undefined" || !chrome.storage?.sync) return resolve({});
        chrome.storage.sync.get({ ...DEFAULT_EXPORT_OPTIONS, settingsSchemaVersion: 0 }, (items) => {
          if (chrome.runtime?.lastError) return resolve({});
          const values = { ...(items || {}) };
          const schemaVersion = Number(values.settingsSchemaVersion || 0);
          if (schemaVersion < SETTINGS_SCHEMA_VERSION) {
            // v1.53 早期版本的默认值为 300MB；更新后将该旧默认值一次性迁移为 100MB。
            // 其他已设置的阈值保持不变。
            if (Number(values.videoMaxSizeMB) === 300) values.videoMaxSizeMB = 100;
            values.settingsSchemaVersion = SETTINGS_SCHEMA_VERSION;
            chrome.storage.sync.set({
              videoMaxSizeMB: normalizeVideoMaxSizeMB(values.videoMaxSizeMB),
              settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
            }, () => void chrome.runtime?.lastError);
          }
          resolve(values);
        });
      }), new Promise((resolve) => {
        if (typeof chrome === "undefined" || !chrome.storage?.local) return resolve({});
        chrome.storage.local.get({ useSelectedDirectory: false, selectedDirectoryName: "", directoryStorageMode: "" }, (items) => {
          if (chrome.runtime?.lastError) return resolve({});
          resolve(items || {});
        });
      })]);
      const merged = { ...DEFAULT_EXPORT_OPTIONS, ...(result || {}), ...(localResult || {}) };
      merged.exportMode = merged.exportMode === "compact" ? "compact" : "full";
      merged.exportFormat = ["html", "markdown", "both"].includes(merged.exportFormat) ? merged.exportFormat : "html";
      merged.exportVideo = merged.exportVideo !== false;
      merged.downloadAttachments = merged.downloadAttachments !== false;
      merged.useSelectedDirectory = merged.useSelectedDirectory === true;
      merged.videoMaxSizeMB = normalizeVideoMaxSizeMB(merged.videoMaxSizeMB);
      delete merged.settingsSchemaVersion;
      return merged;
    } catch (_) {
      return { ...DEFAULT_EXPORT_OPTIONS };
    }
  }

  function getThemePalette(name) {
    return THEME_PALETTES[name] || THEME_PALETTES.indigo;
  }

  let floatingButtonThemeColor = DEFAULT_EXPORT_OPTIONS.themeColor;
  let floatingButtonThemeTimer = 0;
  const floatingButtonColorScheme = typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

  function mixHexColor(colorA, colorB, amount = 0.5) {
    const parse = (value) => {
      const hex = String(value || "").trim().replace(/^#/, "");
      if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
      return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
    };
    const a = parse(colorA);
    const b = parse(colorB);
    if (!a || !b) return colorA;
    const ratio = Math.max(0, Math.min(1, Number(amount) || 0));
    return `#${a.map((channel, index) => Math.round(channel + (b[index] - channel) * ratio).toString(16).padStart(2, "0")).join("")}`;
  }

  function hexToRgba(color, alpha) {
    const hex = String(color || "").trim().replace(/^#/, "");
    if (!/^[0-9a-f]{6}$/i.test(hex)) return `rgba(79,70,229,${alpha})`;
    const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
    return `rgba(${channels.join(",")},${alpha})`;
  }

  function getFloatingButtonTheme(name, dark = false) {
    const palette = getThemePalette(name);
    const start = dark ? palette.darkAc : palette.ac;
    const middle = dark ? palette.ac : mixHexColor(palette.ac, palette.acD, 0.42);
    const end = dark ? mixHexColor(palette.ac, palette.acD, 0.42) : palette.acD;
    const hoverRatio = dark ? 0.13 : 0.09;
    return {
      background: `linear-gradient(135deg,${start} 0%,${middle} 58%,${end} 100%)`,
      hover: `linear-gradient(135deg,${mixHexColor(start, "#ffffff", hoverRatio)} 0%,${mixHexColor(middle, "#ffffff", hoverRatio)} 58%,${mixHexColor(end, "#ffffff", hoverRatio)} 100%)`,
      shadow: hexToRgba(dark ? palette.ac : palette.acD, dark ? 0.34 : 0.30),
    };
  }

  function applyFloatingButtonTheme(name = floatingButtonThemeColor) {
    floatingButtonThemeColor = Object.prototype.hasOwnProperty.call(THEME_PALETTES, name)
      ? name
      : DEFAULT_EXPORT_OPTIONS.themeColor;
    const root = document.getElementById(`${EXT_ID}-root`);
    if (!root) return;
    const dark = Boolean(floatingButtonColorScheme?.matches);
    const variant = dark ? "dark" : "light";
    const button = root.querySelector(".xs-exporter-btn");
    const shouldAnimate = Boolean(root.dataset.themeColor) && (
      root.dataset.themeColor !== floatingButtonThemeColor || root.dataset.themeVariant !== variant
    );
    const previousBackground = shouldAnimate && button && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(button).backgroundImage
      : "";
    const theme = getFloatingButtonTheme(floatingButtonThemeColor, dark);
    root.dataset.themeColor = floatingButtonThemeColor;
    root.dataset.themeVariant = variant;
    root.style.setProperty("--xs-btn-bg", theme.background);
    root.style.setProperty("--xs-btn-hover", theme.hover);
    root.style.setProperty("--xs-btn-shadow", theme.shadow);

    if (shouldAnimate && button && previousBackground && previousBackground !== "none") {
      root.style.setProperty("--xs-btn-transition-from", previousBackground);
      root.classList.remove("is-theme-transitioning");
      void button.offsetWidth;
      root.classList.add("is-theme-transitioning");
      if (floatingButtonThemeTimer) window.clearTimeout(floatingButtonThemeTimer);
      floatingButtonThemeTimer = window.setTimeout(() => {
        root.classList.remove("is-theme-transitioning");
        floatingButtonThemeTimer = 0;
      }, 560);
    }
  }

  async function refreshFloatingButtonTheme() {
    const options = await getExportOptions();
    applyFloatingButtonTheme(options.themeColor);
  }

  function buildExportThemeCss(options = {}) {
    const mode = options.appearance || "system";
    const defaultPalette = options.themeColor || "indigo";
    const p = getThemePalette(defaultPalette);

    // 默认主题色（当 data-xs-palette 未设置时使用）
    const accentCss = `
  :root {
    --xs-ac: ${p.ac}; --xs-ac-s: ${p.acS}; --xs-ac-b: ${p.acB}; --xs-ac-d: ${p.acD};
    --xs-select-arrow: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none'%3E%3Cpath d='M1 1.5l5 5 5-5' stroke='${encodeURIComponent(p.ac).replace(/%23/g, "%23")}' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  }
  @media (prefers-color-scheme: dark) {
    :root { --xs-ac: ${p.darkAc}; --xs-ac-s: ${p.darkAcS}; --xs-ac-b: ${p.darkAcB}; --xs-ac-d: ${p.darkAcD}; }
  }`;

    // 所有调色板的 light/dark 覆盖
    let paletteCss = "";
    for (const [name, pal] of Object.entries(THEME_PALETTES)) {
      paletteCss += `
  html[data-xs-palette="${name}"] { --xs-ac:${pal.ac}; --xs-ac-s:${pal.acS}; --xs-ac-b:${pal.acB}; --xs-ac-d:${pal.acD}; }
  html[data-xs-palette="${name}"][data-xs-mode="light"] { --xs-ac:${pal.ac}; --xs-ac-s:${pal.acS}; --xs-ac-b:${pal.acB}; --xs-ac-d:${pal.acD}; }
  html[data-xs-palette="${name}"][data-xs-mode="dark"] { --xs-ac:${pal.darkAc}; --xs-ac-s:${pal.darkAcS}; --xs-ac-b:${pal.darkAcB}; --xs-ac-d:${pal.darkAcD}; }`;
    }

    const lightCss = `
  html[data-xs-mode="light"] {
    color-scheme: light;
    --xs-bg:#f6f7f8; --xs-card:#ffffff; --xs-border:#e2e4e8; --xs-sep:#eceef2;
    --xs-text:#1c1e24; --xs-sub:#5f6470; --xs-muted:#9298a4;
    --xs-gray-s:#f3f4f6; --xs-gray-b:#d1d5db; --xs-gray-d:#374151;
    --xs-green:#059669; --xs-amber:#d97706; --xs-red:#dc2626;
    --xs-card-shadow:0 1px 4px rgba(0,0,0,.06), 0 4px 16px rgba(0,0,0,.04);
    --xs-card-shadow-h:0 2px 8px rgba(0,0,0,.08), 0 8px 24px rgba(0,0,0,.06);
    --xs-ac:${p.ac}; --xs-ac-s:${p.acS}; --xs-ac-b:${p.acB}; --xs-ac-d:${p.acD};
  }`;
    const darkCss = `
  html[data-xs-mode="dark"] {
    color-scheme: dark;
    --xs-bg:#111214; --xs-card:#1e2024; --xs-border:#2c2f35; --xs-sep:#252830;
    --xs-text:#e4e6ea; --xs-sub:#9298a4; --xs-muted:#5c626e;
    --xs-gray-s:#252830; --xs-gray-b:#383b42; --xs-gray-d:#d1d5db;
    --xs-green:#4ade80; --xs-amber:#fbbf24; --xs-red:#f87171;
    --xs-card-shadow:0 1px 5px rgba(0,0,0,.32), 0 8px 28px rgba(0,0,0,.28);
    --xs-card-shadow-h:0 2px 10px rgba(0,0,0,.42), 0 12px 34px rgba(0,0,0,.34);
    --xs-ac:${p.darkAc}; --xs-ac-s:${p.darkAcS}; --xs-ac-b:${p.darkAcB}; --xs-ac-d:${p.darkAcD};
  }`;
    return `${accentCss}\n${paletteCss}\n${lightCss}\n${darkCss}`;
  }

  // ─── 步骤定义 ─────────────────────────────────────────────────────────────
  const STEP_DEFS = [
    { id: "parse",    label: "读取正文/投票" },
    { id: "comments", label: "抓取评论/楼中楼" },
    { id: "images",   label: "内嵌头像/图片/表情" },
    { id: "attachments", label: "下载并压缩附件" },
    { id: "generate", label: "生成导出文件" },
    { id: "restore",  label: "恢复阅读位置" },
  ];
  // state: "pending" | "running" | "done" | "error"
  let stepState = {};   // { id: state }
  let stepEls   = {};   // { id: { wrap, icon, status, sub, bar, detail } }
  let stepImgProgress = { done: 0, total: 0, seen: new Set() };

  function log(msg) { console.log(`[${EXT_ID}] ${msg}`); }

  // ─── 进度面板 DOM ──────────────────────────────────────────────────────────
  let progressPanel = null;

  function showProgress(title = "正在导出心声帖子") {
    hideProgress();
    stepState = Object.fromEntries(STEP_DEFS.map(s => [s.id, "pending"]));
    stepEls   = {};

    const panel = document.createElement("div");
    panel.className = "xs-exporter-progress";
    panel.innerHTML = `
      <div class="xs-prog-title"></div>
      <div class="xs-prog-note">导出期间请保持当前帖子页面打开；选择固定目录后，文件会直接保存到该目录。</div>
      <div class="xs-prog-steps">${STEP_DEFS.map(s => `
        <div class="xs-step" data-id="${s.id}">
          <div class="xs-step-row">
            <span class="xs-step-icon">○</span>
            <span class="xs-step-label">${s.label}</span>
            <span class="xs-step-status">待执行</span>
          </div>
          <div class="xs-step-sub" hidden>
            <div class="xs-step-bar"><span style="width:0%"></span></div>
            <div class="xs-step-detail"></div>
          </div>
        </div>`).join("")}
      </div>
      <div class="xs-prog-actions"><button type="button" data-role="close">隐藏</button></div>
    `;
    const titleEl = panel.querySelector(".xs-prog-title");
    if (titleEl) titleEl.textContent = title;
    panel.querySelector('[data-role="close"]')?.addEventListener("click", hideProgress);

    for (const s of STEP_DEFS) {
      const wrap = panel.querySelector(`[data-id="${s.id}"]`);
      if (!wrap) continue;
      stepEls[s.id] = {
        wrap,
        icon:   wrap.querySelector(".xs-step-icon"),
        status: wrap.querySelector(".xs-step-status"),
        sub:    wrap.querySelector(".xs-step-sub"),
        bar:    wrap.querySelector(".xs-step-bar span"),
        detail: wrap.querySelector(".xs-step-detail"),
      };
    }

    progressPanel = panel;
    document.documentElement.appendChild(panel);
  }

  function hideProgress() {
    progressPanel?.remove();
    progressPanel = null;
    stepEls = {};
    stepImgProgress = { done: 0, total: 0, seen: new Set() };
  }

  const STEP_ICONS = { done: "✓", running: "◉", error: "✗", pending: "○" };

  function _applyStep(id, state, statusText, detail = "", pct = -1) {
    stepState[id] = state;
    const el = stepEls[id];
    if (!el) return;
    if (el.wrap) el.wrap.dataset.state = state;
    if (el.icon) el.icon.textContent = STEP_ICONS[state] ?? "○";
    if (el.status) el.status.textContent = statusText;
    if (state === "running") {
      if (el.sub) el.sub.hidden = false;
      if (detail && el.detail) el.detail.textContent = detail;
      if (pct >= 0 && el.bar) el.bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    } else {
      if (el.sub) el.sub.hidden = true;
    }
  }

  function setStepRunning(id, detail = "", pct = 0) {
    _applyStep(id, "running", detail || "处理中…", detail, pct);
  }
  function setStepDone(id, status = "完成") {
    _applyStep(id, "done", status);
  }
  function setStepError(id, status = "失败") {
    _applyStep(id, "error", status);
  }
  function setStepProgress(id, detail, pct = -1) {
    const el = stepEls[id];
    if (!el || stepState[id] !== "running") return;
    el.status.textContent = detail;
    if (detail)  el.detail.textContent = detail;
    if (pct >= 0) el.bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type !== "XS_ATTACHMENT_PROGRESS") return false;
      const done = Number(message.done || 0);
      const total = Math.max(1, Number(message.total || 1));
      const failed = Number(message.failed || 0);
      setStepProgress("attachments", `正在下载 ${done}/${total}${failed ? ` · 失败 ${failed}` : ""}`, (done / total) * 88);
      return false;
    });
  }

  // ─── 内嵌图片进度 ─────────────────────────────────────────────────────────
  function initImgProgress(total) {
    stepImgProgress = { done: 0, total: Math.max(1, total), seen: new Set() };
  }
  function tickImgProgress(url) {
    if (!url || stepImgProgress.seen.has(url)) return;
    stepImgProgress.seen.add(url);
    stepImgProgress.done += 1;
    const { done, total } = stepImgProgress;
    setStepProgress("images", `${done} / ${total} 张`, (done / total) * 100);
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
  const ATTACHMENT_DOWNLOAD_EVENT = "xs-exporter-attachment-download";
  const ATTACHMENT_DOWNLOAD_RESULT_MESSAGE = "xs-exporter-attachment-download-result";
  const ATTACHMENT_BRIDGE_SOURCE = "xinsheng-exporter-page-bridge";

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

  function getApiVideoUrls(video) {
    const sourceCandidates = [video?.extremeUrl, video?.highUrl, video?.mediumUrl, video?.lowUrl]
      .map((url) => absoluteUrl(url || ""))
      .filter((url, index, list) => url && list.indexOf(url) === index);
    const direct = sourceCandidates.find(isLikelyDirectVideoUrl) ||
      sourceCandidates.map(deriveDownloadUrlFromVideoUrl).find(Boolean) ||
      sourceCandidates.find((url) => !isLikelyHlsUrl(url)) || "";
    return { source: sourceCandidates[0] || "", direct };
  }

  function getApiVideoPoster(video, imageMap = new Map()) {
    const byCover = video?.coverId != null ? imageMap.get(String(video.coverId)) : null;
    return absoluteUrl(video?.imgUrl || getApiImageUrl(byCover) || "");
  }

  function buildApiVideoExportHtml(video, imageMap = new Map()) {
    if (!video) return "";
    const { source, direct } = getApiVideoUrls(video);
    const poster = getApiVideoPoster(video, imageMap);
    const title = normalizeText(video.fileName) || "这里有一个视频";
    const intro = normalizeText(video.introduction);
    return `<div class="xs-exported-video" data-xs-video-card="true" data-xs-api-video="true" data-xs-video-id="${escapeHtml(video.id || "")}" data-xs-video-url="${escapeHtml(source)}" data-xs-video-download-url="${escapeHtml(direct)}">
      <div class="xs-video-title">${escapeHtml(title)}</div>
      ${poster ? `<div class="xs-video-poster"><img src="${escapeHtml(poster)}" data-original-src="${escapeHtml(poster)}" alt="视频封面"></div>` : ""}
      ${intro ? `<div class="xs-video-intro">${escapeHtml(intro)}</div>` : ""}
    </div>`;
  }

  function sanitizeApiContentHtml(html, compactMode = false) {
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
        if (compactMode) {
          el.replaceWith(...Array.from(el.childNodes));
          continue;
        }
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

  function buildApiContentHtml(rawContent, images = [], videos = [], emojiMap = new Map(), appendUnused = true, compactMode = false) {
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
    return sanitizeApiContentHtml(content, compactMode);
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

  function attachmentCheckUrl(attachmentId) {
    const id = normalizeAttachmentId(attachmentId);
    return id ? new URL(`/xsapi/user/v1/attachment/download/check?attachmentId=${encodeURIComponent(id)}`, location.origin).href : "";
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

  function attachmentUrlScore(url) {
    const value = String(url || "");
    if (!isLikelyAttachmentDownloadUrl(value, "attachment")) return -1000;
    let score = 0;
    if (/\/download\//i.test(value)) score += 60;
    if (/attachment|attach|file/i.test(value)) score += 25;
    if (/\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|tar|gz|txt|md|csv|json|py|c|cc|cpp|h|hpp|java|js|ts|html?|apk|exe|bin|log)(?:[?#]|$)/i.test(value)) score += 50;
    if (/\/check(?:[/?#]|$)|download\/check/i.test(value)) score -= 80;
    if (isOfficePreviewUrl(value)) score -= 200;
    return score;
  }

  function chooseAttachmentCandidate(candidates, filename = "") {
    const wanted = normalizeText(filename);
    return (candidates || [])
      .filter((candidate) => !wanted || normalizeText(candidate?.filename) === wanted)
      .map((candidate) => ({
        candidate,
        score: attachmentUrlScore(candidate?.url) + (attachmentIdFromUrl(candidate?.url) ? 180 : normalizeAttachmentId(candidate?.id) ? 90 : 0),
      }))
      .filter((item) => item.score > -1000)
      .sort((a, b) => b.score - a.score)[0]?.candidate || null;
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

  function probeAttachmentItemFromMainWorld(item) {
    return new Promise((resolve) => {
      if (!item) return resolve([]);
      const requestId = `xs-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      item.dataset.xsAttachmentProbeId = requestId;
      const onResult = (event) => {
        if (String(event?.detail || "") !== requestId) return;
        document.removeEventListener("xs-exporter-attachment-probe-result", onResult);
        const carrier = document.querySelector(`script[data-xs-attachment-probe-result="${CSS.escape(requestId)}"]`);
        let result = [];
        try { result = JSON.parse(carrier?.textContent || "[]"); } catch (_) {}
        carrier?.remove();
        delete item.dataset.xsAttachmentProbeId;
        resolve(Array.isArray(result) ? result : []);
      };
      document.addEventListener("xs-exporter-attachment-probe-result", onResult);
      document.dispatchEvent(new CustomEvent("xs-exporter-attachment-probe", { detail: requestId }));
      setTimeout(() => {
        document.removeEventListener("xs-exporter-attachment-probe-result", onResult);
        delete item.dataset.xsAttachmentProbeId;
        resolve([]);
      }, 900);
    });
  }

  function resolveAttachmentItemFromMainWorld(item) {
    return new Promise((resolve) => {
      if (!item) return resolve({ candidates: [], urls: [] });
      const requestId = `xs-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      item.dataset.xsAttachmentProbeId = requestId;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        document.removeEventListener("xs-exporter-attachment-resolve-result", onResult);
        delete item.dataset.xsAttachmentProbeId;
        resolve(value);
      };
      const onResult = (event) => {
        if (String(event?.detail || "") !== requestId) return;
        const carrier = document.querySelector(`script[data-xs-attachment-resolve-result="${CSS.escape(requestId)}"]`);
        let result = { candidates: [], urls: [] };
        try { result = JSON.parse(carrier?.textContent || "{}"); } catch (_) {}
        carrier?.remove();
        finish(result && typeof result === "object" ? result : { candidates: [], urls: [] });
      };
      document.addEventListener("xs-exporter-attachment-resolve-result", onResult);
      document.dispatchEvent(new CustomEvent("xs-exporter-attachment-resolve", { detail: requestId }));
      setTimeout(() => finish({ candidates: [], urls: [] }), 4200);
    });
  }

  async function extractAttachmentsFromDom(root, owner = {}) {
    if (!root?.querySelectorAll) return [];
    const items = Array.from(root.querySelectorAll(".attach-common-item"));
    const fallbackItems = items.length ? items : Array.from(root.querySelectorAll(".common-attach"));
    const out = [];
    for (const item of fallbackItems) {
      const filename = normalizeText(item.querySelector?.(".attach-name")?.getAttribute("title") || item.querySelector?.(".attach-name")?.textContent);
      if (!filename) continue;
      let url = getDirectAttachmentUrl(item);
      let id = normalizeAttachmentId(item.getAttribute?.("data-attachment-id") || item.getAttribute?.("data-file-id") || "");
      if (!url) {
        const candidates = await probeAttachmentItemFromMainWorld(item);
        const matched = chooseAttachmentCandidate(candidates, filename) || chooseAttachmentCandidate(candidates);
        if (matched) {
          url = isLikelyAttachmentDownloadUrl(matched.url, matched.context) ? absoluteUrl(matched.url) : "";
          if (hasInvalidAttachmentEndpointId(url)) url = "";
          id = id || normalizeAttachmentId(matched.id);
        }
      }
      if (!url) {
        const resolved = await resolveAttachmentItemFromMainWorld(item);
        const matched = chooseAttachmentCandidate(resolved.candidates, filename) || chooseAttachmentCandidate(resolved.candidates);
        const resolvedUrl = [matched?.url, ...(resolved.urls || []).map((entry) => entry?.url || entry)]
          .filter((candidateUrl) => candidateUrl && !hasInvalidAttachmentEndpointId(candidateUrl))
          .map((candidateUrl) => ({
            url: candidateUrl,
            score: attachmentUrlScore(candidateUrl) + (attachmentIdFromUrl(candidateUrl) ? 180 : 0),
          }))
          .filter((entry) => entry.score > -1000)
          .sort((a, b) => b.score - a.score)[0]?.url || "";
        url = absoluteUrl(resolvedUrl);
        id = attachmentIdFromUrl(url) || id || normalizeAttachmentId(matched?.id);
      }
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
  }

  function getTopicStatusClass(statusText) {
    const text = cleanTopicStatusText(statusText);
    if (/投票中|进行中|报名中|征集中/.test(text)) return "voting";
    if (/已投票|已参与|已选择/.test(text)) return "voted";
    if (/已结束|结束|已关闭|关闭|终止|过期/.test(text)) return "ended";
    if (/已删除|不可见|屏蔽/.test(text)) return "danger";
    return "default";
  }

  function renderStatusBadge(statusText, className = "topic-status-badge") {
    const text = cleanTopicStatusText(statusText);
    if (!text) return "";
    return `<span class="${className} ${className}--${getTopicStatusClass(text)}">${escapeHtml(text)}</span>`;
  }

  function parseCountNumber(text) {
    const value = normalizeText(text);
    if (!value || /^(点赞|收藏|转发|分享)$/.test(value)) return 0;
    const wan = value.match(/(-?\d+(?:\.\d+)?)\s*[万wW]/);
    if (wan) return Math.round(Number(wan[1]) * 10000);
    const m = value.match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : 0;
  }

  function getCommentLikeTotal(comment) {
    const own = parseCountNumber(comment?.likeCount);
    const child = (comment?.childComments || []).reduce((sum, c) => sum + parseCountNumber(c?.likeCount), 0);
    return own + child;
  }

  function decorateTopicStatusBadges(root = document) {
    for (const el of $$(".topic-title .detail-status", root)) {
      const text = cleanTopicStatusText(el.textContent);
      if (!text) continue;
      el.textContent = text;
      el.classList.add("xs-topic-status-badge", `xs-topic-status-badge--${getTopicStatusClass(text)}`);
    }
  }

  // 提取名字文本，剔除内嵌徽章（.real-name、.author-cn）的文字，避免导出后显示"张三 实名"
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


  const videoCaptureDone = new WeakSet();

  function hasUsableVideoDownloadCandidate(container) {
    const candidates = extractVideoUrlCandidates(container);
    return candidates.some((item) =>
      isLikelyDirectVideoUrl(item.url) ||
      isLikelyHlsUrl(item.url) ||
      item.kind === 'download'
    );
  }

  function findVideoDownloadClickTarget(container) {
    if (!container) return null;
    const selectors = [
      '.download-icon-item',
      '.audit-btns-comment .left',
      '.audit-btns-comment',
      '[class*="download"]',
      '[title*="下载"]'
    ];
    for (const selector of selectors) {
      const nodes = $$(selector, container);
      for (const node of nodes) {
        const text = normalizeText(node.innerText || node.textContent || node.getAttribute('title') || '');
        if (/下载/.test(text) || /download/i.test(node.className || '')) return node;
      }
    }
    return null;
  }

  async function pollCapturedVideoUrls(sessionId, timeout = 4500) {
    const start = Date.now();
    let last = { urls: [], checks: [], hls: [] };
    while (Date.now() - start < timeout) {
      await sleep(160);
      const res = await extensionMessage({ type: 'XS_VIDEO_CAPTURE_GET', sessionId });
      if (res?.ok) {
        last = res;
        if ((res.urls || []).some((url) => /\/download\//i.test(url))) return res;
      }
    }
    return last;
  }

  async function captureOneVideoDownloadByClick(container) {
    if (!container || videoCaptureDone.has(container)) return '';
    videoCaptureDone.add(container);

    // 已有 m3u8 或下载链接时不需要触发真实下载按钮。
    if (hasUsableVideoDownloadCandidate(container)) return '';

    const clickTarget = findVideoDownloadClickTarget(container);
    if (!clickTarget) return '';

    const start = await extensionMessage({ type: 'XS_VIDEO_CAPTURE_START' });
    if (!start?.ok || !start.sessionId) return '';

    try {
      log('尝试捕获视频下载链接：模拟点击“点击下载”（会立即取消真实下载）');
      clickTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
      clickTarget.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
      clickTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));

      const captured = await pollCapturedVideoUrls(start.sessionId, 5200);
      const url = (captured.urls || []).find((item) => /^https:\/\/imss-video(?:-sz)?\.huawei\.com\/download\//i.test(item));
      if (url) {
        container.setAttribute('data-xs-captured-video-url', url);
        container.setAttribute('data-xs-video-download-url', url);
        log(`已捕获视频下载链接：${url}`);
        return url;
      }
      const check = (captured.checks || [])[0];
      if (check) {
        container.setAttribute('data-xs-video-check-url', check);
        log(`仅捕获到视频校验链接，未捕获最终下载地址：${check}`);
      }
      return '';
    } catch (error) {
      log(`视频下载链接捕获失败：${error?.message || error}`);
      return '';
    } finally {
      await extensionMessage({ type: 'XS_VIDEO_CAPTURE_STOP', sessionId: start.sessionId });
    }
  }

  async function captureVideoDownloadsByClickForRoots(roots) {
    const list = Array.isArray(roots) ? roots : [roots];
    const containers = [];
    for (const root of list) {
      if (!root || !document.contains(root)) continue;
      containers.push(...findVideoContainers(root));
    }
    const unique = Array.from(new Set(containers))
      .filter((el) => el && document.contains(el) && !el.closest('.xs-exported-video'));
    if (!unique.length) return;

    let capturedCount = 0;
    for (const container of unique) {
      const url = await captureOneVideoDownloadByClick(container);
      if (url) capturedCount++;
      // 避免连续触发下载按钮造成页面/下载管理器压力。
      if (url) await sleep(120);
    }
    if (capturedCount) log(`视频下载链接捕获完成：${capturedCount} 个`);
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

  function safePercentWidth(percentText) {
    const match = String(percentText || "").match(/([0-9]+(?:\.[0-9]+)?)\s*%/);
    if (!match) return "0%";
    const value = Math.max(0, Math.min(100, Number(match[1])));
    return `${value}%`;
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


  async function parsePostMeta(options = DEFAULT_EXPORT_OPTIONS) {
    const compactMode = isCompactExport(options);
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

      // 精简模式只使用 API 数据，不读取页面上的积分、勋章、实名、官方认证、
      // 置顶状态、来源链接、帖子操作数等补充信息。
      if (!compactMode) {
        try {
          dom = { ...dom, ...(await parsePostMetaFromDom({ includeContent: false })) };
        } catch (domError) {
          log(`页面补充信息读取失败，继续使用 API 数据：${domError?.message || domError}`);
        }
      }

      let contentHtml = buildApiContentHtml(
        extractApiPostContent(apiData),
        apiData?.images || [],
        apiData?.videos || [],
        new Map(),
        true,
        compactMode
      );

      // 全量模式在极少数特殊帖 API 正文为空时，才回退到原有 DOM 正文抓取；
      // 精简模式严格保持“仅 API”。
      if (!compactMode && !normalizeText(stripHtml(contentHtml)) && !(apiData?.images || []).length && !(apiData?.videos || []).length) {
        const fullDom = await parsePostMetaFromDom({ includeContent: true });
        contentHtml = fullDom.contentHtml;
      }

      const apiAuthor = normalizeText(apiData?.author?.maskName);
      const author = apiAuthor || dom.author || "";
      const authorProfile = compactMode
        ? {
            name: author || "匿名用户",
            userUrl: "",
            avatar: absoluteUrl(apiData?.author?.faceUrl || ""),
            scores: [],
            medals: [],
            isRealName: false,
            isAuthor: false,
            isOfficial: false,
          }
        : (dom.authorProfile || {
            name: author,
            userUrl: "",
            avatar: "",
            scores: [],
            medals: [],
            isRealName: false,
            isAuthor: true,
            isOfficial: false,
          });
      if (!authorProfile.name) authorProfile.name = author;
      if (!compactMode) authorProfile.isAuthor = true;

      const sectionName = normalizeText(apiData?.sectionName);
      const breadcrumb = compactMode
        ? (sectionName ? [sectionName] : [])
        : Array.from(new Set([...(dom.breadcrumb || []), sectionName].filter(Boolean)));
      const structuredFields = compactMode
        ? buildApiStructuredFields(apiData)
        : mergeStructuredFields(dom.structuredFields, buildApiStructuredFields(apiData));
      const apiActivityRegistration = parseApiActivityRegistration(apiData?.fields);
      const activityRegistration = compactMode
        ? apiActivityRegistration
        : mergeActivityRegistration(apiActivityRegistration, dom.activityRegistration);
      const apiPublishTime = formatApiTimestamp(apiData?.createTime ?? apiData?.publishTime ?? apiData?.publishTimestamp);
      const apiAttachments = extractAttachmentsFromApi(apiData, {
        ownerType: "post",
        ownerId: getPostUuid(),
        ownerLabel: "正文",
      });
      const attachments = compactMode ? apiAttachments : mergeAttachmentLists(apiAttachments, dom.attachments);

      log(compactMode
        ? "帖子正文已通过 API 获取；精简模式未读取页面补充信息"
        : "帖子正文已通过 API 获取；页面 DOM 仅用于补充投票、状态和用户侧栏信息");
      return {
        ...dom,
        title: extractApiPostTitle(apiData) || dom.title,
        author,
        authorProfile,
        publishTime: apiPublishTime || (compactMode ? "" : dom.publishTime),
        browseCount: apiData?.viewCount == null ? (compactMode ? "" : dom.browseCount) : String(apiData.viewCount),
        commentCount: apiData?.commentCount == null ? (compactMode ? "" : dom.commentCount) : String(apiData.commentCount),
        contentHtml,
        breadcrumb,
        structuredFields,
        activityRegistration,
        vote: compactMode ? parseApiVote(apiData?.fields) : (dom.vote || parseApiVote(apiData?.fields)),
        tip: compactMode ? "" : dom.tip,
        status: compactMode ? "" : dom.status,
        sourceInfo: compactMode ? null : dom.sourceInfo,
        topicActions: compactMode ? null : dom.topicActions,
        likeCount: firstApiCount(apiData, ["likeCount", "likeNum", "upCount", "supportCount"]) || (compactMode ? "" : dom.likeCount),
        dislikeCount: firstApiCount(apiData, ["dislikeCount", "dislikeNum", "unlikeCount", "downCount", "treadCount", "opposeCount"]) || (compactMode ? "" : dom.dislikeCount),
        images: extractImagesFromHtml(contentHtml),
        links: compactMode ? [] : extractLinksFromHtml(contentHtml),
        attachments,
        apiAuthorMaskId: apiData?.author?.maskId == null ? "" : String(apiData.author.maskId),
        apiDetail: apiData,
        apiOnly: compactMode,
      };
    } catch (error) {
      if (compactMode) {
        throw new Error(`精简模式仅使用 API，但帖子详情 API 获取失败：${error?.message || error}`);
      }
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
  }

  async function expandChildComments(commentCard) {
    const viewAll = $(".view-all-comment .view-all-text", commentCard);
    if (!viewAll) return;
    const beforeCount = $$(".child-comment-card", commentCard).length;
    log(`展开楼中楼：${normalizeText(viewAll.textContent)}`);
    viewAll.click();
    await waitFor(
      () => {
        const afterCount = $$(".child-comment-card", commentCard).length;
        return afterCount > beforeCount || $(".child-comment-pager", commentCard) || !$(".view-all-comment .view-all-text", commentCard);
      },
      { timeout: 10000, interval: 150, label: "楼中楼展开" }
    );
    await sleep(300);
  }

  async function collectChildComments(commentCard) {
    await expandChildComments(commentCard);
    const result = [];
    const seen = new Set();

    for (let guard = 0; guard < 30; guard++) {
      // v1.15：楼中楼按父评论卡片批量触发懒加载，避免每条楼中楼都上下滚动。
      await triggerLazyImages(commentCard, { force: true, maxSteps: 5, waitStable: true });
      const cards = $$(".child-comment-card", commentCard);
      for (const childCard of cards) {
        const item = await parseChildComment(childCard);
        const key = keyOfChildComment(item);
        if (!seen.has(key)) {
          seen.add(key);
          result.push(item);
        }
      }

      const next = $(".child-comment-pager .btn-next", commentCard);
      if (!next || isDisabled(next)) break;

      const oldSig = childPageSignature(commentCard);
      log(`楼中楼下一页：已收集 ${result.length} 条`);
      next.click();
      await waitForChildPageChange(commentCard, oldSig);
    }

    return result;
  }

  async function parseCurrentCommentPage(pageNo) {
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
    await goToMainCommentPage(pos.page || 1);
    await waitFor(() => getCommentCards().length > 0 || !$("#comment-pager, .comment-pager"), {
      timeout: 8000,
      interval: 120,
      label: "恢复评论页",
    });

    let target = null;
    if (pos.id) target = getCommentCards().find((card) => getTopCommentId(card) === pos.id) || null;
    if (!target && pos.floor) {
      target = getCommentCards().find((card) => normalizeText($(".nc-floor .text", card)?.textContent) === pos.floor) || null;
    }

    if (target) {
      try { target.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" }); } catch (_) {}
      window.scrollBy(0, -90);
    } else if (Number.isFinite(pos.scrollY)) {
      window.scrollTo(0, pos.scrollY);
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
        const profileRoots = cards.map((card) => getDirectChildByClass(card, "left") || $(".user-left", card)?.closest(".left")).filter(Boolean);
        const missingCards = cards.filter((card) => {
          const id = getTopCommentId(card);
          return id && !knownApiIds.has(String(id));
        });
        // 积分、勋章、实名/官方/置顶等不在 API 中，继续沿用原有页面方式读取；
        // 只批量预热左侧用户信息区，不再滚动加载 API 已提供的评论正文、附件或楼中楼。
        await fastWarmCommentCards(profileRoots, { maxPositions: 8, delay: 20, waitStable: false, loadingTimeout: 360 });
        await repairMissingLazyAssets(profileRoots, { maxRounds: 1, maxPositions: 10, delay: 24, stableTimeout: 420 });
        // 置顶、实名等特殊评论可能只出现在页面 DOM，而不在常规评论 API 的 list 中。
        // 仅对这些缺失卡片补充预热并读取完整正文，避免恢复旧版的全页反复滚动。
        if (missingCards.length) {
          await fastWarmCommentCards(missingCards, { maxPositions: 6, delay: 24, waitStable: false, loadingTimeout: 460 });
          await repairMissingLazyAssets(missingCards, { maxRounds: 1, maxPositions: 10, delay: 30, stableTimeout: 560 });
        }
        for (const card of cards) {
          const profileRoot = getDirectChildByClass(card, "left") || $(".user-left", card)?.closest(".left") || card;
          annotateLoadedResourceSnapshot(profileRoot);
          ensureSnapshotImages(profileRoot);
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

  function mergeApiAuthorProfile(name, faceUrl, supplement, isAuthor, compactMode = false) {
    if (compactMode) {
      return {
        name: name || "匿名用户",
        userUrl: "",
        avatar: absoluteUrl(faceUrl || ""),
        scores: [],
        medals: [],
        isRealName: false,
        isAuthor: false,
        isOfficial: false,
      };
    }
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

  function convertApiReply(reply, parentComment, emojiMap, authorMaskId, compactMode = false) {
    const author = normalizeText(reply?.maskName) || "匿名用户";
    const maskId = reply?.maskId == null ? "" : String(reply.maskId);
    const isAuthor = !compactMode && Boolean(authorMaskId && maskId && maskId === String(authorMaskId));
    const contentHtml = buildApiContentHtml(
      reply?.content || "",
      parentComment?.images || [],
      parentComment?.videos || [],
      emojiMap,
      false,
      compactMode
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
      links: compactMode ? [] : extractLinksFromHtml(contentHtml),
      attachments,
      sortTime: apiTimestampMs(reply?.createTime),
    };
  }

  function convertApiTopComment(comment, replies, emojiMap, authorMaskId, supplement, compactMode = false) {
    const id = comment?.commentId == null ? "" : String(comment.commentId);
    const author = normalizeText(comment?.maskName) || (!compactMode ? supplement?.author : "") || "匿名用户";
    const maskId = comment?.maskId == null ? "" : String(comment.maskId);
    const isAuthor = !compactMode && Boolean(
      supplement?.isAuthor ||
      (authorMaskId && maskId && maskId === String(authorMaskId))
    );
    const contentHtml = buildApiContentHtml(
      comment?.content || "",
      comment?.images || [],
      comment?.videos || [],
      emojiMap,
      true,
      compactMode
    );
    const childComments = (replies || [])
      .map((reply) => convertApiReply(reply, comment, emojiMap, authorMaskId, compactMode))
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
    }), compactMode ? [] : supplement?.attachments);
    return {
      id,
      floor: formatApiFloor(comment?.floor) || (!compactMode ? supplement?.floor : "") || "",
      author,
      maskId: maskId || (!compactMode ? supplement?.maskId : "") || "",
      userUrl: compactMode ? "" : (supplement?.userUrl || ""),
      authorProfile: mergeApiAuthorProfile(author, comment?.faceUrl, compactMode ? null : supplement, isAuthor, compactMode),
      time: formatApiTimestamp(comment?.createTime) || (!compactMode ? supplement?.time : "") || "",
      likeCount: firstApiCount(comment, ["likeCount", "likeNum", "upCount", "supportCount"]),
      dislikeCount: firstApiCount(comment, ["dislikeCount", "dislikeNum", "unlikeCount", "downCount", "treadCount", "opposeCount"]),
      replyCount: String(Math.max(replyCount, childComments.length)),
      isAuthor,
      isRealName: compactMode ? false : Boolean(supplement?.isRealName),
      isOfficial: compactMode ? false : Boolean(supplement?.isOfficial),
      isPinned: compactMode ? false : Boolean(supplement?.isPinned),
      contentHtml,
      images: extractImagesFromHtml(contentHtml),
      links: compactMode ? [] : extractLinksFromHtml(contentHtml),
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

  async function collectAllCommentsFromApi(post, options = DEFAULT_EXPORT_OPTIONS) {
    const compactMode = isCompactExport(options);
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

    // 全量模式沿用原方式轻量补充 API 不提供的积分、勋章、实名/官方/置顶等信息，
    // 并将只出现在页面 DOM 中的特殊评论补回；精简模式仍严格跳过 DOM。
    const apiCommentIds = new Set(rawComments.map((comment) => comment?.commentId == null ? "" : String(comment.commentId)).filter(Boolean));
    const domResult = !compactMode
      ? await collectDomCommentSupplements(apiCommentIds)
      : { supplements: new Map(), recoveredComments: new Map() };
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
        compactMode ? null : supplements.get(id),
        compactMode
      ));
    }

    const recovered = Array.from(domResult.recoveredComments.values());
    if (recovered.length) {
      await runLimited(recovered, 4, async (comment) => hydrateRecoveredDomComment(comment, emojiMap, authorMaskId));
      log(`已根据页面与 API 的评论 ID 对账补回 ${recovered.length} 条评论`);
    }
    const merged = mergeUniqueTopComments(converted, recovered);
    const recoveredText = recovered.length ? `，页面补回 ${recovered.length} 条` : "";
    setStepProgress("comments", `API 已获取 ${converted.length} 条一级评论${recoveredText}${compactMode ? "（精简模式）" : ""}`, 98);
    return ensureCommentFloorsByTime(merged);
  }

  async function collectAllComments(post, options = DEFAULT_EXPORT_OPTIONS) {
    const compactMode = isCompactExport(options);
    try {
      if (!getPostUuid()) throw new Error("未找到帖子 uuid");
      const comments = await collectAllCommentsFromApi(post, options);
      log(`评论已通过 API 获取：${comments.length} 条一级评论`);
      return comments;
    } catch (error) {
      if (compactMode) {
        throw new Error(`精简模式仅使用 API，但评论 API 获取失败：${error?.message || error}`);
      }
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

      log(`图片内嵌失败，保留原链接：${abs}（bg: ${bgResult?.error ?? "无响应"}）`);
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

  const videoDataUrlCache = new Map();
  const videoProbeCache = new Map();

  function formatMegabytes(bytes, digits = 1) {
    const value = Number(bytes || 0) / 1024 / 1024;
    return `${value.toFixed(value >= 100 ? 0 : digits)}MB`;
  }

  function inferVideoMimeForPage(url, headerMime = "") {
    const header = String(headerMime || "").split(";")[0].trim().toLowerCase();
    if (header.startsWith("video/")) return header;
    const clean = String(url || "").split("?")[0].split("#")[0].toLowerCase();
    if (clean.endsWith(".webm")) return "video/webm";
    if (clean.endsWith(".ogg") || clean.endsWith(".ogv")) return "video/ogg";
    if (clean.endsWith(".mov")) return "video/quicktime";
    if (clean.endsWith(".m4v")) return "video/x-m4v";
    return "video/mp4";
  }

  function getResponseDeclaredSize(response) {
    const contentRange = String(response?.headers?.get("content-range") || "");
    const rangeMatch = contentRange.match(/\/(\d+)\s*$/);
    if (rangeMatch) {
      const total = Number(rangeMatch[1]);
      if (Number.isFinite(total) && total >= 0) return total;
    }
    const length = Number(response?.headers?.get("content-length") || 0);
    return Number.isFinite(length) && length > 0 ? length : 0;
  }

  function makeVideoTooLargeError(bytes, maxBytes) {
    const error = new Error(`文件过大：${formatMegabytes(bytes)}，超过上限 ${formatMegabytes(maxBytes, 0)}`);
    error.code = "VIDEO_TOO_LARGE";
    error.bytes = Number(bytes || 0);
    error.maxBytes = Number(maxBytes || 0);
    return error;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(blob);
    });
  }

  async function responseToLimitedBlob(response, maxBytes, mime) {
    const declared = getResponseDeclaredSize(response);
    if (maxBytes > 0 && declared > maxBytes) {
      try { await response.body?.cancel(); } catch (_) {}
      throw makeVideoTooLargeError(declared, maxBytes);
    }

    if (!response.body?.getReader) {
      const blob = await response.blob();
      if (maxBytes > 0 && blob.size > maxBytes) throw makeVideoTooLargeError(blob.size, maxBytes);
      return blob.type?.startsWith("video/") ? blob : new Blob([blob], { type: mime });
    }

    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        total += value.byteLength;
        if (maxBytes > 0 && total > maxBytes) {
          try { await reader.cancel("video too large"); } catch (_) {}
          throw makeVideoTooLargeError(total, maxBytes);
        }
        chunks.push(value);
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
    return new Blob(chunks, { type: mime });
  }

  async function fetchVideoAsDataUrlInPage(url, maxBytes = 0) {
    const abs = absoluteUrl(url);
    const attempts = [
      { credentials: "omit", cache: "force-cache" },
      { credentials: "omit", cache: "reload" },
      { credentials: "include", cache: "force-cache" },
    ];
    let lastError = null;
    for (const opt of attempts) {
      try {
        const response = await fetch(abs, {
          method: "GET",
          mode: "cors",
          credentials: opt.credentials,
          cache: opt.cache,
          redirect: "follow",
          headers: { Accept: "video/mp4,video/webm,video/ogg,application/octet-stream,*/*;q=0.8" },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const responseType = String(response.headers.get("content-type") || "").toLowerCase();
        if (/mpegurl|m3u8/.test(responseType)) {
          try { await response.body?.cancel(); } catch (_) {}
          throw new Error("接口返回 HLS 播放列表而非完整视频文件");
        }
        const mime = inferVideoMimeForPage(abs, response.headers.get("content-type"));
        const blob = await responseToLimitedBlob(response, maxBytes, mime);
        return { ok: true, dataUrl: await blobToDataUrl(blob), bytes: blob.size, mime };
      } catch (error) {
        if (error?.code === "VIDEO_TOO_LARGE") throw error;
        lastError = error;
      }
    }
    throw lastError || new Error("页面内 fetch 视频失败");
  }

  async function probeVideoSize(url) {
    const abs = absoluteUrl(url);
    if (!abs) return { ok: false, known: false, bytes: 0 };
    if (videoProbeCache.has(abs)) return videoProbeCache.get(abs);
    const promise = extensionMessage({
      type: "XS_PROBE_MEDIA_SIZE",
      url: abs,
      pageUrl: location.href,
    }).then((result) => result?.ok
      ? { ok: true, known: Boolean(result.known), bytes: Number(result.bytes || 0), mime: result.mime || "" }
      : { ok: false, known: false, bytes: 0, error: result?.error || "探测失败" });
    videoProbeCache.set(abs, promise);
    return promise;
  }

  async function videoToDataUrl(url, maxBytes) {
    const abs = absoluteUrl(url);
    if (!abs || abs.startsWith("blob:")) return { ok: false, reason: "invalid", error: "无有效视频地址" };
    if (abs.startsWith("data:video/")) return { ok: true, dataUrl: abs, bytes: 0 };
    const cacheKey = `${abs}\u0000${Number(maxBytes || 0)}`;
    if (videoDataUrlCache.has(cacheKey)) return videoDataUrlCache.get(cacheKey);

    const promise = (async () => {
      log(`检查并内嵌完整视频：${abs}`);

      // 先通过扩展后台进行 HEAD/Range 探测；已知超限时不会开始下载正文。
      if (maxBytes > 0) {
        const probe = await probeVideoSize(abs);
        if (probe.ok && probe.known && probe.bytes > maxBytes) {
          log(`视频超过保护上限，未开始下载：${formatMegabytes(probe.bytes)} > ${formatMegabytes(maxBytes, 0)}`);
          return { ok: false, reason: "too_large", bytes: probe.bytes, maxBytes };
        }
      }

      // 页面下载采用流式计数；即使服务端不返回 Content-Length，也会在越过阈值后立即取消。
      try {
        const result = await fetchVideoAsDataUrlInPage(abs, maxBytes);
        log(`视频已完整内嵌（${formatMegabytes(result.bytes)}）：${abs}`);
        return result;
      } catch (pageError) {
        if (pageError?.code === "VIDEO_TOO_LARGE") {
          return { ok: false, reason: "too_large", bytes: pageError.bytes, maxBytes };
        }
        log(`页面内下载视频失败，尝试后台下载：${pageError?.message || pageError}`);
      }

      const result = await extensionMessage({
        type: "XS_FETCH_VIDEO_AS_DATA_URL",
        url: abs,
        pageUrl: location.href,
        maxBytes,
      });
      if (result?.ok && result.dataUrl) {
        log(`视频已完整内嵌${result.bytes ? `（${formatMegabytes(result.bytes)}）` : ""}：${abs}`);
        return { ok: true, dataUrl: result.dataUrl, bytes: Number(result.bytes || 0), mime: result.mime || "video/mp4" };
      }
      if (result?.code === "VIDEO_TOO_LARGE") {
        return { ok: false, reason: "too_large", bytes: Number(result.bytes || 0), maxBytes: Number(result.maxBytes || maxBytes) };
      }
      log(`视频内嵌失败：${abs}（${result?.error || "无响应"}）`);
      return { ok: false, reason: "failed", error: result?.error || "视频下载或内嵌失败" };
    })();

    videoDataUrlCache.set(cacheKey, promise);
    return promise;
  }

  function getVideoCardSource(card) {
    const direct = absoluteUrl(card?.getAttribute("data-xs-video-download-url") || "");
    const source = absoluteUrl(card?.getAttribute("data-xs-video-url") || "");
    if (isLikelyDirectVideoUrl(direct)) return direct;
    if (isLikelyDirectVideoUrl(source)) return source;
    const derived = deriveDownloadUrlFromVideoUrl(direct || source);
    if (derived) return derived;
    if (direct && !isLikelyHlsUrl(direct)) return direct;
    if (source && !isLikelyHlsUrl(source)) return source;
    return "";
  }

  function readVideoCardMeta(card) {
    return {
      title: normalizeText($(".xs-video-title", card)?.textContent) || "这里有一个视频",
      intro: normalizeText($(".xs-video-intro", card)?.textContent),
      poster: absoluteUrl($(".xs-video-poster img", card)?.getAttribute("src") || $("video", card)?.getAttribute("poster") || ""),
      source: getVideoCardSource(card),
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

  let activeVideoEmbedStats = null;

  function collectVideoUrlsFromHtml(html) {
    if (!html) return [];
    const box = document.createElement("div");
    box.innerHTML = html;
    return Array.from(new Set($$(".xs-exported-video", box).map(getVideoCardSource).filter(Boolean)));
  }

  async function embedVideosInHtml(html, options = DEFAULT_EXPORT_OPTIONS) {
    if (!html) return html;
    const exportVideo = options?.exportVideo !== false;
    const maxSizeMB = normalizeVideoMaxSizeMB(options?.videoMaxSizeMB);
    const maxBytes = maxSizeMB * 1024 * 1024;
    const box = document.createElement("div");
    box.innerHTML = html;
    cleanupExportedVideoArtifacts(box);
    $$("video", box).forEach((video) => {
      if (!video.closest(".xs-exported-video")) video.remove();
    });

    for (const card of $$(".xs-exported-video", box)) {
      const meta = readVideoCardMeta(card);
      meta.poster = await embedVideoPoster(meta.poster);
      if (activeVideoEmbedStats) activeVideoEmbedStats.processed += 1;

      if (!exportVideo) {
        renderVideoCardCoverOnly(card, meta);
        if (activeVideoEmbedStats) activeVideoEmbedStats.coverOnly += 1;
      } else if (!meta.source) {
        renderVideoCardCoverOnly(card, meta, "未从 API 获得可下载的视频地址，已保留封面。");
        if (activeVideoEmbedStats) activeVideoEmbedStats.failed += 1;
      } else {
        const result = await videoToDataUrl(meta.source, maxBytes);
        if (result.ok && String(result.dataUrl || "").startsWith("data:video/")) {
          card.innerHTML = `
            <div class="xs-video-title">${escapeHtml(meta.title)}</div>
            <video class="xs-video-player" controls playsinline preload="metadata" src="${escapeHtml(result.dataUrl)}"${meta.poster ? ` poster="${escapeHtml(meta.poster)}"` : ""}></video>
            ${meta.intro ? `<div class="xs-video-intro">${escapeHtml(meta.intro)}</div>` : ""}
          `;
          clearVideoSourceAttributes(card);
          card.setAttribute("data-xs-video-embedded", "true");
          if (activeVideoEmbedStats) activeVideoEmbedStats.embedded += 1;
        } else if (result.reason === "too_large") {
          const actualText = result.bytes > 0 ? `大小约 ${formatMegabytes(result.bytes)}，` : "";
          const message = `视频${actualText}超过设置上限 ${maxSizeMB}MB，已自动跳过，仅保留封面。`;
          renderVideoCardCoverOnly(card, meta, message);
          card.setAttribute("data-xs-video-skipped", "too-large");
          if (activeVideoEmbedStats) {
            activeVideoEmbedStats.skippedLarge += 1;
            activeVideoEmbedStats.skippedItems.push({ title: meta.title, bytes: Number(result.bytes || 0), limitMB: maxSizeMB });
          }
          setStepProgress("images", `已跳过超限视频：${meta.title}（上限 ${maxSizeMB}MB）`, 100);
        } else {
          renderVideoCardCoverOnly(card, meta, "视频下载或内嵌失败，已保留封面；可返回原帖播放。");
          if (activeVideoEmbedStats) activeVideoEmbedStats.failed += 1;
        }
      }

      if (activeVideoEmbedStats) {
        const { processed, total, skippedLarge } = activeVideoEmbedStats;
        const skipText = skippedLarge ? ` · 超限跳过 ${skippedLarge}` : "";
        setStepProgress("images", `${exportVideo ? "内嵌视频" : "处理视频封面"} ${processed}/${Math.max(1, total)}${skipText}`, 100);
      }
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
    const addProfile = (profile) => {
      if (!profile) return;
      if (profile.avatar) urls.push(absoluteUrl(profile.avatar));
      for (const score of profile.scores || []) if (score.bg) urls.push(absoluteUrl(score.bg));
      for (const medal of profile.medals || []) if (medal.src) urls.push(absoluteUrl(medal.src));
    };
    addProfile(data.post.authorProfile);
    urls.push(...collectImageUrlsFromHtml(data.post.contentHtml));
    for (const comment of data.comments || []) {
      addProfile(comment.authorProfile);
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

  async function embedUserProfileImages(profile) {
    if (!profile) return profile;
    if (profile.avatar) profile.avatar = await trackedImageToDataUrl(profile.avatar);
    if (Array.isArray(profile.scores)) {
      const CONCURRENCY = 8;
      for (let i = 0; i < profile.scores.length; i += CONCURRENCY) {
        await Promise.all(profile.scores.slice(i, i + CONCURRENCY).map(async score => {
          if (score.bg) score.bg = await trackedImageToDataUrl(score.bg);
        }));
      }
    }
    if (Array.isArray(profile.medals)) {
      const CONCURRENCY = 8;
      for (let i = 0; i < profile.medals.length; i += CONCURRENCY) {
        await Promise.all(profile.medals.slice(i, i + CONCURRENCY).map(async medal => {
          if (medal.src) medal.src = await trackedImageToDataUrl(medal.src);
        }));
      }
    }
    return profile;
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

  async function embedAllImages(data, options = DEFAULT_EXPORT_OPTIONS) {
    const urls = collectAllImageUrlsForProgress(data);
    const htmlPartsBefore = [data.post.contentHtml || ''];
    for (const comment of data.comments || []) {
      htmlPartsBefore.push(comment.contentHtml || '');
      for (const child of comment.childComments || []) htmlPartsBefore.push(child.contentHtml || '');
    }
    const videoTotal = htmlPartsBefore.reduce((sum, html) => sum + ((String(html).match(/xs-exported-video/g) || []).length), 0);
    const exportVideo = options.exportVideo !== false;
    activeVideoEmbedStats = {
      total: videoTotal,
      processed: 0,
      embedded: 0,
      failed: 0,
      coverOnly: 0,
      skippedLarge: 0,
      skippedItems: [],
      maxSizeMB: normalizeVideoMaxSizeMB(options.videoMaxSizeMB),
      mode: exportVideo ? 'full' : 'cover',
    };

    initImgProgress(urls.length);
    setStepRunning("images", `图片 ${urls.length} 个${videoTotal ? ` · 视频 ${videoTotal} 个` : ''}`, 0);
    log(`开始内嵌资源：图片 ${urls.length} 个；视频 ${videoTotal} 个（${exportVideo ? '完整内嵌' : '仅封面'}）`);

    await runLimited(urls, 8, async (url) => {
      await trackedImageToDataUrl(url);
    });

    await embedUserProfileImages(data.post.authorProfile);
    data.post.contentHtml = await embedImagesInHtml(data.post.contentHtml);
    data.post.contentHtml = await embedVideosInHtml(data.post.contentHtml, options);
    for (const comment of data.comments) {
      await embedUserProfileImages(comment.authorProfile);
      comment.contentHtml = await embedImagesInHtml(comment.contentHtml);
      comment.contentHtml = await embedVideosInHtml(comment.contentHtml, options);
      for (const child of comment.childComments || []) {
        child.contentHtml = await embedImagesInHtml(child.contentHtml);
        child.contentHtml = await embedVideosInHtml(child.contentHtml, options);
      }
    }

    const imageResults = await Promise.all(urls.map(async (url) => {
      try {
        const value = await imageDataUrlCache.get(url);
        return String(value || '').startsWith('data:');
      } catch (_) {
        return false;
      }
    }));
    const embedded = imageResults.filter(Boolean).length;
    const failed = Math.max(0, urls.length - embedded);
    const childCount = (data.comments || []).reduce((sum, c) => sum + ((c.childComments || []).length), 0);
    const videoStats = { ...activeVideoEmbedStats };
    data.resourceStats = {
      images: { total: urls.length, embedded, failed },
      comments: { top: (data.comments || []).length, child: childCount },
      videos: videoStats,
    };

    const videoStatus = videoTotal
      ? (exportVideo
          ? `；视频 ${videoStats.embedded}/${videoTotal} 完整内嵌${videoStats.skippedLarge ? `，超限跳过 ${videoStats.skippedLarge}` : ''}${videoStats.failed ? `，失败 ${videoStats.failed}` : ''}`
          : `；视频 ${videoTotal} 个仅封面`)
      : '';
    setStepDone("images", `${failed ? `${embedded}/${urls.length} 张图片，失败 ${failed}` : `${embedded} 张图片`}${videoStatus}`);
    log(`资源处理完成：图片 ${embedded}/${urls.length}；视频完整内嵌 ${videoStats.embedded || 0}/${videoTotal}；超限跳过 ${videoStats.skippedLarge || 0}`);
    activeVideoEmbedStats = null;
    return data;
  }

  function renderUserSidebar(profile, fallbackName = "", options = DEFAULT_EXPORT_OPTIONS) {
    const name = profile?.name || fallbackName || "匿名用户";
    if (isCompactExport(options)) {
      const avatarNode = profile?.avatar
        ? `<img class="avatar" src="${escapeHtml(profile.avatar)}" alt="${escapeHtml(name)}">`
        : `<div class="avatar avatar-placeholder">${escapeHtml(name.slice(0, 1) || "?")}</div>`;
      return `<aside class="user-side">
        ${avatarNode}
        <div class="side-name-row"><span class="side-name">${escapeHtml(name)}</span></div>
      </aside>`;
    }
    const avatarNode = profile?.avatar
      ? `<img class="avatar" src="${escapeHtml(profile.avatar)}" alt="${escapeHtml(name)}">`
      : `<div class="avatar avatar-placeholder">${escapeHtml(name.slice(0, 1) || "?")}</div>`;
    const avatar = profile?.userUrl
      ? `<a class="avatar-link" href="${escapeHtml(profile.userUrl)}" target="_blank" rel="noreferrer noopener" title="打开用户主页">${avatarNode}</a>`
      : avatarNode;
    const nameLink = profile?.userUrl
      ? `<a class="side-name" href="${escapeHtml(profile.userUrl)}" target="_blank" rel="noreferrer noopener">${escapeHtml(name)}</a>`
      : `<span class="side-name">${escapeHtml(name)}</span>`;
    const officialIcon = profile?.isOfficial ? renderOfficialIcon() : "";
    const sideBadges = [profile?.isAuthor ? ["楼主", "author"] : null, profile?.isRealName ? ["实名", "real"] : null]
      .filter(Boolean)
      .map(([b, type]) => renderBadge(b, `side-badge badge-${type}`))
      .join("");
    const nameHtml = `<div class="side-name-row">${nameLink}${officialIcon}${sideBadges}</div>`;
    const scores = (profile?.scores || []).map((s) => {
      const hasBg = Boolean(s.bg);
      const bgStyle = hasBg ? ` style="background-image:linear-gradient(90deg, rgba(255,255,255,.18), rgba(255,255,255,.04)), url('${escapeHtml(s.bg)}')"` : "";
      const bgAttr = hasBg ? ` data-original-bg="${escapeHtml(s.bg)}"` : "";
      return `<div class="score-line${hasBg ? " score-line-bg" : ""}${s.kind === "friendly" ? " score-line-friendly" : ""}"${bgStyle}${bgAttr}><span>${escapeHtml(s.label)}</span><b>${escapeHtml(s.value)}</b></div>`;
    }).join("");
    const medals = (profile?.medals || []).slice(0, 12).map((m) => {
      const img = m.src ? `<img src="${escapeHtml(m.src)}" alt="${escapeHtml(m.title || "medal")}">` : "";
      return m.href ? `<a href="${escapeHtml(m.href)}" target="_blank" rel="noreferrer noopener">${img}</a>` : img;
    }).join("");
    return `<aside class="user-side">
      ${avatar}
      ${nameHtml}
      ${scores ? `<div class="score-box">${scores}</div>` : ""}
      ${medals ? `<div class="medals-box">${medals}</div>` : ""}
    </aside>`;
  }

  function renderOfficialIcon() {
    return `<span class="official-icon" title="官方认证用户" aria-label="官方认证用户">
      <svg viewBox="0 0 16 16" width="15.33" height="15.33" aria-hidden="true" focusable="false">
        <circle cx="8" cy="8" r="7" fill="#2f80ed"></circle>
        <path d="M4.7 8.1 6.9 10.3 11.5 5.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>
    </span>`;
  }

  function renderBadge(text, extraClass = "") {
    return `<span class="badge ${extraClass}">${escapeHtml(text)}</span>`;
  }

  function renderPostSource(sourceInfo) {
    if (!sourceInfo) return "";
    const { text, href, linkText } = sourceInfo;
    const link = href
      ? `<a class="xs-source-link" href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${escapeHtml(linkText)}</a>`
      : "";
    return `<div class="xs-source"><span class="xs-source-icon">↗</span><span class="xs-source-text">${escapeHtml(text)}</span>${link}</div>`;
  }

  function renderBreadcrumb(breadcrumb, options = DEFAULT_EXPORT_OPTIONS) {
    if (!breadcrumb || !breadcrumb.length) return "";
    if (isCompactExport(options)) {
      return `<div class="xs-breadcrumb"><span>分区：${escapeHtml(breadcrumb.join(" / "))}</span></div>`;
    }
    return `<div class="xs-breadcrumb">${breadcrumb.map((t) => `<span class="badge badge-category">${escapeHtml(t)}</span>`).join(`<span class="xs-breadcrumb-sep">›</span>`)}</div>`;
  }

  function renderStructuredFields(sf, options = DEFAULT_EXPORT_OPTIONS) {
    if (!sf) return "";
    const compactMode = isCompactExport(options);
    const parts = [];
    // 类型标签 + 截止时间
    if (sf.typeLabel || sf.deadline) {
      const label = sf.typeLabel
        ? (compactMode ? `<span class="xs-sf-type-text">${escapeHtml(sf.typeLabel)}</span>` : `<span class="badge badge-type">${escapeHtml(sf.typeLabel)}</span>`)
        : "";
      const deadline = sf.deadline ? `<span class="xs-sf-deadline">截止：${escapeHtml(sf.deadline)}</span>` : "";
      parts.push(`<div class="xs-sf-header">${label}${deadline}</div>`);
    }
    // 字段列表
    const visibleFields = (sf.fields || []).filter((field) => {
      if (isExcludedStructuredFieldLabel(field?.label)) return false;
      const label = normalizeText(field?.label).replace(/[：:]\s*$/, "");
      const value = normalizeText(field?.value);
      if (label === "附件" && (!value || value === "[]")) return false;
      return true;
    });
    if (visibleFields.length) {
      const rows = visibleFields.map((f) => {
        const label = f.label ? `<span class="xs-sf-label">${escapeHtml(f.label)}</span>` : "";
        const value = f.multiline
          ? f.value.split(/\n/).map((line) => escapeHtml(line)).join("<br>")
          : escapeHtml(f.value);
        return `<div class="xs-sf-field">${label}<span class="xs-sf-value">${value}</span></div>`;
      }).join("\n");
      parts.push(`<div class="xs-sf-fields">${rows}</div>`);
    }
    // 担保声明
    if (sf.promise) {
      parts.push(`<div class="xs-sf-promise">${escapeHtml(sf.promise)}</div>`);
    }
    return parts.length ? `<div class="xs-structured-block">${parts.join("\n")}</div>` : "";
  }

  function renderActivityRegistration(activity) {
    if (!activity) return "";
    const status = normalizeText(activity.status);
    const statusClass = getTopicStatusClass(status);
    const deadline = normalizeText(activity.deadline);
    const deadlineLabel = normalizeText(activity.deadlineLabel) || "报名结束时间";
    const enrolled = finiteNumberOrNull(activity.enrolledNumber);
    const limit = finiteNumberOrNull(activity.limitNumber);
    const quota = enrolled != null || limit != null
      ? `<div class="xs-activity-meta-item xs-activity-quota"><span class="xs-activity-label">活动名额：</span><span class="xs-activity-value">${enrolled != null ? `<strong>${escapeHtml(String(enrolled))}</strong>` : "—"}${limit != null ? `<span class="xs-activity-total">/${escapeHtml(String(limit))}人</span>` : ""}</span></div>`
      : "";
    if (!status && !deadline && !quota) return "";
    return `<section class="xs-activity-content" aria-label="活动报名信息">
      <div class="xs-activity-header">
        <div class="xs-activity-left">
          ${status ? `<span class="xs-activity-status xs-activity-status--${statusClass}">${escapeHtml(status)}</span>` : ""}
          ${deadline ? `<div class="xs-activity-meta-item"><span class="xs-activity-label">${escapeHtml(deadlineLabel)}：</span><span class="xs-activity-value">${escapeHtml(deadline)}</span></div>` : ""}
          ${quota}
        </div>
        ${activity.privacyNote ? `<span class="xs-activity-privacy">${escapeHtml(activity.privacyNote)}</span>` : ""}
      </div>
    </section>`;
  }

  function renderVote(vote, options = DEFAULT_EXPORT_OPTIONS) {
    if (!vote) return "";
    const compactMode = isCompactExport(options);
    const meta = [
      vote.titleStatus ? `帖子状态：${escapeHtml(vote.titleStatus)}` : "",
      vote.status ? `当前状态：${escapeHtml(vote.status)}` : "",
      vote.deadline ? `截止时间：${escapeHtml(vote.deadline)}` : "",
      vote.personCount ? `投票人数：${escapeHtml(vote.personCount)} 人` : "",
    ].filter(Boolean).map((item) => `<span>${item}</span>`).join(" ");

    const itemsHtml = (vote.items || []).map((item) => {
      const itemTitle = escapeHtml(`${item.num || `${item.index}、`} ${item.title || "投票题目"}${item.type ? `（${item.type}）` : ""}`);
      const optionsHtml = (item.options || []).map((option) => {
        const bar = option.percent
          ? `<div class="vote-bar" aria-label="${escapeHtml(option.percent)}"><span style="width:${safePercentWidth(option.percent)}"></span></div>`
          : "";
        const count = option.count ? `<span class="vote-result">${escapeHtml(option.count)}</span>` : "";
        return `<li class="vote-option${option.checked ? " checked" : ""}">
          <div class="vote-option-main"><span class="vote-check">${option.checked ? "☑" : "☐"}</span><span class="vote-option-text">${escapeHtml(option.text)}</span>${count}</div>
          ${bar}
        </li>`;
      }).join("");
      return `<div class="vote-item"><div class="vote-title">${itemTitle}</div><ol>${optionsHtml}</ol></div>`;
    }).join("\n");

    return `<section class="vote-block${vote.voted ? " is-voted" : ""}">
      <h2>投票信息 ${compactMode ? "" : renderStatusBadge(vote.status || vote.titleStatus, "topic-status-badge")}</h2>
      ${meta ? `<div class="vote-meta">${meta}</div>` : ""}
      ${itemsHtml || `<div class="meta">未解析到投票选项。</div>`}
    </section>`;
  }

  function renderTopicActions(actions) {
    if (!actions) return "";
    const items = [
      actions.like ? ["点赞", actions.like] : null,
      actions.collect ? ["收藏", actions.collect] : null,
      actions.share ? ["转发", actions.share] : null,
    ].filter(Boolean);
    if (!items.length) return "";
    return `<div class="topic-actions">${items.map(([label, value]) => `<span class="topic-action"><b>${escapeHtml(label)}</b><em>${escapeHtml(value)}</em></span>`).join("")}</div>`;
  }


  function renderVideoSkipNotice(stats) {
    const videos = stats?.videos || {};
    const skipped = Number(videos.skippedLarge || 0);
    if (!skipped) return "";
    const limit = normalizeVideoMaxSizeMB(videos.maxSizeMB || DEFAULT_EXPORT_OPTIONS.videoMaxSizeMB);
    const names = (videos.skippedItems || [])
      .slice(0, 5)
      .map((item) => {
        const size = Number(item?.bytes || 0) > 0 ? `（约 ${formatMegabytes(item.bytes)}）` : "";
        return `${normalizeText(item?.title) || "视频"}${size}`;
      })
      .filter(Boolean);
    const details = names.length ? `：${escapeHtml(names.join("、"))}${skipped > names.length ? ` 等 ${skipped} 个` : ""}` : "";
    return `<div class="export-notice xs-video-skip-notice"><strong>视频跳过提示：</strong>有 ${skipped} 个视频超过设置上限 ${limit}MB，已自动跳过完整内容并仅保留封面${details}。</div>`;
  }

  function collectAllAttachments(data) {
    const lists = [data?.post?.attachments || []];
    for (const comment of data?.comments || []) {
      lists.push(comment.attachments || []);
      for (const child of comment.childComments || []) lists.push(child.attachments || []);
    }
    return mergeAttachmentLists(...lists);
  }

  function fetchAttachmentFromMainWorld(rawAttachment) {
    return new Promise((resolve, reject) => {
      const attachment = normalizeAttachment(rawAttachment, rawAttachment);
      if (!attachment) return reject(new Error("附件信息无效"));
      const requestId = `xs-download-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const carrier = document.createElement("script");
      carrier.type = "application/json";
      carrier.dataset.xsAttachmentDownloadRequest = requestId;
      carrier.textContent = JSON.stringify({
        id: attachmentIdFromUrl(attachment.url) || normalizeAttachmentId(attachment.id),
        url: attachment.url || "",
        filename: attachment.filename || "未命名附件",
      });
      let settled = false;
      let acknowledged = false;
      let timer = 0;
      const cleanup = () => {
        window.removeEventListener("message", onMessage);
        clearTimeout(timer);
        carrier.remove();
      };
      const fail = (message, code, diagnostic) => {
        if (settled) return;
        settled = true;
        cleanup();
        const error = new Error(message || "MAIN 页面附件下载失败");
        error.code = code || "ATTACHMENT_MAIN_DOWNLOAD_FAILED";
        error.diagnostic = diagnostic || message || "";
        reject(error);
      };
      const armDownloadTimeout = () => {
        clearTimeout(timer);
        timer = setTimeout(() => fail("MAIN 页面附件下载超时（10 分钟）", "ATTACHMENT_MAIN_DOWNLOAD_TIMEOUT"), 10 * 60 * 1000);
      };
      const onMessage = (event) => {
        if (event.source !== window || event.origin !== location.origin) return;
        const data = event.data;
        if (!data || data.source !== ATTACHMENT_BRIDGE_SOURCE || data.type !== ATTACHMENT_DOWNLOAD_RESULT_MESSAGE || data.requestId !== requestId) return;
        if (data.state === "started") {
          acknowledged = true;
          armDownloadTimeout();
          return;
        }
        if (settled) return;
        if (!data.ok) return fail(data.error, data.code, data.diagnostic);
        const buffer = data.buffer;
        if (!buffer || typeof buffer.byteLength !== "number" || buffer.byteLength <= 0) {
          return fail("MAIN 页面返回的附件内容为空", "ATTACHMENT_MAIN_EMPTY_RESPONSE", data.diagnostic);
        }
        settled = true;
        cleanup();
        resolve({
          bytes: new Uint8Array(buffer),
          filename: sanitizeAttachmentFileName(data.filename || attachment.filename),
          diagnostic: data.diagnostic || "",
          requestWorld: "MAIN",
        });
      };
      window.addEventListener("message", onMessage);
      (document.head || document.documentElement).appendChild(carrier);
      document.dispatchEvent(new CustomEvent(ATTACHMENT_DOWNLOAD_EVENT, { detail: requestId }));
      timer = setTimeout(() => {
        if (!acknowledged) fail("MAIN 页面桥接未响应，请刷新心声帖子页面后重试", "ATTACHMENT_MAIN_BRIDGE_UNAVAILABLE");
      }, 3000);
    });
  }

  function buildAttachmentRequestHeaders(accept = "application/json, text/plain, */*") {
    const headers = {
      Accept: accept,
      "Accept-Language": (navigator.languages || [navigator.language || "zh-CN"]).filter(Boolean).join(","),
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
      "X-Requested-With": "XMLHttpRequest",
    };
    const token = getApiToken();
    if (token) headers["xs-xsrf-token"] = token;
    return headers;
  }

  function isAllowedHuaweiAttachmentUrl(rawUrl) {
    try {
      const url = new URL(rawUrl, location.href);
      return url.protocol === "https:" && (url.hostname === "huawei.com" || url.hostname.endsWith(".huawei.com")) && !isOfficePreviewUrl(url.href);
    } catch (_) {
      return false;
    }
  }

  function findAttachmentDownloadUrlInPayload(payload) {
    const candidates = [];
    const seen = new WeakSet();
    const visit = (value, context = "root", depth = 0) => {
      if (value == null || depth > 8) return;
      if (typeof value === "string") {
        const rawValues = value.match(/https?:\/\/[^\s"'<>]+/g) || (/^\s*\//.test(value) ? [value.trim()] : []);
        for (const raw of rawValues) {
          const url = absoluteUrl(raw.replace(/\\u0026/g, "&").replace(/&amp;/g, "&"));
          if (isAllowedHuaweiAttachmentUrl(url)) candidates.push({ url, context });
        }
        return;
      }
      if (typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        for (const item of value.slice(0, 2000)) visit(item, context, depth + 1);
        return;
      }
      for (const [key, child] of Object.entries(value)) visit(child, `${context}.${key}`, depth + 1);
    };
    visit(payload);
    return candidates
      .map((item) => ({
        ...item,
        score: attachmentUrlScore(item.url) + (/download|attach|file/i.test(item.context) ? 30 : 0),
      }))
      .filter((item) => item.score > -1000 && !/\/attachment\/download\/check(?:[/?#]|$)/i.test(item.url))
      .sort((a, b) => b.score - a.score)[0]?.url || "";
  }

  function attachmentCheckError(payload) {
    if (!payload || typeof payload !== "object") return "";
    const message = normalizeText(payload.message || payload.msg || payload.errorMessage || "");
    if (payload.success === false || payload.data === false) return message || "附件下载校验未通过";
    const data = payload.data && typeof payload.data === "object" ? payload.data : null;
    if (data && ["canDownload", "allowDownload", "downloadable", "hasPermission"].some((key) => data[key] === false)) {
      return message || "当前账号无附件下载权限";
    }
    const status = payload.status ?? payload.code;
    if (status != null && status !== "") {
      const value = String(status).trim().toUpperCase();
      if (!["0", "200", "OK", "SUCCESS"].includes(value)) return message || `附件下载校验失败（${value}）`;
    }
    return "";
  }

  async function checkAttachmentDownloadInPage(attachmentId) {
    const url = attachmentCheckUrl(attachmentId);
    if (!url) throw new Error("附件缺少有效 attachmentId");
    const response = await fetch(url, {
      method: "GET",
      mode: "same-origin",
      credentials: "include",
      cache: "no-store",
      redirect: "follow",
      referrer: location.href,
      referrerPolicy: "strict-origin-when-cross-origin",
      headers: { ...buildAttachmentRequestHeaders(), "Content-Type": "application/json" },
    });
    if (!response.ok) throw new Error(`下载校验失败：HTTP ${response.status}`);
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    const body = await response.text();
    if (contentType.includes("text/html") || /^\s*<!doctype\s+html|^\s*<html/i.test(body)) {
      throw new Error("下载校验返回了登录/拦截页面");
    }
    if (!body.trim()) return { payload: null, downloadUrl: "" };
    let payload = null;
    try { payload = JSON.parse(body); } catch (_) { return { payload: null, downloadUrl: "" }; }
    const error = attachmentCheckError(payload);
    if (error) throw new Error(error);
    return { payload, downloadUrl: findAttachmentDownloadUrlInPayload(payload) };
  }

  function parseAttachmentContentDisposition(value) {
    const text = String(value || "");
    const utf8 = text.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8) return decodeAttachmentFileName(utf8[1]);
    const normal = text.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
    return decodeAttachmentFileName(normal?.[1] || normal?.[2]);
  }

  async function fetchAttachmentUrlInPage(url, attachment, depth = 0) {
    if (!isAllowedHuaweiAttachmentUrl(url)) throw new Error("附件地址不在允许的华为域名内");
    const target = new URL(url, location.href);
    const response = await fetch(target.href, {
      method: "GET",
      mode: target.origin === location.origin ? "same-origin" : "cors",
      credentials: "include",
      cache: "no-store",
      redirect: "follow",
      referrer: location.href,
      referrerPolicy: "strict-origin-when-cross-origin",
      headers: buildAttachmentRequestHeaders("application/octet-stream,application/pdf,application/zip,*/*;q=0.8"),
    });
    if (!response.ok) throw new Error(`文件接口 HTTP ${response.status}`);
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/html")) throw new Error("文件接口返回了登录/拦截页面");
    if (/json/.test(contentType)) {
      const payload = await response.json();
      const error = attachmentCheckError(payload);
      if (error) throw new Error(error);
      const nestedUrl = findAttachmentDownloadUrlInPayload(payload);
      if (!nestedUrl || nestedUrl === target.href || depth >= 2) throw new Error("附件接口未返回文件内容或可下载地址");
      return fetchAttachmentUrlInPage(nestedUrl, attachment, depth + 1);
    }
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength) throw new Error("附件内容为空");
    const originalFilename = sanitizeAttachmentFileName(attachment.filename);
    const responseFilename = sanitizeAttachmentFileName(parseAttachmentContentDisposition(response.headers.get("content-disposition")));
    return {
      bytes: new Uint8Array(buffer),
      filename: originalFilename !== "未命名附件" ? originalFilename : responseFilename,
    };
  }

  async function fetchAttachmentInIsolatedWorld(rawAttachment) {
    const attachment = normalizeAttachment(rawAttachment, rawAttachment);
    if (!attachment) throw new Error("附件信息无效");
    const attachmentId = attachmentIdFromUrl(attachment.url) || normalizeAttachmentId(attachment.id);
    const urls = [];
    let checkFailure = null;
    if (attachmentId) {
      try {
        const checked = await checkAttachmentDownloadInPage(attachmentId);
        if (checked.downloadUrl) urls.push(checked.downloadUrl);
      } catch (error) {
        checkFailure = error;
      }
      urls.push(attachmentMediaUrl(attachmentId));
    }
    if (attachment.url && !/\/attachment\/download\/check(?:[/?#]|$)/i.test(attachment.url)) urls.push(attachment.url);

    let lastError = null;
    const seen = new Set();
    for (const url of urls) {
      const value = absoluteUrl(url);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      try {
        return await fetchAttachmentUrlInPage(value, attachment);
      } catch (error) {
        lastError = error;
      }
    }
    const messages = [checkFailure?.message, lastError?.message].filter(Boolean);
    throw new Error(messages.join("；") || "没有可用的附件下载地址");
  }

  async function fetchAttachmentInPage(rawAttachment) {
    try {
      return await fetchAttachmentFromMainWorld(rawAttachment);
    } catch (mainError) {
      console.warn(`[${EXT_ID}][attachment] MAIN 页面请求失败`, mainError?.diagnostic || mainError?.message || mainError);
      // 认证失败说明请求已经到达接口，此时扩展隔离环境不会拥有更完整的页面认证上下文。
      if (["ATTACHMENT_AUTH_FAILED", "ATTACHMENT_ID_INVALID"].includes(mainError?.code)) throw mainError;
      try {
        return await fetchAttachmentInIsolatedWorld(rawAttachment);
      } catch (isolatedError) {
        const error = new Error(`MAIN 页面：${mainError?.message || mainError}；ISOLATED 回退：${isolatedError?.message || isolatedError}`);
        error.code = mainError?.code || "ATTACHMENT_PAGE_DOWNLOAD_FAILED";
        error.diagnostic = [mainError?.diagnostic || mainError?.message, `[ISOLATED] ${isolatedError?.message || isolatedError}`].filter(Boolean).join("\n");
        throw error;
      }
    }
  }

  function uniqueAttachmentZipFilename(filename, usedNames) {
    const safe = sanitizeAttachmentFileName(filename || "未命名附件");
    const dot = safe.lastIndexOf(".");
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const extension = dot > 0 ? safe.slice(dot) : "";
    let candidate = safe;
    let index = 2;
    while (usedNames.has(candidate.toLocaleLowerCase())) candidate = `${stem} (${index++})${extension}`;
    usedNames.add(candidate.toLocaleLowerCase());
    return candidate;
  }

  async function buildAndSaveAttachmentZipInPage(attachments, filename, useSelectedDirectory) {
    if (typeof fflate === "undefined" || typeof fflate.zipSync !== "function") throw new Error("附件压缩组件未加载");
    const items = mergeAttachmentLists(attachments || []);
    const files = {};
    const failures = [];
    const usedNames = new Set();
    let saved = 0;
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      setStepProgress("attachments", `正在校验并下载 ${index + 1}/${items.length}${failures.length ? ` · 失败 ${failures.length}` : ""}`, (index / Math.max(1, items.length)) * 88);
      try {
        const result = await fetchAttachmentInPage(item);
        files[uniqueAttachmentZipFilename(result.filename || item.filename, usedNames)] = result.bytes;
        saved += 1;
      } catch (error) {
        const message = error?.message || String(error);
        const diagnostic = normalizeText(error?.diagnostic || "");
        failures.push(`${item.filename || `附件 ${index + 1}`}：${message}${diagnostic && !message.includes(diagnostic) ? `\n${diagnostic}` : ""}`);
      }
    }
    if (!saved) {
      const error = new Error(failures.join("\n") || "所有附件均下载失败");
      error.code = "ATTACHMENT_PAGE_DOWNLOAD_FAILED";
      error.failures = failures;
      throw error;
    }
    if (failures.length) files["_下载失败.txt"] = new TextEncoder().encode(failures.join("\n"));
    setStepProgress("attachments", "正在生成附件压缩包…", 92);
    const zipBytes = fflate.zipSync(files, { level: 6 });
    await saveExportFile(filename, zipBytes, "application/zip", useSelectedDirectory);
    return { ok: true, filename, saved, failed: failures.length, failures };
  }

  function renderAttachmentReferences(attachments, contentHtml = "") {
    const items = mergeAttachmentLists(attachments || []);
    if (!items.length || /xs-attachment-reference/.test(String(contentHtml || ""))) return "";
    return `<div class="xs-attachment-list"><strong>附件</strong>${items.map((item) =>
      `<span class="xs-attachment-chip" title="已单独保存到附件压缩包">${escapeHtml(item.filename)}</span>`
    ).join("")}</div>`;
  }

  function renderResourceStats(stats) {
    if (!stats) return "";
    const images = stats.images || {};
    const comments = stats.comments || {};
    const videos = stats.videos || {};
    const failed = Number(images.failed || 0);
    const imageText = failed
      ? `图片/头像/表情 ${images.embedded || 0}/${images.total || 0}，失败 ${failed}`
      : `图片/头像/表情 ${images.embedded || 0}/${images.total || 0}`;
    const videoTotal = Number(videos.total ?? videos.count ?? 0);
    const videoText = videos.mode === "cover"
      ? `${videoTotal} 个，仅保留封面`
      : `${Number(videos.embedded || 0)}/${videoTotal} 个完整内嵌${videos.skippedLarge ? `，超限跳过 ${videos.skippedLarge}` : ""}${videos.failed ? `，失败 ${videos.failed}` : ""}`;
    const items = [
      ["资源", imageText],
      ["评论", `一级 ${comments.top || 0} 条，楼中楼 ${comments.child || 0} 条`],
      ["视频", videoText],
    ];
    return `<section class="resource-report" aria-label="导出资源统计">
      <div class="resource-report-title">导出完成统计</div>
      <div class="resource-report-list">${items.map(([k, v]) => `<span><b>${escapeHtml(k)}</b>${escapeHtml(v)}</span>`).join("")}</div>
      ${failed ? `<div class="resource-report-tip">有少量资源未能内嵌，已尽量保留原始链接。</div>` : ""}
    </section>`;
  }

  // ─── 图标 SVG（内联，不依赖外部资源）───
  // 点赞：拇指朝上；评论：对话气泡；浏览：眼睛；时间：时钟
  const ICON = {
    like: `<svg class="meta-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"/></svg>`,
    reply: `<svg class="meta-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12z"/></svg>`,
    view: `<svg class="meta-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>`,
    time: `<svg class="meta-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z"/></svg>`,
    comment: `<svg class="meta-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.99 4c0-1.1-.89-2-1.99-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h14l4 4-.01-18z"/></svg>`,
  };

  function buildExportHtml(data, options = DEFAULT_EXPORT_OPTIONS) {
    const generatedAt = new Date().toLocaleString();
    const title = data.post.title || "心声帖子导出";
    const compactMode = isCompactExport(options);
    const floorNumbers = (data.comments || [])
      .map((comment) => getFloorNumber(comment.floor))
      .filter((n) => Number.isFinite(n) && n > 0);
    const totalFloors = floorNumbers.length ? Math.max(1, ...floorNumbers) : ((data.comments || []).length ? (data.comments.length + 1) : 1);
    const messageOrderState = { value: 0 };
    const commentsHtml = data.comments.map((comment, index) => renderComment(comment, index, options, messageOrderState)).join("\n");
    return `<!doctype html>
<html lang="zh-CN" data-xs-exported="true" data-xs-mode="${escapeHtml(options.appearance || "system")}" data-xs-palette="${escapeHtml(options.themeColor || "indigo")}" data-xs-export-mode="${compactMode ? "compact" : "full"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="xs-exporter-version" content="1.55">
<title>${escapeHtml(title)}</title>
<style>
  /* ═══ 天空蓝清新主题 v1.34 ═══ */
  /* ══ 中性灰 + 靛蓝点缀，适配浅色/深色 ══ */
  :root {
    /* 页面结构 */
    --xs-bg:      #f6f7f8;
    --xs-card:    #ffffff;
    --xs-border:  #e2e4e8;
    --xs-sep:     #eceef2;
    /* 文字层级 */
    --xs-text:    #1c1e24;
    --xs-sub:     #5f6470;
    --xs-muted:   #9298a4;
    /* 靛蓝点缀色（楼层号/进度条/投票/选中状态等关键元素） */
    --xs-ac:      #6366f1;   /* indigo-500 */
    --xs-ac-s:    #eef2ff;   /* indigo-50  */
    --xs-ac-b:    #c7d2fe;   /* indigo-200 */
    --xs-ac-d:    #4338ca;   /* indigo-700 */
    /* 中性灰（卡片内次要元素） */
    --xs-gray-s:  #f3f4f6;
    --xs-gray-b:  #d1d5db;
    --xs-gray-d:  #374151;
    /* 功能色 */
    --xs-green:   #059669;
    --xs-amber:   #d97706;
    --xs-red:     #dc2626;
    /* 综合变量 */
    --xs-card-shadow: 0 1px 4px rgba(0,0,0,.06), 0 4px 16px rgba(0,0,0,.04);
    --xs-card-shadow-h:0 2px 8px rgba(0,0,0,.08), 0 8px 24px rgba(0,0,0,.06);
    --xs-select-arrow: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none'%3E%3Cpath d='M1 1.5l5 5 5-5' stroke='%236366f1' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --xs-bg:      #111214;
      --xs-card:    #1e2024;
      --xs-border:  #2c2f35;
      --xs-sep:     #252830;
      --xs-text:    #e4e6ea;
      --xs-sub:     #9298a4;
      --xs-muted:   #5c626e;
      --xs-ac:      #818cf8;   /* indigo-400 */
      --xs-ac-s:    #1e1b4b;
      --xs-ac-b:    #3730a3;
      --xs-ac-d:    #a5b4fc;   /* indigo-300 */
      --xs-gray-s:  #252830;
      --xs-gray-b:  #383b42;
      --xs-gray-d:  #d1d5db;
      --xs-green:   #4ade80;
      --xs-amber:   #fbbf24;
      --xs-red:     #f87171;
      --xs-card-shadow: 0 1px 4px rgba(0,0,0,.25), 0 4px 16px rgba(0,0,0,.18);
      --xs-card-shadow-h:0 2px 8px rgba(0,0,0,.32), 0 8px 24px rgba(0,0,0,.22);
      --xs-select-arrow: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none'%3E%3Cpath d='M1 1.5l5 5 5-5' stroke='%23818cf8' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    }
  }

  * { box-sizing: border-box; }
  body { margin:0; background:var(--xs-bg); color:var(--xs-text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",Arial,sans-serif; line-height:1.72; }
  .page { max-width:1100px; margin:24px auto; padding:0 18px 52px; }

  /* 合规提示条 */
  .export-notice { background:var(--xs-gray-s); border:1px solid var(--xs-border); color:var(--xs-sub); padding:9px 14px; border-radius:10px; margin-bottom:14px; font-size:12px; }

  /* 卡片 */
  .entry-card { display:grid; grid-template-columns:148px minmax(0,1fr); gap:20px; background:var(--xs-card); border:1px solid var(--xs-border); border-radius:14px; padding:20px; margin-bottom:12px; box-shadow:var(--xs-card-shadow); transition:box-shadow .2s; }
  .entry-card:hover { box-shadow:var(--xs-card-shadow-h); }

  /* 用户侧边栏 */
  .user-side { border-right:1px solid var(--xs-sep); padding-right:18px; text-align:center; color:var(--xs-sub); font-size:12px; }
  .avatar-link { display:inline-block; line-height:0; border-radius:50%; transition:transform .18s; }
  .avatar-link:hover { transform:scale(1.04); }
  .avatar-link:hover .avatar { box-shadow:0 0 0 2px var(--xs-card), 0 0 0 4px var(--xs-ac-b); }
  .avatar { width:68px; height:68px; border-radius:50%; object-fit:cover; display:block; margin:2px auto 10px; background:var(--xs-gray-s); border:1px solid var(--xs-border); }
  .avatar-placeholder { display:flex; align-items:center; justify-content:center; font-size:24px; color:#fff; background:linear-gradient(135deg,var(--xs-ac),var(--xs-ac-d)); }
  .side-name-row { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:4px; margin-bottom:6px; }
  .side-name { display:inline-block; color:var(--xs-text); font-weight:600; font-size:13px; text-decoration:none; overflow-wrap:anywhere; max-width:100%; }
  .official-icon { display:inline-flex; width:15.33px; height:15.33px; align-items:center; justify-content:center; flex:0 0 auto; vertical-align:-2px; }
  .official-icon svg { display:block; width:15.33px; height:15.33px; }
  .side-badge { line-height:18px; }
  .score-box { display:flex; flex-direction:column; gap:3px; margin-top:8px; }
  .score-line { display:flex; justify-content:space-between; align-items:center; gap:8px; background:var(--xs-gray-s); border:1px solid var(--xs-border); border-radius:6px; padding:3px 8px; min-height:22px; background-repeat:no-repeat; background-position:center; background-size:cover; }
  .score-line b { color:var(--xs-ac); font-weight:700; }  /* 积分数字用靛蓝，有层次 */
  .score-line-bg { border-color:rgba(116,185,255,.28); color:#fff; text-shadow:0 1px 2px rgba(0,0,0,.35); box-shadow:inset 0 0 0 1px rgba(255,255,255,.16); }
  .score-line-bg span, .score-line-bg b { color:#fff; }
  .score-line-friendly { overflow:hidden; }
  /* 文明分：无等级背景时居中；有等级背景时避开左侧 Lv 区域，右侧对齐 */
  .score-line-friendly:not(.score-line-bg) { justify-content:space-between; gap:8px; }
  .score-line-friendly.score-line-bg { justify-content:flex-end; gap:4px; padding-right:9px; }
  .medals-box { display:flex; flex-wrap:wrap; gap:4px; justify-content:center; margin-top:10px; }
  .medals-box img { width:22px; height:22px; object-fit:contain; }

  /* 正文区 */
  .entry-main { min-width:0; }
  h1 { margin:0 0 10px; font-size:24px; line-height:1.35; font-weight:700; }
  h2 { margin:0 0 14px; font-size:19px; }

  /* 状态徽章 */
  .topic-status-badge { display:inline-flex; align-items:center; margin-right:8px; padding:2px 10px; border-radius:999px; font-size:12px; font-weight:600; line-height:20px; vertical-align:3px; border:1px solid transparent; }
  .topic-status-badge--voting { color:#92400e; background:#fffbeb; border-color:#fde68a; }   /* 琥珀 */
  .topic-status-badge--voted  { color:#1e40af; background:#eff6ff; border-color:#bfdbfe; }   /* 蓝 */
  .topic-status-badge--ended  { color:var(--xs-sub); background:var(--xs-gray-s); border-color:var(--xs-border); }
  .topic-status-badge--danger { color:#991b1b; background:#fef2f2; border-color:#fecaca; }   /* 红 */
  .topic-status-badge--default{ color:var(--xs-ac-d); background:var(--xs-ac-s); border-color:var(--xs-ac-b); }  /* 靛蓝 */

  /* meta 行 */
  .meta { display:flex; flex-wrap:wrap; gap:8px 14px; color:var(--xs-sub); font-size:13px; border-bottom:1px solid var(--xs-sep); padding-bottom:12px; margin-bottom:16px; }
  .meta-item { display:inline-flex; align-items:center; gap:4px; }
  .meta-icon { width:13px; height:13px; flex-shrink:0; color:var(--xs-muted); vertical-align:middle; }
  .comment-head { display:flex; flex-wrap:wrap; gap:6px 10px; align-items:center; color:var(--xs-sub); font-size:13px; margin-bottom:8px; }
  .comment-head .meta-item { gap:3px; }
  .comment-head .meta-icon { width:12px; height:12px; color:var(--xs-muted); }

  /* 提示（置顶公告等，用琥珀色区分语义） */
  .tip { background:#fffbeb; border:1px solid #fde68a; color:#92400e; padding:8px 12px; border-radius:8px; margin:0 0 14px; font-size:13px; }
  @media (prefers-color-scheme: dark) {
    .tip { background:#1c1500; border-color:#78350f; color:#fde68a; }
  }
  html[data-xs-mode="dark"] .tip { background:#1c1500; border-color:#78350f; color:#fde68a; }
  html[data-xs-mode="light"] .tip { background:#fffbeb; border-color:#fde68a; color:#92400e; }

  /* 正文 */
  .content { font-size:15px; overflow-wrap:anywhere; word-break:break-word; }
  .content img { max-width:100%; height:auto; vertical-align:middle; border-radius:6px; margin:2px 0; object-fit:contain; }
  .content .imageConatiner.image-container, .content .xs-vue-image { max-width:100% !important; height:auto !important; display:inline-block; line-height:1.4; }
  .content .image-container img, .content .xs-vue-image img { display:inline-block; max-width:100% !important; height:auto !important; }
  .content p[align="center"], .content p[style*="text-align: center"] { text-align:center; }
  .content p { margin:8px 0; }
  .content .custom-emoji-wraper:not([data-emoji-type="0"]) { display:inline-block !important; width:18px !important; height:18px !important; vertical-align:-3px; }
  .content .custom-emoji-wraper:not([data-emoji-type="0"]) img,.content img[data-class="editor-emoji-insert"]:not([data-emoji-type="0"]),.content img[data-emoji-type="1"] { width:18px !important; height:18px !important; max-width:18px !important; margin:0 1px; border-radius:0; object-fit:contain; vertical-align:-3px; }
  .content .custom-emoji-wraper[data-emoji-type="0"],.content img[data-emoji-type="0"] { display:inline-block !important; width:150px !important; height:150px !important; max-width:150px !important; max-height:150px !important; margin:4px 2px; object-fit:contain; vertical-align:middle; border-radius:0; }

  /* 话题操作区 */
  .topic-actions { display:flex; flex-wrap:wrap; gap:10px; margin:18px 0 4px; padding:12px 14px; background:var(--xs-gray-s); border:1px solid var(--xs-border); border-radius:10px; color:var(--xs-sub); font-size:13px; }
  .topic-action { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; background:var(--xs-card); border:1px solid var(--xs-border); }
  .topic-action b { font-weight:600; color:var(--xs-text); }
  .topic-action em { font-style:normal; color:var(--xs-ac); font-weight:600; }  /* 靛蓝 */

  /* 视频 */
  .xs-exported-video { margin:12px 0; padding:12px; border:1px solid var(--xs-border); border-radius:10px; background:var(--xs-gray-s); color:var(--xs-text); }
  .xs-video-title { font-weight:700; margin-bottom:8px; }
  .xs-video-player { display:block; width:100%; max-width:720px; border-radius:8px; background:#111; }
  .xs-video-poster { position:relative; display:inline-block; max-width:100%; border-radius:8px; overflow:hidden; background:#111; }
  .xs-video-poster img { display:block; max-width:100%; height:auto; margin:0; border-radius:8px; }
  .xs-video-poster::after { content:'▶'; position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); width:48px; height:48px; border-radius:999px; display:flex; align-items:center; justify-content:center; background:rgba(0,0,0,.55); color:#fff; font-size:22px; padding-left:3px; }
  .xs-video-desc,.xs-video-meta { margin-top:8px; color:var(--xs-sub); font-size:13px; line-height:1.6; }
  .xs-video-warning { margin-top:9px; padding:8px 10px; border:1px solid #fde68a; border-radius:8px; background:#fffbeb; color:#92400e; font-size:13px; line-height:1.6; }
  html[data-xs-mode="dark"] .xs-video-warning { background:#451a03; border-color:#78350f; color:#fde68a; }
  .xs-video-skip-notice { border-color:#fde68a; background:#fffbeb; color:#92400e; }
  html[data-xs-mode="dark"] .xs-video-skip-notice { background:#451a03; border-color:#78350f; color:#fde68a; }
  .xs-video-links { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
  .xs-video-links a { display:inline-block; padding:4px 10px; border:1px solid var(--xs-border); border-radius:999px; background:var(--xs-card); font-size:13px; color:var(--xs-sub); }
  .xs-video-links a.xs-video-download-btn { border-color:var(--xs-ac-b); color:var(--xs-ac-d); background:var(--xs-ac-s); font-weight:600; }
  .xs-attachment-reference { margin:6px 0; color:var(--xs-sub); font-size:13px; }
  .xs-attachment-list { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin:12px 0 0; color:var(--xs-sub); font-size:12px; }
  .xs-attachment-chip { display:inline-flex; padding:3px 9px; border:1px solid var(--xs-border); border-radius:999px; background:var(--xs-gray-s); color:var(--xs-text); }

  /* 投票（选中态和进度条用靛蓝） */
  .vote-block { margin-top:18px; padding:16px 18px; background:var(--xs-gray-s); border:1px solid var(--xs-border); border-radius:12px; }
  .vote-block h2 { margin:0 0 10px; font-size:17px; }
  .vote-meta { display:flex; flex-wrap:wrap; gap:8px 14px; color:var(--xs-sub); font-size:13px; margin-bottom:10px; }
  .vote-item { margin-top:12px; }
  .vote-title { font-weight:600; margin-bottom:6px; }
  .vote-item ol { margin:6px 0 0; padding-left:0; list-style:none; }
  .vote-option { padding:8px 10px; border-top:1px solid var(--xs-sep); background:var(--xs-card); border-radius:8px; margin-top:5px; }
  .vote-option:first-child { border-top:0; }
  .vote-option.checked { background:var(--xs-ac-s); border:1px solid var(--xs-ac-b); }  /* 靛蓝选中 */
  .vote-option-main { display:flex; align-items:center; gap:7px; min-width:0; }
  .vote-check { color:var(--xs-ac); font-weight:700; }                                   /* 靛蓝 ✓ */
  .vote-option-text { flex:1; min-width:0; overflow-wrap:anywhere; }
  .vote-result { color:var(--xs-muted); font-size:12px; white-space:nowrap; margin-left:8px; }
  .vote-bar { margin:6px 0 0 22px; height:5px; border-radius:999px; overflow:hidden; background:var(--xs-border); }
  .vote-bar span { display:block; height:100%; border-radius:999px; background:linear-gradient(90deg,var(--xs-ac),var(--xs-ac-d)); }  /* 靛蓝渐变 */

  /* 评论区标题 */
  .comments-title-card { background:var(--xs-card); border:1px solid var(--xs-border); border-radius:14px; padding:14px 18px; margin:18px 0 10px; box-shadow:var(--xs-card-shadow); }
  .comments-title-card h2 { margin:0; font-size:18px; line-height:32px; display:flex; align-items:center; gap:10px; font-weight:700; }
  .comments-title-card h2::before { content:''; width:3px; height:18px; border-radius:999px; background:linear-gradient(180deg,var(--xs-ac),var(--xs-ac-d)); flex-shrink:0; }  /* 靛蓝竖线 */
  .comments-count { display:inline-flex; align-items:center; height:24px; padding:0 9px; border-radius:999px; background:var(--xs-ac-s); color:var(--xs-ac-d); font-size:12px; font-weight:600; border:1px solid var(--xs-ac-b); }  /* 靛蓝徽章 */
  .comments-title-head { display:flex; align-items:center; justify-content:space-between; gap:14px; flex-wrap:wrap; }

  /* 排序下拉（靛蓝点缀） */
  .comments-sort {
    margin-left: auto; display: inline-flex; align-items: center; gap: 7px;
    padding: 4px 4px 4px 11px;
    border: 1px solid var(--xs-border); border-radius: 999px;
    background: var(--xs-card); white-space: nowrap;
    transition: border-color .15s, box-shadow .15s;
  }
  .comments-sort:focus-within { border-color: var(--xs-ac-b); box-shadow: 0 0 0 3px color-mix(in srgb, var(--xs-ac) 10%, transparent); }
  .comments-sort-label { font-size: 12px; font-weight: 600; color: var(--xs-sub); user-select: none; }
  .comments-sort select {
    -webkit-appearance: none; appearance: none;
    height: 26px; min-width: 128px; padding: 0 28px 0 9px;
    border: 1px solid var(--xs-border); border-radius: 999px;
    background: var(--xs-gray-s) var(--xs-select-arrow) right 9px center / 11px no-repeat;
    color: var(--xs-ac-d); font-size: 13px; font-weight: 500;
    outline: none; cursor: pointer;
    transition: border-color .15s, background-color .15s;
  }
  .comments-sort select:hover { border-color: var(--xs-ac-b); background-color: var(--xs-ac-s); }
  .comments-sort select:focus { border-color: var(--xs-ac-b); background-color: var(--xs-ac-s); }
  .comments-list { display:block; }

  /* 评论行 */
  .floor { color:var(--xs-ac); font-weight:700; }  /* 楼层号靛蓝 */
  .author { color:#1677ff; font-weight:600; }
  a.author { color:#1677ff; text-decoration:none; }
  a.author:hover { color:#0958d9; text-decoration:underline; }
  .content a.system_user_at_link, .content a[href*="/next/space/#/mask"], .content .xs-mention-link { color:#1677ff; text-decoration:none; font-weight:500; }
  .content a.system_user_at_link:hover, .content a[href*="/next/space/#/mask"]:hover, .content .xs-mention-link:hover { color:#0958d9; text-decoration:underline; }
  .content button.xs-mention-link { display:inline; margin:0; padding:0; border:0; background:none; font:inherit; line-height:inherit; cursor:pointer; vertical-align:baseline; }
  .content .xs-mention-link:focus-visible { outline:2px solid color-mix(in srgb, #1677ff 55%, transparent); outline-offset:2px; border-radius:3px; }
  .badge { border:1px solid var(--xs-gray-b); color:var(--xs-sub); border-radius:999px; padding:0 7px; font-size:12px; line-height:19px; background:var(--xs-gray-s); white-space:nowrap; }
  .badge-author, .badge-pin { color:#b45309; background:#fff7ed; border-color:#fed7aa; }
  .badge-real { color:#64748b; background:#f8fafc; border-color:#e2e8f0; }
  .badge-type { color:#7c3aed; background:#f5f3ff; border-color:#ddd6fe; font-weight:600; }
  .badge-category { color:var(--xs-ac-d); background:var(--xs-ac-s); border-color:var(--xs-ac-b); }

  /* 面包屑分类 */
  .xs-breadcrumb { font-size:12px; color:var(--xs-sub); margin:0 0 6px; display:flex; align-items:center; gap:4px; flex-wrap:wrap; }
  .xs-breadcrumb-sep { color:var(--xs-muted); font-size:11px; }

  /* 结构化帖子（征婚/活动等） */
  .xs-structured-block { margin:12px 0; padding:14px 16px; border:1px solid var(--xs-border); border-radius:10px; background:var(--xs-gray-s); }
  .xs-activity-content { margin:16px 0 4px; padding:16px 18px; border:1px solid var(--xs-border); border-radius:12px; background:var(--xs-gray-s); }
  .xs-activity-header { display:flex; align-items:flex-start; justify-content:space-between; gap:18px; }
  .xs-activity-left { display:flex; align-items:center; flex-wrap:wrap; gap:12px 20px; min-width:0; }
  .xs-activity-status { display:inline-flex; align-items:center; justify-content:center; min-height:26px; padding:3px 10px; border-radius:999px; border:1px solid var(--xs-border); background:var(--xs-card); color:var(--xs-sub); font-size:12px; font-weight:700; white-space:nowrap; }
  .xs-activity-status--ended { color:var(--xs-muted); background:var(--xs-card); }
  .xs-activity-status--voting { color:var(--xs-green); border-color:color-mix(in srgb, var(--xs-green) 35%, var(--xs-border)); background:color-mix(in srgb, var(--xs-green) 9%, var(--xs-card)); }
  .xs-activity-status--voted { color:var(--xs-ac-d); border-color:var(--xs-ac-b); background:var(--xs-ac-s); }
  .xs-activity-status--danger { color:var(--xs-red); }
  .xs-activity-meta-item { display:inline-flex; align-items:baseline; gap:4px; min-width:0; font-size:13px; }
  .xs-activity-label { color:var(--xs-sub); white-space:nowrap; }
  .xs-activity-value { color:var(--xs-text); }
  .xs-activity-quota strong { color:var(--xs-ac-d); font-size:16px; }
  .xs-activity-total { color:var(--xs-sub); margin-left:1px; }
  .xs-activity-privacy { flex:0 0 auto; color:var(--xs-muted); font-size:12px; white-space:nowrap; padding-top:4px; }
  @media (max-width:680px) { .xs-activity-header { flex-direction:column; gap:10px; } .xs-activity-privacy { white-space:normal; } }
  .xs-sf-header { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
  .xs-sf-deadline { font-size:12px; color:var(--xs-sub); }
  .xs-sf-fields { display:flex; flex-direction:column; gap:6px; }
  .xs-sf-field { font-size:14px; line-height:1.7; white-space:pre-wrap; }
  .xs-sf-label { color:var(--xs-sub); font-weight:600; margin-right:4px; }
  .xs-sf-value { color:var(--xs-text); }
  .xs-sf-promise { margin-top:10px; font-size:12px; color:var(--xs-muted); border-top:1px solid var(--xs-sep); padding-top:8px; }

  /* 编码检测与解码 */
  .xs-encoded {
    background: color-mix(in srgb, var(--xs-amber) 10%, var(--xs-card));
    border-radius: 4px;
    padding: 1px 2px;
    border-bottom: 2px dashed var(--xs-amber);
    cursor: default;
    position: relative;
  }
  .xs-decode-btn {
    display: inline-flex; align-items: center; gap: 3px;
    margin-left: 3px; padding: 1px 8px; border-radius: 999px;
    border: 1px solid var(--xs-amber); background: color-mix(in srgb, var(--xs-amber) 8%, var(--xs-card));
    color: var(--xs-amber); font-size: 11px; font-weight: 600;
    cursor: pointer; vertical-align: middle; line-height: 18px;
    transition: background .15s, transform .1s;
  }
  .xs-decode-btn:hover { background: color-mix(in srgb, var(--xs-amber) 18%, var(--xs-card)); transform: translateY(-1px); }
  .xs-decode-btn:active { transform: scale(.95); }
  .xs-decoded-result {
    display: inline;
    background: color-mix(in srgb, var(--xs-green) 10%, var(--xs-card));
    border-radius: 4px;
    padding: 2px 6px;
    color: var(--xs-green);
    font-weight: 600;
    border-bottom: 2px solid color-mix(in srgb, var(--xs-green) 30%, transparent);
  }
  .children-summary { display:inline-flex; align-items:center; gap:6px; margin:10px 0 0; padding:4px 10px; border:1px solid var(--xs-border); border-radius:999px; background:var(--xs-ac-s); color:var(--xs-ac-d); font-size:12px; font-weight:600; }
  .children { margin:8px 0 0; padding:10px 14px; background:var(--xs-gray-s); border-radius:10px; border-left:2px solid var(--xs-gray-b); }
  .child { padding:9px 0; border-top:1px solid var(--xs-sep); border-radius:6px; }
  .child:first-child { padding-top:0; border-top:0; }
  .links { margin-top:12px; font-size:13px; color:var(--xs-sub); }
  a { color:var(--xs-sub); text-decoration:none; }
  a:hover { color:var(--xs-text); text-decoration:underline; }

  /* 阅读增强 */
  .entry-card.comment-entry {
    scroll-margin-top: 18px;
    transition: background-color .4s ease-out, box-shadow .4s ease-out, outline-color .4s ease-out, transform .3s ease-out;
    outline: 2px solid transparent;
    outline-offset: -2px;
  }
  .child {
    scroll-margin-top: 18px;
    transition: background-color .4s ease-out;
  }
  .entry-card.comment-entry:hover {
    outline-color: color-mix(in srgb, var(--xs-ac) 22%, transparent);
    box-shadow: var(--xs-card-shadow-h);
    transition: background-color .1s ease-in, box-shadow .1s ease-in, outline-color .1s ease-in, transform .08s ease-in;
  }
  .child:hover {
    background-color: color-mix(in srgb, var(--xs-ac) 6%, var(--xs-gray-s));
    transition: background-color .1s ease-in;
  }
  .comment-entry.is-mention-target {
    background-color: color-mix(in srgb, var(--xs-amber) 12%, var(--xs-card));
    box-shadow: inset 5px 0 0 var(--xs-amber), var(--xs-card-shadow);
    outline-color: transparent !important;
    transition: background-color .12s ease-in, box-shadow .12s ease-in, outline-color .12s ease-in;
  }
  .xs-mention-preview { display:none; margin:0 0 10px; padding:10px 12px; border:1px solid var(--xs-ac-b); border-left:3px solid var(--xs-ac); border-radius:9px; background:var(--xs-ac-s); box-shadow:0 6px 18px rgba(15,23,42,.08); }
  .xs-mention-preview.is-visible { display:block; }
  .xs-mention-preview-item { display:block; width:100%; margin:0; padding:0; border:0; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; border-radius:6px; }
  .xs-mention-preview-item:hover { background:color-mix(in srgb, var(--xs-ac) 8%, transparent); }
  .xs-mention-preview-item:focus-visible { outline:2px solid var(--xs-ac); outline-offset:3px; }
  .xs-mention-preview-item + .xs-mention-preview-item { margin-top:9px; padding-top:9px; border-top:1px dashed var(--xs-ac-b); border-radius:0; }
  .xs-mention-preview-title { color:var(--xs-ac-d); font-size:12px; font-weight:700; line-height:1.45; }
  .xs-mention-preview-body { margin-top:4px; color:var(--xs-text); font-size:13px; line-height:1.55; overflow-wrap:anywhere; }
  .xs-mention-preview-hint { margin-top:5px; color:var(--xs-muted); font-size:11px; line-height:1.4; }
  .xs-mention-preview-empty { color:var(--xs-muted); font-style:italic; }
  .child.is-mention-target {
    border-radius: 8px;
    padding-left: 8px;
    padding-right: 8px;
    background-color: color-mix(in srgb, var(--xs-amber) 14%, var(--xs-gray-s));
    box-shadow: inset 4px 0 0 var(--xs-amber);
    transition: background-color .12s ease-in, box-shadow .12s ease-in;
  }
  .comment-entry.is-mention-jump-target, .comment-entry.is-mention-return-target {
    background-color: color-mix(in srgb, var(--xs-amber) 16%, var(--xs-card));
    box-shadow: inset 5px 0 0 var(--xs-amber), 0 0 0 4px color-mix(in srgb, var(--xs-amber) 16%, transparent), var(--xs-card-shadow-h);
    outline-color: transparent !important;
  }
  .child.is-mention-jump-target, .child.is-mention-return-target {
    border-radius:8px;
    padding-left:8px;
    padding-right:8px;
    background-color:color-mix(in srgb, var(--xs-amber) 18%, var(--xs-gray-s));
    box-shadow:inset 4px 0 0 var(--xs-amber), 0 0 0 3px color-mix(in srgb, var(--xs-amber) 14%, transparent);
  }
  .is-mention-jump-target, .is-mention-return-target { animation:xs-mention-pulse .9s ease-out 1; }
  @keyframes xs-mention-pulse { 0% { transform:scale(.992); } 45% { transform:scale(1.004); } 100% { transform:scale(1); } }
  .comment-entry.is-filter-hidden.xs-mention-jump-reveal { display:grid !important; }
  .comment-entry.is-filter-author {
    background-color: color-mix(in srgb, var(--xs-green) 8%, var(--xs-card));
    box-shadow: inset 4px 0 0 var(--xs-green), 0 0 0 1.5px color-mix(in srgb, var(--xs-green) 24%, transparent), var(--xs-card-shadow);
  }
  .comment-entry.is-filter-match:not(.is-filter-author) {
    box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--xs-green) 18%, transparent), var(--xs-card-shadow);
  }
  .comment-entry.is-filter-hidden { display: none !important; }
  .child.is-filter-speech {
    background: color-mix(in srgb, var(--xs-green) 12%, var(--xs-gray-s));
    box-shadow: inset 3px 0 0 color-mix(in srgb, var(--xs-green) 60%, transparent);
    border-radius: 8px;
    padding-left: 8px;
    padding-right: 8px;
  }
  .author-tools { display:inline-flex; align-items:center; gap:4px; }
  .only-user-btn {
    border: 1px solid var(--xs-border);
    background: var(--xs-gray-s);
    color: var(--xs-sub);
    border-radius: 999px;
    height: 20px;
    padding: 0 7px;
    font-size: 11px;
    cursor: pointer;
    line-height: 18px;
    transition: background .15s, color .15s, border-color .15s;
  }
  .only-user-btn:hover { background: var(--xs-ac-s); color: var(--xs-ac-d); border-color: var(--xs-ac-b); }
  .mention-return-btn {
    border: 1px solid color-mix(in srgb, var(--xs-amber) 76%, var(--xs-border));
    background: color-mix(in srgb, var(--xs-amber) 18%, var(--xs-card));
    color: color-mix(in srgb, var(--xs-amber) 84%, var(--xs-text));
    border-radius: 999px;
    height: 20px;
    padding: 0 8px;
    font-size: 11px;
    font-weight: 750;
    cursor: pointer;
    line-height: 18px;
    white-space: nowrap;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--xs-amber) 13%, transparent), 0 3px 10px color-mix(in srgb, var(--xs-amber) 18%, transparent);
    animation: xs-mention-return-button-pulse 1.35s ease-in-out infinite alternate;
    transition: transform .15s, background .15s, color .15s, border-color .15s, box-shadow .15s;
  }
  .mention-return-btn:hover {
    transform: translateY(-1px);
    background: color-mix(in srgb, var(--xs-amber) 28%, var(--xs-card));
    border-color: var(--xs-amber);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--xs-amber) 18%, transparent), 0 5px 14px color-mix(in srgb, var(--xs-amber) 24%, transparent);
  }
  .mention-return-btn:focus-visible { outline: 2px solid var(--xs-amber); outline-offset: 2px; }
  @keyframes xs-mention-return-button-pulse {
    from { box-shadow: 0 0 0 2px color-mix(in srgb, var(--xs-amber) 10%, transparent), 0 3px 10px color-mix(in srgb, var(--xs-amber) 15%, transparent); }
    to { box-shadow: 0 0 0 4px color-mix(in srgb, var(--xs-amber) 18%, transparent), 0 5px 16px color-mix(in srgb, var(--xs-amber) 26%, transparent); }
  }

  .children.collapsible { position: relative; }
  .children.collapsible.is-collapsed .child:nth-of-type(n+11) { display: none; }
  .child-toggle-wrap { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--xs-border); text-align: center; }
  .child-toggle-btn, .comments-tool-btn {
    border: 1px solid var(--xs-border);
    background: var(--xs-card);
    color: var(--xs-ac-d);
    border-radius: 999px;
    padding: 5px 12px;
    font-size: 12px;
    cursor: pointer;
    transition: background .15s, border-color .15s, transform .12s;
  }
  .child-toggle-btn:hover, .comments-tool-btn:hover { background: var(--xs-ac-s); border-color: var(--xs-ac-b); transform: translateY(-1px); }
  .comments-tools { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-left:auto; }

  .comments-tools-hint { color: var(--xs-muted); font-size: 12px; font-weight: 500; }

  .reading-toolbar {
    position: fixed;
    right: 22px;
    bottom: 78px;
    z-index: 9998;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    max-width: min(320px, calc(100vw - 44px));
    pointer-events: none;
  }
  .reading-toolbar > * { pointer-events: auto; }
  .reading-toolbar [hidden] { display:none !important; }
  .toolbar-sort, .toolbar-btn {
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    min-height: 34px;
    border: 1px solid color-mix(in srgb, var(--xs-ac-b) 72%, var(--xs-border));
    border-radius: 999px;
    background: color-mix(in srgb, var(--xs-card) 82%, var(--xs-ac-s));
    color: var(--xs-ac-d);
    box-shadow: 0 8px 24px rgba(15,23,42,.08), 0 1px 4px rgba(15,23,42,.06);
    backdrop-filter: blur(14px);
    font-size: 12px;
    font-weight: 650;
    white-space: nowrap;
  }
  .toolbar-btn { padding: 0 13px; cursor: pointer; transition: transform .15s, background .15s, opacity .15s, border-color .15s; }
  .toolbar-btn:hover { transform: translateY(-1px); background: var(--xs-ac-s); border-color: var(--xs-ac-b); }
  .toolbar-palette {
    display: flex; align-items: center;
    padding: 3px; border-radius: 999px;
    border: 1px solid var(--xs-border);
    box-shadow: var(--xs-card-shadow);
    gap: 0;
    background: var(--xs-active-dot, var(--xs-ac));
    transition: gap .25s ease, padding .25s ease, background .3s ease, border-radius .25s ease;
  }
  .toolbar-palette:hover { gap: 4px; padding: 4px 8px; background: var(--xs-card); border-radius: 14px; }
  .palette-dot {
    width: 0; height: 18px; min-width: 0; border-radius: 999px; border: 2px solid transparent;
    background: var(--dot); cursor: pointer; padding: 0;
    opacity: 0; overflow: hidden;
    transition: width .25s ease, min-width .25s ease, opacity .2s ease, border-radius .15s ease,
                transform .15s ease, border-color .15s ease, box-shadow .15s ease, padding .15s ease;
  }
  .toolbar-palette:hover .palette-dot { width: 18px; min-width: 18px; opacity: 1; }
  .palette-dot.is-active { width: 0; min-width: 0; opacity: 0; }
  .toolbar-palette:hover .palette-dot.is-active {
    width: 18px; min-width: 18px; opacity: 1;
    border-color: var(--xs-text); box-shadow: 0 0 0 2px var(--dot);
  }
  .toolbar-palette:hover .palette-dot:hover {
    border-radius: 9px; transform: scale(1.15);
    width: 28px; min-width: 28px;
  }
  .toolbar-btn:disabled { opacity: .45; cursor: default; transform: none; }
  .toolbar-sort { padding: 0 8px 0 12px; }
  .toolbar-sort span { color: var(--xs-sub); font-weight: 700; }
  .toolbar-sort select {
    appearance: none;
    height: 26px;
    min-width: 76px;
    border: 0;
    border-radius: 999px;
    background: var(--xs-ac-s) var(--xs-select-arrow) no-repeat right 8px center / 10px 7px;
    color: var(--xs-ac-d);
    padding: 0 24px 0 10px;
    outline: none;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
  }
  .hide-child-summaries .children-summary { display: none; }
  .comment-entry { --xs-heat: 0; position: relative; }
  body.xs-like-heat-on .comment-entry { transition: box-shadow .4s ease-out, transform .3s ease-out, background-color .4s ease-out, outline-color .4s ease-out; }
  body.xs-like-heat-on .comment-entry::before {
    content: "";
    position: absolute;
    left: 0;
    top: 10px;
    bottom: 10px;
    width: 5px;
    border-radius: 999px;
    background: var(--xs-ac);
    opacity: var(--xs-heat-opacity, .16);
  }
  body.xs-like-heat-on .comment-entry {
    background-color: color-mix(in srgb, var(--xs-ac) calc(var(--xs-heat) * 12%), var(--xs-card));
    box-shadow: var(--xs-card-shadow), 0 0 var(--xs-heat-shadow-blur, 4px) color-mix(in srgb, var(--xs-ac) 28%, transparent);
  }
  body.xs-like-heat-on .comment-entry .floor {
    background: color-mix(in srgb, var(--xs-ac-s) 82%, var(--xs-card));
    border-color: color-mix(in srgb, var(--xs-ac-b) 68%, var(--xs-border));
  }
  body.xs-like-heat-on .comment-entry:hover {
    outline-color: color-mix(in srgb, var(--xs-ac) 36%, transparent);
    transform: translateY(-1px);
    transition: box-shadow .1s ease-in, transform .08s ease-in, background-color .1s ease-in, outline-color .1s ease-in;
  }
  /* 楼中楼热度高亮 */
  .child { --xs-heat: 0; position: relative; }
  body.xs-like-heat-on .child { transition: background-color .4s ease-out, box-shadow .4s ease-out; }
  body.xs-like-heat-on .child::after {
    content: "";
    position: absolute;
    left: -14px;
    top: 6px;
    bottom: 6px;
    width: 4px;
    border-radius: 999px;
    background: var(--xs-ac);
    opacity: var(--xs-child-heat-opacity, 0);
  }
  body.xs-like-heat-on .child {
    background-color: color-mix(in srgb, var(--xs-ac) calc(var(--xs-heat) * 10%), var(--xs-gray-s));
    border-radius: 6px;
    padding-left: 8px;
    padding-right: 8px;
  }
  body.xs-like-heat-on .child:hover {
    background-color: color-mix(in srgb, var(--xs-ac) calc(var(--xs-heat) * 10% + 6%), var(--xs-gray-s));
    transition: background-color .1s ease-in;
  }

    .user-filter-bar {
    display:none; align-items:center; gap:10px; margin-top:12px; padding:9px 12px;
    border:1px solid var(--xs-ac-b); border-radius:10px; background:var(--xs-ac-s); color:var(--xs-ac-d); font-size:13px;
  }
  .user-filter-bar.is-active { display:flex; }
  .user-filter-bar button {
    margin-left:auto; border:1px solid var(--xs-ac-b); background:var(--xs-card); color:var(--xs-ac-d);
    border-radius:999px; padding:4px 10px; cursor:pointer;
  }

  .water-filter-status { display:none; align-items:center; gap:10px; margin-top:8px; padding:8px 12px; border:1px solid var(--xs-ac-b); border-radius:10px; background:var(--xs-ac-s); color:var(--xs-ac-d); font-size:12px; }
  .water-filter-status.is-active { display:flex; }
  .is-water-hidden { display:none !important; }
  .comment-entry.is-water-parent > .entry-main > .content { display:none; }
  .comment-entry.is-water-parent > .entry-main::before { content:'该一级回帖被判定为水贴，已隐藏正文并保留有效楼中楼。'; display:block; margin:0 0 8px; padding:7px 10px; border:1px dashed var(--xs-border); border-radius:8px; color:var(--xs-muted); font-size:12px; }
  .xs-water-modal { position:fixed; inset:0; z-index:100001; display:none; align-items:center; justify-content:center; padding:20px; background:rgba(15,23,42,.58); backdrop-filter:blur(3px); }
  .xs-water-modal.is-open { display:flex; }
  .xs-water-dialog { width:min(620px, 96vw); max-height:90vh; overflow:auto; padding:20px; border:1px solid var(--xs-border); border-radius:16px; background:var(--xs-card); color:var(--xs-text); box-shadow:0 24px 80px rgba(0,0,0,.28); }
  .xs-water-dialog h3 { margin:0 0 6px; font-size:18px; }
  .xs-water-help { margin:0 0 14px; color:var(--xs-sub); font-size:12px; line-height:1.55; }
  .xs-water-dialog label { display:block; margin:12px 0 6px; color:var(--xs-sub); font-size:12px; font-weight:700; }
  .xs-water-dialog textarea { width:100%; min-height:112px; resize:vertical; padding:10px 12px; border:1px solid var(--xs-border); border-radius:10px; background:var(--xs-gray-s); color:var(--xs-text); font:13px/1.55 'Cascadia Code',Consolas,monospace; outline:none; }
  .xs-water-dialog textarea:focus { border-color:var(--xs-ac-b); box-shadow:0 0 0 3px color-mix(in srgb,var(--xs-ac) 12%,transparent); }
  .xs-water-checks { display:flex; flex-wrap:wrap; gap:12px 18px; margin-top:12px; color:var(--xs-sub); font-size:12px; }
  .xs-water-checks label { display:inline-flex; align-items:center; gap:6px; margin:0; font-weight:500; cursor:pointer; }
  .xs-water-actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; margin-top:18px; }
  .xs-water-actions button { border:1px solid var(--xs-border); border-radius:999px; background:var(--xs-gray-s); color:var(--xs-text); padding:6px 12px; cursor:pointer; font-size:12px; }
  .xs-water-actions button.primary { border-color:var(--xs-ac-b); background:var(--xs-ac-s); color:var(--xs-ac-d); font-weight:700; }
  .xs-water-message { min-height:18px; margin-top:10px; color:var(--xs-green); font-size:12px; }
  .xs-water-file { display:none; }


  /* 回到顶部（靛蓝点缀） */
  .global-top-button { position:fixed; right:22px; bottom:22px; z-index:9999; width:44px; height:44px; border:0; border-radius:999px; background:var(--xs-ac); color:#fff; cursor:pointer; box-shadow:0 4px 16px rgba(99,102,241,.30); display:inline-flex; align-items:center; justify-content:center; gap:0; overflow:hidden; white-space:nowrap; transition:width .18s ease, transform .15s ease, box-shadow .15s ease; }
  .global-top-button .top-icon { font-size:18px; line-height:1; font-weight:800; flex:0 0 auto; }
  .global-top-button .top-label { max-width:0; margin-left:0; opacity:0; overflow:hidden; font-size:13px; font-weight:600; transition:max-width .18s ease, opacity .15s ease, margin-left .18s ease; }
  .global-top-button:hover { width:112px; transform:translateY(-2px); box-shadow:0 8px 24px rgba(99,102,241,.38); }
  .global-top-button:hover .top-label { margin-left:7px; max-width:72px; opacity:1; }


  .reading-toolbar .global-top-button {
    position: static;
    right: auto;
    bottom: auto;
    width: auto;
    height: 34px;
    padding: 0 13px;
    background: color-mix(in srgb, var(--xs-card) 82%, var(--xs-ac-s));
    color: var(--xs-ac-d);
    box-shadow: 0 8px 24px rgba(15,23,42,.08), 0 1px 4px rgba(15,23,42,.06);
  }
  .reading-toolbar .global-top-button .top-label { max-width: none; opacity: 1; margin-left: 4px; }
  .reading-toolbar .global-top-button:hover { width: auto; }

  /* 页脚 */
  .footer { color:var(--xs-muted); font-size:12px; text-align:center; position:fixed; bottom:0; left:0; right:0; padding:6px 16px; background:color-mix(in srgb, var(--xs-bg) 85%, transparent); backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px); z-index:10; border-top:1px solid var(--xs-sep); }
  .footer a { color:var(--xs-ac); text-decoration:none; font-weight:600; }
  .footer a:hover { text-decoration:underline; }

  /* ── 帖子来源（跨平台转发） ── */
  .xs-source {
    display: inline-flex; align-items: center; gap: 6px;
    margin-bottom: 12px;
    padding: 5px 12px 5px 9px;
    border: 1px solid var(--xs-border);
    border-radius: 999px;
    background: var(--xs-gray-s);
    color: var(--xs-sub);
    font-size: 12px;
    line-height: 1;
  }
  .xs-source-icon { font-size: 13px; color: var(--xs-muted); }
  .xs-source-text { font-weight: 500; }
  .xs-source-link {
    color: var(--xs-ac-d);
    text-decoration: none;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--xs-ac-s);
    border: 1px solid var(--xs-ac-b);
    font-size: 11px;
    margin-left: 2px;
  }
  .xs-source-link:hover { background: var(--xs-ac-b); }

  /* ── 代码块 ── */
  .content pre {
    margin: 12px 0;
    padding: 14px 18px;
    background: #1a1d23;
    color: #e2e8f0;
    border-radius: 10px;
    overflow-x: auto;
    font-family: 'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace;
    font-size: 13px;
    line-height: 1.65;
    tab-size: 2;
    white-space: pre;
    border: 1px solid rgba(255,255,255,.06);
  }
  @media (prefers-color-scheme: dark) {
    .content pre { background: #0d0f12; border-color: rgba(255,255,255,.08); }
  }
  html[data-xs-mode="dark"] .content pre { background: #0d0f12; border-color: rgba(255,255,255,.08); }
  html[data-xs-mode="light"] .content pre { background: #1e293b; border-color: rgba(255,255,255,.06); }
  /* 代码块内的链接 */
  .content pre a { color: #93c5fd; text-decoration: none; }
  .content pre a:hover { text-decoration: underline; color: #bfdbfe; }
  /* 语法高亮 token（Prism.js 常见类） */
  .content pre .token.comment,.content pre .token.prolog,.content pre .token.doctype,.content pre .token.cdata { color:#718096; }
  .content pre .token.string,.content pre .token.attr-value { color:#a8d8a8; }
  .content pre .token.keyword,.content pre .token.selector,.content pre .token.important { color:#c792ea; }
  .content pre .token.function,.content pre .token.method { color:#82aaff; }
  .content pre .token.number,.content pre .token.boolean { color:#f78c6c; }
  .content pre .token.property,.content pre .token.attr-name { color:#ffcb6b; }
  .content pre .token.operator,.content pre .token.punctuation { color:#89ddff; }
  .content pre .token.url { color:#93c5fd; text-decoration:underline; }
  /* 行内 code（正文中的行内代码片段） */
  .content code:not(pre code) {
    font-family: 'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace;
    font-size: 0.875em;
    background: var(--xs-gray-s);
    border: 1px solid var(--xs-border);
    border-radius: 5px;
    padding: 1px 5px;
    color: var(--xs-ac-d);
  }
  @media (prefers-color-scheme: dark) {
    .content code:not(pre code) { color: var(--xs-ac); }
  }
  html[data-xs-mode="dark"] .content code:not(pre code) { color: var(--xs-ac); }
  html[data-xs-mode="light"] .content code:not(pre code) { color: var(--xs-ac-d); }

  /* 配置页主题覆盖 */
  ${buildExportThemeCss(options)}


  .content img:not([data-class="editor-emoji-insert"]):not([data-emoji-type]) { cursor: zoom-in; }
  .xs-img-lightbox { position:fixed; inset:0; z-index:99999; display:none; align-items:center; justify-content:center; padding:32px; background:rgba(15,23,42,.72); backdrop-filter: blur(4px); }
  .xs-img-lightbox.is-open { display:flex; }
  .xs-img-lightbox img { max-width:min(96vw, 1280px); max-height:90vh; border-radius:12px; box-shadow:0 20px 60px rgba(0,0,0,.35); background:#fff; }
  .xs-img-lightbox-close { position:fixed; right:22px; top:18px; width:38px; height:38px; border-radius:999px; border:1px solid rgba(255,255,255,.35); background:rgba(255,255,255,.18); color:#fff; font-size:24px; line-height:34px; cursor:pointer; }
  .xs-img-lightbox-caption { position:fixed; left:50%; bottom:18px; transform:translateX(-50%); max-width:90vw; padding:6px 12px; border-radius:999px; background:rgba(255,255,255,.18); color:#fff; font-size:12px; }

  @media print {
    body { background:#fff; }
    .page { max-width:none; margin:0; padding:0; }
    .export-notice { display:none; }
    .entry-card { box-shadow:none; border:1px solid #eee; page-break-inside:avoid; break-inside:avoid; }
    .global-top-button, .reading-toolbar { display:none; }
    a { color:#000; }
  }
</style>
</head>
<body class="hide-child-summaries">
<div class="page">
  ${renderVideoSkipNotice(data.resourceStats)}
  <article class="entry-card topic-entry">
    ${renderUserSidebar(data.post.authorProfile, data.post.author, options)}
    <main class="entry-main">
      ${renderBreadcrumb(data.post.breadcrumb, options)}
      <h1>${compactMode ? "" : renderStatusBadge(data.post.status)}${escapeHtml(title)}</h1>
      <div class="meta">
        ${data.post.publishTime ? `<span class="meta-item">${ICON.time}<span>发布于 ${escapeHtml(data.post.publishTime)}</span></span>` : ""}
        ${data.post.browseCount !== "" && data.post.browseCount != null ? `<span class="meta-item">${ICON.view}<span>${escapeHtml(data.post.browseCount)}</span></span>` : ""}
        ${data.post.commentCount !== "" && data.post.commentCount != null ? `<span class="meta-item">${ICON.comment}<span>${escapeHtml(data.post.commentCount)}</span></span>` : ""}
        <span class="meta-item"><span>导出时间：${escapeHtml(generatedAt)}</span></span>
        ${!compactMode && data.post.url ? `<span class="meta-item"><span>原帖：<a href="${escapeHtml(data.post.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(data.post.url)}</a></span></span>` : ""}
      </div>
      ${compactMode ? "" : renderPostSource(data.post.sourceInfo)}
      ${!compactMode && data.post.tip && !/仅内部可见|禁止外传/.test(data.post.tip) ? `<div class="tip">${escapeHtml(data.post.tip)}</div>` : ""}
      ${renderStructuredFields(data.post.structuredFields, options)}
      <div class="content">${data.post.contentHtml || ""}</div>
      ${renderAttachmentReferences(data.post.attachments, data.post.contentHtml)}
      ${renderActivityRegistration(data.post.activityRegistration)}
      ${compactMode ? "" : renderTopicActions(data.post.topicActions)}
      ${renderVote(data.post.vote, options)}
    </main>
  </article>
  <section class="comments-title-card">
    <div class="comments-title-head">
      <h2><span>评论区</span><span class="comments-count">共 ${totalFloors} 楼</span></h2>
    </div>
    <div id="xs-user-filter-bar" class="user-filter-bar"><span id="xs-user-filter-text"></span><button id="xs-clear-user-filter" type="button">查看全部</button></div>
    <div id="xs-water-filter-status" class="water-filter-status"></div>
  </section>
  <div id="xs-comments-list" class="comments-list">
    ${commentsHtml || `<section class="entry-card"><main class="entry-main"><div class="meta">未检测到评论。</div></main></section>`}
  </div>
  <div class="footer">${compactMode ? "Generated by 心声帖子导出助手 v1.55" : `Generated by <a href="https://3ms.huawei.com/km/blogs/details/22309505" target="_blank" rel="noreferrer noopener">心声帖子导出助手</a> v1.55`}</div>
</div>
<div class="reading-toolbar" aria-label="阅读工具栏">
  <label class="toolbar-sort" title="评论排序"><span>排序</span><select id="xs-comment-sort"><option value="floorAsc">楼层</option><option value="likeDesc">点赞</option><option value="replyDesc">评论</option></select></label>
  <button id="xs-toggle-all-children" class="toolbar-btn" type="button">展开全部回帖</button>
  <button id="xs-toggle-child-summary" class="toolbar-btn" type="button">隐藏楼中楼统计</button>
  <button id="xs-like-heat-toggle" class="toolbar-btn" type="button">热度高亮</button>
  <button id="xs-water-filter-toggle" class="toolbar-btn" type="button">过滤水贴</button>
  <button id="xs-water-filter-settings" class="toolbar-btn" type="button">水贴配置</button>
  <button id="xs-theme-toggle" class="toolbar-btn" type="button">☀️ 浅色</button>
  <div id="xs-palette-row" class="toolbar-palette">
    <button class="palette-dot" data-palette="indigo" style="--dot:#6366f1" title="靛蓝"></button>
    <button class="palette-dot" data-palette="sky" style="--dot:#0ea5e9" title="天蓝"></button>
    <button class="palette-dot" data-palette="teal" style="--dot:#14b8a6" title="青绿"></button>
    <button class="palette-dot" data-palette="rose" style="--dot:#f43f5e" title="樱花粉"></button>
    <button class="palette-dot" data-palette="peach" style="--dot:#f97316" title="蜜桃橘"></button>
    <button class="palette-dot" data-palette="gold" style="--dot:#d97706" title="琥珀金"></button>
    <button class="palette-dot" data-palette="cherry" style="--dot:#dc2626" title="樱桃红"></button>
    <button class="palette-dot" data-palette="slate" style="--dot:#475569" title="石墨灰"></button>
  </div>
  <button class="global-top-button toolbar-btn" type="button" title="回到开头" aria-label="回到开头"><span class="top-icon" aria-hidden="true">↑</span><span class="top-label">顶部</span></button>
</div>
<div class="xs-img-lightbox" id="xs-img-lightbox" aria-hidden="true"><button class="xs-img-lightbox-close" type="button" aria-label="关闭">×</button><img alt="图片预览"><div class="xs-img-lightbox-caption"></div></div>
<div class="xs-water-modal" id="xs-water-modal" aria-hidden="true">
  <div class="xs-water-dialog" role="dialog" aria-modal="true" aria-labelledby="xs-water-title">
    <h3 id="xs-water-title">水贴过滤配置</h3>
    <p class="xs-water-help">配置属于当前阅读者，不包含导出者的自定义规则。安装 1.55 插件并开启“允许访问文件网址”后，规则会自动保存并供所有导出 HTML 共用；未连接插件时仍可导入、导出 JSON。</p>
    <label for="xs-water-exact-rules">整条匹配规则（每行一条）</label>
    <textarea id="xs-water-exact-rules" spellcheck="false" placeholder="m&#10;mark&#10;zzxq"></textarea>
    <label for="xs-water-regex-rules">正则规则（每行一条，可留空）</label>
    <textarea id="xs-water-regex-rules" spellcheck="false" placeholder="例如：^路过.*$"></textarea>
    <div class="xs-water-checks">
      <label><input id="xs-water-ignore-case" type="checkbox">忽略大小写</label>
      <label><input id="xs-water-ignore-punctuation" type="checkbox">忽略空格和简单标点</label>
      <label><input id="xs-water-auto-apply" type="checkbox">打开文件时自动过滤</label>
    </div>
    <div class="xs-water-message" id="xs-water-message"></div>
    <div class="xs-water-actions">
      <button id="xs-water-reset" type="button">恢复默认</button>
      <button id="xs-water-import" type="button">导入 JSON</button>
      <button id="xs-water-export" type="button">导出 JSON</button>
      <button id="xs-water-cancel" type="button">取消</button>
      <button id="xs-water-save" class="primary" type="button">保存并应用</button>
    </div>
    <input id="xs-water-file" class="xs-water-file" type="file" accept="application/json,.json">
  </div>
</div>
<script>
(() => {
  const topBtn = document.querySelector('.global-top-button');
  topBtn?.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

  const list = document.getElementById('xs-comments-list');
  const sorter = document.getElementById('xs-comment-sort');
  const toggleAllChildrenBtn = document.getElementById('xs-toggle-all-children');
  const toggleChildSummaryBtn = document.getElementById('xs-toggle-child-summary');
  const likeHeatBtn = document.getElementById('xs-like-heat-toggle');
  const waterFilterBtn = document.getElementById('xs-water-filter-toggle');
  const waterSettingsBtn = document.getElementById('xs-water-filter-settings');
  const waterStatus = document.getElementById('xs-water-filter-status');
  const themeToggleBtn = document.getElementById('xs-theme-toggle');
  const filterBar = document.getElementById('xs-user-filter-bar');
  const filterText = document.getElementById('xs-user-filter-text');
  const clearFilterBtn = document.getElementById('xs-clear-user-filter');
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const norm = (v) => String(v || '').replace(/^@+/, '').replace(/\\s+/g, '').trim();
  const mentionMaskIdFromHref = (href) => {
    const match = String(href || '').match(/[?&#]maskId=([^&#]+)/i);
    if (!match) return '';
    try { return norm(decodeURIComponent(match[1])); }
    catch (_) { return norm(match[1]); }
  };

  const lightbox = document.getElementById('xs-img-lightbox');
  const lightboxImg = lightbox?.querySelector('img');
  const lightboxCaption = lightbox?.querySelector('.xs-img-lightbox-caption');
  function isPreviewableImage(img) {
    if (!img || img.closest('.user-side') || img.closest('.xs-video-poster') || img.closest('.xs-exported-video')) return false;
    if (img.matches('[data-class="editor-emoji-insert"], [data-emoji-type], .custom-emoji-wraper img')) return false;
    const rect = img.getBoundingClientRect();
    return (img.naturalWidth || rect.width) >= 80 || (img.naturalHeight || rect.height) >= 80;
  }
  function closeLightbox() {
    if (!lightbox) return;
    lightbox.classList.remove('is-open');
    lightbox.setAttribute('aria-hidden', 'true');
    if (lightboxImg) lightboxImg.removeAttribute('src');
  }
  document.addEventListener('click', (ev) => {
    const img = ev.target.closest?.('.content img');
    if (!isPreviewableImage(img) || !lightbox || !lightboxImg) return;
    ev.preventDefault();
    lightboxImg.src = img.currentSrc || img.src;
    if (lightboxCaption) lightboxCaption.textContent = img.getAttribute('alt') || img.getAttribute('data-original-src') || '点击空白处或按 Esc 关闭';
    lightbox.classList.add('is-open');
    lightbox.setAttribute('aria-hidden', 'false');
  });
  lightbox?.addEventListener('click', (ev) => {
    if (ev.target === lightbox || ev.target.closest('.xs-img-lightbox-close')) closeLightbox();
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeLightbox(); });

  function sortComments(mode) {
    if (!list) return;
    const cards = Array.from(list.querySelectorAll('.comment-entry'));
    const pinnedFirst = (a, b) => num(b.dataset.pinned) - num(a.dataset.pinned);
    const byFloorAsc = (a, b) => pinnedFirst(a, b) || num(a.dataset.floor) - num(b.dataset.floor) || num(a.dataset.originalIndex) - num(b.dataset.originalIndex);
    const byLikeDesc = (a, b) => pinnedFirst(a, b) || num(b.dataset.likeTotal) - num(a.dataset.likeTotal) || byFloorAsc(a, b);
    const byReplyDesc = (a, b) => pinnedFirst(a, b) || num(b.dataset.replyTotal) - num(a.dataset.replyTotal) || byFloorAsc(a, b);
    const compare = mode === 'likeDesc' ? byLikeDesc : mode === 'replyDesc' ? byReplyDesc : byFloorAsc;
    cards.sort(compare).forEach((card) => list.appendChild(card));
  }
  sorter?.addEventListener('change', () => sortComments(sorter.value));

  function updateCollapsedButtons() {
    document.querySelectorAll('.children.collapsible').forEach((box) => {
      const btn = box.querySelector('.child-toggle-btn');
      if (!btn) return;
      const total = num(box.dataset.childCount);
      const collapsed = box.classList.contains('is-collapsed');
      btn.textContent = collapsed ? ('展开全部 ' + total + ' 条回帖') : '折叠回帖';
    });
  }
  updateCollapsedButtons();
  document.addEventListener('click', (ev) => {
    const toggle = ev.target.closest?.('.child-toggle-btn');
    if (toggle) {
      const box = toggle.closest('.children.collapsible');
      box?.classList.toggle('is-collapsed');
      updateCollapsedButtons();
      updateGlobalChildrenButton();
      return;
    }
    const only = ev.target.closest?.('.only-user-btn');
    if (only) {
      applyUserFilter(only.dataset.user || '');
    }
  });
  function updateGlobalChildrenButton() {
    if (!toggleAllChildrenBtn) return;
    const boxes = Array.from(document.querySelectorAll('.children.collapsible'));
    if (!boxes.length) {
      toggleAllChildrenBtn.textContent = '无可折叠回帖';
      toggleAllChildrenBtn.disabled = true;
      return;
    }
    const hasCollapsed = boxes.some((box) => box.classList.contains('is-collapsed'));
    toggleAllChildrenBtn.textContent = hasCollapsed ? '展开全部回帖' : '折叠全部回帖';
    toggleAllChildrenBtn.disabled = false;
  }
  function updateChildSummaryButton() {
    if (!toggleChildSummaryBtn) return;
    const hasSummary = Boolean(document.querySelector('.children-summary'));
    if (!hasSummary) {
      toggleChildSummaryBtn.textContent = '无楼中楼统计';
      toggleChildSummaryBtn.disabled = true;
      return;
    }
    toggleChildSummaryBtn.disabled = false;
    toggleChildSummaryBtn.textContent = document.body.classList.contains('hide-child-summaries') ? '显示楼中楼统计' : '隐藏楼中楼统计';
  }
  function updateLikeHeatButton() {
    if (!likeHeatBtn) return;
    likeHeatBtn.textContent = document.body.classList.contains('xs-like-heat-on') ? '关闭热度高亮' : '热度高亮';
  }
  function prepareLikeHeat() {
    const cards = Array.from(document.querySelectorAll('.comment-entry'));
    const maxLike = Math.max(0, ...cards.map((card) => num(card.dataset.likeTotal)));
    cards.forEach((card) => {
      const ratio = maxLike ? Math.max(0, Math.min(1, num(card.dataset.likeTotal) / maxLike)) : 0;
      card.style.setProperty('--xs-heat', ratio.toFixed(3));
      card.style.setProperty('--xs-heat-opacity', (0.25 + ratio * 0.75).toFixed(3));
      card.style.setProperty('--xs-heat-shadow-blur', Math.round(6 + ratio * 24) + 'px');
    });
    /* 楼中楼热度 */
    const allChildren = Array.from(document.querySelectorAll('.child'));
    const childLikes = allChildren.map((el) => {
      const likeTxt = el.querySelector('.meta-item:last-child span:last-child')?.textContent || '0';
      return num(likeTxt);
    });
    const maxChildLike = Math.max(0, ...childLikes);
    allChildren.forEach((el, i) => {
      const ratio = maxChildLike ? Math.max(0, Math.min(1, childLikes[i] / maxChildLike)) : 0;
      el.style.setProperty('--xs-heat', ratio.toFixed(3));
      el.style.setProperty('--xs-child-heat-opacity', (ratio * 0.8).toFixed(3));
    });
  }
  toggleAllChildrenBtn?.addEventListener('click', () => {
    const boxes = Array.from(document.querySelectorAll('.children.collapsible'));
    const hasCollapsed = boxes.some((box) => box.classList.contains('is-collapsed'));
    boxes.forEach((box) => box.classList.toggle('is-collapsed', !hasCollapsed));
    updateCollapsedButtons();
    updateGlobalChildrenButton();
  });
  toggleChildSummaryBtn?.addEventListener('click', () => {
    document.body.classList.toggle('hide-child-summaries');
    updateChildSummaryButton();
  });
  likeHeatBtn?.addEventListener('click', () => {
    prepareLikeHeat();
    document.body.classList.toggle('xs-like-heat-on');
    updateLikeHeatButton();
  });

  /* ── 浅色/深色切换 ── */
  function resolveTheme() {
    const cur = document.documentElement.dataset.xsMode;
    if (cur === 'light' || cur === 'dark') return cur;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function applyTheme(mode) {
    document.documentElement.dataset.xsMode = mode;
    updateThemeButton();
  }
  function updateThemeButton() {
    if (!themeToggleBtn) return;
    const isDark = resolveTheme() === 'dark';
    themeToggleBtn.textContent = isDark ? '☀️ 浅色' : '🌙 深色';
  }
  applyTheme(resolveTheme());
  themeToggleBtn?.addEventListener('click', () => {
    applyTheme(resolveTheme() === 'dark' ? 'light' : 'dark');
  });

  /* ── 主题色切换 ── */
  function applyPalette(name) {
    document.documentElement.dataset.xsPalette = name;
    document.querySelectorAll('.palette-dot').forEach((d) => d.classList.toggle('is-active', d.dataset.palette === name));
    const activeDot = document.querySelector('.palette-dot[data-palette="' + name + '"]');
    const paletteRow = document.getElementById('xs-palette-row');
    if (activeDot && paletteRow) paletteRow.style.setProperty('--xs-active-dot', getComputedStyle(activeDot).getPropertyValue('--dot'));
  }
  const initPalette = document.documentElement.dataset.xsPalette || '${escapeHtml(options.themeColor || "indigo")}';
  applyPalette(initPalette);
  document.getElementById('xs-palette-row')?.addEventListener('click', (ev) => {
    const dot = ev.target.closest?.('.palette-dot');
    if (dot?.dataset.palette) applyPalette(dot.dataset.palette);
  });

  prepareLikeHeat();
  updateGlobalChildrenButton();
  updateChildSummaryButton();
  updateLikeHeatButton();

  const mentionReturnBtn = document.createElement('button');
  mentionReturnBtn.id = 'xs-mention-return-button';
  mentionReturnBtn.className = 'mention-return-btn';
  mentionReturnBtn.type = 'button';
  mentionReturnBtn.hidden = true;
  mentionReturnBtn.textContent = '↩ 返回原回复';
  let mentionClearTimer = 0;
  let mentionNavigation = null;
  let mentionReturnPulseTimer = 0;

  function getMessageContent(scope) {
    if (!scope) return null;
    return scope.classList.contains('child')
      ? scope.querySelector(':scope > .content')
      : scope.querySelector(':scope > .entry-main > .content');
  }
  function getMessageHead(scope) {
    if (!scope) return null;
    return scope.classList.contains('child')
      ? scope.querySelector(':scope > .comment-head')
      : scope.querySelector(':scope > .entry-main > .comment-head');
  }
  function getMessageDisplayParts(scope) {
    return [getMessageHead(scope), getMessageContent(scope)].filter(Boolean);
  }
  function getMessageScrollAnchor(scope) {
    return getMessageHead(scope) || getMessageContent(scope) || scope;
  }
  function getMentionPreviewHost(scope) {
    if (!scope) return null;
    return scope.classList.contains('child')
      ? scope.querySelector(':scope > .xs-mention-preview')
      : scope.querySelector(':scope > .entry-main > .xs-mention-preview');
  }
  function createMentionLink(name, maskId = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xs-mention-link';
    button.dataset.mentionName = name;
    if (maskId) button.dataset.mentionMaskId = maskId;
    button.title = '点击跳转到当前楼层内该用户最近一条消息';
    button.textContent = '@' + name;
    return button;
  }
  function getMentionMaskId(link) {
    return norm(link?.dataset?.mentionMaskId || mentionMaskIdFromHref(link?.getAttribute?.('href') || ''));
  }
  function decoratePlainMentionText(root, knownAuthors) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const mentionPattern = /(^|[\\s\\u00a0，,。；;：:()（）<>！!？?、【】\\[\\]“”"'])@([^\\s@，,。；;：:()（）<>！!？?、【】\\[\\]“”"']+)/g;
    nodes.forEach((node) => {
      const parent = node.parentElement;
      if (!parent || parent.closest('a,button,script,style,code,pre,textarea,.xs-mention-preview')) return;
      const text = node.nodeValue || '';
      mentionPattern.lastIndex = 0;
      if (!mentionPattern.test(text)) return;
      mentionPattern.lastIndex = 0;
      const fragment = document.createDocumentFragment();
      let lastIndex = 0;
      let match;
      while ((match = mentionPattern.exec(text))) {
        if (match.index > lastIndex) fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        if (match[1]) fragment.appendChild(document.createTextNode(match[1]));
        const name = norm(match[2]);
        if (name && knownAuthors.has(name)) fragment.appendChild(createMentionLink(name));
        else fragment.appendChild(document.createTextNode('@' + match[2]));
        lastIndex = match.index + match[0].length;
      }
      if (lastIndex < text.length) fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
      node.replaceWith(fragment);
    });
  }
  function prepareMentionLinks() {
    const knownAuthors = new Set(Array.from(document.querySelectorAll('.comment-entry, .child')).map((item) => norm(item.dataset.authorName)).filter(Boolean));
    document.querySelectorAll('.comment-entry .content, .child > .content').forEach((content) => decoratePlainMentionText(content, knownAuthors));
    document.querySelectorAll('.content a.system_user_at_link, .content a[href*="/next/space/#/mask"], .content .xs-mention-link').forEach((link) => {
      const name = norm(link.dataset.mentionName || link.textContent);
      if (!name) return;
      link.classList.add('xs-mention-link');
      link.dataset.mentionName = name;
      const maskId = getMentionMaskId(link);
      if (maskId) link.dataset.mentionMaskId = maskId;
      link.title = '点击跳转到当前楼层内该用户最近一条消息';
    });
  }
  function extractMentions(scope) {
    const mentions = new Map();
    if (!scope) return mentions;
    const addMention = (name, maskId = '') => {
      const key = norm(name);
      if (!key) return;
      const id = norm(maskId);
      const current = mentions.get(key);
      if (!current || (!current.maskId && id)) mentions.set(key, { name: key, maskId: id });
    };
    scope.querySelectorAll('.xs-mention-link, a.system_user_at_link, a[href*="/next/space/#/mask"]').forEach((a) => {
      addMention(a.dataset.mentionName || a.textContent, getMentionMaskId(a));
    });
    const text = scope.textContent || '';
    const re = /(^|[\\s\\u00a0，,。；;：:()（）<>！!？?、【】\\[\\]“”"'])@([^\\s@，,。；;：:()（）<>！!？?、【】\\[\\]“”"']+)/g;
    let m;
    while ((m = re.exec(text))) addMention(m[2]);
    return mentions;
  }
  function clearMentionContexts() {
    window.clearTimeout(mentionClearTimer);
    document.querySelectorAll('.is-mention-target').forEach((el) => el.classList.remove('is-mention-target'));
    document.querySelectorAll('.xs-mention-preview.is-visible').forEach((host) => {
      host.classList.remove('is-visible');
      host.hidden = true;
      host.replaceChildren();
    });
  }
  function scheduleClearMentionContexts() {
    window.clearTimeout(mentionClearTimer);
    mentionClearTimer = window.setTimeout(clearMentionContexts, 120);
  }
  function isPreviousMessage(candidate, source) {
    const sourceOrder = num(source.dataset.messageOrder);
    const candidateOrder = num(candidate.dataset.messageOrder);
    const sourceTime = num(source.dataset.messageTime);
    const candidateTime = num(candidate.dataset.messageTime);
    if (sourceTime > 0 && candidateTime > 0) {
      return candidateTime < sourceTime || (candidateTime === sourceTime && candidateOrder < sourceOrder);
    }
    return candidateOrder < sourceOrder;
  }
  function isLaterCandidate(candidate, best) {
    if (!best) return true;
    const candidateTime = num(candidate.dataset.messageTime);
    const bestTime = num(best.dataset.messageTime);
    if (candidateTime > 0 || bestTime > 0) {
      if (candidateTime !== bestTime) return candidateTime > bestTime;
    }
    return num(candidate.dataset.messageOrder) > num(best.dataset.messageOrder);
  }
  function findLatestPreviousInCandidates(source, candidates, matcher) {
    let best = null;
    candidates.forEach((item) => {
      if (item === source || !matcher(item)) return;
      if (!isPreviousMessage(item, source)) return;
      if (isLaterCandidate(item, best)) best = item;
    });
    return best;
  }
  function findLatestPreviousByAuthor(source, authorKey, mentionMaskId = '') {
    const thread = source?.classList?.contains('comment-entry') ? source : source?.closest?.('.comment-entry');
    const localCandidates = thread ? [thread, ...thread.querySelectorAll('.child')] : [];
    const allCandidates = Array.from(document.querySelectorAll('.comment-entry, .child'));
    const expectedMaskId = norm(mentionMaskId);
    const matchesName = (item) => norm(item?.dataset?.authorName) === authorKey;

    if (expectedMaskId) {
      const matchesMaskId = (item) => norm(item?.dataset?.authorMaskId) === expectedMaskId;
      // maskId 是唯一身份标识：先精确匹配当前线程，再精确匹配全帖，避免同名用户误命中。
      const localExact = findLatestPreviousInCandidates(source, localCandidates, matchesMaskId);
      if (localExact) return localExact;
      const globalExact = findLatestPreviousInCandidates(source, allCandidates, matchesMaskId);
      if (globalExact) return globalExact;
    }

    // 无 maskId 或旧数据未保存 maskId 时，再按昵称匹配；仍然优先当前楼层线程。
    const localByName = findLatestPreviousInCandidates(source, localCandidates, matchesName);
    if (localByName) return localByName;
    return findLatestPreviousInCandidates(source, allCandidates, matchesName);
  }
  function isMessageInCurrentViewport(target) {
    if (!target?.isConnected) return false;
    const viewport = window.visualViewport;
    const viewportTop = viewport ? viewport.offsetTop : 0;
    const viewportLeft = viewport ? viewport.offsetLeft : 0;
    const viewportHeight = viewport?.height || window.innerHeight || document.documentElement.clientHeight || 0;
    const viewportWidth = viewport?.width || window.innerWidth || document.documentElement.clientWidth || 0;
    const viewportBottom = viewportTop + viewportHeight;
    const viewportRight = viewportLeft + viewportWidth;
    return getMessageDisplayParts(target).some((part) => {
      if (!part?.getClientRects().length) return false;
      const style = window.getComputedStyle(part);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = part.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const visibleWidth = Math.min(rect.right, viewportRight) - Math.max(rect.left, viewportLeft);
      const visibleHeight = Math.min(rect.bottom, viewportBottom) - Math.max(rect.top, viewportTop);
      const requiredWidth = Math.min(32, Math.max(6, rect.width * 0.12));
      const requiredHeight = Math.min(36, Math.max(8, rect.height * 0.2));
      return visibleWidth >= requiredWidth && visibleHeight >= requiredHeight;
    });
  }
  function summarizeMessage(target) {
    const content = getMessageContent(target);
    if (!content) return '未找到可显示的消息内容';
    let summary = String(content.innerText || content.textContent || '').replace(/\\s+/g, ' ').trim();
    const media = [];
    if (content.querySelector('video, .xs-exported-video')) media.push('视频');
    const normalImages = Array.from(content.querySelectorAll('img')).filter((img) => !img.matches('[data-class="editor-emoji-insert"], [data-emoji-type], .custom-emoji-wraper img'));
    if (normalImages.length) media.push(normalImages.length > 1 ? (normalImages.length + ' 张图片') : '图片');
    if (!summary && media.length) summary = '[' + media.join('、') + ']';
    else if (summary && media.length) summary += ' [' + media.join('、') + ']';
    if (!summary) summary = '（空消息）';
    return summary.length > 260 ? summary.slice(0, 260) + '…' : summary;
  }
  function revealMentionTarget(target) {
    const changes = { expandedBox: null, forcedCard: null };
    const collapsedBox = target.closest('.children.collapsible.is-collapsed');
    if (collapsedBox) {
      changes.expandedBox = collapsedBox;
      collapsedBox.classList.remove('is-collapsed');
      updateCollapsedButtons();
      updateGlobalChildrenButton();
    }
    const card = target.classList.contains('comment-entry') ? target : target.closest('.comment-entry');
    if (card?.classList.contains('is-filter-hidden')) {
      changes.forcedCard = card;
      card.classList.add('xs-mention-jump-reveal');
    }
    return changes;
  }
  function getMentionReturnButtonHost(target) {
    const head = getMessageHead(target);
    return head?.querySelector('.author-tools') || head;
  }
  function mountMentionReturnButton(target, mentionName) {
    const host = getMentionReturnButtonHost(target);
    if (!host) {
      mentionReturnBtn.hidden = true;
      mentionReturnBtn.remove();
      return;
    }
    mentionReturnBtn.textContent = '↩ 返回原回复';
    mentionReturnBtn.title = '返回点击 @' + mentionName + ' 前所在的回复';
    mentionReturnBtn.hidden = false;
    // author-tools 内依次为：用户名、只看TA、返回原回复。
    host.appendChild(mentionReturnBtn);
  }
  function resetMentionNavigation({ restoreLayout = true } = {}) {
    window.clearTimeout(mentionReturnPulseTimer);
    document.querySelectorAll('.is-mention-jump-target,.is-mention-return-target').forEach((el) => {
      el.classList.remove('is-mention-jump-target', 'is-mention-return-target');
    });
    if (mentionNavigation && restoreLayout) {
      mentionNavigation.forcedCard?.classList.remove('xs-mention-jump-reveal');
      if (mentionNavigation.expandedBox && mentionNavigation.wasCollapsed) {
        mentionNavigation.expandedBox.classList.add('is-collapsed');
        updateCollapsedButtons();
        updateGlobalChildrenButton();
      }
    }
    mentionNavigation = null;
    mentionReturnBtn.hidden = true;
    mentionReturnBtn.textContent = '↩ 返回原回复';
    mentionReturnBtn.remove();
  }
  function jumpToMentionTarget(source, target, mentionName) {
    if (!source || !target) return;
    clearMentionContexts();
    resetMentionNavigation();
    const wasCollapsed = Boolean(target.closest('.children.collapsible.is-collapsed'));
    const changes = revealMentionTarget(target);
    mentionNavigation = {
      source,
      target,
      mentionName,
      returnScrollY: window.scrollY,
      wasCollapsed,
      expandedBox: changes.expandedBox,
      forcedCard: changes.forcedCard,
    };
    target.classList.add('is-mention-jump-target');
    mountMentionReturnButton(target, mentionName);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        getMessageScrollAnchor(target)?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      });
    });
  }
  function returnFromMentionJump() {
    const state = mentionNavigation;
    if (!state) return;
    const source = state.source;
    state.target?.classList.remove('is-mention-jump-target');
    state.forcedCard?.classList.remove('xs-mention-jump-reveal');
    if (state.expandedBox && state.wasCollapsed) {
      state.expandedBox.classList.add('is-collapsed');
      updateCollapsedButtons();
      updateGlobalChildrenButton();
    }
    mentionNavigation = null;
    mentionReturnBtn.hidden = true;
    mentionReturnBtn.remove();
    if (source?.isConnected) {
      source.classList.add('is-mention-return-target');
      getMessageScrollAnchor(source)?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      mentionReturnPulseTimer = window.setTimeout(() => source.classList.remove('is-mention-return-target'), 2200);
    } else {
      window.scrollTo({ top: state.returnScrollY, behavior: 'smooth' });
    }
  }
  function appendMentionPreview(host, mentionName, target, source) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'xs-mention-preview-item';
    item.title = '点击跳转到这条消息';
    const title = document.createElement('div');
    title.className = 'xs-mention-preview-title';
    const author = target.dataset.authorName || mentionName;
    const time = target.dataset.messageTimeText || '';
    const floorText = target.classList.contains('comment-entry')
      ? (target.querySelector(':scope > .entry-main .floor')?.textContent || '')
      : '';
    const authorSuffix = norm(author) === norm(mentionName) ? '' : '：' + author;
    title.textContent = '@' + mentionName + ' 最近一条消息' + authorSuffix + (floorText ? ' · ' + floorText : '') + (time ? ' · ' + time : '');
    const body = document.createElement('div');
    body.className = 'xs-mention-preview-body';
    body.textContent = summarizeMessage(target);
    const hint = document.createElement('div');
    hint.className = 'xs-mention-preview-hint';
    hint.textContent = '原消息不在当前显示范围内，点击可跳转';
    item.append(title, body, hint);
    item.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      jumpToMentionTarget(source, target, mentionName);
    });
    host.appendChild(item);
  }
  function showMentionContext(source) {
    clearMentionContexts();
    if (!source) return;
    const content = getMessageContent(source);
    const mentions = extractMentions(content);
    if (!mentions.size) return;
    const host = getMentionPreviewHost(source);
    if (!host) return;
    let previewCount = 0;
    mentions.forEach(({ name, maskId }) => {
      const target = findLatestPreviousByAuthor(source, name, maskId);
      if (!target) return;
      target.classList.add('is-mention-target');
      if (!isMessageInCurrentViewport(target)) {
        appendMentionPreview(host, name, target, source);
        previewCount += 1;
      }
    });
    if (previewCount) {
      host.hidden = false;
      host.classList.add('is-visible');
    }
  }
  prepareMentionLinks();
  mentionReturnBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    returnFromMentionJump();
  });
  document.addEventListener('click', (ev) => {
    const mention = ev.target.closest?.('.xs-mention-link, a.system_user_at_link, a[href*="/next/space/#/mask"]');
    if (!mention || mention.closest('.xs-mention-preview-item')) return;
    const source = mention.closest('.child, .comment-entry');
    const sourceContent = getMessageContent(source);
    const mentionName = norm(mention.dataset.mentionName || mention.textContent);
    const mentionMaskId = getMentionMaskId(mention);
    if (!source || !sourceContent?.contains(mention) || !mentionName) return;
    const target = findLatestPreviousByAuthor(source, mentionName, mentionMaskId);
    if (!target) return;
    ev.preventDefault();
    ev.stopPropagation();
    jumpToMentionTarget(source, target, mentionName);
  });
  document.addEventListener('mouseover', (ev) => {
    const source = ev.target.closest?.('.child, .comment-entry');
    if (!source || (ev.relatedTarget && source.contains(ev.relatedTarget))) return;
    showMentionContext(source);
  });
  document.addEventListener('mouseout', (ev) => {
    const source = ev.target.closest?.('.child, .comment-entry');
    if (!source || (ev.relatedTarget && source.contains(ev.relatedTarget))) return;
    scheduleClearMentionContexts();
  });

  function applyUserFilter(user) {
    const key = norm(user);
    if (!key || !list) return;
    document.body.dataset.onlyUser = key;
    let visibleCount = 0;
    list.querySelectorAll('.comment-entry').forEach((card) => {
      const isAuthor = norm(card.dataset.authorName) === key;
      const speakers = new Set([norm(card.dataset.authorName)]);
      card.querySelectorAll('.child').forEach((child) => speakers.add(norm(child.dataset.authorName)));
      const matched = speakers.has(key);
      card.classList.toggle('is-filter-hidden', !matched);
      card.classList.toggle('is-filter-match', matched);
      card.classList.toggle('is-filter-author', isAuthor);
      if (matched) {
        visibleCount += 1;
        card.querySelector('.children.collapsible')?.classList.remove('is-collapsed');
      }
      card.querySelectorAll('.child').forEach((child) => child.classList.toggle('is-filter-speech', norm(child.dataset.authorName) === key));
    });
    updateCollapsedButtons();
    if (filterText) filterText.textContent = '只看：' + user + '（包含该用户发言的楼层 ' + visibleCount + ' 个）';
    filterBar?.classList.add('is-active');
    window.scrollTo({ top: document.querySelector('.comments-title-card')?.offsetTop || 0, behavior: 'smooth' });
  }
  function clearUserFilter() {
    delete document.body.dataset.onlyUser;
    document.querySelectorAll('.is-filter-hidden,.is-filter-match,.is-filter-speech,.is-filter-author').forEach((el) => {
      el.classList.remove('is-filter-hidden','is-filter-match','is-filter-speech','is-filter-author');
    });
    filterBar?.classList.remove('is-active');
  }
  clearFilterBtn?.addEventListener('click', clearUserFilter);

  /* ── 阅读者本地水贴过滤 ── */
  const WATER_DEFAULTS = Object.freeze({
    schemaVersion: 1,
    exactRules: ['m', 'mark', 'zzxq'],
    regexRules: [],
    ignoreCase: true,
    ignorePunctuation: true,
    autoApply: false
  });
  const waterModal = document.getElementById('xs-water-modal');
  const waterExact = document.getElementById('xs-water-exact-rules');
  const waterRegex = document.getElementById('xs-water-regex-rules');
  const waterIgnoreCase = document.getElementById('xs-water-ignore-case');
  const waterIgnorePunctuation = document.getElementById('xs-water-ignore-punctuation');
  const waterAutoApply = document.getElementById('xs-water-auto-apply');
  const waterMessage = document.getElementById('xs-water-message');
  const waterFile = document.getElementById('xs-water-file');
  let waterConfig = normalizeWaterConfig(WATER_DEFAULTS);
  let waterFilterActive = false;
  let waterHiddenCount = 0;
  let waterConfigSource = '当前文件默认配置';

  function normalizeWaterConfig(value) {
    const source = value && typeof value === 'object' ? value : {};
    const clean = function(rules, fallback, limit) {
      const listValue = Array.isArray(rules) ? rules : fallback;
      return Array.from(new Set(listValue.map(function(rule) { return String(rule || '').trim(); }).filter(Boolean))).slice(0, limit);
    };
    return {
      schemaVersion: 1,
      exactRules: clean(source.exactRules, WATER_DEFAULTS.exactRules, 500),
      regexRules: clean(source.regexRules, [], 100),
      ignoreCase: source.ignoreCase !== false,
      ignorePunctuation: source.ignorePunctuation !== false,
      autoApply: source.autoApply === true
    };
  }

  function normalizeWaterText(value, config) {
    let result = String(value || '').trim();
    if (config.ignoreCase) result = result.toLocaleLowerCase();
    if (config.ignorePunctuation) result = result.replace(/[\\s\\u3000.,，。!！?？:：;；~～_\\-—+*#@（）()\\[\\]【】{}<>《》'"“”‘’\\x60]+/g, '');
    return result;
  }

  function isWaterText(value, config) {
    const raw = String(value || '').trim();
    const normalized = normalizeWaterText(raw, config);
    if (!normalized) return false;
    const exactMatched = config.exactRules.some(function(rule) {
      return normalizeWaterText(rule, config) === normalized;
    });
    if (exactMatched) return true;
    return config.regexRules.some(function(rule) {
      try { return new RegExp(rule, config.ignoreCase ? 'i' : '').test(raw); }
      catch (_) { return false; }
    });
  }

  function directMessageText(scope) {
    if (!scope) return '';
    const content = scope.matches('.comment-entry')
      ? scope.querySelector(':scope > .entry-main > .content')
      : scope.querySelector(':scope > .content');
    return content ? content.textContent : '';
  }

  function clearWaterClasses() {
    document.querySelectorAll('.is-water-hidden,.is-water-parent').forEach(function(element) {
      element.classList.remove('is-water-hidden', 'is-water-parent');
    });
    waterHiddenCount = 0;
  }

  function updateWaterUi() {
    if (waterFilterBtn) waterFilterBtn.textContent = waterFilterActive ? '显示水贴 (' + waterHiddenCount + ')' : '过滤水贴';
    if (waterStatus) {
      waterStatus.textContent = waterFilterActive
        ? '已按' + waterConfigSource + '隐藏 ' + waterHiddenCount + ' 条水贴。过滤只改变显示，不删除导出内容。'
        : '';
      waterStatus.classList.toggle('is-active', waterFilterActive);
    }
    updateCollapsedButtons();
  }

  function applyWaterFilter() {
    clearWaterClasses();
    let hidden = 0;
    document.querySelectorAll('.comment-entry').forEach(function(card) {
      const children = Array.from(card.querySelectorAll('.child'));
      let visibleChildren = 0;
      children.forEach(function(child) {
        if (isWaterText(directMessageText(child), waterConfig)) {
          child.classList.add('is-water-hidden');
          hidden += 1;
        } else {
          visibleChildren += 1;
        }
      });
      if (isWaterText(directMessageText(card), waterConfig)) {
        if (visibleChildren > 0) card.classList.add('is-water-parent');
        else card.classList.add('is-water-hidden');
        hidden += 1;
      }
    });
    waterFilterActive = true;
    waterHiddenCount = hidden;
    updateWaterUi();
  }

  function disableWaterFilter() {
    clearWaterClasses();
    waterFilterActive = false;
    updateWaterUi();
  }

  function fillWaterForm(config) {
    waterExact.value = config.exactRules.join('\\n');
    waterRegex.value = config.regexRules.join('\\n');
    waterIgnoreCase.checked = config.ignoreCase;
    waterIgnorePunctuation.checked = config.ignorePunctuation;
    waterAutoApply.checked = config.autoApply;
    waterMessage.textContent = '配置来源：' + waterConfigSource;
  }

  function configFromWaterForm() {
    const exactRules = waterExact.value.split(/\\r?\\n/).map(function(value) { return value.trim(); }).filter(Boolean);
    const regexRules = waterRegex.value.split(/\\r?\\n/).map(function(value) { return value.trim(); }).filter(Boolean);
    for (const rule of regexRules) {
      try { new RegExp(rule, waterIgnoreCase.checked ? 'i' : ''); }
      catch (error) { throw new Error('正则规则无效：' + rule + '（' + error.message + '）'); }
    }
    return normalizeWaterConfig({
      exactRules: exactRules,
      regexRules: regexRules,
      ignoreCase: waterIgnoreCase.checked,
      ignorePunctuation: waterIgnorePunctuation.checked,
      autoApply: waterAutoApply.checked
    });
  }

  function openWaterModal() {
    fillWaterForm(waterConfig);
    waterModal.classList.add('is-open');
    waterModal.setAttribute('aria-hidden', 'false');
    setTimeout(function() { waterExact.focus(); }, 0);
  }

  function closeWaterModal() {
    waterModal.classList.remove('is-open');
    waterModal.setAttribute('aria-hidden', 'true');
  }

  function bridgeCarrier() {
    let carrier = document.getElementById('xs-water-filter-extension-bridge');
    if (!carrier) {
      carrier = document.createElement('script');
      carrier.id = 'xs-water-filter-extension-bridge';
      carrier.type = 'application/json';
      document.head.appendChild(carrier);
    }
    return carrier;
  }

  function loadWaterFallback() {
    try {
      const saved = JSON.parse(localStorage.getItem('xinsheng-water-filter') || 'null');
      if (saved) {
        waterConfig = normalizeWaterConfig(saved);
        waterConfigSource = '当前浏览器的文件页配置';
      }
    } catch (_) {}
    if (waterConfig.autoApply) applyWaterFilter();
  }

  let extensionConfigReceived = false;
  document.addEventListener('xs-water-filter-config', function() {
    const carrier = bridgeCarrier();
    try {
      waterConfig = normalizeWaterConfig(JSON.parse(carrier.textContent || '{}'));
      waterConfigSource = '阅读者插件本地配置';
      extensionConfigReceived = true;
      if (waterFilterActive || waterConfig.autoApply) applyWaterFilter();
      else updateWaterUi();
    } catch (_) {}
  });
  document.dispatchEvent(new CustomEvent('xs-water-filter-load-request'));
  setTimeout(function() { if (!extensionConfigReceived) loadWaterFallback(); }, 350);

  waterFilterBtn?.addEventListener('click', function() {
    if (waterFilterActive) disableWaterFilter();
    else applyWaterFilter();
  });
  waterSettingsBtn?.addEventListener('click', openWaterModal);
  document.getElementById('xs-water-cancel')?.addEventListener('click', closeWaterModal);
  waterModal?.addEventListener('click', function(event) { if (event.target === waterModal) closeWaterModal(); });
  document.getElementById('xs-water-reset')?.addEventListener('click', function() {
    waterConfigSource = '出厂默认配置';
    fillWaterForm(normalizeWaterConfig(WATER_DEFAULTS));
  });
  document.getElementById('xs-water-save')?.addEventListener('click', function() {
    try {
      waterConfig = configFromWaterForm();
      const carrier = bridgeCarrier();
      carrier.textContent = JSON.stringify(waterConfig);
      document.dispatchEvent(new CustomEvent('xs-water-filter-save-request'));
      try { localStorage.setItem('xinsheng-water-filter', JSON.stringify(waterConfig)); } catch (_) {}
      waterConfigSource = extensionConfigReceived ? '阅读者插件本地配置' : '当前浏览器的文件页配置';
      applyWaterFilter();
      waterMessage.textContent = extensionConfigReceived ? '已保存并同步到阅读者本地配置。' : '已保存到当前文件页环境；建议导出 JSON 备份，或安装插件并开启文件网址访问。';
      setTimeout(closeWaterModal, 650);
    } catch (error) {
      waterMessage.textContent = error.message || String(error);
    }
  });
  document.addEventListener('xs-water-filter-save-result', function() {
    const carrier = bridgeCarrier();
    waterMessage.textContent = carrier.dataset.result === 'ok' ? '已保存并同步到阅读者本地配置。' : '插件配置保存失败，请导出 JSON 备份。';
  });
  document.getElementById('xs-water-export')?.addEventListener('click', function() {
    try { waterConfig = configFromWaterForm(); } catch (error) { return void (waterMessage.textContent = error.message || String(error)); }
    const blob = new Blob([JSON.stringify(waterConfig, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'xinsheng-water-filter.json';
    anchor.click();
    setTimeout(function() { URL.revokeObjectURL(url); }, 30000);
  });
  document.getElementById('xs-water-import')?.addEventListener('click', function() { waterFile.click(); });
  waterFile?.addEventListener('change', async function() {
    const file = waterFile.files && waterFile.files[0];
    if (!file) return;
    try {
      const imported = normalizeWaterConfig(JSON.parse(await file.text()));
      waterConfigSource = '导入的 JSON 配置';
      fillWaterForm(imported);
      waterMessage.textContent = 'JSON 已载入，点击“保存并应用”后生效。';
    } catch (error) {
      waterMessage.textContent = '配置文件无效：' + (error.message || error);
    } finally {
      waterFile.value = '';
    }
  });

  /* ── 编码自动检测与解码 ── */
  (function initEncodingDetector() {
    const B64_RE = /[A-Za-z0-9+/]{8,}={0,2}/g;

    function tryDecodeBase64(str) {
      // bilibili 域名会被误识别为 Base64（可解出 n)bn)b），直接跳过。
      if (/bilibili/i.test(str)) return null;
      try {
        const bin = atob(str);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        // 必须包含可读字符，且无大量控制字符
        const printable = text.replace(/[\\x00-\\x08\\x0e-\\x1f\\x7f]/g, '');
        if (printable.length < text.length * 0.8) return null;
        if (text.length < 2) return null;
        // 过滤纯 ASCII 无意义序列（如全大写变量名）
        if (/^[A-Za-z0-9_.\\- ]+$/.test(text) && !/[\\u4e00-\\u9fff]/.test(text) && text.length < 6) return null;
        return text;
      } catch (_) { return null; }
    }

    function processTextNode(node) {
      const text = node.textContent;
      if (!text) return;
      B64_RE.lastIndex = 0;
      const parts = [];
      let lastIdx = 0;
      let match;
      while ((match = B64_RE.exec(text)) !== null) {
        const raw = match[0];
        const decoded = tryDecodeBase64(raw);
        if (!decoded) continue;
        if (match.index > lastIdx) parts.push(document.createTextNode(text.slice(lastIdx, match.index)));
        const wrapper = document.createElement('span');
        wrapper.className = 'xs-encoded';
        wrapper.textContent = raw;
        wrapper.dataset.decoded = decoded;
        wrapper.dataset.raw = raw;
        wrapper.title = '检测到可能的 Base64 编码';
        const btn = document.createElement('button');
        btn.className = 'xs-decode-btn';
        btn.type = 'button';
        btn.textContent = '🔓 解码';
        btn.addEventListener('click', function() {
          var isDecoded = wrapper.classList.toggle('is-decoded');
          if (isDecoded) {
            wrapper.textContent = wrapper.dataset.decoded;
            wrapper.classList.remove('xs-encoded');
            wrapper.classList.add('xs-decoded-result');
            btn.textContent = '🔒 原文';
          } else {
            wrapper.textContent = wrapper.dataset.raw;
            wrapper.classList.remove('xs-decoded-result');
            wrapper.classList.add('xs-encoded');
            btn.textContent = '🔓 解码';
          }
        });
        parts.push(wrapper);
        parts.push(btn);
        lastIdx = match.index + raw.length;
      }
      if (!parts.length) return;
      if (lastIdx < text.length) parts.push(document.createTextNode(text.slice(lastIdx)));
      const frag = document.createDocumentFragment();
      parts.forEach(function(p) { frag.appendChild(p); });
      node.replaceWith(frag);
    }

    function walkTextNodes(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(processTextNode);
    }

    // 扫描正文和评论
    document.querySelectorAll('.content, .children-summary').forEach(walkTextNodes);
    var decoded = document.querySelectorAll('.xs-encoded').length;
    if (decoded) console.log('[xs] 检测到 ' + decoded + ' 处可能的 Base64 编码');
  })();


})();
</script>
</body>
</html>`;
  }

  function renderAuthorLink(name, url, className = "author", isOfficial = false) {
    const safeName = escapeHtml(name || "");
    const official = isOfficial ? renderOfficialIcon() : "";
    if (!safeName) return `<span class="${className}">匿名用户</span>${official}`;
    const nameHtml = url
      ? `<a class="${className}" href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${safeName}</a>`
      : `<span class="${className}">${safeName}</span>`;
    return `${nameHtml}${official}`;
  }


  function renderChildSummary(comment) {
    const children = comment?.childComments || [];
    if (!children.length) return "";
    const authors = new Set(children.map((c) => normalizeText(c.author)).filter(Boolean));
    const maxLike = children.reduce((m, c) => Math.max(m, parseCountNumber(c?.likeCount)), 0);
    const text = `共 ${children.length} 条回帖 · ${authors.size || 1} 人参与 · 最高赞 ${maxLike}`;
    return `<div class="children-summary">${escapeHtml(text)}</div>`;
  }

  function getRenderableMessageTime(message) {
    const raw = Number(message?.sortTime);
    if (Number.isFinite(raw) && raw > 0) return raw;
    const parsed = parseCommentTimeMs(message?.time);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function renderComment(comment, index = 0, options = DEFAULT_EXPORT_OPTIONS, messageOrderState = { value: 0 }) {
    const compactMode = isCompactExport(options);
    const messageOrder = messageOrderState.value++;
    const messageTime = getRenderableMessageTime(comment);
    const badges = compactMode
      ? ""
      : [comment.isPinned ? ["置顶", "pin"] : null, comment.isAuthor ? ["楼主", "author"] : null, comment.isRealName ? ["实名", "real"] : null]
          .filter(Boolean)
          .map(([b, type]) => renderBadge(b, `badge-${type}`))
          .join("");
    const childCount = comment.childComments?.length || 0;
    const childSummary = renderChildSummary(comment);
    const childHtml = childCount
      ? `${childSummary}<div class="children ${childCount > 10 ? "collapsible is-collapsed" : ""}" data-child-count="${childCount}">${comment.childComments.map((child, childIndex) => renderChildComment(child, childIndex, options, messageOrderState)).join("\n")}${childCount > 10 ? `<div class="child-toggle-wrap"><button type="button" class="child-toggle-btn">展开全部 ${childCount} 条回帖</button></div>` : ""}</div>`
      : "";

    const floorNum = getFloorNumber(comment.floor);
    const likeTotal = getCommentLikeTotal(comment);
    const replyTotal = Math.max(parseCountNumber(comment.replyCount), childCount);
    const authorName = comment.author || "";
    const authorNode = compactMode
      ? `<span class="author">${escapeHtml(authorName || "匿名用户")}</span>`
      : renderAuthorLink(authorName, comment.userUrl, "author", comment.isOfficial);
    const authorTools = compactMode
      ? `<span class="author-tools">${authorNode}</span>`
      : `<span class="author-tools">${authorNode}<button type="button" class="only-user-btn" data-user="${escapeHtml(authorName)}" title="只看该用户">只看TA</button></span>`;

    return `<section class="entry-card comment-entry" data-comment-id="${escapeHtml(comment.id || "")}" data-author-name="${escapeHtml(authorName)}" data-author-mask-id="${escapeHtml(comment.maskId || extractMaskIdFromUrl(comment.userUrl || ""))}" data-pinned="${comment.isPinned ? "1" : "0"}" data-floor="${Number.isFinite(floorNum) ? floorNum : ""}" data-like-total="${likeTotal}" data-reply-total="${replyTotal}" data-original-index="${index}" data-message-order="${messageOrder}" data-message-time="${messageTime}" data-message-time-text="${escapeHtml(comment.time || "")}">
  ${renderUserSidebar(comment.authorProfile, comment.author, options)}
  <main class="entry-main">
    <div class="xs-mention-preview" hidden></div>
    <div class="comment-head">
      <span class="floor">${escapeHtml(comment.floor || "")}</span>
      ${authorTools}
      ${badges}
      ${comment.time ? `<span class="meta-item">${ICON.time}<span>${escapeHtml(comment.time)}</span></span>` : ""}
      <span class="meta-item">${ICON.like}<span>${escapeHtml(comment.likeCount || "0")}</span></span>
      <span class="meta-item">${ICON.reply}<span>${escapeHtml(comment.replyCount || "0")}</span></span>
    </div>
    <div class="content">${comment.contentHtml || ""}</div>
    ${renderAttachmentReferences(comment.attachments, comment.contentHtml)}
    ${childHtml}
  </main>
</section>`;
  }

  function renderChildComment(child, childIndex = 0, options = DEFAULT_EXPORT_OPTIONS, messageOrderState = { value: 0 }) {
    const compactMode = isCompactExport(options);
    const messageOrder = messageOrderState.value++;
    const messageTime = getRenderableMessageTime(child);
    const badges = compactMode
      ? ""
      : [child.isAuthor ? ["楼主", "author"] : null, child.isRealName ? ["实名", "real"] : null]
          .filter(Boolean)
          .map(([b, type]) => renderBadge(b, `badge-${type}`))
          .join("");
    const authorName = child.author || "";
    const authorNode = compactMode
      ? `<span class="author">${escapeHtml(authorName || "匿名用户")}</span>`
      : renderAuthorLink(authorName, child.userUrl, "author", child.isOfficial);
    const authorTools = compactMode
      ? `<span class="author-tools">${authorNode}</span>`
      : `<span class="author-tools">${authorNode}<button type="button" class="only-user-btn" data-user="${escapeHtml(authorName)}" title="只看该用户">只看TA</button></span>`;

    return `<div class="child" data-author-name="${escapeHtml(authorName)}" data-author-mask-id="${escapeHtml(child.maskId || extractMaskIdFromUrl(child.userUrl || ""))}" data-child-index="${childIndex}" data-message-order="${messageOrder}" data-message-time="${messageTime}" data-message-time-text="${escapeHtml(child.time || "")}">
  <div class="xs-mention-preview" hidden></div>
  <div class="comment-head">
    ${authorTools}
    ${badges}
    ${child.time ? `<span class="meta-item">${ICON.time}<span>${escapeHtml(child.time)}</span></span>` : ""}
    <span class="meta-item">${ICON.like}<span>${escapeHtml(child.likeCount || "0")}</span></span>
  </div>
  <div class="content">${child.contentHtml || ""}</div>
  ${renderAttachmentReferences(child.attachments, child.contentHtml)}
</div>`;
  }

  function parseDataUrl(dataUrl) {
    const match = String(dataUrl || "").match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/i);
    if (!match) return null;
    const mime = String(match[1] || "application/octet-stream").toLowerCase();
    try {
      if (match[2]) {
        const binary = atob(match[3]);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
        return { mime, bytes };
      }
      return { mime, bytes: new TextEncoder().encode(decodeURIComponent(match[3])) };
    } catch (_) {
      return null;
    }
  }

  function extensionForMime(mime) {
    const map = {
      "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
      "image/svg+xml": "svg", "image/avif": "avif", "image/bmp": "bmp",
      "video/mp4": "mp4", "video/webm": "webm", "video/ogg": "ogv",
      "video/quicktime": "mov", "video/x-m4v": "m4v",
    };
    return map[String(mime || "").split(";")[0].toLowerCase()] || "bin";
  }

  function createMarkdownMediaRegistry() {
    return { files: {}, byDataUrl: new Map(), counters: { images: 0, emojis: 0, "video-covers": 0, videos: 0 } };
  }

  function addMarkdownMedia(registry, dataUrl, category) {
    if (!String(dataUrl || "").startsWith("data:")) return "";
    if (registry.byDataUrl.has(dataUrl)) return registry.byDataUrl.get(dataUrl);
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return "";
    const safeCategory = Object.prototype.hasOwnProperty.call(registry.counters, category) ? category : "images";
    const index = ++registry.counters[safeCategory];
    const path = `media/${safeCategory}/${String(index).padStart(3, "0")}.${extensionForMime(parsed.mime)}`;
    registry.files[path] = parsed.bytes;
    registry.byDataUrl.set(dataUrl, path);
    return path;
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

  function offlineHtmlToMarkdown(html, registry) {
    if (!html) return "";
    const box = document.createElement("div");
    box.innerHTML = html;
    box.querySelectorAll("script, style, iframe, object, embed").forEach((element) => element.remove());
    box.querySelectorAll(".xs-attachment-reference, .attach-preview-container").forEach((element) => element.remove());

    for (const card of Array.from(box.querySelectorAll(".xs-exported-video"))) {
      const title = normalizeText(card.querySelector(".xs-video-title")?.textContent) || "视频";
      const intro = normalizeText(card.querySelector(".xs-video-intro")?.textContent);
      const warning = normalizeText(card.querySelector(".xs-video-warning")?.textContent);
      const video = card.querySelector("video");
      const poster = video?.getAttribute("poster") || card.querySelector(".xs-video-poster img")?.getAttribute("src") || "";
      const source = video?.getAttribute("src") || "";
      const posterPath = addMarkdownMedia(registry, poster, "video-covers");
      const videoPath = addMarkdownMedia(registry, source, "videos");
      const replacement = document.createElement("div");
      const titleNode = document.createElement("p");
      const strong = document.createElement("strong");
      strong.textContent = title;
      titleNode.appendChild(strong);
      replacement.appendChild(titleNode);
      if (posterPath) {
        const image = document.createElement("img");
        image.src = `./${posterPath}`;
        image.alt = `${title}封面`;
        if (videoPath) {
          const anchor = document.createElement("a");
          anchor.href = `./${videoPath}`;
          anchor.appendChild(image);
          replacement.appendChild(anchor);
        } else {
          replacement.appendChild(image);
        }
      } else if (videoPath) {
        const anchor = document.createElement("a");
        anchor.href = `./${videoPath}`;
        anchor.textContent = `播放离线视频：${title}`;
        replacement.appendChild(anchor);
      } else {
        const missing = document.createElement("p");
        missing.textContent = "[视频未能离线保存]";
        replacement.appendChild(missing);
      }
      if (intro) {
        const paragraph = document.createElement("p");
        paragraph.textContent = intro;
        replacement.appendChild(paragraph);
      }
      if (warning) {
        const paragraph = document.createElement("p");
        paragraph.textContent = warning;
        replacement.appendChild(paragraph);
      }
      card.replaceWith(replacement);
    }

    for (const image of Array.from(box.querySelectorAll("img"))) {
      const src = image.getAttribute("src") || "";
      const isEmoji = image.matches('[data-class="editor-emoji-insert"], [data-emoji-type]') || Boolean(image.closest(".custom-emoji-wraper"));
      const path = addMarkdownMedia(registry, src, isEmoji ? "emojis" : "images");
      if (path) {
        image.setAttribute("src", `./${path}`);
        image.removeAttribute("srcset");
        image.removeAttribute("data-original-src");
      } else {
        const note = document.createTextNode(`[${image.getAttribute("alt") || "图片"}未能离线保存]`);
        image.replaceWith(note);
      }
    }

    box.querySelectorAll("source, video, audio").forEach((element) => element.remove());
    const markdown = createTurndownService().turndown(box.innerHTML);
    return markdown.replace(/\n{4,}/g, "\n\n\n").trim();
  }

  function escapeMarkdownInline(value) {
    return String(value ?? "").replace(/([\\`*_{}\[\]()#+.!|>~-])/g, "\\$1").replace(/\r?\n/g, " ").trim();
  }

  function markdownMeta(label, value) {
    if (value === "" || value == null) return "";
    return `> **${label}：** ${escapeMarkdownInline(value)}`;
  }

  function markdownAttachments(attachments) {
    const items = mergeAttachmentLists(attachments || []);
    if (!items.length) return "";
    return ["**附件：**", ...items.map((item) => `- ${escapeMarkdownInline(item.filename)}（另见同名“附件”压缩包）`)].join("\n");
  }

  function markdownStructuredFields(structuredFields) {
    if (!structuredFields) return "";
    const lines = [];
    if (structuredFields.typeLabel) lines.push(`- **类型：** ${escapeMarkdownInline(structuredFields.typeLabel)}`);
    if (structuredFields.deadline) lines.push(`- **截止时间：** ${escapeMarkdownInline(structuredFields.deadline)}`);
    for (const field of structuredFields.fields || []) {
      if (isExcludedStructuredFieldLabel(field?.label)) continue;
      lines.push(`- **${escapeMarkdownInline(field.label || "信息")}：** ${escapeMarkdownInline(field.value)}`);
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

  function buildOfflineMarkdownZip(data, baseName) {
    if (typeof fflate === "undefined" || typeof fflate.zipSync !== "function") throw new Error("离线压缩组件未加载");
    const registry = createMarkdownMediaRegistry();
    const post = data.post || {};
    const lines = [`# ${escapeMarkdownInline(post.title || "心声帖子导出")}`, ""];
    const meta = [
      markdownMeta("作者", post.author),
      markdownMeta("发布时间", post.publishTime),
      post.url ? `> **原文链接：** <${String(post.url).replace(/>/g, "%3E")}>` : "",
      markdownMeta("阅读", post.browseCount),
      markdownMeta("点赞", post.likeCount || post.topicActions?.like),
      markdownMeta("点踩", post.dislikeCount || post.topicActions?.dislike),
      markdownMeta("评论", post.commentCount),
      markdownMeta("导出时间", new Date().toLocaleString()),
    ].filter(Boolean);
    lines.push(...meta, "", "## 正文", "");
    const structured = markdownStructuredFields(post.structuredFields);
    if (structured) lines.push(structured, "");
    const postMarkdown = offlineHtmlToMarkdown(post.contentHtml, registry);
    lines.push(postMarkdown || "（正文为空）", "");
    const postAttachments = markdownAttachments(post.attachments);
    if (postAttachments) lines.push(postAttachments, "");
    const activity = markdownActivity(post.activityRegistration);
    if (activity) lines.push(activity, "");
    const vote = markdownVote(post.vote);
    if (vote) lines.push(vote, "");
    lines.push("## 回帖", "");

    for (let index = 0; index < (data.comments || []).length; index++) {
      const comment = data.comments[index];
      const heading = comment.isPinned
        ? ["置顶", comment.floor].filter(Boolean).join(" · ")
        : (comment.floor || `${index + 1}楼`);
      lines.push(`### ${escapeMarkdownInline(heading)} · ${escapeMarkdownInline(comment.author || "匿名用户")}`, "");
      const commentMeta = [
        markdownMeta("时间", comment.time),
        markdownMeta("点赞", comment.likeCount),
        markdownMeta("点踩", comment.dislikeCount),
        markdownMeta("回帖", comment.replyCount),
      ].filter(Boolean);
      lines.push(...commentMeta, "", offlineHtmlToMarkdown(comment.contentHtml, registry) || "（内容为空）", "");
      const commentAttachments = markdownAttachments(comment.attachments);
      if (commentAttachments) lines.push(commentAttachments, "");

      for (let childIndex = 0; childIndex < (comment.childComments || []).length; childIndex++) {
        const child = comment.childComments[childIndex];
        lines.push(`#### 回复 ${childIndex + 1} · ${escapeMarkdownInline(child.author || "匿名用户")}`, "");
        const childMeta = [
          markdownMeta("时间", child.time),
          markdownMeta("点赞", child.likeCount),
          markdownMeta("点踩", child.dislikeCount),
        ].filter(Boolean);
        lines.push(...childMeta, "", offlineHtmlToMarkdown(child.contentHtml, registry) || "（内容为空）", "");
        const childAttachments = markdownAttachments(child.attachments);
        if (childAttachments) lines.push(childAttachments, "");
      }
      lines.push("---", "");
    }

    const markdown = `${lines.join("\n").replace(/\n{4,}/g, "\n\n\n").trim()}\n`;
    const safeBase = sanitizeFileName(baseName || post.title || "心声帖子");
    const files = { [`${safeBase}.md`]: new TextEncoder().encode(markdown), ...registry.files };
    const bytes = fflate.zipSync(files, { level: 0 });
    return { bytes, markdown, mediaCount: Object.keys(registry.files).length };
  }

  function base64ToUint8Array(base64) {
    const binary = atob(String(base64 || ""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  function sanitizePageOutputFilename(filename) {
    const cleaned = String(filename || "心声导出文件")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/[\u0000-\u001f]/g, "")
      .replace(/[. ]+$/g, "")
      .trim() || "心声导出文件";
    if (cleaned.length <= 180) return cleaned;
    const dot = cleaned.lastIndexOf(".");
    const extension = dot > 0 && cleaned.length - dot <= 20 ? cleaned.slice(dot) : "";
    return `${cleaned.slice(0, 180 - extension.length)}${extension}`;
  }

  async function resolveUniquePageFilename(directory, filename) {
    const safe = sanitizePageOutputFilename(filename);
    const dot = safe.lastIndexOf(".");
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const extension = dot > 0 ? safe.slice(dot) : "";
    for (let index = 1; index < 10000; index++) {
      const candidate = index === 1 ? safe : `${stem} (${index})${extension}`;
      try {
        await directory.getFileHandle(candidate);
      } catch (error) {
        if (error?.name === "NotFoundError") return candidate;
        if (error?.name === "TypeMismatchError") continue;
        throw error;
      }
    }
    throw new Error("同名文件过多，无法生成新文件名");
  }

  async function saveFileToSelectedDirectory(filename, data) {
    const status = await getPageDirectoryStatus();
    if (!status.selected || !status.handle) {
      throw Object.assign(new Error("尚未在帖子页导出设置中选择固定目录"), { code: "DIRECTORY_NOT_SELECTED" });
    }
    if (status.permission !== "granted") {
      throw Object.assign(new Error(`固定保存目录“${status.name || "已选择目录"}”需要在帖子页导出设置中重新授权`), {
        code: "DIRECTORY_PERMISSION_REQUIRED",
      });
    }
    const uniqueName = await resolveUniquePageFilename(status.handle, filename);
    const fileHandle = await status.handle.getFileHandle(uniqueName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(typeof data === "string" ? data : (data instanceof Uint8Array ? data : new Uint8Array(data)));
      await writable.close();
      return { ok: true, filename: fileHandle.name, directoryName: status.name || "" };
    } catch (error) {
      try { await writable.abort(); } catch (_) {}
      throw error;
    }
  }

  function downloadBinary(filename, bytes, mime = "application/octet-stream") {
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.documentElement.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function saveExportFile(filename, data, mime, useSelectedDirectory) {
    if (useSelectedDirectory) return saveFileToSelectedDirectory(filename, data);
    if (typeof data === "string") downloadText(filename, data, mime);
    else downloadBinary(filename, data, mime);
    return { ok: true, filename };
  }

  function downloadText(filename, content, mime = "text/html;charset=utf-8") {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function releaseExportResourceCaches() {
    // 视频 Data URL 可能达到数百 MB。导出结束后立即释放缓存引用，避免在当前帖子页
    // 再次导出时叠加占用内存；下载用 Blob URL 会独立保留到自动回收。
    videoDataUrlCache.clear();
    videoProbeCache.clear();
    imageDataUrlCache.clear();
    activeVideoEmbedStats = null;
  }

  async function exportPost() {
    if (exporting) {
      alert("正在导出中，请等待当前任务完成。");
      return;
    }

    const readingPosition = captureReadingPosition();
    exporting = true;
    showProgress("正在导出心声帖子");
    setFloatingButtonBusy(true);
    let exportSucceeded = false;
    let warningMessage = "";

    try {
      const exportOptions = await getExportOptions();
      const pageDirectoryStatus = await getPageDirectoryStatus();
      if (pageDirectoryStatus.selected) {
        exportOptions.useSelectedDirectory = true;
        exportOptions.selectedDirectoryName = pageDirectoryStatus.name || exportOptions.selectedDirectoryName || "";
        exportOptions.directoryStorageMode = "page";
        await savePageDirectoryFlags(true, pageDirectoryStatus.name || "");
      }
      const compactMode = isCompactExport(exportOptions);
      if (exportOptions.useSelectedDirectory) {
        if (!pageDirectoryStatus.selected || pageDirectoryStatus.permission !== "granted") {
          const directoryLabel = pageDirectoryStatus.name || exportOptions.selectedDirectoryName || "已选择目录";
          const message = pageDirectoryStatus.selected
            ? `固定保存目录“${directoryLabel}”需要重新授权，请点击右下角齿轮，在帖子页导出设置中完成授权。为避免写错位置，本次不会回退到浏览器默认目录。`
            : "旧版固定目录需要迁移，请点击右下角齿轮，在帖子页导出设置中重新选择目录。为避免写错位置，本次不会回退到浏览器默认目录。";
          throw Object.assign(new Error(message), {
            code: pageDirectoryStatus.selected ? "DIRECTORY_PERMISSION_REQUIRED" : "DIRECTORY_NOT_SELECTED",
          });
        }
      }
      setStepRunning("parse", compactMode ? "精简模式：通过 API 读取…" : "保存当前阅读位置…", 6);
      log(`开始解析帖子正文（${compactMode ? "精简模式，仅 API" : "全量模式，API 优先并保留页面补充"}）`);
      const post = await parsePostMeta(exportOptions);
      if (!post.title) throw new Error(compactMode
        ? "API 未返回帖子标题，请确认当前页面是心声帖子详情页且已登录。"
        : "未找到帖子标题，请确认当前页面是心声帖子详情页且已加载完成。（选择器：.topic-title .title）");
      setStepDone("parse", post.vote ? `含投票 · ${post.vote.items?.length || 0} 题${compactMode ? " · 精简模式" : ""}` : (compactMode ? "API 完成 · 精简模式" : "完成"));

      setStepRunning("comments", compactMode ? "通过 API 抓取评论/楼中楼…" : "自动切到第 1 页并抓取…", 0);
      log(`开始获取评论、楼中楼（${compactMode ? "仅 API" : "API 优先，必要时回退页面抓取"}）`);
      const comments = await collectAllComments(post, exportOptions);
      setStepDone("comments", `${comments.length} 条一级评论${compactMode ? " · 精简模式" : ""}`);

      const data = await embedAllImages({ post, comments }, exportOptions);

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
      const format = exportOptions.exportFormat || "html";
      const exportHtml = format === "html" || format === "both";
      const exportMarkdown = format === "markdown" || format === "both";
      const allAttachments = collectAllAttachments(data);

      if (exportOptions.downloadAttachments !== false && allAttachments.length) {
        setStepRunning("attachments", `正在下载 0/${allAttachments.length}`, 0);
        const attachmentZipName = `${baseName}（附件）.zip`;
        let attachmentResult;
        try {
          // 主链路在心声页面同源环境中完成校验和下载，浏览器会自动携带当前登录态、
          // Referer、Origin、User-Agent 与 Sec-Fetch-* 等禁止脚本手动伪造的请求头。
          attachmentResult = await buildAndSaveAttachmentZipInPage(
            allAttachments,
            attachmentZipName,
            exportOptions.useSelectedDirectory
          );
        } catch (pageError) {
          log(`页面同源附件下载失败，切换扩展后台回退：${pageError?.message || pageError}`);
          setStepProgress("attachments", "页面请求受阻，正在使用后台回退…", 8);
          attachmentResult = await extensionMessage({
            type: "XS_BUILD_ATTACHMENT_ZIP",
            attachments: allAttachments,
            filename: attachmentZipName,
            useSelectedDirectory: false,
            returnZipData: exportOptions.useSelectedDirectory,
            pageUrl: location.href,
            requestHeaders: buildAttachmentRequestHeaders("application/octet-stream,application/pdf,application/zip,*/*;q=0.8"),
            previousFailures: Array.isArray(pageError?.failures) && pageError.failures.length
              ? pageError.failures
              : [`MAIN 页面附件下载：${pageError?.message || pageError}${pageError?.diagnostic ? `\n${pageError.diagnostic}` : ""}`],
          });
          if (attachmentResult?.ok && exportOptions.useSelectedDirectory && attachmentResult.dataBase64) {
            await saveExportFile(attachmentZipName, base64ToUint8Array(attachmentResult.dataBase64), "application/zip", true);
            attachmentResult = { ...attachmentResult, dataBase64: undefined };
          }
          if (!attachmentResult?.ok && pageError?.message) {
            attachmentResult = { ...attachmentResult, error: `${pageError.message}；后台回退：${attachmentResult?.error || "失败"}` };
          }
        }
        if (!attachmentResult?.ok) throw new Error(`附件压缩包生成失败：${attachmentResult?.error || "未知错误"}`);
        const failed = Number(attachmentResult.failed || 0);
        setStepDone("attachments", failed
          ? `已保存 ${attachmentResult.saved || 0} 个，失败 ${failed} 个`
          : `已保存 ${attachmentResult.saved || allAttachments.length} 个附件`);
        if (failed) warningMessage += `附件有 ${failed} 个下载失败，详情已写入附件压缩包。\n`;
      } else {
        setStepDone("attachments", exportOptions.downloadAttachments === false ? "已关闭" : "无附件");
      }

      setStepRunning("generate", "整理导出文件…", 15);
      const savedFiles = [];
      if (exportHtml) {
        const html = buildExportHtml(data, exportOptions);
        const filename = `${baseName}.html`;
        await saveExportFile(filename, html, "text/html;charset=utf-8", exportOptions.useSelectedDirectory);
        savedFiles.push(filename);
        setStepProgress("generate", `HTML 已保存${exportMarkdown ? "，正在生成 Markdown…" : ""}`, exportMarkdown ? 55 : 90);
      }
      if (exportMarkdown) {
        const offline = buildOfflineMarkdownZip(data, baseName);
        const filename = `${baseName}（Markdown离线版）.zip`;
        await saveExportFile(filename, offline.bytes, "application/zip", exportOptions.useSelectedDirectory);
        savedFiles.push(filename);
        setStepProgress("generate", `Markdown 离线包已保存 · ${offline.mediaCount} 个媒体文件`, 92);
      }

      const skippedLarge = Number(data.resourceStats?.videos?.skippedLarge || 0);
      const videoLimitMB = normalizeVideoMaxSizeMB(data.resourceStats?.videos?.maxSizeMB ?? exportOptions.videoMaxSizeMB);
      if (skippedLarge > 0) {
        warningMessage += `为避免浏览器崩溃，已跳过 ${skippedLarge} 个超过 ${videoLimitMB}MB 的完整视频，并保留封面。\n`;
      } else {
        log(`导出文件已生成：一级评论 ${comments.length} 条`);
      }
      setStepDone("generate", `已保存 ${savedFiles.length + (exportOptions.downloadAttachments !== false && allAttachments.length ? 1 : 0)} 个文件`);
      exportSucceeded = true;
    } catch (err) {
      console.error(`[${EXT_ID}] export failed`, err, err?.stack || "");
      for (const s of STEP_DEFS) {
        if (stepState[s.id] === "running") setStepError(s.id, err.message || String(err));
      }
      alert(`导出失败：${err.message || err}`);
    } finally {
      releaseExportResourceCaches();
      try {
        setStepRunning("restore", "回到导出前楼层…", 30);
        await restoreReadingPosition(readingPosition);
        setStepDone("restore", readingPosition?.floor ? `已回到 ${readingPosition.floor}` : "已恢复");
      } catch (restoreErr) {
        console.warn(`[${EXT_ID}] restore reading position failed`, restoreErr);
        setStepError("restore", "请手动回到阅读位置");
      }
      setFloatingButtonBusy(false);
      exporting = false;
      if (exportSucceeded) {
        if (warningMessage.trim()) alert(`导出完成，但有以下提示：\n\n${warningMessage.trim()}`);
        setTimeout(hideProgress, 500);
      }
    }
  }

  function setExportSettingsMessage(text = "", isError = false) {
    const element = document.querySelector(`#${EXT_ID}-settings .xs-export-settings-message`);
    if (!element) return;
    element.textContent = text;
    element.classList.toggle("is-error", Boolean(isError));
  }

  function exportOptionsSummary(options) {
    const format = options.exportFormat === "both" ? "HTML + Markdown" : options.exportFormat === "markdown" ? "Markdown" : "HTML";
    const mode = options.exportMode === "compact" ? "精简模式" : "全量模式";
    const attachments = options.downloadAttachments === false ? "不下载附件" : "下载附件";
    return `${format} · ${mode} · ${attachments}；其他选项仍可在插件图标中修改。`;
  }

  async function refreshExportSettingsModal() {
    const modal = document.getElementById(`${EXT_ID}-settings`);
    if (!modal) return;
    const nameElement = modal.querySelector('[data-role="directory-name"]');
    const detailElement = modal.querySelector('[data-role="directory-detail"]');
    const chooseButton = modal.querySelector('[data-role="choose-directory"]');
    const clearButton = modal.querySelector('[data-role="clear-directory"]');
    const summaryElement = modal.querySelector('[data-role="options-summary"]');
    try {
      const [status, options] = await Promise.all([getPageDirectoryStatus(), getExportOptions()]);
      summaryElement.textContent = exportOptionsSummary(options);
      detailElement.classList.remove("is-error");
      if (status.selected) {
        nameElement.textContent = `固定目录：${status.name || "已选择目录"}`;
        detailElement.textContent = status.permission === "granted"
          ? "帖子页已获得写入权限，所有导出文件会直接保存到此目录。"
          : "目录权限已失效，请重新授权；未授权前不会回退到浏览器默认目录。";
        detailElement.classList.toggle("is-error", status.permission !== "granted");
        chooseButton.textContent = status.permission === "granted" ? "重新选择目录" : "重新授权目录";
        clearButton.hidden = false;
        await savePageDirectoryFlags(true, status.name || "");
      } else if (options.useSelectedDirectory) {
        nameElement.textContent = "旧版固定目录需要迁移";
        detailElement.textContent = "请在这里重新选择一次目录；迁移前不会把文件写入浏览器默认位置。";
        detailElement.classList.add("is-error");
        chooseButton.textContent = "选择固定目录";
        clearButton.hidden = false;
      } else {
        nameElement.textContent = "浏览器默认下载位置";
        detailElement.textContent = "选择固定目录后，该设置会供所有心声帖子共用。";
        chooseButton.textContent = "选择固定目录";
        clearButton.hidden = true;
      }
    } catch (error) {
      nameElement.textContent = "目录配置读取失败";
      detailElement.textContent = error?.message || String(error);
      detailElement.classList.add("is-error");
      setExportSettingsMessage(error?.message || "目录配置读取失败", true);
    }
  }

  function closeExportSettingsModal() {
    const modal = document.getElementById(`${EXT_ID}-settings`);
    if (!modal) return;
    modal.hidden = true;
    modal.setAttribute("aria-hidden", "true");
  }

  async function openExportSettingsModal() {
    injectExportSettingsModal();
    const modal = document.getElementById(`${EXT_ID}-settings`);
    if (!modal) return;
    modal.hidden = false;
    modal.setAttribute("aria-hidden", "false");
    setExportSettingsMessage("");
    await refreshExportSettingsModal();
    modal.querySelector('[data-role="choose-directory"]')?.focus();
  }

  function injectExportSettingsModal() {
    if (document.getElementById(`${EXT_ID}-settings`)) return;
    const modal = document.createElement("div");
    modal.id = `${EXT_ID}-settings`;
    modal.className = "xs-export-settings-modal";
    modal.hidden = true;
    modal.setAttribute("aria-hidden", "true");
    modal.innerHTML = `
      <div class="xs-export-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="${EXT_ID}-settings-title">
        <div class="xs-export-settings-head">
          <h2 class="xs-export-settings-title" id="${EXT_ID}-settings-title">帖子页导出设置</h2>
          <button type="button" class="xs-export-settings-close" data-role="close-settings" aria-label="关闭">×</button>
        </div>
        <div class="xs-export-settings-label">保存位置</div>
        <div class="xs-export-directory-card">
          <div class="xs-export-directory-name" data-role="directory-name">正在读取目录配置…</div>
          <div class="xs-export-directory-detail" data-role="directory-detail"></div>
          <div class="xs-export-directory-actions">
            <button type="button" class="xs-export-settings-btn-primary" data-role="choose-directory">选择固定目录</button>
            <button type="button" class="xs-export-settings-btn-secondary" data-role="clear-directory" hidden>使用浏览器默认位置</button>
          </div>
        </div>
        <p class="xs-export-settings-summary" data-role="options-summary"></p>
        <div class="xs-export-settings-message" role="status"></div>
        <div class="xs-export-settings-footer">
          <button type="button" class="xs-export-settings-btn-secondary" data-role="close-settings">取消</button>
          <button type="button" class="xs-export-settings-btn-primary" data-role="start-export">开始导出</button>
        </div>
      </div>`;

    modal.querySelectorAll('[data-role="close-settings"]').forEach((button) => button.addEventListener("click", closeExportSettingsModal));
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeExportSettingsModal();
    });
    modal.querySelector('[data-role="choose-directory"]')?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      setExportSettingsMessage("");
      try {
        const result = await chooseOrAuthorizePageDirectory();
        await refreshExportSettingsModal();
        setExportSettingsMessage(result.reauthorized ? "固定目录已重新授权。" : "固定保存目录已更新。");
      } catch (error) {
        if (error?.name !== "AbortError") setExportSettingsMessage(error?.message || "选择目录失败", true);
      } finally {
        button.disabled = false;
      }
    });
    modal.querySelector('[data-role="clear-directory"]')?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      setExportSettingsMessage("");
      try {
        await clearPageDirectorySelection();
        await refreshExportSettingsModal();
        setExportSettingsMessage("已改用浏览器默认下载位置。");
      } catch (error) {
        setExportSettingsMessage(error?.message || "清除目录失败", true);
      } finally {
        button.disabled = false;
      }
    });
    modal.querySelector('[data-role="start-export"]')?.addEventListener("click", () => {
      closeExportSettingsModal();
      exportPost();
    });
    document.documentElement.appendChild(modal);
  }

  function setFloatingButtonBusy(isBusy) {
    const root = document.getElementById(`${EXT_ID}-root`);
    const btn = root?.querySelector('[data-role="export"]');
    const settingsButton = root?.querySelector('[data-role="settings"]');
    const label = root?.querySelector('.xs-exporter-label');
    if (!btn) return;
    btn.disabled = Boolean(isBusy);
    if (settingsButton) settingsButton.disabled = Boolean(isBusy);
    if (label) label.textContent = isBusy ? "导出中…" : "导出";
    root.classList.toggle("is-exporting", Boolean(isBusy));
  }

  function injectButton() {
    if (document.getElementById(`${EXT_ID}-root`)) return;

    const root = document.createElement("div");
    root.id = `${EXT_ID}-root`;
    root.className = "xs-exporter-root xs-exporter-floating";
    root.innerHTML = `
      <div class="xs-exporter-actions">
        <button type="button" class="xs-exporter-settings-btn" data-role="settings" title="帖子页导出设置" aria-label="帖子页导出设置">⚙</button>
        <button type="button" class="xs-exporter-btn" data-role="export" title="导出当前帖子" aria-label="导出当前帖子">
          <span class="xs-exporter-label">导出</span>
        </button>
      </div>
    `;

    root.querySelector('[data-role="settings"]')?.addEventListener("click", () => openExportSettingsModal());
    root.querySelector('[data-role="export"]')?.addEventListener("click", () => exportPost());
    document.documentElement.appendChild(root);
    applyFloatingButtonTheme();
    injectExportSettingsModal();
  }

  function start() {
    // v1.30：不再改写原帖页面中的投票状态 DOM。
    // 投票状态 badge 只在导出的 HTML 中渲染，避免干扰 Vue 的原始组件和投票贴打开流程。
    injectButton();
    refreshFloatingButtonTheme();
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === "sync" && changes.themeColor) applyFloatingButtonTheme(changes.themeColor.newValue);
      });
    }
    const refreshForColorScheme = () => applyFloatingButtonTheme();
    if (floatingButtonColorScheme?.addEventListener) floatingButtonColorScheme.addEventListener("change", refreshForColorScheme);
    else if (floatingButtonColorScheme?.addListener) floatingButtonColorScheme.addListener(refreshForColorScheme);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeExportSettingsModal();
    });
    const observer = new MutationObserver(() => {
      injectButton();
    });
    observer.observe(document.documentElement, { childList: true });
  }

  start();
})();
