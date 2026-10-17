/**
 * 设置存取（settings 表，key/value JSON）。
 * 契约 `/api/settings` 字段：
 *   statuses, statusesMeta, scanIntervalMin, transcode:{enabled,maxHeight,crf},
 *   proxyMaxGb, thumbQuality
 */
import { getSqlite } from '../db/index.js';

export interface StatusMeta {
  key: string;
  label: string;
  color: string;
}

export interface TranscodeSettings {
  enabled: boolean;
  maxHeight: number;
  crf: number;
}

export interface AppSettings {
  statuses: string[];
  statusesMeta: StatusMeta[];
  scanIntervalMin: number;
  transcode: TranscodeSettings;
  proxyMaxGb: number;
  thumbQuality: number;
}

export const KEY_SETTINGS = 'app.settings';

export const DEFAULT_STATUSES: StatusMeta[] = [
  { key: 'inbox', label: '待整理', color: '#8a8f98' },
  { key: 'picked', label: '精选', color: '#f5a524' },
  { key: 'delivered', label: '已交付', color: '#22c55e' },
];

export const DEFAULT_SETTINGS: AppSettings = {
  statuses: DEFAULT_STATUSES.map((s) => s.key),
  statusesMeta: DEFAULT_STATUSES.map((s) => ({ ...s })),
  scanIntervalMin: 10,
  transcode: { enabled: true, maxHeight: 1080, crf: 23 },
  proxyMaxGb: 20,
  thumbQuality: 80,
};

function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === null || patch === undefined) return base;
  if (Array.isArray(base) || typeof base !== 'object') return patch as T;
  if (typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === undefined) continue;
    const b = (base as Record<string, unknown>)[k];
    out[k] =
      b !== undefined && b !== null && typeof b === 'object' && !Array.isArray(b)
        ? deepMerge(b, v)
        : v;
  }
  return out as T;
}

function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampNum(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

/** 归一化 + 校验，保证 statuses 与 statusesMeta 一致 */
export function normalizeSettings(input: Partial<AppSettings> | null | undefined): AppSettings {
  const merged = deepMerge(structuredClone(DEFAULT_SETTINGS), input ?? {});

  let meta: StatusMeta[] =
    Array.isArray(merged.statusesMeta) && merged.statusesMeta.length > 0
      ? merged.statusesMeta
      : DEFAULT_STATUSES.map((s) => ({ ...s }));

  const seen = new Set<string>();
  meta = meta
    .filter((s) => s && typeof s.key === 'string' && s.key.trim() !== '')
    .map((s) => ({
      key: s.key.trim(),
      label: typeof s.label === 'string' && s.label.trim() ? s.label.trim() : s.key.trim(),
      color:
        typeof s.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(s.color) ? s.color : '#4f8cff',
    }))
    .filter((s) => {
      if (seen.has(s.key)) return false;
      seen.add(s.key);
      return true;
    });

  // 只传了 statuses（字符串数组）时补齐 meta
  if (Array.isArray(merged.statuses) && merged.statuses.length > 0) {
    const prev = new Map(meta.map((m) => [m.key, m]));
    const fromList = merged.statuses
      .filter((k): k is string => typeof k === 'string' && k.trim() !== '')
      .map((k) => prev.get(k.trim()) ?? { key: k.trim(), label: k.trim(), color: '#4f8cff' });
    const nextSeen = new Set<string>();
    meta = fromList.filter((m) => {
      if (nextSeen.has(m.key)) return false;
      nextSeen.add(m.key);
      return true;
    });
  }

  return {
    statuses: meta.map((m) => m.key),
    statusesMeta: meta,
    scanIntervalMin: clampInt(merged.scanIntervalMin, 0, 60 * 24, DEFAULT_SETTINGS.scanIntervalMin),
    transcode: {
      enabled: Boolean(merged.transcode?.enabled),
      maxHeight: clampInt(merged.transcode?.maxHeight, 240, 4320, DEFAULT_SETTINGS.transcode.maxHeight),
      crf: clampInt(merged.transcode?.crf, 0, 51, DEFAULT_SETTINGS.transcode.crf),
    },
    proxyMaxGb: clampNum(merged.proxyMaxGb, 0.1, 1000, DEFAULT_SETTINGS.proxyMaxGb),
    thumbQuality: clampInt(merged.thumbQuality, 40, 100, DEFAULT_SETTINGS.thumbQuality),
  };
}

/** 读原始存储值（无则返回 null） */
function readRaw(key: string): string | null {
  const r = getSqlite().prepare(`SELECT valueJson FROM settings WHERE key = ?`).get(key) as
    | { valueJson: string }
    | undefined;
  return r?.valueJson ?? null;
}

function writeRaw(key: string, value: unknown): void {
  getSqlite()
    .prepare(
      `INSERT INTO settings (key, valueJson, updatedAt) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET valueJson = excluded.valueJson, updatedAt = excluded.updatedAt`,
    )
    .run(key, JSON.stringify(value), new Date().toISOString());
}

/** 读取设置（未初始化则落库默认值） */
export function loadSettings(): AppSettings {
  const raw = readRaw(KEY_SETTINGS);
  if (raw === null) {
    const dflt = structuredClone(DEFAULT_SETTINGS);
    writeRaw(KEY_SETTINGS, dflt);
    return dflt;
  }
  try {
    return normalizeSettings(JSON.parse(raw) as Partial<AppSettings>);
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

/** 写入设置（整体覆盖） */
export function writeSettings(next: AppSettings): AppSettings {
  const normalized = normalizeSettings(next);
  writeRaw(KEY_SETTINGS, normalized);
  return normalized;
}

/** 局部更新 */
export function patchSettings(patch: Partial<AppSettings>): AppSettings {
  return writeSettings(deepMerge(loadSettings(), patch));
}

export function isKnownStatus(key: string, s: AppSettings = loadSettings()): boolean {
  return s.statuses.includes(key);
}

export function statusLabel(key: string, s: AppSettings = loadSettings()): string {
  return s.statusesMeta.find((m) => m.key === key)?.label ?? key;
}

/** 通用 key-value 读取（目录 mtime 缓存等） */
export function getMeta<T>(key: string, dflt: T): T {
  const raw = readRaw(key);
  if (raw === null) return dflt;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return dflt;
  }
}

export function setMeta(key: string, value: unknown): void {
  writeRaw(key, value);
}
