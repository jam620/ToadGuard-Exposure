import { afterEach, describe, expect, it, vi } from 'vitest';

import { retryFetch } from '../retry';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('retryFetch', () => {
  it('returns immediately on first-try success', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await retryFetch('https://target', { method: 'POST' }, 5);

    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.attempts).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry on 4xx client errors', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await retryFetch('https://target', { method: 'POST' }, 5);

    expect(result.success).toBe(false);
    expect(result.statusCode).toBe(404);
    expect(result.attempts).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries on 5xx with bounded backoff and succeeds', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    const promise = retryFetch('https://target', { method: 'POST' }, 5);
    await vi.advanceTimersByTimeAsync(10_000); // first backoff = 1s
    const result = await promise;

    expect(result.success).toBe(true);
    expect(result.attempts).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after maxAttempts and reports the last error', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response('down', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const promise = retryFetch('https://target', { method: 'POST' }, 3);
    await vi.advanceTimersByTimeAsync(60_000); // 1s + 5s + 15s worst case
    const result = await promise;

    expect(result.success).toBe(false);
    expect(result.attempts).toBe(3);
    expect(result.errorMessage).toBe('HTTP 503');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries network errors (fetch rejection)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    const promise = retryFetch('https://target', { method: 'POST' }, 2);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await promise;

    expect(result.success).toBe(true);
    expect(result.attempts).toBe(2);
  });

  it('total worst-case wait stays bounded (no 65-min cron stall)', async () => {
    // Sum of DELAYS_MS for 5 attempts must be ~minutes, not tens of minutes.
    const { DELAYS_MS } = (await import('../retry')) as { DELAYS_MS?: number[] };
    if (DELAYS_MS) {
      const total = DELAYS_MS.reduce((a, b) => a + b, 0);
      expect(total).toBeLessThan(3 * 60 * 1000);
    }
  });
});
