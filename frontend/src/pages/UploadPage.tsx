import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpFromLine, FileImage, ImagePlus, LoaderCircle, UploadCloud } from 'lucide-react'
import { PageHeading } from './components'
import { errorMessage, imageUrl, uploadImage } from '../services/api'
import type { ImageMetadata } from '../types/api'
import { useWorkbench } from '../workbench'

const languages = [
  { value: 'ja', label: 'Japanese' },
  { value: 'ko', label: 'Korean' },
  { value: 'ch', label: 'Chinese' },
  { value: 'en', label: 'English' },
]
const sourceLanguages = [{ value: 'auto', label: 'Auto-detect' }, ...languages]

export function UploadPage() {
  const { currentImage, setCurrentImage } = useWorkbench()
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const previewUrl = useMemo(() => file ? URL.createObjectURL(file) : '', [file])
  const [sourceLang, setSourceLang] = useState('auto')
  const [targetLang, setTargetLang] = useState('en')
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [requestMs, setRequestMs] = useState<number | null>(null)

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  const chooseFile = (selected?: File) => {
    if (!selected) return
    setSuccess('')
    setError('')
    if (!/^image\/(jpeg|png|webp)$/i.test(selected.type)) {
      setFile(null)
      setError('Choose a JPG, PNG, or WebP image.')
      return
    }
    setFile(selected)
  }

  const submit = async () => {
    if (!file) {
      setError('Choose an image before starting a test.')
      return
    }
    setBusy(true)
    setError('')
    setSuccess('')
    const started = performance.now()
    try {
      const image: ImageMetadata = await uploadImage(file, sourceLang, targetLang)
      setRequestMs(Math.round(performance.now() - started))
      setCurrentImage(image)
      setSuccess(`Uploaded ${image.filename} successfully.`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeading eyebrow="IMAGE INPUT" title="Upload a comic page" description="Keep an original image in local storage and use it across independent API tests." />
      <div className="upload-layout">
        <section className="panel upload-panel">
          <div
            className={`drop-zone${dragging ? ' drag-active' : ''}${file ? ' has-file' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              chooseFile(event.dataTransfer.files[0])
            }}
          >
            {file && previewUrl ? (
              <div className="upload-preview">
                <img src={previewUrl} alt="Selected comic page preview" />
                <button className="button button-small button-secondary" onClick={() => fileInput.current?.click()}><ImagePlus size={14} /> Change image</button>
              </div>
            ) : (
              <div className="drop-placeholder">
                <span className="drop-icon"><UploadCloud size={24} /></span>
                <strong>Drop your image here</strong>
                <span>or browse files from your device</span>
                <button className="button button-secondary" onClick={() => fileInput.current?.click()}><FileImage size={15} /> Browse images</button>
                <small>JPG, PNG, WebP · maximum size set by the backend</small>
              </div>
            )}
            <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => chooseFile(event.target.files?.[0])} />
          </div>

          {error && <div className="notice notice-error">{error}</div>}
          {success && <div className="notice notice-success">{success}{requestMs !== null && <span className="notice-time">{requestMs} ms</span>}</div>}

          <div className="upload-settings">
            <div className="field">
              <label htmlFor="source-language">Source language</label>
              <select id="source-language" value={sourceLang} onChange={(event) => setSourceLang(event.target.value)}>
                {sourceLanguages.map((language) => <option key={language.value} value={language.value}>{language.label}</option>)}
              </select>
            </div>
            <div className="language-arrow">→</div>
            <div className="field">
              <label htmlFor="target-language">Target language</label>
              <select id="target-language" value={targetLang} onChange={(event) => setTargetLang(event.target.value)}>
                {languages.map((language) => <option key={language.value} value={language.value}>{language.label}</option>)}
              </select>
            </div>
          </div>
          <button className="button button-primary upload-submit" disabled={busy || !file} onClick={() => void submit()}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <ArrowUpFromLine size={16} />}
            {busy ? 'Uploading image…' : 'Upload and use for testing'}
          </button>
        </section>

        <aside className="upload-aside">
          <div className="panel image-info-panel">
            <div className="panel-heading"><div><h2>Image details</h2><p>Current local test image</p></div><FileImage size={18} className="muted-icon" /></div>
            {file ? (
              <ImageDetails filename={file.name} sizeBytes={file.size} dimensions={previewUrl} />
            ) : currentImage ? (
              <div className="current-image-details">
                <img src={imageUrl(currentImage.original_url)} alt="" />
                <strong>{currentImage.filename}</strong>
                <span>{currentImage.width} × {currentImage.height}</span>
                <span>{formatBytes(currentImage.size_bytes)}</span>
              </div>
            ) : (
              <div className="info-empty">No image selected. Upload one to get started.</div>
            )}
          </div>
          <div className="notice notice-info">
            <strong>Long pages supported</strong>
            <p>Webtoon and other tall images can be tiled during text detection. The source image remains available for comparison.</p>
          </div>
        </aside>
      </div>
    </>
  )
}

function ImageDetails({ filename, sizeBytes, dimensions }: { filename: string; sizeBytes: number; dimensions: string }) {
  const [size, setSize] = useState('')
  useEffect(() => {
    const image = new Image()
    image.onload = () => setSize(`${image.naturalWidth} × ${image.naturalHeight}`)
    image.src = dimensions
    return () => { image.onload = null }
  }, [dimensions])
  return (
    <dl className="detail-list">
      <div><dt>File name</dt><dd>{filename}</dd></div>
      <div><dt>Dimensions</dt><dd>{size || 'Reading…'}</dd></div>
      <div><dt>File size</dt><dd>{formatBytes(sizeBytes)}</dd></div>
      <div><dt>Format</dt><dd>{filename.split('.').pop()?.toUpperCase() ?? '—'}</dd></div>
    </dl>
  )
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
