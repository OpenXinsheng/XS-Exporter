# Microsoft Edge 加载项商店提交建议（v3.2.0）

> 这是给项目维护者的上架建议与可复用文案，**不是已提交状态**。最终以 Partner Center 当时页面的字段、字数限制和审核要求为准。提交前请把方括号中的待办替换为真实信息。

## 1. 商店 Listing 文案

### 名称

**心声 Markdown 导出助手**

### 简短描述

将心声帖子、评论和图片保存为本地 Markdown，支持 Obsidian、5 种回帖格式、自定义文件名与目录名。

### 详细描述

把心声帖子保存成可以长期阅读、检索和归档的 Markdown。

**它会做什么**

- 在心声帖子详情页右下角提供圆形下载按钮，导出帖子正文、评论与楼中楼、投票、活动报名、结构化字段。
- 导出 Markdown 与图片；视频保留封面，附件列出名称。图片保存在用户选择的本地目录中，Markdown 使用相对路径；表情按内容指纹存入公共 `emoji/` 目录，跨帖子复用。
- 评论默认采用编号楼层与嵌套有序列表；也可在本地设置页选择极简缩进、扁平回复标签、引用块缩进、Callout 回复组等格式。评论内部紧凑硬换行，评论与回复之间留有可读间距。
- 支持自定义 Markdown 文件名模板与三个目录名，可随时在本地设置页调整；也可选择开启评论区的页面正序排序与楼层号补全（默认关闭）。
- 外链图片在 Markdown 中保留原始链接，随文档直接查看。

**设置与本地保存**

- 独立的本地设置页：可直接选择或更换保存目录，并设置文件名、目录名、回帖格式、页面增强与输出结构。
- 设置保存在浏览器扩展存储中；目录句柄保存在扩展源 IndexedDB，由扩展后台写入本地文件。
- 导出内容写入用户选择的本地目录；使用情况可通过 Microsoft Edge 加载项商店自带的分析查看。

**使用方式**

1. 点击浏览器工具栏的扩展图标打开本地设置页，选择保存根目录（从旧版本升级后重新选择一次原目录）。
2. 打开心声帖子详情页并保持登录。
3. 点击页面右下角的下载按钮。
4. 用 Obsidian 打开保存根目录（或包含它的库）。

意见建议与问题反馈：<https://openxinsheng.com/t/topic/2300>

### 分类与语言

- 主要分类：**生产力 / Productivity**（如果 Partner Center 当前提供该分类；否则选择最接近的工具类）
- 语言：简体中文
- Website：`https://openxinsheng.com/t/topic/2300`
- Support contact：`https://openxinsheng.com/t/topic/2300`
- Privacy policy URL：[发布 `privacy-policy.md` 后的公开链接，待办]
- 搜索词（最多 7 个）：`心声`、`心声社区`、`Markdown`、`Obsidian`、`导出`、`笔记`、`openxinsheng`

### 商店截图建议

- 截图尺寸以 Partner Center 要求为准（常见为 1280×800 或 640×480，PNG/JPG）。
- 建议用真实扩展截图，至少准备：
  1. 本地设置页顶部：logo、保存目录、文件名模板、回帖格式与页面增强（体现“精美设置页”）。
  2. 心声详情页上的下载按钮（体现“详情页导出”）。
  3. 导出失败弹窗：包含“去社区反馈”和“设置保存目录”按钮（体现支持入口）。
- 使用不含真实账号、Cookie 或个人隐私的示例内容。

## 2. 单一用途声明

> 将心声帖子及其评论、图片导出为用户选择的本地目录中的 Markdown 文件，并提供该导出范围的设置与支持。

社区讨论入口作为反馈渠道，服务于导出器的设置与使用支持。

## 3. 实际申请的权限与理由

本扩展在 `manifest.json` 中声明以下三项权限：

```json
{
  "permissions": ["storage"],
  "host_permissions": [
    "https://xinsheng.huawei.com/*",
    "https://xinsheng-image.huawei.com/*"
  ]
}
```

| 权限 | 为什么需要 |
|---|---|
| `storage` | 保存用户主动设置的文件名模板、三个目录名、回帖格式、页面增强开关与设置版本。 |
| `https://xinsheng.huawei.com/*` | 在心声帖子详情页注入下载按钮；从同源的心声页面与 API 读取用户主动导出的帖子、评论和配置；在用户开启页面增强时改写页面评论列表请求的 `sortBy` 并补全页面楼层号。 |
| `https://xinsheng-image.huawei.com/*` | 获取心声帖子中显示的图片、表情和视频封面，并写入用户选择的本地目录。 |

提交 Permission justifications 时，直接逐项说明上述权限对应的功能即可；三项权限共同支撑心声帖子导出及可选的页面增强。

## 4. 隐私与数据使用披露

- 导出内容在浏览器本地处理，并在用户主动点击导出后写入用户选择的本地目录。扩展开发者不接收帖子内容、Markdown、图片或账号信息。
- 设置保存在 `chrome.storage.sync`（浏览器可按自身机制同步扩展设置）；目录句柄保存在扩展源 IndexedDB。两者都不发送给开发者服务器。
- 使用情况通过 **Microsoft Edge 加载项商店自带分析**（Partner Center → Analytics）查看：周活跃用户、启用/禁用、安装量、曝光量、地区、操作系统、语言。该数据由 Microsoft Edge 加载项商店侧收集与汇总。参见 [Microsoft 官方说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/extensions-analytics)。
- 隐私政策：提交前把 [`privacy-policy.md`](privacy-policy.md) 发布为公开 HTTPS 页面（例如放到 `openxinsheng.com` 或 GitHub Pages），再把公开 URL 填入 Partner Center。
- Partner Center Privacy → Data usage 按当时表单如实填写，并与已发布的隐私政策及实际行为保持一致；如有疑问，以表单字段说明和隐私政策全文为准。

## 5. 认证测试说明（可直接放到 Certification notes）

1. 安装解压后的 `xinsheng-markdown-exporter-v3.2.0` 或商店审核包，打开 `edge://extensions/` 确认加载成功。
2. 新开一个临时配置文件，打开公开心声帖子：`https://xinsheng.huawei.com/next/detail/#/index?uuid=1234216308504408064`（本版本真实导出验证过的公开帖子；如该帖失效，可用任意公开帖子）。
3. 点击浏览器工具栏中的扩展图标，在打开的本地设置页点击“选择保存根目录”，选择临时空文件夹并允许写入。
4. 点击页面右下角圆形下载按钮；等待动画完成后，检查所选根目录下生成的 `md/`、以及按需生成的 `pic/`、`emoji/` 中的 Markdown 与图片。
5. 点击 `edge://extensions` → 扩展的“扩展选项”可打开本地设置页；在任何页面点击工具栏图标都会打开该设置页。
6. 未选择目录时点击导出，应出现失败弹窗；“去社区反馈”链接打开讨论页，“设置保存目录”按钮打开本地设置页。弹窗可用关闭按钮或 Esc 键关闭。
7. 测试保存根目录可以使用临时位置；测试账号使用无个人信息的公开内容即可。

审核备注建议强调：扩展申请 `storage` 权限以及心声帖子、心声图片两个主机权限；支持帖子、评论和图片导出到用户选择的本地目录，以及可选的页面评论区正序排序与楼层号补全。扩展使用 Manifest V3，全部运行文件随扩展包提供。

## 6. 提交前检查清单

- [ ] `manifest.json` 版本与 `package.json`、zip 名称、README 标题一致（当前为 `3.2.0`）。
- [ ] 上传的 zip 根目录直接包含 `manifest.json`，且只包含当前版本的运行文件。
- [ ] Edge 加载项商店的图标、截图与描述更新为附件 logo 风格（`logo.svg` / `icon300.png` / `icon128.png`）。
- [ ] 隐私政策已发布为公开 HTTPS URL，并在 Privacy 页填写；内容与实际行为保持一致。
- [ ] Permission justifications 逐项对应上述三项权限，并说明各自对应的功能。
- [ ] 在 Edge 稳定版手动走一遍：安装 → 设置页目录授权 → 导出 → 回帖格式/页面增强 → 失败弹窗 → 社区链接；从旧版本升级时确认重新选择原目录的提示足够清楚。
- [ ] 商店 listing 使用“心声 Markdown 导出助手”的产品名称和实际功能描述。
- [ ] 发布后在 Partner Center → Analytics 查看周用户、安装量、地区/操作系统/语言等商店自带分析数据。

## 7. 发布后看什么（只用 Partner Center）

Weekly users（周活跃用户）、Enabled vs Disabled、Installs（安装量）、Impressions（曝光量）、Region/OS/Language 分布。这些商店自带的指标可帮助了解安装量、区域分布与周活跃情况；后续如需导出成功率等指标，可另立功能项评估。
