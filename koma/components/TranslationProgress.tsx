import type { CandidateSnapshot } from '~/stores/image-store';
import { imageSourceOf } from '~/types/image';
import { KButton, SourceBadge } from './ui';

interface Props {
  candidates: CandidateSnapshot[];
  onCancel: () => void;
  onDone: () => void;
  finished: boolean;
}

export function TranslationProgress({ candidates, onCancel, onDone, finished }: Props) {
  const active = candidates.filter((c) => ['processing', 'extracting', 'queued'].includes(c.status));
  const done = candidates.filter((c) => c.status === 'done').length;
  const failed = candidates.filter((c) => c.status === 'failed' || c.status === 'extract-error');
  const overall = candidates.length
    ? Math.round((candidates.reduce((a, c) => a + (c.status === 'done' ? 100 : c.progress ?? 0), 0) / candidates.length))
    : 0;

  return (
    <div className="space-y-3 p-3">
      <div>
        <div className="mb-1 flex items-center justify-between text-[12px]">
          <span className="font-semibold">{finished ? 'Translation finished' : 'Translating…'}</span>
          <span className="text-koma-muted">{done}/{candidates.length} done</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded bg-koma-sand">
          <div className="h-full bg-koma-accent transition-all" style={{ width: `${overall}%` }} />
        </div>
      </div>

      <ul className="space-y-1 text-[12px]">
        {candidates.map((c, i) => (
          <li key={c.id} className="flex items-center gap-2 rounded-lg bg-koma-sand-soft px-2 py-1.5">
            {c.status === 'processing' || c.status === 'extracting' ? (
              <span className="koma-spinner shrink-0" aria-hidden="true" />
            ) : c.status === 'done' ? (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-koma-accent text-[9px] text-white">✓</span>
            ) : c.status === 'failed' || c.status === 'extract-error' ? (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-koma-danger text-[9px] text-white">!</span>
            ) : (
              <span className="h-4 w-4 shrink-0 rounded-full bg-koma-sand" />
            )}
            <span className="truncate">Image {i + 1}</span>
            <SourceBadge source={imageSourceOf(c)} variant="inline" />
            <span className={`ml-auto shrink-0 ${failed.some((f) => f.id === c.id) ? 'text-koma-danger' : 'text-koma-muted'}`}>
              {c.status === 'done' ? 'Done' : c.progressLabel ?? c.status}
            </span>
          </li>
        ))}
      </ul>

      {failed.length > 0 && (
        <p className="text-[11px] text-koma-danger">
          {failed.length} image{failed.length === 1 ? '' : 's'} failed — use Retry on its preview in the image list.
        </p>
      )}

      <div className="flex gap-2">
        {!finished && <KButton variant="secondary" className="flex-1" onClick={onCancel}>Cancel</KButton>}
        <KButton variant="primary" className="flex-1" disabled={active.length > 0 && !finished} onClick={onDone}>
          {finished ? 'View images' : 'Working…'}
        </KButton>
      </div>
    </div>
  );
}
