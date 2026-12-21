import type { Env, LeakRecord } from '../types';
import type { LeakRecordRow } from '../detector';

import { logStageError, logStageInfo } from '../debug-log';
import { detectAndPersistBatch, rowToLeakRecord } from '../detector';
import { normalize } from '../normalizer';
import { buildCollectorJobId, type FeedFailure, type FeedFailureReporter } from './collector-utils';
import { isCircuitOpen, isD1FullError, tripCircuit } from './circuit-breaker';
import { recordFeedFailure, recordFeedSuccess } from './feed-health';
import { fetchHibpRecords } from './hib-feed';
import { fetchRssRecords } from './rss-feed';
import { generateSimulatedRecords } from './simulated-feed';
import { fetchTelegramRecords } from './telegram-feed';

interface CollectorSource {
  name: string;
  fetch: () => Promise<unknown[]>;
  failures?: FeedFailure[];
}

function externalSource(
  name: string,
  run: (onFailure: FeedFailureReporter) => Promise<unknown[]>
): CollectorSource {
  const failures: FeedFailure[] = [];
  return {
    name,
    failures,
    fetch: () =>
      run((failure) => {
        failures.push(failure);
      }),
  };
}

async function persistRecords(
  records: Awaited<ReturnType<typeof normalize>>[],
  db: D1Database,
  jobId: string
): Promise<{ inserted: number; errors: string[]; newRecords: LeakRecord[] }> {
  let inserted = 0;
  const errors: string[] = [];
  const newRecords: LeakRecord[] = [];

  const insertStmt = (record: LeakRecord) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO leak_records
         (id, source_id, source_name, collected_at, normalized_at, dedupe_key,
          email, username, password_hash, ip_address, domain, url,
          raw_data, tags, severity, enriched)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .bind(
        record.id,
        record.sourceId,
        record.sourceName,
        record.collectedAt,
        record.normalizedAt,
        record.dedupeKey,
        record.email ?? null,
        record.username ?? null,
        record.passwordHash ?? null,
        record.ipAddress ?? null,
        record.domain ?? null,
        record.url ?? null,
        record.rawData,
        JSON.stringify(record.tags),
        record.severity,
        record.enriched ? 1 : 0
      );

  // Chunked batch inserts: one D1 round-trip per 50 records instead of one per
  // record (the per-record pattern was a major contributor to the D1 size-limit
  // incident — rows_read/rows_written quotas).
  const CHUNK_SIZE = 50;
  for (let i = 0; i < records.length; i += CHUNK_SIZE) {
    const chunk = records.slice(i, i + CHUNK_SIZE);
    const stmts = chunk.map(({ record }) => insertStmt(record));

    try {
      const results = await db.batch(stmts);
      results.forEach((result, idx) => {
        const record = chunk[idx]?.record;
        if (!record) return;
        // meta.changes === 1 means the row was inserted (not ignored as duplicate)
        if (result.meta.changes > 0) {
          inserted++;
          newRecords.push(record);
        }
      });
    } catch (err) {
      // A failed batch aborts atomically; retry the chunk row-by-row so a single
      // bad record can't lose the rest of the chunk.
      errors.push(String(err));
      for (const { record } of chunk) {
        try {
          const result = await insertStmt(record).run();
          if (result.meta.changes > 0) {
            inserted++;
            newRecords.push(record);
          }
        } catch (rowErr) {
          errors.push(String(rowErr));
        }
      }
    }
  }

  try {
    await db
      .prepare(`UPDATE collector_jobs SET finished_at=?, records_inserted=?, errors=? WHERE id=?`)
      .bind(new Date().toISOString(), inserted, JSON.stringify(errors), jobId)
      .run();
  } catch (err) {
    logStageError('collector.persist', 'update-collector-job', err, {
      jobId,
      inserted,
      recordCount: records.length,
      perRecordErrors: errors.length,
    });
    throw err;
  }

  return { inserted, errors, newRecords };
}

// Backfill: number of old unenriched records to process per cron run.
const BACKFILL_BATCH = 30;

// The 'simulated' source has no natural end (it's fake demo data), and ran
// unbounded every 5 minutes for ~4 months in staging, which is what actually
// filled D1 to its size limit (99.9996% of leak_records). Cap how many
// simulated rows can accumulate in total instead of removing the source.
const DEFAULT_SIMULATED_SOURCE_MAX_RECORDS = 2000;

function getSimulatedSourceCap(env: Env): number {
  const parsed = Number(env.SIMULATED_SOURCE_MAX_RECORDS);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_SIMULATED_SOURCE_MAX_RECORDS;
}

export interface CollectorRunSummary {
  recordsProcessed: number;
  alertsCreated: number;
  /** Set when the run short-circuited before touching D1 or any source. */
  skipped?: 'disabled' | 'circuit-open';
}

export async function runCollector(env: Env): Promise<CollectorRunSummary> {
  if (env.COLLECTOR_ENABLED === 'false') {
    logStageInfo('collector', 'runCollector-skipped', { reason: 'COLLECTOR_ENABLED=false' });
    return { recordsProcessed: 0, alertsCreated: 0, skipped: 'disabled' };
  }

  if (await isCircuitOpen(env.KV)) {
    logStageInfo('collector', 'runCollector-skipped', { reason: 'circuit-open-d1-full' });
    return { recordsProcessed: 0, alertsCreated: 0, skipped: 'circuit-open' };
  }

  try {
    return await runCollectorOnce(env);
  } catch (err) {
    if (isD1FullError(err)) {
      await tripCircuit(env.KV);
      logStageError('collector.circuit-breaker', 'trip', err, { cooldownSeconds: 900 });
    }
    throw err;
  }
}

async function runCollectorOnce(env: Env): Promise<CollectorRunSummary> {
  let recordsProcessed = 0;
  let alertsCreated = 0;

  const sources: CollectorSource[] = [];

  const simulatedCap = getSimulatedSourceCap(env);
  const simulatedCountRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM leak_records WHERE source_id = 'simulated'`
  ).first<{ count: number }>();
  const simulatedCount = simulatedCountRow?.count ?? 0;

  if (simulatedCount < simulatedCap) {
    const remaining = simulatedCap - simulatedCount;
    sources.push({
      name: 'simulated',
      fetch: async () => generateSimulatedRecords().slice(0, remaining),
    });
  } else {
    logStageInfo('collector.fetch', 'simulated-capped', { simulatedCount, simulatedCap });
  }

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_IDS) {
    const token = env.TELEGRAM_BOT_TOKEN;
    const chatIds = env.TELEGRAM_CHAT_IDS;
    sources.push(
      externalSource('telegram', (onFailure) =>
        fetchTelegramRecords(token, chatIds, undefined, onFailure)
      )
    );
  }

  if (env.HIBP_BASE_URL) {
    const { HIBP_BASE_URL: baseUrl, HIBP_API_KEY: apiKey } = env;
    sources.push(
      externalSource('hibp', (onFailure) => fetchHibpRecords(baseUrl, apiKey ?? '', onFailure))
    );
  }

  if (env.RSS_FEED_URL) {
    const { RSS_FEED_URL: feedUrl } = env;
    sources.push(externalSource('rss', (onFailure) => fetchRssRecords(feedUrl, onFailure)));
  }

  for (const source of sources) {
    const jobId = buildCollectorJobId();
    const startedAt = new Date().toISOString();

    await env.DB.prepare(`INSERT INTO collector_jobs (id, source, started_at) VALUES (?,?,?)`)
      .bind(jobId, source.name, startedAt)
      .run();

    let rawItems: unknown[] = [];
    try {
      rawItems = await source.fetch();
    } catch (err) {
      logStageError('collector.fetch', source.name, err, { jobId });
      if (source.failures) {
        await recordFeedFailure(env.KV, source.name, { reason: 'fetch-thrown' });
      }
      await env.DB.prepare(`UPDATE collector_jobs SET finished_at=?, errors=? WHERE id=?`)
        .bind(new Date().toISOString(), JSON.stringify(['fetch failed']), jobId)
        .run();
      continue;
    }

    if (source.failures) {
      const last = source.failures[source.failures.length - 1];
      if (last) {
        await recordFeedFailure(env.KV, source.name, last);
      } else {
        await recordFeedSuccess(env.KV, source.name);
      }
    }

    await env.DB.prepare(`UPDATE collector_jobs SET records_fetched=? WHERE id=?`)
      .bind(rawItems.length, jobId)
      .run();

    const normalized = await Promise.allSettled(
      rawItems.map((item) => normalize(item, source.name))
    );

    const successful = normalized
      .filter(
        (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof normalize>>> =>
          r.status === 'fulfilled'
      )
      .map((r) => r.value);

    const { newRecords } = await persistRecords(successful, env.DB, jobId);
    recordsProcessed += newRecords.length;

    // Run detection immediately on records inserted in this job
    if (newRecords.length > 0) {
      try {
        const result = await detectAndPersistBatch(newRecords, env);
        alertsCreated += result.alertsCreated;
      } catch (err) {
        logStageError('collector.detect', source.name, err, {
          jobId,
          newRecords: newRecords.length,
        });
        throw err;
      }
    }
  }

  // Backfill: process a batch of old records that predate the detection pipeline
  try {
    const backfillResult = await env.DB.prepare(
      `SELECT * FROM leak_records WHERE enriched = 0 ORDER BY created_at DESC LIMIT ?`
    )
      .bind(BACKFILL_BATCH)
      .all<LeakRecordRow>();

    if (backfillResult.results.length > 0) {
      const records = backfillResult.results.map(rowToLeakRecord);
      const result = await detectAndPersistBatch(records, env);
      recordsProcessed += result.recordsProcessed;
      alertsCreated += result.alertsCreated;
    }
  } catch (err) {
    logStageError('collector.backfill', 'detectAndPersistBatch', err, {
      recordsProcessed,
      alertsCreated,
    });
    throw err;
  }

  logStageInfo('collector', 'runCollector', {
    sources: sources.length,
    recordsProcessed,
    alertsCreated,
  });

  return { recordsProcessed, alertsCreated };
}
