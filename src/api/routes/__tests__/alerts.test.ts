import { describe, expect, it } from 'vitest';

import { makeApiEnv, makeToken, type FakeRouteConfig } from '../../../../tests/helpers';
import { alertsRouter } from '../alerts';

const alertRow = {
  id: 'alert-1',
  record_id: 'rec-1',
  rule_id: 'rule-005',
  rule_name: 'Exposed credential hash',
  severity: 'HIGH',
  status: 'OPEN',
  composite_score: 70,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const routes: Array<[string, FakeRouteConfig]> = [
  // COUNT(*) query runs before the list query; serve the count shape first.
  ['COUNT(*) as total', { first: { total: 1 } }],
  ['FROM alerts', { first: alertRow, all: { results: [alertRow] } }],
];

function bearer(token: string): RequestInit {
  return { headers: { Authorization: `Bearer ${token}` } };
}

describe('GET / (list alerts)', () => {
  it('401 without auth', async () => {
    const { env } = await makeApiEnv({}, routes);
    const res = await alertsRouter.request('/', {}, env);
    expect(res.status).toBe(401);
  });

  it('returns alerts for any authenticated role', async () => {
    const { env } = await makeApiEnv({}, routes);
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await alertsRouter.request('/', bearer(viewer), env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { total: number; data: { id: string }[] };
    expect(body.total).toBe(1);
    expect(body.data[0]?.id).toBe('alert-1');
  });

  it('applies status/severity filters', async () => {
    const { env, calls } = await makeApiEnv({}, routes);
    const token = await makeToken();
    await alertsRouter.request('/?status=OPEN&severity=HIGH', bearer(token), env);

    const countCall = calls.find((c) => c.sql.includes('COUNT(*)'));
    expect(countCall?.sql).toContain('status = ?');
    expect(countCall?.sql).toContain('severity = ?');
    expect(countCall?.bindings.slice(0, 2)).toEqual(['OPEN', 'HIGH']);
  });
});

describe('PATCH /:id', () => {
  it('403 for VIEWER', async () => {
    const { env } = await makeApiEnv({}, routes);
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await alertsRouter.request(
      '/alert-1',
      { method: 'PATCH', ...bearer(viewer), body: JSON.stringify({ status: 'ACKNOWLEDGED' }) },
      env
    );
    expect(res.status).toBe(403);
  });

  it('acknowledges an alert as ANALYST, stamping acknowledged_by', async () => {
    const { env, calls } = await makeApiEnv({}, routes);
    const analyst = await makeToken({ roles: ['ANALYST'], sub: 'analyst-1' });
    const res = await alertsRouter.request(
      '/alert-1',
      {
        method: 'PATCH',
        ...bearer(analyst),
        body: JSON.stringify({ status: 'ACKNOWLEDGED', notes: 'reviewed' }),
      },
      env
    );

    expect(res.status).toBe(200);
    const update = calls.find((c) => c.sql.includes('UPDATE alerts SET status'));
    expect(update).toBeDefined();
    expect(update?.bindings[0]).toBe('ACKNOWLEDGED');
    expect(update?.bindings[1]).toBe('analyst-1');
  });

  it('400 on invalid payload', async () => {
    const { env } = await makeApiEnv({}, routes);
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await alertsRouter.request(
      '/alert-1',
      { method: 'PATCH', ...bearer(admin), body: JSON.stringify({ status: 'NOT_A_STATUS' }) },
      env
    );
    expect(res.status).toBe(400);
  });
});
