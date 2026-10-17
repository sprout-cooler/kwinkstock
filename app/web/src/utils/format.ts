import type { Asset, AssetKind } from '@/api/types'

export const KIND_LABEL: Record<AssetKind, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  doc: '文档',
  font: '字体',
  psd: 'PSD',
  lut: 'LUT',
  other: '其他',
}

export const KIND_ICON: Record<AssetKind, string> = {
  image: '🖼',
  video: '🎬',
  audio: '🎵',
  doc: '📄',
  font: '🔤',
  psd: '🎨',
  lut: '🌈',
  other: '📦',
}

export function formatBytes(n?: number | null): string {
  if (!n && n !== 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

export function formatDuration(ms?: number | null): string {
  if (!ms || ms < 0) return '—'
  const total = Math.round(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (x: number) => String(x).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export function formatDurationShort(ms?: number | null): string {
  if (!ms || ms < 0) return ''
  const total = Math.round(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatDate(iso?: string | null, withTime = true): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '—'
  const p = (x: number) => String(x).padStart(2, '0')
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  return withTime ? `${base} ${p(d.getHours())}:${p(d.getMinutes())}` : base
}

export function formatBitrate(bps?: number | null): string {
  if (!bps) return '—'
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`
  return `${Math.round(bps / 1000)} Kbps`
}

export function isVisual(a: Asset) {
  return a.kind === 'image' || a.kind === 'video' || a.kind === 'psd'
}

export function isPlayable(a: Asset) {
  return a.kind === 'video' || a.kind === 'audio'
}

export function titleOf(a: Asset) {
  return a.ext ? `${a.name}.${a.ext}` : a.name
}
