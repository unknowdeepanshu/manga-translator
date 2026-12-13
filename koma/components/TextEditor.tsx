import { useEffect, useRef, useState } from 'react';
import type { TextRegion } from '~/types/image';
import { KButton } from './ui';

const FONT_FAMILIES: { value: string; label: string }[] = [
  { value: '', label: 'Default' },
  { value: 'sans-serif', label: 'Sans-serif' },
  { value: 'serif', label: 'Serif' },
  { value: 'monospace', label: 'Monospace' },
  { value: 'cursive', label: 'Cursive' },
];

/**
 * Minimal translated-text correction only: edit text, font size +/−,
 * font family, reset styling, save. No rotation/alignment/resizing or
 * positioning tools. Edits update the on-page overlay for the region.
 */
interface Props {
  regions: TextRegion[];
  onSave: (regionId: string, text: string, fontSize: number, fontFamily: string) => void;
  onClose: () => void;
}

export function TextEditor({ regions, onSave, onClose }: Props) {
  const [activeId, setActiveId] = useState(regions[0]?.id ?? '');
  const active = regions.find((r) => r.id === activeId) ?? regions[0];
  const defaultsRef = useRef<Map<string, { fontSize: number; fontFamily: string }>>(new Map());
  const [text, setText] = useState(active?.text ?? '');
  const [fontSize, setFontSize] = useState(active?.fontSize ?? 14);
  const [fontFamily, setFontFamily] = useState(active?.fontFamily ?? '');

  useEffect(() => {
    if (!active) return;
    if (!defaultsRef.current.has(active.id)) {
      defaultsRef.current.set(active.id, { fontSize: active.fontSize, fontFamily: active.fontFamily ?? '' });
    }
    setText(active.text);
    setFontSize(active.fontSize);
    setFontFamily(active.fontFamily ?? '');
  }, [activeId]);

  if (!active) return null;
  const defaults = defaultsRef.current.get(active.id) ?? { fontSize: active.fontSize, fontFamily: active.fontFamily ?? '' };

  const resetStyling = () => {
    setFontSize(defaults.fontSize);
    setFontFamily(defaults.fontFamily);
  };

  return (
    <div className="rounded-xl border border-koma-border bg-koma-sand-soft p-2.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[12px] font-semibold">Edit translated text</span>
        <button type="button" onClick={onClose} aria-label="Close text editor" className="text-koma-muted hover:text-koma-ink cursor-pointer">×</button>
      </div>
      {regions.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {regions.map((r, i) => (
            <button
              key={r.id} type="button" onClick={() => setActiveId(r.id)}
              className={`rounded-md px-2 py-0.5 text-[11px] cursor-pointer ${r.id === active.id ? 'bg-koma-accent text-white' : 'bg-white hover:bg-koma-sand'}`}
            >
              Text {i + 1}
            </button>
          ))}
        </div>
      )}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        aria-label="Translated text"
        className="mb-2 w-full resize-y rounded-lg border border-koma-border bg-white px-2 py-1.5 text-[13px] outline-none focus:border-koma-accent"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" aria-label="Decrease font size" onClick={() => setFontSize((s) => Math.max(8, s - 2))} className="rounded-md bg-white px-2 py-1 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">A−</button>
        <button type="button" aria-label="Increase font size" onClick={() => setFontSize((s) => Math.min(96, s + 2))} className="rounded-md bg-white px-2 py-1 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">A+</button>
        <label className="text-[11px] text-koma-muted">
          Font
          <select
            value={fontFamily}
            onChange={(e) => setFontFamily(e.target.value)}
            aria-label="Font family"
            className="ml-1 rounded-md bg-white px-1.5 py-1 text-[12px] text-koma-ink ring-1 ring-koma-border outline-none focus:ring-koma-accent"
          >
            {FONT_FAMILIES.map((f) => <option key={f.label} value={f.value}>{f.label}</option>)}
          </select>
        </label>
        <button type="button" onClick={resetStyling} className="rounded-md bg-white px-2 py-1 text-[11px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer">Reset styling</button>
        <span className="text-[11px] text-koma-muted">{fontSize}px</span>
        <KButton variant="primary" className="ml-auto" onClick={() => onSave(active.id, text, fontSize, fontFamily)}>Save</KButton>
      </div>
    </div>
  );
}
