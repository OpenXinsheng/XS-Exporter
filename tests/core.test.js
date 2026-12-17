"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../exporter-core.js");
const imageHosts = require("../image-hosts.js");

test("图片域名策略：只把心声帖子与心声图片域名视为内部图片，外链/追踪像素不属于内部图片", () => {
  assert.deepEqual(imageHosts.INTERNAL_IMAGE_HOSTS.slice().sort(), ["xinsheng-image.huawei.com", "xinsheng.huawei.com"]);
  assert.equal(imageHosts.isInternalImageUrl("https://xinsheng-image.huawei.com/tinyimage/v1/images/a_52x52.gif"), true);
  assert.equal(imageHosts.isInternalImageUrl("https://xinsheng.huawei.com/next/detail/img/level2.png"), true);
  assert.equal(imageHosts.isInternalImageUrl("https://example.com/external-photo.png"), false);
  assert.equal(imageHosts.isInternalImageUrl("https://xinsheng-bi.huawei.com/sa.gif"), false);
  assert.equal(imageHosts.isInternalImageUrl("http://xinsheng-image.huawei.com/a.png"), false);
  assert.equal(imageHosts.isInternalImageUrl("data:image/png;base64,AA=="), false);
  assert.equal(imageHosts.isInternalImageUrl(""), false);
  assert.equal(imageHosts.isInternalImageUrl("not a url"), false);
});
const { FakeDirectoryHandle, FakeFileHandle } = require("./fake-fs.js");

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function bytesOfSize(size, header = PNG_HEADER) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = header[index % header.length] ^ ((index * 31) & 0xff);
  for (let index = 0; index < Math.min(size, header.length); index++) bytes[index] = header[index];
  return bytes;
}

function dataUrl(mime, bytes) {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

test("parseDataUrl 支持 base64 与百分号编码并返回原始字节", () => {
  const binary = core.parseDataUrl("data:image/png;charset=utf-8;base64,iVBORw0KGgo=");
  assert.equal(binary.mime, "image/png");
  assert.equal(binary.base64, true);
  assert.deepEqual(Array.from(binary.bytes), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const svg = core.parseDataUrl("data:image/svg+xml,%3Csvg%20xmlns%3D%22x%22%3E%3C%2Fsvg%3E");
  assert.equal(svg.mime, "image/svg+xml");
  assert.equal(new TextDecoder().decode(svg.bytes), '<svg xmlns="x"></svg>');
  assert.equal(core.parseDataUrl("https://example.com/a.png"), null);
  assert.equal(core.parseDataUrl("data:image/png;base64,***"), null);
});

test("所有普通图片不论大小都落盘，不再有内嵌 Base64", () => {
  const folder = "1765867512345_3f9a7c2d";
  for (const size of [1, 141, 102400, 102401]) {
    const registry = core.createMarkdownMediaRegistry(folder);
    const bytes = bytesOfSize(size);
    const saved = core.registerMarkdownImage(registry, dataUrl("image/png", bytes));
    assert.equal(saved.src, `../pic/${folder}/001.png`);
    assert.equal(saved.inline, undefined);
    assert.equal(saved.bytes, size);
    assert.deepEqual(Buffer.from(registry.files["001.png"]), Buffer.from(bytes));
    assert.equal(registry.stats.savedOccurrences, 1);
    assert.equal(registry.stats.savedFiles, 1);
    assert.equal(registry.stats.savedBytes, size);
    assert.equal(registry.stats.inline, undefined);
  }
});

test("小图规范化成落盘的 PNG 字节，不以内嵌 Base64 形式进入 Markdown", () => {
  const folder = "1765867512345_aabbccdd";
  const registry = core.createMarkdownMediaRegistry(folder);
  const source = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E";
  const media = core.registerMarkdownImage(registry, source);
  assert.equal(media.src, `../pic/${folder}/001.svg`);
  assert.deepEqual(Buffer.from(registry.files["001.svg"]), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
  assert.equal(registry.stats.savedFiles, 1);
  assert.equal(registry.nextIndex, 1);
});

test("大图按 MIME 生成扩展名、同图去重、不同图递增命名", () => {
  const folder = "1765867512345_aabbccdd";
  const registry = core.createMarkdownMediaRegistry(folder);
  const jpg = dataUrl("image/jpeg", bytesOfSize(130000, [0xff, 0xd8, 0xff, 0xe0]));
  const first = core.registerMarkdownImage(registry, jpg);
  const duplicate = core.registerMarkdownImage(registry, jpg);
  assert.equal(first.src, `../pic/${folder}/001.jpg`);
  assert.equal(duplicate.src, first.src);
  assert.equal(registry.stats.savedOccurrences, 2);
  assert.equal(registry.stats.savedFiles, 1);
  assert.equal(Object.keys(registry.files).length, 1);

  const webp = core.registerMarkdownImage(registry, dataUrl("image/webp", bytesOfSize(110000, [0x52, 0x49, 0x46, 0x46])));
  assert.equal(webp.src, `../pic/${folder}/002.webp`);
  assert.equal(registry.stats.savedFiles, 2);
  assert.equal(registry.nextIndex, 2);
});

test("同一帖子内相同的小图只写一份文件，多次引用指向同一路径", () => {
  const folder = "1_aaaaaaaa";
  const registry = core.createMarkdownMediaRegistry(folder);
  const small = dataUrl("image/gif", bytesOfSize(500, [0x47, 0x49, 0x46, 0x38]));
  const first = core.registerMarkdownImage(registry, small);
  const second = core.registerMarkdownImage(registry, small);
  assert.equal(first.src, `../pic/${folder}/001.gif`);
  assert.equal(second.src, first.src);
  assert.equal(registry.stats.savedOccurrences, 2);
  assert.equal(registry.stats.savedFiles, 1);
  assert.equal(Object.keys(registry.files).length, 1);
});

test("远程地址、非图片 data URL、损坏 data URL 返回 null 并计入失败", () => {
  const registry = core.createMarkdownMediaRegistry("1_aaaaaaaa");
  assert.equal(core.registerMarkdownImage(registry, "https://example.com/a.png"), null);
  assert.equal(core.registerMarkdownImage(registry, "data:text/plain;base64,aGVsbG8="), null);
  assert.equal(core.registerMarkdownImage(registry, "data:image/png;base64,%%%"), null);
  assert.equal(core.registerMarkdownImage(registry, ""), null);
  assert.equal(core.registerMarkdownImage(registry, "data:image/png);base64,QUFBQQ=="), null, "异常 MIME 不应破坏 Markdown 图片语法");
  assert.equal(registry.stats.failed, 5);
  assert.equal(Object.keys(registry.files).length, 0);
});

test("帖子子目录名严格为毫秒时间戳 + 8 位随机十六进制 ID", () => {
  assert.equal(core.buildPostFolderName(1765867512345, "3F9A7C2D"), "1765867512345_3f9a7c2d");
  assert.match(core.buildPostFolderName(Date.now(), "abcdef01"), /^\d{13}_[0-9a-f]{8}$/);
  assert.throws(() => core.buildPostFolderName(0, "abcdef01"));
  assert.throws(() => core.buildPostFolderName(1765867512345, "xyz"));
  assert.throws(() => core.buildMarkdownMediaRegistry("../escape"));

  assert.equal(core.extensionForMime("image/jpeg"), "jpg");
  assert.equal(core.extensionForMime("image/png"), "png");
  assert.equal(core.extensionForMime("image/svg+xml"), "svg");
  assert.equal(core.extensionForMime("image/avif"), "avif");
});

test("同一毫秒内随机 ID 冲突时自动重试", async () => {
  const pic = new FakeDirectoryHandle("pic");
  await pic.getDirectoryHandle("1765867512345_aaaaaaaa", { create: true });
  const ids = ["aaaaaaaa", "bbbbbbbb"];
  const name = await core.createUniquePostFolderName(pic, {
    now: 1765867512345,
    randomHex: () => ids.shift(),
  });
  assert.equal(name, "1765867512345_bbbbbbbb");
  assert.deepEqual(ids, []);
  await assert.rejects(
    core.createUniquePostFolderName(pic, { now: 1765867512345, randomHex: () => "aaaaaaaa" }),
    /无法生成不重复/
  );
});

test("Markdown 文件名清洗不会产生非法 Windows 文件名或重复扩展名", () => {
  assert.equal(core.buildMarkdownFilename("帖子/标题?."), "帖子_标题_.md");
  assert.equal(core.buildMarkdownFilename("报告.md"), "报告.md");
  assert.equal(core.buildMarkdownFilename("REPORT.MD"), "REPORT.md");
  assert.equal(core.buildMarkdownFilename("CON"), "_CON.md");
  assert.equal(core.buildMarkdownFilename("..."), "心声帖子.md");
  assert.equal(core.buildMarkdownFilename("a".repeat(300)).length, 163);
  assert.ok(core.buildMarkdownFilename("a".repeat(300)).endsWith(".md"));
  assert.ok(!/[\\/:*?"<>|]/.test(core.buildMarkdownFilename('a\\b/c:d*e?f"g<h>i|j')));
});

test("prepare 只创建 md，写入大图时才按需创建 pic 与帖子子目录", async () => {
  const root = new FakeDirectoryHandle("ObsidianVault");
  const target = await core.prepareMarkdownExportTarget(root, {
    baseName: "我的/帖子",
    now: 1765867512345,
    randomHex: () => "abcdef12",
  });
  assert.equal(target.mdFilename, "我的_帖子.md");
  assert.equal(target.postFolderName, "1765867512345_abcdef12");
  assert.deepEqual([...root.directories.keys()].sort(), ["md"]);
  assert.equal(root.directories.has("pic"), false);

  const markdown = "# 标题\n\n![大图](../pic/1765867512345_abcdef12/001.png)\n";
  const bytes = bytesOfSize(120000);
  const result = await core.writeMarkdownExport(target, {
    markdown,
    mediaFiles: { "001.png": bytes },
  });
  assert.deepEqual(result, {
    mdFilename: "我的_帖子.md",
    postFolderName: "1765867512345_abcdef12",
    directoryNames: { md: "md", pic: "pic", emoji: "emoji" },
    mdPath: "md/我的_帖子.md",
    picPath: "pic/1765867512345_abcdef12",
    imageFiles: ["001.png"],
    imageCount: 1,
    emojiPath: "",
    emojiFiles: [],
    newEmojiFiles: [],
    emojiCount: 0,
  });
  assert.equal(root.directories.get("md").files.get("我的_帖子.md").content, markdown);
  assert.deepEqual(Buffer.from(root.directories.get("pic").directories.get("1765867512345_abcdef12").files.get("001.png").content), Buffer.from(bytes));
});

test("没有大图时只写 md，不创建 pic 或空帖子子目录", async () => {
  const root = new FakeDirectoryHandle();
  const target = await core.prepareMarkdownExportTarget(root, { baseName: "小图帖", now: 1765867519999, randomHex: () => "01020304" });
  const result = await core.writeMarkdownExport(target, { markdown: "# 只有小图\n", mediaFiles: {} });
  assert.deepEqual(result, {
    mdFilename: "小图帖.md",
    postFolderName: "",
    directoryNames: { md: "md", pic: "pic", emoji: "emoji" },
    mdPath: "md/小图帖.md",
    picPath: "",
    imageFiles: [],
    imageCount: 0,
    emojiPath: "",
    emojiFiles: [],
    newEmojiFiles: [],
    emojiCount: 0,
  });
  assert.deepEqual([...root.directories.keys()], ["md"]);
  assert.equal(root.directories.get("md").files.get("小图帖.md").content, "# 只有小图\n");
});

test("已有 pic/ 时，本次没有大图也不会新建空帖子子目录", async () => {
  const root = new FakeDirectoryHandle();
  const pic = await root.getDirectoryHandle("pic", { create: true });
  await pic.getDirectoryHandle("old-post", { create: true });
  const target = await core.prepareMarkdownExportTarget(root, { baseName: "无大图", now: 1765867519999, randomHex: () => "01020304" });
  const result = await core.writeMarkdownExport(target, { markdown: "# 仅内嵌小图\n", mediaFiles: {} });
  assert.equal(result.postFolderName, "");
  assert.equal(result.imageCount, 0);
  assert.deepEqual([...pic.directories.keys()], ["old-post"]);
  assert.equal(root.directories.get("md").files.get("无大图.md").content, "# 仅内嵌小图\n");
});

test("表情按内容指纹统一写入 emoji/，重复引用与跨帖子再次导出自动复用", async () => {
  const root = new FakeDirectoryHandle();
  const gifBytes = bytesOfSize(300, [0x47, 0x49, 0x46, 0x38]);
  const pngBytes = bytesOfSize(500, PNG_HEADER);
  const registry = core.createMarkdownMediaRegistry("1_aaaaaaaa");
  const first = core.registerMarkdownEmoji(registry, dataUrl("image/gif", gifBytes));
  const second = core.registerMarkdownEmoji(registry, dataUrl("image/gif", gifBytes));
  const png = core.registerMarkdownEmoji(registry, dataUrl("image/png", pngBytes));
  assert.equal(first.src, second.src);
  assert.match(first.src, /^\.\.\/emoji\/emoji-[0-9a-f]{32}\.gif$/);
  assert.match(png.src, /^\.\.\/emoji\/emoji-[0-9a-f]{32}\.png$/);
  assert.equal(Object.keys(registry.emojiFiles).length, 2);
  assert.equal(registry.stats.emojiOccurrences, 3);
  assert.equal(registry.stats.emojiFiles, 2);
  assert.equal(registry.stats.emojiBytes, 800);
  assert.equal(Object.keys(registry.files).length, 0);
  assert.equal(core.registerMarkdownEmoji(registry, "data:image/png;base64,%%%"), null);
  assert.equal(registry.stats.failed, 1);

  const target = await core.prepareMarkdownExportTarget(root, { baseName: "表情帖", now: 1765867512345, randomHex: () => "aabbccdd" });
  const result = await core.writeMarkdownExport(target, {
    markdown: "有表情",
    mediaFiles: {},
    emojiFiles: registry.emojiFiles,
  });
  assert.equal(result.emojiPath, "emoji");
  assert.equal(result.emojiCount, 2);
  assert.deepEqual(result.emojiFiles.slice().sort(), Object.keys(registry.emojiFiles).sort());
  assert.deepEqual(result.newEmojiFiles.slice().sort(), Object.keys(registry.emojiFiles).sort());
  assert.equal(result.imageCount, 0);
  assert.deepEqual([...root.directories.keys()].sort(), ["emoji", "md"]);
  assert.equal(root.directories.has("pic"), false);
  assert.deepEqual(Buffer.from(root.directories.get("emoji").files.get(first.fileName).content), Buffer.from(gifBytes));
  assert.deepEqual(Buffer.from(root.directories.get("emoji").files.get(png.fileName).content), Buffer.from(pngBytes));

  // 另一个帖子使用相同表情字节：文件名仍相同，写入时跳过已存在的公共文件。
  const registry2 = core.createMarkdownMediaRegistry("2_bbbbbbbb");
  const again = core.registerMarkdownEmoji(registry2, dataUrl("image/gif", gifBytes));
  assert.equal(again.fileName, first.fileName);
  const target2 = await core.prepareMarkdownExportTarget(root, { baseName: "表情帖2", now: 1765867512346, randomHex: () => "ddeeff00" });
  const result2 = await core.writeMarkdownExport(target2, {
    markdown: "有表情2",
    mediaFiles: {},
    emojiFiles: registry2.emojiFiles,
  });
  assert.equal(result2.emojiCount, 1);
  assert.deepEqual(result2.emojiFiles, [first.fileName]);
  assert.deepEqual(result2.newEmojiFiles, []);
  assert.equal(root.directories.get("emoji").files.size, 2);
  assert.equal(root.directories.get("md").files.size, 2);
});

test("大于 100 KB 的表情也进入公共 emoji/ 而不是 pic/，普通图片规则不受影响", () => {
  const registry = core.createMarkdownMediaRegistry("1_aaaaaaaa");
  const largeEmoji = core.registerMarkdownEmoji(registry, dataUrl("image/webp", bytesOfSize(110000, [0x52, 0x49, 0x46, 0x46])));
  assert.match(largeEmoji.src, /^\.\.\/emoji\/emoji-[0-9a-f]{32}\.webp$/);
  assert.equal(Object.keys(registry.files).length, 0);
  assert.equal(Object.keys(registry.emojiFiles).length, 1);
  assert.equal(registry.stats.emojiBytes, 110000);
  assert.equal(registry.stats.savedFiles, 0);
});

test("同名 Markdown 自动编号，已占用的帖子目录名被跳过", async () => {
  const root = new FakeDirectoryHandle();
  const first = await core.prepareMarkdownExportTarget(root, { baseName: "重复", now: 1765867512345, randomHex: () => "aaaaaaaa" });
  await core.writeMarkdownExport(first, { markdown: "first", mediaFiles: { "001.png": bytesOfSize(110000) } });

  const ids = ["aaaaaaaa", "bbbbbbbb"];
  const second = await core.prepareMarkdownExportTarget(root, { baseName: "重复", now: 1765867512345, randomHex: () => ids.shift() });
  assert.equal(second.mdFilename, "重复 (2).md");
  assert.equal(second.postFolderName, "1765867512345_bbbbbbbb");
  await core.writeMarkdownExport(second, { markdown: "second", mediaFiles: { "001.png": bytesOfSize(110000) } });

  const md = root.directories.get("md");
  assert.deepEqual([...md.files.keys()].sort(), ["重复 (2).md", "重复.md"]);
  assert.equal(md.files.get("重复.md").content, "first");
  assert.equal(md.files.get("重复 (2).md").content, "second");
  assert.deepEqual([...root.directories.get("pic").directories.keys()].sort(), ["1765867512345_aaaaaaaa", "1765867512345_bbbbbbbb"]);
});

test("Markdown 写入失败时回滚本次写入的图片、Markdown 与空帖子目录", async () => {
  const root = new FakeDirectoryHandle();
  root.hooks.onGetFile = (directory, file) => {
    if (directory.name === "md" && file.name.endsWith(".md")) file.failClose = true;
  };
  const target = await core.prepareMarkdownExportTarget(root, { baseName: "回滚", now: 1765867512345, randomHex: () => "deadbeef" });
  const error = await core.writeMarkdownExport(target, {
    markdown: "# 不会留下",
    mediaFiles: { "001.png": bytesOfSize(110000), "002.jpg": bytesOfSize(120000) },
    emojiFiles: { "emoji-0123456789abcdef0123456789abcdef.png": bytesOfSize(200) },
  }).then(() => null, (caught) => caught);
  assert.ok(error);
  assert.match(error.message, /模拟关闭失败/);
  assert.deepEqual(error.cleanupErrors, []);
  assert.deepEqual(root.snapshot(), {
    files: {},
    directories: { md: { files: {}, directories: {} } },
  });
});

test("回滚只删除本次新建的表情文件，已有共用表情不受影响", async () => {
  const root = new FakeDirectoryHandle();
  const emoji = await root.getDirectoryHandle("emoji", { create: true });
  const existingName = "emoji-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.gif";
  const existingFile = await emoji.getFileHandle(existingName, { create: true });
  const existingBytes = bytesOfSize(111, [0x47, 0x49, 0x46, 0x38]);
  existingFile.content = Buffer.from(existingBytes);
  const newName = "emoji-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.gif";
  root.hooks.onGetFile = (directory, file) => {
    if (directory.name === "md" && file.name.endsWith(".md")) file.failClose = true;
  };
  const target = await core.prepareMarkdownExportTarget(root, { baseName: "表情回滚", now: 1765867512345, randomHex: () => "cafebabe" });
  const error = await core.writeMarkdownExport(target, {
    markdown: "# 不保留",
    mediaFiles: {},
    emojiFiles: { [existingName]: existingBytes, [newName]: bytesOfSize(222, [0x47, 0x49, 0x46, 0x38]) },
  }).then(() => null, (caught) => caught);
  assert.ok(error);
  assert.deepEqual(error.cleanupErrors, []);
  assert.equal(root.directories.get("md").files.size, 0);
  assert.deepEqual([...emoji.files.keys()], [existingName]);
  assert.deepEqual(Buffer.from(emoji.files.get(existingName).content), Buffer.from(existingBytes));
});

test("第二张图片写入失败时第一张图片也不会残留", async () => {
  const root = new FakeDirectoryHandle();
  root.hooks.onGetFile = (directory, file) => {
    if (file.name === "002.jpg") file.failWrite = true;
  };
  const target = await core.prepareMarkdownExportTarget(root, { baseName: "回滚图片", now: 1765867512345, randomHex: () => "cafebabe" });
  const error = await core.writeMarkdownExport(target, {
    markdown: "# 内容",
    mediaFiles: { "001.png": bytesOfSize(110000), "002.jpg": bytesOfSize(120000, [0xff, 0xd8, 0xff, 0xe0]) },
  }).then(() => null, (caught) => caught);
  assert.ok(error);
  assert.match(error.message, /模拟写入失败/);
  assert.deepEqual(error.cleanupErrors, []);
  assert.deepEqual(root.snapshot(), {
    files: {},
    directories: { md: { files: {}, directories: {} } },
  });
});

test("回滚过程中清理失败会记录 cleanupErrors，并保留原始错误", async () => {
  const root = new FakeDirectoryHandle();
  root.hooks.onGetFile = (directory, file) => {
    if (directory.name === "md" && file.name.endsWith(".md")) file.failClose = true;
  };
  root.hooks.failRemove = (directory, name) => directory.name === "1765867512345_00000001" && name === "001.png";
  const target = await core.prepareMarkdownExportTarget(root, { baseName: "清理失败", now: 1765867512345, randomHex: () => "00000001" });
  const error = await core.writeMarkdownExport(target, {
    markdown: "# 内容",
    mediaFiles: { "001.png": bytesOfSize(110000) },
  }).then(() => null, (caught) => caught);
  assert.ok(error);
  assert.match(error.message, /模拟关闭失败/);
  assert.equal(error.cleanupErrors.length, 1);
  assert.match(error.cleanupErrors[0].message, /模拟删除失败/);
  assert.equal(root.directories.get("md").files.size, 0);
  assert.equal(root.directories.get("pic").directories.get("1765867512345_00000001").files.has("001.png"), true);
});

test("根目录 md/pic/emoji 被同名文件占用时给出明确错误", async () => {
  const root = new FakeDirectoryHandle();
  root.files.set("md", new FakeFileHandle("md", root));
  await assert.rejects(
    core.prepareMarkdownExportTarget(root, { baseName: "布局冲突", now: 1765867512345, randomHex: () => "12345678" }),
    (error) => error.code === "LAYOUT_PATH_BLOCKED" && /“md”已被同名文件占用/.test(error.message)
  );
  assert.equal(root.directories.has("pic"), false);

  const root2 = new FakeDirectoryHandle();
  root2.files.set("pic", new FakeFileHandle("pic", root2));
  await assert.rejects(
    core.prepareMarkdownExportTarget(root2, { baseName: "布局冲突", now: 1765867512345, randomHex: () => "12345678" }),
    (error) => error.code === "LAYOUT_PATH_BLOCKED" && /“pic”已被同名文件占用/.test(error.message)
  );

  const root3 = new FakeDirectoryHandle();
  root3.files.set("emoji", new FakeFileHandle("emoji", root3));
  await assert.rejects(
    core.prepareMarkdownExportTarget(root3, { baseName: "布局冲突", now: 1765867512345, randomHex: () => "12345678" }),
    (error) => error.code === "LAYOUT_PATH_BLOCKED" && /“emoji”已被同名文件占用/.test(error.message)
  );
});

test("写入前拒绝路径穿越图片名与缺失目标", async () => {
  const root = new FakeDirectoryHandle();
  const target = await core.prepareMarkdownExportTarget(root, { baseName: "安全", now: 1765867512345, randomHex: () => "12345678" });
  await assert.rejects(
    core.writeMarkdownExport(target, { markdown: "# x", mediaFiles: { "../escape.png": new Uint8Array([1]) } }),
    /图片文件名不合法/
  );
  assert.deepEqual(root.snapshot(), { files: {}, directories: { md: { files: {}, directories: {} } } });
  await assert.rejects(core.prepareMarkdownExportTarget(null, { baseName: "x" }), /没有可写入的保存根目录/);
  await assert.rejects(core.writeMarkdownExport(null, { markdown: "x" }), /导出目标尚未准备好/);
});

test("resolveUniqueMarkdownFilename 会跳过被同名文件夹占用的名字", async () => {
  const md = new FakeDirectoryHandle("md");
  md.directories.set("同名.md", new FakeDirectoryHandle("同名.md", md));
  md.files.set("同名 (2).md", new FakeFileHandle("同名 (2).md", md));
  assert.equal(await core.resolveUniqueMarkdownFilename(md, "同名.md"), "同名 (3).md");
});

test("目录名默认值与合法性校验：允许中文和空格，拒绝路径、非法字符、保留名与重名", () => {
  assert.deepEqual(core.normalizeDirectoryNames({}), { md: "md", pic: "pic", emoji: "emoji" });
  assert.deepEqual(core.normalizeDirectoryNames({ md: "  ", pic: "", emoji: null }), { md: "md", pic: "pic", emoji: "emoji" });
  assert.deepEqual(core.normalizeDirectoryNames({ md: " 笔记 ", pic: "图片 库", emoji: "表情" }), { md: "笔记", pic: "图片 库", emoji: "表情" });
  for (const bad of ["a/b", "a\\b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", "a\u0000b", ".", "..", "name.", "CON", "con.txt", "Nul", "COM1", "LPT9"]) {
    assert.throws(() => core.normalizeDirectoryName(bad, "md", "图片"), /目录名/);
  }
  assert.throws(() => core.normalizeDirectoryName("a".repeat(65), "md", "图片"), /不能超过/);
  assert.equal(core.normalizeDirectoryName("a".repeat(64), "md", "图片").length, 64);
  assert.throws(() => core.normalizeDirectoryNames({ md: "Docs", pic: "docs" }), /不能相同/);
  assert.throws(() => core.normalizeDirectoryNames({ pic: "md" }), /不能相同/);
  assert.throws(() => core.normalizeDirectoryNames({ emoji: "PIC" }), /不能相同/);
});

test("自定义目录名作用于 Markdown 相对引用并真实写入自定义目录", async () => {
  const folder = "1765867512345_a1b2c3d4";
  const names = { md: "笔记", pic: "图库", emoji: "表情" };
  const registry = core.createMarkdownMediaRegistry(folder, { pic: names.pic, emoji: names.emoji });
  const small = core.registerMarkdownImage(registry, dataUrl("image/png", bytesOfSize(300)));
  const large = core.registerMarkdownImage(registry, dataUrl("image/jpeg", bytesOfSize(120000, [0xff, 0xd8, 0xff, 0xe0])));
  const emoji = core.registerMarkdownEmoji(registry, dataUrl("image/gif", bytesOfSize(280, [0x47, 0x49, 0x46, 0x38])));
  assert.equal(small.src, `../图库/${folder}/001.png`);
  assert.equal(large.src, `../图库/${folder}/002.jpg`);
  assert.equal(emoji.src, `../表情/emoji-${emoji.fileName.slice(6, 38)}.gif`);

  const root = new FakeDirectoryHandle("根目录");
  const target = await core.prepareMarkdownExportTarget(root, {
    baseName: "自定义目录",
    directoryNames: names,
    now: 1765867512345,
    randomHex: () => "a1b2c3d4",
  });
  assert.deepEqual(target.directoryNames, names);
  assert.deepEqual([...root.directories.keys()], ["笔记"]);
  const result = await core.writeMarkdownExport(target, {
    markdown: "# 自定义\n",
    mediaFiles: registry.files,
    emojiFiles: registry.emojiFiles,
  });
  assert.deepEqual([...root.directories.keys()].sort(), ["图库", "笔记", "表情"].sort());
  assert.equal(root.directories.has("md"), false);
  assert.equal(root.directories.has("pic"), false);
  assert.equal(root.directories.has("emoji"), false);
  assert.equal(result.mdPath, "笔记/自定义目录.md");
  assert.equal(result.picPath, `图库/${folder}`);
  assert.equal(result.emojiPath, "表情");
  assert.equal(root.directories.get("笔记").files.get("自定义目录.md").content, "# 自定义\n");
  assert.deepEqual([...root.directories.get("图库").directories.keys()], [folder]);
  assert.deepEqual([...root.directories.get("图库").directories.get(folder).files.keys()], ["001.png", "002.jpg"]);
  assert.equal(root.directories.get("表情").files.size, 1);
  assert.ok(root.directories.get("表情").files.has(emoji.fileName));
});

test("自定义目录名非法或与同名文件冲突时拒绝写入，不产生半成品", async () => {
  const root = new FakeDirectoryHandle();
  await assert.rejects(
    core.prepareMarkdownExportTarget(root, { baseName: "非法", directoryNames: { pic: "../escape" } }),
    /图片目录名/
  );
  assert.equal(root.directories.size, 0);
  const root2 = new FakeDirectoryHandle();
  root2.files.set("图库", new FakeFileHandle("图库", root2));
  await assert.rejects(
    core.prepareMarkdownExportTarget(root2, { baseName: "占用", directoryNames: { md: "笔记", pic: "图库", emoji: "表情" } }),
    (error) => error.code === "LAYOUT_PATH_BLOCKED" && /“图库”已被同名文件占用/.test(error.message)
  );
  assert.equal(root2.directories.has("笔记"), true);
  assert.equal(root2.directories.has("表情"), false);
});
