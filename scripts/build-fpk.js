#!/usr/bin/env node
/**
 * build-fpk.js —— 用项目内便携 fnpack 打包 .fpk（跨平台，不依赖全局安装）
 *
 * 前提：把 fnpack 可执行文件放到项目根的 .tools/ 目录
 *   - Windows:        .tools/fnpack.exe      （约 3.9 MB）
 *   - macOS / Linux:  .tools/fnpack
 *
 * 用法：
 *   node scripts/build-fpk.js                                 # 默认打包 ./myapp，自动递增 patch 版本
 *   node scripts/build-fpk.js app/mypackage                   # 指定包目录
 *   node scripts/build-fpk.js --bump minor                    # 指定递增级别 major / minor / patch
 *   node scripts/build-fpk.js --set-version 1.2.0             # 显式指定新版本号（必须高于或等于当前）
 *   node scripts/build-fpk.js --message "修复登录态丢失"        # 写入构建记录的备注
 *   node scripts/build-fpk.js --tag                      # 构建成功后自动打 tag v<新版本号>
 *   node scripts/build-fpk.js --unpack dist/x.fpk            # 只解包检查，不构建
 *
 * 为什么不用全局 fnpack：
 *   fnpack 是单文件便携程序，放 .tools/ 可随项目走 —— 队友 clone 即用、
 *   多项目可锁不同版本、CI/Docker 直接随仓库带进镜像，无需 sudo 也无需改 PATH。
 *
 * ──────────────────────────────────────────────────────────────────────────
 * ⚠️ 强制约定：每次打包必须自动递增版本号，禁止覆盖 / 复用已有 fpk 安装包
 * ──────────────────────────────────────────────────────────────────────────
 * 1. 构建前，脚本会自动把 manifest 里的 version 递增（默认 patch，可用 --bump
 *    选 major/minor，或用 --set-version 显式指定），并写回 manifest，让打出来的
 *    .fpk 内部携带一个全新的、唯一的版本号。
 * 2. 构建后自动归档到 ../releases/，文件名为
 *    <appname>_<version>_<platform>_<YYYYMMDD>[_n].fpk，
 *    version 必然不同；极端同日同版本碰撞时只追加 _n，绝不覆盖旧包。
 * 3. 每次构建追加一条记录到 ../releases/build-log.json（时间、版本、平台、产物
 *    文件名、git commit、备注），旧版本包与构建记录一一对应，便于回溯/回滚/追溯。
 * 4. releases/ 下的版本化 fpk 与 build-log.json 必须「同步留档」进 Git：.gitignore
 *    用 *.fpk 挡掉全部构建产物，再用 ! 规则放行 releases/ 目录及其下的版本化 fpk
 *    与 build-log.json（写法见 templates/gitignore.fpk）；每次构建后
 *    git add releases/ 一并提交并推送 origin + mirror 双远端——盘上不覆盖、
 *    git 里也留档。
 * 5. 版本号与 Git tag 强绑定：构建前若仓库已存在 tag v<新版本号>（说明该版本发过），
 *    直接报错退出；加 --tag 时构建成功后自动打注解 tag v<新版本号>。发版 tag 与
 *    包内版本号永远一致，杜绝「包是 1.2.0、tag 却是 v1.1.9」。
 */

const fs = require("fs");
const path = require("path");
const { execFileSync, spawn, spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
// 本项目包目录 = 仓库根（manifest / config / cmd / app / wizard 同级）
const PACK_DIR = ".";
const IS_WIN = process.platform === "win32";
const FNPACK = path.join(ROOT, ".tools", IS_WIN ? "fnpack.exe" : "fnpack");

/** 定位便携 fnpack，缺失时给出可操作的提示后退出。返回绝对路径（slim 后相对路径会失效）。 */
function requireFnpack() {
  if (!fs.existsSync(FNPACK)) {
    console.error(`❌ 找不到便携 fnpack：${FNPACK}`);
    console.error(`   请下载对应平台的 fnpack 可执行文件放到 .tools/ 目录：`);
    console.error(`     Windows        → .tools/fnpack.exe`);
    console.error(`     macOS / Linux  → .tools/fnpack   (首次需 chmod +x)`);
    process.exit(1);
  }
  // 非 Windows 下保证可执行位（zip / git 传输后经常丢）
  if (!IS_WIN) {
    try { fs.chmodSync(FNPACK, 0o755); } catch { /* 只读文件系统忽略 */ }
  }
  return path.resolve(FNPACK);
}

/**
 * 解包 .fpk 并打印目录树 —— .fpk 是两层 tar.gz：
 *   外层（.fpk）→ 内层 {appname}.tgz → 真正的应用目录树
 */
function unpack(fpkPath) {
  const fpk = path.resolve(ROOT, fpkPath);
  if (!fs.existsSync(fpk)) {
    console.error(`❌ 找不到 fpk：${fpk}`);
    process.exit(1);
  }
  const outDir = path.join(path.dirname(fpk), `${path.basename(fpk)}.unpacked`);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  console.log(`📦 解外层: ${path.basename(fpk)}`);
  execFileSync("tar", ["-xzf", fpk, "-C", outDir], { stdio: "inherit" });

  // 找内层 {appname}.tgz，逐个解开
  const inner = fs.readdirSync(outDir).filter((f) => f.endsWith(".tgz"));
  if (!inner.length) {
    console.warn(`⚠️  外层未发现 .tgz（可能不是标准 fpk，或格式已变）`);
  }
  for (const name of inner) {
    const innerDir = path.join(outDir, name.replace(/\.tgz$/, ""));
    fs.mkdirSync(innerDir, { recursive: true });
    console.log(`📦 解内层: ${name}`);
    execFileSync("tar", ["-xzf", path.join(outDir, name), "-C", innerDir], { stdio: "inherit" });
  }

  console.log(`\n✅ 解包完成: ${outDir}`);
  console.log(`   下一步: 检查目录树里有没有漏文件 / 多打了 node_modules、.git`);
}

/** 从包目录的 manifest 里读 version（ini 风格，无扩展名） */

/**
 * 列出本仓库的真实远端名（用于打印提示）。
 * 远端名各项目不统一（gitee/gitcode/github 或 origin/mirror/github），
 * 写死提示里的名字迟早对不上 —— 直接从 git remote 读实际值。
 */
function listRemotes(root) {
  try {
    return execFileSync("git", ["remote"], { cwd: root, encoding: "utf8" })
      .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function readManifestVersion(packDir) {
  const mf = path.join(packDir, "manifest");
  if (!fs.existsSync(mf)) return null;
  for (const line of fs.readFileSync(mf, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*version\s*=\s*(.+?)\s*$/i);
    if (m) return m[1];
  }
  return null;
}

/** 从包目录的 manifest 里读 appname（归档命名用，不能用目录名） */
function readManifestAppname(packDir) {
  const mf = path.join(packDir, "manifest");
  if (!fs.existsSync(mf)) return null;
  for (const line of fs.readFileSync(mf, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*appname\s*=\s*(.+?)\s*$/i);
    if (m) return m[1];
  }
  return null;
}

/** 从 *.fpk 文件名猜 platform（x86 / arm / all），拿不到就留空 */
function guessPlatform(fpkName) {
  const m = fpkName.match(/_(x86|arm|all)(?:_|\.)/i);
  return m ? m[1].toLowerCase() : "all";
}

/**
 * 解析语义化版本号的前三段（忽略预发布 / 构建元数据），失败返回 null。
 * 例："1.2.3-beta+build.5" → { major:1, minor:2, patch:3 }
 */
function parseVersion(v) {
  const m = String(v || "").match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3] };
}

function formatVersion({ major, minor, patch }) {
  return `${major}.${minor}.${patch}`;
}

/**
 * 计算递增后的版本（不写盘）：level: "patch" | "minor" | "major"。
 * 递增会丢弃预发布/构建元数据（一次构建 = 一个新的正式产物）。
 */
function planBump(manifestPath, level) {
  const lines = fs.readFileSync(manifestPath, "utf8").split(/\r?\n/);
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*version\s*=/i.test(lines[i])) { idx = i; break; }
  }
  if (idx === -1) {
    console.error("❌ manifest 缺少 version 字段，无法自动递增版本号");
    process.exit(1);
  }
  const oldV = lines[idx].match(/^\s*version\s*=\s*(.+?)\s*$/i)[1];
  const cur = parseVersion(oldV);
  if (!cur) {
    console.error(`❌ 无法解析 manifest.version: ${oldV}（应为 x.y.z 形式）`);
    process.exit(1);
  }
  let next;
  if (level === "major") next = { major: cur.major + 1, minor: 0, patch: 0 };
  else if (level === "minor") next = { major: cur.major, minor: cur.minor + 1, patch: 0 };
  else next = { major: cur.major, minor: cur.minor, patch: cur.patch + 1 };
  return { oldV, newV: formatVersion(next) };
}

/** 把计算好的版本号写回 manifest.version（兼容行尾注释） */
/**
 * 把版本号同步进 compose 的 image 标签。
 *
 * ⚠️ 为什么必须有版本化标签：fnOS 安装时若本地已存在同名镜像，Docker 会直接复用
 *    旧镜像而不重建 —— 表现为「装上了但容器起不来 / 还是旧行为」。
 *    标签带版本后，每版都是新标签，不会误命中上一版缓存。
 */
function syncComposeImageTag(packDir, version) {
  const composePath = path.join(packDir, "app/docker/docker-compose.yaml");
  if (!fs.existsSync(composePath)) return;
  const original = fs.readFileSync(composePath, "utf8");
  // 两种形态都要覆盖：
  //   1) image: kwinkstock:${IMAGE_TAG:-0.1.12}   ← 首次
  //   2) image: kwinkstock:0.1.12                 ← 上一轮已被同步成字面量
  // 只处理第 1 种会让第 2 种之后的版本永远停在旧号 → Docker 复用上一版镜像缓存，
  // 表现为「装了新版但还是旧行为」。
  const updated = original
    .replace(/(\n\s*image:\s*kwinkstock:)\$\{IMAGE_TAG:-[^}]+\}/, `$1${version}`)
    .replace(/(\n\s*image:\s*kwinkstock:)\d+\.\d+\.\d+/, `$1${version}`);
  if (updated === original) {
    const m = /\n\s*image:\s*kwinkstock:([^\s]+)/.exec(original);
    if (m && m[1] !== version) {
      console.error(`❌ compose image 标签为 ${m[1]}，与 manifest ${version} 不同且无法自动同步`);
      console.error("   请手动改成 image: kwinkstock:" + version);
      process.exit(1);
    }
    return;
  }
  fs.writeFileSync(composePath, updated, "utf8");
  console.log(`🏷️  compose image 标签已同步为版本: kwinkstock:${version}`);
}

function writeManifestVersion(manifestPath, newV) {  const lines = fs.readFileSync(manifestPath, "utf8").split(/\r?\n/);
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*version\s*=/i.test(lines[i])) { idx = i; break; }
  }
  if (idx === -1) {
    console.error("❌ manifest 缺少 version 字段，无法写回版本号");
    process.exit(1);
  }
  let replaced = false;
  lines[idx] = lines[idx].replace(
    /^(\s*version\s*=\s*)(.+?)(\s*)$/i,
    (_m, p1, _p2, p3) => { replaced = true; return p1 + newV + p3; }
  );
  if (!replaced) {
    // 兼容行尾带注释的情况：version = 1.0.0  # note
    lines[idx] = lines[idx].replace(
      /^(\s*version\s*=\s*)(.+?)(\s+#.*)?$/i,
      (_m, p1, _p2, p3) => { replaced = true; return p1 + newV + (p3 || ""); }
    );
  }
  if (!replaced) {
    console.error("❌ 无法将新版本号写入 manifest.version（请检查该字段格式）");
    process.exit(1);
  }
  fs.writeFileSync(manifestPath, lines.join("\n"));
}

/**
 * 把 manifest 里的 version 递增后写回，并返回 { oldV, newV }。
 * level: "patch" | "minor" | "major"
 */
function bumpVersion(manifestPath, level) {
  const { oldV, newV } = planBump(manifestPath, level);
  writeManifestVersion(manifestPath, newV);
  return { oldV, newV };
}

/**
 * 计算 --set-version 的目标版本（不写盘）。
 * 要求目标版本合法；若低于当前版本则报错（禁止把版本号往回退导致与旧包冲突）。
 */
function planSetVersion(manifestPath, target) {
  const t = parseVersion(target);
  if (!t) {
    console.error(`❌ --set-version 非法：${target}（应为 x.y.z 形式）`);
    process.exit(1);
  }
  const lines = fs.readFileSync(manifestPath, "utf8").split(/\r?\n/);
  let idx = -1, oldV = null;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*version\s*=/i.test(lines[i])) { idx = i; break; }
  }
  if (idx === -1) {
    console.error("❌ manifest 缺少 version 字段，无法设置版本号");
    process.exit(1);
  }
  oldV = lines[idx].match(/^\s*version\s*=\s*(.+?)\s*$/i)[1];
  const cur = parseVersion(oldV);
  if (cur) {
    const cmp =
      t.major !== cur.major ? t.major - cur.major :
      t.minor !== cur.minor ? t.minor - cur.minor :
      t.patch - cur.patch;
    if (cmp < 0) {
      console.error(`❌ --set-version ${target} 低于当前版本 ${oldV}，禁止回退（会覆盖/复用旧包）`);
      process.exit(1);
    }
  }
  return { oldV, newV: formatVersion(t) };
}

/** 显式设置并写回 manifest.version */
function setManifestVersion(manifestPath, target) {
  const { oldV, newV } = planSetVersion(manifestPath, target);
  writeManifestVersion(manifestPath, newV);
  return { oldV, newV };
}

/**
 * 版本化归档：复制到 releases/，文件名带版本+平台+日期+序号，绝不覆盖旧版。
 * 注意：本项目包目录 = 仓库根，releases/ 就在根下（不能再拼 packDir/..）。
 */
function releasesDir() {
  return path.join(path.resolve(ROOT, PACK_DIR), "releases");
}

function archiveToReleases(packDir, fpkPath) {
  const releases = releasesDir();
  fs.mkdirSync(releases, { recursive: true });

  // appname 取自 manifest（包目录是仓库根，basename 会拿到上级目录名，不能用）
  const appname = readManifestAppname(packDir) || "app";
  const version = readManifestVersion(packDir) || "0.0.0";
  const platform = guessPlatform(path.basename(fpkPath));
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");

  let dst = path.join(releases, `${appname}_${version}_${platform}_${date}.fpk`);
  let n = 1;
  while (fs.existsSync(dst)) {
    dst = path.join(releases, `${appname}_${version}_${platform}_${date}_${n++}.fpk`);
  }
  fs.copyFileSync(fpkPath, dst);

  // 移动优先（同一文件系统零拷贝）；跨设备时复制后删源，保证原处不留残骸。
  try {
    fs.renameSync(fpkPath, dst);
  } catch {
    fs.copyFileSync(fpkPath, dst);
    fs.rmSync(fpkPath, { force: true });
  }

  // 清掉 fnpack 在工作目录留下的中间物：未版本化的 {appname}.fpk、app.tgz，
  // 以及包目录里的 appdir/、output/。这些不是最终包（最终包只有 releases/ 里那份），
  // 留着会让人误判「根目录那个才是最新」，形成两份真相源。
  cleanupBuildResidue(packDir, path.resolve(ROOT, PACK_DIR));

  console.log(`📦 已归档到 releases/（移动，不留残骸）: ${dst}`);
  return dst;
}

/**
 * 清理构建残留：包目录 / 项目根里的未版本化 fpk、app.tgz、appdir/、output/、*.unpacked/。
 */
function cleanupBuildResidue(packDir, projectRoot) {
  const residueDirs = ["appdir", "output"];
  const removed = [];

  for (const base of [packDir, projectRoot]) {
    if (!fs.existsSync(base)) continue;
    let entries = [];
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }

    for (const e of entries) {
      const p = path.join(base, e.name);
      if (e.isDirectory()) {
        if (residueDirs.includes(e.name) || e.name.endsWith(".unpacked")) {
          fs.rmSync(p, { recursive: true, force: true });
          removed.push(p);
        }
      } else if (e.isFile() && (e.name.endsWith(".fpk") || e.name.endsWith(".tgz"))) {
        fs.rmSync(p, { force: true });
        removed.push(p);
      }
    }
  }

  if (removed.length) {
    console.log(`🧹 已清理构建中间产物（最终包只应留在 releases/）:`);
    for (const p of removed) console.log(`   - ${p}`);
  }
}

/**
 * 把本次构建追加到 releases/build-log.json，保证每一个 fpk 安装包可追溯。
 */
function appendBuildLog(packDir, { appname, version, platform, fpkFile, note }) {
  const releases = releasesDir();
  fs.mkdirSync(releases, { recursive: true });
  const logPath = path.join(releases, "build-log.json");

  let log = [];
  if (fs.existsSync(logPath)) {
    try { log = JSON.parse(fs.readFileSync(logPath, "utf8")); } catch { log = []; }
  }

  let commit = "";
  try {
    commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: path.resolve(ROOT, PACK_DIR),
      stdio: ["ignore", "pipe", "ignore"],
    }).toString().trim();
  } catch { /* 非 git 仓库或命令不可用，忽略 */ }

  log.push({
    ts: new Date().toISOString(),
    appname,
    version,
    platform,
    fpk: path.basename(fpkFile),
    commit: commit || null,
    note: note || "",
  });

  fs.writeFileSync(logPath, JSON.stringify(log, null, 2));
  console.log(`📝 已写入构建记录: ${logPath}`);
}

/**
 * 检查 git tag 是否已存在（版本号与 tag 强绑定用）。
 * 非 git 仓库 / 没有 git 命令时返回 false，不阻塞构建。
 */
function gitTagExists(tag) {
  try {
    const out = execFileSync("git", ["tag", "--list", tag], {
      cwd: ROOT, stdio: ["ignore", "pipe", "ignore"],
    }).toString().trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

/**
 * 打注解 tag（--tag 用）。已存在则跳过——构建前的碰撞检查会先拦一道。
 * 返回是否成功；打 tag 失败不影响已产出的 fpk，只警告。
 */
function createAnnotatedTag(tag, fpkName) {
  try {
    execFileSync("git", ["tag", "-a", tag, "-m", `release ${tag} (fpk: ${fpkName})`], {
      cwd: ROOT, stdio: ["ignore", "pipe", "ignore"],
    });
    console.log(`🏷️  已打 tag: ${tag}`);
    console.log(`   ⚠️ tag 指向当前 HEAD（尚未包含本次 manifest 递增改动）；`);
    console.log(`      若发版 commit 在此之后提交，执行 git tag -f ${tag} 可把 tag 移到最终提交。`);
    return true;
  } catch (e) {
    console.error(`⚠️  打 tag 失败（不影响已产出的 fpk，请手动 git tag -a ${tag}）: ${String(e.message).split("\n")[0]}`);
    return false;
  }
}

/**
 * 网关前缀双形态冒烟（本地起一次后端实测）。
 *
 * 背景：fnOS 统一网关【不剥离】gatewayPrefix，后端收到的 url 是 /app/<app>/xxx；
 * 前端若用根相对路径（/api/xxx、/assets/x.js）就会绕过前缀全部 404 → 页面白屏。
 * 这个 bug 早就能在本地用一条 curl 抓到，却拖到用户真机才暴露。
 *
 * 这里在打包期起一次 TCP 后端，用经网关 / 直连两种形态各验一遍：
 * 首页可访问、<base href> 注入正确、API 可用、静态资源可取、SPA 深层路由可取。
 */
function runGatewaySmoke(dir) {
  const serverDir = path.join(dir, "app/server");
  const entry = path.join(serverDir, "dist/index.js");
  if (!fs.existsSync(entry)) {
    console.log("ℹ️  后端 dist 尚未构建，跳过网关冒烟（先跑 npm run build）");
    return;
  }
  const smoke = path.join(serverDir, "scripts/smoke-gateway.sh");
  if (!fs.existsSync(smoke)) return;

  const PORT = 8791;
  const tmpData = path.join(dir, ".smoke-data");
  let child;
  try {
    child = spawn(process.execPath, [entry], {
      cwd: serverDir,
      env: {
        ...process.env,
        PORT: String(PORT),
        SOCKET_PATH: "",
        DATA_DIR: tmpData,
        LIBRARY_ROOT: path.join(dir, "app/server/samples"),
        NODE_ENV: "production",
      },
      stdio: "ignore",
    });

    // 等待端口就绪
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      const probe = spawnSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}",
        `http://127.0.0.1:${PORT}/api/health`], { encoding: "utf8" });
      if (String(probe.stdout || "").trim() === "200") { ready = true; break; }
      // 同步等待 300ms：Atomics.wait 不依赖异步、不占事件循环，比 spawnSync 起 node 快得多
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
    if (!ready) {
      console.error("❌ 后端在 20s 内未就绪，无法执行网关冒烟");
      process.exit(1);
    }

    const res = spawnSync("bash", [smoke], {
      encoding: "utf8",
      env: { ...process.env, PORT: String(PORT) },
    });
    const out = `${res.stdout || ""}${res.stderr || ""}`;
    process.stdout.write(out);
    if (res.status !== 0) {
      console.error("❌ 网关前缀冒烟失败（经网关或直连形态有路径不通）——这会导致「装上了但页面白屏」");
      process.exit(1);
    }
    console.log("🔍 网关前缀冒烟通过（经网关 / 直连双形态）");
  } finally {
    if (child) { try { child.kill(); } catch { /* 已退出 */ } }
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}

/**
 * Dockerfile 构建输入门禁。
 *
 * ⚠️ 背景（真实踩过）：fpk 包内【不含 src】（被 slim 排除），只有 dist。
 *   Dockerfile 若用 `COPY server/ /srv/server/`，运行时镜像里既没有 dist 也编不出
 *   产物，容器启动即 "Cannot find module '/srv/server/dist/index.js'"，
 *   fnOS 反复重启 → 安装进度卡在 80% 直到超时回滚。
 *   真实机日志确认过这个症状，且本地 fnpack 校验完全查不出来（它只看包结构）。
 *
 * 这里在打包期静态检查三件事：
 *   1. Dockerfile 是否显式 COPY server/dist 与 web/dist（不能只 COPY server/）；
 *   2. dist 关键文件此刻是否真的存在（可能没跑 build 或被 slim 误排）；
 *   3. Dockerfile 是否 COPY 了 slim 会移走的目录（src / node_modules / samples）。
 */
function checkDockerInputs(dir) {
  const problems = [];
  const dockerfile = path.join(dir, "app/docker/Dockerfile");
  if (!fs.existsSync(dockerfile)) return; // 纯静态 fpk 无 Dockerfile，跳过

  const df = fs.readFileSync(dockerfile, "utf8");
  const lines = df.split(/\r?\n/);
  const copyLines = lines.map((l) => l.trim()).filter((l) => /^COPY\s/i.test(l));

  // 1) 必须显式 COPY dist
  const hasServerDist = copyLines.some((l) => /COPY\s+server\/dist\b/i.test(l));
  const hasWebDist = copyLines.some((l) => /COPY\s+web\/dist\b/i.test(l));
  if (!hasServerDist) {
    problems.push("Dockerfile 未显式 `COPY server/dist`（只 COPY server/ 不会带 dist 进镜像：包内无 src）");
  }
  if (!hasWebDist) {
    problems.push("Dockerfile 未显式 `COPY web/dist`");
  }
  // 反向：不能整目录 COPY server/ 或 web/
  for (const l of copyLines) {
    if (/COPY\s+server\/\s/i.test(l)) {
      problems.push(`Dockerfile 整目录 COPY server/：包内无 src，产物不会被拷进去 → ${l}`);
    }
    if (/COPY\s+web\/\s/i.test(l)) {
      problems.push(`Dockerfile 整目录 COPY web/：应只 COPY web/dist → ${l}`);
    }
  }

  // 2) dist 关键文件此刻必须存在
  for (const [rel, must] of [
    ["app/server/dist/index.js", "后端入口（先跑 npm run build）"],
    ["app/web/dist/index.html", "前端产物（先跑 npm run build）"],
  ]) {
    if (!fs.existsSync(path.join(dir, rel))) {
      problems.push(`${rel} 缺失：${must}`);
    }
  }

  // 3) 不能 COPY slim 会移走的目录
  const slimmed = ["src", "node_modules", "samples"];
  for (const l of copyLines) {
    for (const d of slimmed) {
      if (new RegExp(`COPY\\s+[^\\s]*\\b${d}\\b`, "i").test(l)) {
        problems.push(`Dockerfile COPY 了 slim 会移走的 ${d}/：包内不存在该目录 → ${l}`);
      }
    }
  }

  // 4) .dockerignore 不能排除构建必需的 dist
  //    ⚠️ 这是踩过的坑：.dockerignore 里写了 `server/dist`，docker build 直接报
  //       `failed to compute cache key: "/server/dist": not found`。
  //       必须在构建上下文里【保留】dist —— 它是 Dockerfile COPY 的唯一来源。
  const diPath = path.join(dir, "app/.dockerignore");
  if (fs.existsSync(diPath)) {
    const di = fs.readFileSync(diPath, "utf8");
    di.split(/\r?\n/).forEach((line, i) => {
      const t = line.trim();
      if (!t || t.startsWith("#")) return;
      // 匹配 server/dist、**/dist、dist/ 等会命中构建必需产物的排除项
      if (/^\*?\*?\/?(server\/dist|web\/dist|dist)\/?$/.test(t) || /^\*\*\/dist$/.test(t)) {
        problems.push(`app/.dockerignore:${i + 1} 排除了 ${t} —— dist 是 Dockerfile COPY 的唯一来源，排除后 docker build 必然失败`);
      }
    });
  }

  // 5) compose 的 build.context 必须能同时容纳 server/ 与 web/
  //    fnpack 把 app/ 摊平后 docker/ server/ web/ 成为同级兄弟，
  //    所以 context 要写 `..`（应用根）；写 `.`（= docker/ 自己）就找不到 server/。
  const composePath = path.join(dir, "app/docker/docker-compose.yaml");
  if (fs.existsSync(composePath)) {
    const cf = fs.readFileSync(composePath, "utf8");
    const ctx = /^\s*context:\s*(\S+)/m.exec(cf);
    const df = /^\s*dockerfile:\s*(\S+)/m.exec(cf);
    if (!ctx) {
      problems.push("compose 未声明 build.context");
    } else if (ctx[1] === "." || ctx[1] === "./") {
      problems.push("build.context 是 `.`（= docker/ 目录自己），server/ 与 web/ 不在上下文内，COPY server/dist/ 会失败；应为 `..`");
    }
    if (!df) {
      problems.push("compose 未声明 build.dockerfile");
    } else if (!df[1].startsWith("docker/")) {
      // dockerfile 相对 context 解析；context=`..` 时应为 `docker/Dockerfile`
      problems.push(`build.dockerfile 为 ${df[1]}：它是相对 context 解析的，context=\`..\` 时应为 \`docker/Dockerfile\``);
    }

    // 6) 素材挂载源不能是 ${TRIM_APPDEST}/share
    //    ⚠️ 真机实测（192.168.31.204）踩过：data-share 的真实宿主路径是
    //       /vol2/@appshare/<appname>/<name>，而 ${TRIM_APPDEST}/share 指向
    //       /vol2/@appcenter/<app>/share —— 安装目录里的空壳。
    //       挂错的表现极具迷惑性：容器 healthy、所有 API 返回 200、
    //       扫描任务 state=done，但 scanned:0 failed:0，什么都扫不到。
    //    这里静态拦住「直接拿 APPDEST/share 当数据目录」的写法。
    const volLines = cf.split(/\r?\n/).map((l) => l.trim());
    for (const l of volLines) {
      if (!l.startsWith("-") || !l.includes(":/")) continue;
      const m = /\$\{TRIM_APPDEST\}\/share[^:]*:(.+)$/.exec(l);
      if (m) {
        problems.push(
          `素材挂载源用了 \${TRIM_APPDEST}/share（→ ${m[1]}）：data-share 实际在 /vol*/@appshare/<appname>/<name>，` +
          `APPDEST/share 是安装目录里的空壳，挂着它扫描永远扫不到文件。应改用 \${DATA_SHARE_HOST_DIR}`
        );
      }
    }
  }

  // 7) install_callback 不能 mkdir 素材目录
  //    自行 mkdir 会在安装目录下造出同名空壳，把真实共享目录遮住 —— 同上症状。
  const installCb = path.join(dir, "cmd/install_callback");
  if (fs.existsSync(installCb)) {
    const cb = fs.readFileSync(installCb, "utf8");
    cb.split(/\r?\n/).forEach((line, i) => {
      if (/mkdir\s+-p\s+.*(SHARE_DIR|DATA_SHARE|\/share)/i.test(line)) {
        problems.push(
          `cmd/install_callback:${i + 1} mkdir 了素材共享目录 —— 会在安装目录下造出空壳遮住真实共享目录，` +
          `导致扫描永远扫不到文件。共享目录由 fnOS 创建，脚本只应读取不创建`
        );
      }
    });
  }

  if (problems.length) {
    console.error("❌ Dockerfile 构建输入有问题，装到 fnOS 上会表现为「安装卡在 80%」或容器启动即崩：");
    for (const p of problems) console.error(`   - ${p}`);
    console.error("   本地无法靠 fnpack 校验发现这些问题（它只校验包结构）。");
    process.exit(1);
  }
  console.log("🔍 Dockerfile 构建输入检查通过（dist 存在且被显式 COPY）");
}

/**
 * 编码清洗：fnOS 跑在 Linux 上，交给它的文本文件必须是 UTF-8 无 BOM + LF。
 * Windows 上编辑很容易带入 CRLF 或 UTF-8 BOM，导致 cmd/* 脚本
 * "bad interpreter: /bin/bash^M" 直接起不来（password 项目已踩过这个坑）。
 * 打包前做一次字节级清洗 + 回读校验，确保包内文本可执行。
 */
const TEXT_EXT = new Set([".sh", ".yaml", ".yml", ".json", ".js", ".mjs", ".cjs", ".ts", ".vue", ".html", ".css", ".md", ".txt", ".ini", ""]);

/**
 * docker-compose 变量插值门禁。
 *
 * ⚠️ 这类错误【不会】体现在 fnpack 的包结构校验里，而是等到用户在 fnOS 上点安装、
 *    compose 解析 compose 文件时才炸：「无法安装 xxx / invalid interpolation format」。
 *    本机无 Docker 时根本验不到，只能靠打包期静态拦。
 *
 * compose 只支持 ${VAR} 与 ${VAR:-default}；bash 的 ${VAR%%:*} / ${VAR#*} / ${VAR%suffix}
 * 会直接让解析失败。本项目曾在素材目录挂载上用了 ${TRIM_DATA_SHARE_PATHS%%:*}，
 * 导致整包安装失败（已修复为 ${TRIM_APPDEST}/share/kwinkstock/library）。
 */
function checkComposeInterpolation(dir) {
  const composeFiles = ["app/docker/docker-compose.yaml", "app/docker/docker-compose.yml"];
  const problems = [];
  for (const rel of composeFiles) {
    const p = path.join(dir, rel);
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    text.split(/\r?\n/).forEach((line, i) => {
      // 跳过纯注释行：注释里可以写反例做教学，compose 解析器不读它
      if (/^\s*#/.test(line)) return;
      const m = /\$\{([A-Za-z_][A-Za-z0-9_]*)([%#])([^}]*)\}/.exec(line);
      if (m) {
        problems.push({ file: rel, line: i + 1, text: line.trim(), snippet: m[0] });
      }
    });
  }
  if (problems.length) {
    console.error("❌ docker-compose 存在 bash 专属参数展开，fnOS 安装时会报 invalid interpolation format：");
    for (const p of problems) {
      console.error(`   ${p.file}:${p.line}  ${p.snippet}`);
      console.error(`     ${p.text}`);
    }
    console.error("   compose 只支持 ${VAR} 与 ${VAR:-default}；");
    console.error('   请改用 ${TRIM_APPDEST}/share/<data-share 声明的 name> 之类的固定路径。');
    process.exit(1);
  }
  console.log("🔍 docker-compose 变量插值检查通过（无 bash 专属语法）");
}

function normalizeTextFiles(dir) {
  let fixed = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      // .tools 要保留（fnpack 本体在里面），只是不做文本清洗
      if ([".git", "node_modules", ".data", ".fpk-slim", ".workbuddy", "dist", ".tools"].includes(entry.name)) continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXT.has(ext)) continue;

      const buf = fs.readFileSync(p);
      let text = buf.toString("utf8");
      const before = text;
      // 去 BOM
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      // CRLF / CR → LF
      text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      if (text === before) continue;

      fs.writeFileSync(p, text, "utf8");
      fixed++;
      // 回读校验：确认写出去的是干净 LF
      const check = fs.readFileSync(p);
      if (check[0] === 0xef && check[1] === 0xbb && check[2] === 0xbf) {
        console.error(`❌ 回读校验失败（仍有 BOM）: ${path.relative(ROOT, p)}`);
        process.exit(1);
      }
      if (check.includes(0x0d)) {
        console.error(`❌ 回读校验失败（仍有 CR）: ${path.relative(ROOT, p)}`);
        process.exit(1);
      }
    }
  };
  walk(dir);
  if (fixed) console.log(`🧽 编码清洗: 修正 ${fixed} 个文件的 BOM/CRLF → 无 BOM + LF`);
}

/**
 * slim 瘦身：fnpack 不读 .dockerignore，打包前必须自己把不该进包的东西移走，
 * 打完再恢复。移动（而非删除）到 .fpk-slim/ 暂存目录，异常中断也不丢文件。
 */
/**
 * slim 暂存目录必须放在【包目录之外】——fnpack 会把包目录里的一切都打进 fpk，
 * 在里面建 .fpk-slim/ 等于凭空多出一个目录，校验与包内容都会出问题。
 */
const SLIM_STORE = path.join(path.dirname(ROOT), ".fpk-slim-tmp");

/**
 * 把 fnpack 复制到包外的暂存位置再执行。
 * 因为 slim() 会把 .tools/ 整个移出包目录（否则 3.9 MB 的可执行文件会被打进 fpk），
 * 打包过程必须有一个仍在磁盘上、且路径不受 slim 影响的副本。
 */
function stageFnpack(fnpackPath) {
  const staged = path.join(SLIM_STORE, path.basename(fnpackPath));
  fs.mkdirSync(SLIM_STORE, { recursive: true });
  fs.copyFileSync(fnpackPath, staged);
  if (!IS_WIN) {
    try { fs.chmodSync(staged, 0o755); } catch { /* ignore */ }
  }
  return staged;
}

function collectSlimTargets(dir, base = "") {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      // .tools/ 由 slim() 特殊处理（先复制到包外再移走，打完搬回），这里不重复收集
      if ([".git", ".workbuddy", "node_modules", ".data", ".fpk-slim", "samples"].includes(entry.name)) {
        out.push(rel);
        continue;
      }
      // ⚠️ server/dist 与 web/dist 必须留在包里：Dockerfile 直接 COPY 它们，
      //    打 slim 掉会得到"装得上但容器起不来"的包（构建期找不到产物）
      if (rel === "app/server/dist" || rel === "app/web/dist") continue;
      // 源码树可以不打（镜像构建时才需要），但 dist 一定要留
      if (rel === "app/server/src" || rel === "app/web/src") {
        out.push(rel);
        continue;
      }
      // 开发期文档与工具不进包（采集插件与打包脚本不进 fpk，独立分发）
      if (rel === "docs" || rel === "plugins" || rel === "releases" || rel === "scripts") {
        out.push(rel);
        continue;
      }
      out.push(...collectSlimTargets(path.join(dir, entry.name), rel));
    } else if (entry.name.endsWith(".tsbuildinfo") || entry.name === ".env" || entry.name === "config.env") {
      out.push(rel);
    }
  }
  return out;
}

/**
 * 把一项移出包目录。
 *
 * ⚠️ Windows 上 renameSync 会对「有进程持有句柄」的目录抛 EPERM/-4048。
 *    本项目实测稳定复现于 app/server/src（编辑器/索引进程会持有句柄），
 *    直接失败会把整个工作区卡在「已移走但没搬回」的状态。
 *    所以：先试 rename（快、跨目录同卷时是原子操作），失败则退回
 *    copy + 递归删除（对文件锁更宽容），再失败才抛出并提示。
 */
function moveOutOfPack(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
    return "rename";
  } catch (e) {
    if (!["EPERM", "EACCES", "EBUSY", "ENOTEMPTY", "EXDEV"].includes(e.code)) throw e;
    // 退回复制 + 删除；删除失败也不算致命（暂存区里的副本会在还原时覆盖回去）
    fs.cpSync(from, to, { recursive: true, force: true });
    try {
      fs.rmSync(from, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      console.warn(`⚠️  已复制到暂存区但原目录未删除(有进程占用): ${path.relative(ROOT, from)}`);
      console.warn(`   这不影响打包(它不会被 fnpack 收进包)，但会残留一份，处理后可手动删除。`);
    }
    return "copy";
  }
}

function slim(dir) {
  const targets = collectSlimTargets(dir);
  if (!targets.length) return [];
  fs.mkdirSync(SLIM_STORE, { recursive: true });
  const moved = [];
  for (const rel of targets) {
    const from = path.join(dir, rel);
    const to = path.join(SLIM_STORE, rel);
    if (!fs.existsSync(from)) continue;
    moveOutOfPack(from, to);
    moved.push(rel);
  }

  // fnpack 本体（约 3.9 MB 二进制）不能打进 fpk。
  // 不能直接移走（移走后打包途中就找不到它了 → spawnSync ENOENT），
  // 所以：复制到包外暂存 → 从包内移走 → 打包完原样搬回。
  const toolsDir = path.join(dir, ".tools");
  if (fs.existsSync(toolsDir)) {
    const dest = path.join(SLIM_STORE, "__tools_backup__");
    fs.cpSync(toolsDir, dest, { recursive: true });
    moveOutOfPack(toolsDir, path.join(path.dirname(dir), ".tools-tmp-hold"));
    moved.push(".tools");
  }

  console.log(`🧹 slim: 移出 ${moved.length} 项不打进包`);
  return moved;
}

/**
 * 兜底还原：进程无论怎么退出（门禁失败、未捕获异常、Ctrl+C），
 * 都把 slim 暂存区里的东西搬回工作区。
 *
 * ⚠️ 这是踩过的坑：门禁里 `process.exit(1)` 会直接结束进程，
 *    正常流程里的 `finally { unslim() }` 根本执行不到，
 *    结果 app/server/node_modules 被留在暂存区 —— 下次构建报
 *    `Cannot find package 'better-sqlite3'`，工作区被搞坏。
 *    所以额外注册 exit 钩子做最后保险。
 */
function installSlimSafetyNet() {
  const packRoot = path.resolve(ROOT, PACK_DIR);
  let done = false;
  const recover = () => {
    if (done) return;
    done = true;
    // .tools 单独处理（它是复制到 hold 目录再搬回的）
    const hold = path.join(path.dirname(packRoot), ".tools-tmp-hold");
    if (fs.existsSync(hold)) {
      const back = path.join(packRoot, ".tools");
      try {
        fs.rmSync(back, { recursive: true, force: true });
        fs.renameSync(hold, back);
        console.log("🧹 [兜底] .tools 已还原");
      } catch { /* 尽力而为 */ }
    }
    if (!fs.existsSync(SLIM_STORE)) return;
    const walk = (abs, rel = "") => {
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        const childAbs = path.join(abs, e.name);
        if (e.isDirectory()) walk(childAbs, childRel);
        else {
          const dest = path.join(packRoot, childRel);
          try {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.rmSync(dest, { recursive: true, force: true });
            fs.renameSync(childAbs, dest);
          } catch { /* 尽力而为 */ }
        }
      }
    };
    try {
      walk(SLIM_STORE);
      fs.rmSync(SLIM_STORE, { recursive: true, force: true });
      console.log("🧹 [兜底] slim 暂存区已清空，工作区已还原");
    } catch { /* 尽力而为 */ }
  };
  process.on("exit", recover);
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => { recover(); process.exit(130); });
  }
}

function unslim(moved) {
  const packRoot = path.resolve(ROOT, PACK_DIR);  for (const rel of moved || []) {
    if (rel === ".tools") {
      // 搬回 fnpack 本体
      const hold = path.join(path.dirname(packRoot), ".tools-tmp-hold");
      const back = path.join(packRoot, ".tools");
      if (fs.existsSync(hold)) {
        fs.rmSync(back, { recursive: true, force: true });
        fs.renameSync(hold, back);
      }
      continue;
    }
    const from = path.join(SLIM_STORE, rel);
    const to = path.join(packRoot, rel);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(from, to);
  }
  try { fs.rmSync(SLIM_STORE, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(path.join(path.dirname(ROOT), ".tools-tmp-hold"), { recursive: true, force: true }); } catch { /* ignore */ }
}

function build(packDir, opts) {
  const dir = path.resolve(ROOT, packDir);

  if (!fs.existsSync(dir)) {
    console.error(`❌ 包目录不存在：${dir}`);
    process.exit(1);
  }

  const manifestPath = path.join(dir, "manifest");
  if (!fs.existsSync(manifestPath)) {
    console.error("❌ 找不到 manifest，无法递增版本号（fpk 打包前必须先有 manifest）");
    process.exit(1);
  }

  // 1) 先计算并校验新版本（不写盘）
  const bump = opts.setVersion
    ? planSetVersion(manifestPath, opts.setVersion)
    : planBump(manifestPath, opts.bump);

  // 1b) 版本号与 Git tag 强绑定：v<新版本号> 已存在 = 该版本发过，禁止复用。
  //     放在写回 manifest 与 requireFnpack 之前：失败构建不消耗版本号。
  const tag = `v${bump.newV}`;
  if (gitTagExists(tag)) {
    console.error(`❌ Git 已存在 tag ${tag}——该版本已发版过，版本号禁止复用。`);
    console.error(`   请换更高版本重新构建：--bump minor / --bump major / --set-version X.Y.Z`);
    process.exit(1);
  }

  // 1c) 校验通过，写回 manifest —— 每个 fpk 都带唯一新版本
  writeManifestVersion(manifestPath, bump.newV);
  console.log(`🔖 版本号 ${bump.oldV} → ${bump.newV}（已写回 manifest，禁止复用旧版本号）`);
  // 镜像标签必须跟着版本走，否则 fnOS 会复用上一版镜像缓存（升级不生效的头号坑）
  syncComposeImageTag(dir, bump.newV);

  // 2) 先定位 fnpack（必须在 slim 之前：slim 会把 .tools/ 移出包目录），
  const fnpackInTools = requireFnpack();

  // 任何失败路径（门禁/异常/Ctrl+C）都要还原 slim 暂存区，否则工作区会被搞坏
  installSlimSafetyNet();

  // 2.5) compose 变量插值门禁：必须在 slim 之前跑（slim 会把 app/docker 移走，
  //      而门禁正是要检查那份文件）。fnpack 的包结构校验查不出这类问题，
  //      留给用户在 fnOS 上点安装才炸就太晚了。
  checkComposeInterpolation(dir);
  // 2.6) Dockerfile 构建输入门禁：同样要在 slim 之前（它检查的是会被 slim 移走的 dist）
  checkDockerInputs(dir);
  // 2.7) 网关前缀冒烟：起一次后端，用两种访问形态各打一遍首页/API/静态资源。
  //      「装上了但页面白屏」这类问题的根因（网关不剥离前缀、前端请求用了根相对）
  //      完全可以本地复现，不该留到用户装完才发现。
  runGatewaySmoke(dir);

  const staged = stageFnpack(fnpackInTools);
  const moved = slim(dir);
  let builtOk = false;
  try {
    // 编码清洗必须在 slim 之后做：否则会误洗 .tools/ 与 node_modules
    normalizeTextFiles(dir);
    console.log(`🔨 用便携 fnpack 打包: ${dir}`);
    // 用 execFileSync（而非 execSync 拼字符串）：路径含空格/中文也不会被拆坏
    // stdio:inherit 时 fnpack 的失败原因只在它的 stdout 里，这里显式捕获再打印，
    // 免得"fnpack build 失败"却看不到到底缺什么文件
    try {
      const out = execFileSync(staged, ["build", "--directory", dir], { encoding: "utf8" });
      process.stdout.write(out);
    } catch (e) {
      const detail = [e.stdout, e.stderr].filter(Boolean).join("\n").trim();
      console.error(detail || String(e.message).split("\n")[0]);
      throw new Error("fnpack build failed");
    }
    builtOk = true;
  } finally {
    unslim(moved);
    if (!builtOk) {
      console.error("❌ fnpack build 失败，已恢复 slim 移出的文件");
      process.exit(1);
    }
  }

  // 3) 找最新产出的 .fpk
  const produced = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".fpk"))
    .sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs);

  const fpk = produced[0] || fs
    .readdirSync(path.dirname(dir))
    .filter((f) => f.endsWith(".fpk"))[0];

  if (fpk) {
    const p = path.join(dir, fpk);
    const target = fs.existsSync(p) ? p : path.join(path.dirname(dir), fpk);
    const size = (fs.statSync(target).size / 1024).toFixed(1);
    console.log(`\n✅ 产物: ${target}  (${size} KB)`);
    console.log(`   查包内容: tar -tzf "${target}"`);
    console.log(`   解包断言: node scripts/build-fpk.js --unpack "${target}"`);

    // 4) 强制版本化归档，不覆盖历史
    const dst = archiveToReleases(dir, target);
    // 5) 写入可追溯构建记录
    appendBuildLog(dir, {
      appname: path.basename(dir),
      version: readManifestVersion(dir) || "0.0.0",
      platform: guessPlatform(path.basename(target)),
      fpkFile: dst,
      note: opts.note,
    });
    // 6) 同步留档提醒：版本化 fpk 与构建记录必须提交 Git 并推双远端（只提醒、不自动提交）
    const builtVersion = readManifestVersion(dir) || "0.0.0";
    console.log(`\n🗄️  版本化 fpk 同步留档（盘上不覆盖、git 里也留档）:`);
    console.log(`   git add releases/`);
    console.log(`   git commit -m "v${builtVersion}: <本次改动>"`);
    console.log(`   git tag -a v${builtVersion} -m "release v${builtVersion}"   # 版本号与 tag 强绑定，勿换号`);
    for (const r of listRemotes(ROOT)) {
      console.log(`   git push ${r} main --tags`);
    }
    console.log(`   # tag 推到 GitHub 后，CI 会把本版产物发到三平台「发行版」（fpk + 插件 zip）`);

    // 7) --tag：构建成功后自动打注解 tag，发版 tag 与包内版本号永远一致
    if (opts.tag) {
      createAnnotatedTag(tag, path.basename(dst));
      for (const r of listRemotes(ROOT)) {
        console.log(`   git push ${r} ${tag}   # 推送 tag 到远端 ${r}`);
      }
    }
  } else {
    console.error(`❌ 没找到构建产物 .fpk，请检查 fnpack build 是否成功`);
    process.exit(1);
  }
}

/** 极简参数解析：提取 --unpack / --bump / --set-version / --message / --tag 与位置参数 */
function parseArgs(argv) {
  const opts = { bump: "patch", setVersion: null, note: "", packDir: PACK_DIR, unpack: null, tag: false };
  const consumed = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--unpack") { opts.unpack = argv[i + 1]; consumed.add(i); consumed.add(i + 1); }
    else if (a === "--bump") { opts.bump = (argv[i + 1] || "patch").toLowerCase(); consumed.add(i); consumed.add(i + 1); }
    else if (a === "--set-version") { opts.setVersion = argv[i + 1]; consumed.add(i); consumed.add(i + 1); }
    else if (a === "--message") { opts.note = argv[i + 1] || ""; consumed.add(i); consumed.add(i + 1); }
    else if (a === "--tag") { opts.tag = true; }
  }
  const positional = argv.filter((_, i) => !consumed.has(i));
  if (opts.unpack === null && positional.length) opts.packDir = positional[0];
  if (!["major", "minor", "patch"].includes(opts.bump)) {
    console.error(`❌ --bump 取值非法：${opts.bump}（应为 major / minor / patch）`);
    process.exit(1);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.unpack !== null) {
  unpack(opts.unpack);
} else {
  build(opts.packDir, opts);
}
