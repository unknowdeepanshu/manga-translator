import { useCallback, useEffect, useRef, useState } from 'react';
import { captureVisibleRegion, type VisibleRect } from '~/services/screenshot-capture';
import { KButton } from './ui';

const MIN_SIZE = 24;

interface Props {
  onConfirm: (blob: Blob, width: number, height: number) => void;
  onCancel: () => void;
  /** "mark" is the manual fallback for text the automatic OCR missed. */
  mode?: 'screenshot' | 'mark';
}

/**
 * Manual screenshot selection over the visible viewport:
 * drag a rectangle -> preview -> confirm/cancel. Only the visible area can
 * be captured. The panel is hidden while this is active and restored after.
 */
export function ScreenshotOverlay({ onConfirm, onCancel, mode = 'screenshot' }: Props) {
  const [rect, setRect] = useState<VisibleRect | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [dims, setDims] = useState<{ width: number; height: number } | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [capturing, setCapturing] = useState(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<VisibleRect | null>(null);

  const cancel = useCallback(() => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    onCancel();
  }, [onCancel, previewUrl]);

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cancel]);

  const finishDrag = useCallback(async () => {
    const r = dragRef.current;
    startRef.current = null;
    dragRef.current = null;
    if (!r || r.width < MIN_SIZE || r.height < MIN_SIZE) {
      setRect(null);
      return;
    }
    setCapturing(true);
    setError(undefined);
    try {
      const shot = await captureVisibleRegion(r);
      setBlob(shot);
      setPreviewUrl(URL.createObjectURL(shot));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Screenshot capture failed.');
      setRect(null);
    } finally {
      setCapturing(false);
    }
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (previewUrl || capturing) return;
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    startRef.current = { x: e.clientX, y: e.clientY };
    dragRef.current = { x: e.clientX, y: e.clientY, width: 0, height: 0 };
    setRect(dragRef.current);
    const move = (ev: PointerEvent) => {
      if (!startRef.current) return;
      const s = startRef.current;
      const r: VisibleRect = {
        x: Math.min(s.x, ev.clientX),
        y: Math.min(s.y, ev.clientY),
        width: Math.abs(ev.clientX - s.x),
        height: Math.abs(ev.clientY - s.y),
      };
      dragRef.current = r;
      setRect(r);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      void finishDrag();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      data-koma-ui="screenshot-overlay"
      className="fixed inset-0 z-[2147483647] cursor-crosshair"
      style={{ pointerEvents: 'auto' }}
      onPointerDown={onPointerDown}
    >
      <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
        <div className="rounded-full bg-koma-sand-soft px-4 py-1.5 text-[12px] font-medium text-white shadow">
          {capturing
            ? 'Capturing…'
            : mode === 'mark'
              ? 'Mark text the automatic OCR missed · drag a rectangle · Esc to cancel'
              : 'Drag to select a manga image region · Esc to cancel'}
        </div>
      </div>

      {rect && !previewUrl && (
        <div
          className="pointer-events-none absolute rounded-sm border-2 border-koma-accent bg-koma-accent/15"
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        >
          <span className="absolute -top-6 left-0 rounded bg-koma-ink/85 px-1.5 py-0.5 text-[10px] text-white">
            {Math.round(rect.width)} × {Math.round(rect.height)}
          </span>
        </div>
      )}

      {error && (
        <div className="absolute inset-x-0 top-16 flex justify-center">
          <div className="max-w-[420px] rounded-xl bg-koma-bg px-4 py-3 text-center text-[12px] text-koma-danger shadow ring-1 ring-koma-border">
            {error}
            <div className="mt-2"><KButton variant="secondary" onClick={cancel}>Cancel</KButton></div>
          </div>
        </div>
      )}

      {previewUrl && blob && (
        <div className="absolute inset-x-0 bottom-5 flex justify-center">
          <div className="w-[min(520px,92vw)] rounded-2xl border border-koma-border bg-koma-bg p-3 shadow-[0_8px_32px_rgba(36,35,33,0.3)]">
            <div className="mb-2 text-[12px] font-semibold">
              {mode === 'mark' ? 'Marked region — detect and translate it?' : 'Captured region — add to selection?'}
            </div>
            <img
              src={previewUrl} alt="Screenshot preview"
              onLoad={(e) => setDims({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
              className="mb-3 max-h-[42vh] w-full rounded-lg border border-koma-border object-contain"
            />
            <div className="flex gap-2">
              <KButton variant="secondary" className="flex-1" onClick={cancel}>Cancel</KButton>
              <KButton
                variant="primary" className="flex-1"
                onClick={() => onConfirm(blob, dims?.width ?? Math.round(rect?.width ?? 0), dims?.height ?? Math.round(rect?.height ?? 0))}
              >
                {mode === 'mark' ? 'Translate region' : 'Add image'}
              </KButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
