import type { AppEnv } from '../../types';

import { Hono } from 'hono';

import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';
import { sendTelegramTestMessage, TELEGRAM_HEALTH_KEY } from '../../webhooks/telegram';

export const notificationsRouter = new Hono<AppEnv>();

notificationsRouter.use('*', authMiddleware);

/**
 * Last Telegram delivery outcome (from the KV health record). 204 means the
 * notification pipeline has never produced a send attempt — e.g. credentials
 * not configured, or no CRITICAL alerts since the record expired.
 */
notificationsRouter.get('/telegram/health', requireRole('ADMIN', 'ANALYST'), async (c) => {
  const raw = await c.env.KV.get(TELEGRAM_HEALTH_KEY);
  if (!raw) return c.body(null, 204);

  try {
    return c.json(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return c.json({ at: null, corrupt: true }, 200);
  }
});

/**
 * End-to-end Telegram verification: sends a synthetic CRITICAL summary to
 * every configured chat. Use this after (re)setting TELEGRAM_* secrets to
 * confirm the token, chat membership and send permission actually work.
 */
notificationsRouter.post('/telegram/test', requireRole('ADMIN'), async (c) => {
  const result = await sendTelegramTestMessage(c.env);

  if (!result) {
    return c.json(
      {
        type: 'about:blank',
        title: 'Service Unavailable',
        status: 503,
        detail:
          'Telegram not configured: TELEGRAM_BOT_TOKEN missing or TELEGRAM_CHAT_IDS has no valid chat IDs',
      },
      503
    );
  }

  if (result.failed > 0) {
    return c.json(
      {
        ...result,
        hint: 'Some chats failed. 401=bad token, 403=bot not in chat / lacks permission, 429=rate limited. Check wrangler tail for details.',
      },
      502
    );
  }

  return c.json(result, 200);
});
