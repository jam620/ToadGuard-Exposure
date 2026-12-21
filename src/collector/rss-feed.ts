import {
  errorName,
  fetchWithTimeout,
  logFeedFailure,
  type FeedFailureReporter,
} from './collector-utils';

export interface RssRaw {
  domain?: string;
  url?: string;
  source: string;
  tags: string[];
}

export async function fetchRssRecords(
  feedUrl: string,
  onFailure: FeedFailureReporter = (failure) => logFeedFailure('rss', failure)
): Promise<RssRaw[]> {
  let response: Response;
  try {
    response = await fetchWithTimeout(feedUrl, {}, 10_000);
  } catch (err) {
    onFailure({ reason: 'network-error', error: errorName(err) });
    return [];
  }

  if (!response.ok) {
    onFailure({ reason: 'http-status', httpStatus: response.status });
    return [];
  }

  const text = await response.text();
  const results: RssRaw[] = [];

  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(text)) !== null) {
    const item = match[1] ?? '';
    const linkMatch = item.match(/<link>(.*?)<\/link>/);
    const titleMatch = item.match(/<title>(.*?)<\/title>/);

    const link = linkMatch?.[1]?.trim();
    const title = titleMatch?.[1]?.trim() ?? '';

    let domain: string | undefined;
    if (link) {
      try {
        domain = new URL(link).hostname;
      } catch {
        // unparseable link
      }
    }

    results.push({
      domain,
      url: link,
      source: 'rss',
      tags: ['rss', 'threat-intel', ...(title ? [title.slice(0, 40)] : [])],
    });
  }

  return results;
}
