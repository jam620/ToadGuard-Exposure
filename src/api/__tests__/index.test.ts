import { describe, expect, it } from 'vitest';

import { makeApiEnv, makeToken } from '../../../tests/helpers';
import worker from '../index';

const ALLOWED_ORIGIN = 'http://localhost:5173';

async function makeEnvWithCors(overrides: Record<string, string> = {}) {
  return makeApiEnv({
    CORS_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    COLLECTOR_ENABLED: 'false',
    ...overrides,
  });
}

describe('worker.fetch – unauthenticated surface', () => {
  it('GET /_health is open', async () => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(new Request('http://x/_health'), env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('GET /api/v1/health is open (but checks DB non-fatally)', async () => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(new Request('http://x/api/v1/health'), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; dbLatencyMs: number | null };
    expect(body.status).toBe('ok');
  });
});

describe('CORS allow-list', () => {
  it('reflects allowed origins', async () => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(
      new Request('http://x/_health', { headers: { Origin: ALLOWED_ORIGIN } }),
      env
    );
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
  });

  it('does NOT reflect disallowed origins', async () => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(
      new Request('http://x/_health', { headers: { Origin: 'https://evil.example' } }),
      env
    );
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('handles preflight for allowed origins', async () => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(
      new Request('http://x/api/v1/leaks', {
        method: 'OPTIONS',
        headers: {
          Origin: ALLOWED_ORIGIN,
          'Access-Control-Request-Method': 'GET',
        },
      }),
      env
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
  });
});

describe('POST /_trigger (admin-only pipeline trigger)', () => {
  it('401 without a token', async () => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(new Request('http://x/_trigger', { method: 'POST' }), env);
    expect(res.status).toBe(401);
  });

  it('403 for non-admin roles', async () => {
    const { env } = await makeEnvWithCors();
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await worker.fetch(
      new Request('http://x/_trigger', {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewer}` },
      }),
      env
    );
    expect(res.status).toBe(403);
  });

  it('runs for ADMIN (collector disabled → no-op summary)', async () => {
    const { env } = await makeEnvWithCors();
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await worker.fetch(
      new Request('http://x/_trigger', {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin}` },
      }),
      env
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { triggered: boolean; skipped?: string };
    expect(body.triggered).toBe(true);
    expect(body.skipped).toBe('disabled');
  });
});

describe('POST /auth/logout', () => {
  it('revokes the token server-side and clears the cookie', async () => {
    const { env, kv } = await makeEnvWithCors();
    const token = await makeToken({ jti: 'logout-jti' });
    const res = await worker.fetch(
      new Request('http://x/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );

    expect(res.status).toBe(200);

    // Cookie cleared
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('toadguard_token=');
    expect(setCookie).toContain('Max-Age=0');

    // jti denylisted in KV
    const putMock = (kv as unknown as { put: { mock: { calls: unknown[][] } } }).put;
    const denyCall = putMock.mock.calls.find((args) => String(args[0]).startsWith('jwt:deny:'));
    expect(denyCall?.[0]).toBe('jwt:deny:logout-jti');
  });

  it('401 without a token', async () => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(new Request('http://x/auth/logout', { method: 'POST' }), env);
    expect(res.status).toBe(401);
  });
});

describe('GET /auth/me', () => {
  it('returns the authenticated identity', async () => {
    const { env } = await makeEnvWithCors();
    const token = await makeToken({ sub: 'user-5', email: 'me@test.io', roles: ['ANALYST'] });
    const res = await worker.fetch(
      new Request('http://x/auth/me', { headers: { Authorization: `Bearer ${token}` } }),
      env
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'user-5', email: 'me@test.io', roles: ['ANALYST'] });
  });
});

describe('API data routes are protected', () => {
  it.each([
    '/api/v1/leaks',
    '/api/v1/stats',
    '/api/v1/alerts',
    '/api/v1/users',
    '/api/v1/webhooks',
  ])('GET %s → 401 without token', async (path) => {
    const { env } = await makeEnvWithCors();
    const res = await worker.fetch(new Request(`http://x${path}`), env);
    expect(res.status).toBe(401);
  });

  it('HTML views redirect to /login when unauthenticated', async () => {
    const { env } = await makeEnvWithCors();
    for (const path of ['/dashboard', '/leaks']) {
      const res = await worker.fetch(new Request(`http://x${path}`), env);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/login');
    }
  });
});
