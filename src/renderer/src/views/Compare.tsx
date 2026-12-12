import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProbeInfo, Project, Settings, VideoEntry } from '@shared/types'
import { api, fileName, fmtBitrate, fmtBytes, fmtDur, folderName, statusOf } from '../api'
import { Player } from '../components/Player'
import { Loupe, toNorm, type NormPoint } from '../components/Loupe'

type Mode = 'side' | 'flip'

export function Compare(props: { project: Project; settings: Settings; onError: (m: string) => void }) {
  const ready = useMemo(
    () =>
      Object.values(props.project.entries)
        .filter((e) => statusOf(e) === 'ready')
        .sort((a, b) => a.relPath.localeCompare(b.relPath)),
    [props.project]
  )
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lastIndex = useRef(0)

  useEffect(() => {
    if (selected && ready.some((e) => e.relPath === selected)) return
    setSelected(ready[Math.min(lastIndex.current, ready.length - 1)]?.relPath ?? null)
  }, [ready, selected])

  const entry = selected ? props.project.entries[selected] : null

  const act = async (kind: 'accept' | 'reject') => {
    if (!entry || busy) return
    lastIndex.current = Math.max(0, ready.findIndex((e) => e.relPath === entry.relPath))
    setBusy(true)
    try {
      if (kind === 'accept') await api().acceptResult(entry.relPath)
      else await api().rejectResult(entry.relPath)
    } catch (e) {
      props.onError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const totals = useMemo(() => {
    let before = 0
    let after = 0
    for (const e of ready) {
      before += e.size
      after += e.job?.outputSize ?? 0
    }
    return { before, after }
  }, [ready])

  if (!ready.length) {
    return (
      <div className="compare empty-stage muted">
        Nothing to compare yet. Results show up here after you run your decisions.
      </div>
    )
  }

  return (
    <div className="compare">
      <aside className="sidebar">
        <div className="sidebar-head muted small">
          {ready.length} to check · {fmtBytes(totals.before)} → {fmtBytes(totals.after)}
        </div>
        <div className="list">
          {ready.map((e) => (
            <div key={e.relPath} className={`row ${e.relPath === selected ? 'active' : ''}`} onClick={() => setSelected(e.relPath)}>
              <div className="row-body">
                <div className="row-name">{fileName(e.relPath)}</div>
                <div className="muted small">
                  {fmtBytes(e.size)} → {fmtBytes(e.job?.outputSize)} <Savings before={e.size} after={e.job?.outputSize ?? 0} />
                </div>
              </div>
            </div>
          ))}
        </div>
      </aside>
      {entry && <CompareStage key={entry.relPath} e={entry} busy={busy} onAct={act} settings={props.settings} />}
    </div>
  )
}

function Savings({ before, after }: { before: number; after: number }) {
  if (!before) return null
  const pct = Math.round((1 - after / before) * 100)
  return <span className={pct > 0 ? 'good' : 'hot'}>{pct > 0 ? `−${pct}%` : `+${-pct}%`}</span>
}

function CompareStage({
  e,
  busy,
  onAct,
  settings
}: {
  e: VideoEntry
  busy: boolean
  onAct: (k: 'accept' | 'reject') => void
  settings: Settings
}) {
  const job = e.job!
  const offset = job.plan?.trim?.startSec ?? 0
  const orig = useRef<HTMLVideoElement | null>(null)
  const next = useRef<HTMLVideoElement | null>(null)
  const [mode, setMode] = useState<Mode>('side')
  const [showOrig, setShowOrig] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [origin, setOrigin] = useState('50% 50%')
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [dur, setDur] = useState(job.outputProbe?.durationSec ?? 0)
  const [magnifier, setMagnifier] = useState(true)
  const [point, setPoint] = useState<NormPoint | null>(null)

  const sync = useCallback(
    (force = false) => {
      const a = next.current
      const b = orig.current
      if (!a || !b) return
      const want = a.currentTime + offset
      if (force || Math.abs(b.currentTime - want) > 0.12) b.currentTime = want
    },
    [offset]
  )

  // Keep the original following the new video while playing.
  useEffect(() => {
    let raf = 0
    const tick = () => {
      const a = next.current
      if (a) {
        setTime(a.currentTime)
        setPlaying(!a.paused)
        if (!a.paused) sync()
        else if (orig.current && !orig.current.paused) orig.current.pause()
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [sync])

  const play = () => {
    const a = next.current
    const b = orig.current
    if (!a) return
    if (a.paused) {
      sync(true)
      void a.play()
      void b?.play()
      setPlaying(true)
    } else {
      a.pause()
      b?.pause()
      sync(true)
      setPlaying(false)
    }
  }
  const seek = (t: number) => {
    if (!next.current) return
    next.current.currentTime = Math.max(0, Math.min(dur, t))
    sync(true)
  }

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement
      if (t.tagName === 'INPUT' || ev.ctrlKey || ev.metaKey) return
      switch (ev.key) {
        case ' ':
          play()
          break
        case 'ArrowLeft':
          seek((next.current?.currentTime ?? 0) - (ev.shiftKey ? 1 / 30 : 5))
          break
        case 'ArrowRight':
          seek((next.current?.currentTime ?? 0) + (ev.shiftKey ? 1 / 30 : 5))
          break
        case 't':
        case 'Tab':
          setMode('flip')
          setShowOrig((s) => !s)
          break
        case 'z':
          setZoom((z) => (z >= 4 ? 1 : z * 2))
          break
        case 'm':
          setMagnifier((m) => !m)
          break
        case 'a':
          onAct('accept')
          break
        case 'd':
          onAct('reject')
          break
        default:
          return
      }
      ev.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // The magnifier shows the same spot of the picture on both sides, whichever one the mouse is over.
  const trackPoint = (which: 'orig' | 'next') => (ev: React.MouseEvent<HTMLDivElement>) => {
    setPoint(toNorm((which === 'orig' ? orig : next).current, ev.clientX, ev.clientY))
    onMouseMove(ev)
  }
  const loupe = (video: React.RefObject<HTMLVideoElement | null>) =>
    magnifier && <Loupe video={video} point={point} zoom={settings.magnifierZoom} radius={settings.magnifierRadius} />

  const onMouseMove = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (zoom === 1) return
    const r = ev.currentTarget.getBoundingClientRect()
    setOrigin(`${((ev.clientX - r.left) / r.width) * 100}% ${((ev.clientY - r.top) / r.height) * 100}%`)
  }
  const zoomStyle = { transform: `scale(${zoom})`, transformOrigin: origin }

  return (
    <section className="stage compare-stage">
      <div className="stage-title">
        <span className="title">{fileName(e.relPath)}</span>
        <span className="muted small">{folderName(e.relPath)}</span>
      </div>
      <div className={`cmp-videos ${mode}`}>
        <div
          className={`cmp-pane ${mode === 'flip' && !showOrig ? 'hidden' : ''} ${magnifier ? 'magnifying' : ''}`}
          onMouseMove={trackPoint('orig')}
          onMouseLeave={() => setPoint(null)}
        >
          <div className="cmp-label">Original</div>
          <div className="zoombox">
            <Player
              ref={orig}
              relPath={e.relPath}
              kind="compare"
              muted
              style={zoomStyle}
              onLoaded={() => sync(true)}
            />
          </div>
          {loupe(orig)}
        </div>
        <div
          className={`cmp-pane ${mode === 'flip' && showOrig ? 'hidden' : ''} ${magnifier ? 'magnifying' : ''}`}
          onMouseMove={trackPoint('next')}
          onMouseLeave={() => setPoint(null)}
        >
          <div className="cmp-label new">New</div>
          <div className="zoombox">
            <Player
              ref={next}
              relPath={job.outputRelPath!}
              kind="compare"
              style={zoomStyle}
              onLoaded={(v) => {
                setDur(v.duration || dur)
                sync(true)
              }}
            />
          </div>
          {loupe(next)}
        </div>
      </div>
      <div className="cmp-controls">
        <button onClick={play}>{playing ? 'Pause' : 'Play'}</button>
        <input
          type="range"
          min={0}
          max={dur || 0}
          step={0.01}
          value={time}
          onChange={(ev) => seek(Number(ev.target.value))}
          className="seek"
        />
        <span className="muted small time-label">
          {fmtDur(time)} / {fmtDur(dur)}
        </span>
        <div className="seg">
          <button className={mode === 'side' ? 'on' : ''} onClick={() => setMode('side')}>
            Side by side
          </button>
          <button className={mode === 'flip' ? 'on' : ''} onClick={() => setMode('flip')} title="Shows one at a time in the same place. T switches.">
            Flip <kbd>T</kbd>
          </button>
        </div>
        <button
          className={magnifier ? 'on' : ''}
          onClick={() => setMagnifier((m) => !m)}
          title={`Magnifier under the mouse, ${settings.magnifierZoom}× (size and strength in Settings)`}
        >
          Magnifier <kbd>M</kbd>
        </button>
        <div className="seg">
          {[1, 2, 4].map((z) => (
            <button key={z} className={zoom === z ? 'on' : ''} onClick={() => setZoom(z)}>
              {z}×
            </button>
          ))}
        </div>
      </div>
      <div className="cmp-bottom">
        <div className="cmp-stats">
          <Stats title="Original" size={e.size} p={e.probe} />
          <Stats title="New" size={job.outputSize ?? 0} p={job.outputProbe} extra={`encoder: ${job.encoder}`} />
          <div className="savings-big">
            <Savings before={e.size} after={job.outputSize ?? 0} />
            {(job.outputSize ?? 0) >= e.size ? (
              <div className="hot small">The new file is not smaller. Probably discard it.</div>
            ) : (
              <div className="muted small">saves {fmtBytes(e.size - (job.outputSize ?? 0))}</div>
            )}
          </div>
        </div>
        <div className="cmp-actions">
          <button className="primary big" disabled={busy} onClick={() => onAct('accept')}>
            Keep new, remove original <kbd>A</kbd>
          </button>
          <button className="big" disabled={busy} onClick={() => onAct('reject')}>
            Discard new, decide again <kbd>D</kbd>
          </button>
          <div className="muted small">
            <kbd>Space</kbd> play · <kbd>Shift</kbd>+<kbd>←</kbd>/<kbd>→</kbd> step · <kbd>Z</kbd> zoom · <kbd>M</kbd> magnifier · move the mouse over a video to pan when zoomed. The removed original goes to the app trash.
          </div>
        </div>
      </div>
    </section>
  )
}

function Stats({ title, size, p, extra }: { title: string; size: number; p?: ProbeInfo; extra?: string }) {
  return (
    <div className="stats">
      <div className="muted small">{title}</div>
      <b>{fmtBytes(size)}</b>
      <div className="small">
        {p ? `${p.width}×${p.height} · ${Math.round(p.fps * 100) / 100} fps · ${p.videoCodec} · ${fmtBitrate(p.videoBitrate)} · ${fmtDur(p.durationSec)}` : '–'}
      </div>
      {extra && <div className="muted small">{extra}</div>}
    </div>
  )
}
