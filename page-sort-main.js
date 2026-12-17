(() => {
  "use strict";

  // 运行在 MAIN world：只在设置页开启“评论区正序排序”后，改写页面发出的
  // 评论列表请求的 sortBy，并把接口返回的楼层号通过 DOM 事件交给 UI 脚本。
  const ENABLED_ATTRIBUTE = "data-xs-page-comment-sort";
  const MODE_ATTRIBUTE = "data-xs-page-comment-mode";
  const FLOOR_EVENT = "xs-exporter-page-floors";
  const VALID_MODES = new Set([0, 1, 3]);
  const COMMENT_LIST_PATH = /\/user\/v1\/posts\/[^/?#]+\/comments\/list(?:[/?#]|$)/;

  function isCommentListRequest(url) {
    try {
      return COMMENT_LIST_PATH.test(new URL(String(url), location.href).pathname);
    } catch (_) {
      return COMMENT_LIST_PATH.test(String(url));
    }
  }

  function isEnabled() {
    return document.documentElement?.getAttribute(ENABLED_ATTRIBUTE) === "1";
  }

  function getMode() {
    const value = Number(document.documentElement?.getAttribute(MODE_ATTRIBUTE));
    return VALID_MODES.has(value) ? value : 0;
  }

  function rewriteSortBody(body) {
    if (!isEnabled() || typeof body !== "string") return body;
    try {
      const data = JSON.parse(body);
      if (!data || Array.isArray(data) || typeof data !== "object") return body;
      data.sortBy = getMode();
      if (Object.prototype.hasOwnProperty.call(data, "sortedBy")) data.sortedBy = getMode();
      return JSON.stringify(data);
    } catch (_) {
      return body;
    }
  }

  function extractFloors(payload) {
    const data = payload?.data;
    if (!data || typeof data !== "object") return [];
    const floors = [];
    const seen = new Set();
    for (const listName of ["top", "hot", "list"]) {
      const comments = data[listName];
      if (!Array.isArray(comments)) continue;
      for (const comment of comments) {
        const id = comment?.commentId;
        const floor = comment?.floor;
        if (id == null || floor == null || String(floor).trim() === "" || seen.has(String(id))) continue;
        seen.add(String(id));
        floors.push({ commentId: String(id), floor: String(floor) });
      }
    }
    return floors;
  }

  function publishFloors(payload) {
    const entries = extractFloors(payload);
    if (!entries.length) return;
    document.dispatchEvent(new CustomEvent(FLOOR_EVENT, { detail: JSON.stringify(entries) }));
  }

  function readXhrPayload(xhr) {
    try {
      if (xhr.responseType === "json") return xhr.response;
      if (!xhr.responseType || xhr.responseType === "text") return JSON.parse(xhr.responseText);
    } catch (_) {}
    return null;
  }

  const NativeXhr = window.XMLHttpRequest;
  if (NativeXhr?.prototype) {
    const nativeOpen = NativeXhr.prototype.open;
    const nativeSend = NativeXhr.prototype.send;
    const requests = new WeakMap();
    NativeXhr.prototype.open = function open(method, url, ...args) {
      requests.set(this, { method: String(method).toUpperCase(), url: String(url) });
      return nativeOpen.call(this, method, url, ...args);
    };
    NativeXhr.prototype.send = function send(body) {
      const info = requests.get(this);
      if (info?.method === "POST" && isCommentListRequest(info.url)) {
        body = rewriteSortBody(body);
        this.addEventListener?.("load", () => {
          const payload = readXhrPayload(this);
          if (payload) publishFloors(payload);
        }, { once: true });
      }
      return nativeSend.call(this, body);
    };
  }

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = function fetch(input, init) {
      const url = typeof input === "string" || input instanceof URL ? input : input?.url;
      const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      const isCommentRequest = method === "POST" && isCommentListRequest(url);
      let nextInit = init;
      if (isCommentRequest && isEnabled() && typeof init?.body === "string") {
        nextInit = { ...init, body: rewriteSortBody(init.body) };
      }
      const promise = nativeFetch.call(this, input, nextInit);
      if (isCommentRequest) {
        promise.then((response) => response.clone().json()).then(publishFloors).catch(() => {});
      }
      return promise;
    };
  }

  if (globalThis.__XS_PAGE_SORT_TEST__ === true) {
    globalThis.__XS_PAGE_SORT_TEST__ = { rewriteSortBody, extractFloors, isCommentListRequest, isEnabled, getMode };
  }
})();
