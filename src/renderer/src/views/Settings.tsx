import { useEffect, useState } from 'react'
import type { EncoderId, QualityPreset, Settings, ToolsInfo } from '@shared/types'
import { api } from '../api'

const ENCODER_LABEL: Record<EncoderId, string> = {
  hevc_nvenc: 'HEVC, NVIDIA GPU (fast)',
  hevc_qsv: 'HEVC, Intel GPU (fast)',
  hevc_amf: 'HEVC, AMD GPU (fast)',
  libx265: 'HEVC, CPU (slow, best quality per MB)',
  h264_nvenc: 'H.264, NVIDIA GPU',
  h264_qsv: 'H.264, Intel GPU',
  h264_amf: 'H.264, AMD GPU',
  libx264: 'H.264, CPU (most compatible)'
}

export function SettingsView(props: { settings: Settings; tools: ToolsInfo | null; onSave: (s: Settings) => Promise<void> }) {
  const [s, setS] = useState(props.settings)
  const [saving, setSaving] = useState(false)
  useEffect(() => setS(props.settings), [props.settings])
  const t = props.tools
  const dirty = JSON.stringify(s) !== JSON.stringify(props.settings)
  const save = async () => {
    setSaving(true)
    try {
      await props.onSave(s)
    } finally {
      setSaving(false)
    }
  }
  const r = s.defaultReencode
  return (
    <div className="settings card">
      <h2>Settings</h2>

      <h3>ffmpeg</h3>
      {t ? (
        t.ffmpeg ? (
          <p className="small">
            Using <code>{t.ffmpeg}</code>
            <br />
            <span className="muted">{t.version}</span>
          </p>
        ) : (
          <p className="hot">{t.error}</p>
        )
      ) : (
        <p className="muted">Checking…</p>
      )}
      <div className="row-buttons">
        <input readOnly value={s.ffmpegDir || '(auto: bundled copy, then PATH)'} className="grow" />
        <button
          onClick={async () => {
            const d = await api().pickFfmpegDir()
            if (d) setS({ ...s, ffmpegDir: d })
          }}
        >
          Choose folder…
        </button>
        {s.ffmpegDir && (
          <button className="ghost" onClick={() => setS({ ...s, ffmpegDir: '' })}>
            Use automatic
          </button>
        )}
      </div>

      <h3>Encoder</h3>
      <select value={s.encoder} onChange={(e) => setS({ ...s, encoder: e.target.value as Settings['encoder'] })}>
        <option value="auto">Automatic{t?.chosenEncoder && s.encoder === 'auto' ? ` (${ENCODER_LABEL[t.chosenEncoder]})` : ''}</option>
        {(t?.encoders ?? []).map((e) => (
          <option key={e} value={e}>
            {ENCODER_LABEL[e]}
          </option>
        ))}
      </select>
      <p className="muted small">Only encoders that actually worked on this computer are listed. GPU encoders are many times faster; the CPU ones squeeze a bit more quality into each megabyte.</p>

      <h3>Default when you turn on “Shrink”</h3>
      <div className="reencode inline">
        <label>
          Resolution
          <select value={r.shortSide ?? ''} onChange={(e) => setS({ ...s, defaultReencode: { ...r, shortSide: e.target.value ? Number(e.target.value) : null } })}>
            <option value="">Keep</option>
            {[2160, 1440, 1080, 720].map((v) => (
              <option key={v} value={v}>
                {v}p
              </option>
            ))}
          </select>
        </label>
        <label>
          Frame rate
          <select value={r.fps ?? ''} onChange={(e) => setS({ ...s, defaultReencode: { ...r, fps: e.target.value ? Number(e.target.value) : null } })}>
            <option value="">Keep</option>
            {[60, 30, 25, 24].map((v) => (
              <option key={v} value={v}>
                {v} fps
              </option>
            ))}
          </select>
        </label>
        <label>
          Quality
          <select
            value={r.quality.mode === 'preset' ? r.quality.preset : 'balanced'}
            onChange={(e) => setS({ ...s, defaultReencode: { ...r, quality: { mode: 'preset', preset: e.target.value as QualityPreset } } })}
          >
            <option value="high">High</option>
            <option value="balanced">Balanced</option>
            <option value="small">Small</option>
          </select>
        </label>
      </div>

      <h3>Reviewing</h3>
      <label className="check">
        <input type="checkbox" checked={s.autoAdvance} onChange={(e) => setS({ ...s, autoAdvance: e.target.checked })} /> Jump to the next video after Keep or Delete
      </label>

      <h3>Compare magnifier</h3>
      <div className="reencode inline">
        <label>
          Magnification
          <select value={s.magnifierZoom} onChange={(e) => setS({ ...s, magnifierZoom: Number(e.target.value) })}>
            {[2, 3, 4, 6, 8, 12, 16].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
        </label>
        <label>
          Radius (px)
          <input
            type="number"
            min={30}
            max={300}
            step={10}
            value={s.magnifierRadius}
            onChange={(e) => setS({ ...s, magnifierRadius: Math.min(300, Math.max(30, Number(e.target.value) || 70)) })}
          />
        </label>
      </div>

      <div className="row-buttons" style={{ marginTop: 24 }}>
        <button className="primary" disabled={!dirty || saving} onClick={save}>
          {saving ? 'Saving… (testing encoders)' : 'Save'}
        </button>
      </div>
    </div>
  )
}
