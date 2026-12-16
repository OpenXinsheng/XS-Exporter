(() => {
  "use strict";

  const REQUEST_EVENT = "xs-exporter-attachment-probe";
  const RESPONSE_EVENT = "xs-exporter-attachment-probe-result";
  const RESOLVE_EVENT = "xs-exporter-attachment-resolve";
  const RESOLVE_RESULT_EVENT = "xs-exporter-attachment-resolve-result";
  const DOWNLOAD_EVENT = "xs-exporter-attachment-download";
  const DOWNLOAD_RESULT_MESSAGE = "xs-exporter-attachment-download-result";
  const BRIDGE_SOURCE = "xinsheng-exporter-page-bridge";
  const XS_TOKEN_KEY = "TOKENKEYCONST";
  const MAX_DEPTH = 6;
  const MAX_VISITED = 800;
  const networkAttachmentCandidates = [];
  const networkCandidateKeys = new Set();
  const capturedUrls = [];
  const capturedUrlKeys = new Set();
  const capturedRequestHeaders = new Map();

  function text(value) {
    return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  }

  function firstValue(object, names) {
    for (const name of names) {
      const value = text(object?.[name]);
      if (value) return value;
    }
    return "";
  }

  function normalizeAttachmentId(value) {
    if (typeof value === "number" && !Number.isSafeInteger(value)) return "";
    const raw = text(value);
    if (!raw) return "";
    const embedded = raw.match(/(?:[?&]attachmentId=|\/attachment\/)(\d{1,32})(?:[/?&#]|$)/i);
    const candidate = embedded?.[1] || raw;
    return /^\d{1,32}$/.test(candidate) ? candidate : "";
  }

  function firstAttachmentId(object) {
    const keys = [
      "attachmentId", "attachmentID", "attachment_id", "attachId", "attachID", "attach_id", "id",
      "fileId", "fileID", "file_id", "thirdFileId", "third_file_id", "fid",
    ];
    for (const key of keys) {
      const id = normalizeAttachmentId(object?.[key]);
      if (id) return id;
    }
    return "";
  }

  function attachmentIdFromUrl(rawUrl) {
    try {
      const url = new URL(text(rawUrl), location.href);
      const queryId = normalizeAttachmentId(url.searchParams.get("attachmentId"));
      if (queryId) return queryId;
      return normalizeAttachmentId(url.pathname.match(/\/attachment\/([^/?#]+)\/download(?:\/|$)/i)?.[1]);
    } catch (_) {
      return "";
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
      const url = new URL(text(rawUrl), location.href);
      const isCheck = /\/xsapi\/user\/v1\/attachment\/download\/check\/?$/i.test(url.pathname);
      const isMedia = /\/xsmedia\/user\/attachment\/[^/?#]+\/download\/?$/i.test(url.pathname);
      return (isCheck || isMedia) && !attachmentIdFromUrl(url.href);
    } catch (_) {
      return false;
    }
  }

  function isAllowedAttachmentUrl(rawUrl) {
    const raw = text(rawUrl);
    if (!raw) return false;
    try {
      const url = new URL(raw, location.href);
      return url.protocol === "https:" && (url.hostname === "huawei.com" || url.hostname.endsWith(".huawei.com")) &&
        !/\/weboffice\/office\/f\//i.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function isAttachmentApiUrl(rawUrl) {
    const raw = text(rawUrl);
    if (!raw) return false;
    try {
      const url = new URL(raw, location.href);
      return url.origin === location.origin && /^\/(?:xsapi|xsmedia)\//i.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function mergeHeaders(target, source) {
    try {
      new Headers(source || {}).forEach((value, name) => target.set(name, value));
    } catch (_) {}
    return target;
  }

  function rememberRequestHeaders(rawUrl, method, source) {
    if (!isAttachmentApiUrl(rawUrl)) return;
    const headers = mergeHeaders(new Headers(), source);
    const forbidden = /^(?:cookie|host|origin|referer|user-agent|content-length|connection|accept-encoding|sec-|proxy-)/i;
    headers.forEach((rawValue, rawName) => {
      const name = text(rawName).toLowerCase();
      const value = text(rawValue);
      if (!name || !value || forbidden.test(name) || value.length > 8192) return;
      capturedRequestHeaders.set(name, value);
    });
    if (capturedRequestHeaders.size > 80) {
      for (const name of Array.from(capturedRequestHeaders.keys()).slice(0, capturedRequestHeaders.size - 80)) capturedRequestHeaders.delete(name);
    }
    if (method) capturedRequestHeaders.set("x-xs-exporter-last-method", text(method).toUpperCase());
  }

  function getPageToken() {
    try { return text(sessionStorage.getItem(XS_TOKEN_KEY)); } catch (_) { return ""; }
  }

  function buildAuthenticatedHeaders(accept) {
    const headers = new Headers();
    for (const [name, value] of capturedRequestHeaders) {
      if (name !== "x-xs-exporter-last-method") headers.set(name, value);
    }
    headers.set("Accept", accept || "application/json, text/plain, */*");
    if (!headers.has("Accept-Language")) headers.set("Accept-Language", (navigator.languages || [navigator.language || "zh-CN"]).filter(Boolean).join(","));
    if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-cache");
    if (!headers.has("Pragma")) headers.set("Pragma", "no-cache");
    if (!headers.has("X-Requested-With")) headers.set("X-Requested-With", "XMLHttpRequest");
    const token = getPageToken();
    if (token) headers.set("xs-xsrf-token", token);
    return headers;
  }

  function authenticationSummary(headers) {
    const names = [];
    headers.forEach((_, name) => names.push(name.toLowerCase()));
    const reusable = names.filter((name) => /auth|token|session|tenant|site|^x-/i.test(name) && name !== "x-requested-with");
    return `xs-xsrf-token=${headers.has("xs-xsrf-token") ? "有" : "无"}，authorization=${headers.has("authorization") ? "有" : "无"}，复用认证相关头=${reusable.length ? reusable.join(",") : "无"}`;
  }

  function decodeAttachmentFilename(value) {
    const raw = text(value).replace(/^"|"$/g, "").replace(/\\(["\\])/g, "$1");
    if (!raw) return "";
    try { return text(decodeURIComponent(raw)); } catch (_) { return raw; }
  }

  function parseContentDispositionFilename(value) {
    const raw = String(value || "");
    const utf8 = raw.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8) return decodeAttachmentFilename(utf8[1]);
    const normal = raw.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
    return decodeAttachmentFilename(normal?.[1] || normal?.[2]);
  }

  function maskedAttachmentId(value) {
    const raw = text(value);
    const id = normalizeAttachmentId(raw);
    if (!raw) return "缺失";
    if (!id) return `无效（${raw.length}位非数字）`;
    return id.length <= 8 ? id : `${id.slice(0, 4)}…${id.slice(-4)}`;
  }

  function responseEndpoint(response, fallbackUrl) {
    try {
      const url = new URL(response?.url || fallbackUrl, location.href);
      if (/\/xsapi\/user\/v1\/attachment\/download\/check\/?$/i.test(url.pathname)) {
        return `${url.origin}${url.pathname}?attachmentId=${maskedAttachmentId(url.searchParams.get("attachmentId"))}`;
      }
      const media = url.pathname.match(/^(\/xsmedia\/user\/attachment\/)([^/?#]+)(\/download\/?)$/i);
      if (media) return `${url.origin}${media[1]}${maskedAttachmentId(decodeURIComponent(media[2]))}${media[3]}`;
      return `${url.origin}${url.pathname}`;
    } catch (_) {
      return text(fallbackUrl).slice(0, 300);
    }
  }

  function payloadSummary(payload) {
    if (!payload || typeof payload !== "object") return "";
    const values = [];
    for (const key of ["status", "code", "success"]) {
      if (payload[key] != null && payload[key] !== "") values.push(`${key}=${String(payload[key]).slice(0, 80)}`);
    }
    const message = text(payload.message || payload.msg || payload.errorMessage || payload.error?.message);
    if (message) values.push(`message=${message.replace(/\s+/g, " ").slice(0, 240)}`);
    return values.join("，");
  }

  function attachmentCheckError(payload) {
    if (!payload || typeof payload !== "object") return "";
    const message = text(payload.message || payload.msg || payload.errorMessage || payload.error?.message);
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

  function findDownloadUrlInPayload(payload) {
    const candidates = [];
    const seen = new WeakSet();
    const visit = (value, context = "root", depth = 0) => {
      if (value == null || depth > 8) return;
      if (typeof value === "string") {
        const matches = value.match(/https?:\/\/[^\s"'<>]+/g) || (/^\s*\//.test(value) ? [value.trim()] : []);
        for (const match of matches) {
          try {
            const url = new URL(match.replace(/\\u0026/g, "&").replace(/&amp;/g, "&"), location.href).href;
            if (isAllowedAttachmentUrl(url) && !/\/attachment\/download\/check(?:[/?#]|$)/i.test(url)) candidates.push({ url, context });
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
    return candidates
      .map((item) => ({
        ...item,
        score: (/\/xsmedia\/user\/attachment\/[^/]+\/download(?:[/?#]|$)/i.test(item.url) ? 100 : /download/i.test(item.url) ? 50 : 0) +
          (/attach|file|download/i.test(item.context) ? 25 : 0),
      }))
      .sort((a, b) => b.score - a.score)[0]?.url || "";
  }

  function detailedRequestError(stage, url, response, message, headers, payload = null) {
    const http = response ? `HTTP ${response.status}${response.redirected ? "，发生重定向" : ""}` : "未收到 HTTP 响应";
    const business = payloadSummary(payload);
    const contentType = text(response?.headers?.get?.("content-type")) || "未知";
    const detail = [http, business, `Content-Type=${contentType}`, authenticationSummary(headers)].filter(Boolean).join("；");
    const error = new Error(`${stage}：${message || "请求失败"}（${detail}）`);
    error.code = /认证|登录|unauth|forbidden|401|403/i.test(`${message} ${business} ${response?.status || ""}`) ? "ATTACHMENT_AUTH_FAILED" : "ATTACHMENT_REQUEST_FAILED";
    error.diagnostic = `[MAIN/${stage}] GET ${responseEndpoint(response, url)}；${detail}`;
    return error;
  }

  function combinedAttachmentError(errors) {
    const useful = (errors || []).filter(Boolean);
    const error = new Error(useful.map((item) => item.message).join("；") || "附件下载失败");
    error.code = useful.some((item) => item.code === "ATTACHMENT_AUTH_FAILED") ? "ATTACHMENT_AUTH_FAILED" : "ATTACHMENT_REQUEST_FAILED";
    error.diagnostic = useful.map((item) => item.diagnostic || item.message).filter(Boolean).join("\n");
    return error;
  }

  function collectAttachmentCandidates(source) {
    const out = [];
    const seenObjects = new WeakSet();
    const seenCandidates = new Set();
    let visited = 0;

    const visit = (value, context = "", depth = 0) => {
      if (!value || typeof value !== "object" || depth > MAX_DEPTH || visited >= MAX_VISITED) return;
      if (seenObjects.has(value)) return;
      seenObjects.add(value);
      visited += 1;

      if (Array.isArray(value)) {
        for (const item of value.slice(0, 200)) visit(item, context, depth + 1);
        return;
      }

      const filename = firstValue(value, [
        "fileName", "filename", "originFileName", "originalFileName", "attachName",
        "attachmentName", "attachmentFileName", "fileRealName", "originalName", "originName", "displayName", "showName", "name", "title",
      ]);
      const url = firstValue(value, [
        "downloadUrl", "downloadURL", "fileUrl", "fileURL", "attachmentUrl", "attachUrl",
        "downUrl", "downloadPath", "filePath", "realUrl", "originalUrl", "sourceUrl", "href", "url",
      ]);
      const id = firstAttachmentId(value);
      const attachmentContext = /attach|file|download|resource|office/i.test(context);
      if (filename && (url || id || attachmentContext)) {
        const candidate = {
          filename,
          url,
          id,
          md5: firstValue(value, ["md5", "fileMd5", "fileMD5"]),
          routeKey: firstValue(value, ["routeKey", "route_key"]),
          size: firstValue(value, ["fileSize", "size", "length"]),
          context,
        };
        const key = `${candidate.id}\u0000${candidate.url}\u0000${candidate.filename}`;
        if (!seenCandidates.has(key)) {
          seenCandidates.add(key);
          out.push(candidate);
        }
      }

      for (const [key, child] of Object.entries(value)) {
        if (!child || typeof child !== "object") continue;
        if (attachmentContext || /attach|file|download|resource|office|data|props|list|item/i.test(key)) {
          visit(child, `${context}.${key}`.replace(/^\./, ""), depth + 1);
        }
      }
    };

    visit(source, "vue", 0);
    return out;
  }

  function rememberUrl(value, context = "network") {
    let url = "";
    try { url = new URL(text(value), location.href).href; } catch (_) { return; }
    if (!/^https:\/\//i.test(url) || capturedUrlKeys.has(url)) return;
    capturedUrlKeys.add(url);
    capturedUrls.push({ url, context, time: Date.now() });
    if (capturedUrls.length > 1000) capturedUrls.shift();
  }

  function rememberUrlsInPayload(value, context = "payload", depth = 0, seen = new WeakSet()) {
    if (value == null || depth > 7) return;
    if (typeof value === "string") {
      const matches = value.match(/https?:\/\/[^\s"'<>]+/g) || [];
      for (const match of matches) rememberUrl(match.replace(/\\u0026/g, "&").replace(/&amp;/g, "&"), context);
      return;
    }
    if (typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 2000)) rememberUrlsInPayload(item, context, depth + 1, seen);
      return;
    }
    for (const [key, child] of Object.entries(value)) rememberUrlsInPayload(child, `${context}.${key}`, depth + 1, seen);
  }

  function rememberNetworkPayload(payload, context) {
    rememberUrlsInPayload(payload, context);
    for (const candidate of collectAttachmentCandidates(payload)) {
      const value = { ...candidate, context: `${context}.${candidate.context || "data"}` };
      const key = `${value.id}\u0000${value.url}\u0000${value.filename}`;
      if (networkCandidateKeys.has(key)) continue;
      networkCandidateKeys.add(key);
      networkAttachmentCandidates.push(value);
      if (networkAttachmentCandidates.length > 500) networkAttachmentCandidates.shift();
    }
  }

  function inspectResponseText(value, context) {
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw || (!raw.startsWith("{") && !raw.startsWith("["))) return;
    try { rememberNetworkPayload(JSON.parse(raw), context); } catch (_) {}
  }

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = async function(...args) {
      const requestUrl = typeof args[0] === "string" ? args[0] : args[0]?.url;
      const requestMethod = text(args[1]?.method || args[0]?.method || "GET").toUpperCase();
      const requestHeaders = mergeHeaders(mergeHeaders(new Headers(), args[0]?.headers), args[1]?.headers);
      rememberUrl(requestUrl, "fetch-request");
      rememberRequestHeaders(requestUrl, requestMethod, requestHeaders);
      const response = await nativeFetch.apply(this, args);
      rememberUrl(response.url, "fetch-response");
      try {
        const contentType = String(response.headers?.get("content-type") || "").toLowerCase();
        if (/json/.test(contentType) || /\/xsapi\//i.test(response.url || "")) {
          response.clone().text().then((body) => inspectResponseText(body, `fetch:${response.url || "response"}`)).catch(() => {});
        }
      } catch (_) {}
      return response;
    };
  }

  const nativeXhrOpen = XMLHttpRequest.prototype.open;
  const nativeXhrSend = XMLHttpRequest.prototype.send;
  const nativeXhrSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    this.__xsExporterUrl = text(url);
    this.__xsExporterMethod = text(method || "GET").toUpperCase();
    this.__xsExporterHeaders = new Headers();
    rememberUrl(url, "xhr-request");
    return nativeXhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
    try { this.__xsExporterHeaders?.append?.(name, value); } catch (_) {}
    return nativeXhrSetRequestHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function(...args) {
    rememberRequestHeaders(this.__xsExporterUrl, this.__xsExporterMethod, this.__xsExporterHeaders);
    this.addEventListener("load", () => {
      try {
        rememberUrl(this.responseURL, "xhr-response");
        const contentType = String(this.getResponseHeader("content-type") || "").toLowerCase();
        if (typeof this.responseText === "string" && (/json/.test(contentType) || /\/xsapi\//i.test(this.responseURL || this.__xsExporterUrl || ""))) inspectResponseText(this.responseText, `xhr:${this.responseURL || this.__xsExporterUrl || "response"}`);
        else if (this.response && typeof this.response === "object") rememberNetworkPayload(this.response, `xhr:${this.responseURL || this.__xsExporterUrl || "response"}`);
      } catch (_) {}
    }, { once: true });
    return nativeXhrSend.apply(this, args);
  };

  async function checkAttachmentAccessInMain(attachmentId) {
    const url = attachmentCheckUrl(attachmentId);
    const headers = buildAuthenticatedHeaders("application/json, text/plain, */*");
    let response;
    try {
      response = await nativeFetch(url, {
        method: "GET",
        mode: "same-origin",
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
        referrer: location.href,
        referrerPolicy: "strict-origin-when-cross-origin",
        headers,
      });
    } catch (cause) {
      throw detailedRequestError("校验接口", url, null, cause?.message || "网络请求失败", headers);
    }
    const body = await response.text();
    let payload = null;
    try { payload = body.trim() ? JSON.parse(body) : null; } catch (_) {}
    const message = attachmentCheckError(payload) || (!payload && /认证失败|登录失效|未登录|无权限|forbidden|unauthorized/i.test(body) ? text(body).slice(0, 240) : "");
    if (!response.ok || message) throw detailedRequestError("校验接口", url, response, message || `HTTP ${response.status}`, headers, payload);
    const contentType = text(response.headers.get("content-type")).toLowerCase();
    if (contentType.includes("text/html") || /^\s*<!doctype\s+html|^\s*<html/i.test(body)) {
      throw detailedRequestError("校验接口", url, response, "返回了登录页或拦截页", headers, payload);
    }
    return findDownloadUrlInPayload(payload);
  }

  async function fetchAttachmentUrlInMain(rawUrl, attachment, depth = 0) {
    if (!isAllowedAttachmentUrl(rawUrl)) throw new Error("文件接口：附件地址不在允许的华为域名内");
    if (hasInvalidAttachmentEndpointId(rawUrl)) throw new Error("文件接口：已拒绝把非数字 fileId 当作 attachmentId");
    const url = new URL(rawUrl, location.href).href;
    const headers = buildAuthenticatedHeaders("application/octet-stream,application/pdf,application/zip,*/*;q=0.8");
    let response;
    try {
      response = await nativeFetch(url, {
        method: "GET",
        mode: new URL(url).origin === location.origin ? "same-origin" : "cors",
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
        referrer: location.href,
        referrerPolicy: "strict-origin-when-cross-origin",
        headers,
      });
    } catch (cause) {
      throw detailedRequestError("文件接口", url, null, cause?.message || "网络请求失败", headers);
    }

    const contentType = text(response.headers.get("content-type")).toLowerCase();
    const disposition = text(response.headers.get("content-disposition"));
    if (!response.ok || /json|text\/html/i.test(contentType)) {
      const body = await response.text();
      let payload = null;
      try { payload = body.trim() ? JSON.parse(body) : null; } catch (_) {}
      const message = attachmentCheckError(payload) || text(payload?.message || payload?.msg || payload?.errorMessage) ||
        (contentType.includes("text/html") ? "返回了登录页或拦截页" : text(body).slice(0, 240)) || `HTTP ${response.status}`;
      if (response.ok && payload) {
        const nestedUrl = findDownloadUrlInPayload(payload);
        if (nestedUrl && nestedUrl !== url && depth < 2) return fetchAttachmentUrlInMain(nestedUrl, attachment, depth + 1);
      }
      throw detailedRequestError("文件接口", url, response, message, headers, payload);
    }

    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength) throw detailedRequestError("文件接口", url, response, "附件内容为空", headers);
    const prefix = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1024))).trim();
    if (!disposition && (/^<!doctype\s+html|^<html/i.test(prefix) || /认证失败|登录失效|未登录|unauthorized|forbidden/i.test(prefix))) {
      let payload = null;
      try { payload = prefix.startsWith("{") ? JSON.parse(prefix) : null; } catch (_) {}
      throw detailedRequestError("文件接口", url, response, attachmentCheckError(payload) || text(payload?.message) || prefix.slice(0, 240), headers, payload);
    }
    const originalFilename = decodeAttachmentFilename(attachment?.filename);
    const responseFilename = parseContentDispositionFilename(disposition);
    return {
      buffer,
      filename: originalFilename && originalFilename !== "未命名附件" ? originalFilename : responseFilename || originalFilename || "未命名附件",
      diagnostic: `[MAIN/文件接口] GET ${responseEndpoint(response, url)}；HTTP ${response.status}；Content-Type=${contentType || "未知"}；${authenticationSummary(headers)}`,
    };
  }

  async function downloadAttachmentInMain(rawAttachment) {
    const attachment = rawAttachment && typeof rawAttachment === "object" ? rawAttachment : {};
    const attachmentId = attachmentIdFromUrl(attachment.url) || normalizeAttachmentId(attachment.id);
    const usableDirectUrl = isAllowedAttachmentUrl(attachment.url) && !hasInvalidAttachmentEndpointId(attachment.url);
    if (!attachmentId && !usableDirectUrl) {
      const candidate = text(attachment.id);
      const hint = candidate && !normalizeAttachmentId(candidate) ? `（已忽略${candidate.length}位非数字 fileId）` : "";
      const error = new Error(`未解析到数字 attachmentId${hint}`);
      error.code = "ATTACHMENT_ID_INVALID";
      error.diagnostic = `[MAIN/附件标识] attachmentId=缺失${hint}`;
      throw error;
    }
    const urls = [];
    const errors = [];
    if (attachmentId) {
      try {
        const checkedUrl = await checkAttachmentAccessInMain(attachmentId);
        if (checkedUrl) urls.push(checkedUrl);
      } catch (error) {
        errors.push(error);
      }
      urls.push(attachmentMediaUrl(attachmentId));
    }
    if (usableDirectUrl && !/\/attachment\/download\/check(?:[/?#]|$)/i.test(attachment.url)) urls.push(new URL(attachment.url, location.href).href);

    const seen = new Set();
    for (const url of urls) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      try {
        return await fetchAttachmentUrlInMain(url, attachment);
      } catch (error) {
        errors.push(error);
      }
    }
    throw combinedAttachmentError(errors);
  }

  function postDownloadResult(requestId, result) {
    const message = {
      source: BRIDGE_SOURCE,
      type: DOWNLOAD_RESULT_MESSAGE,
      requestId,
      state: text(result?.state),
      ok: result?.ok === true,
      filename: text(result?.filename),
      error: text(result?.error),
      code: text(result?.code),
      diagnostic: text(result?.diagnostic),
      buffer: result?.buffer instanceof ArrayBuffer ? result.buffer : null,
    };
    try {
      if (message.buffer) window.postMessage(message, location.origin, [message.buffer]);
      else window.postMessage(message, location.origin);
    } catch (_) {
      window.postMessage(message, location.origin);
    }
  }

  document.addEventListener(DOWNLOAD_EVENT, async (event) => {
    const requestId = text(event?.detail);
    if (!requestId) return;
    const carrier = document.querySelector(`script[data-xs-attachment-download-request="${CSS.escape(requestId)}"]`);
    let attachment = null;
    try { attachment = JSON.parse(carrier?.textContent || "null"); } catch (_) {}
    carrier?.remove();
    if (!attachment || typeof attachment !== "object") {
      postDownloadResult(requestId, { ok: false, code: "ATTACHMENT_REQUEST_INVALID", error: "附件请求数据无效" });
      return;
    }
    postDownloadResult(requestId, { state: "started" });
    try {
      const result = await downloadAttachmentInMain(attachment);
      postDownloadResult(requestId, { ok: true, ...result });
    } catch (error) {
      const diagnostic = error?.diagnostic || error?.message || String(error);
      console.warn("[xs-post-exporter][attachment] MAIN 下载失败", diagnostic);
      postDownloadResult(requestId, {
        ok: false,
        code: error?.code || "ATTACHMENT_MAIN_DOWNLOAD_FAILED",
        error: error?.message || String(error),
        diagnostic,
      });
    }
  });

  function getVueSources(element) {
    const sources = [];
    let current = element;
    for (let depth = 0; current && depth < 8; depth += 1, current = current.parentElement) {
      const vue2 = current.__vue__;
      if (vue2) sources.push(vue2.$props, vue2.$data, vue2._props, vue2);
      const vue3 = current.__vueParentComponent;
      if (vue3) sources.push(vue3.props, vue3.data, vue3.setupState, vue3.ctx, vue3.proxy, vue3.vnode?.props);
    }
    return sources.filter(Boolean);
  }

  document.addEventListener(REQUEST_EVENT, (event) => {
    const requestId = text(event?.detail);
    if (!requestId) return;
    const selector = `[data-xs-attachment-probe-id="${CSS.escape(requestId)}"]`;
    const element = document.querySelector(selector);
    const candidates = [];
    const seen = new Set();
    if (element) {
      for (const source of getVueSources(element)) {
        for (const candidate of collectAttachmentCandidates(source)) {
          const key = `${candidate.id}\u0000${candidate.url}\u0000${candidate.filename}`;
          if (!seen.has(key)) {
            seen.add(key);
            candidates.push(candidate);
          }
        }
      }
    }
    for (const candidate of networkAttachmentCandidates) {
      const key = `${candidate.id}\u0000${candidate.url}\u0000${candidate.filename}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(candidate);
      }
    }

    const carrier = document.createElement("script");
    carrier.type = "application/json";
    carrier.dataset.xsAttachmentProbeResult = requestId;
    carrier.textContent = JSON.stringify(candidates.slice(0, 100));
    (document.head || document.documentElement).appendChild(carrier);
    document.dispatchEvent(new CustomEvent(RESPONSE_EVENT, { detail: requestId }));
  });

  document.addEventListener(RESOLVE_EVENT, async (event) => {
    const requestId = text(event?.detail);
    if (!requestId) return;
    const element = document.querySelector(`[data-xs-attachment-probe-id="${CSS.escape(requestId)}"]`);
    const startedAt = Date.now();
    const originalAnchorClick = HTMLAnchorElement.prototype.click;
    const originalOpen = window.open;
    const originalLocationAssign = Location.prototype.assign;
    const originalLocationReplace = Location.prototype.replace;
    HTMLAnchorElement.prototype.click = function() {
      rememberUrl(this.href, "attachment-anchor");
      if (this.download || /download|attach|file/i.test(this.href || "")) return;
      return originalAnchorClick.call(this);
    };
    window.open = function(url, ...args) {
      rememberUrl(url, "attachment-window-open");
      if (/download|attach|file/i.test(String(url || ""))) return null;
      return originalOpen.call(this, url, ...args);
    };
    try {
      Location.prototype.assign = function(url) {
        rememberUrl(url, "attachment-location-assign");
        if (/download|attach|file/i.test(String(url || ""))) return;
        return originalLocationAssign.call(this, url);
      };
      Location.prototype.replace = function(url) {
        rememberUrl(url, "attachment-location-replace");
        if (/download|attach|file/i.test(String(url || ""))) return;
        return originalLocationReplace.call(this, url);
      };
    } catch (_) {}
    try {
      const target = element?.querySelector?.(".right-download, .download-text, [class*='download']") || element;
      target?.click?.();
      await new Promise((resolve) => setTimeout(resolve, 2200));
    } catch (_) {
    } finally {
      HTMLAnchorElement.prototype.click = originalAnchorClick;
      window.open = originalOpen;
      try {
        Location.prototype.assign = originalLocationAssign;
        Location.prototype.replace = originalLocationReplace;
      } catch (_) {}
    }

    const candidates = [];
    for (const source of element ? getVueSources(element) : []) candidates.push(...collectAttachmentCandidates(source));
    candidates.push(...networkAttachmentCandidates);
    const urls = capturedUrls.filter((item) => item.time >= startedAt - 50);
    const carrier = document.createElement("script");
    carrier.type = "application/json";
    carrier.dataset.xsAttachmentResolveResult = requestId;
    carrier.textContent = JSON.stringify({ candidates: candidates.slice(0, 200), urls: urls.slice(-100) });
    (document.head || document.documentElement).appendChild(carrier);
    document.dispatchEvent(new CustomEvent(RESOLVE_RESULT_EVENT, { detail: requestId }));
  });
})();
