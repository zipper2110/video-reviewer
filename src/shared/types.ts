// Types shared by the main process, the preload bridge and the UI.

export interface ProbeInfo {
  durationSec: number
  /** Display size, i.e. after applying rotation metadata. */
  width: number
  height: number
  fps: number
  videoCodec: string
  /** e.g. yuv420p, yuv420p10le */
  pixFmt: string
  bitDepth: number
  /** Overall bitrate in bits per second. */
  bitrate: number
  /** Video stream bitrate in bits per second (falls back to overall bitrate). */
  videoBitrate: number
  audioCodec: string | null
  /** Codecs of all audio tracks (audioCodec is the first one). */
  audioCodecs?: string[]
  audioChannels: number | null
  rotation: number
  /** ISO string from container metadata, if any. */
  creationTime: string | null
  /** Any color transfer that signals HDR (smpte2084 / arib-std-b67). */
  hdr: boolean
  colorPrimaries: string | null
  colorTransfer: string | null
  colorSpace: string | null
  formatName: string
  /** Container-level tags (creation_time, location, make, model, ...). */
  tags: Record<string, string>
}

export type QualityPreset = 'high' | 'balanced' | 'small'

export type QualitySetting =
  | { mode: 'preset'; preset: QualityPreset }
  | { mode: 'bitrate'; kbps: number }

export interface ReencodeSettings {
  /** Target short side in pixels (1080 = 1080p), or null to keep the source size. */
  shortSide: number | null
  /** Target frame rate, or null to keep the source frame rate. */
  fps: number | null
  quality: QualitySetting
}

export interface TrimRange {
  startSec: number
  endSec: number
}

export type Verdict = 'none' | 'keep' | 'delete' | 'process'

export interface Plan {
  trim: TrimRange | null
  reencode: ReencodeSettings | null
}

export type JobStatus =
  | 'running'
  /** Output produced; waiting for the user to compare and accept or reject. */
  | 'ready'
  | 'failed'
  /** Finished for good: deleted, or the new file replaced the original. */
  | 'done'

export interface Job {
  status: JobStatus
  progress: number
  /** Path of the produced file, relative to the library root. */
  outputRelPath?: string
  outputSize?: number
  outputProbe?: ProbeInfo
  error?: string
  startedAt?: string
  finishedAt?: string
  /** Snapshot of the plan the output was produced with. */
  plan?: Plan
  /** Encoder used, e.g. hevc_nvenc or "copy". */
  encoder?: string
  /** For done jobs: what happened. */
  outcome?: 'deleted' | 'replaced'
  /** Where the original now lives (inside the app's trash folder), relative to root. */
  trashedRelPath?: string
  /** Final location of the replacement file, relative to root. */
  finalRelPath?: string
  /**
   * Written to disk before an accept starts moving files, so an interrupted accept can be
   * finished or rolled back the next time the folder is opened.
   */
  accepting?: { trashRelPath: string; finalRelPath: string }
}

export interface VideoEntry {
  /** Path relative to the library root, using forward slashes. Also the id. */
  relPath: string
  size: number
  mtimeMs: number
  probe?: ProbeInfo
  probeError?: string
  verdict: Verdict
  plan: Plan
  job?: Job
  /** True when the file is no longer found on disk at rescan time. */
  missing?: boolean
}

export interface Project {
  version: 1
  root: string
  createdAt: string
  updatedAt: string
  entries: Record<string, VideoEntry>
}

export type EncoderId =
  | 'libx265'
  | 'libx264'
  | 'hevc_nvenc'
  | 'h264_nvenc'
  | 'hevc_qsv'
  | 'h264_qsv'
  | 'hevc_amf'
  | 'h264_amf'

export interface Settings {
  /** Folder containing ffmpeg and ffprobe, or empty to auto-detect. */
  ffmpegDir: string
  encoder: EncoderId | 'auto'
  defaultReencode: ReencodeSettings
  recentFolders: string[]
  /** Jump to the next unreviewed video after Keep/Delete. */
  autoAdvance: boolean
  /** Compare tab magnifier: how much it enlarges, and its radius in screen pixels. */
  magnifierZoom: number
  magnifierRadius: number
}

export interface ToolsInfo {
  ffmpeg: string | null
  ffprobe: string | null
  version: string | null
  encoders: EncoderId[]
  chosenEncoder: EncoderId | null
  error?: string
}

export interface ScanProgress {
  phase: 'listing' | 'probing' | 'done'
  found: number
  probed: number
  current?: string
}

export interface ExecState {
  running: boolean
  currentRelPath: string | null
  /** 0..1 progress of the current file. */
  currentProgress: number
  /** Encoding speed multiplier reported by ffmpeg, e.g. 2.5 (= 2.5x realtime). */
  speed: number | null
  done: number
  total: number
  stopRequested: boolean
}

export interface TrashInfo {
  files: number
  bytes: number
}

/** API exposed to the renderer through the preload bridge. */
export interface Api {
  getSettings(): Promise<Settings>
  saveSettings(s: Settings): Promise<Settings>
  getTools(): Promise<ToolsInfo>
  pickFolder(): Promise<string | null>
  pickFfmpegDir(): Promise<string | null>
  openProject(root: string): Promise<Project>
  rescan(): Promise<Project>
  getProject(): Promise<Project | null>
  updateEntry(relPath: string, patch: { verdict?: Verdict; plan?: Plan }): Promise<VideoEntry>
  mediaUrl(relPath: string): Promise<string>
  thumbnailUrl(relPath: string): Promise<string | null>
  /** Returns a media URL of a copy the player can decode. */
  makePreview(relPath: string, kind: 'review' | 'compare'): Promise<string>
  startExecution(): Promise<void>
  stopExecution(): Promise<void>
  getExecState(): Promise<ExecState>
  acceptResult(relPath: string): Promise<VideoEntry>
  rejectResult(relPath: string): Promise<VideoEntry>
  retryFailed(relPath: string): Promise<VideoEntry>
  getTrashInfo(): Promise<TrashInfo>
  emptyTrash(): Promise<TrashInfo>
  revealInExplorer(relPath: string): Promise<void>
  /** Size of the app's working folder, and how many results are still waiting in Compare. */
  getWorkspaceInfo(): Promise<{ files: number; bytes: number; pendingResults: number; trash: TrashInfo }>
  /** Deletes the whole .video-reviewer folder (trash included) and closes the folder. */
  finishAndCleanUp(): Promise<void>
  onProjectChanged(cb: (p: Project) => void): () => void
  onScanProgress(cb: (p: ScanProgress) => void): () => void
  onExecState(cb: (s: ExecState) => void): () => void
  onError(cb: (message: string) => void): () => void
}
