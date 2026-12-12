import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

/** Thumbnail loaded only once the row scrolls into view. */
export function Thumb({ relPath }: { relPath: string }) {
  const el = useRef<HTMLDivElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    setUrl(null)
    const node = el.current
    if (!node) return
    let alive = true
    const io = new IntersectionObserver((items) => {
      if (items.some((i) => i.isIntersecting)) {
        io.disconnect()
        void api()
          .thumbnailUrl(relPath)
          .then((u) => alive && setUrl(u))
          .catch(() => {})
      }
    })
    io.observe(node)
    return () => {
      alive = false
      io.disconnect()
    }
  }, [relPath])
  return <div className="thumb" ref={el} style={url ? { backgroundImage: `url("${url}")` } : undefined} />
}
