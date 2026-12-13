import { useCallback, useRef } from 'react';
import { imageStore, type CandidateRecord } from '~/stores/image-store';
import { translationStore } from '~/stores/translation-store';
import { extractImage } from '~/services/image-extractor';
import { applyTranslation, renderRegionOverlay } from '~/services/translated-display';
import { creditService, InsufficientCreditsError } from '~/services/credit-service';
import { translationApi, ApiError } from '~/services/translation-api';
import { pageFilename } from '~/utils/image-validation';
import type { TranslationJob } from '~/types/translation';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Translation lifecycle: validate → extract selected → upload → poll → display.
 * Only selected images are ever extracted or uploaded. Duplicate submissions
 * are prevented by the in-flight guard.
 */
export function useTranslation() {
  const jobIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  const start = useCallback(async (targetLang: string) => {
    if (jobIdRef.current) return; // prevent duplicate jobs
    const selected = imageStore.selected()
      .map((s) => imageStore.get(s.id))
      .filter((c): c is CandidateRecord => Boolean(c));
    if (!selected.length) {
      translationStore.set({ error: 'Select at least one image to translate.' });
      return;
    }
    cancelledRef.current = false;
    translationStore.set({ step: 'processing', busy: true, error: undefined, targetLang, jobStatus: 'processing' });

    try {
      // Credit validation (server-owned numbers; never invented here).
      if (selected.some((c) => !c.blob)) await creditService.ensureCredits(selected.length);
    } catch (e) {
      translationStore.set({
        busy: false, step: 'settings',
        error: e instanceof InsufficientCreditsError ? e.message : `Could not validate credits: ${msg(e)}. Sign in from the Koma popup if needed.`,
      });
      return;
    }

    // Extract selected images (parallel, capped).
    const extracted: CandidateRecord[] = [];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, selected.length) }, async () => {
      while (cursor < selected.length) {
        const c = selected[cursor++];
        if (c.blob) { extracted.push(c); continue; }
        imageStore.patch(c.id, { status: 'extracting', error: undefined, progressLabel: 'Extracting…' });
        try {
          const blob = await extractImage(c);
          imageStore.patch(c.id, { blob, status: 'queued', progress: 0, progressLabel: 'Queued' });
          extracted.push(c);
        } catch (e) {
          imageStore.patch(c.id, { status: 'extract-error', error: msg(e) });
        }
      }
    });
    await Promise.all(workers);

    if (!extracted.length) {
      translationStore.set({ busy: false, step: 'images', error: 'None of the selected images could be extracted. Use Retry on a preview, then try again.' });
      return;
    }

    try {
      const job = await translationApi.createJob(
        extracted.map((c, i) => ({ blob: c.blob!, filename: pageFilename(i, c.blob!.type) })),
        targetLang,
      );
      jobIdRef.current = job.jobId;
      extracted.forEach((c, i) => imageStore.patch(c.id, { jobImageId: job.images[i]?.imageId, status: 'processing', progressLabel: 'Queued' }));
      translationStore.set({ jobId: job.jobId, jobStatus: job.status });
      await poll(job.jobId, extracted);
    } catch (e) {
      translationStore.set({ busy: false, step: 'settings', error: e instanceof ApiError ? e.message : msg(e) });
    } finally {
      jobIdRef.current = null;
      translationStore.set({ busy: false });
    }
  }, []);

  const poll = useCallback(async (jobId: string, candidates: CandidateRecord[]) => {
    let delay = 1200;
    for (let attempt = 0; attempt < 200; attempt++) {
      if (cancelledRef.current) return;
      await sleep(delay);
      delay = Math.min(3000, Math.floor(delay * 1.2));
      let job: TranslationJob;
      try {
        job = await translationApi.getJob(jobId);
      } catch (e) {
        if (attempt > 3) throw e;
        continue;
      }
      translationStore.set({ jobStatus: job.status });
      for (const img of job.images) {
        const c = candidates.find((x) => x.jobImageId === img.imageId);
        if (!c) continue;
        if (img.status === 'done' && img.resultUrl && !c.translatedUrl) {
          const blob = await translationApi.fetchResultBlob(img.resultUrl);
          const url = URL.createObjectURL(blob);
          imageStore.patch(c.id, { regions: img.regions });
          const rec = imageStore.get(c.id)!;
          rec.regions = img.regions;
          applyTranslation(rec, url);
          imageStore.patch(c.id, { status: 'done', progress: 100, progressLabel: 'Done' });
        } else if (img.status === 'failed' && c.status !== 'failed') {
          imageStore.patch(c.id, { status: 'failed', error: img.error ?? 'Translation failed.', progressLabel: 'Failed' });
        } else if (c.status !== 'done') {
          imageStore.patch(c.id, { status: 'processing', progress: img.progress, progressLabel: labelFor(img.status) });
        }
      }
      if (['completed', 'completed_with_errors', 'failed', 'cancelled'].includes(job.status)) {
        if (job.status === 'failed') translationStore.set({ error: job.error ?? 'The backend failed this job.' });
        return;
      }
    }
    translationStore.set({ error: 'Still waiting on the backend — check progress in Translation history (popup).' });
  }, []);

  const cancel = useCallback(async () => {
    cancelledRef.current = true;
    const jobId = jobIdRef.current ?? translationStore.state.jobId;
    if (jobId) { try { await translationApi.cancelJob(jobId); } catch { /* job may already be finished */ } }
    imageStore.list().forEach((c) => {
      if (c.status === 'processing' || c.status === 'queued') {
        imageStore.patch(c.id, { status: c.translatedUrl ? 'done' : 'idle', progress: undefined, progressLabel: undefined });
      }
    });
    translationStore.set({ busy: false, step: 'images', jobStatus: 'cancelled' });
  }, []);

  /** Retry only failed candidates (re-extracts if needed, uploads just those). */
  const retryCandidates = useCallback(async (ids: string[]) => {
    const targets = ids.map((id) => imageStore.get(id)).filter((c): c is CandidateRecord => Boolean(c));
    targets.forEach((c) => imageStore.patch(c.id, { blob: undefined, translatedUrl: undefined, status: 'idle', error: undefined, progress: undefined, progressLabel: undefined }));
    // Reuse the normal path but only for these images: temporarily mark others unselected is
    // destructive, so instead run a focused extraction + job here.
    const extracted: CandidateRecord[] = [];
    for (const c of targets) {
      imageStore.patch(c.id, { status: 'extracting', progressLabel: 'Extracting…' });
      try {
        const blob = await extractImage(c);
        imageStore.patch(c.id, { blob });
        extracted.push(c);
      } catch (e) {
        imageStore.patch(c.id, { status: 'extract-error', error: msg(e) });
      }
    }
    if (!extracted.length) return;
    try {
      const job = await translationApi.createJob(
        extracted.map((c, i) => ({ blob: c.blob!, filename: pageFilename(i, c.blob!.type) })),
        translationStore.state.targetLang,
      );
      extracted.forEach((c, i) => imageStore.patch(c.id, { jobImageId: job.images[i]?.imageId, status: 'processing' }));
      jobIdRef.current = job.jobId;
      await poll(job.jobId, extracted);
    } catch (e) {
      translationStore.set({ error: msg(e) });
    } finally {
      jobIdRef.current = null;
    }
  }, [poll]);

  const refreshOverlays = useCallback(() => {
    imageStore.list().forEach((s) => {
      const c = imageStore.get(s.id);
      if (c?.regions) renderRegionOverlay(c);
    });
  }, []);

  return { start, cancel, retryCandidates, refreshOverlays };
}

function labelFor(status: string): string {
  return { queued: 'Queued', preprocessing: 'Preparing image…', detecting: 'Finding text…', ocr: 'Reading text…', translating: 'Translating…', rendering: 'Rendering…' }[status] ?? 'Processing…';
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
