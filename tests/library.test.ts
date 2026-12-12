import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Library } from '@core/library'
import { locateTools, run, type ToolPaths } from '@core/tools'
import { probeFile } from '@core/probe'

const tools = locateTools('', null)
const d = tools ? describe : describe.skip

async function makeVideo(t: ToolPaths, file: string, opts: { w: number; h: number; fps: number; dur: number; meta?: string[] }) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const r = await run(t.ffmpeg, [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=s=${opts.w}x${opts.h}:r=${opts.fps}:d=${opts.dur}`,
    '-f', 'lavfi', '-i', `sine=f=440:d=${opts.dur}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-g', String(opts.fps), '-c:a', 'aac',
    ...(opts.meta ?? []),
    '-shortest', file
  ])
  if (r.code !== 0) throw new Error(r.stderr)
}

d('Library end to end', () => {
  let root: string
  let lib: Library
  const t = tools!

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'vr-test-'))
    await makeVideo(t, path.join(root, 'a-delete.mp4'), { w: 320, h: 240, fps: 30, dur: 2 })
    await makeVideo(t, path.join(root, 'sub', 'b-trim.mp4'), { w: 640, h: 360, fps: 30, dur: 8 })
    await makeVideo(t, path.join(root, 'sub', 'c-shrink.mov'), {
      w: 1280, h: 720, fps: 60, dur: 4,
      meta: ['-metadata', 'creation_time=2021-07-04T10:00:00.000000Z', '-metadata', 'location=+48.8584+002.2945/', '-movflags', 'use_metadata_tags', '-metadata', 'com.apple.quicktime.make=Apple']
    })
    await makeVideo(t, path.join(root, 'd-keep.mp4'), { w: 320, h: 240, fps: 30, dur: 1 })
    await makeVideo(t, path.join(root, 'e-portrait.mp4'), { w: 720, h: 1280, fps: 30, dur: 2 })
    // a past date on the original, to check it is carried over
    const past = new Date('2020-01-02T03:04:05Z')
    await fs.utimes(path.join(root, 'sub', 'c-shrink.mov'), past, past)
    lib = await Library.open(root, () => t, () => 'libx264')
  })

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true })
  })

  it('scans and probes all videos', async () => {
    await lib.scan()
    const keys = Object.keys(lib.project.entries).sort()
    expect(keys).toEqual(['a-delete.mp4', 'd-keep.mp4', 'e-portrait.mp4', 'sub/b-trim.mp4', 'sub/c-shrink.mov'])
    const c = lib.project.entries['sub/c-shrink.mov']
    expect(c.probe?.width).toBe(1280)
    expect(c.probe?.fps).toBe(60)
    expect(c.probe?.creationTime).toContain('2021-07-04')
  })

  it('executes delete, trim and re-encode plans', async () => {
    lib.updateEntry('a-delete.mp4', { verdict: 'delete' })
    lib.updateEntry('sub/b-trim.mp4', { verdict: 'process', plan: { trim: { startSec: 2, endSec: 5 }, reencode: null } })
    lib.updateEntry('sub/c-shrink.mov', {
      verdict: 'process',
      plan: { trim: { startSec: 1, endSec: 3.5 }, reencode: { shortSide: 360, fps: 30, quality: { mode: 'preset', preset: 'balanced' } } }
    })
    lib.updateEntry('e-portrait.mp4', {
      verdict: 'process',
      plan: { trim: null, reencode: { shortSide: 480, fps: null, quality: { mode: 'bitrate', kbps: 800 } } }
    })
    lib.updateEntry('d-keep.mp4', { verdict: 'keep' })
    expect(lib.pendingWork().map((e) => e.relPath)).toEqual(['a-delete.mp4', 'e-portrait.mp4', 'sub/b-trim.mp4', 'sub/c-shrink.mov'])

    await lib.execute()

    const a = lib.project.entries['a-delete.mp4']
    expect(a.job?.status).toBe('done')
    expect(a.job?.outcome).toBe('deleted')
    await expect(fs.access(path.join(root, 'a-delete.mp4'))).rejects.toThrow()
    await fs.access(path.join(root, '.video-reviewer', 'trash', 'a-delete.mp4'))

    // trim-only: lossless, so it replaces the original without a compare step
    const b = lib.project.entries['sub/b-trim.mp4']
    expect(b.job?.status, b.job?.error).toBe('done')
    expect(b.job?.outcome).toBe('replaced')
    expect(b.job?.encoder).toBe('copy')
    const bp = await probeFile(t.ffprobe, path.join(root, 'sub', 'b-trim.mp4'))
    expect(bp.durationSec).toBeGreaterThan(2.5)
    expect(bp.durationSec).toBeLessThan(4.5)
    await fs.access(path.join(root, '.video-reviewer', 'trash', 'sub', 'b-trim.mp4'))

    const c = lib.project.entries['sub/c-shrink.mov']
    expect(c.job?.status, c.job?.error).toBe('ready')
    const op = c.job!.outputProbe!
    expect(op.height).toBe(360)
    expect(op.width).toBe(640)
    expect(op.fps).toBe(30)
    expect(op.durationSec).toBeGreaterThan(2.3)
    expect(op.durationSec).toBeLessThan(2.7)
    // creation time moved forward by the trim start
    expect(op.creationTime).toContain('2021-07-04T10:00:01')
    expect(op.tags['location'] ?? op.tags['com.apple.quicktime.location.ISO6709']).toContain('+48.8584')
    expect(op.tags['com.apple.quicktime.make']).toBe('Apple')
    expect(c.job!.outputRelPath).toBe('.video-reviewer/output/sub/c-shrink.mov')

    const e = lib.project.entries['e-portrait.mp4']
    expect(e.job?.status, e.job?.error).toBe('ready')
    expect(e.job!.outputProbe!.width).toBe(480)
    expect(e.job!.outputProbe!.height).toBe(854)
  })

  it('accept replaces the original and keeps its name and dates', async () => {
    const origSize = lib.project.entries['sub/c-shrink.mov'].size
    await lib.accept('sub/c-shrink.mov')
    const c = lib.project.entries['sub/c-shrink.mov']
    expect(c.job?.status).toBe('done')
    expect(c.job?.finalRelPath).toBe('sub/c-shrink.mov')
    const st = await fs.stat(path.join(root, 'sub', 'c-shrink.mov'))
    expect(st.size).toBeLessThan(origSize)
    expect(new Date(st.mtimeMs).toISOString()).toBe('2020-01-02T03:04:05.000Z')
    const trashed = await fs.stat(path.join(root, '.video-reviewer', 'trash', 'sub', 'c-shrink.mov'))
    expect(trashed.size).toBe(origSize)
    const p = await probeFile(t.ffprobe, path.join(root, 'sub', 'c-shrink.mov'))
    expect(p.height).toBe(360)
  })

  it('reject removes the output and sends the video back to review', async () => {
    const out = path.join(root, lib.project.entries['e-portrait.mp4'].job!.outputRelPath!)
    await lib.reject('e-portrait.mp4')
    const e = lib.project.entries['e-portrait.mp4']
    expect(e.job).toBeUndefined()
    expect(e.verdict).toBe('none')
    expect(e.plan.reencode?.shortSide).toBe(480)
    await expect(fs.access(out)).rejects.toThrow()
    await fs.access(path.join(root, 'e-portrait.mp4'))
  })

  it('persists the project and survives a rescan', async () => {
    await lib.flush()
    const again = await Library.open(root, () => t, () => 'libx264')
    await again.scan()
    expect(again.project.entries['sub/c-shrink.mov'].job?.status).toBe('done')
    expect(again.project.entries['a-delete.mp4'].job?.outcome).toBe('deleted')
    expect(again.project.entries['a-delete.mp4'].missing).toBeUndefined()
    expect(again.project.entries['d-keep.mp4'].verdict).toBe('keep')
  })

  it('empties the trash', async () => {
    expect((await lib.trashInfo()).files).toBe(3)
    expect((await lib.emptyTrash()).files).toBe(0)
  })

  it('makes a playable preview', async () => {
    const f = await lib.preview('d-keep.mp4', 'review')
    const p = await probeFile(t.ffprobe, f)
    expect(p.videoCodec).toBe('h264')
  })

  it('finish and clean up leaves nothing of the app behind', async () => {
    await lib.thumbnail('d-keep.mp4')
    const before = await lib.workspaceInfo()
    expect(before.files).toBeGreaterThan(0)
    await lib.finishAndCleanUp()
    await expect(fs.access(path.join(root, '.video-reviewer'))).rejects.toThrow()
    await fs.access(path.join(root, 'd-keep.mp4')) // videos untouched
    await fs.access(path.join(root, 'sub', 'c-shrink.mov'))
  })
})

d('Library safety', () => {
  const t = tools!
  let root: string
  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'vr-safe-'))
  })
  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true })
  })

  it('keeps outputs apart when two videos would map to the same name', async () => {
    const dir = path.join(root, 'collide')
    await makeVideo(t, path.join(dir, 'a.avi'), { w: 320, h: 240, fps: 30, dur: 2 })
    await makeVideo(t, path.join(dir, 'a.mkv'), { w: 320, h: 240, fps: 30, dur: 4 })
    await makeVideo(t, path.join(dir, 'a.mp4'), { w: 320, h: 240, fps: 30, dur: 3 })
    const lib = await Library.open(dir, () => t, () => 'libx264')
    await lib.scan()
    const plan = { trim: null, reencode: { shortSide: null, fps: null, quality: { mode: 'preset' as const, preset: 'small' as const } } }
    for (const k of ['a.avi', 'a.mp4']) lib.updateEntry(k, { verdict: 'process', plan })
    await lib.execute()
    const outs = ['a.avi', 'a.mp4'].map((k) => lib.project.entries[k].job!.outputRelPath)
    expect(new Set(outs).size).toBe(2)
    await lib.accept('a.avi')
    // a.mp4 already exists, so the converted a.avi gets a new name instead of overwriting it
    expect(lib.project.entries['a.avi'].job!.finalRelPath).toBe('a (2).mp4')
    expect((await probeFile(t.ffprobe, path.join(dir, 'a (2).mp4'))).durationSec).toBeLessThan(2.5)
    await lib.accept('a.mp4')
    expect((await probeFile(t.ffprobe, path.join(dir, 'a.mp4'))).durationSec).toBeGreaterThan(2.5)
    await fs.access(path.join(dir, 'a.mkv'))
  })

  it('never starts over silently when project.json is damaged', async () => {
    const dir = path.join(root, 'corrupt')
    await makeVideo(t, path.join(dir, 'x.mp4'), { w: 320, h: 240, fps: 30, dur: 1 })
    const lib = await Library.open(dir, () => t, () => 'libx264')
    await lib.scan()
    lib.updateEntry('x.mp4', { verdict: 'keep' })
    await lib.flush()
    lib.updateEntry('x.mp4', { verdict: 'keep' })
    await Promise.all([lib.flush(), lib.flush(), lib.flush()]) // overlapping saves must not clash
    const file = path.join(dir, '.video-reviewer', 'project.json')
    await fs.writeFile(file, '{"broken')
    const again = await Library.open(dir, () => t, () => 'libx264')
    expect(again.project.entries['x.mp4'].verdict).toBe('keep') // restored from backup
    await fs.writeFile(file + '.bak', 'nope')
    await expect(Library.open(dir, () => t, () => 'libx264')).rejects.toThrow(/damaged/)
  })

  it('rolls back an accept that was interrupted after moving the original', async () => {
    const dir = path.join(root, 'crash')
    await makeVideo(t, path.join(dir, 'y.mp4'), { w: 320, h: 240, fps: 30, dur: 2 })
    const lib = await Library.open(dir, () => t, () => 'libx264')
    await lib.scan()
    lib.updateEntry('y.mp4', { verdict: 'process', plan: { trim: null, reencode: { shortSide: null, fps: null, quality: { mode: 'preset', preset: 'small' } } } })
    await lib.execute()
    const job = lib.project.entries['y.mp4'].job!
    // simulate a crash right after the original went to the trash
    job.accepting = { trashRelPath: '.video-reviewer/trash/y.mp4', finalRelPath: 'y.mp4' }
    await lib.flush()
    await fs.mkdir(path.join(dir, '.video-reviewer', 'trash'), { recursive: true })
    await fs.rename(path.join(dir, 'y.mp4'), path.join(dir, '.video-reviewer', 'trash', 'y.mp4'))
    const again = await Library.open(dir, () => t, () => 'libx264')
    await fs.access(path.join(dir, 'y.mp4'))
    expect(again.project.entries['y.mp4'].job?.status).toBe('ready')
    expect(again.project.entries['y.mp4'].job?.accepting).toBeUndefined()
  })
})
