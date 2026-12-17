import { createCode, createSecret, enforceRateLimit, hashSecret, isSameOrigin, noStoreJson, SESSION_TTL_SECONDS , rateLimitHeaders } from '@/lib/server/security';
import { del, hasRedis, putIfAbsent } from '@/lib/server/store';
import { GLOBAL_CAP_ERROR, reserveDailySession } from '@/lib/server/globalCaps';
import type { FileMeta } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const MAX_FILES = 200;
// Honest scale: receivers without disk streaming hold 128 MB in memory and
// every byte transits the relay, so multi-GB promises were not realistic.
// 2 GB per file / per transfer is the supported ceiling.
export const MAX_SINGLE_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB
export const MAX_TOTAL_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson(
        {
          success: false,
          error: 'Unable to create transfer.',
          code: 'INVALID_ORIGIN',
          reasons: ['Cross-origin request blocked']
        },
        { status: 403 }
      );
    }

    if (!hasRedis()) {
      return noStoreJson(
        {
          success: false,
          error: 'Service is temporarily unavailable. Please try again later.',
          code: 'SERVICE_UNAVAILABLE',
          reasons: ['Please try again in a few minutes.']
        },
        { status: 503 }
      );
    }

    if (!(await enforceRateLimit(request, 'create', 20))) {
      return noStoreJson(
        {
          success: false,
          error: 'Too many creation requests. Please try again shortly.',
          code: 'RATE_LIMITED',
          reasons: ['Rate limit exceeded. Please wait a minute.']
        },
        { status: 429, headers: rateLimitHeaders() }
      );
    }

    const contentLength = Number(request.headers.get('content-length') ?? '0');
    if (contentLength > 100_000) {
      return noStoreJson(
        {
          success: false,
          error: 'Request body is too large.',
          code: 'BODY_TOO_LARGE',
          reasons: ['Maximum metadata payload size is 100KB']
        },
        { status: 413 }
      );
    }

    let files: FileMeta[] = [];
    let discoveryHash = '';
    try {
      const raw = await request.text();
      if (raw.length > 100_000) {
        return noStoreJson(
          {
            success: false,
            error: 'Request body is too large.',
            code: 'BODY_TOO_LARGE',
            reasons: ['Maximum metadata payload size is 100KB']
          },
          { status: 413 }
        );
      }
      if (raw) {
        const parsed = JSON.parse(raw) as { files?: unknown; discoveryHash?: unknown };
        if (parsed.discoveryHash !== undefined && parsed.discoveryHash !== null && parsed.discoveryHash !== '') {
          if (typeof parsed.discoveryHash !== 'string' || !/^[a-f0-9]{64}$/i.test(parsed.discoveryHash.trim())) {
            return noStoreJson(
              {
                success: false,
                error: 'Invalid discovery hash.',
                code: 'INVALID_DISCOVERY_HASH',
                reasons: ['Discovery hash must be a SHA-256 hex digest']
              },
              { status: 400 }
            );
          }
          discoveryHash = parsed.discoveryHash.trim().toLowerCase();
        }
        if (!Array.isArray(parsed.files)) {
          return noStoreJson(
            {
              success: false,
              error: 'Invalid file list format.',
              code: 'INVALID_FILE_LIST',
              reasons: ['Files must be an array']
            },
            { status: 400 }
          );
        }

        if (parsed.files.length === 0) {
          return noStoreJson(
            {
              success: false,
              error: 'Please select at least one file.',
              code: 'EMPTY_FILE_LIST',
              reasons: ['At least 1 file is required to create a transfer session']
            },
            { status: 400 }
          );
        }

        if (parsed.files.length > MAX_FILES) {
          return noStoreJson(
            {
              success: false,
              error: `Maximum ${MAX_FILES} files allowed per transfer session.`,
              code: 'TOO_MANY_FILES',
              reasons: [`Selected ${parsed.files.length} files, but limit is ${MAX_FILES}`]
            },
            { status: 400 }
          );
        }

        const seenIds = new Set<string>();

        for (const item of parsed.files) {
          const f = item as Partial<FileMeta>;
          if (!f || typeof f.name !== 'string' || !f.name.trim()) {
            return noStoreJson(
              {
                success: false,
                error: 'Invalid file metadata: missing name.',
                code: 'INVALID_FILE_NAME',
                reasons: ['File names must be non-empty strings']
              },
              { status: 400 }
            );
          }

          if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 0) {
            return noStoreJson(
              {
                success: false,
                error: `Invalid size for file "${f.name}".`,
                code: 'INVALID_FILE_SIZE',
                reasons: ['File size must be a non-negative integer in bytes']
              },
              { status: 400 }
            );
          }

          if (f.size > MAX_SINGLE_FILE_SIZE) {
            return noStoreJson(
              {
                success: false,
                error: `File "${f.name}" exceeds maximum allowed single file limit (2 GB).`,
                code: 'FILE_TOO_LARGE',
                reasons: ['Maximum supported single file size is 2 GB']
              },
              { status: 400 }
            );
          }

          const fileId = String(f.id || '').trim().slice(0, 80);
          if (!fileId) {
            return noStoreJson(
              {
                success: false,
                error: `Missing identifier for file "${f.name}".`,
                code: 'MISSING_FILE_ID',
                reasons: ['Each file must have a unique identifier']
              },
              { status: 400 }
            );
          }

          if (seenIds.has(fileId)) {
            return noStoreJson(
              {
                success: false,
                error: `Duplicate file identifier detected for "${f.name}".`,
                code: 'DUPLICATE_FILE_ID',
                reasons: ['Each file in the selection must have a distinct identifier']
              },
              { status: 400 }
            );
          }
          seenIds.add(fileId);

          const rawFileSize =
            typeof f.rawFileSize === 'number' &&
            Number.isSafeInteger(f.rawFileSize) &&
            f.rawFileSize >= 0 &&
            f.rawFileSize <= MAX_TOTAL_SIZE
              ? f.rawFileSize
              : f.size;

          // Metadata minimisation: the session record needs only ids and
          // sizes for validation/limits. Real names, types and folder
          // paths are NOT stored server-side here; the receiver learns
          // them from the approved transfer manifest, and the sender
          // already holds them locally.
          files.push({
            id: fileId,
            name: 'file',
            size: f.size,
            rawFileSize,
            isCompressed: f.isCompressed === true,
            type: 'application/octet-stream',
            ...(f.isStreamedZip === true ? { isStreamedZip: true } : {})
          });
        }
      }
    } catch {
      return noStoreJson(
        {
          success: false,
          error: 'Unable to parse request body.',
          code: 'INVALID_JSON',
          reasons: ['Request payload must be valid JSON']
        },
        { status: 400 }
      );
    }

    if (!files.length) {
      return noStoreJson(
        {
          success: false,
          error: 'Please select at least one valid file.',
          code: 'NO_VALID_FILES',
          reasons: ['No valid files were provided in request body']
        },
        { status: 400 }
      );
    }

    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    if (totalBytes > MAX_TOTAL_SIZE) {
      return noStoreJson(
        {
          success: false,
          error: 'Total transfer size exceeds 2 GB limit.',
          code: 'TOTAL_SIZE_EXCEEDED',
          reasons: ['Total size of all files combined cannot exceed 2 GB']
        },
        { status: 400 }
      );
    }

    // Global daily cap (all senders together) so distributed abuse cannot
    // burn the whole service quota. Generic error: no quota details leak.
    if (!(await reserveDailySession())) {
      return noStoreJson(GLOBAL_CAP_ERROR, { status: 503 });
    }

    const ownerToken = createSecret();
    const ownerHash = hashSecret(ownerToken);
    const now = Date.now();
    const expiresAt = new Date(now + SESSION_TTL_SECONDS * 1000).toISOString();

    if (discoveryHash) {
      let shortCode = '';
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const candidate = createCode();
        const reserved = await putIfAbsent(`pb:short:${candidate}`, discoveryHash, SESSION_TTL_SECONDS);
        if (reserved) {
          shortCode = candidate;
          break;
        }
      }

      const sessionData = {
        code: shortCode || discoveryHash,
        shortCode,
        discoveryHash,
        ownerHash,
        files,
        status: 'created',
        createdAt: now,
        expiresAt
      };

      const created = await putIfAbsent(`pb:session:${discoveryHash}`, JSON.stringify(sessionData), SESSION_TTL_SECONDS);
      if (created) {
        return noStoreJson({
          success: true,
          code: shortCode || discoveryHash,
          shortCode,
          discoveryHash,
          sessionId: discoveryHash,
          token: ownerToken,
          expiresIn: SESSION_TTL_SECONDS,
          expiresAt,
          files
        });
      }

      // Never overwrite an existing session: the discovery hash is known to
      // the receiver, so overwriting would let them hijack/reset the
      // sender's session and inherit the old receiver claim and signals.
      if (shortCode) await del(`pb:short:${shortCode}`);
      return noStoreJson(
        {
          success: false,
          error: 'A transfer session already exists for this link.',
          code: 'SESSION_EXISTS',
          reasons: ['Generate a new transfer code and try again']
        },
        { status: 409 }
      );
    }

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const code = createCode();
      const sessionData = {
        code,
        ownerHash,
        files,
        status: 'created',
        createdAt: now,
        expiresAt
      };

      const created = await putIfAbsent(`pb:session:${code}`, JSON.stringify(sessionData), SESSION_TTL_SECONDS);
      if (created) {
        return noStoreJson({
          success: true,
          code,
          sessionId: code,
          token: ownerToken,
          expiresIn: SESSION_TTL_SECONDS,
          expiresAt,
          files
        });
      }
    }

    return noStoreJson(
      {
        success: false,
        error: 'Unable to generate unique transfer code. Please try again.',
        code: 'CODE_COLLISION_ERROR',
        reasons: ['Code allocation collision after multiple attempts']
      },
      { status: 503 }
    );
  } catch (err) {
    console.error('Transfer creation failed unexpectedly:', err instanceof Error ? err.message : err);
    return noStoreJson(
      {
        success: false,
        error: 'Unable to create transfer. Please try again.',
        code: 'INTERNAL_SERVER_ERROR',
        reasons: ['Unexpected server error during session creation']
      },
      { status: 500 }
    );
  }
}

