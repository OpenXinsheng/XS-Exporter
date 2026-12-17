(function initXinshengImageHosts(globalScope) {
  "use strict";

  // 心声正文、评论、头像、表情与视频封面实际使用的内部图片域名。
  // 只有这些域名会由后台读取字节并保存到用户选择的本地目录；其他外链图片
  // 不请求、不下载、不计入失败数，导出时在 Markdown 中原样保留链接。
  const INTERNAL_IMAGE_HOSTS = Object.freeze([
    "xinsheng.huawei.com",
    "xinsheng-image.huawei.com",
  ]);

  function isInternalImageUrl(value) {
    try {
      const source = String(value || "");
      if (!/^https:\/\//i.test(source)) return false;
      const url = new URL(source);
      if (url.protocol !== "https:") return false;
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      return INTERNAL_IMAGE_HOSTS.includes(host);
    } catch (_) {
      return false;
    }
  }

  const api = Object.freeze({
    INTERNAL_IMAGE_HOSTS,
    isInternalImageUrl,
  });

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (globalScope) globalScope.XinshengImageHosts = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
