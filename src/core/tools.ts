import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { EncoderId, ToolsInfo } from '@shared/types'

const exe = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name)

export interface ToolPaths {
  ffmpeg: string
  ffprobe: string
}

/** Run a command and collect its output. Never throws; returns the exit code. */
export function run(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let child
    try {
      child = spawn(cmd, args, { windowsHide: true, env: opts.env ? { ...process.env, ...opts.env } : undefined })
    } catch (e) {
      resolve({ code: -1, stdout, stderr: String(e) })
      return
    }
    const timer = opts.timeoutMs ? setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs) : null
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', (e) => {
      if (timer) clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: stderr + String(e) })
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr })
    })
  })
}

function findOnPath(name: string): string | null {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const d of dirs) {
    const p = path.join(d, exe(name))
    try {
      if (fs.statSync(p).isFile()) return p
    } catch {
      /* not here */
    }
  }
  return null
}

/**
 * Where to find ffmpeg, in order: the folder set in Settings, the copy bundled with the
 * app, then PATH.
 */
export function locateTools(customDir: string, bundledDir: string | null): ToolPaths | null {
  const candidates: string[] = []
  if (customDir) candidates.push(customDir)
  if (bundledDir) candidates.push(bundledDir)
  for (const dir of candidates) {
    const ffmpeg = path.join(dir, exe('ffmpeg'))
    const ffprobe = path.join(dir, exe('ffprobe'))
    if (fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)) return { ffmpeg, ffprobe }
  }
  const ffmpeg = findOnPath('ffmpeg')
  const ffprobe = findOnPath('ffprobe')
  if (ffmpeg && ffprobe) return { ffmpeg, ffprobe }
  return null
}

/** Preference order when the encoder is set to "auto": hardware HEVC first, then software. */
export const ENCODER_PREFERENCE: EncoderId[] = [
  'hevc_nvenc',
  'hevc_qsv',
  'hevc_amf',
  'libx265',
  'h264_nvenc',
  'h264_qsv',
  'h264_amf',
  'libx264'
]

/**
 * An encoder listed by `ffmpeg -encoders` may still not work (no GPU, old driver), so each
 * one is tried on a tiny synthetic clip.
 */
export async function detectEncoders(ffmpeg: string): Promise<EncoderId[]> {
  const list = await run(ffmpeg, ['-hide_banner', '-encoders'], { timeoutMs: 15000 })
  const listed = ENCODER_PREFERENCE.filter((e) => new RegExp(`\\s${e}\\s`).test(list.stdout))
  const results = await Promise.all(
    listed.map(async (enc) => {
      const r = await run(
        ffmpeg,
        [
          '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=0.5',
          '-pix_fmt', enc.endsWith('_qsv') || enc.endsWith('_amf') ? 'nv12' : 'yuv420p',
          '-c:v', enc, '-f', 'null', '-'
        ],
        { timeoutMs: 20000 }
      )
      return r.code === 0 ? enc : null
    })
  )
  return results.filter((e): e is EncoderId => e !== null)
}

export async function getToolsInfo(
  customDir: string,
  bundledDir: string | null,
  preferred: EncoderId | 'auto'
): Promise<{ info: ToolsInfo; paths: ToolPaths | null }> {
  const paths = locateTools(customDir, bundledDir)
  if (!paths) {
    return {
      paths: null,
      info: {
        ffmpeg: null,
        ffprobe: null,
        version: null,
        encoders: [],
        chosenEncoder: null,
        error: 'ffmpeg and ffprobe were not found. Set their folder in Settings.'
      }
    }
  }
  const v = await run(paths.ffmpeg, ['-hide_banner', '-version'], { timeoutMs: 10000 })
  const version = v.stdout.split('\n')[0]?.trim() || null
  const encoders = await detectEncoders(paths.ffmpeg)
  const chosenEncoder =
    preferred !== 'auto' && encoders.includes(preferred)
      ? preferred
      : (ENCODER_PREFERENCE.find((e) => encoders.includes(e)) ?? null)
  return {
    paths,
    info: { ffmpeg: paths.ffmpeg, ffprobe: paths.ffprobe, version, encoders, chosenEncoder }
  }
}
