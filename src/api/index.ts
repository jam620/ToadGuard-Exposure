import type { AppEnv, Env } from '../types';

import { Hono } from 'hono';
import { cors } from 'hono/cors';

import { handleCallback, handleLogin, handleLogout, handleMe } from '../auth';
import { runCollector } from '../collector';
import { logStageError, sanitizeErrorMessage } from '../debug-log';
import { authMiddleware } from './middleware/auth';
import { errorHandler } from './middleware/error-handler';
import { rateLimitMiddleware } from './middleware/rate-limit';
import { requireRole } from './middleware/rbac';
import { alertsRouter } from './routes/alerts';
import { collectorRouter } from './routes/collector';
import { dashboardRouter } from './routes/dashboard';
import { configRouter } from './routes/config';
import { enrichRouter } from './routes/enrich';
import { healthRouter } from './routes/health';
import { leaksRouter } from './routes/leaks';
import { leaksViewRouter } from './routes/leaks-view';
import { notificationsRouter } from './routes/notifications';
import { statsRouter } from './routes/stats';
import { usersRouter } from './routes/users';
import { webhooksRouter } from './routes/webhooks';

const app = new Hono<AppEnv>();

// CORS allow-list: only reflect origins explicitly configured via the
// CORS_ALLOWED_ORIGINS var (comma-separated). Unlisted origins get no CORS
// headers, so browsers block cross-origin reads of the API.
app.use(
  '*',
  cors({
    origin: (origin, c) => {
      const allowed = String(c.env?.CORS_ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return allowed.includes(origin) ? origin : null;
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  })
);
app.use('/api/v1/*', rateLimitMiddleware());

app.get('/_health', (c) => c.json({ status: 'ok' }));

// Manual pipeline trigger – ADMIN-only. Useful for staging smoke tests; the
// cron remains the production path.
app.post('/_trigger', authMiddleware, requireRole('ADMIN'), async (c) => {
  try {
    const summary = await runCollector(c.env);
    return c.json({ triggered: true, ...summary });
  } catch (err) {
    logStageError('trigger', 'runCollector', err);

    // Authenticated admins get a sanitized detail so the failure is visible
    // without needing wrangler tail.
    const message = err instanceof Error ? err.message : String(err);
    return c.json(
      {
        type: 'about:blank',
        title: 'Internal Server Error',
        status: 500,
        detail: `${sanitizeErrorMessage(message)}`,
        instance: '/_trigger',
      },
      500
    );
  }
});

app.get('/api/v1/health', (c) => {
  // Rebase the request onto the sub-router's root: forwarding the raw request
  // kept the full /api/v1/health path, which never matched healthRouter's '/'.
  const url = new URL(c.req.url);
  url.pathname = '/';
  return healthRouter.fetch(new Request(url, c.req.raw), c.env);
});

app.get('/auth/login', (c) => handleLogin(c.req.raw, c.env));
app.get('/auth/callback', (c) => handleCallback(c.req.raw, c.env));
app.post('/auth/logout', authMiddleware, (c) => handleLogout(c.env.KV, c.get('jwtPayload')));
app.get('/auth/me', authMiddleware, (c) => {
  const payload = c.get('jwtPayload');
  return handleMe(payload);
});
app.route('/dashboard', dashboardRouter);
app.route('/leaks', leaksViewRouter);
app.route('/api/v1/leaks', leaksRouter);
app.route('/api/v1/stats', statsRouter);
app.route('/api/v1/alerts', alertsRouter);
app.route('/api/v1/enrich', enrichRouter);
app.route('/api/v1/config', configRouter);
app.route('/api/v1/webhooks', webhooksRouter);
app.route('/api/v1/notifications', notificationsRouter);
app.route('/api/v1/collector', collectorRouter);
app.route('/api/v1/users', usersRouter);

app.onError(errorHandler);

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    await runCollector(env);
  },
};
