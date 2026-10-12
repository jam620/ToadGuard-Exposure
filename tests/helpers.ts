import type { Env, JwtPayload } from '../src/types';

import { signJwt } from '../src/auth/jwt';
import { vi } from 'vitest';

// ─── Fake KV ──────────────────────────────────────────────────────────────────

export function fakeKv(entries: Record<string, string> = {}): KVNamespace {
  const map = new Map(Object.entries(entries));
  return {
    get: vi.fn(async (key: string) => map.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      map.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      map.delete(key);
    }),
  } as unknown as KVNamespace;
}

// ─── Fake D1 ──────────────────────────────────────────────────────────────────

export interface FakeRouteConfig {
  /** Result for `.first<T>()`. Defaults to null. */
  first?: unknown;
  /** Result for `.all<T>()`. Defaults to `{ results: [] }`. */
  all?: { results: unknown[] };
  /** `meta.changes` for `.run()`. Defaults to 1. */
  changes?: number;
}

export interface FakeD1 {
  db: D1Database;
  calls: { sql: string; bindings: unknown[] }[];
}

export function fakeD1(routes: Array<[string, FakeRouteConfig]> = []): FakeD1 {
  const calls: FakeD1['calls'] = [];

  const makeStmt = (sql: string) => {
    const cfg = routes.find(([needle]) => sql.includes(needle))?.[1] ?? {};
    const bindings: unknown[] = [];
    const stmt = {
      bind: (...args: unknown[]) => {
        bindings.push(...args);
        return stmt;
      },
      first: async () => cfg.first ?? null,
      all: async () => cfg.all ?? { results: [] },
      run: async () => ({ meta: { changes: cfg.changes ?? 1 } }),
    };
    calls.push({ sql, bindings });
    return stmt as unknown as D1PreparedStatement;
  };

  const db = {
    prepare: vi.fn(makeStmt),
    batch: vi.fn(async (stmts: unknown[]) => stmts.map(() => ({ meta: { changes: 1 } }))),
  } as unknown as D1Database;

  return { db, calls };
}

// ─── RSA test keys + JWTs ─────────────────────────────────────────────────────

let keysPromise: Promise<{ privatePem: string; publicPem: string }> | null = null;

function toPem(buffer: ArrayBuffer, label: string): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const lines = btoa(binary).match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

export function getTestKeys(force = false): Promise<{ privatePem: string; publicPem: string }> {
  if (!keysPromise || force) {
    keysPromise = (async () => {
      const pair = (await crypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify']
      )) as CryptoKeyPair;
      const privateDer = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer;
      const publicDer = (await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer;
      return {
        privatePem: toPem(privateDer, 'PRIVATE KEY'),
        publicPem: toPem(publicDer, 'PUBLIC KEY'),
      };
    })();
  }
  return keysPromise;
}

export async function makeToken(
  overrides: Partial<JwtPayload> = {},
  privatePem?: string
): Promise<string> {
  const keys = await getTestKeys();
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtPayload = {
    sub: 'user-1',
    email: 'admin@test.io',
    roles: ['ADMIN'],
    iat: now,
    exp: now + 3600,
    jti: crypto.randomUUID(),
    ...overrides,
  };
  return signJwt(payload, privatePem ?? keys.privatePem);
}

// ─── API Env factory ──────────────────────────────────────────────────────────

export interface ApiHarness {
  env: Env;
  db: D1Database;
  kv: KVNamespace;
  calls: FakeD1['calls'];
}

export async function makeApiEnv(
  overrides: Partial<Env> = {},
  routes: Array<[string, FakeRouteConfig]> = []
): Promise<ApiHarness> {
  const keys = await getTestKeys();
  const { db, calls } = fakeD1(routes);
  const kv = fakeKv();
  const env: Env = {
    DB: db,
    KV: kv,
    ENVIRONMENT: 'test',
    HIBP_BASE_URL: '',
    RSS_FEED_URL: '',
    JWT_ALGORITHM: 'RS256',
    JWT_PUBLIC_KEY: keys.publicPem,
    ...overrides,
  };
  return { env, db, kv, calls };
}
