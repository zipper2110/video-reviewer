import type { Plan, ProbeInfo } from './types'

/** Rough output size estimate in bytes, or null when it can't be guessed (quality presets). */
export function estimateSize(probe: ProbeInfo, plan: Plan, fileSize: number): number | null {
  const dur = probe.durationSec || 0
  if (!dur) return null
  const outDur = plan.trim ? Math.max(0, Math.min(plan.trim.endSec, dur) - plan.trim.startSec) : dur
  if (!plan.reencode) return Math.round((fileSize * outDur) / dur)
  if (plan.reencode.quality.mode === 'bitrate') {
    const audio = probe.audioCodec ? 192_000 : 0
    return Math.round(((plan.reencode.quality.kbps * 1000 + audio) * outDur) / 8)
  }
  return null
}
