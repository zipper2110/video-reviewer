import { spawn, type ChildProcess } from 'node:child_process'

export interface RunProgress {
  /** 0..1 */
  fraction: number
  speed: number | null
}

export interface FfmpegRun {
  promise: Promise<void>
  cancel(): void
}

export class FfmpegError extends Error {
  constructor(
    message: string,
    public readonly cancelled = false
  ) {
    super(message)
  }
}

/** Runs ffmpeg with `-progress pipe:1` already in args, reporting progress. */
export function runFfmpeg(
  ffmpeg: string,
  args: string[],
  durationSec: number,
  onProgress?: (p: RunProgress) => void
): FfmpegRun {
  let child: ChildProcess | null = null
  let cancelled = false
  const promise = new Promise<void>((resolve, reject) => {
    child = spawn(ffmpeg, args, { windowsHide: true })
    const errTail: string[] = []
    let buf = ''
    let lastOutUs = 0
    let speed: number | null = null
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString()
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const eq = line.indexOf('=')
        if (eq < 0) continue
        const key = line.slice(0, eq)
        const val = line.slice(eq + 1).trim()
        if (key === 'out_time_us' || key === 'out_time_ms') {
          const n = Number(val)
          if (Number.isFinite(n) && n >= 0) lastOutUs = n
        } else if (key === 'speed') {
          const s = parseFloat(val)
          speed = Number.isFinite(s) ? s : null
        } else if (key === 'progress') {
          const fraction = durationSec > 0 ? Math.min(1, lastOutUs / 1e6 / durationSec) : 0
          onProgress?.({ fraction: val === 'end' ? 1 : fraction, speed })
        }
      }
    })
    child.stderr!.on('data', (d: Buffer) => {
      for (const l of d.toString().split(/\r?\n/)) {
        if (!l.trim()) continue
        errTail.push(l)
        if (errTail.length > 20) errTail.shift()
      }
    })
    child.on('error', (e) => reject(new FfmpegError(`Could not start ffmpeg: ${e.message}`)))
    child.on('close', (code) => {
      if (cancelled) reject(new FfmpegError('Cancelled', true))
      else if (code === 0) resolve()
      else reject(new FfmpegError(errTail.slice(-6).join('\n') || `ffmpeg exited with code ${code}`))
    })
  })
  return {
    promise,
    cancel() {
      cancelled = true
      child?.kill('SIGKILL')
    }
  }
}
