import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  EncoderId,
  ExecState,
  Job,
  Plan,
  Project,
  ScanProgress,
  TrashInfo,
  Verdict,
  VideoEntry
} from '@shared/types'
import {
  APP_DIR,
  appDir,
  isVideoFile,
  outputDir,
  outputExtension,
  previewsDir,
  projectFile,
  thumbsDir,
  toAbs,
  toRel,
  trashDir
} from './paths'
import { keyframeAtOrBefore, probeFile } from './probe'
import { buildFfmpegArgs } from './ffmpegArgs'
import { FfmpegError, runFfmpeg, type FfmpegRun } from './runner'
import { copyFileTimes, dirStats, exists, moveFile, uniquePath } from './fileops'
import { run, type ToolPaths } from './tools'

const SKIP_DIRS = new Set([APP_DIR, '$RECYCLE.BIN', 'System Volume Information', 'node_modules'])

export const emptyPlan = (): Plan => ({ trim: null, reencode: null })

/** What a verdict + plan amounts to: a "process" verdict with an empty plan does nothing. */
export function needsProcessing(e: VideoEntry): boolean {
  return e.verdict === 'process' && (!!e.plan.trim || !!e.plan.reencode)
}

async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++])
  })
  await Promise.all(workers)
}

export interface LibraryEvents {
  project: [Project]
  scan: [ScanProgress]
  exec: [ExecState]
}

/**
 * One library = one folder the user picked. All state lives in `<root>/.video-reviewer/`,
 * so outputs sit on the same drive as the originals (moves are instant renames) and the
 * plan survives restarts.
 */
export class Library extends EventEmitter<LibraryEvents> {
  project: Project
  private saveTimer: NodeJS.Timeout | null = null
  private current: FfmpegRun | null = null
  private stopRequested = false
  private thumbQueue: Promise<unknown> = Promise.resolve()
  private previewJobs = new Map<string, Promise<string>>()
  /** preview file -> the video it was made from, so previews can be dropped with their video */
  private previewSources = new Map<string, string>()
  private saveChain: Promise<void> = Promise.resolve()
  private disposed = false
  exec: ExecState = {
    running: false,
    currentRelPath: null,
    currentProgress: 0,
    speed: null,
    done: 0,
    total: 0,
    stopRequested: false
  }

  private constructor(
    project: Project,
    private tools: () => ToolPaths | null,
    private encoder: () => EncoderId | null
  ) {
    super()
    this.project = project
  }

  get root(): string {
    return this.project.root
  }

  static async open(
    root: string,
    tools: () => ToolPaths | null,
    encoder: () => EncoderId | null
  ): Promise<Library> {
    root = path.resolve(root)
    await fs.mkdir(appDir(root), { recursive: true })
    const file = projectFile(root)
    let project: Project
    try {
      project = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const now = new Date().toISOString()
        project = { version: 1, root, createdAt: now, updatedAt: now, entries: {} }
      } else {
        // Never silently start over: that would forget which files in the trash belong to what.
        try {
          project = JSON.parse(await fs.readFile(`${file}.bak`, 'utf8'))
        } catch {
          throw new Error(`The app's notes in ${file} are damaged and there is no usable backup. (${(err as Error).message})`)
        }
      }
    }
    project.root = root // the drive letter may have changed
    // A crash mid-encode leaves "running" jobs behind; put them back in the queue.
    for (const e of Object.values(project.entries)) {
      if (e.job?.status === 'running') e.job = undefined
    }
    const lib = new Library(project, tools, encoder)
    await lib.recoverInterruptedAccepts()
    return lib
  }

  /** Finish or roll back an accept that was cut short (crash, power loss). */
  private async recoverInterruptedAccepts(): Promise<void> {
    let touched = false
    for (const e of Object.values(this.project.entries)) {
      const a = e.job?.accepting
      if (!a || !e.job) continue
      touched = true
      const orig = toAbs(this.root, e.relPath)
      const trash = toAbs(this.root, a.trashRelPath)
      const out = e.job.outputRelPath ? toAbs(this.root, e.job.outputRelPath) : null
      const final = toAbs(this.root, a.finalRelPath)
      const outThere = !!out && (await exists(out))
      if (outThere && !(await exists(orig)) && (await exists(trash))) {
        await moveFile(trash, orig) // roll back: original was moved, new file wasn't
        e.job.accepting = undefined
      } else if (!outThere && (await exists(final)) && (await exists(trash))) {
        e.job = { ...e.job, status: 'done', outcome: 'replaced', trashedRelPath: a.trashRelPath, finalRelPath: a.finalRelPath, outputRelPath: undefined, accepting: undefined }
      } else if (outThere && (await exists(orig))) {
        e.job.accepting = undefined // nothing had moved yet
      } else {
        e.job = { ...e.job, status: 'failed', accepting: undefined, trashedRelPath: a.trashRelPath, error: `Keeping the new version was interrupted. Check ${a.trashRelPath} and ${a.finalRelPath} before emptying the trash.` }
      }
    }
    if (touched) await this.flush()
  }

  /** Stop saving and scanning; used when another folder (or the same one again) is opened. */
  dispose(): void {
    this.disposed = true
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.removeAllListeners()
  }

  // ---------- persistence ----------

  private changed(): void {
    if (this.disposed) return
    this.project.updatedAt = new Date().toISOString()
    this.emit('project', this.project)
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.flush(), 400)
  }

  /** Saves project.json. Saves are queued one after another so they never interleave. */
  flush(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    if (this.disposed) return this.saveChain
    const next = this.saveChain.then(async () => {
      const file = projectFile(this.root)
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      await fs.writeFile(tmp, JSON.stringify(this.project, null, 1))
      await fs.copyFile(file, `${file}.bak`).catch(() => {})
      await fs.rename(tmp, file)
    })
    this.saveChain = next.catch(() => {})
    return next
  }

  private requireTools(): ToolPaths {
    const t = this.tools()
    if (!t) throw new Error('ffmpeg is not available. Set its folder in Settings.')
    return t
  }

  entry(relPath: string): VideoEntry {
    const e = this.project.entries[relPath]
    if (!e) throw new Error(`Unknown video: ${relPath}`)
    return e
  }

  // ---------- scanning ----------

  async scan(): Promise<void> {
    const tools = this.requireTools()
    const found: { rel: string; size: number; mtimeMs: number }[] = []
    const progress: ScanProgress = { phase: 'listing', found: 0, probed: 0 }
    const walk = async (dir: string): Promise<void> => {
      let list
      try {
        list = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const d of list) {
        if (this.disposed) return
        const abs = path.join(dir, d.name)
        if (d.isDirectory()) {
          if (!SKIP_DIRS.has(d.name)) await walk(abs)
        } else if (d.isFile() && isVideoFile(d.name)) {
          try {
            const st = await fs.stat(abs)
            found.push({ rel: toRel(this.root, abs), size: st.size, mtimeMs: st.mtimeMs })
            progress.found = found.length
            if (found.length % 25 === 0) this.emit('scan', { ...progress })
          } catch {
            /* vanished */
          }
        }
      }
    }
    await walk(this.root)

    // Files we produced (accepted replacements with a new extension) aren't new videos.
    const produced = new Set(
      Object.values(this.project.entries)
        .map((e) => e.job?.finalRelPath)
        .filter((p): p is string => !!p)
    )
    const seen = new Set<string>()
    for (const f of found) {
      seen.add(f.rel)
      if (produced.has(f.rel) && !this.project.entries[f.rel]) continue
      const prev = this.project.entries[f.rel]
      if (prev) {
        if (prev.size !== f.size || prev.mtimeMs !== f.mtimeMs) {
          prev.size = f.size
          prev.mtimeMs = f.mtimeMs
          prev.probe = undefined
          prev.probeError = undefined
        }
        prev.missing = undefined
      } else {
        this.project.entries[f.rel] = {
          relPath: f.rel,
          size: f.size,
          mtimeMs: f.mtimeMs,
          verdict: 'none',
          plan: emptyPlan()
        }
      }
    }
    for (const e of Object.values(this.project.entries)) {
      if (!seen.has(e.relPath) && e.job?.status !== 'done') e.missing = true
    }

    const toProbe = Object.values(this.project.entries).filter((e) => !e.missing && !e.probe)
    progress.phase = 'probing'
    this.emit('scan', { ...progress })
    await mapLimit(toProbe, 4, async (e) => {
      if (this.disposed) return
      progress.current = e.relPath
      try {
        e.probe = await probeFile(tools.ffprobe, toAbs(this.root, e.relPath))
        e.probeError = undefined
      } catch (err) {
        e.probeError = (err as Error).message
      }
      progress.probed++
      this.emit('scan', { ...progress })
    })
    if (this.disposed) return
    progress.phase = 'done'
    progress.current = undefined
    this.emit('scan', { ...progress })
    this.changed()
    await this.flush()
  }

  // ---------- planning ----------

  updateEntry(relPath: string, patch: { verdict?: Verdict; plan?: Plan }): VideoEntry {
    const e = this.entry(relPath)
    if (e.job && e.job.status !== 'failed') {
      throw new Error('This video was already processed. Reject the result first to change it.')
    }
    if (patch.verdict) e.verdict = patch.verdict
    if (patch.plan) e.plan = patch.plan
    if (e.job?.status === 'failed') e.job = undefined
    this.changed()
    return e
  }

  // ---------- execution ----------

  private emitExec(): void {
    this.emit('exec', { ...this.exec })
  }

  pendingWork(): VideoEntry[] {
    return Object.values(this.project.entries)
      .filter((e) => !e.missing && !e.job && (e.verdict === 'delete' || needsProcessing(e)))
      .sort((a, b) => {
        // Deletions first: instant, and they free space for the encodes.
        if (a.verdict !== b.verdict) return a.verdict === 'delete' ? -1 : 1
        return a.relPath.localeCompare(b.relPath)
      })
  }

  async execute(): Promise<void> {
    if (this.exec.running) return
    const tools = this.requireTools()
    const work = this.pendingWork()
    this.stopRequested = false
    this.exec = {
      running: true,
      currentRelPath: null,
      currentProgress: 0,
      speed: null,
      done: 0,
      total: work.length,
      stopRequested: false
    }
    this.emitExec()
    try {
      for (const e of work) {
        if (this.stopRequested) break
        // The plan may have changed while queued.
        if (e.job || !(e.verdict === 'delete' || needsProcessing(e))) {
          this.exec.done++
          continue
        }
        this.exec.currentRelPath = e.relPath
        this.exec.currentProgress = 0
        this.exec.speed = null
        this.emitExec()
        if (e.verdict === 'delete') await this.doDelete(e)
        else {
          await this.doProcess(e, tools)
          const job = e.job as Job | undefined // set by doProcess
          // Trim-only results are a lossless stream copy, so there's nothing to compare:
          // swap them in right away. If that fails, the result stays on the Compare tab.
          if (job?.status === 'ready' && !job.plan?.reencode) {
            await this.accept(e.relPath).catch(() => {})
          }
        }
        this.exec.done++
        this.emitExec()
        await this.flush()
      }
    } finally {
      this.exec.running = false
      this.exec.currentRelPath = null
      this.exec.stopRequested = false
      this.current = null
      this.emitExec()
      this.changed()
      await this.flush()
    }
  }

  stop(): void {
    this.stopRequested = true
    this.exec.stopRequested = true
    this.current?.cancel()
    this.emitExec()
  }

  /**
   * Where a job's result is written. Unique per video: a.avi and a.mp4 in one folder both
   * become .mp4 when re-encoded, so a changed extension is appended (a.avi.mp4).
   */
  private outputPathFor(relPath: string, reencode: boolean): string {
    const ext = outputExtension(relPath, reencode)
    const rel = path.extname(relPath) === ext ? relPath : relPath + ext
    return path.join(outputDir(this.root), ...rel.split('/'))
  }

  private async trashPathFor(relPath: string): Promise<string> {
    return uniquePath(path.join(trashDir(this.root), ...relPath.split('/')))
  }

  private async doDelete(e: VideoEntry): Promise<void> {
    const now = new Date().toISOString()
    try {
      const dest = await this.trashPathFor(e.relPath)
      await moveFile(toAbs(this.root, e.relPath), dest)
      e.job = {
        status: 'done',
        progress: 1,
        outcome: 'deleted',
        trashedRelPath: toRel(this.root, dest),
        startedAt: now,
        finishedAt: new Date().toISOString()
      }
    } catch (err) {
      e.job = { status: 'failed', progress: 0, error: (err as Error).message, startedAt: now }
    }
    this.changed()
  }

  private async doProcess(e: VideoEntry, tools: ToolPaths): Promise<void> {
    const startedAt = new Date().toISOString()
    const plan: Plan = JSON.parse(JSON.stringify(e.plan))
    try {
      if (!e.probe) throw new Error(e.probeError || 'Video could not be read by ffprobe')
      const encoder = this.encoder()
      if (plan.reencode && !encoder) throw new Error('No working video encoder found')
      const finalOut = this.outputPathFor(e.relPath, !!plan.reencode)
      const partial = finalOut.replace(/(\.[^.]+)$/, '.part$1')
      await fs.mkdir(path.dirname(finalOut), { recursive: true })
      e.job = { status: 'running', progress: 0, startedAt, plan, encoder: plan.reencode ? encoder! : 'copy' }
      this.changed()
      if (!plan.reencode && plan.trim && plan.trim.startSec > 0) {
        // A stream copy starts at the keyframe before the requested start. Cut exactly there so
        // the shifted creation date and the compare view line up with what's really in the file.
        plan.trim.startSec = await keyframeAtOrBefore(tools.ffprobe, toAbs(this.root, e.relPath), plan.trim.startSec)
      }

      const attempt = async (hwDecode: boolean) => {
        const cmd = buildFfmpegArgs({
          input: toAbs(this.root, e.relPath),
          output: partial,
          probe: e.probe!,
          plan,
          encoder: encoder ?? 'libx264',
          hwDecode
        })
        this.current = runFfmpeg(tools.ffmpeg, cmd.args, cmd.outDurationSec, (p) => {
          e.job!.progress = p.fraction
          this.exec.currentProgress = p.fraction
          this.exec.speed = p.speed
          this.emitExec()
        })
        await this.current.promise
      }
      try {
        await attempt(!!plan.reencode)
      } catch (err) {
        if ((err as FfmpegError).cancelled || !plan.reencode || this.stopRequested) throw err
        // Hardware decoding fails on some files/drivers; retry in software.
        await attempt(false)
      }
      await fs.rm(finalOut, { force: true })
      await fs.rename(partial, finalOut)
      const st = await fs.stat(finalOut)
      let outputProbe
      try {
        outputProbe = await probeFile(tools.ffprobe, finalOut)
      } catch {
        outputProbe = undefined
      }
      e.job = {
        ...e.job,
        status: 'ready',
        progress: 1,
        outputRelPath: toRel(this.root, finalOut),
        outputSize: st.size,
        outputProbe,
        finishedAt: new Date().toISOString()
      }
    } catch (err) {
      if ((err as FfmpegError).cancelled || this.stopRequested) {
        e.job = undefined // back in the queue
      } else {
        e.job = { status: 'failed', progress: 0, error: (err as Error).message, startedAt, plan }
      }
      // clean any partial output
      const partial = this.outputPathFor(e.relPath, !!plan.reencode).replace(/(\.[^.]+)$/, '.part$1')
      await fs.rm(partial, { force: true }).catch(() => {})
    } finally {
      this.current = null
      this.changed()
    }
  }

  // ---------- review of results ----------

  /** Keep the new file: original goes to the app's trash, new file takes its place and name. */
  async accept(relPath: string): Promise<VideoEntry> {
    const e = this.entry(relPath)
    const job = e.job
    if (!job || job.status !== 'ready' || !job.outputRelPath) throw new Error('No result to accept')
    const origAbs = toAbs(this.root, e.relPath)
    const outAbs = toAbs(this.root, job.outputRelPath)
    const outSt = await fs.stat(outAbs).catch(() => null)
    if (!outSt || outSt.size !== job.outputSize || !job.outputProbe) {
      throw new Error('The new file is missing, changed, or unreadable. Discard it and run this video again.')
    }
    const st = await fs.stat(origAbs)
    await this.dropPreviews([origAbs, outAbs])
    const trashAbs = await this.trashPathFor(e.relPath)
    const outExt = path.extname(outAbs)
    let finalAbs = origAbs.slice(0, origAbs.length - path.extname(origAbs).length) + outExt
    if (finalAbs.toLowerCase() !== origAbs.toLowerCase()) finalAbs = await uniquePath(finalAbs)
    else finalAbs = origAbs

    // Record what is about to happen first, so a crash in between can be repaired on next open.
    job.accepting = { trashRelPath: toRel(this.root, trashAbs), finalRelPath: toRel(this.root, finalAbs) }
    await this.flush()
    try {
      await moveFile(origAbs, trashAbs)
    } catch (err) {
      job.accepting = undefined
      await this.flush()
      throw err
    }
    try {
      await moveFile(outAbs, finalAbs)
    } catch (err) {
      try {
        await moveFile(trashAbs, origAbs)
        job.accepting = undefined
      } catch {
        e.job = {
          ...job,
          status: 'failed',
          accepting: undefined,
          trashedRelPath: toRel(this.root, trashAbs),
          error: `Could not put the new file in place, and the original is now at ${toRel(this.root, trashAbs)}. Move it back before emptying the trash. (${(err as Error).message})`
        }
      }
      this.changed()
      await this.flush()
      throw err
    }
    let warning: string | undefined
    await copyFileTimes(finalAbs, { atimeMs: st.atimeMs, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs }).catch((err) => {
      warning = (err as Error).message
    })
    const finalSt = await fs.stat(finalAbs)
    e.job = {
      ...job,
      status: 'done',
      outcome: 'replaced',
      accepting: undefined,
      trashedRelPath: toRel(this.root, trashAbs),
      finalRelPath: toRel(this.root, finalAbs),
      outputRelPath: undefined,
      error: warning,
      finishedAt: new Date().toISOString()
    }
    if (finalAbs === origAbs) {
      e.size = finalSt.size
      e.mtimeMs = finalSt.mtimeMs
      e.probe = job.outputProbe
    }
    this.changed()
    await this.flush()
    return e
  }

  /** Throw the new file away and send the video back to review, keeping the last plan. */
  async reject(relPath: string): Promise<VideoEntry> {
    const e = this.entry(relPath)
    const job = e.job
    if (!job || (job.status !== 'ready' && job.status !== 'failed')) throw new Error('No result to reject')
    if (job.accepting || !(await exists(toAbs(this.root, e.relPath)))) {
      throw new Error(`The original ${e.relPath} is not where it should be, so the new file is kept for safety. Check the app trash folder.`)
    }
    if (job.outputRelPath) {
      const out = toAbs(this.root, job.outputRelPath)
      await this.dropPreviews([out])
      await fs.rm(out, { force: true })
    }
    e.job = undefined
    e.verdict = 'none'
    this.changed()
    await this.flush()
    return e
  }

  /** Put a failed item back in the queue as it was planned. */
  retry(relPath: string): VideoEntry {
    const e = this.entry(relPath)
    if (e.job?.status === 'failed' && e.job.trashedRelPath) {
      throw new Error(`The original is in ${e.job.trashedRelPath}. Move it back to ${e.relPath} first.`)
    }
    if (e.job?.status === 'failed') e.job = undefined
    this.changed()
    return e
  }

  // ---------- trash ----------

  async trashInfo(): Promise<TrashInfo> {
    return dirStats(trashDir(this.root))
  }

  async emptyTrash(): Promise<TrashInfo> {
    await fs.rm(trashDir(this.root), { recursive: true, force: true })
    await fs.rm(previewsDir(this.root), { recursive: true, force: true })
    this.previewSources.clear()
    for (const e of Object.values(this.project.entries)) {
      if (e.job?.trashedRelPath) e.job.trashedRelPath = undefined
    }
    this.changed()
    return this.trashInfo()
  }

  // ---------- finishing ----------

  async workspaceInfo(): Promise<{ files: number; bytes: number; pendingResults: number; trash: TrashInfo }> {
    const all = await dirStats(appDir(this.root))
    const pendingResults = Object.values(this.project.entries).filter((e) => e.job?.status === 'ready').length
    return { ...all, pendingResults, trash: await this.trashInfo() }
  }

  /**
   * Removes everything the app ever wrote into the library: notes, waiting results,
   * previews, thumbnails and the trash. The videos themselves are not touched. The library
   * can't be used afterwards; open the folder again to start fresh.
   */
  async finishAndCleanUp(): Promise<void> {
    if (this.exec.running) throw new Error('Stop the running execution first')
    if (Object.values(this.project.entries).some((e) => e.job?.accepting)) {
      throw new Error('A file swap is unfinished. Reopen the folder so it can be repaired first.')
    }
    this.dispose()
    await this.saveChain
    await Promise.allSettled([...this.previewJobs.values(), this.thumbQueue])
    await fs.rm(appDir(this.root), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  }

  // ---------- media helpers ----------

  private cacheName(relPath: string, suffix: string): string {
    const e = this.project.entries[relPath]
    const key = `${relPath}|${e?.size}|${e?.mtimeMs}|${suffix}`
    return createHash('sha1').update(key).digest('hex').slice(0, 20)
  }

  /** Delete preview copies made from these files (waits for running ones to finish first). */
  private async dropPreviews(sources: string[]): Promise<void> {
    for (const [file, src] of [...this.previewSources]) {
      if (!sources.includes(src)) continue
      await this.previewJobs.get(file)?.catch(() => {})
      await fs.rm(file, { force: true }).catch(() => {})
      this.previewSources.delete(file)
    }
  }

  /** A small JPEG for the list. Generated lazily, two at a time. */
  async thumbnail(relPath: string): Promise<string | null> {
    const tools = this.tools()
    const e = this.project.entries[relPath]
    if (!tools || !e || e.missing) return null
    const file = path.join(thumbsDir(this.root), this.cacheName(relPath, 'thumb') + '.jpg')
    if (await exists(file)) return file
    const job = this.thumbQueue.then(async () => {
      if (await exists(file)) return
      await fs.mkdir(thumbsDir(this.root), { recursive: true })
      const at = Math.min(1, (e.probe?.durationSec ?? 0) / 3)
      await run(
        tools.ffmpeg,
        ['-hide_banner', '-v', 'error', '-y', '-ss', at.toFixed(2), '-i', toAbs(this.root, relPath), '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', file],
        { timeoutMs: 60000 }
      )
    })
    this.thumbQueue = job.catch(() => {})
    await job
    return (await exists(file)) ? file : null
  }

  /**
   * A copy the built-in player can always decode, for codecs it can't play (HEVC without
   * hardware support, old AVI/WMV formats...). "review" is a small 540p copy; "compare" keeps
   * full resolution at near-lossless quality so the comparison stays meaningful.
   */
  async preview(absOrRel: string, kind: 'review' | 'compare'): Promise<string> {
    const tools = this.requireTools()
    const abs = path.isAbsolute(absOrRel) ? absOrRel : toAbs(this.root, absOrRel)
    const st = await fs.stat(abs)
    const name = createHash('sha1').update(`${abs}|${st.size}|${st.mtimeMs}|${kind}`).digest('hex').slice(0, 20)
    const file = path.join(previewsDir(this.root), `${name}.mp4`)
    if (await exists(file)) return file
    const running = this.previewJobs.get(file)
    if (running) return running
    const p = (async () => {
      await fs.mkdir(previewsDir(this.root), { recursive: true })
      const part = file.replace(/\.mp4$/, '.part.mp4')
      const vf = kind === 'review' ? 'scale=-2:min(540\\,ih),format=yuv420p' : 'format=yuv420p'
      const crf = kind === 'review' ? '26' : '12'
      const r = await run(
        tools.ffmpeg,
        ['-hide_banner', '-v', 'error', '-y', '-i', abs, '-map', '0:v:0', '-map', '0:a:0?', '-vf', vf, '-c:v', 'libx264', '-preset', kind === 'review' ? 'veryfast' : 'ultrafast', '-crf', crf, '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', part]
      )
      if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').slice(-3).join(' ') || 'Preview failed')
      await fs.rename(part, file)
      return file
    })()
    this.previewJobs.set(file, p)
    this.previewSources.set(file, abs)
    try {
      return await p
    } finally {
      this.previewJobs.delete(file)
    }
  }
}
