import type { CandidateSnapshot } from '~/stores/image-store';
import type { EditorScope, SelectedRegionRef } from '~/stores/editor-store';
import type { TextAlign, TextRegion } from '~/types/image';

const FONT_FAMILIES: { value: string; label: string }[] = [
  { value: '', label: 'Default' },
  { value: 'Arial', label: 'Arial' },
  { value: 'Verdana', label: 'Verdana' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Times New Roman', label: 'Times New Roman' },
  { value: 'Courier New', label: 'Courier New' },
  { value: 'Comic Sans MS', label: 'Comic Sans MS' },
  { value: 'Impact', label: 'Impact' },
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
  fontWeight: number | string;
  fontStyle: 'normal' | 'italic';
  color: string;
  textAlign: TextAlign;
  lineHeight: number;
  offsetX: number;
  offsetY: number;
  resizedWidth?: number;
  resizedHeight?: number;
  hidden: boolean;
}

interface Props {
  /** All candidates; only those with regions are editable. */
  candidates: CandidateSnapshot[];
  selected?: SelectedRegionRef;
  activeCandidateId?: string;
  scope: EditorScope;
  globalFontFamily: string;
  onScopeChange: (scope: EditorScope) => void;
  onSelectRegion: (candidateId: string, regionId: string) => void;
  onClose: () => void;
  /** Text/position/hide edits for one region (never scope-expanded). */
  onChangeRegion: (candidateId: string, regionId: string, patch: Partial<RegionEdit>) => void;
  /** Typography edits resolved by the parent per the current scope. */
  onTypography: (patch: Partial<RegionEdit>) => void;
  /** Font family is always global, regardless of scope. */
  onFontFamilyChange: (fontFamily: string) => void;
  onResetPosition: () => void;
  onResetSelected: () => void;
  onResetAll: () => void;
}

function isBold(r?: TextRegion): boolean {
  if (!r?.fontWeight) return false;
  return r.fontWeight === 'bold' || Number(r.fontWeight) >= 600;
}

const selectCls =
  'ml-1 rounded-md bg-koma-sand-soft px-1.5 py-1 text-[12px] text-koma-ink ring-1 ring-koma-border outline-none focus:ring-koma-accent';
const toggleBtn = (active: boolean) =>
  `rounded-md px-2 py-1 text-[12px] ring-1 ring-koma-border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${active ? 'bg-koma-accent text-white' : 'bg-koma-sand-soft hover:bg-koma-sand'}`;

/**
 * Right-side text editor. Edits are CSS-only on the existing overlays: no
 * OCR, text removal, inpainting or image reprocessing is ever triggered.
 * Values are derived from the store snapshots (no local draft), so closing
 * and reopening the panel never loses settings.
 */
export function TextEditor(p: Props) {
  const editable = p.candidates.filter((c) => c.regions?.length);
  const activeCandidate =
    editable.find((c) => c.id === p.selected?.candidateId) ??
    editable.find((c) => c.id === p.activeCandidateId) ??
    editable[0];
  const selectedRegion =
    activeCandidate?.regions?.find((r) => r.id === p.selected?.regionId) ??
    (p.selected?.candidateId === activeCandidate?.id
      ? undefined
      : editable
          .find((c) => c.id === p.selected?.candidateId)?.regions?.find((r) => r.id === p.selected?.regionId));
  const selectedCandidate = p.selected
    ? editable.find((c) => c.id === p.selected?.candidateId)
    : undefined;
  // Region actually being edited (text/position); representative for controls.
  const rep = selectedRegion ?? activeCandidate?.regions?.[0];
  const hasRegions = editable.length > 0;
  const typoDisabled = !hasRegions || (p.scope === 'selected' && !selectedRegion);

  const type = (patch: Partial<RegionEdit>) => p.onTypography(patch);
  const setWeight = (bold: boolean) => type({ fontWeight: bold ? 700 : 400 });
  const setStyle = (italic: boolean) => type({ fontStyle: italic ? 'italic' : 'normal' });

  return (
    <div className="p-3" data-koma-ui="text-editor">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[13px] font-semibold">Text Editor</span>
        <button type="button" onClick={p.onClose} aria-label="Close text editor" className="text-koma-muted hover:text-koma-ink cursor-pointer">×</button>
      </div>

      {/* Editing scope */}
      <div className="mb-2" role="group" aria-label="Editing scope">
        <div className="mb-1 text-[11px] text-koma-muted">Editing scope: <span className="font-medium text-koma-ink">{p.scope === 'all' ? 'All Text' : 'Selected Text'}</span></div>
        <div className="flex gap-1.5">
          <button type="button" aria-pressed={p.scope === 'all'} onClick={() => p.onScopeChange('all')} className={`flex-1 ${toggleBtn(p.scope === 'all')}`}>All Text</button>
          <button type="button" aria-pressed={p.scope === 'selected'} onClick={() => p.onScopeChange('selected')} className={`flex-1 ${toggleBtn(p.scope === 'selected')}`}>Selected Text</button>
        </div>
        <p className="mt-1 text-[10px] text-koma-muted">
          {p.scope === 'all'
            ? 'Applies to every text region on all translated images.'
            : 'Applies only to the selected region.'} Font family always applies everywhere.
        </p>
      </div>

      {/* Global font family */}
      <label className="mb-2 block text-[11px] text-koma-muted">
        Font family (global)
        <select
          value={p.globalFontFamily}
          disabled={!hasRegions}
          onChange={(e) => p.onFontFamilyChange(e.target.value)}
          aria-label="Font family (global)"
          className="mt-0.5 w-full rounded-md bg-koma-sand-soft px-1.5 py-1 text-[12px] text-koma-ink ring-1 ring-koma-border outline-none focus:ring-koma-accent disabled:opacity-40"
        >
          {p.globalFontFamily && !FONT_FAMILIES.some((f) => f.value === p.globalFontFamily) && (
            <option value={p.globalFontFamily}>{p.globalFontFamily}</option>
          )}
          {FONT_FAMILIES.map((f) => <option key={f.label} value={f.value}>{f.label}</option>)}
        </select>
      </label>

      {!selectedRegion && (
        <div className="mb-2 rounded-lg bg-koma-sand-soft px-2.5 py-2 text-[11px] leading-relaxed text-koma-muted" role="note">
          No text selected. Click a translated region on the image (page, preview
          or View), pick one below, then drag it to move it — or switch to
          <span className="font-medium text-koma-ink"> All Text</span> to style everything at once.
        </div>
      )}

      {/* Image / region pickers */}
      {editable.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          <label className="text-[11px] text-koma-muted">
            Image
            <select
              aria-label="Image"
              value={activeCandidate?.id ?? ''}
              onChange={(e) => {
                const c = editable.find((x) => x.id === e.target.value);
                const first = c?.regions?.[0];
                if (c && first) p.onSelectRegion(c.id, first.id);
              }}
              className={selectCls}
            >
              {editable.map((c) => (
                <option key={c.id} value={c.id}>
                  Image {p.candidates.findIndex((x) => x.id === c.id) + 1}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[11px] text-koma-muted">
            Text region
            <select
              aria-label="Text region"
              value={selectedRegion?.id ?? ''}
              onChange={(e) => {
                if (activeCandidate) p.onSelectRegion(activeCandidate.id, e.target.value);
              }}
              className={selectCls}
            >
              {!selectedRegion && <option value="">Select text…</option>}
              {(activeCandidate?.regions ?? []).map((r, i) => (
                <option key={r.id} value={r.id}>Text {i + 1}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {selectedRegion?.originalText ? (
        <div className="mb-2 rounded-md bg-koma-sand-soft px-2 py-1 text-[10px] text-koma-muted">
          <span className="font-medium">Original:</span> {selectedRegion.originalText}
        </div>
      ) : null}

      <textarea
        value={selectedRegion?.text ?? ''}
        disabled={!selectedRegion}
        onChange={(e) => {
          if (selectedRegion && selectedCandidate) p.onChangeRegion(selectedCandidate.id, selectedRegion.id, { text: e.target.value });
        }}
        rows={2}
        placeholder={selectedRegion ? '' : 'Select a text region to edit its wording'}
        aria-label="Translated text"
        className="mb-2 w-full rounded-lg border border-koma-border bg-koma-sand-soft px-2 py-1.5 text-[13px] outline-none focus:border-koma-accent disabled:opacity-40"
      />

      {/* Typography (scope-resolved) */}
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <button type="button" disabled={typoDisabled} aria-label="Decrease font size" onClick={() => type({ fontSize: Math.max(8, (rep?.fontSize ?? 20) - 2) })} className="rounded-md bg-koma-sand-soft px-2 py-1 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer disabled:opacity-40">A−</button>
        <button type="button" disabled={typoDisabled} aria-label="Increase font size" onClick={() => type({ fontSize: Math.min(96, (rep?.fontSize ?? 20) + 2) })} className="rounded-md bg-koma-sand-soft px-2 py-1 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer disabled:opacity-40">A+</button>
        <span className="text-[11px] text-koma-muted">{rep?.fontSize ?? 20}px</span>
        <button type="button" disabled={typoDisabled} aria-pressed={isBold(rep)} aria-label="Bold" onClick={() => setWeight(!isBold(rep))} className={toggleBtn(isBold(rep))}><span className="font-bold">B</span></button>
        <button type="button" disabled={typoDisabled} aria-pressed={rep?.fontStyle === 'italic'} aria-label="Italic" onClick={() => setStyle(rep?.fontStyle !== 'italic')} className={toggleBtn(rep?.fontStyle === 'italic')}><span className="italic">I</span></button>
        <label className="text-[11px] text-koma-muted">
          Align
          <select
            disabled={typoDisabled}
            value={rep?.textAlign ?? 'center'}
            onChange={(e) => type({ textAlign: e.target.value as TextAlign })}
            aria-label="Text alignment"
            className={selectCls}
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
            disabled={typoDisabled}
            value={/^#[0-9a-f]{6}$/i.test(rep?.color ?? '') ? (rep?.color as string) : '#242321'}
            onChange={(e) => type({ color: e.target.value })}
            aria-label="Text color"
            className="ml-1 h-6 w-8 cursor-pointer rounded border border-koma-border bg-koma-sand-soft p-0.5 disabled:opacity-40"
          />
        </label>
        <label className="text-[11px] text-koma-muted">
          Line height
          <input
            type="number"
            disabled={typoDisabled}
            min={0.9}
            max={2.5}
            step={0.1}
            value={rep?.lineHeight ?? 1.3}
            onChange={(e) => type({ lineHeight: Math.min(2.5, Math.max(0.9, Number(e.target.value) || 1.3)) })}
            aria-label="Line height"
            className="ml-1 w-14 rounded-md bg-koma-sand-soft px-1.5 py-1 text-[12px] text-koma-ink ring-1 ring-koma-border outline-none focus:ring-koma-accent disabled:opacity-40"
          />
        </label>
      </div>

      {/* Position (selected region only; source of truth for dragging) */}
      <div className="mb-2 rounded-lg bg-koma-sand-soft p-1.5">
        <div className="mb-1 flex items-center justify-between text-[11px] text-koma-muted">
          <span>Position (selected text)</span>
          <span>{(selectedRegion?.offsetX ?? 0) >= 0 ? '+' : ''}{selectedRegion?.offsetX ?? 0}, {(selectedRegion?.offsetY ?? 0) >= 0 ? '+' : ''}{selectedRegion?.offsetY ?? 0} px</span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {[
            { label: '←', aria: 'Move left', patch: (): Partial<RegionEdit> => ({ offsetX: (selectedRegion?.offsetX ?? 0) - 2 }) },
            { label: '↑', aria: 'Move up', patch: (): Partial<RegionEdit> => ({ offsetY: (selectedRegion?.offsetY ?? 0) - 2 }) },
            { label: '↓', aria: 'Move down', patch: (): Partial<RegionEdit> => ({ offsetY: (selectedRegion?.offsetY ?? 0) + 2 }) },
            { label: '→', aria: 'Move right', patch: (): Partial<RegionEdit> => ({ offsetX: (selectedRegion?.offsetX ?? 0) + 2 }) },
          ].map((b) => (
            <button
              key={b.aria}
              type="button"
              disabled={!selectedRegion || !selectedCandidate}
              aria-label={b.aria}
              onClick={() => selectedRegion && selectedCandidate && p.onChangeRegion(selectedCandidate.id, selectedRegion.id, b.patch())}
              className="rounded bg-koma-sand-soft px-2 py-0.5 text-[12px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer disabled:opacity-40"
            >
              {b.label}
            </button>
          ))}
          <button
            type="button"
            disabled={!selectedRegion}
            onClick={p.onResetPosition}
            className="ml-1 rounded bg-koma-sand-soft px-2 py-0.5 text-[11px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer disabled:opacity-40"
          >
            Reset position
          </button>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <label className="text-[11px] text-koma-muted">
            Width
            <input
              type="number"
              min={20}
              disabled={!selectedRegion || !selectedCandidate}
              value={selectedRegion?.resizedWidth ?? ''}
              placeholder={selectedRegion ? String(Math.round(selectedRegion.width)) : ''}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (selectedRegion && selectedCandidate && Number.isFinite(v) && v >= 20) {
                  p.onChangeRegion(selectedCandidate.id, selectedRegion.id, { resizedWidth: v });
                }
              }}
              aria-label="Text region width (image pixels)"
              className="ml-1 w-16 rounded bg-koma-sand-soft px-1 py-0.5 text-[11px] ring-1 ring-koma-border disabled:opacity-40"
            />
          </label>
          <label className="text-[11px] text-koma-muted">
            Height
            <input
              type="number"
              min={16}
              disabled={!selectedRegion || !selectedCandidate}
              value={selectedRegion?.resizedHeight ?? ''}
              placeholder={selectedRegion ? String(Math.round(selectedRegion.height)) : ''}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (selectedRegion && selectedCandidate && Number.isFinite(v) && v >= 16) {
                  p.onChangeRegion(selectedCandidate.id, selectedRegion.id, { resizedHeight: v });
                }
              }}
              aria-label="Text region height (image pixels)"
              className="ml-1 w-16 rounded bg-koma-sand-soft px-1 py-0.5 text-[11px] ring-1 ring-koma-border disabled:opacity-40"
            />
          </label>
        </div>
        <p className="mt-1 text-[10px] text-koma-muted">Or drag the selected text directly on the image; resize from its corner in the large preview.</p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={!selectedRegion || !selectedCandidate}
          onClick={() => selectedRegion && selectedCandidate && p.onChangeRegion(selectedCandidate.id, selectedRegion.id, { hidden: !selectedRegion.hidden })}
          className="rounded-md bg-koma-sand-soft px-2 py-1 text-[11px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer disabled:opacity-40"
        >
          {selectedRegion?.hidden ? 'Show region' : 'Hide region'}
        </button>
        <button type="button" disabled={!selectedRegion} onClick={p.onResetSelected} className="rounded-md bg-koma-sand-soft px-2 py-1 text-[11px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer disabled:opacity-40">Reset selected text</button>
        <button type="button" disabled={!hasRegions} onClick={p.onResetAll} className="rounded-md bg-koma-sand-soft px-2 py-1 text-[11px] ring-1 ring-koma-border hover:bg-koma-sand cursor-pointer disabled:opacity-40">Reset all text</button>
      </div>
      <p className="mt-1.5 text-[10px] text-koma-muted">Changes apply immediately. No image reprocessing is triggered.</p>
    </div>
  );
}
