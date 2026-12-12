import { useEffect, useRef } from 'react'

/** A point on the picture, as a fraction of the video's own width and height (0..1). */
export interface NormPoint {
  x: number
  y: number
}

/** Where the picture is drawn inside a <video> with object-fit: contain, in screen pixels. */
export function contentRect(v: HTMLVideoElement) {
  const r = v.getBoundingClientRect()
  const vw = v.videoWidth
  const vh = v.videoHeight
  if (!vw || !vh || !r.width || !r.height) return null
  const s = Math.min(r.width / vw, r.height / vh)
  return { left: r.left + (r.width - vw * s) / 2, top: r.top + (r.height - vh * s) / 2, scale: s, vw, vh }
}

/** Converts a mouse position to a point on the picture, or null when outside it. */
export function toNorm(v: HTMLVideoElement | null, clientX: number, clientY: number): NormPoint | null {
  if (!v) return null
  const c = contentRect(v)
  if (!c) return null
  const x = (clientX - c.left) / (c.vw * c.scale)
  const y = (clientY - c.top) / (c.vh * c.scale)
  return x < 0 || y < 0 || x > 1 || y > 1 ? null : { x, y }
}

/**
 * A round magnifier over `video` at the given picture point. Pixels are drawn without
 * smoothing so compression artifacts stay visible. Redraws every frame, so it also works
 * while playing.
 */
export function Loupe(props: {
  video: React.RefObject<HTMLVideoElement | null>
  point: NormPoint | null
  zoom: number
  radius: number
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { point, zoom, radius } = props

  useEffect(() => {
    const cv = canvas.current
    if (!cv || !point) return
    const dpr = window.devicePixelRatio || 1
    const size = radius * 2
    cv.width = Math.round(size * dpr)
    cv.height = Math.round(size * dpr)
    const ctx = cv.getContext('2d')!
    let raf = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const v = props.video.current
      const c = v && contentRect(v)
      if (!v || !c) {
        cv.style.display = 'none'
        return
      }
      const cx = c.left + point.x * c.vw * c.scale
      const cy = c.top + point.y * c.vh * c.scale
      cv.style.display = 'block'
      cv.style.left = `${cx - radius}px`
      cv.style.top = `${cy - radius}px`
      // Source pixels covered by the loupe: the on-screen size divided by the magnification.
      const srcSize = size / (c.scale * zoom)
      const sx = point.x * c.vw - srcSize / 2
      const sy = point.y * c.vh - srcSize / 2
      ctx.imageSmoothingEnabled = false
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, cv.width, cv.height)
      try {
        ctx.drawImage(v, sx, sy, srcSize, srcSize, 0, 0, cv.width, cv.height)
      } catch {
        /* frame not ready */
      }
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [point, zoom, radius, props.video])

  if (!point) return null
  return <canvas ref={canvas} className="loupe" style={{ width: radius * 2, height: radius * 2 }} />
}
