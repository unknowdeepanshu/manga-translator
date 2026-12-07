import { useState } from 'react'
import { AlertCircle, Download, Eye, EyeOff, LoaderCircle, ScanText, Trash2 } from 'lucide-react'
import { RegionCanvas } from '../components/RegionCanvas'
import { errorMessage, imageUrl, runDetection, updateDetection } from '../services/api'
import type { DetectionResponse, Region } from '../types/api'
import { useWorkbench } from '../workbench'
import { ApiNotice, PageHeading } from './components'

export function DetectionPage() {
  const { currentImage } = useWorkbench()
  const [result, setResult] = useState<DetectionResponse | null>(null)
  const [language, setLanguage] = useState(currentImage?.source_lang ?? 'ja')
  const [minConfidence, setMinConfidence] = useState(0.3)
  const [busy, setBusy] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [showPolygons, setShowPolygons] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [actionMs, setActionMs] = useState<number | null>(null)

  const executeDetection = async () => {
    if (!currentImage) return
    setBusy(true)
    setError('')
    setSuccess('')
    const started = performance.now()
    try {
      const data = await runDetection(currentImage.image_id, language, minConfidence)
      setResult(data)
      setActionMs(Math.round(performance.now() - started))
      setSuccess(`Detection returned ${data.count} region${data.count === 1 ? '' : 's'}.`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const persistRegions = async (regions: Region[]) => {
    if (!currentImage || !result) return
    setError('')
    setSuccess('')
    try {
      const saved = await updateDetection(currentImage.image_id, regions)
      setResult({ ...result, ...saved })
      setSuccess('Detection regions saved to the local test record.')
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const addManualRegion = (polygon: number[][]) => {
    if (!result) return
    const xs = polygon.map(([x]) => x)
    const ys = polygon.map(([, y]) => y)
    const region: Region = {
      region_id: `manual_${Date.now()}`,
      polygon,
      bbox: [
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys),
      ],
      confidence: 1,
      orientation: 'manual',
      enabled: true,
    }
    void persistRegions([...result.regions, region])
    setDrawing(false)
  }

  const exportJson = () => {
    if (!result) return
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${currentImage?.image_id ?? 'detection'}-regions.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <>
      <PageHeading
        eyebrow="PHASE 4 · DETECTION"
        title="Text detection"
        description="Find text regions before recognition. Text polygons are not speech-bubble boundaries."
        action={<button className="button button-primary" disabled={!currentImage || busy} onClick={() => void executeDetection()}>{busy ? <LoaderCircle size={16} className="spin" /> : <ScanText size={16} />}{busy ? 'Detecting…' : 'Run detection'}</button>}
      />
      {!currentImage ? (
        <NoImageState />
      ) : (
        <>
          <section className="panel toolbar-panel">
            <div className="field compact-field">
              <label htmlFor="detection-language">Detection language</label>
              <select id="detection-language" value={language} onChange={(event) => setLanguage(event.target.value)}>
                <option value="ja">Japanese</option><option value="ko">Korean</option><option value="ch">Chinese</option><option value="en">English</option>
              </select>
            </div>
            <div className="field confidence-field">
              <label htmlFor="min-confidence">Minimum confidence <strong>{minConfidence.toFixed(2)}</strong></label>
              <input id="min-confidence" type="range" min="0" max="0.9" step="0.05" value={minConfidence} onChange={(event) => setMinConfidence(Number(event.target.value))} />
            </div>
            <div className="toolbar-image"><FileImageIcon /> <span>{currentImage.filename}</span></div>
            {result && <button className="button button-secondary button-small" onClick={exportJson}><Download size={14} /> Export JSON</button>}
          </section>

          <ApiNotice error={error} success={success} />

          <div className="detection-grid">
            <section className="panel image-panel">
              <div className="panel-heading">
                <div><h2>Detection overlay</h2><p>{currentImage.width} × {currentImage.height} px · {result?.tiled ? 'tiled input' : 'single image'}</p></div>
                <button className="icon-button" title={showPolygons ? 'Hide polygon overlays' : 'Show polygon overlays'} onClick={() => setShowPolygons((value) => !value)}>
                  {showPolygons ? <Eye size={16} /> : <EyeOff size={16} />}
                </button>
              </div>
              {drawing && <div className="draw-instruction"><span className="draw-dot" /> Drag on the image to add a missing text region.</div>}
              {result ? (
                <RegionCanvas
                  src={imageUrl(currentImage.original_url)}
                  width={currentImage.width}
                  height={currentImage.height}
                  regions={showPolygons ? result.regions : []}
                  drawing={drawing}
                  onDraw={addManualRegion}
                />
              ) : (
                <div className="image-empty"><img src={imageUrl(currentImage.original_url)} alt="Uploaded source page" /><span>Run detection to inspect text regions.</span></div>
              )}
              {result && (
                <div className="image-caption">
                  <span><span className="legend-swatch" /> Text region</span>
                  <span>Backend visualization: {result.visualization_url ? <a href={imageUrl(result.visualization_url)} target="_blank" rel="noreferrer">open image</a> : 'not available'}</span>
                </div>
              )}
            </section>

            <section className="panel regions-panel">
              <div className="panel-heading">
                <div><h2>Detected regions</h2><p>{result ? `${result.regions.length} regions · ${result.elapsed_ms} ms API time` : 'Run detection to populate this list'}</p></div>
                {result && <span className="small-count">{result.regions.filter((region) => region.enabled !== false).length} enabled</span>}
              </div>
              {result?.warnings?.length ? <div className="notice notice-warning compact"><AlertCircle size={15} />{result.warnings.join(' ')}</div> : null}
              {result?.regions.length ? (
                <div className="region-list">
                  {result.regions.map((region, index) => (
                    <article className={`region-card${region.enabled === false ? ' disabled' : ''}`} key={region.region_id}>
                      <label className="region-toggle">
                        <input type="checkbox" checked={region.enabled !== false} onChange={(event) => {
                          const next = result.regions.map((item) => item.region_id === region.region_id ? { ...item, enabled: event.target.checked } : item)
                          void persistRegions(next)
                        }} />
                        <span className="region-number">{String(index + 1).padStart(2, '0')}</span>
                      </label>
                      <div className="region-content">
                        <div className="region-title"><strong>{region.region_id}</strong><span className="tag">{region.orientation}</span></div>
                        <div className="region-meta"><span>{Math.round(region.confidence * 100)}% confidence</span><span>{formatBbox(region.bbox)}</span></div>
                      </div>
                      <button className="icon-button danger-icon" aria-label={`Delete ${region.region_id}`} onClick={() => void persistRegions(result.regions.filter((item) => item.region_id !== region.region_id))}><Trash2 size={15} /></button>
                    </article>
                  ))}
                </div>
              ) : result ? (
                <div className="empty-state compact-empty"><span className="empty-icon"><ScanText size={18} /></span><strong>No text regions found</strong><p>Try a different image or manually mark a missed text area.</p></div>
              ) : (
                <div className="empty-state compact-empty"><span className="empty-icon"><ScanText size={18} /></span><strong>Ready to inspect</strong><p>Detection response and regions will appear here.</p></div>
              )}
              <button className="button button-secondary manual-button" disabled={!result} onClick={() => setDrawing((value) => !value)}>
                <span className="draw-square" />{drawing ? 'Cancel manual region' : 'Draw missing region'}
              </button>
            </section>
          </div>

          {result && (
            <section className="panel response-panel">
              <div className="panel-heading"><div><h2>API response</h2><p>POST /api/v1/detection · round trip {actionMs ?? '—'} ms · engine time {result.elapsed_ms} ms</p></div></div>
              <details><summary>Inspect response JSON</summary><pre>{JSON.stringify(result, null, 2)}</pre></details>
            </section>
          )}
        </>
      )}
    </>
  )
}

function NoImageState() {
  return <div className="panel no-image-state"><span className="empty-icon"><AlertCircle size={20} /></span><strong>Select an image first</strong><p>Upload a comic page to test text detection.</p><a className="button button-primary" href="/upload">Open image upload</a></div>
}

function FileImageIcon() {
  return <span className="toolbar-file-icon"><ScanText size={14} /></span>
}

function formatBbox(bbox: number[]) {
  return bbox.length >= 4 ? `${bbox[2]} × ${bbox[3]} px` : '—'
}
