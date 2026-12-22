import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchHibpRecords } from '../hib-feed';
import { fetchRssRecords } from '../rss-feed';
import { fetchTelegramRecords } from '../telegram-feed';

const BCRYPT_HASH = `$2b$10$${'a'.repeat(53)}`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hib-feed', () => {
  it('maps breaches with a domain, skipping those without', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                Domain: 'breached.com',
                Name: 'TestBreach',
                DataClasses: ['Passwords', 'Email addresses'],
              },
              { Name: 'NoDomainBreach' },
            ]),
            { status: 200 }
          )
      )
    );

    const records = await fetchHibpRecords('http://hibp', 'api-key');

    expect(records).toHaveLength(1);
    expect(records[0]?.domain).toBe('breached.com');
    expect(records[0]?.source).toBe('hibp');
    expect(records[0]?.tags).toContain('passwords');
    expect(records[0]?.tags).toContain('email-addresses');
  });

  it('sends the API key header', async () => {
    const fetchMock = vi.fn(async () => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchHibpRecords('http://hibp', 'secret-key');

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['hibp-api-key']).toBe('secret-key');
  });

  it('returns [] on HTTP error and logs the status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 401 }))
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    expect(await fetchHibpRecords('http://hibp', 'bad-key')).toEqual([]);

    const lines = logSpy.mock.calls.map((c) => String(c[0]));
    expect(
      lines.some((l) => l.includes('op=hibp-fetch-failed') && l.includes('httpStatus=401'))
    ).toBe(true);
  });

  it('returns [] on network error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      })
    );
    expect(await fetchHibpRecords('http://hibp', 'key')).toEqual([]);
  });
});

describe('rss-feed', () => {
  const XML = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item><title>Malware Campaign</title><link>http://malicious.example.com/feed/1</link></item>
  <item><title>Ransomware IOCs</title><link>https://ransomware.example.net/feed/2</link></item>
  <item><title>Broken Link</title><link>not a url</link></item>
</channel></rss>`;

  it('extracts items with domains from links', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(XML, { status: 200 }))
    );

    const records = await fetchRssRecords('http://rss');

    expect(records).toHaveLength(3);
    expect(records[0]?.domain).toBe('malicious.example.com');
    expect(records[0]?.url).toBe('http://malicious.example.com/feed/1');
    expect(records[0]?.tags).toContain('Malware Campaign');
    expect(records[1]?.domain).toBe('ransomware.example.net');
  });

  it('returns [] on HTTP error and logs the status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 500 }))
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    expect(await fetchRssRecords('http://rss')).toEqual([]);

    const lines = logSpy.mock.calls.map((c) => String(c[0]));
    expect(
      lines.some((l) => l.includes('op=rss-fetch-failed') && l.includes('httpStatus=500'))
    ).toBe(true);
  });
});

describe('telegram-feed', () => {
  it('extracts email/hash IOCs from chat messages', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            result: [
              {
                message: {
                  text: `Leak: victim@corp.io pass hash ${BCRYPT_HASH}`,
                },
              },
              { message: { text: 'Regular chatter with no IOCs' } },
              { message: {} },
            ],
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const records = await fetchTelegramRecords('bot-token', '123');

    expect(records).toHaveLength(1);
    expect(records[0]?.email).toBe('victim@corp.io');
    expect(records[0]?.password_hash).toBe(BCRYPT_HASH);
    expect(records[0]?.tags).toContain('telegram');
    expect(records[0]?.tags).toContain('chat:123');
  });

  it('queries each configured chat id', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await fetchTelegramRecords('bot-token', '123,-456');

    const urls = fetchMock.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(urls.some((u) => u.includes('chat_id=123'))).toBe(true);
    expect(urls.some((u) => u.includes('chat_id=-456'))).toBe(true);
  });

  it('skips chats returning HTTP errors and logs the status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 }))
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    expect(await fetchTelegramRecords('bot-token', '123')).toEqual([]);

    const lines = logSpy.mock.calls.map((c) => String(c[0]));
    expect(
      lines.some((l) => l.includes('op=telegram-fetch-failed') && l.includes('httpStatus=403'))
    ).toBe(true);
    expect(lines.some((l) => l.includes('bot-token'))).toBe(false);
  });

  it('logs network errors without leaking the bot token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed for bot-token');
      })
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    expect(await fetchTelegramRecords('bot-token', '123')).toEqual([]);

    const lines = logSpy.mock.calls.map((c) => String(c[0]));
    expect(
      lines.some(
        (l) => l.includes('op=telegram-fetch-failed') && l.includes('reason=network-error')
      )
    ).toBe(true);
    expect(lines.some((l) => l.includes('bot-token'))).toBe(false);
  });

  it('reports failures to the supplied reporter instead of logging itself', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 401 }))
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const failures: unknown[] = [];

    await fetchTelegramRecords('bot-token', '123,-456', undefined, (f) => failures.push(f));

    expect(failures).toEqual([
      { reason: 'http-status', httpStatus: 401 },
      { reason: 'http-status', httpStatus: 401 },
    ]);
    expect(logSpy).not.toHaveBeenCalled();
  });
});
