import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { zipSync } = require("../vendor/fflate.min.js");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));

if (manifest.version !== pkg.version) {
  throw new Error(`manifest.json version (${manifest.version}) 与 package.json version (${pkg.version}) 不一致`);
}

// 只打包运行扩展所需的文件；测试、依赖、文档和图标母版不进入安装包。
const RUNTIME_FILES = [
  "manifest.json",
  "background.js",
  "exporter-core.js",
  "image-hosts.js",
  "directory-store.js",
  "page-sort-main.js",
  "page-sort-ui.js",
  "page-sort.css",
  "content.js",
  "content.css",
  "options.html",
  "options.css",
  "options.js",
  "vendor/turndown.js",
  "vendor/turndown-plugin-gfm.js",
  "vendor/LICENSE.turndown.txt",
  "vendor/LICENSE.turndown-plugin-gfm.txt",
  "icons/icon16.png",
  "icons/icon32.png",
  "icons/icon48.png",
  "icons/icon128.png",
  "icons/icon300.png",
  "icons/logo.svg",
];

for (const relative of RUNTIME_FILES) {
  if (!fs.existsSync(path.join(ROOT, relative))) throw new Error(`缺少运行文件：${relative}`);
}
for (const relative of [
  ...(manifest.background?.service_worker ? [manifest.background.service_worker] : []),
  ...(manifest.action?.default_popup ? [manifest.action.default_popup] : []),
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  ...(manifest.options_ui?.page ? [manifest.options_ui.page] : []),
  ...(manifest.content_scripts || []).flatMap((entry) => [...(entry.js || []), ...(entry.css || [])]),
]) {
  if (!RUNTIME_FILES.includes(relative)) throw new Error(`manifest.json 引用了未纳入安装包的文件：${relative}`);
}

const distRoot = path.join(ROOT, "dist");
const folderName = `xinsheng-markdown-exporter-v${pkg.version}`;
const unpackedDir = path.join(distRoot, folderName);
// 只保留当前版本的安装目录、压缩包与校验文件，避免旧版本安装包混在交付物里。
fs.mkdirSync(distRoot, { recursive: true });
for (const entry of fs.readdirSync(distRoot)) {
  if (entry.startsWith("xinsheng-markdown-exporter-")) fs.rmSync(path.join(distRoot, entry), { recursive: true, force: true });
}
fs.mkdirSync(unpackedDir, { recursive: true });

const zipEntries = {};
for (const relative of RUNTIME_FILES) {
  const destination = path.join(unpackedDir, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(ROOT, relative), destination);
  zipEntries[relative.replace(/\\/g, "/")] = new Uint8Array(fs.readFileSync(destination));
}

const zipPath = path.join(distRoot, `${folderName}.zip`);
const zipBytes = Buffer.from(zipSync(zipEntries, { level: 9 }));
fs.writeFileSync(zipPath, zipBytes);
const sha256 = crypto.createHash("sha256").update(zipBytes).digest("hex");
fs.writeFileSync(path.join(distRoot, `${folderName}.zip.sha256`), `${sha256}  ${folderName}.zip\n`);
fs.writeFileSync(path.join(distRoot, "LATEST.txt"), `${folderName}\n${sha256}\n`);

console.log(`内置目录：${path.relative(ROOT, unpackedDir)}`);
console.log(`安装压缩包：${path.relative(ROOT, zipPath)}（${zipBytes.length} 字节，${RUNTIME_FILES.length} 个文件）`);
console.log(`SHA-256：${sha256}`);
