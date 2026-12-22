import { logStageInfo } from '../debug-log';

export type FeedFailureReason = 'network-error' | 'http-status' | 'fetch-thrown';

export interface FeedFailure {
  reason: FeedFailureReason;
  httpStatus?: number;
  error?: string;
}

export type FeedFailureReporter = (failure: FeedFailure) => void;

export function logFeedFailure(source: string, failure: FeedFailure): void {
  const context: Record<string, number | string> = { reason: failure.reason };
  if (failure.httpStatus !== undefined) context.httpStatus = failure.httpStatus;
  if (failure.error !== undefined) context.error = failure.error;
  logStageInfo('collector.fetch', `${source}-fetch-failed`, context);
}

export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'UnknownError';
}

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 10_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

export function deduplicateByHash<T extends { dedupeKey: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.dedupeKey)) return false;
    seen.add(item.dedupeKey);
    return true;
  });
}

export function buildCollectorJobId(): string {
  return crypto.randomUUID();
}
