/**
 * Assemble in-memory received pieces in offset order, trimming overlaps
 * left by a resume (already-written bytes sent again). Pieces are kept
 * as separate buffers until finalize, so receiving a large file without
 * disk streaming is O(n) memory moves, not O(n^2) whole-file copies.
 */
export type ChunkPart = { offset: number; data: ArrayBuffer };

export function assembleChunkParts(
  parts: ChunkPart[] | undefined,
  fallbackChunks: ArrayBuffer[]
): BlobPart[] {
  if (!parts?.length) return fallbackChunks;
  const sorted = [...parts].sort((a, b) => a.offset - b.offset);
  const out: BlobPart[] = [];
  let coveredEnd = 0;
  for (const part of sorted) {
    const end = part.offset + part.data.byteLength;
    if (end <= coveredEnd) continue;
    const skip = Math.max(0, coveredEnd - part.offset);
    out.push(skip > 0 ? new Uint8Array(part.data, skip) : part.data);
    coveredEnd = end;
  }
  return out;
}
