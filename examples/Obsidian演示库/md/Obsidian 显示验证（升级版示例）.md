# Obsidian 显示验证（升级版示例）

**作者：** 示例作者 · **发布时间：** 2026-12-16 10:00
**原文链接：** <https://xinsheng.huawei.com/next/detail/demo>
**阅读：** 128 · **点赞：** 16 · **点踩：** 0 · **评论：** 1 · **导出时间：** 2026/12/16 18:22:03

## 正文

这个文件由升级版导出核心生成，用来检查 Markdown 和图片在 **Obsidian** 中的显示效果。

## 正文小标题

下面是一张 **≤100 KB 的小图**，它用 Base64 直接内嵌在 Markdown 中，`pic/` 里没有它的文件：

![内嵌小图](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAVElEQVR42u3PMQ0AMAgAMGCImcTJR8UOkiY10Iz7TtRenV0ZiwkICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAj8NzyeMxWPdPh5AAAAAElFTkSuQmCC)

> 引用块：路径写对后，Obsidian 的阅读视图应直接显示下面的大图。

下面是一张 **\>100 KB 的大图**，它保存在 `pic/1797406560384_a5b20da1/002.png`，Markdown 用相对路径 `../pic/…` 引用：

![相对路径大图](../pic/1797406560384_a5b20da1/002.png)

| 检查项 | 预期 |
| --- | --- |
| 小图 | Base64 内嵌显示 |
| 大图 | 相对路径显示 |

-   无序列表一
-   无序列表二

~~这条删除线由 GFM 规则转换~~

**演示视频（仅保留封面）**

![演示视频（仅保留封面）封面](../pic/1797406560384_a5b20da1/001.jpg)

视频正文不下载；封面保存在独立的图片目录中。

**附件（仅列名称，未下载）：**
- 示例附件\.pdf

## 回帖

- **示例评论者** · 2楼 · 2026-12-16 10:05 · 👍 3 · 回复 1

    评论区里的表情也内嵌：<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAVElEQVR42u3PMQ0AMAgAMGCImcTJR8UOkiY10Iz7TtRenV0ZiwkICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAj8NzyeMxWPdPh5AAAAAElFTkSuQmCC" alt="微笑" width="16" height="16" style="width:1em;height:1em;max-width:none;vertical-align:-0.15em;display:inline-block;" />

    - **示例回复者** · 2026-12-16 10:06 · 👍 1

        楼中楼回复也保留在 Markdown 中。
