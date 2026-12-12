import { describe, expect, it } from 'vitest'
import type { ProbeInfo } from '@shared/types'
import { buildFfmpegArgs, fpsFilter, scaleFilter, shiftIso } from '@core/ffmpegArgs'
import { estimateSize } from '@shared/estimate'
import { outputExtension } from '@core/paths'

const probe = (p: Partial<ProbeInfo> = {}): ProbeInfo => ({
  durationSec: 300, width: 3840, height: 2160, fps: 59.94, videoCodec: 'hevc', pixFmt: 'yuv420p10le', bitDepth: 10,
  bitrate: 60e6, videoBitrate: 59e6, audioCodec: 'aac', audioChannels: 2, rotation: 0,
  creationTime: '2022-08-01T10:00:00.000000Z', hdr: false, colorPrimaries: 'bt709', colorTransfer: 'bt709', colorSpace: 'bt709',
  formatName: 'mov,mp4', tags: { creation_time: '2022-08-01T10:00:00.000000Z', 'com.apple.quicktime.location.ISO6709': '+52.37+004.89/' }, ...p
})

describe('ffmpeg arguments', () => {
  it('scales by the short side and never upscales', () => {
    expect(scaleFilter(probe(), 1080)).toBe('scale=-2:1080')
    expect(scaleFilter(probe({ width: 2160, height: 3840 }), 1080)).toBe('scale=1080:-2')
    expect(scaleFilter(probe({ width: 1280, height: 720 }), 1080)).toBeNull()
    expect(scaleFilter(probe(), null)).toBeNull()
  })
  it('only lowers frame rate', () => {
    expect(fpsFilter(probe(), 30)).toBe('fps=30')
    expect(fpsFilter(probe({ fps: 30 }), 30)).toBeNull()
    expect(fpsFilter(probe({ fps: 29.97 }), 30)).toBeNull()
  })
  it('shifts creation time by the trim start', () => {
    expect(shiftIso('2022-08-01T10:00:00.000000Z', 61.5)).toBe('2022-08-01T10:01:01.500Z')
  })
  it('builds a trimmed HEVC re-encode that keeps metadata', () => {
    const c = buildFfmpegArgs({
      input: 'in.mov', output: 'out.mov', probe: probe(), encoder: 'hevc_nvenc', hwDecode: true,
      plan: { trim: { startSec: 60, endSec: 120 }, reencode: { shortSide: 1080, fps: 30, quality: { mode: 'preset', preset: 'balanced' } } }
    })
    const a = c.args.join(' ')
    expect(c.outDurationSec).toBe(60)
    expect(a).toContain('-hwaccel auto')
    expect(a).toContain('-ss 60.000 -i in.mov -t 60.000')
    expect(a).toContain('-vf scale=-2:1080,fps=30,format=p010le')
    expect(a).toContain('-c:v hevc_nvenc')
    expect(a).toContain('-profile:v main10')
    expect(a).toContain('-tag:v hvc1')
    expect(a).toContain('-map_metadata 0')
    expect(a).toContain('location=+52.37+004.89/')
    expect(a).toContain('creation_time=2022-08-01T10:01:00.000Z')
    expect(a).toContain('-c:a copy')
    expect(a).toContain('+faststart+use_metadata_tags')
  })
  it('uses stream copy for trim-only plans', () => {
    const c = buildFfmpegArgs({ input: 'a.mp4', output: 'b.mp4', probe: probe(), encoder: 'libx265', plan: { trim: { startSec: 5, endSec: 10 }, reencode: null } })
    expect(c.encoderLabel).toBe('copy')
    expect(c.args).toContain('copy')
    expect(c.args).not.toContain('-hwaccel')
  })
  it('handles video without audio, and re-encodes odd audio for mp4', () => {
    const plan = { trim: null, reencode: { shortSide: null, fps: null, quality: { mode: 'bitrate' as const, kbps: 4000 } } }
    const silent = buildFfmpegArgs({ input: 'a.avi', output: 'a.mp4', probe: probe({ audioCodec: null, bitDepth: 8 }), encoder: 'libx264', plan }).args.join(' ')
    expect(silent).not.toContain('0:s:a')
    expect(silent).toContain('-b:v 4000k')
    expect(silent).toContain('format=yuv420p')
    const pcm = buildFfmpegArgs({ input: 'a.avi', output: 'a.mp4', probe: probe({ audioCodec: 'pcm_s16le' }), encoder: 'libx264', plan }).args.join(' ')
    expect(pcm).toContain('-c:a aac')
  })
  it('picks output containers', () => {
    expect(outputExtension('x/a.MOV', true)).toBe('.MOV')
    expect(outputExtension('x/a.avi', true)).toBe('.mp4')
    expect(outputExtension('x/a.avi', false)).toBe('.avi')
  })
  it('estimates sizes', () => {
    expect(estimateSize(probe(), { trim: { startSec: 0, endSec: 150 }, reencode: null }, 1000)).toBe(500)
    expect(estimateSize(probe(), { trim: null, reencode: { shortSide: null, fps: null, quality: { mode: 'preset', preset: 'small' } } }, 1000)).toBeNull()
  })
})
