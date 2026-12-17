(() => {
  "use strict";

  const core = globalThis.XinshengMarkdownExport;
  const DirectoryStore = globalThis.XinshengDirectoryStore;
  const DEFAULT_NAMES = core?.DEFAULT_DIRECTORY_NAMES || Object.freeze({ md: "md", pic: "pic", emoji: "emoji" });
  const SETTINGS_SCHEMA_VERSION = 6;
  const FEEDBACK_URL = "https://openxinsheng.com/t/topic/2300";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const escapeHtml = (value) => String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const patternInput = $('[data-role="filename-pattern"]');
  const filenamePreview = $('[data-role="filename-preview"]');
  const outputTree = $('[data-role="output-tree"]');
  const namesError = $('[data-role="directory-names-error"]');
  const saveState = $("#save-state");
  const saveText = $('[data-role="save-text"]');
  const toast = $('[data-role="toast"]');
  const directoryName = $('[data-role="directory-name"]');
  const directoryDetail = $('[data-role="directory-detail"]');
  const directoryMessage = $('[data-role="directory-message"]');
  const openDirectoryButton = $("#open-directory");
  const directoryButtonLabel = $('[data-role="directory-button-label"]');
  const formatOptions = $('[data-role="format-options"]');
  const pageCommentEnhance = $('[data-role="page-comment-enhance"]');

  let lastValidNames = { ...DEFAULT_NAMES };
  let saveTimer = 0;
  let toastTimer = 0;

  function setSaveState(state, text) {
    if (!saveState) return;
    saveState.dataset.state = state;
    if (saveText) saveText.textContent = text;
  }

  function showToast(text, ms = 3400) {
    if (!toast || !text) return;
    if (toastTimer) window.clearTimeout(toastTimer);
    toast.textContent = text;
    toast.hidden = false;
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, ms);
  }

  function setDirectoryMessage(text = "", isError = false) {
    if (!directoryMessage) return;
    directoryMessage.textContent = text;
    directoryMessage.classList.toggle("is-error", Boolean(isError));
  }

  function readDirectoryNames() {
    const names = {};
    for (const key of ["md", "pic", "emoji"]) names[key] = $(`[data-dir-key="${key}"]`)?.value ?? "";
    return names;
  }

  function validateDirectoryNames() {
    try {
      const names = core.normalizeDirectoryNames(readDirectoryNames());
      lastValidNames = names;
      if (namesError) { namesError.hidden = true; namesError.textContent = ""; }
      return names;
    } catch (error) {
      if (namesError) {
        namesError.hidden = false;
        namesError.textContent = error?.message || "目录名不合法";
      }
      return null;
    }
  }

  function renderFilenameExample(pattern) {
    const template = String(pattern || "").trim() || "$title";
    return template
      .replace(/\$uuid/g, "1234567890123")
      .replace(/\$title/g, "帖子标题示例")
      .replace(/\$date/g, "2026-12-17")
      .replace(/\$time/g, "1430")
      .replace(/\$author/g, "张三") || "心声帖子";
  }

  function renderPreview(names = lastValidNames) {
    let example = renderFilenameExample(patternInput?.value || "$title");
    try { example = core.sanitizeMarkdownBaseName(example); } catch (_) {}
    if (filenamePreview) filenamePreview.textContent = `${names.md}/${example}.md`;

    if (outputTree) {
      const md = escapeHtml(names.md);
      const pic = escapeHtml(names.pic);
      const emoji = escapeHtml(names.emoji);
      outputTree.innerHTML = [
        "&lt;保存根目录&gt;/",
        `├─ <b>${md}/</b>                        Markdown 文件`,
        "│  └─ 帖子标题.md",
        `├─ <b>${emoji}/</b>                       仅存在表情时创建（跨帖子复用）`,
        "│  └─ emoji-&lt;内容指纹&gt;.gif",
        `└─ <b>${pic}/</b>                       仅存在心声图片时创建`,
        "   └─ 时间戳_随机ID/         每个帖子独立子目录",
        "      ├─ 001.jpg            心声图片、视频封面",
        "      └─ 002.png",
      ].join("\n");
    }
  }

  function renderFormatOptions() {
    if (!formatOptions || !Array.isArray(core?.COMMENT_STYLES)) return;
    formatOptions.innerHTML = core.COMMENT_STYLES.map((style) => `
      <label class="format-card">
        <input type="radio" name="comment-style" value="${escapeHtml(style.id)}">
        <span class="format-radio" aria-hidden="true"></span>
        <span class="format-copy">
          <strong><span class="format-index">${escapeHtml(style.index)}</span>${escapeHtml(style.label)}</strong>
        </span>
      </label>`).join("");
    for (const radio of $$('input[name="comment-style"]', formatOptions)) {
      radio.addEventListener("change", () => {
        if (radio.checked) scheduleSave(0);
      });
    }
  }

  function applySettingsToForm(items) {
    let names = { ...DEFAULT_NAMES };
    try { names = core.normalizeDirectoryNames(items?.directoryNames || {}); } catch (_) { names = { ...DEFAULT_NAMES }; }
    lastValidNames = names;
    if (patternInput) patternInput.value = typeof items?.filenamePattern === "string" && items.filenamePattern.trim()
      ? items.filenamePattern
      : "$title";
    for (const key of ["md", "pic", "emoji"]) {
      const input = $(`[data-dir-key="${key}"]`);
      if (input) input.value = names[key];
    }
    const commentStyle = core?.normalizeCommentStyle
      ? core.normalizeCommentStyle(items?.commentStyle)
      : "ordered";
    for (const radio of $$('input[name="comment-style"]')) radio.checked = radio.value === commentStyle;
    if (pageCommentEnhance) pageCommentEnhance.checked = items?.pageCommentEnhance === true;
    if (namesError) { namesError.hidden = true; namesError.textContent = ""; }
    renderPreview(names);
  }

  function loadSettings() {
    return new Promise((resolve) => {
      if (!chrome?.storage?.sync) {
        applySettingsToForm({ filenamePattern: "$title", directoryNames: { ...DEFAULT_NAMES } });
        setSaveState("error", "无法读取浏览器设置");
        resolve();
        return;
      }
      chrome.storage.sync.get({
        filenamePattern: "$title",
        directoryNames: { ...DEFAULT_NAMES },
        commentStyle: "ordered",
        pageCommentEnhance: false,
        settingsSchemaVersion: 0,
      }, (items) => {
        if (chrome.runtime?.lastError) {
          applySettingsToForm({ filenamePattern: "$title", directoryNames: { ...DEFAULT_NAMES } });
          setSaveState("error", "读取设置失败");
          resolve();
          return;
        }
        applySettingsToForm(items || {});
        setSaveState("saved", "设置已载入");
        resolve();
      });
    });
  }

  function persistSettings({ silent = false } = {}) {
    const names = validateDirectoryNames();
    if (!names) {
      setSaveState("error", "目录名有误，尚未保存");
      return false;
    }
    if (!chrome?.storage?.sync) {
      setSaveState("error", "当前环境无法保存设置");
      return false;
    }
    const filenamePattern = String(patternInput?.value || "").trim() || "$title";
    const checkedStyle = $('input[name="comment-style"]:checked');
    const commentStyle = core?.normalizeCommentStyle
      ? core.normalizeCommentStyle(checkedStyle?.value)
      : "ordered";
    setSaveState("saving", "正在保存…");
    chrome.storage.sync.set({
      filenamePattern,
      directoryNames: names,
      commentStyle,
      pageCommentEnhance: Boolean(pageCommentEnhance?.checked),
      settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
    }, () => {
      if (chrome.runtime?.lastError) {
        setSaveState("error", "保存失败");
        if (!silent) showToast(`保存失败：${chrome.runtime.lastError.message || "未知错误"}`);
      } else {
        setSaveState("saved", "已保存");
      }
    });
    return true;
  }

  function scheduleSave(delay = 260) {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      persistSettings();
    }, delay);
  }

  async function chooseDirectoryWithPicker() {
    if (!("showDirectoryPicker" in window)) throw new Error("当前浏览器不支持选择固定目录，请使用新版 Edge 或 Chrome");
    const previous = await DirectoryStore.readDirectoryHandle().catch(() => null);
    const handle = await window.showDirectoryPicker({
      id: "xinsheng-export-directory",
      mode: "readwrite",
      startIn: previous || "downloads",
    });
    let permission = await handle.queryPermission({ mode: "readwrite" }).catch(() => "prompt");
    if (permission !== "granted") {
      permission = await handle.requestPermission({ mode: "readwrite" }).catch(() => "denied");
    }
    if (permission !== "granted") throw new Error("未获得目录写入权限，请重新选择并允许写入");
    await DirectoryStore.writeDirectoryHandle(handle);
    return { name: handle.name || "", permission };
  }

  async function loadDirectoryStatus() {
    if (!DirectoryStore) {
      if (directoryName) directoryName.textContent = "目录组件未加载";
      if (directoryDetail) directoryDetail.textContent = "请重新加载扩展后再打开设置页。";
      return null;
    }
    try {
      const status = await DirectoryStore.getDirectoryStatus();
      if (directoryName) directoryName.textContent = status.selected ? (status.name || "已选择保存目录") : "尚未选择保存根目录";
      if (directoryDetail) {
        if (!status.selected) {
          directoryDetail.textContent = "点击“选择保存根目录”，用浏览器的目录选择器指定一个本地目录并允许写入。目录句柄保存在扩展自己的 IndexedDB 中。";
        } else if (status.permission === "granted") {
          directoryDetail.textContent = "已获得写入权限。Markdown、表情和帖子图片会写入这个根目录；所有心声帖子共用。推荐直接把它作为 Obsidian 库打开。";
        } else {
          directoryDetail.textContent = "目录写入权限需要重新授权。点击“重新选择保存目录”，选择原来的目录并允许写入；未授权前不会导出。";
        }
        directoryDetail.classList.toggle("is-muted", !status.selected);
        directoryDetail.classList.toggle("is-error", status.selected && status.permission !== "granted");
      }
      if (directoryButtonLabel) {
        directoryButtonLabel.textContent = !status.selected
          ? "选择保存根目录"
          : status.permission === "granted" ? "更换保存根目录" : "重新选择保存目录";
      }
      return status;
    } catch (error) {
      if (directoryName) directoryName.textContent = "目录状态读取失败";
      if (directoryDetail) directoryDetail.textContent = error?.message || "无法读取保存目录配置";
      return null;
    }
  }

  patternInput?.addEventListener("input", () => {
    renderPreview();
    scheduleSave();
  });
  patternInput?.addEventListener("change", () => {
    const value = String(patternInput.value || "").trim() || "$title";
    if (patternInput.value !== value) patternInput.value = value;
    renderPreview();
    scheduleSave(0);
  });
  patternInput?.addEventListener("blur", () => {
    const value = String(patternInput.value || "").trim() || "$title";
    if (patternInput.value !== value) patternInput.value = value;
    renderPreview();
    scheduleSave(0);
  });

  for (const chip of $$("[data-var]")) {
    chip.addEventListener("click", () => {
      if (!patternInput) return;
      const variable = chip.dataset.var || "";
      const start = patternInput.selectionStart ?? patternInput.value.length;
      const end = patternInput.selectionEnd ?? patternInput.value.length;
      patternInput.value = patternInput.value.slice(0, start) + variable + patternInput.value.slice(end);
      patternInput.selectionStart = patternInput.selectionEnd = start + variable.length;
      patternInput.focus();
      renderPreview();
      scheduleSave();
    });
  }

  for (const input of $$("[data-dir-key]")) {
    input.addEventListener("input", () => {
      const names = validateDirectoryNames();
      if (!names) {
        setSaveState("error", "目录名有误，尚未保存");
        return;
      }
      renderPreview(names);
      scheduleSave();
    });
    input.addEventListener("blur", () => {
      const key = input.dataset.dirKey;
      const names = validateDirectoryNames();
      if (names) {
        input.value = names[key];
        renderPreview(names);
        scheduleSave(0);
      }
    });
  }

  pageCommentEnhance?.addEventListener("change", () => { scheduleSave(0); });

  $('[data-role="reset-directory-names"]')?.addEventListener("click", () => {
    for (const key of ["md", "pic", "emoji"]) {
      const input = $(`[data-dir-key="${key}"]`);
      if (input) input.value = DEFAULT_NAMES[key];
    }
    lastValidNames = { ...DEFAULT_NAMES };
    validateDirectoryNames();
    renderPreview(lastValidNames);
    scheduleSave(0);
  });

  openDirectoryButton?.addEventListener("click", async () => {
    setDirectoryMessage("请在弹出的窗口中选择目录并允许写入…");
    openDirectoryButton.disabled = true;
    try {
      const result = await chooseDirectoryWithPicker();
      await loadDirectoryStatus();
      setDirectoryMessage(`保存目录已更新：${result.name || "本地目录"}。`);
    } catch (error) {
      if (error?.name !== "AbortError") setDirectoryMessage(error?.message || "选择目录失败", true);
      else setDirectoryMessage("");
    } finally {
      openDirectoryButton.disabled = false;
    }
  });

  chrome?.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName === "sync" && (changes.filenamePattern || changes.directoryNames || changes.commentStyle || changes.pageCommentEnhance)
      && !document.activeElement?.matches?.("input, textarea")) {
      chrome.storage.sync.get({
        filenamePattern: "$title",
        directoryNames: { ...DEFAULT_NAMES },
        commentStyle: "ordered",
        pageCommentEnhance: false,
      }, (items) => {
        if (!chrome.runtime?.lastError) applySettingsToForm(items);
      });
    }
  });

  window.addEventListener("beforeunload", () => {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
      persistSettings({ silent: true });
    }
  });

  try {
    const version = chrome.runtime.getManifest().version;
    const versionLabel = $("#version-label");
    if (versionLabel) versionLabel.textContent = `v${version}`;
    document.title = `设置 · 心声 Markdown 导出助手 v${version}`;
  } catch (_) {}

  const feedback = $("[data-role='feedback-link']");
  if (feedback) feedback.href = FEEDBACK_URL;

  renderFormatOptions();
  void loadSettings().then(() => loadDirectoryStatus());
  if (core) renderPreview();
})();
