import type { Env, LeakRecord } from '../../../types';

import { describe, expect, it } from 'vitest';

import { makeApiEnv, makeToken, type FakeRouteConfig } from '../../../../tests/helpers';
import { buildLeaksPayload, leaksRouter } from '../leaks';

const leakRow = {
  id: 'rec-1',
  source_id: 'simulated',
  source_name: 'Simulated',
  email: 'victim@corp.io',
  username: null,
  password_hash: null,
  ip_address: null,
  domain: 'corp.io',
  severity: 'HIGH',
  enriched: 0,
  collected_at: '2026-01-01T00:00:00Z',
  tags: '["darkweb"]',
};

function bearer(token: string): RequestInit {
  return { headers: { Authorization: `Bearer ${token}` } };
}

describe('GET / (list leaks)', () => {
  it('401 without auth', async () => {
    const { env } = await makeApiEnv();
    const res = await leaksRouter.request('/', {}, env);
    expect(res.status).toBe(401);
  });

  it('returns a paginated payload for a valid token', async () => {
    const { env } = await makeApiEnv({}, [
      ['FROM leak_records', { first: { total: 2 }, all: { results: [leakRow] } }],
    ]);
    const token = await makeToken({ roles: ['VIEWER'] });
    const res = await leaksRouter.request('/', bearer(token), env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { total: number; page: number; data: unknown[] };
    expect(body.total).toBe(2);
    expect(body.page).toBe(1);
    expect(body.data).toHaveLength(1);
  });

  it('translates query params into filters (severity + pagination)', async () => {
    const { env, calls } = await makeApiEnv({}, [
      ['FROM leak_records', { first: { total: 0 }, all: { results: [] } }],
    ]);
    const token = await makeToken();
    await leaksRouter.request('/?severity=CRITICAL&page=2&pageSize=10', bearer(token), env);

    const listCall = calls.find((c) => c.sql.includes('ORDER BY collected_at DESC'));
    expect(listCall).toBeDefined();
    expect(listCall?.bindings).toContain('CRITICAL');
    expect(listCall?.bindings.slice(-2)).toEqual([10, 10]); // LIMIT pageSize, OFFSET (page-1)*pageSize
  });
});

describe('buildLeaksPayload', () => {
  it('clamps page/pageSize and reports hasNext', async () => {
    const { db } = await makeApiEnv({}, [
      ['FROM leak_records', { first: { total: 30 }, all: { results: [leakRow] } }],
    ]);
    const payload = await buildLeaksPayload(db as Env['DB'], { page: -1, pageSize: 9999 });
    expect(payload.page).toBe(1);
    expect(payload.pageSize).toBe(100);
    expect(payload.hasNext).toBe(true);
  });

  it('combines multiple filters with AND', async () => {
    const { db, calls } = await makeApiEnv({}, [
      ['FROM leak_records', { first: { total: 0 }, all: { results: [] } }],
    ]);
    await buildLeaksPayload(db as Env['DB'], {
      severity: 'HIGH',
      source: 'rss',
      q: '@corp.io',
    });

    const countCall = calls.find((c) => c.sql.includes('COUNT(*)'));
    expect(countCall?.sql).toContain('severity = ?');
    expect(countCall?.sql).toContain('source_id = ?');
    expect(countCall?.sql).toContain('LIKE ?');
    expect(countCall?.sql).toContain(' AND ');
  });
});

describe('GET /:id', () => {
  it('404 for unknown id', async () => {
    const { env } = await makeApiEnv({}, [['FROM leak_records', { first: null }]]);
    const token = await makeToken();
    const res = await leaksRouter.request('/missing', bearer(token), env);
    expect(res.status).toBe(404);
  });

  it('returns the record with its enrichment', async () => {
    const record = {
      id: 'rec-9',
      sourceId: 'rss',
      severity: 'LOW',
      enriched: false,
    } as unknown as LeakRecord;
    const { env } = await makeApiEnv({}, [['FROM leak_records', { first: record }]]);
    const token = await makeToken();
    const res = await leaksRouter.request('/rec-9', bearer(token), env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; enrichment: unknown };
    expect(body.id).toBe('rec-9');
    expect(body).toHaveProperty('enrichment');
  });
});

describe('POST /:id/enrich', () => {
  const routes: Array<[string, FakeRouteConfig]> = [
    ['FROM leak_records', { first: { id: 'rec-1', severity: 'HIGH', ipAddress: '9.9.9.9' } }],
  ];

  it('403 for VIEWER (paid OTX/AbuseIPDB quota is ADMIN/ANALYST only)', async () => {
    const { env } = await makeApiEnv({}, routes);
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await leaksRouter.request(
      '/rec-1/enrich',
      { method: 'POST', ...bearer(viewer) },
      env
    );
    expect(res.status).toBe(403);
  });

  it('runs on-demand enrichment for ADMIN and marks the record enriched', async () => {
    const { env, calls } = await makeApiEnv({}, routes);
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await leaksRouter.request(
      '/rec-1/enrich',
      { method: 'POST', ...bearer(admin) },
      env
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { compositeScore: number; recordId: string };
    expect(body.recordId).toBe('rec-1');
    expect(body.compositeScore).toBeGreaterThanOrEqual(0);
    expect(calls.some((c) => c.sql.includes('INSERT OR REPLACE INTO enrichment_results'))).toBe(
      true
    );
    expect(calls.some((c) => c.sql.includes('SET enriched=1'))).toBe(true);
  });
});
