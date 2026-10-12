import { describe, expect, it, vi } from 'vitest';

import { fakeKv, makeApiEnv, makeToken } from '../../../../tests/helpers';
import { notificationsRouter } from '../notifications';

function bearer(token: string): RequestInit {
  return { headers: { Authorization: `Bearer ${token}` } };
}

describe('GET /telegram/health', () => {
  it('401 without auth', async () => {
    const { env } = await makeApiEnv();
    const res = await notificationsRouter.request('/telegram/health', {}, env);
    expect(res.status).toBe(401);
  });

  it('403 for VIEWER', async () => {
    const { env } = await makeApiEnv();
    const viewer = await makeToken({ roles: ['VIEWER'] });
    const res = await notificationsRouter.request('/telegram/health', bearer(viewer), env);
    expect(res.status).toBe(403);
  });

  it('204 when no notification has ever been recorded', async () => {
    const { env } = await makeApiEnv();
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await notificationsRouter.request('/telegram/health', bearer(admin), env);
    expect(res.status).toBe(204);
  });

  it('returns the persisted outcome (ok)', async () => {
    const health = { at: '2026-10-12T00:00:00Z', chats: 2, ok: 2, failed: 0 };
    const { env } = await makeApiEnv();
    env.KV = fakeKv({ 'notif:telegram:last': JSON.stringify(health) });

    const analyst = await makeToken({ roles: ['ANALYST'] });
    const res = await notificationsRouter.request('/telegram/health', bearer(analyst), env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(health);
  });
});

describe('POST /telegram/test', () => {
  it('403 for ANALYST (test is ADMIN-only)', async () => {
    const { env } = await makeApiEnv();
    const analyst = await makeToken({ roles: ['ANALYST'] });
    const res = await notificationsRouter.request(
      '/telegram/test',
      { method: 'POST', ...bearer(analyst) },
      env
    );
    expect(res.status).toBe(403);
  });

  it('503 when Telegram is not configured', async () => {
    const { env } = await makeApiEnv();
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await notificationsRouter.request(
      '/telegram/test',
      { method: 'POST', ...bearer(admin) },
      env
    );

    expect(res.status).toBe(503);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain('not configured');
  });

  it('200 end-to-end when the bot delivers', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    const { env } = await makeApiEnv({
      TELEGRAM_BOT_TOKEN: 'tok',
      TELEGRAM_CHAT_IDS: '["111"]',
    });
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await notificationsRouter.request(
      '/telegram/test',
      { method: 'POST', ...bearer(admin) },
      env
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ chats: 1, ok: 1, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });

  it('502 with a hint when the chat rejects the bot (e.g. 403)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Forbidden', { status: 403 }))
    );

    const { env } = await makeApiEnv({
      TELEGRAM_BOT_TOKEN: 'tok',
      TELEGRAM_CHAT_IDS: '["111"]',
    });
    const admin = await makeToken({ roles: ['ADMIN'] });
    const res = await notificationsRouter.request(
      '/telegram/test',
      { method: 'POST', ...bearer(admin) },
      env
    );

    expect(res.status).toBe(502);
    const body = (await res.json()) as { failed: number; hint: string };
    expect(body.failed).toBe(1);
    expect(body.hint).toContain('403');

    vi.unstubAllGlobals();
  });
});
