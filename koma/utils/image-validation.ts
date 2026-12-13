export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export function assertUsableBlob(blob: Blob): void {
  if (blob.size === 0) throw new Error('Extracted image is empty.');
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error(`Image is too large to upload (${(blob.size / 1048576).toFixed(1)} MB, limit 25 MB).`);
  }
  if (!blob.type.startsWith('image/')) throw new Error(`Unsupported image type: ${blob.type || 'unknown'}`);
}

export function extensionForMime(mime: string): string {
  switch (mime) {
    case 'image/png': return 'png';
    case 'image/webp': return 'webp';
    case 'image/gif': return 'gif';
    case 'image/avif': return 'avif';
    default: return 'jpg';
  }
}

export function extensionFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname;
    const m = path.match(/\.([a-z0-9]{2,5})(?:$|\?)/i);
    const ext = m?.[1]?.toLowerCase().replace('jpeg', 'jpg');
    return ext && ['png', 'jpg', 'webp', 'gif', 'avif'].includes(ext) ? ext : 'jpg';
  } catch {
    return 'jpg';
  }
}

export function pageFilename(index: number, mimeOrUrl: string): string {
  const ext = mimeOrUrl.startsWith('image/') ? extensionForMime(mimeOrUrl) : extensionFromUrl(mimeOrUrl);
  return `koma-page-${index + 1}.${ext}`;
}
