import { describe, expect, it } from 'vitest';

import { normalize } from '../index';

describe('normalize', () => {
  it('maps email and password_hash fields correctly', async () => {
    const raw = {
      email: 'test@example.com',
      password_hash: '$2b$10$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRS',
      source: 'simulated',
      tags: ['darkweb'],
    };
    const { record, warnings, droppedFields } = await normalize(raw, 'simulated');

    expect(record.email).toBe('test@example.com');
    expect(record.passwordHash).toBe(raw.password_hash);
    expect(record.severity).toBe('HIGH');
    expect(record.sourceId).toBe('simulated');
    expect(record.dedupeKey).toMatch(/^[0-9a-f]{64}$/);
    expect(warnings).toEqual([]);
    expect(droppedFields).toEqual([]);
  });

  it('drops plaintext password and records it', async () => {
    const raw = { email: 'a@b.com', password: 'secret123', source: 'test', tags: [] };
    const { droppedFields, record } = await normalize(raw, 'test');

    expect(droppedFields).toContain('passwordPlain');
    expect(record.passwordHash).toBeUndefined();
  });

  it('warns when record has no email, IP, or domain', async () => {
    const raw = { username: 'ghost', source: 'test', tags: [] };
    const { warnings } = await normalize(raw, 'test');

    expect(warnings.some((w) => w.includes('no email'))).toBe(true);
  });

  it('assigns INFO severity when no sensitive fields present', async () => {
    const raw = { username: 'nobody', source: 'rss', tags: ['rss'] };
    const { record } = await normalize(raw, 'rss');

    expect(record.severity).toBe('INFO');
  });

  it('throws ZodError on invalid email format', async () => {
    const raw = { email: 'not-an-email', source: 'test', tags: [] };
    await expect(normalize(raw, 'test')).rejects.toThrow();
  });

  it('includes source in tags', async () => {
    const raw = { domain: 'example.com', source: 'hibp', tags: [] };
    const { record } = await normalize(raw, 'hibp');

    expect(record.tags).toContain('hibp');
  });

  it('gives records that only differ by url distinct dedupe keys', async () => {
    const first = await normalize(
      { domain: 'news.example.com', url: 'https://news.example.com/a', source: 'rss', tags: [] },
      'rss'
    );
    const second = await normalize(
      { domain: 'news.example.com', url: 'https://news.example.com/b', source: 'rss', tags: [] },
      'rss'
    );

    expect(first.record.dedupeKey).not.toBe(second.record.dedupeKey);
  });

  it('yields one distinct dedupe key per article of the same publisher', async () => {
    const articles = [
      { domain: 'news.example.com', url: 'https://news.example.com/a', source: 'rss', tags: [] },
      { domain: 'news.example.com', url: 'https://news.example.com/b', source: 'rss', tags: [] },
      { domain: 'news.example.com', url: 'https://news.example.com/a', source: 'rss', tags: [] },
    ];

    const keys = new Set(
      (await Promise.all(articles.map((a) => normalize(a, 'rss')))).map((r) => r.record.dedupeKey)
    );

    expect(keys.size).toBe(2);
  });

  it('does not change dedupe keys for records without a url', async () => {
    const withUrl = await normalize(
      { domain: 'example.com', url: undefined, source: 'hibp', tags: [] },
      'hibp'
    );
    const withoutUrl = await normalize({ domain: 'example.com', source: 'hibp', tags: [] }, 'hibp');

    expect(withUrl.record.dedupeKey).toBe(withoutUrl.record.dedupeKey);
  });
});
