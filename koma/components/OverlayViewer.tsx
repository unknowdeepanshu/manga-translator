import { useEffect, useState } from 'react';
import type { CandidateSnapshot } from '~/stores/image-store';
import { cssForRegion } from '~/services/translated-display';
import { KButton } from './ui';

interface Props {
  candidate: CandidateSnapshot;
  onClose: () => void;
  onEditRegion: (regionId: string) => void;
}

/**
 * Large preview used for screenshot/mark candidates and for inspecting a
 * translated page. The cleaned image and the CSS overlay are composed here
 * exactly as on the page, using natural-image pixel coordinates.
 */
export function OverlayViewer({ candidate, onClose, onEditRegion }: Props) {
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [isClosing, setIsClosing] = useState(false);

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Escape key closes the modal, with guard against double-fires.
  useEffect(() => {
    var escTimeout: NodeJS.Timeout;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Debounce: ignore if we already scheduled a close in this cycle.
      if (isClosing) return;
      setIsClosing(true);
      onClose();
      clearTimeout(escTimeout);
      escTimeout = setTimeout(() => setIsClosing(false), 200);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearTimeout(escTimeout);
    };
  }, [onClose, isClosing]);

  const naturalW = candidate.naturalWidth || candidate.width || 1;
  const naturalH = candidate.naturalHeight || candidate.height || 1;
  const maxW = Math.max(240, viewport.width * 0.86);
  const maxH = Math.max(240, viewport.height * 0.78);
  const scale = Math.min(maxW / naturalW, maxH / naturalH, 2.5);
  const displayW = Math.max(1, naturalW * scale);
  const displayH = Math.max(1, naturalH * scale);
  const src = candidate.translatedUrl || candidate.src;
  const regions = candidate.regions ?? [];

  return (
    <div
      className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-label="Translated overlay preview"
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="flex max-h-full max-w-full flex-col gap-2">
        <div className="flex items-center justify-between rounded-xl bg-koma-panel px-3 py-1.5 text-[12px] shadow-lg">
          <span className="font-semibold">Translated overlay preview</span>
          <span className="ml-3 text-[11px] text-koma-muted">
            {Math.round(naturalW)}×{Math.round(naturalH)} · {regions.length} region{regions.length === 1 ? '' : 's'}
          </span>
          <KButton variant="ghost" className="ml-3" onClick={onClose}>Close</KButton>
        </div>

        <div
          className="relative overflow-hidden rounded-lg bg-black shadow-2xl"
          style={{ width: displayW, height: displayH }}
        >
          {src ? (
            <img
              src={src}
              alt="Translated page"
              draggable={false}
              className="absolute inset-0 h-full w-full select-none"
              style={{ objectFit: 'fill' }}
            />
          ) : null}
          {regions.map((r) => {
            if (r.hidden || r.enabled === false || !r.text.trim()) return null;
            return (
              <button
                key={r.id}
                type="button"
                title={r.originalText ? `Original: ${r.originalText}` : 'Edit translated text'}
                onClick={() => onEditRegion(r.id)}
                className="text-left"
                style={{ ...cssStyle(cssForRegion(r, scale, scale)), background: 'transparent', border: 0 }}
              >
                {r.text}
              </button>
            );
          })}
        </div>
        <p className="text-center text-[11px] text-white/80">
          Click any translated region to edit it. Edits update the overlay without reprocessing the image.
        </p>
      </div>
    </div>
  );
}
