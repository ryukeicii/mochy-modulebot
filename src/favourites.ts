// the heart in the store: which modules each person saved, kept with their discord account, and how many people saved each one for the most favourited chart

import type { Env } from "./env.ts";

const CreateTableSql = "CREATE TABLE IF NOT EXISTS favourites (user_id TEXT NOT NULL, post_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, post_id))";
// totals are read at most once a minute, so /modules doesn't count rows on every visit
const CountsTtlMs = 60_000;
// plenty for anyone, and one account can't fill d1
export const MaxFavourites = 500;
// a heart tapped over and over can't turn into a stream of writes
const RateWindowMs = 60_000;
const RateLimitPerMin = 30;
const MaxRateEntries = 2_000;

let tableReady = false;
let counts: Map<string, number> | null = null;
let countsLoadedAt = 0;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function resetFavouritesForTest(): void {
  tableReady = false;
  counts = null;
  countsLoadedAt = 0;
  rateBuckets.clear();
}

export function allowFavouriteChange(userId: string, now = Date.now()): boolean {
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

/** the modules this person saved, newest first */
export async function favouritesOf(env: Env, userId: string): Promise<string[]> {
  await ensureTable(env);
  const { results } = await env.DB.prepare("SELECT post_id FROM favourites WHERE user_id = ? ORDER BY at DESC").bind(userId).all<{ post_id: string }>();
  return results.map((row) => row.post_id);
}

/** saves or drops one heart; "full" when they already saved the most anyone can */
export async function setFavourite(env: Env, userId: string, postId: string, on: boolean, now = Date.now()): Promise<"ok" | "full"> {
  await ensureTable(env);
  const had = await env.DB.prepare("SELECT 1 AS yes FROM favourites WHERE user_id = ? AND post_id = ?").bind(userId, postId).first();
  if (on === !!had) return "ok";
  if (on) {
    const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM favourites WHERE user_id = ?").bind(userId).first<{ n: number }>();
    if (Number(total?.n ?? 0) >= MaxFavourites) return "full";
    await env.DB.prepare("INSERT INTO favourites (user_id, post_id, at) VALUES (?, ?, ?)").bind(userId, postId, now).run();
  } else {
    await env.DB.prepare("DELETE FROM favourites WHERE user_id = ? AND post_id = ?").bind(userId, postId).run();
  }
  // the cached totals move with it, so the heart's count is right straight away
  if (counts) {
    const next = (counts.get(postId) ?? 0) + (on ? 1 : -1);
    if (next > 0) counts.set(postId, next);
    else counts.delete(postId);
  }
  return "ok";
}

/** how many people saved each module */
export async function favouriteCounts(env: Env, now = Date.now()): Promise<Map<string, number>> {
  if (!counts || now - countsLoadedAt >= CountsTtlMs) {
    await ensureTable(env);
    const { results } = await env.DB.prepare("SELECT post_id, COUNT(*) AS n FROM favourites GROUP BY post_id").all<{ post_id: string; n: number }>();
    counts = new Map(results.map((row) => [row.post_id, Number(row.n)]));
    countsLoadedAt = now;
  }
  return counts;
}

// an unpublished module's hearts go with it
export async function dropFavourites(env: Env, postId: string): Promise<void> {
  await ensureTable(env);
  await env.DB.prepare("DELETE FROM favourites WHERE post_id = ?").bind(postId).run();
  counts?.delete(postId);
}

async function ensureTable(env: Env): Promise<void> {
  if (tableReady) return;
  await env.DB.prepare(CreateTableSql).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_favourites_post ON favourites(post_id)").run();
  tableReady = true;
}
