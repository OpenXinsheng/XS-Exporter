"use strict";

// 生成一个可直接用 Obsidian 打开的本地示例库，用来检查当前版本的导出规则：
// - md/ 下的 Markdown 不再内嵌任何普通图片 Base64
// - 表情统一进入公共 emoji/ 目录，按内容指纹命名并跨帖复用
// - 普通小图、大图、视频封面全部保存到 pic/<时间戳_随机ID>/ 并用相对路径引用
// 示例图片来自 tests/fixtures，仅用于展示，不是真实心声帖子数据。

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const core = require("../exporter-core.js");

const ROOT = path.resolve(__dirname, "..");
const FIXTURES = path.join(ROOT, "tests", "fixtures");
const VAULT = path.join(ROOT, "examples", "Obsidian演示库");
const FOLDER = "1797406560384_a5b20da1";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://xinsheng.huawei.com/next/detail/demo" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter;
globalThis.HTMLElement = dom.window.HTMLElement;

const TurndownService = require("../vendor/turndown.js");
const gfmSource = fs.readFileSync(path.join(ROOT, "vendor", "turndown-plugin-gfm.js"), "utf8");
const turndownPluginGfm = new Function(`${gfmSource}\nreturn turndownPluginGfm;`)();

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

function dataUrl(file, mime) {
  return `data:${mime};base64,${fs.readFileSync(path.join(FIXTURES, file)).toString("base64")}`;
}

const small = dataUrl("small-icon.png", "image/png");
const large = dataUrl("large-photo.png", "image/png");
const cover = dataUrl("video-cover.jpg", "image/jpeg");

const data = {
  post: {
    title: "Obsidian 显示验证（v3 示例）",
    author: "示例作者",
    publishTime: "2026-12-16 10:00",
    url: "https://xinsheng.huawei.com/next/detail/demo",
    browseCount: "128",
    likeCount: "16",
    dislikeCount: "0",
    commentCount: "1",
    contentHtml: `
      <p>这个文件由升级版导出核心生成，用来检查 Markdown 和图片在 <strong>Obsidian</strong> 中的显示效果。</p>
      <h2>正文小标题</h2>
      <p>下面是一张 <strong>普通小图</strong>：v3 起不再内嵌 Base64，它和其他图片一样保存到 <code>pic/${FOLDER}/</code>，Markdown 用相对路径引用。</p>
      <p><img src="${small}" alt="落盘的小图"></p>
      <blockquote><p>引用块：路径写对后，Obsidian 的阅读视图应直接显示下面的大图。</p></blockquote>
      <p>下面是一张 <strong>大图</strong>，同样保存在 <code>pic/${FOLDER}/</code>，Markdown 用相对路径 <code>../pic/…</code> 引用：</p>
      <p><img src="${large}" alt="相对路径大图"></p>
      <table><thead><tr><th>检查项</th><th>预期</th></tr></thead><tbody><tr><td>普通小图</td><td>相对路径落盘显示</td></tr><tr><td>大图</td><td>相对路径落盘显示</td></tr><tr><td>表情</td><td>公共 emoji 目录等宽内联显示</td></tr></tbody></table>
      <ul><li>无序列表一</li><li>无序列表二</li></ul>
      <p><del>这条删除线由 GFM 规则转换</del></p>
      <div class="xs-exported-video">
        <div class="xs-video-title">演示视频（仅保留封面）</div>
        <div class="xs-video-poster"><img src="${cover}" alt="视频封面"></div>
        <div class="xs-video-intro">视频正文不下载；封面同样保存到独立的图片目录中。</div>
      </div>
    `,
    attachments: [{ id: "demo", filename: "示例附件.pdf" }],
  },
  comments: [
    {
      id: "demo-c1",
      author: "示例评论者",
      floor: "2楼",
      time: "2026-12-16 10:05",
      likeCount: "3",
      dislikeCount: "0",
      replyCount: "1",
      contentHtml: `<p>评论区的表情统一存入公共 emoji 目录：<img src="${small}" data-class="editor-emoji-insert" alt="微笑"></p>`,
      attachments: [],
      childComments: [
        {
          author: "示例回复者",
          time: "2026-12-16 10:06",
          likeCount: "1",
          dislikeCount: "0",
          contentHtml: "<p>楼中楼回复也保留在 Markdown 中。</p>",
          attachments: [],
        },
      ],
    },
  ],
};

const built = core.buildMarkdown(data, {
  baseName: data.post.title,
  postFolderName: FOLDER,
  document: dom.window.document,
  createTurndownService,
});

if (built.markdown.includes("data:image/") || built.markdown.includes("base64,")) {
  throw new Error("当前示例输出不应包含内嵌 Base64 图片");
}

fs.rmSync(VAULT, { recursive: true, force: true });
fs.mkdirSync(path.join(VAULT, core.DEFAULT_DIRECTORY_NAMES.md), { recursive: true });
fs.mkdirSync(path.join(VAULT, core.DEFAULT_DIRECTORY_NAMES.pic, FOLDER), { recursive: true });
if (built.stats.emojiFiles > 0) fs.mkdirSync(path.join(VAULT, core.DEFAULT_DIRECTORY_NAMES.emoji), { recursive: true });
fs.writeFileSync(path.join(VAULT, core.DEFAULT_DIRECTORY_NAMES.md, built.filename), built.markdown, "utf8");
for (const [name, bytes] of Object.entries(built.mediaFiles)) {
  fs.writeFileSync(path.join(VAULT, core.DEFAULT_DIRECTORY_NAMES.pic, FOLDER, name), bytes);
}
for (const [name, bytes] of Object.entries(built.emojiFiles)) {
  fs.writeFileSync(path.join(VAULT, core.DEFAULT_DIRECTORY_NAMES.emoji, name), bytes);
}
console.log(`示例库：${VAULT}`);
console.log(`Markdown：${core.DEFAULT_DIRECTORY_NAMES.md}/${built.filename}`);
console.log(`普通图片全部落盘 ${built.stats.savedFiles} 张（${Object.keys(built.mediaFiles).join("、")}）；公共表情 ${built.stats.emojiFiles} 个（${Object.keys(built.emojiFiles).join("、")}）；Markdown 内嵌 Base64 图片 0 处`);
