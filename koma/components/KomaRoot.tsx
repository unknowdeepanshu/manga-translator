import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FloatingLauncher } from './FloatingLauncher';
import { ImageSelectionPanel } from './ImageSelectionPanel';
import { useImageDetection } from '~/hooks/useImageDetection';
import { useImageSelection } from '~/hooks/useImageSelection';
import { useTranslation } from '~/hooks/useTranslation';
import { imageStore } from '~/stores/image-store';
import { popupStore } from '~/stores/popup-store';
import { translationStore } from '~/stores/translation-store';
import { extractImage, downloadOriginal } from '~/services/image-extractor';
import { setShowingOriginal, renderRegionOverlay } from '~/services/translated-display';
import { ScreenshotOverlay } from './ScreenshotOverlay';

const POS_KEY = 'koma:launcher-pos';
const LAUNCHER_SIZE = 52;
const PANEL_W = 360;
const PANEL_MAX_H = 680;

interface Pos { x: number; y: number }

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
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
  const [open, setOpen] = useState(false);
  // The launcher is the group anchor; the panel keeps a fixed offset from it,
  // so dragging either one moves both together.
  const [launcherPos, setLauncherPos] = useState<Pos | null>(null);
  const [panelOffset, setPanelOffset] = useState<Pos>({ x: -(PANEL_W + 10), y: 0 });
  const [editingCandidateId, setEditingCandidateId] = useState<string | undefined>(undefined);
  const [screenshotMode, setScreenshotMode] = useState(false);
  const [creditRefreshKey, setCreditRefreshKey] = useState(0);
  const [resizeTick, setResizeTick] = useState(0);
  const prevStatus = useRef<string | undefined>(undefined);
  const launcherPosRef = useRef<Pos | null>(null);
  const openRef = useRef(false);
  launcherPosRef.current = launcherPos;
  openRef.current = open;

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

  // Place the panel next to the launcher each time it opens (not on every
  // launcher move, otherwise dragging would reset the relative offset).
  useLayoutEffect(() => {
    if (!open) return;
    const lp = launcherPosRef.current;
    if (!lp) return;
    const panelW = Math.min(PANEL_W, window.innerWidth - 16);
    const panelH = Math.min(window.innerHeight * 0.8, PANEL_MAX_H);
    const rightX = lp.x + LAUNCHER_SIZE + 10;
    const px = rightX + panelW + 8 <= window.innerWidth
      ? rightX
      : clamp(lp.x - panelW - 10, 8, window.innerWidth - panelW - 8);
    const py = clamp(lp.y, 8, Math.max(8, window.innerHeight - panelH - 8));
    setPanelOffset({ x: px - lp.x, y: py - lp.y });
    // resizeTick re-runs this after a viewport change so the panel stays on
    // screen; it intentionally does not run on every drag.
  }, [open, resizeTick]);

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
      const panelW = Math.min(PANEL_W, window.innerWidth - 16);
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

  const retryExtract = useCallback(async (id: string) => {
    const c = imageStore.get(id);
    if (!c) return;
    imageStore.patch(id, { status: 'extracting', error: undefined, progressLabel: 'Extracting…' });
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
  const handleEditRegions = useCallback((id: string) => {
    setEditingCandidateId((cur) => (cur === id ? undefined : id));
  }, []);

  const handleSaveRegion = useCallback((candidateId: string, regionId: string, text: string, fontSize: number, fontFamily: string) => {
    const c = imageStore.get(candidateId);
    if (!c?.regions) return;
    c.regions = c.regions.map((r) => (r.id === regionId ? { ...r, text, fontSize, fontFamily: fontFamily || undefined } : r));
    imageStore.patch(candidateId, { regions: c.regions });
    renderRegionOverlay(c);
  }, []);

  const openScreenshot = useCallback(() => {
    setOpen(false); // panel hidden during selection; restored afterwards
    setEditingCandidateId(undefined);
    setScreenshotMode(true);
  }, []);

  const confirmScreenshot = useCallback((blob: Blob, width: number, height: number) => {
    imageStore.addScreenshot(blob, width, height);
    setScreenshotMode(false);
    setOpen(true);
  }, []);

  const cancelScreenshot = useCallback(() => {
    setScreenshotMode(false);
    setOpen(true);
  }, []);

  return (
    <div className="koma-root pointer-events-none" data-koma-ui="root" style={{ pointerEvents: 'none' }}>
      {screenshotMode && (
        <ScreenshotOverlay onConfirm={confirmScreenshot} onCancel={cancelScreenshot} />
      )}
      <ImageSelectionPanel
        open={open}
        pos={launcherPos ? { x: launcherPos.x + panelOffset.x, y: launcherPos.y + panelOffset.y } : null}
        candidates={candidates}
        selectedCount={selectedCount}
        step={tState.step}
        targetLang={tState.targetLang}
        error={tState.error}
        creditRefreshKey={creditRefreshKey}
        editingCandidateId={editingCandidateId}
        onClose={() => { setOpen(false); setEditingCandidateId(undefined); }}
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
        onSaveRegion={handleSaveRegion}
        onOpenSettings={() => translationStore.set({ step: 'settings', error: undefined })}
        onBackToImages={() => translationStore.set({ step: 'images', error: undefined })}
        onConfirmTranslate={(lang) => void start(lang)}
        onCancelTranslate={() => void cancel()}
      />

      <FloatingLauncher
        // ON means the launcher is available on every site, even before any
        // image is detected (Auto detect lives inside the panel).
        visible={!screenshotMode}
        open={open}
        pos={launcherPos}
        onToggle={() => setOpen((v) => !v)}
        onMove={moveGroup}
        onDragEnd={persistLauncherPos}
      />

    </div>
  );
}
