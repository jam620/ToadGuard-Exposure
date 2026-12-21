import type { Env } from '../../types';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeKv } from '../../../tests/helpers';
import { runCollector } from '../index';

function makeCappedDb(): Env['DB'] {
  const stmt = {
    bind: () => stmt,
    first: async () => ({ count: 2000 }),
    all: async () => ({ results: [] }),
    run: async () => ({ meta: { changes: 1 } }),
  };
  return { prepare: vi.fn(() => stmt), batch: vi.fn(async () => []) } as unknown as Env['DB'];
}

function makeEnv(kv: KVNamespace, overrides: Partial<Env> = {}): Env {
  return {
    DB: makeCappedDb(),
    KV: kv,
    ENVIRONMENT: 'staging',
    HIBP_BASE_URL: '',
    RSS_FEED_URL: '',
    JWT_ALGORITHM: 'RS256',
    ...overrides,
  };
}

const RSS_KEY = 'collector:rss:last';

async function readHealth(kv: KVNamespace, key = RSS_KEY): Promise<Record<string, unknown>> {
  return JSON.parse((await kv.get(key)) ?? 'null') as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('collector feed health (KV)', () => {
  it('persists an error record with the HTTP status when the feed rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 401 }))
    );
    const kv = fakeKv();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await runCollector(makeEnv(kv, { RSS_FEED_URL: 'http://rss' }));

    const health = await readHealth(kv);
    expect(health.status).toBe('error');
    expect(health.reason).toBe('http-status');
    expect(health.httpStatus).toBe(401);
    expect(typeof health.at).toBe('string');
    expect(logSpy.mock.calls.some((c) => String(c[0]).includes('op=rss-fetch-failed'))).toBe(true);
  });

  it('persists a network-error record when fetch throws', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      })
    );
    const kv = fakeKv();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await runCollector(makeEnv(kv, { RSS_FEED_URL: 'http://rss' }));

    expect(await readHealth(kv)).toMatchObject({ status: 'error', reason: 'network-error' });
  });

  it('persists fetch-thrown when the feed itself throws after a successful fetch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>not json</html>', { status: 200 }))
    );
    const kv = fakeKv();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(
      runCollector(makeEnv(kv, { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_IDS: '["1"]' }))
    ).resolves.toEqual({ recordsProcessed: 0, alertsCreated: 0 });

    expect(await readHealth(kv, 'collector:telegram:last')).toMatchObject({
      status: 'error',
      reason: 'fetch-thrown',
    });
  });

  it('persists ok and does not rewrite it on the next healthy run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<rss></rss>', { status: 200 }))
    );
    const kv = fakeKv();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = makeEnv(kv, { RSS_FEED_URL: 'http://rss' });

    await runCollector(env);
    await runCollector(env);

    expect(await readHealth(kv)).toMatchObject({ status: 'ok' });
    const puts = vi.mocked(kv.put).mock.calls.map(([key]: [string, ...unknown[]]) => key);
    expect(puts.filter((key) => key === RSS_KEY)).toHaveLength(1);
  });

  it('replaces a previous error with ok once the feed recovers', async () => {
    const kv = fakeKv({
      [RSS_KEY]: JSON.stringify({
        status: 'error',
        at: '2026-01-01T00:00:00Z',
        reason: 'http-status',
        httpStatus: 500,
      }),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<rss></rss>', { status: 200 }))
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await runCollector(makeEnv(kv, { RSS_FEED_URL: 'http://rss' }));

    expect(await readHealth(kv)).toMatchObject({ status: 'ok' });
    expect(await readHealth(kv)).not.toHaveProperty('httpStatus');
  });

  it('records telegram per feed and never stores the bot token or chat ids', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 }))
    );
    const kv = fakeKv();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await runCollector(
      makeEnv(kv, {
        TELEGRAM_BOT_TOKEN: 'secret-token',
        TELEGRAM_CHAT_IDS: '["-100999"]',
      })
    );

    const raw = (await kv.get('collector:telegram:last')) ?? '';
    expect(raw).not.toContain('secret-token');
    expect(raw).not.toContain('100999');
    expect(JSON.parse(raw)).toMatchObject({ status: 'error', httpStatus: 403 });
  });

  it('keeps running when the KV write fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 500 }))
    );
    const kv = {
      get: vi.fn(async () => null),
      put: vi.fn(async () => {
        throw new Error('KV unavailable');
      }),
    } as unknown as KVNamespace;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(runCollector(makeEnv(kv, { RSS_FEED_URL: 'http://rss' }))).resolves.toEqual({
      recordsProcessed: 0,
      alertsCreated: 0,
    });

    expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('op=persist-failure'))).toBe(true);
  });
});
