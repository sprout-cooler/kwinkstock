# KwinkStock 素材库

对标飞牛官方「素材库 Seek」的自研素材管理应用，跑在飞牛 fnOS（也可用普通 Docker 部署到第三方 NAS）。
素材全部留在本地 NAS，支持多格式在线预览、标签/评分/状态整理、全文与条件检索，以及网页素材采集插件。

开发规划见 [`开发规划.md`](开发规划.md)，前后端接口契约见 [`docs/api-contract.md`](docs/api-contract.md)。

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


## 发行版发布（推 tag 即自动发布）

打包产物（`releases/` 下的 fpk 与浏览器插件 zip）会在**推 tag 之后**由 CI 自动发布到
GitHub / Gitee / GitCode 三个平台的「发行版」页面，并挂上附件供用户下载。

```bash
# 1) 构建（自动递增版本号，产物落在 releases/）
node scripts/build-fpk.js <包目录> --tag      # KwinkGuide 用：bash scripts/build.sh --tag

# 2) 提交并推送 tag —— 推到 GitHub 即触发 CI
git add releases/ && git commit -m "v<版本>: <本次改动>"
git push <每个远端> main --tags
```

CI 会做三件事：

1. **预演**：先跑一次 `--dry-run`，确认附件清单与三平台映射正确（失败即中止，不会发半成品）
2. **发布**：创建发行版并上传附件
3. **幂等**：发行版已存在就复用，同名附件跳过不覆盖 —— 重跑安全

### 需要配置一次的 Secrets

在 GitHub 仓库 `Settings → Secrets and variables → Actions` 添加：

| Secret | 说明 |
|---|---|
| `GITEE_TOKEN` | Gitee 私人令牌，勾选 `projects` 权限 |
| `GITCODE_TOKEN` | GitCode / AtomGit 用户访问令牌 |
| `GITHUB_TOKEN` | Actions 内置，无需添加（工作流已申请 `contents: write`） |

未配置某个平台的令牌时，该平台会被跳过（不影响其余平台）。

### 本地手动发布（CI 不可用时的兜底）

```bash
export GITHUB_TOKEN=... GITEE_TOKEN=... GITCODE_TOKEN=...
node scripts/publish-release.mjs --dry-run     # 先预演
node scripts/publish-release.mjs                # 真发布
```

平台归属写在 `release.config.json`（CI 里 `actions/checkout` 只有 GitHub 远端，
Gitee / GitCode 的 owner/repo 从这里取）。也可用环境变量
`GITHUB_OWNER` / `GITEE_OWNER` / `GITCODE_OWNER` 等覆盖。

### 附件体积限制

| 平台 | 单附件上限 | 仓库总额 |
|---|---|---|
| GitHub | 2 GiB | 无限制 |
| Gitee | 100 MB（GVP 200 MB） | 1 GB（GVP 20 GB） |

超过上限时脚本会在**发布前**报错，而不是上传到一半才失败。

> 注：飞牛应用中心上架是另一条链路（需人工提交审核），不由本流程覆盖。

### 本地一键发布（不想配 CI 时用这个）

```bash
# 首次：把令牌存到用户级目录（一次性，配一次 6 个项目都能用）
node scripts/release.mjs --set-token gitee <Gitee 令牌>
node scripts/release.mjs --set-token gitcode <GitCode 令牌>
node scripts/release.mjs --set-token github <GitHub 令牌>   # 可选

# 之后每次发版，一条命令搞定
node scripts/release.mjs --dry-run     # 先预演，看清楚要做什么
node scripts/release.mjs --yes         # 提交 → 打 tag → 推 tag → 发三平台发行版
```

令牌存放位置：`~/.workbuddy/credentials/fpk-release/tokens.json`
（**在用户目录，项目内不可能被 git 收进去**）。查看状态：`node scripts/release.mjs --show-tokens`

常用开关：

| 开关 | 作用 |
|---|---|
| `--dry-run` | 只预演，不做任何实际改动 |
| `--no-commit` | 不自动提交（自己先提交好） |
| `--no-push` | 不推 tag |
| `--no-publish` | 只提交与推 tag，不发发行版 |
| `--platform gitee` | 只发一个平台 |
| `--tag v1.2.8` | 指定 tag（默认按 manifest 版本推算） |
| `--yes` | 跳过交互确认 |

**自动提交有安全护栏**：工作区里若存在「文件被删除」状态的项（别的流程留下的删除意图），
**本次发布不会把它们一起提交** —— 提交即从 Git 历史移除，且未必有备份，这类操作必须由你单独拍板。

**GitCode 注意**：git 用的个人访问令牌与 API 用的 AtomGit 用户访问令牌是**两种凭证**。
git 层能用不代表 API 能用（API 会 401）。API 令牌请到
<https://atomgit.com/setting/token-classic> 创建。

### 开发完成后：直接发三平台发行版

**开发完成的标志不是「代码写完」，而是「用户能下载到这一版」。**

```bash
node scripts/release.mjs --dry-run     # 先预演，确认附件与平台映射
node scripts/release.mjs --yes         # 提交 → 打 tag → 推 tag → 发三平台发行版
```

发版后会自动做发布后验证：匿名读回发行版元数据 → 匿名下载每个附件与仓库正本比对
sha256 → 插件 zip 查结构完整性 → 重跑一次验幂等。

**若某平台缺令牌，会明确告诉你「哪几个平台发了、哪几个没发」** —— 不会含糊地说成
「已发布三平台」。Gitee 令牌已配置；GitHub 需 PAT，GitCode 需 AtomGit 用户访问令牌。

> 踩坑与经验教训见项目群根目录的 `发行版发布-踩坑与经验.md`
> （22 条真坑的症状→根因→修法→判据）。

## 更新说明

| 版本 | 日期 | 变更要点 |
|---|---|---
| 未发布 | 2026-12-09 | 发版流程收拢：新增铁律 0-H「开发完直接发三平台」——开发完成的标志是用户能下载到这一版，`node scripts/release.mjs` 一键走完提交 → 打 tag → 推 tag → 发发行版；发布后强制匿名读回 + 下载比对 sha256 + 重跑验幂等；另附《发行版发布-踩坑与经验》22 条真坑文档（项目群根目录） |

| 未发布 | 2026-12-09 | 新增本地一键发三平台入口 `scripts/release.mjs`：一条命令完成提交 → 打 tag → 推 tag → 发三平台发行版；令牌存用户级目录（`~/.workbuddy/credentials/fpk-release/tokens.json`，项目内不可能被 git 收进去）；自动提交带安全护栏，工作区里「文件被删除」的项不会被顺手提交 |

| 未发布 | 2026-12-09 | 发行版自动发布：新增 `scripts/publish-release.mjs` 与 `.github/workflows/publish-release.yml`，推 tag 后由 CI 把 fpk 与插件 zip 发到 GitHub / Gitee / GitCode 三平台「发行版」并挂附件（幂等，不覆盖同名附件） |

| 未发布 | 2026-12-09 | 产物落点统一：最终打包产物（fpk / 插件分发 zip / 镜像归档）只落 `releases/`，其余目录不留最终包；构建脚本改为「移动归档 + 清理原处残骸」，落点校验覆盖 zip/tar |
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