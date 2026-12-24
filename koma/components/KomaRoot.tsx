import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FloatingLauncher } from './FloatingLauncher';
import { ImageSelectionPanel } from './ImageSelectionPanel';
import { useImageDetection } from '~/hooks/useImageDetection';
import { useImageSelection } from '~/hooks/useImageSelection';
import { useTranslation } from '~/hooks/useTranslation';
import { imageStore } from '~/stores/image-store';
import { popupStore } from '~/stores/popup-store';
import { translationStore } from '~/stores/translation-store';
import {
  editorStore,
  hasTranslatedImages,
  resetPatchFor,
  withGlobalFontFamily,
  type EditorScope,
} from '~/stores/editor-store';
import { CAPTURE_VISIBILITY_EVENT, extractImage, downloadOriginal } from '~/services/image-extractor';
import {
  EDIT_REGION_EVENT,
  MOVE_REGION_EVENT,
  RESIZE_REGION_EVENT,
  SELECT_REGION_EVENT,
  highlightSelectedRegion,
  renderRegionOverlay,
  setShowingOriginal,
  type EditRegionEventDetail,
  type MoveRegionEventDetail,
  type ResizeRegionEventDetail,
} from '~/services/translated-display';
import { ScreenshotOverlay } from './ScreenshotOverlay';
import { ManualCapture } from './ManualCapture';
import type { RegionEdit } from './TextEditor';

const POS_KEY = 'koma:launcher-pos';
const LAUNCHER_SIZE = 52;
const PANEL_W = 360;
const EDITOR_W = 320;
const PANEL_MAX_H = 680;

interface Pos { x: number; y: number }

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

/** Total panel-group width for the current editor visibility. */
function totalPanelWidth(editorOpen: boolean) {
  return Math.min(editorOpen ? PANEL_W + EDITOR_W : PANEL_W, window.innerWidth - 16);
}

/**
 * Visibility gate. When the toolbar popup switch is OFF nothing renders and
 * no detectors/listeners run. The content script also removes the whole
 * Shadow DOM host, so a disabled extension leaves no trace in the page.
 */
export function KomaRoot() {
  const { enabled, loaded } = popupStore.usePopupState();
  if (!loaded || !enabled) return null;
  return <KomaActive />;
}

function KomaActive() {
  const { autoDetect, rescan } = useImageDetection();
  const { candidates, selectedCount, toggle, selectAll, selectNone } = useImageSelection();
  const { start, cancel, retryCandidates, refreshOverlays } = useTranslation();
  const tState = translationStore.useTranslationState();
  const editorState = editorStore.useEditorState();
  const [open, setOpen] = useState(false);
  // The launcher is the group anchor; the panel keeps a fixed offset from it,
  // so dragging either one moves both together.
  const [launcherPos, setLauncherPos] = useState<Pos | null>(null);
  const [panelOffset, setPanelOffset] = useState<Pos>({ x: -(PANEL_W + 10), y: 0 });
  const [viewingCandidateId, setViewingCandidateId] = useState<string | undefined>(undefined);
  const [manualCandidateId, setManualCandidateId] = useState<string | undefined>(undefined);
  const [screenshotMode, setScreenshotMode] = useState(false);
  // True while a screenshot capture runs: panel/launcher hide so Koma's own
  // UI can never appear inside a captured image; `open` state is untouched.
  const [captureHidden, setCaptureHidden] = useState(false);
  const [markMode, setMarkMode] = useState(false);
  const [creditRefreshKey, setCreditRefreshKey] = useState(0);
  const [resizeTick, setResizeTick] = useState(0);
  const prevStatus = useRef<string | undefined>(undefined);
  const launcherPosRef = useRef<Pos | null>(null);
  const openRef = useRef(false);
  const editorOpenRef = useRef(false);
  launcherPosRef.current = launcherPos;
  openRef.current = open;

  const hasTranslated = hasTranslatedImages(candidates);
  const editorVisible = editorState.open && hasTranslated;
  editorOpenRef.current = editorVisible;

  // Restore the remembered launcher position (group position) once per page.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let saved: Pos | null = null;
      try {
        const v = await chrome.storage.session.get(POS_KEY);
        saved = (v?.[POS_KEY] as Pos | undefined) ?? null;
      } catch { /* session storage unavailable */ }
      if (cancelled) return;
      setLauncherPos({
        x: saved ? clamp(saved.x, 4, window.innerWidth - LAUNCHER_SIZE - 4) : window.innerWidth - LAUNCHER_SIZE - 16,
        y: saved ? clamp(saved.y, 4, window.innerHeight - LAUNCHER_SIZE - 4) : Math.round(window.innerHeight * 0.55),
      });
    })();
    return () => { cancelled = true; };
  }, []);

  // Place the panel next to the launcher each time it opens (or the editor
  // toggles, changing the group width) — not on every launcher move,
  // otherwise dragging would reset the relative offset.
  useLayoutEffect(() => {
    if (!open) return;
    const lp = launcherPosRef.current;
    if (!lp) return;
    const panelW = totalPanelWidth(editorVisible);
    const panelH = Math.min(window.innerHeight * 0.8, PANEL_MAX_H);
    const rightX = lp.x + LAUNCHER_SIZE + 10;
    const px = rightX + panelW + 8 <= window.innerWidth
      ? rightX
      : clamp(lp.x - panelW - 10, 8, window.innerWidth - panelW - 8);
    const py = clamp(lp.y, 8, Math.max(8, window.innerHeight - panelH - 8));
    setPanelOffset({ x: px - lp.x, y: py - lp.y });
    // resizeTick re-runs this after a viewport change so the panel stays on
    // screen; it intentionally does not run on every drag.
  }, [open, resizeTick, editorVisible]);

  const persistLauncherPos = useCallback(() => {
    const p = launcherPosRef.current;
    if (p) chrome.storage.session.set({ [POS_KEY]: p }).catch(() => { });
  }, []);

  // Move the whole group; bounds keep both launcher and panel on screen.
  const moveGroup = useCallback((dx: number, dy: number) => {
    setLauncherPos((cur) => {
      if (!cur) return cur;
      const panelOpen = openRef.current;
      const off = panelOffset;
      const panelW = totalPanelWidth(editorOpenRef.current);
      const panelH = Math.min(window.innerHeight * 0.8, PANEL_MAX_H);
      let minX = 4;
      let maxX = window.innerWidth - LAUNCHER_SIZE - 4;
      let minY = 4;
      let maxY = window.innerHeight - LAUNCHER_SIZE - 4;
      if (panelOpen) {
        minX = Math.max(minX, -off.x);
        maxX = Math.min(maxX, window.innerWidth - panelW - off.x);
        minY = Math.max(minY, -off.y);
        maxY = Math.min(maxY, window.innerHeight - panelH - off.y);
      }
      if (minX > maxX) { minX = 4; maxX = window.innerWidth - LAUNCHER_SIZE - 4; }
      if (minY > maxY) { minY = 4; maxY = window.innerHeight - LAUNCHER_SIZE - 4; }
      return {
        x: clamp(cur.x + dx, minX, maxX),
        y: clamp(cur.y + dy, minY, maxY),
      };
    });
  }, [panelOffset]);

  useEffect(() => {
    const onResize = () => {
      refreshOverlays();
      // Pull the group back into view when the viewport shrinks; resizeTick
      // also re-places an open panel next to the launcher.
      setLauncherPos((cur) => cur ? {
        x: clamp(cur.x, 4, window.innerWidth - LAUNCHER_SIZE - 4),
        y: clamp(cur.y, 4, window.innerHeight - LAUNCHER_SIZE - 4),
      } : cur);
      setResizeTick((t) => t + 1);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [refreshOverlays]);

  useEffect(() => {
    const terminal = ['completed', 'completed_with_errors', 'failed', 'cancelled'].includes(tState.jobStatus ?? '');
    if (terminal && prevStatus.current !== tState.jobStatus) setCreditRefreshKey((k) => k + 1);
    prevStatus.current = tState.jobStatus;
  }, [tState.jobStatus]);

  useEffect(() => {
    if (candidates.length === 0) setOpen(false);
  }, [candidates.length]);

  useEffect(() => {
    const onCaptureVisibility = (event: Event) => {
      setCaptureHidden(Boolean((event as CustomEvent<{ active: boolean }>).detail?.active));
    };
    window.addEventListener(CAPTURE_VISIBILITY_EVENT, onCaptureVisibility);
    return () => window.removeEventListener(CAPTURE_VISIBILITY_EVENT, onCaptureVisibility);
  }, []);

  // Keep editor visibility synchronized with translation results: no
  // translated images => editor closed, button hidden, selection cleared.
  // Global typography settings themselves are preserved.
  useEffect(() => {
    if (!hasTranslated && (editorState.open || editorState.selected)) {
      editorStore.set({ open: false, selected: undefined });
    }
  }, [hasTranslated, editorState.open, editorState.selected]);

  // Drop a selection whose candidate/region no longer exists (cleared job,
  // pruned images, re-translation).
  const sel = editorState.selected;
  useEffect(() => {
    if (!sel) return;
    const ok = candidates.some((c) => c.id === sel.candidateId && c.regions?.some((r) => r.id === sel.regionId));
    if (!ok) editorStore.set({ selected: undefined });
  }, [sel, candidates]);

  // Page-overlay selection border (direct DOM tweak; no overlay re-render).
  useEffect(() => {
    highlightSelectedRegion(sel?.candidateId, sel?.regionId);
  }, [sel]);

  const retryExtract = useCallback(async (id: string) => {
    const c = imageStore.get(id);
    if (!c) return;
    imageStore.patch(id, { status: 'extracting', error: undefined, progressLabel: 'Capturing…' });
    try {
      const blob = await extractImage(c);
      imageStore.patch(id, { blob, status: 'idle', error: undefined, progressLabel: undefined });
    } catch (e) {
      imageStore.patch(id, { status: 'extract-error', error: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const handleDownload = useCallback(async (id: string) => {
    const c = imageStore.get(id);
    if (!c) return;
    try {
      await downloadOriginal(c);
    } catch (e) {
      imageStore.patch(id, { status: 'extract-error', error: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const handleToggleDisplay = useCallback((id: string, original: boolean) => {
    const c = imageStore.get(id);
    if (c) setShowingOriginal(c, original);
  }, []);

  const selectRegion = useCallback((candidateId: string, regionId: string) => {
    editorStore.set({ selected: { candidateId, regionId }, activeCandidateId: candidateId });
  }, []);

  const handleOpenEditor = useCallback((id: string, regionId?: string) => {
    setViewingCandidateId(undefined);
    editorStore.set({
      open: true,
      activeCandidateId: id,
      selected: regionId ? { candidateId: id, regionId }
        : editorStore.state.selected?.candidateId === id ? editorStore.state.selected : undefined,
    });
    translationStore.set({ step: 'images' });
    setOpen(true);
  }, []);

  const handleEditRegions = useCallback((id: string) => {
    handleOpenEditor(id);
  }, [handleOpenEditor]);

  const toggleEditor = useCallback(() => {
    if (!hasTranslatedImages(imageStore.list())) return;
    const st = editorStore.state;
    const firstTranslated = imageStore.list().find((c) => c.translatedUrl);
    editorStore.set({
      open: !st.open,
      activeCandidateId: st.activeCandidateId ?? st.selected?.candidateId ?? firstTranslated?.id,
    });
  }, []);

  /** CSS-only region update on the existing overlay. No OCR/removal/reprocessing. */
  const applyRegionEdit = useCallback((candidateId: string, regionId: string, patch: Partial<RegionEdit>) => {
    const c = imageStore.get(candidateId);
    if (!c?.regions) return;
    c.regions = c.regions.map((r) => (r.id === regionId ? { ...r, ...patch } : r));
    imageStore.patch(candidateId, { regions: c.regions });
    renderRegionOverlay(c);
  }, []);

  /** Apply a patch to a grouped set of (candidate, region) targets at once. */
  const applyToRegions = useCallback((
    targets: { candidateId: string; regionId: string }[],
    patch: Partial<RegionEdit>,
  ) => {
    const byCandidate = new Map<string, Set<string>>();
    targets.forEach((t) => {
      if (!byCandidate.has(t.candidateId)) byCandidate.set(t.candidateId, new Set());
      byCandidate.get(t.candidateId)!.add(t.regionId);
    });
    byCandidate.forEach((regionIds, candidateId) => {
      const c = imageStore.get(candidateId);
      if (!c?.regions) return;
      c.regions = c.regions.map((r) => (regionIds.has(r.id) ? { ...r, ...patch } : r));
      imageStore.patch(candidateId, { regions: c.regions });
      renderRegionOverlay(c);
    });
  }, []);

  const allRegionTargets = useCallback(() =>
    imageStore.list().flatMap((c) => (c.regions ?? []).map((r) => ({ candidateId: c.id, regionId: r.id }))),
  []);

  /** Scope-resolved typography: all regions, or only the selected one. */
  const handleTypography = useCallback((patch: Partial<RegionEdit>) => {
    const st = editorStore.state;
    if (st.scope === 'all') {
      applyToRegions(allRegionTargets(), patch);
    } else if (st.selected) {
      applyRegionEdit(st.selected.candidateId, st.selected.regionId, patch);
    }
  }, [applyRegionEdit, applyToRegions, allRegionTargets]);

  /** Font family is always global: every region of every translated image,
   *  preserving each region's size/position/alignment/customizations. */
  const handleFontFamilyChange = useCallback((fontFamily: string) => {
    editorStore.set({ globalFontFamily: fontFamily });
    imageStore.list().forEach((s) => {
      const c = imageStore.get(s.id);
      if (!c?.regions?.length) return;
      c.regions = withGlobalFontFamily(c.regions, fontFamily);
      imageStore.patch(c.id, { regions: c.regions });
      renderRegionOverlay(c);
    });
  }, []);

  const handleScopeChange = useCallback((scope: EditorScope) => {
    editorStore.set({ scope });
  }, []);

  const handleMoveRegion = useCallback((candidateId: string, regionId: string, offsetX: number, offsetY: number) => {
    applyRegionEdit(candidateId, regionId, { offsetX, offsetY });
  }, [applyRegionEdit]);

  const handleResizeRegion = useCallback((candidateId: string, regionId: string, width: number, height: number, offsetX: number, offsetY: number) => {
    // West/north handle drags also move the box origin, so the offset
    // (already image-relative natural px) is committed with the new size.
    applyRegionEdit(candidateId, regionId, { resizedWidth: width, resizedHeight: height, offsetX, offsetY });
  }, [applyRegionEdit]);

  /** Manual screenshot recovery finished: store the stitched blob and enter
   *  the normal translation workflow (extraction short-circuits on blob). */
  const handleManualCaptured = useCallback((candidateId: string, blob: Blob) => {
    const previous = imageStore.get(candidateId)?.capturedUrl;
    const capturedUrl = URL.createObjectURL(blob);
    if (previous && previous.startsWith('blob:')) URL.revokeObjectURL(previous);
    imageStore.patch(candidateId, {
      blob,
      capturedUrl,
      acquisitionMethod: 'manual-screenshot',
      status: 'idle',
      error: undefined,
      progressLabel: undefined,
    });
    setManualCandidateId(undefined);
    void retryCandidates([candidateId]);
  }, [retryCandidates]);

  const resetOneRegion = useCallback((candidateId: string, regionId: string) => {
    const defaults = editorStore.getDefaults(candidateId, regionId);
    if (!defaults) return;
    applyRegionEdit(candidateId, regionId, resetPatchFor(defaults, editorStore.state.globalFontFamily));
  }, [applyRegionEdit]);

  const handleResetSelected = useCallback(() => {
    const s = editorStore.state.selected;
    if (s) resetOneRegion(s.candidateId, s.regionId);
  }, [resetOneRegion]);

  const handleResetAll = useCallback(() => {
    // Batched per candidate: one store patch + overlay render per image.
    const gf = editorStore.state.globalFontFamily;
    imageStore.list().forEach((s) => {
      const c = imageStore.get(s.id);
      if (!c?.regions?.length) return;
      let changed = false;
      const next = c.regions.map((r) => {
        const defaults = editorStore.getDefaults(c.id, r.id);
        if (!defaults) return r;
        changed = true;
        return { ...r, ...resetPatchFor(defaults, gf) };
      });
      if (!changed) return;
      c.regions = next;
      imageStore.patch(c.id, { regions: next });
      renderRegionOverlay(c);
    });
  }, []);

  const handleResetPosition = useCallback(() => {
    const s = editorStore.state.selected;
    if (s) applyRegionEdit(s.candidateId, s.regionId, { offsetX: 0, offsetY: 0 });
  }, [applyRegionEdit]);

  const openScreenshot = useCallback(() => {
    setOpen(false); // panel hidden during selection; restored afterwards
    setMarkMode(false);
    setScreenshotMode(true);
  }, []);

  const openMarkRegion = useCallback((id: string) => {
    const c = imageStore.get(id);
    c?.element?.scrollIntoView({ block: 'center', inline: 'center' });
    setOpen(false);
    setViewingCandidateId(undefined);
    setMarkMode(true);
    setScreenshotMode(true);
  }, []);

  const confirmScreenshot = useCallback((blob: Blob, width: number, height: number) => {
    const id = imageStore.addScreenshot(blob, width, height);
    setScreenshotMode(false);
    setMarkMode(false);
    setOpen(true);
    // Manual fallback: run the normal OCR → removal → translation pipeline on
    // just the marked crop and return a new editable overlay.
    translationStore.set({ error: undefined });
    void retryCandidates([id]);
  }, [retryCandidates]);

  const cancelScreenshot = useCallback(() => {
    setScreenshotMode(false);
    setMarkMode(false);
    setOpen(true);
  }, []);

  const handleView = useCallback((id: string) => {
    setViewingCandidateId(id);
  }, []);
  const handleCloseView = useCallback(() => setViewingCandidateId(undefined), []);

  // Page overlays dispatch these: click opens the editor, pointerdown
  // selects, drag-end commits the new natural-pixel position/size.
  useEffect(() => {
    const onEdit = (event: Event) => {
      const detail = (event as CustomEvent<EditRegionEventDetail>).detail;
      if (detail?.candidateId) handleOpenEditor(detail.candidateId, detail.regionId);
    };
    const onSelect = (event: Event) => {
      const detail = (event as CustomEvent<EditRegionEventDetail>).detail;
      if (detail?.candidateId && detail?.regionId) selectRegion(detail.candidateId, detail.regionId);
    };
    const onMove = (event: Event) => {
      const detail = (event as CustomEvent<MoveRegionEventDetail>).detail;
      if (detail?.candidateId && detail?.regionId) {
        selectRegion(detail.candidateId, detail.regionId);
        handleMoveRegion(detail.candidateId, detail.regionId, detail.offsetX, detail.offsetY);
      }
    };
    const onResize = (event: Event) => {
      const detail = (event as CustomEvent<ResizeRegionEventDetail>).detail;
      if (detail?.candidateId && detail?.regionId) {
        selectRegion(detail.candidateId, detail.regionId);
        handleResizeRegion(detail.candidateId, detail.regionId, detail.width, detail.height, detail.offsetX, detail.offsetY);
      }
    };
    window.addEventListener(EDIT_REGION_EVENT, onEdit);
    window.addEventListener(SELECT_REGION_EVENT, onSelect);
    window.addEventListener(MOVE_REGION_EVENT, onMove);
    window.addEventListener(RESIZE_REGION_EVENT, onResize);
    return () => {
      window.removeEventListener(EDIT_REGION_EVENT, onEdit);
      window.removeEventListener(SELECT_REGION_EVENT, onSelect);
      window.removeEventListener(MOVE_REGION_EVENT, onMove);
      window.removeEventListener(RESIZE_REGION_EVENT, onResize);
    };
  }, [handleOpenEditor, handleMoveRegion, handleResizeRegion, selectRegion]);

  return (
    <div className="koma-root pointer-events-none" data-koma-ui="root" style={{ pointerEvents: 'none' }}>
      {screenshotMode && (
        <ScreenshotOverlay
          mode={markMode ? 'mark' : 'screenshot'}
          onConfirm={confirmScreenshot}
          onCancel={cancelScreenshot}
        />
      )}
      {manualCandidateId && (
        <ManualCapture
          candidateId={manualCandidateId}
          onClose={() => setManualCandidateId(undefined)}
          onCaptured={handleManualCaptured}
        />
      )}
      <ImageSelectionPanel
        open={open && !captureHidden}
        pos={launcherPos ? { x: launcherPos.x + panelOffset.x, y: launcherPos.y + panelOffset.y } : null}
        candidates={candidates}
        selectedCount={selectedCount}
        step={tState.step}
        targetLang={tState.targetLang}
        error={tState.error}
        creditRefreshKey={creditRefreshKey}
        viewingCandidateId={viewingCandidateId}
        hasTranslated={hasTranslated}
        editorOpen={editorVisible}
        editorScope={editorState.scope}
        globalFontFamily={editorState.globalFontFamily}
        selectedRegion={editorState.selected}
        activeCandidateId={editorState.activeCandidateId}
        onClose={() => {
          setOpen(false);
          setViewingCandidateId(undefined);
        }}
        onDrag={moveGroup}
        onDragEnd={persistLauncherPos}
        onToggle={toggle}
        onSelectAll={selectAll}
        onSelectNone={selectNone}
        onAutoDetect={autoDetect}
        onScreenshot={openScreenshot}
        onRescan={rescan}
        onTargetLangChange={(lang) => translationStore.set({ targetLang: lang })}
        onRetryExtract={retryExtract}
        onRetryTranslate={(id) => void retryCandidates([id])}
        onDownload={(id) => void handleDownload(id)}
        onToggleDisplay={handleToggleDisplay}
        onEditRegions={handleEditRegions}
        onOpenEditor={handleOpenEditor}
        onToggleEditor={toggleEditor}
        onSelectRegion={selectRegion}
        onMoveRegion={handleMoveRegion}
        onResizeRegion={handleResizeRegion}
        onManualCapture={(id) => setManualCandidateId(id)}
        onMarkRegion={openMarkRegion}
        onView={handleView}
        onCloseView={handleCloseView}
        onChangeRegion={applyRegionEdit}
        onTypography={handleTypography}
        onFontFamilyChange={handleFontFamilyChange}
        onScopeChange={handleScopeChange}
        onResetPosition={handleResetPosition}
        onResetSelected={handleResetSelected}
        onResetAll={handleResetAll}
        onOpenSettings={() => translationStore.set({ step: 'settings', error: undefined })}
        onBackToImages={() => translationStore.set({ step: 'images', error: undefined })}
        onConfirmTranslate={(lang) => void start(lang)}
        onCancelTranslate={() => void cancel()}
      />

      <FloatingLauncher
        // ON means the launcher is available on every site, even before any
        // image is detected (Auto detect lives inside the panel).
        visible={!screenshotMode && !captureHidden}
        open={open}
        pos={launcherPos}
        onToggle={() => setOpen((v) => !v)}
        onMove={moveGroup}
        onDragEnd={persistLauncherPos}
      />

    </div>
  );
}
