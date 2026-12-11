import type { Api, ProbeInfo, VideoEntry } from '@shared/types'

declare global {
  interface Window {
    api: Api
  }
}

export const api = (): Api => window.api

export function fmtBytes(n: number | undefined | null): string {
  if (n == null || !Number.isFinite(n)) return '–'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(i >= 3 ? 2 : i === 0 ? 0 : 1)} ${u[i]}`
}

export function fmtDur(sec: number | undefined | null, withMs = false): string {
  if (sec == null || !Number.isFinite(sec)) return '–'
  const neg = sec < 0
  sec = Math.abs(sec)
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const ss = withMs ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0')
  return `${neg ? '-' : ''}${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${ss}`
}

/** Parses "1:23", "1:02:03", "83" or "83.5" into seconds. */
export function parseDur(s: string): number | null {
  const parts = s.trim().split(':').map(Number)
  if (!parts.length || parts.some((p) => !Number.isFinite(p))) return null
  return parts.reduce((acc, p) => acc * 60 + p, 0)
}

export function fmtBitrate(bps: number | undefined | null): string {
  if (!bps) return '–'
  return bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} Mbps` : `${Math.round(bps / 1000)} kbps`
}

export function resLabel(p?: ProbeInfo): string {
  if (!p) return '–'
  const short = Math.min(p.width, p.height)
  const name = short >= 2000 ? '4K' : `${short}p`
  return `${name} ${Math.round(p.fps)}fps`
}

/**
 * Bits per pixel per frame. Phone 4K60 HEVC is ~0.05–0.1; H.264 usually 0.1–0.2.
 * High values on low-detail footage are the "bad quality but huge file" cases.
 */
export function bpp(p?: ProbeInfo): number | null {
  if (!p || !p.videoBitrate || !p.width || !p.height || !p.fps) return null
  return p.videoBitrate / (p.width * p.height * p.fps)
}

export function fileName(rel: string): string {
  return rel.split('/').pop() ?? rel
}

export function folderName(rel: string): string {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}

export type Status = 'todo' | 'keep' | 'delete' | 'process' | 'running' | 'ready' | 'failed' | 'deleted' | 'replaced'

export function statusOf(e: VideoEntry): Status {
  if (e.job) {
    if (e.job.status === 'done') return e.job.outcome === 'deleted' ? 'deleted' : 'replaced'
    return e.job.status
  }
  if (e.verdict === 'none') return 'todo'
  return e.verdict
}

export const STATUS_LABEL: Record<Status, string> = {
  todo: 'To review',
  keep: 'Keep',
  delete: 'Delete',
  process: 'Optimize',
  running: 'Processing',
  ready: 'Ready to compare',
  failed: 'Failed',
  deleted: 'Deleted',
  replaced: 'Optimized'
}
