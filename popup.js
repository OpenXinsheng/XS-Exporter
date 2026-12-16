const SETTINGS_SCHEMA_VERSION = 3;

const DEFAULTS = {
  themeColor: 'indigo',
  appearance: 'system',
  filenamePattern: '$title',
  exportVideo: true,
  exportMode: 'full',
  videoMaxSizeMB: 100,
  exportFormat: 'html',
  downloadAttachments: true,
};

const themeColor = document.getElementById('themeColor');
const appearance = document.getElementById('appearance');
const exportMode = document.getElementById('exportMode');
const exportVideo = document.getElementById('exportVideo');
const videoMaxSizeMB = document.getElementById('videoMaxSizeMB');
const exportFormat = document.getElementById('exportFormat');
const downloadAttachments = document.getElementById('downloadAttachments');
const fnInput = document.getElementById('filenamePattern');
const fnPreview = document.getElementById('fnPreview');
const statusEl = document.getElementById('status');
const directoryName = document.getElementById('directoryName');
const chooseDirectoryBtn = document.getElementById('chooseDirectory');
const clearDirectoryBtn = document.getElementById('clearDirectory');

function normalizeVideoMaxSizeMB(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULTS.videoMaxSizeMB;
  return Math.max(1, Math.min(4096, Math.round(number)));
}

function setStatus(text) {
  statusEl.textContent = text;
  clearTimeout(setStatus._t);
  setStatus._t = setTimeout(() => { statusEl.textContent = ''; }, 2600);
}

function updatePreview() {
  const pattern = fnInput.value || DEFAULTS.filenamePattern;
  const example = pattern
    .replace(/\$uuid/g, '1234567890123')
    .replace(/\$title/g, '帖子标题示例')
    .replace(/\$date/g, '2026-05-25')
    .replace(/\$time/g, '1430')
    .replace(/\$author/g, '张三');
  const suffix = exportFormat.value === 'markdown'
    ? '（Markdown离线版）.zip'
    : exportFormat.value === 'both'
      ? '.html + （Markdown离线版）.zip'
      : '.html';
  fnPreview.textContent = '预览：' + example + suffix;
}

function updateVideoLimitState() {
  videoMaxSizeMB.disabled = !exportVideo.checked;
}

chrome.storage.sync.get({ ...DEFAULTS, settingsSchemaVersion: 0 }, (items) => {
  const cfg = { ...DEFAULTS, ...(items || {}) };
  if (Number(cfg.settingsSchemaVersion || 0) < SETTINGS_SCHEMA_VERSION) {
    if (Number(cfg.videoMaxSizeMB) === 300) cfg.videoMaxSizeMB = 100;
    cfg.settingsSchemaVersion = SETTINGS_SCHEMA_VERSION;
    chrome.storage.sync.set({
      videoMaxSizeMB: normalizeVideoMaxSizeMB(cfg.videoMaxSizeMB),
      settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
    });
  }
  themeColor.value = cfg.themeColor;
  appearance.value = cfg.appearance;
  exportMode.value = cfg.exportMode === 'compact' ? 'compact' : 'full';
  exportFormat.value = ['html', 'markdown', 'both'].includes(cfg.exportFormat) ? cfg.exportFormat : DEFAULTS.exportFormat;
  downloadAttachments.checked = cfg.downloadAttachments !== false;
  exportVideo.checked = cfg.exportVideo !== false;
  videoMaxSizeMB.value = String(normalizeVideoMaxSizeMB(cfg.videoMaxSizeMB));
  fnInput.value = cfg.filenamePattern || DEFAULTS.filenamePattern;
  updateVideoLimitState();
  updatePreview();
});

async function refreshDirectoryState() {
  try {
    const items = await chrome.storage.local.get({ useSelectedDirectory: false, selectedDirectoryName: '', directoryStorageMode: '' });
    directoryName.textContent = items.useSelectedDirectory
      ? items.directoryStorageMode === 'page'
        ? `固定目录：${items.selectedDirectoryName || '已选择目录'}（在帖子页管理）`
        : `旧版固定目录需在帖子页重新选择：${items.selectedDirectoryName || '已选择目录'}`
      : '浏览器默认下载位置（可在帖子页修改）';
    chooseDirectoryBtn.textContent = '请在帖子页右下角 ⚙ 设置';
    clearDirectoryBtn.hidden = true;
  } catch (error) {
    directoryName.textContent = '目录状态读取失败';
    setStatus(error?.message || '目录状态读取失败');
  }
}

chooseDirectoryBtn.addEventListener('click', async () => {
  setStatus('请回到心声帖子页，点击右下角齿轮设置保存位置');
});

clearDirectoryBtn.addEventListener('click', async () => {
  setStatus('请在帖子页导出设置中切换保存位置');
});

refreshDirectoryState();

function save() {
  const maxSizeMB = normalizeVideoMaxSizeMB(videoMaxSizeMB.value);
  videoMaxSizeMB.value = String(maxSizeMB);
  chrome.storage.sync.set({
    themeColor: themeColor.value,
    appearance: appearance.value,
    exportMode: exportMode.value === 'compact' ? 'compact' : 'full',
    exportFormat: ['html', 'markdown', 'both'].includes(exportFormat.value) ? exportFormat.value : DEFAULTS.exportFormat,
    downloadAttachments: downloadAttachments.checked,
    filenamePattern: fnInput.value || DEFAULTS.filenamePattern,
    exportVideo: exportVideo.checked,
    videoMaxSizeMB: maxSizeMB,
    settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
  }, () => {
    if (chrome.runtime.lastError) setStatus('保存失败');
    else setStatus('已保存');
  });
  updateVideoLimitState();
  updatePreview();
}

themeColor.addEventListener('change', save);
appearance.addEventListener('change', save);
exportMode.addEventListener('change', save);
exportFormat.addEventListener('change', save);
downloadAttachments.addEventListener('change', save);
exportVideo.addEventListener('change', save);
videoMaxSizeMB.addEventListener('change', save);
fnInput.addEventListener('input', save);

// 点击 badge 插入变量
document.querySelectorAll('.fn-badge').forEach((badge) => {
  badge.addEventListener('click', () => {
    const v = badge.dataset.var;
    const start = fnInput.selectionStart;
    const end = fnInput.selectionEnd;
    const val = fnInput.value;
    fnInput.value = val.slice(0, start) + v + val.slice(end);
    fnInput.selectionStart = fnInput.selectionEnd = start + v.length;
    fnInput.focus();
    save();
  });
});
