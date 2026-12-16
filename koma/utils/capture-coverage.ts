/** Tolerance (CSS px) for "this slice starts at the image's first row". */
export const TOP_TOLERANCE_CSS = 1;

/** The first stitched slice must begin at row 0 of the image. */
export function firstSliceStartsAtTop(topRelCss: number): boolean {
  return topRelCss <= TOP_TOLERANCE_CSS;
}

/** True when captured rows reach the bottom of the image. */
export function coverageComplete(coveredBottomCss: number, totalHeightCss: number): boolean {
  return coveredBottomCss >= totalHeightCss - 1;
}
