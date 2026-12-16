"use strict";

// 心声 Markdown 导出助手 v3 后台脚本：
// 1. 接收工具栏扩展图标的点击，让当前帖子页打开完整设置面板；
// 2. 代替内容脚本获取跨域图片字节并返回 Data URL（内容脚本随后写入固定目录，不再内嵌进 Markdown）。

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

async function fetchImageAsDataUrl({ url, pageUrl }) {
  if (!url || !/^https:\/\//i.test(url)) throw new Error("仅支持 HTTPS 图片链接");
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
  return { ok: false, error: error?.message || String(error), code: error?.code || "" };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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

// 工具栏图标不再弹出 popup：点击后通知当前心声帖子页的内容脚本打开页内完整设置面板。
chrome.action.onClicked.addListener((clickedTab) => {
  (async () => {
    try {
      let tab = clickedTab;
      if (!tab?.id) {
        const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tab = tabs && tabs[0];
      }
      if (!tab?.id) return;
      await chrome.tabs.sendMessage(tab.id, { type: "XS_OPEN_SETTINGS" });
    } catch (_) {
      // 当前标签不是已注入扩展的心声帖子详情页时，图标点击不产生任何副作用。
    }
  })();
});
