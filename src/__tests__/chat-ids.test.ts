import { describe, expect, it } from 'vitest';

import { parseChatIds } from '../chat-ids';

describe('parseChatIds', () => {
  it('returns empty for unset/empty input', () => {
    expect(parseChatIds(undefined)).toEqual([]);
    expect(parseChatIds(null)).toEqual([]);
    expect(parseChatIds('')).toEqual([]);
    expect(parseChatIds('   ')).toEqual([]);
  });

  it('parses a JSON array of numeric chat ids', () => {
    expect(parseChatIds('["123","-456"]')).toEqual(['123', '-456']);
  });

  it('parses a JSON array containing numbers', () => {
    expect(parseChatIds('[123, -456]')).toEqual(['123', '-456']);
  });

  it('parses a comma-separated list', () => {
    expect(parseChatIds('123, -456 , 789')).toEqual(['123', '-456', '789']);
  });

  it('accepts @channel usernames in both formats', () => {
    expect(parseChatIds('["@mychannel"]')).toEqual(['@mychannel']);
    expect(parseChatIds('123,@mychannel')).toEqual(['123', '@mychannel']);
  });

  it('no-ops on malformed JSON instead of guessing', () => {
    expect(parseChatIds('not-json')).toEqual([]);
    expect(parseChatIds('["broken')).toEqual([]);
  });

  it('filters garbage tokens out of CSV input', () => {
    expect(parseChatIds('123,not-an-id,@bad')).toEqual(['123']);
  });

  it('deduplicates while preserving order', () => {
    expect(parseChatIds('123,123,456')).toEqual(['123', '456']);
    expect(parseChatIds('["123","123"]')).toEqual(['123']);
  });
});
