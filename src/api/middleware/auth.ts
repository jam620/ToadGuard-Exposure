import type { AppEnv, JwtPayload } from '../../types';
import type { Context, Next } from 'hono';

import { getCookie } from 'hono/cookie';

import { verifyJwt } from '../../auth/jwt';

export const TOKEN_COOKIE = 'toadguard_token';

/** Extract the JWT from the Authorization header (Bearer) or the session cookie. */
function extractToken(c: Context<AppEnv>): string | undefined {
  const authHeader = c.req.header('Authorization');
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7);
  return getCookie(c, TOKEN_COOKIE);
}

async function getPublicKey(c: Context<AppEnv>): Promise<string | null> {
  const publicKey = c.env.JWT_PUBLIC_KEY;
  if (!publicKey) return null;
  return publicKey;
}

/**
 * Verify a JWT and check it hasn't been revoked server-side (logout denylist).
 * Returns the payload or null when invalid/expired/revoked/misconfigured.
 */
export async function authenticate(c: Context<AppEnv>): Promise<JwtPayload | null> {
  const token = extractToken(c);
  if (!token) return null;

  const publicKey = await getPublicKey(c);
  if (!publicKey) return null;

  let payload: JwtPayload;
  try {
    payload = await verifyJwt(token, publicKey);
  } catch {
    return null;
  }

  // Server-side revocation: /auth/logout adds jti to a KV denylist until expiry.
  const revoked = await c.env.KV.get(`jwt:deny:${payload.jti}`);
  if (revoked) return null;

  return payload;
}

/** API middleware: 401 JSON when unauthenticated, otherwise sets jwtPayload. */
export async function authMiddleware(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  const payload = await authenticate(c);
  if (!payload) {
    return c.json(
      {
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        detail: 'Missing or invalid token',
      },
      401
    );
  }

  c.set('jwtPayload', payload);
  await next();
}

/**
 * HTML-page middleware: redirects to /login instead of returning 401 JSON,
 * so browser navigation to /dashboard or /leaks lands on the login page.
 */
export async function pageAuthMiddleware(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  const payload = await authenticate(c);
  if (!payload) {
    return c.redirect('/login', 302);
  }

  c.set('jwtPayload', payload);
  await next();
}
