importScripts("vendor/fflate.min.js");

"use strict";

const DIRECTORY_DB_NAME = "xinsheng-exporter";
const DIRECTORY_DB_VERSION = 1;
const DIRECTORY_STORE = "handles";
const DIRECTORY_KEY = "exportDirectory";
const XINSHENG_ORIGIN = "https://xinsheng.huawei.com";
const fileWriteSessions = new Map();

function openDirectoryDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DIRECTORY_DB_NAME, DIRECTORY_DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DIRECTORY_STORE)) request.result.createObjectStore(DIRECTORY_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("无法打开目录配置"));
  });
}

async function getDirectoryHandle() {
  const db = await openDirectoryDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(DIRECTORY_STORE, "readonly").objectStore(DIRECTORY_STORE).get(DIRECTORY_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("无法读取目录配置"));
    });
  } finally {
    db.close();
  }
}

async function requireWritableDirectory() {
  const handle = await getDirectoryHandle();
  if (!handle) {
    const error = new Error("尚未选择固定保存目录");
    error.code = "DIRECTORY_NOT_SELECTED";
    throw error;
  }
  const permission = await handle.queryPermission({ mode: "readwrite" });
  if (permission !== "granted") {
    const error = new Error(`目录“${handle.name || "已选择目录"}”需要在插件设置中重新授权`);
    error.code = "DIRECTORY_PERMISSION_REQUIRED";
    throw error;
  }
  return handle;
}

function sanitizeOutputFilename(name, fallback = "心声导出文件") {
  const cleaned = String(name || fallback)
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/[. ]+$/g, "")
    .trim();
  const value = cleaned || fallback;
  if (value.length <= 180) return value;
  const dot = value.lastIndexOf(".");
  const extension = dot > 0 && value.length - dot <= 20 ? value.slice(dot) : "";
  return `${value.slice(0, 180 - extension.length)}${extension}`;
}

async function resolveUniqueFilename(directory, filename) {
  const safe = sanitizeOutputFilename(filename);
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  for (let index = 1; index < 10000; index++) {
    const candidate = index === 1 ? safe : `${stem} (${index})${ext}`;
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

function base64ToBytes(base64) {
  const binary = atob(String(base64 || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function writeBytesToSelectedDirectory(filename, bytes) {
  const directory = await requireWritableDirectory();
  const uniqueName = await resolveUniqueFilename(directory, filename);
  const fileHandle = await directory.getFileHandle(uniqueName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch (_) {}
    throw error;
  }
  return { filename: fileHandle.name, directoryName: directory.name || "" };
}

function chromeDownload(options) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(options, (downloadId) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(downloadId);
    });
  });
}

function isAllowedAttachmentUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && (url.hostname === "huawei.com" || url.hostname.endsWith(".huawei.com"));
  } catch (_) {
    return false;
  }
}

function normalizeAttachmentId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return "";
  const text = String(value || "").trim();
  if (!text) return "";
  const embedded = text.match(/(?:[?&]attachmentId=|\/attachment\/)(\d{1,32})(?:[/?&#]|$)/i);
  const candidate = embedded?.[1] || text;
  return /^\d{1,32}$/.test(candidate) ? candidate : "";
}

function attachmentIdFromUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ""), XINSHENG_ORIGIN);
    const queryId = normalizeAttachmentId(url.searchParams.get("attachmentId") || "");
    if (queryId) return queryId;
    const pathMatch = url.pathname.match(/\/attachment\/([^/?#]+)\/download(?:\/|$)/i);
    return normalizeAttachmentId(pathMatch?.[1] || "");
  } catch (_) {
    return "";
  }
}

function attachmentCheckUrl(attachmentId) {
  const id = normalizeAttachmentId(attachmentId);
  return id ? `${XINSHENG_ORIGIN}/xsapi/user/v1/attachment/download/check?attachmentId=${encodeURIComponent(id)}` : "";
}

function attachmentMediaUrl(attachmentId) {
  const id = normalizeAttachmentId(attachmentId);
  return id ? `${XINSHENG_ORIGIN}/xsmedia/user/attachment/${encodeURIComponent(id)}/download` : "";
}

function hasInvalidAttachmentEndpointId(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ""), XINSHENG_ORIGIN);
    const isCheck = /\/xsapi\/user\/v1\/attachment\/download\/check\/?$/i.test(url.pathname);
    const isMedia = /\/xsmedia\/user\/attachment\/[^/?#]+\/download\/?$/i.test(url.pathname);
    return (isCheck || isMedia) && !attachmentIdFromUrl(url.href);
  } catch (_) {
    return false;
  }
}

function sanitizeAttachmentRequestHeaders(rawHeaders, accept) {
  const output = {
    Accept: accept || "application/octet-stream,application/pdf,application/zip,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
    "X-Requested-With": "XMLHttpRequest",
  };
  const forbidden = /^(?:cookie|host|origin|referer|user-agent|content-length|connection|accept-encoding|sec-|proxy-)/i;
  for (const [name, rawValue] of Object.entries(rawHeaders || {})) {
    const key = String(name || "").trim();
    const value = String(rawValue || "").trim();
    if (!key || !value || forbidden.test(key) || value.length > 8192) continue;
    if (/^(?:accept|accept-language|cache-control|pragma|content-type|authorization|x-requested-with|xs-xsrf-token|x-[a-z0-9-]+)$/i.test(key)) {
      output[key] = value;
    }
  }
  output.Accept = accept || output.Accept;
  return output;
}

function attachmentFetchOptions(attachment, accept, credentials = "include") {
  const pageUrl = isAllowedAttachmentUrl(attachment?.pageUrl) ? attachment.pageUrl : `${XINSHENG_ORIGIN}/`;
  return {
    method: "GET",
    credentials,
    cache: "no-store",
    redirect: "follow",
    referrer: pageUrl,
    referrerPolicy: "strict-origin-when-cross-origin",
    headers: sanitizeAttachmentRequestHeaders(attachment?.requestHeaders, accept),
  };
}

function decodeAttachmentFilename(value) {
  const raw = String(value || "").trim().replace(/^"|"$/g, "").replace(/\\(["\\])/g, "$1");
  if (!raw) return "";
  try { return decodeURIComponent(raw).trim(); } catch (_) { return raw; }
}

function parseContentDispositionFilename(value) {
  const text = String(value || "");
  const utf8 = text.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8) return decodeAttachmentFilename(utf8[1]);
  const normal = text.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  return decodeAttachmentFilename(normal?.[1] || normal?.[2]);
}

function findDownloadUrlInPayload(payload) {
  const urls = [];
  const seen = new WeakSet();
  const visit = (value, context = "root", depth = 0) => {
    if (value == null || depth > 8) return;
    if (typeof value === "string") {
      const matches = value.match(/https?:\/\/[^\s"'<>]+/g) || (/^\s*\//.test(value) ? [value.trim()] : []);
      for (const match of matches) {
        try {
          const url = new URL(match.replace(/\\u0026/g, "&").replace(/&amp;/g, "&"), XINSHENG_ORIGIN).href;
          urls.push({ url, context });
        } catch (_) {}
      }
      return;
    }
    if (typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) return void value.slice(0, 2000).forEach((item) => visit(item, context, depth + 1));
    for (const [key, child] of Object.entries(value)) visit(child, `${context}.${key}`, depth + 1);
  };
  visit(payload);
  return urls
    .filter((item) => isAllowedAttachmentUrl(item.url))
    .map((item) => ({
      ...item,
      score: (/\/xsmedia\/user\/attachment\/[^/]+\/download(?:[/?#]|$)/i.test(item.url) ? 100 : /\/download\//i.test(item.url) ? 50 : 0) +
        (/attach|file|download/i.test(item.context) ? 25 : 0) - (/\/check(?:[/?#]|$)/i.test(item.url) ? 80 : 0),
    }))
    .sort((a, b) => b.score - a.score)[0]?.url || "";
}

function attachmentCheckError(payload) {
  if (!payload || typeof payload !== "object") return "";
  const message = String(payload.message || payload.msg || payload.errorMessage || "").trim();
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

function attachmentPayloadSummary(payload) {
  if (!payload || typeof payload !== "object") return "";
  const values = [];
  for (const key of ["status", "code", "success"]) {
    if (payload[key] != null && payload[key] !== "") values.push(`${key}=${String(payload[key]).slice(0, 80)}`);
  }
  const message = String(payload.message || payload.msg || payload.errorMessage || payload.error?.message || "").trim().replace(/\s+/g, " ");
  if (message) values.push(`message=${message.slice(0, 240)}`);
  return values.join("，");
}

function attachmentAuthSummary(headers) {
  const entries = Object.entries(headers || {});
  const names = entries.map(([name]) => String(name).toLowerCase());
  const reusable = names.filter((name) => /auth|token|session|tenant|site|^x-/i.test(name) && name !== "x-requested-with");
  return `xs-xsrf-token=${names.includes("xs-xsrf-token") ? "有" : "无"}，authorization=${names.includes("authorization") ? "有" : "无"}，认证相关头=${reusable.length ? reusable.join(",") : "无"}`;
}

function maskedAttachmentId(value) {
  const raw = String(value || "").trim();
  const id = normalizeAttachmentId(raw);
  if (!raw) return "缺失";
  if (!id) return `无效（${raw.length}位非数字）`;
  return id.length <= 8 ? id : `${id.slice(0, 4)}…${id.slice(-4)}`;
}

function attachmentResponseEndpoint(response, fallbackUrl) {
  try {
    const url = new URL(response?.url || fallbackUrl, XINSHENG_ORIGIN);
    if (/\/xsapi\/user\/v1\/attachment\/download\/check\/?$/i.test(url.pathname)) {
      return `${url.origin}${url.pathname}?attachmentId=${maskedAttachmentId(url.searchParams.get("attachmentId"))}`;
    }
    const media = url.pathname.match(/^(\/xsmedia\/user\/attachment\/)([^/?#]+)(\/download\/?)$/i);
    if (media) return `${url.origin}${media[1]}${maskedAttachmentId(decodeURIComponent(media[2]))}${media[3]}`;
    return `${url.origin}${url.pathname}`;
  } catch (_) {
    return String(fallbackUrl || "").slice(0, 300);
  }
}

function detailedBackgroundAttachmentError(stage, url, response, message, headers, payload = null) {
  const business = attachmentPayloadSummary(payload);
  const contentType = String(response?.headers?.get?.("content-type") || "未知").trim();
  const detail = [response ? `HTTP ${response.status}${response.redirected ? "，发生重定向" : ""}` : "未收到 HTTP 响应", business,
    `Content-Type=${contentType}`, attachmentAuthSummary(headers)].filter(Boolean).join("；");
  const error = new Error(`${stage}：${message || "请求失败"}（${detail}）`);
  error.code = /认证|登录|unauth|forbidden|401|403/i.test(`${message} ${business} ${response?.status || ""}`) ? "ATTACHMENT_AUTH_FAILED" : "ATTACHMENT_REQUEST_FAILED";
  error.diagnostic = `[BACKGROUND/${stage}] GET ${attachmentResponseEndpoint(response, url)}；${detail}`;
  return error;
}

async function checkAttachmentAccess(attachment, attachmentId) {
  const url = attachmentCheckUrl(attachmentId);
  const options = attachmentFetchOptions(attachment, "application/json, text/plain, */*", "include");
  let response;
  try {
    response = await fetch(url, options);
  } catch (cause) {
    throw detailedBackgroundAttachmentError("校验接口", url, null, cause?.message || "网络请求失败", options.headers);
  }
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  const body = await response.text();
  let payload = null;
  try { payload = body.trim() ? JSON.parse(body) : null; } catch (_) {}
  const error = attachmentCheckError(payload);
  if (!response.ok || error) throw detailedBackgroundAttachmentError("校验接口", url, response, error || `HTTP ${response.status}`, options.headers, payload);
  if (contentType.includes("text/html") || /^\s*<!doctype\s+html|^\s*<html/i.test(body)) {
    throw detailedBackgroundAttachmentError("校验接口", url, response, "返回了登录页或拦截页", options.headers, payload);
  }
  if (!body.trim() || !payload) return "";
  return findDownloadUrlInPayload(payload);
}

async function fetchAttachmentUrl(attachment, url, depth = 0) {
  if (!isAllowedAttachmentUrl(url)) throw new Error("附件下载地址不在允许的华为域名内");
  if (hasInvalidAttachmentEndpointId(url)) throw new Error("文件接口：已拒绝把非数字 fileId 当作 attachmentId");
  const options = attachmentFetchOptions(attachment, "application/octet-stream,application/pdf,application/zip,*/*;q=0.8", "include");
  let response;
  try {
    response = await fetch(url, options);
  } catch (cause) {
    throw detailedBackgroundAttachmentError("文件接口", url, null, cause?.message || "网络请求失败", options.headers);
  }
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  const disposition = String(response.headers.get("content-disposition") || "");
  if (!response.ok || /json|text\/html/i.test(contentType)) {
    const body = await response.text();
    let payload = null;
    try { payload = body.trim() ? JSON.parse(body) : null; } catch (_) {}
    const error = attachmentCheckError(payload);
    if (response.ok && payload && !error) {
      const downloadUrl = findDownloadUrlInPayload(payload);
      if (downloadUrl && downloadUrl !== url && depth < 2) return fetchAttachmentUrl(attachment, downloadUrl, depth + 1);
    }
    const message = error || String(payload?.message || payload?.msg || payload?.errorMessage || "").trim() ||
      (contentType.includes("text/html") ? "返回了登录页或拦截页" : body.trim().slice(0, 240)) || `HTTP ${response.status}`;
    throw detailedBackgroundAttachmentError("文件接口", url, response, message, options.headers, payload);
  }
  const buffer = await response.arrayBuffer();
  if (!buffer.byteLength) throw detailedBackgroundAttachmentError("文件接口", url, response, "附件内容为空", options.headers);
  const prefix = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1024))).trim();
  if (!disposition && (/^<!doctype\s+html|^<html/i.test(prefix) || /认证失败|登录失效|未登录|unauthorized|forbidden/i.test(prefix))) {
    let payload = null;
    try { payload = prefix.startsWith("{") ? JSON.parse(prefix) : null; } catch (_) {}
    throw detailedBackgroundAttachmentError("文件接口", url, response,
      attachmentCheckError(payload) || String(payload?.message || "").trim() || prefix.slice(0, 240), options.headers, payload);
  }
  const originalFilename = decodeAttachmentFilename(attachment.filename);
  const responseFilename = parseContentDispositionFilename(disposition);
  return {
    bytes: new Uint8Array(buffer),
    filename: sanitizeOutputFilename(originalFilename && originalFilename !== "未命名附件" ? originalFilename : responseFilename || originalFilename, "未命名附件"),
  };
}

async function fetchAttachment(rawAttachment) {
  const attachment = { ...(rawAttachment || {}) };
  const attachmentId = attachmentIdFromUrl(attachment.url) || normalizeAttachmentId(attachment.id);
  const usableDirectUrl = isAllowedAttachmentUrl(attachment.url) && !hasInvalidAttachmentEndpointId(attachment.url);
  const urls = [];
  let checkFailure = null;
  if (attachmentId) {
    try {
      const checkedUrl = await checkAttachmentAccess(attachment, attachmentId);
      if (checkedUrl) urls.push(checkedUrl);
    } catch (error) {
      checkFailure = error;
    }
    urls.push(attachmentMediaUrl(attachmentId));
  }
  if (usableDirectUrl && !/\/attachment\/download\/check(?:[/?#]|$)/i.test(attachment.url)) urls.push(attachment.url);

  let lastError = null;
  const seen = new Set();
  for (const url of urls) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    try {
      return await fetchAttachmentUrl(attachment, url);
    } catch (error) {
      lastError = error;
    }
  }
  const messages = [checkFailure?.message, lastError?.message].filter(Boolean);
  const rawId = String(attachment.id || "").trim();
  const invalidIdHint = rawId && !normalizeAttachmentId(rawId) ? `（已忽略${rawId.length}位非数字 fileId）` : "";
  const error = new Error(messages.join("；") || `未解析到数字 attachmentId${invalidIdHint}`);
  error.code = [checkFailure, lastError].some((item) => item?.code === "ATTACHMENT_AUTH_FAILED") ? "ATTACHMENT_AUTH_FAILED" : "ATTACHMENT_REQUEST_FAILED";
  error.diagnostic = [checkFailure?.diagnostic, lastError?.diagnostic].filter(Boolean).join("\n");
  throw error;
}

function uniqueZipFilename(filename, usedNames) {
  const safe = sanitizeOutputFilename(filename, "未命名附件");
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  let candidate = safe;
  let index = 2;
  while (usedNames.has(candidate.toLocaleLowerCase())) candidate = `${stem} (${index++})${ext}`;
  usedNames.add(candidate.toLocaleLowerCase());
  return candidate;
}

async function buildAndSaveAttachmentZip(message, sender) {
  const attachments = Array.isArray(message.attachments) ? message.attachments.slice(0, 1000) : [];
  if (!attachments.length) return { ok: true, skipped: true, saved: 0, failed: 0 };
  const files = {};
  const failures = [];
  const previousFailures = Array.isArray(message.previousFailures) ? message.previousFailures.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 1000) : [];
  const usedNames = new Set();
  let saved = 0;
  for (let index = 0; index < attachments.length; index++) {
    const item = {
      ...attachments[index],
      pageUrl: message.pageUrl || sender?.tab?.url || `${XINSHENG_ORIGIN}/`,
      requestHeaders: message.requestHeaders || {},
    };
    try {
      const result = await fetchAttachment(item);
      files[uniqueZipFilename(result.filename || item.filename, usedNames)] = result.bytes;
      saved += 1;
    } catch (error) {
      const errorMessage = error?.message || String(error);
      const diagnostic = String(error?.diagnostic || "").trim();
      failures.push(`${item?.filename || `附件 ${index + 1}`}：${errorMessage}${diagnostic && !errorMessage.includes(diagnostic) ? `\n${diagnostic}` : ""}`);
    }
    if (sender?.tab?.id != null) {
      chrome.tabs.sendMessage(sender.tab.id, {
        type: "XS_ATTACHMENT_PROGRESS",
        done: index + 1,
        total: attachments.length,
        failed: failures.length,
      }, () => void chrome.runtime.lastError);
    }
  }
  const reportSections = [];
  if (previousFailures.length) reportSections.push(`=== MAIN 页面请求 ===\n${previousFailures.join("\n\n")}`);
  if (failures.length) reportSections.push(`=== 扩展后台回退 ===\n${failures.join("\n\n")}`);
  if (reportSections.length) files["_下载失败.txt"] = new TextEncoder().encode(reportSections.join("\n\n"));
  if (!Object.keys(files).length) throw new Error("所有附件均下载失败");
  const zipBytes = fflate.zipSync(files, { level: 6 });
  const filename = sanitizeOutputFilename(message.filename || "心声帖子（附件）.zip");
  let result;
  if (message.returnZipData) {
    // 帖子页固定目录由宿主页面 origin 持有，后台无法直接访问该句柄。
    // 回退下载完成后把 ZIP 交还帖子页，由帖子页写入已授权目录。
    result = {
      filename,
      dataBase64: arrayBufferToBase64(zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength)),
    };
  } else if (message.useSelectedDirectory) {
    result = await writeBytesToSelectedDirectory(filename, zipBytes);
  } else {
    const base64 = arrayBufferToBase64(zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength));
    const downloadId = await chromeDownload({
      url: `data:application/zip;base64,${base64}`,
      filename,
      conflictAction: "uniquify",
      saveAs: false,
    });
    result = { filename, downloadId };
  }
  return { ok: true, ...result, saved, failed: failures.length, failures };
}

function inferImageMime(url, headerMime, bytes) {
  const header = String(headerMime || "").split(";")[0].trim().toLowerCase();
  if (header.startsWith("image/")) {
    if (header === "image/jpg") return "image/jpeg";
    return header;
  }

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

function inferVideoMime(url, headerMime) {
  const header = String(headerMime || "").split(";")[0].trim().toLowerCase();
  if (header.startsWith("video/")) return header;
  const clean = String(url || "").split("?")[0].split("#")[0].toLowerCase();
  if (clean.endsWith(".webm")) return "video/webm";
  if (clean.endsWith(".ogg") || clean.endsWith(".ogv")) return "video/ogg";
  if (clean.endsWith(".mov")) return "video/quicktime";
  if (clean.endsWith(".m4v")) return "video/x-m4v";
  return "video/mp4";
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

function getDeclaredSize(response) {
  const contentRange = String(response?.headers?.get("content-range") || "");
  const rangeMatch = contentRange.match(/\/(\d+)\s*$/);
  if (rangeMatch) {
    const total = Number(rangeMatch[1]);
    if (Number.isFinite(total) && total >= 0) return total;
  }
  const length = Number(response?.headers?.get("content-length") || 0);
  return Number.isFinite(length) && length > 0 ? length : 0;
}

function makeTooLargeError(bytes, maxBytes) {
  const actual = Math.max(0, Number(bytes || 0));
  const limit = Math.max(0, Number(maxBytes || 0));
  const error = new Error(`文件过大：${Math.ceil(actual / 1024 / 1024)}MB，超过上限 ${Math.round(limit / 1024 / 1024)}MB`);
  error.code = "VIDEO_TOO_LARGE";
  error.bytes = actual;
  error.maxBytes = limit;
  return error;
}

async function readResponseArrayBufferWithLimit(response, maxBytes = 0) {
  const declared = getDeclaredSize(response);
  if (maxBytes > 0 && declared > maxBytes) {
    try { await response.body?.cancel(); } catch (_) {}
    throw makeTooLargeError(declared, maxBytes);
  }

  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer();
    if (maxBytes > 0 && buffer.byteLength > maxBytes) throw makeTooLargeError(buffer.byteLength, maxBytes);
    return buffer;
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
        throw makeTooLargeError(total, maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

// 视频不再先拼接成一个超大 ArrayBuffer，再构造同等大小的二进制字符串。
// 保留分块并按 3 字节边界编码，可显著降低接近保护阈值时的峰值内存。
async function readResponseChunksWithLimit(response, maxBytes = 0) {
  const declared = getDeclaredSize(response);
  if (maxBytes > 0 && declared > maxBytes) {
    try { await response.body?.cancel(); } catch (_) {}
    throw makeTooLargeError(declared, maxBytes);
  }

  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer();
    if (maxBytes > 0 && buffer.byteLength > maxBytes) throw makeTooLargeError(buffer.byteLength, maxBytes);
    return { chunks: [new Uint8Array(buffer)], bytes: buffer.byteLength };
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
        throw makeTooLargeError(total, maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
  return { chunks, bytes: total };
}

function bytesToBinaryString(bytes) {
  const chunkSize = 0x6000; // 24576，可被 3 整除，便于分段 Base64。
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + chunkSize)));
  }
  return binary;
}

function byteChunksToBase64(chunks) {
  const parts = [];
  let carry = new Uint8Array(0);
  const encodeChunkSize = 0x6000;

  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index] || new Uint8Array(0);
    let bytes = chunk;
    if (carry.length) {
      bytes = new Uint8Array(carry.length + chunk.length);
      bytes.set(carry, 0);
      bytes.set(chunk, carry.length);
    }

    const completeLength = bytes.length - (bytes.length % 3);
    for (let offset = 0; offset < completeLength; offset += encodeChunkSize) {
      const end = Math.min(completeLength, offset + encodeChunkSize);
      parts.push(btoa(bytesToBinaryString(bytes.subarray(offset, end))));
    }
    carry = bytes.slice(completeLength);
    // 及时释放网络分块引用，避免和最终 Base64 字符串同时长期占用内存。
    chunks[index] = null;
  }

  if (carry.length) parts.push(btoa(bytesToBinaryString(carry)));
  return parts.join("");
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
  for (const opt of attempts) {
    try {
      const r = await fetch(url, {
        credentials: opt.credentials,
        cache: opt.cache,
        redirect: "follow",
        referrer: pageUrl || "https://xinsheng.huawei.com/",
        referrerPolicy: "strict-origin-when-cross-origin",
        headers: { "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8" },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      response = r;
      break;
    } catch (err) {
      lastError = err;
    }
  }
  if (!response) throw lastError || new Error("fetch failed");
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer.slice(0, 32));
  const contentType = inferImageMime(url, response.headers.get("content-type"), bytes);
  const base64 = arrayBufferToBase64(buffer);
  return { dataUrl: `data:${contentType};base64,${base64}`, mime: contentType, bytes: buffer.byteLength };
}

async function probeRemoteMedia({ url, pageUrl }) {
  if (!url || !/^https:\/\//i.test(url)) throw new Error("仅支持 HTTPS 媒体链接");
  const baseOptions = {
    credentials: "omit",
    cache: "no-store",
    redirect: "follow",
    referrer: pageUrl || "https://xinsheng.huawei.com/",
    referrerPolicy: "strict-origin-when-cross-origin",
  };
  let lastError = null;

  for (const credentials of ["omit", "include"]) {
    try {
      const response = await fetch(url, { ...baseOptions, credentials, method: "HEAD" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = getDeclaredSize(response);
      if (bytes > 0) {
        return { bytes, known: true, mime: response.headers.get("content-type") || "", source: "head" };
      }
    } catch (error) {
      lastError = error;
    }
  }

  for (const credentials of ["omit", "include"]) {
    let response = null;
    try {
      response = await fetch(url, {
        ...baseOptions,
        credentials,
        method: "GET",
        headers: {
          "Accept": "video/mp4,video/webm,video/ogg,application/octet-stream,*/*;q=0.8",
          "Range": "bytes=0-0",
        },
      });
      if (!response.ok && response.status !== 206) throw new Error(`HTTP ${response.status}`);
      const bytes = getDeclaredSize(response);
      try { await response.body?.cancel(); } catch (_) {}
      return {
        bytes,
        known: bytes > 0,
        mime: response.headers.get("content-type") || "",
        source: response.status === 206 ? "range" : "length",
      };
    } catch (error) {
      lastError = error;
      try { await response?.body?.cancel(); } catch (_) {}
    }
  }

  if (lastError) throw lastError;
  return { bytes: 0, known: false, mime: "", source: "unknown" };
}

async function fetchVideoAsDataUrl({ url, pageUrl, maxBytes = 0 }) {
  if (!url || !/^https:\/\//i.test(url)) throw new Error("仅支持 HTTPS 视频链接");

  if (maxBytes > 0) {
    try {
      const probe = await probeRemoteMedia({ url, pageUrl });
      if (probe.known && probe.bytes > maxBytes) throw makeTooLargeError(probe.bytes, maxBytes);
    } catch (error) {
      if (error?.code === "VIDEO_TOO_LARGE") throw error;
      // 无法探测时继续使用流式读取保护，仍不会无限制读完整文件。
    }
  }

  const attempts = [
    { credentials: "omit", cache: "force-cache" },
    { credentials: "omit", cache: "reload" },
    { credentials: "include", cache: "force-cache" },
  ];
  let lastError = null;
  for (const opt of attempts) {
    try {
      const response = await fetch(url, {
        method: "GET",
        credentials: opt.credentials,
        cache: opt.cache,
        redirect: "follow",
        referrer: pageUrl || "https://xinsheng.huawei.com/",
        referrerPolicy: "strict-origin-when-cross-origin",
        headers: { "Accept": "video/mp4,video/webm,video/ogg,application/octet-stream,*/*;q=0.8" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const responseType = String(response.headers.get("content-type") || "").toLowerCase();
      if (/mpegurl|m3u8/.test(responseType)) {
        try { await response.body?.cancel(); } catch (_) {}
        throw new Error("接口返回 HLS 播放列表而非完整视频文件");
      }
      const media = await readResponseChunksWithLimit(response, maxBytes);
      const mime = inferVideoMime(url, response.headers.get("content-type"));
      const base64 = byteChunksToBase64(media.chunks);
      return { dataUrl: `data:${mime};base64,${base64}`, mime, bytes: media.bytes };
    } catch (error) {
      if (error?.code === "VIDEO_TOO_LARGE") throw error;
      lastError = error;
    }
  }
  throw lastError || new Error("fetch failed");
}

function errorResponse(error) {
  return {
    ok: false,
    error: error?.message || String(error),
    code: error?.code || "",
    bytes: Number(error?.bytes || 0),
    maxBytes: Number(error?.maxBytes || 0),
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) return false;

  if (message.type === "XS_DIRECTORY_STATUS") {
    (async () => {
      try {
        const handle = await getDirectoryHandle();
        const permission = handle ? await handle.queryPermission({ mode: "readwrite" }) : "none";
        sendResponse({ ok: true, selected: Boolean(handle), name: handle?.name || "", permission });
      } catch (error) {
        sendResponse(errorResponse(error));
      }
    })();
    return true;
  }

  if (message.type === "XS_SAVE_FILE_START") {
    (async () => {
      try {
        const directory = await requireWritableDirectory();
        const filename = await resolveUniqueFilename(directory, message.filename);
        const fileHandle = await directory.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        const sessionId = crypto.randomUUID();
        fileWriteSessions.set(sessionId, { writable, filename: fileHandle.name, directoryName: directory.name || "" });
        sendResponse({ ok: true, sessionId, filename: fileHandle.name, directoryName: directory.name || "" });
      } catch (error) {
        sendResponse(errorResponse(error));
      }
    })();
    return true;
  }

  if (message.type === "XS_SAVE_FILE_CHUNK") {
    (async () => {
      const session = fileWriteSessions.get(String(message.sessionId || ""));
      if (!session) return sendResponse({ ok: false, error: "保存会话已失效", code: "SAVE_SESSION_MISSING" });
      try {
        const chunk = message.encoding === "base64" ? base64ToBytes(message.chunk) : String(message.chunk || "");
        await session.writable.write(chunk);
        sendResponse({ ok: true });
      } catch (error) {
        try { await session.writable.abort(); } catch (_) {}
        fileWriteSessions.delete(String(message.sessionId || ""));
        sendResponse(errorResponse(error));
      }
    })();
    return true;
  }

  if (message.type === "XS_SAVE_FILE_END") {
    (async () => {
      const sessionId = String(message.sessionId || "");
      const session = fileWriteSessions.get(sessionId);
      if (!session) return sendResponse({ ok: false, error: "保存会话已失效", code: "SAVE_SESSION_MISSING" });
      try {
        await session.writable.close();
        fileWriteSessions.delete(sessionId);
        sendResponse({ ok: true, filename: session.filename, directoryName: session.directoryName });
      } catch (error) {
        fileWriteSessions.delete(sessionId);
        sendResponse(errorResponse(error));
      }
    })();
    return true;
  }

  if (message.type === "XS_SAVE_FILE_ABORT") {
    (async () => {
      const sessionId = String(message.sessionId || "");
      const session = fileWriteSessions.get(sessionId);
      try { await session?.writable?.abort(); } catch (_) {}
      fileWriteSessions.delete(sessionId);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === "XS_BUILD_ATTACHMENT_ZIP") {
    buildAndSaveAttachmentZip(message, sender)
      .then(sendResponse)
      .catch((error) => sendResponse(errorResponse(error)));
    return true;
  }

  if (message.type === "XS_FETCH_IMAGE_AS_DATA_URL") {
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
  }

  if (message.type === "XS_PROBE_MEDIA_SIZE") {
    (async () => {
      try {
        const result = await probeRemoteMedia({
          url: message.url,
          pageUrl: message.pageUrl || "https://xinsheng.huawei.com/",
        });
        sendResponse({ ok: true, ...result });
      } catch (error) {
        sendResponse(errorResponse(error));
      }
    })();
    return true;
  }

  if (message.type === "XS_FETCH_VIDEO_AS_DATA_URL") {
    (async () => {
      try {
        const result = await fetchVideoAsDataUrl({
          url: message.url,
          pageUrl: message.pageUrl || "https://xinsheng.huawei.com/",
          maxBytes: Number(message.maxBytes || 0),
        });
        sendResponse({ ok: true, dataUrl: result.dataUrl, mime: result.mime, bytes: result.bytes });
      } catch (error) {
        sendResponse(errorResponse(error));
      }
    })();
    return true;
  }

  return false;
});
