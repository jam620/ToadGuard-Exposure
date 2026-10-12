import type { Webhook } from '../../../types';

import { describe, expect, it, vi } from 'vitest';

import { makeApiEnv, makeToken, type FakeRouteConfig } from '../../../../tests/helpers';
import { webhooksRouter } from '../webhooks';

const webhookRow = {
  id: 'wh-1',
  name: 'SIEM',
  target_url: 'https://siem.example.com/hook',
  secret: 'super-secret-value',
  format: 'JSON',
  enabled: 1,
  min_severity: 'LOW',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  created_by: 'user-1',
} as unknown as Webhook;

const routes: Array<[string, FakeRouteConfig]> = [
  ['FROM webhooks', { first: webhookRow, all: { results: [webhookRow] } }],
];

function bearer(token: string): RequestInit {
  return { headers: { Authorization: `Bearer ${token}` } };
}

describe('GET / (list webhooks)', () => {
  it('401 without auth', async () => {
    const { env } = await makeApiEnv({}, routes);
    const res = await webhooksRouter.request('/', {}, env);
    expect(res.status).toBe(401);
  });

  it('403 for VIEWER (read is ADMIN/ANALYST)', async () => {
    const { env } = await makeApiEnv({}, routes);
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await webhooksRouter.request('/', bearer(viewer), env);
    expect(res.status).toBe(403);
  });

  it('lists webhooks for ANALYST', async () => {
    const { env } = await makeApiEnv({}, routes);
    const analyst = await makeToken({ roles: ['ANALYST'] });
    const res = await webhooksRouter.request('/', bearer(analyst), env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { total: number };
    expect(body.total).toBe(1);
  });
});

describe('POST / (create webhook)', () => {
  it('403 for ANALYST (creation is ADMIN-only)', async () => {
    const { env } = await makeApiEnv({}, routes);
    const analyst = await makeToken({ roles: ['ANALYST'] });
    const res = await webhooksRouter.request(
      '/',
      {
        method: 'POST',
        ...bearer(analyst),
        body: JSON.stringify({ name: 'x', targetUrl: 'https://a.b/c', secret: 'longenough' }),
      },
      env
    );
    expect(res.status).toBe(403);
  });

  it('400 on invalid payload', async () => {
    const { env } = await makeApiEnv({}, routes);
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await webhooksRouter.request(
      '/',
      { method: 'POST', ...bearer(admin), body: JSON.stringify({ name: '' }) },
      env
    );
    expect(res.status).toBe(400);
  });

  it('creates a webhook as ADMIN', async () => {
    const { env, calls } = await makeApiEnv({}, routes);
    const admin = await makeToken({ roles: ['ADMIN'], sub: 'admin-1' });
    const res = await webhooksRouter.request(
      '/',
      {
        method: 'POST',
        ...bearer(admin),
        body: JSON.stringify({
          name: 'Splunk',
          targetUrl: 'https://splunk.example.com/hook',
          secret: 'long-enough-secret',
          format: 'CEF',
        }),
      },
      env
    );

    expect(res.status).toBe(201);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO webhooks'));
    expect(insert).toBeDefined();
    expect(insert?.bindings).toContain('Splunk');
    expect(insert?.bindings).toContain('admin-1');
  });
});

describe('POST /:id/test', () => {
  it('403 for ANALYST (test is ADMIN-only)', async () => {
    const { env } = await makeApiEnv({}, routes);
    const analyst = await makeToken({ roles: ['ANALYST'] });
    const res = await webhooksRouter.request(
      '/wh-1/test',
      { method: 'POST', ...bearer(analyst) },
      env
    );
    expect(res.status).toBe(403);
  });

  it('delivers only to the selected webhook and skips the deliveries insert', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const { env, calls } = await makeApiEnv({}, routes);
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await webhooksRouter.request(
      '/wh-1/test',
      { method: 'POST', ...bearer(admin) },
      env
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { dispatched: boolean };
    expect(body.dispatched).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const testSelect = calls.find((c) => c.sql.includes('WHERE id=?'));
    expect(testSelect).toBeDefined();

    // persistDelivery=false: the synthetic alert must NOT hit webhook_deliveries (FK)
    expect(calls.some((c) => c.sql.includes('webhook_deliveries'))).toBe(false);

    vi.unstubAllGlobals();
  });
});

describe('GET /:id/deliveries', () => {
  it('returns delivery history for ANALYST', async () => {
    const delivery = { id: 'd1', webhook_id: 'wh-1', alert_id: 'a1', success: 1 };
    const { env } = await makeApiEnv({}, [
      ['FROM webhook_deliveries', { all: { results: [delivery] } }],
    ]);
    const analyst = await makeToken({ roles: ['ANALYST'] });
    const res = await webhooksRouter.request('/wh-1/deliveries', bearer(analyst), env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { total: number };
    expect(body.total).toBe(1);
  });
});
