import type { Alert, Env, Webhook } from '../../types';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeD1, fakeKv } from '../../../tests/helpers';
import { dispatch } from '../dispatcher';

const webhook: Webhook = {
  id: 'wh-1',
  name: 'SIEM',
  targetUrl: 'https://siem.example.com/hook',
  secret: 'secret-value-123',
  format: 'JSON',
  enabled: true,
  minSeverity: 'LOW',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  createdBy: 'user-1',
};

const alert: Alert = {
  id: 'alert-1',
  recordId: 'rec-1',
  ruleId: 'rule-005',
  ruleName: 'Exposed credential hash',
  severity: 'HIGH',
  status: 'OPEN',
  compositeScore: 70,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function makeEnv(webhooks: Webhook[]) {
  const { db, calls } = fakeD1([['FROM webhooks', { all: { results: webhooks } }]]);
  const env = {
    DB: db,
    KV: fakeKv(),
    ENVIRONMENT: 'test',
    HIBP_BASE_URL: '',
    RSS_FEED_URL: '',
    JWT_ALGORITHM: 'RS256',
  } as unknown as Env;
  return { env, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('dispatch', () => {
  it('delivers to eligible webhooks and records the delivery', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { env, calls } = makeEnv([webhook]);

    await dispatch(alert, env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://siem.example.com/hook');
    expect((init.headers as Record<string, string>)['X-ToadGuard-Signature']).toMatch(/^sha256=/);

    expect(calls.some((c) => c.sql.includes('INSERT INTO webhook_deliveries'))).toBe(true);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO webhook_deliveries'));
    expect(insert?.bindings).toContain('wh-1');
    expect(insert?.bindings).toContain('alert-1');
  });

  it('skips webhooks whose minSeverity is above the alert severity', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { env, calls } = makeEnv([{ ...webhook, minSeverity: 'CRITICAL' }]);

    await dispatch(alert, env);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls.some((c) => c.sql.includes('INSERT INTO webhook_deliveries'))).toBe(false);
  });

  it('sends CEF payloads as text/plain when configured', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { env } = makeEnv([{ ...webhook, format: 'CEF' }]);

    await dispatch(alert, env);

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('text/plain');
  });

  it('with persistDelivery=false (webhook test) it never inserts a delivery row', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { env, calls } = makeEnv([webhook]);

    await dispatch(alert, env, { persistDelivery: false });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.sql.includes('INSERT INTO webhook_deliveries'))).toBe(false);
  });

  it('webhookId option queries only that webhook', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { env, calls } = makeEnv([webhook]);

    await dispatch(alert, env, { webhookId: 'wh-1' });

    const select = calls.find((c) => c.sql.includes('FROM webhooks'));
    expect(select?.sql).toContain('AND id=?');
  });
});
