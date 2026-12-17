'use client';

import type { FileMeta, PeerRole, SignalMessage, SignalType } from '@/lib/types';

export type SessionResponse = {
  success?: boolean;
  code: string;
  shortCode?: string;
  discoveryHash?: string;
  sessionId: string;
  receiverId?: string;
  token: string;
  resumeToken?: string;
  expiresIn: number;
  expiresAt?: string;
  files?: FileMeta[];
  error?: string;
  reasons?: string[];
};

async function postJson<T>(url: string, body: unknown, timeoutMs = 15_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: controller.signal
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      const timeoutErr = new Error(
        `Server request timed out (${Math.ceil(timeoutMs / 1000)}s). Please check your connection and retry.`
      );
      (timeoutErr as Error & { reasons?: string[] }).reasons = [
        'Network latency is high or server response was delayed',
        'Click Retry to re-try the request'
      ];
      throw timeoutErr;
    }
    const netErr = new Error('Unable to connect to server. Please check your internet connection.');
    (netErr as Error & { reasons?: string[] }).reasons = [
      'Server unreachable or offline',
      'Check network adapter or Wi-Fi connection'
    ];
    throw netErr;
  } finally {
    clearTimeout(timer);
  }

  let data: T & { error?: string; reasons?: string[] };
  try {
    data = (await response.json()) as T & { error?: string; reasons?: string[] };
  } catch {
    throw new Error(`Server returned an unreadable response (${response.status}).`);
  }

  if (!response.ok) {
    const errorMsg = data.error || `Request failed with status ${response.status}`;
    const err = new Error(errorMsg);
    if (data.reasons && Array.isArray(data.reasons)) {
      (err as Error & { reasons?: string[] }).reasons = data.reasons;
    }
    throw err;
  }
  return data;
}

export async function createTransferSession(files: FileMeta[] = [], discoveryHash?: string) {
  return postJson<SessionResponse>('/api/session/create', {
    files,
    ...(discoveryHash ? { discoveryHash } : {})
  });
}

export async function joinTransferSession(args: {
  code?: string;
  discoveryHash?: string;
  receiverId?: string;
  resumeToken?: string;
}) {
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await postJson<SessionResponse>('/api/session/join', args);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (lastError.message.toLowerCase().includes('not found') && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError || new Error('Transfer code not found');
}

export async function notifyPairedDevice(pairHash: string, encryptedInvite: string) {
  return postJson<{ success: boolean }>('/api/pair', {
    action: 'notify',
    pairHash,
    encryptedInvite
  });
}

export async function pollPairedInvites(pairHashes: string[]) {
  return postJson<{ success: boolean; invites: { pairHash: string; encryptedInvite: string }[] }>('/api/pair', {
    action: 'poll',
    pairHashes
  });
}

export async function ackPairedInvite(pairHash: string) {
  return postJson<{ success: boolean }>('/api/pair', {
    action: 'ack',
    pairHash
  });
}

export async function releaseTransferSession(args: {
  code: string;
  receiverId?: string;
  resumeToken?: string;
  purge?: boolean;
}) {
  try {
    await postJson<{ success: boolean }>('/api/session/release', args);
  } catch {}
}

export async function sendSignal(
  args: {
    code: string;
    role: PeerRole;
    token: string;
    type: SignalType;
    payload: unknown;
  },
  timeoutMs = 15_000
) {
  return postJson<{ ok: true; id: string; seq: number }>('/api/signal', { action: 'send', ...args }, timeoutMs);
}

export async function pollSignals(args: { code: string; role: PeerRole; token: string; since?: number }) {
  return postJson<{ success: boolean; messages: SignalMessage[]; lastSeq?: number }>('/api/signal', {
    action: 'poll',
    ...args
  });
}

export async function getSessionStatus(args: { code: string; role: PeerRole; token: string }) {
  return postJson<{ success: boolean; code: string; status: string; receiverId?: string; files?: FileMeta[] }>(
    '/api/session/status',
    { action: 'get', ...args }
  );
}

export async function approveSession(args: { code: string; token: string }) {
  return postJson<{ success: boolean; status: string }>(
    '/api/session/status',
    {
      action: 'approve',
      role: 'sender',
      ...args
    },
    30_000
  );
}

export async function declineSession(args: { code: string; role: PeerRole; token: string }) {
  return postJson<{ success: boolean; status: string }>('/api/session/status', {
    action: 'decline',
    ...args
  });
}

export async function updateSessionStatus(args: { code: string; role: PeerRole; token: string; status: string }) {
  return postJson<{ success: boolean; status: string }>('/api/session/status', {
    action: 'update',
    ...args
  });
}

export function startSessionStatusPolling(
  args: { code: string; role: PeerRole; token: string },
  onStatusChange: (status: string, data?: { receiverId?: string; files?: FileMeta[] }) => void,
  intervalMs = 800
) {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const poll = async () => {
    if (!active) return;
    try {
      const res = await getSessionStatus(args);
      if (res.success && res.status) {
        onStatusChange(res.status, { receiverId: res.receiverId, files: res.files });
      }
    } catch {}
    if (active) timer = setTimeout(poll, intervalMs);
  };

  void poll();
  return () => {
    active = false;
    if (timer) clearTimeout(timer);
  };
}

export function startSignalPolling(
  args: { code: string; role: PeerRole; token: string },
  onMessage: (message: SignalMessage) => Promise<void> | void,
  onError: (error: Error) => void
) {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 300;
  let lastSeq = 0;
  let consecutiveErrors = 0;
  const seen = new Set<string>();

  const loop = async () => {
    if (!active) return;
    try {
      const res = await pollSignals({ ...args, since: lastSeq });
      delay = 300;
      consecutiveErrors = 0;
      const messages = [...(res.messages || [])].sort((a, b) => a.seq - b.seq);
      for (const message of messages) {
        if (seen.has(message.id)) continue;
        await onMessage(message);
        seen.add(message.id);
        if (message.seq > lastSeq) lastSeq = message.seq;
        if (seen.size > 500) {
          const first = seen.values().next().value as string | undefined;
          if (first) seen.delete(first);
        }
      }
    } catch (error) {
      consecutiveErrors += 1;
      delay = Math.min(delay * 1.5, 3000);
      if (consecutiveErrors >= 5) {
        onError(error instanceof Error ? error : new Error('Signaling poll failed.'));
      }
    } finally {
      if (active) timer = setTimeout(loop, delay);
    }
  };

  void loop();
  return () => {
    active = false;
    if (timer) clearTimeout(timer);
  };
}

export function startSignalSubscription(
  args: { code: string; role: PeerRole; token: string },
  onMessage: (message: SignalMessage) => Promise<void> | void,
  onError: (error: Error) => void
) {
  let active = true;
  let fallback: (() => void) | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  const seen = new Set<string>();

  const deliver = async (message: SignalMessage) => {
    if (!active || seen.has(message.id)) return;
    await onMessage(message);
    seen.add(message.id);
    if (seen.size > 500) {
      const oldest = seen.values().next().value as string | undefined;
      if (oldest) seen.delete(oldest);
    }
  };

  const startFallback = () => {
    if (!active || fallback) return;
    fallback = startSignalPolling(args, deliver, onError);
  };

  const connect = async () => {
    if (!active) return;
    controller = new AbortController();
    try {
      const response = await fetch('/api/signal/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
        cache: 'no-store',
        signal: controller.signal
      });
      if (!response.ok || !response.body) {
        throw new Error(`Realtime signal stream failed (${response.status}).`);
      }

      fallback?.();
      fallback = undefined;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      while (active) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Realtime signal stream closed.');
        pending += decoder.decode(value, { stream: true });

        let boundary = pending.search(/\r?\n\r?\n/);
        while (boundary !== -1) {
          const frame = pending.slice(0, boundary);
          pending = pending.slice(boundary).replace(/^\r?\n\r?\n/, '');
          const data = frame.split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (data) {
            const message = JSON.parse(data) as SignalMessage;
            if (
              typeof message.id !== 'string' ||
              typeof message.seq !== 'number' ||
              !['offer', 'answer', 'ice', 'parallel-offer', 'parallel-answer', 'parallel-ice', 'relay-request'].includes(message.type)
            ) {
              throw new Error('Realtime signal stream sent an invalid message.');
            }
            await deliver(message);
          }
          boundary = pending.search(/\r?\n\r?\n/);
        }
      }
    } catch (error) {
      if (!active) return;
      console.warn('[Signal] Realtime stream disconnected; using HTTP polling fallback.', error);
      startFallback();
      retryTimer = setTimeout(() => void connect(), 3_000);
    }
  };

  void connect();
  return () => {
    active = false;
    if (retryTimer) clearTimeout(retryTimer);
    controller?.abort();
    fallback?.();
  };
}
