import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { api } from '../api'

interface Props {
  relPath: string
  /** "review" falls back to a small preview; "compare" to a full-resolution one. */
  kind: 'review' | 'compare'
  controls?: boolean
  muted?: boolean
  className?: string
  onTime?: (t: number) => void
  onLoaded?: (v: HTMLVideoElement) => void
  style?: React.CSSProperties
}

/**
 * A <video> that plays the file directly, and if the built-in player can't decode it
 * (e.g. HEVC without hardware support, AVI, WMV), asks the app to make a playable copy.
 */
export const Player = forwardRef<HTMLVideoElement | null, Props>(function Player(props, ref) {
  const video = useRef<HTMLVideoElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [state, setState] = useState<'direct' | 'converting' | 'preview' | 'failed'>('direct')
  const [err, setErr] = useState<string | null>(null)
  const currentRel = useRef(props.relPath)
  currentRel.current = props.relPath
  useImperativeHandle(ref, () => video.current as HTMLVideoElement)

  useEffect(() => {
    let alive = true
    setState('direct')
    setErr(null)
    setSrc(null)
    void api()
      .mediaUrl(props.relPath)
      .then((u) => alive && setSrc(u))
      .catch((e) => alive && (setState('failed'), setErr(String(e.message ?? e))))
    return () => {
      alive = false
    }
  }, [props.relPath])

  const fallback = () => {
    if (state !== 'direct') {
      setState('failed')
      return
    }
    setState('converting')
    const rel = props.relPath
    api()
      .makePreview(rel, props.kind)
      .then((u) => {
        if (rel !== currentRel.current) return
        setSrc(u)
        setState('preview')
      })
      .catch((e) => {
        setState('failed')
        setErr(String(e.message ?? e))
      })
  }

  const onLoadedMeta = () => {
    const v = video.current
    if (!v) return
    // Chromium sometimes "plays" unsupported video as audio only, with a 0x0 picture.
    if (v.videoWidth === 0 && state === 'direct') {
      fallback()
      return
    }
    props.onLoaded?.(v)
  }

  return (
    <div className={`player ${props.className ?? ''}`} style={props.style}>
      {src && state !== 'converting' && state !== 'failed' && (
        <video
          ref={video}
          src={src}
          controls={props.controls}
          muted={props.muted}
          preload="auto"
          onError={fallback}
          onLoadedMetadata={onLoadedMeta}
          onTimeUpdate={(e) => props.onTime?.(e.currentTarget.currentTime)}
        />
      )}
      {state === 'converting' && (
        <div className="player-msg">
          This video's format can't be played directly.
          <br />
          Making a {props.kind === 'review' ? 'small preview' : 'full-quality playable copy'}… this can take a minute.
        </div>
      )}
      {state === 'failed' && <div className="player-msg error">Can't play this video. {err}</div>}
      {state === 'preview' && <div className="player-tag">{props.kind === 'review' ? 'preview copy' : 'playable copy'}</div>}
    </div>
  )
})
