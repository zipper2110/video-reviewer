import type { EncoderId, Plan, ProbeInfo, QualityPreset, QualitySetting } from '@shared/types'

/**
 * Quality values per encoder for each preset. Lower = better quality, bigger file.
 * The scales differ between encoders, so these were picked to land roughly at the same
 * visual quality across encoders ("balanced" is a sensible default for phone footage).
 */
const QUALITY_TABLE: Record<EncoderId, Record<QualityPreset, number>> = {
  libx265: { high: 22, balanced: 25, small: 28 },
  libx264: { high: 20, balanced: 23, small: 26 },
  hevc_nvenc: { high: 24, balanced: 28, small: 32 },
  h264_nvenc: { high: 22, balanced: 26, small: 30 },
  hevc_qsv: { high: 22, balanced: 25, small: 28 },
  h264_qsv: { high: 21, balanced: 24, small: 27 },
  hevc_amf: { high: 22, balanced: 26, small: 30 },
  h264_amf: { high: 21, balanced: 25, small: 29 }
}

export const isHevc = (e: EncoderId) => e.startsWith('hevc') || e === 'libx265'

/** Audio codecs that can be stream-copied into mp4/mov. */
const MP4_SAFE_AUDIO = new Set(['aac', 'mp3', 'alac', 'ac3', 'eac3', 'opus', 'flac'])

export interface BuildInput {
  input: string
  output: string
  probe: ProbeInfo
  plan: Plan
  encoder: EncoderId
  /** Use hardware decoding when available (falls back to software on retry). */
  hwDecode?: boolean
}

export interface BuiltCommand {
  args: string[]
  /** Duration of the output in seconds, for progress. */
  outDurationSec: number
  /** "copy" when nothing is re-encoded. */
  encoderLabel: string
}

function fmtTime(sec: number): string {
  return sec.toFixed(3)
}

function videoEncoderArgs(enc: EncoderId, q: QualitySetting): string[] {
  if (q.mode === 'bitrate') {
    const k = Math.max(100, Math.round(q.kbps))
    const common = ['-b:v', `${k}k`, '-maxrate', `${Math.round(k * 1.5)}k`, '-bufsize', `${k * 2}k`]
    switch (enc) {
      case 'libx265':
        return ['-preset', 'medium', ...common, '-x265-params', 'log-level=error']
      case 'libx264':
        return ['-preset', 'medium', ...common]
      case 'hevc_nvenc':
      case 'h264_nvenc':
        return ['-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', ...common]
      case 'hevc_qsv':
      case 'h264_qsv':
        return ['-preset', 'medium', ...common]
      case 'hevc_amf':
      case 'h264_amf':
        return ['-quality', 'quality', '-rc', 'vbr_peak', ...common]
    }
  }
  const v = String(QUALITY_TABLE[enc][q.preset])
  switch (enc) {
    case 'libx265':
      return ['-preset', 'medium', '-crf', v, '-x265-params', 'log-level=error']
    case 'libx264':
      return ['-preset', 'medium', '-crf', v]
    case 'hevc_nvenc':
    case 'h264_nvenc':
      return ['-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', v, '-b:v', '0']
    case 'hevc_qsv':
    case 'h264_qsv':
      return ['-preset', 'medium', '-global_quality', v]
    case 'hevc_amf':
    case 'h264_amf':
      return ['-quality', 'quality', '-rc', 'cqp', '-qp_i', v, '-qp_p', v, '-qp_b', v]
  }
}

function pixFmt(enc: EncoderId, tenBit: boolean): string {
  const hw = enc.endsWith('_qsv') || enc.endsWith('_amf')
  if (tenBit) return enc === 'libx265' ? 'yuv420p10le' : 'p010le'
  return hw ? 'nv12' : 'yuv420p'
}

/** Builds a scale filter that sets the short side, never upscaling. */
export function scaleFilter(probe: ProbeInfo, shortSide: number | null): string | null {
  if (!shortSide) return null
  const srcShort = Math.min(probe.width, probe.height)
  if (!srcShort || shortSide >= srcShort) return null
  // probe.width/height are display dimensions (after rotation), and ffmpeg auto-rotates
  // before filters, so this orientation check matches what the filter sees.
  return probe.width >= probe.height ? `scale=-2:${shortSide}` : `scale=${shortSide}:-2`
}

export function fpsFilter(probe: ProbeInfo, fps: number | null): string | null {
  if (!fps || !probe.fps || fps >= probe.fps - 0.5) return null
  return `fps=${fps}`
}

/** Shift an ISO timestamp by some seconds (used so a trimmed clip keeps an accurate date). */
export function shiftIso(iso: string, sec: number): string | null {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  return new Date(t + Math.round(sec * 1000)).toISOString()
}

function isMp4Family(path: string): boolean {
  return /\.(mp4|m4v|mov)$/i.test(path)
}

export function buildFfmpegArgs(b: BuildInput): BuiltCommand {
  const { probe, plan } = b
  const trim = plan.trim
  const start = trim ? Math.max(0, trim.startSec) : 0
  const end = trim ? Math.min(trim.endSec, probe.durationSec || trim.endSec) : probe.durationSec
  const outDurationSec = Math.max(0, end - start)
  const mp4 = isMp4Family(b.output)

  const args: string[] = ['-hide_banner', '-y', '-nostdin', '-progress', 'pipe:1', '-nostats', '-loglevel', 'error']
  if (plan.reencode && b.hwDecode) args.push('-hwaccel', 'auto')
  if (trim && start > 0) args.push('-ss', fmtTime(start))
  args.push('-i', b.input)
  if (trim) args.push('-t', fmtTime(outDurationSec))

  // Main video plus all audio tracks. Other data tracks (GoPro telemetry, Apple timed
  // metadata) are dropped because most of them can't be carried over by ffmpeg anyway.
  args.push('-map', '0:v:0', '-map', '0:a?')

  // Metadata: container tags (creation_time, location, make/model...) and audio language.
  args.push('-map_metadata', '0')
  if (probe.audioCodec) args.push('-map_metadata:s:a', '0:s:a')
  const loc = probe.tags['location'] ?? probe.tags['com.apple.quicktime.location.ISO6709']
  if (loc && mp4) args.push('-metadata', `location=${loc}`)
  if (probe.creationTime && start > 0) {
    const shifted = shiftIso(probe.creationTime, start)
    if (shifted) args.push('-metadata', `creation_time=${shifted}`)
  }

  let encoderLabel = 'copy'
  if (!plan.reencode) {
    args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero')
  } else {
    const enc = b.encoder
    encoderLabel = enc
    const scale = scaleFilter(probe, plan.reencode.shortSide)
    // 4:2:0 encoders need even dimensions; odd-sized sources (some screen recordings) get one pixel cropped.
    const evenFix = !scale && (probe.width % 2 || probe.height % 2) ? 'crop=trunc(iw/2)*2:trunc(ih/2)*2' : null
    const filters = [scale ?? evenFix, fpsFilter(probe, plan.reencode.fps)].filter((f): f is string => !!f)
    // HEVC keeps 10-bit sources (and HDR) as they are; H.264 output is always 8-bit.
    const tenBit = isHevc(enc) && probe.bitDepth >= 10
    filters.push(`format=${pixFmt(enc, tenBit)}`)
    args.push('-vf', filters.join(','))
    args.push('-c:v', enc, ...videoEncoderArgs(enc, plan.reencode.quality))
    if (tenBit && enc.endsWith('_nvenc')) args.push('-profile:v', 'main10')
    if (isHevc(enc) && mp4) args.push('-tag:v', 'hvc1')
    if (probe.colorPrimaries) args.push('-color_primaries', probe.colorPrimaries)
    if (probe.colorTransfer) args.push('-color_trc', probe.colorTransfer)
    if (probe.colorSpace) args.push('-colorspace', probe.colorSpace)

    const audioCodecs = probe.audioCodecs ?? (probe.audioCodec ? [probe.audioCodec] : [])
    if (!audioCodecs.length) {
      // no audio
    } else if (!mp4 || audioCodecs.every((c) => MP4_SAFE_AUDIO.has(c))) {
      args.push('-c:a', 'copy')
    } else {
      args.push('-c:a', 'aac', '-b:a', '192k')
    }
  }

  if (mp4) {
    // faststart: playable while loading. use_metadata_tags keeps Apple-specific keys
    // (com.apple.quicktime.*) in .mov files.
    args.push('-movflags', /\.mov$/i.test(b.output) ? '+faststart+use_metadata_tags' : '+faststart')
  }
  args.push(b.output)
  return { args, outDurationSec, encoderLabel }
}

export { estimateSize } from '@shared/estimate'
