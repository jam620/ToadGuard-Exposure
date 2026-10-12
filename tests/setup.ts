import { webcrypto } from 'node:crypto';

// Node 18 does not expose `crypto` as a global; Node 19+ does.
// Vitest runs in Node 18 in this environment, so we polyfill it here.
const g = globalThis as typeof globalThis & { crypto?: Crypto };
if (!g.crypto) {
  g.crypto = webcrypto as unknown as Crypto;
}
