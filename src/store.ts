// d1 storage for json/text entries (with optional ttl) and r2 (with d1 fallback) for binary blobs (icons and pictures up to 8 MB)

import type { Env } from "./env.ts";

// safely under d1's 2 MB max row/blob limit
export const BlobChunkBytes = 512 * 1024;
const AssetsMigratedKey = "assets_migrated";

export async function getText(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM kv WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)")
    .bind(key, Date.now())
    .first<{ value: string }>();
  return row ? row.value : null;
}

export async function getJson<T>(env: Env, key: string): Promise<T | null> {
  const raw = await getText(env, key);
  return raw === null ? null : (JSON.parse(raw) as T);
}

export async function putText(env: Env, key: string, value: string, expirationTtlSeconds?: number): Promise<void> {
  const expiresAt = expirationTtlSeconds ? Date.now() + expirationTtlSeconds * 1000 : null;
  await env.DB.prepare(
    "INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
  )
    .bind(key, value, expiresAt)
    .run();
}

export async function putJson(env: Env, key: string, value: unknown, expirationTtlSeconds?: number): Promise<void> {
  await putText(env, key, JSON.stringify(value), expirationTtlSeconds);
}

export async function deleteKey(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM kv WHERE key = ?").bind(key).run();
}

// reads every entry under a prefix in one query, keyed by the suffix after the prefix
export async function listJsonByPrefix<T>(env: Env, prefix: string): Promise<Map<string, T>> {
  const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
  const { results } = await env.DB.prepare(
    "SELECT key, value FROM kv WHERE key >= ? AND key < ? AND (expires_at IS NULL OR expires_at > ?)",
  )
    .bind(prefix, end, Date.now())
    .all<{ key: string; value: string }>();
  const map = new Map<string, T>();
  for (const row of results) map.set(row.key.slice(prefix.length), JSON.parse(row.value) as T);
  return map;
}

export async function pruneExpired(env: Env): Promise<void> {
  await env.DB.prepare("DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?").bind(Date.now()).run();
}

// maps internal blob keys ("icon:<post>", "picture:<post>:<id>") to public r2 object paths ("icons/<post>", "pictures/<post>/<id>")
export function blobObjectKey(key: string): string {
  if (key.startsWith("picture:")) {
    const [, postId, id] = key.split(":");
    if (postId && id) return `pictures/${postId}/${id}`;
  }
  if (key.startsWith("icon:")) {
    const postId = key.slice(5);
    if (postId) return `icons/${postId}`;
  }
  return key.replace(/:/g, "/");
}

function blobCacheControl(key: string): string {
  return key.startsWith("picture:") ? "public, max-age=31536000, immutable" : "public, max-age=3600";
}

export async function putBlob(env: Env, key: string, data: Uint8Array | ArrayBuffer, contentType: string): Promise<void> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (env.ASSETS) {
    await env.ASSETS.put(blobObjectKey(key), bytes, {
      httpMetadata: { contentType, cacheControl: blobCacheControl(key) },
    });
    return;
  }
  await putD1Blob(env, key, bytes, contentType);
}

export async function getBlob(env: Env, key: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  if (env.ASSETS) {
    const object = await env.ASSETS.get(blobObjectKey(key));
    if (object) {
      return {
        bytes: new Uint8Array(await object.arrayBuffer()),
        type: object.httpMetadata?.contentType || "image/png",
      };
    }
  }
  return getD1Blob(env, key);
}

export async function deleteBlob(env: Env, key: string): Promise<void> {
  if (env.ASSETS) await env.ASSETS.delete(blobObjectKey(key));
  await deleteD1Blob(env, key);
}

// true once every legacy blob has left d1 for r2, so /modules can safely point straight at ASSETS_URL without 404s
export async function assetsMigrated(env: Env): Promise<boolean> {
  if (!env.ASSETS) return false;
  if ((await getText(env, AssetsMigratedKey)) === "1") return true;
  const remaining = await env.DB.prepare("SELECT 1 AS has FROM blobs LIMIT 1").first<{ has: number }>();
  if (remaining) return false;
  await putText(env, AssetsMigratedKey, "1");
  return true;
}

// moves a small batch of legacy d1 blobs into r2 on each cron tick so free-plan cpu stays comfortably under 10 ms
export async function migrateBlobsToR2(env: Env, limit = 8): Promise<number> {
  if (!env.ASSETS) return 0;
  if ((await getText(env, AssetsMigratedKey)) === "1") return 0;
  const { results } = await env.DB.prepare("SELECT key FROM blobs LIMIT ?").bind(limit).all<{ key: string }>();
  if (!results.length) {
    await putText(env, AssetsMigratedKey, "1");
    return 0;
  }
  for (const { key } of results) {
    const objectKey = blobObjectKey(key);
    const alreadyInR2 = env.ASSETS.head ? (await env.ASSETS.head(objectKey)) !== null : false;
    if (!alreadyInR2) {
      const blob = await getD1Blob(env, key);
      if (blob) {
        await env.ASSETS.put(objectKey, blob.bytes, {
          httpMetadata: { contentType: blob.type, cacheControl: blobCacheControl(key) },
        });
      }
    }
    await deleteD1Blob(env, key);
  }
  const remaining = await env.DB.prepare("SELECT 1 AS has FROM blobs LIMIT 1").first<{ has: number }>();
  if (!remaining) await putText(env, AssetsMigratedKey, "1");
  return results.length;
}

async function putD1Blob(env: Env, key: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const statements = [
    env.DB.prepare("DELETE FROM blob_chunks WHERE key = ?").bind(key),
    env.DB.prepare("INSERT INTO blobs (key, content_type) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type")
      .bind(key, contentType),
  ];
  if (bytes.byteLength === 0) {
    statements.push(env.DB.prepare("INSERT INTO blob_chunks (key, idx, data) VALUES (?, ?, ?)").bind(key, 0, new Uint8Array(0)));
  } else {
    for (let offset = 0, idx = 0; offset < bytes.byteLength; offset += BlobChunkBytes, idx++) {
      const slice = bytes.slice(offset, Math.min(offset + BlobChunkBytes, bytes.byteLength));
      statements.push(env.DB.prepare("INSERT INTO blob_chunks (key, idx, data) VALUES (?, ?, ?)").bind(key, idx, slice));
    }
  }
  await env.DB.batch(statements);
}

async function getD1Blob(env: Env, key: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const { results } = await env.DB.prepare(
    "SELECT b.content_type, c.data FROM blobs b JOIN blob_chunks c ON b.key = c.key WHERE b.key = ? ORDER BY c.idx",
  )
    .bind(key)
    .all<{ content_type: string; data: unknown }>();
  if (!results.length) return null;
  const type = results[0].content_type || "image/png";
  if (results.length === 1) return { bytes: toBytes(results[0].data), type };
  const parts = results.map((r) => toBytes(r.data));
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return { bytes, type };
}

async function deleteD1Blob(env: Env, key: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM blob_chunks WHERE key = ?").bind(key),
    env.DB.prepare("DELETE FROM blobs WHERE key = ?").bind(key),
  ]);
}

// cloudflare d1 returns blob columns as number[] in workers, while local sqlite returns Uint8Array/ArrayBuffer
function toBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  throw new Error(`unexpected blob chunk type: ${typeof raw}`);
}
