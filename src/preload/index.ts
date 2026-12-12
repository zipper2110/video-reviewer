import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '@shared/types'

const invoke =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args)

function listen<T>(channel: string) {
  return (cb: (v: T) => void) => {
    const fn = (_e: unknown, v: T) => cb(v)
    ipcRenderer.on(channel, fn)
    return () => {
      ipcRenderer.removeListener(channel, fn)
    }
  }
}

const api = {
  getSettings: invoke('getSettings'),
  saveSettings: invoke('saveSettings'),
  getTools: invoke('getTools'),
  pickFolder: invoke('pickFolder'),
  pickFfmpegDir: invoke('pickFfmpegDir'),
  openProject: invoke('openProject'),
  rescan: invoke('rescan'),
  getProject: invoke('getProject'),
  updateEntry: invoke('updateEntry'),
  mediaUrl: invoke('mediaUrl'),
  thumbnailUrl: invoke('thumbnailUrl'),
  makePreview: invoke('makePreview'),
  startExecution: invoke('startExecution'),
  stopExecution: invoke('stopExecution'),
  getExecState: invoke('getExecState'),
  acceptResult: invoke('acceptResult'),
  rejectResult: invoke('rejectResult'),
  retryFailed: invoke('retryFailed'),
  getTrashInfo: invoke('getTrashInfo'),
  emptyTrash: invoke('emptyTrash'),
  revealInExplorer: invoke('revealInExplorer'),
  getWorkspaceInfo: invoke('getWorkspaceInfo'),
  finishAndCleanUp: invoke('finishAndCleanUp'),
  onProjectChanged: listen('project'),
  onScanProgress: listen('scan'),
  onExecState: listen('exec'),
  onError: listen('error')
} as Api

contextBridge.exposeInMainWorld('api', api)
