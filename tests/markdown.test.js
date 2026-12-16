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
        contentHtml: `<p>评论 <img src="${SMALL_GIF}" alt="微笑"></p>`,
        attachments: [{ id: "a1", filename: "评论附件.txt" }],
        childComments: [
          {
            author: "王五",
            time: "2026-12-16 11:05",
            likeCount: "1",
            dislikeCount: "0",
            contentHtml: `<p>楼中楼</p><p><img src="${CHILD_WEBP}" alt="楼中楼大图"></p>`,
            attachments: [],
          },
        ],
      },
    ],
  };
}

test("完整 Markdown：正文元信息、小图内嵌、大图相对引用、视频封面、评论与楼中楼", () => {
  const result = core.buildMarkdown(makeRichData(), {
    baseName: "升级版 测试",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });

  assert.equal(result.filename, "升级版 测试.md");
  assert.equal(result.postFolderName, FOLDER);
  assert.deepEqual(Object.keys(result.mediaFiles), ["001.jpg", "002.png", "003.webp"]);
  assert.deepEqual(result.stats, {
    inline: 2,
    inlineBytes: 700,
    savedOccurrences: 4,
    savedFiles: 3,
    savedBytes: 120000 + 110000 + 105000,
    failed: 0,
  });

  const md = result.markdown;
  assert.ok(md.startsWith("# 升级版 测试\n"));
  assert.match(md, /> \*\*作者：\*\* 张三/);
  // escapeMarkdownInline 沿用原插件：日期中的连字符会转义，Obsidian 正常显示原文。
  assert.match(md, /> \*\*发布时间：\*\* 2026\\-12\\-16 10:00/);
  assert.match(md, /> \*\*原文链接：\*\* <https:\/\/xinsheng\.huawei\.com\/next\/detail\/abc\?uuid=u1>/);
  assert.match(md, /> \*\*阅读：\*\* 123/);
  assert.match(md, /> \*\*点赞：\*\* 7/);
  assert.match(md, /> \*\*评论：\*\* 2/);
  assert.match(md, /## 正文/);
  assert.match(md, /正文\*\*加粗\*\*与\[链接\]\(https:\/\/example\.com\/a\)，换行 {2}\n第二行。/);

  // 小图：标准 Markdown 图片 + canonical base64，不写文件。
  assert.ok(md.includes(`![小表情](${SMALL_PNG})`));
  assert.ok(md.includes(`![微笑](${SMALL_GIF})`));
  assert.equal(result.mediaFiles["001.png"], undefined);
  assert.equal(result.mediaFiles["002.gif"], undefined);
  assert.equal(result.mediaFiles["003.gif"], undefined);

  // 大图：相对 md/ 的 ../pic/<帖子子目录>/ 路径，同一张图复用同一文件。
  assert.ok(md.includes(`![演示视频封面](../pic/${FOLDER}/001.jpg)`));
  assert.ok(md.includes(`![大图](../pic/${FOLDER}/002.png)`));
  assert.ok(md.includes(`![重复大图](../pic/${FOLDER}/002.png)`));
  assert.ok(md.includes(`![楼中楼大图](../pic/${FOLDER}/003.webp)`));
  assert.ok(md.includes("**演示视频**"));
  assert.ok(md.includes("视频简介"));

  // 视频仅保留封面，数据不会内嵌为视频；原 HTML 附件占位、script 与危险属性不进入 Markdown。
  assert.equal(md.includes("data:video"), false);
  assert.equal(md.includes("<video"), false);
  assert.equal(md.includes("window.__pwned"), false);
  assert.equal(md.includes("不应出现的附件占位"), false);
  assert.equal(md.includes("srcset"), false);
  assert.equal(md.includes("data-original-src"), false);
  assert.equal(md.includes("src=\"data:image"), false);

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

  // 评论、置顶标识与原楼层号、楼中楼标题与元信息。
  assert.ok(md.includes("### 置顶 · 2楼 · 李四"));
  assert.ok(md.includes("#### 回复 1 · 王五"));
  assert.ok(md.includes("> **时间：** 2026\\-12\\-16 11:00"));
  assert.ok(md.includes("> **回帖：** 1"));
  assert.ok(md.endsWith("---\n"));

  // 所有保存图片的链接从 md/ 出发解析后，都落在 pic/<帖子子目录>/ 且在文件清单中。
  const relativeSources = Array.from(md.matchAll(/!\[[^\]]*\]\((\.\.\/pic\/[^)]+)\)/g), (match) => match[1]);
  assert.equal(relativeSources.length, 4);
  for (const relative of relativeSources) {
    assert.equal(relative.startsWith("../pic/"), true);
    const resolved = path.posix.normalize(path.posix.join("md", relative));
    assert.equal(resolved, `pic/${FOLDER}/${path.posix.basename(relative)}`);
    assert.ok(result.mediaFiles[path.posix.basename(relative)] instanceof Uint8Array);
  }
});

test("小图 Base64 只来自 data:image，Markdown 中内嵌数量正确", () => {
  const result = core.buildMarkdown(makeRichData(), {
    baseName: "统计",
    postFolderName: FOLDER,
    document: dom.window.document,
    createTurndownService,
  });
  const inlineSources = Array.from(result.markdown.matchAll(/!\[[^\]]*\]\((data:[^)]+)\)/g), (match) => match[1]);
  assert.equal(inlineSources.length, 2);
  for (const src of inlineSources) {
    assert.match(src, /^data:image\/(png|gif);base64,[A-Za-z0-9+/=]+$/);
    const parsed = core.parseDataUrl(src);
    assert.ok(parsed.bytes.length <= core.IMAGE_INLINE_LIMIT_BYTES);
  }
  assert.equal(result.markdown.match(/data:image\//g).length, 2);
});

test("无大图时不产生任何图片文件；远程失败与坏 data URL 保留原插件的失败提示", () => {
  const data = {
    post: {
      title: "失败与内嵌",
      contentHtml: `
        <p><img src="${SMALL_PNG}" alt="表情"></p>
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
  assert.deepEqual(Object.keys(result.mediaFiles), []);
  assert.equal(result.stats.inline, 1);
  assert.equal(result.stats.savedFiles, 0);
  assert.equal(result.stats.failed, 3);
  assert.ok(result.markdown.includes(`![表情](${SMALL_PNG})`));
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

test("百分号编码的大 SVG 作为文件保存为 .svg，小 SVG 内嵌为 base64", () => {
  const smallSvg = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3Ccircle%2F%3E%3C%2Fsvg%3E";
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
  assert.ok(result.markdown.includes("![小矢量](data:image/svg+xml;base64,"));
  assert.ok(result.markdown.includes(`![大矢量](../pic/${FOLDER}/001.svg)`));
  assert.deepEqual(Object.keys(result.mediaFiles), ["001.svg"]);
  assert.equal(new TextDecoder().decode(result.mediaFiles["001.svg"]), largeText);
  assert.ok(result.mediaFiles["001.svg"].length > core.IMAGE_INLINE_LIMIT_BYTES);
});
