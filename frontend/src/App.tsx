import { useEffect, useState } from 'react'
import {
  Activity,
  BookOpenText,
  Boxes,
  Captions,
  CircleHelp,
  Clock3,
  FileImage,
  Languages,
  LayoutDashboard,
  LoaderCircle,
  PanelsTopLeft,
  ScanText,
  Sparkles,
  WandSparkles,
} from 'lucide-react'
import {
  BrowserRouter,
  NavLink,
  Outlet,
  Route,
  Routes,
  useNavigate,
  useOutletContext,
} from 'react-router-dom'
import './App.css'
import {
  getHealth,
  getHistory,
  getImages,
  getImage,
  imageUrl,
} from './services/api'
import type { HealthResponse, ImageMetadata } from './types/api'
import { DetectionPage } from './pages/DetectionPage'
import { OcrPage } from './pages/OcrPage'
import {
  BubblePage,
  PanelPage,
  PipelinePage,
  PreprocessingPage,
  RenderingPage,
  TextRemovalPage,
  TranslationPage,
} from './pages/StagePages'
import { UploadPage } from './pages/UploadPage'

type WorkbenchContext = {
  currentImage: ImageMetadata | null
  setCurrentImage: (image: ImageMetadata | null) => void
  health: HealthResponse | null
  healthError: string
  refreshHealth: () => Promise<void>
}

const navigation = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/upload', label: 'Image upload', icon: FileImage },
  { to: '/preprocessing', label: 'Preprocessing', icon: WandSparkles },
  { to: '/detection', label: 'Text detection', icon: ScanText },
  { to: '/ocr', label: 'OCR testing', icon: Captions },
  { to: '/bubbles', label: 'Speech bubbles', icon: Boxes },
  { to: '/panels', label: 'Panel detection', icon: PanelsTopLeft },
  { to: '/text-removal', label: 'Text removal', icon: Sparkles },
  { to: '/translation', label: 'Translation', icon: Languages },
  { to: '/rendering', label: 'Text rendering', icon: BookOpenText },
  { to: '/pipeline', label: 'Full pipeline', icon: Activity },
  { to: '/history', label: 'Test history', icon: Clock3 },
]

function useWorkbench() {
  return useOutletContext<WorkbenchContext>()
}

function AppLayout() {
  const [currentImage, setCurrentImage] = useState<ImageMetadata | null>(null)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthError, setHealthError] = useState('')

  const refreshHealth = async () => {
    try {
      setHealth(await getHealth())
      setHealthError('')
    } catch (error) {
      setHealth(null)
      setHealthError(error instanceof Error ? error.message : 'Backend health check failed.')
    }
  }

  useEffect(() => {
    const firstCheck = window.setTimeout(() => void refreshHealth(), 0)
    const timer = window.setInterval(() => void refreshHealth(), 30000)
    return () => {
      window.clearTimeout(firstCheck)
      window.clearInterval(timer)
    }
  }, [])

  const context: WorkbenchContext = {
    currentImage,
    setCurrentImage,
    health,
    healthError,
    refreshHealth,
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><ScanText size={20} /></div>
          <div>
            <strong>Panel Lab</strong>
            <span>COMIC TRANSLATION WORKBENCH</span>
          </div>
        </div>

        <div className="sidebar-label">WORKSPACE</div>
        <nav className="navigation" aria-label="Main navigation">
          {navigation.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
            >
              <Icon size={17} strokeWidth={1.8} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className={`connection-card${health ? ' connected' : ''}`}>
            <span className="connection-dot" />
            <div>
              <strong>{health ? 'Backend connected' : 'Backend unavailable'}</strong>
              <span>{health ? '127.0.0.1:8001' : 'Check API connection'}</span>
            </div>
          </div>
          <div className="local-only"><CircleHelp size={15} /> Local testing only</div>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>Testing bench</strong></div>
          <div className="topbar-right">
            {currentImage && <span className="active-image"><FileImage size={14} /> {currentImage.filename}</span>}
            <span className={`status-pill${health ? ' online' : ' offline'}`}>
              <span className="connection-dot" />{health ? 'API online' : 'API offline'}
            </span>
          </div>
        </header>
        <main className="main-content">
          <Outlet context={context} />
        </main>
      </div>
    </div>
  )
}

function PageHeading({ eyebrow, title, description, action }: {
  eyebrow: string
  title: string
  description: string
  action?: React.ReactNode
}) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  )
}

function OverviewPage() {
  const { health, healthError, refreshHealth } = useWorkbench()
  const [images, setImages] = useState<ImageMetadata[]>([])
  const [history, setHistory] = useState<Record<string, unknown>[]>([])
  const [dataError, setDataError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    Promise.all([getImages(), getHistory()])
      .then(([imageData, historyData]) => {
        if (!active) return
        setImages(imageData)
        setHistory(historyData)
        setDataError('')
      })
      .catch((error: unknown) => {
        if (active) setDataError(error instanceof Error ? error.message : 'Could not load recent tests.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [])

  const modules = health?.modules ?? []

  return (
    <>
      <PageHeading
        eyebrow="LOCAL TEST ENVIRONMENT"
        title="Translation workbench"
        description="Inspect each step of the comic translation pipeline and debug results against the source artwork."
        action={<button className="button button-secondary" onClick={() => void refreshHealth()}><Activity size={16} /> Check connection</button>}
      />

      {healthError && <div className="notice notice-error"><strong>Backend connection failed.</strong> {healthError}</div>}
      {dataError && <div className="notice notice-error">{dataError}</div>}

      <section className="metric-grid" aria-label="Testing metrics">
        <MetricCard label="Backend status" value={health ? 'Connected' : 'Offline'} detail={health?.backend ?? 'Waiting for API'} icon={<Activity size={17} />} tone={health ? 'green' : 'red'} />
        <MetricCard label="Images tested" value={health?.stats.images ?? '—'} detail="Local image library" icon={<FileImage size={17} />} />
        <MetricCard label="OCR successes" value={health?.stats.ocr_success ?? '—'} detail={health?.ocr.loaded ? `Loaded · ${health.ocr.device}` : 'Model loads on first OCR request'} icon={<Captions size={17} />} tone={health?.ocr.loaded ? 'green' : undefined} />
        <MetricCard label="OCR failures" value={health?.stats.ocr_failed ?? '—'} detail="Recorded API failures" icon={<CircleHelp size={17} />} />
      </section>

      <section className="overview-grid">
        <div className="panel module-panel">
          <div className="panel-heading">
            <div><h2>Processing modules</h2><p>Reported by the FastAPI health endpoint</p></div>
            <span className="small-count">{modules.length} modules</span>
          </div>
          {health ? (
            <div className="module-list">
              {modules.map((module) => (
                <div className="module-row" key={module.id}>
                  <span className={`module-indicator${module.ready ? ' ready' : ''}`} />
                  <span className="module-name">{module.name}</span>
                  {module.lazy && <span className="tag">lazy load</span>}
                  <span className={`module-state${module.ready ? ' ready-text' : ''}`}>{module.ready ? 'Available' : 'Unavailable'}</span>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title="Waiting for backend" text="Module status will appear after the health check succeeds." />
          )}
        </div>

        <div className="panel model-panel">
          <div className="panel-heading"><div><h2>OCR engine</h2><p>Runtime status</p></div><Captions size={19} className="muted-icon" /></div>
          <div className="engine-card">
            <div className="engine-logo"><ScanText size={22} /></div>
            <div><strong>PaddleOCR</strong><span>Initial recognition engine</span></div>
            <span className={`engine-status${health?.ocr.loaded ? ' loaded' : ''}`}>{health?.ocr.loaded ? 'Loaded' : 'Lazy'}</span>
          </div>
          <div className="engine-meta">
            <div><span>Device</span><strong>{health?.ocr.device ?? '—'}</strong></div>
            <div><span>Cached languages</span><strong>{health?.ocr.cached_langs?.length ? health.ocr.cached_langs.join(', ') : 'None yet'}</strong></div>
          </div>
          {health?.ocr.error && <div className="notice notice-error compact">{health.ocr.error}</div>}
        </div>
      </section>

      <section className="overview-grid lower-grid">
        <div className="panel">
          <div className="panel-heading">
            <div><h2>Recent images</h2><p>Uploaded to local storage</p></div>
            <span className="small-count">{loading ? 'Loading…' : `${images.length} total`}</span>
          </div>
          {images.length ? (
            <div className="recent-list">
              {images.slice(0, 5).map((image) => (
                <div className="recent-row" key={image.image_id}>
                  <img src={imageUrl(image.original_url)} alt="" />
                  <div className="recent-copy"><strong>{image.filename}</strong><span>{image.width} × {image.height} · {formatDate(image.updated_at)}</span></div>
                  <span className="tag">{image.source_lang} → {image.target_lang}</span>
                </div>
              ))}
            </div>
          ) : <EmptyState title={loading ? 'Loading images' : 'No images yet'} text={loading ? 'Fetching local image history.' : 'Upload an image to start testing the pipeline.'} />}
        </div>
        <div className="panel">
          <div className="panel-heading"><div><h2>Recent processing</h2><p>Latest pipeline runs</p></div><span className="small-count">{history.length} runs</span></div>
          {history.length ? (
            <div className="recent-list">
              {history.slice(0, 5).map((run, index) => (
                <div className="recent-row history-row" key={String(run.id ?? index)}>
                  <div className={`history-mark${Array.isArray(run.failed_stages) && run.failed_stages.length ? ' failed' : ''}`}><Activity size={15} /></div>
                  <div className="recent-copy"><strong>{String(run.filename ?? run.image_id ?? 'Processing run')}</strong><span>{String(run.source_lang ?? '—')} → {String(run.target_lang ?? '—')} · {formatDate(String(run.created_at ?? ''))}</span></div>
                  <span className="tag">{typeof run.duration_ms === 'number' ? `${Math.round(run.duration_ms)} ms` : '—'}</span>
                </div>
              ))}
            </div>
          ) : <EmptyState title={loading ? 'Loading history' : 'No pipeline runs'} text={loading ? 'Fetching locally stored test history.' : 'Completed pipeline runs will appear here.'} />}
        </div>
      </section>
    </>
  )
}

function MetricCard({ label, value, detail, icon, tone }: {
  label: string
  value: string | number
  detail: string
  icon: React.ReactNode
  tone?: 'green' | 'red'
}) {
  return (
    <div className="metric-card">
      <div className="metric-top"><span>{label}</span><span className={`metric-icon${tone ? ` ${tone}` : ''}`}>{icon}</span></div>
      <strong className="metric-value">{value}</strong>
      <span className="metric-detail">{detail}</span>
    </div>
  )
}

function EmptyState({ title, text }: { title: string; text: string }) {
  return <div className="empty-state"><span className="empty-icon"><FileImage size={19} /></span><strong>{title}</strong><p>{text}</p></div>
}

function HistoryPage() {
  const { setCurrentImage } = useWorkbench()
  const navigate = useNavigate()
  const [entries, setEntries] = useState<Record<string, unknown>[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    getHistory()
      .then(setEntries)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not load history.'))
      .finally(() => setLoading(false))
  }, [])

  const openRun = async (entry: Record<string, unknown>) => {
    try {
      if (typeof entry.image_id !== 'string') throw new Error('This history record has no image ID.')
      setCurrentImage(await getImage(entry.image_id))
      navigate('/detection')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not reopen this test.')
    }
  }

  return (
    <>
      <PageHeading eyebrow="LOCAL RECORDS" title="Test history" description="Reopen images associated with previous pipeline runs." />
      {error && <div className="notice notice-error">{error}</div>}
      <div className="panel">
        {loading ? <LoadingState label="Loading local history…" /> : entries.length ? (
          <div className="table-scroll"><table className="data-table">
            <thead><tr><th>Image</th><th>Date</th><th>Languages</th><th>OCR</th><th>Removal</th><th>Duration</th><th /></tr></thead>
            <tbody>{entries.map((entry, index) => (
              <tr key={String(entry.id ?? index)}>
                <td><strong>{String(entry.filename ?? entry.image_id ?? '—')}</strong></td>
                <td>{formatDate(String(entry.created_at ?? ''))}</td>
                <td>{String(entry.source_lang ?? '—')} → {String(entry.target_lang ?? '—')}</td>
                <td><span className="tag">{String(entry.ocr_status ?? '—')}</span></td>
                <td><span className="tag">{String(entry.text_removal_status ?? '—')}</span></td>
                <td>{typeof entry.duration_ms === 'number' ? `${Math.round(entry.duration_ms)} ms` : '—'}</td>
                <td><button className="button button-small button-secondary" onClick={() => void openRun(entry)}>Reopen</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <EmptyState title="No saved runs" text="Run the full pipeline to create local history records." />}
      </div>
    </>
  )
}

function LoadingState({ label }: { label: string }) {
  return <div className="loading-state"><LoaderCircle size={18} className="spin" />{label}</div>
}

function formatDate(value: string) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function RoutedWorkbench() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<OverviewPage />} />
        <Route path="upload" element={<UploadPage />} />
        <Route path="preprocessing" element={<PreprocessingPage />} />
        <Route path="detection" element={<DetectionPage />} />
        <Route path="ocr" element={<OcrPage />} />
        <Route path="bubbles" element={<BubblePage />} />
        <Route path="panels" element={<PanelPage />} />
        <Route path="text-removal" element={<TextRemovalPage />} />
        <Route path="translation" element={<TranslationPage />} />
        <Route path="rendering" element={<RenderingPage />} />
        <Route path="pipeline" element={<PipelinePage />} />
        <Route path="history" element={<HistoryPage />} />
      </Route>
    </Routes>
  )
}

export default function App() {
  return <BrowserRouter><RoutedWorkbench /></BrowserRouter>
}

export type { WorkbenchContext }
