/**
 * Reads a fetch Response body chunk-by-chunk, aborting as soon as the byte
 * cap is exceeded. Content-Length cannot be trusted for this: chunked and
 * gzip responses routinely omit it, and buffering the whole body with
 * res.blob() first would defeat the limit entirely.
 */
export async function readBlobLimited(res: Response, maxBytes: number): Promise<Blob> {
  if (!res.body?.getReader) {
    const blob = await res.blob();
    if (blob.size > maxBytes) throw new Error('Image exceeds 25 MB limit.');
    return blob;
  }
  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('Image exceeds 25 MB limit.');
    }
    chunks.push(value.slice().buffer as ArrayBuffer);
  }
  return new Blob(chunks, { type: res.headers.get('content-type') ?? '' });
}
