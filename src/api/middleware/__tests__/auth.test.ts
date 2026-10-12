import type { AppEnv } from '../../../types';

import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { fakeKv, makeApiEnv, makeToken } from '../../../../tests/helpers';
import { TOKEN_COOKIE, authMiddleware } from '../auth';

function probeApp() {
  const app = new Hono<AppEnv>();
  app.use('*', authMiddleware);
  app.get('/', (c) => c.json(c.get('jwtPayload')));
  return app;
}

const call = (
  app: ReturnType<typeof probeApp>,
  path: string,
  init: RequestInit,
  env: AppEnv['Bindings']
) => app.request(path, init, env);

describe('authMiddleware', () => {
  it('401 without Authorization header', async () => {
    const { env } = await makeApiEnv();
    const res = await call(probeApp(), '/', { method: 'GET' }, env);
    expect(res.status).toBe(401);
  });

  it('401 with malformed Authorization header', async () => {
    const { env } = await makeApiEnv();
    const res = await call(probeApp(), '/', { headers: { Authorization: 'Basic abc' } }, env);
    expect(res.status).toBe(401);
  });

  it('401 with an invalid token', async () => {
    const { env } = await makeApiEnv();
    const res = await call(
      probeApp(),
      '/',
      { headers: { Authorization: 'Bearer not.a.jwt' } },
      env
    );
    expect(res.status).toBe(401);
  });

  it('401 when JWT_PUBLIC_KEY is not configured', async () => {
    const { env } = await makeApiEnv({ JWT_PUBLIC_KEY: undefined });
    const token = await makeToken();
    const res = await call(probeApp(), '/', { headers: { Authorization: `Bearer ${token}` } }, env);
    expect(res.status).toBe(401);
  });

  it('accepts a valid Bearer token and exposes the payload', async () => {
    const { env } = await makeApiEnv();
    const token = await makeToken({ sub: 'user-9', roles: ['ANALYST'] });
    const res = await call(probeApp(), '/', { headers: { Authorization: `Bearer ${token}` } }, env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { sub: string; roles: string[] };
    expect(body.sub).toBe('user-9');
    expect(body.roles).toEqual(['ANALYST']);
  });

  it('falls back to the session cookie for browser navigation', async () => {
    const { env } = await makeApiEnv();
    const token = await makeToken({ sub: 'user-7' });
    const res = await call(
      probeApp(),
      '/',
      { headers: { Cookie: `${TOKEN_COOKIE}=${token}` } },
      env
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { sub: string };
    expect(body.sub).toBe('user-7');
  });

  it('401 when the jti is on the logout denylist', async () => {
    const { env } = await makeApiEnv();
    const token = await makeToken({ jti: 'revoked-jti' });
    // Simulate a previous logout writing the denylist entry.
    env.KV = fakeKv({ 'jwt:deny:revoked-jti': '1' });

    const res = await call(probeApp(), '/', { headers: { Authorization: `Bearer ${token}` } }, env);
    expect(res.status).toBe(401);
  });
});
