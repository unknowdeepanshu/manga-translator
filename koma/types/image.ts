export type ImageKind = 'img' | 'background' | 'canvas' | 'screenshot';

export type ImageStatus =
  | 'idle'
  | 'extracting'
  | 'extract-error'
  | 'queued'
  | 'processing'
  | 'done'
  | 'failed';

/**
 * Where an image came from, for display only (processing is identical):
 * - 'website': detected on the page being read (img/background/canvas).
 *   Includes website images later recovered with a manual screenshot —
 *   their origin is still the website.
 * - 'koma': a Koma Image, captured with Koma's own Screenshot tool
 *   (the only records with kind 'screenshot').
 */
export type ImageSource = 'website' | 'koma';

export function imageSourceOf(image: Pick<DetectedImage, 'kind'>): ImageSource {
  return image.kind === 'screenshot' ? 'koma' : 'website';
}

/**
 * Visibility-only helpers for the source filter: they return new arrays /
 * counts but never mutate, copy, or drop the underlying records — the two
 * filtered views partition the collection (disjoint, union = all images,
 * original order and object identity preserved).
 */
export function filterBySource<T extends Pick<DetectedImage, 'kind'>>(
  images: readonly T[],
  source: ImageSource,
): T[] {
  return images.filter((image) => imageSourceOf(image) === source);
}

export function countBySource(
  images: readonly Pick<DetectedImage, 'kind'>[],
): Record<ImageSource, number> {
  let website = 0;
  let koma = 0;
  for (const image of images) {
    if (imageSourceOf(image) === 'koma') koma++;
    else website++;
  }
  return { website, koma };
}

/**
 * The three panel collections. Website/Koma partition by source; Translated
 * overlaps both — it holds every successfully translated image (backend
 * result present), whatever its source. Membership is a view only: an
 * image is never moved, copied, or removed from the underlying collection.
 */
export type ImageCollection = ImageSource | 'translated';

export function isTranslatedImage(
  image: Pick<DetectedImage, 'status' | 'translatedUrl'>,
): boolean {
  return image.status === 'done' && !!image.translatedUrl;
}

export function matchesCollection(
  image: Pick<DetectedImage, 'kind' | 'status' | 'translatedUrl'>,
  collection: ImageCollection,
): boolean {
  return collection === 'translated'
    ? isTranslatedImage(image)
    : imageSourceOf(image) === collection;
}

export function filterByCollection<T extends Pick<DetectedImage, 'kind' | 'status' | 'translatedUrl'>>(
  images: readonly T[],
  collection: ImageCollection,
): T[] {
  return images.filter((image) => matchesCollection(image, collection));
}

export function countByCollection(
  images: readonly Pick<DetectedImage, 'kind' | 'status' | 'translatedUrl'>[],
): Record<ImageCollection, number> {
  const counts: Record<ImageCollection, number> = { website: 0, koma: 0, translated: 0 };
  for (const image of images) {
    counts[imageSourceOf(image)]++;
    if (isTranslatedImage(image)) counts.translated++;
  }
  return counts;
}

export const IMAGE_SOURCE_LABELS: Record<ImageSource, string> = {
  website: 'From Website',
  koma: 'Koma Image',
};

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
  /** Object URL of the screenshot-captured image (stitched), shown as the
   *  capture preview before translation. Revoked when replaced. */
  capturedUrl?: string;
  /** How the image bytes were acquired: primary extraction, automatic
   *  screenshot fallback, or manual screenshot recovery. */
  acquisitionMethod?: 'primary' | 'screenshot' | 'manual-screenshot';
  /** Dimensions/MIME of the actually extracted bytes (may differ from the
   *  displayed/natural size for screenshot captures). Set on extraction. */
  extractedWidth?: number;
  extractedHeight?: number;
  extractedMime?: string;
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
  /** CSS font-weight (400/700 or 'normal'/'bold'); undefined = normal. */
  fontWeight?: number | string;
  /** CSS font-style; undefined = normal. */
  fontStyle?: 'normal' | 'italic';
  color?: string;
  textAlign?: TextAlign;
  lineHeight?: number;
  /** Manual position adjustment in natural-image pixels. */
  offsetX?: number;
  offsetY?: number;
  /** User-resized text-box size in natural-image pixels; unset = auto layout. */
  resizedWidth?: number;
  resizedHeight?: number;
  /** Set when the user hides this translated region. */
  hidden?: boolean;
  /** Per-region translation outcome from the backend ("ok"/"failed"/"empty"). */
  translationStatus?: string;
  /** Backend metadata kept for display and future edits. */
  regionType?: string;
  direction?: 'horizontal' | 'vertical';
  enabled?: boolean;
}

/**
 * Snapshot of a region as first assigned by a translation job, before any
 * user typography/position edits. Used to implement reset selected/all
 * without re-running OCR or translation.
 */
export interface TextRegionDefaults {
  text: string;
  fontSize: number;
  fontFamily?: string;
  fontWeight?: number | string;
  fontStyle?: 'normal' | 'italic';
  color?: string;
  textAlign?: TextAlign;
  lineHeight?: number;
  offsetX?: number;
  offsetY?: number;
  resizedWidth?: number;
  resizedHeight?: number;
  hidden?: boolean;
}
