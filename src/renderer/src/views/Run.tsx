import { useEffect, useMemo, useState } from 'react'
import type { ExecState, Project, ToolsInfo, TrashInfo, VideoEntry } from '@shared/types'
import { api, fileName, fmtBytes, fmtDur, folderName, statusOf } from '../api'

function describePlan(e: VideoEntry): string {
  if (e.verdict === 'delete') return 'Delete'
  const parts: string[] = []
  const p = e.plan
  if (p.trim) parts.push(`Trim ${fmtDur(p.trim.startSec)}–${fmtDur(p.trim.endSec)}`)
  if (p.reencode) {
    const r = p.reencode
    const bits = [r.shortSide ? `${r.shortSide}p` : null, r.fps ? `${r.fps}fps` : null, r.quality.mode === 'preset' ? r.quality.preset : `${r.quality.kbps} kbps`].filter(Boolean)
    parts.push(`Shrink (${bits.join(', ')})`)
  }
  return parts.join(' + ')
}

/** Seconds of video that have to be encoded (trim-only jobs are near-instant). */
function workSeconds(e: VideoEntry): number {
  if (e.verdict !== 'process' || !e.plan.reencode) return 0
  const d = e.probe?.durationSec ?? 0
  return e.plan.trim ? Math.max(0, Math.min(e.plan.trim.endSec, d) - e.plan.trim.startSec) : d
}

export function Run(props: {
  project: Project
  exec: ExecState | null
  tools: ToolsInfo | null
  onError: (m: string) => void
  onGoCompare: () => void
  onClosed: () => void
}) {
  const { project } = props
  const [exec, setExec] = useState<ExecState | null>(props.exec)
  const [trash, setTrash] = useState<TrashInfo | null>(null)
  useEffect(() => setExec(props.exec), [props.exec])
  useEffect(() => {
    void api().getExecState().then(setExec)
  }, [])
  useEffect(() => {
    void api().getTrashInfo().then(setTrash)
  }, [project])

  const entries = useMemo(() => Object.values(project.entries).filter((e) => !e.missing), [project])
  const queue = useMemo(
    () =>
      entries
        .filter((e) => {
          const s = statusOf(e)
          return s === 'delete' || (s === 'process' && (e.plan.trim || e.plan.reencode)) || s === 'running'
        })
        .sort((a, b) => (a.verdict === b.verdict ? a.relPath.localeCompare(b.relPath) : a.verdict === 'delete' ? -1 : 1)),
    [entries]
  )
  const failed = entries.filter((e) => statusOf(e) === 'failed')
  const ready = entries.filter((e) => statusOf(e) === 'ready')
  const delCount = queue.filter((e) => e.verdict === 'delete').length
  const delBytes = queue.filter((e) => e.verdict === 'delete').reduce((a, e) => a + e.size, 0)
  const procCount = queue.length - delCount
  const encSeconds = queue.reduce((a, e) => a + workSeconds(e), 0)

  const running = !!exec?.running
  const cur = exec?.currentRelPath ? project.entries[exec.currentRelPath] : null
  const curDur = cur ? workSeconds(cur) || cur.probe?.durationSec || 0 : 0
  const eta = cur && exec?.speed && exec.speed > 0 ? ((1 - exec.currentProgress) * curDur) / exec.speed : null

  const start = async () => {
    try {
      await api().startExecution()
    } catch (e) {
      props.onError((e as Error).message)
    }
  }

  const emptyTrash = async () => {
    if (!trash) return
    const ok = window.confirm(
      `Permanently delete ${trash.files} file(s), ${fmtBytes(trash.bytes)}?\n\nThese are the videos you deleted and the originals replaced by optimized versions. This can't be undone.`
    )
    if (ok) setTrash(await api().emptyTrash())
  }

  const finish = async () => {
    try {
      const w = await api().getWorkspaceInfo()
      const lines = [
        `This permanently deletes the app's working folder:\n${project.root}\\.video-reviewer`,
        '',
        `• ${fmtBytes(w.bytes)} in ${w.files} file(s), including the trash (${w.trash.files} video(s), ${fmtBytes(w.trash.bytes)}): deleted videos and replaced originals will be gone for good.`,
        w.pendingResults > 0
          ? `• ${w.pendingResults} new version(s) still waiting on the Compare tab will be thrown away (their originals stay as they are).`
          : null,
        '• All your decisions for videos you haven\'t run yet are forgotten.',
        '',
        'Your videos in the library are not touched. Continue?'
      ].filter((l) => l !== null)
      if (!window.confirm(lines.join('\n'))) return
      await api().finishAndCleanUp()
      props.onClosed()
    } catch (e) {
      props.onError((e as Error).message)
    }
  }

  return (
    <div className="run">
      <section className="card">
        <h2>Run your decisions</h2>
        {queue.length === 0 && !running ? (
          <p className="muted">Nothing is queued. Mark videos for deletion or optimizing on the Review tab.</p>
        ) : (
          <p>
            {delCount > 0 && (
              <>
                <b>{delCount}</b> to delete ({fmtBytes(delBytes)}).{' '}
              </>
            )}
            {procCount > 0 && (
              <>
                <b>{procCount}</b> to optimize{encSeconds > 0 && <>, {fmtDur(encSeconds)} of video to re-encode</>}.
              </>
            )}
          </p>
        )}
        <p className="muted small">
          Deleted videos and replaced originals go to the app's trash folder (<code>.video-reviewer/trash</code>), not straight to oblivion.
          Re-encoded videos wait for you on the Compare tab; trim-only ones are lossless and replace the original right away. Encoder: <b>{props.tools?.chosenEncoder ?? 'none'}</b>.
        </p>
        <div className="row-buttons">
          {running ? (
            <button className="danger" onClick={() => api().stopExecution()} disabled={exec?.stopRequested}>
              {exec?.stopRequested ? 'Stopping…' : 'Stop'}
            </button>
          ) : (
            <button className="primary big" onClick={start} disabled={queue.length === 0}>
              Start
            </button>
          )}
          {ready.length > 0 && (
            <button onClick={props.onGoCompare}>
              {ready.length} ready to compare →
            </button>
          )}
        </div>
        {running && (
          <div className="progress-block">
            <div className="muted small">
              {exec!.done} of {exec!.total} done
            </div>
            <div className="progress">
              <div style={{ width: `${(exec!.total ? exec!.done / exec!.total : 0) * 100}%` }} />
            </div>
            {cur && (
              <>
                <div className="current">
                  <b>{fileName(cur.relPath)}</b> <span className="muted small">{describePlan(cur)}</span>
                </div>
                <div className="progress thin">
                  <div style={{ width: `${exec!.currentProgress * 100}%` }} />
                </div>
                <div className="muted small">
                  {Math.round(exec!.currentProgress * 100)}%{exec!.speed ? ` · ${exec!.speed.toFixed(2)}× realtime` : ''}
                  {eta != null && ` · about ${fmtDur(eta)} left for this video`}
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {failed.length > 0 && (
        <section className="card">
          <h3>Failed ({failed.length})</h3>
          {failed.map((e) => (
            <div key={e.relPath} className="qrow">
              <div>
                <b>{fileName(e.relPath)}</b> <span className="muted small">{folderName(e.relPath)}</span>
                <pre className="err">{e.job?.error}</pre>
              </div>
              <div className="row-buttons">
                <button onClick={() => api().retryFailed(e.relPath)}>Retry</button>
                <button className="ghost" onClick={() => api().rejectResult(e.relPath)}>
                  Back to review
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {queue.length > 0 && (
        <section className="card">
          <h3>Queue</h3>
          {queue.map((e) => (
            <div key={e.relPath} className={`qrow ${exec?.currentRelPath === e.relPath ? 'active' : ''}`}>
              <div>
                <b>{fileName(e.relPath)}</b> <span className="muted small">{folderName(e.relPath)}</span>
              </div>
              <div className="muted small">
                {describePlan(e)} · {fmtBytes(e.size)}
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="card">
        <h3>App trash</h3>
        <p className="muted small">
          {trash ? `${trash.files} file(s), ${fmtBytes(trash.bytes)}.` : '…'} Empty it once you're sure, to actually free the space.
        </p>
        <button className="danger" onClick={emptyTrash} disabled={!trash || trash.files === 0 || running}>
          Empty trash…
        </button>
      </section>

      <section className="card">
        <h3>Finished with this folder?</h3>
        <p className="muted small">
          Removes everything the app keeps in <code>.video-reviewer</code>: the trash, results waiting for comparison, previews, thumbnails and your
          notes. Nothing is left behind in your library. Your videos stay as they are.
        </p>
        <button className="danger" onClick={finish} disabled={running}>
          Finish and clean up…
        </button>
      </section>
    </div>
  )
}
