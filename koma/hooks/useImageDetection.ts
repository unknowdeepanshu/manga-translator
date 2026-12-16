import { useCallback, useEffect, useRef } from 'react';
import { ImageDetector } from '~/services/image-detector';
import { imageStore } from '~/stores/image-store';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Starts observing the page once; exposes Auto Detect / Rescan. */
export function useImageDetection() {
  const detectorRef = useRef<ImageDetector | null>(null);
  const scrollingRef = useRef(false);

  useEffect(() => {
    const detector = new ImageDetector();
    detectorRef.current = detector;
    detector.start();
    return () => detector.stop();
  }, []);

  const autoDetect = useCallback(() => {
    detectorRef.current?.scan(document.body);
  }, []);

  /**
   * Rescan: scroll stepwise through the reading page so lazy-loaded images
   * enter the viewport and load (the MutationObserver picks them up as
   * they appear), then do a final scan. The user's original scroll
   * position is always restored. Bounded steps keep very long chapters
   * from scrolling forever; nested inner scrollers are left to the
   * detector's DOM scan (lazy attributes resolve without scrolling).
   */
  const rescan = useCallback(async () => {
    if (scrollingRef.current) {
      imageStore.pruneDetached();
      detectorRef.current?.scan(document.body);
      return;
    }
    scrollingRef.current = true;
    const startX = window.scrollX;
    const startY = window.scrollY;
    try {
      const stepPx = Math.max(200, Math.floor(window.innerHeight * 0.8));
      let lastY = -1;
      let stagnant = 0;
      for (let step = 0; step < 150 && stagnant < 3; step++) {
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        if (window.scrollY >= maxY) break;
        window.scrollBy(0, stepPx);
        await sleep(220);
        if (Math.abs(window.scrollY - lastY) < 1) stagnant++;
        else stagnant = 0;
        lastY = window.scrollY;
      }
    } finally {
      window.scrollTo(startX, startY);
      scrollingRef.current = false;
    }
    imageStore.pruneDetached();
    detectorRef.current?.scan(document.body);
  }, []);

  return { autoDetect, rescan };
}
