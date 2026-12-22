import { describe, expect, it } from 'vitest';

import { getTestKeys, makeToken } from '../../../tests/helpers';
import { signJwt, verifyJwt } from '../jwt';

describe('signJwt / verifyJwt', () => {
  it('round-trips a valid token', async () => {
    const keys = await getTestKeys();
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      sub: 'user-1',
      email: 'a@b.io',
      roles: ['ADMIN' as const],
      iat: now,
      exp: now + 60,
      jti: 'jti-1',
    };

    const token = await signJwt(payload, keys.privatePem);
    expect(token.split('.')).toHaveLength(3);

    const verified = await verifyJwt(token, keys.publicPem);
    expect(verified.sub).toBe('user-1');
    expect(verified.jti).toBe('jti-1');
    expect(verified.roles).toEqual(['ADMIN']);
  });

  it('rejects an expired token', async () => {
    const keys = await getTestKeys();
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(
      { sub: 'u', email: 'a@b.io', roles: ['VIEWER'], iat: now - 100, exp: now - 10, jti: 'j' },
      keys.privatePem
    );

    await expect(verifyJwt(token, keys.publicPem)).rejects.toThrow('JWT expired');
  });

  it('rejects a tampered signature', async () => {
    const keys = await getTestKeys();
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(
      { sub: 'u', email: 'a@b.io', roles: ['VIEWER'], iat: now, exp: now + 60, jti: 'j' },
      keys.privatePem
    );

    const parts = token.split('.');
    const signature = parts[2]!;
    const tampered = `${parts[0]}.${parts[1]}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;

    await expect(verifyJwt(tampered, keys.publicPem)).rejects.toThrow('Invalid JWT signature');
  });

  it('rejects tokens signed with a different key', async () => {
    const keysA = await getTestKeys();
    const keysB = await getTestKeys(true);
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(
      { sub: 'u', email: 'a@b.io', roles: ['VIEWER'], iat: now, exp: now + 60, jti: 'j' },
      keysA.privatePem
    );

    await expect(verifyJwt(token, keysB.publicPem)).rejects.toThrow();
  });

  it('rejects malformed tokens', async () => {
    const keys = await getTestKeys();
    await expect(verifyJwt('not-a-jwt', keys.publicPem)).rejects.toThrow('Invalid JWT format');
  });

  it('makeToken defaults to ADMIN role and future expiry', async () => {
    const keys = await getTestKeys();
    const token = await makeToken();
    const payload = await verifyJwt(token, keys.publicPem);
    expect(payload.roles).toEqual(['ADMIN']);
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});
