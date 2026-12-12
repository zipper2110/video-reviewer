import { useRef } from 'react'
import type { TrimRange } from '@shared/types'

interface Props {
  duration: number
  time: number
  trim: TrimRange | null
  onSeek: (t: number) => void
  onChange: (t: TrimRange) => void
}

/** Timeline showing the kept range; drag the handles to change it, click to seek. */
export function TrimBar({ duration, time, trim, onSeek, onChange }: Props) {
  const bar = useRef<HTMLDivElement>(null)
  const pct = (t: number) => `${duration > 0 ? (t / duration) * 100 : 0}%`
  const toTime = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect()
    return Math.max(0, Math.min(duration, ((clientX - r.left) / r.width) * duration))
  }
  const drag = (which: 'start' | 'end') => (e: React.PointerEvent) => {
    e.stopPropagation()
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const t = toTime(ev.clientX)
      const cur = trim ?? { startSec: 0, endSec: duration }
      if (which === 'start') onChange({ startSec: Math.min(t, cur.endSec - 0.5), endSec: cur.endSec })
      else onChange({ startSec: cur.startSec, endSec: Math.max(t, cur.startSec + 0.5) })
      onSeek(t)
    }
    const up = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }
  const s = trim?.startSec ?? 0
  const en = trim?.endSec ?? duration
  return (
    <div className="trimbar" ref={bar} onPointerDown={(e) => onSeek(toTime(e.clientX))}>
      <div className="trim-cut" style={{ left: 0, width: pct(s) }} />
      <div className="trim-cut" style={{ left: pct(en), right: 0 }} />
      {trim && <div className="trim-keep" style={{ left: pct(s), width: `calc(${pct(en)} - ${pct(s)})` }} />}
      <div className="trim-handle" style={{ left: pct(s) }} onPointerDown={drag('start')} title="Drag to set the start" />
      <div className="trim-handle end" style={{ left: pct(en) }} onPointerDown={drag('end')} title="Drag to set the end" />
      <div className="playhead" style={{ left: pct(time) }} />
    </div>
  )
}
