export const FRAME_MAGIC_0 = 0x53; // 'S'
export const FRAME_MAGIC_1 = 0x42; // 'B'
export const FRAME_HEADER_SIZE = 56;
export const FLAG_COMPRESSED = 1 << 0;
export const FLAG_ENCRYPTED = 1 << 1;

export type ChunkFrameHeader = {
  flags: number;
  isCompressed: boolean;
  isEncrypted: boolean;
  streamId: number;
  fileIndex: number;
  rawOffset: number;
  rawLength: number;
  payloadLength: number;
  sha256: Uint8Array;
};

export function isChunkFrame(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < FRAME_HEADER_SIZE) return false;
  const view = new Uint8Array(buffer, 0, 2);
  return view[0] === FRAME_MAGIC_0 && view[1] === FRAME_MAGIC_1;
}

export function packChunkFrame(args: {
  isCompressed: boolean;
  isEncrypted: boolean;
  streamId: number;
  fileIndex: number;
  rawOffset: number;
  rawLength: number;
  sha256: Uint8Array;
  payload: Uint8Array;
}): ArrayBuffer {
  const { isCompressed, isEncrypted, streamId, fileIndex, rawOffset, rawLength, sha256, payload } = args;
  if (sha256.byteLength !== 32) {
    throw new Error('Chunk SHA-256 digest must be 32 bytes.');
  }
  const buffer = new ArrayBuffer(FRAME_HEADER_SIZE + payload.byteLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  bytes[0] = FRAME_MAGIC_0;
  bytes[1] = FRAME_MAGIC_1;
  bytes[2] = (isCompressed ? FLAG_COMPRESSED : 0) | (isEncrypted ? FLAG_ENCRYPTED : 0);
  bytes[3] = streamId & 0xff;
  view.setUint16(4, fileIndex & 0xffff, false);
  view.setFloat64(6, rawOffset, false);
  view.setUint32(14, rawLength >>> 0, false);
  view.setUint32(18, payload.byteLength >>> 0, false);
  bytes.set(sha256, 22);
  bytes[54] = 0;
  bytes[55] = 0;
  bytes.set(payload, FRAME_HEADER_SIZE);

  return buffer;
}

export function unpackChunkFrame(buffer: ArrayBuffer): { header: ChunkFrameHeader; payload: Uint8Array } {
  if (buffer.byteLength < FRAME_HEADER_SIZE) {
    throw new Error('Chunk frame is smaller than header size.');
  }
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== FRAME_MAGIC_0 || bytes[1] !== FRAME_MAGIC_1) {
    throw new Error('Invalid chunk frame magic bytes.');
  }
  const view = new DataView(buffer);
  const flags = bytes[2];
  const streamId = bytes[3];
  const fileIndex = view.getUint16(4, false);
  const rawOffset = view.getFloat64(6, false);
  const rawLength = view.getUint32(14, false);
  const payloadLength = view.getUint32(18, false);
  if (FRAME_HEADER_SIZE + payloadLength !== buffer.byteLength) {
    throw new Error('Chunk frame payload length mismatch.');
  }
  const sha256 = bytes.slice(22, 54);
  const payload = bytes.slice(FRAME_HEADER_SIZE);

  return {
    header: {
      flags,
      isCompressed: (flags & FLAG_COMPRESSED) !== 0,
      isEncrypted: (flags & FLAG_ENCRYPTED) !== 0,
      streamId,
      fileIndex,
      rawOffset,
      rawLength,
      payloadLength,
      sha256
    },
    payload
  };
}

export async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  const ab = new ArrayBuffer(input.byteLength);
  new Uint8Array(ab).set(input);
  await writer.write(ab);
  await writer.close();
  return new Uint8Array(await readPromise);
}

export async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const readPromise = new Response(ds.readable).arrayBuffer();
  const writer = ds.writable.getWriter();
  const ab = new ArrayBuffer(input.byteLength);
  new Uint8Array(ab).set(input);
  await writer.write(ab);
  await writer.close();
  return new Uint8Array(await readPromise);
}
