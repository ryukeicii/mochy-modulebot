// download counters for popular rankings: deduplicated per user, rate-limited, cached in memory, and flushed to d1 in coalesced batches so traffic spikes never flood cloudflare

import type { Context, Env } from "./env.ts";

// coalesce rapid hits into one batched d1 write at most every 30s (or every 25 unique hits)
export const FlushIntervalMs = 30_000;
export const FlushBatchThreshold = 25;
// cache totals in memory so /modules never hammers d1 on every visit
export const CountsCacheTtlMs = 60_000;
// one counted download per user per post every 6 hours, so retries or spam clicks never inflate counts or burn writes
const UserDedupeMs = 6 * 60 * 60 * 1000;
const MaxRecentEntries = 5_000;
// cap link/web hit pings per user per minute so scripted clients can't spam the worker
const RateWindowMs = 60_000;
const RateLimitPerMin = 20;
const MaxRateEntries = 2_000;

const CreateTableSql = "CREATE TABLE IF NOT EXISTS module_downloads (post_id TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0)";

let tableReady = false;
let dbCounts: Map<string, number> | null = null;
let cacheLoadedAt = 0;
let pendingDeltas = new Map<string, number>();
let pendingTotal = 0;
let lastFlushAt = 0;
let flushPromise: Promise<void> | null = null;
// a flush already waiting to run in this isolate, so a quiet isolate still writes its last hits before it's put away
let flushScheduled = false;
// how long a waiting flush may hold on after its request, well inside what waitUntil allows
const MaxDeferMs = 20_000;
const recentHits = new Map<string, number>();
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

/** resets in-memory buffers so each test starts clean */
export function resetDownloadsForTest(): void {
  tableReady = false;
  dbCounts = null;
  cacheLoadedAt = 0;
  pendingDeltas = new Map();
  pendingTotal = 0;
  lastFlushAt = 0;
  flushPromise = null;
  flushScheduled = false;
  recentHits.clear();
  rateBuckets.clear();
}

/** cheap per-user rate guard for the link/web download ping endpoint */
export function allowDownloadPing(userId: string, now = Date.now()): boolean {
  if (rateBuckets.size >= MaxRateEntries) {
    for (const [key, bucket] of rateBuckets) if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
  const bucket = rateBuckets.get(userId);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(userId, { count: 1, resetAt: now + RateWindowMs });
    return true;
  }
  if (bucket.count >= RateLimitPerMin) return false;
  bucket.count += 1;
  return true;
}

/** records one unique download in memory and schedules a coalesced d1 flush when due; returns true when counted */
export function recordDownload(env: Env, ctx: Context, postId: string, userId: string, now = Date.now()): boolean {
  const key = `${userId}:${postId}`;
  const seen = recentHits.get(key);
  if (seen !== undefined && now - seen < UserDedupeMs) return false;
  if (recentHits.size >= MaxRecentEntries) pruneRecent(now);
  recentHits.set(key, now);
  pendingDeltas.set(postId, (pendingDeltas.get(postId) ?? 0) + 1);
  pendingTotal += 1;
  if (!flushPromise && (lastFlushAt === 0 || now - lastFlushAt >= FlushIntervalMs || pendingTotal >= FlushBatchThreshold)) {
    ctx.waitUntil(flushDownloads(env));
  } else if (!flushScheduled) {
    // not due yet: one later flush per isolate, so these hits land even if no request comes after them
    flushScheduled = true;
    const wait = Math.min(Math.max(FlushIntervalMs - (now - lastFlushAt), 0), MaxDeferMs);
    ctx.waitUntil(
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait) as unknown as { unref?: () => void };
        timer.unref?.();
      }).then(() => {
        flushScheduled = false;
        return flushDownloads(env);
      }),
    );
  }
  return true;
}

/** writes every buffered delta to d1 in a single atomic batch; safe to call on cron or in tests */
export async function flushDownloads(env: Env): Promise<void> {
  if (flushPromise) {
    await flushPromise;
    if (pendingDeltas.size === 0) return;
  }
  if (pendingDeltas.size === 0) return;
  const snapshot = pendingDeltas;
  const count = pendingTotal;
  pendingDeltas = new Map();
  pendingTotal = 0;
  lastFlushAt = Date.now();
  const job = (async () => {
    try {
      await ensureTable(env);
      const statements = [...snapshot.entries()].map(([postId, delta]) =>
        env.DB.prepare(
          "INSERT INTO module_downloads (post_id, count) VALUES (?, ?) ON CONFLICT(post_id) DO UPDATE SET count = count + excluded.count",
        ).bind(postId, delta),
      );
      await env.DB.batch(statements);
      // fold committed deltas into the cached baseline so reads stay exact without another d1 query
      if (dbCounts) {
        for (const [postId, delta] of snapshot) dbCounts.set(postId, (dbCounts.get(postId) ?? 0) + delta);
      }
    } catch (e) {
      // keep the deltas if d1 hiccuped so the next flush picks them back up
      for (const [postId, delta] of snapshot) pendingDeltas.set(postId, (pendingDeltas.get(postId) ?? 0) + delta);
      pendingTotal += count;
      console.log(`couldn't flush download counts: ${(e as Error).message}`);
    } finally {
      flushPromise = null;
    }
  })();
  flushPromise = job;
  await job;
}

/** every post's download total, reading d1 at most once a minute and overlaying unflushed in-memory hits */
export async function loadDownloadCounts(env: Env, fresh = false): Promise<Map<string, number>> {
  const now = Date.now();
  if (fresh || !dbCounts || now - cacheLoadedAt >= CountsCacheTtlMs) {
    await ensureTable(env);
    const { results } = await env.DB.prepare("SELECT post_id, count FROM module_downloads").all<{ post_id: string; count: number }>();
    const map = new Map<string, number>();
    for (const row of results) {
      if (row.count > 0) map.set(row.post_id, Number(row.count));
    }
    dbCounts = map;
    cacheLoadedAt = now;
  }
  const merged = new Map(dbCounts);
  for (const [postId, delta] of pendingDeltas) merged.set(postId, (merged.get(postId) ?? 0) + delta);
  return merged;
}

async function ensureTable(env: Env): Promise<void> {
  if (tableReady) return;
  await env.DB.prepare(CreateTableSql).run();
  tableReady = true;
}

function pruneRecent(now: number): void {
  for (const [key, at] of recentHits) if (now - at >= UserDedupeMs) recentHits.delete(key);
  // if still full under an extreme burst, drop oldest entries first
  while (recentHits.size >= MaxRecentEntries) {
    const oldest = recentHits.keys().next().value;
    if (oldest === undefined) break;
    recentHits.delete(oldest);
  }
}
