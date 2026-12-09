#!/usr/bin/env node
/**
 * build.mjs —— 一份源码产出 Chrome/Edge 与 Firefox 两个可安装包
 *
 * 用法：
 *   node plugins/collector/build.mjs            # 构建两版
 *   node plugins/collector/build.mjs chrome     # 只构建 Chrome/Edge 版
 *   node plugins/collector/build.mjs --bump patch  # 构建前递增插件版本号
 *
 * 产物：
 *   plugins/collector/dist/chrome/ 与 dist/firefox/  —— 解压即用目录（源码编译产物，留在原地）
 *   releases/kwinkstock-collector_<version>_<target>_<YYYYMMDD>.zip —— 分发/商店用（最终包）
 * 安装：Chrome/Edge → chrome://extensions 开发者模式「加载已解压的扩展程序」
 *       Firefox  → about:debugging#/runtime/this-firefox「临时载入附加组件」
 *
 * ⚠️ 最终打包产物唯一落点（铁律 0-E）：
 *    插件 zip 是「能直接发给用户 / 上传商店」的成品包，不是编译中间物 ——
 *    必须归档到项目根的 releases/，并进 Git 留档。dist/ 里只留解包目录形态。
 *    （旧版把 zip 留在 plugins/collector/dist/，而该目录被 .gitignore 的 *.zip 排除，
 *      等于这个插件包从未被留档过 —— 任何人 clone 仓库都拿不到它。）
 *
 * ⚠️ 插件版本号【独立于 fpk 应用版本】：
 *    浏览器商店对扩展有独立的递增与兼容要求，NAS 应用发版不应该带动插件版本变化。
 *    版本号在 manifest.chrome.json / manifest.firefox.json 里各自维护，--bump 负责递增。
 */

import fs from "node:fs";
import path from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "src");

// 源码实际就放在 collector/ 根下（manifest.*.json / *.js / icons/），
// 保留 SRC 兼容后续拆分到 src/ 的可能
const CODE_DIR = fs.existsSync(SRC) && fs.readdirSync(SRC).length ? SRC : HERE;
// dist 输出在 collector/ 下（与插件源码同级）
const OUT_ROOT = HERE;
const DIST = path.join(HERE, "dist");
// 项目根（collector/ 的上一级）：releases/ 落点
const PROJECT_ROOT = path.resolve(HERE, "..", "..");
const RELEASES = path.join(PROJECT_ROOT, "releases");

const APPNAME = "kwinkstock-collector";
const TARGETS = {
  chrome: { manifest: "manifest.chrome.json", out: "dist/chrome", label: "Chrome / Edge" },
  firefox: { manifest: "manifest.firefox.json", out: "dist/firefox", label: "Firefox" },
};

// 本次构建产出的插件 zip（用于写 build-log.json）
const built = [];

// argv：`--bump <level>` 要连同它的值一起跳过，否则 level 会被误当成目标名
const argv = process.argv.slice(2);
const bumpIdx = argv.indexOf("--bump");
const bump = bumpIdx >= 0 ? argv[bumpIdx + 1] : null;
const want = argv.find(
  (a, i) => !a.startsWith("--") && i !== bumpIdx + 1
);

function copyIfExists(src, dst) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return true;
}

/** 读某个源 manifest 里的版本号 */
function readSourceVersion(file) {
  const mf = JSON.parse(fs.readFileSync(path.join(HERE, file), "utf8"));
  return mf.version;
}

/** 递增语义化版本（patch/minor/major） */
function bumpVersion(v, level) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v || "");
  if (!m) throw new Error(`版本号格式非法：${v}`);
  let [, a, b, c] = m.map(Number);
  if (level === "major") { a += 1; b = 0; c = 0; }
  else if (level === "minor") { b += 1; c = 0; }
  else { c += 1; }
  return `${a}.${b}.${c}`;
}

/**
 * --bump 时把新版本写回两端的源 manifest.json。
 * 两端必须同版本：商店展示的是同一个扩展，只是打包格式不同。
 */
function applyBump(level) {
  const files = Object.values(TARGETS).map((t) => t.manifest);
  const current = readSourceVersion(files[0]);
  const next = bumpVersion(current, level);
  for (const f of files) {
    const p = path.join(HERE, f);
    const mf = JSON.parse(fs.readFileSync(p, "utf8"));
    mf.version = next;
    fs.writeFileSync(p, JSON.stringify(mf, null, 2) + "\n");
  }
  console.log(`🔖 插件版本号 ${current} → ${next}（已写回两端 manifest，与 fpk 版本无关）`);
  return next;
}

/**
 * 产出 zip（跨平台，无第三方依赖）。
 * 浏览器商店上传与「发给别人」都需要 zip，目录形态只适合本地加载调试。
 *
 * ⚠️ 两个必须满足的约束（Windows 上极易踩）：
 *   1. 条目名用正斜杠 —— Compress-Archive 会写成反斜杠，商店/Linux 解压会当非法路径；
 *   2. zip 根是内容本身，不能多包一层目录名，否则商店直接拒收。
 * 自己写 local file header 而不是调 PowerShell，正是为了同时满足这两点。
 */
function makeZip(srcDir, outFile) {
  const files = [];
  (function walk(dir, rel = "") {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name; // 始终正斜杠
      const st = fs.statSync(abs);
      if (st.isDirectory()) walk(abs, relPath);
      else files.push({ abs, relPath });
    }
  })(srcDir);

  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c;
    }
    return t;
  })();
  const crc32 = (buf) => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };

  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const f of files) {
    const data = fs.readFileSync(f.abs);
    const nameBuf = Buffer.from(f.relPath, "utf8"); // UTF-8 文件名（flag bit 11）
    const crc = crc32(data);
    const compressed = deflateRawSync(data, { level: 9 });
    // 压缩后反而更大（小文件常见）就用 store，避免无谓膨胀
    const useDeflate = compressed.length < data.length;
    const body = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);            // version needed
    local.writeUInt16LE(0x0800, 6);        // flag: UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);            // time
    local.writeUInt16LE(0x21, 12);         // date（2000-01-01，固定值保证可复现构建）
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);          // version made by
    central.writeUInt16LE(20, 6);          // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  fs.writeFileSync(outFile, Buffer.concat([...locals, centralBuf, eocd]));
  return fs.statSync(outFile).size;
}

/** 当天日期戳 YYYYMMDD（用于版本化归档命名） */
function dateStamp() {
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * 载荷内容哈希：只覆盖 zip 里真正会随代码变化的内容（文件相对路径 + 文件字节），
 * 不含 zip 头里的时间戳。同一份源码构建两次哈希相同；改一行代码，哈希必变。
 * 用途：同一天重复构建时判重，避免 releases/ 里堆出内容相同的 _1 / _2 重复包。
 */
function payloadHash(dir) {
  const h = createHash("sha256");
  const files = [];
  const walk = (d, base = d) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      if (fs.statSync(full).isDirectory()) walk(full, base);
      else files.push({ rel: path.relative(base, full).split(path.sep).join("/"), full });
    }
  };
  walk(dir);
  for (const f of files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
    h.update(f.rel);
    h.update("\0");
    h.update(fs.readFileSync(f.full));
    h.update("\0");
  }
  return h.digest("hex");
}

/**
 * 版本化归档名：<appname>_<version>_<target>_<YYYYMMDD>.zip
 * 同日同版本重名时追加 _n，绝不覆盖历史包。
 */
function archiveName(version, target) {
  const base = `${APPNAME}_${version}_${target}_${dateStamp()}`;
  let name = `${base}.zip`;
  let n = 1;
  while (fs.existsSync(path.join(RELEASES, name))) {
    name = `${base}_${n++}.zip`;
  }
  return name;
}

/**
 * 把本次构建的插件 zip 记进 releases/build-log.json。
 * 与 fpk 记录同处一个数组，用 kind 区分（fpk 记录没有 kind 字段）。
 */
function appendBuildLog(entries, version) {
  const logPath = path.join(RELEASES, "build-log.json");
  let list = [];
  if (fs.existsSync(logPath)) {
    try {
      list = JSON.parse(fs.readFileSync(logPath, "utf8"));
      if (!Array.isArray(list)) list = [];
    } catch {
      list = [];
    }
  }
  let commit = null;
  try {
    commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: PROJECT_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || null;
  } catch {
    commit = null;
  }
  // 复用既有归档（幂等命中）不重复记一条，避免台账堆重复条目
  const fresh = entries.filter((e) => !e.reused);
  if (!fresh.length) return null;
  list.push({
    ts: new Date().toISOString(),
    kind: "extension",
    appname: APPNAME,
    version,
    platform: "browser",
    zips: fresh.map((p) => path.basename(p)),
    commit,
    note: "collector extension build",
  });
  fs.writeFileSync(logPath, JSON.stringify(list, null, 2) + "\n", "utf8");
  return logPath;
}

/**
 * 清理 dist/ 下的历史 zip —— 最终包只准落 releases/（铁律 0-E）。
 * dist/ 只保留解包目录形态（本地「加载已解压」调试用）。
 */
function cleanupDistZips() {
  if (!fs.existsSync(DIST)) return;
  for (const f of fs.readdirSync(DIST)) {
    if (f.toLowerCase().endsWith(".zip")) {
      fs.rmSync(path.join(DIST, f), { force: true });
      console.log(`🧹 已清理 dist/ 下的最终包（已归档到 releases/）: ${f}`);
    }
  }
}

function build(target) {
  const t = TARGETS[target];
  const outDir = path.join(OUT_ROOT, t.out);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 1) manifest —— 版本号直接用源 manifest 里的独立版本，不再跟 fpk 走
  const mf = JSON.parse(fs.readFileSync(path.join(HERE, t.manifest), "utf8"));
  if (!mf.version) throw new Error(`${t.manifest} 缺少 version 字段`);
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(mf, null, 2) + "\n");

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

  // 4) zip 分发包（zip 根必须是内容，不能多包一层目录名，否则商店拒收）
  //    落点纪律：最终包只准落 releases/（铁律 0-E），dist/ 只留解包目录形态
  fs.mkdirSync(RELEASES, { recursive: true });

  // 同日同版本判重：载荷内容一致就复用既有归档，不堆内容相同的重复包
  const hash = payloadHash(outDir);
  const prefix = `${APPNAME}_${mf.version}_${target}_${dateStamp()}`;
  const existing = fs.readdirSync(RELEASES).filter((f) => f.startsWith(prefix) && f.endsWith(".zip"));
  let reused = null;
  for (const f of existing) {
    const p = path.join(RELEASES, f);
    if (payloadHashOfZip(p) === hash) { reused = p; break; }
  }
  if (reused) {
    built.push({ path: reused, version: mf.version, reused: true });
    console.log(`✅ ${t.label}`);
    console.log(`   目录: ${path.relative(process.cwd(), outDir)}  (v${mf.version}, ${copied.length} 个代码文件)`);
    console.log(`   zip : ${path.basename(reused)}  （内容与既有归档一致，复用，不重复产包）`);
    return;
  }

  const zipPath = path.join(RELEASES, archiveName(mf.version, target));
  const size = makeZip(outDir, zipPath);
  built.push({ path: zipPath, version: mf.version });

  console.log(`✅ ${t.label}`);
  console.log(`   目录: ${path.relative(process.cwd(), outDir)}  (v${mf.version}, ${copied.length} 个代码文件)`);
  console.log(`   zip : ${path.relative(process.cwd(), zipPath)}  (${(size / 1024).toFixed(1)} KB)`);
}

/**
 * 读取已有 zip 的载荷哈希（需解压出字节），与 payloadHash 用同一套口径。
 */
function payloadHashOfZip(zipFile) {
  const buf = fs.readFileSync(zipFile);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return null;
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < total; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt32LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + csize);
    const data = method === 0 ? raw : inflateRawSync(raw);
    entries.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const h = createHash("sha256");
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    h.update(e.name);
    h.update("\0");
    h.update(e.data);
    h.update("\0");
  }
  return h.digest("hex");
}

if (bump && !["patch", "minor", "major"].includes(bump)) {
  console.error(`❌ --bump 只接受 patch / minor / major，收到：${bump}`);
  process.exit(1);
}
if (bump) applyBump(bump);

const targets = want ? [want] : Object.keys(TARGETS);
for (const target of targets) {
  if (!TARGETS[target]) {
    console.error(`❌ 未知目标：${target}（可选 chrome / firefox）`);
    process.exit(1);
  }
  build(target);
}

// 落点纪律收尾：dist/ 不留最终包；build-log.json 记录本次归档
cleanupDistZips();
if (built.length) {
  const versions = [...new Set(built.map((b) => b.version))].join(",");
  const logPath = appendBuildLog(built, versions);
  if (logPath) console.log(`\n📋 已写入 ${path.relative(process.cwd(), logPath)}`);
  console.log("   插件 zip 已归档到 releases/ —— 须提交 Git 留档:");
  console.log("   git add releases/ && git commit -m \"collector v" + versions + ": ...\"");
}

console.log("\n安装说明：");
console.log("  本地调试：Chrome/Edge → chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → 选 dist/chrome");
console.log("            Firefox  → about:debugging#/runtime/this-firefox → 临时载入附加组件 → 选 dist/firefox/manifest.json");
console.log("  分发/商店：上传 releases/ 下对应 .zip（最终包唯一落点）");
console.log("\n⚠️ Firefox 的 background.scripts 与 Chrome 的 service_worker 是 MV3 实测差异；");
console.log("   若 Firefox 侧后台不触发，需临时改用 MV2 或检查 gecko.min 版本（本项目标 115+）。");
console.log("\n版本号提示：插件版本独立于 fpk 应用版本，改了插件代码用 `--bump` 递增：");
console.log("   node plugins/collector/build.mjs --bump patch");