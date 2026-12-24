import { useEffect, useState } from 'react';
import { TARGET_LANGUAGES, type CreditEstimate, type TargetLanguage } from '~/types/translation';
import { creditService } from '~/services/credit-service';
import { authStore } from '~/stores/auth-store';
import { KButton, SourceBadge } from './ui';

interface Props {
  selectedCount: number;
  /** Selected-image breakdown by source, when provided by the panel. */
  websiteCount?: number;
  komaCount?: number;
  initialLang: string;
  error?: string;
  onConfirm: (targetLang: string) => void;
  onBack: () => void;
}

/** Shown before translation. Source language is automatic (backend-detected). */
export function TranslationSettings({ selectedCount, websiteCount, komaCount, initialLang, error, onConfirm, onBack }: Props) {
  const { user } = authStore.useAuthState();
  const [lang, setLang] = useState<TargetLanguage>((TARGET_LANGUAGES.some((l) => l.code === initialLang) ? initialLang : 'en') as TargetLanguage);
  const [estimate, setEstimate] = useState<CreditEstimate | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const est = await creditService.getEstimate(selectedCount);
        if (!cancelled) { setEstimate(est); setEstimateError(null); }
      } catch (e) {
        if (!cancelled) setEstimateError(e instanceof Error ? e.message : 'Could not load credit info.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedCount]);

  const insufficient = estimate && estimate.estimatedCost != null && estimate.balance < estimate.estimatedCost;

  return (
    <div className="space-y-3 p-3">
      <h3 className="text-[13px] font-semibold">Translate {selectedCount} image{selectedCount === 1 ? '' : 's'}</h3>
      {(websiteCount ?? 0) + (komaCount ?? 0) > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-koma-muted">
          {(websiteCount ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <SourceBadge source="website" variant="inline" />
              {websiteCount} selected
            </span>
          )}
          {(komaCount ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <SourceBadge source="koma" variant="inline" />
              {komaCount} selected
            </span>
          )}
        </p>
      )}

      <label className="block text-[12px] text-koma-muted">
        Target language
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value as TargetLanguage)}
          className="mt-1 w-full rounded-lg border border-koma-border bg-koma-sand-soft px-2 py-1.5 text-[13px] text-koma-ink outline-none focus:border-koma-accent"
        >
          {TARGET_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
        </select>
      </label>
      <p className="text-[11px] text-koma-muted">Source language is detected automatically.</p>

      <div className="rounded-lg bg-koma-sand-soft px-2.5 py-2 text-[12px] space-y-0.5">
        {loading && <div className="text-koma-muted">Checking credits…</div>}
        {estimateError && (
          <div className="text-koma-muted">
            Credit checks are not available on this backend. Translation is open — continue below.
          </div>
        )}
        {estimate && (
          <>
            <div className="flex justify-between"><span className="text-koma-muted">Balance</span><span className="font-medium">{estimate.balance} credits</span></div>
            <div className="flex justify-between">
              <span className="text-koma-muted">Estimated cost</span>
              <span className="font-medium">{estimate.estimatedCost == null ? '—' : `${estimate.estimatedCost} credits`}</span>
            </div>
            {estimate.costPerImage != null && (
              <div className="flex justify-between"><span className="text-koma-muted">Per image</span><span>{estimate.costPerImage} credits</span></div>
            )}
          </>
        )}
        {!user && !estimateError && <div className="text-koma-muted">Sign-in is optional for this translation backend.</div>}
        {insufficient && <div className="text-koma-danger">Not enough credits for these images.</div>}
      </div>

      {(error || insufficient) && (
        <div className="rounded-lg bg-red-50 px-2.5 py-2 text-[12px] text-koma-danger ring-1 ring-red-100">{error ?? 'Insufficient credits.'}</div>
      )}

      <div className="flex gap-2">
        <KButton variant="secondary" className="flex-1" onClick={onBack}>Back</KButton>
        <KButton
          variant="primary" className="flex-1"
          disabled={selectedCount === 0 || loading || Boolean(insufficient)}
          onClick={() => onConfirm(lang)}
        >
          Translate
        </KButton>
      </div>
    </div>
  );
}
