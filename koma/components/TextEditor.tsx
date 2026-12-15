import { useEffect, useRef, useState } from 'react';
import type { TextAlign, TextRegion } from '~/types/image';
import { KButton } from './ui';

const FONT_FAMILIES: { value: string; label: string }[] = [
  { value: '', label: 'Default' },
  { value: 'sans-serif', label: 'Sans-serif' },
  { value: 'serif', label: 'Serif' },
  { value: 'monospace', label: 'Monospace' },
  { value: 'cursive', label: 'Cursive' },
];

const ALIGNMENTS: { value: TextAlign; label: string }[] = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];

export interface RegionEdit {
  text: string;
  fontSize: number;
  fontFamily: string;
  color: string;
  textAlign: TextAlign;
  lineHeight: number;
  offsetX: number;
  offsetY: number;
  hidden: boolean;
}

interface Props {
  regions: TextRegion[];
  /** Region selected when the editor opens from an overlay click. */
  initialRegionId?: string;
  /** Fires on every change so the overlay updates immediately. */
  onChange: (regionId: string, patch: RegionEdit) => void;
  /** Commits the current values (still no image reprocessing). */
  onSave: (regionId: string, patch: RegionEdit) => void;
  onClose: () => void;
}

function draftFrom(r: TextRegion): RegionEdit {
  return {
    text: r.text,
    fontSize: r.fontSize,
    fontFamily: r.fontFamily ?? '',
    color: r.color ?? '#242321',
    textAlign: r.textAlign ?? 'center',
    lineHeight: r.lineHeight ?? 1.3,
    offsetX: r.offsetX ?? 0,
    offsetY: r.offsetY ?? 0,
    hidden: Boolean(r.hidden),
  };
}

/**
 * Edits translated text and CSS only. No OCR, text removal, inpainting, or
 * image reprocessing is ever triggered from here; the page overlay is updated
 * directly from local state.
 */
export function TextEditor({ regions, initialRegionId, onChange, onSave, onClose }: Props) {
  const [activeId, setActiveId] = useState(
    regions.find((r) => r.id === initialRegionId)?.id ?? regions[0]?.id ?? '',
  );
  const active = regions.find((r) => r.id === activeId) ?? regions[0];
  const defaultsRef = useRef<Map<string, RegionEdit>>(new Map());
  const [draft, setDraft] = useState<RegionEdit>(active ? draftFrom(active) : {
    text: '', fontSize: 20, fontFamily: '', color: '#242321', textAlign: 'center',
    lineHeight: 1.3, offsetX: 0, offsetY: 0, hidden: false,
  });

  useEffect(() => {
    if (initialRegionId && regions.some((r) => r.id === initialRegionId)) {
      setActiveId(initialRegionId);
    }
    // Sync only when the overlay click asks for a different region.
  }, [initialRegionId]);

  useEffect(() => {
    if (!active) return;
    if (!defaultsRef.current.has(active.id)) defaultsRef.current.set(active.id, draftFrom(active));
    setDraft(draftFrom(active));
    // Only reset the controls when switching regions; live edits are local.
  }, [activeId]);

  if (!active) return null;
  const defaults = defaultsRef.current.get(active.id) ?? draftFrom(active);

  const emit = (next: RegionEdit) => {
    setDraft(next);
    onChange(active.id, next);
  };
  const update = (patch: Partial<RegionEdit>) => emit({ ...draft, ...patch });

  const resetStyling = () => emit({
    ...draft,
    fontSize: defaults.fontSize,
    fontFamily: defaults.fontFamily,
    color: defaults.color,
    textAlign: defaults.textAlign,
    lineHeight: defaults.lineHeight,
    offsetX: 0,
    offsetY: 0,
    hidden: false,
  });

  return (
    <div className="rounded-xl border border-koma-border bg-koma-sand-soft p-2.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[12px] font-semibold">Edit translated text</span>
        <button type="button" onClick={onClose} aria-label="Close text editor" className="text-koma-muted hover:text-koma-ink cursor-pointer">×</button>
      </div>

      {active.originalText ? (
        <div className="mb-2 rounded-md bg-koma-sand-soft px-2 py-1 text-[10px] text-koma-muted">
          <span className="font-medium">Original:</span> {active.originalText}
        </div>
      ) : null}

      {regions.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {regions.map((r, i) => (
            <button
              key={r.id} type="button" onClick={() => setActiveId(r.id)}
              className={`rounded-md px-2 py-0.5 text-[11px] cursor-pointer ${r.id === active.id ? 'bg-koma-accent text-white' : 'bg-koma-sand-soft hover:bg-koma-sand'}`}
            >
              Text {i + 1}
            </button>
          ))}
        </div>
      )}

      <textarea
        value={draft.text}
        onChange={(e) => update({ text: e.target.value })}
        rows={2}
        aria-label="Translated text"
        className="mb-2 w-full rounded-lg border border-koma-border bg-koma-sand-soft px-2 py-1.5 text-[13px] outline-none focus:border-koma-accent"
      />

      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <button type="button" aria-label="Decrease font size" onClick={() => update({ fontSize: Math.max(8, draft.fontSize - 2) })} className="rounded-md bg-koma-sand-soft px-2 py-1 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">A−</button>
        <button type="button" aria-label="Increase font size" onClick={() => update({ fontSize: Math.min(96, draft.fontSize + 2) })} className="rounded-md bg-koma-sand-soft px-2 py-1 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">A+</button>
        <span className="text-[11px] text-koma-muted">{draft.fontSize}px</span>

        <label className="text-[11px] text-koma-muted">
          Font
          <select
            value={draft.fontFamily}
            onChange={(e) => update({ fontFamily: e.target.value })}
            aria-label="Font family"
            className="ml-1 rounded-md bg-koma-sand-soft px-1.5 py-1 text-[12px] text-koma-ink ring-1 ring-koma-border outline-none focus:ring-koma-accent"
          >
            {FONT_FAMILIES.map((f) => <option key={f.label} value={f.value}>{f.label}</option>)}
          </select>
        </label>

        <label className="text-[11px] text-koma-muted">
          Align
          <select
            value={draft.textAlign}
            onChange={(e) => update({ textAlign: e.target.value as TextAlign })}
            aria-label="Text alignment"
            className="ml-1 rounded-md bg-koma-sand-soft px-1.5 py-1 text-[12px] text-koma-ink ring-1 ring-koma-border outline-none focus:ring-koma-accent"
          >
            {ALIGNMENTS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </select>
        </label>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <label className="text-[11px] text-koma-muted">
          Color
          <input
            type="color"
            value={/^#[0-9a-f]{6}$/i.test(draft.color) ? draft.color : '#242321'}
            onChange={(e) => update({ color: e.target.value })}
            aria-label="Text color"
            className="ml-1 h-6 w-8 cursor-pointer rounded border border-koma-border bg-koma-sand-soft p-0.5"
          />
        </label>

        <label className="text-[11px] text-koma-muted">
          Line height
          <input
            type="number"
            min={0.9}
            max={2.5}
            step={0.1}
            value={draft.lineHeight}
            onChange={(e) => update({ lineHeight: Math.min(2.5, Math.max(0.9, Number(e.target.value) || 1.3)) })}
            aria-label="Line height"
            className="ml-1 w-14 rounded-md bg-koma-sand-soft px-1.5 py-1 text-[12px] text-koma-ink ring-1 ring-koma-border outline-none focus:ring-koma-accent"
          />
        </label>
      </div>

      <div className="mb-2 rounded-lg bg-koma-sand-soft p-1.5">
        <div className="mb-1 flex items-center justify-between text-[11px] text-koma-muted">
          <span>Position</span>
          <span>{draft.offsetX >= 0 ? '+' : ''}{draft.offsetX}, {draft.offsetY >= 0 ? '+' : ''}{draft.offsetY} px</span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" onClick={() => update({ offsetX: draft.offsetX - 2 })} aria-label="Move left" className="rounded bg-koma-sand-soft px-2 py-0.5 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">←</button>
          <button type="button" onClick={() => update({ offsetY: draft.offsetY - 2 })} aria-label="Move up" className="rounded bg-koma-sand-soft px-2 py-0.5 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">↑</button>
          <button type="button" onClick={() => update({ offsetY: draft.offsetY + 2 })} aria-label="Move down" className="rounded bg-koma-sand-soft px-2 py-0.5 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">↓</button>
          <button type="button" onClick={() => update({ offsetX: draft.offsetX + 2 })} aria-label="Move right" className="rounded bg-koma-sand-soft px-2 py-0.5 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">→</button>
          <label className="ml-1 text-[11px] text-koma-muted">
            X
            <input type="number" value={draft.offsetX} onChange={(e) => update({ offsetX: Number(e.target.value) || 0 })} aria-label="Horizontal position offset" className="ml-1 rounded bg-koma-sand-soft px-1 py-0.5 text-[11px] ring-1 ring-koma-border" />
          </label>
          <label className="text-[11px] text-koma-muted">
            Y
            <input type="number" value={draft.offsetY} onChange={(e) => update({ offsetY: Number(e.target.value) || 0 })} aria-label="Vertical position offset" className="ml-1 rounded bg-koma-sand-soft px-1 py-0.5 text-[11px] ring-1 ring-koma-border" />
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => update({ hidden: !draft.hidden })}
          className="rounded-md bg-koma-sand-soft px-2 py-1 text-[11px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer"
        >
          {draft.hidden ? 'Show region' : 'Hide region'}
        </button>
        <button type="button" onClick={resetStyling} className="rounded-md bg-koma-sand-soft px-2 py-1 text-[11px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">Reset styling</button>
        <KButton variant="primary" className="ml-auto" onClick={() => onSave(active.id, draft)}>Save</KButton>
      </div>
      <p className="mt-1.5 text-[10px] text-koma-muted">Overlay updates immediately. No image reprocessing is triggered.</p>
    </div>
  );
}