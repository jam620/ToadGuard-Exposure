import type { AppEnv, Env } from '../../types';

import { Hono } from 'hono';

import { feedHealthKey, type FeedHealth } from '../../collector/feed-health';
import { isCircuitOpen } from '../../collector/circuit-breaker';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';

export const collectorRouter = new Hono<AppEnv>();

collectorRouter.use('*', authMiddleware);

const EXTERNAL_FEEDS: Array<{ name: string; isConfigured: (env: Env) => boolean }> = [
  {
    name: 'telegram',
    isConfigured: (env) => Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_IDS),
  },
  { name: 'hibp', isConfigured: (env) => Boolean(env.HIBP_BASE_URL) },
  { name: 'rss', isConfigured: (env) => Boolean(env.RSS_FEED_URL) },
];

async function readFeedHealth(kv: KVNamespace, source: string): Promise<FeedHealth | null> {
  const raw = await kv.get(feedHealthKey(source));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as FeedHealth;
  } catch {
    return { status: 'error', at: new Date().toISOString(), reason: 'corrupt-health-record' };
  }
}

/**
 * Per-feed collector health. `last: null` means the feed has never completed a
 * run since its record expired (45 days) — e.g. it is not configured.
 */
collectorRouter.get('/health', requireRole('ADMIN', 'ANALYST'), async (c) => {
  const feeds: Record<string, { configured: boolean; last: FeedHealth | null }> = {};

  for (const feed of EXTERNAL_FEEDS) {
    feeds[feed.name] = {
      configured: feed.isConfigured(c.env),
      last: await readFeedHealth(c.env.KV, feed.name),
    };
  }

  return c.json({ circuitOpen: await isCircuitOpen(c.env.KV), feeds });
});
