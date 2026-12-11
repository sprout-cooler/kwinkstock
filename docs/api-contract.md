# kwinkstock API 契约(v1)

> **这是后端、前端、采集插件三条开发线的唯一共同依据。任何一方都不得单方面改动本文件的字段名与语义;确需变更须三方同步。**

## 通用约定

- 所有业务接口挂在 `/api` 前缀下;网关前缀由 `GATEWAY_PREFIX`(默认 `/app/kwinkstock`)决定,后端内部路由注册在 `/api` 上,网关会自动把 `/app/kwinkstock/api/*` 转发过来。
- 身份:后端从请求头 `X-Trim-Userid` / `X-Trim-Isadmin` / `X-Trim-Username` 读取(网关透传)。个人版单用户,仅在日志里记录,不建账号体系。
- 统一响应包络:
  - 成功:`{ "ok": true, "data": ... }`
  - 失败:`{ "ok": false, "error": { "code": "BAD_REQUEST", "message": "..." } }`
  - HTTP 状态码仍按语义给(400/401/403/404/409/500)。
- 时间字段一律 **ISO 8601 UTC 字符串**(`2026-10-17T08:00:00.000Z`)。
- ID 一律 **ULID 26 位字符串**。
- 列表接口统一用 `limit`(默认 48,最大 200)+ `cursor`(不透明字符串,内部编码 offset),响应 `{ items, nextCursor }`。

## 素材对象 Asset

```jsonc
{
  "id": "01JCX...",
  "kind": "image|video|audio|doc|font|psd|lut|other",
  "name": "IMG_0042",            // 不含扩展名
  "ext": "jpg",
  "size": 4821330,               // 字节
  "width": 6000, "height": 4000,
  "durationMs": 0,               // 音视频才有,否则 0
  "sha256": "…",
  "path": "2026/10/IMG_0042.jpg",// 相对库根,POSIX 分隔符
  "thumbStatus": "none|pending|done|failed",
  "hasProxy": false,             // 是否已有转码代理
  "exif": { "camera": "...", "shotAt": "2026-10-01T…", "focalLength": "35mm", "iso": 400, "gps": null },
  "meta": { "videoCodec": "h264", "audioCodec": "aac", "bitrate": 24000000, "container": "mp4" },
  "rating": 0,                   // 0-5
  "status": "inbox",             // 自定义状态 key
  "note": "",                    // 备注(进 FTS)
  "sourceUrl": null,
  "tags": [ { "id": "...", "name": "风景", "color": "#4f8cff" } ],
  "versionCount": 1,
  "deleted": false,
  "importedAt": "2026-10-17T08:00:00.000Z",
  "updatedAt": "2026-10-17T08:00:00.000Z"
}
```

**路径安全铁律**:任何来自请求体的 `path` 字段,必须 `path.posix.normalize()` 后校验不以 `..` 开头、不含 `..` 段、解析后仍在库根目录内,否则 400。

## 接口清单

### 系统
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | `{ version, uptimeSec, db: "ok", fts5: true|false, ffmpeg: true|false, libraryRoot, libraryReady }` |
| GET | `/api/update-check` | 检查更新（服务端代理 Gitee `releases/latest`，前端不直连外网）。成功 `{ ok:true, current, latest, hasUpdate, releaseUrl, notes, publishedAt }`；取不到更新源仍返回 **HTTP 200** + `{ ok:false, current, reason: "network"|"no-release"|"config"|"empty", message, releaseUrl }`，前端据此降级为「请到应用中心更新」 |
| GET | `/api/settings` | `{ statuses: string[], statusesMeta: {key,label,color}[], scanIntervalMin, transcode: {enabled,maxHeight,crf}, proxyMaxGb, thumbQuality }` |
| PATCH | `/api/settings` | 局部更新上面字段,返回同 GET |

`statuses` 是用户自定义状态集合,内置 `inbox`(待整理)/`picked`(精选)/`delivered`(已交付),可在设置里增删改色。

### 素材
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/assets` | 查询见下,返回 `{ items: Asset[], nextCursor }` |
| GET | `/api/assets/:id` | 单个素材 |
| PATCH | `/api/assets/:id` | body 可含 `{ rating?, status?, name?, note? }`,返回 Asset |
| DELETE | `/api/assets/:id` | **软删**(进回收站),返回 `{ id }` |
| POST | `/api/assets/restore` | body `{ ids: string[] }`,从回收站还原 |
| POST | `/api/assets/batch` | body `{ ids, op: "tag"|"untag"|"rating"|"status"|"delete"|"restore", tagIds?, rating?, status?, all?: boolean, filter?: 同列表筛选 }`,`all+filter` 表示对当前筛选结果全量操作;返回 `{ affected }` |
| GET | `/api/assets/:id/thumb?v=320\|1280` | 返回 webp 二进制;未生成返回 404,`processing` 时前端轮询 |
| GET | `/api/assets/:id/stream?proxy=0\|1` | 视频/音频流,支持 HTTP Range;`proxy=1` 优先走转码代理,代理未就绪时返回 202 + `{ ready: false }` |
| GET | `/api/assets/:id/raw` | 原文件下载/新窗口打开(`Content-Disposition: inline`) |
| POST | `/api/assets/:id/rethumb` | 入队重建缩略图,返回 `{ taskId }` |
| GET | `/api/assets/:id/versions` | `{ items: [{ id, ver, size, note, path, createdAt }] }` |
| POST | `/api/assets/:id/versions` | body `{ path }`(同素材另一文件),登记为新版本并入库扫描 |
| POST | `/api/assets/move` | body `{ ids: string[], toDir: string }`,库内移动(同分区 `fs.rename`,失败降级 copy) |

**列表筛选参数**(`GET /api/assets`):
`kind`, `tag`(逗号分隔,多标签 AND), `excludeTag`, `ratingMin`, `status`, `q`(FTS 全文), `minWidth`, `minHeight`, `minDurationMs`, `maxDurationMs`, `from`(importedAt 下界), `to`, `source`(是否有来源), `trash=1`(回收站), `sort=importedAt|updatedAt|name|rating|size`(默认 `importedAt`), `order=asc|desc`, `limit`, `cursor`。

### 标签
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/tags` | `{ items: [{ id, name, color, count }] }`,count 为未删除素材引用数 |
| POST | `/api/tags` | body `{ name, color }`,重名返回 409 |
| PATCH | `/api/tags/:id` | body `{ name?, color? }` |
| DELETE | `/api/tags/:id` | 删除标签(不删素材) |
| POST | `/api/assets/:id/tags` | body `{ tagIds: string[] }` 追加 |
| DELETE | `/api/assets/:id/tags/:tagId` | 移除单个 |

### 智能文件夹
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/smart-folders` | `{ items: [{ id, name, query, icon, createdAt, count }] }` |
| POST | `/api/smart-folders` | body `{ name, query, icon? }`,`query` 结构与列表筛选参数去掉 limit/cursor |
| PATCH | `/api/smart-folders/:id` | 改名/改条件 |
| DELETE | `/api/smart-folders/:id` | 删除 |

### 入库扫描
| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/scan` | body `{ full?: boolean }`,触发扫描,返回 `{ taskId }` |
| GET | `/api/scan/status` | `{ running, scanned, added, skipped, failed, startedAt, finishedAt, currentPath }` |
| POST | `/api/upload` | multipart,字段名 `files`(可多文件)+ 可选 `tagIds`(逗号分隔)+ `note`,存到 `uploaded/YYYY/MM/`,返回 `{ items: Asset[] }` |

扫描规则(服务端实现要点):目录 mtime 未变则整树跳过;文件先算 sha256 命中则跳过;支持 `includeDirs`/`excludeDirs`(默认排除 `@eaDir`、`#recycle`、`.DS_Store`、以 `_` 或 `.` 开头的目录);库内文件消失 → `deleted=1`。

### 任务中心
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/tasks` | `{ items: [{ id, type: "scan\|thumb\|transcode\|upload", state: "pending\|running\|done\|failed", title, detail, progress(0-100), assetId?, error?, createdAt, updatedAt }], stats }` |
| POST | `/api/tasks/:id/retry` | 失败任务重试 |
| POST | `/api/tasks/clear` | 清掉已结束任务 |

### 采集(插件专用,Token 鉴权)
Token 走 `Authorization: Bearer <token>` 或 `X-Collector-Token` 头。**插件接口不走网关登录态**。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/collector/ping` | `{ app: "kwinkstock", version, ok: true }`,用于插件测连通 |
| GET | `/api/collector/tags` | `{ items: [{ id, name, color }] }`,插件预选标签 |
| POST | `/api/collector/import` | multipart,字段 `files`(多文件)+ `items`(JSON 字符串数组:`[{ filename, url, note, tagIds:[] }]`,与 files **按索引一一对应**)。行为:写入 `collected/YYYY/MM/<sha256前2>/<sha256>.<ext>`,sha256 已存在则跳过该文件并在响应里标记。响应 `{ imported: Asset[], skipped: [{ filename, reason: "duplicate" }], failed: [{ filename, reason }] }` |
| GET | `/api/collector/token` | **走网关登录态**:返回 `{ token, createdAt, lastUsedAt, scopes }`;token 不存在则生成 |
| POST | `/api/collector/token/rotate` | 重新生成(token 立刻失效旧的),返回同上 |
| DELETE | `/api/collector/token` | 吊销 |

## 环境变量(后端)

| 变量 | 默认 | 说明 |
|---|---|---|
| `SOCKET_PATH` | 空 | 非空 → 监听 Unix Socket(fnOS 网关形态);空 → 监听 `PORT`(默认 8787,第三方 NAS / 本地开发) |
| `GATEWAY_PREFIX` | `/app/kwinkstock` | 网关前缀,用于日志与 CORS 判定 |
| `LIBRARY_ROOT` | `/library` | **素材库根目录**(data-share 挂载点),只读扫描 + 写上传/采集 |
| `DATA_DIR` | `/data` | 运行数据根:`DATA_DIR/kwinkstock.db`、`DATA_DIR/thumbs`、`DATA_DIR/proxy`、`DATA_DIR/app.log` |
| `PORT` | `8787` | TCP 形态监听端口 |
| `TRIM_APPDEST` | - | fnOS 注入:网关 socket 目录(容器内为 `/host`) |
| `APP_VERSION` | `1.0.0` | 由 compose 注入 |

## 前端调用约定

- 前端 API 基址:开发态 `import.meta.env.VITE_API_BASE`(默认空 → 走 Vite proxy);生产态同源空串(经网关转发)。
- 网格/灯箱只请求 `thumb?v=320`(网格)与 `thumb?v=1280`(灯箱),缩略图 URL 带 `asset.updatedAt` 作缓存指纹。
- `thumbStatus === 'pending'` 或 thumb 404 → 前端每 1.5s 重试,最多 20 次。
- 流式播放用 `<video src>` / `<audio src>` 直连 `/api/assets/:id/stream?proxy=1`,由浏览器发 Range。