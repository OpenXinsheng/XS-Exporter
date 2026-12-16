# 心声 Markdown 导出助手 v2.0.0

基于 [buggg-hfc/xinsheng-exporter](https://github.com/buggg-hfc/xinsheng-exporter) v1.55 的目录版升级。它保留原插件的网页元素抓取、API 优先取数、全量/精简模式、评论/楼中楼与页面补充信息对账、HTML 清洗、Turndown 转换等逻辑，但**只导出 Markdown 和图片**，并直接写入你自定义的固定根目录：

```text
<自定义根目录>/
├── md/
│   └── 帖子标题.md
└── pic/
    └── 1797406560384_a5b20da1/     ← 时间戳_随机ID，每个帖子独立子目录
        ├── 001.jpg                ← 仅 >100 KB 的图片会落盘
        └── 002.png
```

可以直接用 Obsidian 打开 `<自定义根目录>` 作为库（Vault）。Markdown 位于 `md/`，大图位于同级 `pic/`，相对链接解析后正好落在 `pic/<帖子子目录>/`。

![工具栏弹窗：只导出 Markdown、目录结构与图片分流规则](docs/screenshots/popup.png)

![帖子页 Markdown 导出设置：固定根目录与目录结构说明](docs/screenshots/export-settings.png)

## 功能

- **只导出 Markdown**：不生成 HTML、Markdown 离线 ZIP、附件 ZIP，也没有“同时导出多种格式”的选项。
- **固定保存根目录**：在帖子页右下角 ⚙ 中用浏览器的目录选择器指定，同一心声域名下所有帖子共用；未选择目录时不会导出，也不会回退到浏览器“下载”目录。
- **目录布局**：自动在根目录下创建 `md/` 和 `pic/`。Markdown 写入 `md/`；每次成功导出都会在 `pic/` 下为该帖新建一个独立子目录，没有大图时该目录为空。
- **帖子图片子目录名**：严格为 `毫秒时间戳_8位随机十六进制ID`，例如 `1797406560384_a5b20da1`。随机 ID 由 `crypto.getRandomValues` 生成；极低概率撞名时会自动重试。
- **图片按实际字节数分流**（不是按 base64 字符串长度）：
  - `≤100 KB`（`100 × 1024 = 102,400` 字节）：规范化为 `data:image/...;base64,...` 直接内嵌到 Markdown，不保存为文件。
  - `>100 KB`：保存原始二进制到 `pic/<帖子子目录>/`，Markdown 写相对路径 `../pic/<帖子子目录>/<序号>.<扩展名>`。
- **去重与命名**：同一帖子里内容完全相同的多张大图只保存一份，多处引用同一路径；文件名按处理顺序递增（`001.jpg`、`002.png`…），扩展名由真实 MIME 决定。
- **视频只保留封面**：封面按上面的 100 KB 规则处理，不下载完整视频，也不会把巨大的视频 data URL 塞进 Markdown。
- **附件只记录名称**：沿用原插件提取到的附件列表，以“附件（仅列名称，未下载）”列在 Markdown 中，不下载附件、不生成压缩包。
- **同名不覆盖**：`md/` 已有同名 Markdown 时自动生成 `标题 (2).md`、`标题 (3).md`；每次导出的 `pic/` 子目录也各自独立。
- **沿用原抓取/清洗方案**：帖子正文优先 API，全量模式补充页面信息并对账回填页面独有评论；精简模式严格仅用 API；保留置顶、楼层、点赞/点踩/回帖数、投票、活动报名、结构化字段（排除设备/附件/昵称/有效时间等）、表格/删除线/任务列表/代码块、评论及楼中楼。
- **仅本地写入**：不新增任何上传服务或第三方接口；页面登录态仍由浏览器负责，设置保存在 `chrome.storage`，目录句柄沿用原插件的方式保存在心声页面同源 IndexedDB。

## 安装

1. 使用 `dist/xinsheng-markdown-exporter-v2.0.0.zip`：
   - 解压后，在 Chrome / Edge 打开 `chrome://extensions/` 或 `edge://extensions/`；
   - 打开“开发者模式”，点击“加载已解压的扩展程序”（Edge 为“加载解压缩的扩展”）；
   - 选择解压出来的 `xinsheng-markdown-exporter-v2.0.0` 文件夹（里面应直接可见 `manifest.json`）。
2. 也可以不压缩，直接选择仓库中的 [`dist/xinsheng-markdown-exporter-v2.0.0`](dist/xinsheng-markdown-exporter-v2.0.0) 文件夹加载。
3. 打开或刷新心声帖子详情页：`https://xinsheng.huawei.com/next/detail/*`。右下角出现“导出”和 ⚙ 按钮后即可使用。

> 需要桌面版 Chromium 内核浏览器（Chrome / Edge）。目录写入使用 File System Access API，Firefox、Safari 和移动端浏览器不支持。Chrome 137+ 的品牌版可能不再允许命令行 `--load-extension`，但通过扩展管理页“加载已解压的扩展程序”仍可正常安装使用。

## 使用

1. 在心声帖子详情页点击右下角 **⚙**。
2. 点击“选择保存根目录”，选择一个自定义目录（推荐直接选择 Obsidian 库根目录），并允许浏览器写入。后续导出的结构如下：

   ```text
   <保存根目录>/
   ├── md/帖子标题.md
   └── pic/1797406560384_a5b20da1/001.jpg
   ```

3. 关闭设置，点击“导出”，保持页面打开直到进度面板完成。成功后进度面板自动隐藏。
4. 用 Obsidian 打开该根目录作为库，打开 `md/` 下的 Markdown：
   - 小图是标准 Markdown 图片语法中的 Base64 data URL，直接显示；
   - 大图是 `![alt](../pic/<帖子子目录>/<序号>.<扩展名>)`，从该 Markdown 所在位置解析到根目录的 `pic/` 下。

### Obsidian 路径约定

- 请把 **根目录**（同时包含 `md/` 和 `pic/` 的那一层）作为库打开，或让库包含这个根目录；不要只把 `md/` 单独作为库，否则 `../pic/` 会指向库外。
- 不要移动、重命名或删除 `pic/`，也不要单独移动 Markdown 到其他层级；`md/` 与 `pic/` 必须保持同级。
- 示例输出见 [`examples/Obsidian演示库`](examples/Obsidian演示库)：其中包含内嵌小图、相对路径大图、视频封面、表格、评论与楼中楼，可直接用 Obsidian 打开验证。

### 已实际验证的 Obsidian 显示

已用 **Obsidian 1.15.1**（Windows）实际打开示例库的副本，并在默认实时预览（Live Preview）与阅读视图（Ctrl+E）中检查图片加载：

- Base64 内嵌的正文小图、评论表情：`naturalWidth = 64`，`complete = true`，正常显示；
- 通过 `../pic/1797406560384_a5b20da1/002.png` 引用的大图：Obsidian 解析为库内 `pic/.../002.png`，`naturalWidth = 480`、`naturalHeight = 480`，正常显示；
- 通过相对路径引用的视频封面 `001.jpg`：`naturalWidth = 640`、`naturalHeight = 360`，正常显示。

![Obsidian 实时预览：Base64 小图（上）与 ../pic 相对路径大图（下）均正常显示](docs/screenshots/obsidian-live-preview-relative.png)

完整的验证环境、命令与结果见 [`docs/验证记录.md`](docs/验证记录.md)。

### 目录权限与失效

目录句柄保存在心声页面同源的 IndexedDB 中。浏览器重启、权限被撤销、站点数据被清理或目录不可用时，导出会报错并自动打开设置；请在 ⚙ 中重新授权或更换根目录。本扩展不会静默写到浏览器下载目录。

如果根目录里已存在一个名为 `md` 或 `pic` 的**文件**，会在导出时提示“已被同名文件占用”，请移走该文件或更换目录。如果 `md/` 中已有同名 `.md`，新文件自动使用 `标题 (2).md`。

## 工具栏设置

点击浏览器工具栏中的扩展图标，可修改：

- **导出模式**：全量模式 / 精简模式（含义同原插件）。
- **悬浮按钮主题色**：只影响帖子页右下角悬浮按钮外观。
- **Markdown 文件名模板**：支持 `$uuid`、`$title`、`$date`、`$time`、`$author`；模板里不需要写 `.md`，预览会显示为 `md/<文件名>.md`。

保存根目录只能在帖子页的 ⚙ 设置中选择或更换，因为目录句柄必须由心声页面持有才能直接写入你选择的固定目录，这也是原插件的实现方式。

## 与原插件的关系

保留并复用的部分：

- `page-bridge.js`、`background.js` 的页面桥接、API/媒体抓取；
- `content.js` 的帖子与评论抓取、全量/精简模式、DOM 兜底/补充、置顶与楼层、HTML 清洗、图片/表情抓取、视频封面处理；
- 原插件“在帖子页保存目录句柄到同源 IndexedDB”的方式，以及同名文件自动编号的安全策略；
- 原 `vendor/turndown.js`、`vendor/turndown-plugin-gfm.js` 转换方案和相应开源许可。

升级改动：

- 新增 [`exporter-core.js`](exporter-core.js)：Markdown 渲染、100 KB 图片分流、帖子子目录命名、`md/`/`pic/` 目录准备与写入、失败回滚。
- 重写 `exportPost()` 的保存段：强制仅 Markdown；不再下载附件/完整视频/HTML/ZIP；改由 `md/` + `pic/` 布局直接写入。
- 重写工具栏弹窗与帖子页设置面板：移除 HTML、附件、完整视频、离线包相关选项，增加 Markdown 目录版说明。
- 增加图标、构建脚本、单元测试、真实 Chromium 浏览器端到端测试和 Obsidian 示例库。

源码中仍保留部分旧版 HTML/附件生成函数（未被 UI 或导出流程调用），以便最大限度保持原抓取/清洗代码不动；它们不会产生任何 HTML、ZIP、附件或完整视频输出。

## 已知范围与限制

- **不生成 HTML、ZIP、附件文件或完整视频**。附件只列名称；视频只保留封面并按图片规则处理。
- 不支持 Firefox/Safari/移动端，因为目录直接写入依赖 File System Access API。
- 图片抓取依赖当前心声页面的登录态及原插件已有的主机权限。抓取失败的图片会在 Markdown 中变成 `[图片未能离线保存]` 之类的提示，导出完成时会弹窗提醒数量；不会留下不可用的远程链接。
- 同一图片的原始网络响应若失败，大图去重只对成功取得且内容完全相同的 data URL 生效。
- 100 KB 阈值按二进制字节数计（`1024` 字节/ KB）；base64 编码后的字符串体积约为原始字节的 `4/3`，不参与阈值判断。
- 本版本面向心声帖子详情页；未在原项目支持范围外的页面运行。

## 开发与测试

环境：Node.js 20+（本项目在 Node.js 22 下开发和验证）。

```powershell
npm install

# 只运行核心 / Markdown 单元测试
npm run test:unit

# 运行全部测试（含真实浏览器端到端）
npm test

# 重新生成内置安装目录与 zip
npm run build

# 重新生成 Obsidian 示例库
node scripts/build-demo-vault.js
```

测试说明：

- `tests/core.test.js`：18 个用例，覆盖 100 KB 边界（102,400 / 102,401 字节）、小图内嵌、大图命名/去重、帖子子目录名格式与碰撞重试、文件名清洗、同名编号、失败回滚等。
- `tests/markdown.test.js`：5 个用例，覆盖完整 Markdown 渲染、相对路径、视频封面、评论/楼中楼、GFM、失败提示、SVG 等。
- `tests/e2e.test.js`：使用真实 Chromium 内核浏览器加载本扩展（本机验证环境为 Microsoft Edge 159，Windows）。通过本机临时 HTTPS 模拟心声页面和图片 CDN，并用 OPFS 根目录句柄走真实的 `FileSystemDirectoryHandle` 创建/写入 API，验证：
  - 未选择目录时拒绝导出并打开设置；
  - 目录授权后自动创建 `md/`、`pic/<时间戳_随机ID>/`；
  - ≤100 KB 小图有 4 处 Base64 内嵌且不落盘；
  - 大图和视频封面被正确写入 `pic/`，字节 SHA-256 与源文件一致；
  - Markdown 中所有 `../pic/...` 链接解析后都指向真实存在的文件；
  - 重复导出自动编号 `标题 (2).md` 且生成新的独立图片子目录；
  - 工具栏弹窗只保留 Markdown 目录版设置，并正确保存。

端到端测试默认优先使用系统 Edge（品牌版 Google Chrome 可能拒绝命令行加载未打包扩展）。也可以显式指定：

```powershell
$env:BROWSER_PATH = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
npm run test:e2e
```

原生 `showDirectoryPicker()` 文件选择对话框无法在无头测试中自动点击，所以端到端测试用 OPFS 目录句柄预先写入与原插件相同的 IndexedDB 位置；之后的权限查询、`getDirectoryHandle(..., {create: true})`、`createWritable()` 写入、同名检测等全部是浏览器真实 API。真实界面中的目录选择器由用户手动点选。

## 项目结构

```text
XS-Exporter/
├── manifest.json / background.js / page-bridge.js
├── content.js / content.css              # 原抓取与清洗 + 新导出入口
├── exporter-core.js                      # Markdown / 图片分流 / 目录写入核心
├── popup.html / popup.js
├── icons/                                # 16/32/48/128 图标
├── vendor/                               # 原离线转换组件及许可证
├── tests/                                # 单元测试、浏览器 E2E、测试图片与证书
├── scripts/                              # 构建脚本、图标脚本、示例库脚本
├── docs/                                 # 验证记录与界面 / Obsidian 实拍截图
├── examples/Obsidian演示库/              # 生成的 Obsidian 验证库
└── dist/
    ├── xinsheng-markdown-exporter-v2.0.0/       # 可直接“加载已解压”的目录
    ├── xinsheng-markdown-exporter-v2.0.0.zip    # 给用户的安装压缩包
    ├── xinsheng-markdown-exporter-v2.0.0.zip.sha256
    └── LATEST.txt
```

## 版本与来源

- 升级版版本：`2.0.0`
- 原项目：[buggg-hfc/xinsheng-exporter](https://github.com/buggg-hfc/xinsheng-exporter)，原 README 标注版本 `v1.55`
- 原项目未附带顶层开源许可证文件；本升级版保留 vendor 目录中的第三方许可证，不代替原作者授予额外许可。对外分发前请遵循原项目作者的要求。
