"use strict";

importScripts("image-hosts.js");
importScripts("directory-store.js");
importScripts("exporter-core.js");

// 心声 Markdown 导出助手后台脚本：
// 1. 工具栏图标始终打开本地设置页；
// 2. 保存目录句柄留在扩展源 IndexedDB，由后台准备目标并写入导出文件；
// 3. 代替内容脚本获取心声内部图片字节并返回 Data URL。

const MarkdownExport = globalThis.XinshengMarkdownExport;
const DirectoryStore = globalThis.XinshengDirectoryStore;
const pendingExports = new Map();
let nextExportId = 0;
const EXPORT_TARGET_TTL_MS = 5 * 60 * 1000;

function inferImageMime(url, headerMime, bytes) {
  const header = String(headerMime || "").split(";")[0].trim().toLowerCase();
  if (header.startsWith("image/")) return header === "image/jpg" ? "image/jpeg" : header;

  if (bytes && bytes.length >= 12) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) return "image/webp";
    if (bytes[0] === 0x3c && bytes[1] === 0x73 && bytes[2] === 0x76 && bytes[3] === 0x67) return "image/svg+xml";
  }

  const clean = String(url || "").split("?")[0].split("#")[0].toLowerCase();
  if (clean.endsWith(".gif") || clean.includes(".gif@")) return "image/gif";
  if (clean.endsWith(".png") || clean.includes(".png@")) return "image/png";
  if (clean.endsWith(".webp") || clean.includes(".webp@")) return "image/webp";
  if (clean.endsWith(".svg") || clean.includes(".svg@")) return "image/svg+xml";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg") || clean.includes(".jpg@") || clean.includes(".jpeg@")) return "image/jpeg";
  if (clean.includes(".gif")) return "image/gif";
  if (clean.includes(".png")) return "image/png";
  if (clean.includes(".webp")) return "image/webp";
  if (clean.includes(".jpg") || clean.includes(".jpeg")) return "image/jpeg";
  return "image/png";
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let index = 0; index < bytes.length; index += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(index, index + chunkSize)));
  }
  return btoa(chunks.join(""));
}

function base64ToBytes(value) {
  if (typeof value !== "string") throw new TypeError("图片内容必须是 base64 字符串");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function decodeFileMap(value) {
  const decoded = {};
  if (!value || typeof value !== "object") return decoded;
  for (const [name, base64] of Object.entries(value)) decoded[name] = base64ToBytes(base64);
  return decoded;
}

function prunePendingExports() {
  const now = Date.now();
  for (const [exportId, entry] of pendingExports) {
    if (entry.expiresAt <= now) pendingExports.delete(exportId);
  }
}

async function readDirectoryForWrite() {
  const handle = await DirectoryStore.readDirectoryHandle();
  if (!handle) {
    throw Object.assign(new Error("尚未选择保存目录。请打开扩展设置页选择保存根目录。"), { code: "DIRECTORY_NOT_SELECTED" });
  }
  let permission = "prompt";
  try { permission = await handle.queryPermission({ mode: "readwrite" }); } catch (_) {}
  if (permission !== "granted") {
    throw Object.assign(new Error("保存目录需要重新授权。请打开扩展设置页，在“保存目录”中重新授权。"), { code: "DIRECTORY_PERMISSION_REQUIRED" });
  }
  return handle;
}

async function prepareExportTarget(message) {
  prunePendingExports();
  if (!MarkdownExport) throw new Error("Markdown 导出组件未加载");
  const handle = await readDirectoryForWrite();
  const target = await MarkdownExport.prepareMarkdownExportTarget(handle, {
    baseName: message?.baseName,
    directoryNames: message?.directoryNames,
  });
  const exportId = `xs-export-${Date.now()}-${++nextExportId}`;
  pendingExports.set(exportId, { target, expiresAt: Date.now() + EXPORT_TARGET_TTL_MS });
  return {
    exportId,
    mdFilename: target.mdFilename,
    postFolderName: target.postFolderName,
    directoryNames: target.directoryNames,
  };
}

async function writeExportFiles(message) {
  const exportId = String(message?.exportId || "");
  const entry = pendingExports.get(exportId);
  if (!entry) throw new Error("导出会话已失效，请重新点击下载按钮");
  pendingExports.delete(exportId);
  if (!entry.target?.mdDirectory) throw new Error("导出目标尚未准备好");
  return MarkdownExport.writeMarkdownExport(entry.target, {
    markdown: message?.markdown,
    mediaFiles: decodeFileMap(message?.mediaFiles),
    emojiFiles: decodeFileMap(message?.emojiFiles),
  });
}

async function fetchImageAsDataUrl({ url, pageUrl }) {
  if (!url || !/^https:\/\//i.test(url)) throw new Error("仅支持 HTTPS 图片链接");
  if (!globalThis.XinshengImageHosts?.isInternalImageUrl?.(url)) {
    throw Object.assign(new Error("外链图片不下载，保留原始链接"), { code: "EXTERNAL_IMAGE" });
  }
  const attempts = [
    { credentials: "include", cache: "force-cache" },
    { credentials: "include", cache: "reload" },
    { credentials: "omit", cache: "force-cache" },
    { credentials: "omit", cache: "reload" },
  ];
  let response = null;
  let lastError = null;
  for (const option of attempts) {
    try {
      const result = await fetch(url, {
        credentials: option.credentials,
        cache: option.cache,
        redirect: "follow",
        referrer: pageUrl || "https://xinsheng.huawei.com/",
        referrerPolicy: "strict-origin-when-cross-origin",
        headers: { "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8" },
      });
      if (!result.ok) throw new Error(`HTTP ${result.status}`);
      response = result;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!response) throw lastError || new Error("fetch failed");
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer.slice(0, 32));
  const contentType = inferImageMime(url, response.headers.get("content-type"), bytes);
  const base64 = arrayBufferToBase64(buffer);
  return { dataUrl: `data:${contentType};base64,${base64}`, mime: contentType, bytes: buffer.byteLength };
}

function errorResponse(error) {
  const response = { ok: false, error: error?.message || String(error), code: error?.code || "" };
  if (Array.isArray(error?.cleanupErrors) && error.cleanupErrors.length) {
    response.cleanupErrors = error.cleanupErrors.map((item) => item?.message || String(item));
  }
  return response;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "XS_OPEN_OPTIONS") {
    Promise.resolve(chrome.runtime.openOptionsPage())
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse(errorResponse(error)));
    return true;
  }
  if (message?.type === "XS_DIRECTORY_STATUS") {
    getDirectoryStatusPayload().then(sendResponse).catch((error) => sendResponse(errorResponse(error)));
    return true;
  }
  if (message?.type === "XS_PREPARE_EXPORT") {
    prepareExportTarget(message).then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse(errorResponse(error)));
    return true;
  }
  if (message?.type === "XS_WRITE_EXPORT") {
    writeExportFiles(message).then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse(errorResponse(error)));
    return true;
  }
  if (message?.type !== "XS_FETCH_IMAGE_AS_DATA_URL") return false;
  (async () => {
    try {
      const result = await fetchImageAsDataUrl({
        url: message.url,
        pageUrl: message.pageUrl || "https://xinsheng.huawei.com/",
      });
      sendResponse({ ok: true, dataUrl: result.dataUrl, mime: result.mime, bytes: result.bytes });
    } catch (error) {
      sendResponse(errorResponse(error));
    }
  })();
  return true;
});

async function getDirectoryStatusPayload() {
  const status = await DirectoryStore.getDirectoryStatus();
  return { ok: true, ...status };
}

// 工具栏图标始终打开本地设置页（options.html），不再打开任何页内保存目录对话框。
chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});
