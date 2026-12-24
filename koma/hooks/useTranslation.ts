import { useCallback, useEffect, useRef } from 'react';
import { imageStore, type CandidateRecord } from '~/stores/image-store';
import { translationStore } from '~/stores/translation-store';
import { extractImage } from '~/services/image-extractor';
import { applyTranslation, renderRegionOverlay } from '~/services/translated-display';
import { translationApi, ApiError } from '~/services/translation-api';
import { authService } from '~/services/auth-service';
import { creditService, InsufficientCreditsError } from '~/services/credit-service';
import { editorStore, withGlobalFontFamily } from '~/stores/editor-store';
import { pageFilename } from '~/utils/image-validation';
import type { JobImageResult, TranslationJob } from '~/types/translation';

/**
 * Translation lifecycle (backend jobs):
 * extract → create job (backend validates auth + credits and deducts) →
 * poll job status → fetch cleaned result image + editable regions → overlay.
 *
 * One backend job covers all selected images; the backend charges per image
 * at creation and refunds unfinished images. Editing translated text or
 * styling later never calls the backend — it only rerenders the local overlay.
 */

const CONCURRENT_EXTRACTIONS = 3;
const POLL_INTERVAL_MS = 2000;
const POLL_MAX_INTERVAL_MS = 30_000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Abortable sleep: resolves after `ms`, or rejects with AbortError when the
 * run signal aborts (explicit cancel or unmount) so polling stops promptly
 * instead of waiting out the current backoff interval.
 */
const delay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Polling cancelled.', 'AbortError'));
      return;
    }
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Polling cancelled.', 'AbortError'));
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const IMAGE_STAGE_LABELS: Record<JobImageResult['status'], string> = {
  queued: 'Queued…',
  preprocessing: 'Preparing…',
  detecting: 'Detecting text…',
  ocr: 'Reading text…',
  translating: 'Translating…',
  rendering: 'Rendering…',
  done: 'Done',
  failed: 'Failed',
};

export function useTranslation() {
  const activeRef = useRef(false);
  const cancelledRef = useRef(false);
  // One controller per run: aborts in-flight screenshot capture and an
  // in-progress poll delay. Aborted by cancel() and by unmount cleanup.
  const runAbortRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  // Stop local work when the hosting component unmounts (extension toggled
  // off in the popup, or the content-script UI is removed). Polling and
  // capture halt via cancelledRef/runAbortRef; the backend job itself is
  // left running — only the explicit Cancel action calls cancelJob.
  useEffect(
    () => () => {
      cancelledRef.current = true;
      runAbortRef.current?.abort();
    },
    [],
  );



  const start = useCallback(async (targetLang: string) => {
    if (activeRef.current) return; // prevent duplicate jobs
    const selected = imageStore
      .selected()
      .map((s) => imageStore.get(s.id))
      .filter((c): c is CandidateRecord => Boolean(c));
    if (!selected.length) {
      translationStore.set({ error: 'Select at least one image to translate.' });
      return;
    }
    // Claim the run synchronously, before the first await, so a second
    // start/retry issued while the auth check is in flight cannot spawn a
    // duplicate job/polling loop. Released by the finally below on every
    // exit path (auth failure included).
    activeRef.current = true;
    cancelledRef.current = false;
    runAbortRef.current = new AbortController();

    try {
      // Translations are billed per account on the backend: require sign-in
      // (same account as the website) instead of degrading to unauthenticated.
      if (!(await authService.getAccessToken())) {
        translationStore.set({
          busy: false,
          step: 'settings',
          error: 'Sign in with Koma to translate — the same account works on the website.',
        });
        return;
      }

      translationStore.set({
        step: 'processing',
        busy: true,
        error: undefined,
        targetLang,
        jobStatus: 'processing',
        jobId: `koma-${Date.now()}`,
      });
      try {
        await creditService.ensureCredits(selected.length);
      } catch (e) {
        if (cancelledRef.current) return;
        if (e instanceof InsufficientCreditsError) {
          translationStore.set({ busy: false, step: 'settings', error: e.message });
          return;
        }
        if (e instanceof ApiError && e.status === 401) {
          translationStore.set({
            busy: false,
            step: 'settings',
            error: 'Your session expired — sign in again to translate.',
          });
          return;
        }
        // Other estimate failures are non-fatal here: job creation on the
        // backend re-validates credits authoritatively.
      }

      const extracted = await extractCandidates(selected);
      if (cancelledRef.current) return; // cancelled/unmounted during extraction: don't create a backend job
      if (!extracted.length) {
        translationStore.set({
          busy: false,
          step: 'images',
          // Show the real reason from the first failed image, not just a generic line.
          error: `None of the selected images could be extracted. ${
            selected.map((c) => imageStore.get(c.id)?.error).find(Boolean) ?? 'Use Retry on a preview, then try again.'
          }`,
        });
        return;
      }

      const succeeded = await processCandidates(extracted, targetLang);
      if (cancelledRef.current) return; // cancel() already recorded the cancelled status; don't overwrite it
      const failed = extracted.length - succeeded;
      translationStore.set({
        jobStatus: failed === 0 ? 'completed' : succeeded > 0 ? 'completed_with_errors' : 'failed',
        error: failed > 0 && succeeded === 0 ? 'No images could be translated.' : undefined,
      });
    } catch (e) {
      if (!cancelledRef.current) translationStore.set({ error: msg(e) });
    } finally {
      activeRef.current = false;
      activeJobIdRef.current = null;
      translationStore.set({ busy: false });
    }
  }, []);

  /** Process only specific candidates (used by Retry and Mark to Translate). */
  const retryCandidates = useCallback(async (ids: string[]) => {
    if (activeRef.current) return;
    const targets = ids
      .map((id) => imageStore.get(id))
      .filter((c): c is CandidateRecord => Boolean(c));
    if (!targets.length) return;
    // Claim synchronously before awaiting auth (see start): prevents a
    // duplicate retry/start from spawning a second polling loop.
    activeRef.current = true;
    cancelledRef.current = false;
    runAbortRef.current = new AbortController();

    try {
      if (!(await authService.getAccessToken())) {
        translationStore.set({ error: 'Sign in with Koma to translate.' });
        return;
      }
      const targetLang = translationStore.state.targetLang;
      translationStore.set({ step: 'processing', busy: true, error: undefined, jobStatus: 'processing' });
      targets.forEach((c) => imageStore.patch(c.id, {
        status: 'idle',
        error: undefined,
        progress: undefined,
        progressLabel: undefined,
      }));
      const extracted = await extractCandidates(targets);
      if (cancelledRef.current) return;
      if (!extracted.length) {
        translationStore.set({ busy: false, error: 'The selected image could not be extracted.' });
        return;
      }
      const succeeded = await processCandidates(extracted, targetLang);
      if (cancelledRef.current) return; // cancel() already recorded the cancelled status
      const failed = extracted.length - succeeded;
      translationStore.set({
        jobStatus: failed === 0 ? 'completed' : succeeded > 0 ? 'completed_with_errors' : 'failed',
        error: failed === extracted.length ? 'Translation failed.' : undefined,
      });
    } catch (e) {
      if (!cancelledRef.current) translationStore.set({ error: msg(e) });
    } finally {
      activeRef.current = false;
      activeJobIdRef.current = null;
      translationStore.set({ busy: false });
    }
  }, []);

  const extractCandidates = useCallback(async (candidates: CandidateRecord[]): Promise<CandidateRecord[]> => {
    const extracted: CandidateRecord[] = [];
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(CONCURRENT_EXTRACTIONS, candidates.length) },
      async () => {
        while (cursor < candidates.length) {
          if (cancelledRef.current) return;
          const c = candidates[cursor++];
          if (c.blob) { extracted.push(c); continue; }
          imageStore.patch(c.id, { status: 'extracting', error: undefined, progressLabel: 'Capturing…' });
          try {
            const blob = await extractImage(c, runAbortRef.current?.signal);
            imageStore.patch(c.id, { blob, status: 'queued', progress: 0, progressLabel: 'Queued' });
            extracted.push(c);
          } catch (e) {
            if (!cancelledRef.current) {
              console.error('[koma] extraction failed', c.id, e);
              imageStore.patch(c.id, { status: 'extract-error', error: msg(e), progressLabel: undefined });
            }
          }
        }
      },
    );
    await Promise.all(workers);
    return extracted;
  }, []);

  /**
   * Submit all extracted images as ONE backend job and poll it to
   * completion, mirroring per-image progress/results back into the store.
   * Returns the number of images that completed successfully.
   */
  const processCandidates = useCallback(
    async (candidates: CandidateRecord[], targetLang: string): Promise<number> => {
      const files = candidates.map((c) => ({
        blob: c.blob as Blob,
        filename: pageFilename(c.order, (c.blob as Blob).type),
      }));
      candidates.forEach((c) => imageStore.patch(c.id, {
        status: 'processing',
        progress: 8,
        progressLabel: 'Uploading…',
      }));

      // Only mark images as queued/processing once the backend confirms the
      // job exists. If creation or polling fails, fail every candidate
      // explicitly — never leave them stuck in the uploading state.
      let job: TranslationJob;
      try {
        const created = await translationApi.createJob(files, targetLang);
        activeJobIdRef.current = created.jobId;
        translationStore.set({ jobId: created.jobId });

        job = created;
        const deadline = Date.now() + POLL_TIMEOUT_MS;
        // Per-job backoff state (not module/function-shared): first poll
        // after POLL_INTERVAL_MS, doubling up to POLL_MAX_INTERVAL_MS.
        // Sequential awaits-poll loop: polls never overlap, and the loop
        // exits as soon as the job leaves queued/processing.
        let pollMs = POLL_INTERVAL_MS;
        while (job.status === 'queued' || job.status === 'processing') {
          if (cancelledRef.current) return 0;
          if (Date.now() > deadline) {
            throw new Error('Translation is taking too long. The job keeps running on the server; check History in the popup.');
          }
          await delay(pollMs, runAbortRef.current?.signal);
          if (cancelledRef.current) return 0;
          pollMs = Math.min(POLL_MAX_INTERVAL_MS, pollMs * 2);
          job = await translationApi.getJob(created.jobId);
          if (cancelledRef.current) return 0;
          job.images.forEach((im, i) => {
            const c = candidates[i];
            if (!c || im.imageId !== job.images[i]?.imageId) return;
            imageStore.patch(c.id, {
              status: 'processing',
              progress: Math.max(8, Math.min(92, im.progress || 10)),
              progressLabel: IMAGE_STAGE_LABELS[im.status] ?? 'Processing…',
            });
          });
        }
      } catch (e) {
        // Aborted poll delay (cancel/unmount): stop quietly and let the
        // caller/cancel() own the final state — don't mark images failed
        // or surface the AbortError as a translation failure.
        if (cancelledRef.current) return 0;
        candidates.forEach((c) => imageStore.patch(c.id, {
          status: 'failed',
          error: msg(e),
          progress: 100,
          progressLabel: 'Failed',
        }));
        throw e;
      }
      if (cancelledRef.current) return 0;

      let succeeded = 0;
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const im = job.images[i];
        if (!c || !im) continue;
        if (im.status !== 'done') {
          imageStore.patch(c.id, {
            status: 'failed',
            error: im.error ?? 'Translation failed.',
            progress: 100,
            progressLabel: 'Failed',
          });
          continue;
        }
        try {
          // Backend regions may come back without translated_text if translation
          // didn't run or failed. Ensure we always have an array and later patch
          // the text content from the translation store if needed.
          const rawRegions = im.regions ?? [];
          const regions: Array<any> = rawRegions.map((r: any) => ({
            id: r.id,
            text: r.text || r.translated_text || '',
            originalText: r.original_text ?? (r.text || ''),
            x: r.x ?? r.x ?? 0,
            y: r.y ?? r.y ?? 0,
            width: r.width ?? 0,
            height: r.height ?? 0,
            fontSize: r.font_size ?? r.fontSize ?? 14,
            fontFamily: r.font_family ?? r.fontFamily ?? undefined,
            fontWeight: r.font_weight ?? r.fontWeight ?? undefined,
            fontStyle: r.font_style ?? r.fontStyle ?? undefined,
            color: r.color ?? undefined,
            textAlign: r.text_align ?? r.textAlign ?? undefined,
            lineHeight: r.line_height ?? r.lineHeight ?? undefined,
            regionType: r.region_type,
            translationStatus: r.translation_status ?? r.translationStatus ?? undefined,
            direction: r.orientation === 'vertical' ? 'vertical' : 'horizontal',
            enabled: r.enabled ?? true,
            bubble_id: r.bubble_id,
            bbox: r.bbox,
            polygon: r.polygon,
            // Preserve any other fields the backend may have added.
            ...r,
          }));
          let translatedUrl: string | undefined;
          if (im.resultUrl) {
            const cleaned = await translationApi.fetchResultBlob(im.resultUrl);
            if (cancelledRef.current) return succeeded;
            translatedUrl = URL.createObjectURL(cleaned);
          }
          const rec = imageStore.get(c.id);
          if (!rec) continue;
          const previous = rec.translatedUrl;
          // Snapshot backend defaults for reset, then stamp the current
          // global font family so new regions inherit it (font family is
          // always global; other per-region values stay as assigned).
          editorStore.captureDefaults(c.id, regions, true);
          const finalRegions = editorStore.state.globalFontFamily
            ? withGlobalFontFamily(regions, editorStore.state.globalFontFamily)
            : regions;
          rec.regions = finalRegions;
          imageStore.patch(c.id, {
            regions: finalRegions,
            status: 'done',
            progress: 100,
            progressLabel: finalRegions.length ? 'Done' : 'No text found',
          });
          if (previous?.startsWith('blob:')) URL.revokeObjectURL(previous);
          if (translatedUrl) {
            applyTranslation(rec, translatedUrl);
          } else {
            imageStore.patch(c.id, { showingOriginal: true });
          }
          succeeded += 1;
        } catch (e) {
          imageStore.patch(c.id, {
            status: 'failed',
            error: msg(e),
            progress: 100,
            progressLabel: 'Failed',
          });
        }
      }
      return succeeded;
    },
    [],
  );

  const cancel = useCallback(async () => {
    cancelledRef.current = true;
    runAbortRef.current?.abort(); // stops in-flight capture (scroll restored by its finally) and any in-progress poll delay
    const jobId = activeJobIdRef.current;
    if (jobId) {
      // Backend refunds unfinished images; local state stops polling via the flag.
      await translationApi.cancelJob(jobId).catch(() => undefined);
    }
    imageStore.list().forEach((c) => {
      if (c.status === 'processing' || c.status === 'queued' || c.status === 'extracting') {
        imageStore.patch(c.id, {
          status: c.translatedUrl ? 'done' : 'idle',
          progress: undefined,
          progressLabel: undefined,
        });
      }
    });
    translationStore.set({ busy: false, step: 'images', jobStatus: 'cancelled' });
  }, []);

  const refreshOverlays = useCallback(() => {
    imageStore.list().forEach((s) => {
      const c = imageStore.get(s.id);
      if (c?.regions) renderRegionOverlay(c);
    });
  }, []);

  return { start, cancel, retryCandidates, refreshOverlays };
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
