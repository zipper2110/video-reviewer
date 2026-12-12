import type { Settings, ToolsInfo } from '@shared/types'

export function Home(props: { settings: Settings; tools: ToolsInfo | null; onOpen: (dir?: string) => void }) {
  const { settings, tools } = props
  return (
    <div className="home">
      <h1>Sift through your video archive</h1>
      <ol className="steps">
        <li>
          <b>Review.</b> Go through your videos one by one and decide: keep, delete, trim, or shrink. Nothing is changed yet.
        </li>
        <li>
          <b>Run.</b> The app applies your decisions with ffmpeg, one video at a time. Originals are kept.
        </li>
        <li>
          <b>Compare.</b> Watch the original next to the new version. Keep the new one, or throw it away and try again.
        </li>
      </ol>
      <button className="primary big" onClick={() => props.onOpen()} disabled={!tools?.ffmpeg}>
        Choose a folder…
      </button>
      {!tools && <p className="muted">Checking ffmpeg…</p>}
      {settings.recentFolders.length > 0 && (
        <div className="recent">
          <h3>Recent folders</h3>
          {settings.recentFolders.map((f) => (
            <button key={f} className="link" onClick={() => props.onOpen(f)} disabled={!tools?.ffmpeg}>
              {f}
            </button>
          ))}
        </div>
      )}
      <p className="muted small">
        The app keeps its notes, new files and removed originals in a hidden <code>.video-reviewer</code> folder inside the folder you choose.
      </p>
    </div>
  )
}
