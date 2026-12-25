import type { PeerRole } from '@/lib/types';
import {
  getClientIp,
  isSameOrigin,
  noStoreJson,
  normalizeSessionKey,
  ACTIVE_SESSION_TTL_SECONDS,
  rateLimitHeaders
} from '@/lib/server/security';
import { hasRedis, pipeline, put } from '@/lib/server/store';
import { authenticateSignalWithRecords } from '@/lib/server/signalAuth';
import {
  dailyRelayBytesReservation,
  GLOBAL_CAP_ERROR,
  withinGlobalCap
} from '@/lib/server/globalCaps';
import {
  extendSessionTtl,
  purgeRelay,
  receiverKey,
  relayItemKey,
  relayMetaKey,
  sessionKey
} from '@/lib/server/sessionKeys';
import {
  isValidEcdhPublicKeyJwk,
  isValidRelayChunkData,
  RELAY_BATCH_ITEMS,
  RELAY_GET_ITEMS,
  RELAY_MAX_BODY_BYTES,
  relayBatchWithinWindow,
  relaySeqWithinWindow,
  sanitizeRelayIdentity,
  validateFileManifest,
  validateRelayEvent,
  validateResumeOffsets,
  type RelayItem,
  type RelayState
} from '@/lib/relay/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

type RelayAction = 'offer' | 'state' | 'accept' | 'put' | 'put-batch' | 'get' | 'ack' | 'cancel';

type RelayBody = {
  action?: RelayAction;
  code?: string;
  role?: PeerRole;
  token?: string;
  senderPublicKey?: unknown;
  receiverPublicKey?: unknown;
  receiverSecretKnown?: unknown;
  identity?: unknown;
  manifest?: unknown;
  resumeOffsets?: unknown;
  seq?: unknown;
  afterSeq?: unknown;
  ackedSeq?: unknown;
  complete?: unknown;
  item?: unknown;
  items?: unknown;
};

type StoredSession = {
  status?: string;
  shortCode?: string;
  files?: unknown;
};

function publicState(meta: RelayState | null) {
  if (!meta) return null;
  return {
    status: meta.status,
    senderPublicKey: meta.senderPublicKey,
    receiverPublicKey: meta.receiverPublicKey,
    receiverSecretKnown: meta.receiverSecretKnown === true,
    senderIdentity: meta.senderIdentity,
    receiverIdentity: meta.receiverIdentity,
    manifest: meta.manifest,
    resumeOffsets: meta.resumeOffsets,
    ackedSeq: meta.ackedSeq,
    maxSeq: meta.maxSeq
  };
}

function parseMeta(raw: unknown): RelayState | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const meta = JSON.parse(raw) as RelayState;
    if (!meta || typeof meta !== 'object' || !Array.isArray(meta.manifest)) return null;
    return meta;
  } catch {
    return null;
  }
}

function parseRelayItem(rawItem: unknown, seq: number, manifest: RelayState['manifest']): RelayItem | null {
  const raw = rawItem as { kind?: unknown; data?: unknown; event?: unknown } | null;
  if (raw?.kind === 'chunk') {
    if (!isValidRelayChunkData(raw.data)) return null;
    return { seq, kind: 'chunk', data: raw.data };
  }
  if (raw?.kind === 'event') {
    const event = validateRelayEvent(raw.event, manifest);
    if (!event) return null;
    return { seq, kind: 'event', event };
  }
  return null;
}

async function saveMeta(code: string, meta: RelayState): Promise<void> {
  meta.updatedAt = Date.now();
  await put(relayMetaKey(code), JSON.stringify(meta), ACTIVE_SESSION_TTL_SECONDS);
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson({ success: false, error: 'Invalid request origin.' }, { status: 403 });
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
    const raw = await request.text();
    if (raw.length > RELAY_MAX_BODY_BYTES) {
      return noStoreJson({ success: false, error: 'Relay item is too large.' }, { status: 413 });
    }
    let body: RelayBody;
    try {
      body = JSON.parse(raw) as RelayBody;
    } catch {
      return noStoreJson({ success: false, error: 'Invalid request body.' }, { status: 400 });
    }

    const code = normalizeSessionKey(body.code);
    const role = body.role === 'sender' || body.role === 'receiver' ? body.role : null;
    const token = typeof body.token === 'string' ? body.token : '';
    const action = body.action;
    if (!code || !role || !token || !action) {
      return noStoreJson({ success: false, error: 'Invalid relay credentials.' }, { status: 400 });
    }
    // One pipelined Redis round trip for rate limit + auth records + relay
    // meta. This used to be ~5 sequential REST calls before any work, which
    // capped transfer speed far below the network's actual bandwidth.
    // For a receiver 'get', the wanted items are read speculatively in the
    // SAME pipeline: it is a pure read, the values are only returned after
    // authentication and meta checks pass below, and it removes a whole
    // server-to-store round trip from every download batch. (Writes are
    // never speculative: an unauthenticated request must not mutate or
    // delete anything.)
    const getAfterSeq =
      action === 'get' && role === 'receiver'
        ? typeof body.afterSeq === 'number' && Number.isSafeInteger(body.afterSeq)
          ? body.afterSeq
          : -1
        : null;
    const getWanted: number[] =
      getAfterSeq === null
        ? []
        : Array.from({ length: RELAY_GET_ITEMS }, (_, i) => getAfterSeq + 1 + i);
    const rateKey = `pb:rate:relay:${getClientIp(request)}:${Math.floor(Date.now() / 60_000)}`;
    const authCommands: Array<Array<string | number>> = [
      ['INCR', rateKey],
      ['EXPIRE', rateKey, 90],
      ['GET', sessionKey(code)],
      ['GET', receiverKey(code)],
      ['GET', relayMetaKey(code)]
    ];
    if (getWanted.length) {
      authCommands.push(['MGET', ...getWanted.map((seq) => relayItemKey(code, seq))]);
    }
    const [rateCount, , rawSessionValue, rawClaimValue, rawMetaValue, prefetchedItemValues] =
      await pipeline(authCommands);
    if (Number(rateCount) > 1800) {
      return noStoreJson({ success: false, error: 'Relay rate limit exceeded.' }, { status: 429, headers: rateLimitHeaders() });
    }
    const rawSession = typeof rawSessionValue === 'string' ? rawSessionValue : null;
    if (
      !authenticateSignalWithRecords(
        role,
        token,
        rawSession,
        typeof rawClaimValue === 'string' ? rawClaimValue : null
      )
    ) {
      return noStoreJson(
        { success: false, error: 'Transfer code not found', code: 'SESSION_NOT_FOUND' },
        { status: 401 }
      );
    }
    const prefetchedMeta = parseMeta(rawMetaValue);
    if (!rawSession) {
      return noStoreJson(
        { success: false, error: 'Transfer code not found', code: 'SESSION_NOT_FOUND' },
        { status: 404 }
      );
    }
    let session: StoredSession = {};
    try {
      session = JSON.parse(rawSession) as StoredSession;
    } catch {
      return noStoreJson({ success: false, error: 'Corrupt session data' }, { status: 500 });
    }

    if (action === 'state') {
      const meta = prefetchedMeta;
      // Polling doubles as heartbeat: while either device waits (including
      // waiting for the other to come back online) the session must not
      // expire under it. Throttled by meta staleness.
      if (!meta || Date.now() - meta.updatedAt > 60_000) {
        if (meta) await saveMeta(code, meta);
        await extendSessionTtl(code, session);
      }
      return noStoreJson({ success: true, relay: publicState(meta) });
    }

    if (action === 'offer') {
      if (role !== 'sender') {
        return noStoreJson({ success: false, error: 'Only the sender can offer relay.' }, { status: 403 });
      }
      if (!['approved', 'signaling', 'connected', 'transferring'].includes(session.status || '')) {
        return noStoreJson(
          { success: false, error: 'Transfer has not been approved yet.', code: 'NOT_APPROVED' },
          { status: 409 }
        );
      }
      if (!isValidEcdhPublicKeyJwk(body.senderPublicKey)) {
        return noStoreJson({ success: false, error: 'Invalid sender public key.' }, { status: 400 });
      }
      const manifest = validateFileManifest(body.manifest);
      if (!manifest) {
        return noStoreJson({ success: false, error: 'Invalid file manifest.' }, { status: 400 });
      }

      const existing = prefetchedMeta;
      if (existing) {
        const sameKey =
          existing.senderPublicKey.x === body.senderPublicKey.x &&
          existing.senderPublicKey.y === body.senderPublicKey.y;
        if (!sameKey) {
          return noStoreJson(
            { success: false, error: 'Relay already offered with a different key.', code: 'RELAY_CONFLICT' },
            { status: 409 }
          );
        }
        if (existing.status === 'cancelled') {
          // Revive after a disconnect/cancel race, preserving ackedSeq so
          // resume continues exactly where it stopped.
          existing.status = existing.receiverPublicKey ? 'accepted' : 'offered';
          await saveMeta(code, existing);
        }
        await extendSessionTtl(code, session);
        return noStoreJson({ success: true, relay: publicState(existing) });
      }

      const meta: RelayState = {
        status: 'offered',
        senderPublicKey: {
          kty: 'EC',
          crv: 'P-256',
          x: body.senderPublicKey.x,
          y: body.senderPublicKey.y
        },
        senderIdentity: sanitizeRelayIdentity(body.identity),
        manifest,
        resumeOffsets: {},
        ackedSeq: -1,
        maxSeq: -1,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      await saveMeta(code, meta);
      await extendSessionTtl(code, session);
      return noStoreJson({ success: true, relay: publicState(meta) });
    }

    const meta = prefetchedMeta;
    if (!meta) {
      return noStoreJson(
        { success: false, error: 'Relay has not been offered.', code: 'RELAY_NOT_OFFERED' },
        { status: 404 }
      );
    }

    if (action === 'accept') {
      if (role !== 'receiver') {
        return noStoreJson({ success: false, error: 'Only the receiver can accept relay.' }, { status: 403 });
      }
      if (!isValidEcdhPublicKeyJwk(body.receiverPublicKey)) {
        return noStoreJson({ success: false, error: 'Invalid receiver public key.' }, { status: 400 });
      }
      if (meta.status === 'accepted') {
        const sameKey =
          meta.receiverPublicKey?.x === body.receiverPublicKey.x &&
          meta.receiverPublicKey?.y === body.receiverPublicKey.y;
        if (!sameKey) {
          return noStoreJson(
            { success: false, error: 'Relay already accepted with a different key.', code: 'RELAY_CONFLICT' },
            { status: 409 }
          );
        }
        if (typeof body.receiverSecretKnown === 'boolean') {
          meta.receiverSecretKnown = body.receiverSecretKnown;
          await saveMeta(code, meta);
        }
        await extendSessionTtl(code, session);
        return noStoreJson({ success: true, relay: publicState(meta) });
      }
      if (meta.status === 'cancelled' && meta.receiverPublicKey) {
        const sameKey =
          meta.receiverPublicKey.x === body.receiverPublicKey.x &&
          meta.receiverPublicKey.y === body.receiverPublicKey.y;
        if (!sameKey) {
          return noStoreJson(
            { success: false, error: 'Relay already accepted with a different key.', code: 'RELAY_CONFLICT' },
            { status: 409 }
          );
        }
        meta.status = 'accepted';
        meta.receiverSecretKnown = body.receiverSecretKnown === true;
        await saveMeta(code, meta);
        await extendSessionTtl(code, session);
        return noStoreJson({ success: true, relay: publicState(meta) });
      }
      if (meta.status !== 'offered') {
        return noStoreJson(
          { success: false, error: `Relay is ${meta.status}.`, code: 'RELAY_CLOSED' },
          { status: 409 }
        );
      }
      meta.status = 'accepted';
      meta.receiverPublicKey = {
        kty: 'EC',
        crv: 'P-256',
        x: body.receiverPublicKey.x,
        y: body.receiverPublicKey.y
      };
      meta.receiverSecretKnown = body.receiverSecretKnown === true;
      meta.receiverIdentity = sanitizeRelayIdentity(body.identity);
      meta.resumeOffsets = validateResumeOffsets(body.resumeOffsets, meta.manifest);
      await saveMeta(code, meta);
      await extendSessionTtl(code, session);
      return noStoreJson({ success: true, relay: publicState(meta) });
    }

    if (action === 'put' || action === 'put-batch') {
      if (role !== 'sender') {
        return noStoreJson({ success: false, error: 'Only the sender can send relay items.' }, { status: 403 });
      }
      if (meta.status !== 'accepted') {
        return noStoreJson(
          { success: false, error: 'Relay is not accepted yet.', code: 'RELAY_NOT_ACCEPTED', relay: publicState(meta) },
          { status: 409 }
        );
      }
      // Normalise single put and put-batch into one contiguous item list.
      // Items are stored by seq, so batches landing out of order (parallel
      // uploads) are safe: the receiver stops at the first gap. Meta is
      // deliberately NOT rewritten per put (it made parallel batches race
      // on maxSeq and cost a round trip); the receiver maintains
      // ackedSeq/maxSeq when it acknowledges.
      const rawEntries: Array<{ seq?: unknown; item?: unknown }> =
        action === 'put-batch'
          ? Array.isArray(body.items)
            ? (body.items as Array<{ seq?: unknown; item?: unknown }>)
            : []
          : [{ seq: body.seq, item: body.item }];
      if (!rawEntries.length || rawEntries.length > RELAY_BATCH_ITEMS) {
        return noStoreJson({ success: false, error: 'Invalid relay batch.' }, { status: 400 });
      }
      const firstSeq = typeof rawEntries[0].seq === 'number' ? rawEntries[0].seq : NaN;
      if (!relayBatchWithinWindow(firstSeq, rawEntries.length, meta.ackedSeq)) {
        return noStoreJson(
          {
            success: false,
            error: 'Relay item is outside the acknowledgement window.',
            code: 'RELAY_WINDOW',
            relay: publicState(meta)
          },
          { status: 409 }
        );
      }
      const items: RelayItem[] = [];
      for (let index = 0; index < rawEntries.length; index += 1) {
        const seq = firstSeq + index;
        if (rawEntries[index].seq !== seq) {
          return noStoreJson({ success: false, error: 'Relay batch sequences must be contiguous.' }, { status: 400 });
        }
        const item = parseRelayItem(rawEntries[index].item, seq, meta.manifest);
        if (!item) {
          return noStoreJson({ success: false, error: 'Invalid relay item.' }, { status: 400 });
        }
        items.push(item);
      }
      // Global daily relay-byte cap: count only pieces beyond the
      // receiver-acknowledged point so resume retries of already-counted
      // pieces do not burn quota twice. Decoded size is ~3/4 of base64.
      const newBytes = items.reduce(
        (sum, item) =>
          item.kind === 'chunk' && item.seq > meta.ackedSeq
            ? sum + Math.floor((item.data.length * 3) / 4)
            : sum,
        0
      );
      // The daily-cap reservation rides in the same pipeline as the item
      // writes (it used to be a separate round trip before every batch).
      // Increment-first keeps concurrent puts from racing past the cap;
      // if this batch pushed the total over, its items are deleted and
      // the reservation rolled back before answering, so a rejected batch
      // stores nothing and consumes no quota.
      const stale = Date.now() - meta.updatedAt > 60_000;
      const reservation = dailyRelayBytesReservation(newBytes);
      const commands: Array<Array<string | number>> = [];
      if (reservation) {
        commands.push(['INCRBY', reservation.key, reservation.amount]);
        commands.push(['EXPIRE', reservation.key, reservation.ttlSeconds]);
      }
      for (const item of items) {
        commands.push([
          'SET',
          relayItemKey(code, item.seq),
          JSON.stringify(item),
          'EX',
          ACTIVE_SESSION_TTL_SECONDS
        ]);
      }
      // Meta is not rewritten here: with parallel batches and acks, a put
      // rewriting meta from its earlier read could regress ackedSeq.
      const putResults = await pipeline(commands);
      if (reservation && !withinGlobalCap(Number(putResults[0]), reservation.cap)) {
        await pipeline([
          ['DEL', ...items.map((item) => relayItemKey(code, item.seq))],
          ['INCRBY', reservation.key, -reservation.amount]
        ]).catch(() => undefined);
        return noStoreJson(GLOBAL_CAP_ERROR, { status: 503 });
      }
      if (stale) await extendSessionTtl(code, session);
      return noStoreJson({
        success: true,
        ackedSeq: meta.ackedSeq,
        maxSeq: Math.max(meta.maxSeq, firstSeq + items.length - 1)
      });
    }

    if (action === 'get') {
      if (role !== 'receiver') {
        return noStoreJson({ success: false, error: 'Only the receiver can read relay items.' }, { status: 403 });
      }
      const afterSeq = getAfterSeq ?? -1;
      // Acknowledgements: current receivers send them on the dedicated
      // 'ack' action, single-flight, so parallel gets stay pure reads and
      // meta is written by one serialized stream (parallel gets writing
      // meta from stale reads could regress ackedSeq). Older cached
      // clients piggyback ackedSeq on get; keep honouring that here.
      const piggybackAck =
        typeof body.ackedSeq === 'number' && Number.isSafeInteger(body.ackedSeq)
          ? Math.min(body.ackedSeq, afterSeq)
          : -1;
      const commands: Array<Array<string | number>> = [];
      let metaDirty = false;
      if (piggybackAck > meta.ackedSeq) {
        const keys: string[] = [];
        for (let seq = meta.ackedSeq + 1; seq <= piggybackAck; seq += 1) {
          keys.push(relayItemKey(code, seq));
        }
        commands.push(['DEL', ...keys]);
        meta.ackedSeq = piggybackAck;
        metaDirty = true;
      }
      if (body.complete === true && meta.status !== 'complete') {
        meta.status = 'complete';
        metaDirty = true;
      }
      const stale = Date.now() - meta.updatedAt > 60_000;
      if (metaDirty) {
        meta.updatedAt = Date.now();
        commands.push(['SET', relayMetaKey(code), JSON.stringify(meta), 'EX', ACTIVE_SESSION_TTL_SECONDS]);
      }
      if (commands.length) await pipeline(commands);
      if (stale) await extendSessionTtl(code, session);
      // Items were read speculatively with the auth pipeline above; a
      // missing key is simply a gap (sender has not stored that seq yet).
      // maxSeq in meta can lag parallel puts, so it is never trusted here.
      const values = Array.isArray(prefetchedItemValues)
        ? (prefetchedItemValues as Array<string | null>)
        : [];
      const items: RelayItem[] = [];
      for (let index = 0; index < getWanted.length; index += 1) {
        const value = values[index];
        if (!value) break; // gap: sender has not stored this seq yet
        try {
          const item = JSON.parse(value) as RelayItem;
          if (item.seq !== getWanted[index]) break;
          items.push(item);
        } catch {
          break;
        }
      }
      return noStoreJson({ success: true, items, relay: publicState(meta) });
    }

    if (action === 'ack') {
      if (role !== 'receiver') {
        return noStoreJson({ success: false, error: 'Only the receiver can acknowledge relay items.' }, { status: 403 });
      }
      const ackedSeq =
        typeof body.ackedSeq === 'number' && Number.isSafeInteger(body.ackedSeq)
          ? body.ackedSeq
          : NaN;
      // maxSeq in meta can lag parallel puts, so bound by the ack window
      // ahead of the previous ack instead of by maxSeq.
      if (
        !Number.isSafeInteger(ackedSeq) ||
        ackedSeq < -1 ||
        ackedSeq > meta.ackedSeq + RELAY_BATCH_ITEMS * 16
      ) {
        return noStoreJson({ success: false, error: 'Invalid acknowledgement.' }, { status: 400 });
      }
      const commands: Array<Array<string | number>> = [];
      if (ackedSeq > meta.ackedSeq) {
        const keys: string[] = [];
        for (let seq = meta.ackedSeq + 1; seq <= ackedSeq; seq += 1) {
          keys.push(relayItemKey(code, seq));
        }
        commands.push(['DEL', ...keys]);
        meta.ackedSeq = ackedSeq;
      }
      if (ackedSeq > meta.maxSeq) meta.maxSeq = ackedSeq;
      if (body.complete === true) meta.status = 'complete';
      const stale = Date.now() - meta.updatedAt > 60_000;
      meta.updatedAt = Date.now();
      commands.push(['SET', relayMetaKey(code), JSON.stringify(meta), 'EX', ACTIVE_SESSION_TTL_SECONDS]);
      await pipeline(commands);
      if (stale) await extendSessionTtl(code, session);
      return noStoreJson({ success: true, ackedSeq: meta.ackedSeq, status: meta.status });
    }

    if (action === 'cancel') {
      meta.status = 'cancelled';
      await saveMeta(code, meta);
      await purgeRelay(code);
      // Keep a tombstone briefly so the peer polling state sees the cancel
      // instead of a vanished relay it might retry against.
      await saveMeta(code, meta);
      return noStoreJson({ success: true, relay: publicState(meta) });
    }

    return noStoreJson({ success: false, error: 'Unsupported relay action.' }, { status: 400 });
  } catch (err) {
    console.error('Relay request failed:', err instanceof Error ? err.message : err);
    return noStoreJson(
      { success: false, error: 'Relay request failed. Please retry.', code: 'INTERNAL_SERVER_ERROR' },
      { status: 500 }
    );
  }
}
