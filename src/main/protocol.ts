import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import { isInside } from '@core/paths'

export const SCHEME = 'vr-media'

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/mp4', // Chromium plays QuickTime files fine when told they're mp4
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg'
}

/** Must run before app "ready". */
export function registerSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true } }
  ])
}

export function fileUrl(abs: string, version?: number): string {
  return `${SCHEME}://media/${encodeURIComponent(abs)}${version ? `?v=${Math.round(version)}` : ''}`
}

/**
 * Serves local files to the player with HTTP range support (needed for seeking).
 * Only files inside the currently open library are served.
 */
export function handleProtocol(getRoot: () => string | null): void {
  protocol.handle(SCHEME, async (req) => {
    const url = new URL(req.url)
    const abs = decodeURIComponent(url.pathname.slice(1))
    const root = getRoot()
    if (!root || !path.isAbsolute(abs) || !isInside(root, abs)) return new Response('Forbidden', { status: 403 })
    let st: fs.Stats
    try {
      st = await fs.promises.stat(abs)
    } catch {
      return new Response('Not found', { status: 404 })
    }
    const type = MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream'
    const range = req.headers.get('range')
    const m = range && /bytes=(\d*)-(\d*)/.exec(range)
    if (m && (m[1] || m[2])) {
      let start: number
      let end: number
      if (m[1]) {
        start = Number(m[1])
        end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
      } else {
        start = Math.max(0, st.size - Number(m[2]))
        end = st.size - 1
      }
      if (start >= st.size || start > end) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } })
      }
      const stream = fs.createReadStream(abs, { start, end })
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Accept-Ranges': 'bytes'
        }
      })
    }
    const stream = fs.createReadStream(abs)
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Length': String(st.size), 'Accept-Ranges': 'bytes' }
    })
  })
}
