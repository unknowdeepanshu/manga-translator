import { useState } from 'react'
import { Captions, Check, LoaderCircle, PencilLine, ScanText } from 'lucide-react'
import { RegionCanvas } from '../components/RegionCanvas'
import { addOcrRegion, correctOcr, errorMessage, imageUrl, runOcr, updateOcr } from '../services/api'
import type { OcrResponse, Region } from '../types/api'
import { useWorkbench } from '../workbench'
import { ApiNotice, PageHeading } from './components'

const languageNames: Record<string, string> = { ja: 'Japanese', ko: 'Korean', ch: 'Chinese', en: 'English' }

export function OcrPage() {
  const { currentImage, setCurrentImage } = useWorkbench()
  const [storedResult, setStoredResult] = useState<OcrResponse | null>(null)
  const result = storedResult?.image_id === currentImage?.image_id ? storedResult : null
  const [languageOverride, setLanguageOverride] = useState('')
  const language = languageOverride || currentImage?.source_lang || 'ja'
  const [usePreprocessed, setUsePreprocessed] = useState(false)
  const [retryLowConfidence, setRetryLowConfidence] = useState(true)
  const [bubbleRefinement, setBubbleRefinement] = useState(true)
  const [drawing, setDrawing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [requestMs, setRequestMs] = useState<number | null>(null)
  const [textDrafts, setTextDrafts] = useState<Record<string, string>>({})

  const executeOcr = async () => {
    if (!currentImage) return
    setBusy(true)
    setError('')
    setSuccess('')
    const started = performance.now()
    try {
      const data = await runOcr(currentImage.image_id, language, usePreprocessed, retryLowConfidence, bubbleRefinement)
      setStoredResult(data)
      if (currentImage.source_lang !== data.language) {
        setCurrentImage({ ...currentImage, source_lang: data.language })
      }
      setTextDrafts({})
      setRequestMs(Math.round(performance.now() - started))
      const detected = data.language_detection ? ` Detected ${languageNames[data.language] ?? data.language}.` : ''
      setSuccess(`OCR returned ${data.regions.length} region${data.regions.length === 1 ? '' : 's'}.${detected}`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const saveRegions = async (regions: Region[]) => {
    if (!currentImage || !result) return
    setError('')
    try {
      setStoredResult(await updateOcr(currentImage.image_id, regions))
      setSuccess('OCR region changes saved.')
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const addManualRegion = async (polygon: number[][]) => {
    if (!currentImage) return
    setDrawing(false)
    setBusy(true)
    setError('')
    try {
      const data = await addOcrRegion(currentImage.image_id, language, polygon)
      setStoredResult(data)
      setSuccess('Manual region added and sent to OCR.')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const saveCorrection = async (regionId: string, text: string) => {
    if (!currentImage) return
    setError('')
    try {
      setStoredResult(await correctOcr(currentImage.image_id, regionId, text))
      setTextDrafts((current) => {
        const next = { ...current }
        delete next[regionId]
        return next
      })
      setSuccess('Text correction saved.')
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  return (
    <>
      <PageHeading
        eyebrow="PHASE 4 · RECOGNITION"
        title="OCR testing"
        description="Review recognized text, confidence, language, and orientation. Low-confidence results are surfaced for correction."
        action={<button className="button button-primary" disabled={!currentImage || busy} onClick={() => void executeOcr()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Captions size={16} />}{busy ? 'Recognizing…' : 'Run OCR'}</button>}
      />
      {!currentImage ? <NoOcrImage /> : (
        <>
          <section className="panel toolbar-panel ocr-toolbar">
            <div className="field compact-field">
              <label htmlFor="ocr-language">Recognition language</label>
              <select id="ocr-language" value={language} onChange={(event) => setLanguageOverride(event.target.value)}>
                <option value="auto">Auto-detect</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option><option value="en">English</option>
              </select>
            </div>
            <label className="check-option"><input type="checkbox" checked={usePreprocessed} onChange={(event) => setUsePreprocessed(event.target.checked)} />Use saved preprocessed image</label>
            <label className="check-option"><input type="checkbox" checked={retryLowConfidence} onChange={(event) => setRetryLowConfidence(event.target.checked)} />Retry low-confidence regions</label>
            <label className="check-option"><input type="checkbox" checked={bubbleRefinement} onChange={(event) => setBubbleRefinement(event.target.checked)} />Refine speech-bubble text</label>
            <span className="toolbar-image"><ScanText size={14} />{currentImage.filename}</span>
          </section>

          <ApiNotice error={error} success={success} />

          <div className="ocr-grid">
            <section className="panel image-panel">
              <div className="panel-heading">
                <div><h2>OCR polygons</h2><p>{currentImage.width} × {currentImage.height} px · {result?.regions.length ?? 0} text regions</p></div>
                {result && <button className="button button-small button-secondary" onClick={() => setDrawing((value) => !value)}><PencilLine size={14} />{drawing ? 'Cancel drawing' : 'Add missing region'}</button>}
              </div>
              {drawing && <div className="draw-instruction"><span className="draw-dot" /> Drag around missing text. The crop will be sent for recognition.</div>}
              {result ? (
                <RegionCanvas
                  src={imageUrl(currentImage.original_url)}
                  width={currentImage.width}
                  height={currentImage.height}
                  regions={result.regions}
                  drawing={drawing}
                  onDraw={(polygon) => void addManualRegion(polygon)}
                />
              ) : (
                <div className="image-empty"><img src={imageUrl(currentImage.original_url)} alt="Uploaded source page" /><span>Run OCR to inspect recognized text and polygons.</span></div>
              )}
            </section>

            <section className="panel ocr-results-panel">
              <div className="panel-heading">
                <div><h2>Recognized text</h2><p>{result ? `${result.engine} · ${result.elapsed_ms} ms model time` : 'Run OCR to populate results'}</p></div>
                {result && <span className={`confidence-summary${result.low_confidence_count ? ' attention' : ''}`}>{result.low_confidence_count} needs review</span>}
              </div>
              {result?.warnings?.length ? <div className="notice notice-warning compact">{result.warnings.join(' ')}</div> : null}
              {result?.bubble_refinement?.enabled ? (
                <div className="notice notice-info compact">
                  <strong>Speech-bubble OCR</strong>
                  <p>{result.bubble_refinement.bubbles_refined} of {result.bubble_refinement.bubbles_considered} balloon(s) refined · {result.bubble_refinement.regions_updated} line(s) improved · {result.bubble_refinement.regions_added} recovered · {result.bubble_refinement.elapsed_ms} ms</p>
                </div>
              ) : null}
              {result?.regions.length ? (
                <div className="ocr-region-list">
                  {result.regions.map((region, index) => (
                    <article className={`ocr-region-card${region.status === 'ok' ? '' : ' needs-review'}`} key={region.region_id}>
                      <div className="ocr-region-header">
                        <span className="region-number">{String(index + 1).padStart(2, '0')}</span>
                        <strong>{region.region_id}</strong>
                        <span className={`tag ${region.status === 'ok' ? 'tag-success' : 'tag-warning'}`}>{region.status}</span>
                        <span className="ocr-confidence">{Math.round(region.confidence * 100)}%</span>
                      </div>
                      <textarea
                        aria-label={`Recognized text for ${region.region_id}`}
                        value={textDrafts[region.region_id] ?? region.text ?? ''}
                        placeholder="No text recognized"
                        rows={Math.max(2, Math.min(5, (region.text?.length ?? 0) > 60 ? 4 : 2))}
                        onChange={(event) => setTextDrafts((current) => ({ ...current, [region.region_id]: event.target.value }))}
                        onBlur={(event) => {
                          const currentText = event.currentTarget.value
                          if (currentText !== (region.text ?? '')) void saveCorrection(region.region_id, currentText)
                        }}
                      />
                      <div className="ocr-region-footer">
                        <span>{languageNames[region.language ?? result.language] ?? region.language} · {region.orientation}</span>
                        <label className="check-option"><input type="checkbox" checked={region.enabled !== false} onChange={(event) => {
                          const next = result.regions.map((item) => item.region_id === region.region_id ? { ...item, enabled: event.target.checked } : item)
                          void saveRegions(next)
                        }} />Use region</label>
                        <span>{region.preprocess_variant && region.preprocess_variant !== 'original' ? `Retry: ${region.preprocess_variant}` : 'Original image'}</span>
                      </div>
                    </article>
                  ))}
                </div>
              ) : result ? (
                <div className="empty-state compact-empty"><span className="empty-icon"><Captions size={18} /></span><strong>No text recognized</strong><p>Try another language or manually select a missing text area.</p></div>
              ) : (
                <div className="empty-state compact-empty"><span className="empty-icon"><Captions size={18} /></span><strong>OCR results will appear here</strong><p>Model loading may take longer on the first request.</p></div>
              )}
            </section>
          </div>

          {result && (
            <section className="panel response-panel">
              <div className="panel-heading"><div><h2>Recognition response</h2><p>POST /api/v1/ocr · round trip {requestMs ?? '—'} ms · confidence threshold returned by API</p></div><Check size={17} className="muted-icon" /></div>
              <details><summary>Inspect response JSON</summary><pre>{JSON.stringify(result, null, 2)}</pre></details>
            </section>
          )}
        </>
      )}
    </>
  )
}

function NoOcrImage() {
  return <div className="panel no-image-state"><span className="empty-icon"><Captions size={20} /></span><strong>Select an image first</strong><p>Upload a comic page before running OCR.</p><a className="button button-primary" href="/upload">Open image upload</a></div>
}
