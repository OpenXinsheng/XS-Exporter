"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const net = require("node:net");
const crypto = require("node:crypto");

// 把测试临时文件固定在项目 .tmp/ 内；受限环境中系统 TEMP 可能不可写，
// Playwright 也需要在这里创建浏览器产物与临时目录。
const PROJECT_ROOT = path.resolve(__dirname, "..");
// 默认测试仓库源码；设置 EXTENSION_UNDER_TEST 可改为测试最终 dist 目录（验证压缩包解压后的真实交付物）。
const EXTENSION_PATH = process.env.EXTENSION_UNDER_TEST
  ? path.resolve(process.env.EXTENSION_UNDER_TEST)
  : PROJECT_ROOT;
const TEST_TMP = path.join(PROJECT_ROOT, ".tmp");
const SCREENSHOT_DIR = process.env.CAPTURE_SCREENSHOTS ? path.join(PROJECT_ROOT, "docs", "screenshots") : "";
fs.mkdirSync(TEST_TMP, { recursive: true });
process.env.TMP = TEST_TMP;
process.env.TEMP = TEST_TMP;
process.env.TMPDIR = TEST_TMP;

const { chromium } = require("playwright-core");

const FIXTURES = path.join(__dirname, "fixtures");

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
    videos: [
      { id: "vid-1", imgUrl: coverUrl, fileName: "演示视频", introduction: "视频简介" },
    ],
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
    emojiData: [
      { id: "smile", code: ":smile:", url: smallUrl, name: "微笑", type: "1" },
    ],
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
        content: "第二条评论 [emoji:smile]",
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

function buildSmallOnlyApiData(port) {
  const smallUrl = `https://xinsheng-image.huawei.com:${port}/assets/small-icon.png`;
  const base = Math.floor(Date.UTC(2026, 11, 16, 2, 0, 0) / 1000);
  return {
    post: {
      title: "E2E 无大图帖子",
      fields: [
        { fieldType: "CONTENT", fieldName: "内容", fieldValue: "<p>只有文字和一张小表情，没有大图：</p><p>[img::::img-small:::small::]</p>" },
      ],
      createTime: base,
      viewCount: 12,
      likeCount: 3,
      dislikeCount: 0,
      commentCount: 0,
      sectionName: "端到端测试分区",
      author: { maskName: "发帖人乙", maskId: "m-author2", faceUrl: "" },
      images: [{ id: "img-small", url: smallUrl, description: "小表情" }],
      videos: [],
    },
    comments: {
      page: { curPage: 1, pageSize: 50, totalRows: 0, totalPages: 1 },
      emojiData: [],
      list: [],
    },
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
  const pageHtml = [
    "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>E2E 心声帖子</title></head>",
    "<body><main><h1 class=\"topic-title\"><span class=\"title\">E2E 升级版帖子</span></h1>",
    "<p>这是本地端到端测试页面，不是真实心声内容。</p></main></body></html>",
  ].join("");
  const server = https.createServer({
    cert: fs.readFileSync(path.join(FIXTURES, "e2e-cert.pem")),
    key: fs.readFileSync(path.join(FIXTURES, "e2e-key.pem")),
  }, (req, res) => {
    const requestUrl = new URL(req.url, `https://${req.headers.host || "127.0.0.1"}`);
    state.requests.push({ method: req.method, host: req.headers.host || "", path: requestUrl.pathname });
    if (req.method === "OPTIONS") return sendResponse(res, 204, {}, "");
    if (requestUrl.pathname === "/next/detail/e2e-test" && req.method === "GET") {
      return sendResponse(res, 200, { "Content-Type": "text/html; charset=utf-8" }, pageHtml);
    }
    if (requestUrl.pathname === "/next/detail/e2e-no-pic" && req.method === "GET") {
      return sendResponse(res, 200, { "Content-Type": "text/html; charset=utf-8" }, pageHtml);
    }
    if (requestUrl.pathname === "/xsapi/user/posts/e2e-test" && req.method === "GET") {
      const base = Math.floor(Date.UTC(2026, 11, 16, 2, 0, 0) / 1000);
      const data = buildApiData(state.port, { post: base, c1: base + 300, reply: base + 360, c2: base + 420 });
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: data.post }));
    }
    if (requestUrl.pathname === "/xsapi/user/v1/posts/e2e-test/comments/list" && req.method === "POST") {
      req.resume();
      const base = Math.floor(Date.UTC(2026, 11, 16, 2, 0, 0) / 1000);
      const data = buildApiData(state.port, { post: base, c1: base + 300, reply: base + 360, c2: base + 420 });
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: data.comments }));
    }
    if (requestUrl.pathname === "/xsapi/user/posts/e2e-no-pic" && req.method === "GET") {
      const data = buildSmallOnlyApiData(state.port);
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: data.post }));
    }
    if (requestUrl.pathname === "/xsapi/user/v1/posts/e2e-no-pic/comments/list" && req.method === "POST") {
      req.resume();
      const data = buildSmallOnlyApiData(state.port);
      return sendResponse(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify({ status: "0", data: data.comments }));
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
  // 使用 Edge/Chromium 时，品牌版可能忽略 host-resolver-rules；这里用本地
  // HTTP CONNECT 代理把 https://xinsheng*.huawei.com:<测试端口> 隧道到本机 HTTPS 服务。
  // 这样页面 URL、Origin 和扩展匹配规则仍与真实心声域名一致，不修改 hosts 或系统代理。
  const allowedHosts = new Set(["xinsheng.huawei.com", "xinsheng-image.huawei.com"]);
  const proxy = net.createServer((client) => {
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (buffer.length > 65536) client.destroy();
        return;
      }
      client.off("data", onData);
      const head = buffer.subarray(0, headerEnd).toString("latin1");
      const requestLine = head.split("\r\n")[0] || "";
      const match = /^CONNECT\s+([^:\s]+):(\d+)\s+HTTP\/1\.[01]$/i.exec(requestLine);
      if (!match || !allowedHosts.has(match[1].toLowerCase()) || Number(match[2]) !== state.port) {
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const upstream = net.connect({ host: "127.0.0.1", port: state.port }, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        const rest = buffer.subarray(headerEnd + 4);
        if (rest.length) upstream.write(rest);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
    };
    client.on("data", onData);
    client.on("error", () => {});
  });
  await new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  state.proxyPort = proxy.address().port;
  state.close = async () => {
    proxy.closeAllConnections?.();
    await new Promise((resolve) => proxy.close(() => resolve()));
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return state;
}

async function readOpfsTree(page, rootName) {
  return page.evaluate(async ({ rootName }) => {
    const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
    async function visit(directory, prefix) {
      const node = { directories: {}, files: {} };
      for await (const [name, handle] of directory.entries()) {
        const current = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === "directory") {
          node.directories[name] = await visit(handle, current);
        } else {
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

const browserPath = findChromiumBrowser();

test("真实 Chromium 浏览器扩展端到端：目录授权、Markdown 导出、图片分流、弹窗设置与重复导出", { timeout: 150000, skip: browserPath ? false : "未找到可加载未打包扩展的 Chromium 系浏览器；可用 BROWSER_PATH 指定 Edge 或 Chrome for Testing" }, async (t) => {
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
    await serviceWorker.evaluate((settings) => new Promise((resolve, reject) => {
      chrome.storage.sync.set(settings, () => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    }), {
      exportMode: "compact",
      filenamePattern: "$title",
      exportFormat: "markdown",
      exportVideo: false,
      downloadAttachments: false,
      settingsSchemaVersion: 4,
    });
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
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]").waitFor({ state: "visible", timeout: 20000 });
    assert.equal(await page.locator(".xs-exporter-label").textContent(), "导出");
    assert.equal(await page.evaluate(() => location.hostname), "xinsheng.huawei.com");

    // 0) 模拟原站右侧固定按钮组：导出/设置应自动并入同一个 .fixed-box，与“置底”按钮同列。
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
    await waitUntil(async () => (await page.locator("#xs-post-exporter-root").getAttribute("class") || "").includes("is-site-integrated"), { label: "导出按钮并入站点固定按钮组" });
    assert.equal(await page.evaluate(() => document.getElementById("xs-post-exporter-root").parentElement.id), "fixed-box-id");
    assert.equal(await page.locator("#fixed-box-id .xs-site-action").count(), 2);
    assert.equal(await page.locator("#xs-post-exporter-root [data-role=\"export\"]").getAttribute("title"), "导出 Markdown");
    assert.equal(await page.locator("#xs-post-exporter-root [data-role=\"settings\"]").getAttribute("title"), "保存目录设置");

    // 1) 未选择目录：必须报错并打开设置，不回退到浏览器默认下载位置。
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]").click();
    await waitUntil(() => dialogs.length >= 1, { label: "未选择目录的提示" });
    assert.equal(dialogs[0].type, "alert");
    assert.match(dialogs[0].message, /尚未选择固定保存目录/);
    await page.locator("#xs-post-exporter-settings:not([hidden])").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#xs-post-exporter-settings [data-role=\"directory-name\"]").textContent(), "尚未选择保存根目录");
    assert.match(await page.locator("#xs-post-exporter-settings [data-role=\"directory-detail\"]").textContent(), /未选择前不能导出/);
    assert.equal(await page.locator("#xs-post-exporter-settings [data-role=\"choose-directory\"]").textContent(), "选择保存根目录");
    assert.equal(await page.locator("#xs-post-exporter-settings [data-role=\"clear-directory\"]").count(), 0);
    assert.equal(await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const names = [];
      for await (const [name] of root.entries()) names.push(name);
      return names.length;
    }), 0);
    await page.locator("#xs-post-exporter-settings [data-role=\"close-settings\"]").first().click();
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]:not([disabled])").waitFor();

    // 2) 用 OPFS 根目录句柄模拟用户已通过文件选择器选定 Obsidian 库目录。
    // 句柄写入与原插件相同的 IndexedDB 仓库与键；后续创建/写入全部走真实 File System Access API。
    assert.equal(await installOpfsExportRoot(page, "ObsidianVault"), "ObsidianVault");
    await page.locator("#xs-post-exporter-root [data-role=\"settings\"]").click();
    await page.locator("#xs-post-exporter-settings:not([hidden])").waitFor();
    await waitUntil(async () => (await page.locator("#xs-post-exporter-settings [data-role=\"directory-name\"]").textContent()).includes("ObsidianVault"), { label: "目录状态刷新" });
    assert.match(await page.locator("#xs-post-exporter-settings [data-role=\"directory-detail\"]").textContent(), /已获得写入权限/);
    assert.match(await page.locator("#xs-post-exporter-settings [data-role=\"options-summary\"]").textContent(), /仅导出 Markdown · 精简模式/);
    assert.match(await page.locator("#xs-post-exporter-settings .xs-export-settings-layout").textContent(), /md\/帖子标题\.md/);
    if (SCREENSHOT_DIR) {
      await page.locator("#xs-post-exporter-settings .xs-export-settings-dialog").screenshot({ path: path.join(SCREENSHOT_DIR, "export-settings.png") });
    }
    await page.locator("#xs-post-exporter-settings [data-role=\"close-settings\"]").first().click();
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]:not([disabled])").waitFor();

    // 3) 第一次导出，等待真实文件落盘到 OPFS。
    const dialogsBeforeExport = dialogs.length;
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]").click();
    let firstTree = null;
    await waitUntil(async () => {
      if (dialogs.length > dialogsBeforeExport) throw new Error(`导出出现意外对话框：${dialogs[dialogs.length - 1].message}`);
      firstTree = await readOpfsTree(page, "ObsidianVault");
      const mdFiles = firstTree?.directories?.md?.files || {};
      const md = mdFiles["E2E 升级版帖子.md"];
      const picDirs = Object.values(firstTree?.directories?.pic?.directories || {});
      // OPFS 在 createWritable 关闭期间可能短暂出现 .crswap 临时文件；等到所有预期文件稳定落盘后再断言。
      const picsStable = picDirs.length === 1 && picDirs.every((entry) => {
        const names = Object.keys(entry.files || {}).sort();
        return names.length === 2 && names[0] === "001.jpg" && names[1] === "002.png";
      });
      return Object.keys(mdFiles).length >= 1 && md?.text?.endsWith("\n") && picsStable
        && Object.keys(firstTree?.directories?.emoji?.files || {}).length === 1
        ? firstTree : null;
    }, { timeout: 40000, interval: 150, label: "第一次导出的 md 文件" });

    assert.deepEqual(Object.keys(firstTree.files), []);
    assert.deepEqual(Object.keys(firstTree.directories).sort(), ["emoji", "md", "pic"]);
    const mdDir = firstTree.directories.md;
    assert.deepEqual(Object.keys(mdDir.files), ["E2E 升级版帖子.md"]);
    assert.deepEqual(Object.keys(mdDir.directories), []);
    const firstMdName = "E2E 升级版帖子.md";
    let markdown = mdDir.files[firstMdName].text;
    assert.ok(markdown.endsWith("\n"));

    const picFolders = Object.keys(firstTree.directories.pic.directories);
    assert.equal(picFolders.length, 1);
    const firstFolder = picFolders[0];
    assert.match(firstFolder, /^\d{13}_[0-9a-f]{8}$/);
    const firstPics = firstTree.directories.pic.directories[firstFolder];
    assert.deepEqual(Object.keys(firstPics.directories), []);
    assert.deepEqual(Object.keys(firstPics.files).sort(), ["001.jpg", "002.png"]);
    assert.equal(firstPics.files["001.jpg"].size, fs.statSync(path.join(FIXTURES, "video-cover.jpg")).size);
    assert.equal(firstPics.files["001.jpg"].sha256, sha256File(path.join(FIXTURES, "video-cover.jpg")));
    assert.equal(firstPics.files["002.png"].size, fs.statSync(path.join(FIXTURES, "large-photo.png")).size);
    assert.equal(firstPics.files["002.png"].sha256, sha256File(path.join(FIXTURES, "large-photo.png")));
    assert.ok(firstPics.files["001.jpg"].size > 102400);
    assert.ok(firstPics.files["002.png"].size > 102400);

    const emojiDir = firstTree.directories.emoji;
    assert.deepEqual(Object.keys(emojiDir.directories), []);
    const emojiNames = Object.keys(emojiDir.files);
    assert.equal(emojiNames.length, 1, "三个位置使用同一张表情，只应在公共 emoji/ 中保存一份");
    const emojiName = emojiNames[0];
    assert.match(emojiName, /^emoji-[0-9a-f]{32}\.png$/);
    assert.equal(emojiDir.files[emojiName].size, fs.statSync(path.join(FIXTURES, "small-icon.png")).size);
    assert.equal(emojiDir.files[emojiName].sha256, sha256File(path.join(FIXTURES, "small-icon.png")));

    const smallBase64 = fs.readFileSync(path.join(FIXTURES, "small-icon.png")).toString("base64");
    const smallDataUrl = `data:image/png;base64,${smallBase64}`;
    const emojiSrc = `../emoji/${emojiName}`;
    const emojiHtml = `<img src="${emojiSrc}" alt="微笑" width="16" height="16" style="width:1em;height:1em;max-width:none;vertical-align:-0.15em;display:inline-block;" />`;
    assert.ok(markdown.startsWith("# E2E 升级版帖子\n"));
    assert.match(markdown, /## 正文/);
    assert.ok(markdown.includes("**抓取与清洗沿用原插件**"));
    assert.ok(markdown.includes(`![小表情](${smallDataUrl})`));
    assert.equal(markdown.split(smallDataUrl).length - 1, 1, "正文里的普通小图仍是 Markdown Base64 内嵌");
    assert.equal(markdown.split(emojiHtml).length - 1, 3, "三处评论/楼中楼表情应引用公共 emoji/ 下的同一张等宽内联图片");
    assert.equal(markdown.includes("![微笑]("), false);
    assert.equal(markdown.includes(`<img src="${smallDataUrl}"`), false, "表情不应再重复内嵌大段 Base64");
    assert.equal(markdown.match(/data:image\//g).length, 1);
    assert.equal(markdown.includes("data:video"), false);
    assert.equal(markdown.includes("xinsheng-image.huawei.com"), false);
    assert.ok(markdown.includes(`![演示视频封面](../pic/${firstFolder}/001.jpg)`));
    assert.ok(markdown.includes("**演示视频**"));
    assert.ok(markdown.includes("视频简介"));
    assert.equal(markdown.split(`![大图](../pic/${firstFolder}/002.png)`).length - 1, 2, "同一张大图的两次引用应复用同一文件");
    // 05｜编号楼层：显式写入同级序号（阅读视图与实时预览都显示正确）；子回复嵌套 4 空格。
    assert.match(markdown, /^1\. 评论者乙 · 2楼 · \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 点赞 5 · 回复 1  \n    一级评论来了 <img src="\.\.\/emoji\/emoji-[0-9a-f]{32}\.png" alt="微笑"/m);
    assert.match(markdown, /^    1\. 回复者丙 · \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 点赞 1  \n        楼中楼回复 <img src="\.\.\/emoji\/emoji-[0-9a-f]{32}\.png" alt="微笑"/m);
    assert.match(markdown, /^2\. 评论者丁 · 3楼 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}  \n    第二条评论 <img src="\.\.\/emoji\/emoji-[0-9a-f]{32}\.png" alt="微笑"/m);
    assert.equal(markdown.includes("**评论者乙**"), false);
    assert.equal(markdown.includes("**回复者丙**"), false);
    assert.equal(markdown.includes("👍"), false);
    assert.equal(markdown.includes("- 评论者乙"), false);
    assert.equal(markdown.includes("- 回复者丙"), false);
    assert.equal(markdown.includes("> 回复者丙"), false);
    assert.equal(markdown.includes("> >"), false);
    assert.equal(markdown.includes("### 2楼"), false);
    assert.equal(markdown.includes("#### 回复"), false);
    assert.equal(markdown.includes("> **时间：**"), false);
    assert.ok(markdown.includes("**重点**"));
    assert.equal(markdown.includes("压缩包"), false);
    assert.equal(markdown.includes(".zip"), false);
    assert.equal(markdown.includes(".html"), false);

    const relativeImages = Array.from(markdown.matchAll(/!\[[^\]]*\]\((\.\.\/pic\/[^)]+)\)/g), (match) => match[1]);
    assert.equal(relativeImages.length, 3);
    for (const relative of relativeImages) {
      assert.equal(relative.startsWith("../pic/"), true);
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(`md/${firstMdName}`), relative));
      assert.equal(path.posix.dirname(resolved), `pic/${firstFolder}`);
      assert.ok(Object.prototype.hasOwnProperty.call(firstPics.files, path.posix.basename(resolved)), `${relative} 必须指向已保存图片`);
    }
    const emojiImageSources = Array.from(markdown.matchAll(/<img src="(\.\.\/emoji\/[^"]+)"/g), (match) => match[1]);
    assert.deepEqual([...new Set(emojiImageSources)], [emojiSrc]);
    assert.equal(path.posix.normalize(path.posix.join("md", emojiSrc)), `emoji/${emojiName}`);
    assert.equal(dialogs.length, dialogsBeforeExport, "正常导出不应触发警告对话框");
    assert.equal(server.requests.some((request) => request.path.startsWith("/next/pic/")), false, "改写相对图片路径时不应向心声站点发出虚假的图片请求");
    t.diagnostic(`首次导出：md/${firstMdName}；大图目录 pic/${firstFolder}；公共表情 emoji/${emojiName}；1 处普通小图 Base64 内嵌`);

    // 4) 工具栏弹窗：只保留 Markdown 版设置，预览、保存、目录状态都正确。
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 388, height: 940 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.locator("h1").waitFor();
    assert.equal(await popup.locator("h1").textContent(), "心声 Markdown 导出助手");
    assert.equal(await popup.locator("#exportFormat").count(), 0);
    assert.equal(await popup.locator("#appearance").count(), 0);
    assert.equal(await popup.locator("#exportVideo").count(), 0);
    assert.equal(await popup.locator("#downloadAttachments").count(), 0);
    assert.equal(await popup.locator("#videoMaxSizeMB").count(), 0);
    assert.equal(await popup.locator("#themeColor").count(), 0);
    assert.equal(await popup.locator("#exportMode").inputValue(), "compact");
    assert.equal(await popup.locator("#filenamePattern").inputValue(), "$title");
    assert.match(await popup.locator("#fnPreview").textContent(), /预览：md\/帖子标题示例\.md/);
    await waitUntil(async () => (await popup.locator("#directoryName").textContent()).includes("ObsidianVault"), { label: "弹窗显示固定根目录" });
    const popupText = await popup.locator("body").textContent();
    assert.match(popupText, /≤100 KB/);
    assert.match(popupText, /不生成 HTML、ZIP 或附件文件/);
    if (SCREENSHOT_DIR) await popup.screenshot({ path: path.join(SCREENSHOT_DIR, "popup.png"), fullPage: true });

    await popup.locator("#filenamePattern").fill("$author-$title");
    await waitUntil(async () => (await popup.locator("#fnPreview").textContent()).includes("预览：md/张三-帖子标题示例.md"), { label: "文件名模板预览" });
    await waitUntil(async () => (await popup.locator("#status").textContent()) === "已保存", { label: "弹窗设置保存" });
    const savedPattern = await serviceWorker.evaluate(() => new Promise((resolve) => chrome.storage.sync.get("filenamePattern", (items) => resolve(items.filenamePattern))));
    assert.equal(savedPattern, "$author-$title");
    assert.match(await popup.locator("#fnPreview").textContent(), /张三-帖子标题示例/);
    // 恢复导出前的文件名模板，供下一次相同标题导出。
    await popup.locator("#filenamePattern").fill("$title");
    await waitUntil(async () => (await serviceWorker.evaluate(() => new Promise((resolve) => chrome.storage.sync.get("filenamePattern", (items) => resolve(items.filenamePattern === "$title"))))) === true, { label: "弹窗设置恢复" });
    await popup.close();

    // 5) 再次导出同一帖子：Markdown 自动编号、另建独立 pic 子目录，旧文件不受影响。
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]:not([disabled])").waitFor();
    const dialogsBeforeSecond = dialogs.length;
    await page.locator("#xs-post-exporter-root [data-role=\"export\"]").click();
    let secondTree = null;
    await waitUntil(async () => {
      if (dialogs.length > dialogsBeforeSecond) throw new Error(`第二次导出出现意外对话框：${dialogs[dialogs.length - 1].message}`);
      secondTree = await readOpfsTree(page, "ObsidianVault");
      const mdFiles = secondTree?.directories?.md?.files || {};
      const md2 = mdFiles["E2E 升级版帖子 (2).md"];
      const picDirs = Object.values(secondTree?.directories?.pic?.directories || {});
      const picsStable = picDirs.length === 2 && picDirs.every((entry) => {
        const names = Object.keys(entry.files || {}).sort();
        return names.length === 2 && names[0] === "001.jpg" && names[1] === "002.png";
      });
      return Object.keys(mdFiles).length >= 2 && md2?.text?.endsWith("\n") && picsStable
        && Object.keys(secondTree?.directories?.emoji?.files || {}).length === 1
        ? secondTree : null;
    }, { timeout: 40000, interval: 150, label: "第二次导出的 md 文件" });
    assert.deepEqual(Object.keys(secondTree.directories).sort(), ["emoji", "md", "pic"]);
    assert.deepEqual(Object.keys(secondTree.directories.md.files).sort(), ["E2E 升级版帖子 (2).md", "E2E 升级版帖子.md"]);
    assert.equal(secondTree.directories.md.files[firstMdName].text, markdown, "第一次导出的 Markdown 不应被覆盖");
    const secondMdName = "E2E 升级版帖子 (2).md";
    const secondFolder = Object.keys(secondTree.directories.pic.directories).find((name) => name !== firstFolder);
    assert.ok(secondFolder && secondFolder !== firstFolder);
    assert.equal(Object.keys(secondTree.directories.pic.directories).length, 2);
    for (const folder of [firstFolder, secondFolder]) {
      assert.match(folder, /^\d{13}_[0-9a-f]{8}$/);
      assert.deepEqual(Object.keys(secondTree.directories.pic.directories[folder].files).sort(), ["001.jpg", "002.png"]);
      assert.equal(secondTree.directories.pic.directories[folder].files["001.jpg"].sha256, sha256File(path.join(FIXTURES, "video-cover.jpg")));
      assert.equal(secondTree.directories.pic.directories[folder].files["002.png"].sha256, sha256File(path.join(FIXTURES, "large-photo.png")));
    }
    const secondMarkdown = secondTree.directories.md.files[secondMdName].text;
    assert.ok(secondMarkdown.includes(`../pic/${secondFolder}/001.jpg`));
    assert.ok(secondMarkdown.includes(`../pic/${secondFolder}/002.png`));
    assert.equal(secondMarkdown.includes(`../pic/${firstFolder}/`), false);
    assert.equal(secondMarkdown.split(smallDataUrl).length - 1, 1);
    assert.equal(secondMarkdown.split(emojiHtml).length - 1, 3);
    assert.deepEqual(Object.keys(secondTree.directories.emoji.files), [emojiName], "再次导出应复用同一个公共表情文件");
    assert.equal(secondTree.directories.emoji.files[emojiName].sha256, emojiDir.files[emojiName].sha256);
    assert.equal(secondTree.directories.pic.directories[firstFolder].files["001.jpg"].sha256, firstPics.files["001.jpg"].sha256);
    t.diagnostic(`重复导出：md/${secondMdName}；新大图目录 pic/${secondFolder}；旧目录保持不变`);

    // 诊断输出有助于真实 Chrome 版本差异时定位问题，但只在失败时进入最终错误。
    t.diagnostic(`server requests: ${server.requests.length}; console messages: ${consoleMessages.length}`);
    assert.equal(dialogs.length, dialogsBeforeSecond, "重复导出也不应触发警告/错误对话框");

    // 6) 没有大图的帖子：只写 md/，绝不创建 pic/ 或空帖子子目录。
    const smallOnlyPage = await context.newPage();
    const dialogsBeforeSmallOnly = dialogs.length;
    smallOnlyPage.on("dialog", async (dialog) => {
      dialogs.push({ type: dialog.type(), message: dialog.message() });
      await dialog.dismiss().catch(() => {});
    });
    await smallOnlyPage.goto(`https://xinsheng.huawei.com:${server.port}/next/detail/e2e-no-pic`, { waitUntil: "domcontentloaded" });
    await smallOnlyPage.locator("#xs-post-exporter-root [data-role=\"export\"]").waitFor({ state: "visible", timeout: 20000 });
    assert.equal((await smallOnlyPage.locator("#xs-post-exporter-root").getAttribute("class") || "").includes("is-fallback"), true, "没有原站固定按钮组时应使用视口内回退位置");
    await installOpfsExportRoot(smallOnlyPage, "NoPicVault");
    await smallOnlyPage.locator("#xs-post-exporter-root [data-role=\"export\"]").click();
    let smallOnlyTree = null;
    await waitUntil(async () => {
      if (dialogs.length > dialogsBeforeSmallOnly) throw new Error(`无大图帖子导出出现意外对话框：${dialogs[dialogs.length - 1].message}`);
      smallOnlyTree = await readOpfsTree(smallOnlyPage, "NoPicVault");
      const smallMd = smallOnlyTree?.directories?.md?.files?.["E2E 无大图帖子.md"];
      return smallOnlyTree && Object.keys(smallOnlyTree.directories.md?.files || {}).length >= 1
        && smallMd?.text?.endsWith("\n") ? smallOnlyTree : null;
    }, { timeout: 30000, interval: 150, label: "无大图帖子的 Markdown 文件" });
    assert.deepEqual(Object.keys(smallOnlyTree.directories), ["md"], "没有大图时根目录不应出现空的 pic/ 目录");
    assert.deepEqual(Object.keys(smallOnlyTree.directories.md.files), ["E2E 无大图帖子.md"]);
    const smallOnlyMarkdown = smallOnlyTree.directories.md.files["E2E 无大图帖子.md"].text;
    assert.ok(smallOnlyMarkdown.includes(`![小表情](${smallDataUrl})`));
    assert.equal(smallOnlyMarkdown.includes("../pic/"), false);
    assert.equal(smallOnlyMarkdown.includes("pic/"), false);
    await smallOnlyPage.close();
    t.diagnostic("无大图帖子：只生成 md/E2E 无大图帖子.md，未创建 pic/ 或空帖子子目录");
  } catch (error) {
    t.diagnostic(`dialogs: ${JSON.stringify(dialogs)}`);
    t.diagnostic(`console (last 30): ${JSON.stringify(consoleMessages.slice(-30))}`);
    t.diagnostic(`server requests (last 20): ${JSON.stringify(server.requests.slice(-20))}`);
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
