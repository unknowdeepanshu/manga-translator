/**
 * Heuristic scoring for comic-image candidates.
 * Conservative by design: small UI imagery (logos, avatars, icons) must
 * never reach the launcher, while manga pages and long manhwa strips must.
 */

const REJECT_WORDS = [
  'logo', 'avatar', 'icon', 'sprite', 'favicon', 'badge', 'emoji', 'emoticon',
  'advert', 'promo', 'sponsor', 'banner-ad', 'tracking', 'pixel', 'spinner',
  'placeholder', 'blank', 'thumb-avatar', 'profile',
];
const COMIC_WORDS = ['manga', 'manhwa', 'manhua', 'comic', 'page', 'chapter', 'strip', 'webtoon', 'episode'];

export interface ScoreInput {
  width: number;
  height: number;
  alt?: string;
  cls?: string;
  id?: string;
  src?: string;
}

function haystack(s: ScoreInput): string {
  return `${s.alt ?? ''} ${s.cls ?? ''} ${s.id ?? ''} ${s.src ?? ''}`.toLowerCase();
}

export function scoreImage(s: ScoreInput): number {
  const { width, height } = s;
  if (!width || !height) return -Infinity;
  const area = width * height;
  const aspect = height / Math.max(1, width);
  const text = haystack(s);

  if (REJECT_WORDS.some((w) => text.includes(w))) return -Infinity;

  let score = 0;
  // Size gates: deliberately permissive (small valid pages exist on some
  // readers) — aspect/word context below does the real filtering, and the
  // user always has manual selection/screenshot for odd cases.
  if (width < 180) return -Infinity;
  if (height < 180) return -Infinity;
  if (area < 50_000) return -Infinity;
  score += Math.min(40, area / 10_000);

  // Plausible comic geometry: portrait page or very tall strip.
  if (aspect >= 1.15 && aspect <= 2.2) score += 25; // typical page
  else if (aspect > 2.2 && width >= 350) score += 30; // long manhwa strip
  else if (aspect >= 0.8) score += 5;
  else score -= 20; // strongly landscape: probably an article/banner image

  if (COMIC_WORDS.some((w) => text.includes(w))) score += 15;
  return score;
}

export const MIN_SCORE = 25;
