"use strict";

const SETTINGS_SCHEMA_VERSION = 4;

const DEFAULTS = Object.freeze({
  themeColor: "indigo",
  exportMode: "full",
  filenamePattern: "$title",
  exportFormat: "markdown",
  exportVideo: false,
  downloadAttachments: false,
});

const THEME_COLORS = new Set(["indigo", "sky", "teal", "rose", "peach", "gold", "cherry", "slate"]);

const exportMode = document.getElementById("exportMode");
const themeColor = document.getElementById("themeColor");
const fnInput = document.getElementById("filenamePattern");
const fnPreview = document.getElementById("fnPreview");
const statusEl = document.getElementById("status");
const directoryName = document.getElementById("directoryName");

let saveTimer = 0;
let statusTimer = 0;

function setStatus(text) {
  statusEl.textContent = text;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => { statusEl.textContent = ""; }, 2200);
}

function updatePreview() {
  const pattern = fnInput.value || DEFAULTS.filenamePattern;
  const example = pattern
    .replace(/\$uuid/g, "1234567890123")
    .replace(/\$title/g, "帖子标题示例")
    .replace(/\$date/g, "2026-12-16")
    .replace(/\$time/g, "1430")
    .replace(/\$author/g, "张三");
  fnPreview.textContent = `预览：md/${example || "心声帖子"}.md`;
}

function refreshDirectoryState() {
  chrome.storage.local.get({ useSelectedDirectory: false, selectedDirectoryName: "", directoryStorageMode: "" }, (items) => {
    if (chrome.runtime.lastError) {
      directoryName.textContent = "目录状态读取失败";
      directoryName.classList.add("is-warning");
      return;
    }
    const hasDirectory = Boolean(items.useSelectedDirectory && items.selectedDirectoryName);
    if (hasDirectory) {
      directoryName.textContent = `当前根目录：${items.selectedDirectoryName}（在帖子页右下角 ⚙ 中更换）`;
      directoryName.classList.remove("is-warning");
    } else {
      directoryName.textContent = items.useSelectedDirectory
        ? "旧版目录需要重新选择：请打开帖子页，点击右下角 ⚙ 重新设置根目录。"
        : "尚未选择根目录：请打开帖子页，点击右下角 ⚙ 完成设置。";
      directoryName.classList.add("is-warning");
    }
  });
}

function loadSettings() {
  chrome.storage.sync.get({ ...DEFAULTS, settingsSchemaVersion: 0 }, (items) => {
    const cfg = { ...DEFAULTS, ...(items || {}) };
    if (Number(cfg.settingsSchemaVersion || 0) < SETTINGS_SCHEMA_VERSION) {
      // 升级时统一改为 Markdown-only；保留主题色、导出模式、文件名模板。
      cfg.exportFormat = "markdown";
      cfg.exportVideo = false;
      cfg.downloadAttachments = false;
      cfg.settingsSchemaVersion = SETTINGS_SCHEMA_VERSION;
      chrome.storage.sync.set({
        exportFormat: "markdown",
        exportVideo: false,
        downloadAttachments: false,
        settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
      }, () => void chrome.runtime.lastError);
    }
    themeColor.value = THEME_COLORS.has(cfg.themeColor) ? cfg.themeColor : DEFAULTS.themeColor;
    exportMode.value = cfg.exportMode === "compact" ? "compact" : "full";
    fnInput.value = cfg.filenamePattern || DEFAULTS.filenamePattern;
    updatePreview();
  });
}

function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  chrome.storage.sync.set({
    themeColor: THEME_COLORS.has(themeColor.value) ? themeColor.value : DEFAULTS.themeColor,
    exportMode: exportMode.value === "compact" ? "compact" : "full",
    filenamePattern: fnInput.value || DEFAULTS.filenamePattern,
    exportFormat: "markdown",
    exportVideo: false,
    downloadAttachments: false,
    settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
  }, () => {
    if (chrome.runtime.lastError) setStatus(`保存失败：${chrome.runtime.lastError.message || "未知错误"}`);
    else setStatus("已保存");
  });
  updatePreview();
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 280);
}

themeColor.addEventListener("change", saveSettings);
exportMode.addEventListener("change", saveSettings);
fnInput.addEventListener("input", () => {
  updatePreview();
  scheduleSave();
});
fnInput.addEventListener("change", saveSettings);

document.querySelectorAll(".fn-badge").forEach((badge) => {
  badge.addEventListener("click", () => {
    const variable = badge.dataset.var || "";
    const start = fnInput.selectionStart ?? fnInput.value.length;
    const end = fnInput.selectionEnd ?? fnInput.value.length;
    const value = fnInput.value;
    fnInput.value = value.slice(0, start) + variable + value.slice(end);
    fnInput.selectionStart = fnInput.selectionEnd = start + variable.length;
    fnInput.focus();
    updatePreview();
    saveSettings();
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && (changes.useSelectedDirectory || changes.selectedDirectoryName || changes.directoryStorageMode)) {
    refreshDirectoryState();
  }
});

refreshDirectoryState();
loadSettings();
