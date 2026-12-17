(function initXinshengDirectoryStore(globalScope) {
  "use strict";

  // v3.2 起，保存目录句柄由扩展自己的 origin 持有：
  // - 设置页负责选择、更换与重新授权；
  // - 后台 service worker 负责读取此句柄并把导出的文件写入本地目录。
  // 内容脚本只通过消息询问目录状态和发起写入，不再直接接触句柄。
  const DB_NAME = "xinsheng-post-exporter-extension";
  const DB_VERSION = 1;
  const STORE_NAME = "handles";
  const DIRECTORY_KEY = "exportDirectory";

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("无法打开保存目录配置"));
    });
  }

  async function readDirectoryHandle() {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(DIRECTORY_KEY);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("无法读取保存目录配置"));
      });
    } finally {
      db.close();
    }
  }

  async function writeDirectoryHandle(handle) {
    if (!handle) throw new TypeError("缺少保存目录句柄");
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).put(handle, DIRECTORY_KEY);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("无法保存目录配置"));
      });
    } finally {
      db.close();
    }
  }

  async function clearDirectoryHandle() {
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).delete(DIRECTORY_KEY);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("无法清除保存目录配置"));
      });
    } finally {
      db.close();
    }
  }

  async function getDirectoryStatus() {
    const handle = await readDirectoryHandle();
    if (!handle) return { selected: false, name: "", permission: "none" };
    let permission = "prompt";
    try {
      permission = await handle.queryPermission({ mode: "readwrite" });
    } catch (_) {}
    return { selected: true, name: handle.name || "", permission };
  }

  const api = Object.freeze({
    readDirectoryHandle,
    writeDirectoryHandle,
    clearDirectoryHandle,
    getDirectoryStatus,
  });

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (globalScope) globalScope.XinshengDirectoryStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
