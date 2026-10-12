import type { AppEnv, Role } from '../../../types';

import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { makeApiEnv, makeToken } from '../../../../tests/helpers';
import { authMiddleware } from '../auth';
import { requireRole } from '../rbac';

function probeApp() {
  const app = new Hono<AppEnv>();
  app.use('*', authMiddleware);
  app.get('/admin-only', requireRole('ADMIN'), (c) => c.json({ ok: true }));
  app.get('/staff', requireRole('ADMIN', 'ANALYST'), (c) => c.json({ ok: true }));
  app.get('/open', requireRole('ADMIN', 'ANALYST', 'VIEWER'), (c) => c.json({ ok: true }));
  return app;
}

describe('requireRole middleware', () => {
  it('401 when not authenticated (role check never reached)', async () => {
    const { env } = await makeApiEnv();
    const res = await probeApp().request('/admin-only', {}, env);
    expect(res.status).toBe(401);
  });

  it('403 for a role outside the allowed set', async () => {
    const { env } = await makeApiEnv();
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await probeApp().request(
      '/admin-only',
      { headers: { Authorization: `Bearer ${viewer}` } },
      env
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain('ADMIN');
  });

  it('allows any of the listed roles', async () => {
    const { env } = await makeApiEnv();
    const roleSets: Role[][] = [['ADMIN'], ['ANALYST'], ['ADMIN', 'ANALYST']];
    for (const roles of roleSets) {
      const token = await makeToken({ roles });
      const res = await probeApp().request(
        '/staff',
        { headers: { Authorization: `Bearer ${token}` } },
        env
      );
      expect(res.status).toBe(200);
    }
  });

  it('lets VIEWER through routes that explicitly include it', async () => {
    const { env } = await makeApiEnv();
    const token = await makeToken({ roles: ['VIEWER'] });
    const res = await probeApp().request(
      '/open',
      { headers: { Authorization: `Bearer ${token}` } },
      env
    );
    expect(res.status).toBe(200);
  });
});
