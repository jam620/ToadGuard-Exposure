import { describe, expect, it } from 'vitest';

import { fakeKv, makeApiEnv, makeToken } from '../../../../tests/helpers';
import { collectorRouter } from '../collector';

function bearer(token: string): RequestInit {
  return { headers: { Authorization: `Bearer ${token}` } };
}

describe('GET /health', () => {
  it('401 without auth', async () => {
    const { env } = await makeApiEnv();
    const res = await collectorRouter.request('/health', {}, env);
    expect(res.status).toBe(401);
  });

  it('403 for VIEWER', async () => {
    const { env } = await makeApiEnv();
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await collectorRouter.request('/health', bearer(viewer), env);
    expect(res.status).toBe(403);
  });

  it('200 for ANALYST, listing every feed as unconfigured with no record', async () => {
    const { env } = await makeApiEnv();
    const analyst = await makeToken({ roles: ['ANALYST'] });

    const res = await collectorRouter.request('/health', bearer(analyst), env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      circuitOpen: false,
      feeds: {
        telegram: { configured: false, last: null },
        hibp: { configured: false, last: null },
        rss: { configured: false, last: null },
      },
    });
  });

  it('reflects configuration and the persisted health records', async () => {
    const telegram = {
      status: 'error',
      at: '2026-12-21T00:00:00Z',
      reason: 'http-status',
      httpStatus: 401,
    };
    const rss = { status: 'ok', at: '2026-12-21T00:05:00Z' };
    const { env } = await makeApiEnv(
      { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_IDS: '["1"]', RSS_FEED_URL: 'http://rss' },
      []
    );
    env.KV = fakeKv({
      'collector:telegram:last': JSON.stringify(telegram),
      'collector:rss:last': JSON.stringify(rss),
    });
    const admin = await makeToken({ roles: ['ADMIN'] });

    const res = await collectorRouter.request('/health', bearer(admin), env);

    expect(await res.json()).toEqual({
      circuitOpen: false,
      feeds: {
        telegram: { configured: true, last: telegram },
        hibp: { configured: false, last: null },
        rss: { configured: true, last: rss },
      },
    });
  });

  it('reports an open circuit breaker and a corrupt health record', async () => {
    const { env } = await makeApiEnv({ RSS_FEED_URL: 'http://rss' });
    env.KV = fakeKv({
      'toadguard:circuit:d1-full': '2026-12-21T00:00:00Z',
      'collector:rss:last': '{not json',
    });
    const admin = await makeToken({ roles: ['ADMIN'] });

    const body = (await (await collectorRouter.request('/health', bearer(admin), env)).json()) as {
      circuitOpen: boolean;
      feeds: { rss: { last: { status: string; reason?: string } } };
    };

    expect(body.circuitOpen).toBe(true);
    expect(body.feeds.rss.last.status).toBe('error');
    expect(body.feeds.rss.last.reason).toBe('corrupt-health-record');
  });
});
