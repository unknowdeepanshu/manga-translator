export type ImageKind = 'img' | 'background' | 'canvas' | 'screenshot';

export type ImageStatus =
  | 'idle'
  | 'extracting'
  | 'extract-error'
  | 'queued'
  | 'processing'
  | 'done'
  | 'failed';

export interface DetectedImage {
  id: string;
  kind: ImageKind;
  /** Current best URL (currentSrc / srcset-resolved / CSS background URL). Empty for canvas. */
  src: string;
  width: number;
  height: number;
  selected: boolean;
  status: ImageStatus;
  error?: string;
  progress?: number;
  progressLabel?: string;
  /** Blob URL of the backend-returned translated image, when done. */
  translatedUrl?: string;
  /** When true the page shows the original; otherwise the translation. */
  showingOriginal: boolean;
}

export interface TextRegion {
  id: string;
  text: string;
  /** Coordinates in natural-image pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  /** CSS font-family chosen in the basic editor; undefined = backend default. */
  fontFamily?: string;
}
