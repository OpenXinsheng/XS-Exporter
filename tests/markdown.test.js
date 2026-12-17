"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const core = require("../exporter-core.js");

// 与扩展内一致：jsdom 提供 DOM，Turndown 与 GFM 插件直接加载仓库中的 vendor 文件。
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://xinsheng.huawei.com/next/detail/test" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter;
globalThis.HTMLElement = dom.window.HTMLElement;

const TurndownService = require("../vendor/turndown.js");
const gfmSource = fs.readFileSync(path.join(__dirname, "../vendor/turndown-plugin-gfm.js"), "utf8");
// vendor 的 GFM 文件是浏览器全局风格（var turndownPluginGfm = ...），用 Function 取回其导出对象。
const turndownPluginGfm = new Function(`${gfmSource}\nreturn turndownPluginGfm;`)();
globalThis.TurndownService = TurndownService;
globalThis.turndownPluginGfm = turndownPluginGfm;

function createTurndownService() {
  const service = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
    strongDelimiter: "**",
  });
  service.use(turndownPluginGfm.gfm);
  service.addRule("strikethrough", {
    filter: ["del", "s", "strike"],
    replacement: (content) => `~~${content}~~`,
  });
  service.addRule("lineBreak", {
    filter: "br",
    replacement: () => "  \n",
  });
  return service;
}

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPG_HEADER = [0xff, 0xd8, 0xff, 0xe0];
const WEBP_HEADER = [0x52, 0x49, 0x46, 0x46];
const GIF_HEADER = [0x47, 0x49, 0x46, 0x38];

function bytesOfSize(size, header = PNG_HEADER) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = header[index % header.length] ^ ((index * 17) & 0xff);
  for (let index = 0; index < Math.min(size, header.length); index++) bytes[index] = header[index];
  return bytes;
}

function dataUrl(mime, bytes) {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

const FOLDER = "1765867512345_3f9a7c2d";
const SMALL_PNG = dataUrl("image/png", bytesOfSize(400, PNG_HEADER));
const LARGE_PNG = dataUrl("image/png", bytesOfSize(110000, PNG_HEADER));
const COVER_JPG = dataUrl("image/jpeg", bytesOfSize(120000, JPG_HEADER));
const CHILD_WEBP = dataUrl("image/webp", bytesOfSize(105000, WEBP_HEADER));
const SMALL_GIF = dataUrl("image/gif", bytesOfSize(300, GIF_HEADER));

function expectedEmojiHtml(src, alt) {
  return `<img src="${src}" alt="${alt}" width="16" height="16" style="width:1em;height:1em;max-width:none;vertical-align:-0.15em;display:inline-block;" />`;
}

function makeRichData() {
  return {
    post: {
      title: "升级版 测试",
      author: "张三",
      publishTime: "2026-12-16 10:00",
      url: "https://xinsheng.huawei.com/next/detail/abc?uuid=u1",
      browseCount: "123",
      likeCount: "7",
      dislikeCount: "0",
      commentCount: "2",
      contentHtml: `
        <p>正文<strong>加粗</strong>与<a href="https://example.com/a">链接</a>，换行<br>第二行。</p>
        <p><img src="${SMALL_PNG}" alt="小表情" srcset="https://cdn.example/x.png 2x" data-original-src="https://cdn.example/x.png"></p>
        <p><img src="${LARGE_PNG}" alt="大图"></p>
        <p><img src="${LARGE_PNG}" alt="重复大图"></p>
        <div class="xs-exported-video">
          <div class="xs-video-title">演示视频</div>
          <div class="xs-video-poster"><img src="${COVER_JPG}" alt="视频封面"></div>
          <div class="xs-video-intro">视频简介</div>
        </div>
        <video src="data:video/mp4;base64,AAAA" poster="${COVER_JPG}"></video>
        <div class="xs-attachment-reference">不应出现的附件占位</div>
        <script>window.__pwned = 1</script>
      `,
      attachments: [
        { id: "1", filename: "说明 文档.pdf", url: "https://example.com/a.pdf" },
        { id: "1", filename: "说明 文档.pdf", url: "https://example.com/a.pdf" },
      ],
      structuredFields: {
        typeLabel: "活动",
        deadline: "2026-12-31",
        fields: [
          { label: "地点", value: "A 座" },
          { label: "设备", value: "不应出现" },
        ],
      },
      activityRegistration: { status: "报名中", deadline: "2026-12-31", enrolledNumber: 2, limitNumber: 10 },
      vote: { items: [{ title: "题目一", options: [{ text: "选项 A", checked: true, count: "5票" }] }] },
    },
    comments: [
      {
        id: "c1",
        author: "李四",
        floor: "2楼",
        isPinned: true,
        time: "2026-12-16 11:00",
        likeCount: "3",
        dislikeCount: "0",
        replyCount: "1",
        contentHtml: `<p>评论<img src="${SMALL_GIF}" alt="微笑" data-class="editor-emoji-insert" data-emoji-type="1">后面</p>`,
        attachments: [{ id: "a1", filename: "评论附件.txt" }],
        childComments: [
          {
            author: "王五",
            time: "2026-12-16 11:05",
            likeCount: "1",
            dislikeCount: "0",
            contentHtml: `<p>楼中楼</p><p><img src="${CHILD_WEBP}" alt="楼中楼大图"></p>`,
            attachments: [],
            childComments: [
              {
                author: "赵六",
                time: "2026-12-16 11:06",
                likeCount: "0",
                dislikeCount: "0",
                contentHtml: "<p>回复的回复也要缩进显示。</p>",
                attachments: [],
              },
            ],
          },
        ],
      },
    ],
  };
}

test("完整 Markdown：正文元信息、所有普通图片落盘、仅表情公共复用、视频封面、评论与楼中楼", () => {
  const result = core.buildMarkdown(makeRichData(), {
    baseName: "升级版 测试",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });

  assert.equal(result.filename, "升级版 测试.md");
  assert.equal(result.postFolderName, FOLDER);
  assert.deepEqual(Object.keys(result.mediaFiles), ["001.jpg", "002.png", "003.png", "004.webp"]);
  const emojiNames = Object.keys(result.emojiFiles);
  assert.equal(emojiNames.length, 1);
  assert.match(emojiNames[0], /^emoji-[0-9a-f]{32}\.gif$/);
  const emojiSrc = `../emoji/${emojiNames[0]}`;
  const emojiHtml = expectedEmojiHtml(emojiSrc, "微笑");
  assert.deepEqual(Buffer.from(result.emojiFiles[emojiNames[0]]), Buffer.from(bytesOfSize(300, GIF_HEADER)));
  assert.deepEqual(result.stats, {
    savedOccurrences: 5,
    savedFiles: 4,
    savedBytes: 400 + 110000 + 120000 + 105000,
    failed: 0,
    emojiOccurrences: 1,
    emojiFiles: 1,
    emojiBytes: 300,
  });
  assert.equal(result.stats.inline, undefined);

  const md = result.markdown;
  assert.ok(md.startsWith("# 升级版 测试\n"));
  assert.ok(md.includes("**作者：** 张三 · **发布时间：** 2026-12-16 10:00"));
  assert.ok(md.includes("[原文链接](https://xinsheng.huawei.com/next/detail/abc?uuid=u1)"));
  assert.equal(md.includes("**原文链接：**"), false, "原文链接以文字超链接显示");
  assert.match(md, /\*\*阅读：\*\* 123 · \*\*点赞：\*\* 7 · \*\*点踩：\*\* 0 · \*\*评论：\*\* 2 · \*\*导出时间：\*\* /);
  assert.equal(md.includes("> **作者：**"), false);
  assert.match(md, /## 正文/);
  assert.match(md, /正文\*\*加粗\*\*与\[链接\]\(https:\/\/example\.com\/a\)，换行 {2}\n第二行。/);

  // 普通小图：不再内嵌 Base64，同样落盘并以相对路径引用；文件字节与源图完全一致。
  assert.ok(md.includes(`![小表情](../pic/${FOLDER}/002.png)`));
  assert.deepEqual(Buffer.from(result.mediaFiles["002.png"]), Buffer.from(bytesOfSize(400, PNG_HEADER)));
  assert.equal(md.includes("data:image/png"), false);
  assert.equal(md.includes("data:image/gif"), false);
  // 表情：统一存到公共 emoji/，以内容指纹命名；内联 HTML 宽高 1em，并自动在左右补空格。
  assert.ok(md.includes(`评论 ${emojiHtml} 后面`));
  assert.match(md, /评论 <img src="\.\.\/emoji\/emoji-[0-9a-f]{32}\.gif" alt="微笑"/);
  assert.equal(md.includes("data:image/gif"), false);
  assert.equal(md.includes(`![微笑](${SMALL_GIF})`), false);
  assert.equal(result.mediaFiles["004.gif"], undefined);

  // 其余普通图片（含视频封面）：全部写入独立图片子目录，同一张图复用同一文件。
  assert.ok(md.includes(`![演示视频封面](../pic/${FOLDER}/001.jpg)`));
  assert.ok(md.includes(`![大图](../pic/${FOLDER}/003.png)`));
  assert.ok(md.includes(`![重复大图](../pic/${FOLDER}/003.png)`));
  assert.ok(md.includes(`![楼中楼大图](../pic/${FOLDER}/004.webp)`));
  assert.deepEqual(Buffer.from(result.mediaFiles["003.png"]), Buffer.from(bytesOfSize(110000, PNG_HEADER)));
  assert.deepEqual(Buffer.from(result.mediaFiles["001.jpg"]), Buffer.from(bytesOfSize(120000, JPG_HEADER)));
  assert.deepEqual(Buffer.from(result.mediaFiles["004.webp"]), Buffer.from(bytesOfSize(105000, WEBP_HEADER)));
  assert.ok(md.includes("**演示视频**"));
  assert.ok(md.includes("视频简介"));

  // 视频仅保留封面，数据不会内嵌为视频；原 HTML 附件占位、script 与危险属性不进入 Markdown。
  assert.equal(md.includes("data:video"), false);
  assert.equal(md.includes("<video"), false);
  assert.equal(md.includes("window.__pwned"), false);
  assert.equal(md.includes("不应出现的附件占位"), false);
  assert.equal(md.includes("srcset"), false);
  assert.equal(md.includes("data-original-src"), false);
  assert.equal(md.includes('alt="微笑" width="16" height="16" style="width:1em;height:1em;'), true);

  // 沿用原清洗规则：不导出“设备”等结构化字段，也不写不存在的附件 ZIP。
  assert.ok(md.includes("- **类型：** 活动"));
  assert.ok(md.includes("- **地点：** A 座"));
  assert.equal(md.includes("设备"), false);
  assert.ok(md.includes("**活动报名：** 状态：报名中；报名结束时间：2026\\-12\\-31；活动名额：2/10"));
  assert.ok(md.includes("## 投票"));
  assert.ok(md.includes("### 题目一"));
  assert.ok(md.includes("- [x] 选项 A — 5票"));
  assert.ok(md.includes("**附件（仅列名称，未下载）：**"));
  assert.ok(md.includes("- 说明 文档\\.pdf"));
  assert.ok(md.includes("- 评论附件\\.txt"));
  assert.equal(md.includes("压缩包"), false);

  // 05｜编号楼层：一级评论是有序列表 1./2./3.，子回复和回复的回复继续嵌套有序列表。
  // 不再有粗体用户名、列表圆点或引用块竖线；点赞/点踩用文字计数，元信息与正文硬换行紧邻。
  assert.ok(md.includes('1. 置顶 · 李四 · 2楼 · 2026-12-16 11:00 · 点赞 3 · 回复 1  \n    评论 <img src="../emoji/'));
  assert.ok(md.includes('    1. 王五 · 2026-12-16 11:05 · 点赞 1  \n        楼中楼  \n        ![楼中楼大图]'));
  assert.ok(md.includes('        1. 赵六 · 2026-12-16 11:06  \n            回复的回复也要缩进显示。'));
  assert.equal(md.includes("**李四**"), false);
  assert.equal(md.includes("**王五**"), false);
  assert.equal(md.includes("**赵六**"), false);
  assert.equal(md.includes("👍"), false);
  assert.equal(md.includes("👎"), false);
  assert.equal(md.includes("- 置顶"), false);
  assert.equal(md.includes("- 李四"), false);
  assert.equal(md.includes("    - **王五**"), false);
  assert.equal(md.includes("### 置顶"), false);
  assert.equal(md.includes("#### 回复"), false);
  assert.equal(md.includes("> **时间：**"), false);
  assert.equal(md.includes("> **回帖：**"), false);
  assert.ok(md.endsWith("\n"));
  assert.equal(md.endsWith("---\n"), false);
  // 嵌套层级：3 级有序列表分别缩进 0 / 4 / 8 个空格，正文再缩进 4 个空格。
  assert.match(md, /\n1\. 置顶 · 李四 · [^\n]+  \n    评论 </);
  assert.match(md, /\n    1\. 王五 · [^\n]+  \n        楼中楼  \n        !\[楼中楼大图\]/);
  assert.match(md, /\n        1\. 赵六 · [^\n]+  \n            回复的回复也要缩进显示。/);
  assert.equal(md.includes("> 王五"), false);
  assert.equal(md.includes("> > 赵六"), false);

  // 所有保存图片的链接从 md/ 出发解析后，都落在 pic/<帖子子目录>/ 且在文件清单中。
  const relativeSources = Array.from(md.matchAll(/!\[[^\]]*\]\((\.\.\/pic\/[^)]+)\)/g), (match) => match[1]);
  assert.equal(relativeSources.length, 5, "小图、大图、重复引用、视频封面、楼中楼图片全部使用相对路径");
  assert.equal(relativeSources.filter((src) => src === `../pic/${FOLDER}/003.png`).length, 2);
  for (const relative of relativeSources) {
    assert.equal(relative.startsWith("../pic/"), true);
    const resolved = path.posix.normalize(path.posix.join("md", relative));
    assert.equal(resolved, `pic/${FOLDER}/${path.posix.basename(relative)}`);
    assert.ok(result.mediaFiles[path.posix.basename(relative)] instanceof Uint8Array);
  }

  // 表情相对路径从 md/ 出发解析后落在根目录 emoji/ 的公共表情文件上。
  const emojiSources = Array.from(md.matchAll(/<img src="(\.\.\/emoji\/[^"]+)"/g), (match) => match[1]);
  assert.deepEqual([...new Set(emojiSources)], [emojiSrc]);
  const resolvedEmoji = path.posix.normalize(path.posix.join("md", emojiSrc));
  assert.equal(resolvedEmoji, `emoji/${emojiNames[0]}`);
  assert.ok(result.emojiFiles[emojiNames[0]] instanceof Uint8Array);
});

test("编号楼层：同级显式递增，子回复各自从 1. 开始，元信息与正文紧邻", () => {
  const data = {
    post: { title: "编号", contentHtml: "<p>正文</p>" },
    comments: [
      {
        author: "甲",
        floor: "2楼",
        time: "2026-12-16 10:00",
        likeCount: "1",
        replyCount: "2",
        contentHtml: "<p>甲的评论</p>",
        childComments: [
          { author: "乙", time: "2026-12-16 10:01", likeCount: "1", contentHtml: "<p>乙的回复</p>" },
          {
            author: "丙",
            time: "2026-12-16 10:02",
            contentHtml: "<p>丙的回复</p>",
            childComments: [
              { author: "丁", time: "2026-12-16 10:03", contentHtml: "<p>丁的回复</p>" },
            ],
          },
        ],
      },
      { author: "戊", floor: "3楼", time: "2026-12-16 10:04", contentHtml: "<p>戊的评论</p>" },
    ],
  };
  const result = core.buildMarkdown(data, {
    baseName: "编号",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  const md = result.markdown;
  assert.ok(md.includes("1. 甲 · 2楼 · 2026-12-16 10:00 · 点赞 1 · 回复 2  \n    甲的评论"));
  assert.ok(md.includes("    1. 乙 · 2026-12-16 10:01 · 点赞 1  \n        乙的回复"));
  assert.ok(md.includes("    2. 丙 · 2026-12-16 10:02  \n        丙的回复"));
  assert.ok(md.includes("        1. 丁 · 2026-12-16 10:03  \n            丁的回复"));
  assert.ok(md.includes("\n2. 戊 · 3楼 · 2026-12-16 10:04  \n    戊的评论"));
  assert.equal(md.includes("> "), false, "回帖不再使用引用块竖线");
  assert.equal(md.includes("- 甲"), false, "回帖不使用圆点列表");
});

test("Markdown 中没有任何普通图片 Base64 内嵌，表情仍用等宽内联图片", () => {
  const result = core.buildMarkdown(makeRichData(), {
    baseName: "统计",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  const inlineSources = Array.from(result.markdown.matchAll(/!\[[^\]]*\]\((data:[^)]+)\)/g), (match) => match[1]);
  assert.equal(inlineSources.length, 0);
  assert.equal(result.markdown.includes("data:image/"), false, "普通图片和表情都不再以内嵌 Base64 出现在 Markdown 中");
  assert.equal(result.markdown.includes("base64,"), false);
  const emojiName = Object.keys(result.emojiFiles)[0];
  assert.equal(result.markdown.includes(`<img src="../emoji/${emojiName}" alt="微笑" width="16" height="16"`), true);
  assert.equal(result.markdown.includes(`<img src="${SMALL_GIF}"`), false);
  assert.equal(Object.keys(result.mediaFiles).length, 4);
});

test("所有普通图片都落盘：不再有大小阈值，小图、大图、视频封面、楼中楼图片都写入帖子图片目录", () => {
  const data = {
    post: {
      title: "全部落盘",
      contentHtml: `
        <p><img src="${SMALL_PNG}" alt="小图"></p>
        <p><img src="https://xinsheng-image.huawei.com/not-fetched.png" alt="未抓取"></p>
        <p><img alt="没地址"></p>
        <p><img src="data:image/png;base64,%%%" alt="坏图"></p>
      `,
    },
    comments: [],
  };
  const result = core.buildMarkdown(data, {
    baseName: "小图/失败",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  assert.equal(result.filename, "小图_失败.md");
  assert.deepEqual(Object.keys(result.mediaFiles), ["001.png"]);
  assert.deepEqual(Buffer.from(result.mediaFiles["001.png"]), Buffer.from(bytesOfSize(400, PNG_HEADER)));
  assert.equal(result.stats.savedFiles, 1);
  assert.equal(result.stats.savedOccurrences, 1);
  assert.equal(result.stats.failed, 3);
  assert.ok(result.markdown.includes(`![小图](../pic/${FOLDER}/001.png)`));
  assert.equal(result.markdown.includes("data:image/png"), false);
  // 与旧版一样，失败提示写入文本节点后由 Turndown 转义方括号。
  assert.ok(result.markdown.includes("\\[未抓取未能离线保存\\]"));
  assert.ok(result.markdown.includes("\\[没地址未能离线保存\\]"));
  assert.ok(result.markdown.includes("\\[坏图未能离线保存\\]"));
  assert.ok(result.markdown.includes("（正文为空）") === false);
  assert.ok(result.markdown.includes("## 回帖"));
});

test("保留 GFM 表格、删除线、任务列表和围栏代码块转换", () => {
  const data = {
    post: {
      title: "GFM",
      contentHtml: `
        <table><thead><tr><th>名称</th><th>数量</th></tr></thead><tbody><tr><td>甲</td><td>2</td></tr><tr><td>乙</td><td>5</td></tr></tbody></table>
        <p><del>已废弃</del></p>
        <ul><li><input type="checkbox" checked>已完成</li><li><input type="checkbox">未完成</li></ul>
        <pre><code class="language-js">const answer = 42;</code></pre>
      `,
    },
    comments: [],
  };
  const result = core.buildMarkdown(data, {
    baseName: "gfm",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  assert.ok(result.markdown.includes("| 名称 | 数量 |"));
  assert.ok(result.markdown.includes("| 甲 | 2 |"));
  assert.ok(result.markdown.includes("~~已废弃~~"));
  // 原 vendor GFM 规则输出 "-   [x] ..."（选项与文本之间为 3 个空格），仍为标准任务列表。
  assert.match(result.markdown, /^- {3}\[x\] 已完成$/m);
  assert.match(result.markdown, /^- {3}\[ \] 未完成$/m);
  assert.ok(result.markdown.includes("```js\nconst answer = 42;\n```"));
});

test("百分号编码的 SVG 不论大小都作为 .svg 文件保存，Markdown 中没有 Base64", () => {
  const smallSvgText = '<svg xmlns="http://www.w3.org/2000/svg"><circle/></svg>';
  const smallSvg = `data:image/svg+xml,${encodeURIComponent(smallSvgText)}`;
  const largeText = `<svg xmlns="http://www.w3.org/2000/svg"><desc>${"a".repeat(102400)}</desc></svg>`;
  const largeSvg = `data:image/svg+xml,${encodeURIComponent(largeText)}`;
  const result = core.buildMarkdown({
    post: {
      title: "SVG",
      contentHtml: `<p><img src="${smallSvg}" alt="小矢量"><img src="${largeSvg}" alt="大矢量"></p>`,
    },
    comments: [],
  }, {
    baseName: "矢量",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  assert.ok(result.markdown.includes(`![小矢量](../pic/${FOLDER}/001.svg)`));
  assert.ok(result.markdown.includes(`![大矢量](../pic/${FOLDER}/002.svg)`));
  assert.equal(result.markdown.includes("data:image/"), false);
  assert.equal(result.markdown.includes("base64,"), false);
  assert.deepEqual(Object.keys(result.mediaFiles), ["001.svg", "002.svg"]);
  assert.equal(new TextDecoder().decode(result.mediaFiles["001.svg"]), smallSvgText);
  assert.equal(new TextDecoder().decode(result.mediaFiles["002.svg"]), largeText);
  assert.ok(result.mediaFiles["002.svg"].length > 102400);
});

test("自定义 md、pic、emoji 目录名会同时反映到 Markdown 相对引用和媒体文件登记", () => {
  const result = core.buildMarkdown(makeRichData(), {
    baseName: "自定义目录名",
    postFolderName: FOLDER,
    directoryNames: { md: "笔记", pic: "图库", emoji: "表情" },
    document: dom.window.document,
    createTurndownService,
  });
  const md = result.markdown;
  assert.ok(md.includes(`![小表情](../图库/${FOLDER}/002.png)`));
  assert.ok(md.includes(`![大图](../图库/${FOLDER}/003.png)`));
  assert.ok(md.includes(`![演示视频封面](../图库/${FOLDER}/001.jpg)`));
  assert.ok(md.includes(`![楼中楼大图](../图库/${FOLDER}/004.webp)`));
  const emojiName = Object.keys(result.emojiFiles)[0];
  assert.ok(md.includes(`<img src="../表情/${emojiName}" alt="微笑"`));
  assert.equal(md.includes("../pic/"), false);
  assert.equal(md.includes("../emoji/"), false);
  assert.equal(result.filename, "自定义目录名.md");
  // md 只是逻辑上的 Markdown 目录名：构建器输出的相对路径仅依赖自定义的图片/表情目录。
  assert.deepEqual(result.stats.savedFiles, 4);
});

test("仅评论使用紧凑排版：评论内相邻段落改为硬换行，帖子正文仍保留空行，复杂结构不合并", () => {
  const data = {
    post: {
      title: "紧凑评论",
      contentHtml: "<p>正文第一段。</p><p>正文第二段。</p>",
    },
    comments: [
      {
        author: "甲",
        floor: "2楼",
        time: "2026-12-15 16:22",
        likeCount: "1",
        replyCount: "1",
        contentHtml: `
          <div class="article-editor mce-content-body">
            <p>评论第一段，含 <strong>加粗</strong> 与 <a href="https://example.com/a">链接</a>。</p>
            <p>评论第二段，紧跟第一段。</p>
            <p>评论第三段。</p>
            <blockquote><p>引用第一段。</p><p>引用第二段。</p></blockquote>
            <ul><li>列表项一</li><li>列表项二</li></ul>
            <p>列表后的独立段落。</p>
            <h3>评论内小标题</h3>
            <table><thead><tr><th>名称</th><th>数量</th></tr></thead><tbody><tr><td>甲</td><td>2</td></tr></tbody></table>
            <pre><code>const x = 1;
const y = 2;</code></pre>
          </div>`,
        attachments: [],
        childComments: [
          {
            author: "乙",
            time: "2026-12-15 16:30",
            // 与真实楼中楼 API 返回一致：行内提及/文字后紧跟多个纯文本 <div> 段落，末尾再接 <p>。
            contentHtml: '<button type="button" class="xs-mention-link">@不**</button> 推荐最近吃过的店，性价比和味道都不错。<div>1、海昌路蜀大侠</div><div>2、海昌路和悦广场附近的惊抓抓老火锅</div><div>蜀大侠、大龙燚、小龙坎这些连锁店也都不错。</div><p>回复最后一段。</p>',
            attachments: [],
          },
        ],
      },
    ],
  };
  const result = core.buildMarkdown(data, {
    baseName: "紧凑评论",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  const md = result.markdown;

  // 帖子正文不在此次调整范围内：仍按原始段落保留空行。
  assert.ok(md.includes("正文第一段。\n\n正文第二段。"), "帖子正文应继续保留原始段落空行");
  // 一级评论：相邻原始段落改为 Markdown 硬换行（行尾两个空格），中间不再有空行。
  assert.ok(md.includes("评论第一段，含 **加粗** 与 [链接](https://example.com/a)。  \n    评论第二段，紧跟第一段。  \n    评论第三段。"), "一级评论相邻段落应以硬换行紧凑连接");
  assert.equal(md.includes("评论第一段，含 **加粗** 与 [链接](https://example.com/a)。\n\n    评论第二段"), false, "评论段落之间不应再有空行");
  // 楼中楼同样使用紧凑排版，并保持嵌套缩进。
  assert.ok(md.includes("    1. 乙 · 2026-12-15 16:30  \n        @不\\*\\* 推荐最近吃过的店，性价比和味道都不错。  \n        1、海昌路蜀大侠  \n        2、海昌路和悦广场附近的惊抓抓老火锅  \n        蜀大侠、大龙燚、小龙坎这些连锁店也都不错。  \n        回复最后一段。"), "楼中楼的行内文字、纯文本 div 段落与 p 段落都应以硬换行紧凑连接");
  assert.equal(md.includes("不错。\n\n        蜀大侠"), false);
  assert.equal(md.includes("不错。\n\n        1、"), false);
  // 复杂结构保持原样：引用块、无序列表、标题、表格、围栏代码块均不因紧凑排版被并入普通段落。
  assert.ok(md.includes("> 引用第一段。\n    > \n    > 引用第二段。"), "引用块保持原有的引用内分段");
  assert.match(md, /- {3}列表项一\n    - {3}列表项二/);
  assert.ok(md.includes("列表后的独立段落。"));
  assert.ok(md.includes("### 评论内小标题"));
  assert.ok(md.includes("| 名称 | 数量 |") && md.includes("| 甲 | 2 |"));
  assert.ok(md.includes("```\n    const x = 1;\n    const y = 2;\n    ```"));
  // 不同评论之间仍保留正常间距。
  assert.ok(md.includes("评论第三段。\n\n    > 引用第一段。"));
});

test("评论内部保持硬换行；评论与子回复之间只插入一个 8px 间隔块", () => {
  const data = {
    post: { title: "评论间距", contentHtml: "<p>正文。</p>" },
    comments: [
      {
        author: "甲",
        floor: "2楼",
        time: "2026-12-17 10:00",
        contentHtml: "<p>甲的第一段。</p><p>甲的第二段。</p>",
        childComments: [
          {
            author: "乙",
            time: "2026-12-17 10:01",
            contentHtml: "<p>乙的回复。</p>",
            childComments: [
              { author: "丁", time: "2026-12-17 10:03", contentHtml: "<p>丁的回复。</p>" },
            ],
          },
          { author: "丙", time: "2026-12-17 10:02", contentHtml: "<p>丙的回复。</p>" },
        ],
      },
      { author: "戊", floor: "3楼", time: "2026-12-17 10:04", contentHtml: "<p>戊的评论。</p>" },
    ],
  };
  const result = core.buildMarkdown(data, {
    baseName: "评论间距",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  const md = result.markdown;
  const gap = '<div style="height:8px"></div>';
  assert.equal(md.split(gap).length - 1, 5, "每条评论/回复各有一个间隔块，共 5 个");
  assert.ok(md.includes(`1. 甲 · 2楼 · 2026-12-17 10:00  \n    甲的第一段。  \n    甲的第二段。\n\n    ${gap}\n\n    1. 乙 · 2026-12-17 10:01  \n        乙的回复。\n\n        ${gap}\n\n        1. 丁 · 2026-12-17 10:03  \n            丁的回复。\n\n            ${gap}\n\n    2. 丙 · 2026-12-17 10:02  \n        丙的回复。\n\n        ${gap}\n\n2. 戊 · 3楼 · 2026-12-17 10:04  \n    戊的评论。\n\n    ${gap}`));
  assert.equal(md.includes("甲的第一段。\n\n    甲的第二段。"), false, "评论内部仍应硬换行，不出现空行");
  assert.equal(md.includes("乙的回复。\n\n        丁的回复。"), false, "子回复的正文也保持紧凑");
});

test("被标记为外链的图片不落盘、不计失败，Markdown 保留原始外链", () => {
  const result = core.buildMarkdown({
    post: {
      title: "外链图片",
      contentHtml: '<p>外链：<img src="https://example.com/photos/outer.png" data-xs-external-image="1" alt="外链图"></p>',
    },
    comments: [
      {
        author: "甲",
        time: "2026-12-17 10:00",
        contentHtml: '<p>评论外链：<img src="https://example.com/comment.gif" data-xs-external-image="1" alt="评论外链图"></p>',
      },
    ],
  }, {
    baseName: "外链图片",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  assert.ok(result.markdown.includes("![外链图](https://example.com/photos/outer.png)"));
  assert.ok(result.markdown.includes("![评论外链图](https://example.com/comment.gif)"));
  assert.equal(result.markdown.includes("未能离线保存"), false);
  assert.deepEqual(Object.keys(result.mediaFiles), []);
  assert.deepEqual(Object.keys(result.emojiFiles), []);
  assert.equal(result.stats.failed, 0);
  assert.equal(result.stats.savedFiles, 0);
  assert.equal(result.stats.emojiFiles, 0);
});

test("支持 01–05 五种回帖格式：默认编号楼层，未知值回退默认", () => {
  const data = {
    post: { title: "格式示例", contentHtml: "<p>正文。</p>" },
    comments: [
      {
        author: "甲", floor: "2楼", time: "2026-12-17 10:00", likeCount: "2", replyCount: "2",
        contentHtml: "<p>第一段。</p><p>第二段。</p>",
        childComments: [
          {
            author: "乙", time: "2026-12-17 10:01", likeCount: "1", contentHtml: "<p>回复正文。</p>",
            childComments: [
              { author: "丁", time: "2026-12-17 10:03", contentHtml: "<p>回复的回复。</p>" },
            ],
          },
          { author: "丙", time: "2026-12-17 10:02", contentHtml: "<p>另一条回复。</p>" },
        ],
      },
      { author: "戊", floor: "3楼", time: "2026-12-17 10:04", contentHtml: "<p>第二条评论。</p>" },
    ],
  };
  const build = (commentStyle) => core.buildMarkdown(data, {
    baseName: "格式示例",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
    commentStyle,
  });

  assert.deepEqual(core.COMMENT_STYLES.map((style) => style.id), ["indent", "flat", "quote", "callout", "ordered"]);
  assert.ok(core.COMMENT_STYLES.every((style) => Object.keys(style).sort().join(",") === "id,index,label"));
  assert.equal(core.normalizeCommentStyle("unknown"), "ordered");
  assert.equal(core.normalizeCommentStyle("flat"), "flat");

  const defaultResult = build(undefined);
  assert.equal(defaultResult.commentStyle, "ordered");
  assert.ok(defaultResult.markdown.includes("1. 甲 · 2楼 · 2026-12-17 10:00 · 点赞 2 · 回复 2  \n    第一段。  \n    第二段。"));
  assert.ok(defaultResult.markdown.includes("    1. 乙 · 2026-12-17 10:01 · 点赞 1  \n        回复正文。"));
  assert.ok(defaultResult.markdown.includes('    <div style="height:8px"></div>'));

  const indent = build("indent").markdown;
  assert.ok(indent.includes("甲 · 2楼 · 2026-12-17 10:00 · 点赞 2 · 回复 2  \n第一段。  \n第二段。"));
  assert.ok(indent.includes("\u200B" + "\u00A0".repeat(4) + "↳ 乙 · 2026-12-17 10:01 · 点赞 1  \n\u200B" + "\u00A0".repeat(4) + "回复正文。"));
  assert.ok(indent.includes("\u200B" + "\u00A0".repeat(8) + "↳ 丁 · 2026-12-17 10:03  \n\u200B" + "\u00A0".repeat(8) + "回复的回复。"));
  assert.equal(indent.includes("1. 甲"), false);

  const flat = build("flat").markdown;
  assert.ok(flat.includes("↳ 乙 回复 甲 · 2026-12-17 10:01 · 点赞 1  \n回复正文。"));
  assert.ok(flat.includes("↳↳ 丁 回复 乙 · 2026-12-17 10:03  \n回复的回复。"));
  assert.ok(flat.includes("\n\n---\n\n戊 · 3楼 · 2026-12-17 10:04  \n第二条评论。"));

  const quote = build("quote").markdown;
  assert.ok(quote.includes("> 乙 · 2026-12-17 10:01 · 点赞 1  \n> 回复正文。"));
  assert.ok(quote.includes("> > 丁 · 2026-12-17 10:03  \n> > 回复的回复。"));

  const callout = build("callout").markdown;
  assert.ok(callout.includes("> [!quote] 回复 3 条\n> ↳ 乙 · 2026-12-17 10:01 · 点赞 1  \n> 回复正文。"));
  assert.ok(callout.includes("> ↳↳ 丁 回复 乙 · 2026-12-17 10:03  \n> 回复的回复。"));
  assert.ok(callout.includes("\n\n戊 · 3楼 · 2026-12-17 10:04  \n第二条评论。"));
});
