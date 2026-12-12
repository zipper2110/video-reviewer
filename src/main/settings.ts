import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type { Settings } from '@shared/types'

export const DEFAULT_SETTINGS: Settings = {
  ffmpegDir: '',
  encoder: 'auto',
  defaultReencode: { shortSide: 1080, fps: null, quality: { mode: 'preset', preset: 'balanced' } },
  recentFolders: [],
  autoAdvance: true,
  magnifierZoom: 4,
  magnifierRadius: 70
}

const file = () => path.join(app.getPath('userData'), 'settings.json')

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'))
    return { ...DEFAULT_SETTINGS, ...raw, defaultReencode: { ...DEFAULT_SETTINGS.defaultReencode, ...raw.defaultReencode } }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(s: Settings): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), JSON.stringify(s, null, 2))
}
