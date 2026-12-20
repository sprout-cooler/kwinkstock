# KwinkStock 素材库

对标飞牛官方「素材库 Seek」的自研素材管理应用，跑在飞牛 fnOS（也可用普通 Docker 部署到第三方 NAS）。
素材全部留在本地 NAS，支持多格式在线预览、标签/评分/状态整理、全文与条件检索，以及网页素材采集插件。

开发规划见 [`开发规划.md`](开发规划.md)，前后端接口契约见 [`docs/api-contract.md`](docs/api-contract.md)。

---

## 更新说明

> 产品版本变更的完整历史见 `releases/build-log.json` 与 `manifest` 的 `changelog`。

| 版本 | 日期 | 变更要点 |
|---|---|---|
| 未发布（工具链） | 2026-12-20 | `scripts/publish-image.sh` **改为默认双架构**：分架构 `--load` 构建（`linux/amd64` + `linux/arm64`，带 `--network host`）→ 分别推 `:<版本>-<arch>` → `buildx imagetools create` 合成 `<版本>` 与 `latest`（同一 index digest）→ `docker manifest inspect` 回读断言。新增 `--dry-run` / `--no-push` / `--single-arch` / `--allow-overwrite`；已发布版本默认拒绝覆盖；任一架构失败立即非零退出，`latest` 不会被降级成残缺镜像。`scripts/release.mjs` 发版链路已接入（`--no-image` 跳过） |
| 未发布（镜像） | 2026-12-20 | 官方 Docker 镜像补推为**双架构**：`kwink/kwinkstock:0.1.25` 与 `latest` 为同一多架构 index（`linux/amd64` + `linux/arm64`），ARM 主机可直接拉取；应用代码与 fpk 无改动 |

---

## 它能做什么（M0 → M3 已实现范围）

| 能力 | 说明 |
|---|---|
| 入库扫描 | 递归扫描素材目录，目录 mtime 增量跳过、sha256 去重、软删回收站 |
| 多格式预览 | 图片 sharp（320/1280 双档 webp）、视频抽帧封面、音频波形、PDF 首页、字体样张 |
| 按需转码 | 首次播放大视频才转 720p/1080p 代理并缓存，LRU 自动清理，不全库转码 |
| 缩略图/转码队列 | p-queue 并发 1，任务中心可见进度、失败可重试 |
| 元数据 | EXIF（相机/时间/ISO/焦距/GPS）、视频编解码/时长/码率、音频采样率声道 |
| 整理 | 标签（多选多色）、5 星评分、自定义状态流转、库内移动、素材版本归集 |
| 检索 | FTS5 全文（名称/备注/标签）+ 条件筛选（类型/评分/状态/分辨率/时长/时间）、智能文件夹 |
| 上传 | 应用内 multipart 上传，自动入库并生成缩略图 |
| 采集插件 | Chrome/Edge/Firefox 扩展，网页图片视频一键入库并保留来源链接，import-scope Token 可吊销 |

---

## 架构

```
飞牛桌面 ─→ 统一网关（X-Trim-* 透传）─→ /host/app.sock
                                          │
                          ┌───────────────┴───────────────┐
                          │  api 容器（单容器，Node 22）   │
                          │  Fastify + SQLite(WAL/FTS5)    │
                          │  ├ 前端静态资源（内嵌托管）      │
                          │  ├ 扫描器 / 缩略图 / 转码队列    │
                          │  └ 采集 API（Token 鉴权）        │
                          └────┬───────────────────┬───────┘
                   ${TRIM_PKGVAR}/data       data-share 共享目录
                   db / thumbs / proxy       素材实体（可 SMB 直拖）
```

**素材存 data-share 共享目录** → 用 Windows SMB 把素材拖进去即自动入库（拖文件 = 导入）。

## 技术栈

前端 Vue 3 + Vite + Pinia ｜ 后端 Fastify 5 + TypeScript + Drizzle + better-sqlite3 ｜ 媒体 sharp + ffmpeg ｜ 检索 SQLite FTS5（不可用时自动降级 LIKE）

---

## 本地开发

```bash
# 后端
cd app/server
npm install
LIBRARY_ROOT=E:/Project/FN/kwinkstock/app/server/samples \
DATA_DIR=E:/Project/FN/kwinkstock/.data \
PORT=8787 npm run dev
#   → SOCKET_PATH 为空时监听 TCP http://127.0.0.1:8787

# 前端（另开一个终端）
cd app/web
npm install
npm run dev        # → http://localhost:5173，/api 已代理到 8787
```

## 构建

```bash
# 1) 构建前端产物（Dockerfile 需要 web/dist）
cd app/web && npm run build && cd ../..

# 2) 打包 fpk（自动递增版本号 → releases/ 归档 + build-log）
node scripts/build-fpk.js --message "M0-M3 首个版本"

# 3) 查看包内容
tar -tzf releases/*.fpk
```

> `fnpack` 需放在项目 `.tools/` 下（`fnpack.exe` / `fnpack`），不装全局、不改 PATH。

### Docker 镜像发布（默认双架构）

```bash
bash scripts/publish-image.sh                 # amd64 + arm64：构建并推 <版本> 与 latest
bash scripts/publish-image.sh --dry-run       # 只打印将执行的命令
bash scripts/publish-image.sh --no-push       # 只构建（本地校验）
bash scripts/publish-image.sh --single-arch   # 单架构快速出口（应急；会让 latest 降级）
```

> 版本取自 `manifest` 的 `version`。流程是「分架构 `--load` 构建 → 分别 push `:<版本>-<arch>`
> → `buildx imagetools create` 合成 `<版本>` 与 `latest`（同一 index digest）→ `docker manifest inspect`
> 回读断言两架构齐全」。任一架构失败立即非零退出，`latest` 不会被指向残缺镜像；已发布版本默认
> 拒绝覆盖（`--allow-overwrite` 才放行）。前置：已构建 `app/server/dist` 与 `app/web/dist`、本机
> `docker login`、能访问 `registry-1.docker.io` 的代理（`PUSH_PROXY`）。`node scripts/release.mjs`
> 发版时会自动调用（`--no-image` 跳过）。

## 采集插件

```bash
node plugins/collector/build.mjs                    # 构建双端（目录 + zip）
node plugins/collector/build.mjs chrome             # 只构建 Chrome/Edge
node plugins/collector/build.mjs --bump patch       # 递增插件版本后构建
```

产物落点（**最终包只落 `releases/`**，其余目录不留最终包）：

| 产物 | 落点 | 用途 |
|---|---|---|
| `chrome/` | `plugins/collector/dist/chrome/` | Chrome / Edge 本地加载调试（解包目录形态） |
| `firefox/` | `plugins/collector/dist/firefox/` | Firefox 本地加载调试（解包目录形态） |
| `kwinkstock-collector_<版本>_chrome_<日期>.zip` | `releases/` | 分发 / 浏览器商店上传 |
| `kwinkstock-collector_<版本>_firefox_<日期>.zip` | `releases/` | 分发 / AMO 上传 |

> 插件 zip 是最终交付包，必须归档到 `releases/` 并随发版 commit 进 Git ——
> 早前只落在 `plugins/collector/dist/`，而该目录被 `*.zip` 排除，**等于从未留档**。

- 本地加载：Chrome/Edge → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dist/chrome`
- Firefox → `about:debugging` → 临时载入附加组件 → 选 `dist/firefox/manifest.json`
- Token：在素材库「设置 → 采集插件」生成，填进插件设置页

> ⚠️ **插件版本号独立于 fpk 应用版本**：浏览器商店对扩展有独立的递增与兼容要求，
> NAS 应用发版不应该带动插件版本变化。改插件代码时用 `--bump` 递增一次即可。
> 版本号维护在 `plugins/collector/manifest.{chrome,firefox}.json`（两端必须同版本）。

## 安装到 NAS

```bash
appcenter-cli install-fpk releases/kwinkstock_<version>_all_<date>.fpk
```


## 发行版发布（一条命令发三平台）

打包产物（`releases/` 下的 fpk 与浏览器插件 zip）通过**本地一键入口**发布到
GitHub / Gitee / GitCode 三个平台的「发行版」页面，并挂上附件供用户下载。

**开发完成的标志不是「代码写完」，而是「用户能下载到这一版」** —— 所以构建成功后
直接跑一键发布，不必停在「等你发版」。

### 用法

```bash
# 1) 构建（自动递增版本号，产物落在 releases/）
node scripts/build-fpk.js <包目录> --tag      # KwinkGuide 用：bash scripts/build.sh --tag

# 2) 一键发布：提交 → 打 tag → 推 tag 到所有远端 → 发三平台发行版
node scripts/release.mjs --dry-run     # 先预演，确认附件与平台映射
node scripts/release.mjs --yes         # 真发布
```

一键发布会做四件事：

1. **预演**：先跑一次 `--dry-run`，确认附件清单与三平台映射正确（失败即中止，不会发半成品）
2. **提交 + 打 tag**：版本号与 tag 强绑定；已有 tag 则复用，不重复打
3. **推 tag**：推到所有远端
4. **发布 + 幂等**：创建发行版并上传附件；发行版已存在就复用，同名附件跳过不覆盖 —— 重跑安全

### 令牌

令牌存在**用户级目录**（不在项目里，不可能被 git 收进去）：

```
~/.workbuddy/credentials/fpk-release/tokens.enc（Windows DPAPI 加密）
```

```bash
node scripts/release.mjs --set-token gitee <Gitee 令牌>      # 首次配置，配一次 6 个项目通用
node scripts/release.mjs --set-token gitcode <GitCode 令牌>
node scripts/release.mjs --set-token github <GitHub PAT>
node scripts/release.mjs --show-tokens                        # 查看状态（不显示内容）
```

读取优先级：环境变量 > 令牌文件。令牌**绝不写进仓库、文档、提交记录或日志**。

未配置某个平台的令牌时，该平台会被跳过（不影响其余平台），**并且会明确告诉你
「哪几个平台发了、哪几个没发」**。

> **GitCode 注意**：git 用的个人访问令牌与 API 用的 AtomGit 用户访问令牌是**两种凭证**。
> git 层能用不代表 API 能用（API 会 401）。API 令牌请到
> <https://atomgit.com/setting/token-classic> 创建。

### 常用开关

| 开关 | 作用 |
|---|---|
| `--dry-run` | 只预演，不做任何实际改动 |
| `--no-commit` | 不自动提交（自己先提交好） |
| `--no-push` | 不推 tag |
| `--no-publish` | 只提交与推 tag，不发发行版 |
| `--platform gitee` | 只发一个平台 |
| `--tag v1.2.8` | 指定 tag（默认按 manifest 版本推算） |
| `--yes` | 跳过交互确认 |

### 发布后验证

一键发布后会做验证（不是「命令没报错」就算完）：

1. **匿名**读回发行版元数据（不带任何令牌）
2. **匿名**下载每个附件，与仓库正本**比对 sha256**
3. 插件 zip 另看：条目数 / `manifest.json` 在根 / 压缩包完整性
4. **重跑一次**验证幂等（发行版数量不变、附件数不变）

### 附件体积限制

| 平台 | 单附件上限 | 仓库总额 |
|---|---|---|
| GitHub | 2 GiB | 无限制 |
| Gitee | 100 MB（GVP 200 MB） | 1 GB（GVP 20 GB） |

超过上限时脚本会在**发布前**报错，而不是上传到一半才失败。

> 注：飞牛应用中心上架是另一条链路（需人工提交审核），不由本流程覆盖。

### 踩坑与经验

22 条真坑的症状→根因→修法→判据，见项目群根目录的
`发行版发布-踩坑与经验.md`。

## 更新说明

| 版本 | 日期 | 变更要点 |
|---|---|---
| 0.1.25 | 2026-12-18 | 检查更新与共享胶囊的健壮性收口（不改版式、不改接口契约）：① 后端在更新源**响应体中途断连**时立即降级提示 —— 原来只监听了 `req` 的 error，`res` 的错误没人接，Promise 永不 settle（实测 3.5s 仍未返回，前端只能空转到自己 12s 超时）；② 响应体加 512 KiB 上限（实测现网发行版接口响应 2820 字节），异常大响应不再无上限缓冲；③ 版本号比较修正：`normalize()` 改为先 trim 再去 `v` 前缀（原来反着来，带空白的 tag 会被当成 0.x，且 `latest` 回给前端会变成 `vv1.2.3`）；④ 共享脚本：点 × 或点遮罩关闭弹窗后不再残留 document 级键盘监听，版本徽章请求加 `cache: 'no-store'` 不再显示升级前的旧版本号；⑤ 单测 7 → 13 条（补响应中断、超上限、非 JSON、版本比较边界）。 |
| 0.1.24 | 2026-12-13 | 为 /api/update-check 补 404 / 超时 / 无版本号三条负向单测，断言"降级返回而不是抛错" |
| 0.1.23 | 2026-12-12 | 版本徽章 + 「源码 / 检查更新」胶囊：侧栏品牌区标题旁显示 `vX.Y.Z`（版本取自后端 `/api/health`，折叠态随标题一起隐藏），右下角旧仓库徽标换成共享脚本 `_shared/fn-app-chrome.js`（样式自注入，`index.html` 里内联的徽标 HTML/弹窗/脚本整段删除）；新增后端 `GET /api/update-check`（`lib/update-check.ts` 用 Node 内置 `https` 代理 Gitee `releases/latest`，6 秒超时，版本只比数字段，任何异常都返回 HTTP 200 + `ok:false`，前端降级为「请到飞牛应用中心更新」）；检查更新只走后端代理，前端不直连 Gitee，避免 CORS 与 CSP 放宽 |
| 0.1.22 | 2026-12-09 | releases/ 只保留最新版本：新增 `scripts/prune-releases.mjs`（按应用/插件分组只留最高版本，旧品牌归一，元数据不动），`release.mjs` 发布成功后自动清理（`--no-prune` 可跳过）；清理 releases/ 历史包 166 个，仅留 14 个当前版本包，三平台发行版附件不受影响 |
| 0.1.22 | 2026-12-09 | 移除 CI 发布路线，只保留本地一键发三平台：删除 `.github/workflows/publish-release.yml`（不再需要 Actions 与 Secrets），改由 `node scripts/release.mjs` 一键完成提交 → 打 tag → 推 tag → 发三平台发行版；发布流程与踩坑文档同步更新 |

| 0.1.22 | 2026-12-09 | 发版流程收拢：新增铁律 0-H「开发完直接发三平台」——开发完成的标志是用户能下载到这一版，`node scripts/release.mjs` 一键走完提交 → 打 tag → 推 tag → 发发行版；发布后强制匿名读回 + 下载比对 sha256 + 重跑验幂等；另附《发行版发布-踩坑与经验》22 条真坑文档（项目群根目录） |

| 0.1.22 | 2026-12-09 | 新增本地一键发三平台入口 `scripts/release.mjs`：一条命令完成提交 → 打 tag → 推 tag → 发三平台发行版；令牌存用户级目录（`~/.workbuddy/credentials/fpk-release/tokens.enc（Windows DPAPI 加密）`，项目内不可能被 git 收进去）；自动提交带安全护栏，工作区里「文件被删除」的项不会被顺手提交 |

| 0.1.22 | 2026-12-09 | 发行版自动发布：新增 `scripts/publish-release.mjs` 与 `.github/workflows/publish-release.yml`，推 tag 后由 CI 把 fpk 与插件 zip 发到 GitHub / Gitee / GitCode 三平台「发行版」并挂附件（幂等，不覆盖同名附件） |

| 0.1.22 | 2026-12-09 | 产物落点统一：最终打包产物（fpk / 插件分发 zip / 镜像归档）只落 `releases/`，其余目录不留最终包；构建脚本改为「移动归档 + 清理原处残骸」，落点校验覆盖 zip/tar |
| 0.1.21 | 2026-12-07 | 新增仓库入口按钮：点击跳转 Gitee 主仓库，被拦截时弹窗供复制 |
| 0.1.20 | 2026-12-03 | 接入签名发版流程 |
| 0.1.19 | 2026-10-18 | 修复素材挂载指向安装目录空壳导致扫描扫不到任何文件（改用 `/vol*/@appshare` 真实共享目录） |
| 0.1.18 | 2026-10-18 | 修复静态资源缓存头导致 304 空响应被误报为后端离线 |
| 0.1.13 | 2026-10-18 | 修复网关前缀处理导致页面白屏 + healthcheck 误报 unhealthy |
| 0.1.12 | 2026-10-18 | 修复 `.dockerignore` 误排除 `dist` + compose build context + 镜像版本标签 |

> 完整发版清单见 `releases/build-log.json`；`manifest` 的 `changelog` 字段与本表保持一致。

## 关于与仓库地址

| 项目 | 用途 | 地址 |
|---|---|---|
| 官网 | 项目对外主页 | <https://blog.kwink.cn> |
| Gitee 仓库 | 主远端（`origin`） | <https://gitee.com/cool_fashion_palace_2514978304/kwinkstock> |
| GitCode 仓库 | 镜像远端（`mirror`） | <https://gitcode.com/qq_38832318/kwinkstock> |

## Git 双远端

本项目使用 Gitee（`origin`）+ GitCode（`mirror`）双远端，每版发版后两边都需 push 成功。
版本化 `.fpk` 与 `releases/build-log.json` 通过 `.gitignore` 白名单提交留档。