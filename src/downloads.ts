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
// the same hits by day, so the store can rank this week against last week; only two weeks and a day are kept
const CreateDailySql = "CREATE TABLE IF NOT EXISTS module_downloads_daily (post_id TEXT NOT NULL, day INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (post_id, day))";
const DayMs = 86_400_000;
const KeepDays = 15;

/** this week's downloads (today and the six days before) and the week before that */
export interface Week {
  week: number;
  last: number;
}

let tableReady = false;
let dbCounts: Map<string, number> | null = null;
let cacheLoadedAt = 0;
let pendingDeltas = new Map<string, number>();
let pendingTotal = 0;
// the same pending hits keyed "post|day"
let pendingDaily = new Map<string, number>();
let dbWeekly: Map<string, Week> | null = null;
let weeklyLoadedAt = 0;
// the day the weekly sums were read on, so they're read again once the week moves on
let weeklyDay = -1;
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
  pendingDaily = new Map();
  dbWeekly = null;
  weeklyLoadedAt = 0;
  weeklyDay = -1;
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
  const dayKey = `${postId}|${dayOf(now)}`;
  pendingDaily.set(dayKey, (pendingDaily.get(dayKey) ?? 0) + 1);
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
  const daily = pendingDaily;
  const count = pendingTotal;
  pendingDeltas = new Map();
  pendingDaily = new Map();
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
      for (const [key, delta] of daily) {
        const [postId, day] = splitDayKey(key);
        statements.push(
          env.DB.prepare(
            "INSERT INTO module_downloads_daily (post_id, day, count) VALUES (?, ?, ?) ON CONFLICT(post_id, day) DO UPDATE SET count = count + excluded.count",
          ).bind(postId, day, delta),
        );
      }
      await env.DB.batch(statements);
      // fold committed deltas into the cached baseline so reads stay exact without another d1 query
      if (dbCounts) {
        for (const [postId, delta] of snapshot) dbCounts.set(postId, (dbCounts.get(postId) ?? 0) + delta);
      }
      if (dbWeekly) addDaily(dbWeekly, daily, weeklyDay);
    } catch (e) {
      // keep the deltas if d1 hiccuped so the next flush picks them back up
      for (const [postId, delta] of snapshot) pendingDeltas.set(postId, (pendingDeltas.get(postId) ?? 0) + delta);
      for (const [key, delta] of daily) pendingDaily.set(key, (pendingDaily.get(key) ?? 0) + delta);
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

/** every post's downloads this week and last week, read at most once a minute and again when the day changes, with unflushed hits on top */
export async function loadWeeklyCounts(env: Env, now = Date.now()): Promise<Map<string, Week>> {
  const today = dayOf(now);
  if (!dbWeekly || today !== weeklyDay || now - weeklyLoadedAt >= CountsCacheTtlMs) {
    await ensureTable(env);
    const { results } = await env.DB.prepare(
      "SELECT post_id, SUM(CASE WHEN day > ?1 - 7 THEN count ELSE 0 END) AS week, SUM(CASE WHEN day <= ?1 - 7 THEN count ELSE 0 END) AS last FROM module_downloads_daily WHERE day > ?1 - 14 GROUP BY post_id",
    ).bind(today).all<{ post_id: string; week: number; last: number }>();
    const map = new Map<string, Week>();
    for (const row of results) map.set(row.post_id, { week: Number(row.week), last: Number(row.last) });
    dbWeekly = map;
    weeklyLoadedAt = now;
    weeklyDay = today;
  }
  const merged = new Map([...dbWeekly].map(([postId, week]) => [postId, { ...week }]));
  addDaily(merged, pendingDaily, today);
  return merged;
}

/** drops the days too old to count for either week; run by the cron */
export async function pruneDailyDownloads(env: Env, now = Date.now()): Promise<void> {
  await ensureTable(env);
  await env.DB.prepare("DELETE FROM module_downloads_daily WHERE day < ?").bind(dayOf(now) - KeepDays).run();
}

async function ensureTable(env: Env): Promise<void> {
  if (tableReady) return;
  await env.DB.prepare(CreateTableSql).run();
  await env.DB.prepare(CreateDailySql).run();
  tableReady = true;
}

function dayOf(ms: number): number {
  return Math.floor(ms / DayMs);
}

function splitDayKey(key: string): [string, number] {
  const cut = key.lastIndexOf("|");
  return [key.slice(0, cut), Number(key.slice(cut + 1))];
}

// hits counted by day into this week or last week, as seen from today; older ones count for neither
function addDaily(into: Map<string, Week>, daily: Map<string, number>, today: number): void {
  for (const [key, delta] of daily) {
    const [postId, day] = splitDayKey(key);
    const age = today - day;
    if (age < 0 || age >= 14) continue;
    const week = into.get(postId) ?? { week: 0, last: 0 };
    if (age < 7) week.week += delta;
    else week.last += delta;
    into.set(postId, week);
  }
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
