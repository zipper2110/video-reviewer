import fs from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import path from 'node:path'
import { run } from './tools'

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

/** Returns `p`, or `name (2).ext`, `name (3).ext`... whichever doesn't exist yet. */
export async function uniquePath(p: string): Promise<string> {
  if (!(await exists(p))) return p
  const ext = path.extname(p)
  const base = p.slice(0, p.length - ext.length)
  for (let i = 2; ; i++) {
    const c = `${base} (${i})${ext}`
    if (!(await exists(c))) return c
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Moves a file, creating the target folder. Never overwrites an existing file. Retries for a
 * few seconds when Windows reports the file as busy (a player or virus scanner holding it),
 * and falls back to copy+delete across drives.
 */
export async function moveFile(from: string, to: string): Promise<void> {
  await fs.mkdir(path.dirname(to), { recursive: true })
  if (await exists(to)) throw new Error(`Refusing to overwrite ${to}`)
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EXDEV') {
        await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL)
        await fs.unlink(from)
        return
      }
      if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && attempt < 10) {
        await sleep(500)
        continue
      }
      throw e
    }
  }
}

/**
 * Gives `target` the timestamps of the original file: modified/accessed time everywhere, and
 * on Windows also the "Date created" that Explorer and many photo apps sort by.
 */
export async function copyFileTimes(
  target: string,
  times: { atimeMs: number; mtimeMs: number; birthtimeMs: number }
): Promise<void> {
  await fs.utimes(target, new Date(times.atimeMs), new Date(times.mtimeMs))
  if (process.platform === 'win32' && times.birthtimeMs > 0) {
    // FILETIME = 100ns ticks since 1601-01-01.
    const fileTime = BigInt(Math.round(times.birthtimeMs)) * 10000n + 116444736000000000n
    // The path goes through an environment variable so quotes in file names can't break the script.
    const longPath = target.length >= 248 && !target.startsWith('\\\\?\\') ? `\\\\?\\${target}` : target
    const r = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `[System.IO.File]::SetCreationTimeUtc($env:VR_TARGET, [DateTime]::FromFileTimeUtc(${fileTime}))`
      ],
      { timeoutMs: 20000, env: { VR_TARGET: longPath } }
    )
    if (r.code !== 0) throw new Error(`Could not set "Date created": ${r.stderr.trim().slice(0, 300)}`)
  }
}

export async function dirStats(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  async function walk(d: string) {
    let list
    try {
      list = await fs.readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of list) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (e.isFile()) {
        files++
        bytes += (await fs.stat(p)).size
      }
    }
  }
  await walk(dir)
  return { files, bytes }
}
