import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Plan, Project, ReencodeSettings, Settings, ToolsInfo, Verdict, VideoEntry } from '@shared/types'
import { estimateSize } from '@shared/estimate'
import {
  api,
  bpp,
  fileName,
  fmtBitrate,
  fmtBytes,
  fmtDur,
  folderName,
  parseDur,
  resLabel,
  STATUS_LABEL,
  statusOf
} from '../api'
import { Player } from '../components/Player'
import { Thumb } from '../components/Thumb'
import { TrimBar } from '../components/TrimBar'

type Filter = 'todo' | 'all' | 'planned' | 'decided'
type Sort = 'path' | 'size' | 'date'

const RESOLUTIONS = [2160, 1440, 1080, 720, 480]
const FPS = [60, 30, 25, 24]

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement
  return t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA'
}

export function Review(props: { project: Project; settings: Settings; tools: ToolsInfo | null; onError: (m: string) => void }) {
  const { project, settings } = props
  const [filter, setFilter] = useState<Filter>('todo')
  const [sort, setSort] = useState<Sort>('path')
  const [selected, setSelected] = useState<string | null>(null)
  const [time, setTime] = useState(0)
  const video = useRef<HTMLVideoElement | null>(null)

  const all = useMemo(() => Object.values(project.entries).filter((e) => !e.missing), [project])
  const list = useMemo(() => {
    const l = all.filter((e) => {
      const s = statusOf(e)
      if (filter === 'todo') return s === 'todo'
      if (filter === 'planned') return s === 'delete' || s === 'process'
      if (filter === 'decided') return s !== 'todo'
      return true
    })
    if (sort === 'size') l.sort((a, b) => b.size - a.size)
    else if (sort === 'date') l.sort((a, b) => a.mtimeMs - b.mtimeMs)
    else l.sort((a, b) => a.relPath.localeCompare(b.relPath))
    return l
  }, [all, filter, sort])

  // Keep the last known order so the "next" video is stable when the current one
  // drops out of the "to review" filter.
  const lastList = useRef<VideoEntry[]>([])
  useEffect(() => {
    if (list.length) lastList.current = list
  }, [list])

  useEffect(() => {
    if (!selected || !project.entries[selected]) setSelected(list[0]?.relPath ?? null)
  }, [list, selected, project])

  const entry = selected ? project.entries[selected] : undefined

  const goRelative = useCallback(
    (delta: number) => {
      if (!selected) return
      const src = list.some((e) => e.relPath === selected) ? list : lastList.current
      const i = src.findIndex((e) => e.relPath === selected)
      const next = src[i + delta] ?? (delta > 0 ? undefined : src[0])
      if (next) setSelected(next.relPath)
    },
    [list, selected]
  )

  /** After deciding, move to the next video that still needs a decision. */
  const advance = useCallback(() => {
    if (!selected || !settings.autoAdvance) return
    const src = lastList.current.length ? lastList.current : list
    const i = src.findIndex((e) => e.relPath === selected)
    for (let j = i + 1; j < src.length; j++) {
      const e = project.entries[src[j].relPath]
      if (e && statusOf(e) === 'todo' && e.relPath !== selected) return setSelected(e.relPath)
    }
  }, [list, selected, settings.autoAdvance, project])

  const locked = !!entry?.job && entry.job.status !== 'failed'

  const save = useCallback(
    async (patch: { verdict?: Verdict; plan?: Plan }) => {
      if (!entry || locked) return
      try {
        await api().updateEntry(entry.relPath, patch)
      } catch (e) {
        props.onError((e as Error).message)
      }
    },
    [entry, locked, props]
  )

  // Plan edits are frequent (dragging trim handles), so keep a local draft and save it shortly after.
  const [draft, setDraft] = useState<Plan | null>(null)
  useEffect(() => setDraft(null), [selected])
  const plan = draft ?? entry?.plan ?? { trim: null, reencode: null }
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editPlan = (p: Plan) => {
    if (locked) return
    if (p.trim) {
      const dur = entry?.probe?.durationSec ?? Infinity
      let { startSec, endSec } = p.trim
      startSec = Math.max(0, Math.min(startSec, dur))
      endSec = Math.max(0, Math.min(endSec, dur))
      if (endSec < startSec) [startSec, endSec] = [endSec, startSec]
      const whole = startSec < 0.05 && endSec > dur - 0.05
      p = { ...p, trim: whole || endSec - startSec < 0.2 ? null : { startSec, endSec } }
    }
    setDraft(p)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    const rel = entry?.relPath
    saveTimer.current = setTimeout(() => {
      if (!rel) return
      const empty = !p.trim && !p.reencode
      void api()
        .updateEntry(rel, { plan: p, verdict: empty ? 'none' : 'process' })
        .catch((e) => props.onError(e.message))
    }, 250)
  }

  const duration = entry?.probe?.durationSec ?? 0
  const setTrimPoint = (which: 'start' | 'end') => {
    const t = video.current?.currentTime ?? time
    const cur = plan.trim ?? { startSec: 0, endSec: duration }
    const trim = which === 'start' ? { startSec: Math.min(t, cur.endSec - 0.5), endSec: cur.endSec } : { startSec: cur.startSec, endSec: Math.max(t, cur.startSec + 0.5) }
    editPlan({ ...plan, trim })
  }
  const toggleReencode = () => {
    editPlan({ ...plan, reencode: plan.reencode ? null : { ...settings.defaultReencode } })
  }

  const decide = async (v: 'keep' | 'delete' | 'none') => {
    if (!entry || locked) return
    // A plan edit may still be waiting to be saved; send it with the decision so it can't
    // land afterwards and flip this video back to "optimize".
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    await save(draft ? { verdict: v, plan: draft } : { verdict: v })
    if (v !== 'none') advance()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return
      const v = video.current
      switch (e.key) {
        case ' ':
          if (v) v.paused ? void v.play() : v.pause()
          break
        case 'ArrowLeft':
          if (v) v.currentTime = Math.max(0, v.currentTime - (e.shiftKey ? 1 : 5))
          break
        case 'ArrowRight':
          if (v) v.currentTime = Math.min(v.duration || 0, v.currentTime + (e.shiftKey ? 1 : 5))
          break
        case 'ArrowDown':
        case 'n':
          goRelative(1)
          break
        case 'ArrowUp':
        case 'p':
          goRelative(-1)
          break
        case 'k':
          void decide('keep')
          break
        case 'x':
        case 'Delete':
          void decide('delete')
          break
        case 'u':
          void decide('none')
          break
        case 'i':
          setTrimPoint('start')
          break
        case 'o':
          setTrimPoint('end')
          break
        case 'r':
          toggleReencode()
          break
        case 'Enter':
          if (plan.trim || plan.reencode) advance()
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const plannedBytes = useMemo(() => {
    let del = 0
    for (const e of all) if (statusOf(e) === 'delete') del += e.size
    return del
  }, [all])

  return (
    <div className="review">
      <aside className="sidebar">
        <div className="sidebar-head">
          <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="todo">To review ({all.filter((e) => statusOf(e) === 'todo').length})</option>
            <option value="planned">Planned changes</option>
            <option value="decided">Already decided</option>
            <option value="all">All videos ({all.length})</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="path">By folder</option>
            <option value="size">Largest first</option>
            <option value="date">Oldest first</option>
          </select>
        </div>
        <div className="list">
          {list.map((e) => (
            <ListRow key={e.relPath} e={e} active={e.relPath === selected} onClick={() => setSelected(e.relPath)} />
          ))}
          {!list.length && <div className="empty muted">Nothing here.{filter === 'todo' && ' Every video has a decision.'}</div>}
        </div>
        <div className="sidebar-foot muted small">Marked for deletion: {fmtBytes(plannedBytes)}</div>
      </aside>

      {!entry ? (
        <section className="stage empty-stage muted">Pick a video on the left.</section>
      ) : (
        <>
          <section className="stage">
            <div className="stage-title">
              <span className="title">{fileName(entry.relPath)}</span>
              <span className="muted small">{folderName(entry.relPath)}</span>
            </div>
            {entry.probeError ? (
              <div className="player">
                <div className="player-msg error">ffprobe couldn't read this file: {entry.probeError}</div>
              </div>
            ) : (
              <Player
                ref={video}
                relPath={statusOf(entry) === 'replaced' && entry.job?.finalRelPath ? entry.job.finalRelPath : entry.relPath}
                kind="review"
                controls
                onTime={setTime}
              />
            )}
            {!locked && duration > 0 && (
              <div className="trim">
                <TrimBar
                  duration={duration}
                  time={time}
                  trim={plan.trim}
                  onSeek={(t) => video.current && (video.current.currentTime = t)}
                  onChange={(trim) => editPlan({ ...plan, trim })}
                />
                <div className="trim-row">
                  <button onClick={() => setTrimPoint('start')} title="Shortcut: I">
                    Start here <kbd>I</kbd>
                  </button>
                  <TimeInput
                    value={plan.trim?.startSec ?? 0}
                    onChange={(t) => editPlan({ ...plan, trim: { startSec: t, endSec: plan.trim?.endSec ?? duration } })}
                  />
                  <span className="muted">→</span>
                  <TimeInput
                    value={plan.trim?.endSec ?? duration}
                    onChange={(t) => editPlan({ ...plan, trim: { startSec: plan.trim?.startSec ?? 0, endSec: t } })}
                  />
                  <button onClick={() => setTrimPoint('end')} title="Shortcut: O">
                    End here <kbd>O</kbd>
                  </button>
                  {plan.trim && (
                    <>
                      <span className="muted small">
                        keeps {fmtDur(plan.trim.endSec - plan.trim.startSec, true)} of {fmtDur(duration, true)}
                      </span>
                      <button className="ghost" onClick={() => video.current && (video.current.currentTime = plan.trim!.startSec)}>
                        Jump to start
                      </button>
                      <button className="ghost" onClick={() => editPlan({ ...plan, trim: null })}>
                        Clear trim
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="shortcuts muted small">
              <kbd>Space</kbd> play · <kbd>←</kbd>/<kbd>→</kbd> seek 5s (<kbd>Shift</kbd> 1s) · <kbd>↑</kbd>/<kbd>↓</kbd> previous/next · <kbd>K</kbd> keep · <kbd>X</kbd> delete ·{' '}
              <kbd>I</kbd>/<kbd>O</kbd> trim · <kbd>R</kbd> shrink · <kbd>Enter</kbd> next · <kbd>U</kbd> undo decision
            </div>
          </section>

          <aside className="panel">
            <Info e={entry} />
            {locked ? (
              <LockedState e={entry} />
            ) : (
              <>
                <h3>Decision</h3>
                <div className="verdicts">
                  <button className={`verdict keep ${entry.verdict === 'keep' ? 'on' : ''}`} onClick={() => decide('keep')}>
                    Keep as is <kbd>K</kbd>
                  </button>
                  <button className={`verdict delete ${entry.verdict === 'delete' ? 'on' : ''}`} onClick={() => decide('delete')}>
                    Delete <kbd>X</kbd>
                  </button>
                </div>
                {entry.job?.status === 'failed' && <div className="note error">Last attempt failed: {entry.job.error}</div>}
                <h3>
                  Optimize{' '}
                  {entry.verdict === 'process' && (plan.trim || plan.reencode) && <span className="chip process">planned</span>}
                </h3>
                <p className="muted small">Set a trim on the timeline and/or shrink the video. Either one marks it for optimizing.</p>
                <label className="check">
                  <input type="checkbox" checked={!!plan.reencode} onChange={toggleReencode} /> Shrink (re-encode) <kbd>R</kbd>
                </label>
                {plan.reencode && entry.probe && (
                  <ReencodeEditor
                    value={plan.reencode}
                    e={entry}
                    tools={props.tools}
                    onChange={(r) => editPlan({ ...plan, reencode: r })}
                  />
                )}
                {(plan.trim || plan.reencode) && entry.probe && <Estimate e={entry} plan={plan} />}
                {(plan.trim || plan.reencode) && (
                  <button className="primary wide" onClick={advance}>
                    Done, next video <kbd>Enter</kbd>
                  </button>
                )}
              </>
            )}
          </aside>
        </>
      )}
    </div>
  )
}

function ListRow({ e, active, onClick }: { e: VideoEntry; active: boolean; onClick: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const s = statusOf(e)
  return (
    <div ref={ref} className={`row ${active ? 'active' : ''}`} onClick={onClick}>
      <Thumb relPath={s === 'replaced' && e.job?.finalRelPath ? e.job.finalRelPath : e.relPath} />
      <div className="row-body">
        <div className="row-name" title={e.relPath}>
          {fileName(e.relPath)}
        </div>
        <div className="muted small">
          {fmtBytes(e.size)} · {fmtDur(e.probe?.durationSec)} · {resLabel(e.probe)}
        </div>
        {s !== 'todo' && <span className={`chip ${s}`}>{STATUS_LABEL[s]}</span>}
      </div>
    </div>
  )
}

function Info({ e }: { e: VideoEntry }) {
  const p = e.probe
  const b = bpp(p)
  const date = p?.creationTime ? new Date(p.creationTime) : new Date(e.mtimeMs)
  return (
    <div className="info">
      <div className="info-grid">
        <span>Size</span>
        <b>{fmtBytes(e.size)}</b>
        <span>Length</span>
        <b>{fmtDur(p?.durationSec)}</b>
        <span>Picture</span>
        <b>
          {p ? `${p.width}×${p.height} @ ${Math.round(p.fps * 100) / 100} fps` : '–'}
          {p?.hdr && <span className="chip warn">HDR</span>}
        </b>
        <span>Codec</span>
        <b>
          {p?.videoCodec ?? '–'} {p && p.bitDepth > 8 ? `${p.bitDepth}-bit` : ''} {p?.audioCodec ? `/ ${p.audioCodec}` : ''}
        </b>
        <span>Bitrate</span>
        <b>
          {fmtBitrate(p?.videoBitrate)}
          {b != null && (
            <span className={`muted small ${b > 0.15 ? 'hot' : ''}`} title="Bits per pixel per frame. Above ~0.15 usually means the file is bigger than it needs to be.">
              {' '}
              ({b.toFixed(2)} bpp)
            </span>
          )}
        </b>
        <span>Date</span>
        <b>{date.toLocaleString()}</b>
      </div>
      <button className="link small" onClick={() => api().revealInExplorer(e.relPath)}>
        Show in folder
      </button>
    </div>
  )
}

function LockedState({ e }: { e: VideoEntry }) {
  const s = statusOf(e)
  return (
    <div className="note">
      {s === 'running' && 'This video is being processed right now.'}
      {s === 'ready' && 'The new version is ready. Check it on the Compare tab.'}
      {s === 'deleted' && 'Deleted. The file is in the app trash until you empty it on the Run tab.'}
      {s === 'replaced' && (
        <>
          Optimized: the new version replaced the original
          {e.job?.trashedRelPath ? ' (original is in the app trash until you empty it).' : '.'}
        </>
      )}
    </div>
  )
}

function ReencodeEditor({
  value,
  e,
  tools,
  onChange
}: {
  value: ReencodeSettings
  e: VideoEntry
  tools: ToolsInfo | null
  onChange: (r: ReencodeSettings) => void
}) {
  const p = e.probe!
  const srcShort = Math.min(p.width, p.height)
  const q = value.quality
  const enc = tools?.chosenEncoder
  return (
    <div className="reencode">
      <label>
        Resolution
        <select value={value.shortSide ?? ''} onChange={(ev) => onChange({ ...value, shortSide: ev.target.value ? Number(ev.target.value) : null })}>
          <option value="">Keep ({srcShort}p)</option>
          {RESOLUTIONS.filter((r) => r < srcShort).map((r) => (
            <option key={r} value={r}>
              {r === 2160 ? '4K (2160p)' : `${r}p`}
            </option>
          ))}
        </select>
      </label>
      <label>
        Frame rate
        <select value={value.fps ?? ''} onChange={(ev) => onChange({ ...value, fps: ev.target.value ? Number(ev.target.value) : null })}>
          <option value="">Keep ({Math.round(p.fps)} fps)</option>
          {FPS.filter((f) => f < p.fps - 0.5).map((f) => (
            <option key={f} value={f}>
              {f} fps
            </option>
          ))}
        </select>
      </label>
      <label>
        Quality
        <select
          value={q.mode === 'preset' ? q.preset : 'bitrate'}
          onChange={(ev) => {
            const v = ev.target.value
            if (v === 'bitrate') {
              // Start from a sensible number: a third of the source, at least 2 Mbps.
              const kbps = Math.max(2000, Math.round(p.videoBitrate / 3000 / 500) * 500)
              onChange({ ...value, quality: { mode: 'bitrate', kbps } })
            } else onChange({ ...value, quality: { mode: 'preset', preset: v as 'high' | 'balanced' | 'small' } })
          }}
        >
          <option value="high">High (bigger file)</option>
          <option value="balanced">Balanced</option>
          <option value="small">Small (lower quality)</option>
          <option value="bitrate">Target bitrate…</option>
        </select>
      </label>
      {q.mode === 'bitrate' && (
        <label>
          Bitrate (kbps)
          <input
            type="number"
            min={300}
            step={500}
            value={q.kbps}
            onChange={(ev) => onChange({ ...value, quality: { mode: 'bitrate', kbps: Math.max(300, Number(ev.target.value) || 0) } })}
          />
          <span className="muted small">source: {fmtBitrate(p.videoBitrate)}</span>
        </label>
      )}
      <div className="muted small">
        Encoder: {enc ?? 'none found'}
        {p.hdr && enc && !enc.startsWith('hevc') && enc !== 'libx265' && (
          <div className="hot">HDR video with an H.264 encoder: colors may look washed out. Pick an HEVC encoder in Settings.</div>
        )}
      </div>
    </div>
  )
}

function Estimate({ e, plan }: { e: VideoEntry; plan: Plan }) {
  const est = estimateSize(e.probe!, plan, e.size)
  return (
    <div className="estimate">
      {est != null ? (
        <>
          New size about <b>{fmtBytes(est)}</b> (saves {fmtBytes(Math.max(0, e.size - est))}, {Math.round((1 - est / e.size) * 100)}%)
        </>
      ) : (
        <span className="muted">The new size will be known after running. Quality presets adapt to the content.</span>
      )}
      {plan.trim && !plan.reencode && (
        <div className="muted small">Trim only: no re-encoding, so it's fast and lossless, and the trimmed file replaces the original without a compare step. The start snaps to the nearest keyframe before it (usually under a second).</div>
      )}
    </div>
  )
}

function TimeInput({ value, onChange }: { value: number; onChange: (t: number) => void }) {
  const [text, setText] = useState(fmtDur(value, true))
  useEffect(() => setText(fmtDur(value, true)), [value])
  const commit = () => {
    const t = parseDur(text)
    if (t != null) onChange(t)
    else setText(fmtDur(value, true))
  }
  return (
    <input
      className="time"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
      }}
    />
  )
}
