import type { FeedFailure } from './collector-utils';

import { logStageError } from '../debug-log';
import { logFeedFailure } from './collector-utils';

export interface FeedHealth {
  status: 'ok' | 'error';
  at: string;
  reason?: string;
  httpStatus?: number;
  error?: string;
}

const HEALTH_TTL_SECONDS = 60 * 60 * 24 * 45;

export function feedHealthKey(source: string): string {
  return `collector:${source}:last`;
}

function readStatus(raw: string | null): FeedHealth['status'] | null {
  if (!raw) return null;
  try {
    const status = (JSON.parse(raw) as Partial<FeedHealth>).status;
    return status === 'ok' || status === 'error' ? status : null;
  } catch {
    return null;
  }
}

export async function recordFeedFailure(
  kv: KVNamespace,
  source: string,
  failure: FeedFailure
): Promise<void> {
  logFeedFailure(source, failure);

  const health: FeedHealth = {
    status: 'error',
    at: new Date().toISOString(),
    reason: failure.reason,
    httpStatus: failure.httpStatus,
    error: failure.error,
  };
  try {
    await kv.put(feedHealthKey(source), JSON.stringify(health), {
      expirationTtl: HEALTH_TTL_SECONDS,
    });
  } catch (err) {
    logStageError('collector.health', 'persist-failure', err, { source });
  }
}

export async function recordFeedSuccess(kv: KVNamespace, source: string): Promise<void> {
  const key = feedHealthKey(source);
  try {
    if (readStatus(await kv.get(key)) === 'ok') return;
    const health: FeedHealth = { status: 'ok', at: new Date().toISOString() };
    await kv.put(key, JSON.stringify(health), { expirationTtl: HEALTH_TTL_SECONDS });
  } catch (err) {
    logStageError('collector.health', 'persist-success', err, { source });
  }
}
