import { useRef } from 'react';
import type { CandidateSnapshot } from '~/stores/image-store';
import type { PanelStep } from '~/stores/translation-store';
import type { EditorScope, SelectedRegionRef } from '~/stores/editor-store';
import { TARGET_LANGUAGES } from '~/types/translation';
import { ImagePreview } from './ImagePreview';
import { TranslationSettings } from './TranslationSettings';
import { TranslationProgress } from './TranslationProgress';
import { TextEditor, type RegionEdit } from './TextEditor';
import { CreditDisplay } from './CreditDisplay';
import { OverlayViewer } from './OverlayViewer';
import { KButton, KomaLogo } from './ui';

interface Props {
  open: boolean;
  /** Absolute panel position, controlled by KomaRoot (group with launcher). */
  pos: { x: number; y: number } | null;
  candidates: CandidateSnapshot[];
  selectedCount: number;
  step: PanelStep;
  targetLang: string;
  error?: string;
  creditRefreshKey: number;
  viewingCandidateId?: string;
  /** Editor availability/visibility, synchronized with translation results. */
  hasTranslated: boolean;
  editorOpen: boolean;
  editorScope: EditorScope;
  globalFontFamily: string;
  selectedRegion?: SelectedRegionRef;
  activeCandidateId?: string;
  onClose: () => void;
  /** Drag delta in px; KomaRoot moves launcher + panel together. */
  onDrag: (dx: number, dy: number) => void;
  onDragEnd: () => void;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onAutoDetect: () => void;
  onScreenshot: () => void;
  onRescan: () => void;
  onTargetLangChange: (lang: string) => void;
  onRetryExtract: (id: string) => void;
  onRetryTranslate: (id: string) => void;
  onDownload: (id: string) => void;
  onToggleDisplay: (id: string, original: boolean) => void;
  onEditRegions: (id: string) => void;
  onOpenEditor: (id: string, regionId?: string) => void;
  onToggleEditor: () => void;
  onSelectRegion: (candidateId: string, regionId: string) => void;
  onMoveRegion: (candidateId: string, regionId: string, offsetX: number, offsetY: number) => void;
  onResizeRegion: (candidateId: string, regionId: string, width: number, height: number) => void;
  onManualCapture: (id: string) => void;
  onMarkRegion: (id: string) => void;
  onView: (id: string) => void;
  onCloseView: () => void;
  onChangeRegion: (candidateId: string, regionId: string, patch: Partial<RegionEdit>) => void;
  onTypography: (patch: Partial<RegionEdit>) => void;
  onFontFamilyChange: (fontFamily: string) => void;
  onScopeChange: (scope: EditorScope) => void;
  onResetPosition: () => void;
  onResetSelected: () => void;
  onResetAll: () => void;
  onOpenSettings: () => void;
  onBackToImages: () => void;
  onConfirmTranslate: (lang: string) => void;
  onCancelTranslate: () => void;
}

/**
 * Layout: left workspace (fixed header+actions, scrollable middle, fixed
 * bottom bar) plus an optional right-side Text Editor panel. The editor is
 * not a modal — the workspace stays visible and usable beside it — and the
 * whole group widens/narrows with the toggle (KomaRoot accounts for the
 * width when placing/dragging). Height is capped at 80vh.
 */
export function ImageSelectionPanel(p: Props) {
  const dragRef = useRef<{ lastX: number; lastY: number } | null>(null);

  if (!p.open) return null;

  const viewing = p.candidates.find((c) => c.id === p.viewingCandidateId);
  const finished = p.step === 'processing' && p.candidates.length > 0 &&
    p.candidates.every((c) => !['processing', 'extracting', 'queued'].includes(c.status));
  const actionsDisabled = p.step !== 'images';
  const showEditor = p.editorOpen && p.hasTranslated;
  const firstTranslated = p.candidates.find((c) => c.translatedUrl);
  const activeCandidateId =
    p.selectedRegion?.candidateId ?? p.activeCandidateId ?? firstTranslated?.id;

  const onHeaderDown = (e: React.PointerEvent) => {
    // Never start a header drag from a control: setPointerCapture retargets the
    // subsequent click to the header, so the button's onClick would never fire.
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea, [role="button"]')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { lastX: e.clientX, lastY: e.clientY };
  };
  const onHeaderMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    if (dx !== 0 || dy !== 0) p.onDrag(dx, dy);
  };
  const onHeaderUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    p.onDragEnd();
  };

  return (
    <>
      <section
        role="dialog" aria-label="Koma — Manga translator"
        data-koma-ui="panel"
        data-editor-open={showEditor ? 'true' : 'false'}
        className="koma-pop pointer-events-auto fixed z-[2147483646] flex max-w-[calc(100vw-16px)] overflow-hidden rounded-2xl border border-koma-border bg-koma-bg shadow-[0_8px_32px_rgba(36,35,33,0.22)]"
        style={{
          left: p.pos?.x ?? 16,
          top: p.pos?.y ?? 64,
          height: 'min(80vh, 680px)',
          width: showEditor ? 'min(680px, calc(100vw - 16px))' : 'min(360px, calc(100vw - 16px))',
        }}
      >
        {/* LEFT: image workspace (expands to full width when the editor closes) */}
        <div className={`flex min-h-0 shrink-0 flex-col bg-koma-bg ${showEditor ? 'w-[360px] max-w-[62%]' : 'w-full'}`}>
        {/* A. Fixed header + actions */}
        <header className="shrink-0 border-b border-koma-border bg-koma-panel">
          <div
            className="flex cursor-grab touch-none items-center gap-2 px-3 pt-2 pb-1.5 active:cursor-grabbing"
            onPointerDown={onHeaderDown} onPointerMove={onHeaderMove} onPointerUp={onHeaderUp} onPointerCancel={onHeaderUp}
          >
            <KomaLogo size={18} />
            <div className="leading-tight">
              <div className="text-[13px] font-semibold">Koma</div>
              <div className="text-[10px] text-koma-muted">Manga translator</div>
            </div>
            <span className="ml-2 rounded-full bg-koma-sand px-2 py-0.5 text-[11px] font-medium">
              {p.candidates.length} detected
            </span>
            <span className="ml-auto"><CreditDisplay refreshKey={p.creditRefreshKey} /></span>
            <button type="button" onClick={p.onClose} aria-label="Close panel" className="flex h-7 w-7 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink cursor-pointer">×</button>
          </div>
          <div className="flex gap-1.5 px-3 pb-2.5">
            <KButton variant="secondary" className="flex-1" disabled={actionsDisabled} onClick={p.onAutoDetect}>Auto detect</KButton>
            <KButton variant="secondary" className="flex-1" disabled={actionsDisabled} onClick={p.onScreenshot}>Screenshot</KButton>
            <KButton variant="secondary" className="flex-1" disabled={actionsDisabled} onClick={p.onRescan}>Rescan</KButton>
          </div>
          {p.hasTranslated && (
            <div className="px-3 pb-2.5">
              <KButton
                variant={showEditor ? 'primary' : 'secondary'}
                className="w-full"
                aria-pressed={showEditor}
                aria-label="Toggle Text Editor"
                onClick={p.onToggleEditor}
              >
                Text Editor
              </KButton>
            </div>
          )}
        </header>

        {p.error && p.step === 'images' && (
          <div className="mx-3 mt-2 shrink-0 rounded-lg bg-red-50 px-2.5 py-2 text-[12px] text-koma-danger ring-1 ring-red-100">{p.error}</div>
        )}

        {/* B. Scrollable middle */}
        {p.step === 'settings' && (
          <div className="koma-scroll min-h-0 flex-1 overflow-y-auto">
            <TranslationSettings
              selectedCount={p.selectedCount}
              initialLang={p.targetLang}
              error={p.error}
              onConfirm={p.onConfirmTranslate}
              onBack={p.onBackToImages}
            />
          </div>
        )}

        {p.step === 'processing' && (
          <div className="koma-scroll min-h-0 flex-1 overflow-y-auto">
            <TranslationProgress
              candidates={p.candidates.filter((c) => c.selected || c.translatedUrl || c.status === 'failed')}
              finished={finished}
              onCancel={p.onCancelTranslate}
              onDone={p.onBackToImages}
            />
          </div>
        )}

        {p.step === 'images' && (
          <>
            <div className="flex shrink-0 items-center gap-1.5 px-3 pt-2.5">
              <h2 className="text-[12px] font-semibold">Detected images</h2>
              <span className="text-[11px] text-koma-muted">{p.selectedCount} selected</span>
              <span className="ml-auto flex gap-1">
                <button type="button" onClick={p.onSelectAll} className="rounded px-1.5 py-0.5 text-[11px] text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink cursor-pointer">Select all</button>
                <button type="button" onClick={p.onSelectNone} className="rounded px-1.5 py-0.5 text-[11px] text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink cursor-pointer">None</button>
              </span>
            </div>

            <div className="koma-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2">
              {p.candidates.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 py-8 text-center">
                  <p className="text-[12px] text-koma-muted">No comic images detected yet. Scroll to load more pages, then rescan — or use Screenshot to capture a visible region.</p>
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {p.candidates.map((c, i) => (
                    <ImagePreview
                      key={c.id}
                      candidate={c}
                      index={i}
                      editingRegions={showEditor && activeCandidateId === c.id}
                      selectedRegionId={p.selectedRegion?.candidateId === c.id ? p.selectedRegion.regionId : undefined}
                      onSelectRegion={p.onSelectRegion}
                      onMoveRegion={p.onMoveRegion}
                      onManualCapture={p.onManualCapture}
                      onToggle={p.onToggle}
                      onRetryExtract={p.onRetryExtract}
                      onRetryTranslate={p.onRetryTranslate}
                      onDownload={p.onDownload}
                      onToggleDisplay={p.onToggleDisplay}
                      onEditRegions={p.onEditRegions}
                      onMarkRegion={p.onMarkRegion}
                      onView={p.onView}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* C. Fixed bottom translation bar */}
            <footer className="flex shrink-0 items-center gap-2 border-t border-koma-border bg-koma-panel px-3 py-2.5">
              <span className="shrink-0 text-[11px] text-koma-muted">
                {p.selectedCount} selected
              </span>
              <select
                value={p.targetLang}
                onChange={(e) => p.onTargetLangChange(e.target.value)}
                aria-label="Target language"
                className="min-w-0 flex-1 rounded-lg border border-koma-border bg-koma-sand-soft px-2 py-1.5 text-[12px] text-koma-ink outline-none focus:border-koma-accent"
              >
                {TARGET_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
              <KButton
                variant="primary" className="shrink-0 px-4 py-1.5 text-[13px]"
                disabled={p.selectedCount === 0}
                onClick={p.onOpenSettings}
              >
                Translate{p.selectedCount ? ` (${p.selectedCount})` : ''}
              </KButton>
            </footer>
          </>
        )}
        </div>

        {/* RIGHT: toggle-based Text Editor */}
        {showEditor && (
          <aside
            aria-label="Text Editor"
            data-koma-ui="text-editor-panel"
            className="flex min-w-[220px] flex-1 flex-col border-l border-koma-border bg-koma-panel"
          >
            <div className="koma-scroll min-h-0 flex-1 overflow-y-auto">
              <TextEditor
                candidates={p.candidates}
                selected={p.selectedRegion}
                activeCandidateId={activeCandidateId}
                scope={p.editorScope}
                globalFontFamily={p.globalFontFamily}
                onScopeChange={p.onScopeChange}
                onSelectRegion={p.onSelectRegion}
                onClose={p.onToggleEditor}
                onChangeRegion={p.onChangeRegion}
                onTypography={p.onTypography}
                onFontFamilyChange={p.onFontFamilyChange}
                onResetPosition={p.onResetPosition}
                onResetSelected={p.onResetSelected}
                onResetAll={p.onResetAll}
              />
            </div>
          </aside>
        )}
      </section>

      {viewing ? (
        <OverlayViewer
          candidate={viewing}
          selectedRegionId={p.selectedRegion?.candidateId === viewing.id ? p.selectedRegion.regionId : undefined}
          onSelectRegion={(regionId) => p.onSelectRegion(viewing.id, regionId)}
          onMoveRegion={(regionId, offsetX, offsetY) => p.onMoveRegion(viewing.id, regionId, offsetX, offsetY)}
          onResizeRegion={(regionId, width, height) => p.onResizeRegion(viewing.id, regionId, width, height)}
          onClose={p.onCloseView}
          onEditRegion={(regionId) => {
            p.onCloseView();
            p.onOpenEditor(viewing.id, regionId);
          }}
        />
      ) : null}
    </>
  );
}
