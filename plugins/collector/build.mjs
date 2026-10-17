#!/usr/bin/env node
/**
 * build.mjs —— 一份源码产出 Chrome/Edge 与 Firefox 两个可安装包
 *
 * 用法：
 *   node plugins/collector/build.mjs            # 构建两版
 *   node plugins/collector/build.mjs chrome     # 只构建 Chrome/Edge 版
 *
 * 产物：plugins/collector/dist/chrome/ 与 dist/firefox/
 * 安装：Chrome/Edge → chrome://extensions 开发者模式「加载已解压的扩展程序」
 *       Firefox  → about:debugging#/runtime/this-firefox「临时载入附加组件」
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "src");

// 源码实际就放在 collector/ 根下（manifest.*.json / *.js / icons/），
// 保留 SRC 兼容后续拆分到 src/ 的可能
const CODE_DIR = fs.existsSync(SRC) && fs.readdirSync(SRC).length ? SRC : HERE;
// dist 输出在 collector/ 下（与插件源码同级）
const OUT_ROOT = HERE;

const TARGETS = {
  chrome: { manifest: "manifest.chrome.json", out: "dist/chrome", label: "Chrome / Edge" },
  firefox: { manifest: "manifest.firefox.json", out: "dist/firefox", label: "Firefox" },
};

const want = process.argv[2];

function copyIfExists(src, dst) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return true;
}

function build(target) {
  const t = TARGETS[target];
  const outDir = path.join(OUT_ROOT, t.out);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 1) manifest（从目标变体复制并统一版本号）
  const mf = JSON.parse(fs.readFileSync(path.join(HERE, t.manifest), "utf8"));
  const rootManifest = path.join(HERE, "..", "..", "manifest");
  if (fs.existsSync(rootManifest)) {
    // 与 fpk 应用版本同步（读 ini 风格的 version= 行）
    for (const line of fs.readFileSync(rootManifest, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*version\s*=\s*(.+?)\s*$/i);
      if (m) { mf.version = m[1]; break; }
    }
  }
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(mf, null, 2));

  // 2) 代码与样式
  const files = [
    "background.js", "content.js", "browser-api.js", "api-client.js",
    "popup.html", "popup.js", "popup.css",
    "options.html", "options.js",
  ];
  const copied = [];
  for (const f of files) {
    if (copyIfExists(path.join(CODE_DIR, f), path.join(outDir, f))) copied.push(f);
  }

  // 3) 图标
  for (const f of ["icon-48.png", "icon-128.png"]) {
    copyIfExists(path.join(CODE_DIR, "icons", f), path.join(outDir, "icons", f));
  }

  console.log(`✅ ${t.label} → ${path.relative(process.cwd(), outDir)}  (manifest v${mf.version}, ${copied.length} 个代码文件)`);
}

const targets = want ? [want] : Object.keys(TARGETS);
for (const target of targets) {
  if (!TARGETS[target]) {
    console.error(`❌ 未知目标：${target}（可选 chrome / firefox）`);
    process.exit(1);
  }
  build(target);
}

console.log("\n安装说明：");
console.log("  Chrome / Edge：chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → 选 dist/chrome");
console.log("  Firefox：about:debugging#/runtime/this-firefox → 临时载入附加组件 → 选 dist/firefox/manifest.json");
console.log("\n⚠️ Firefox 的 background.scripts 与 Chrome 的 service_worker 是 MV3 实测差异；");
console.log("   若 Firefox 侧后台不触发，需临时改用 MV2 或检查 gecko.min 版本（本项目标 115+）。");