import { describe, expect, it, vi } from 'vitest';

import { fakeKv } from '../../../tests/helpers';
import { consumeState, saveState } from '../session';

describe('oauth state session store', () => {
  it('saves and consumes state data', async () => {
    const kv = fakeKv();
    await saveState(kv, 'state-1', { provider: 'google', redirectUri: 'http://x/cb' });

    const data = await consumeState(kv, 'state-1');
    expect(data).toEqual({ provider: 'google', redirectUri: 'http://x/cb' });
  });

  it('state is single-use (deleted after consume)', async () => {
    const kv = fakeKv();
    await saveState(kv, 'state-2', { provider: 'github' });

    expect(await consumeState(kv, 'state-2')).not.toBeNull();
    expect(await consumeState(kv, 'state-2')).toBeNull();
  });

  it('returns null for unknown or expired state', async () => {
    const kv = fakeKv();
    expect(await consumeState(kv, 'never-stored')).toBeNull();
  });

  it('stores state with an expiration TTL', async () => {
    const kv = fakeKv();
    await saveState(kv, 'state-3', { provider: 'google' });

    const putMock = (kv as unknown as { put: ReturnType<typeof vi.fn> }).put;
    expect(putMock).toHaveBeenCalledWith(
      'oauth:state:state-3',
      expect.any(String),
      expect.objectContaining({ expirationTtl: 600 })
    );
  });
});
