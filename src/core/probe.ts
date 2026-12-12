import type { ProbeInfo } from '@shared/types'
import { run } from './tools'

function parseRate(r: string | undefined): number {
  if (!r) return 0
  const [n, d] = r.split('/').map(Number)
  if (!d) return n || 0
  return n / d
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function parseProbe(json: any): ProbeInfo {
  const streams: any[] = json.streams ?? []
  const format = json.format ?? {}
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  if (!v) throw new Error('No video stream found')
  const a = streams.find((s) => s.codec_type === 'audio')

  let rotation = 0
  for (const sd of v.side_data_list ?? []) {
    if (typeof sd.rotation === 'number') rotation = sd.rotation
  }
  if (!rotation && v.tags?.rotate) rotation = Number(v.tags.rotate) || 0
  rotation = ((Math.round(rotation) % 360) + 360) % 360

  const rawW = Number(v.width) || 0
  const rawH = Number(v.height) || 0
  const swap = rotation === 90 || rotation === 270
  const durationSec = Number(format.duration) || Number(v.duration) || 0
  const bitrate = Number(format.bit_rate) || 0
  const videoBitrate =
    Number(v.bit_rate) ||
    (a?.bit_rate && bitrate ? Math.max(0, bitrate - Number(a.bit_rate)) : bitrate)

  let fps = parseRate(v.avg_frame_rate)
  if (!fps || fps > 1000) fps = parseRate(v.r_frame_rate)

  const pixFmt: string = v.pix_fmt ?? ''
  const bitDepth = Number(v.bits_per_raw_sample) || (/1[02]le|p010|p012/.test(pixFmt) ? 10 : 8)

  const tags: Record<string, string> = {}
  for (const [k, val] of Object.entries(format.tags ?? {})) tags[k] = String(val)

  const transfer: string | null = v.color_transfer ?? null
  return {
    durationSec,
    width: swap ? rawH : rawW,
    height: swap ? rawW : rawH,
    fps: Math.round(fps * 1000) / 1000,
    videoCodec: v.codec_name ?? 'unknown',
    pixFmt,
    bitDepth,
    bitrate,
    videoBitrate,
    audioCodec: a?.codec_name ?? null,
    audioCodecs: streams.filter((s) => s.codec_type === 'audio').map((s) => String(s.codec_name)),
    audioChannels: a?.channels ?? null,
    rotation,
    creationTime: tags['creation_time'] ?? tags['com.apple.quicktime.creationdate'] ?? null,
    hdr: transfer === 'smpte2084' || transfer === 'arib-std-b67',
    colorPrimaries: v.color_primaries ?? null,
    colorTransfer: transfer,
    colorSpace: v.color_space ?? null,
    formatName: format.format_name ?? '',
    tags
  }
}

export async function probeFile(ffprobe: string, file: string): Promise<ProbeInfo> {
  const r = await run(
    ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { timeoutMs: 60000 }
  )
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').slice(-3).join(' ') || 'ffprobe failed')
  return parseProbe(JSON.parse(r.stdout))
}

/**
 * Time of the last keyframe at or before `t`. A stream-copy cut can only start on a keyframe,
 * so this is where a trim-only output really begins.
 */
export async function keyframeAtOrBefore(ffprobe: string, file: string, t: number): Promise<number> {
  if (t <= 0) return 0
  const from = Math.max(0, t - 20)
  const r = await run(
    ffprobe,
    ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey', '-read_intervals', `${from}%${t + 0.001}`, '-show_entries', 'frame=pts_time,best_effort_timestamp_time', '-of', 'csv=p=0', file],
    { timeoutMs: 60000 }
  )
  if (r.code !== 0) return t
  let best = -1
  for (const line of r.stdout.split(/\r?\n/)) {
    for (const v of line.split(',')) {
      const n = parseFloat(v)
      if (Number.isFinite(n) && n <= t + 0.001 && n > best) best = n
    }
  }
  return best >= 0 ? best : t
}
