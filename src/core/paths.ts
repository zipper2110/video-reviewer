import path from 'node:path'

/** Folder created inside the library root that holds all of the app's own files. */
export const APP_DIR = '.video-reviewer'

export const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mov', '.m4v', '.mkv', '.avi', '.mts', '.m2ts', '.3gp', '.wmv', '.webm', '.mpg', '.mpeg', '.flv', '.vob', '.ts'
])

export function isVideoFile(name: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase())
}

export function toRel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/')
}

export function toAbs(root: string, rel: string): string {
  return path.join(root, ...rel.split('/'))
}

export function appDir(root: string): string {
  return path.join(root, APP_DIR)
}

export const projectFile = (root: string) => path.join(appDir(root), 'project.json')
export const outputDir = (root: string) => path.join(appDir(root), 'output')
export const trashDir = (root: string) => path.join(appDir(root), 'trash')
export const thumbsDir = (root: string) => path.join(appDir(root), 'thumbs')
export const previewsDir = (root: string) => path.join(appDir(root), 'previews')

/** True when `child` is `parent` or inside it. */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Containers we keep when re-encoding. Anything else (avi, wmv, 3gp, mts, webm...) is
 * written as .mp4, because those containers don't take H.264/HEVC well or at all.
 */
const KEEP_CONTAINER = new Set(['.mp4', '.mov', '.m4v', '.mkv'])

export function outputExtension(originalRel: string, reencode: boolean): string {
  const ext = path.extname(originalRel)
  if (!reencode) return ext // stream copy: same codecs, same container
  return KEEP_CONTAINER.has(ext.toLowerCase()) ? ext : '.mp4'
}
