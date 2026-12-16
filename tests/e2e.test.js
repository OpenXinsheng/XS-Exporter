"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const net = require("node:net");
const crypto = require("node:crypto");

// 测试临时文件固定在项目 .tmp/ 内；受限环境中系统 TEMP 可能不可写。
const PROJECT_ROOT = path.resolve(__dirname, "..");
const EXTENSION_PATH = process.env.EXTENSION_UNDER_TEST ? path.resolve(process.env.EXTENSION_UNDER_TEST) : PROJECT_ROOT;
const TEST_TMP = path.join(PROJECT_ROOT, ".tmp");
const SCREENSHOT_DIR = process.env.CAPTURE_SCREENSHOTS ? path.join(PROJECT_ROOT, "docs", "screenshots") : "";
fs.mkdirSync(TEST_TMP, { recursive: true });
process.env.TMP = TEST_TMP;
process.env.TEMP = TEST_TMP;
process.env.TMPDIR = TEST_TMP;

const { chromium } = require("playwright-core");
const FIXTURES = path.join(__dirname, "fixtures");
const FEEDBACK_URL = "https://openxinsheng.com/t/topic/2300";
const DEFAULT_NAMES = { md: "md", pic: "pic", emoji: "emoji" };

function findChromiumBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    process.env.CHROME_PATH,
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/usr/bin/microsoft-edge",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || "";
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, { timeout = 15000, interval = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

function buildApiData(port, timestamps) {
  const imageBase = `https://xinsheng-image.huawei.com:${port}/assets`;
  const smallUrl = `${imageBase}/small-icon.png`;
  const largeUrl = `${imageBase}/large-photo.png`;
  const coverUrl = `${imageBase}/video-cover.jpg`;
  const rawContent = [
    `<p>E2E 正文：<strong>抓取与清洗沿用原插件</strong>。</p>`,
    `<p>小表情：</p><p>[img::::img-small:::small::]</p>`,
    `<p>大图一：</p><p>[img::::img-large:::one::]</p>`,
    `<p>重复引用同一张大图：</p><p>[img::::img-large:::two::]</p>`,
    `<p>视频卡片：</p><p>[::::video::vid-1::::]</p>`,
  ].join("\n");
  const post = {
    title: "E2E 升级版帖子",
    fields: [
      { fieldType: "CONTENT", fieldName: "内容", fieldValue: rawContent },
      { fieldType: "TITLE_HASHTAG", fieldName: "标题", fieldValue: "E2E 升级版帖子" },
    ],
    createTime: timestamps.post,
    viewCount: 321,
    likeCount: 12,
    dislikeCount: 1,
    commentCount: 2,
    sectionName: "端到端测试分区",
    author: { maskName: "发帖人甲", maskId: "m-author", faceUrl: "" },
    images: [
      { id: "img-small", url: smallUrl, description: "小表情" },
      { id: "img-large", url: largeUrl, description: "大图" },
    ],
    videos: [{ id: "vid-1", imgUrl: coverUrl, fileName: "演示视频", introduction: "视频简介" }],
  };
  const reply = {
    commentReplyId: "r1",
    maskName: "回复者丙",
    maskId: "m-r1",
    createTime: timestamps.reply,
    content: "楼中楼回复 [emoji:smile]",
    likeCount: 1,
    dislikeCount: 0,
  };
  const comments = {
    page: { curPage: 1, pageSize: 50, totalRows: 2, totalPages: 1 },
    emojiData: [{ id: "smile", code: ":smile:", url: smallUrl, name: "微笑", type: "1" }],
    list: [
      {
        commentId: "c1",
        maskName: "评论者乙",
        maskId: "m-c1",
        faceUrl: "",
        createTime: timestamps.c1,
        floor: 2,
        likeCount: 5,
        dislikeCount: 0,
        replyCount: 1,
        content: "一级评论来了 [emoji:smile] <strong>重点</strong>",
        images: [],
        videos: [],
        commentReplyList: {
          page: { curPage: 1, pageSize: 50, totalRows: 1, totalPages: 1 },
          list: [reply],
        },
      },
      {
        commentId: "c2",
        maskName: "评论者丁",
        maskId: "m-c2",
        faceUrl: "",
        createTime: timestamps.c2,
        floor: 3,
        likeCount: 0,
        dislikeCount: 0,
        replyCount: 0,
        content: "<p>第二条评论 [emoji:smile]</p><p>评论内的第二段。</p>",
        images: [],
        videos: [],
        commentReplyList: {
          page: { curPage: 1, pageSize: 50, totalRows: 0, totalPages: 1 },
          list: [],
        },
      },
    ],
  };
  return { post, comments };
}

function buildNoMediaApiData(seconds) {
  return {
    post: {
      title: "E2E 纯文字帖子",
      fields: [{ fieldType: "CONTENT", fieldName: "内容", fieldValue: "<p>只有文字，没有任何图片或表情。</p>" }],
      createTime: seconds,
      viewCount: 7,
      likeCount: 2,
      dislikeCount: 0,
      commentCount: 0,
      sectionName: "端到端测试分区",
      author: { maskName: "发帖人丙", maskId: "m-author3", faceUrl: "" },
      images: [],
      videos: [],
    },
    comments: { page: { curPage: 1, pageSize: 50, totalRows: 0, totalPages: 1 }, emojiData: [], list: [] },
  };
}

function sendResponse(res, status, headers, body) {
  res.writeHead(status, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(body);
}

async function startTestServer() {
  const state = { port: 0, requests: [] };
  const images = {
    "/assets/small-icon.png": { file: "small-icon.png", mime: "image/png" },
    "/assets/large-photo.png": { file: "large-photo.png", mime: "image/png" },
    "/assets/video-cover.jpg": { file: "video-cover.jpg", mime: "image/jpeg" },
  };
  // 模拟真实心声详情页：标题在 DOM，置顶评论只在 DOM 上带 .comment-set-top 标记，
  // 其余内容由 API 提供。这样可验证“API 主数据 + 页面补充置顶标记”的完整流程。
  const mainPageHtml = [
    "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>E2E 心声帖子</title>",
    "<style>body{margin:0;padding:24px;font-family:sans-serif;min-height:2800px}.spacer{height:1350px}.comment-card{min-height:120px;margin:24px 0;padding:14px;border:1px solid #ddd;border-radius:8px}.comment-set-top{display:inline-block;margin-left:8px;color:#e87523}</style></head>",
    "<body><main><h1 class=\"topic-title\"><span class=\"title\">E2E 升级版帖子</span></h1>",
    "<p>这是本地端到端测试页面，不是真实心声内容。</p><div class=\"spacer\"></div>",
    "<section id=\"comments-dom\">",
    "<div class=\"comment-card commment_card_c1\" id=\"comment-c1\">",
    "<div class=\"left\"></div>",
    "<div class=\"comment-header\"><span class=\"user-name\">评论者乙</span><span class=\"nc-floor\"><span class=\"text\">2楼</span></span><span class=\"user-publishTime\">2026-12-16 10:05</span><span class=\"comment-set-top\">置顶</span></div>",
    "<div class=\"comment-content\">DOM 中仅用于补充置顶标记的卡片</div></div>",
    // 只在页面出现、不在常规评论 API 列表中的置顶评论：程序必须对账补回，不能因 API 优先而丢失。
    "<div class=\"comment-card commment_card_domonly\" id=\"comment-domonly\">",
    "<div class=\"left\"></div>",
    "<div class=\"right\"><div class=\"right-top\"><div class=\"comment-content\"><p>只在页面出现的置顶评论</p></div></div></div>",
    "<div class=\"comment-header\"><a class=\"user-name\" href=\"/profile?maskId=m-dom\">页面独有用户</a><span class=\"nc-floor\"><span class=\"text\">1楼</span></span><span class=\"user-publishTime\">2026-12-15 09:00</span><span class=\"comment-set-top\">置顶</span></div>",
    "<div class=\"comment-bottom\"><span class=\"comment-num\">0</span></div></div>",
    "</section></main></body></html>",
  ].join("");
  const noMediaPageHtml = [
    "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>E2E 纯文字帖子</title></head>",
    "<body><main><h1 class=\"topic-title\"><span class=\"title\">E2E 纯文字帖子</span></h1><p>只有文字。</p></main></body></html>",
  ].join("");
  const baseSeconds = Math.floor(Date.UTC(2026, 11, 16, 2, 0, 0) / 1000);
  const server = https.createServer({
    cert: fs.readFileSync(path.join(FIXTURES, "e2e-cert.pem")),
    key: fs.readFileSync(path.join(FIXTURES, "e2e-key.pem")),
  }, (req, res) => {
    const requestUrl = new URL(req.url, `https://${req.headers.host || "127.0.0.1"}`);
    state.requests.push({ at: Date.now(), method: req.method, host: req.headers.host || "", path: requestUrl.pathname });
    if (req.method === "OPTIONS") return sendResponse(res, 204, {}, "");
    if (requestUrl.pathname === "/next/detail/e2e-test" && req.method === "GET") {
      return sendResponse(res, 200, { "Content-Type": "text/html; charset=utf-8" }, mainPageHtml);
    }
    if (requestUrl.pathname === "/next/detail/e2e-no-media" && req.method === "GET") {
      return sendResponse(res, 200, { "Content-Type": "text/html; charset=utf-8" }, noMediaPageHtml);
    }
    if (requestUrl.pathname === "/xsapi/user/posts/e2e-test" && req.method === "GET") {
      const data = buildApiData(state.port, { post: baseSeconds, c1: baseSeconds + 300, reply: baseSeconds + 360, c2: baseSeconds + 420 });
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: data.post }));
    }
    if (requestUrl.pathname === "/xsapi/user/v1/posts/e2e-test/comments/list" && req.method === "POST") {
      req.resume();
      const data = buildApiData(state.port, { post: baseSeconds, c1: baseSeconds + 300, reply: baseSeconds + 360, c2: baseSeconds + 420 });
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: data.comments }));
    }
    if (requestUrl.pathname === "/xsapi/user/posts/e2e-no-media" && req.method === "GET") {
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: buildNoMediaApiData(baseSeconds).post }));
    }
    if (requestUrl.pathname === "/xsapi/user/v1/posts/e2e-no-media/comments/list" && req.method === "POST") {
      req.resume();
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: buildNoMediaApiData(baseSeconds).comments }));
    }
    const image = images[requestUrl.pathname];
    if (image) {
      return sendResponse(res, 200, { "Content-Type": image.mime }, fs.readFileSync(path.join(FIXTURES, image.file)));
    }
    req.resume();
    return sendResponse(res, 404, { "Content-Type": "text/plain; charset=utf-8" }, "not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  state.port = server.address().port;
  const allowedHosts = new Set(["xinsheng.huawei.com", "xinsheng-image.huawei.com"]);
  const proxy = net.createServer((client) => {
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      client.removeListener("data", onData);
      const header = buffer.subarray(0, headerEnd).toString("utf8");
      const requestLine = header.split("\r\n")[0] || "";
      const match = requestLine.match(/^CONNECT\s+([^:\s]+):(\d+)/);
      if (!match || !allowedHosts.has(match[1])) {
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const upstream = net.connect(state.port, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (buffer.length > headerEnd + 4) upstream.write(buffer.subarray(headerEnd + 4));
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    };
    client.on("data", onData);
  });
  await new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  state.proxyPort = proxy.address().port;
  return {
    ...state,
    requests: state.requests,
    close: () => new Promise((resolve) => {
      proxy.close(() => server.close(() => resolve()));
      proxy.closeAllConnections?.();
      server.closeAllConnections?.();
    }),
  };
}

async function readOpfsTree(page, rootName) {
  return page.evaluate(async ({ rootName }) => {
    const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
    async function visit(directory, prefix) {
      const node = { directories: {}, files: {} };
      for await (const [name, handle] of directory.entries()) {
        const current = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === "directory") node.directories[name] = await visit(handle, current);
        else {
          const file = await handle.getFile();
          const buffer = await file.arrayBuffer();
          const entry = { size: buffer.byteLength, sha256: hex(await crypto.subtle.digest("SHA-256", buffer)) };
          if (name.toLowerCase().endsWith(".md")) entry.text = new TextDecoder().decode(buffer);
          node.files[name] = entry;
        }
      }
      return node;
    }
    const opfs = await navigator.storage.getDirectory();
    let root;
    try {
      root = await opfs.getDirectoryHandle(rootName);
    } catch (_) {
      return null;
    }
    return visit(root, "");
  }, { rootName });
}

async function installOpfsExportRoot(page, rootName) {
  return page.evaluate(async (name) => {
    const opfs = await navigator.storage.getDirectory();
    const root = await opfs.getDirectoryHandle(name, { create: true });
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("xinsheng-post-exporter", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("handles")) request.result.createObjectStore("handles");
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("handles", "readwrite");
        transaction.objectStore("handles").put(root, "exportDirectory");
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onerror = () => { db.close(); reject(transaction.error); };
      };
    });
    return root.name;
  }, rootName);
}

async function openSettingsLikeToolbarClick(serviceWorker) {
  // 与 background.js 的 chrome.action.onClicked 使用同一条消息；无头浏览器无法点击浏览器工具栏。
  return serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((item) => item.url && item.url.includes("/next/detail/e2e-test"));
    if (!tab) throw new Error("未找到心声测试帖子标签页");
    await chrome.tabs.sendMessage(tab.id, { type: "XS_OPEN_SETTINGS" });
    return { id: tab.id, url: tab.url };
  });
}

async function storageGet(serviceWorker, keys) {
  return serviceWorker.evaluate((wanted) => new Promise((resolve, reject) => {
    chrome.storage.sync.get(wanted, (items) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(items);
    });
  }), keys);
}

const browserPath = findChromiumBrowser();

test("真实 Chromium 端到端：单一下载按钮、环形动画、工具栏设置页、自定义目录名、图片全部落盘、保留置顶并恢复阅读位置", { timeout: 180000, skip: browserPath ? false : "未找到可加载未打包扩展的 Chromium 系浏览器；可用 BROWSER_PATH 指定 Edge 或 Chrome for Testing" }, async (t) => {
  const profileDir = path.join(TEST_TMP, `e2e-profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(profileDir, { recursive: true });
  if (SCREENSHOT_DIR) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const server = await startTestServer();
  let context = null;
  const dialogs = [];
  const consoleMessages = [];
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      executablePath: browserPath,
      headless: true,
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
      locale: "zh-CN",
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        "--ignore-certificate-errors",
        `--proxy-server=http://127.0.0.1:${server.proxyPort}`,
      ],
      ignoreDefaultArgs: ["--disable-extensions"],
    });

    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) serviceWorker = await context.waitForEvent("serviceworker", { timeout: 20000 });
    const extensionId = new URL(serviceWorker.url()).host;
    t.diagnostic(`extension id: ${extensionId}`);
    const manifestInfo = await serviceWorker.evaluate(() => {
      const manifest = chrome.runtime.getManifest();
      return { version: manifest.version, action: manifest.action, scripts: manifest.content_scripts.flatMap((entry) => [...(entry.js || []), ...(entry.css || [])]) };
    });
    assert.equal(manifestInfo.version, "3.0.1");
    assert.equal(manifestInfo.action.default_popup, undefined, "工具栏图标不再使用 popup，改为打开页内设置面板");
    assert.equal(manifestInfo.scripts.some((name) => /fflate|popup\./.test(name)), false, "安装运行文件不再包含已删除的压缩库和弹窗脚本");
    await serviceWorker.evaluate((settings) => new Promise((resolve, reject) => {
      chrome.storage.sync.set(settings, () => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    }), { filenamePattern: "$title", directoryNames: { ...DEFAULT_NAMES }, settingsSchemaVersion: 5 });
    await serviceWorker.evaluate(() => new Promise((resolve) => chrome.storage.local.clear(resolve)));

    const page = context.pages()[0] || await context.newPage();
    page.on("dialog", async (dialog) => {
      dialogs.push({ type: dialog.type(), message: dialog.message() });
      await dialog.dismiss().catch(() => {});
    });
    page.on("console", (message) => consoleMessages.push(`${message.type()}: ${message.text()}`));
    page.on("pageerror", (error) => consoleMessages.push(`pageerror: ${error.message}`));

    const pageUrl = `https://xinsheng.huawei.com:${server.port}/next/detail/e2e-test`;
    await page.goto(pageUrl, { waitUntil: "domcontentloaded" });
    const root = page.locator("#xs-post-exporter-root");
    const exportButton = page.locator("#xs-post-exporter-root [data-role=\"export\"]");
    await exportButton.waitFor({ state: "visible", timeout: 20000 });

    // 0) 页面只有右下角唯一一个下载按钮：不并入原站固定栏，也不随页面滚动。
    assert.equal(await page.locator("#xs-post-exporter-root button").count(), 1);
    assert.equal(await page.locator("#xs-post-exporter-root [data-role=\"settings\"]").count(), 0);
    assert.equal(await page.locator("#xs-post-exporter-root .xs-exporter-label").count(), 0);
    assert.equal(await page.locator(".xs-exporter-progress, .xs-step").count(), 0);
    assert.equal(await exportButton.getAttribute("aria-label"), "导出 Markdown");
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.id = "fixed-box-id";
      host.className = "fixed-box";
      host.style.cssText = "position:fixed;right:56px;top:300px;width:56px;z-index:990;";
      const nativeButton = document.createElement("div");
      nativeButton.className = "fixed-box-item";
      nativeButton.title = "置底";
      nativeButton.style.cssText = "width:40px;height:40px;margin-top:38px;border-radius:28px;background:#fff;";
      host.appendChild(nativeButton);
      document.body.appendChild(host);
    });
    const layout = await page.evaluate(() => {
      const rootEl = document.getElementById("xs-post-exporter-root");
      const button = rootEl.querySelector("[data-role=\"export\"]");
      const rootStyle = getComputedStyle(rootEl);
      const rect = button.getBoundingClientRect();
      return {
        parentTag: rootEl.parentElement.tagName,
        parentId: rootEl.parentElement.id,
        className: rootEl.className,
        position: rootStyle.position,
        right: rootStyle.right,
        bottom: rootStyle.bottom,
        top: rootStyle.top,
        rightGap: Math.round(window.innerWidth - rect.right),
        bottomGap: Math.round(window.innerHeight - rect.bottom),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    });
    assert.equal(layout.parentTag, "HTML", "按钮直接挂在文档根下，不依赖原站 .fixed-box");
    assert.notEqual(layout.parentId, "fixed-box-id");
    assert.equal(/is-site-integrated|is-fallback/.test(layout.className), false);
    assert.equal(layout.position, "fixed");
    assert.equal(layout.right, "24px");
    assert.equal(layout.bottom, "28px");
    assert.equal(layout.top, "812px", "底部固定定位的容器顶部为 900-28-60");
    assert.equal(layout.rightGap, 32, "44px 按钮位于 60px 容器内，距视口右侧 24+8=32px");
    assert.equal(layout.bottomGap, 36);
    assert.equal(layout.width, 44);
    assert.equal(layout.height, 44);
    await page.evaluate(() => window.scrollTo(0, 260));
    await page.waitForTimeout(120);
    const scrolledLayout = await page.evaluate(() => {
      const button = document.querySelector("#xs-post-exporter-root [data-role=\"export\"]");
      const rect = button.getBoundingClientRect();
      return { scrollY: window.scrollY, rightGap: Math.round(window.innerWidth - rect.right), bottomGap: Math.round(window.innerHeight - rect.bottom), top: Math.round(rect.top) };
    });
    assert.ok(scrolledLayout.scrollY > 0);
    assert.deepEqual({ rightGap: scrolledLayout.rightGap, bottomGap: scrolledLayout.bottomGap }, { rightGap: layout.rightGap, bottomGap: layout.bottomGap });
    await page.evaluate(() => window.scrollTo(0, 0));

    // 1) 未选择目录：不弹旧 alert；按钮变红显示 ✕，自动打开设置页并说明原因；不写任何目录。
    await exportButton.click();
    await page.locator("#xs-post-exporter-settings:not([hidden])").waitFor({ state: "visible", timeout: 10000 });
    await waitUntil(async () => (await root.getAttribute("data-state")) === "error", { label: "未选目录时按钮错误状态" });
    assert.equal(dialogs.length, 0, "失败不再使用浏览器 alert");
    assert.match(await page.locator("#xs-post-exporter-settings [data-role=\"settings-message\"]").textContent(), /导出失败：尚未选择保存目录/);
    assert.match(await page.locator("#xs-post-exporter-settings [data-role=\"directory-name\"]").textContent(), /尚未选择保存根目录/);
    assert.equal(await page.locator("#xs-post-exporter-settings [data-role=\"choose-directory\"]").textContent(), "选择保存根目录");
    assert.equal(await page.locator("#xs-post-exporter-settings [data-role=\"clear-directory\"]").count(), 0);
    assert.equal(await page.evaluate(async () => {
      const opfs = await navigator.storage.getDirectory();
      const names = [];
      for await (const [name] of opfs.entries()) names.push(name);
      return names.length;
    }), 0);
    await page.locator("#xs-post-exporter-settings [data-role=\"close-settings\"]").first().click();
    await page.locator("#xs-post-exporter-root[data-state=\"idle\"]").waitFor({ state: "attached", timeout: 6000 });
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]:not([disabled])").waitFor();

    // 2) 选好 OPFS 根目录后，用与工具栏点击相同的消息打开完整设置页。
    assert.equal(await installOpfsExportRoot(page, "ObsidianVault"), "ObsidianVault");
    await openSettingsLikeToolbarClick(serviceWorker);
    const modal = page.locator("#xs-post-exporter-settings");
    await modal.waitFor({ state: "visible", timeout: 10000 });
    await waitUntil(async () => (await modal.locator("[data-role=\"directory-name\"]").textContent()).includes("ObsidianVault"), { label: "设置页目录状态刷新" });
    assert.match(await modal.locator("[data-role=\"directory-detail\"]").textContent(), /已获得写入权限/);
    assert.equal(await modal.locator("[data-role=\"choose-directory\"]").textContent(), "更换保存根目录");
    assert.match(await modal.locator(".xs-settings-title").textContent(), /心声 Markdown 导出助手/);
    assert.match(await modal.locator(".xs-settings-version").textContent(), /^v3\.0\.1 ·/);
    const modalText = await modal.textContent();
    for (const keyword of ["功能介绍", "保存目录", "命名设置", "Markdown 文件名模板", "自定义目录名", "输出结构与图片规则", "使用方法", "抓取说明", "意见建议讨论请到", FEEDBACK_URL, "鸣谢", "fork 自原作者", "buggg-hfc/xinsheng-exporter"]) {
      assert.ok(modalText.includes(keyword), `完整设置页应包含：${keyword}`);
    }
    assert.equal(await modal.locator("a[href=\"https://openxinsheng.com/t/topic/2300\"]").count(), 1);
    assert.equal(await modal.locator(".xs-settings-feedback a").getAttribute("href"), FEEDBACK_URL);
    assert.equal(await modal.locator(".xs-settings-feedback a").textContent(), FEEDBACK_URL);
    assert.equal(await modal.locator(".xs-settings-credit a").getAttribute("href"), "https://github.com/buggg-hfc/xinsheng-exporter");
    assert.equal(await modal.locator("#exportMode, #exportFormat, #exportVideo, #downloadAttachments, #videoMaxSizeMB, #themeColor, #appearance").count(), 0);
    assert.equal(await modal.locator("[data-role=\"filename-pattern\"]").inputValue(), "$title");
    assert.equal(await modal.locator("[data-dir-key=\"md\"]").inputValue(), "md");
    assert.equal(await modal.locator("[data-dir-key=\"pic\"]").inputValue(), "pic");
    assert.equal(await modal.locator("[data-dir-key=\"emoji\"]").inputValue(), "emoji");
    assert.equal(await modal.locator("[data-role=\"filename-preview\"]").textContent(), "预览：md/帖子标题示例.md");
    const tree = await modal.locator("[data-role=\"output-tree\"]").textContent();
    for (const keyword of ["md/", "emoji/", "pic/", "001.jpg", "002.png", "时间戳_随机ID"]) assert.ok(tree.includes(keyword), `输出结构图应包含：${keyword}`);
    const rulesText = await modal.locator(".xs-settings-rules").textContent();
    assert.ok(rulesText.includes("不再有 Base64 内嵌图片"));
    assert.ok(rulesText.includes("普通小图、大图、视频封面"));
    assert.match(rulesText, /没有普通图片时不创建图片目录/);
    assert.equal(await modal.locator("[data-role=\"close-settings\"]").count(), 1);
    if (SCREENSHOT_DIR) {
      await page.locator("#xs-post-exporter-settings .xs-settings-dialog").screenshot({ path: path.join(SCREENSHOT_DIR, "settings-overview.png"), timeout: 15000, animations: "disabled" });
    }
    await modal.locator("[data-role=\"close-settings\"]").click();
    await modal.waitFor({ state: "hidden" });
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]:not([disabled])").waitFor();

    // 3) 第一次导出（默认 md/pic/emoji）：观察按钮环形进度、完成一整圈后 ✓，页面 API 阶段静止、结束后恢复阅读位置。
    await page.evaluate(() => window.scrollTo(0, 420));
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const rootEl = document.getElementById("xs-post-exporter-root");
      const probe = { states: [], scrollEvents: [], initialScrollY: window.scrollY, initialHistoryLength: history.length, initialUrl: location.href };
      window.__xsExportMarker = "alive";
      window.__xsProbe = probe;
      const record = () => {
        const entry = { state: rootEl.dataset.state, progress: Number(rootEl.dataset.progress || 0) };
        const last = probe.states[probe.states.length - 1];
        if (!last || last.state !== entry.state || last.progress !== entry.progress) probe.states.push(entry);
      };
      record();
      probe.observer = new MutationObserver(record);
      probe.observer.observe(rootEl, { attributes: true, attributeFilter: ["data-state", "data-progress"] });
      window.addEventListener("scroll", () => {
        probe.scrollEvents.push({ at: Date.now(), y: window.scrollY });
      }, { passive: true });
    });
    const dialogsBeforeExport = dialogs.length;
    // 直接触发按钮点击，避免测试驱动在点击前做 scrollIntoViewIfNeeded 干扰页面静止观测。
    await page.evaluate(() => {
      window.__xsProbe.scrollEvents.length = 0;
      document.querySelector("#xs-post-exporter-root [data-role=\"export\"]").click();
    });
    await page.waitForFunction(() => {
      const state = document.getElementById("xs-post-exporter-root")?.dataset.state;
      return state === "exporting" || state === "success";
    }, { timeout: 5000 });
    let firstTree = null;
    await waitUntil(async () => {
      if (dialogs.length > dialogsBeforeExport) throw new Error(`导出出现意外对话框：${dialogs[dialogs.length - 1].message}`);
      firstTree = await readOpfsTree(page, "ObsidianVault");
      const mdFiles = firstTree?.directories?.md?.files || {};
      const md = mdFiles["E2E 升级版帖子.md"];
      const picDirs = Object.values(firstTree?.directories?.pic?.directories || {});
      const picsStable = picDirs.length === 1 && picDirs.every((entry) => {
        const names = Object.keys(entry.files || {}).sort();
        return names.length === 3 && names[0] === "001.jpg" && names[1] === "002.png" && names[2] === "003.png";
      });
      return Object.keys(mdFiles).length >= 1 && md?.text?.endsWith("\n") && picsStable
        && Object.keys(firstTree?.directories?.emoji?.files || {}).length === 1 ? firstTree : null;
    }, { timeout: 45000, interval: 120, label: "第一次导出的文件" });
    await page.waitForFunction(() => document.getElementById("xs-post-exporter-root")?.dataset.state === "success", { timeout: 10000 });
    // 完成态：外圈执行 xs-ring-lap 动画（重新走满一圈），随后显示 ✓。
    const successStyle = await page.evaluate(() => {
      const rootEl = document.getElementById("xs-post-exporter-root");
      const ring = rootEl.querySelector(".xs-export-ring-value");
      return {
        state: rootEl.dataset.state,
        progress: rootEl.dataset.progress,
        ringAnimation: getComputedStyle(ring).animationName,
        ringDuration: getComputedStyle(ring).animationDuration,
        ringOpacity: getComputedStyle(rootEl.querySelector(".xs-export-ring")).opacity,
        ringColor: getComputedStyle(ring).stroke,
        checkTransitionDelay: getComputedStyle(rootEl.querySelector(".xs-export-icon-check")).transitionDelay,
        buttonDisabled: rootEl.querySelector("[data-role=\"export\"]").disabled,
        title: rootEl.querySelector("[data-role=\"export\"]").title,
      };
    });
    assert.equal(successStyle.state, "success");
    assert.equal(successStyle.progress, "100");
    assert.ok(successStyle.ringAnimation.includes("xs-ring-lap"), `完成时应绕按钮走满一圈，实际 animation=${successStyle.ringAnimation}`);
    assert.equal(successStyle.ringDuration, "0.82s");
    assert.equal(successStyle.ringOpacity, "1");
    assert.equal(successStyle.buttonDisabled, false);
    assert.equal(successStyle.title, "导出完成");
    assert.ok(successStyle.checkTransitionDelay.includes("0.36s"));
    await waitUntil(async () => (await page.evaluate(() => getComputedStyle(document.querySelector("#xs-post-exporter-root .xs-export-icon-check")).opacity)) === "1", { timeout: 1500, interval: 50, label: "完成后 ✓ 显示" });
    await waitUntil(async () => (await page.evaluate(() => getComputedStyle(document.querySelector("#xs-post-exporter-root .xs-export-icon-download")).opacity)) === "0", { timeout: 1000, interval: 50, label: "完成后隐藏下载图标" });
    if (SCREENSHOT_DIR) {
      await page.locator("#xs-post-exporter-root").screenshot({ path: path.join(SCREENSHOT_DIR, "button-success.png"), omitBackground: true, timeout: 15000, animations: "disabled" });
    }
    const probe = await page.evaluate(() => {
      const value = window.__xsProbe;
      return {
        states: value.states,
        scrollEvents: value.scrollEvents,
        initialScrollY: value.initialScrollY,
        finalScrollY: window.scrollY,
        marker: window.__xsExportMarker,
        historyLength: history.length,
        initialHistoryLength: value.initialHistoryLength,
        url: location.href,
        initialUrl: value.initialUrl,
      };
    });
    const exportingStates = probe.states.filter((entry) => entry.state === "exporting");
    assert.ok(exportingStates.length >= 2, `导出期间应持续更新环形进度，实际记录：${JSON.stringify(probe.states)}`);
    const progresses = exportingStates.map((entry) => entry.progress);
    assert.ok(progresses.some((value) => value > 0 && value < 100), `应观察到中途进度，实际：${progresses.join(",")}`);
    for (let index = 1; index < progresses.length; index++) assert.ok(progresses[index] >= progresses[index - 1], "环形进度应单调递增");
    assert.equal(probe.states.some((entry) => entry.state === "error"), false);
    assert.equal(probe.marker, "alive", "导出不应刷新或重载页面");
    assert.equal(probe.historyLength, probe.initialHistoryLength, "导出不应跳转或新增历史记录");
    assert.equal(probe.url, probe.initialUrl);
    assert.equal(Math.round(probe.initialScrollY), 420);
    assert.ok(Math.abs(probe.finalScrollY - 420) <= 1, `结束应恢复原阅读位置，实际 ${probe.finalScrollY}`);
    assert.ok(probe.scrollEvents.length > 0, "完整流程中页面补充抓取需要预热评论区，应确实发生过滚动");
    const lastApiRequestAt = Math.max(...server.requests.filter((request) => request.path.startsWith("/xsapi/")).map((request) => request.at));
    assert.ok(probe.scrollEvents[0].at >= lastApiRequestAt, `API 请求阶段页面必须保持静止：首次滚动 ${probe.scrollEvents[0].at}，最后 API 请求 ${lastApiRequestAt}，滚动记录 ${JSON.stringify(probe.scrollEvents.slice(0, 5))}`);
    await waitUntil(async () => (await root.getAttribute("data-state")) === "idle", { timeout: 6000, interval: 100, label: "完成动画结束后按钮复位" });
    assert.equal(await page.locator(".xs-exporter-progress, .xs-exporter-notice.is-visible").count(), 0);
    assert.equal(dialogs.length, dialogsBeforeExport, "正常导出不应触发任何 alert");
    assert.equal(server.requests.some((request) => request.path.startsWith("/next/pic/") || request.path.startsWith("/next/图库/")), false, "相对图片路径不应向心声站点发出虚假请求");

    // 3.1) 默认目录输出：全部普通图片落盘，不再有任何 Base64 图片；置顶标记保留。
    assert.deepEqual(Object.keys(firstTree.files), []);
    assert.deepEqual(Object.keys(firstTree.directories).sort(), ["emoji", "md", "pic"]);
    const firstMdName = "E2E 升级版帖子.md";
    const firstMarkdown = firstTree.directories.md.files[firstMdName].text;
    assert.deepEqual(Object.keys(firstTree.directories.md.files), [firstMdName]);
    assert.ok(firstMarkdown.startsWith("# E2E 升级版帖子\n"));
    assert.match(firstMarkdown, /## 正文/);
    assert.ok(firstMarkdown.includes("**抓取与清洗沿用原插件**"));
    const picFolders = Object.keys(firstTree.directories.pic.directories);
    assert.equal(picFolders.length, 1);
    const firstFolder = picFolders[0];
    assert.match(firstFolder, /^\d{13}_[0-9a-f]{8}$/);
    const firstPics = firstTree.directories.pic.directories[firstFolder];
    assert.deepEqual(Object.keys(firstPics.files).sort(), ["001.jpg", "002.png", "003.png"]);
    assert.equal(firstPics.files["001.jpg"].sha256, sha256File(path.join(FIXTURES, "video-cover.jpg")));
    assert.equal(firstPics.files["002.png"].sha256, sha256File(path.join(FIXTURES, "small-icon.png")));
    assert.equal(firstPics.files["003.png"].sha256, sha256File(path.join(FIXTURES, "large-photo.png")));
    const emojiNames = Object.keys(firstTree.directories.emoji.files);
    assert.equal(emojiNames.length, 1);
    const emojiName = emojiNames[0];
    assert.match(emojiName, /^emoji-[0-9a-f]{32}\.png$/);
    assert.equal(firstTree.directories.emoji.files[emojiName].sha256, sha256File(path.join(FIXTURES, "small-icon.png")));
    assert.equal(firstPics.files["002.png"].sha256, firstTree.directories.emoji.files[emojiName].sha256, "同一张小图作为普通图片进入帖子图片目录，作为表情进入公共表情目录");
    const smallBase64 = fs.readFileSync(path.join(FIXTURES, "small-icon.png")).toString("base64");
    const smallDataUrl = `data:image/png;base64,${smallBase64}`;
    const emojiSrc = `../emoji/${emojiName}`;
    const emojiHtml = `<img src="${emojiSrc}" alt="微笑" width="16" height="16" style="width:1em;height:1em;max-width:none;vertical-align:-0.15em;display:inline-block;" />`;
    assert.equal(firstMarkdown.includes("data:image/"), false, "Markdown 中不应再有 Base64 图片");
    assert.equal(firstMarkdown.includes("base64,"), false);
    assert.equal(firstMarkdown.includes(smallDataUrl), false);
    assert.ok(firstMarkdown.includes(`![小表情](../pic/${firstFolder}/002.png)`), "普通小图也保存到图片目录并用相对路径引用");
    assert.ok(firstMarkdown.includes(`![演示视频封面](../pic/${firstFolder}/001.jpg)`));
    assert.ok(firstMarkdown.includes("**演示视频**"));
    assert.ok(firstMarkdown.includes("视频简介"));
    assert.equal(firstMarkdown.split(`![大图](../pic/${firstFolder}/003.png)`).length - 1, 2, "同一张大图的两次引用复用同一文件");
    assert.equal(firstMarkdown.split(emojiHtml).length - 1, 3, "三处表情引用公共 emoji 下的同一文件");
    assert.equal(firstMarkdown.includes("![微笑]("), false);
    assert.equal(firstMarkdown.includes("data:video"), false);
    assert.equal(firstMarkdown.includes("xinsheng-image.huawei.com"), false);
    assert.equal(firstMarkdown.includes("压缩包"), false);
    assert.equal(firstMarkdown.includes(".html"), false);
    // 置顶标记来自页面补充，不能因为 API 优先而丢失；最终仍恢复原评论页与阅读位置。
    assert.match(firstMarkdown, /^1\. 置顶 · 评论者乙 · 2楼 · \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 点赞 5 · 回复 1  \n    一级评论来了 <img src="\.\.\/emoji\/emoji-[0-9a-f]{32}\.png" alt="微笑" width="16" height="16" style="width:1em;height:1em;max-width:none;vertical-align:-0\.15em;display:inline-block;" \/> \*\*重点\*\*$/m);
    assert.match(firstMarkdown, /^    1\. 回复者丙 · \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 点赞 1  \n        楼中楼回复 <img src="\.\.\/emoji\/emoji-[0-9a-f]{32}\.png" alt="微笑"/m);
    assert.match(firstMarkdown, /^2\. 置顶 · 页面独有用户 · 1楼 · 2026-12-15 09:00  \n    只在页面出现的置顶评论$/m, "只在页面 DOM 出现的置顶评论必须被对账补回");
    assert.match(firstMarkdown, /^3\. 评论者丁 · 3楼 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}  \n    第二条评论 <img src="\.\.\/emoji\/emoji-[0-9a-f]{32}\.png" alt="微笑"[^\n]*\/>  \n    评论内的第二段。$/m, "评论内相邻段落应使用硬换行紧凑排版");
    assert.equal(firstMarkdown.includes("第二条评论") && firstMarkdown.includes("\n\n    评论内的第二段。"), false, "评论内部段落之间不应再有空行");
    assert.equal(firstMarkdown.includes("**评论者乙**"), false);
    assert.equal(firstMarkdown.includes("**回复者丙**"), false);
    assert.equal(firstMarkdown.includes("👍"), false);
    assert.equal(firstMarkdown.includes("- 评论者乙"), false);
    assert.equal(firstMarkdown.includes("> 回复者丙"), false);
    assert.equal(firstMarkdown.includes("### 2楼"), false);
    assert.ok(firstMarkdown.includes("**重点**"));
    const relativeImages = Array.from(firstMarkdown.matchAll(/!\[[^\]]*\]\((\.\.\/pic\/[^)]+)\)/g), (match) => match[1]);
    assert.equal(relativeImages.length, 4);
    for (const relative of relativeImages) {
      assert.equal(relative.startsWith("../pic/"), true);
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(`md/${firstMdName}`), relative));
      assert.equal(path.posix.dirname(resolved), `pic/${firstFolder}`);
      assert.ok(Object.prototype.hasOwnProperty.call(firstPics.files, path.posix.basename(resolved)), `${relative} 必须指向已保存图片`);
    }
    const emojiImageSources = Array.from(firstMarkdown.matchAll(/<img src="(\.\.\/emoji\/[^"]+)"/g), (match) => match[1]);
    assert.deepEqual([...new Set(emojiImageSources)], [emojiSrc]);
    assert.equal(path.posix.normalize(path.posix.join("md", emojiSrc)), `emoji/${emojiName}`);
    t.diagnostic(`首次导出：md/${firstMdName}；图片目录 pic/${firstFolder} 保存 3 张（含小图与视频封面）；表情复用在 emoji/${emojiName}；API 评论置顶标记与页面独有置顶评论均保留`);

    // 4) 在完整设置页中修改文件名模板与三个目录名；非法/重名不保存，合法值实时预览并持久化。
    await openSettingsLikeToolbarClick(serviceWorker);
    await modal.waitFor({ state: "visible", timeout: 10000 });
    const patternInput = modal.locator("[data-role=\"filename-pattern\"]");
    await waitUntil(async () => (await patternInput.inputValue()) === "$title", { label: "设置页载入文件名模板" });
    await patternInput.fill("$author-$title");
    await waitUntil(async () => (await modal.locator("[data-role=\"filename-preview\"]").textContent()) === "预览：md/张三-帖子标题示例.md", { label: "文件名模板预览" });
    await waitUntil(async () => (await modal.locator("[data-role=\"settings-message\"]").textContent()) === "设置已保存", { label: "文件名模板保存提示" });
    assert.equal((await storageGet(serviceWorker, "filenamePattern")).filenamePattern, "$author-$title");
    // 点击变量按钮插入到光标处
    await patternInput.fill("$title");
    await patternInput.evaluate((input) => { input.focus(); input.setSelectionRange(0, 0); });
    await modal.locator("[data-var=\"$uuid\"]").click();
    assert.equal(await patternInput.inputValue(), "$uuid$title");
    await waitUntil(async () => (await modal.locator("[data-role=\"settings-message\"]").textContent()) === "设置已保存", { label: "变量插入后保存" });
    await patternInput.fill("$author-$title");
    await waitUntil(async () => (await modal.locator("[data-role=\"settings-message\"]").textContent()) === "已保存" || (await modal.locator("[data-role=\"settings-message\"]").textContent()) === "设置已保存", { label: "模板再次保存" });
    await waitUntil(async () => (await storageGet(serviceWorker, "filenamePattern")).filenamePattern === "$author-$title", { label: "模板写入 storage" });

    const dirInputs = { md: modal.locator("[data-dir-key=\"md\"]"), pic: modal.locator("[data-dir-key=\"pic\"]"), emoji: modal.locator("[data-dir-key=\"emoji\"]") };
    await dirInputs.md.fill("笔记");
    await dirInputs.emoji.fill("表情");
    await dirInputs.pic.fill("图库");
    const customNames = { md: "笔记", pic: "图库", emoji: "表情" };
    const sameDirectoryNames = (actual, expected) => Boolean(actual) && ["md", "pic", "emoji"].every((key) => actual[key] === expected[key]);
    await waitUntil(async () => sameDirectoryNames((await storageGet(serviceWorker, "directoryNames")).directoryNames, customNames), { label: "自定义目录名写入 storage" });
    await waitUntil(async () => (await modal.locator("[data-role=\"filename-preview\"]").textContent()) === "预览：笔记/张三-帖子标题示例.md", { label: "自定义目录名实时预览" });
    const customTree = await modal.locator("[data-role=\"output-tree\"]").textContent();
    for (const keyword of ["笔记/", "图库/", "表情/"]) assert.ok(customTree.includes(keyword), `输出结构图应随目录名更新：${keyword}`);
    assert.equal(customTree.includes("md/"), false);
    // 重名必须报错且不覆盖已保存设置。
    await dirInputs.pic.fill("笔记");
    await modal.locator("[data-role=\"directory-names-error\"]").waitFor({ state: "visible" });
    assert.match(await modal.locator("[data-role=\"directory-names-error\"]").textContent(), /不能相同/);
    await page.waitForTimeout(420);
    assert.deepEqual((await storageGet(serviceWorker, "directoryNames")).directoryNames, customNames, "非法目录名不应被保存");
    assert.equal((await storageGet(serviceWorker, "filenamePattern")).filenamePattern, "$author-$title");
    await dirInputs.pic.fill("图库");
    await modal.locator("[data-role=\"directory-names-error\"]").waitFor({ state: "hidden" });
    await waitUntil(async () => sameDirectoryNames((await storageGet(serviceWorker, "directoryNames")).directoryNames, customNames), { label: "修正后的目录名保存" });
    if (SCREENSHOT_DIR) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.locator("#xs-post-exporter-settings .xs-settings-dialog").screenshot({ path: path.join(SCREENSHOT_DIR, "settings-custom-names.png"), timeout: 15000, animations: "disabled" });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    await modal.locator("[data-role=\"close-settings\"]").click();
    await modal.waitFor({ state: "hidden" });
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]:not([disabled])").waitFor();

    // 5) 再次导出：写入自定义目录；文件名模板生效；旧目录与旧文件不受影响。
    await page.locator("#xs-post-exporter-root[data-state=\"idle\"]").waitFor({ state: "attached", timeout: 5000 });
    const dialogsBeforeSecond = dialogs.length;
    await exportButton.click();
    let secondTree = null;
    const secondMdName = "发帖人甲-E2E 升级版帖子.md";
    await waitUntil(async () => {
      if (dialogs.length > dialogsBeforeSecond) throw new Error(`第二次导出出现意外对话框：${dialogs[dialogs.length - 1].message}`);
      secondTree = await readOpfsTree(page, "ObsidianVault");
      const customMd = secondTree?.directories?.["笔记"]?.files?.[secondMdName];
      const customPics = secondTree?.directories?.["图库"]?.directories || {};
      const folders = Object.keys(customPics);
      const readyPics = folders.length === 1 && Object.keys(customPics[folders[0]].files || {}).sort().join(",") === "001.jpg,002.png,003.png";
      const readyEmoji = Object.keys(secondTree?.directories?.["表情"]?.files || {}).length === 1;
      return customMd?.text?.endsWith("\n") && readyPics && readyEmoji ? secondTree : null;
    }, { timeout: 45000, interval: 120, label: "自定义目录名的第二次导出" });
    await page.waitForFunction(() => document.getElementById("xs-post-exporter-root")?.dataset.state === "success", { timeout: 10000 });
    assert.deepEqual(Object.keys(secondTree.directories).sort(), ["emoji", "md", "pic", "图库", "笔记", "表情"].sort());
    // 旧默认目录保持第一次导出的内容不变。
    assert.deepEqual(Object.keys(secondTree.directories.md.files), [firstMdName]);
    assert.equal(secondTree.directories.md.files[firstMdName].text, firstMarkdown, "第一次导出的 Markdown 不应被覆盖或改写");
    assert.deepEqual(Object.keys(secondTree.directories.pic.directories), [firstFolder]);
    assert.equal(secondTree.directories.pic.directories[firstFolder].files["003.png"].sha256, firstPics.files["003.png"].sha256);
    assert.deepEqual(Object.keys(secondTree.directories.emoji.files), [emojiName]);
    // 自定义目录按自定义名称创建并包含正确字节。
    assert.deepEqual(Object.keys(secondTree.directories["笔记"].files), [secondMdName]);
    const customFolder = Object.keys(secondTree.directories["图库"].directories)[0];
    assert.match(customFolder, /^\d{13}_[0-9a-f]{8}$/);
    assert.notEqual(customFolder, firstFolder);
    const customPics = secondTree.directories["图库"].directories[customFolder];
    assert.deepEqual(Object.keys(customPics.files).sort(), ["001.jpg", "002.png", "003.png"]);
    assert.equal(customPics.files["001.jpg"].sha256, sha256File(path.join(FIXTURES, "video-cover.jpg")));
    assert.equal(customPics.files["002.png"].sha256, sha256File(path.join(FIXTURES, "small-icon.png")));
    assert.equal(customPics.files["003.png"].sha256, sha256File(path.join(FIXTURES, "large-photo.png")));
    assert.deepEqual(Object.keys(secondTree.directories["表情"].files), [emojiName]);
    assert.equal(secondTree.directories["表情"].files[emojiName].sha256, sha256File(path.join(FIXTURES, "small-icon.png")));
    const secondMarkdown = secondTree.directories["笔记"].files[secondMdName].text;
    const customEmojiSrc = `../表情/${emojiName}`;
    const customEmojiHtml = `<img src="${customEmojiSrc}" alt="微笑" width="16" height="16" style="width:1em;height:1em;max-width:none;vertical-align:-0.15em;display:inline-block;" />`;
    assert.ok(secondMarkdown.includes(`![小表情](../图库/${customFolder}/002.png)`));
    assert.ok(secondMarkdown.includes(`![演示视频封面](../图库/${customFolder}/001.jpg)`));
    assert.equal(secondMarkdown.split(`![大图](../图库/${customFolder}/003.png)`).length - 1, 2);
    assert.equal(secondMarkdown.split(customEmojiHtml).length - 1, 3);
    assert.equal(secondMarkdown.includes("../pic/"), false, "自定义图片目录后不再引用默认 pic");
    assert.equal(secondMarkdown.includes("../emoji/"), false, "自定义表情目录后不再引用默认 emoji");
    assert.equal(secondMarkdown.includes("data:image/"), false);
    assert.equal(secondMarkdown.includes("base64,"), false);
    assert.match(secondMarkdown, /^1\. 置顶 · 评论者乙 · 2楼 · /m);
    for (const relative of Array.from(secondMarkdown.matchAll(/!\[[^\]]*\]\((\.\.\/图库\/[^)]+)\)/g), (match) => match[1])) {
      const resolved = path.posix.normalize(path.posix.join("笔记", relative));
      assert.equal(path.posix.dirname(resolved), `图库/${customFolder}`);
      assert.ok(Object.prototype.hasOwnProperty.call(customPics.files, path.posix.basename(resolved)));
    }
    assert.equal(dialogs.length, dialogsBeforeSecond, "第二次导出也不应触发浏览器对话框");
    t.diagnostic(`自定义导出：笔记/${secondMdName}；图库/${customFolder}；表情/${emojiName}；旧 md/pic/emoji 未受影响`);

    // 6) 没有任何图片/表情的帖子：只创建自定义前的默认 Markdown 目录，不产生空的图片或表情目录。
    const textPage = await context.newPage();
    textPage.on("dialog", async (dialog) => {
      dialogs.push({ type: dialog.type(), message: dialog.message() });
      await dialog.dismiss().catch(() => {});
    });
    textPage.on("pageerror", (error) => consoleMessages.push(`pageerror: ${error.message}`));
    await textPage.goto(`https://xinsheng.huawei.com:${server.port}/next/detail/e2e-no-media`, { waitUntil: "domcontentloaded" });
    await textPage.locator("#xs-post-exporter-root [data-role=\"export\"]").waitFor({ state: "visible", timeout: 20000 });
    assert.equal(await textPage.locator("#xs-post-exporter-root button").count(), 1);
    assert.equal(await installOpfsExportRoot(textPage, "TextVault"), "TextVault");
    const dialogsBeforeText = dialogs.length;
    await textPage.locator("#xs-post-exporter-root [data-role=\"export\"]").click();
    let textTree = null;
    // 设置是全局共用的：上一页保存的自定义目录名与文件名模板同样作用于新帖子和新标签页。
    const textMdName = "发帖人丙-E2E 纯文字帖子.md";
    await waitUntil(async () => {
      if (dialogs.length > dialogsBeforeText) throw new Error(`纯文字帖子导出出现意外对话框：${dialogs[dialogs.length - 1].message}`);
      textTree = await readOpfsTree(textPage, "TextVault");
      const textMd = textTree?.directories?.["笔记"]?.files?.[textMdName];
      return textTree && textMd?.text?.endsWith("\n") ? textTree : null;
    }, { timeout: 30000, interval: 120, label: "纯文字帖子的 Markdown" });
    await textPage.waitForFunction(() => document.getElementById("xs-post-exporter-root")?.dataset.state === "success", { timeout: 10000 });
    assert.deepEqual(Object.keys(textTree.directories), ["笔记"], "没有普通图片不创建图库目录，没有表情不创建表情目录，也没有空帖子子目录");
    assert.deepEqual(Object.keys(textTree.directories["笔记"].files), [textMdName]);
    assert.deepEqual(Object.keys(textTree.directories["笔记"].directories), []);
    const textMarkdown = textTree.directories["笔记"].files[textMdName].text;
    assert.ok(textMarkdown.startsWith("# E2E 纯文字帖子\n"));
    assert.ok(textMarkdown.includes("只有文字，没有任何图片或表情。"));
    assert.equal(textMarkdown.includes("data:image/"), false);
    assert.equal(textMarkdown.includes("../图库/"), false);
    assert.equal(textMarkdown.includes("../表情/"), false);
    await textPage.close();
    t.diagnostic("纯文字帖子：只生成自定义 笔记/发帖人丙-E2E 纯文字帖子.md，未创建图库/或表情/");

    t.diagnostic(`server requests: ${server.requests.length}; page errors: ${consoleMessages.filter((line) => line.startsWith("pageerror:")).length}`);
    assert.equal(consoleMessages.filter((line) => line.startsWith("pageerror:")).length, 0, "页面不应出现未捕获脚本错误");
    assert.equal(dialogs.length, 0, "整个流程不应出现浏览器 alert/confirm 对话框");
  } catch (error) {
    t.diagnostic(`dialogs: ${JSON.stringify(dialogs)}`);
    t.diagnostic(`console (last 40): ${JSON.stringify(consoleMessages.slice(-40))}`);
    t.diagnostic(`server requests (last 30): ${JSON.stringify(server.requests.slice(-30))}`);
    throw error;
  } finally {
    try { await context?.close(); } catch (_) {}
    try { await server.close(); } catch (_) {}
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 });
        break;
      } catch (_) {
        await sleep(250);
      }
    }
  }
});
