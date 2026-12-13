import { useCallback, useEffect, useRef } from 'react';
import { ImageDetector } from '~/services/image-detector';
import { imageStore } from '~/stores/image-store';

/** Starts observing the page once; exposes Auto Detect / Rescan. */
export function useImageDetection() {
  const detectorRef = useRef<ImageDetector | null>(null);

  useEffect(() => {
    const detector = new ImageDetector();
    detectorRef.current = detector;
    detector.start();
    return () => detector.stop();
  }, []);

  const autoDetect = useCallback(() => {
    detectorRef.current?.scan(document.body);
  }, []);

  /** Rescan: same pass, but records/selections already present are preserved by the store. */
  const rescan = useCallback(() => {
    imageStore.pruneDetached();
    detectorRef.current?.scan(document.body);
  }, []);

  return { autoDetect, rescan };
}
