import path from 'node:path'
import fs from 'node:fs'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { EncoderId, Plan, Settings, ToolsInfo, Verdict } from '@shared/types'
import { Library } from '@core/library'
import { toAbs } from '@core/paths'
import { getToolsInfo, type ToolPaths } from '@core/tools'
import { fileUrl, handleProtocol, registerSchemePrivileges } from './protocol'
import { loadSettings, saveSettings } from './settings'

registerSchemePrivileges()

let win: BrowserWindow | null = null
let settings: Settings
let lib: Library | null = null
let toolPaths: ToolPaths | null = null
let toolsInfo: ToolsInfo | null = null
let toolsPromise: Promise<ToolsInfo> | null = null

/** ffmpeg shipped with the installer (see .github/workflows/build.yml), or vendor/ffmpeg in dev. */
function bundledFfmpegDir(): string | null {
  const dir = app.isPackaged ? path.join(process.resourcesPath, 'ffmpeg') : path.join(app.getAppPath(), 'vendor', 'ffmpeg')
  return fs.existsSync(dir) ? dir : null
}

function refreshTools(): Promise<ToolsInfo> {
  toolsPromise = getToolsInfo(settings.ffmpegDir, bundledFfmpegDir(), settings.encoder).then((r) => {
    toolPaths = r.paths
    toolsInfo = r.info
    return r.info
  })
  return toolsPromise
}

const send = (channel: string, payload: unknown) => win?.webContents.send(channel, payload)

function requireLib(): Library {
  if (!lib) throw new Error('No folder is open')
  return lib
}

async function openLibrary(root: string): Promise<Library> {
  if (lib?.exec.running) throw new Error('Stop the running execution before switching folders')
  await toolsPromise
  if (lib) {
    await lib.flush().catch(() => {})
    lib.dispose() // also stops a scan that may still be running
  }
  lib = await Library.open(root, () => toolPaths, () => (toolsInfo?.chosenEncoder ?? null) as EncoderId | null)
  lib.on('project', (p) => send('project', p))
  lib.on('scan', (p) => send('scan', p))
  lib.on('exec', (s) => send('exec', s))
  settings.recentFolders = [lib.root, ...settings.recentFolders.filter((f) => f !== lib!.root)].slice(0, 8)
  saveSettings(settings)
  return lib
}

function registerIpc(): void {
  const h = (channel: string, fn: (...args: any[]) => unknown) => // eslint-disable-line @typescript-eslint/no-explicit-any
    ipcMain.handle(channel, (_e, ...args) => fn(...args))

  h('getSettings', () => settings)
  h('saveSettings', async (s: Settings) => {
    const toolsChanged = s.ffmpegDir !== settings.ffmpegDir || s.encoder !== settings.encoder
    settings = s
    saveSettings(s)
    if (toolsChanged) await refreshTools()
    return settings
  })
  h('getTools', () => toolsPromise ?? refreshTools())
  h('pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], title: 'Choose your video folder' })
    return r.canceled ? null : r.filePaths[0]
  })
  h('pickFfmpegDir', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], title: 'Folder with ffmpeg.exe and ffprobe.exe' })
    return r.canceled ? null : r.filePaths[0]
  })
  h('openProject', async (root: string) => {
    const l = await openLibrary(root)
    void l.scan().catch((e) => send('error', String(e?.message ?? e)))
    return l.project
  })
  h('rescan', async () => {
    const l = requireLib()
    await l.scan()
    return l.project
  })
  h('getProject', () => lib?.project ?? null)
  h('updateEntry', (rel: string, patch: { verdict?: Verdict; plan?: Plan }) => requireLib().updateEntry(rel, patch))
  h('mediaUrl', async (rel: string) => {
    const abs = toAbs(requireLib().root, rel)
    const st = await fs.promises.stat(abs)
    return fileUrl(abs, st.mtimeMs + st.size)
  })
  h('thumbnailUrl', async (rel: string) => {
    const f = await requireLib().thumbnail(rel)
    return f ? fileUrl(f) : null
  })
  h('makePreview', async (rel: string, kind: 'review' | 'compare') => fileUrl(await requireLib().preview(rel, kind)))
  h('startExecution', () => {
    void requireLib()
      .execute()
      .catch((e) => send('error', String(e?.message ?? e)))
  })
  h('stopExecution', () => requireLib().stop())
  h('getExecState', () => requireLib().exec)
  h('acceptResult', (rel: string) => requireLib().accept(rel))
  h('rejectResult', (rel: string) => requireLib().reject(rel))
  h('retryFailed', (rel: string) => requireLib().retry(rel))
  h('getTrashInfo', () => requireLib().trashInfo())
  h('emptyTrash', () => requireLib().emptyTrash())
  h('getWorkspaceInfo', () => requireLib().workspaceInfo())
  h('finishAndCleanUp', async () => {
    const l = requireLib()
    await l.finishAndCleanUp()
    lib = null
  })
  h('revealInExplorer', (rel: string) => shell.showItemInFolder(toAbs(requireLib().root, rel)))
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#16181d',
    title: 'Video Reviewer',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    }
  })
  win.on('close', (e) => {
    if (lib?.exec.running) {
      const choice = dialog.showMessageBoxSync(win!, {
        type: 'warning',
        buttons: ['Keep running', 'Stop and quit'],
        defaultId: 0,
        cancelId: 0,
        message: 'Videos are still being processed.',
        detail: 'If you quit now, the current video is cancelled and stays in the queue for next time.'
      })
      if (choice === 0) e.preventDefault()
      else lib.stop()
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  settings = loadSettings()
  void refreshTools()
  handleProtocol(() => lib?.root ?? null)
  registerIpc()
  createWindow()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting || !lib) return
  // Wait for the last decisions to be written (and a stopped encode to clean up) before exiting.
  e.preventDefault()
  quitting = true
  const l = lib
  if (l.exec.running) l.stop()
  const waitIdle = async () => {
    for (let i = 0; i < 50 && l.exec.running; i++) await new Promise((r) => setTimeout(r, 100))
  }
  void waitIdle()
    .then(() => l.flush())
    .catch(() => {})
    .finally(() => app.exit(0))
})

app.on('window-all-closed', () => app.quit())
