// 与 docs/api-contract.md v1 严格对齐,字段名不得偏离。

export type AssetKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'doc'
  | 'font'
  | 'psd'
  | 'lut'
  | 'other'

export type ThumbStatus = 'none' | 'pending' | 'done' | 'failed'

export interface TagBrief {
  id: string
  name: string
  color: string
}

export interface Tag extends TagBrief {
  count: number
}

export interface AssetExif {
  camera?: string | null
  shotAt?: string | null
  focalLength?: string | null
  iso?: number | null
  gps?: unknown
}

export interface AssetMeta {
  videoCodec?: string | null
  audioCodec?: string | null
  bitrate?: number | null
  container?: string | null
  sampleRate?: number | null
  channels?: number | null
  fontFamily?: string | null
  pageCount?: number | null
  [k: string]: unknown
}

export interface Asset {
  id: string
  kind: AssetKind
  name: string
  ext: string
  size: number
  width: number
  height: number
  durationMs: number
  sha256: string
  path: string
  thumbStatus: ThumbStatus
  hasProxy: boolean
  exif: AssetExif | null
  meta: AssetMeta | null
  rating: number
  status: string
  note: string
  sourceUrl: string | null
  tags: TagBrief[]
  versionCount: number
  deleted: boolean
  importedAt: string
  updatedAt: string
}

export interface AssetListQuery {
  kind?: AssetKind | ''
  tag?: string[] // 逗号分隔,多标签 AND
  excludeTag?: string[]
  ratingMin?: number
  status?: string
  q?: string
  minWidth?: number
  minHeight?: number
  minDurationMs?: number
  maxDurationMs?: number
  from?: string
  to?: string
  source?: boolean
  trash?: boolean
  sort?: 'importedAt' | 'updatedAt' | 'name' | 'rating' | 'size'
  order?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

/** 智能文件夹 query:与列表筛选参数一致,但去掉 limit/cursor */
export type SmartQuery = Omit<AssetListQuery, 'limit' | 'cursor'>

export interface Page<T> {
  items: T[]
  nextCursor: string | null
}

export interface AssetVersion {
  id: string
  ver: number
  size: number
  note: string
  path: string
  createdAt: string
}

export interface StatusMeta {
  key: string
  label: string
  color: string
}

export interface Settings {
  statuses: string[]
  statusesMeta: StatusMeta[]
  scanIntervalMin: number
  transcode: { enabled: boolean; maxHeight: number; crf: number }
  proxyMaxGb: number
  thumbQuality: number
}

export interface HealthInfo {
  version: string
  uptimeSec: number
  db: string
  fts5: boolean
  ffmpeg: boolean
  libraryRoot: string
  libraryReady: boolean
}

export type TaskType = 'scan' | 'thumb' | 'transcode' | 'upload'
export type TaskState = 'pending' | 'running' | 'done' | 'failed'

export interface TaskItem {
  id: string
  type: TaskType
  state: TaskState
  title: string
  detail: string
  progress: number
  assetId?: string | null
  error?: string | null
  createdAt: string
  updatedAt: string
}

export interface TaskStats {
  total?: number
  pending?: number
  running?: number
  done?: number
  failed?: number
  [k: string]: unknown
}

export interface TaskPage {
  items: TaskItem[]
  stats: TaskStats
}

export interface ScanStatus {
  running: boolean
  scanned: number
  added: number
  skipped: number
  failed: number
  startedAt: string | null
  finishedAt: string | null
  currentPath: string | null
}

export interface SmartFolder {
  id: string
  name: string
  query: SmartQuery
  icon: string
  createdAt: string
  count: number
}

export interface CollectorToken {
  token: string
  createdAt: string
  lastUsedAt: string | null
  scopes: string[]
}

export interface CollectorImportResult {
  imported: Asset[]
  skipped: { filename: string; reason: string }[]
  failed: { filename: string; reason: string }[]
}
