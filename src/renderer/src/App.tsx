import { useEffect, useMemo, useState } from 'react'
import type { ExecState, Project, ScanProgress, Settings, ToolsInfo } from '@shared/types'
import { api, fmtBytes, statusOf } from './api'
import { Home } from './views/Home'
import { Review } from './views/Review'
import { Run } from './views/Run'
import { Compare } from './views/Compare'
import { SettingsView } from './views/Settings'

type Tab = 'review' | 'run' | 'compare' | 'settings'

export function App() {
  const [project, setProject] = useState<Project | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [tools, setTools] = useState<ToolsInfo | null>(null)
  const [scan, setScan] = useState<ScanProgress | null>(null)
  const [exec, setExec] = useState<ExecState | null>(null)
  const [tab, setTab] = useState<Tab>('review')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void api().getSettings().then(setSettings)
    void api().getTools().then(setTools)
    void api().getProject().then(setProject)
    const offs = [
      api().onProjectChanged(setProject),
      api().onScanProgress(setScan),
      api().onExecState(setExec),
      api().onError(setError)
    ]
    return () => offs.forEach((f) => f())
  }, [])

  const counts = useMemo(() => {
    const c = { todo: 0, ready: 0, planned: 0, total: 0, bytes: 0 }
    if (!project) return c
    for (const e of Object.values(project.entries)) {
      if (e.missing) continue
      const s = statusOf(e)
      if (s === 'deleted') continue
      c.total++
      c.bytes += s === 'replaced' ? 0 : e.size
      if (s === 'todo') c.todo++
      if (s === 'ready') c.ready++
      if (s === 'delete' || s === 'process') c.planned++
    }
    return c
  }, [project])

  const openFolder = async (root?: string) => {
    const dir = root ?? (await api().pickFolder())
    if (!dir) return
    try {
      setError(null)
      setScan({ phase: 'listing', found: 0, probed: 0 })
      setProject(await api().openProject(dir))
      setTab('review')
      setSettings(await api().getSettings())
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const saveSettings = async (s: Settings) => {
    setSettings(await api().saveSettings(s))
    setTools(await api().getTools())
  }

  if (!settings) return null

  const scanning = scan && scan.phase !== 'done'
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Video Reviewer</div>
        {project && (
          <>
            <button className="folder" onClick={() => openFolder()} title="Open another folder">
              {project.root}
            </button>
            <nav className="tabs">
              <button className={tab === 'review' ? 'active' : ''} onClick={() => setTab('review')}>
                1. Review {counts.todo > 0 && <span className="badge">{counts.todo}</span>}
              </button>
              <button className={tab === 'run' ? 'active' : ''} onClick={() => setTab('run')}>
                2. Run {exec?.running ? <span className="badge live">running</span> : counts.planned > 0 && <span className="badge">{counts.planned}</span>}
              </button>
              <button className={tab === 'compare' ? 'active' : ''} onClick={() => setTab('compare')}>
                3. Compare {counts.ready > 0 && <span className="badge">{counts.ready}</span>}
              </button>
            </nav>
          </>
        )}
        <div className="spacer" />
        {project && (
          <span className="muted small">
            {counts.total} videos · {fmtBytes(counts.bytes)}
          </span>
        )}
        <button className={`ghost ${tab === 'settings' ? 'active' : ''}`} onClick={() => setTab(tab === 'settings' ? 'review' : 'settings')}>
          Settings
        </button>
      </header>
      {error && (
        <div className="error-bar" onClick={() => setError(null)}>
          {error} <span className="muted">(click to dismiss)</span>
        </div>
      )}
      {tools?.error && tab !== 'settings' && (
        <div className="error-bar" onClick={() => setTab('settings')}>
          {tools.error} <u>Open Settings</u>
        </div>
      )}
      {scanning && (
        <div className="scan-bar">
          {scan!.phase === 'listing'
            ? `Looking for videos… ${scan!.found} found`
            : `Reading video details ${scan!.probed} / ${scan!.found}`}
        </div>
      )}
      <main className="content">
        {tab === 'settings' ? (
          <SettingsView settings={settings} tools={tools} onSave={saveSettings} />
        ) : !project ? (
          <Home settings={settings} tools={tools} onOpen={openFolder} />
        ) : tab === 'review' ? (
          <Review project={project} settings={settings} tools={tools} onError={setError} />
        ) : tab === 'run' ? (
          <Run
            project={project}
            exec={exec}
            tools={tools}
            onError={setError}
            onGoCompare={() => setTab('compare')}
            onClosed={() => {
              setProject(null)
              setScan(null)
            }}
          />
        ) : (
          <Compare project={project} settings={settings} onError={setError} />
        )}
      </main>
    </div>
  )
}
