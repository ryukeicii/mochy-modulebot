// free modules' zips copied into r2, so the app downloads them from cdn.mochy.fun and the worker isn't asked once per download

import { attachmentsOf, bot, type Message } from "./discord.ts";
import { loadDownloadCounts } from "./downloads.ts";
import type { Env } from "./env.ts";
import { isMochyPack, loadIndex, MaxZipBytes, type FeedIndex } from "./feed.ts";
import { card, modLog } from "./modlog.ts";
import { deleteKey, getJson, getText, putJson, putText } from "./store.ts";

// what's been copied, keyed by the zip's discord attachment id
const CopiesKey = "zip_copies";
// a few per cron run, since the biggest zips are around 16 MB
const CopiesPerRun = 3;
// a zip that couldn't be copied (its message was deleted, say) is tried again a day later instead of every run
const RetryAfterMs = 24 * 60 * 60 * 1000;
// the list reads this on every visit, so it comes from d1 at most once a minute
const CopiesCacheMs = 60_000;
// how full the bucket may get when ZIP_COPY_LIMIT_GB isn't set, well under r2's free 10 GB
const DefaultLimitGb = 6;
// set once the staff were told the bucket is full, so they hear it once and not every cron run
const FullKey = "zip_storage_full";
const StorageFull = { title: "📦 Zip storage is full", color: 0xf0b232 };

// key is the copy's path in r2, null while copying it keeps failing; at is when it was copied or last failed
export interface ZipCopy {
  post: string;
  key: string | null;
  at: number;
}

export type ZipCopies = Record<string, ZipCopy>;

interface WantedZip {
  post: string;
  message: string;
  attachment: string;
  size: number;
}

let cached: { at: number; copies: ZipCopies } | null = null;

/** forgets the cached copies so each test starts clean */
export function resetZipCopiesForTest(): void {
  cached = null;
}

// the bucket's limit in bytes, 0 when ZIP_COPY_LIMIT_GB turns the copies off
function limitBytes(env: Env): number {
  const gb = Number(env.ZIP_COPY_LIMIT_GB ?? DefaultLimitGb);
  return Number.isFinite(gb) && gb > 0 ? gb * 1e9 : 0;
}

// off when there's no bucket or the limit is 0; then the list hands out no cdn links and every zip goes through the worker like before
export function zipCopiesOn(env: Env): boolean {
  return !!env.ASSETS && limitBytes(env) > 0;
}

// every zip a free module hands out, its own and its pack's, most added first; paid ones keep going through the worker's lock
export function wantedZips(index: FeedIndex, counts: Map<string, number>): WantedZip[] {
  const wanted = new Map<string, WantedZip>();
  for (const m of index.modules) {
    if (m.paid) continue;
    if (m.zip) wanted.set(m.zip.attachment, { post: m.id, message: m.zip.message, attachment: m.zip.attachment, size: m.zip.size });
    for (const item of m.listing.pack ?? []) {
      if (item.kind === "zip" && item.message) wanted.set(item.id, { post: m.id, message: item.message, attachment: item.id, size: item.size ?? 0 });
    }
  }
  return [...wanted.values()].sort((a, b) => (counts.get(b.post) ?? 0) - (counts.get(a.post) ?? 0));
}

export async function loadZipCopies(env: Env, fresh = false): Promise<ZipCopies> {
  const now = Date.now();
  if (!fresh && cached && now - cached.at < CopiesCacheMs) return cached.copies;
  const copies = (await getJson<ZipCopies>(env, CopiesKey)) ?? {};
  cached = { at: now, copies };
  return copies;
}

// where the app can fetch a zip straight from r2, or null while there's no copy yet
export function zipUrl(copies: ZipCopies, base: string | null, attachment: string | null | undefined): string | null {
  const key = attachment ? copies[attachment]?.key : null;
  return base && key ? `${base}/${key}` : null;
}

// the copy for the worker's own zip route, so older apps that still ask the worker stop costing a discord call too
export async function storedZip(env: Env, attachment: string): Promise<{ body: BodyInit; type: string; filename: string } | null> {
  if (!zipCopiesOn(env)) return null;
  const key = (await loadZipCopies(env))[attachment]?.key;
  if (!key || !env.ASSETS) return null;
  const object = await env.ASSETS.get(key);
  if (!object) return null;
  return {
    body: object.body ?? (await object.arrayBuffer()),
    type: object.httpMetadata?.contentType || "application/zip",
    filename: key.slice(key.lastIndexOf("/") + 1),
  };
}

// copies a few missing zips while the bucket is under its limit, and deletes the copies nothing hands out any more, so an /update or /unpublish retires the old link; runs on the cron
export async function syncZipCopies(env: Env, perRun = CopiesPerRun): Promise<number> {
  if (!env.ASSETS || !zipCopiesOn(env)) return 0;
  const index = await loadIndex(env);
  if (!index) return 0;
  const wanted = wantedZips(index, await loadDownloadCounts(env));
  const copies = { ...(await loadZipCopies(env, true)) };
  const limit = limitBytes(env);
  const now = Date.now();
  // only measured when there's something to copy, so a quiet run costs no listing
  let used: number | null = null;
  let tried = 0;
  let copied = 0;
  let changed = false;
  for (const zip of wanted) {
    if (tried >= perRun) break;
    const known = copies[zip.attachment];
    if (known?.key || (known && now - known.at < RetryAfterMs)) continue;
    used ??= await bucketBytes(env.ASSETS);
    if (used + zip.size > limit) {
      await warnFull(env, used, limit);
      break;
    }
    tried++;
    const key = await copyZip(env, zip).catch((e) => {
      console.log(`couldn't copy zip ${zip.attachment}: ${(e as Error).message}`);
      return null;
    });
    copies[zip.attachment] = { post: zip.post, key, at: now };
    changed = true;
    if (key) {
      used += zip.size;
      copied++;
    }
  }
  // there's room again, so the next time it fills up the staff hear about it again
  if (copied > 0) await deleteKey(env, FullKey);
  const keep = new Set(wanted.map((zip) => zip.attachment));
  for (const [attachment, copy] of Object.entries(copies)) {
    if (keep.has(attachment)) continue;
    if (copy.key) await env.ASSETS.delete(copy.key);
    delete copies[attachment];
    changed = true;
  }
  if (changed) {
    await putJson(env, CopiesKey, copies);
    cached = { at: Date.now(), copies };
  }
  return tried;
}

// one zip from discord into r2 under a long random path, which only the signed list hands out
async function copyZip(env: Env, zip: WantedZip): Promise<string | null> {
  const message = await bot<Message>(env, `/channels/${zip.post}/messages/${zip.message}`);
  const file = attachmentsOf(message).find((a) => a.id === zip.attachment);
  if (!file || file.size > MaxZipBytes) return null;
  const response = await fetch(file.url);
  if (!response.ok || !response.body) return null;
  const key = `zips/${zip.post}/${randomToken()}/${file.filename.replace(/[^\w.-]/g, "_")}`;
  // r2 only takes a stream when its length is known, which discord's files always say
  const sized = Number(response.headers.get("Content-Length")) > 0;
  await env.ASSETS!.put(key, sized ? response.body : await response.arrayBuffer(), {
    httpMetadata: {
      contentType: isMochyPack(file) ? "application/octet-stream" : "application/zip",
      cacheControl: "public, max-age=31536000, immutable",
    },
  });
  return key;
}

// everything in the bucket, pictures included, since r2's free storage counts all of it
async function bucketBytes(bucket: NonNullable<Env["ASSETS"]>): Promise<number> {
  if (!bucket.list) return 0;
  let total = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor });
    for (const object of page.objects) total += object.size;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return total;
}

// tells the staff once in the log channel; new and updated zips quietly go through the worker until there's room
async function warnFull(env: Env, used: number, limit: number): Promise<void> {
  if (await getText(env, FullKey)) return;
  const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;
  const told = await modLog(env, card(StorageFull, [
    `The R2 bucket holds ${gb(used)} of its ${gb(limit)} limit, so new and updated free modules aren't copied to the cdn any more.`,
    "They still download fine, just through the worker again, which counts toward its daily requests.",
    "To make room, raise `ZIP_COPY_LIMIT_GB` in wrangler.toml or delete old files from the bucket. Set it to 0 to stop using R2 for zips.",
  ].join("\n\n")));
  if (told) await putText(env, FullKey, String(Date.now()));
}

function randomToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
