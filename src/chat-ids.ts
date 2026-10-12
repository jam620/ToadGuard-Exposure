/**
 * Parses TELEGRAM_CHAT_IDS which may be provided either as a JSON array
 * (e.g. `["123","-456"]`) or as a comma-separated list (e.g. `123,-456`).
 *
 * Valid chat IDs are Telegram numeric ids (optionally negative) or @channel
 * usernames. Anything else is discarded, so malformed input no-ops instead of
 * producing garbage API calls. Returns a deduplicated, order-preserving list.
 */
export function parseChatIds(raw: string | undefined | null): string[] {
  if (!raw) return [];

  const trimmed = raw.trim();
  if (!trimmed) return [];

  let candidates: unknown[];

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(parsed)) return [];
      candidates = parsed;
    } catch {
      // JSON intent but malformed — treat as unconfigured rather than guessing.
      return [];
    }
  } else {
    candidates = trimmed.split(',');
  }

  const isValidChatId = (value: unknown): value is string => {
    const s = String(value).trim();
    return /^-?\d+$/.test(s) || /^@[\w]{4,}$/.test(s);
  };

  return [...new Set(candidates.map((id) => String(id).trim()).filter(isValidChatId))];
}
