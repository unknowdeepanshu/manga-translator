import { useEffect, useState } from 'react'
import { AlertCircle, Download, LoaderCircle, Play, RotateCw, Save, WandSparkles } from 'lucide-react'
import { RegionCanvas } from '../components/RegionCanvas'
import {
  errorMessage,
  getFonts,
  getSavedArtifact,
  imageUrl,
  isNotFoundError,
  renderImage,
  rerunPipelineStage,
  runBubbles,
  runPanels,
  runPipeline,
  runPreprocess,
  runTextRemoval,
  translateImage,
  updateBubbles,
  updatePanels,
  updateTranslation,
} from '../services/api'
import type {
  Bubble,
  BubbleResponse,
  DetectionResponse,
  OcrResponse,
  Panel,
  PanelResponse,
  PipelineResponse,
  PreprocessResponse,
  Region,
  RenderResponse,
  TextRemovalResponse,
  TranslationLine,
  TranslationResponse,
} from '../types/api'
import { useWorkbench } from '../workbench'
import { ApiNotice, PageHeading } from './components'

export function PreprocessingPage() {
  const { currentImage } = useWorkbench()
  const [result, setResult] = useState<PreprocessResponse | null>(null)
  const [options, setOptions] = useState({
    grayscale: false,
    contrast: 1.4,
    denoise: false,
    sharpen: false,
    upscale: 1,
    threshold: 'none',
    correct_orientation: false,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async () => {
    if (!currentImage) return
    setBusy(true)
    setError('')
    try {
      setResult(await runPreprocess(currentImage.image_id, options))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const setOption = <K extends keyof typeof options>(key: K, value: (typeof options)[K]) => {
    setOptions((current) => ({ ...current, [key]: value }))
  }

  return (
    <>
      <PageHeading eyebrow="IMAGE PREPARATION" title="Preprocessing playground" description="Try OCR-friendly image variants without changing the saved original." action={<button className="button button-primary" disabled={!currentImage || busy} onClick={() => void run()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Play size={15} />}{busy ? 'Processing…' : 'Run preprocessing'}</button>} />
      {!currentImage ? <NoSelectedImage /> : (
        <>
          <div className="panel options-panel">
            <div className="panel-heading"><div><h2>Preprocessing options</h2><p>Changes apply only to this run</p></div><WandSparkles size={18} className="muted-icon" /></div>
            <div className="options-grid">
              <Toggle label="Grayscale" checked={options.grayscale} onChange={(v) => setOption('grayscale', v)} />
              <Toggle label="Denoise" checked={options.denoise} onChange={(v) => setOption('denoise', v)} />
              <Toggle label="Sharpen" checked={options.sharpen} onChange={(v) => setOption('sharpen', v)} />
              <Toggle label="Correct orientation" checked={options.correct_orientation} onChange={(v) => setOption('correct_orientation', v)} />
              <label className="field"><span>Contrast</span><input type="number" min="0.5" max="3" step="0.1" value={options.contrast} onChange={(event) => setOption('contrast', Number(event.target.value))} /></label>
              <label className="field"><span>Upscale factor</span><select value={options.upscale} onChange={(event) => setOption('upscale', Number(event.target.value))}><option value="1">Off</option><option value="1.5">1.5×</option><option value="2">2×</option></select></label>
              <label className="field"><span>Thresholding</span><select value={options.threshold} onChange={(event) => setOption('threshold', event.target.value)}><option value="none">Off</option><option value="otsu">Otsu</option><option value="adaptive">Adaptive</option></select></label>
            </div>
          </div>
          <ApiNotice error={error} />
          <div className="compare-grid">
            <ImagePanel title="Original" subtitle={`${currentImage.width} × ${currentImage.height}`} src={imageUrl(currentImage.original_url)} />
            <ImagePanel title="Processed" subtitle={result ? `${result.width} × ${result.height} · ${result.elapsed_ms} ms` : 'Run preprocessing to compare'} src={result ? imageUrl(result.processed_url) : ''} />
          </div>
          {result && <ResponseDetails label="Preprocessing response" endpoint="POST /api/v1/image/preprocess" value={result} />}
        </>
      )}
    </>
  )
}

export function BubblePage() {
  const { currentImage } = useWorkbench()
  const imageId = currentImage?.image_id
  const [result, setResult] = useState<BubbleResponse | null>(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [editingBubbleId, setEditingBubbleId] = useState<string | null>(null)

  useEffect(() => {
    if (!imageId) return
    let active = true
    getSavedArtifact<BubbleResponse>(imageId, 'bubbles.json')
      .then((data) => { if (active) setResult(data) })
      .catch((reason: unknown) => {
        if (!active) return
        setResult(null)
        if (!isNotFoundError(reason)) setError(errorMessage(reason))
      })
    return () => { active = false }
  }, [imageId])

  const run = async () => {
    if (!currentImage) return
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const data = await runBubbles(currentImage.image_id)
      setResult(data)
      setSuccess(`Bubble detection returned ${data.bubbles.length} region${data.bubbles.length === 1 ? '' : 's'}.`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const save = async (bubbles: Bubble[]) => {
    if (!currentImage) return
    setError('')
    try {
      const saved = await updateBubbles(currentImage.image_id, bubbles)
      setResult(saved)
      setSuccess('Bubble boundaries saved.')
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const addManualBubble = (polygon: number[][]) => {
    if (!result) return
    const xs = polygon.map(([x]) => x)
    const ys = polygon.map(([, y]) => y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const width = Math.max(...xs) - x
    const height = Math.max(...ys) - y
    const bubble: Bubble = {
      bubble_id: `manual_${Date.now()}`,
      polygon,
      bbox: [x, y, width, height],
      interior_bbox: [x + 8, y + 8, Math.max(1, width - 16), Math.max(1, height - 16)],
      kind: 'unknown',
      bubble_type: 'unknown',
      confidence: null,
      confidence_basis: 'manual',
      evidence: { manual: true },
      matched_region_ids: [],
      source: 'manual',
    }
    void save([...result.bubbles, bubble])
    setDrawing(false)
  }

  const updateBubble = (bubbleId: string, changes: Partial<Bubble>) => {
    if (!result) return
    const bubbles = result.bubbles.map((bubble) => {
      if (bubble.bubble_id !== bubbleId) return bubble
      const updated = { ...bubble, ...changes }
      return {
        ...updated,
        confidence: null,
        confidence_basis: 'manual',
        evidence: { manual: true },
        source: 'manual' as const,
      }
    })
    void save(bubbles)
  }

  const editBoundary = (bubbleId: string, polygon: number[][]) => {
    const xs = polygon.map(([x]) => x)
    const ys = polygon.map(([, y]) => y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const width = Math.max(...xs) - x
    const height = Math.max(...ys) - y
    updateBubble(bubbleId, {
      polygon,
      bbox: [x, y, width, height],
      interior_bbox: [
        x + width * 0.1,
        y + height * 0.1,
        Math.max(1, width * 0.8),
        Math.max(1, height * 0.8),
      ],
    })
  }

  return (
    <>
      <PageHeading eyebrow="REGION SEGMENTATION" title="Speech bubble testing" description="Bubble segmentation is separate from text detection. SFX and narration may remain unmatched." action={<button className="button button-primary" disabled={!currentImage || busy} onClick={() => void run()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Play size={15} />}{busy ? 'Detecting…' : 'Detect bubbles'}</button>} />
      {!currentImage ? <NoSelectedImage /> : (
        <>
          <ApiNotice error={error} success={success} />
          <div className="detection-grid">
            <section className="panel image-panel">
              <div className="panel-heading"><div><h2>Bubble boundaries</h2><p>{result ? `${result.bubbles.length} shapes · ${result.elapsed_ms} ms` : 'Run detection or add a manual boundary'}</p></div><button className="button button-small button-secondary" disabled={!result} onClick={() => setDrawing((value) => !value)}>{drawing ? 'Cancel drawing' : 'Add boundary'}</button></div>
              {drawing && <div className="draw-instruction"><span className="draw-dot" /> Drag around a bubble or narration box.</div>}
              <RegionCanvas
                src={imageUrl(currentImage.original_url)}
                width={currentImage.width}
                height={currentImage.height}
                regions={result?.bubbles.map((bubble) => ({
                  region_id: bubble.bubble_id,
                  polygon: bubble.polygon,
                  bbox: bubble.bbox,
                  confidence: bubble.confidence ?? 0,
                  orientation: bubble.kind,
                  enabled: true,
                })) ?? []}
                drawing={drawing}
                onDraw={addManualBubble}
                editableRegionId={editingBubbleId}
                onEdit={editBoundary}
              />
            </section>
            <section className="panel regions-panel">
              <div className="panel-heading"><div><h2>Detected bubbles</h2><p>Contour segmentation baseline</p></div><span className="small-count">{result?.matched_regions.length ?? 0} text matches</span></div>
              {result?.warnings.map((warning) => <div className="notice notice-warning compact" key={warning}><AlertCircle size={14} />{warning}</div>)}
              {result?.bubbles.length ? <div className="region-list">
                {result.bubbles.map((bubble) => (
                  <article className="region-card" key={bubble.bubble_id}>
                    <span className={`region-number bubble-type-${bubble.kind}`}><span className="bubble-dot" /></span>
                    <div className="region-content">
                      <div className="region-title"><strong>{bubble.bubble_id}</strong><span className={`tag bubble-tag-${bubble.kind}`}>{bubble.kind.replace('_', ' ')}</span></div>
                      <label className="bubble-type-field"><span>Classification</span><select value={bubble.kind} onChange={(event) => updateBubble(bubble.bubble_id, { kind: event.target.value as Bubble['kind'], bubble_type: event.target.value as Bubble['kind'] })}><option value="speech_bubble">Speech bubble</option><option value="narration_box">Narration box</option><option value="sound_effect">Sound effect</option><option value="unknown">Unknown</option></select></label>
                      <div className="region-meta"><span>{bubble.confidence == null ? 'Manual / unscored' : `${Math.round(bubble.confidence * 100)}% geometry score`}</span><span>{bubble.bbox[2]} × {bubble.bbox[3]} px</span></div>
                    </div>
                    <button className="button button-small button-secondary" onClick={() => setEditingBubbleId((current) => current === bubble.bubble_id ? null : bubble.bubble_id)}>{editingBubbleId === bubble.bubble_id ? 'Done' : 'Edit shape'}</button>
                    <button className="icon-button danger-icon" aria-label={`Delete ${bubble.bubble_id}`} onClick={() => void save(result.bubbles.filter((item) => item.bubble_id !== bubble.bubble_id))}>×</button>
                  </article>
                ))}
              </div> : <div className="empty-state compact-empty"><strong>{result ? 'No boundaries found' : 'No results yet'}</strong><p>{result ? 'Contour segmentation did not find bubbles. Add a boundary manually.' : 'Bubble boundaries will appear after the API request.'}</p></div>}
              {result && <div className="matched-list"><strong>OCR region matching</strong>{result.matched_regions.map((region) => <div key={region.region_id}><span>{region.region_id}{region.text ? ` · ${region.text}` : ''}</span><span>{region.bubble_id ? `${region.bubble_id} · ${Math.round((region.matching_confidence ?? 0) * 100)}%` : 'Unknown / unmatched'}</span></div>)}</div>}
            </section>
          </div>
          {result && <ResponseDetails label="Bubble response" endpoint="POST /api/v1/bubbles/detect" value={result} />}
        </>
      )}
    </>
  )
}

export function PanelPage() {
  const { currentImage } = useWorkbench()
  const imageId = currentImage?.image_id
  const [result, setResult] = useState<PanelResponse | null>(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [editingPanelId, setEditingPanelId] = useState<string | null>(null)

  useEffect(() => {
    if (!imageId) return
    let active = true
    getSavedArtifact<PanelResponse>(imageId, 'panels.json')
      .then((data) => { if (active) setResult(data) })
      .catch((reason: unknown) => {
        if (!active) return
        setResult(null)
        if (!isNotFoundError(reason)) setError(errorMessage(reason))
      })
    return () => { active = false }
  }, [imageId])

  const run = async () => {
    if (!currentImage) return
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const data = await runPanels(currentImage.image_id)
      setResult(data)
      setSuccess(`Panel detection returned ${data.panels.length} panel${data.panels.length === 1 ? '' : 's'} and ${data.regions.length} OCR association${data.regions.length === 1 ? '' : 's'}.`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const save = async (panels: Panel[], assignments?: Record<string, string | null>) => {
    if (!currentImage) return
    setError('')
    try {
      const saved = await updatePanels(currentImage.image_id, panels, assignments)
      setResult(saved)
      setSuccess(assignments ? 'Region association saved.' : 'Panel boundaries saved.')
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const addManualPanel = (polygon: number[][]) => {
    if (!result) return
    const xs = polygon.map(([x]) => x)
    const ys = polygon.map(([, y]) => y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const width = Math.max(...xs) - x
    const height = Math.max(...ys) - y
    const panel: Panel = {
      panel_id: `manual_${Date.now()}`,
      polygon,
      bbox: [x, y, width, height],
      bounding_box: [x, y, width, height],
      confidence: null,
      ocr_region_ids: [],
      source: 'manual',
    }
    void save([...result.panels, panel])
    setDrawing(false)
  }

  const editPanel = (panelId: string, polygon: number[][]) => {
    if (!result) return
    const xs = polygon.map(([x]) => x)
    const ys = polygon.map(([, y]) => y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const bbox = [x, y, Math.max(...xs) - x, Math.max(...ys) - y]
    void save(result.panels.map((panel) => panel.panel_id === panelId
      ? { ...panel, polygon, bbox, bounding_box: bbox, confidence: null, source: 'manual' as const }
      : panel))
  }

  const overlayRegions: Region[] = [
    ...(result?.panels ?? []).map((panel) => ({
      region_id: panel.panel_id,
      polygon: panel.polygon,
      bbox: panel.bbox,
      confidence: panel.confidence ?? 0,
      orientation: 'panel',
      enabled: true,
    })),
    ...(result?.regions ?? []).map((region) => ({
      region_id: region.region_id,
      polygon: region.polygon,
      bbox: region.bbox,
      confidence: region.confidence,
      orientation: region.layout_type ?? 'unknown',
      enabled: region.enabled !== false,
    })),
  ]

  return (
    <>
      <PageHeading eyebrow="PAGE STRUCTURE" title="Panel detection & association" description="Panels, floating text and speech bubbles are detected separately. Text may belong directly to a panel without any bubble." action={<button className="button button-primary" disabled={!currentImage || busy} onClick={() => void run()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Play size={15} />}{busy ? 'Detecting…' : 'Detect panels'}</button>} />
      {!currentImage ? <NoSelectedImage /> : (
        <>
          <ApiNotice error={error} success={success} />
          <div className="detection-grid">
            <section className="panel image-panel">
              <div className="panel-heading"><div><h2>Panel boundaries</h2><p>{result ? `${result.panels.length} panels · ${result.regions.length} text regions · ${result.elapsed_ms} ms` : 'Run detection or add a manual boundary'}</p></div><button className="button button-small button-secondary" disabled={!result} onClick={() => setDrawing((value) => !value)}>{drawing ? 'Cancel drawing' : 'Add panel'}</button></div>
              {drawing && <div className="draw-instruction"><span className="draw-dot" /> Drag around a panel boundary. Blue outlines are panels; other colours are text layout types.</div>}
              <RegionCanvas
                src={imageUrl(currentImage.original_url)}
                width={currentImage.width}
                height={currentImage.height}
                regions={overlayRegions}
                drawing={drawing}
                onDraw={addManualPanel}
                editableRegionId={editingPanelId}
                onEdit={editPanel}
              />
              <div className="panel-legend">
                <span className="legend-panel">Panel</span>
                <span className="legend-floating">Floating text</span>
                <span className="legend-speech">Speech bubble</span>
                <span className="legend-narration">Narration</span>
                <span className="legend-sfx">SFX</span>
              </div>
            </section>
            <section className="panel regions-panel">
              <div className="panel-heading"><div><h2>Panels</h2><p>Manga reading order: right-to-left, top-to-bottom</p></div><span className="small-count">{result?.panels.length ?? 0} shapes</span></div>
              {result?.warnings.map((warning) => <div className="notice notice-warning compact" key={warning}><AlertCircle size={14} />{warning}</div>)}
              {result?.panels.length ? <div className="region-list">
                {result.panels.map((panel) => (
                  <article className="region-card" key={panel.panel_id}>
                    <span className="region-number region-panel-number"><span className="bubble-dot" /></span>
                    <div className="region-content">
                      <div className="region-title"><strong>{panel.panel_id}</strong><span className="tag">{panel.source === 'manual' ? 'manual' : 'detected'}</span></div>
                      <div className="region-meta"><span>{panel.confidence == null ? 'Manual / unscored' : `${Math.round(panel.confidence * 100)}% boundary score`}</span><span>{panel.bbox[2]} × {panel.bbox[3]} px · {panel.ocr_region_ids.length} text</span></div>
                      <span className="region-excerpt">{panel.ocr_region_ids.join(', ') || 'No associated text regions'}</span>
                    </div>
                    <button className="button button-small button-secondary" onClick={() => setEditingPanelId((current) => current === panel.panel_id ? null : panel.panel_id)}>{editingPanelId === panel.panel_id ? 'Done' : 'Edit shape'}</button>
                    <button className="icon-button danger-icon" aria-label={`Delete ${panel.panel_id}`} onClick={() => void save(result.panels.filter((item) => item.panel_id !== panel.panel_id))}>×</button>
                  </article>
                ))}
              </div> : <div className="empty-state compact-empty"><strong>{result ? 'No panels found' : 'No results yet'}</strong><p>{result ? 'Panel cuts were not confident. Add a boundary manually; text still falls back to original-region placement.' : 'Panel boundaries will appear after the API request.'}</p></div>}
            </section>
          </div>
          {result && (
            <section className="panel selectable-regions">
              <div className="panel-heading"><div><h2>OCR to panel association</h2><p>Layout type and semantic meaning are separate. Unreliable matches stay unknown.</p></div><span className="small-count">{result.regions.filter((region) => region.panel_id).length} / {result.regions.length} matched</span></div>
              <div className="select-region-list">
                {result.regions.map((region) => (
                  <div className="check-option" key={region.region_id}>
                    <span>{region.region_id}{region.text ? ` · ${region.text}` : ''}</span>
                    <span className="region-excerpt">
                      <span className={`tag layout-tag-${region.layout_type ?? 'unknown'}`}>{region.layout_type ?? 'unknown'}</span>
                      {' · '}{region.semantic_type ?? 'unknown'}
                      {region.bubble_id ? ` · ${region.bubble_id}` : ' · no bubble'}
                    </span>
                    <label className="bubble-type-field"><span>Panel</span>
                      <select value={region.panel_id ?? ''} onChange={(event) => void save(result.panels, { [region.region_id]: event.target.value || null })}>
                        <option value="">Unassigned</option>
                        {result.panels.map((panel) => <option key={panel.panel_id} value={panel.panel_id}>{panel.panel_id}</option>)}
                      </select>
                    </label>
                  </div>
                ))}
              </div>
            </section>
          )}
          {result && <ResponseDetails label="Panel response" endpoint="POST /api/v1/panels/detect" value={result} />}
        </>
      )}
    </>
  )
}

export function TextRemovalPage() {
  const { currentImage } = useWorkbench()
  const imageId = currentImage?.image_id
  const [regions, setRegions] = useState<Region[]>([])
  const [sourceName, setSourceName] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)
  const [expandPx, setExpandPx] = useState(4)
  const [adaptiveExpansion, setAdaptiveExpansion] = useState(true)
  const [protectBubbleBoundaries, setProtectBubbleBoundaries] = useState(true)
  const [radius, setRadius] = useState(3)
  const [method, setMethod] = useState('telea')
  const [storedResult, setStoredResult] = useState<TextRemovalResponse | null>(null)
  const result = storedResult?.image_id === imageId ? storedResult : null
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [compare, setCompare] = useState(50)
  const [showMaskOverlay, setShowMaskOverlay] = useState(false)
  const [compareMethods, setCompareMethods] = useState(true)

  useEffect(() => {
    if (!imageId) return
    let active = true
    const loadRegions = async () => {
      try {
        const ocr = await getSavedArtifact<OcrResponse>(imageId, 'ocr.json')
        if (ocr.regions.length) {
          if (active) {
            setRegions(ocr.regions)
            setSelectedIds(ocr.regions.filter((item) => item.enabled !== false).map((item) => item.region_id))
            setSourceName('OCR')
          }
          return
        }
      } catch {
        // The text detector result is the supported fallback when OCR has not been run.
      }
      try {
        const detection = await getSavedArtifact<DetectionResponse>(imageId, 'detection.json')
        if (!detection.regions.length) throw new Error('No OCR or detection regions are available for this image.')
        if (active) {
          setRegions(detection.regions)
          setSelectedIds(detection.regions.filter((item) => item.enabled !== false).map((item) => item.region_id))
          setSourceName('Detection')
          setError('')
        }
      } catch (reason) {
        if (active) {
          setRegions([])
          setSelectedIds([])
          setSourceName('')
          setError(reason instanceof Error && !isNotFoundError(reason)
            ? reason.message
            : 'Run OCR or text detection first to create regions for text removal.')
        }
      }
    }
    void loadRegions()
    return () => { active = false }
  }, [imageId])

  const toggleRegion = (id: string, checked: boolean) => {
    setSelectedIds((current) => checked ? [...current, id] : current.filter((value) => value !== id))
  }

  const run = async () => {
    if (!currentImage) return
    if (!selectedIds.length) {
      setError('Select at least one text region to remove.')
      return
    }
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const data = await runTextRemoval(
        currentImage.image_id,
        selectedIds,
        expandPx,
        method,
        radius,
        adaptiveExpansion,
        protectBubbleBoundaries,
        compareMethods,
      )
      setStoredResult(data)
      setSuccess(`Removed text from ${data.region_count} selected region${data.region_count === 1 ? '' : 's'} using ${data.method}${data.method_status && data.method_status !== 'used' ? ` (${data.method_status})` : ''}.`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeading eyebrow="IMAGE RESTORATION" title="Text removal testing" description="Inspect generated masks and compare OpenCV inpainting methods before rendering translations." action={<button className="button button-primary" disabled={!currentImage || busy || !regions.length} onClick={() => void run()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Play size={15} />}{busy ? 'Removing text…' : 'Run text removal'}</button>} />
      {!currentImage ? <NoSelectedImage /> : (
        <>
          <ApiNotice error={error} success={success} />
          <section className="panel removal-controls">
            <div className="panel-heading"><div><h2>Mask configuration</h2><p>{sourceName ? `Regions loaded from ${sourceName}` : 'OCR or detection regions required'}</p></div></div>
            <div className="removal-controls-row">
              <label className="field"><span>Inpainting method</span><select value={method} onChange={(event) => setMethod(event.target.value)}><option value="telea">OpenCV Telea</option><option value="ns">OpenCV Navier–Stokes</option><option value="lama">LaMa (optional)</option></select></label>
              <label className="field"><span>Mask expansion · {expandPx}px</span><input type="range" min="0" max="24" value={expandPx} onChange={(event) => setExpandPx(Number(event.target.value))} /></label>
              <label className="field"><span>Inpaint radius · {radius}px</span><input type="range" min="1" max="12" value={radius} onChange={(event) => setRadius(Number(event.target.value))} /></label>
              <label className="check-option"><input type="checkbox" checked={adaptiveExpansion} onChange={(event) => setAdaptiveExpansion(event.target.checked)} /><span>Adaptive mask expansion</span></label>
              <label className="check-option"><input type="checkbox" checked={protectBubbleBoundaries} onChange={(event) => setProtectBubbleBoundaries(event.target.checked)} /><span>Protect detected bubble outlines</span></label>
              <label className="check-option"><input type="checkbox" checked={showMaskOverlay} onChange={(event) => setShowMaskOverlay(event.target.checked)} /><span>Show mask overlay</span></label>
              <label className="check-option"><input type="checkbox" checked={compareMethods} onChange={(event) => setCompareMethods(event.target.checked)} /><span>Compare Telea · Navier–Stokes · LaMa</span></label>
              {result && <a className="button button-secondary" href={imageUrl(result.removed_url)} download={`${currentImage.image_id}-text-removed.png`}><Download size={14} /> Download restored</a>}
            </div>
          </section>
          {result && (
            <div className={`notice ${result.method_status && result.method_status !== 'used' ? 'notice-warning' : 'notice-success'}`}>
              {result.method_status && result.method_status !== 'used' ? <AlertCircle size={15} /> : null}
              Actual method: <strong>{result.method}</strong>
              {result.requested_method && result.requested_method !== result.method ? ` · requested ${result.requested_method}` : ''}
              {result.method_status ? ` · ${result.method_status}` : ''}
              {result.mask_width && result.mask_height ? ` · mask ${result.mask_width}×${result.mask_height}, ${result.mask_pixels ?? 0} px (${((result.mask_coverage ?? 0) * 100).toFixed(1)}%)` : ''}
              {result.restoration_status ? ` · restoration ${result.restoration_status}` : ''}
              {result.fallback_reason ? <span className="region-excerpt"> · {result.fallback_reason}</span> : null}
              {result.recommended_method ? ` · lowest residual: ${result.recommended_method}` : ''}
            </div>
          )}
          {result?.comparison?.length ? (
            <section className="panel">
              <div className="panel-heading"><div><h2>Inpainting comparison</h2><p>Every method runs on the same mask. Lower score = less residual ink and ghosting.</p></div><span className="small-count">recommended: {result.recommended_method ?? 'n/a'}</span></div>
              <div className="matched-list">
                {result.comparison.map((item) => (
                  <div key={item.method}>
                    <span>
                      <strong>{item.method}</strong>
                      {item.actual_method && item.actual_method !== item.method ? ` → ${item.actual_method}` : ''}
                      {item.available ? '' : ` · unavailable${item.fallback_reason ? ` (${item.fallback_reason})` : ''}`}
                    </span>
                    <span>
                      {item.score != null ? `score ${item.score}` : 'no score'} · residual {item.residual_ink_fraction ?? '—'} · ghosting {item.ghosting_fraction ?? '—'} · {item.elapsed_ms ?? '—'} ms
                      {item.url ? <> · <a href={imageUrl(item.url)} target="_blank" rel="noreferrer">open</a></> : null}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
          <section className="panel selectable-regions">
            <div className="panel-heading"><div><h2>Regions to remove</h2><p>Select only lettering to avoid erasing bubble outlines and artwork</p></div><span className="small-count">{selectedIds.length} selected</span></div>
            {regions.length ? <div className="select-region-list">{regions.map((region) => <label key={region.region_id} className="check-option"><input type="checkbox" checked={selectedIds.includes(region.region_id)} onChange={(event) => toggleRegion(region.region_id, event.target.checked)} /><span>{region.region_id}</span>{region.text && <span className="region-excerpt">{region.text}</span>}</label>)}</div> : <div className="info-empty">Run OCR or detection, then return here to select regions.</div>}
          </section>
          <div className="three-image-grid">
            <ImagePanel title="Original" subtitle="Unmodified source image" src={imageUrl(currentImage.original_url)} />
            <ImagePanel title={showMaskOverlay ? 'Mask overlay' : 'Binary mask'} subtitle={result ? (showMaskOverlay ? 'Red tint = pixels selected for removal' : `White = remove · black = preserve · ${result.expand_px}px max expansion`) : 'White = remove · black = preserve'} src={result ? imageUrl(showMaskOverlay ? (result.mask_overlay_url ?? result.mask_url) : result.mask_url) : ''} />
            <ImagePanel title="Text removed" subtitle={result ? `${result.method}${result.method_status ? ` · ${result.method_status}` : ''} · ${result.elapsed_ms} ms` : 'Restored image appears after processing'} src={result ? imageUrl(result.removed_url) : ''} />
          </div>
          {result && (
            <section className="panel compare-panel">
              <div className="panel-heading"><div><h2>Before / after comparison</h2><p>Drag the slider to compare the original and restored image</p></div><span className="small-count">{compare}%</span></div>
              <ImageCompare before={imageUrl(currentImage.original_url)} after={imageUrl(result.removed_url)} value={compare} onChange={setCompare} />
              {result.warnings.map((warning) => <div className="notice notice-warning compact" key={warning}>{warning}</div>)}
            </section>
          )}
        </>
      )}
    </>
  )
}

export function TranslationPage() {
  const { currentImage, setCurrentImage } = useWorkbench()
  const imageId = currentImage?.image_id
  const [storedOcr, setStoredOcr] = useState<{ imageId: string; data: OcrResponse } | null>(null)
  const ocr = imageId && storedOcr?.imageId === imageId ? storedOcr.data : null
  const [storedTranslation, setStoredTranslation] = useState<TranslationResponse | null>(null)
  const result = storedTranslation?.image_id === imageId ? storedTranslation : null
  const [sourceOverride, setSourceOverride] = useState('')
  const [targetOverride, setTargetOverride] = useState('')
  const sourceLang = sourceOverride || currentImage?.source_lang || 'ja'
  const targetLang = targetOverride || currentImage?.target_lang || 'en'
  const [provider, setProvider] = useState('mock')
  const [context, setContext] = useState('')
  const [glossaryText, setGlossaryText] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!imageId) return
    let active = true
    getSavedArtifact<OcrResponse>(imageId, 'ocr.json')
      .then((data) => { if (active) setStoredOcr({ imageId, data }) })
      .catch((reason: unknown) => {
        if (!active) return
        setStoredOcr(null)
        if (!isNotFoundError(reason)) setError(errorMessage(reason))
      })
    return () => { active = false }
  }, [imageId])

  const doTranslate = async () => {
    if (!currentImage) return
    setBusy(true)
    setError('')
    setSuccess('')
    const glossary = glossaryText.split('\n').map((line) => {
      const [source, ...target] = line.split('=')
      return { source: source.trim(), target: target.join('=').trim() }
    }).filter((entry) => entry.source && entry.target)
    try {
      const data = await translateImage({
        image_id: currentImage.image_id,
        source_lang: sourceLang,
        target_lang: targetLang,
        provider,
        edits: {},
        context: context || undefined,
        glossary,
      })
      setStoredTranslation(data)
      if (currentImage.source_lang !== data.source_lang) {
        setCurrentImage({ ...currentImage, source_lang: data.source_lang })
      }
      setSuccess(`Translation completed with ${data.provider}.`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const saveTranslations = async () => {
    if (!currentImage || !result) return
    try {
      setStoredTranslation(await updateTranslation(currentImage.image_id, Object.fromEntries(result.lines.map((line) => [line.region_id, line.translated_text]))))
      setSuccess('Translation edits saved locally.')
      setError('')
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  return (
    <>
      <PageHeading eyebrow="DIALOGUE TRANSLATION" title="Translation testing" description="Translate saved OCR text independently. Editing a translation does not rerun OCR." action={<button className="button button-primary" disabled={!currentImage || busy} onClick={() => void doTranslate()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Play size={15} />}{busy ? 'Translating…' : 'Translate text'}</button>} />
      {!currentImage ? <NoSelectedImage /> : (
        <>
          <ApiNotice error={error} success={success} />
          {!ocr && <div className="notice notice-warning"><AlertCircle size={15} />No saved OCR response found yet. Run OCR before translating.</div>}
          <section className="panel translation-controls">
            <div className="translation-settings">
              <label className="field"><span>Source</span><select value={sourceLang} onChange={(event) => setSourceOverride(event.target.value)}><option value="auto">Auto-detect</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option><option value="en">English</option></select></label>
              <span className="language-arrow">→</span>
              <label className="field"><span>Target</span><select value={targetLang} onChange={(event) => setTargetOverride(event.target.value)}><option value="en">English</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option></select></label>
              <label className="field"><span>Provider</span><select value={provider} onChange={(event) => setProvider(event.target.value)}><option value="mock">Mock (local)</option><option value="libre">LibreTranslate</option><option value="openai">OpenAI-compatible</option><option value="groq">Groq</option></select></label>
              {result && <button className="button button-secondary" onClick={() => void saveTranslations()}><Save size={14} /> Save edits</button>}
            </div>
            <label className="field context-field"><span>Dialogue context / character names</span><textarea rows={2} value={context} onChange={(event) => setContext(event.target.value)} placeholder="Optional context to keep tone and names consistent" /></label>
            <label className="field context-field"><span>Glossary · one source=target pair per line</span><textarea rows={2} value={glossaryText} onChange={(event) => setGlossaryText(event.target.value)} placeholder="Example: Sakura=Cherry Blossom" /></label>
          </section>
          {ocr && (
            <section className="panel translation-list">
              <div className="panel-heading"><div><h2>OCR source lines</h2><p>{ocr.regions.length} saved OCR regions · provider results remain editable</p></div>{result && <span className="small-count">{result.provider} · {result.elapsed_ms} ms</span>}</div>
              {(result?.lines ?? ocr.regions.map((region) => ({
                region_id: region.region_id,
                source_text: region.text ?? '',
                translated_text: '',
                provider: '',
                edited: false,
              }))).map((line) => (
                <TranslationRow key={line.region_id} line={line} onEdit={(translated) => {
                  setStoredTranslation((current) => current ? {
                    ...current,
                    lines: current.lines.map((item) => item.region_id === line.region_id ? { ...item, translated_text: translated, edited: true } : item),
                  } : current)
                }} />
              ))}
            </section>
          )}
          {result?.warnings.map((warning) => <div className="notice notice-warning" key={warning}>{warning}</div>)}
          {result && <ResponseDetails label="Translation response" endpoint="POST /api/v1/translate" value={result} />}
        </>
      )}
    </>
  )
}

function TranslationRow({ line, onEdit }: { line: TranslationLine; onEdit: (text: string) => void }) {
  return (
    <article className="translation-row">
      <div className="translation-id">{line.region_id}</div>
      <label className="field"><span>Recognized source</span><textarea rows={2} value={line.source_text} readOnly /></label>
      <label className="field"><span>Translation {line.edited ? '· edited' : ''}</span><textarea rows={2} value={line.translated_text} onChange={(event) => onEdit(event.target.value)} placeholder="Run translation to populate" /></label>
    </article>
  )
}

export function RenderingPage() {
  const { currentImage } = useWorkbench()
  const [fonts, setFonts] = useState<string[]>([])
  const [font, setFont] = useState('Arial')
  const [languageChoice, setLanguageChoice] = useState<{ imageId?: string; value: string } | null>(null)
  const targetLanguage = languageChoice && languageChoice.imageId === currentImage?.image_id
    ? languageChoice.value
    : (currentImage?.target_lang || 'en')
  const [writingMode, setWritingMode] = useState('auto')
  const [textDirection, setTextDirection] = useState('auto')
  const [placementStrategy, setPlacementStrategy] = useState('auto')
  const [mergeBubbleRegions, setMergeBubbleRegions] = useState(true)
  const [minSize, setMinSize] = useState(10)
  const [maxSize, setMaxSize] = useState(20)
  const [lineSpacing, setLineSpacing] = useState(1.15)
  const [padding, setPadding] = useState(8)
  const [align, setAlign] = useState('center')
  const [valign, setValign] = useState('middle')
  const [useRemovedImage, setUseRemovedImage] = useState(true)
  const [result, setResult] = useState<RenderResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    getFonts()
      .then((available) => { if (active) { setFonts(available); if (available.length) setFont(available[0]) } })
      .catch((reason: unknown) => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [])

  const run = async () => {
    if (!currentImage) return
    setBusy(true)
    setError('')
    try {
      setResult(await renderImage({
        image_id: currentImage.image_id,
        font_family: font,
        target_language: targetLanguage,
        source_language: currentImage.source_lang || 'ja',
        writing_mode: writingMode,
        text_direction: textDirection,
        placement_strategy: placementStrategy,
        merge_bubble_regions: mergeBubbleRegions,
        min_font_size: minSize,
        max_font_size: maxSize,
        font_size: null,
        line_spacing: lineSpacing,
        align,
        valign,
        padding,
        text_color: '#111111',
        use_removed_image: useRemovedImage,
      }))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeading eyebrow="LETTERING" title="Text rendering testing" description="Preview translated dialogue placement and inspect overflow warnings before downloading the final image." action={<button className="button button-primary" disabled={!currentImage || busy} onClick={() => void run()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Play size={15} />}{busy ? 'Rendering…' : 'Render text'}</button>} />
      {!currentImage ? <NoSelectedImage /> : (
        <>
          <ApiNotice error={error} />
          <section className="panel options-panel">
            <div className="panel-heading"><div><h2>Placement settings</h2><p>Bubble-aware placement uses available interior regions when detected</p></div></div>
            <div className="options-grid render-options">
              <label className="field"><span>Font family</span><select value={font} onChange={(event) => setFont(event.target.value)}>{fonts.map((name) => <option key={name}>{name}</option>)}</select></label>
              <label className="field"><span>Target language</span><select value={targetLanguage} onChange={(event) => setLanguageChoice({ imageId: currentImage?.image_id, value: event.target.value })}><option value="en">English</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option><option value="ar">Arabic</option><option value="es">Spanish</option><option value="fr">French</option><option value="ru">Russian</option></select></label>
              <label className="field"><span>Writing mode</span><select value={writingMode} onChange={(event) => setWritingMode(event.target.value)}><option value="auto">Auto (horizontal)</option><option value="horizontal">Horizontal</option><option value="vertical">Vertical (CJK)</option></select></label>
              <label className="field"><span>Text direction</span><select value={textDirection} onChange={(event) => setTextDirection(event.target.value)}><option value="auto">Auto by language</option><option value="ltr">Left to right</option><option value="rtl">Right to left</option></select></label>
              <label className="field"><span>Placement strategy</span><select value={placementStrategy} onChange={(event) => setPlacementStrategy(event.target.value)}><option value="auto">Auto (bubble, then panel)</option><option value="bubble_based">Bubble based</option><option value="panel_based">Panel based</option><option value="original_region_based">Original region</option></select></label>
              <label className="field"><span>Minimum font size</span><input type="number" min="6" max="72" value={minSize} onChange={(event) => setMinSize(Number(event.target.value))} /></label>
              <label className="field"><span>Maximum font size</span><input type="number" min="8" max="96" value={maxSize} onChange={(event) => setMaxSize(Number(event.target.value))} /></label>
              <label className="field"><span>Line spacing</span><input type="number" min="0.8" max="2" step="0.05" value={lineSpacing} onChange={(event) => setLineSpacing(Number(event.target.value))} /></label>
              <label className="field"><span>Padding</span><input type="number" min="0" max="40" value={padding} onChange={(event) => setPadding(Number(event.target.value))} /></label>
              <label className="field"><span>Horizontal alignment</span><select value={align} onChange={(event) => setAlign(event.target.value)}><option value="center">Center</option><option value="left">Left</option><option value="right">Right</option></select></label>
              <label className="field"><span>Vertical alignment</span><select value={valign} onChange={(event) => setValign(event.target.value)}><option value="middle">Middle</option><option value="top">Top</option><option value="bottom">Bottom</option></select></label>
              <Toggle label="Merge regions inside each bubble" checked={mergeBubbleRegions} onChange={setMergeBubbleRegions} />
              <Toggle label="Use text-removed image" checked={useRemovedImage} onChange={setUseRemovedImage} />
            </div>
          </section>
          {result && (
            <div className={`notice${result.overflow_count ? ' notice-warning' : ' notice-success'}`}>
              {result.overflow_count ? <AlertCircle size={15} /> : null}
              {result.overflow_count} region(s) overflowed · {result.target_language ?? targetLanguage} · {result.elapsed_ms} ms
              <a className="button button-small button-secondary" href={imageUrl(result.final_url)} download={`${currentImage.filename.replace(/\.[^.]+$/, '')}-translated.png`}><Download size={13} /> Download</a>
            </div>
          )}
          {result?.warnings.map((warning) => <div className="notice notice-warning" key={warning}>{warning}</div>)}
          {result && (
            <section className="panel selectable-regions">
              <div className="panel-heading"><div><h2>Placement diagnostics</h2><p>Actual font, script, direction and fitting result per rendered block</p></div><span className="small-count">{result.regions.length} blocks</span></div>
              <div className="select-region-list">
                {result.regions.map((region) => (
                  <div className="check-option" key={region.region_ids?.join('-') ?? region.region_id}>
                    <span>{region.region_ids?.join(', ') ?? region.region_id}{region.bubble_id ? ` · ${region.bubble_id}` : ''}{region.panel_id ? ` · ${region.panel_id}` : ' · no panel'}</span>
                    <span className="region-excerpt">{region.placement_strategy ?? 'unknown placement'} · {region.layout_type ?? 'unknown'}{region.semantic_type && region.semantic_type !== 'unknown' ? ` · ${region.semantic_type}` : ''} · {region.writing_mode} · {region.text_direction} · {region.font_family} · {region.fitted_font_size}px{region.merged_regions ? ' · merged' : ''}{region.overflow ? ' · OVERFLOW' : ''}</span>
                    {region.text && <span className="region-excerpt">{region.text}</span>}
                  </div>
                ))}
              </div>
            </section>
          )}
          <div className="compare-grid">
            <ImagePanel title={useRemovedImage ? 'Text removed' : 'Source'} subtitle={useRemovedImage ? 'Rendering base image' : 'Original image'} src={useRemovedImage ? imageUrl(`/files/outputs/${currentImage.image_id}/removed.png`) : imageUrl(currentImage.original_url)} fallbackSrc={imageUrl(currentImage.original_url)} />
            <ImagePanel title="Rendered preview" subtitle={result ? `${result.regions.length} blocks · ${result.elapsed_ms} ms` : 'Run rendering to preview'} src={result ? imageUrl(result.preview_url ?? result.final_url) : ''} />
          </div>
          {result && <ResponseDetails label="Rendering response" endpoint="POST /api/v1/render" value={result} />}
        </>
      )}
    </>
  )
}

export function PipelinePage() {
  const { currentImage, setCurrentImage } = useWorkbench()
  const [storedResult, setStoredResult] = useState<PipelineResponse | null>(null)
  const result = storedResult?.image_id === currentImage?.image_id ? storedResult : null
  const [sourceOverride, setSourceOverride] = useState('')
  const [targetOverride, setTargetOverride] = useState('')
  const sourceLang = sourceOverride || currentImage?.source_lang || 'ja'
  const targetLang = targetOverride || currentImage?.target_lang || 'en'
  const [provider, setProvider] = useState('mock')
  const [busyStage, setBusyStage] = useState('')
  const [error, setError] = useState('')

  const payload = {
    source_lang: sourceLang,
    target_lang: targetLang,
    provider,
  }

  const run = async () => {
    if (!currentImage) return
    setBusyStage('pipeline')
    setError('')
    try {
      const data = await runPipeline({ image_id: currentImage.image_id, ...payload })
      setStoredResult(data)
      const detectedLanguage = data.stages.language_detection?.data?.language
      if (typeof detectedLanguage === 'string') {
        setCurrentImage({ ...currentImage, source_lang: detectedLanguage })
      }
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusyStage('')
    }
  }

  const rerun = async (stage: string) => {
    if (!currentImage) return
    setBusyStage(stage)
    setError('')
    try {
      const data = await rerunPipelineStage(currentImage.image_id, stage, payload)
      setStoredResult(data)
      const detectedLanguage = data.stages.language_detection?.data?.language
      if (typeof detectedLanguage === 'string') {
        setCurrentImage({ ...currentImage, source_lang: detectedLanguage })
      }
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusyStage('')
    }
  }

  return (
    <>
      <PageHeading eyebrow="END-TO-END TEST" title="Complete pipeline" description="Run stages sequentially and inspect each API result. Previously saved stage JSON is retained locally." action={<button className="button button-primary" disabled={!currentImage || Boolean(busyStage)} onClick={() => void run()}>{busyStage === 'pipeline' ? <LoaderCircle size={16} className="spin" /> : <Play size={15} />}{busyStage === 'pipeline' ? 'Processing…' : 'Run full pipeline'}</button>} />
      {!currentImage ? <NoSelectedImage /> : (
        <>
          <ApiNotice error={error} />
          <section className="panel toolbar-panel pipeline-toolbar">
            <label className="field compact-field"><span>Source language</span><select value={sourceLang} onChange={(event) => setSourceOverride(event.target.value)}><option value="auto">Auto-detect</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option><option value="en">English</option></select></label>
            <label className="field compact-field"><span>Target language</span><select value={targetLang} onChange={(event) => setTargetOverride(event.target.value)}><option value="en">English</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option></select></label>
            <label className="field compact-field"><span>Translation provider</span><select value={provider} onChange={(event) => setProvider(event.target.value)}><option value="mock">Mock</option><option value="libre">LibreTranslate</option><option value="openai">OpenAI-compatible</option><option value="groq">Groq</option></select></label>
          </section>
          {result && (
            <>
              <div className="pipeline-summary">
                <div><span>Total duration</span><strong>{Math.round(result.elapsed_ms)} ms</strong></div>
                <div><span>Failed stages</span><strong className={result.failed_stages.length ? 'text-warning' : ''}>{result.failed_stages.length}</strong></div>
                <div><span>History ID</span><strong>{result.history_id}</strong></div>
              </div>
              <div className="pipeline-stage-list">
                {Object.entries(result.stages).map(([name, stage]) => (
                  <PipelineStageCard
                    key={name}
                    name={name}
                    stage={stage}
                    busy={busyStage === name}
                    onRerun={() => void rerun(name)}
                  />
                ))}
              </div>
              {result.final_url && <div className="panel pipeline-final"><div className="panel-heading"><div><h2>Final translated image</h2><p>Saved output associated with this pipeline run</p></div><a className="button button-small button-secondary" href={imageUrl(result.final_url)} download><Download size={14} /> Download</a></div><img src={imageUrl(result.final_url)} alt="Final translated page" /></div>}
              <ResponseDetails label="Pipeline response" endpoint="POST /api/v1/process" value={result} />
            </>
          )}
          {!result && <div className="panel empty-pipeline"><div className="empty-icon"><Play size={18} /></div><strong>Pipeline is ready</strong><p>Each stage will report its own result, runtime, and errors after processing.</p></div>}
        </>
      )}
    </>
  )
}

function PipelineStageCard({ name, stage, busy, onRerun }: {
  name: string
  stage: PipelineResponse['stages'][string]
  busy: boolean
  onRerun: () => void
}) {
  const title = name.replaceAll('_', ' ')
  const imagePath = stage.data
    ? ['processed_url', 'visualization_url', 'mask_url', 'removed_url', 'final_url'].map((key) => stage.data?.[key]).find((value): value is string => typeof value === 'string')
    : undefined
  return (
    <article className={`pipeline-stage ${stage.status}`}>
      <div className={`stage-indicator ${stage.status}`} />
      <div className="stage-copy"><strong>{title}</strong><span>{stage.error ?? (stage.status === 'skipped' ? 'Saved stage reused' : stage.status === 'ok' ? 'Completed' : 'Failed')}</span></div>
      {typeof stage.elapsed_ms === 'number' && <span className="stage-time">{Math.round(stage.elapsed_ms)} ms</span>}
      {stage.status === 'error' && <button className="button button-small button-secondary" disabled={busy} onClick={onRerun}>{busy ? <LoaderCircle size={13} className="spin" /> : <RotateCw size={13} />}Rerun stage</button>}
      {imagePath && <a className="button button-small button-secondary" href={imageUrl(imagePath)} target="_blank" rel="noreferrer">Open output</a>}
    </article>
  )
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="toggle-option"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span>{label}</span></label>
}

function ImagePanel({ title, subtitle, src, fallbackSrc }: { title: string; subtitle: string; src: string; fallbackSrc?: string }) {
  const shownSrc = src || fallbackSrc
  return <section className="panel image-panel">
    <div className="panel-heading"><div><h2>{title}</h2><p>{subtitle}</p></div></div>
    {shownSrc ? <div className="single-image-view"><img src={shownSrc} alt={title} /></div> : <div className="image-empty"><span>Output appears after the API call.</span></div>}
  </section>
}

function ImageCompare({ before, after, value, onChange }: { before: string; after: string; value: number; onChange: (value: number) => void }) {
  return <div className="image-compare">
    <img className="compare-after" src={after} alt="Text removed" />
    <img className="compare-before" src={before} alt="Original image" style={{ clipPath: `inset(0 ${100 - value}% 0 0)` }} />
    <span className="compare-label before-label">Original</span><span className="compare-label after-label">Restored</span>
    <input aria-label="Before and after comparison" type="range" min="0" max="100" value={value} onChange={(event) => onChange(Number(event.target.value))} />
  </div>
}

function ResponseDetails({ label, endpoint, value }: { label: string; endpoint: string; value: unknown }) {
  return <section className="panel response-panel">
    <div className="panel-heading"><div><h2>{label}</h2><p>{endpoint}</p></div></div>
    <details><summary>Inspect response JSON</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>
  </section>
}

function NoSelectedImage() {
  return <div className="panel no-image-state"><span className="empty-icon"><AlertCircle size={20} /></span><strong>Select an image first</strong><p>Upload a comic page to test this stage.</p><a className="button button-primary" href="/upload">Open image upload</a></div>
}
