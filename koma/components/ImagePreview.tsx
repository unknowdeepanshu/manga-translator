import { useState } from 'react';
import type { CandidateSnapshot } from '~/stores/image-store';
import { CheckMark } from './ui';

interface Props {
  candidate: CandidateSnapshot;
  index: number;
  onToggle: (id: string) => void;
  onRetryExtract: (id: string) => void;
  onRetryTranslate: (id: string) => void;
  onDownload: (id: string) => void;
  onToggleDisplay: (id: string, original: boolean) => void;
  onEditRegions: (id: string) => void;
  onMarkRegion: (id: string) => void;
  onView: (id: string) => void;
  editingRegions: boolean;
}

export function ImagePreview(p: Props) {
  const c = p.candidate;
  const [imgError, setImgError] = useState(false);
  const failed = c.status === 'failed' || c.status === 'extract-error';
  const done = c.status === 'done' && c.translatedUrl;
  // Use translatedUrl when available (same source as download), otherwise fall back to original source
  const previewSrc = c.kind === 'canvas'
    ? ''
    : done && !!c.translatedUrl
      ? c.translatedUrl
      : c.src;

  return (
    <div
      className={`group relative overflow-hidden rounded-xl border bg-koma-sand-soft transition-all ${c.selected ? 'border-koma-accent ring-1 ring-koma-accent' : 'border-koma-border opacity-55'}`}
    >
      <button
        type="button"
        aria-label={`${c.selected ? 'Unselect' : 'Select'} image ${p.index + 1}`}
        aria-pressed={c.selected}
        onClick={() => p.onToggle(c.id)}
        className="block w-full cursor-pointer"
      >
        <span
          className="relative flex w-full items-center justify-center overflow-hidden bg-koma-sand-soft min-h-[160px]"
        >
          {previewSrc && !imgError ? (
            <img
              src={previewSrc}
              alt=""
              loading="lazy"
              onError={() => setImgError(true)}
              className="max-w-full max-h-full h-full w-full object-contain"
              draggable={false}
            />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center text-[11px] text-koma-muted">
              {c.kind === 'canvas'
                ? 'Canvas image'
                : c.kind === 'screenshot'
                  ? 'Screenshot'
                  : !previewSrc
                    ? 'No source'
                    : imgError
                      ? 'Preview failed'
                      : 'Preview unavailable'}
            </span>
          )}
        </span>
        <span
          className={`absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-md shadow-sm ${c.selected ? 'bg-koma-accent' : 'bg-koma-sand-soft/90 ring-1 ring-koma-border'}`}
          aria-hidden="true"
        >
          {c.selected && <CheckMark />}
        </span>
        <span className="absolute bottom-1.5 left-1.5 rounded bg-koma-ink/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
          {p.index + 1} · {c.width}×{c.height}
        </span>
      </button>

      {(c.status === 'processing' || c.status === 'extracting' || c.status === 'queued') && (
        <div className="absolute inset-x-0 bottom-0 bg-koma-bg/90 px-2 py-1.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] text-koma-ink">
            <span className="koma-spinner" aria-hidden="true" />
            <span className="truncate">{c.progressLabel ?? 'Working…'}</span>
            {typeof c.progress === 'number' && <span className="ml-auto">{Math.round(c.progress)}%</span>}
          </div>
          <div className="h-1 overflow-hidden rounded bg-koma-sand">
            <div className="h-full bg-koma-accent transition-all" style={{ width: `${c.progress ?? 8}%` }} />
          </div>
        </div>
      )}

      {failed && (
        <div className="absolute inset-x-0 bottom-0 bg-koma-bg/95 px-2 py-1.5 text-[10px] text-koma-danger">
          <div className="mb-1 line-clamp-2" title={c.error}>{c.error ?? 'Failed'}</div>
          <button
            type="button"
            onClick={() => (c.status === 'extract-error' ? p.onRetryExtract(c.id) : p.onRetryTranslate(c.id))}
            className="rounded bg-koma-accent px-2 py-0.5 font-medium text-white hover:bg-koma-accent-dark cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1 px-1.5 py-1">
        <button
          type="button"
          onClick={() => p.onDownload(c.id)}
          className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
          title="Download original image"
        >
          Download
        </button>
        <button
          type="button"
          onClick={() => p.onMarkRegion(c.id)}
          className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
          title="Mark a region (manual fallback for text that automatic OCR missed)"
        >
          Mark
        </button>
        {done && (
          <>
            <button
              type="button"
              onClick={() => p.onToggleDisplay(c.id, !c.showingOriginal)}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
            >
              {c.showingOriginal ? 'Translated' : 'Original'}
            </button>
            <button
              type="button"
              onClick={() => p.onView(c.id)}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
              title="Open the cleaned image with translated CSS overlays"
            >
              View
            </button>
            {c.regions?.length ? (
              <button
                type="button"
                onClick={() => p.onEditRegions(c.id)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${p.editingRegions ? 'bg-koma-accent text-white' : 'text-koma-ink hover:bg-koma-sand-soft'}`}
              >
                Edit text
              </button>
            ) : null}
          </>
        )}
        {done && !c.showingOriginal && <span className="ml-auto text-[10px] font-medium text-koma-accent-dark">Translated</span>}
      </div>
    </div>
  );
}