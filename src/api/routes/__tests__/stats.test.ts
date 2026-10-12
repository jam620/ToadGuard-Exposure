import { describe, expect, it, vi } from 'vitest';

import { makeApiEnv, makeToken, type FakeRouteConfig } from '../../../../tests/helpers';
import { buildStatsPayload, statsRouter } from '../stats';

const routes: Array<[string, FakeRouteConfig]> = [
  [
    'FROM leak_records',
    { first: { count: 7 }, all: { results: [{ severity: 'HIGH', count: 4 }] } },
  ],
  ['FROM alerts', { first: { count: 3 }, all: { results: [{ status: 'OPEN', count: 2 }] } }],
  ['FROM webhooks', { first: { count: 2 } }],
  ['FROM webhook_deliveries', { first: { total: 4, successful: 3 } }],
  ['FROM users', { first: { count: 5 } }],
  [
    'FROM collector_jobs',
    {
      first: {
        source: 'rss',
        started_at: '2026-01-01T00:00:00Z',
        finished_at: '2026-01-01T00:01:00Z',
        records_fetched: 9,
        records_inserted: 8,
      },
    },
  ],
];

describe('GET / (stats)', () => {
  it('401 without auth', async () => {
    const { env } = await makeApiEnv({}, routes);
    const res = await statsRouter.request('/', {}, env);
    expect(res.status).toBe(401);
  });

  it('returns the aggregated payload (no longer public)', async () => {
    const { env } = await makeApiEnv({}, routes);
    const token = await makeToken({ roles: ['VIEWER'] });
    const res = await statsRouter.request(
      '/',
      { headers: { Authorization: `Bearer ${token}` } },
      env
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      leakRecords: { total: number; bySeverity: Record<string, number> };
      alerts: { total: number; byStatus: Record<string, number> };
      webhooks: { deliveries: { successRate: number | null } };
      collector: { lastJob: { source: string } | null };
    };

    expect(body.leakRecords.total).toBe(7);
    expect(body.leakRecords.bySeverity['HIGH']).toBe(4);
    expect(body.alerts.total).toBe(3);
    expect(body.alerts.byStatus['OPEN']).toBe(2);
    expect(body.webhooks.deliveries.successRate).toBe(75);
    expect(body.collector.lastJob?.source).toBe('rss');
  });

  it('responds 503 with a hint when the schema is missing', async () => {
    const { env, db } = await makeApiEnv({}, routes);
    (db as unknown as { prepare: ReturnType<typeof vi.fn> }).prepare.mockImplementation(() => {
      throw new Error('no such table: leak_records');
    });

    const token = await makeToken();
    const res = await statsRouter.request(
      '/',
      { headers: { Authorization: `Bearer ${token}` } },
      env
    );

    expect(res.status).toBe(503);
    const body = (await res.json()) as { hint: string };
    expect(body.hint).toContain('migrations');
  });
});

describe('buildStatsPayload', () => {
  it('handles an empty database', async () => {
    const { db } = await makeApiEnv({});
    const payload = await buildStatsPayload(db, 'test');

    expect(payload.leakRecords.total).toBe(0);
    expect(payload.alerts.total).toBe(0);
    expect(payload.webhooks.deliveries.successRate).toBeNull();
    expect(payload.collector.lastJob).toBeNull();
  });
});
