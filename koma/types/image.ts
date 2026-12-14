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

export type TextAlign = 'left' | 'center' | 'right';

/** An editable translated text region returned by the backend overlay API. */
export interface TextRegion {
  id: string;
  /** Editable translation. */
  text: string;
  /** Original OCR result, kept separate so edits never overwrite it. */
  originalText?: string;
  /** Coordinates in natural-image pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  /** CSS font-family chosen in the editor; undefined = backend default. */
  fontFamily?: string;
  color?: string;
  textAlign?: TextAlign;
  lineHeight?: number;
  /** Manual position adjustment in natural-image pixels. */
  offsetX?: number;
  offsetY?: number;
  /** Set when the user hides this translated region. */
  hidden?: boolean;
  /** Backend metadata kept for display and future edits. */
  regionType?: string;
  direction?: 'horizontal' | 'vertical';
  enabled?: boolean;
}
